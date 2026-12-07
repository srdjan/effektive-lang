// Syntax queries shared by indexing, checking and lowering. They depend only
// on the lossless tree and lexer, never on checker state or inferred types.

import {
  type ContextualWord,
  isDurationText,
  numberValue,
  TokenKind,
  tokenKind,
} from "./lex.ts";
import { indices } from "./runtime.ts";
import {
  childrenOf,
  decodeString,
  kindOf,
  type NodeId,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";

export type QueryMatch = boolean;
export type QueryText = string;
export type OptionalQueryText = QueryText | undefined;
export type LiteralValue = string | number | boolean | null | undefined;

const TYPE_KINDS: readonly SyntaxKind[] = [
  SyntaxKind.NamedType,
  SyntaxKind.EffectType,
  SyntaxKind.StreamType,
  SyntaxKind.SinkType,
  SyntaxKind.SchemaType,
  SyntaxKind.LayerType,
  SyntaxKind.LiteralType,
  SyntaxKind.RecordType,
  SyntaxKind.TupleType,
  SyntaxKind.ArrayType,
  SyntaxKind.UnionType,
  SyntaxKind.FunctionType,
  SyntaxKind.ParenType,
];

export function isTypeKind(kind: SyntaxKind): QueryMatch {
  return TYPE_KINDS.includes(kind);
}

/** The lexer kind of a Token node, or undefined for any other node. */
export function tokenKindOf(
  tree: SyntaxTree,
  node: NodeId,
): TokenKind | undefined {
  return kindOf(tree, node) === SyntaxKind.Token
    ? tokenKind(tree.lexed.kinds[tree.tokens[node]])
    : undefined;
}

function isWordToken(
  tree: SyntaxTree,
  node: NodeId | undefined,
  word: ContextualWord,
): boolean {
  return node !== undefined && tokenKindOf(tree, node) === TokenKind.Ident &&
    nodeText(tree, node) === word;
}

/** The index of the leading word child of a node: the first child, or the one after `export`. */
function headIndex(tree: SyntaxTree, children: Uint32Array): number {
  return tokenKindOf(tree, children[0]) === TokenKind.KwExport ? 1 : 0;
}

/**
 * True when the parser wrote the contextual modifier `word` as the leading
 * word token of `node`: the first child, or the one after `export`. The check
 * reads the word token the parser wrote, and nothing else about the node.
 */
export function hasModifier(
  tree: SyntaxTree,
  node: NodeId,
  word: ContextualWord,
): QueryMatch {
  const children = childrenOf(tree, node);
  return isWordToken(tree, children[headIndex(tree, children)], word);
}

/**
 * True for `opaque type`: the leading word token `opaque` is followed by the
 * word token `type`. After `opaque` without `type`, the parser writes a Missing
 * node and the declaration is not opaque.
 */
export function isOpaqueTypeDecl(
  tree: SyntaxTree,
  decl: NodeId,
): QueryMatch {
  const children = childrenOf(tree, decl);
  const head = headIndex(tree, children);
  return isWordToken(tree, children[head], "opaque") &&
    isWordToken(tree, children[head + 1], "type");
}

/** The text of a Name node, or undefined when the parser did not read an identifier. */
export function nameTextOf(
  tree: SyntaxTree,
  nameNode: NodeId,
): OptionalQueryText {
  const first = childrenOf(tree, nameNode)[0];
  if (first === undefined || tokenKindOf(tree, first) !== TokenKind.Ident) {
    return undefined;
  }
  return nodeText(tree, first);
}

export type BinaryOperator =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "==="
  | "!=="
  | "<"
  | "<="
  | ">"
  | ">="
  | "&&"
  | "||";

/** The operators of the arithmetic class: `+ - * / %`. */
export type ArithmeticOperator = "+" | "-" | "*" | "/" | "%";

export function isArithmeticOperator(
  operator: BinaryOperator | undefined,
): operator is ArithmeticOperator {
  return operator === "+" || operator === "-" || operator === "*" ||
    operator === "/" || operator === "%";
}

function binaryOperator(kind: TokenKind): BinaryOperator | undefined {
  if (kind === TokenKind.Plus) return "+";
  if (kind === TokenKind.Minus) return "-";
  if (kind === TokenKind.Star) return "*";
  if (kind === TokenKind.Slash) return "/";
  if (kind === TokenKind.Percent) return "%";
  if (kind === TokenKind.EqEqEq) return "===";
  if (kind === TokenKind.BangEqEq) return "!==";
  if (kind === TokenKind.Lt) return "<";
  if (kind === TokenKind.LtEq) return "<=";
  if (kind === TokenKind.Gt) return ">";
  if (kind === TokenKind.GtEq) return ">=";
  if (kind === TokenKind.AmpAmp) return "&&";
  return kind === TokenKind.PipePipe ? "||" : undefined;
}

/** Child nodes of a node that are not tokens or Missing nodes. */
export function kidsOf(tree: SyntaxTree, node: NodeId): NodeId[] {
  const result: NodeId[] = [];
  for (const child of childrenOf(tree, node)) {
    const kind = kindOf(tree, child);
    if (kind !== SyntaxKind.Token && kind !== SyntaxKind.Missing) {
      result[result.length] = child;
    }
  }
  return result;
}

/** Child nodes of a node that have the given kind. */
export function kidsOfKind(
  tree: SyntaxTree,
  node: NodeId,
  kind: SyntaxKind,
): NodeId[] {
  return kidsOf(tree, node).filter((k) => kindOf(tree, k) === kind);
}

/**
 * Strips nested parenthesis expressions. A parenthesis without an inner node,
 * such as `(` with a Missing child, stays as the result.
 */
export function unparen(tree: SyntaxTree, node: NodeId): NodeId {
  let current = node;
  for (const _index of indices(tree.count)) {
    if (kindOf(tree, current) !== SyntaxKind.ParenExpr) return current;
    const inner = kidsOf(tree, current)[0];
    if (inner === undefined) return current;
    current = inner;
  }
  return current;
}

/** The source text of the Number token of a literal node, if it has one. */
export function numberTextOf(
  tree: SyntaxTree,
  node: NodeId,
): OptionalQueryText {
  for (const child of childrenOf(tree, node)) {
    if (tokenKindOf(tree, child) !== TokenKind.Number) continue;
    return nodeText(tree, child);
  }
  return undefined;
}

/** True when the literal node is a Number token with a duration suffix. */
export function isDurationLiteral(
  tree: SyntaxTree,
  node: NodeId,
): QueryMatch {
  const text = numberTextOf(tree, node);
  return text !== undefined && isDurationText(text);
}

/**
 * The value of a literal node. A pattern literal can start with `-`, which
 * negates a number that has no duration suffix. Any other `-` form has no value.
 */
export function literalOf(
  tree: SyntaxTree,
  node: NodeId,
): LiteralValue {
  let negative = false;
  for (const child of childrenOf(tree, node)) {
    const kind = tokenKindOf(tree, child);
    if (kind === undefined) continue;
    const text = nodeText(tree, child);
    if (kind === TokenKind.Minus) {
      negative = true;
      continue;
    }
    if (negative && (kind !== TokenKind.Number || isDurationText(text))) {
      return undefined;
    }
    if (kind === TokenKind.String) return decodeString(text);
    if (kind === TokenKind.Number) {
      const value = numberValue(text);
      if (!Number.isFinite(value)) return undefined;
      return negative ? 0 - value : value;
    }
    if (kind === TokenKind.KwTrue) return true;
    if (kind === TokenKind.KwFalse) return false;
    if (kind === TokenKind.KwNull) return null;
  }
  return undefined;
}

export function operatorOf(
  tree: SyntaxTree,
  node: NodeId,
): BinaryOperator | undefined {
  for (const child of childrenOf(tree, node)) {
    const kind = tokenKindOf(tree, child);
    if (kind === undefined) continue;
    const operator = binaryOperator(kind);
    if (operator !== undefined) return operator;
  }
  return undefined;
}

type UnaryOperator = "-" | "!";

/** The operator and its token node of a unary expression. The parser puts the operator first. */
export function unaryOperatorOf(
  tree: SyntaxTree,
  node: NodeId,
): { readonly operator: UnaryOperator; readonly token: NodeId } | undefined {
  const token = childrenOf(tree, node)[0];
  if (token === undefined) return undefined;
  const kind = tokenKindOf(tree, token);
  if (kind === TokenKind.Minus) return { operator: "-", token: token };
  if (kind === TokenKind.Bang) return { operator: "!", token: token };
  return undefined;
}

/** The last arrow child outside its parameters, clauses and result type. */
export function arrowBody(tree: SyntaxTree, node: NodeId): NodeId | undefined {
  return kidsOf(tree, node).filter((child) => {
    const kind = kindOf(tree, child);
    return kind !== SyntaxKind.ParamList && kind !== SyntaxKind.FailsClause &&
      kind !== SyntaxKind.WithClause && !isTypeKind(kind);
  }).pop();
}

/** The `=>` or `~>` token of an arrow expression, or undefined when the source is broken. */
export function arrowTokenOf(
  tree: SyntaxTree,
  arrow: NodeId,
): NodeId | undefined {
  return [...childrenOf(tree, arrow)].find((child) => {
    const text = nodeText(tree, child);
    return text === "=>" || text === "~>";
  });
}

/** The body of `node` when it is an arrow inside any parentheses, else `node`. An arrow without a body gives undefined. */
export function arrowBodyOrSelf(
  tree: SyntaxTree,
  node: NodeId,
): NodeId | undefined {
  const unwrapped = unparen(tree, node);
  return kindOf(tree, unwrapped) === SyntaxKind.ArrowExpr
    ? arrowBody(tree, unwrapped)
    : node;
}

/**
 * The parts of a function-shaped node (an arrow, a function type, a method, a
 * signature): its parameter list, its first type child, and its `fails` and
 * `with` clauses. Each part is undefined when the parser wrote none.
 */
type FunctionParts = {
  readonly paramList: NodeId | undefined;
  readonly result: NodeId | undefined;
  readonly fails: NodeId | undefined;
  readonly uses: NodeId | undefined;
};

export function functionParts(tree: SyntaxTree, node: NodeId): FunctionParts {
  const kids = kidsOf(tree, node);
  function first(kind: SyntaxKind): NodeId | undefined {
    return kids.find((kid) => kindOf(tree, kid) === kind);
  }
  return {
    paramList: first(SyntaxKind.ParamList),
    result: kids.find((kid) => isTypeKind(kindOf(tree, kid))),
    fails: first(SyntaxKind.FailsClause),
    uses: first(SyntaxKind.WithClause),
  };
}

/** The Param nodes of a parameter list, or none when the list is absent. */
export function paramNodes(
  tree: SyntaxTree,
  paramList: NodeId | undefined,
): NodeId[] {
  return paramList === undefined
    ? []
    : kidsOf(tree, paramList).filter((kid) =>
      kindOf(tree, kid) === SyntaxKind.Param
    );
}

/** The name node and the first other child (the written type) of a Param node. */
type ParamParts = {
  readonly name: NodeId | undefined;
  readonly type: NodeId | undefined;
};

export function paramParts(tree: SyntaxTree, param: NodeId): ParamParts {
  const pieces = kidsOf(tree, param);
  const name = pieces.find((piece) => kindOf(tree, piece) === SyntaxKind.Name);
  return { name: name, type: pieces.find((piece) => piece !== name) };
}

/** The base expression and the member Name node of a FieldExpr. */
type MemberAccessParts = {
  readonly base: NodeId | undefined;
  readonly member: NodeId | undefined;
};

export function memberAccessParts(
  tree: SyntaxTree,
  node: NodeId,
): MemberAccessParts {
  const kids = kidsOf(tree, node);
  return {
    base: kids[0],
    member: kids.find((kid, index) =>
      index > 0 && kindOf(tree, kid) === SyntaxKind.Name
    ),
  };
}

/** The label, label node, and value node of a record field. The value is absent in a shorthand field. */
export type RecordFieldParts = {
  readonly label: string;
  readonly labelNode: NodeId;
  readonly value: NodeId | undefined;
};

/** Undefined when the node is not a RecordField or ShorthandField, or its label has no identifier. */
export function recordFieldParts(
  tree: SyntaxTree,
  field: NodeId,
): RecordFieldParts | undefined {
  const kind = kindOf(tree, field);
  if (kind !== SyntaxKind.RecordField && kind !== SyntaxKind.ShorthandField) {
    return undefined;
  }
  const kids = kidsOf(tree, field);
  const labelNode = kids.find((kid) => kindOf(tree, kid) === SyntaxKind.Name);
  if (labelNode === undefined) return undefined;
  const label = nameTextOf(tree, labelNode);
  if (label === undefined) return undefined;
  return {
    label: label,
    labelNode: labelNode,
    value: kind === SyntaxKind.ShorthandField
      ? undefined
      : kids.find((kid) => kid !== labelNode),
  };
}

/** The argument nodes of the first ArgList child of a call or a pipe stage. */
export function argNodes(tree: SyntaxTree, node: NodeId): NodeId[] {
  const list = kidsOf(tree, node).find((kid) =>
    kindOf(tree, kid) === SyntaxKind.ArgList
  );
  return list === undefined ? [] : kidsOf(tree, list);
}

/** The left value of a PipeExpr and its first PipeStage child. */
type PipeParts = {
  readonly left: NodeId | undefined;
  readonly stage: NodeId | undefined;
};

export function pipeParts(tree: SyntaxTree, node: NodeId): PipeParts {
  const kids = kidsOf(tree, node);
  return {
    left: kids[0],
    stage: kids.find((kid) => kindOf(tree, kid) === SyntaxKind.PipeStage),
  };
}

/** The qualified callee name of a PipeStage and its written arguments. The left value is not among them. */
type StageParts = {
  readonly callee: NodeId | undefined;
  readonly args: readonly NodeId[];
};

export function stageParts(tree: SyntaxTree, stage: NodeId): StageParts {
  return {
    callee: kidsOf(tree, stage).find((kid) =>
      kindOf(tree, kid) === SyntaxKind.QualifiedName
    ),
    args: argNodes(tree, stage),
  };
}

/** The last declaration child outside its binding name and type annotation. */
export function initOf(
  tree: SyntaxTree,
  node: NodeId,
  nameNode: NodeId | undefined,
): NodeId | undefined {
  return kidsOf(tree, node).filter((child) =>
    child !== nameNode && !isTypeKind(kindOf(tree, child))
  ).pop();
}

const PATTERN_KINDS: readonly SyntaxKind[] = [
  SyntaxKind.WildcardPattern,
  SyntaxKind.LiteralPattern,
  SyntaxKind.NamePattern,
  SyntaxKind.CtorPattern,
  SyntaxKind.RecordPattern,
];

export function isPatternKind(kind: SyntaxKind): QueryMatch {
  return PATTERN_KINDS.includes(kind);
}
