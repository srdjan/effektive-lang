import {
  bigInteger,
  emptyMap,
  emptySet,
  float64Bits,
  hasProperty,
  indices,
  reverseIndices,
  stackValues,
} from "./runtime.ts";
import type { Result } from "./source.ts";

/** An integer written without a precision-losing JavaScript number. */
type DecimalInteger = string;

/** A canonical finite JavaScript number spelling (`-0` normalized to `"0"`). */
type DecimalNumber = string;

const FLOAT_SCALE_SHIFT = 1074n;
const FLOAT_SIGNIFICAND_IMPLICIT = 0x10000000000000n;
const FLOAT_FRACTION_MASK = 0xfffffffffffffn;

/** A value that an input predicate can compare. */
export type Term =
  | { readonly kind: "zero" }
  | { readonly kind: "input" }
  | { readonly kind: "field"; readonly path: readonly string[] }
  | {
    readonly kind: "length";
    readonly path: readonly string[];
    readonly unit: "utf16";
  };

/** A normalized, JSON-serializable input predicate. */
export type Predicate =
  | { readonly kind: "constant"; readonly value: boolean }
  | { readonly kind: "and"; readonly operands: readonly Predicate[] }
  | { readonly kind: "or"; readonly operands: readonly Predicate[] }
  | { readonly kind: "not"; readonly operand: Predicate }
  /** `left - right <= maximum` (exact integer difference). */
  | {
    readonly kind: "difference";
    readonly left: Term;
    readonly right: Term;
    readonly maximum: DecimalInteger;
  }
  /** `left - right <= maximum` (or `< maximum` when `strict`) over finite IEEE-754 numbers. */
  | {
    readonly kind: "real-difference";
    readonly left: Term;
    readonly right: Term;
    readonly maximum: DecimalNumber;
    readonly strict: boolean;
  }
  /** Discrete equality against a literal string or boolean (`path: []` means the input value). */
  | {
    readonly kind: "equals-literal";
    readonly path: readonly string[];
    readonly value: string | boolean;
  };

type PredicateError =
  | { readonly tag: "invalid-integer"; readonly value: string }
  | { readonly tag: "invalid-number"; readonly value: string }
  | { readonly tag: "invalid-term"; readonly message: string }
  | { readonly tag: "invalid-predicate"; readonly message: string }
  | { readonly tag: "invalid-limit"; readonly message: string };

export type SolverLimits = {
  readonly maxSteps: number;
};

export type UnsatProof =
  | { readonly kind: "false" }
  | { readonly kind: "split"; readonly cases: readonly UnsatProof[] }
  | {
    readonly kind: "negative-cycle";
    readonly constraints: readonly number[];
  }
  | {
    readonly kind: "real-negative-cycle";
    readonly constraints: readonly number[];
  }
  | {
    readonly kind: "literal-conflict";
    readonly left: number;
    readonly right: number;
  };

export type ProofCertificate = {
  readonly claim: "proved" | "disproved";
  readonly proof: UnsatProof;
};

type Entailment =
  | {
    readonly status: "proved";
    readonly stepsUsed: number;
    readonly certificate: ProofCertificate & { readonly claim: "proved" };
  }
  | {
    readonly status: "disproved";
    readonly stepsUsed: number;
    readonly certificate: ProofCertificate & { readonly claim: "disproved" };
  }
  | {
    readonly status: "unknown";
    readonly stepsUsed: number;
    readonly reason: "open" | "exhausted";
  };

type PredicateTruth = boolean;

export function constant(value: PredicateTruth): Predicate {
  return { kind: "constant", value: value };
}
export function and(operands: readonly Predicate[]): Predicate {
  return junction("and", false, operands);
}
export function or(operands: readonly Predicate[]): Predicate {
  return junction("or", true, operands);
}
/** Flattens nested nodes of one kind. A constant equal to `absorbing` decides the result. */
function junction(
  kind: "and" | "or",
  absorbing: PredicateTruth,
  operands: readonly Predicate[],
): Predicate {
  const flat: Predicate[] = [];
  for (const operand of operands) {
    if (operand.kind === "constant") {
      if (operand.value === absorbing) {
        return operand;
      }
      continue;
    }
    if (operand.kind === kind) {
      for (const item of operand.operands) {
        flat[flat.length] = item;
      }
    } else {
      flat[flat.length] = operand;
    }
  }
  if (flat.length === 0) {
    return constant(!absorbing);
  }
  return flat.length === 1 ? flat[0] : { kind: kind, operands: flat };
}
export function not(operand: Predicate): Predicate {
  if (operand.kind === "constant") {
    return constant(!operand.value);
  }
  return operand.kind === "not"
    ? operand.operand
    : { kind: "not", operand: operand };
}
/** Returns the unique decimal spelling of a mathematical integer. */
export function normalizeInteger(
  value: DecimalInteger,
): Result<DecimalInteger, PredicateError> {
  if (!isDecimalInteger(value)) {
    return { ok: false, error: { tag: "invalid-integer", value: value } };
  }
  return { ok: true, value: bigInteger(value).toString() };
}
/** Returns the canonical spelling of a finite JavaScript number (`-0` becomes `"0"`). */
export function normalizeFiniteNumber(
  value: number,
): Result<DecimalNumber, PredicateError> {
  if (!Number.isFinite(value)) {
    return {
      ok: false,
      error: { tag: "invalid-number", value: String(value) },
    };
  }
  return { ok: true, value: Object.is(value, -0) ? "0" : String(value) };
}
/** Negates a canonical finite number spelling without producing `"-0"`. */
export function negateFiniteNumber(value: DecimalNumber): DecimalNumber {
  const numeric = Number(value);
  return numeric === 0 ? "0" : String(-numeric);
}
/**
 * Converts a finite IEEE-754 binary64 value `v` to the exact integer `v * 2^1074`.
 * Every finite binary64 value (including subnormals down to `2^-1074`) is an exact
 * multiple of `2^-1074`, so comparing or adding scaled integers is exact.
 */
export function finiteFloatToScaled(value: number): bigint {
  if (value === 0) return 0n;
  const bits = float64Bits(value);
  const sign = (bits >> 63n) !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & FLOAT_FRACTION_MASK;
  const scaled = expBits === 0
    ? frac
    : (FLOAT_SIGNIFICAND_IMPLICIT | frac) << bigInteger(expBits - 1);
  return sign ? -scaled : scaled;
}
/** Returns a discrete literal equality predicate `path === value`. */
export function equalsLiteral(
  path: readonly string[],
  value: string | boolean,
): Predicate {
  return { kind: "equals-literal", path: path, value: value };
}
/**
 * Compares two finite-number operands (each either a term or a finite constant)
 * without floating-point arithmetic, preserving exact IEEE-754 order semantics.
 */
export function realComparison(
  left: { readonly kind: "term"; readonly term: Term } | {
    readonly kind: "const";
    readonly value: number;
  },
  operator: ComparisonOperator,
  right: { readonly kind: "term"; readonly term: Term } | {
    readonly kind: "const";
    readonly value: number;
  },
): Result<Predicate, PredicateError> {
  if (left.kind === "term") {
    const checked = checkTerm(left.term);
    if (!checked.ok) return checked;
  } else if (!Number.isFinite(left.value)) {
    return {
      ok: false,
      error: { tag: "invalid-number", value: String(left.value) },
    };
  }
  if (right.kind === "term") {
    const checked = checkTerm(right.term);
    if (!checked.ok) return checked;
  } else if (!Number.isFinite(right.value)) {
    return {
      ok: false,
      error: { tag: "invalid-number", value: String(right.value) },
    };
  }
  if (left.kind === "const" && right.kind === "const") {
    const a = finiteFloatToScaled(left.value);
    const b = finiteFloatToScaled(right.value);
    return { ok: true, value: constant(compareBigInt(a, operator, b)) };
  }
  const zero: Term = { kind: "zero" };
  function bound(
    l: Term,
    r: Term,
    max: number,
    strict: boolean,
  ): Predicate {
    if (termKey(l) === termKey(r)) {
      const scaled = finiteFloatToScaled(max);
      return constant(strict ? 0n < scaled : 0n <= scaled);
    }
    return {
      kind: "real-difference",
      left: l,
      right: r,
      maximum: Object.is(max, -0) ? "0" : String(max),
      strict: strict,
    };
  }
  let lt: Predicate;
  let le: Predicate;
  let gt: Predicate;
  let ge: Predicate;
  if (left.kind === "term" && right.kind === "const") {
    lt = bound(left.term, zero, right.value, true);
    le = bound(left.term, zero, right.value, false);
    gt = bound(zero, left.term, -right.value, true);
    ge = bound(zero, left.term, -right.value, false);
  } else if (left.kind === "const" && right.kind === "term") {
    lt = bound(zero, right.term, -left.value, true);
    le = bound(zero, right.term, -left.value, false);
    gt = bound(right.term, zero, left.value, true);
    ge = bound(right.term, zero, left.value, false);
  } else if (left.kind === "term" && right.kind === "term") {
    lt = bound(left.term, right.term, 0, true);
    le = bound(left.term, right.term, 0, false);
    gt = bound(right.term, left.term, 0, true);
    ge = bound(right.term, left.term, 0, false);
  } else {
    return { ok: true, value: constant(false) };
  }
  if (operator === "<") return { ok: true, value: lt };
  if (operator === "<=") return { ok: true, value: le };
  if (operator === ">") return { ok: true, value: gt };
  if (operator === ">=") return { ok: true, value: ge };
  if (operator === "===") return { ok: true, value: and([le, ge]) };
  return { ok: true, value: or([lt, gt]) };
}
function compareBigInt(
  a: bigint,
  operator: ComparisonOperator,
  b: bigint,
): boolean {
  if (operator === "<") return a < b;
  if (operator === "<=") return a <= b;
  if (operator === ">") return a > b;
  if (operator === ">=") return a >= b;
  if (operator === "===") return a === b;
  return a !== b;
}
/**
 * Compares `left + leftOffset` with `right + rightOffset`.
 * The result uses only normalized difference constraints and Boolean nodes.
 */
export function comparison(
  left: Term,
  leftOffset: DecimalInteger,
  operator: ComparisonOperator,
  right: Term,
  rightOffset: DecimalInteger,
): Result<Predicate, PredicateError> {
  const leftTerm = checkTerm(left);
  if (!leftTerm.ok) {
    return leftTerm;
  }
  const rightTerm = checkTerm(right);
  if (!rightTerm.ok) {
    return rightTerm;
  }
  const leftInteger = parseInteger(leftOffset);
  if (!leftInteger.ok) {
    return leftInteger;
  }
  const rightInteger = parseInteger(rightOffset);
  if (!rightInteger.ok) {
    return rightInteger;
  }
  const maximum = rightInteger.value - leftInteger.value;
  const join = COMPARISON_BOUNDS[operator].join;
  const bounds = COMPARISON_BOUNDS[operator].parts.map((part) =>
    part.reversed
      ? difference(right, left, -maximum + part.slack)
      : difference(left, right, maximum + part.slack)
  );
  if (join === "single") {
    return { ok: true, value: bounds[0] };
  } else if (join === "and") {
    return { ok: true, value: and(bounds) };
  } else {
    return { ok: true, value: or(bounds) };
  }
}
type Constraint = {
  readonly left: Term;
  readonly right: Term;
  readonly maximum: bigint;
  readonly leftKey: string;
  readonly rightKey: string;
};
type RealConstraint = {
  readonly left: Term;
  readonly right: Term;
  readonly scaled: bigint;
  readonly strict: boolean;
  readonly leftKey: string;
  readonly rightKey: string;
};
type LiteralFact = {
  readonly pathKey: string;
  readonly value: string | boolean;
  readonly negated: boolean;
};
type PendingPredicate = {
  readonly predicate: Predicate;
  readonly negated: boolean;
};
type SearchState = {
  readonly pending: readonly PendingPredicate[];
  readonly constraints: readonly Constraint[];
  readonly realConstraints: readonly RealConstraint[];
  readonly literals: readonly LiteralFact[];
};
type Search = {
  readonly kind: "unsat";
  readonly proof: UnsatProof;
} | {
  readonly kind: "satisfiable";
} | {
  readonly kind: "exhausted";
} | {
  readonly kind: "error";
  readonly error: PredicateError;
};
type Budget = {
  readonly remaining: () => number;
  readonly spend: (count: number) => boolean;
};
function createBudget(maximum: number): Budget {
  let remaining = maximum;
  function spend(count: number): boolean {
    if (count > remaining) {
      remaining = 0;
      return false;
    }
    remaining = remaining - count;
    return true;
  }
  return { remaining: () => remaining, spend: spend };
}
function isDecimalInteger(value: string): boolean {
  const sign = value[0] === "+" || value[0] === "-";
  const digits = sign ? value.slice(1) : value;
  if (digits.length === 0) {
    return false;
  }
  for (const char of digits) {
    if (char < "0" || char > "9") {
      return false;
    }
  }
  return true;
}
type SearchTask = {
  readonly kind: "solve";
  readonly state: SearchState;
} | {
  readonly kind: "join";
  readonly count: number;
};
/** Proves a predicate, disproves it, or reports that the bounded search is open. */
export function entails(
  assumptions: Predicate,
  predicate: Predicate,
  limits: SolverLimits,
): Result<Entailment, PredicateError> {
  const checked = checkLimits(limits);
  if (!checked.ok) {
    return checked;
  }
  const budget = createBudget(limits.maxSteps);
  const proof = contradiction([
    { predicate: assumptions, negated: false },
    { predicate: predicate, negated: true },
  ], budget);
  if (proof.kind === "error") {
    return { ok: false, error: proof.error };
  }
  if (proof.kind === "unsat") {
    const certificate = { claim: "proved" as const, proof: proof.proof };
    return {
      ok: true,
      value: {
        status: "proved",
        stepsUsed: limits.maxSteps - budget.remaining(),
        certificate: certificate,
      },
    };
  }
  if (proof.kind === "exhausted") {
    return {
      ok: true,
      value: {
        status: "unknown",
        stepsUsed: limits.maxSteps - budget.remaining(),
        reason: "exhausted",
      },
    };
  }
  const disproof = contradiction([
    { predicate: assumptions, negated: false },
    { predicate: predicate, negated: false },
  ], budget);
  if (disproof.kind === "error") {
    return { ok: false, error: disproof.error };
  }
  if (disproof.kind === "unsat") {
    const certificate = {
      claim: "disproved" as const,
      proof: disproof.proof,
    };
    return {
      ok: true,
      value: {
        status: "disproved",
        stepsUsed: limits.maxSteps - budget.remaining(),
        certificate: certificate,
      },
    };
  }
  return {
    ok: true,
    value: {
      status: "unknown",
      stepsUsed: limits.maxSteps - budget.remaining(),
      reason: disproof.kind === "exhausted" ? "exhausted" : "open",
    },
  };
}
function contradiction(pending: PendingPredicate[], budget: Budget): Search {
  const tasks: SearchTask[] = [{
    kind: "solve",
    state: {
      pending: pending,
      constraints: [],
      realConstraints: [],
      literals: [],
    },
  }];
  const proofs: UnsatProof[] = [];
  for (const task of stackValues(tasks)) {
    if (task.kind === "join") {
      const cases = proofs.splice(proofs.length - task.count, task.count);
      proofs[proofs.length] = { kind: "split", cases: cases };
      continue;
    }
    const reduced = reduce(task.state, budget);
    if (reduced.kind === "error" || reduced.kind === "exhausted") {
      return reduced;
    }
    if (reduced.kind === "satisfiable") {
      return reduced;
    }
    if (reduced.kind === "proof") {
      proofs[proofs.length] = reduced.proof;
      continue;
    }
    tasks[tasks.length] = { kind: "join", count: reduced.cases.length };
    for (const index of reverseIndices(reduced.cases.length)) {
      tasks[tasks.length] = { kind: "solve", state: reduced.cases[index] };
    }
  }
  const proof = proofs[0];
  return proof === undefined
    ? { kind: "satisfiable" }
    : { kind: "unsat", proof: proof };
}
type Reduced = {
  readonly kind: "proof";
  readonly proof: UnsatProof;
} | {
  readonly kind: "split";
  readonly cases: readonly SearchState[];
} | {
  readonly kind: "satisfiable";
} | {
  readonly kind: "exhausted";
} | {
  readonly kind: "error";
  readonly error: PredicateError;
};
function reduce(state: SearchState, budget: Budget): Reduced {
  const pending = [...state.pending];
  const constraints = [...state.constraints];
  const realConstraints = [...state.realConstraints];
  const literals = [...state.literals];
  for (const current of stackValues(pending)) {
    if (!budget.spend(1)) {
      return { kind: "exhausted" };
    }
    const predicate = current.predicate;
    if (!isPredicateRecord(predicate)) {
      return invalidPredicate("a predicate is not an object");
    }
    if (predicate.kind === "constant") {
      if (typeof predicate.value !== "boolean") {
        return invalidPredicate("a constant does not contain a boolean");
      }
      const value = current.negated ? !predicate.value : predicate.value;
      if (!value) {
        return { kind: "proof", proof: { kind: "false" } };
      }
      continue;
    }
    if (predicate.kind === "not") {
      if (!isPredicateRecord(predicate.operand)) {
        return invalidPredicate("a not node has no predicate operand");
      }
      pending[pending.length] = {
        predicate: predicate.operand,
        negated: !current.negated,
      };
      continue;
    }
    if (predicate.kind === "and" || predicate.kind === "or") {
      if (!Array.isArray(predicate.operands)) {
        return invalidPredicate("a Boolean node has no operand list");
      }
      const conjunction = (predicate.kind === "and") !== current.negated;
      if (conjunction) {
        for (const index of reverseIndices(predicate.operands.length)) {
          if (!budget.spend(1)) {
            return { kind: "exhausted" };
          }
          pending[pending.length] = {
            predicate: predicate.operands[index],
            negated: current.negated,
          };
        }
        continue;
      }
      if (predicate.operands.length === 0) {
        return { kind: "proof", proof: { kind: "false" } };
      }
      if (!budget.spend(predicate.operands.length)) {
        return { kind: "exhausted" };
      }
      return {
        kind: "split",
        cases: predicate.operands.map((operand) => ({
          pending: [...pending, {
            predicate: operand,
            negated: current.negated,
          }],
          constraints: constraints,
          realConstraints: realConstraints,
          literals: literals,
        })),
      };
    }
    if (predicate.kind === "difference") {
      const constraint = readConstraint(predicate, current.negated);
      if (!constraint.ok) {
        return { kind: "error", error: constraint.error };
      }
      constraints[constraints.length] = constraint.value;
      realConstraints[realConstraints.length] = {
        left: constraint.value.left,
        right: constraint.value.right,
        scaled: constraint.value.maximum << FLOAT_SCALE_SHIFT,
        strict: false,
        leftKey: constraint.value.leftKey,
        rightKey: constraint.value.rightKey,
      };
      continue;
    }
    if (predicate.kind === "real-difference") {
      const constraint = readRealConstraint(predicate, current.negated);
      if (!constraint.ok) {
        return { kind: "error", error: constraint.error };
      }
      realConstraints[realConstraints.length] = constraint.value;
      continue;
    }
    if (predicate.kind === "equals-literal") {
      const fact = readLiteralFact(predicate, current.negated);
      if (!fact.ok) {
        return { kind: "error", error: fact.error };
      }
      literals[literals.length] = fact.value;
      continue;
    }
    return invalidPredicate("a predicate has an unknown kind");
  }
  const conflict = findLiteralConflict(literals, budget);
  if (conflict.kind === "exhausted") {
    return conflict;
  }
  if (conflict.kind === "conflict") {
    return {
      kind: "proof",
      proof: {
        kind: "literal-conflict",
        left: conflict.left,
        right: conflict.right,
      },
    };
  }
  const cycle = negativeCycle(constraints, budget);
  if (cycle.kind === "exhausted") {
    return cycle;
  }
  if (cycle.kind === "cycle") {
    return {
      kind: "proof",
      proof: { kind: "negative-cycle", constraints: cycle.constraints },
    };
  }
  if (realConstraints.length > constraints.length) {
    const realCycle = realNegativeCycle(realConstraints, budget);
    if (realCycle.kind === "exhausted") {
      return realCycle;
    }
    if (realCycle.kind === "cycle") {
      return {
        kind: "proof",
        proof: {
          kind: "real-negative-cycle",
          constraints: realCycle.constraints,
        },
      };
    }
  }
  return { kind: "satisfiable" };
}
function findLiteralConflict(
  literals: readonly LiteralFact[],
  budget: Budget,
):
  | { readonly kind: "none" }
  | { readonly kind: "conflict"; readonly left: number; readonly right: number }
  | { readonly kind: "exhausted" } {
  if (literals.length < 2) return { kind: "none" };
  let byPath = emptyMap<string, number[]>();
  for (const index of indices(literals.length)) {
    if (!budget.spend(1)) {
      return { kind: "exhausted" };
    }
    const current = literals[index];
    const existing = byPath.get(current.pathKey);
    if (existing !== undefined) {
      for (const prevIndex of existing) {
        const prev = literals[prevIndex];
        if (areConflictingLiterals(prev, current)) {
          return { kind: "conflict", left: prevIndex, right: index };
        }
      }
      existing[existing.length] = index;
    } else {
      byPath = byPath.set(current.pathKey, [index]);
    }
  }
  return { kind: "none" };
}
function areConflictingLiterals(a: LiteralFact, b: LiteralFact): boolean {
  if (a.negated !== b.negated) {
    return a.value === b.value;
  }
  if (!a.negated && !b.negated) {
    return a.value !== b.value;
  }
  return typeof a.value === "boolean" && typeof b.value === "boolean" &&
    a.value !== b.value;
}
type RealDistance = {
  readonly scaled: bigint;
  /** Number of strict edges on the shortest path (`v - strict * eps`). */
  readonly strict: number;
};
function isRealDistanceLess(a: RealDistance, b: RealDistance): boolean {
  return a.scaled < b.scaled || (a.scaled === b.scaled && a.strict > b.strict);
}
function realNegativeCycle(
  constraints: readonly RealConstraint[],
  budget: Budget,
):
  | { readonly kind: "none" }
  | { readonly kind: "cycle"; readonly constraints: readonly number[] }
  | { readonly kind: "exhausted" } {
  let nodes = emptySet<string>();
  for (const constraint of constraints) {
    nodes = nodes.add(constraint.leftKey);
    nodes = nodes.add(constraint.rightKey);
  }
  let distance = emptyMap<string, RealDistance>();
  let predecessor = emptyMap<string, number>();
  const zeroDist: RealDistance = { scaled: 0n, strict: 0 };
  for (const node of nodes) {
    distance = distance.set(node, zeroDist);
  }
  let changed: string | undefined;
  for (const _pass of indices(nodes.size)) {
    changed = undefined;
    for (const index of indices(constraints.length)) {
      if (!budget.spend(1)) {
        return { kind: "exhausted" };
      }
      const edge = constraints[index];
      const base = distance.get(edge.rightKey) ?? zeroDist;
      const candidate: RealDistance = {
        scaled: base.scaled + edge.scaled,
        strict: base.strict + (edge.strict ? 1 : 0),
      };
      const existing = distance.get(edge.leftKey) ?? zeroDist;
      if (isRealDistanceLess(candidate, existing)) {
        distance = distance.set(edge.leftKey, candidate);
        predecessor = predecessor.set(edge.leftKey, index);
        changed = edge.leftKey;
      }
    }
    if (changed === undefined) {
      return { kind: "none" };
    }
  }
  if (changed === undefined) {
    return { kind: "none" };
  }
  let node = changed;
  for (const _count of indices(nodes.size)) {
    if (!budget.spend(1)) {
      return { kind: "exhausted" };
    }
    const edge = constraints[predecessor.get(node) ?? -1];
    if (edge === undefined) {
      return { kind: "none" };
    }
    node = edge.rightKey;
  }
  const start = node;
  const cycle: number[] = [];
  for (const _step of indices(nodes.size)) {
    if (!budget.spend(1)) {
      return { kind: "exhausted" };
    }
    const index = predecessor.get(node);
    if (index === undefined) {
      return { kind: "none" };
    }
    cycle[cycle.length] = index;
    node = constraints[index].rightKey;
    if (node === start) {
      break;
    }
  }
  return { kind: "cycle", constraints: cycle };
}
function negativeCycle(constraints: readonly Constraint[], budget: Budget): {
  readonly kind: "none";
} | {
  readonly kind: "cycle";
  readonly constraints: readonly number[];
} | {
  readonly kind: "exhausted";
} {
  let nodes = emptySet<string>();
  for (const constraint of constraints) {
    nodes = nodes.add(constraint.leftKey);
    nodes = nodes.add(constraint.rightKey);
  }
  let distance = emptyMap<string, bigint>();
  let predecessor = emptyMap<string, number>();
  for (const node of nodes) {
    distance = distance.set(node, 0n);
  }
  let changed: string | undefined;
  for (const _pass of indices(nodes.size)) {
    changed = undefined;
    for (const index of indices(constraints.length)) {
      if (!budget.spend(1)) {
        return { kind: "exhausted" };
      }
      const edge = constraints[index];
      const candidate = (distance.get(edge.rightKey) ?? 0n) + edge.maximum;
      if (candidate < (distance.get(edge.leftKey) ?? 0n)) {
        distance = distance.set(edge.leftKey, candidate);
        predecessor = predecessor.set(edge.leftKey, index);
        changed = edge.leftKey;
      }
    }
    if (changed === undefined) {
      return { kind: "none" };
    }
  }
  if (changed === undefined) {
    return { kind: "none" };
  }
  let node = changed;
  for (const _count of indices(nodes.size)) {
    if (!budget.spend(1)) {
      return { kind: "exhausted" };
    }
    const edge = constraints[predecessor.get(node) ?? -1];
    if (edge === undefined) {
      return { kind: "none" };
    }
    node = edge.rightKey;
  }
  const start = node;
  const cycle: number[] = [];
  for (const _step of indices(nodes.size)) {
    if (!budget.spend(1)) {
      return { kind: "exhausted" };
    }
    const index = predecessor.get(node);
    if (index === undefined) {
      return { kind: "none" };
    }
    cycle[cycle.length] = index;
    node = constraints[index].rightKey;
    if (node === start) {
      break;
    }
  }
  return { kind: "cycle", constraints: cycle };
}
function readConstraint(
  predicate: Extract<Predicate, {
    readonly kind: "difference";
  }>,
  negated: boolean,
): Result<Constraint, PredicateError> {
  const left = checkTerm(predicate.left);
  if (!left.ok) {
    return left;
  }
  const right = checkTerm(predicate.right);
  if (!right.ok) {
    return right;
  }
  const maximum: Result<bigint, PredicateError> =
    typeof predicate.maximum === "string" ? parseInteger(predicate.maximum) : {
      ok: false,
      error: { tag: "invalid-integer", value: String(predicate.maximum) },
    };
  if (!maximum.ok) {
    return maximum;
  }
  if (maximum.value.toString() !== predicate.maximum) {
    return {
      ok: false,
      error: {
        tag: "invalid-predicate",
        message: "a difference maximum is not a normalized integer",
      },
    };
  }
  const actualLeft = negated ? predicate.right : predicate.left;
  const actualRight = negated ? predicate.left : predicate.right;
  const actualMaximum = negated ? -maximum.value - 1n : maximum.value;
  return {
    ok: true,
    value: {
      left: actualLeft,
      right: actualRight,
      maximum: actualMaximum,
      leftKey: termKey(actualLeft),
      rightKey: termKey(actualRight),
    },
  };
}
function readRealConstraint(
  predicate: Extract<Predicate, {
    readonly kind: "real-difference";
  }>,
  negated: boolean,
): Result<RealConstraint, PredicateError> {
  const left = checkTerm(predicate.left);
  if (!left.ok) return left;
  const right = checkTerm(predicate.right);
  if (!right.ok) return right;
  if (typeof predicate.strict !== "boolean") {
    return {
      ok: false,
      error: {
        tag: "invalid-predicate",
        message: "a real difference strict flag is not a boolean",
      },
    };
  }
  if (
    typeof predicate.maximum !== "string" ||
    predicate.maximum.length === 0 ||
    predicate.maximum.trim() !== predicate.maximum
  ) {
    return {
      ok: false,
      error: { tag: "invalid-number", value: String(predicate.maximum) },
    };
  }
  const numeric = Number(predicate.maximum);
  const normalized = normalizeFiniteNumber(numeric);
  if (!normalized.ok) return normalized;
  if (normalized.value !== predicate.maximum) {
    return {
      ok: false,
      error: {
        tag: "invalid-predicate",
        message: "a real difference maximum is not a normalized finite number",
      },
    };
  }
  if (
    predicate.left.kind !== "zero" && predicate.right.kind !== "zero" &&
    predicate.maximum !== "0"
  ) {
    return {
      ok: false,
      error: {
        tag: "invalid-predicate",
        message: "a real difference between two terms must have zero maximum",
      },
    };
  }
  const scaled = finiteFloatToScaled(numeric);
  const actualLeft = negated ? predicate.right : predicate.left;
  const actualRight = negated ? predicate.left : predicate.right;
  const actualScaled = negated ? -scaled : scaled;
  const actualStrict = negated ? !predicate.strict : predicate.strict;
  return {
    ok: true,
    value: {
      left: actualLeft,
      right: actualRight,
      scaled: actualScaled,
      strict: actualStrict,
      leftKey: termKey(actualLeft),
      rightKey: termKey(actualRight),
    },
  };
}
function readLiteralFact(
  predicate: Extract<Predicate, {
    readonly kind: "equals-literal";
  }>,
  negated: boolean,
): Result<LiteralFact, PredicateError> {
  if (
    !Array.isArray(predicate.path) ||
    !predicate.path.every((part) => typeof part === "string")
  ) {
    return {
      ok: false,
      error: {
        tag: "invalid-predicate",
        message: "an equals-literal path is not a string list",
      },
    };
  }
  if (
    typeof predicate.value !== "string" &&
    typeof predicate.value !== "boolean"
  ) {
    return {
      ok: false,
      error: {
        tag: "invalid-predicate",
        message: "an equals-literal value must be a string or boolean",
      },
    };
  }
  return {
    ok: true,
    value: {
      pathKey: JSON.stringify(predicate.path),
      value: predicate.value,
      negated: negated,
    },
  };
}
function difference(left: Term, right: Term, maximum: bigint): Predicate {
  if (termKey(left) === termKey(right)) {
    return constant(0n <= maximum);
  }
  return {
    kind: "difference",
    left: left,
    right: right,
    maximum: maximum.toString(),
  };
}
function parseInteger(value: string): Result<bigint, PredicateError> {
  const normalized = normalizeInteger(value);
  return normalized.ok
    ? { ok: true, value: bigInteger(normalized.value) }
    : normalized;
}
function checkTerm(term: Term): Result<Term, PredicateError> {
  if (typeof term !== "object" || term === null) {
    return invalidTerm("a term is not an object");
  }
  if (term.kind === "zero" || term.kind === "input") {
    return { ok: true, value: term };
  }
  if (term.kind !== "field" && term.kind !== "length") {
    return invalidTerm("a term has an unknown kind");
  }
  if (
    !Array.isArray(term.path) ||
    !term.path.every((part) => typeof part === "string")
  ) {
    return invalidTerm("a term path is not a string list");
  }
  if (term.kind === "field" && term.path.length === 0) {
    return invalidTerm("a field term has an empty path");
  }
  if (term.kind === "length" && term.unit !== "utf16") {
    return invalidTerm("a length term does not use UTF-16 units");
  }
  return { ok: true, value: term };
}
function invalidTerm(message: string): Result<never, PredicateError> {
  return { ok: false, error: { tag: "invalid-term", message: message } };
}
function invalidPredicate(message: string): Reduced {
  return {
    kind: "error",
    error: { tag: "invalid-predicate", message: message },
  };
}
function isPredicateRecord(value: unknown): value is Predicate {
  return typeof value === "object" && value !== null &&
    hasProperty(value, "kind");
}
type TermKey = string;
/** Returns a key that is equal for equal terms. */
export function termKey(term: Term): TermKey {
  if (term.kind === "zero") {
    return "z";
  }
  if (term.kind === "input") {
    return "i";
  }
  if (term.kind === "field") {
    return `f${JSON.stringify(term.path)}`;
  }
  return `l${JSON.stringify(term.path)}`;
}
function checkLimits(limits: SolverLimits): Result<true, PredicateError> {
  if (!Number.isSafeInteger(limits.maxSteps) || limits.maxSteps < 0) {
    return {
      ok: false,
      error: {
        tag: "invalid-limit",
        message: "maxSteps must be a nonnegative safe integer",
      },
    };
  }
  return { ok: true, value: true };
}
export type ComparisonOperator = "<" | "<=" | "===" | "!==" | ">=" | ">";
/**
 * One difference bound of a comparison of `left + leftOffset` with `right + rightOffset`.
 * With `maximum = rightOffset - leftOffset`, the forward bound is
 * `left - right <= maximum + slack`. The reverse bound is `right - left <= -maximum + slack`.
 */
type ComparisonPart = {
  readonly reversed: boolean;
  readonly slack: bigint;
};
type ComparisonBounds = {
  readonly parts: readonly ComparisonPart[];
  /** How the parts combine. A single part has no join. */
  readonly join: "single" | "and" | "or";
};
/** Turns each comparison operator into its difference bounds. */
export const COMPARISON_BOUNDS: Readonly<
  Record<ComparisonOperator, ComparisonBounds>
> = {
  "<": { join: "single", parts: [{ reversed: false, slack: -1n }] },
  "<=": { join: "single", parts: [{ reversed: false, slack: 0n }] },
  ">": { join: "single", parts: [{ reversed: true, slack: -1n }] },
  ">=": { join: "single", parts: [{ reversed: true, slack: 0n }] },
  "===": {
    join: "and",
    parts: [{ reversed: false, slack: 0n }, { reversed: true, slack: 0n }],
  },
  "!==": {
    join: "or",
    parts: [{ reversed: false, slack: -1n }, { reversed: true, slack: -1n }],
  },
};

function showTerm(term: Term): string {
  if (term.kind === "zero") return "0";
  if (term.kind === "input") return "value";
  if (term.kind === "field") return term.path.join(".");
  return term.path.length === 0 ? "len(value)" : `len(${term.path.join(".")})`;
}

/** Formats a normalized predicate in readable comparison form for diagnostics. */
export function showPredicate(predicate: Predicate): string {
  if (predicate.kind === "constant") return predicate.value ? "true" : "false";
  if (predicate.kind === "not") {
    if (predicate.operand.kind === "equals-literal") {
      const target = predicate.operand.path.length === 0
        ? "value"
        : predicate.operand.path.join(".");
      return `${target} !== ${JSON.stringify(predicate.operand.value)}`;
    }
    return `!(${showPredicate(predicate.operand)})`;
  }
  if (predicate.kind === "and") {
    return predicate.operands.map((item) =>
      item.kind === "or" ? `(${showPredicate(item)})` : showPredicate(item)
    ).join(" && ");
  }
  if (predicate.kind === "or") {
    return predicate.operands.map((item) =>
      item.kind === "and" ? `(${showPredicate(item)})` : showPredicate(item)
    ).join(" || ");
  }
  if (predicate.kind === "equals-literal") {
    const target = predicate.path.length === 0
      ? "value"
      : predicate.path.join(".");
    return `${target} === ${JSON.stringify(predicate.value)}`;
  }
  if (predicate.kind === "real-difference") {
    if (predicate.right.kind === "zero") {
      const left = showTerm(predicate.left);
      const op = predicate.strict ? "<" : "<=";
      return `${left} ${op} ${predicate.maximum}`;
    }
    if (predicate.left.kind === "zero") {
      const right = showTerm(predicate.right);
      const op = predicate.strict ? ">" : ">=";
      return `${right} ${op} ${negateFiniteNumber(predicate.maximum)}`;
    }
    const left = showTerm(predicate.left);
    const right = showTerm(predicate.right);
    const op = predicate.strict ? "<" : "<=";
    return `${left} ${op} ${right}`;
  }
  const bound = bigInteger(predicate.maximum);
  if (predicate.right.kind === "zero") {
    const left = showTerm(predicate.left);
    return bound === -1n ? `${left} < 0` : `${left} <= ${bound.toString()}`;
  }
  if (predicate.left.kind === "zero") {
    const right = showTerm(predicate.right);
    if (bound === -1n) return `${right} > 0`;
    return `${right} >= ${(-bound).toString()}`;
  }
  const left = showTerm(predicate.left);
  const right = showTerm(predicate.right);
  if (bound === -1n) return `${left} < ${right}`;
  if (bound === 0n) return `${left} <= ${right}`;
  return `${left} - ${right} <= ${bound.toString()}`;
}
