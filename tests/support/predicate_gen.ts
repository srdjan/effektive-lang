// @light-fp adapter
// Generators and brute-force evaluators for the predicate property tests.
//
// A generated predicate ranges over the integers x, y, and z, each in the
// domain -3 .. 3. `evaluate` is the independent oracle: it reads a predicate
// on one assignment, and `truthTable` reads it on the whole domain. The other
// generators draw decimal strings, linear forms, terms, and the text of an
// integer `where` clause.
//
// The draw order of `generate` is part of the contract. The seeds and the
// literal counts of `tests/predicates_property_test.ts` depend on it.

import {
  and,
  comparison,
  type ComparisonOperator,
  constant,
  not,
  or,
  type Predicate,
  type Term,
} from "../../src/core/predicates.ts";
import type { Linear } from "../../src/core/linear.ts";

export type Name = "x" | "y" | "z";
export type Assignment = Readonly<Record<Name, number>>;
export type Operator = ComparisonOperator;
export type Random = () => number;

export const LOW = -3;
export const HIGH = 3;
export const NAMES: readonly Name[] = ["x", "y", "z"];
export const OPERATORS: readonly Operator[] = [
  "<",
  "<=",
  "===",
  "!==",
  ">=",
  ">",
];
export const X: Term = { kind: "field", path: ["x"] };
export const Y: Term = { kind: "field", path: ["y"] };
export const Z: Term = { kind: "field", path: ["z"] };
export const ZERO: Term = { kind: "zero" };
export const TERMS: readonly Term[] = [X, Y, Z, ZERO];

/** Every assignment of x, y, and z in -3 .. 3: 343 assignments. */
export const DOMAIN: readonly Assignment[] = (() => {
  const all: Assignment[] = [];
  for (let x = LOW; x <= HIGH; x++) {
    for (let y = LOW; y <= HIGH; y++) {
      for (let z = LOW; z <= HIGH; z++) {
        all.push({ x, y, z });
      }
    }
  }
  return all;
})();

/** Reads a zero term or a one-name field term on an assignment. */
export function termValue(term: Term, assignment: Assignment): bigint {
  if (term.kind === "zero") {
    return 0n;
  }
  if (term.kind === "field") {
    return BigInt(assignment[term.path[0] as Name]);
  }
  throw new Error(`the test evaluator cannot read a ${term.kind} term`);
}

/** The truth of a predicate on one assignment, by direct integer arithmetic. */
export function evaluate(
  predicate: Predicate,
  assignment: Assignment,
): boolean {
  switch (predicate.kind) {
    case "constant":
      return predicate.value;
    case "and":
      return predicate.operands.every((operand) =>
        evaluate(operand, assignment)
      );
    case "or":
      return predicate.operands.some((operand) =>
        evaluate(operand, assignment)
      );
    case "not":
      return !evaluate(predicate.operand, assignment);
    case "difference":
      return termValue(predicate.left, assignment) -
          termValue(predicate.right, assignment) <= BigInt(predicate.maximum);
    case "real-difference": {
      const diff = Number(termValue(predicate.left, assignment)) -
        Number(termValue(predicate.right, assignment));
      const max = Number(predicate.maximum);
      return predicate.strict ? diff < max : diff <= max;
    }
    case "equals-literal":
      throw new Error("the integer test evaluator cannot read equals-literal");
  }
}

/** The truth of a predicate on each assignment of `DOMAIN`, in order. */
export function truthTable(predicate: Predicate): readonly boolean[] {
  return DOMAIN.map((assignment) => evaluate(predicate, assignment));
}

export function describe(predicate: Predicate): string {
  return JSON.stringify(predicate);
}

export function pick<T>(random: Random, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

/** A small offset from -3 to 3, as decimal text. */
export function offsetText(random: Random): string {
  return String(Math.floor(random() * 7) - 3);
}

export function atom(random: Random): Predicate {
  const result = comparison(
    pick(random, TERMS),
    offsetText(random),
    pick(random, OPERATORS),
    pick(random, TERMS),
    offsetText(random),
  );
  if (!result.ok) {
    throw new Error(`comparison failed: ${result.error.tag}`);
  }
  return result.value;
}

/** A predicate of the given depth over x, y, and z, built with `and`, `or`, and `not`. */
export function generate(random: Random, depth: number): Predicate {
  const roll = random();
  if (depth === 0 || roll < 0.35) {
    return random() < 0.05 ? constant(random() < 0.5) : atom(random);
  }
  if (roll < 0.55) {
    return not(generate(random, depth - 1));
  }
  const operands = [generate(random, depth - 1), generate(random, depth - 1)];
  if (random() < 0.3) {
    operands.push(generate(random, depth - 1));
  }
  return roll < 0.8 ? and(operands) : or(operands);
}

/** The integer comparison of two values, by direct arithmetic. */
export function compareIntegers(
  operator: Operator,
  left: bigint,
  right: bigint,
): boolean {
  switch (operator) {
    case "<":
      return left < right;
    case "<=":
      return left <= right;
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case ">=":
      return left >= right;
    case ">":
      return left > right;
  }
}

/** An assignment of integers from -50 to 50, wider than `DOMAIN`. */
export function wideAssignment(random: Random): Assignment {
  const value = () => Math.floor(random() * 101) - 50;
  return { x: value(), y: value(), z: value() };
}

const INVALID_DECIMALS: readonly string[] = [
  "",
  "+",
  "-",
  "--1",
  "+-1",
  "1-",
  "1.5",
  ".5",
  "1e3",
  " 1",
  "1 ",
  "1\n",
  "0x10",
  "1_000",
  "abc",
  "１２",
  "١٢",
  "1,5",
  "NaN",
  "Infinity",
];

/**
 * A decimal string. About two thirds are valid: an optional sign, zero to
 * three leading zeros, and 1 to 24 digits, so some values exceed the safe
 * integers. The rest come from a table of invalid text.
 */
export function decimalText(random: Random): string {
  if (random() < 0.34) {
    return pick(random, INVALID_DECIMALS);
  }
  const sign = pick(random, ["", "", "+", "-"]);
  const zeros = "0".repeat(Math.floor(random() * 4));
  const count = 1 + Math.floor(random() * 24);
  let digits = "";
  for (let index = 0; index < count; index++) {
    digits += String(Math.floor(random() * 10));
  }
  return `${sign}${zeros}${digits}`;
}

/** A valid decimal string that `BigInt` reads: a sign, leading zeros, and 1 to 6 digits. */
export function validDecimalText(random: Random): string {
  const sign = pick(random, ["", "", "+", "-"]);
  const zeros = "0".repeat(Math.floor(random() * 3));
  const count = 1 + Math.floor(random() * 6);
  let digits = "";
  for (let index = 0; index < count; index++) {
    digits += String(Math.floor(random() * 10));
  }
  return `${sign}${zeros}${digits}`;
}

/** A term of any kind: zero, input, a field path, or a length path. */
export function generalTerm(random: Random): Term {
  const kind = pick(random, ["zero", "input", "field", "length"] as const);
  if (kind === "zero" || kind === "input") {
    return { kind: kind };
  }
  const segments = pick(random, ["a", "b", "a.b", "a,b", '"', "", "0"]);
  const path = random() < 0.5
    ? [segments]
    : [segments, pick(random, ["a", "b"])];
  return kind === "field"
    ? { kind: "field", path: path }
    : { kind: "length", path: path, unit: "utf16" };
}

/** A linear form over x, y, and z with coefficients from -3 to 3 and an offset from -9 to 9. */
export function linearForm(random: Random): Linear {
  const entries: (readonly [string, {
    readonly term: Term;
    readonly coefficient: bigint;
  }])[] = [];
  for (const name of NAMES) {
    if (random() < 0.7) {
      entries.push([name, {
        term: { kind: "field", path: [name] },
        coefficient: BigInt(Math.floor(random() * 7) - 3),
      }]);
    }
  }
  return {
    terms: new Map(entries),
    offset: BigInt(Math.floor(random() * 19) - 9),
  };
}

/** The scale of `addLinear`: an integer from -4 to 4. */
export function scaleOf(random: Random): bigint {
  return BigInt(Math.floor(random() * 9) - 4);
}

/** The value of a linear form on an assignment, by direct integer arithmetic. */
export function linearValue(linear: Linear, assignment: Assignment): bigint {
  let sum = linear.offset;
  for (const item of linear.terms.values()) {
    sum += item.coefficient * termValue(item.term, assignment);
  }
  return sum;
}

/** The coefficients of a linear form, in key order, without a zero coefficient, and its offset. */
export function linearNormalForm(linear: Linear): string {
  const entries = [...linear.terms.entries()]
    .filter((entry) => entry[1].coefficient !== 0n)
    .sort((left, right) => left[0] < right[0] ? -1 : 1)
    .map((entry) => `${entry[0]}:${entry[1].coefficient}`);
  return `${entries.join(",")}|${linear.offset}`;
}

// The generator of integer `where` clause text.

/** An integer expression of a refinement: names, literals, `+`, `-`, and parentheses. */
export type IntExpression =
  | { readonly kind: "literal"; readonly value: number }
  | { readonly kind: "field"; readonly name: Name }
  | { readonly kind: "negate"; readonly operand: IntExpression }
  | { readonly kind: "paren"; readonly operand: IntExpression }
  | {
    readonly kind: "add" | "subtract";
    readonly left: IntExpression;
    readonly right: IntExpression;
  };

/** A Boolean expression of a refinement: connectives and integer comparisons. */
export type SourcePredicate =
  | { readonly kind: "boolean"; readonly value: boolean }
  | {
    readonly kind: "compare";
    readonly left: IntExpression;
    readonly operator: Operator;
    readonly right: IntExpression;
  }
  | {
    readonly kind: "and" | "or";
    readonly left: SourcePredicate;
    readonly right: SourcePredicate;
  };

export function intExpression(random: Random, depth: number): IntExpression {
  const roll = random();
  if (depth === 0 || roll < 0.4) {
    return random() < 0.4
      ? { kind: "literal", value: Math.floor(random() * 10) }
      : { kind: "field", name: pick(random, NAMES) };
  }
  if (roll < 0.5) {
    return { kind: "negate", operand: intExpression(random, depth - 1) };
  }
  if (roll < 0.6) {
    return { kind: "paren", operand: intExpression(random, depth - 1) };
  }
  return {
    kind: roll < 0.8 ? "add" : "subtract",
    left: intExpression(random, depth - 1),
    right: intExpression(random, depth - 1),
  };
}

/** Draws a clause with `compares` comparisons, joined by `&&` and `||`. */
export function sourcePredicate(
  random: Random,
  depth: number,
): SourcePredicate {
  const roll = random();
  if (depth === 0 || roll < 0.45) {
    if (random() < 0.04) {
      return { kind: "boolean", value: random() < 0.5 };
    }
    return {
      kind: "compare",
      left: intExpression(random, 2),
      operator: pick(random, OPERATORS),
      right: intExpression(random, 2),
    };
  }
  return {
    kind: roll < 0.75 ? "and" : "or",
    left: sourcePredicate(random, depth - 1),
    right: sourcePredicate(random, depth - 1),
  };
}

/** Prints an integer expression as `.eff` text. Each root of `n.x` reads the input record `n`. */
export function printIntExpression(expression: IntExpression): string {
  switch (expression.kind) {
    case "literal":
      return String(expression.value);
    case "field":
      return `n.${expression.name}`;
    case "paren":
      return `(${printIntExpression(expression.operand)})`;
    case "negate": {
      const operand = expression.operand;
      const atomic = operand.kind === "literal" || operand.kind === "field" ||
        operand.kind === "paren";
      const inner = printIntExpression(operand);
      return atomic ? `-${inner}` : `-(${inner})`;
    }
    case "add":
      return `${printIntExpression(expression.left)} + ${
        printIntExpression(expression.right)
      }`;
    case "subtract": {
      // `-` is left associative, so a sum or difference on the right needs parentheses.
      const right = printIntExpression(expression.right);
      const grouped = expression.right.kind === "add" ||
        expression.right.kind === "subtract";
      return `${printIntExpression(expression.left)} - ${
        grouped ? `(${right})` : right
      }`;
    }
  }
}

/** Prints a predicate as `.eff` text, with every connective in parentheses. */
export function printSourcePredicate(predicate: SourcePredicate): string {
  switch (predicate.kind) {
    case "boolean":
      return String(predicate.value);
    case "compare":
      return `${printIntExpression(predicate.left)} ${predicate.operator} ${
        printIntExpression(predicate.right)
      }`;
    case "and":
      return `(${printSourcePredicate(predicate.left)}) && (${
        printSourcePredicate(predicate.right)
      })`;
    case "or":
      return `(${printSourcePredicate(predicate.left)}) || (${
        printSourcePredicate(predicate.right)
      })`;
  }
}

function coefficientsOf(
  expression: IntExpression,
  sign: number,
  into: Record<Name, number>,
): void {
  switch (expression.kind) {
    case "literal":
      return;
    case "field":
      into[expression.name] += sign;
      return;
    case "paren":
      coefficientsOf(expression.operand, sign, into);
      return;
    case "negate":
      coefficientsOf(expression.operand, -sign, into);
      return;
    case "add":
      coefficientsOf(expression.left, sign, into);
      coefficientsOf(expression.right, sign, into);
      return;
    case "subtract":
      coefficientsOf(expression.left, sign, into);
      coefficientsOf(expression.right, -sign, into);
      return;
  }
}

/**
 * True when `left - right` is a difference constraint: each coefficient of
 * x, y, and z is -1, 0, or 1, at most one is 1, and at most one is -1.
 */
export function isDifferenceShaped(
  left: IntExpression,
  right: IntExpression,
): boolean {
  const coefficients: Record<Name, number> = { x: 0, y: 0, z: 0 };
  coefficientsOf(left, 1, coefficients);
  coefficientsOf(right, -1, coefficients);
  const values = NAMES.map((name) => coefficients[name]);
  return values.every((value) => value >= -1 && value <= 1) &&
    values.filter((value) => value === 1).length <= 1 &&
    values.filter((value) => value === -1).length <= 1;
}

/** True when every comparison of the clause is a difference constraint. */
export function isAcceptedClause(predicate: SourcePredicate): boolean {
  switch (predicate.kind) {
    case "boolean":
      return true;
    case "compare":
      return isDifferenceShaped(predicate.left, predicate.right);
    case "and":
    case "or":
      return isAcceptedClause(predicate.left) &&
        isAcceptedClause(predicate.right);
  }
}
