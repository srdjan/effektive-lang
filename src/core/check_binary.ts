// Operator typing for binary expressions. These functions are pure: they read
// the type table and decide the result type of an operator and whether the
// operands fit. `BodyChecker.binary` checks the operands, reports a mismatch,
// and records the node.
import { isErrorId, isTypeId, type ModuleName } from "./ids.ts";
import { DURATION_ID, INSTANT_ID, isClosedUnitId, type TypeId } from "./ir.ts";
import { flattenIdentityMembers } from "./patterns.ts";
import {
  type ArithmeticOperator,
  type BinaryOperator,
  isArithmeticOperator,
} from "./syntax_queries.ts";
import { dataOnly, type TypeRef, type TypeTable } from "./types.ts";
import { indices } from "./runtime.ts";
type TypeMatch = boolean;
function isError(table: TypeTable, ref: TypeRef): boolean {
  return table.node(ref).kind === "error";
}
/**
 * The identity id when the type, after transparent aliases, is an identity
 * over `int` or `number`. An identity over a literal union is not numeric.
 */
function numericIdentity(table: TypeTable, ref: TypeRef): TypeId | undefined {
  const node = table.node(table.unfoldTransparent(ref));
  if (node.kind !== "named" || isErrorId(node.id)) {
    return undefined;
  }
  const id = node.id;
  if (table.isSecret(id)) {
    return undefined;
  }
  const base = table.identityBaseOf(id);
  if (base === undefined) {
    return undefined;
  }
  const baseNode = table.node(table.unfold(base));
  return baseNode.kind === "primitive" &&
      (baseNode.name === "int" || baseNode.name === "number")
    ? id
    : undefined;
}
/** The identity id when both operands have one numeric identity. */
function sharedNumericIdentity(
  table: TypeTable,
  left: TypeRef,
  right: TypeRef,
): TypeId | undefined {
  const shared = numericIdentity(table, left);
  return shared !== undefined && shared === numericIdentity(table, right)
    ? shared
    : undefined;
}
/**
 * The identity id when exactly one operand is a numeric identity and the other
 * operand is unnamed and fits the body of that identity (NI25).
 */
function adoptedNumericIdentity(
  table: TypeTable,
  module: string,
  left: TypeRef,
  right: TypeRef,
): TypeId | undefined {
  const l = numericIdentity(table, left);
  const r = numericIdentity(table, right);
  if (l !== undefined && r !== undefined) {
    return undefined;
  }
  const named = l ?? r;
  if (named === undefined) {
    return undefined;
  }
  const unnamed = l === undefined ? left : right;
  if (table.node(table.unfoldTransparent(unnamed)).kind === "named") {
    return undefined;
  }
  const body = table.identityBaseOf(named);
  return body !== undefined &&
      table.isAssignableIn(module, unnamed, table.unfold(body))
    ? named
    : undefined;
}
/**
 * The identity id when the type, after transparent aliases, is an unrefined
 * identity over `string`.
 */
function stringIdentity(table: TypeTable, ref: TypeRef): TypeId | undefined {
  const node = table.node(table.unfoldTransparent(ref));
  if (node.kind !== "named" || isErrorId(node.id)) {
    return undefined;
  }
  const id = node.id;
  if (table.isSecret(id) || table.predicateOf(id) !== undefined) {
    return undefined;
  }
  const base = table.identityBaseOf(id);
  if (base === undefined) {
    return undefined;
  }
  const baseNode = table.node(table.unfold(base));
  return baseNode.kind === "primitive" && baseNode.name === "string"
    ? id
    : undefined;
}
/** The identity id when both operands have one unrefined string identity. */
function sharedStringIdentity(
  table: TypeTable,
  left: TypeRef,
  right: TypeRef,
): TypeId | undefined {
  const shared = stringIdentity(table, left);
  return shared !== undefined && shared === stringIdentity(table, right)
    ? shared
    : undefined;
}
/**
 * The identity id when exactly one operand is an unrefined string identity and
 * the other operand is unnamed and fits `string`.
 */
function adoptedStringIdentity(
  table: TypeTable,
  module: string,
  left: TypeRef,
  right: TypeRef,
): TypeId | undefined {
  const l = stringIdentity(table, left);
  const r = stringIdentity(table, right);
  if (l !== undefined && r !== undefined) {
    return undefined;
  }
  const named = l ?? r;
  if (named === undefined) {
    return undefined;
  }
  const unnamed = l === undefined ? left : right;
  if (table.node(table.unfoldTransparent(unnamed)).kind === "named") {
    return undefined;
  }
  const body = table.identityBaseOf(named);
  return body !== undefined &&
      table.isAssignableIn(module, unnamed, table.unfold(body))
    ? named
    : undefined;
}
export function isBoolean(
  table: TypeTable,
  module: ModuleName,
  ref: TypeRef,
): TypeMatch {
  return table.isAssignableIn(module, ref, table.boolean) &&
    !isError(table, ref) && ref !== table.never;
}
/** The comparison class of a type: a primitive name or an identity. */
function comparisonClass(table: TypeTable, ref: TypeRef): string | undefined {
  const members = flattenIdentityMembers(table, ref);
  let found: string | undefined;
  for (const member of members) {
    const node = table.node(member);
    let current: string | undefined;
    if (node.kind === "literal") {
      current = typeof node.value;
    } else if (node.kind === "primitive") {
      if (node.name === "int" || node.name === "number") {
        current = "number";
      } else if (node.name === "string" || node.name === "boolean") {
        current = node.name;
      }
    } else if (
      node.kind === "named" && !isErrorId(node.id) && !table.isSecret(node.id)
    ) {
      const base = table.identityBaseOf(node.id);
      if (base !== undefined && comparisonClass(table, base) !== undefined) {
        current = `identity:${node.id}`;
      }
    }
    if (current === undefined) {
      return undefined;
    }
    if (found !== undefined && found !== current) {
      return undefined;
    }
    found = current;
  }
  return found;
}
const IDENTITY_CLASS = "identity:";
/** The class of the base of an identity class, or undefined for another class. */
function baseClass(table: TypeTable, cls: string): string | undefined {
  if (!cls.startsWith(IDENTITY_CLASS)) {
    return undefined;
  }
  const id = cls.slice(IDENTITY_CLASS.length);
  if (!isTypeId(id) || table.isSecret(id)) {
    return undefined;
  }
  const base = table.identityBaseOf(id);
  return base === undefined ? undefined : comparisonClass(table, base);
}
/** The class and the classes of its bases, as far as widening reaches. */
function classChain(table: TypeTable, cls: string): readonly string[] {
  const chain = [cls];
  let next = baseClass(table, cls);
  for (const _index of indices(table.size())) {
    if (next === undefined) {
      break;
    }
    if (chain.includes(next)) {
      break;
    }
    chain[chain.length] = next;
    next = baseClass(table, next);
  }
  return chain;
}
function compatibleClasses(table: TypeTable, l: string, r: string): boolean {
  return classChain(table, l).includes(r) || classChain(table, r).includes(l);
}
function isNumericClass(table: TypeTable, cls: string): boolean {
  return classChain(table, cls).includes("number");
}
function isStringClass(table: TypeTable, cls: string): boolean {
  return classChain(table, cls).includes("string");
}
/** Whether a type has a total order that `<` accepts: a number or a string class. */
export function isOrderable(table: TypeTable, ref: TypeRef): TypeMatch {
  const cls = comparisonClass(table, ref);
  return cls !== undefined &&
    (isNumericClass(table, cls) || isStringClass(table, cls));
}
/** The closed unit class in `cls` or its nominal base chain, if any. */
function closedUnitOfClass(
  table: TypeTable,
  cls: string | undefined,
): string | undefined {
  if (cls === undefined) return undefined;
  return classChain(table, cls).find((entry) =>
    entry.startsWith(IDENTITY_CLASS) &&
    isClosedUnitId(entry.slice(IDENTITY_CLASS.length))
  );
}
/** A closed unit type compares only with a value of the same closed unit type. */
function closedUnitsDiffer(
  table: TypeTable,
  l: string | undefined,
  r: string | undefined,
): boolean {
  const lu = closedUnitOfClass(table, l);
  const ru = closedUnitOfClass(table, r);
  return (lu !== undefined || ru !== undefined) && lu !== ru;
}
/**
 * An operand of a unit rule: the id of a closed unit type, or `integral` for a
 * type that fits `int`, or `numeric` for a type that fits `int` or `number`.
 */
type UnitOperand = TypeId | "integral" | "numeric";
/**
 * The outcome of a unit rule: the id of a closed unit type, `number`, a
 * `mismatch`, or `general` when the general class rules decide.
 */
type UnitOutcome = TypeId | "number" | "mismatch" | "general";
type UnitRule = {
  readonly operator: ArithmeticOperator;
  readonly left: UnitOperand;
  readonly right: UnitOperand;
  readonly result: UnitOutcome;
};
type UnitArithmetic = {
  readonly unit: TypeId;
  /** The first rule that fits both operands decides. */
  readonly rules: readonly UnitRule[];
  /** The outcome when an operand is the unit and no rule fits. */
  readonly otherwise: UnitOutcome;
};
/**
 * The arithmetic of the closed units. A table runs in order, and the first
 * table with a unit operand decides. `Instant - Instant` is a `Duration`, and
 * an `Instant` moves by a `Duration`. A bare number has no unit, so
 * `Duration + int` and `Duration - int` do not fit.
 */
const UNIT_ARITHMETIC: readonly UnitArithmetic[] = [
  {
    unit: INSTANT_ID,
    rules: [
      {
        operator: "-",
        left: INSTANT_ID,
        right: INSTANT_ID,
        result: DURATION_ID,
      },
      {
        operator: "+",
        left: INSTANT_ID,
        right: DURATION_ID,
        result: INSTANT_ID,
      },
      {
        operator: "+",
        left: DURATION_ID,
        right: INSTANT_ID,
        result: INSTANT_ID,
      },
      {
        operator: "-",
        left: INSTANT_ID,
        right: DURATION_ID,
        result: INSTANT_ID,
      },
    ],
    otherwise: "mismatch",
  },
  {
    unit: DURATION_ID,
    rules: [
      {
        operator: "+",
        left: DURATION_ID,
        right: DURATION_ID,
        result: DURATION_ID,
      },
      {
        operator: "-",
        left: DURATION_ID,
        right: DURATION_ID,
        result: DURATION_ID,
      },
      {
        operator: "*",
        left: DURATION_ID,
        right: DURATION_ID,
        result: "general",
      },
      {
        operator: "/",
        left: DURATION_ID,
        right: DURATION_ID,
        result: "number",
      },
      {
        operator: "+",
        left: DURATION_ID,
        right: "numeric",
        result: "mismatch",
      },
      {
        operator: "+",
        left: "numeric",
        right: DURATION_ID,
        result: "mismatch",
      },
      {
        operator: "-",
        left: DURATION_ID,
        right: "numeric",
        result: "mismatch",
      },
      {
        operator: "-",
        left: "numeric",
        right: DURATION_ID,
        result: "mismatch",
      },
      {
        operator: "%",
        left: DURATION_ID,
        right: DURATION_ID,
        result: "mismatch",
      },
      {
        operator: "%",
        left: DURATION_ID,
        right: "numeric",
        result: "mismatch",
      },
      {
        operator: "%",
        left: "numeric",
        right: DURATION_ID,
        result: "mismatch",
      },
      {
        operator: "*",
        left: DURATION_ID,
        right: "integral",
        result: DURATION_ID,
      },
      {
        operator: "*",
        left: "integral",
        right: DURATION_ID,
        result: DURATION_ID,
      },
      {
        operator: "/",
        left: DURATION_ID,
        right: "integral",
        result: DURATION_ID,
      },
    ],
    otherwise: "general",
  },
];
function isUnit(table: TypeTable, ref: TypeRef, unit: TypeId): boolean {
  let current = table.unfoldTransparent(ref);
  for (const _step of indices(table.size() + 1)) {
    const node = table.node(current);
    if (node.kind !== "named") return false;
    if (node.id === unit) return true;
    if (isErrorId(node.id) || table.isSecret(node.id)) return false;
    const base = table.nominalBodyOf(node.id);
    if (base === undefined) return false;
    current = table.unfoldTransparent(base);
  }
  return false;
}
function fitsUnitOperand(
  table: TypeTable,
  module: string,
  operand: UnitOperand,
  ref: TypeRef,
): boolean {
  if (operand === "integral") {
    return table.isAssignableIn(module, ref, table.int);
  }
  if (operand === "numeric") {
    return table.isAssignableIn(module, ref, table.number);
  }
  return isUnit(table, ref, operand);
}
/**
 * The arithmetic of the closed units, or undefined when the general rules
 * decide.
 */
function unitArithmetic(
  table: TypeTable,
  module: string,
  operator: ArithmeticOperator,
  left: TypeRef,
  right: TypeRef,
): OperatorResult | undefined {
  for (const row of UNIT_ARITHMETIC) {
    if (!isUnit(table, left, row.unit) && !isUnit(table, right, row.unit)) {
      continue;
    }
    const rule = row.rules.find((candidate) =>
      candidate.operator === operator &&
      fitsUnitOperand(table, module, candidate.left, left) &&
      fitsUnitOperand(table, module, candidate.right, right)
    );
    const outcome = rule?.result ?? row.otherwise;
    if (outcome === "general") {
      return undefined;
    }
    if (outcome === "mismatch") {
      return { type: table.error, mismatch: true };
    }
    if (outcome === "number") {
      return { type: table.number, mismatch: false };
    }
    return { type: table.named(outcome), mismatch: false };
  }
  return undefined;
}
/** The result type of a binary operator, and whether the operands do not fit it. */
type OperatorResult = {
  readonly type: TypeRef;
  readonly mismatch: boolean;
  readonly sealed?: TypeId;
};
export function operatorResult(
  table: TypeTable,
  module: ModuleName,
  operator: BinaryOperator,
  left: TypeRef,
  right: TypeRef,
): OperatorResult {
  if (operator === "&&" || operator === "||") {
    const mismatch = !hasErrorOperand(table, left, right) &&
      !(isBoolean(table, module, left) && isBoolean(table, module, right));
    return { type: table.boolean, mismatch: mismatch };
  }
  if (
    operator === "<" || operator === "<=" || operator === ">" ||
    operator === ">="
  ) {
    return orderingResult(table, left, right);
  }
  if (operator === "===" || operator === "!==") {
    return equalityResult(table, module, left, right);
  }
  if (isArithmeticOperator(operator)) {
    return arithmeticResult(table, module, operator, left, right);
  }
  const unreachable: never = operator;
  return unreachable;
}

function hasErrorOperand(
  table: TypeTable,
  left: TypeRef,
  right: TypeRef,
): boolean {
  return isError(table, left) || isError(table, right);
}

/** The result of `<`, `<=`, `>`, and `>=`: the comparison classes decide, because an identity widens to its base. */
function orderingResult(
  table: TypeTable,
  left: TypeRef,
  right: TypeRef,
): OperatorResult {
  const l = comparisonClass(table, left);
  const r = comparisonClass(table, right);
  const mismatch = !hasErrorOperand(table, left, right) &&
    (closedUnitsDiffer(table, l, r) ||
      !(l !== undefined && r !== undefined &&
        compatibleClasses(table, l, r) &&
        isNumericClass(table, l) && isNumericClass(table, r)));
  return { type: table.boolean, mismatch: mismatch };
}

/** The result of `===` and `!==`: primitive classes or compatible `dataOnly` structures. */
function equalityResult(
  table: TypeTable,
  module: ModuleName,
  left: TypeRef,
  right: TypeRef,
): OperatorResult {
  if (hasErrorOperand(table, left, right)) {
    return { type: table.boolean, mismatch: false };
  }
  if (table.containsSecret(left) || table.containsSecret(right)) {
    return { type: table.boolean, mismatch: true };
  }
  const l = comparisonClass(table, left);
  const r = comparisonClass(table, right);
  if (l !== undefined && r !== undefined) {
    const mismatch = !compatibleClasses(table, l, r) ||
      closedUnitsDiffer(table, l, r);
    return { type: table.boolean, mismatch: mismatch };
  }
  const structural = dataOnly(table, left, "schema", false) &&
    dataOnly(table, right, "schema", false) &&
    (table.isEqualityCompatibleIn(module, left, right) ||
      table.isEqualityCompatibleIn(module, right, left));
  return { type: table.boolean, mismatch: !structural };
}

/** The result of `+`, `-`, `*`, `/`, and `%`. */
function arithmeticResult(
  table: TypeTable,
  module: ModuleName,
  operator: ArithmeticOperator,
  left: TypeRef,
  right: TypeRef,
): OperatorResult {
  // An error operand hides whether the result is int or number.
  if (hasErrorOperand(table, left, right)) {
    return { type: table.error, mismatch: false };
  }
  const sealed = table.foreignSealedOf(module, left) ??
    table.foreignSealedOf(module, right);
  if (sealed !== undefined) {
    return { type: table.error, mismatch: false, sealed: sealed };
  }
  // A bare number has no unit, and a widened operand needs no shared class.
  const unit = unitArithmetic(table, module, operator, left, right);
  if (unit !== undefined) {
    return unit;
  }
  const l = comparisonClass(table, left);
  const r = comparisonClass(table, right);
  if (l === undefined || r === undefined || !compatibleClasses(table, l, r)) {
    return { type: table.error, mismatch: true };
  }
  if (operator === "+" || operator === "-") {
    const shared = sharedNumericIdentity(table, left, right);
    if (shared !== undefined) {
      return { type: table.named(shared), mismatch: false };
    }
  }
  // One named operand and one unnamed operand that fits its body: the
  // result keeps the name, in either operand order.
  if (operator !== "/") {
    const named = adoptedNumericIdentity(table, module, left, right);
    if (named !== undefined) {
      return { type: table.named(named), mismatch: false };
    }
  }
  if (isNumericClass(table, l)) {
    const integral = operator !== "/" &&
      table.isAssignableIn(module, left, table.int) &&
      table.isAssignableIn(module, right, table.int);
    return {
      type: integral ? table.int : table.number,
      mismatch: false,
    };
  }
  if (operator === "+" && isStringClass(table, l) && isStringClass(table, r)) {
    const shared = sharedStringIdentity(table, left, right);
    if (shared !== undefined) {
      return { type: table.named(shared), mismatch: false };
    }
    const adopted = adoptedStringIdentity(table, module, left, right);
    if (adopted !== undefined) {
      return { type: table.named(adopted), mismatch: false };
    }
    return { type: table.string, mismatch: false };
  }
  return { type: table.error, mismatch: true };
}
