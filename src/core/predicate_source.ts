import type { Span } from "./ir.ts";
import { addLinear, differenceShape, type Linear } from "./linear.ts";
import type { Result } from "./source.ts";
import { bigInteger, emptyMap, mapFrom } from "./runtime.ts";
import {
  isBooleanType,
  isIntegerType,
  isNumberType,
  isStringType,
} from "./patterns.ts";
import {
  and,
  comparison,
  type ComparisonOperator,
  constant,
  equalsLiteral,
  not,
  or,
  type Predicate,
  realComparison,
  type Term,
  termKey,
} from "./predicates.ts";
import {
  kindOf,
  type NodeId,
  nodeSpan,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import {
  arrowBody,
  functionParts,
  isDurationLiteral,
  kidsOf,
  literalOf,
  memberAccessParts,
  nameTextOf,
  operatorOf,
  paramNodes,
  paramParts,
  unaryOperatorOf,
  unparen,
} from "./syntax_queries.ts";
import type { TypeRef, TypeTable } from "./types.ts";
type PredicateSourceError = {
  readonly message: string;
  readonly span: Span;
};
type Context = {
  readonly tree: SyntaxTree;
  readonly table: TypeTable;
  readonly inputName: string;
  readonly inputType: TypeRef;
};
/** Compiles one contextual `where` clause into its normalized predicate. */
export function predicateFromSource(
  tree: SyntaxTree,
  clause: NodeId,
  table: TypeTable,
  inputType: TypeRef,
): Result<Predicate, PredicateSourceError> {
  const arrow = kidsOf(tree, clause).find((node) =>
    kindOf(tree, node) === SyntaxKind.ArrowExpr
  );
  if (arrow === undefined) {
    return fail(tree, clause, "a refinement needs one predicate function");
  }
  const parameters = paramNodes(tree, functionParts(tree, arrow).paramList);
  if (parameters.length !== 1) {
    return fail(tree, arrow, "a refinement predicate needs one parameter");
  }
  const parameterParts = kidsOf(tree, parameters[0]);
  const nameNode = paramParts(tree, parameters[0]).name;
  const inputName = nameNode === undefined
    ? undefined
    : nameTextOf(tree, nameNode);
  if (inputName === undefined || parameterParts.length !== 1) {
    return fail(
      tree,
      parameters[0],
      "a refinement parameter must be one unannotated name",
    );
  }
  const body = arrowBody(tree, arrow);
  if (body === undefined) {
    return fail(tree, arrow, "a refinement predicate needs a body");
  }
  return compilePredicate({
    tree: tree,
    table: table,
    inputName: inputName,
    inputType: inputType,
  }, body);
}
function compilePredicate(
  context: Context,
  node: NodeId,
): Result<Predicate, PredicateSourceError> {
  const inner = unparen(context.tree, node);
  const kind = kindOf(context.tree, inner);
  if (kind === SyntaxKind.LiteralExpr) {
    const text = nodeText(context.tree, inner);
    if (text === "true") {
      return { ok: true, value: constant(true) };
    }
    if (text === "false") {
      return { ok: true, value: constant(false) };
    }
  }
  if (
    kind === SyntaxKind.UnaryExpr &&
    unaryOperatorOf(context.tree, inner)?.operator === "!"
  ) {
    return fail(context.tree, inner, "a refinement does not support `!`");
  }
  if (kind === SyntaxKind.NameExpr || kind === SyntaxKind.FieldExpr) {
    const path = pathOf(context.tree, inner, context.inputName);
    if (path.ok) {
      const type = typeAtPath(context, path.value, inner);
      if (type.ok && isBooleanType(context.table, type.value)) {
        return { ok: true, value: equalsLiteral(path.value, true) };
      }
    }
  }
  if (kind !== SyntaxKind.BinaryExpr) {
    return fail(
      context.tree,
      inner,
      "a refinement supports Boolean connectives and integer comparisons",
    );
  }
  const operator = operatorOf(context.tree, inner);
  const operands = kidsOf(context.tree, inner);
  if (operands.length !== 2 || operator === undefined) {
    return fail(context.tree, inner, "the refinement expression is incomplete");
  }
  if (operator === "&&" || operator === "||") {
    const left = compilePredicate(context, operands[0]);
    if (!left.ok) {
      return left;
    }
    const right = compilePredicate(context, operands[1]);
    if (!right.ok) {
      return right;
    }
    return {
      ok: true,
      value: operator === "&&"
        ? and([left.value, right.value])
        : or([left.value, right.value]),
    };
  }
  if (
    operator !== "<" && operator !== "<=" && operator !== "===" &&
    operator !== "!==" && operator !== ">=" && operator !== ">"
  ) {
    return fail(
      context.tree,
      inner,
      "a refinement comparison supports only integer addition and subtraction",
    );
  }
  if (operator === "===" || operator === "!==") {
    const discrete = tryCompileDiscreteComparison(
      context,
      operands[0],
      operator,
      operands[1],
    );
    if (discrete !== undefined) {
      return discrete;
    }
  }
  if (
    hasNonIntegerNumericTerm(context, operands[0]) ||
    hasNonIntegerNumericTerm(context, operands[1])
  ) {
    return compileRealComparison(
      context,
      inner,
      operands[0],
      operator,
      operands[1],
    );
  }
  const left = compileLinear(context, operands[0]);
  if (!left.ok) {
    return left;
  }
  const right = compileLinear(context, operands[1]);
  if (!right.ok) {
    return right;
  }
  return compareLinear(context.tree, inner, left.value, operator, right.value);
}
function discreteLiteralOf(
  tree: SyntaxTree,
  node: NodeId,
): string | boolean | undefined {
  const inner = unparen(tree, node);
  if (kindOf(tree, inner) !== SyntaxKind.LiteralExpr) return undefined;
  const value = literalOf(tree, inner);
  return typeof value === "string" || typeof value === "boolean"
    ? value
    : undefined;
}
function tryCompileDiscreteComparison(
  context: Context,
  leftNode: NodeId,
  operator: "===" | "!==",
  rightNode: NodeId,
): Result<Predicate, PredicateSourceError> | undefined {
  const leftLit = discreteLiteralOf(context.tree, leftNode);
  const rightLit = discreteLiteralOf(context.tree, rightNode);
  if (leftLit === undefined && rightLit === undefined) return undefined;
  if (leftLit !== undefined && rightLit !== undefined) {
    return {
      ok: true,
      value: constant(
        operator === "===" ? leftLit === rightLit : leftLit !== rightLit,
      ),
    };
  }
  const targetNode = leftLit === undefined ? leftNode : rightNode;
  const value = leftLit !== undefined ? leftLit : rightLit;
  if (value === undefined) return undefined;
  const path = pathOf(context.tree, targetNode, context.inputName);
  if (!path.ok) return path;
  const type = typeAtPath(context, path.value, targetNode);
  if (!type.ok) return type;
  if (typeof value === "string" && !isStringType(context.table, type.value)) {
    return fail(
      context.tree,
      targetNode,
      "a string comparison requires a `string` value",
    );
  }
  if (
    typeof value === "boolean" && !isBooleanType(context.table, type.value)
  ) {
    return fail(
      context.tree,
      targetNode,
      "a boolean comparison requires a `boolean` value",
    );
  }
  const atom = equalsLiteral(path.value, value);
  return { ok: true, value: operator === "===" ? atom : not(atom) };
}
function hasNonIntegerNumericTerm(context: Context, node: NodeId): boolean {
  const inner = unparen(context.tree, node);
  const kind = kindOf(context.tree, inner);
  if (kind === SyntaxKind.NameExpr || kind === SyntaxKind.FieldExpr) {
    const path = pathOf(context.tree, inner, context.inputName);
    if (!path.ok) return false;
    const type = typeAtPath(context, path.value, inner);
    return type.ok && isNumberType(context.table, type.value) &&
      !isIntegerType(context.table, type.value);
  }
  if (kind === SyntaxKind.UnaryExpr) {
    const operand = kidsOf(context.tree, inner)[0];
    return operand !== undefined && hasNonIntegerNumericTerm(context, operand);
  }
  if (kind === SyntaxKind.BinaryExpr) {
    return kidsOf(context.tree, inner).some((child) =>
      hasNonIntegerNumericTerm(context, child)
    );
  }
  return false;
}
type RealOperand =
  | { readonly kind: "term"; readonly term: Term }
  | { readonly kind: "const"; readonly value: number };
function compileRealComparison(
  context: Context,
  node: NodeId,
  leftNode: NodeId,
  operator: ComparisonOperator,
  rightNode: NodeId,
): Result<Predicate, PredicateSourceError> {
  const left = compileRealOperand(context, leftNode);
  if (!left.ok) return left;
  const right = compileRealOperand(context, rightNode);
  if (!right.ok) return right;
  const built = realComparison(left.value, operator, right.value);
  return built.ok ? built : fail(
    context.tree,
    node,
    "the floating-point comparison is not supported",
  );
}
function compileRealOperand(
  context: Context,
  node: NodeId,
): Result<RealOperand, PredicateSourceError> {
  const inner = unparen(context.tree, node);
  const kind = kindOf(context.tree, inner);
  if (kind === SyntaxKind.LiteralExpr) {
    if (isDurationLiteral(context.tree, inner)) {
      return fail(
        context.tree,
        inner,
        "a floating-point refinement cannot compare duration literals",
      );
    }
    const value = literalOf(context.tree, inner);
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return fail(
        context.tree,
        inner,
        "a refinement needs finite numeric literals",
      );
    }
    return {
      ok: true,
      value: { kind: "const", value: Object.is(value, -0) ? 0 : value },
    };
  }
  if (kind === SyntaxKind.UnaryExpr) {
    if (unaryOperatorOf(context.tree, inner)?.operator === "!") {
      return fail(context.tree, inner, "a refinement does not support `!`");
    }
    const operandNode = kidsOf(context.tree, inner)[0];
    if (operandNode === undefined) {
      return fail(
        context.tree,
        inner,
        "the refinement expression is incomplete",
      );
    }
    const operand = compileRealOperand(context, operandNode);
    if (!operand.ok) return operand;
    if (operand.value.kind !== "const") {
      return fail(
        context.tree,
        inner,
        "a floating-point refinement supports only direct value and constant comparisons",
      );
    }
    const negated = -operand.value.value;
    return {
      ok: true,
      value: { kind: "const", value: Object.is(negated, -0) ? 0 : negated },
    };
  }
  if (kind === SyntaxKind.BinaryExpr) {
    return fail(
      context.tree,
      inner,
      "a floating-point refinement supports only direct value and constant comparisons",
    );
  }
  if (kind === SyntaxKind.CallExpr) {
    const lengthTerm = compileLength(context, inner);
    return lengthTerm.ok
      ? { ok: true, value: { kind: "term", term: lengthTerm.value } }
      : lengthTerm;
  }
  const path = pathOf(context.tree, inner, context.inputName);
  if (!path.ok) return path;
  const type = typeAtPath(context, path.value, inner);
  if (!type.ok) return type;
  if (!isNumberType(context.table, type.value)) {
    return fail(
      context.tree,
      inner,
      "a compared value must have type `int` or `number`",
    );
  }
  return {
    ok: true,
    value: {
      kind: "term",
      term: path.value.length === 0
        ? { kind: "input" }
        : { kind: "field", path: path.value },
    },
  };
}
function compareLinear(
  tree: SyntaxTree,
  node: NodeId,
  left: Linear,
  operator: ComparisonOperator,
  right: Linear,
): Result<Predicate, PredicateSourceError> {
  const difference = addLinear(left, right, -1n);
  const shape = differenceShape(difference);
  if (shape === undefined) {
    return fail(tree, node, "the comparison is not a difference constraint");
  }
  const positive = shape.positive;
  const negative = shape.negative;
  const result = comparison(
    positive,
    difference.offset.toString(),
    operator,
    negative,
    "0",
  );
  return result.ok
    ? result
    : fail(tree, node, "the integer comparison is not supported");
}
function compileLinear(
  context: Context,
  node: NodeId,
): Result<Linear, PredicateSourceError> {
  const inner = unparen(context.tree, node);
  if (kindOf(context.tree, inner) === SyntaxKind.LiteralExpr) {
    if (isDurationLiteral(context.tree, inner)) {
      const millis = literalOf(context.tree, inner);
      if (
        typeof millis === "number" && Number.isSafeInteger(millis) &&
        millis >= 0
      ) {
        return {
          ok: true,
          value: { terms: emptyMap(), offset: bigInteger(millis) },
        };
      }
      return fail(context.tree, inner, "a refinement needs integer literals");
    }
    const text = nodeText(context.tree, inner);
    const decimal = text.length > 0 &&
      [...text].every((character) => character >= "0" && character <= "9");
    if (!decimal) {
      return fail(context.tree, inner, "a refinement needs integer literals");
    }
    return {
      ok: true,
      value: { terms: emptyMap(), offset: bigInteger(text) },
    };
  }
  if (kindOf(context.tree, inner) === SyntaxKind.UnaryExpr) {
    // `-e` reads as `0 - e`.
    if (unaryOperatorOf(context.tree, inner)?.operator === "!") {
      return fail(context.tree, inner, "a refinement does not support `!`");
    }
    const operandNode = kidsOf(context.tree, inner)[0];
    if (operandNode === undefined) {
      return fail(
        context.tree,
        inner,
        "the refinement expression is incomplete",
      );
    }
    const operand = compileLinear(context, operandNode);
    return operand.ok
      ? {
        ok: true,
        value: addLinear({ terms: emptyMap(), offset: 0n }, operand.value, -1n),
      }
      : operand;
  }
  if (kindOf(context.tree, inner) === SyntaxKind.BinaryExpr) {
    const operator = operatorOf(context.tree, inner);
    const operands = kidsOf(context.tree, inner);
    if (operands.length !== 2 || (operator !== "+" && operator !== "-")) {
      return fail(
        context.tree,
        inner,
        "a refinement integer expression supports only `+` and `-`",
      );
    }
    const left = compileLinear(context, operands[0]);
    if (!left.ok) {
      return left;
    }
    const right = compileLinear(context, operands[1]);
    if (!right.ok) {
      return right;
    }
    return {
      ok: true,
      value: addLinear(left.value, right.value, operator === "+" ? 1n : -1n),
    };
  }
  const term = compileTerm(context, inner);
  return term.ok
    ? {
      ok: true,
      value: {
        terms: mapFrom([
          [termKey(term.value), {
            term: term.value,
            coefficient: 1n,
          }] as const,
        ]),
        offset: 0n,
      },
    }
    : term;
}
function compileTerm(
  context: Context,
  node: NodeId,
): Result<Term, PredicateSourceError> {
  if (kindOf(context.tree, node) === SyntaxKind.CallExpr) {
    return compileLength(context, node);
  }
  const path = pathOf(context.tree, node, context.inputName);
  if (!path.ok) {
    return path;
  }
  const type = typeAtPath(context, path.value, node);
  if (!type.ok) {
    return type;
  }
  if (!isIntegerType(context.table, type.value)) {
    return fail(
      context.tree,
      node,
      "a compared value must have type `int` or `number`",
    );
  }
  return {
    ok: true,
    value: path.value.length === 0
      ? { kind: "input" }
      : { kind: "field", path: path.value },
  };
}
function compileLength(
  context: Context,
  node: NodeId,
): Result<Term, PredicateSourceError> {
  const parts = kidsOf(context.tree, node);
  const callee = parts[0];
  const args = parts[1];
  if (
    callee === undefined || args === undefined ||
    kindOf(context.tree, callee) !== SyntaxKind.NameExpr ||
    nodeText(context.tree, callee) !== "len"
  ) {
    return fail(
      context.tree,
      node,
      "a refinement supports only the `len` call",
    );
  }
  const arguments_ = kidsOf(context.tree, args);
  if (arguments_.length !== 1) {
    return fail(context.tree, node, "`len` needs one input or field path");
  }
  const path = pathOf(context.tree, arguments_[0], context.inputName);
  if (!path.ok) {
    return path;
  }
  const type = typeAtPath(context, path.value, arguments_[0]);
  if (!type.ok) {
    return type;
  }
  if (!hasLength(context.table, type.value)) {
    return fail(context.tree, arguments_[0], "`len` needs a string or array");
  }
  return {
    ok: true,
    value: { kind: "length", path: path.value, unit: "utf16" },
  };
}
function pathOf(
  tree: SyntaxTree,
  node: NodeId,
  inputName: string,
): Result<readonly string[], PredicateSourceError> {
  const inner = unparen(tree, node);
  if (kindOf(tree, inner) === SyntaxKind.NameExpr) {
    return nodeText(tree, inner) === inputName
      ? { ok: true, value: [] }
      : fail(tree, inner, "a refinement can read only its input parameter");
  }
  if (kindOf(tree, inner) !== SyntaxKind.FieldExpr) {
    return fail(tree, inner, "a refinement term must be an input field path");
  }
  const access = memberAccessParts(tree, inner);
  const base = access.base;
  const fieldNode = access.member;
  const field = fieldNode === undefined
    ? undefined
    : nameTextOf(tree, fieldNode);
  if (base === undefined || field === undefined) {
    return fail(tree, inner, "the refinement field path is incomplete");
  }
  const prefix = pathOf(tree, base, inputName);
  return prefix.ok ? { ok: true, value: [...prefix.value, field] } : prefix;
}
function typeAtPath(
  context: Context,
  path: readonly string[],
  node: NodeId,
): Result<TypeRef, PredicateSourceError> {
  let current = context.inputType;
  for (const name of path) {
    const type = context.table.node(context.table.unfold(current));
    if (type.kind !== "record") {
      return fail(
        context.tree,
        node,
        `the path reaches non-record field \`${name}\``,
      );
    }
    const field = type.fields.find((candidate) => candidate.name === name);
    if (field === undefined) {
      return fail(context.tree, node, `the input has no field \`${name}\``);
    }
    if (field.optional) {
      return fail(context.tree, node, `the field \`${name}\` must be required`);
    }
    current = field.type;
  }
  return { ok: true, value: current };
}
function hasLength(table: TypeTable, ref: TypeRef): boolean {
  const node = table.node(table.unfold(ref));
  if (node.kind === "array") {
    return true;
  }
  if (node.kind === "primitive") {
    return node.name === "string";
  }
  if (node.kind === "literal") {
    return typeof node.value === "string";
  }
  return node.kind === "union" &&
    node.members.every((member) => hasLength(table, member));
}
function fail<T>(
  tree: SyntaxTree,
  node: NodeId,
  message: string,
): Result<T, PredicateSourceError> {
  return {
    ok: false,
    error: { message: message, span: nodeSpan(tree, node) },
  };
}
