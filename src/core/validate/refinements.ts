import { AREA, type ValidationPath } from "./report.ts";
import {
  bigInteger,
  emptyMap,
  emptySet,
  float64Bits,
  indices,
  mapFrom,
  setFrom,
} from "../runtime.ts";
import {
  DURATION_ID,
  type Expr,
  isClosedUnitId,
  type LocalId,
  type Parameter,
  type RefinementProof,
  SAFE_INT_ID,
  type Type,
  type TypeDecl,
  type TypeId,
} from "../ir.ts";
import type { Predicate, Term } from "../predicates.ts";
import { exprChildren } from "./expr_walk.ts";
import { isRefinedTypeUnsatisfiable } from "./lifecycle_checks.ts";
import {
  isNormalizedFiniteNumber,
  isNormalizedInteger,
  verifyCertificate,
} from "./predicates.ts";
import { invocationOf, isQuiet } from "./sets.ts";
import { MAX_DEPTH } from "./type_children.ts";
import {
  fieldsOf,
  fits,
  identityBody,
  isDurationType,
  isInstantType,
  members,
  ownsSealed,
  unfold,
  unfoldTransparent,
} from "./typing.ts";
import { type Ctx, flag } from "./world_table.ts";

const QUERY_STEPS = 8_192;
const AGGREGATE_STEPS = 100_000;

/** Independently declared builtin precondition proof targets and predicates. */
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
const FLOAT_SIGNIFICAND_IMPLICIT = 0x10000000000000n;
const FLOAT_FRACTION_MASK = 0xfffffffffffffn;
export const ORDERED_BOUNDS_ID: TypeId = "type:effect/OrderedBounds";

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

type Linear = {
  readonly terms: ReadonlyMap<
    string,
    { readonly term: Term; readonly coefficient: bigint }
  >;
  readonly offset: bigint;
};

function constantLinear(offset: bigint): Linear {
  return { terms: emptyMap(), offset: offset };
}

function zeroLinear(): Linear {
  return constantLinear(0n);
}

type RefinementSnapshot = {
  readonly locals: ReadonlyMap<LocalId, Type>;
  readonly aliases: readonly Predicate[];
  readonly branches: readonly Predicate[];
};

type LocalPath = readonly [LocalId, ...readonly string[]];

export type RefinementValidator = {
  readonly snapshot: () => RefinementSnapshot;
  readonly restore: (snapshot: RefinementSnapshot) => RefinementValidator;
  readonly leaveScope: (scope: RefinementSnapshot) => RefinementValidator;
  readonly join: (states: readonly RefinementSnapshot[]) => RefinementValidator;
  readonly addLocal: (
    parameter: Parameter,
    init: Expr | undefined,
  ) => RefinementValidator;
  readonly release: (ids: readonly string[]) => RefinementValidator;
  readonly addBranch: (
    predicate: Predicate | undefined,
  ) => RefinementValidator;
  readonly clearDerivedFacts: () => RefinementValidator;
  readonly condition: (expression: Expr) => Predicate | undefined;
  readonly thenCondition: (expression: Expr) => Predicate | undefined;
  readonly literalMatch: (
    subject: Expr,
    value: string | number | boolean,
  ) => Predicate | undefined;
  readonly adoption: (
    expression: Expr,
    source: Type,
    target: Type,
    path: string,
  ) => "not-required" | "handled";
  readonly retain: (
    expression: Expr,
    target: Type,
    path: string,
  ) => RefinementValidator;
  readonly builtinPredicate: (
    expression: Expr,
    target: TypeId,
    predicate: Predicate,
    path: string,
  ) => RefinementValidator;
  readonly builtinComparison: (
    expression: Expr,
    left: Expr,
    operator: "<" | "<=" | "===" | "!==" | ">=" | ">",
    right: Expr,
    target: TypeId,
    path: string,
  ) => RefinementValidator;
  readonly builtinIndexBounds: (
    expression: Expr,
    array: Expr,
    index: Expr,
    path: string,
  ) => RefinementValidator;
  readonly builtinSafeInt: (
    expression: Expr,
    left: Expr,
    operator: "+" | "-" | "*",
    right: Expr,
    path: string,
  ) => RefinementValidator;
  readonly builtinSafeRound: (
    expression: Expr,
    arg: Expr,
    path: string,
  ) => RefinementValidator;
  readonly retryScheduleDelay: (
    step: Expr,
    fnResult: Type,
    path: string,
  ) => RefinementValidator;
  readonly audit: (
    expression: Expr,
    path: string,
  ) => RefinementValidator;
};

/** Independently reconstructs proof obligations from typed IR. */
export function createRefinementValidator(ctx: Ctx): RefinementValidator {
  let locals = emptyMap<LocalId, Type>();
  let aliases: Predicate[] = [];
  let branches: Predicate[] = [];
  let remainingSteps = AGGREGATE_STEPS;
  let consumedProofs = emptyMap<Expr, Set<RefinementProof>>();
  let validator: RefinementValidator;

  function snapshot(): RefinementSnapshot {
    return {
      locals: mapFrom(locals),
      aliases: [...aliases],
      branches: [...branches],
    };
  }

  function restore(snapshot: RefinementSnapshot): RefinementValidator {
    locals = mapFrom(snapshot.locals);
    aliases = [...snapshot.aliases];
    branches = [...snapshot.branches];
    return validator;
  }

  function leaveScope(scope: RefinementSnapshot): RefinementValidator {
    locals = mapFrom(scope.locals);
    const known = setFrom<string>(scope.locals.keys());
    aliases = aliases.filter((fact) => withinScope(fact, known));
    branches = branches.filter((fact) => withinScope(fact, known));
    return validator;
  }

  function join(states: readonly RefinementSnapshot[]): RefinementValidator {
    if (states.length === 0) return validator;
    const known = setFrom<string>(locals.keys());
    function common(key: "aliases" | "branches"): Predicate[] {
      const rest = states.slice(1).map((state) =>
        setFrom(state[key].map((predicate) => JSON.stringify(predicate)))
      );
      return states[0][key].filter((fact) => {
        if (!withinScope(fact, known)) return false;
        if (rest.length === 0) return true;
        const serialized = JSON.stringify(fact);
        return rest.every((present) => present.has(serialized));
      });
    }
    aliases = common("aliases");
    branches = common("branches");
    return validator;
  }

  function addLocal(
    parameter: Parameter,
    init: Expr | undefined,
  ): RefinementValidator {
    locals = locals.set(parameter.id, parameter.type);
    // Only a quiet initializer, which is pure and has no failure or requirement, aliases.
    if (init === undefined || !isQuiet(invocationOf(init))) return validator;
    aliases = [
      ...aliases,
      ...aliasEquations(parameter.id, parameter.type, init),
    ];
    return validator;
  }

  function release(ids: readonly string[]): RefinementValidator {
    for (const id of ids) {
      if (id.startsWith("local:")) {
        if (!locals.delete(`local:${id.slice("local:".length)}`)) continue;
      }
    }
    aliases = aliases.filter((predicate) => !mentionsAny(predicate, ids));
    branches = branches.filter((predicate) => !mentionsAny(predicate, ids));
    return validator;
  }

  function addBranch(
    predicate: Predicate | undefined,
  ): RefinementValidator {
    if (predicate !== undefined) branches[branches.length] = predicate;
    return validator;
  }

  function clearDerivedFacts(): RefinementValidator {
    aliases = [];
    branches = [];
    return validator;
  }

  function condition(expression: Expr): Predicate | undefined {
    if (expression.kind !== "binary") {
      const boolPath = pathOf(expression);
      if (boolPath !== undefined && booleanPath(boolPath)) {
        return { kind: "equals-literal", path: boolPath, value: true };
      }
      return undefined;
    }
    if (expression.operator === "&&" || expression.operator === "||") {
      const left = condition(expression.left);
      const right = condition(expression.right);
      if (left === undefined || right === undefined) return undefined;
      return expression.operator === "&&"
        ? canonicalAnd([left, right])
        : canonicalPredicate({ kind: "or", operands: [left, right] });
    }
    if (
      expression.operator !== "<" && expression.operator !== "<=" &&
      expression.operator !== "===" && expression.operator !== "!==" &&
      expression.operator !== ">=" && expression.operator !== ">"
    ) return undefined;
    if (expression.operator === "===" || expression.operator === "!==") {
      const discrete = discreteCondition(
        expression.left,
        expression.operator,
        expression.right,
      );
      if (discrete !== undefined) return discrete;
    }
    const left = linear(expression.left);
    const right = linear(expression.right);
    if (left !== undefined && right !== undefined) {
      return compare(left, expression.operator, right);
    }
    const rl = realExpr(expression.left);
    const rr = realExpr(expression.right);
    if (rl !== undefined && rr !== undefined) {
      return realCompare(rl, expression.operator, rr);
    }
    return undefined;
  }

  function discreteLiteralOf(expr: Expr): string | boolean | undefined {
    if (expr.kind !== "literal") return undefined;
    return typeof expr.value === "string" || typeof expr.value === "boolean"
      ? expr.value
      : undefined;
  }

  function discreteCondition(
    left: Expr,
    operator: "===" | "!==",
    right: Expr,
  ): Predicate | undefined {
    const leftLit = discreteLiteralOf(left);
    const rightLit = discreteLiteralOf(right);
    if (leftLit === undefined && rightLit === undefined) return undefined;
    if (leftLit !== undefined && rightLit !== undefined) {
      return {
        kind: "constant",
        value: operator === "===" ? leftLit === rightLit : leftLit !== rightLit,
      };
    }
    const target = leftLit === undefined ? left : right;
    const value = leftLit !== undefined ? leftLit : rightLit;
    if (value === undefined) return undefined;
    const path = pathOf(target);
    if (path !== undefined) {
      if (typeof value === "string" && stringPath(path)) {
        const atom: Predicate = {
          kind: "equals-literal",
          path: path,
          value: value,
        };
        return operator === "===" ? atom : negate(atom);
      }
      if (typeof value === "boolean" && booleanPath(path)) {
        const atom: Predicate = {
          kind: "equals-literal",
          path: path,
          value: value,
        };
        return operator === "===" ? atom : negate(atom);
      }
    }
    return undefined;
  }

  function thenCondition(expression: Expr): Predicate | undefined {
    if (expression.kind === "binary") {
      if (expression.operator === "&&") {
        const left = thenCondition(expression.left);
        const right = thenCondition(expression.right);
        if (left !== undefined && right !== undefined) {
          return canonicalAnd([left, right]);
        }
        return left ?? right;
      }
      if (expression.operator === "||") {
        const left = thenCondition(expression.left);
        const right = thenCondition(expression.right);
        if (left !== undefined && right !== undefined) {
          return canonicalPredicate({ kind: "or", operands: [left, right] });
        }
        return undefined;
      }
    }
    return condition(expression);
  }

  function literalMatch(
    subject: Expr,
    value: string | number | boolean,
  ): Predicate | undefined {
    if (typeof value === "string") {
      const path = pathOf(subject);
      return path !== undefined && stringPath(path)
        ? { kind: "equals-literal", path: path, value: value }
        : undefined;
    }
    if (typeof value === "boolean") {
      const path = pathOf(subject);
      return path !== undefined && booleanPath(path)
        ? { kind: "equals-literal", path: path, value: value }
        : undefined;
    }
    if (Number.isSafeInteger(value)) {
      const left = linear(subject);
      if (left !== undefined) {
        return compare(
          left,
          "===",
          constantLinear(bigInteger(value.toString())),
        );
      }
    }
    if (!Number.isFinite(value)) return undefined;
    const real = realExpr(subject);
    return real === undefined
      ? undefined
      : realCompare(real, "===", { kind: "const", value: value });
  }

  /**
   * Checks refined adoption. `handled` means that ordinary type compatibility
   * must not emit a second diagnostic.
   */
  function adoption(
    expression: Expr,
    source: Type,
    target: Type,
    path: string,
  ): "not-required" | "handled" {
    const refined = refinedTarget(target);
    if (refined === undefined) return "not-required";
    const found = unfoldTransparent(ctx.world.env, source);
    const base = identityBody(ctx.world.env, refined.id);
    if (base === undefined) return "not-required";
    const baseUnfolded = unfoldTransparent(ctx.world.env, base);
    const adoptsBase = found.kind !== "named" ||
      (baseUnfolded.kind === "named" && baseUnfolded.id === found.id &&
        found.id.startsWith("type:") && !ctx.world.env.secret.has(found.id));
    if (!adoptsBase || !fits(ctx.world.env, found, base)) {
      return "not-required";
    }
    ctx = checkProof(expression, refined.id, refined.predicate, path);
    return "handled";
  }

  /** Requires a proof when an operation retains an already refined identity. */
  function retain(
    expression: Expr,
    target: Type,
    path: string,
  ): RefinementValidator {
    const refined = refinedTarget(target);
    if (refined !== undefined) {
      ctx = checkProof(expression, refined.id, refined.predicate, path);
    }
    return validator;
  }

  /** Independently verifies a builtin precondition predicate proof on `expression`. */
  function builtinPredicate(
    expression: Expr,
    target: TypeId,
    predicate: Predicate,
    path: string,
  ): RefinementValidator {
    const directGoal = substitute(
      predicate,
      (term) => linearAt(expression, termPath(term), term.kind === "length"),
      (term) => realAt(expression, termPath(term), term.kind === "length"),
      (fieldPath) => discreteAt(expression, fieldPath),
    );
    if (directGoal !== undefined) {
      ctx = verifyGoalProof(expression, target, directGoal, [], path);
      return validator;
    }
    const reduced = reducePredicate(
      predicate,
      (term) => exprAtPath(expression, termPath(term)),
      (term) => linearAt(expression, termPath(term), term.kind === "length"),
      (term) => realAt(expression, termPath(term), term.kind === "length"),
      (fieldPath) => discreteAt(expression, fieldPath),
    );
    if (reduced !== undefined) {
      ctx = verifyGoalProof(expression, target, reduced, [], path);
      return validator;
    }
    const inputFacts = [
      ...inputTypeAssumptions(ctx, expression.type),
      ...exprInputFacts(expression),
    ];
    if (inputFacts.length === 0) {
      ctx = verifyGoalProof(expression, target, undefined, [], path);
      return validator;
    }
    ctx = verifyGoalProof(expression, target, predicate, inputFacts, path);
    return validator;
  }

  function builtinTypePredicate(
    expression: Expr,
    elementType: Type,
    target: TypeId,
    predicate: Predicate,
    path: string,
  ): Ctx {
    const inputFacts = inputTypeAssumptions(ctx, elementType);
    if (inputFacts.length === 0) {
      return verifyGoalProof(expression, target, undefined, [], path);
    }
    return verifyGoalProof(expression, target, predicate, inputFacts, path);
  }

  function verifyOptionDelayReturn(expression: Expr, path: string): Ctx {
    if (expression.kind === "none") return ctx;
    if (expression.kind === "some") {
      validator = builtinPredicate(
        expression.value,
        NON_NEG_DURATION_ID,
        NON_NEG_DURATION_PREDICATE,
        `${path}.value`,
      );
      return ctx;
    }
    if (expression.kind === "if") {
      const thenFact = thenCondition(expression.condition);
      const condFact = condition(expression.condition);
      const thenSnap = snapshot();
      validator = addBranch(thenFact);
      ctx = verifyOptionDelayReturn(expression.then, `${path}.then`);
      validator = restore(thenSnap);
      const elseSnap = snapshot();
      validator = addBranch(
        condFact === undefined
          ? undefined
          : canonicalPredicate({ kind: "not", operand: condFact }),
      );
      ctx = verifyOptionDelayReturn(expression.else, `${path}.else`);
      validator = restore(elseSnap);
      return ctx;
    }
    if (expression.kind === "block") {
      const snap = snapshot();
      for (const step of expression.steps) {
        if (step.kind === "bind") {
          validator = addLocal(step.binding, step.value);
        }
      }
      ctx = verifyOptionDelayReturn(expression.result, `${path}.result`);
      validator = restore(snap);
      return ctx;
    }
    if (expression.kind === "match") {
      const excluded: Predicate[] = [];
      for (const entry of expression.arms.entries()) {
        const index = entry[0];
        const arm = entry[1];
        const snap = snapshot();
        for (const prev of excluded) validator = addBranch(prev);
        const pat = arm.pattern;
        if (pat.kind === "literal" || pat.kind === "duration") {
          const matched = literalMatch(
            expression.subject,
            pat.kind === "literal" ? pat.value : pat.millis,
          );
          validator = addBranch(matched);
          if (matched !== undefined) {
            excluded[excluded.length] = canonicalPredicate({
              kind: "not",
              operand: matched,
            });
          }
        } else if (
          pat.kind === "some" || pat.kind === "error" || pat.kind === "nominal"
        ) {
          validator = addLocal(pat.binding, undefined);
        } else if (pat.kind === "tag" && pat.binding !== null) {
          validator = addLocal(pat.binding, undefined);
        }
        ctx = verifyOptionDelayReturn(arm.body, `${path}.arms[${index}].body`);
        validator = restore(snap);
      }
      return ctx;
    }
    const option = unfold(ctx.world.env, expression.type);
    if (option.kind !== "option") return ctx;
    const el = unfold(ctx.world.env, option.element);
    if (el.kind === "primitive" && el.name === "never") return ctx;
    return builtinTypePredicate(
      expression,
      option.element,
      NON_NEG_DURATION_ID,
      NON_NEG_DURATION_PREDICATE,
      path,
    );
  }

  function retryScheduleDelay(
    step: Expr,
    fnResult: Type,
    path: string,
  ): RefinementValidator {
    if (step.kind === "closure" && step.parameters.length === 2) {
      const snap = snapshot();
      validator = addLocal(step.parameters[0], undefined);
      validator = addLocal(step.parameters[1], undefined);
      const attemptBound = compare(
        constantLinear(1n),
        "<=",
        linearForPath([step.parameters[1].id], false),
      );
      validator = addBranch(attemptBound);
      ctx = verifyOptionDelayReturn(step.body, `${path}.body`);
      validator = restore(snap);
      return validator;
    }
    const option = unfold(ctx.world.env, fnResult);
    if (option.kind !== "option") return validator;
    const el = unfold(ctx.world.env, option.element);
    if (el.kind === "primitive" && el.name === "never") {
      return validator;
    }
    ctx = builtinTypePredicate(
      step,
      option.element,
      NON_NEG_DURATION_ID,
      NON_NEG_DURATION_PREDICATE,
      path,
    );
    return validator;
  }

  /** Independently verifies a builtin relational comparison proof on `expression`. */
  function builtinComparison(
    expression: Expr,
    left: Expr,
    operator: "<" | "<=" | "===" | "!==" | ">=" | ">",
    right: Expr,
    target: TypeId,
    path: string,
  ): RefinementValidator {
    const l = linear(left);
    const r = linear(right);
    const goal = l === undefined || r === undefined
      ? undefined
      : compare(l, operator, r);
    ctx = verifyGoalProof(expression, target, goal, [], path);
    return validator;
  }

  /** Independently verifies an in-bounds array index proof (`0 <= i && i < len(xs)`). */
  function builtinIndexBounds(
    expression: Expr,
    array: Expr,
    index: Expr,
    path: string,
  ): RefinementValidator {
    const idx = linear(index);
    if (idx === undefined) {
      ctx = verifyGoalProof(
        expression,
        IN_BOUNDS_INDEX_ID,
        undefined,
        [],
        path,
      );
      return validator;
    }
    const zero = zeroLinear();
    const lower = compare(zero, "<=", idx);
    if (lower === undefined) {
      ctx = verifyGoalProof(
        expression,
        IN_BOUNDS_INDEX_ID,
        undefined,
        [],
        path,
      );
      return validator;
    }
    const xsLen = linearAt(array, [], true);
    if (xsLen !== undefined) {
      const upper = compare(idx, "<", xsLen);
      const goal = upper === undefined
        ? undefined
        : canonicalAnd([lower, upper]);
      ctx = verifyGoalProof(expression, IN_BOUNDS_INDEX_ID, goal, [], path);
      return validator;
    }
    const lenFacts = [
      ...inputTypeAssumptions(ctx, array.type),
      ...exprBounds(array, linearForInput(true), true),
    ];
    if (lenFacts.length === 0) {
      ctx = verifyGoalProof(
        expression,
        IN_BOUNDS_INDEX_ID,
        undefined,
        [],
        path,
      );
      return validator;
    }
    const upper = compare(idx, "<", linearForInput(true));
    const goal = upper === undefined ? undefined : canonicalAnd([lower, upper]);
    ctx = verifyGoalProof(expression, IN_BOUNDS_INDEX_ID, goal, lenFacts, path);
    return validator;
  }

  /** Independently verifies an overflow-free safe integer arithmetic proof. */
  function builtinSafeInt(
    expression: Expr,
    left: Expr,
    operator: "+" | "-" | "*",
    right: Expr,
    path: string,
  ): RefinementValidator {
    const l = linear(left);
    const r = linear(right);
    const goal = l === undefined || r === undefined
      ? undefined
      : safeIntGoal(l, operator, r);
    ctx = verifyGoalProof(expression, SAFE_INT_ID, goal, [], path);
    return validator;
  }

  /** Independently verifies an overflow-free bounded rounding proof. */
  function builtinSafeRound(
    expression: Expr,
    arg: Expr,
    path: string,
  ): RefinementValidator {
    const goal = safeRoundGoal(arg, ROUND_SAFE_MAX, 0);
    ctx = verifyGoalProof(expression, SAFE_INT_ID, goal, [], path);
    return validator;
  }

  /** Reports every proof that no independently reconstructed obligation used. */
  function audit(
    expression: Expr,
    path: string,
  ): RefinementValidator {
    for (const entry of (expression.proofs ?? []).entries()) {
      const proof = entry[1];
      const index = entry[0];
      if (!consumedProofs.get(expression)?.has(proof)) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.proofs[${index}]`,
          "the proof has no supported obligation on this expression",
          expression.span,
        );
      }
    }
    for (const entry of exprChildren(expression).entries()) {
      const child = entry[1];
      const index = entry[0];
      validator = audit(child, `${path}.$children[${index}]`);
    }
    return validator;
  }

  function effectivePredicateOf(id: TypeId): Predicate | undefined {
    const preds: Predicate[] = [];
    let current: Type = { kind: "named", id: id };
    let seen = emptySet<string>();
    for (const _step of indices(MAX_DEPTH)) {
      const unfolded = unfoldTransparent(ctx.world.env, current);
      if (unfolded.kind !== "named" || !unfolded.id.startsWith("type:")) break;
      if (seen.has(unfolded.id)) break;
      seen = seen.add(unfolded.id);
      if (unfolded.id !== id && ctx.world.env.secret.has(unfolded.id)) break;
      const stepId: TypeId = `type:${unfolded.id.slice("type:".length)}`;
      const decl = ctx.world.types.get(stepId);
      if (decl?.predicate !== undefined) preds[preds.length] = decl.predicate;
      const base = identityBody(ctx.world.env, stepId) ??
        ctx.world.env.taggedRecords.get(stepId);
      if (base === undefined) break;
      current = base;
    }
    if (preds.length === 0) return undefined;
    return preds.length === 1 ? preds[0] : canonicalAnd(preds);
  }

  function refinedTarget(
    type: Type,
  ): { readonly id: TypeId; readonly predicate: Predicate } | undefined {
    const current = unfoldTransparent(ctx.world.env, type);
    if (current.kind !== "named" || !current.id.startsWith("type:")) {
      return undefined;
    }
    const id: TypeId = `type:${current.id.slice("type:".length)}`;
    const declaration = ctx.world.types.get(id);
    if (declaration?.predicate === undefined) return undefined;
    const predicate = effectivePredicateOf(id);
    return predicate === undefined
      ? undefined
      : { id: id, predicate: predicate };
  }

  function checkProof(
    expression: Expr,
    target: TypeId,
    predicate: Predicate,
    path: string,
  ): Ctx {
    const proofs = markConsumed(expression, target);
    if (proofs.length !== 1) {
      return invalid(
        path,
        expression,
        proofs.length === 0
          ? `a value adopted as ${target} needs one proof`
          : `a value adopted as ${target} has duplicate proofs`,
      );
    }
    const declaration = ctx.world.types.get(target);
    if (
      declaration === undefined ||
      declaration.definition.kind !== "nominal" ||
      declaration.predicate === undefined ||
      !ownsSealed(ctx.world.env, target)
    ) {
      return invalid(
        path,
        expression,
        "the proof target is not a constructible refined identity",
      );
    }
    const goal = substitute(
      predicate,
      (term) => linearAt(expression, termPath(term), term.kind === "length"),
      (term) => realAt(expression, termPath(term), term.kind === "length"),
      (fieldPath) => discreteAt(expression, fieldPath),
    );
    if (goal !== undefined) {
      return verifyOneProof(expression, proofs[0], goal, [], path);
    }
    const reduced = reducePredicate(
      predicate,
      (term) => exprAtPath(expression, termPath(term)),
      (term) => linearAt(expression, termPath(term), term.kind === "length"),
      (term) => realAt(expression, termPath(term), term.kind === "length"),
      (fieldPath) => discreteAt(expression, fieldPath),
    );
    if (reduced !== undefined) {
      return verifyOneProof(expression, proofs[0], reduced, [], path);
    }
    const inputFacts = exprInputFacts(expression);
    if (inputFacts.length === 0) {
      return verifyOneProof(expression, proofs[0], undefined, [], path);
    }
    return verifyOneProof(expression, proofs[0], predicate, inputFacts, path);
  }

  function markConsumed(
    expression: Expr,
    target: TypeId,
  ): readonly RefinementProof[] {
    const proofs =
      expression.proofs?.filter((proof) => proof.target === target) ?? [];
    let consumed = consumedProofs.get(expression) ??
      emptySet<RefinementProof>();
    consumedProofs = consumedProofs.set(expression, consumed);
    for (const proof of proofs) consumed = consumed.add(proof);
    return proofs;
  }

  function verifyGoalProof(
    expression: Expr,
    target: TypeId,
    goal: Predicate | undefined,
    extraAssumptions: readonly Predicate[],
    path: string,
  ): Ctx {
    const proofs = markConsumed(expression, target);
    if (proofs.length !== 1) {
      return invalid(
        path,
        expression,
        proofs.length === 0
          ? `a value adopted as ${target} needs one proof`
          : `a value adopted as ${target} has duplicate proofs`,
      );
    }
    return verifyOneProof(expression, proofs[0], goal, extraAssumptions, path);
  }

  function verifyOneProof(
    expression: Expr,
    proof: RefinementProof,
    goal: Predicate | undefined,
    extraAssumptions: readonly Predicate[],
    path: string,
  ): Ctx {
    if (goal === undefined) {
      return invalid(
        path,
        expression,
        "the proof claim uses an unsupported expression",
      );
    }
    if (proof.certificate.claim !== "proved") {
      return invalid(
        path,
        expression,
        "the proof certificate does not prove its claim",
      );
    }
    if (remainingSteps === 0) {
      return invalid(
        path,
        expression,
        "the aggregate proof validation limit is exhausted",
      );
    }
    const maxSteps = Math.min(QUERY_STEPS, remainingSteps);
    const canonicalGoal = canonicalPredicate(goal);
    const baseAssumptions: Predicate[] = [
      ...[...locals].flatMap((entry) => {
        const id = entry[0];
        const type = entry[1];
        return typeAssumptionsAt(ctx, type, [id], emptySet<Type>());
      }),
      ...aliases,
      ...branches,
      ...extraAssumptions,
    ];
    let discretePaths = emptyMap<string, readonly string[]>();
    for (const fact of baseAssumptions) {
      discretePaths = collectDiscretePaths(fact, discretePaths);
    }
    discretePaths = collectDiscretePaths(canonicalGoal, discretePaths);
    const sortedKeys = [...discretePaths.keys()].sort(compareKeys);
    for (const key of sortedKeys) {
      const discretePath = discretePaths.get(key);
      if (discretePath === undefined || discretePath.length === 0) continue;
      if (!discretePath[0].startsWith("local:")) continue;
      const localPath: LocalPath = [
        `local:${discretePath[0].slice("local:".length)}`,
        ...discretePath.slice(1),
      ];
      const domain = finiteStringDomainAtLocalPath(localPath);
      if (domain !== undefined) {
        baseAssumptions[baseAssumptions.length] = canonicalPredicate({
          kind: "or",
          operands: domain.map((val) => ({
            kind: "equals-literal",
            path: discretePath,
            value: val,
          })),
        });
      }
    }
    const assumptions = canonicalAnd(baseAssumptions);
    const checked = verifyCertificate(
      assumptions,
      canonicalGoal,
      proof.certificate,
      { maxSteps: maxSteps },
    );
    if (!checked.ok) {
      remainingSteps = remainingSteps - maxSteps;
      return invalid(
        path,
        expression,
        `the proof certificate is invalid: ${checked.error.tag}`,
      );
    }
    remainingSteps = remainingSteps - checked.value.stepsUsed;
    return ctx;
  }

  function invalid(
    path: string,
    expression: Expr,
    message: string,
  ): Ctx {
    return flag(
      ctx,
      AREA.types,
      `${path}.proofs`,
      message,
      expression.span,
    );
  }

  function aliasEquations(id: LocalId, type: Type, init: Expr): Predicate[] {
    const result: Predicate[] = [];
    for (const path of proofPaths(ctx, type)) {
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
          result[result.length] = {
            kind: "equals-literal",
            path: [id, ...path.path],
            value: right.value,
          };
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

  function builtinCallOf(
    expression: Expr,
  ): { readonly call: string; readonly args: readonly Expr[] } | undefined {
    if (expression.kind !== "call" || expression.callee.kind !== "reference") {
      return undefined;
    }
    const call = ctx.world.builtinInfo.get(expression.callee.target)?.call;
    return call === undefined
      ? undefined
      : { call: call, args: expression.arguments };
  }

  /** The least and the greatest value of an integer operand under the facts. */
  function rangeOf(expression: Expr): IntRange {
    const value = linear(expression);
    if (value === undefined) return {};
    const used = [...value.terms].filter((entry) =>
      entry[1].coefficient !== 0n
    );
    const first = used[0];
    if (first === undefined) return { low: value.offset, high: value.offset };
    if (used.length > 1 || first[1].coefficient !== 1n) return {};
    const facts = canonicalAnd([
      ...[...locals].flatMap((entry) =>
        typeAssumptionsAt(ctx, entry[1], [entry[0]], emptySet<Type>())
      ),
      ...aliases,
      ...branches,
    ]);
    // Each fact reads `left - right <= maximum`.
    const bounds = (facts.kind === "and" ? facts.operands : [facts]).flatMap(
      (fact) => {
        if (fact.kind === "difference") {
          return [{
            left: fact.left,
            right: fact.right,
            maximum: bigInteger(fact.maximum),
          }];
        }
        if (fact.kind !== "not" || fact.operand.kind !== "difference") {
          return [];
        }
        return [{
          left: fact.operand.right,
          right: fact.operand.left,
          maximum: -bigInteger(fact.operand.maximum) - 1n,
        }];
      },
    );
    const own = (term: Term) => JSON.stringify(term) === first[0];
    const highs = bounds.filter((b) => b.right.kind === "zero" && own(b.left))
      .map((b) => b.maximum);
    const lows = bounds.filter((b) => b.left.kind === "zero" && own(b.right))
      .map((b) => -b.maximum);
    // A length is never negative.
    const low = tightest(
      first[1].term.kind === "length" ? [0n, ...lows] : lows,
      (a, b) => a > b,
    );
    const high = tightest(highs, (a, b) => a < b);
    return intRange(
      low === undefined ? undefined : low + value.offset,
      high === undefined ? undefined : high + value.offset,
    );
  }

  /** The facts that bound an integer `a % b` or `div(a, b)`. */
  function divisionFacts(expression: Expr, target: Linear): Predicate[] {
    const call = builtinCallOf(expression);
    const remainder = expression.kind === "binary" &&
      expression.operator === "%" && integerType(ctx, expression.type);
    const quotient = call?.call === "div" ? call.args : [];
    const [left, right] = expression.kind === "binary" && remainder
      ? [expression.left, expression.right]
      : quotient;
    if (left === undefined || right === undefined) return [];
    const divisor = rangeOf(right);
    const above = divisor.low !== undefined && divisor.low > 0n;
    const below = divisor.high !== undefined && divisor.high < 0n;
    if (!above && !below) return [];
    const dividend = rangeOf(left);
    const range = remainder
      ? remainderRange(dividend, divisor)
      : quotientRange(dividend, divisor);
    const out: (Predicate | undefined)[] = [];
    if (range.low !== undefined) {
      out[out.length] = compare(constantLinear(range.low), "<=", target);
    }
    if (range.high !== undefined) {
      out[out.length] = compare(target, "<=", constantLinear(range.high));
    }
    const value = linear(left);
    if (
      value !== undefined && dividend.low !== undefined && dividend.low >= 0n
    ) out[out.length] = compare(target, "<=", value);
    return out.flatMap((fact) => fact === undefined ? [] : [fact]);
  }

  function exprBounds(
    expression: Expr,
    target: Linear,
    length: boolean,
  ): Predicate[] {
    if (
      expression.kind === "nominal" && !isClosedUnitId(expression.nominal)
    ) {
      return exprBounds(expression.value, target, length);
    }
    const call = builtinCallOf(expression);
    const zero = zeroLinear();
    if (!length) {
      if (call?.call === "len" && call.args.length === 1) {
        const innerBounds = exprBounds(call.args[0], target, true);
        if (innerBounds.length > 0) return innerBounds;
        const lower = compare(zero, "<=", target);
        return lower === undefined ? [] : [lower];
      }
      if (expression.kind === "binary" && expression.operator === "*") {
        const leftLin = linear(expression.left);
        const rightLin = linear(expression.right);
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
      return divisionFacts(expression, target);
    }
    if (
      (call?.call === "map" || call?.call === "traverse" ||
        call?.call === "sort") &&
      call.args.length >= 1
    ) {
      return exprBounds(call.args[0], target, true);
    }
    if (
      (call?.call === "filter" || call?.call === "filterMap") &&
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
    if (call?.call === "concat") {
      let constLen = 0;
      const dynArgs: Expr[] = [];
      for (const arg of call.args) {
        if (arg.kind === "array") {
          constLen = constLen + arg.elements.length;
        } else {
          dynArgs[dynArgs.length] = arg;
        }
      }
      const out: Predicate[] = [];
      if (constLen > 0) {
        const lower = compare(
          constantLinear(bigInteger(constLen.toString())),
          "<=",
          target,
        );
        if (lower !== undefined) out[out.length] = lower;
      }
      for (const arg of dynArgs) {
        const argLen = linearAt(arg, [], true);
        if (argLen !== undefined) {
          const bound = compare(
            addLinear(
              argLen,
              constantLinear(bigInteger(constLen.toString())),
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

  function exprInputFacts(expression: Expr): Predicate[] {
    return [
      ...exprBounds(expression, linearForInput(false), false),
      ...exprBounds(expression, linearForInput(true), true),
    ];
  }

  function exprAtPath(
    expression: Expr,
    path: readonly string[],
  ): Expr | undefined {
    if (path.length === 0) return expression;
    if (
      expression.kind === "nominal" && !isClosedUnitId(expression.nominal)
    ) {
      return exprAtPath(expression.value, path);
    }
    const field = recordField(expression, path[0]);
    if (field !== undefined) return exprAtPath(field, path.slice(1));
    return undefined;
  }

  function floorDiv(n: bigint, d: bigint): bigint {
    return n >= 0n ? n / d : -((-n + d - 1n) / d);
  }

  function ceilDiv(n: bigint, d: bigint): bigint {
    return n >= 0n ? (n + d - 1n) / d : -((-n) / d);
  }

  function reducePredicate(
    predicate: Predicate,
    resolveExpr: (term: Term) => Expr | undefined,
    resolveTerm: (term: Term) => Linear | undefined,
    resolveReal: (term: Term) => RealOperand | undefined,
    resolveDiscrete: (path: readonly string[]) => DiscreteOperand | undefined,
  ): Predicate | undefined {
    if (predicate.kind === "constant") return predicate;
    if (
      predicate.kind === "not" ||
      predicate.kind === "equals-literal" ||
      predicate.kind === "real-difference"
    ) {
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
            resolveExpr,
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
            resolveExpr,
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
      const targetExpr = resolveExpr(predicate.right);
      return targetExpr === undefined
        ? undefined
        : reduceBound(targetExpr, -max, "lower", 0);
    }
    if (
      predicate.right.kind === "zero" &&
      (predicate.left.kind === "input" || predicate.left.kind === "field")
    ) {
      const targetExpr = resolveExpr(predicate.left);
      return targetExpr === undefined
        ? undefined
        : reduceBound(targetExpr, max, "upper", 0);
    }
    return undefined;
  }

  function reduceBound(
    expression: Expr,
    k: bigint,
    dir: "lower" | "upper",
    depth: number,
  ): Predicate | undefined {
    if (depth > 4) return undefined;
    if (
      expression.kind === "nominal" &&
      (expression.nominal === DURATION_ID ||
        !isClosedUnitId(expression.nominal)) &&
      integerType(ctx, expression.type)
    ) {
      return reduceBound(expression.value, k, dir, depth);
    }
    const lin = linear(expression);
    if (lin !== undefined) {
      const c = constantLinear(k);
      const direct = dir === "lower"
        ? compare(c, "<=", lin)
        : compare(lin, "<=", c);
      if (direct !== undefined) return direct;
    }
    if (expression.kind !== "binary") return undefined;
    if (expression.operator === "+") {
      if (k === 0n) {
        const l = reduceBound(expression.left, 0n, dir, depth + 1);
        const r = reduceBound(expression.right, 0n, dir, depth + 1);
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
      const branchGoals: Predicate[] = [];
      for (const pair of pairs) {
        const l = reduceBound(expression.left, pair[0], dir, depth + 1);
        const r = reduceBound(expression.right, pair[1], dir, depth + 1);
        if (l !== undefined && r !== undefined) {
          branchGoals[branchGoals.length] = canonicalAnd([l, r]);
        }
      }
      if (branchGoals.length === 0) return undefined;
      return branchGoals.length === 1
        ? branchGoals[0]
        : canonicalPredicate({ kind: "or", operands: branchGoals });
    }
    if (expression.operator === "-") {
      const otherDir: "lower" | "upper" = dir === "lower" ? "upper" : "lower";
      const pairs: (readonly [bigint, bigint])[] = k === 0n
        ? [[0n, 0n]]
        : [[k, 0n], [0n, -k]];
      const branchGoals: Predicate[] = [];
      for (const pair of pairs) {
        const l = reduceBound(expression.left, pair[0], dir, depth + 1);
        const r = reduceBound(expression.right, pair[1], otherDir, depth + 1);
        if (l !== undefined && r !== undefined) {
          branchGoals[branchGoals.length] = canonicalAnd([l, r]);
        }
      }
      if (branchGoals.length === 0) return undefined;
      return branchGoals.length === 1
        ? branchGoals[0]
        : canonicalPredicate({ kind: "or", operands: branchGoals });
    }
    if (expression.operator === "*") {
      const leftLin = linear(expression.left);
      const rightLin = linear(expression.right);
      let factor: bigint | undefined;
      let other: Expr | undefined;
      if (leftLin !== undefined && leftLin.terms.size === 0) {
        factor = leftLin.offset;
        other = expression.right;
      } else if (rightLin !== undefined && rightLin.terms.size === 0) {
        factor = rightLin.offset;
        other = expression.left;
      }
      if (factor !== undefined && other !== undefined) {
        if (factor === 0n) {
          return {
            kind: "constant",
            value: dir === "lower" ? 0n >= k : 0n <= k,
          };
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
      const branchGoals: Predicate[] = [];
      for (const item of cases) {
        const l = reduceBound(expression.left, item[0], item[1], depth + 1);
        const r = reduceBound(expression.right, item[2], item[3], depth + 1);
        if (l !== undefined && r !== undefined) {
          branchGoals[branchGoals.length] = canonicalAnd([l, r]);
        }
      }
      if (branchGoals.length === 0) return undefined;
      return branchGoals.length === 1
        ? branchGoals[0]
        : canonicalPredicate({ kind: "or", operands: branchGoals });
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

  function linearAt(
    expression: Expr,
    path: readonly string[],
    length: boolean,
  ): Linear | undefined {
    if (path.length > 0) {
      if (
        expression.kind === "nominal" && !isClosedUnitId(expression.nominal)
      ) {
        return linearAt(expression.value, path, length);
      }
      const field = recordField(expression, path[0]);
      if (field !== undefined) {
        return linearAt(field, path.slice(1), length);
      }
      if (expression.kind === "update") {
        return linearAt(expression.record, path, length);
      }
      const base = pathOf(expression);
      if (base === undefined) return undefined;
      const target: LocalPath = [base[0], ...base.slice(1), ...path];
      return !length && !integerPath(target)
        ? undefined
        : linearForPath(target, length);
    }
    if (length) {
      if (
        expression.kind === "nominal" && !isClosedUnitId(expression.nominal)
      ) {
        return linearAt(expression.value, path, length);
      }
      if (
        expression.kind === "literal" && typeof expression.value === "string"
      ) {
        return constantLinear(bigInteger(expression.value.length.toString()));
      }
      if (expression.kind === "array" || expression.kind === "tuple") {
        return constantLinear(
          bigInteger(expression.elements.length.toString()),
        );
      }
      const call = builtinCallOf(expression);
      if (call?.call === "concat") {
        let constLen = 0;
        let dynArg: Expr | undefined;
        let multiple = false;
        for (const arg of call.args) {
          if (arg.kind === "array") {
            constLen = constLen + arg.elements.length;
          } else if (dynArg === undefined) {
            dynArg = arg;
          } else {
            multiple = true;
          }
        }
        if (!multiple) {
          if (dynArg === undefined) {
            return constantLinear(bigInteger(constLen.toString()));
          }
          const dynLen = linearAt(dynArg, [], true);
          if (dynLen !== undefined) {
            return addLinear(
              dynLen,
              constantLinear(bigInteger(constLen.toString())),
              1n,
            );
          }
        }
        return undefined;
      }
      if (
        (call?.call === "map" || call?.call === "traverse" ||
          call?.call === "sort") &&
        call.args.length >= 1
      ) {
        return linearAt(call.args[0], [], true);
      }
      const base = pathOf(expression);
      return base === undefined ? undefined : linearForPath(base, true);
    }
    return linear(expression);
  }

  function linear(expression: Expr): Linear | undefined {
    if (
      expression.kind === "call" &&
      expression.callee.kind === "reference" &&
      ctx.world.builtinInfo.get(expression.callee.target)?.call === "len" &&
      expression.arguments.length === 1
    ) {
      return linearAt(expression.arguments[0], [], true);
    }
    if (
      expression.kind === "nominal" &&
      (expression.nominal === DURATION_ID ||
        !isClosedUnitId(expression.nominal)) &&
      integerType(ctx, expression.type)
    ) {
      return linear(expression.value);
    }
    if (
      expression.kind === "literal" && typeof expression.value === "number" &&
      Number.isSafeInteger(expression.value) && expression.value >= 0 &&
      integerType(ctx, expression.type) &&
      !isDurationType(ctx.world.env, expression.type) &&
      !isInstantType(ctx.world.env, expression.type)
    ) {
      return constantLinear(bigInteger(expression.value.toString()));
    }
    const path = pathOf(expression);
    if (path !== undefined && integerPath(path)) {
      return linearForPath(path, false);
    }
    if (
      expression.kind !== "binary" ||
      (expression.operator !== "+" && expression.operator !== "-")
    ) return undefined;
    const left = linear(expression.left);
    const right = linear(expression.right);
    return left === undefined || right === undefined
      ? undefined
      : addLinear(left, right, expression.operator === "+" ? 1n : -1n);
  }

  function pathOf(expression: Expr): LocalPath | undefined {
    if (
      expression.kind === "reference" && expression.target.startsWith("local:")
    ) {
      const id: LocalId = `local:${expression.target.slice("local:".length)}`;
      return locals.has(id) ? [id] : undefined;
    }
    if (expression.kind !== "get") return undefined;
    const path = pathOf(expression.record);
    return path === undefined ? undefined : [
      path[0],
      ...path.slice(1),
      expression.field,
    ];
  }

  function realAt(
    expression: Expr,
    path: readonly string[],
    length: boolean,
  ): RealOperand | undefined {
    if (path.length > 0) {
      if (
        expression.kind === "nominal" && !isClosedUnitId(expression.nominal)
      ) {
        return realAt(expression.value, path, length);
      }
      const field = recordField(expression, path[0]);
      if (field !== undefined) return realAt(field, path.slice(1), length);
      if (expression.kind === "update") {
        return realAt(expression.record, path, length);
      }
      const base = pathOf(expression);
      if (base === undefined) return undefined;
      const target: LocalPath = [base[0], ...base.slice(1), ...path];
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
      const lin = linearAt(expression, [], true);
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
    return realExpr(expression);
  }

  function realExpr(expression: Expr): RealOperand | undefined {
    if (
      expression.kind === "call" &&
      expression.callee.kind === "reference" &&
      ctx.world.builtinInfo.get(expression.callee.target)?.call === "len" &&
      expression.arguments.length === 1
    ) {
      return realAt(expression.arguments[0], [], true);
    }
    if (
      expression.kind === "nominal" &&
      (expression.nominal === DURATION_ID ||
        !isClosedUnitId(expression.nominal)) &&
      numericType(ctx, expression.type)
    ) {
      return realExpr(expression.value);
    }
    if (
      expression.kind === "literal" && typeof expression.value === "number" &&
      Number.isFinite(expression.value) &&
      numericType(ctx, expression.type) &&
      !isInstantType(ctx.world.env, expression.type)
    ) {
      return {
        kind: "const",
        value: Object.is(expression.value, -0) ? 0 : expression.value,
      };
    }
    if (
      expression.kind === "binary" && expression.operator === "-" &&
      expression.left.kind === "literal" && expression.left.value === 0
    ) {
      const sub = realExpr(expression.right);
      if (sub?.kind === "const") {
        const neg = -sub.value;
        return { kind: "const", value: Object.is(neg, -0) ? 0 : neg };
      }
    }
    const path = pathOf(expression);
    if (path !== undefined && numericPath(path)) {
      return { kind: "term", term: { kind: "field", path: path } };
    }
    return undefined;
  }

  function discreteAt(
    expression: Expr,
    path: readonly string[],
  ): DiscreteOperand | undefined {
    if (path.length > 0) {
      if (
        expression.kind === "nominal" && !isClosedUnitId(expression.nominal)
      ) {
        return discreteAt(expression.value, path);
      }
      const field = recordField(expression, path[0]);
      if (field !== undefined) return discreteAt(field, path.slice(1));
      if (expression.kind === "update") {
        return discreteAt(expression.record, path);
      }
      const base = pathOf(expression);
      if (base === undefined) return undefined;
      const target: LocalPath = [base[0], ...base.slice(1), ...path];
      return discretePath(target) ? { kind: "path", path: target } : undefined;
    }
    if (expression.kind === "nominal" && !isClosedUnitId(expression.nominal)) {
      return discreteAt(expression.value, path);
    }
    const lit = discreteLiteralOf(expression);
    if (lit !== undefined) return { kind: "const", value: lit };
    const base = pathOf(expression);
    if (base !== undefined && discretePath(base)) {
      return { kind: "path", path: base };
    }
    return undefined;
  }

  function safeRoundGoal(
    expression: Expr,
    bound: number,
    depth: number,
  ): Predicate | undefined {
    if (depth > 4 || bound < 1) return undefined;
    if (
      expression.kind === "nominal" &&
      (expression.nominal === DURATION_ID ||
        !isClosedUnitId(expression.nominal)) &&
      numericType(ctx, expression.type)
    ) {
      return safeRoundGoal(expression.value, bound, depth);
    }
    if (
      depth === 0 && integerType(ctx, expression.type) &&
      !isClosedUnitType(ctx, expression.type)
    ) {
      return { kind: "constant", value: true };
    }
    const real = realExpr(expression);
    if (real !== undefined) {
      if (real.kind === "const") {
        return Math.abs(real.value) <= bound
          ? { kind: "constant", value: true }
          : undefined;
      }
      return realInRange(real, -bound, bound);
    }
    if (expression.kind !== "binary") return undefined;
    if (expression.operator === "+" || expression.operator === "-") {
      if (expression.operator === "-") {
        const lReal = realExpr(expression.left);
        if (lReal?.kind === "const" && lReal.value === 0) {
          return safeRoundGoal(expression.right, bound, depth + 1);
        }
      }
      const half = Math.floor(bound / 2);
      const l = safeRoundGoal(expression.left, half, depth + 1);
      const r = safeRoundGoal(expression.right, half, depth + 1);
      return l === undefined || r === undefined
        ? undefined
        : canonicalAnd([l, r]);
    }
    if (expression.operator === "*") {
      const lReal = realExpr(expression.left);
      const rReal = realExpr(expression.right);
      let factor: number | undefined;
      let other: Expr | undefined;
      if (lReal?.kind === "const") {
        factor = Math.abs(lReal.value);
        other = expression.right;
      } else if (rReal?.kind === "const") {
        factor = Math.abs(rReal.value);
        other = expression.left;
      }
      if (factor !== undefined && other !== undefined) {
        if (factor === 0) {
          return safeRoundGoal(other, bound, depth + 1);
        }
        const nextBound = factor <= 1 ? bound : Math.floor(bound / factor);
        // Reversing a floating-point operation can round the bound up.
        if (nextBound * factor > bound) return undefined;
        return safeRoundGoal(other, nextBound, depth + 1);
      }
      const sq = Math.floor(Math.sqrt(bound));
      if (sq * sq > bound) return undefined;
      const l = safeRoundGoal(expression.left, sq, depth + 1);
      const r = safeRoundGoal(expression.right, sq, depth + 1);
      return l === undefined || r === undefined
        ? undefined
        : canonicalAnd([l, r]);
    }
    if (expression.operator === "/") {
      const rReal = realExpr(expression.right);
      if (rReal?.kind === "const") {
        const divisor = Math.abs(rReal.value);
        if (divisor === 0) return undefined;
        if (divisor >= 1) {
          if (
            integerType(ctx, expression.left.type) &&
            !isClosedUnitType(ctx, expression.left.type) &&
            Number(MAX_SAFE_INT) / divisor <= bound
          ) {
            return { kind: "constant", value: true };
          }
          return safeRoundGoal(expression.left, bound, depth + 1);
        }
        const shrunk = Math.floor(bound * divisor);
        if (shrunk / divisor > bound) return undefined;
        return safeRoundGoal(expression.left, shrunk, depth + 1);
      }
      const l = safeRoundGoal(expression.left, bound, depth + 1);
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

  function typesAtLocalPath(path: LocalPath): readonly Type[] {
    const id = path[0];
    const names = path.slice(1);
    const root = locals.get(id);
    if (root === undefined) return [];
    let types: readonly Type[] = [root];
    for (const name of names) {
      const next: Type[] = [];
      for (const type of types) {
        for (const member of members(ctx.world.env, type)) {
          const field = fieldsOf(ctx.world.env, member)?.find(
            (candidate) => candidate.name === name,
          );
          if (field === undefined || field.optional) return [];
          next[next.length] = field.type;
        }
      }
      types = next;
    }
    return types;
  }

  function integerPath(path: LocalPath): boolean {
    const types = typesAtLocalPath(path);
    return types.length > 0 && types.every((type) => integerType(ctx, type));
  }

  function numericPath(path: LocalPath): boolean {
    const types = typesAtLocalPath(path);
    return types.length > 0 && types.every((type) => numericType(ctx, type));
  }

  function stringPath(path: LocalPath): boolean {
    const types = typesAtLocalPath(path);
    return types.length > 0 && types.every((type) => stringType(ctx, type));
  }

  function booleanPath(path: LocalPath): boolean {
    const types = typesAtLocalPath(path);
    return types.length > 0 && types.every((type) => booleanType(ctx, type));
  }

  function discretePath(path: LocalPath): boolean {
    return stringPath(path) || booleanPath(path);
  }

  function finiteStringDomainAtLocalPath(
    path: LocalPath,
  ): readonly string[] | undefined {
    const types = typesAtLocalPath(path);
    if (types.length === 0) return undefined;
    let combined = emptySet<string>();
    for (const type of types) {
      const list = members(ctx.world.env, type);
      if (list.length === 0) return undefined;
      for (const member of list) {
        const node = unfold(ctx.world.env, member);
        if (node.kind === "literal" && typeof node.value === "string") {
          combined = combined.add(node.value);
        } else {
          return undefined;
        }
      }
    }
    if (combined.size === 0 || combined.size > 16) return undefined;
    return [...combined].sort(compareKeys);
  }

  function recordField(expression: Expr, name: string): Expr | undefined {
    if (expression.kind === "record" || expression.kind === "error") {
      return expression.fields.find((field) => field.name === name)?.value;
    }
    if (expression.kind === "update") {
      return expression.fields.find((field) => field.name === name)?.value ??
        recordField(expression.record, name);
    }
    return undefined;
  }

  validator = {
    snapshot: snapshot,
    restore: restore,
    leaveScope: leaveScope,
    join: join,
    addLocal: addLocal,
    release: release,
    addBranch: addBranch,
    clearDerivedFacts: clearDerivedFacts,
    condition: condition,
    thenCondition: thenCondition,
    literalMatch: literalMatch,
    adoption: adoption,
    retain: retain,
    builtinPredicate: builtinPredicate,
    builtinComparison: builtinComparison,
    builtinIndexBounds: builtinIndexBounds,
    builtinSafeInt: builtinSafeInt,
    builtinSafeRound: builtinSafeRound,
    retryScheduleDelay: retryScheduleDelay,
    audit: audit,
  };
  return validator;
}

function inputTypeAssumptions(
  ctx: Ctx,
  type: Type,
): readonly Predicate[] {
  const predicates: Predicate[] = [];
  let current = unfoldTransparent(ctx.world.env, type);
  let seen = emptySet<string>();
  for (const _step of indices(MAX_DEPTH)) {
    if (current.kind !== "named" || !current.id.startsWith("type:")) break;
    if (seen.has(current.id) || ctx.world.env.secret.has(current.id)) break;
    seen = seen.add(current.id);
    const id: TypeId = `type:${current.id.slice("type:".length)}`;
    const declaration = ctx.world.types.get(id);
    if (declaration?.predicate !== undefined) {
      predicates[predicates.length] = declaration.predicate;
    }
    const base = identityBody(ctx.world.env, id) ??
      ctx.world.env.taggedRecords.get(id);
    if (base === undefined) break;
    current = unfoldTransparent(ctx.world.env, base);
  }
  return predicates;
}

/** Checks the shape and required base paths of one declared predicate. */
export function checkRefinementDeclaration(
  ctx: Ctx,
  declaration: TypeDecl,
  path: ValidationPath,
): Ctx {
  const predicate = declaration.predicate;
  if (declaration.predicateMessage !== undefined) {
    if (
      predicate === undefined ||
      typeof declaration.predicateMessage !== "string" ||
      declaration.predicateMessage.length === 0
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.predicateMessage`,
        "a predicateMessage requires a non-empty string on a refined type",
        declaration.span,
      );
    }
  }
  if (predicate === undefined) return ctx;
  if (declaration.definition.kind !== "nominal") {
    ctx = flag(
      ctx,
      AREA.types,
      `${path}.predicate`,
      "a predicate belongs only to a type with identity",
      declaration.span,
    );
    return ctx;
  }
  const problem = predicateProblem(
    ctx,
    predicate,
    declaration.definition.base,
    0,
  );
  if (problem !== undefined) {
    ctx = flag(ctx, AREA.types, `${path}.predicate`, problem, declaration.span);
  } else if (
    !ctx.world.lifecyclesByState.has(declaration.id) &&
    isRefinedTypeUnsatisfiable(ctx.world.env, declaration.id)
  ) {
    ctx = flag(
      ctx,
      AREA.types,
      `${path}.predicate`,
      "the refinement predicate is unsatisfiable",
      declaration.span,
    );
  }
  return ctx;
}

function predicateProblem(
  ctx: Ctx,
  predicate: Predicate,
  base: Type,
  depth: number,
): string | undefined {
  if (depth > MAX_DEPTH) return `predicate nesting exceeds ${MAX_DEPTH} levels`;
  if (typeof predicate !== "object" || predicate === null) {
    return "a predicate is not an object";
  }
  if (predicate.kind === "constant") {
    return typeof predicate.value === "boolean"
      ? undefined
      : "a constant predicate needs a boolean value";
  }
  if (predicate.kind === "not") {
    return predicateProblem(ctx, predicate.operand, base, depth + 1);
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    if (!Array.isArray(predicate.operands)) {
      return "a Boolean predicate needs an operand list";
    }
    for (const operand of predicate.operands) {
      const problem = predicateProblem(ctx, operand, base, depth + 1);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  if (predicate.kind === "equals-literal") {
    if (
      !Array.isArray(predicate.path) ||
      !predicate.path.every((part) => typeof part === "string")
    ) {
      return "an equals-literal path must be a string list";
    }
    if (
      typeof predicate.value !== "string" &&
      typeof predicate.value !== "boolean"
    ) {
      return "an equals-literal value must be a string or boolean";
    }
    const resolved = typeAtRequiredPath(ctx, base, predicate.path);
    if (typeof resolved === "string") return resolved;
    if (typeof predicate.value === "string") {
      return stringType(ctx, resolved)
        ? undefined
        : "a string literal comparison requires a string value";
    }
    return booleanType(ctx, resolved)
      ? undefined
      : "a boolean literal comparison requires a boolean value";
  }
  if (predicate.kind === "real-difference") {
    if (typeof predicate.strict !== "boolean") {
      return "a real difference strict flag must be a boolean";
    }
    if (
      typeof predicate.maximum !== "string" ||
      !isNormalizedFiniteNumber(predicate.maximum)
    ) {
      return "a real difference maximum must be a normalized finite number";
    }
    if (
      predicate.left.kind !== "zero" && predicate.right.kind !== "zero" &&
      predicate.maximum !== "0"
    ) {
      return "a real difference between two terms must have zero maximum";
    }
    return realTermProblem(ctx, predicate.left, base) ??
      realTermProblem(ctx, predicate.right, base);
  }
  if (predicate.kind !== "difference") {
    return "a predicate has an unknown kind";
  }
  if (!isNormalizedInteger(predicate.maximum)) {
    return "a difference maximum must be a normalized integer";
  }
  return termProblem(ctx, predicate.left, base) ??
    termProblem(ctx, predicate.right, base);
}

function realTermProblem(
  ctx: Ctx,
  term: Term,
  base: Type,
): string | undefined {
  if (typeof term !== "object" || term === null) {
    return "a predicate term is not an object";
  }
  if (term.kind === "zero") return undefined;
  if (term.kind === "input") {
    return numericType(ctx, base)
      ? undefined
      : "an input term must have type int or number";
  }
  if (term.kind !== "field" && term.kind !== "length") {
    return "a predicate term has an unknown kind";
  }
  if (
    !Array.isArray(term.path) ||
    !term.path.every((part) => typeof part === "string")
  ) {
    return "a predicate term path must be a string list";
  }
  if (term.kind === "field" && term.path.length === 0) {
    return "a field term needs a field path";
  }
  if (term.kind === "length" && term.unit !== "utf16") {
    return "a length term must use UTF-16 units";
  }
  const resolved = typeAtRequiredPath(ctx, base, term.path);
  if (typeof resolved === "string") return resolved;
  if (term.kind === "field") {
    return numericType(ctx, resolved)
      ? undefined
      : "a compared field must have type int or number";
  }
  return lengthType(ctx, resolved)
    ? undefined
    : "a length term needs a string or array";
}

function termProblem(ctx: Ctx, term: Term, base: Type): string | undefined {
  if (typeof term !== "object" || term === null) {
    return "a predicate term is not an object";
  }
  if (term.kind === "zero") return undefined;
  if (term.kind === "input") {
    return integerType(ctx, base)
      ? undefined
      : "an input term must have type int";
  }
  if (term.kind !== "field" && term.kind !== "length") {
    return "a predicate term has an unknown kind";
  }
  if (
    !Array.isArray(term.path) ||
    !term.path.every((part) => typeof part === "string")
  ) {
    return "a predicate term path must be a string list";
  }
  if (term.kind === "field" && term.path.length === 0) {
    return "a field term needs a field path";
  }
  if (term.kind === "length" && term.unit !== "utf16") {
    return "a length term must use UTF-16 units";
  }
  const resolved = typeAtRequiredPath(ctx, base, term.path);
  if (typeof resolved === "string") return resolved;
  if (term.kind === "field") {
    return integerType(ctx, resolved)
      ? undefined
      : "a compared field must have type int";
  }
  return lengthType(ctx, resolved)
    ? undefined
    : "a length term needs a string or array";
}

function typeAssumptionsAt(
  ctx: Ctx,
  type: Type,
  path: readonly string[],
  seen: ReadonlySet<Type>,
): Predicate[] {
  if (seen.has(type)) return [];
  const nextSeen = setFrom(seen).add(type);
  const current = unfoldTransparent(ctx.world.env, type);
  if (current.kind === "named") {
    if (current.id.startsWith("type:")) {
      const id: TypeId = `type:${current.id.slice("type:".length)}`;
      const declaration = ctx.world.types.get(id);
      const assumptions: Predicate[] = [];
      if (declaration?.predicate !== undefined) {
        const compiled = substitute(
          declaration.predicate,
          (term) =>
            linearForPath(
              [...path, ...termPath(term)],
              term.kind === "length",
            ),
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
      if (ctx.world.env.secret.has(id)) {
        return [];
      }
      const base = identityBody(ctx.world.env, id) ??
        ctx.world.env.taggedRecords.get(id);
      return base === undefined
        ? assumptions
        : [...assumptions, ...typeAssumptionsAt(ctx, base, path, nextSeen)];
    }
    const errorFields = ctx.world.env.errors.get(current.id);
    if (errorFields !== undefined) {
      return errorFields.flatMap((field) =>
        field.optional ? [] : typeAssumptionsAt(
          ctx,
          field.type,
          [...path, field.name],
          nextSeen,
        )
      );
    }
  }
  if (current.kind === "record") {
    return current.fields.flatMap((field) =>
      field.optional ? [] : typeAssumptionsAt(
        ctx,
        field.type,
        [...path, field.name],
        nextSeen,
      )
    );
  }
  if (
    current.kind === "array" ||
    (current.kind === "primitive" && current.name === "string") ||
    (current.kind === "literal" && typeof current.value === "string")
  ) {
    const length = linearForPath(path, true);
    const zero = zeroLinear();
    const lower = difference(addLinear(zero, length, -1n), 0n);
    const upper = difference(
      addLinear(length, zero, -1n),
      bigInteger(Number.MAX_SAFE_INTEGER.toString()),
    );
    return lower === undefined || upper === undefined ? [] : [lower, upper];
  }
  return [];
}

function typeAtRequiredPath(
  ctx: Ctx,
  base: Type,
  path: readonly string[],
): Type | string {
  let current = base;
  for (const name of path) {
    const fields = fieldsOf(ctx.world.env, current);
    if (fields === undefined) {
      return `the predicate path reaches non-record field ${name}`;
    }
    const field = fields.find((candidate) => candidate.name === name);
    if (field === undefined) return `the predicate base has no field ${name}`;
    if (field.optional) return `the predicate field ${name} must be required`;
    current = field.type;
  }
  return current;
}

function integerType(ctx: Ctx, type: Type): boolean {
  return integerTypeAt(ctx, type, 0);
}

function integerTypeAt(ctx: Ctx, type: Type, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  const current = unfold(ctx.world.env, type);
  if (current.kind === "primitive") return current.name === "int";
  if (current.kind === "literal") {
    return typeof current.value === "number" &&
      Number.isSafeInteger(current.value);
  }
  return current.kind === "union" &&
    current.members.every((member) => integerTypeAt(ctx, member, depth + 1));
}

function numericType(ctx: Ctx, type: Type): boolean {
  return numericTypeAt(ctx, type, 0);
}

function numericTypeAt(ctx: Ctx, type: Type, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  const current = unfold(ctx.world.env, type);
  if (current.kind === "primitive") {
    return current.name === "int" || current.name === "number";
  }
  if (current.kind === "literal") {
    return typeof current.value === "number" && Number.isFinite(current.value);
  }
  return current.kind === "union" && current.members.length > 0 &&
    current.members.every((member) => numericTypeAt(ctx, member, depth + 1));
}

function stringType(ctx: Ctx, type: Type): boolean {
  return stringTypeAt(ctx, type, 0);
}

function stringTypeAt(ctx: Ctx, type: Type, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  const current = unfold(ctx.world.env, type);
  if (current.kind === "primitive") return current.name === "string";
  if (current.kind === "literal") return typeof current.value === "string";
  return current.kind === "union" && current.members.length > 0 &&
    current.members.every((member) => stringTypeAt(ctx, member, depth + 1));
}

function booleanType(ctx: Ctx, type: Type): boolean {
  return booleanTypeAt(ctx, type, 0);
}

function booleanTypeAt(ctx: Ctx, type: Type, depth: number): boolean {
  if (depth > MAX_DEPTH) return false;
  const current = unfold(ctx.world.env, type);
  if (current.kind === "primitive") return current.name === "boolean";
  if (current.kind === "literal") return typeof current.value === "boolean";
  return current.kind === "union" && current.members.length > 0 &&
    current.members.every((member) => booleanTypeAt(ctx, member, depth + 1));
}

function isClosedUnitType(ctx: Ctx, type: Type): boolean {
  return members(ctx.world.env, type).some((member) =>
    isDurationType(ctx.world.env, member) ||
    isInstantType(ctx.world.env, member)
  );
}

function lengthType(ctx: Ctx, type: Type): boolean {
  const current = unfold(ctx.world.env, type);
  if (current.kind === "array") return true;
  if (current.kind === "primitive") return current.name === "string";
  if (current.kind === "literal") return typeof current.value === "string";
  return current.kind === "union" &&
    current.members.every((member) => lengthType(ctx, member));
}

type ProofPath = {
  readonly path: readonly string[];
  readonly kind: "int" | "length" | "real" | "discrete";
};

function proofPaths(
  ctx: Ctx,
  type: Type,
): readonly ProofPath[] {
  return proofPathsAt(ctx, type, [], emptySet());
}

function proofPathsAt(
  ctx: Ctx,
  type: Type,
  prefix: readonly string[],
  seen: ReadonlySet<Type>,
): readonly ProofPath[] {
  if (seen.has(type)) return [];
  const nextSeen = setFrom(seen).add(type);
  const node = unfold(ctx.world.env, type);
  if (node.kind === "primitive") {
    if (node.name === "int") return [{ path: prefix, kind: "int" }];
    if (node.name === "number") return [{ path: prefix, kind: "real" }];
    if (node.name === "string") {
      return [
        { path: prefix, kind: "length" },
        { path: prefix, kind: "discrete" },
      ];
    }
    if (node.name === "boolean") return [{ path: prefix, kind: "discrete" }];
    return [];
  }
  if (node.kind === "literal") {
    if (typeof node.value === "number") {
      return Number.isSafeInteger(node.value)
        ? [{ path: prefix, kind: "int" }]
        : [{ path: prefix, kind: "real" }];
    }
    if (typeof node.value === "string") {
      return [
        { path: prefix, kind: "length" },
        { path: prefix, kind: "discrete" },
      ];
    }
    return typeof node.value === "boolean"
      ? [{ path: prefix, kind: "discrete" }]
      : [];
  }
  if (node.kind === "union") {
    if (stringType(ctx, node)) {
      return [
        { path: prefix, kind: "length" },
        { path: prefix, kind: "discrete" },
      ];
    }
    if (booleanType(ctx, node)) return [{ path: prefix, kind: "discrete" }];
    if (integerType(ctx, node)) return [{ path: prefix, kind: "int" }];
    if (numericType(ctx, node)) return [{ path: prefix, kind: "real" }];
    return [];
  }
  if (node.kind === "array") return [{ path: prefix, kind: "length" }];
  const fields = fieldsOf(ctx.world.env, node);
  if (fields === undefined) return [];
  return fields.flatMap((field) =>
    field.optional
      ? []
      : proofPathsAt(ctx, field.type, [...prefix, field.name], nextSeen)
  );
}

function termPath(term: Term): readonly string[] {
  return term.kind === "field" || term.kind === "length" ? term.path : [];
}

/** An integer range. An absent end has no known limit. */
type IntRange = { readonly low?: bigint; readonly high?: bigint };

function intRange(
  low: bigint | undefined,
  high: bigint | undefined,
): IntRange {
  return {
    ...(low === undefined ? {} : { low: low }),
    ...(high === undefined ? {} : { high: high }),
  };
}

function negated(value: bigint | undefined): bigint | undefined {
  return value === undefined ? undefined : -value;
}

function tightest(
  values: readonly bigint[],
  wins: (a: bigint, b: bigint) => boolean,
): bigint | undefined {
  return values.reduce<bigint | undefined>(
    (best, value) => best === undefined || wins(value, best) ? value : best,
    undefined,
  );
}

/**
 * `a % b` with `b` not zero. It has the sign of `a`, its magnitude is at most
 * that of `a`, and it is below the magnitude of `b`.
 */
function remainderRange(a: IntRange, b: IntRange): IntRange {
  const lows: bigint[] = [];
  const highs: bigint[] = [];
  if (b.low !== undefined && b.high !== undefined) {
    const limit = (-b.low > b.high ? -b.low : b.high) - 1n;
    lows[lows.length] = -limit;
    highs[highs.length] = limit;
  }
  if (a.low !== undefined) lows[lows.length] = a.low < 0n ? a.low : 0n;
  if (a.high !== undefined) highs[highs.length] = a.high > 0n ? a.high : 0n;
  return intRange(
    tightest(lows, (x, y) => x > y),
    tightest(highs, (x, y) => x < y),
  );
}

/** `div(a, b)`, truncated toward zero, with `b` on one side of zero. */
function quotientRange(a: IntRange, b: IntRange): IntRange {
  // A negative divisor gives the negated quotients of the positive one.
  const flip = b.low === undefined || b.low <= 0n;
  const near = flip ? negated(b.high) : b.low;
  const far = flip ? negated(b.low) : b.high;
  if (near === undefined) return {};
  const end = (n: bigint, byNear: boolean): bigint => {
    if (byNear) return n / near;
    return far === undefined ? 0n : n / far;
  };
  const low = a.low === undefined ? undefined : end(a.low, a.low <= 0n);
  const high = a.high === undefined ? undefined : end(a.high, a.high >= 0n);
  return flip ? intRange(negated(high), negated(low)) : intRange(low, high);
}

function linearForInput(length: boolean): Linear {
  const term: Term = length
    ? { kind: "length", path: [], unit: "utf16" }
    : { kind: "input" };
  return {
    terms: mapFrom([[JSON.stringify(term), { term: term, coefficient: 1n }]]),
    offset: 0n,
  };
}

function linearForPath(path: readonly string[], length: boolean): Linear {
  const term: Term = length
    ? { kind: "length", path: path, unit: "utf16" }
    : { kind: "field", path: path };
  return {
    terms: mapFrom([[JSON.stringify(term), { term: term, coefficient: 1n }]]),
    offset: 0n,
  };
}

function addLinear(left: Linear, right: Linear, scale: bigint): Linear {
  let terms = mapFrom(left.terms);
  for (const entry of right.terms) {
    const key = entry[0];
    const item = entry[1];
    terms = terms.set(key, {
      term: item.term,
      coefficient: (terms.get(key)?.coefficient ?? 0n) +
        item.coefficient * scale,
    });
  }
  return { terms: terms, offset: left.offset + right.offset * scale };
}

type RealOperand =
  | { readonly kind: "term"; readonly term: Term }
  | { readonly kind: "const"; readonly value: number };

type DiscreteOperand =
  | { readonly kind: "const"; readonly value: string | boolean }
  | { readonly kind: "path"; readonly path: readonly string[] };

function compareKeys(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function floatToScaled(value: number): bigint {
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

function compareBigInt(
  a: bigint,
  operator: "<" | "<=" | "===" | "!==" | ">=" | ">",
  b: bigint,
): boolean {
  if (operator === "<") return a < b;
  if (operator === "<=") return a <= b;
  if (operator === ">") return a > b;
  if (operator === ">=") return a >= b;
  if (operator === "===") return a === b;
  return a !== b;
}

function realCompare(
  left: RealOperand,
  operator: "<" | "<=" | "===" | "!==" | ">=" | ">",
  right: RealOperand,
): Predicate | undefined {
  if (left.kind === "const" && !Number.isFinite(left.value)) return undefined;
  if (right.kind === "const" && !Number.isFinite(right.value)) return undefined;
  if (left.kind === "const" && right.kind === "const") {
    return {
      kind: "constant",
      value: compareBigInt(
        floatToScaled(left.value),
        operator,
        floatToScaled(right.value),
      ),
    };
  }
  const zero: Term = { kind: "zero" };
  function bound(l: Term, r: Term, max: number, strict: boolean): Predicate {
    if (JSON.stringify(l) === JSON.stringify(r)) {
      const scaled = floatToScaled(max);
      return { kind: "constant", value: strict ? 0n < scaled : 0n <= scaled };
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
    return undefined;
  }
  if (operator === "<") return canonicalPredicate(lt);
  if (operator === "<=") return canonicalPredicate(le);
  if (operator === ">") return canonicalPredicate(gt);
  if (operator === ">=") return canonicalPredicate(ge);
  if (operator === "===") return canonicalAnd([le, ge]);
  return canonicalPredicate({ kind: "or", operands: [lt, gt] });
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

function substitute(
  predicate: Predicate,
  value: (term: Term) => Linear | undefined,
  realValue: (term: Term) => RealOperand | undefined,
  discreteValue: (path: readonly string[]) => DiscreteOperand | undefined,
): Predicate | undefined {
  if (predicate.kind === "constant") return predicate;
  if (predicate.kind === "not") {
    const operand = substitute(
      predicate.operand,
      value,
      realValue,
      discreteValue,
    );
    return operand === undefined ? undefined : negate(operand);
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    const operands: Predicate[] = [];
    for (const item of predicate.operands) {
      const compiled = substitute(item, value, realValue, discreteValue);
      if (compiled === undefined) return undefined;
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
      ? { kind: "constant", value: resolved.value === predicate.value }
      : {
        kind: "equals-literal",
        path: resolved.path,
        value: predicate.value,
      };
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
    const op: "<" | "<=" = predicate.strict ? "<" : "<=";
    if (left.kind === "const" && right.kind === "const") {
      const diff = floatToScaled(left.value) - floatToScaled(right.value);
      const bound = floatToScaled(max);
      return {
        kind: "constant",
        value: predicate.strict ? diff < bound : diff <= bound,
      };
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
  const left = predicate.left.kind === "zero"
    ? zeroLinear()
    : value(predicate.left);
  const right = predicate.right.kind === "zero"
    ? zeroLinear()
    : value(predicate.right);
  if (left === undefined || right === undefined) return undefined;
  return difference(
    addLinear(left, right, -1n),
    bigInteger(predicate.maximum),
  );
}

function difference(linear: Linear, maximum: bigint): Predicate | undefined {
  const terms = [...linear.terms.values()].filter((item) =>
    item.coefficient !== 0n
  );
  if (
    terms.length > 2 ||
    terms.filter((item) => item.coefficient > 0n).length > 1 ||
    terms.filter((item) => item.coefficient < 0n).length > 1 ||
    terms.some((item) => item.coefficient !== 1n && item.coefficient !== -1n)
  ) return undefined;
  const positive = terms.find((item) => item.coefficient === 1n)?.term ??
    { kind: "zero" as const };
  const negative = terms.find((item) => item.coefficient === -1n)?.term ??
    { kind: "zero" as const };
  if (terms.length === 0) {
    return { kind: "constant", value: linear.offset <= maximum };
  }
  return {
    kind: "difference",
    left: positive,
    right: negative,
    maximum: (maximum - linear.offset).toString(),
  };
}

function compare(
  left: Linear,
  operator: "<" | "<=" | "===" | "!==" | ">=" | ">",
  right: Linear,
): Predicate | undefined {
  const forward = addLinear(left, right, -1n);
  const reverse = addLinear(right, left, -1n);
  if (operator === "<") return difference(forward, -1n);
  if (operator === "<=") return difference(forward, 0n);
  if (operator === ">") return difference(reverse, -1n);
  if (operator === ">=") return difference(reverse, 0n);
  if (operator === "===") {
    const a = difference(forward, 0n);
    const b = difference(reverse, 0n);
    return a === undefined || b === undefined
      ? undefined
      : canonicalAnd([a, b]);
  }
  const a = difference(forward, -1n);
  const b = difference(reverse, -1n);
  return a === undefined || b === undefined
    ? undefined
    : canonicalPredicate({ kind: "or", operands: [a, b] });
}

function inRangePredicate(
  expr: Linear,
  min: bigint,
  max: bigint,
): Predicate | undefined {
  const lo = compare(constantLinear(min), "<=", expr);
  const hi = compare(expr, "<=", constantLinear(max));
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
    return compare(zeroLinear(), "<=", r);
  }
  if (rConst && r.offset === 0n) {
    return compare(zeroLinear(), "<=", l);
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

function negate(predicate: Predicate): Predicate {
  if (predicate.kind === "constant") {
    return { kind: "constant", value: !predicate.value };
  }
  return predicate.kind === "not"
    ? predicate.operand
    : { kind: "not", operand: predicate };
}

export function negateRefinement(
  predicate: Predicate | undefined,
): Predicate | undefined {
  return predicate === undefined ? undefined : negate(predicate);
}

function canonicalPredicate(predicate: Predicate): Predicate {
  if (predicate.kind === "and") return canonicalAnd(predicate.operands);
  if (predicate.kind === "or") {
    // Nested ors flatten, so `a || (b || c)` and `c || b || a` compare equal.
    const operands = predicate.operands.flatMap((operand) => {
      const canonical = canonicalPredicate(operand);
      return canonical.kind === "or" ? canonical.operands : [canonical];
    });
    return { kind: "or", operands: sortByJson(operands) };
  }
  if (predicate.kind === "not") {
    return { kind: "not", operand: canonicalPredicate(predicate.operand) };
  }
  return predicate;
}

function canonicalAnd(predicates: readonly Predicate[]): Predicate {
  let flat: Predicate[] = [];
  function add(current: Predicate[], predicate: Predicate): Predicate[] {
    const canonical = canonicalPredicate(predicate);
    if (canonical.kind === "constant" && canonical.value) return current;
    if (canonical.kind === "and") {
      for (const operand of canonical.operands) {
        current = add(current, operand);
      }
    } else current[current.length] = canonical;
    return current;
  }
  for (const predicate of predicates) flat = add(flat, predicate);
  if (
    flat.some((predicate) => predicate.kind === "constant" && !predicate.value)
  ) {
    return { kind: "constant", value: false };
  }
  flat = sortByJson(flat);
  if (flat.length === 0) return { kind: "constant", value: true };
  return flat.length === 1 ? flat[0] : { kind: "and", operands: flat };
}

function sortByJson(predicates: readonly Predicate[]): Predicate[] {
  return predicates
    .map((predicate): readonly [string, Predicate] => [
      JSON.stringify(predicate),
      predicate,
    ])
    .sort((left, right) => {
      if (left[0] < right[0]) return -1;
      if (left[0] > right[0]) return 1;
      return 0;
    })
    .map((entry) => entry[1]);
}

function mentionsAny(predicate: Predicate, ids: readonly string[]): boolean {
  function mentioned(term: Term): boolean {
    return (term.kind === "field" || term.kind === "length") &&
      ids.includes(term.path[0] ?? "");
  }
  if (predicate.kind === "constant") return false;
  if (predicate.kind === "equals-literal") {
    return predicate.path.length > 0 && ids.includes(predicate.path[0]);
  }
  if (
    predicate.kind === "difference" || predicate.kind === "real-difference"
  ) {
    return mentioned(predicate.left) || mentioned(predicate.right);
  }
  if (predicate.kind === "not") return mentionsAny(predicate.operand, ids);
  return predicate.operands.some((operand) => mentionsAny(operand, ids));
}

function withinScope(
  predicate: Predicate,
  known: ReadonlySet<string>,
): boolean {
  if (predicate.kind === "constant") return true;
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
  if (predicate.kind === "not") return withinScope(predicate.operand, known);
  return predicate.operands.every((part) => withinScope(part, known));
}
