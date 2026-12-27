import {
  bigInteger,
  emptyMap,
  emptySet,
  indices,
  mapFrom,
  setFrom,
} from "./runtime.ts";
import { compareText } from "./util.ts";
import { addLinear, differenceShape, type Linear } from "./linear.ts";
import { isErrorId, isLocalId, isTypeId, type ModuleName } from "./ids.ts";
import type { ProofBudget } from "./body_env.ts";
import {
  DURATION_ID,
  isClosedUnitId,
  type LocalId,
  type RefinementProof,
  SAFE_INT_ID,
  type TypeId,
} from "./ir.ts";
import {
  COMPARISON_BOUNDS,
  type ComparisonOperator,
  constant,
  entails,
  equalsLiteral,
  finiteFloatToScaled,
  not,
  type Predicate,
  realComparison,
  type Term,
  termKey,
} from "./predicates.ts";
import {
  finiteDiscreteDomainOf,
  flattenIdentityMembers,
  flattenMembers,
  isBooleanType,
  isIntegerType,
  isNumberType,
  isStringType,
} from "./patterns.ts";
import type { Target } from "./resolve.ts";
import { kindOf, type NodeId, SyntaxKind, type SyntaxTree } from "./syntax.ts";
import {
  kidsOf,
  literalOf,
  memberAccessParts,
  nameTextOf,
  operatorOf,
  unaryOperatorOf,
  unparen,
} from "./syntax_queries.ts";
import type { TypeRef, TypeTable } from "./types.ts";

/** Reserved builtin proof targets (stored in Annotation.proofs without IR wire change). */
export const NON_ZERO_INT_ID: TypeId = "type:effect/NonZeroInt";
export const NON_ZERO_NUMBER_ID: TypeId = "type:effect/NonZeroNumber";
export const NON_NEG_DURATION_ID: TypeId = "type:effect/NonNegDuration";
export const NON_EMPTY_JOBS_ID: TypeId = "type:effect/NonEmptyJobs";
export const IN_BOUNDS_INDEX_ID: TypeId = "type:effect/InBoundsIndex";
const MAX_SAFE_INT = 9007199254740991n;
const MIN_SAFE_INT = -9007199254740991n;
const HALF_SAFE_INT = 4503599627370495n;
const MIN_HALF_SAFE_INT = -4503599627370495n;
const SQRT_SAFE_INT = 94906265n;
const ROUND_SAFE_MAX = 9007199254740990;
const SAFE_INT_QUERY_STEPS = 256;
export const ORDERED_BOUNDS_ID: TypeId = "type:effect/OrderedBounds";

/** Canonical predicates for builtin runtime-precondition proofs. */
export const NON_ZERO_INT_PREDICATE: Predicate = {
  kind: "or",
  operands: [
    {
      kind: "difference",
      left: { kind: "input" },
      right: { kind: "zero" },
      maximum: "-1",
    },
    {
      kind: "difference",
      left: { kind: "zero" },
      right: { kind: "input" },
      maximum: "-1",
    },
  ],
};
export const NON_ZERO_NUMBER_PREDICATE: Predicate = {
  kind: "or",
  operands: [
    {
      kind: "real-difference",
      left: { kind: "input" },
      right: { kind: "zero" },
      maximum: "0",
      strict: true,
    },
    {
      kind: "real-difference",
      left: { kind: "zero" },
      right: { kind: "input" },
      maximum: "0",
      strict: true,
    },
  ],
};
export const NON_NEG_DURATION_PREDICATE: Predicate = {
  kind: "difference",
  left: { kind: "zero" },
  right: { kind: "input" },
  maximum: "0",
};
export const NON_EMPTY_JOBS_PREDICATE: Predicate = {
  kind: "difference",
  left: { kind: "zero" },
  right: { kind: "length", path: [], unit: "utf16" },
  maximum: "-1",
};
const REFINEMENT_QUERY_STEPS = 8192;
const REFINEMENT_AGGREGATE_STEPS = 100000;
/** A new aggregate proof budget: the steps that the bodies of one module may spend together. */
export function newProofBudget(): ProofBudget {
  let remaining = REFINEMENT_AGGREGATE_STEPS;
  const budget: ProofBudget = {
    remaining: () => remaining,
    spend: (steps: number) => {
      remaining = remaining - steps;
      return budget;
    },
  };
  return budget;
}
type RefinementSnapshot = {
  readonly locals: ReadonlyMap<LocalId, TypeRef>;
  readonly aliases: readonly Predicate[];
  readonly branches: readonly Predicate[];
};
export type RefinementDecision = {
  readonly status: "proved";
  readonly proof: RefinementProof;
} | {
  readonly status: "not-required";
} | {
  readonly status: "failed";
  readonly reason: "disproved" | "unknown" | "exhausted";
};
/** Source refinement facts for one declaration body. */
export type RefinementChecker = {
  readonly snapshot: () => RefinementSnapshot;
  readonly restore: (snapshot: RefinementSnapshot) => RefinementChecker;
  readonly leaveScope: (scope: RefinementSnapshot) => RefinementChecker;
  readonly join: (states: readonly RefinementSnapshot[]) => RefinementChecker;
  readonly addLocal: (
    id: LocalId,
    type: TypeRef,
    init: NodeId | undefined,
  ) => RefinementChecker;
  readonly addFieldLocal: (
    id: LocalId,
    type: TypeRef,
    record: LocalId,
    field: string,
  ) => RefinementChecker;
  readonly addBranch: (predicate: Predicate | undefined) => RefinementChecker;
  readonly addAttemptLowerBound: (id: LocalId) => RefinementChecker;
  readonly clearDerivedFacts: () => RefinementChecker;
  readonly condition: (node: NodeId) => Predicate | undefined;
  readonly thenCondition: (node: NodeId) => Predicate | undefined;
  readonly matchLiteral: (
    subject: NodeId,
    value: string | number | boolean,
  ) => Predicate | undefined;
  readonly prove: (node: NodeId, expected: TypeRef) => RefinementDecision;
  readonly proveLocal: (id: LocalId, expected: TypeRef) => RefinementDecision;
  readonly proveIdentity: (node: NodeId, id: TypeId) => RefinementDecision;
  readonly provePredicate: (
    node: NodeId,
    exprType: TypeRef,
    target: TypeId,
    predicate: Predicate,
  ) => RefinementDecision;
  readonly proveTypePredicate: (
    exprType: TypeRef,
    target: TypeId,
    predicate: Predicate,
  ) => RefinementDecision;
  readonly proveComparison: (
    left: NodeId,
    operator: ComparisonOperator,
    right: NodeId,
    target: TypeId,
  ) => RefinementDecision;
  readonly proveIndexBounds: (
    array: NodeId,
    arrayType: TypeRef,
    index: NodeId,
  ) => RefinementDecision;
  readonly tryProveSafeInt: (
    left: NodeId | "zero",
    operator: "+" | "-" | "*",
    right: NodeId,
  ) => RefinementProof | undefined;
  readonly tryProveSafeRound: (
    arg: NodeId,
    typeOfNode: (node: NodeId) => TypeRef | undefined,
  ) => RefinementProof | undefined;
  readonly checkGuard: (
    predicate: Predicate,
  ) => "proved" | "disproved" | "unknown";
};
export function RefinementChecker(
  tree: SyntaxTree,
  table: TypeTable,
  module: ModuleName,
  targets: ReadonlyMap<NodeId, Target>,
  budget: ProofBudget,
  typeOf: (node: NodeId) => TypeRef | undefined,
): RefinementChecker {
  let locals = emptyMap<LocalId, TypeRef>();
  let aliases: Predicate[] = [];
  let branches: Predicate[] = [];
  function snapshot(): RefinementSnapshot {
    return {
      locals: mapFrom(locals),
      aliases: [...aliases],
      branches: [...branches],
    };
  }
  function restore(snapshot: RefinementSnapshot): RefinementChecker {
    locals = mapFrom(snapshot.locals);
    aliases = [...snapshot.aliases];
    branches = [...snapshot.branches];
    return self;
  }
  function leaveScope(scope: RefinementSnapshot): RefinementChecker {
    locals = mapFrom(scope.locals);
    const known = setFrom<string>(scope.locals.keys());
    aliases = aliases.filter((fact) => withinScope(fact, known));
    branches = branches.filter((fact) => withinScope(fact, known));
    return self;
  }
  function join(states: readonly RefinementSnapshot[]): RefinementChecker {
    if (states.length === 0) {
      return self;
    }
    const known = setFrom<string>(locals.keys());
    function common(key: "aliases" | "branches"): readonly Predicate[] {
      return states[0][key].filter((fact) =>
        withinScope(fact, known) &&
        states.every((state) =>
          state[key].some((other) =>
            JSON.stringify(other) === JSON.stringify(fact)
          )
        )
      );
    }
    aliases = [...common("aliases")];
    branches = [...common("branches")];
    return self;
  }
  function addLocal(
    id: LocalId,
    type: TypeRef,
    init: NodeId | undefined,
  ): RefinementChecker {
    locals = locals.set(id, type);
    if (init === undefined) {
      return self;
    }
    for (const equation of aliasEquations(id, type, init)) {
      aliases[aliases.length] = equation;
    }
    return self;
  }
  function addFieldLocal(
    id: LocalId,
    type: TypeRef,
    record: LocalId,
    field: string,
  ): RefinementChecker {
    locals = locals.set(id, type);
    for (const path of proofPaths(table, type, undefined, undefined)) {
      if (path.kind === "real") {
        const left: RealOperand = {
          kind: "term",
          term: { kind: "field", path: [id, ...path.path] },
        };
        const right: RealOperand = {
          kind: "term",
          term: { kind: "field", path: [record, field, ...path.path] },
        };
        const equal = realCompare(left, "===", right);
        if (equal !== undefined) aliases[aliases.length] = equal;
        continue;
      }
      if (path.kind === "discrete") continue;
      const isLength = path.kind === "length";
      const left = linearForPath([id, ...path.path], isLength);
      const right = linearForPath([record, field, ...path.path], isLength);
      const equal = compare(left, "===", right);
      if (equal !== undefined) aliases[aliases.length] = equal;
    }
    return self;
  }
  function addBranch(predicate: Predicate | undefined): RefinementChecker {
    if (predicate !== undefined) branches[branches.length] = predicate;
    return self;
  }
  function addAttemptLowerBound(id: LocalId): RefinementChecker {
    const bound = compare(
      { terms: emptyMap(), offset: 1n },
      "<=",
      linearForPath([id], false),
    );
    if (bound !== undefined) branches[branches.length] = bound;
    return self;
  }
  function clearDerivedFacts(): RefinementChecker {
    aliases = [];
    branches = [];
    return self;
  }
  function condition(node: NodeId): Predicate | undefined {
    const inner = unparen(tree, node);
    if (kindOf(tree, inner) === SyntaxKind.UnaryExpr) {
      if (unaryOperatorOf(tree, inner)?.operator !== "!") return undefined;
      const operand = kidsOf(tree, inner)[0];
      if (operand === undefined) return undefined;
      const unwrapped = unparen(tree, operand);
      const boolPath = pathOf(unwrapped);
      if (boolPath !== undefined && booleanPath(boolPath)) {
        return equalsLiteral(boolPath, false);
      }
      return undefined;
    }
    if (kindOf(tree, inner) !== SyntaxKind.BinaryExpr) {
      const boolPath = pathOf(inner);
      if (boolPath !== undefined && booleanPath(boolPath)) {
        return equalsLiteral(boolPath, true);
      }
      return undefined;
    }
    const operator = operatorOf(tree, inner);
    const children = kidsOf(tree, inner);
    const left = children[0];
    const right = children[1];
    if (operator === undefined || left === undefined || right === undefined) {
      return undefined;
    }
    if (operator === "&&" || operator === "||") {
      const l = condition(left);
      const r = condition(right);
      if (l === undefined || r === undefined) {
        return undefined;
      }
      return operator === "&&"
        ? canonicalAnd([l, r])
        : canonicalPredicate({ kind: "or", operands: [l, r] });
    }
    if (
      operator !== "<" && operator !== "<=" && operator !== "===" &&
      operator !== "!==" && operator !== ">=" && operator !== ">"
    ) {
      return undefined;
    }
    if (operator === "===" || operator === "!==") {
      const discrete = discreteCondition(left, operator, right);
      if (discrete !== undefined) {
        return discrete;
      }
    }
    const l = linear(left);
    const r = linear(right);
    if (l !== undefined && r !== undefined) {
      return compare(l, operator, r);
    }
    const rl = realExpr(left);
    const rr = realExpr(right);
    if (rl !== undefined && rr !== undefined) {
      return realCompare(rl, operator, rr);
    }
    return undefined;
  }
  function discreteLiteralValue(node: NodeId): string | boolean | undefined {
    const inner = unparen(tree, node);
    if (kindOf(tree, inner) !== SyntaxKind.LiteralExpr) return undefined;
    const value = literalOf(tree, inner);
    return typeof value === "string" || typeof value === "boolean"
      ? value
      : undefined;
  }
  function discreteCondition(
    left: NodeId,
    operator: "===" | "!==",
    right: NodeId,
  ): Predicate | undefined {
    const leftLit = discreteLiteralValue(left);
    const rightLit = discreteLiteralValue(right);
    if (leftLit === undefined && rightLit === undefined) return undefined;
    if (leftLit !== undefined && rightLit !== undefined) {
      return constant(
        operator === "===" ? leftLit === rightLit : leftLit !== rightLit,
      );
    }
    const target = leftLit === undefined ? left : right;
    const value = leftLit !== undefined ? leftLit : rightLit;
    if (value === undefined) return undefined;
    const path = pathOf(unparen(tree, target));
    if (path !== undefined) {
      if (typeof value === "string" && stringPath(path)) {
        const atom = equalsLiteral(path, value);
        return operator === "===" ? atom : not(atom);
      }
      if (typeof value === "boolean" && booleanPath(path)) {
        const atom = equalsLiteral(path, value);
        return operator === "===" ? atom : not(atom);
      }
    }
    return undefined;
  }
  function thenCondition(node: NodeId): Predicate | undefined {
    const inner = unparen(tree, node);
    if (kindOf(tree, inner) === SyntaxKind.BinaryExpr) {
      const operator = operatorOf(tree, inner);
      const children = kidsOf(tree, inner);
      const left = children[0];
      const right = children[1];
      if (left !== undefined && right !== undefined) {
        if (operator === "&&") {
          const l = thenCondition(left);
          const r = thenCondition(right);
          if (l !== undefined && r !== undefined) {
            return canonicalAnd([l, r]);
          }
          return l ?? r;
        }
        if (operator === "||") {
          const l = thenCondition(left);
          const r = thenCondition(right);
          if (l !== undefined && r !== undefined) {
            return canonicalPredicate({ kind: "or", operands: [l, r] });
          }
          return undefined;
        }
      }
    }
    return condition(node);
  }
  function matchLiteral(
    subject: NodeId,
    value: string | number | boolean,
  ): Predicate | undefined {
    if (typeof value === "string") {
      const path = pathOf(unparen(tree, subject));
      return path !== undefined && stringPath(path)
        ? equalsLiteral(path, value)
        : undefined;
    }
    if (typeof value === "boolean") {
      const path = pathOf(unparen(tree, subject));
      return path !== undefined && booleanPath(path)
        ? equalsLiteral(path, value)
        : undefined;
    }
    if (Number.isSafeInteger(value)) {
      const left = linear(subject);
      if (left !== undefined) {
        return compare(left, "===", {
          terms: emptyMap(),
          offset: bigInteger(value),
        });
      }
    }
    if (!Number.isFinite(value)) return undefined;
    const real = realExpr(subject);
    return real === undefined
      ? undefined
      : realCompare(real, "===", { kind: "const", value: value });
  }
  function effectivePredicate(id: TypeId): Predicate | undefined {
    const preds: Predicate[] = [];
    let current: TypeRef = table.named(id);
    let seen = emptySet<TypeRef>();
    for (const _step of indices(table.size() + 1)) {
      const unfolded = table.unfoldTransparent(current);
      if (seen.has(unfolded)) break;
      seen = seen.add(unfolded);
      const node = table.node(unfolded);
      if (node.kind !== "named" || !isTypeId(node.id)) break;
      if (node.id !== id && table.isSecret(node.id)) break;
      const pred = table.predicateOf(node.id);
      if (pred !== undefined) preds[preds.length] = pred;
      const base = table.nominalBodyOf(node.id);
      if (base === undefined) break;
      current = base;
    }
    if (preds.length === 0) return undefined;
    return preds.length === 1 ? preds[0] : canonicalAnd(preds);
  }
  function prove(node: NodeId, expected: TypeRef): RefinementDecision {
    const named = table.node(table.unfoldTransparent(expected));
    if (named.kind !== "named" || !isTypeId(named.id)) {
      return { status: "not-required" };
    }
    const id = named.id;
    const predicate = effectivePredicate(id);
    if (predicate === undefined) {
      return { status: "not-required" };
    }
    if (!table.ownsSealed(module, id) || table.isSecret(id)) {
      return { status: "failed", reason: "unknown" };
    }
    return proveTarget(
      id,
      predicate,
      (term) => linearAt(node, termPath(term), term.kind === "length"),
      (term) => realAt(node, termPath(term), term.kind === "length"),
      (path) => discreteAt(node, path),
      node,
    );
  }
  function proveLocal(id: LocalId, expected: TypeRef): RefinementDecision {
    const named = table.node(table.unfoldTransparent(expected));
    if (named.kind !== "named" || !isTypeId(named.id)) {
      return { status: "not-required" };
    }
    const target = named.id;
    const predicate = effectivePredicate(target);
    if (predicate === undefined) {
      return { status: "not-required" };
    }
    if (!table.ownsSealed(module, target) || table.isSecret(target)) {
      return { status: "failed", reason: "unknown" };
    }
    return proveTarget(
      target,
      predicate,
      (term) => {
        const path = [id, ...termPath(term)];
        const length = term.kind === "length";
        return !length && !integerPath(path)
          ? undefined
          : linearForPath(path, length);
      },
      (term) => {
        const path = [id, ...termPath(term)];
        if (term.kind === "length") {
          return {
            kind: "term",
            term: { kind: "length", path: path, unit: "utf16" },
          };
        }
        return numericPath(path)
          ? { kind: "term", term: { kind: "field", path: path } }
          : undefined;
      },
      (fieldPath) => {
        const path = [id, ...fieldPath];
        return discretePath(path) ? { kind: "path", path: path } : undefined;
      },
      undefined,
    );
  }
  function proveIdentity(node: NodeId, id: TypeId): RefinementDecision {
    const predicate = effectivePredicate(id);
    return predicate === undefined ? { status: "not-required" } : proveTarget(
      id,
      predicate,
      (term) => linearAt(node, termPath(term), term.kind === "length"),
      (term) => realAt(node, termPath(term), term.kind === "length"),
      (path) => discreteAt(node, path),
      node,
    );
  }
  function provePredicate(
    node: NodeId,
    exprType: TypeRef,
    target: TypeId,
    predicate: Predicate,
  ): RefinementDecision {
    const directGoal = substitute(
      predicate,
      (term) => linearAt(node, termPath(term), term.kind === "length"),
      (term) => realAt(node, termPath(term), term.kind === "length"),
      (path) => discreteAt(node, path),
    );
    if (directGoal !== undefined) {
      return proveGoal(target, directGoal, []);
    }
    const reduced = reducePredicate(
      predicate,
      (term) => nodeAtPath(node, termPath(term)),
      (term) => linearAt(node, termPath(term), term.kind === "length"),
      (term) => realAt(node, termPath(term), term.kind === "length"),
      (path) => discreteAt(node, path),
    );
    if (reduced !== undefined) {
      const decision = proveGoal(target, reduced, []);
      if (decision.status === "proved") return decision;
      if (decision.status === "failed" && decision.reason === "disproved") {
        return { status: "failed", reason: "unknown" };
      }
      return decision;
    }
    const inputFacts = [
      ...inputTypeAssumptions(table, exprType),
      ...exprInputFacts(node),
    ];
    if (inputFacts.length === 0) {
      return { status: "failed", reason: "unknown" };
    }
    return proveGoal(target, predicate, inputFacts);
  }
  function proveTypePredicate(
    exprType: TypeRef,
    target: TypeId,
    predicate: Predicate,
  ): RefinementDecision {
    const inputFacts = inputTypeAssumptions(table, exprType);
    if (inputFacts.length === 0) {
      return { status: "failed", reason: "unknown" };
    }
    return proveGoal(target, predicate, inputFacts);
  }
  function proveComparison(
    left: NodeId,
    operator: ComparisonOperator,
    right: NodeId,
    target: TypeId,
  ): RefinementDecision {
    const l = linear(left);
    const r = linear(right);
    if (l === undefined || r === undefined) {
      return { status: "failed", reason: "unknown" };
    }
    const goal = compare(l, operator, r);
    if (goal === undefined) {
      return { status: "failed", reason: "unknown" };
    }
    return proveGoal(target, goal, []);
  }
  function proveIndexBounds(
    array: NodeId,
    arrayType: TypeRef,
    index: NodeId,
  ): RefinementDecision {
    const idx = linear(index);
    if (idx === undefined) {
      return { status: "failed", reason: "unknown" };
    }
    const zero: Linear = { terms: emptyMap(), offset: 0n };
    const lower = compare(zero, "<=", idx);
    if (lower === undefined) {
      return { status: "failed", reason: "unknown" };
    }
    const xsLen = linearAt(array, [], true);
    if (xsLen !== undefined) {
      const upper = compare(idx, "<", xsLen);
      if (upper === undefined) {
        return { status: "failed", reason: "unknown" };
      }
      return proveGoal(IN_BOUNDS_INDEX_ID, canonicalAnd([lower, upper]), []);
    }
    const lenFacts = [
      ...inputTypeAssumptions(table, arrayType),
      ...exprBounds(array, linearForInput(true), true),
    ];
    if (lenFacts.length === 0) {
      return { status: "failed", reason: "unknown" };
    }
    const upper = compare(idx, "<", linearForInput(true));
    if (upper === undefined) {
      return { status: "failed", reason: "unknown" };
    }
    return proveGoal(
      IN_BOUNDS_INDEX_ID,
      canonicalAnd([lower, upper]),
      lenFacts,
    );
  }
  function tryProveSafeInt(
    left: NodeId | "zero",
    operator: "+" | "-" | "*",
    right: NodeId,
  ): RefinementProof | undefined {
    if (budget.remaining() < SAFE_INT_QUERY_STEPS) return undefined;
    const l: Linear | undefined = left === "zero"
      ? { terms: emptyMap(), offset: 0n }
      : linear(left);
    const r = linear(right);
    if (l === undefined || r === undefined) return undefined;
    const goal = safeIntGoal(l, operator, r);
    if (goal === undefined) return undefined;
    const assumptions = canonicalAnd([
      ...[...locals].flatMap((entry) =>
        typeAssumptionsAt(table, entry[1], [entry[0]], undefined)
      ),
      ...aliases,
      ...branches,
    ]);
    // Skip solver on non-constant goals when there are no facts in scope.
    if (
      goal.kind !== "constant" &&
      assumptions.kind === "constant" && assumptions.value
    ) {
      return undefined;
    }
    const result = entails(assumptions, canonicalPredicate(goal), {
      maxSteps: SAFE_INT_QUERY_STEPS,
    });
    if (!result.ok || result.value.status !== "proved") return undefined;
    budget = budget.spend(result.value.stepsUsed);
    return { target: SAFE_INT_ID, certificate: result.value.certificate };
  }
  function tryProveSafeRound(
    arg: NodeId,
    typeOfNode: (node: NodeId) => TypeRef | undefined,
  ): RefinementProof | undefined {
    if (budget.remaining() < SAFE_INT_QUERY_STEPS) return undefined;
    const goal = safeRoundGoal(arg, ROUND_SAFE_MAX, 0, typeOfNode);
    if (goal === undefined) return undefined;
    const canonicalGoal = canonicalPredicate(goal);
    const assumptions = buildAssumptions([], canonicalGoal);
    if (
      canonicalGoal.kind !== "constant" &&
      assumptions.kind === "constant" && assumptions.value
    ) {
      return undefined;
    }
    const result = entails(assumptions, canonicalGoal, {
      maxSteps: SAFE_INT_QUERY_STEPS,
    });
    if (!result.ok || result.value.status !== "proved") return undefined;
    budget = budget.spend(result.value.stepsUsed);
    return { target: SAFE_INT_ID, certificate: result.value.certificate };
  }
  function checkGuard(
    predicate: Predicate,
  ): "proved" | "disproved" | "unknown" {
    if (budget.remaining() === 0) return "unknown";
    const maxSteps = Math.min(REFINEMENT_QUERY_STEPS, budget.remaining());
    const canonicalGoal = canonicalPredicate(predicate);
    const assumptions = buildAssumptions([], canonicalGoal);
    const result = entails(assumptions, canonicalGoal, {
      maxSteps: maxSteps,
    });
    if (!result.ok) return "unknown";
    budget = budget.spend(result.value.stepsUsed);
    if (result.value.status === "proved") return "proved";
    if (result.value.status === "disproved") return "disproved";
    return "unknown";
  }
  function buildAssumptions(
    extraAssumptions: readonly Predicate[],
    goal: Predicate,
  ): Predicate {
    const base: Predicate[] = [
      ...[...locals].flatMap((entry) =>
        typeAssumptionsAt(table, entry[1], [entry[0]], undefined)
      ),
      ...aliases,
      ...branches,
      ...extraAssumptions,
    ];
    let discretePaths = emptyMap<string, readonly string[]>();
    for (const fact of base) {
      discretePaths = collectDiscretePaths(fact, discretePaths);
    }
    discretePaths = collectDiscretePaths(goal, discretePaths);
    const sortedKeys = [...discretePaths.keys()].sort(compareText);
    for (const key of sortedKeys) {
      const path = discretePaths.get(key);
      if (path === undefined) continue;
      const domain = finiteStringDomainAtLocalPath(path);
      if (domain !== undefined) {
        base[base.length] = canonicalPredicate({
          kind: "or",
          operands: domain.map((val) => equalsLiteral(path, val)),
        });
      }
    }
    return canonicalAnd(base);
  }
  function proveTarget(
    target: TypeId,
    predicate: Predicate,
    resolveTerm: (term: Term) => Linear | undefined,
    resolveReal: (term: Term) => RealOperand | undefined,
    resolveDiscrete: (path: readonly string[]) => DiscreteOperand | undefined,
    node: NodeId | undefined,
  ): RefinementDecision {
    const goal = substitute(
      predicate,
      resolveTerm,
      resolveReal,
      resolveDiscrete,
    );
    if (goal !== undefined) {
      return proveGoal(target, goal, []);
    }
    if (node !== undefined) {
      const reduced = reducePredicate(
        predicate,
        (term) => nodeAtPath(node, termPath(term)),
        resolveTerm,
        resolveReal,
        resolveDiscrete,
      );
      if (reduced !== undefined) {
        const decision = proveGoal(target, reduced, []);
        if (decision.status === "proved") return decision;
        if (decision.status === "failed" && decision.reason === "disproved") {
          return { status: "failed", reason: "unknown" };
        }
        return decision;
      }
    }
    const inputFacts = node === undefined ? [] : exprInputFacts(node);
    if (inputFacts.length === 0) {
      return { status: "failed", reason: "unknown" };
    }
    return proveGoal(target, predicate, inputFacts);
  }
  function proveGoal(
    target: TypeId,
    goal: Predicate,
    extraAssumptions: readonly Predicate[],
  ): RefinementDecision {
    if (budget.remaining() === 0) {
      return { status: "failed", reason: "exhausted" };
    }
    const maxSteps = Math.min(REFINEMENT_QUERY_STEPS, budget.remaining());
    const canonicalGoal = canonicalPredicate(goal);
    const assumptions = buildAssumptions(extraAssumptions, canonicalGoal);
    const result = entails(assumptions, canonicalGoal, {
      maxSteps: maxSteps,
    });
    if (!result.ok) {
      return { status: "failed", reason: "unknown" };
    }
    budget = budget.spend(result.value.stepsUsed);
    if (result.value.status === "unknown") {
      return {
        status: "failed",
        reason: result.value.reason === "exhausted" ? "exhausted" : "unknown",
      };
    }
    if (result.value.status === "disproved") {
      return { status: "failed", reason: "disproved" };
    }
    return {
      status: "proved",
      proof: { target: target, certificate: result.value.certificate },
    };
  }
  function aliasEquations(
    id: LocalId,
    type: TypeRef,
    init: NodeId,
  ): Predicate[] {
    const result: Predicate[] = [];
    for (const path of proofPaths(table, type, undefined, undefined)) {
      if (path.kind === "real") {
        const right = realAt(init, path.path, false);
        if (right !== undefined) {
          const left: RealOperand = {
            kind: "term",
            term: { kind: "field", path: [id, ...path.path] },
          };
          const equal = realCompare(left, "===", right);
          if (equal !== undefined) result[result.length] = equal;
        }
        continue;
      }
      if (path.kind === "discrete") {
        const right = discreteAt(init, path.path);
        if (right?.kind === "const") {
          result[result.length] = equalsLiteral(
            [id, ...path.path],
            right.value,
          );
        }
        continue;
      }
      const isLength = path.kind === "length";
      const right = linearAt(init, path.path, isLength);
      if (right === undefined) {
        if (path.path.length === 0) {
          const left = linearForPath([id], isLength);
          for (const bound of exprBounds(init, left, isLength)) {
            result[result.length] = bound;
          }
        }
        continue;
      }
      const left = linearForPath([id, ...path.path], isLength);
      const equal = compare(left, "===", right);
      if (equal !== undefined) result[result.length] = equal;
    }
    return result;
  }
  function builtinCallParts(
    node: NodeId,
  ): { readonly name: string; readonly args: readonly NodeId[] } | undefined {
    if (kindOf(tree, node) !== SyntaxKind.CallExpr) return undefined;
    const kids = kidsOf(tree, node);
    const callee = kids[0];
    const argList = kids.find((kid) =>
      kindOf(tree, kid) === SyntaxKind.ArgList
    );
    const target = callee === undefined
      ? undefined
      : targets.get(unparen(tree, callee));
    if (target?.kind !== "builtin") return undefined;
    return {
      name: target.name,
      args: argList === undefined ? [] : kidsOf(tree, argList),
    };
  }
  /** The bounds that the facts in scope give for an integer operand. */
  function operandBounds(node: NodeId): Bounds {
    const value = linear(node);
    if (value === undefined) return UNBOUNDED;
    const terms = [...value.terms].filter((entry) =>
      entry[1].coefficient !== 0n
    );
    if (terms.length === 0) return { lo: value.offset, hi: value.offset };
    if (terms.length > 1 || terms[0][1].coefficient !== 1n) return UNBOUNDED;
    const key = terms[0][0];
    const known = canonicalAnd([
      ...[...locals].flatMap((entry) =>
        typeAssumptionsAt(table, entry[1], [entry[0]], undefined)
      ),
      ...aliases,
      ...branches,
    ]);
    let lo = terms[0][1].term.kind === "length" ? 0n : undefined;
    let hi: bigint | undefined;
    for (const fact of known.kind === "and" ? known.operands : [known]) {
      // For integers, `!(l - r <= m)` is `r - l <= -m - 1`.
      const negated = fact.kind === "not";
      const bound = fact.kind === "not" ? fact.operand : fact;
      if (bound.kind !== "difference") continue;
      const left = negated ? bound.right : bound.left;
      const right = negated ? bound.left : bound.right;
      const maximum = bigInteger(bound.maximum);
      const max = negated ? -maximum - 1n : maximum;
      if (right.kind === "zero" && termKey(left) === key) hi = least(hi, max);
      if (left.kind === "zero" && termKey(right) === key) {
        lo = greatest(lo, -max);
      }
    }
    return {
      lo: lo === undefined ? undefined : lo + value.offset,
      hi: hi === undefined ? undefined : hi + value.offset,
    };
  }
  /** The facts about the value of `a % b` and `div(a, b)` on integers. */
  function divisionFacts(node: NodeId, target: Linear): Predicate[] {
    const call = builtinCallParts(node);
    const type = typeOf(node);
    const remainder = kindOf(tree, node) === SyntaxKind.BinaryExpr &&
      operatorOf(tree, node) === "%" && type !== undefined &&
      isIntegerType(table, type);
    if (!remainder && call?.name !== "div") return [];
    const operands = call === undefined ? kidsOf(tree, node) : call.args;
    if (operands.length !== 2) return [];
    const divisor = operandBounds(operands[1]);
    const positive = divisor.lo !== undefined && divisor.lo > 0n;
    const negative = divisor.hi !== undefined && divisor.hi < 0n;
    if (!positive && !negative) return [];
    const dividend = operandBounds(operands[0]);
    const range = remainder
      ? remainderBounds(dividend, divisor)
      : quotientBounds(dividend, divisor);
    const value = linear(operands[0]);
    const facts = [
      range.lo === undefined
        ? undefined
        : compare({ terms: emptyMap(), offset: range.lo }, "<=", target),
      range.hi === undefined
        ? undefined
        : compare(target, "<=", { terms: emptyMap(), offset: range.hi }),
      // Neither result is larger than a dividend that is not negative.
      value === undefined || dividend.lo === undefined || dividend.lo < 0n
        ? undefined
        : compare(target, "<=", value),
    ];
    return facts.flatMap((fact) => fact === undefined ? [] : [fact]);
  }
  function exprBounds(
    node: NodeId,
    target: Linear,
    length: boolean,
  ): Predicate[] {
    const inner = unparen(tree, node);
    const wrapped = nominalArg(inner, !length);
    if (wrapped !== undefined) return exprBounds(wrapped, target, length);
    const call = builtinCallParts(inner);
    const zero: Linear = { terms: emptyMap(), offset: 0n };
    if (!length) {
      if (call?.name === "len" && call.args.length === 1) {
        const innerBounds = exprBounds(call.args[0], target, true);
        if (innerBounds.length > 0) return innerBounds;
        const lower = compare(zero, "<=", target);
        return lower === undefined ? [] : [lower];
      }
      if (
        kindOf(tree, inner) === SyntaxKind.BinaryExpr &&
        operatorOf(tree, inner) === "*"
      ) {
        const kids = kidsOf(tree, inner);
        const leftNode = kids[0];
        const rightNode = kids[1];
        if (leftNode !== undefined && rightNode !== undefined) {
          const leftLin = linear(leftNode);
          const rightLin = linear(rightNode);
          let factor: bigint | undefined;
          let other: Linear | undefined;
          if (leftLin !== undefined && leftLin.terms.size === 0) {
            factor = leftLin.offset;
            other = rightLin;
          } else if (rightLin !== undefined && rightLin.terms.size === 0) {
            factor = rightLin.offset;
            other = leftLin;
          }
          if (factor === 0n) {
            const eq = compare(target, "===", zero);
            return eq === undefined ? [] : [eq];
          }
          if (factor !== undefined && factor > 0n && other !== undefined) {
            const geTarget = compare(zero, "<=", target);
            const ltOther = compare(other, "<", zero);
            const ltTarget = compare(target, "<", zero);
            const geOther = compare(zero, "<=", other);
            const out: Predicate[] = [];
            if (ltOther !== undefined && geTarget !== undefined) {
              out[out.length] = canonicalPredicate({
                kind: "or",
                operands: [ltOther, geTarget],
              });
            }
            if (geOther !== undefined && ltTarget !== undefined) {
              out[out.length] = canonicalPredicate({
                kind: "or",
                operands: [geOther, ltTarget],
              });
            }
            return out;
          }
        }
      }
      return divisionFacts(inner, target);
    }
    if (
      (call?.name === "map" || call?.name === "sort") &&
      call.args.length >= 1
    ) {
      return exprBounds(call.args[0], target, true);
    }
    if (
      (call?.name === "filter" || call?.name === "filterMap") &&
      call.args.length >= 1
    ) {
      const out: Predicate[] = [];
      const lower = compare(zero, "<=", target);
      if (lower !== undefined) out[out.length] = lower;
      const xsLen = linearAt(call.args[0], [], true);
      if (xsLen !== undefined) {
        const upper = compare(target, "<=", xsLen);
        if (upper !== undefined) out[out.length] = upper;
      }
      return out;
    }
    if (kindOf(tree, inner) === SyntaxKind.ListExpr) {
      const items = kidsOf(tree, inner);
      const nonSpreads = items.filter((kid) =>
        kindOf(tree, kid) !== SyntaxKind.SpreadElement
      ).length;
      const out: Predicate[] = [];
      if (nonSpreads > 0) {
        const lower = compare(
          { terms: emptyMap(), offset: bigInteger(nonSpreads) },
          "<=",
          target,
        );
        if (lower !== undefined) out[out.length] = lower;
      }
      for (const kid of items) {
        if (kindOf(tree, kid) !== SyntaxKind.SpreadElement) continue;
        const spreadArg = kidsOf(tree, kid)[0];
        if (spreadArg === undefined) continue;
        const spreadLen = linearAt(spreadArg, [], true);
        if (spreadLen !== undefined) {
          const bound = compare(
            addLinear(
              spreadLen,
              { terms: emptyMap(), offset: bigInteger(nonSpreads) },
              1n,
            ),
            "<=",
            target,
          );
          if (bound !== undefined) out[out.length] = bound;
        }
      }
      return out;
    }
    return [];
  }
  function exprInputFacts(node: NodeId): Predicate[] {
    return [
      ...exprBounds(node, linearForInput(false), false),
      ...exprBounds(node, linearForInput(true), true),
    ];
  }
  function nodeAtPath(
    node: NodeId,
    path: readonly string[],
  ): NodeId | undefined {
    const inner = unparen(tree, node);
    if (path.length === 0) return inner;
    const wrapped = nominalArg(inner, false);
    if (wrapped !== undefined) return nodeAtPath(wrapped, path);
    const field = recordField(inner, path[0]);
    if (field !== undefined) return nodeAtPath(field, path.slice(1));
    return undefined;
  }
  function reducePredicate(
    predicate: Predicate,
    resolveNode: (term: Term) => NodeId | undefined,
    resolveTerm: (term: Term) => Linear | undefined,
    resolveReal: (term: Term) => RealOperand | undefined,
    resolveDiscrete: (path: readonly string[]) => DiscreteOperand | undefined,
  ): Predicate | undefined {
    if (predicate.kind === "constant") return predicate;
    if (predicate.kind === "not") {
      return substitute(predicate, resolveTerm, resolveReal, resolveDiscrete);
    }
    if (predicate.kind === "equals-literal") {
      return substitute(predicate, resolveTerm, resolveReal, resolveDiscrete);
    }
    if (predicate.kind === "real-difference") {
      return substitute(predicate, resolveTerm, resolveReal, resolveDiscrete);
    }
    if (predicate.kind === "and") {
      const parts: Predicate[] = [];
      for (const op of predicate.operands) {
        const direct = substitute(
          op,
          resolveTerm,
          resolveReal,
          resolveDiscrete,
        );
        const next = direct ??
          reducePredicate(
            op,
            resolveNode,
            resolveTerm,
            resolveReal,
            resolveDiscrete,
          );
        if (next === undefined) return undefined;
        parts[parts.length] = next;
      }
      return canonicalAnd(parts);
    }
    if (predicate.kind === "or") {
      const parts: Predicate[] = [];
      for (const op of predicate.operands) {
        const direct = substitute(
          op,
          resolveTerm,
          resolveReal,
          resolveDiscrete,
        );
        const next = direct ??
          reducePredicate(
            op,
            resolveNode,
            resolveTerm,
            resolveReal,
            resolveDiscrete,
          );
        if (next !== undefined) parts[parts.length] = next;
      }
      if (parts.length === 0) return undefined;
      return parts.length === 1
        ? parts[0]
        : canonicalPredicate({ kind: "or", operands: parts });
    }
    const max = bigInteger(predicate.maximum);
    if (
      predicate.left.kind === "zero" &&
      (predicate.right.kind === "input" || predicate.right.kind === "field")
    ) {
      const targetNode = resolveNode(predicate.right);
      return targetNode === undefined
        ? undefined
        : reduceBound(targetNode, -max, "lower", 0);
    }
    if (
      predicate.right.kind === "zero" &&
      (predicate.left.kind === "input" || predicate.left.kind === "field")
    ) {
      const targetNode = resolveNode(predicate.left);
      return targetNode === undefined
        ? undefined
        : reduceBound(targetNode, max, "upper", 0);
    }
    return undefined;
  }
  function floorDiv(n: bigint, d: bigint): bigint {
    return n >= 0n ? n / d : -((-n + d - 1n) / d);
  }
  function ceilDiv(n: bigint, d: bigint): bigint {
    return n >= 0n ? (n + d - 1n) / d : -((-n) / d);
  }
  function reduceBound(
    node: NodeId,
    k: bigint,
    dir: "lower" | "upper",
    depth: number,
  ): Predicate | undefined {
    if (depth > 4) return undefined;
    const inner = unparen(tree, node);
    const wrapped = nominalArg(inner, true);
    if (wrapped !== undefined) return reduceBound(wrapped, k, dir, depth);
    const lin = linear(inner);
    if (lin !== undefined) {
      const c: Linear = { terms: emptyMap(), offset: k };
      const direct = dir === "lower"
        ? compare(c, "<=", lin)
        : compare(lin, "<=", c);
      if (direct !== undefined) return direct;
    }
    if (kindOf(tree, inner) !== SyntaxKind.BinaryExpr) return undefined;
    const operator = operatorOf(tree, inner);
    const kids = kidsOf(tree, inner);
    const leftNode = kids[0];
    const rightNode = kids[1];
    if (leftNode === undefined || rightNode === undefined) return undefined;
    if (operator === "+") {
      if (k === 0n) {
        const l = reduceBound(leftNode, 0n, dir, depth + 1);
        const r = reduceBound(rightNode, 0n, dir, depth + 1);
        return l !== undefined && r !== undefined
          ? canonicalAnd([l, r])
          : undefined;
      }
      const halfLo = floorDiv(k, 2n);
      const halfHi = k - halfLo;
      const pairs: (readonly [bigint, bigint])[] = [[k, 0n], [0n, k]];
      if (halfLo !== 0n && halfHi !== 0n) {
        pairs[pairs.length] = [halfLo, halfHi];
        if (halfLo !== halfHi) pairs[pairs.length] = [halfHi, halfLo];
      }
      const branches: Predicate[] = [];
      for (const pair of pairs) {
        const l = reduceBound(leftNode, pair[0], dir, depth + 1);
        const r = reduceBound(rightNode, pair[1], dir, depth + 1);
        if (l !== undefined && r !== undefined) {
          branches[branches.length] = canonicalAnd([l, r]);
        }
      }
      if (branches.length === 0) return undefined;
      return branches.length === 1
        ? branches[0]
        : canonicalPredicate({ kind: "or", operands: branches });
    }
    if (operator === "-") {
      const otherDir: "lower" | "upper" = dir === "lower" ? "upper" : "lower";
      const pairs: (readonly [bigint, bigint])[] = k === 0n
        ? [[0n, 0n]]
        : [[k, 0n], [0n, -k]];
      const branches: Predicate[] = [];
      for (const pair of pairs) {
        const l = reduceBound(leftNode, pair[0], dir, depth + 1);
        const r = reduceBound(rightNode, pair[1], otherDir, depth + 1);
        if (l !== undefined && r !== undefined) {
          branches[branches.length] = canonicalAnd([l, r]);
        }
      }
      if (branches.length === 0) return undefined;
      return branches.length === 1
        ? branches[0]
        : canonicalPredicate({ kind: "or", operands: branches });
    }
    if (operator === "*") {
      const leftLin = linear(leftNode);
      const rightLin = linear(rightNode);
      let factor: bigint | undefined;
      let other: NodeId | undefined;
      if (leftLin !== undefined && leftLin.terms.size === 0) {
        factor = leftLin.offset;
        other = rightNode;
      } else if (rightLin !== undefined && rightLin.terms.size === 0) {
        factor = rightLin.offset;
        other = leftNode;
      }
      if (factor !== undefined && other !== undefined) {
        if (factor === 0n) {
          return constant(dir === "lower" ? 0n >= k : 0n <= k);
        }
        if (factor > 0n) {
          return dir === "lower"
            ? reduceBound(other, ceilDiv(k, factor), "lower", depth + 1)
            : reduceBound(other, floorDiv(k, factor), "upper", depth + 1);
        }
        const d = -factor;
        return dir === "lower"
          ? reduceBound(other, floorDiv(-k, d), "upper", depth + 1)
          : reduceBound(other, ceilDiv(-k, d), "lower", depth + 1);
      }
      const cases = productBoundCases(k, dir);
      const branches: Predicate[] = [];
      for (const item of cases) {
        const l = reduceBound(leftNode, item[0], item[1], depth + 1);
        const r = reduceBound(rightNode, item[2], item[3], depth + 1);
        if (l !== undefined && r !== undefined) {
          branches[branches.length] = canonicalAnd([l, r]);
        }
      }
      if (branches.length === 0) return undefined;
      return branches.length === 1
        ? branches[0]
        : canonicalPredicate({ kind: "or", operands: branches });
    }
    return undefined;
  }
  function productBoundCases(
    k: bigint,
    dir: "lower" | "upper",
  ): readonly (readonly [
    bigint,
    "lower" | "upper",
    bigint,
    "lower" | "upper",
  ])[] {
    if (dir === "lower") {
      if (k <= 0n) {
        return [[0n, "lower", 0n, "lower"], [0n, "upper", 0n, "upper"]];
      }
      if (k === 1n) {
        return [[1n, "lower", 1n, "lower"], [-1n, "upper", -1n, "upper"]];
      }
      return [
        [k, "lower", 1n, "lower"],
        [1n, "lower", k, "lower"],
        [-k, "upper", -1n, "upper"],
        [-1n, "upper", -k, "upper"],
      ];
    }
    if (k >= 0n) {
      return [[0n, "lower", 0n, "upper"], [0n, "upper", 0n, "lower"]];
    }
    if (k === -1n) {
      return [[1n, "lower", -1n, "upper"], [-1n, "upper", 1n, "lower"]];
    }
    return [
      [-k, "lower", -1n, "upper"],
      [1n, "lower", k, "upper"],
      [k, "upper", 1n, "lower"],
      [-1n, "upper", -k, "lower"],
    ];
  }
  function nominalArg(
    node: NodeId,
    requireInteger: boolean,
  ): NodeId | undefined {
    if (kindOf(tree, node) !== SyntaxKind.CallExpr) {
      return undefined;
    }
    const kids = kidsOf(tree, node);
    const callee = kids[0];
    const argList = kids.find((kid) =>
      kindOf(tree, kid) === SyntaxKind.ArgList
    );
    if (callee === undefined || argList === undefined) {
      return undefined;
    }
    const args = kidsOf(tree, argList);
    if (args.length !== 1) {
      return undefined;
    }
    const target = targets.get(unparen(tree, callee));
    if (target === undefined) {
      return undefined;
    }
    if (target.kind === "error") {
      return requireInteger ? undefined : args[0];
    }
    if (
      target.kind === "type" && !isClosedUnitId(target.id) &&
      !table.isSecret(target.id) &&
      table.nominalBodyOf(target.id) !== undefined
    ) {
      if (requireInteger && !isIntegerType(table, table.named(target.id))) {
        return undefined;
      }
      return args[0];
    }
    return undefined;
  }
  function linearAt(
    node: NodeId,
    path: readonly string[],
    length: boolean,
  ): Linear | undefined {
    const inner = unparen(tree, node);
    if (path.length > 0) {
      const wrapped = nominalArg(inner, false);
      if (wrapped !== undefined) {
        return linearAt(wrapped, path, length);
      }
      const field = recordField(inner, path[0]);
      if (field !== undefined) {
        return linearAt(field, path.slice(1), length);
      }
      // The operand of a spread in a record update.
      const first = kindOf(tree, inner) === SyntaxKind.RecordExpr
        ? kidsOf(tree, inner)[0]
        : undefined;
      const spread = first !== undefined &&
          kindOf(tree, first) === SyntaxKind.SpreadField
        ? kidsOf(tree, first)[0]
        : undefined;
      if (spread !== undefined) {
        return linearAt(spread, path, length);
      }
      const base = pathOf(inner);
      if (base === undefined) {
        return undefined;
      }
      const target = [...base, ...path];
      return !length && !integerPath(target)
        ? undefined
        : linearForPath(target, length);
    }
    if (length) {
      const wrapped = nominalArg(inner, false);
      if (wrapped !== undefined) {
        return linearAt(wrapped, path, length);
      }
      const literal = literalOf(tree, inner);
      if (typeof literal === "string") {
        return { terms: emptyMap(), offset: bigInteger(literal.length) };
      }
      if (kindOf(tree, inner) === SyntaxKind.ListExpr) {
        const items = kidsOf(tree, inner);
        const spreads = items.filter((kid) =>
          kindOf(tree, kid) === SyntaxKind.SpreadElement
        );
        if (spreads.length === 0) {
          return { terms: emptyMap(), offset: bigInteger(items.length) };
        }
        if (spreads.length === 1) {
          const spreadArg = kidsOf(tree, spreads[0])[0];
          const spreadLen = spreadArg === undefined
            ? undefined
            : linearAt(spreadArg, [], true);
          if (spreadLen !== undefined) {
            return addLinear(
              spreadLen,
              { terms: emptyMap(), offset: bigInteger(items.length - 1) },
              1n,
            );
          }
        }
        return undefined;
      }
      const call = builtinCallParts(inner);
      if (
        (call?.name === "map" || call?.name === "sort") &&
        call.args.length >= 1
      ) {
        return linearAt(call.args[0], [], true);
      }
      const base = pathOf(inner);
      return base === undefined ? undefined : linearForPath(base, true);
    }
    return linear(inner);
  }
  function linear(node: NodeId): Linear | undefined {
    const inner = unparen(tree, node);
    const wrapped = nominalArg(inner, true);
    if (wrapped !== undefined) {
      return linear(wrapped);
    }
    if (kindOf(tree, inner) === SyntaxKind.CallExpr) {
      const kids = kidsOf(tree, inner);
      const callee = kids[0];
      const argList = kids.find((kid) =>
        kindOf(tree, kid) === SyntaxKind.ArgList
      );
      const args = argList === undefined ? [] : kidsOf(tree, argList);
      const target = callee === undefined
        ? undefined
        : targets.get(unparen(tree, callee));
      if (
        target?.kind === "builtin" && target.name === "len" &&
        args.length === 1
      ) {
        return linearAt(args[0], [], true);
      }
    }
    if (kindOf(tree, inner) === SyntaxKind.LiteralExpr) {
      const value = literalOf(tree, inner);
      if (
        typeof value !== "number" || !Number.isSafeInteger(value) || value < 0
      ) {
        return undefined;
      }
      return { terms: emptyMap(), offset: bigInteger(value) };
    }
    const path = pathOf(inner);
    if (path !== undefined && integerPath(path)) {
      return linearForPath(path, false);
    }
    if (kindOf(tree, inner) === SyntaxKind.UnaryExpr) {
      // `-e` reads as `0 - e`. `!e` gives no fact.
      const operand = kidsOf(tree, inner)[0];
      if (
        unaryOperatorOf(tree, inner)?.operator !== "-"
      ) {
        return undefined;
      }
      const value = linear(operand);
      return value === undefined
        ? undefined
        : addLinear({ terms: emptyMap(), offset: 0n }, value, -1n);
    }
    if (kindOf(tree, inner) !== SyntaxKind.BinaryExpr) {
      return undefined;
    }
    const operator = operatorOf(tree, inner);
    const children = kidsOf(tree, inner);
    const leftNode = children[0];
    const rightNode = children[1];
    if (
      (operator !== "+" && operator !== "-") || leftNode === undefined ||
      rightNode === undefined
    ) {
      return undefined;
    }
    const left = linear(leftNode);
    const right = linear(rightNode);
    if (left === undefined || right === undefined) {
      return undefined;
    }
    return addLinear(left, right, operator === "+" ? 1n : -1n);
  }
  function pathOf(node: NodeId): readonly string[] | undefined {
    const kind = kindOf(tree, node);
    if (kind === SyntaxKind.ShorthandField) {
      const name = kidsOf(tree, node).find((part) =>
        kindOf(tree, part) === SyntaxKind.Name
      );
      return name === undefined ? undefined : pathOf(name);
    }
    if (kind === SyntaxKind.NameExpr || kind === SyntaxKind.Name) {
      const target = targets.get(node);
      return target?.kind === "local" && locals.has(target.id)
        ? [target.id]
        : undefined;
    }
    if (kind !== SyntaxKind.FieldExpr) {
      return undefined;
    }
    const access = memberAccessParts(tree, node);
    const base = access.base;
    const member = access.member;
    if (base === undefined || member === undefined) {
      return undefined;
    }
    const path = pathOf(unparen(tree, base));
    const name = nameTextOf(tree, member);
    return path === undefined || name === undefined
      ? undefined
      : [...path, name];
  }
  function nominalArgNumeric(node: NodeId): NodeId | undefined {
    if (kindOf(tree, node) !== SyntaxKind.CallExpr) return undefined;
    const kids = kidsOf(tree, node);
    const callee = kids[0];
    const argList = kids.find((kid) =>
      kindOf(tree, kid) === SyntaxKind.ArgList
    );
    if (callee === undefined || argList === undefined) return undefined;
    const args = kidsOf(tree, argList);
    if (args.length !== 1) return undefined;
    const target = targets.get(unparen(tree, callee));
    if (
      target?.kind === "type" &&
      (target.id === DURATION_ID || !isClosedUnitId(target.id)) &&
      !table.isSecret(target.id) &&
      table.nominalBodyOf(target.id) !== undefined &&
      isNumberType(table, table.named(target.id))
    ) {
      return args[0];
    }
    return undefined;
  }
  function realAt(
    node: NodeId,
    path: readonly string[],
    length: boolean,
  ): RealOperand | undefined {
    const inner = unparen(tree, node);
    if (path.length > 0) {
      const wrapped = nominalArg(inner, false);
      if (wrapped !== undefined) return realAt(wrapped, path, length);
      const field = recordField(inner, path[0]);
      if (field !== undefined) return realAt(field, path.slice(1), length);
      const first = kindOf(tree, inner) === SyntaxKind.RecordExpr
        ? kidsOf(tree, inner)[0]
        : undefined;
      const spread = first !== undefined &&
          kindOf(tree, first) === SyntaxKind.SpreadField
        ? kidsOf(tree, first)[0]
        : undefined;
      if (spread !== undefined) return realAt(spread, path, length);
      const base = pathOf(inner);
      if (base === undefined) return undefined;
      const target = [...base, ...path];
      if (length) {
        return {
          kind: "term",
          term: { kind: "length", path: target, unit: "utf16" },
        };
      }
      return numericPath(target)
        ? { kind: "term", term: { kind: "field", path: target } }
        : undefined;
    }
    if (length) {
      const lin = linearAt(inner, [], true);
      if (lin === undefined) return undefined;
      if (lin.terms.size === 0) {
        const val = Number(lin.offset);
        return Number.isFinite(val) ? { kind: "const", value: val } : undefined;
      }
      if (lin.terms.size === 1 && lin.offset === 0n) {
        const entry = [...lin.terms.values()][0];
        if (entry !== undefined && entry.coefficient === 1n) {
          return { kind: "term", term: entry.term };
        }
      }
      return undefined;
    }
    return realExpr(inner);
  }
  function realExpr(node: NodeId): RealOperand | undefined {
    const inner = unparen(tree, node);
    const wrapped = nominalArgNumeric(inner);
    if (wrapped !== undefined) return realExpr(wrapped);
    const call = builtinCallParts(inner);
    if (call?.name === "len" && call.args.length === 1) {
      return realAt(call.args[0], [], true);
    }
    if (kindOf(tree, inner) === SyntaxKind.LiteralExpr) {
      const value = literalOf(tree, inner);
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return undefined;
      }
      return { kind: "const", value: Object.is(value, -0) ? 0 : value };
    }
    if (kindOf(tree, inner) === SyntaxKind.UnaryExpr) {
      if (unaryOperatorOf(tree, inner)?.operator !== "-") return undefined;
      const operand = kidsOf(tree, inner)[0];
      if (operand === undefined) return undefined;
      const sub = realExpr(operand);
      if (sub?.kind !== "const") return undefined;
      const neg = -sub.value;
      return { kind: "const", value: Object.is(neg, -0) ? 0 : neg };
    }
    const path = pathOf(inner);
    if (path !== undefined && numericPath(path)) {
      return { kind: "term", term: { kind: "field", path: path } };
    }
    return undefined;
  }
  function discreteAt(
    node: NodeId,
    path: readonly string[],
  ): DiscreteOperand | undefined {
    const inner = unparen(tree, node);
    if (path.length > 0) {
      const wrapped = nominalArg(inner, false);
      if (wrapped !== undefined) return discreteAt(wrapped, path);
      const field = recordField(inner, path[0]);
      if (field !== undefined) return discreteAt(field, path.slice(1));
      const first = kindOf(tree, inner) === SyntaxKind.RecordExpr
        ? kidsOf(tree, inner)[0]
        : undefined;
      const spread = first !== undefined &&
          kindOf(tree, first) === SyntaxKind.SpreadField
        ? kidsOf(tree, first)[0]
        : undefined;
      if (spread !== undefined) return discreteAt(spread, path);
      const base = pathOf(inner);
      if (base === undefined) return undefined;
      const target = [...base, ...path];
      return discretePath(target) ? { kind: "path", path: target } : undefined;
    }
    const wrapped = nominalArg(inner, false);
    if (wrapped !== undefined) return discreteAt(wrapped, path);
    const lit = discreteLiteralValue(inner);
    if (lit !== undefined) return { kind: "const", value: lit };
    const base = pathOf(inner);
    if (base !== undefined && discretePath(base)) {
      return { kind: "path", path: base };
    }
    return undefined;
  }
  function safeRoundGoal(
    node: NodeId,
    bound: number,
    depth: number,
    typeOfNode: (node: NodeId) => TypeRef | undefined,
  ): Predicate | undefined {
    if (depth > 4 || bound < 1) return undefined;
    const inner = unparen(tree, node);
    const wrapped = nominalArgNumeric(inner);
    if (wrapped !== undefined) {
      return safeRoundGoal(wrapped, bound, depth, typeOfNode);
    }
    const nodeType = typeOfNode(inner);
    if (
      depth === 0 && nodeType !== undefined &&
      isIntegerType(table, nodeType) && !isClosedUnitRef(table, nodeType)
    ) {
      return { kind: "constant", value: true };
    }
    const real = realExpr(inner);
    if (real !== undefined) {
      if (real.kind === "const") {
        return Math.abs(real.value) <= bound
          ? { kind: "constant", value: true }
          : undefined;
      }
      return realInRange(real, -bound, bound);
    }
    if (
      kindOf(tree, inner) === SyntaxKind.UnaryExpr &&
      unaryOperatorOf(tree, inner)?.operator === "-"
    ) {
      const operand = kidsOf(tree, inner)[0];
      return operand === undefined
        ? undefined
        : safeRoundGoal(operand, bound, depth + 1, typeOfNode);
    }
    if (kindOf(tree, inner) !== SyntaxKind.BinaryExpr) return undefined;
    const operator = operatorOf(tree, inner);
    const kids = kidsOf(tree, inner);
    const leftNode = kids[0];
    const rightNode = kids[1];
    if (leftNode === undefined || rightNode === undefined) return undefined;
    if (operator === "+" || operator === "-") {
      if (operator === "-") {
        const lReal = realExpr(leftNode);
        if (lReal?.kind === "const" && lReal.value === 0) {
          return safeRoundGoal(rightNode, bound, depth + 1, typeOfNode);
        }
      }
      const half = Math.floor(bound / 2);
      const l = safeRoundGoal(leftNode, half, depth + 1, typeOfNode);
      const r = safeRoundGoal(rightNode, half, depth + 1, typeOfNode);
      return l === undefined || r === undefined
        ? undefined
        : canonicalAnd([l, r]);
    }
    if (operator === "*") {
      const lReal = realExpr(leftNode);
      const rReal = realExpr(rightNode);
      let factor: number | undefined;
      let other: NodeId | undefined;
      if (lReal?.kind === "const") {
        factor = Math.abs(lReal.value);
        other = rightNode;
      } else if (rReal?.kind === "const") {
        factor = Math.abs(rReal.value);
        other = leftNode;
      }
      if (factor !== undefined && other !== undefined) {
        if (factor === 0) {
          return safeRoundGoal(other, bound, depth + 1, typeOfNode);
        }
        const nextBound = factor <= 1 ? bound : Math.floor(bound / factor);
        // Reversing a floating-point operation can round the bound up.
        if (nextBound * factor > bound) return undefined;
        return safeRoundGoal(other, nextBound, depth + 1, typeOfNode);
      }
      const sq = Math.floor(Math.sqrt(bound));
      if (sq * sq > bound) return undefined;
      const l = safeRoundGoal(leftNode, sq, depth + 1, typeOfNode);
      const r = safeRoundGoal(rightNode, sq, depth + 1, typeOfNode);
      return l === undefined || r === undefined
        ? undefined
        : canonicalAnd([l, r]);
    }
    if (operator === "/") {
      const rReal = realExpr(rightNode);
      if (rReal?.kind === "const") {
        const divisor = Math.abs(rReal.value);
        if (divisor === 0) return undefined;
        if (divisor >= 1) {
          const leftType = typeOfNode(unparen(tree, leftNode));
          if (
            leftType !== undefined && isIntegerType(table, leftType) &&
            !isClosedUnitRef(table, leftType) &&
            Number(MAX_SAFE_INT) / divisor <= bound
          ) {
            return { kind: "constant", value: true };
          }
          return safeRoundGoal(leftNode, bound, depth + 1, typeOfNode);
        }
        const shrunk = Math.floor(bound * divisor);
        if (shrunk / divisor > bound) return undefined;
        return safeRoundGoal(leftNode, shrunk, depth + 1, typeOfNode);
      }
      const l = safeRoundGoal(leftNode, bound, depth + 1, typeOfNode);
      if (l === undefined || rReal === undefined) return undefined;
      const geOne = realCompare({ kind: "const", value: 1 }, "<=", rReal);
      const leNegOne = realCompare(rReal, "<=", { kind: "const", value: -1 });
      if (geOne === undefined || leNegOne === undefined) return undefined;
      return canonicalAnd([
        l,
        canonicalPredicate({ kind: "or", operands: [geOne, leNegOne] }),
      ]);
    }
    return undefined;
  }
  function typesAtLocalPath(path: readonly string[]): readonly TypeRef[] {
    const id = path[0];
    const fields = path.slice(1);
    if (id === undefined || !isLocalId(id)) return [];
    const root = locals.get(id);
    if (root === undefined) return [];
    let types: readonly TypeRef[] = [root];
    for (const name of fields) {
      const next: TypeRef[] = [];
      for (const type of types) {
        for (const member of flattenMembers(table, type)) {
          const raw = table.node(member);
          const resolved = raw.kind === "named" && isErrorId(raw.id)
            ? table.errorRecordOf(raw.id)
            : undefined;
          const node = resolved === undefined ? raw : table.node(resolved);
          if (node.kind !== "record") return [];
          const field = node.fields.find((candidate) =>
            candidate.name === name
          );
          if (field === undefined || field.optional) return [];
          next[next.length] = field.type;
        }
      }
      types = next;
    }
    return types;
  }
  function integerPath(path: readonly string[]): boolean {
    const types = typesAtLocalPath(path);
    return types.length > 0 &&
      types.every((type) => isIntegerType(table, type));
  }
  function numericPath(path: readonly string[]): boolean {
    const types = typesAtLocalPath(path);
    return types.length > 0 && types.every((type) => isNumberType(table, type));
  }
  function stringPath(path: readonly string[]): boolean {
    const types = typesAtLocalPath(path);
    return types.length > 0 && types.every((type) => isStringType(table, type));
  }
  function booleanPath(path: readonly string[]): boolean {
    const types = typesAtLocalPath(path);
    return types.length > 0 &&
      types.every((type) => isBooleanType(table, type));
  }
  function discretePath(path: readonly string[]): boolean {
    return stringPath(path) || booleanPath(path);
  }
  function finiteStringDomainAtLocalPath(
    path: readonly string[],
  ): readonly string[] | undefined {
    const types = typesAtLocalPath(path);
    if (types.length === 0) return undefined;
    let combined = emptySet<string>();
    for (const type of types) {
      const domain = finiteDiscreteDomainOf(table, type);
      if (domain === undefined) return undefined;
      for (const val of domain) {
        if (typeof val !== "string") return undefined;
        combined = combined.add(val);
      }
    }
    if (combined.size === 0 || combined.size > 16) return undefined;
    return [...combined].sort(compareText);
  }
  function recordField(node: NodeId, name: string): NodeId | undefined {
    if (kindOf(tree, node) !== SyntaxKind.RecordExpr) {
      return undefined;
    }
    const fields = kidsOf(tree, node);
    for (const field of fields) {
      const parts = kidsOf(tree, field);
      const label = parts.find((part) =>
        kindOf(tree, part) === SyntaxKind.Name
      );
      if (label === undefined || nameTextOf(tree, label) !== name) {
        continue;
      }
      const value = parts.find((part) => part !== label);
      return value ?? label;
    }
    return undefined;
  }
  const self: RefinementChecker = {
    snapshot: snapshot,
    restore: restore,
    leaveScope: leaveScope,
    join: join,
    addLocal: addLocal,
    addFieldLocal: addFieldLocal,
    addBranch: addBranch,
    addAttemptLowerBound: addAttemptLowerBound,
    clearDerivedFacts: clearDerivedFacts,
    condition: condition,
    thenCondition: thenCondition,
    matchLiteral: matchLiteral,
    prove: prove,
    proveLocal: proveLocal,
    proveIdentity: proveIdentity,
    provePredicate: provePredicate,
    proveTypePredicate: proveTypePredicate,
    proveComparison: proveComparison,
    proveIndexBounds: proveIndexBounds,
    tryProveSafeInt: tryProveSafeInt,
    tryProveSafeRound: tryProveSafeRound,
    checkGuard: checkGuard,
  };
  return self;
}
type RealOperand =
  | { readonly kind: "term"; readonly term: Term }
  | { readonly kind: "const"; readonly value: number };
type DiscreteOperand =
  | { readonly kind: "const"; readonly value: string | boolean }
  | { readonly kind: "path"; readonly path: readonly string[] };
function isClosedUnitRef(table: TypeTable, ref: TypeRef): boolean {
  return flattenIdentityMembers(table, ref).some((member) => {
    let current = table.unfoldTransparent(member);
    for (const _step of indices(table.size() + 1)) {
      const node = table.node(current);
      if (node.kind !== "named") return false;
      if (isClosedUnitId(node.id)) return true;
      if (isErrorId(node.id) || table.isSecret(node.id)) return false;
      const base = table.nominalBodyOf(node.id);
      if (base === undefined) return false;
      current = table.unfoldTransparent(base);
    }
    return false;
  });
}
function realCompare(
  left: RealOperand,
  operator: ComparisonOperator,
  right: RealOperand,
): Predicate | undefined {
  const built = realComparison(left, operator, right);
  return built.ok ? canonicalPredicate(built.value) : undefined;
}
function realInRange(
  operand: RealOperand,
  min: number,
  max: number,
): Predicate | undefined {
  const lo = realCompare({ kind: "const", value: min }, "<=", operand);
  const hi = realCompare(operand, "<=", { kind: "const", value: max });
  return lo === undefined || hi === undefined
    ? undefined
    : canonicalAnd([lo, hi]);
}
function collectDiscretePaths(
  predicate: Predicate,
  out: Map<string, readonly string[]>,
): Map<string, readonly string[]> {
  let result = out;
  if (predicate.kind === "equals-literal") {
    return result.set(JSON.stringify(predicate.path), predicate.path);
  }
  if (predicate.kind === "not") {
    return collectDiscretePaths(predicate.operand, result);
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    for (const op of predicate.operands) {
      result = collectDiscretePaths(op, result);
    }
  }
  return result;
}
function inRangePredicate(
  expr: Linear,
  min: bigint,
  max: bigint,
): Predicate | undefined {
  const lo = compare({ terms: emptyMap(), offset: min }, "<=", expr);
  const hi = compare(expr, "<=", { terms: emptyMap(), offset: max });
  return lo === undefined || hi === undefined
    ? undefined
    : canonicalAnd([lo, hi]);
}
function safeIntGoal(
  l: Linear,
  operator: "+" | "-" | "*",
  r: Linear,
): Predicate | undefined {
  if (operator === "+") {
    const sum = addLinear(l, r, 1n);
    const direct = inRangePredicate(sum, MIN_SAFE_INT, MAX_SAFE_INT);
    if (direct !== undefined) return direct;
    const leftHalf = inRangePredicate(l, MIN_HALF_SAFE_INT, HALF_SAFE_INT);
    const rightHalf = inRangePredicate(r, MIN_HALF_SAFE_INT, HALF_SAFE_INT);
    return leftHalf === undefined || rightHalf === undefined
      ? undefined
      : canonicalAnd([leftHalf, rightHalf]);
  }
  if (operator === "-") {
    const diff = addLinear(l, r, -1n);
    return inRangePredicate(diff, MIN_SAFE_INT, MAX_SAFE_INT);
  }
  const lConst = l.terms.size === 0;
  const rConst = r.terms.size === 0;
  if (lConst && rConst) {
    const prod = l.offset * r.offset;
    const safeZero = prod !== 0n || (l.offset >= 0n && r.offset >= 0n);
    return prod >= MIN_SAFE_INT && prod <= MAX_SAFE_INT && safeZero
      ? { kind: "constant", value: true }
      : undefined;
  }
  if (lConst && l.offset === 0n) {
    return compare({ terms: emptyMap(), offset: 0n }, "<=", r);
  }
  if (rConst && r.offset === 0n) {
    return compare({ terms: emptyMap(), offset: 0n }, "<=", l);
  }
  if (lConst && l.offset > 0n && l.offset <= MAX_SAFE_INT) {
    return inRangePredicate(r, 0n, MAX_SAFE_INT / l.offset);
  }
  if (rConst && r.offset > 0n && r.offset <= MAX_SAFE_INT) {
    return inRangePredicate(l, 0n, MAX_SAFE_INT / r.offset);
  }
  if (!lConst && !rConst) {
    const leftSq = inRangePredicate(l, 0n, SQRT_SAFE_INT);
    const rightSq = inRangePredicate(r, 0n, SQRT_SAFE_INT);
    return leftSq === undefined || rightSq === undefined
      ? undefined
      : canonicalAnd([leftSq, rightSq]);
  }
  return undefined;
}
function inputTypeAssumptions(
  table: TypeTable,
  ref: TypeRef,
): readonly Predicate[] {
  const predicates: Predicate[] = [];
  let current = table.unfoldTransparent(ref);
  let seen = emptySet<TypeRef>();
  for (const _step of indices(table.size() + 1)) {
    if (seen.has(current)) break;
    seen = seen.add(current);
    const node = table.node(current);
    if (node.kind !== "named" || !isTypeId(node.id)) break;
    if (table.isSecret(node.id)) break;
    const predicate = table.predicateOf(node.id);
    if (predicate !== undefined) predicates[predicates.length] = predicate;
    const base = table.nominalBodyOf(node.id);
    if (base === undefined) break;
    current = table.unfoldTransparent(base);
  }
  return predicates;
}
function typeAssumptionsAt(
  table: TypeTable,
  ref: TypeRef,
  path: readonly string[],
  seen: ReadonlySet<TypeRef> | undefined,
): Predicate[] {
  const visited = seen ?? emptySet<TypeRef>();
  if (visited.has(ref)) {
    return [];
  }
  const nextSeen = setFrom(visited).add(ref);
  const node = table.node(table.unfoldTransparent(ref));
  if (node.kind === "named") {
    const assumptions: Predicate[] = [];
    if (isTypeId(node.id)) {
      const predicate = table.predicateOf(node.id);
      if (predicate !== undefined) {
        const compiled = substitute(
          predicate,
          (term) =>
            linearForPath([...path, ...termPath(term)], term.kind === "length"),
          (term) => ({
            kind: "term",
            term: term.kind === "length"
              ? {
                kind: "length",
                path: [...path, ...term.path],
                unit: "utf16",
              }
              : { kind: "field", path: [...path, ...termPath(term)] },
          }),
          (fieldPath) => ({ kind: "path", path: [...path, ...fieldPath] }),
        );
        if (compiled !== undefined) assumptions[assumptions.length] = compiled;
      }
    }
    if (isTypeId(node.id) && table.isSecret(node.id)) {
      return [];
    }
    const base = table.nominalBodyOf(node.id);
    return base === undefined
      ? assumptions
      : [...assumptions, ...typeAssumptionsAt(table, base, path, nextSeen)];
  }
  if (node.kind === "record") {
    return node.fields.flatMap((field) =>
      field.optional
        ? []
        : typeAssumptionsAt(table, field.type, [...path, field.name], nextSeen)
    );
  }
  if (
    node.kind === "array" ||
    (node.kind === "primitive" && node.name === "string") ||
    (node.kind === "literal" && typeof node.value === "string")
  ) {
    const length = linearForPath(path, true);
    const zero: Linear = { terms: emptyMap(), offset: 0n };
    const lower = difference(addLinear(zero, length, -1n), 0n);
    const upper = difference(
      addLinear(length, zero, -1n),
      bigInteger(Number.MAX_SAFE_INTEGER),
    );
    return lower === undefined || upper === undefined ? [] : [lower, upper];
  }
  return [];
}
function proofPaths(
  table: TypeTable,
  ref: TypeRef,
  prefix: readonly string[] | undefined,
  seen: ReadonlySet<TypeRef> | undefined,
): readonly {
  readonly path: readonly string[];
  readonly kind: "int" | "length" | "real" | "discrete";
}[] {
  const visited = seen ?? emptySet<TypeRef>();
  if (visited.has(ref)) {
    return [];
  }
  const nextSeen = setFrom(visited).add(ref);
  const path = prefix ?? [];
  const raw = table.node(table.unfold(ref));
  const resolved = raw.kind === "named" && isErrorId(raw.id)
    ? table.errorRecordOf(raw.id)
    : undefined;
  const node = resolved === undefined ? raw : table.node(resolved);
  if (node.kind === "primitive") {
    if (node.name === "int") {
      return [{ path: path, kind: "int" }];
    }
    if (node.name === "number") {
      return [{ path: path, kind: "real" }];
    }
    if (node.name === "string") {
      return [{ path: path, kind: "length" }, { path: path, kind: "discrete" }];
    }
    if (node.name === "boolean") {
      return [{ path: path, kind: "discrete" }];
    }
    return [];
  }
  if (node.kind === "literal") {
    if (typeof node.value === "number") {
      return Number.isSafeInteger(node.value)
        ? [{ path: path, kind: "int" }]
        : [{ path: path, kind: "real" }];
    }
    if (typeof node.value === "string") {
      return [{ path: path, kind: "length" }, { path: path, kind: "discrete" }];
    }
    return typeof node.value === "boolean"
      ? [{ path: path, kind: "discrete" }]
      : [];
  }
  if (node.kind === "union") {
    if (isStringType(table, ref)) {
      return [{ path: path, kind: "length" }, { path: path, kind: "discrete" }];
    }
    if (isBooleanType(table, ref)) {
      return [{ path: path, kind: "discrete" }];
    }
    if (isIntegerType(table, ref)) {
      return [{ path: path, kind: "int" }];
    }
    if (isNumberType(table, ref)) {
      return [{ path: path, kind: "real" }];
    }
    return [];
  }
  if (node.kind === "array") {
    return [{ path: path, kind: "length" }];
  }
  if (node.kind !== "record") {
    return [];
  }
  return node.fields.flatMap((field) =>
    field.optional
      ? []
      : proofPaths(table, field.type, [...path, field.name], nextSeen)
  );
}
/** The known limits of an integer value. A missing limit is unknown. */
type Bounds = {
  readonly lo: bigint | undefined;
  readonly hi: bigint | undefined;
};
const UNBOUNDED: Bounds = { lo: undefined, hi: undefined };
function least(
  left: bigint | undefined,
  right: bigint | undefined,
): bigint | undefined {
  if (left === undefined) return right;
  return right === undefined || left < right ? left : right;
}
function greatest(
  left: bigint | undefined,
  right: bigint | undefined,
): bigint | undefined {
  if (left === undefined) return right;
  return right === undefined || left > right ? left : right;
}
/**
 * The bounds of `a % b` for a divisor that is not zero. The result has the sign
 * of `a`, is not farther from zero than `a`, and is closer to zero than `b`.
 */
function remainderBounds(a: Bounds, b: Bounds): Bounds {
  const limit = b.lo === undefined || b.hi === undefined
    ? undefined
    : (b.hi > -b.lo ? b.hi : -b.lo) - 1n;
  return {
    lo: greatest(
      limit === undefined ? undefined : -limit,
      a.lo === undefined || a.lo < 0n ? a.lo : 0n,
    ),
    hi: least(limit, a.hi === undefined || a.hi > 0n ? a.hi : 0n),
  };
}
/**
 * The bounds of `div(a, b)`, which truncates toward zero as BigInt division
 * does, for a divisor on one side of zero.
 */
function quotientBounds(a: Bounds, b: Bounds): Bounds {
  if (b.lo === undefined || b.lo <= 0n) {
    // `div(a, b)` is `-div(a, -b)`.
    const flipped = quotientBounds(a, {
      lo: b.hi === undefined ? undefined : -b.hi,
      hi: b.lo === undefined ? undefined : -b.lo,
    });
    return {
      lo: flipped.hi === undefined ? undefined : -flipped.hi,
      hi: flipped.lo === undefined ? undefined : -flipped.lo,
    };
  }
  const near = b.lo;
  // An end of `a` on the far side of zero divides by the end of `b` that is
  // farthest from zero. Without that end, the quotient reaches 0.
  const end = (n: bigint, byNear: boolean): bigint => {
    if (byNear) return n / near;
    return b.hi === undefined ? 0n : n / b.hi;
  };
  return {
    lo: a.lo === undefined ? undefined : end(a.lo, a.lo <= 0n),
    hi: a.hi === undefined ? undefined : end(a.hi, a.hi >= 0n),
  };
}
function termPath(term: Term): readonly string[] {
  return term.kind === "field" || term.kind === "length" ? term.path : [];
}
function linearForInput(length: boolean): Linear {
  const term: Term = length
    ? { kind: "length", path: [], unit: "utf16" }
    : { kind: "input" };
  return {
    terms: mapFrom([[termKey(term), { term: term, coefficient: 1n }]]),
    offset: 0n,
  };
}
function linearForPath(path: readonly string[], length: boolean): Linear {
  const term: Term = length
    ? { kind: "length", path: path, unit: "utf16" }
    : { kind: "field", path: path };
  return {
    terms: mapFrom([[termKey(term), { term: term, coefficient: 1n }]]),
    offset: 0n,
  };
}
function substitute(
  predicate: Predicate,
  value: (term: Term) => Linear | undefined,
  realValue: (term: Term) => RealOperand | undefined,
  discreteValue: (path: readonly string[]) => DiscreteOperand | undefined,
): Predicate | undefined {
  if (predicate.kind === "constant") {
    return predicate;
  }
  if (predicate.kind === "not") {
    const operand = substitute(
      predicate.operand,
      value,
      realValue,
      discreteValue,
    );
    return operand === undefined ? undefined : not(operand);
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    const operands: Predicate[] = [];
    for (const item of predicate.operands) {
      const compiled = substitute(item, value, realValue, discreteValue);
      if (compiled === undefined) {
        return undefined;
      }
      operands[operands.length] = compiled;
    }
    return predicate.kind === "and"
      ? canonicalAnd(operands)
      : canonicalPredicate({ kind: "or", operands: operands });
  }
  if (predicate.kind === "equals-literal") {
    const resolved = discreteValue(predicate.path);
    if (resolved === undefined) return undefined;
    return resolved.kind === "const"
      ? constant(resolved.value === predicate.value)
      : equalsLiteral(resolved.path, predicate.value);
  }
  if (predicate.kind === "real-difference") {
    const left: RealOperand | undefined = predicate.left.kind === "zero"
      ? { kind: "const", value: 0 }
      : realValue(predicate.left);
    const right: RealOperand | undefined = predicate.right.kind === "zero"
      ? { kind: "const", value: 0 }
      : realValue(predicate.right);
    if (left === undefined || right === undefined) return undefined;
    const max = Number(predicate.maximum);
    const op: ComparisonOperator = predicate.strict ? "<" : "<=";
    if (left.kind === "const" && right.kind === "const") {
      const diff = finiteFloatToScaled(left.value) -
        finiteFloatToScaled(right.value);
      const bound = finiteFloatToScaled(max);
      return constant(predicate.strict ? diff < bound : diff <= bound);
    }
    if (left.kind === "term" && right.kind === "const") {
      const effectiveMax = predicate.right.kind === "zero" ? max : right.value;
      return realCompare(left, op, { kind: "const", value: effectiveMax });
    }
    if (left.kind === "const" && right.kind === "term") {
      const effectiveBound = predicate.left.kind === "zero" ? -max : left.value;
      return realCompare({ kind: "const", value: effectiveBound }, op, right);
    }
    return realCompare(left, op, right);
  }
  if (predicate.kind === "difference") {
    const left: Linear | undefined = predicate.left.kind === "zero"
      ? { terms: emptyMap(), offset: 0n }
      : value(predicate.left);
    const right: Linear | undefined = predicate.right.kind === "zero"
      ? { terms: emptyMap(), offset: 0n }
      : value(predicate.right);
    if (left === undefined || right === undefined) {
      return undefined;
    }
    return difference(
      addLinear(left, right, -1n),
      bigInteger(predicate.maximum),
    );
  }
}
function difference(linear: Linear, maximum: bigint): Predicate | undefined {
  const shape = differenceShape(linear);
  if (shape === undefined) {
    return undefined;
  }
  if (shape.constant) {
    return { kind: "constant", value: linear.offset <= maximum };
  }
  return {
    kind: "difference",
    left: shape.positive,
    right: shape.negative,
    maximum: (maximum - linear.offset).toString(),
  };
}
function compare(
  left: Linear,
  operator: ComparisonOperator,
  right: Linear,
): Predicate | undefined {
  const forward = addLinear(left, right, -1n);
  const reverse = addLinear(right, left, -1n);
  const comparison = COMPARISON_BOUNDS[operator];
  const join = comparison.join;
  const parts = comparison.parts;
  const bounds = parts.map((part) =>
    difference(part.reversed ? reverse : forward, part.slack)
  );
  const defined: Predicate[] = [];
  for (const bound of bounds) {
    if (bound === undefined) {
      return undefined;
    }
    defined[defined.length] = bound;
  }
  if (join === "single") {
    return defined[0];
  }
  if (join === "and") {
    return canonicalAnd(defined);
  }
  if (join === "or") {
    return canonicalPredicate({ kind: "or", operands: defined });
  }
}
function canonicalPredicate(predicate: Predicate): Predicate {
  if (predicate.kind === "and") {
    return canonicalAnd(predicate.operands);
  }
  if (predicate.kind === "or") {
    // Nested ors flatten, so `a || (b || c)` and `c || b || a` compare equal.
    const operands = predicate.operands.flatMap((operand) => {
      const canonical = canonicalPredicate(operand);
      return canonical.kind === "or" ? canonical.operands : [canonical];
    });
    return { kind: "or", operands: operands.sort(compareJson) };
  }
  if (predicate.kind === "not") {
    return { kind: "not", operand: canonicalPredicate(predicate.operand) };
  }
  return predicate;
}
function canonicalAnd(predicates: readonly Predicate[]): Predicate {
  let flat: Predicate[] = [];
  function add(predicate: Predicate): Predicate[] {
    if (predicate.kind === "and") {
      for (const operand of predicate.operands) flat = add(operand);
      return flat;
    }
    const canonical = canonicalPredicate(predicate);
    if (canonical.kind === "constant" && canonical.value) return flat;
    if (canonical.kind === "and") {
      for (const operand of canonical.operands) flat = add(operand);
    } else flat[flat.length] = canonical;
    return flat;
  }
  for (const predicate of predicates) flat = add(predicate);
  if (
    flat.some((predicate) => predicate.kind === "constant" && !predicate.value)
  ) {
    return { kind: "constant", value: false };
  }
  flat = flat.sort(compareJson);
  if (flat.length === 0) return { kind: "constant", value: true };
  return flat.length === 1 ? flat[0] : { kind: "and", operands: flat };
}

function compareJson(left: Predicate, right: Predicate): number {
  return compareText(JSON.stringify(left), JSON.stringify(right));
}
function withinScope(
  predicate: Predicate,
  known: ReadonlySet<string>,
): boolean {
  if (predicate.kind === "constant") {
    return true;
  }
  if (predicate.kind === "equals-literal") {
    return predicate.path.length === 0 || known.has(predicate.path[0]);
  }
  if (
    predicate.kind === "difference" || predicate.kind === "real-difference"
  ) {
    return [predicate.left, predicate.right].every((term) => {
      const path = termPath(term);
      return path.length === 0 || known.has(path[0]);
    });
  }
  if (predicate.kind === "not") {
    return withinScope(predicate.operand, known);
  }
  return predicate.operands.every((part) => withinScope(part, known));
}
