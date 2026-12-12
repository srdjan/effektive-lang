// Bottom-up recomputation of the annotations of one declaration body. For each
// node the validator recomputes the type, the failure set, the requirement set,
// and the execution mode from the children and from the identities in scope.
// It then compares the result with the recorded annotation.
//
// After a disagreement the validator continues with the recomputed value, so one
// bad node gives one diagnostic and its parents stay consistent. When a node
// cannot be recomputed (an unknown identity), the validator continues with the
// recorded annotation.
//
// The equations come from the spec, "Equations and validation".

import { flagAt, isTrue } from "./guards.ts";
import { deleteMapEntry, emptyMap, emptySet, setFrom } from "../runtime.ts";
import {
  type BuiltinCallName,
  CALLBACK_SHAPES,
  isCallbackBuiltin,
  isConcurrencyOption,
  isParallelConcurrencyOption,
} from "./builtins.ts";

/** The builtins that do not take a closed unit argument, although a closed unit widens to `int`. */
const UNITLESS_BUILTINS: readonly (BuiltinCallName | undefined)[] = [
  "div",
  "trunc",
  "floor",
  "round",
  "ceil",
  "text",
  "at",
  "get",
  "tryInt",
];

import {
  type ConstantDecl,
  DURATION_ID,
  type Effects,
  type ErrorId,
  type Execution,
  type Expr,
  type FunctionDecl,
  type FunctionType,
  INSTANT_ID,
  isClosedUnitId,
  type Parameter,
  type Pattern,
  SAFE_INT_ID,
  SCHEMA_ERROR_ID,
  type Span,
  type Type,
  type TypeId,
} from "../ir.ts";
import type { Predicate } from "../predicates.ts";
import { AREA, type AreaCode, type Report } from "./report.ts";
import {
  type Active,
  combine,
  EFFECT_ONLY,
  effectOf,
  invocationOf,
  isQuiet,
  isSubset,
  minus,
  QUIET,
  sameSet,
  sortedUnique,
} from "./sets.ts";
import { isReservedError } from "./prelude.ts";
import { MAX_DEPTH } from "./type_children.ts";
import {
  asFunction,
  BOOLEAN,
  closedUnitsDiffer,
  comparisonClass,
  compatibleClasses,
  containsSecret,
  containsUnknown,
  dataOnly,
  entrySchemaDerivable,
  fieldsOf,
  fits,
  fitsCheckedInput,
  fitsEquality,
  fitsStrict,
  foreignSealedOf,
  identityBody,
  identityMembers,
  INT,
  isBooleanLike,
  isDurationType,
  isInstantType,
  isNever,
  isNumericClass,
  isStringClass,
  members,
  NEVER,
  NUMBER,
  numericIdentityOf,
  ownsSealed,
  same,
  sealedRootOf,
  secretRootOf,
  show,
  STRING,
  type TypeEnv,
  unfold,
  unfoldTransparent,
  unionOf,
  UNIT,
  widenType,
} from "./typing.ts";
import { checkTypeIds } from "./type_checks.ts";
import {
  allowsLifecycleUpdate,
  hasLifecycleWitness,
} from "./lifecycle_checks.ts";
import { type Ctx, flag } from "./world_table.ts";
import type { ValidatorCore } from "./families/context.ts";
import { type Comp, derivedResult, fittedResult, type Out } from "./results.ts";
import {
  defer,
  hasOuterRefWrite,
  log,
  race,
  raceAll,
  randomInt,
  repeat,
  retry,
  retrySchedule,
  retryWithSchedule,
  run,
  sleep,
  timeout,
  uninterruptible,
} from "./families/effect.ts";
import { layer, mergeLayers } from "./families/layer.ts";
import { ensure, forkScoped, scoped, withResource } from "./families/scope.ts";
import {
  bufferStream,
  mapElements,
  runStream,
  sinkForEach,
  takeSink,
  transduceStream,
  unfoldStream,
} from "./families/stream.ts";
import { schema, schemaOperation } from "./families/schema.ts";
import { refOperation } from "./families/ref.ts";
import {
  createRefinementValidator,
  negateRefinement,
  NON_EMPTY_JOBS_ID,
  NON_EMPTY_JOBS_PREDICATE,
  NON_ZERO_INT_ID,
  NON_ZERO_INT_PREDICATE,
  NON_ZERO_NUMBER_ID,
  NON_ZERO_NUMBER_PREDICATE,
  type RefinementValidator,
} from "./refinements.ts";

/** An identity list in a message, such as `[A, B]`. */
function list(items: readonly string[]): string {
  return `[${items.join(", ")}]`;
}

function checkedResult(active: Active): Comp {
  return { kind: "checked", active: active };
}

/** How the message of a closure names the failures and the requirements of its body. */
const BODY_EFFECT_VERBS = {
  failures: "can fail with",
  requirements: "requires",
} as const;

type MatchLiteral = string | number | boolean;

type TaggedMatchMember = {
  readonly record: Extract<Type, { readonly kind: "record" }>;
  readonly literals: ReadonlyMap<string, readonly MatchLiteral[]>;
};

type MatchDomain =
  | { readonly kind: "option"; readonly element: Type }
  | { readonly kind: "nominal"; readonly ids: readonly string[] }
  | { readonly kind: "mixed" }
  | { readonly kind: "tagged"; readonly members: readonly TaggedMatchMember[] }
  | { readonly kind: "literals"; readonly values: readonly MatchLiteral[] }
  | {
    readonly kind: "open";
    readonly primitive: "string" | "int" | "number";
    readonly closedUnit?: "duration" | "instant";
  }
  | { readonly kind: "cycle" }
  | { readonly kind: "unknown-subject" }
  | { readonly kind: "unsupported" };

type FlattenedMatch =
  | { readonly kind: "ok"; readonly members: readonly Type[] }
  | { readonly kind: "cycle" }
  | { readonly kind: "too-deep" };

function flattenMatch(
  env: TypeEnv,
  type: Type,
  stopAtIdentity: boolean,
  seen: ReadonlySet<string>,
  depth: number,
): FlattenedMatch {
  if (depth >= MAX_DEPTH) return { kind: "too-deep" };
  if (type.kind === "named") {
    if (stopAtIdentity && env.identities.has(type.id)) {
      return { kind: "ok", members: [type] };
    }
    const alias = env.aliases.get(type.id);
    if (alias === undefined) return { kind: "ok", members: [type] };
    if (seen.has(type.id)) return { kind: "cycle" };
    return flattenMatch(
      env,
      alias,
      stopAtIdentity,
      setFrom(seen).add(type.id),
      depth + 1,
    );
  }
  if (type.kind === "union") {
    const out: Type[] = [];
    for (const member of type.members) {
      const part = flattenMatch(env, member, stopAtIdentity, seen, depth + 1);
      if (part.kind !== "ok") return part;
      for (const item of part.members) out[out.length] = item;
    }
    return { kind: "ok", members: out };
  }
  return { kind: "ok", members: [type] };
}

function uniqueLiterals(values: readonly MatchLiteral[]): MatchLiteral[] {
  return [...setFrom(values)];
}

function literalValuesOf(items: readonly Type[]): MatchLiteral[] | undefined {
  const values: MatchLiteral[] = [];
  for (const item of items) {
    if (item.kind === "literal") {
      values[values.length] = item.value;
    } else if (item.kind === "primitive" && item.name === "boolean") {
      values[values.length] = true;
      values[values.length] = false;
    } else {
      return undefined;
    }
  }
  return values;
}

function literalFitsOpen(
  value: MatchLiteral,
  primitive: "string" | "int" | "number",
): boolean {
  if (typeof value === "boolean") return false;
  if (typeof value === "string") return primitive === "string";
  return primitive === "number" ||
    (primitive === "int" && Number.isSafeInteger(value));
}

function isDeclaredName(env: TypeEnv, id: string): boolean {
  return env.aliases.has(id) || env.taggedRecords.has(id) ||
    env.errors.has(id);
}

/** Independently derives the match domain of a subject type in the validator. */
function matchDomain(env: TypeEnv, subject: Type): MatchDomain {
  const flat = flattenMatch(env, subject, false, emptySet<string>(), 0);
  if (flat.kind === "cycle") return { kind: "cycle" };
  if (flat.kind === "too-deep") return { kind: "unknown-subject" };
  const ms = flat.members;
  if (ms.some((m) => m.kind === "named" && !isDeclaredName(env, m.id))) {
    return { kind: "unknown-subject" };
  }
  if (ms.length === 1 && ms[0].kind === "option") {
    return { kind: "option", element: ms[0].element };
  }
  const idFlat = flattenMatch(env, subject, true, emptySet<string>(), 0);
  if (idFlat.kind === "cycle") return { kind: "cycle" };
  if (idFlat.kind === "too-deep") return { kind: "unknown-subject" };
  const idMs = idFlat.members;

  const literals = literalValuesOf(ms);

  const nominalIds: string[] = [];
  for (const m of idMs) {
    if (
      m.kind === "named" &&
      (env.errors.has(m.id) || env.taggedRecords.has(m.id))
    ) {
      nominalIds[nominalIds.length] = m.id;
    }
  }
  if (nominalIds.length > 0) {
    return nominalIds.length === idMs.length
      ? { kind: "nominal", ids: sortedUnique(nominalIds) }
      : { kind: "mixed" };
  }

  if (literals !== undefined && literals.length > 0) {
    return { kind: "literals", values: uniqueLiterals(literals) };
  }

  const records: Extract<Type, { readonly kind: "record" }>[] = [];
  for (const m of ms) {
    if (m.kind === "record") records[records.length] = m;
  }
  if (ms.length > 0 && records.length === ms.length) {
    const tagged: TaggedMatchMember[] = [];
    for (const record of records) {
      let fields = emptyMap<string, readonly MatchLiteral[]>();
      for (const field of record.fields) {
        if (field.optional) continue;
        const fieldFlat = flattenMatch(
          env,
          field.type,
          false,
          emptySet<string>(),
          0,
        );
        const fieldValues = fieldFlat.kind === "ok"
          ? literalValuesOf(fieldFlat.members)
          : undefined;
        if (fieldValues !== undefined && fieldValues.length > 0) {
          fields = fields.set(field.name, uniqueLiterals(fieldValues));
        }
      }
      tagged[tagged.length] = { record: record, literals: fields };
    }
    return { kind: "tagged", members: tagged };
  }

  if (ms.length === 1) {
    const only = ms[0];
    if (
      only.kind === "primitive" &&
      (only.name === "string" || only.name === "int" || only.name === "number")
    ) {
      if (idMs.length === 1 && idMs[0].kind === "named") {
        if (isDurationType(env, idMs[0])) {
          return { kind: "open", primitive: only.name, closedUnit: "duration" };
        }
        if (isInstantType(env, idMs[0])) {
          return { kind: "open", primitive: only.name, closedUnit: "instant" };
        }
      }
      return { kind: "open", primitive: only.name };
    }
  }
  return { kind: "unsupported" };
}

/** The uncovered cases remaining for a match domain, or undefined when coverage does not apply. */
function matchMissing(
  domain: MatchDomain,
  covered: ReadonlySet<string>,
  tagField: string | undefined,
): string[] | undefined {
  const missing: string[] = [];
  if (domain.kind === "option") {
    if (!covered.has("some")) missing[missing.length] = "Some";
    if (!covered.has("none")) missing[missing.length] = "None";
    return missing;
  }
  if (domain.kind === "nominal") {
    for (const id of domain.ids) {
      if (!covered.has(`N:${id}`)) missing[missing.length] = id;
    }
    return missing;
  }
  if (domain.kind === "literals") {
    for (const value of domain.values) {
      if (!covered.has(`L:${JSON.stringify(value)}`)) {
        missing[missing.length] = JSON.stringify(value);
      }
    }
    return missing;
  }
  if (domain.kind === "open") return ["_"];
  if (domain.kind === "tagged") {
    if (tagField === undefined) {
      return domain.members.length > 0 ? ["a tagged arm"] : [];
    }
    if (domain.members.some((member) => !member.literals.has(tagField))) {
      return ["_"];
    }
    const allValues: MatchLiteral[] = [];
    for (const member of domain.members) {
      for (const literal of member.literals.get(tagField) ?? []) {
        allValues[allValues.length] = literal;
      }
    }
    for (const value of uniqueLiterals(allValues)) {
      if (!covered.has(`T:${tagField}:${JSON.stringify(value)}`)) {
        missing[missing.length] = `{ ${tagField}: ${JSON.stringify(value)} }`;
      }
    }
    return missing;
  }
  return undefined;
}

type MatchArmTracker = {
  readonly wildcardSeen: () => boolean;
  readonly markWildcard: () => MatchArmTracker;
  readonly hadFault: () => boolean;
  readonly markFault: () => MatchArmTracker;
  readonly covered: () => ReadonlySet<string>;
  readonly cover: (key: string) => MatchArmTracker;
  readonly tagField: () => string | undefined;
  readonly markTagField: (field: string) => MatchArmTracker;
};

function createMatchArmTracker(): MatchArmTracker {
  let wildcard = false;
  let faulted = false;
  let covered = emptySet<string>();
  let field: string | undefined;
  const tracker: MatchArmTracker = {
    wildcardSeen: () => wildcard,
    markWildcard: () => {
      wildcard = true;
      return tracker;
    },
    hadFault: () => faulted,
    markFault: () => {
      faulted = true;
      return tracker;
    },
    covered: () => covered,
    cover: (key: string) => {
      covered = covered.add(key);
      return tracker;
    },
    tagField: () => field,
    markTagField: (name: string) => {
      field = name;
      return tracker;
    },
  };
  return tracker;
}

/** Equality can match unknown values and the runtime base of types with identity. */
function tagMayEqual(
  env: TypeEnv,
  type: Type,
  value: string | number | boolean,
): boolean {
  return tagMayEqualSeen(env, type, value, emptySet());
}

function tagMayEqualSeen(
  env: TypeEnv,
  type: Type,
  value: string | number | boolean,
  seen: Set<Type>,
): boolean {
  if (seen.has(type)) return true;
  // A type past the depth bound fails, as it does in `fits`.
  if (seen.size >= MAX_DEPTH) return false;
  const next = setFrom(seen).add(type);
  if (type.kind === "named") {
    const base = env.aliases.get(type.id);
    return base !== undefined && tagMayEqualSeen(env, base, value, next);
  }
  if (type.kind === "union") {
    return type.members.some((m) => tagMayEqualSeen(env, m, value, next));
  }
  if (type.kind === "primitive" && type.name === "unknown") return true;
  return fits(env, { kind: "literal", value: value }, type);
}

/**
 * The identity type when exactly one operand is a numeric identity and the
 * other operand is unnamed and fits the body of that identity.
 */
function adoptedNumericIdentity(
  env: TypeEnv,
  left: Type,
  right: Type,
): Type | undefined {
  const l = numericIdentityOf(env, left);
  const r = numericIdentityOf(env, right);
  if ((l === undefined) === (r === undefined)) return undefined;
  const named = l ?? r;
  if (named?.kind !== "named") return undefined;
  const unnamed = l === undefined ? left : right;
  if (unfoldTransparent(env, unnamed).kind === "named") return undefined;
  const body = identityBody(env, named.id);
  return body !== undefined && fits(env, unnamed, unfold(env, body))
    ? named
    : undefined;
}

function stringIdentityOf(env: TypeEnv, type: Type): Type | undefined {
  const unfolded = unfoldTransparent(env, type);
  if (unfolded.kind !== "named" || !env.identities.has(unfolded.id)) {
    return undefined;
  }
  if (isTrue(env.refined?.has(unfolded.id))) return undefined;
  const body = identityBody(env, unfolded.id);
  if (body === undefined) return undefined;
  const base = unfold(env, body);
  return base.kind === "primitive" && base.name === "string"
    ? unfolded
    : undefined;
}

function adoptedStringIdentity(
  env: TypeEnv,
  left: Type,
  right: Type,
): Type | undefined {
  const l = stringIdentityOf(env, left);
  const r = stringIdentityOf(env, right);
  if ((l === undefined) === (r === undefined)) return undefined;
  const named = l ?? r;
  if (named?.kind !== "named") return undefined;
  const unnamed = l === undefined ? left : right;
  if (unfoldTransparent(env, unnamed).kind === "named") return undefined;
  const body = identityBody(env, named.id);
  return body !== undefined && fits(env, unnamed, unfold(env, body))
    ? named
    : undefined;
}

/** The type of the binding of a `Defect` arm. */
const DEFECT_RECORD: Type = {
  kind: "record",
  fields: [{ name: "message", type: STRING, optional: false }],
};

export type BodyValidator = ValidatorCore & {
  readonly checkFunction: (
    declaration: FunctionDecl,
    path: string,
  ) => Report;
  readonly checkConstant: (
    declaration: ConstantDecl,
    path: string,
  ) => Report;
};

export function createBodyValidator(ctx: Ctx): BodyValidator {
  let scope = emptyMap<string, Type>();
  let declared = emptySet<string>();
  let erasedLocals = emptySet<string>();
  let checkedRaw = emptySet<Expr>();
  let refinements = createRefinementValidator(ctx);
  const env = ctx.world.env;

  function add(
    area: AreaCode,
    path: string,
    what: string,
    span: Span,
  ): Report {
    return ctx.report.add(area, path, what, span);
  }

  function declareLocal(
    p: Parameter,
    path: string,
    init: Expr | undefined,
    generated: boolean,
  ): Ctx {
    if (!p.id.startsWith("local:")) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.id`,
        `${p.id} is not a local identity`,
        p.span,
      );
    }
    if (declared.has(p.id)) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.id`,
        `the local ${p.id} is declared twice in this function`,
        p.span,
      );
    }
    declared = declared.add(p.id);
    scope = scope.set(p.id, p.type);
    if (!generated) refinements = refinements.addLocal(p, init);
    ctx = checkTypeIds(ctx, p.type, `${path}.type`, p.span).ctx;
    return ctx;
  }

  function release(ids: readonly string[]): Ctx {
    for (const id of ids) scope = deleteMapEntry(scope, id).map;
    refinements = refinements.release(ids);
    return ctx;
  }

  /**
   * Runs `run` with the locals that it declares in scope, and releases them
   * when `run` returns. A local cannot stay in scope after its region. A throw
   * ends the validator: the guard in `index.ts` makes a new one per declaration.
   */
  function withLocals<T>(
    run: (
      declare: (
        p: Parameter,
        path: string,
        init: Expr | undefined,
        generated: boolean,
      ) => Ctx,
    ) => T,
  ): T {
    const added: string[] = [];
    const result = run((p, path, init, generated) => {
      ctx = declareLocal(p, path, init, generated);
      added[added.length] = p.id;
      return ctx;
    });
    ctx = release(added);
    return result;
  }

  function checkParameterTypes(
    parameters: readonly Parameter[],
    recorded: readonly Type[],
    path: string,
    countMessage: string,
    span: Span,
  ): Ctx {
    if (recorded.length !== parameters.length) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.type.parameters`,
        countMessage,
        span,
      );
      return ctx;
    }
    for (const entry of parameters.entries()) {
      const p = entry[1];
      const j = entry[0];
      if (!same(env, p.type, recorded[j])) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.type.parameters[${j}]`,
          `expected ${show(p.type)}, recorded ${show(recorded[j])}`,
          p.span,
        );
      }
    }
    return ctx;
  }

  /** Checks ordinary compatibility or one independently verified refinement. */
  function accepts(
    expression: Expr,
    source: Type,
    target: Type,
    path: string,
  ): boolean {
    return acceptsMode(expression, source, target, path, false);
  }

  function hasNamedIdentity(type: Type): boolean {
    const unfolded = unfoldTransparent(env, type);
    return unfolded.kind === "named" && env.identities.has(unfolded.id);
  }

  function isIdentityErasedExpr(expression: Expr): boolean {
    if (expression.kind === "reference") {
      return erasedLocals.has(expression.target);
    }
    if (expression.kind === "binary") {
      const op = expression.operator;
      if (
        op !== "+" && op !== "-" && op !== "*" && op !== "/" && op !== "%"
      ) return false;
      if (hasNamedIdentity(expression.type)) return false;
      return hasNamedIdentity(expression.left.type) ||
        hasNamedIdentity(expression.right.type) ||
        isIdentityErasedExpr(expression.left) ||
        isIdentityErasedExpr(expression.right);
    }
    if (expression.kind === "block") {
      return isIdentityErasedExpr(expression.result);
    }
    if (expression.kind === "if") {
      return !hasNamedIdentity(expression.type) &&
        (isIdentityErasedExpr(expression.then) ||
          isIdentityErasedExpr(expression.else));
    }
    if (expression.kind === "match") {
      return !hasNamedIdentity(expression.type) &&
        expression.arms.some((arm) => isIdentityErasedExpr(arm.body));
    }
    if (expression.kind === "catch") {
      return !hasNamedIdentity(expression.type) &&
        (isIdentityErasedExpr(expression.body) ||
          expression.handlers.some((h) => isIdentityErasedExpr(h.body)) ||
          (expression.defect !== undefined &&
            isIdentityErasedExpr(expression.defect.body)));
    }
    if (expression.kind === "ensure") {
      return !hasNamedIdentity(expression.type) &&
        isIdentityErasedExpr(expression.body);
    }
    return false;
  }

  function acceptsMode(
    expression: Expr,
    source: Type,
    target: Type,
    path: string,
    checked: boolean,
  ): boolean {
    const erased = isIdentityErasedExpr(expression);
    if (erased ? fitsStrict(env, source, target) : fits(env, source, target)) {
      return true;
    }
    const raw = checked || checkedRaw.has(expression);
    if (
      raw && containsUnknown(env, source) &&
      fitsCheckedInput(env, source, target)
    ) return true;
    if (expression.execution === "effect") {
      refinements = refinements.clearDerivedFacts();
    }
    if (
      !erased &&
      refinements.adoption(expression, source, target, path) === "handled"
    ) return true;
    return raw && fitsCheckedInput(env, source, target);
  }

  /** Marks only direct aggregate values that execute inside a checked call. */
  function markCheckedRaw(expression: Expr, marked: Set<Expr>): Set<Expr> {
    marked = marked.add(expression);
    if (expression.kind === "some") {
      return markCheckedRaw(expression.value, marked);
    }
    if (expression.kind === "record" || expression.kind === "update") {
      for (const field of expression.fields) {
        marked = markCheckedRaw(field.value, marked);
      }
      return marked;
    }
    if (expression.kind === "array" || expression.kind === "tuple") {
      for (const element of expression.elements) {
        marked = markCheckedRaw(element, marked);
      }
      return marked;
    }
    if (expression.kind === "block") {
      return markCheckedRaw(expression.result, marked);
    }
    if (expression.kind === "if") {
      marked = markCheckedRaw(expression.then, marked);
      return markCheckedRaw(expression.else, marked);
    }
    if (expression.kind === "match") {
      for (const arm of expression.arms) {
        marked = markCheckedRaw(arm.body, marked);
      }
    }
    return marked;
  }

  /** The recorded execution mode must follow the body mode and the effect sets. */
  function checkExecution(
    recorded: { readonly execution: Execution; readonly effects: Effects },
    body: Active,
    path: string,
    span: Span,
  ): Ctx {
    const nonempty =
      recorded.effects.failures.length + recorded.effects.requirements.length >
        0;
    const expected = nonempty || body.execution === "effect"
      ? "effect"
      : "pure";
    if (recorded.execution !== expected) {
      ctx = flag(
        ctx,
        AREA.execution,
        `${path}.type.execution`,
        `expected ${expected}, recorded ${recorded.execution}`,
        span,
      );
    }
    return ctx;
  }

  function checkFunction(d: FunctionDecl, path: string): Report {
    const checkedFlags = d.type.checked;
    const checkedIds = d.parameters.filter((_, index) =>
      flagAt(checkedFlags, index)
    ).map((parameter) => parameter.id);
    const recordedChecks = d.entryValidation ?? [];
    if (
      recordedChecks.length !== checkedIds.length ||
      recordedChecks.some((id, index) => id !== checkedIds[index]) ||
      (checkedIds.length === 0 && d.entryValidation !== undefined)
    ) {
      ctx = flag(
        ctx,
        AREA.contracts,
        `${path}.entryValidation`,
        "entry validation must list exactly the checked parameters in declaration order",
        d.span,
      );
    }
    if (checkedIds.length > 0 && !ctx.world.exports.has(d.id)) {
      ctx = flag(
        ctx,
        AREA.contracts,
        `${path}.entryValidation`,
        "only an exported function can have checked entry parameters",
        d.span,
      );
    }
    for (const entry of d.parameters.entries()) {
      const parameter = entry[1];
      const index = entry[0];
      if (
        flagAt(checkedFlags, index) &&
        (!entrySchemaDerivable(env, parameter.type) ||
          foreignSealedOf(env, parameter.type) !== undefined)
      ) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.parameters[${index}].type`,
          "a checked entry parameter needs a schema-derivable closed data type",
          parameter.span,
        );
      }
    }
    const activeBody = withLocals((declare) => {
      for (const entry of d.parameters.entries()) {
        const p = entry[1];
        const j = entry[0];
        ctx = declare(p, `${path}.parameters[${j}]`, undefined, false);
      }
      ctx = checkParameterTypes(
        d.parameters,
        d.type.parameters,
        path,
        `the function type has ${d.type.parameters.length} parameters, the function declares ${d.parameters.length}`,
        d.span,
      );
      const checked = check(d.body, `${path}.body`);
      const active = checkedIds.length === 0 ? checked : {
        failures: sortedUnique([...checked.failures, SCHEMA_ERROR_ID]),
        requirements: checked.requirements,
        execution: "effect" as const,
        type: checked.type,
      };
      for (const key of ["result", "fails", "uses"] as const) {
        if (typeof d.written[key] !== "boolean") {
          ctx = flag(
            ctx,
            AREA.contracts,
            `${path}.written.${key}`,
            `written.${key} must be a boolean`,
            d.span,
          );
        }
      }
      if (typeof d.written.result === "boolean" && !d.written.result) {
        const expectedResult = widenType(env, checked.type);
        if (!same(env, d.type.result, expectedResult)) {
          ctx = flag(
            ctx,
            AREA.types,
            `${path}.type.result`,
            `an inferred result equals the widened body: expected ${
              show(expectedResult)
            }, recorded ${show(d.type.result)}`,
            d.span,
          );
        }
      } else if (
        !accepts(d.body, checked.type, d.type.result, `${path}.body`)
      ) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.body`,
          `the body type ${
            show(checked.type)
          } does not fit the declared result ${show(d.type.result)}`,
          d.body.span,
        );
      }
      return active;
    });
    // A written set bounds the body from above. An inferred set equals the body.
    ctx = checkContractSet(d, activeBody, path, "failures", "can fail with");
    ctx = checkContractSet(d, activeBody, path, "requirements", "requires");
    ctx = checkExecution(d.type, activeBody, path, d.span);
    refinements = refinements.audit(d.body, `${path}.body`);
    return ctx.report;
  }

  /** Checks one declared set of a function against the set of its body. `verb` names what the body does with the set. */
  function checkContractSet(
    d: FunctionDecl,
    body: Effects,
    path: string,
    key: "failures" | "requirements",
    verb: string,
  ): Ctx {
    const declared = d.type.effects[key];
    if (d.written[key === "failures" ? "fails" : "uses"]) {
      const extra = minus(body[key], declared);
      if (extra.length > 0) {
        ctx = flag(
          ctx,
          AREA.contracts,
          `${path}.body`,
          `the body ${verb} ${list(extra)}, which the declared ${key} ${
            list(declared)
          } do not list`,
          d.body.span,
        );
      }
    } else if (!sameSet(declared, body[key])) {
      ctx = flag(
        ctx,
        AREA.contracts,
        `${path}.type.effects.${key}`,
        `an inferred contract equals the body: expected ${
          list(body[key])
        }, recorded ${list(declared)}`,
        d.span,
      );
    }
    return ctx;
  }

  function checkConstant(d: ConstantDecl, path: string): Report {
    const out = check(d.value, `${path}.value`);
    if (!accepts(d.value, out.type, d.type, `${path}.value`)) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.value`,
        `the initializer type ${
          show(out.type)
        } does not fit the constant type ${show(d.type)}`,
        d.value.span,
      );
    }
    const v = d.value;
    if (!isQuiet(invocationOf(v))) {
      ctx = flag(
        ctx,
        AREA.initialization,
        `${path}.value`,
        `a module constant needs a pure initializer with empty sets; recorded ${v.execution}, failures ${
          list(v.effects.failures)
        }, requirements ${list(v.effects.requirements)}`,
        v.span,
      );
    }
    refinements = refinements.audit(d.value, `${path}.value`);
    return ctx.report;
  }

  function check(e: Expr, path: string): Out {
    return checkMode(e, path, false);
  }

  function checkMode(e: Expr, path: string, callee: boolean): Out {
    return finish(e, path, compute(e, path, callee));
  }

  function finish(e: Expr, path: string, comp: Comp): Out {
    const checkedType = checkTypeIds(ctx, e.type, `${path}.type`, e.span);
    ctx = checkedType.ctx;
    const typeOk = checkedType.valid;
    let type = e.type;
    if (comp.kind === "derived" && typeOk) {
      const good = comp.match === "exact"
        ? same(env, comp.type, e.type)
        : accepts(e, comp.type, e.type, path);
      if (!good) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.type`,
          comp.match === "exact"
            ? `expected ${show(comp.type)}, recorded ${show(e.type)}`
            : `the recomputed type ${
              show(comp.type)
            } does not fit the recorded type ${show(e.type)}`,
          e.span,
        );
        type = comp.type;
      }
    }
    const recorded: Active = {
      failures: sortedUnique(e.effects.failures),
      requirements: sortedUnique(e.effects.requirements),
      execution: e.execution,
    };
    if (comp.kind === "poisoned") return { ...recorded, type: type };
    const active = comp.active;
    for (const key of ["failures", "requirements"] as const) {
      if (!sameSet(recorded[key], active[key])) {
        ctx = flag(
          ctx,
          AREA.contracts,
          `${path}.effects.${key}`,
          `expected ${list(active[key])}, recorded ${list(recorded[key])}`,
          e.span,
        );
      }
    }
    if (recorded.execution !== active.execution) {
      ctx = flag(
        ctx,
        AREA.execution,
        `${path}.execution`,
        `expected ${active.execution}, recorded ${recorded.execution}`,
        e.span,
      );
    }
    return { ...active, type: type };
  }

  function poison(): Comp {
    return { kind: "poisoned" };
  }

  /** Reports a concurrency limit that is neither `unbounded` nor a positive safe integer. */
  function checkConcurrency(
    e: {
      readonly concurrency: number | "unbounded" | undefined;
      readonly span: Span;
    },
    path: string,
    name: string,
  ): Report {
    // A limit is `unbounded` or a positive safe integer. Undefined selects the default.
    const limit = e.concurrency;
    if (
      limit === undefined || limit === "unbounded" ||
      (Number.isSafeInteger(limit) && limit > 0)
    ) return ctx.report;
    return add(
      AREA.control,
      `${path}.concurrency`,
      `${name} concurrency must be a positive safe integer or unbounded`,
      e.span,
    );
  }

  function compute(e: Expr, path: string, callee: boolean): Comp {
    if (e.kind === "literal") {
      const type = e.value === null
        ? UNIT
        : { kind: "literal" as const, value: e.value };
      return fittedResult(type, QUIET);
    }
    if (e.kind === "reference") {
      return reference(e.target, e.span, path, callee);
    }
    if (e.kind === "record") return recordLike(e, path);
    if (e.kind === "array") return arrayLike(e, path);
    if (e.kind === "tuple") return tupleLike(e, path);
    if (e.kind === "get") return get(e, path);
    if (e.kind === "update") return update(e, path);
    if (e.kind === "nominal") return nominal(e, path);
    if (e.kind === "some") {
      const v = check(e.value, `${path}.value`);
      const unfolded = unfold(env, e.type);
      const target = unfolded.kind === "option" ? unfolded : undefined;
      if (
        target !== undefined &&
        !accepts(e.value, v.type, target.element, `${path}.value`)
      ) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.value`,
          `the Some value has type ${show(v.type)}, which does not fit ${
            show(target.element)
          }`,
          e.value.span,
        );
      }
      return fittedResult({
        kind: "option",
        element: target?.element ?? v.type,
      }, combine([v]));
    }
    if (e.kind === "none") {
      return fittedResult({ kind: "option", element: NEVER }, QUIET);
    }
    if (e.kind === "error") return errorConstruction(e, path);
    if (e.kind === "closure") return closure(e, path);
    if (e.kind === "call") return call(e, path);
    if (e.kind === "defer") return defer(validator, e, path);
    if (e.kind === "run") return run(validator, e, path);
    if (e.kind === "scoped") return scoped(validator, e, path);
    if (e.kind === "fork-scoped") return forkScoped(validator, e, path);
    if (e.kind === "with-resource") return withResource(validator, e, path);
    if (e.kind === "unfold") return unfoldStream(validator, e, path);
    if (e.kind === "map-effect" || e.kind === "map-stream") {
      return mapElements(validator, e, path);
    }
    if (e.kind === "sink-for-each") return sinkForEach(validator, e, path);
    if (e.kind === "take-sink") return takeSink(validator, e, path);
    if (e.kind === "transduce-stream") {
      return transduceStream(validator, e, path);
    }
    if (e.kind === "run-stream") return runStream(validator, e, path);
    if (e.kind === "buffer-stream") return bufferStream(validator, e, path);
    if (e.kind === "race") return race(validator, e, path);
    if (
      e.kind === "make-ref" || e.kind === "get-ref" || e.kind === "set-ref" ||
      e.kind === "update-ref"
    ) return refOperation(validator, e, path);
    if (e.kind === "layer") return layer(validator, e, path);
    if (e.kind === "merge-layers") return mergeLayers(validator, e, path);
    if (e.kind === "retry-schedule") return retrySchedule(validator, e, path);
    if (e.kind === "retry-with-schedule") {
      return retryWithSchedule(validator, e, path);
    }
    if (e.kind === "schema") return schema(validator, e, path);
    if (
      e.kind === "schema-make" || e.kind === "schema-decode" ||
      e.kind === "schema-encode"
    ) return schemaOperation(validator, e, path);
    if (e.kind === "perform") return perform(e, path);
    if (e.kind === "block") return block(e, path);
    if (e.kind === "if") return ifExpr(e, path);
    if (e.kind === "match") return matchExpr(e, path);
    if (e.kind === "fail") return fail(e, path);
    if (e.kind === "catch") return catchExpr(e, path);
    if (e.kind === "ensure") return ensure(validator, e, path);
    if (e.kind === "retry") return retry(validator, e, path);
    if (e.kind === "timeout") return timeout(validator, e, path);
    if (e.kind === "repeat") return repeat(validator, e, path);
    if (e.kind === "sleep") return sleep(validator, e, path);
    if (e.kind === "log") return log(validator, e, path);
    if (e.kind === "declassify") return declassify(e, path);
    if (e.kind === "parse") return parseExpr(e, path);
    if (e.kind === "random") return derivedResult(NUMBER, EFFECT_ONLY);
    if (e.kind === "random-int") return randomInt(validator, e, path);
    if (e.kind === "now") {
      return derivedResult({ kind: "named", id: INSTANT_ID }, EFFECT_ONLY);
    }
    if (e.kind === "race-all") return raceAll(validator, e, path);
    if (e.kind === "uninterruptible") {
      return uninterruptible(validator, e, path);
    }
    return binary(e, path);
  }

  function reference(
    target: string,
    span: Span,
    path: string,
    callee: boolean,
  ): Comp {
    const world = ctx.world;
    let type: Type | undefined;
    if (target.startsWith("local:")) type = scope.get(target);
    else if (target.startsWith("value:")) type = world.values.get(target);
    if (type === undefined) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.target`,
        `the target ${target} is not a parameter, a binding, or a declaration in scope`,
        span,
      );
      return poison();
    }
    if (world.builtins.has(target) && !callee) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.target`,
        `the builtin ${target} may appear only as the callee of a call`,
        span,
      );
    }
    return derivedResult(type, QUIET);
  }

  /** Checks field values against declared fields. Used by records, updates, and errors. */
  function checkFieldValues(
    e: {
      readonly fields: readonly {
        readonly name: string;
        readonly value: Expr;
      }[];
      readonly span: Span;
    },
    outs: readonly Out[],
    declared: readonly {
      readonly name: string;
      readonly type: Type;
      readonly optional: boolean;
    }[],
    path: string,
    requireAll: boolean,
    what: string,
  ): Ctx {
    let seen = emptySet<string>();
    for (const entry of e.fields.entries()) {
      const f = entry[1];
      const i = entry[0];
      const at = `${path}.fields[${i}]`;
      if (seen.has(f.name)) {
        ctx = flag(
          ctx,
          AREA.types,
          at,
          `the field ${f.name} appears twice`,
          e.span,
        );
        continue;
      }
      seen = seen.add(f.name);
      const field = declared.find((d) => d.name === f.name);
      if (field === undefined) {
        ctx = flag(
          ctx,
          AREA.types,
          at,
          `${what} has no field ${f.name}`,
          e.span,
        );
        continue;
      }
      if (
        !accepts(
          f.value,
          outs[i].type,
          field.type,
          `${at}.value`,
        )
      ) {
        ctx = flag(
          ctx,
          AREA.types,
          `${at}.value`,
          `the value of ${f.name} has type ${
            show(outs[i].type)
          }, which does not fit ${show(field.type)}`,
          f.value.span,
        );
      }
    }
    if (requireAll) {
      const missing = declared.filter((d) => !d.optional && !seen.has(d.name))
        .map((d) => d.name);
      if (missing.length > 0) {
        ctx = flag(
          ctx,
          AREA.types,
          path,
          `the construction is missing the required fields ${list(missing)}`,
          e.span,
        );
      }
    }
    return ctx;
  }

  /** A literal at a foreign sealed type is a construction by a module that cannot make one. */
  function requireSealedLiteralOwner(
    e: Extract<Expr, { kind: "record" | "array" | "tuple" }>,
    path: string,
  ): Ctx {
    const sealed = sealedRootOf(env, e.type);
    if (sealed !== undefined && !ownsSealed(env, sealed)) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.type`,
        `the module cannot construct the foreign sealed type ${sealed}`,
        e.span,
      );
    }
    return ctx;
  }

  function recordLike(
    e: Extract<Expr, { kind: "record" }>,
    path: string,
  ): Comp {
    ctx = requireSealedLiteralOwner(e, path);
    const outs = e.fields.map((f, i) =>
      check(f.value, `${path}.fields[${i}].value`)
    );
    const target = unfold(env, e.type);
    if (target.kind !== "record") {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.type`,
        `a record construction has a record type, recorded ${show(e.type)}`,
        e.span,
      );
    } else {
      ctx = checkFieldValues(
        e,
        outs,
        target.fields,
        path,
        true,
        `the record type ${show(e.type)}`,
      );
    }
    refinements = refinements.retain(e, e.type, path);
    return checkedResult(combine(outs));
  }

  /** Reports each element that does not fit the target type that `target` gives for its index. */
  function checkElements(
    e: { readonly elements: readonly Expr[] },
    outs: readonly Out[],
    target: (index: number) => Type,
    path: string,
  ): Ctx {
    for (const entry of outs.entries()) {
      const o = entry[1];
      const i = entry[0];
      if (
        !accepts(
          e.elements[i],
          o.type,
          target(i),
          `${path}.elements[${i}]`,
        )
      ) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.elements[${i}]`,
          `the element has type ${show(o.type)}, which does not fit ${
            show(target(i))
          }`,
          e.elements[i].span,
        );
      }
    }
    return ctx;
  }

  function arrayLike(
    e: Extract<Expr, { kind: "array" }>,
    path: string,
  ): Comp {
    ctx = requireSealedLiteralOwner(e, path);
    const outs = e.elements.map((x, i) => check(x, `${path}.elements[${i}]`));
    const target = unfold(env, e.type);
    if (target.kind !== "array") {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.type`,
        `an array construction has an array type, recorded ${show(e.type)}`,
        e.span,
      );
    } else {
      ctx = checkElements(e, outs, () => target.element, path);
    }
    refinements = refinements.retain(e, e.type, path);
    return checkedResult(combine(outs));
  }

  function tupleLike(
    e: Extract<Expr, { kind: "tuple" }>,
    path: string,
  ): Comp {
    ctx = requireSealedLiteralOwner(e, path);
    const outs = e.elements.map((x, i) => check(x, `${path}.elements[${i}]`));
    const target = unfold(env, e.type);
    if (target.kind !== "tuple" || target.elements.length !== outs.length) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.type`,
        `a tuple construction of ${outs.length} elements has a tuple type of equal length, recorded ${
          show(e.type)
        }`,
        e.span,
      );
    } else {
      ctx = checkElements(e, outs, (i) => target.elements[i], path);
    }
    refinements = refinements.retain(e, e.type, path);
    return checkedResult(combine(outs));
  }

  function get(e: Extract<Expr, { kind: "get" }>, path: string): Comp {
    const base = check(e.record, `${path}.record`);
    const types: Type[] = [];
    let optional = false;
    for (const member of members(env, base.type)) {
      const fields = fieldsOf(env, member);
      const field = fields?.find((f) => f.name === e.field);
      if (field === undefined) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.field`,
          fields === undefined
            ? `a value of type ${show(base.type)} has no fields`
            : `the type ${show(member)} has no field ${e.field}`,
          e.span,
        );
        return checkedResult(combine([base]));
      }
      if (field.optional) optional = true;
      types[types.length] = field.type;
    }
    const type = unionOf(env, types);
    return derivedResult(
      optional ? { kind: "option", element: type } : type,
      combine([base]),
    );
  }

  function update(e: Extract<Expr, { kind: "update" }>, path: string): Comp {
    const base = check(e.record, `${path}.record`);
    const outs = e.fields.map((f, i) =>
      check(f.value, `${path}.fields[${i}].value`)
    );
    const active = combine([base, ...outs]);
    const sealed = sealedRootOf(env, base.type);
    if (sealed !== undefined && !ownsSealed(env, sealed)) {
      ctx = flag(
        ctx,
        AREA.types,
        path,
        `a foreign module cannot retain the sealed type ${sealed} after an update`,
        e.span,
      );
    }
    const baseIdentity = unfoldTransparent(env, base.type);
    if (baseIdentity.kind === "named") {
      const lc = ctx.world.lifecyclesByState.get(baseIdentity.id);
      if (
        lc !== undefined &&
        !allowsLifecycleUpdate(lc, baseIdentity.id)
      ) {
        ctx = flag(
          ctx,
          AREA.types,
          path,
          `updating lifecycle state ${baseIdentity.id} in place requires a self-transition`,
          e.span,
        );
      }
    }
    const unfolded = unfold(env, base.type);
    const fields = unfolded.kind === "union" ||
        (unfolded.kind === "named" && env.errors.has(unfolded.id))
      ? undefined
      : fieldsOf(env, unfolded);
    if (fields === undefined) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.record`,
        `a record update needs a record, but the base has type ${
          show(base.type)
        }`,
        e.span,
      );
      return checkedResult(active);
    }
    ctx = checkFieldValues(
      e,
      outs,
      fields,
      path,
      false,
      `the record type ${show(base.type)}`,
    );
    refinements = refinements.retain(e, base.type, path);
    return derivedResult(base.type, active);
  }

  function nominal(e: Extract<Expr, { kind: "nominal" }>, path: string): Comp {
    const v = check(e.value, `${path}.value`);
    const decl = ctx.world.types.get(e.nominal);
    if (decl === undefined) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.nominal`,
        `the type ${e.nominal} is not a declared type`,
        e.span,
      );
      return checkedResult(combine([v]));
    }
    if (decl.definition.kind !== "nominal") {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.nominal`,
        `${e.nominal} is not a type with identity`,
        e.span,
      );
    } else if (
      isTrue(decl.definition.sealed) &&
      !ownsSealed(env, e.nominal)
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.nominal`,
        `the module cannot construct the foreign sealed type ${e.nominal}`,
        e.span,
      );
    } else if (
      !accepts(
        e.value,
        v.type,
        decl.definition.base,
        `${path}.value`,
      )
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.value`,
        `the value has type ${show(v.type)}, which does not fit the base ${
          show(decl.definition.base)
        }`,
        e.value.span,
      );
    }
    const lifecycle = ctx.world.lifecyclesByState.get(e.nominal);
    if (
      lifecycle !== undefined &&
      !hasLifecycleWitness(env, lifecycle, e.nominal, scope.values())
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.nominal`,
        `constructing lifecycle state ${e.nominal} requires a declared predecessor state in scope`,
        e.span,
      );
    }
    if (
      decl.predicate !== undefined &&
      !same(env, v.type, { kind: "named", id: e.nominal })
    ) {
      refinements = refinements.retain(
        e.value,
        { kind: "named", id: e.nominal },
        `${path}.value`,
      );
    }
    return derivedResult({ kind: "named", id: e.nominal }, combine([v]));
  }

  function declassify(
    e: Extract<Expr, { kind: "declassify" }>,
    path: string,
  ): Comp {
    const v = check(e.value, `${path}.value`);
    const secretId = secretRootOf(env, v.type);
    if (secretId === undefined) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.value`,
        `declassify expects a secret type, found ${show(v.type)}`,
        e.value.span,
      );
      return checkedResult(combine([v]));
    }
    if (!ownsSealed(env, secretId)) {
      ctx = flag(
        ctx,
        AREA.types,
        path,
        `the module cannot declassify the foreign sealed secret type ${secretId}`,
        e.span,
      );
    }
    const base = identityBody(env, secretId);
    return derivedResult(base ?? v.type, combine([v]));
  }

  function peelForParseIr(
    type: Type,
    seen: ReadonlySet<string>,
    depth: number,
  ): Type {
    if (depth > MAX_DEPTH) return type;
    const unfolded = unfoldTransparent(env, type);
    if (unfolded.kind === "named") {
      const decl = ctx.world.types.get(unfolded.id);
      if (
        decl === undefined || decl.definition.kind !== "nominal" ||
        isClosedUnitId(unfolded.id) || seen.has(unfolded.id) ||
        isTrue(decl.definition.secret) || isTrue(decl.definition.tagged) ||
        !ownsSealed(env, unfolded.id)
      ) {
        return unfolded;
      }
      const nextSeen = setFrom(seen).add(unfolded.id);
      return peelForParseIr(decl.definition.base, nextSeen, depth + 1);
    }
    if (unfolded.kind === "record") {
      return {
        kind: "record",
        fields: unfolded.fields.map((field) => ({
          ...field,
          type: peelForParseIr(field.type, seen, depth + 1),
        })),
      };
    }
    if (unfolded.kind === "array") {
      return {
        kind: "array",
        element: peelForParseIr(unfolded.element, seen, depth + 1),
      };
    }
    if (unfolded.kind === "tuple") {
      return {
        kind: "tuple",
        elements: unfolded.elements.map((element) =>
          peelForParseIr(element, seen, depth + 1)
        ),
      };
    }
    if (unfolded.kind === "option") {
      return {
        kind: "option",
        element: peelForParseIr(unfolded.element, seen, depth + 1),
      };
    }
    if (unfolded.kind === "union") {
      return {
        kind: "union",
        members: unfolded.members.map((member) =>
          peelForParseIr(member, seen, depth + 1)
        ),
      };
    }
    return unfolded;
  }

  function isClosedUnitIr(type: Type): boolean {
    return identityMembers(env, type).some((member) =>
      isDurationType(env, member) || isInstantType(env, member)
    );
  }

  function parseExpr(
    e: Extract<Expr, { kind: "parse" }>,
    path: string,
  ): Comp {
    const v = check(e.value, `${path}.value`);
    const decl = ctx.world.types.get(e.target);
    const namedTarget: Type = { kind: "named", id: e.target };
    if (
      decl === undefined || decl.definition.kind !== "nominal" ||
      isClosedUnitId(e.target) || !entrySchemaDerivable(env, namedTarget)
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.target`,
        `parse target ${e.target} must be a data-only nominal type`,
        e.span,
      );
      return checkedResult(combine([v]));
    }
    if (!ownsSealed(env, e.target)) {
      ctx = flag(
        ctx,
        AREA.types,
        path,
        `the module cannot parse into the foreign sealed type ${e.target}`,
        e.span,
      );
    }
    const lifecycle = ctx.world.lifecyclesByState.get(e.target);
    if (
      lifecycle !== undefined &&
      !hasLifecycleWitness(env, lifecycle, e.target, scope.values())
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.target`,
        `parsing into lifecycle state ${e.target} requires a declared predecessor state in scope`,
        e.span,
      );
    }
    const inputType = peelForParseIr(
      decl.definition.base,
      setFrom([e.target]),
      0,
    );
    if (
      !fits(env, v.type, inputType) ||
      (isClosedUnitIr(v.type) && !isClosedUnitIr(inputType))
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.value`,
        `parse value of type ${show(v.type)} does not fit ${show(inputType)}`,
        e.value.span,
      );
    }
    return derivedResult(
      { kind: "option", element: namedTarget },
      combine([v]),
    );
  }

  function errorConstruction(
    e: Extract<Expr, { kind: "error" }>,
    path: string,
  ): Comp {
    const outs = e.fields.map((f, i) =>
      check(f.value, `${path}.fields[${i}].value`)
    );
    const active = combine(outs);
    if (isReservedError(e.error)) {
      ctx = flag(
        ctx,
        AREA.types,
        path,
        "reserved target errors cannot be constructed as source errors",
        e.span,
      );
      return checkedResult(active);
    }
    const decl = ctx.world.errors.get(e.error);
    if (decl === undefined) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.error`,
        `the error ${e.error} is not declared`,
        e.span,
      );
      return checkedResult(active);
    }
    ctx = checkFieldValues(
      e,
      outs,
      decl.fields,
      path,
      true,
      `the error ${e.error}`,
    );
    return derivedResult({ kind: "named", id: e.error }, active);
  }

  function closure(e: Extract<Expr, { kind: "closure" }>, path: string): Comp {
    const fn = asFunction(env, e.type);
    const refinementScope = refinements.snapshot();
    const body = withLocals((declare) => {
      for (const entry of e.parameters.entries()) {
        const p = entry[1];
        const j = entry[0];
        ctx = declare(p, `${path}.parameters[${j}]`, undefined, false);
      }
      const checked = check(e.body, `${path}.body`);
      if (
        fn !== undefined &&
        !accepts(e.body, checked.type, fn.result, `${path}.body`)
      ) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.body`,
          `the body type ${
            show(checked.type)
          } does not fit the closure result ${show(fn.result)}`,
          e.body.span,
        );
      }
      return checked;
    });
    refinements = refinements.restore(refinementScope);
    if (fn === undefined) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.type`,
        `a closure has a function type, recorded ${show(e.type)}`,
        e.span,
      );
      return checkedResult(QUIET);
    }
    if (fn.checked?.some(Boolean)) {
      ctx = flag(
        ctx,
        AREA.contracts,
        `${path}.type.checked`,
        "a closure cannot claim checked entry validation",
        e.span,
      );
    }
    ctx = checkParameterTypes(
      e.parameters,
      fn.parameters,
      path,
      `the closure declares ${e.parameters.length} parameters, its type has ${fn.parameters.length}`,
      e.span,
    );
    for (const key of ["failures", "requirements"] as const) {
      if (!isSubset(body[key], fn.effects[key])) {
        ctx = flag(
          ctx,
          AREA.contracts,
          `${path}.type.effects.${key}`,
          `the body ${BODY_EFFECT_VERBS[key]} ${
            list(body[key])
          }, the closure type lists ${list(fn.effects[key])}`,
          e.span,
        );
      }
    }
    ctx = checkExecution(fn, body, path, e.span);
    // Construction evaluates no part of the body: closure construction is pure.
    return checkedResult(QUIET);
  }

  function checkArguments(
    args: readonly Expr[],
    outs: readonly Out[],
    fn: FunctionType,
    path: string,
    span: Span,
    builtin: BuiltinCallName | undefined,
  ): Ctx {
    const parameters = fn.parameters;
    const checked = fn.checked;
    if (outs.length !== parameters.length) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.arguments`,
        `the function takes ${parameters.length} arguments, the call has ${outs.length}`,
        span,
      );
      return ctx;
    }
    for (const entry of outs.entries()) {
      const o = entry[1];
      const i = entry[0];
      if (builtin === "other") {
        const callback = asFunction(env, o.type);
        if (
          callback !== undefined &&
          !isQuiet(invocationOf(callback))
        ) {
          ctx = flag(
            ctx,
            AREA.execution,
            `${path}.arguments[${i}]`,
            "a builtin callback is pure with empty failure and requirement sets",
            args[i].span,
          );
          continue;
        }
      }
      const compatible = acceptsMode(
        args[i],
        o.type,
        parameters[i],
        `${path}.arguments[${i}]`,
        flagAt(checked, i),
      ) || (builtin === "fold" && i === 2 &&
        foldCallbackFits(env, o.type, parameters[i]));
      if (!compatible) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.arguments[${i}]`,
          `the argument has type ${
            show(o.type)
          }, which does not fit the parameter ${show(parameters[i])}`,
          args[i].span,
        );
      }
    }
    return ctx;
  }

  function call(e: Extract<Expr, { kind: "call" }>, path: string): Comp {
    const callee = checkMode(e.callee, `${path}.callee`, true);
    const fn = asFunction(env, callee.type);
    const outs = e.arguments.map((argument, index) => {
      const previous = checkedRaw;
      if (flagAt(fn?.checked, index)) {
        checkedRaw = setFrom(previous);
        checkedRaw = markCheckedRaw(argument, checkedRaw);
      }
      const out = check(argument, `${path}.arguments[${index}]`);
      checkedRaw = previous;
      return out;
    });
    if (fn === undefined) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.callee`,
        `the callee has type ${show(callee.type)}, which is not a function`,
        e.callee.span,
      );
      return checkedResult(combine([callee, ...outs]));
    }
    const builtin = e.callee.kind === "reference"
      ? ctx.world.builtinInfo.get(e.callee.target)?.call
      : undefined;
    ctx = checkArguments(
      e.arguments,
      outs,
      fn,
      path,
      e.span,
      builtin,
    );
    if (
      isCallbackBuiltin(builtin) &&
      CALLBACK_SHAPES[builtin].counts.includes(outs.length)
    ) {
      const callback = asFunction(
        env,
        outs[CALLBACK_SHAPES[builtin].index].type,
      );
      const concurrent = builtin === "traverse" ||
        (builtin === "filterMap" && outs.length === 3);
      const effectful = concurrent ||
        (callback !== undefined && !isQuiet(invocationOf(callback)));
      if (
        fn.execution !== (effectful ? "effect" : "pure") ||
        callback === undefined ||
        !sameSet(fn.effects.failures, callback.effects.failures) ||
        !sameSet(fn.effects.requirements, callback.effects.requirements)
      ) {
        ctx = flag(
          ctx,
          AREA.contracts,
          path,
          `${builtin} must invoke the callback with its declared failures and requirements`,
          e.span,
        );
      }
      if (
        (builtin === "traverse" || builtin === "filterMap") &&
        outs.length === 3
      ) {
        ctx = checkConcurrencyLiteral(builtin, 2, e, path);
        if (
          isParallelConcurrencyOption(e.arguments[2]) &&
          e.arguments[1].kind === "closure" &&
          hasOuterRefWrite(e.arguments[1].body, emptySet<string>(), true)
        ) {
          ctx = flag(
            ctx,
            AREA.contracts,
            `${path}.arguments[1]`,
            `concurrent ${
              builtin === "traverse" ? "map" : builtin
            } cannot use setRef on an outer Ref`,
            e.span,
          );
        }
      }
    }
    if (UNITLESS_BUILTINS.includes(builtin)) {
      for (const entry of outs.entries()) {
        const out = entry[1];
        const i = entry[0];
        if (
          identityMembers(env, out.type).some((member) =>
            isDurationType(env, member) || isInstantType(env, member)
          )
        ) {
          ctx = flag(
            ctx,
            AREA.types,
            `${path}.arguments[${i}]`,
            `${builtin} does not take a closed unit argument of type ${
              show(out.type)
            }`,
            e.arguments[i].span,
          );
        }
      }
    }
    if (builtin === "all" && outs.length === 2) {
      ctx = checkConcurrencyLiteral(builtin, 1, e, path);
      if (isParallelConcurrencyOption(e.arguments[1])) {
        const container = e.arguments[0];
        let branches: readonly Expr[] = [];
        if (container.kind === "array" || container.kind === "tuple") {
          branches = container.elements;
        } else if (container.kind === "record") {
          branches = container.fields.map((field) => field.value);
        }
        const hasSet = branches.some((branch) =>
          branch.kind === "defer" && branch.job.kind === "closure" &&
          hasOuterRefWrite(branch.job.body, emptySet<string>(), true)
        );
        if (hasSet) {
          ctx = flag(
            ctx,
            AREA.contracts,
            `${path}.arguments[0]`,
            "concurrent all cannot use setRef on an outer Ref",
            e.span,
          );
        }
      }
    }
    if (
      builtin === "div" && outs.length === 2 && fits(env, outs[1].type, INT) &&
      !identityMembers(env, outs[1].type).some((member) =>
        isDurationType(env, member) || isInstantType(env, member)
      )
    ) {
      refinements = refinements.builtinPredicate(
        e.arguments[1],
        NON_ZERO_INT_ID,
        NON_ZERO_INT_PREDICATE,
        `${path}.arguments[1]`,
      );
    }
    if (
      (builtin === "round" || builtin === "floor" || builtin === "ceil" ||
        builtin === "trunc") &&
      outs.length === 1 && fits(env, outs[0].type, NUMBER) &&
      !identityMembers(env, outs[0].type).some((member) =>
        isDurationType(env, member) || isInstantType(env, member)
      ) &&
      e.proofs?.some((proof) => proof.target === SAFE_INT_ID)
    ) {
      refinements = refinements.builtinSafeRound(e, e.arguments[0], path);
    }
    if (
      builtin === "get" && outs.length === 2 &&
      unfold(env, outs[0].type).kind === "array" &&
      fits(env, outs[1].type, INT) &&
      !identityMembers(env, outs[1].type).some((member) =>
        isDurationType(env, member) || isInstantType(env, member)
      )
    ) {
      refinements = refinements.builtinIndexBounds(
        e,
        e.arguments[0],
        e.arguments[1],
        path,
      );
    }
    if (
      (builtin === "first" || builtin === "last" || builtin === "reduce1") &&
      outs.length >= 1 &&
      unfold(env, outs[0].type).kind === "array"
    ) {
      refinements = refinements.builtinPredicate(
        e.arguments[0],
        NON_EMPTY_JOBS_ID,
        NON_EMPTY_JOBS_PREDICATE,
        `${path}.arguments[0]`,
      );
    }
    return derivedResult(
      fn.result,
      combine([callee, ...outs, invocationOf(fn)]),
    );
  }

  /** Reports an options argument that is not a concurrency literal. */
  function checkConcurrencyLiteral(
    name: "traverse" | "filterMap" | "all",
    index: number,
    e: Extract<Expr, { kind: "call" }>,
    path: string,
  ): Ctx {
    const options = e.arguments[index];
    if (isConcurrencyOption(options)) return ctx;
    ctx = flag(
      ctx,
      AREA.control,
      `${path}.arguments[${index}]`,
      `${name} needs a positive safe integer or unbounded concurrency literal`,
      options?.span ?? e.span,
    );
    return ctx;
  }

  function perform(e: Extract<Expr, { kind: "perform" }>, path: string): Comp {
    const outs = e.arguments.map((a, i) => check(a, `${path}.arguments[${i}]`));
    const method = ctx.world.methods.get(e.capability);
    if (method === undefined) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.capability`,
        `the capability ${e.capability} is not a method of a service of this module or of an import`,
        e.span,
      );
      return poison();
    }
    const fn = method.type;
    ctx = checkArguments(
      e.arguments,
      outs,
      fn,
      path,
      e.span,
      undefined,
    );
    return derivedResult(
      fn.result,
      combine([
        ...outs,
        invocationOf(fn),
        effectOf([], [e.capability]),
      ]),
    );
  }

  function block(e: Extract<Expr, { kind: "block" }>, path: string): Comp {
    const refinementScope = refinements.snapshot();
    const parts: Out[] = [];
    const result = withLocals((declare) => {
      for (const entry of e.steps.entries()) {
        const step = entry[1];
        const i = entry[0];
        const at = `${path}.steps[${i}]`;
        const value = check(step.value, `${at}.value`);
        parts[parts.length] = value;
        if (step.kind === "bind") {
          if (
            !accepts(
              step.value,
              value.type,
              step.binding.type,
              `${at}.binding.type`,
            )
          ) {
            ctx = flag(
              ctx,
              AREA.types,
              `${at}.binding.type`,
              `the value has type ${
                show(value.type)
              }, which does not fit the binding type ${
                show(step.binding.type)
              }`,
              step.binding.span,
            );
          }
          if (step.generated !== undefined && !isTrue(step.generated)) {
            ctx = flag(
              ctx,
              AREA.types,
              `${at}.generated`,
              "a generated capture marker must be true",
              step.binding.span,
            );
          }
          ctx = declare(
            step.binding,
            `${at}.binding`,
            step.value,
            isTrue(step.generated),
          );
          if (
            !hasNamedIdentity(step.binding.type) &&
            isIdentityErasedExpr(step.value)
          ) {
            erasedLocals = erasedLocals.add(step.binding.id);
          }
        }
        if (
          value.execution === "effect" && step.value.kind !== "if" &&
          step.value.kind !== "match"
        ) {
          refinements = refinements.clearDerivedFacts();
        }
      }
      return check(e.result, `${path}.result`);
    });
    const type = accepts(
        e.result,
        result.type,
        e.type,
        `${path}.result`,
      )
      ? e.type
      : result.type;
    const combined = derivedResult(type, combine([...parts, result]));
    refinements = refinements.leaveScope(refinementScope);
    return combined;
  }

  function branchFits(
    branch: Out,
    recorded: Type,
    path: string,
    expression: Expr,
    area: typeof AREA.types | typeof AREA.recovery,
  ): Ctx {
    if (!accepts(expression, branch.type, recorded, path)) {
      ctx = flag(
        ctx,
        area,
        path,
        `the branch has type ${
          show(branch.type)
        }, which does not fit the recorded type ${show(recorded)}`,
        expression.span,
      );
    }
    return ctx;
  }

  function ifExpr(e: Extract<Expr, { kind: "if" }>, path: string): Comp {
    const cond = check(e.condition, `${path}.condition`);
    if (!isBooleanLike(env, cond.type)) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.condition`,
        `a condition must be boolean, but it has type ${show(cond.type)}`,
        e.condition.span,
      );
    }
    if (cond.execution === "effect") {
      refinements = refinements.clearDerivedFacts();
    }
    const thenFact = refinements.thenCondition(e.condition);
    const condition = refinements.condition(e.condition);
    const base = refinements.snapshot();
    const successful: ReturnType<RefinementValidator["snapshot"]>[] = [];
    const outs: Out[] = [];
    for (const entry of [e.then, e.else].entries()) {
      const index = entry[0];
      const expression = entry[1];
      refinements = refinements.restore(base);
      refinements = refinements.addBranch(
        index === 0 ? thenFact : negateRefinement(condition),
      );
      const at = `${path}.${index === 0 ? "then" : "else"}`;
      const out = check(expression, at);
      ctx = branchFits(out, e.type, at, expression, AREA.types);
      outs[outs.length] = out;
      if (!isNever(unfold(env, out.type))) {
        successful[successful.length] = refinements.snapshot();
      }
    }
    refinements = refinements.restore(base);
    refinements = refinements.join(successful);
    return checkedResult(combine([cond, ...outs]));
  }

  function matchExpr(e: Extract<Expr, { kind: "match" }>, path: string): Comp {
    const subject = check(e.subject, `${path}.subject`);
    if (subject.execution === "effect") {
      refinements = refinements.clearDerivedFacts();
    }
    const domain = matchDomain(env, subject.type);
    let tracker = createMatchArmTracker();
    const parts: Out[] = [subject];
    const successful: ReturnType<RefinementValidator["snapshot"]>[] = [];
    const excluded: ReturnType<RefinementValidator["condition"]>[] = [];
    for (const entry of e.arms.entries()) {
      const arm = entry[1];
      const i = entry[0];
      const at = `${path}.arms[${i}]`;
      const branch = refinements.snapshot();
      for (const fact of excluded) {
        refinements = refinements.addBranch(fact);
      }
      const matchedPattern = pattern(
        arm.pattern,
        subject.type,
        domain,
        tracker,
        `${at}.pattern`,
      );
      tracker = matchedPattern.tracker;
      if (arm.pattern.kind === "literal" || arm.pattern.kind === "duration") {
        const matched = refinements.literalMatch(
          e.subject,
          arm.pattern.kind === "literal"
            ? arm.pattern.value
            : arm.pattern.millis,
        );
        refinements = refinements.addBranch(matched);
        excluded[excluded.length] = negateRefinement(matched);
      }
      const body = check(arm.body, `${at}.body`);
      ctx = branchFits(body, e.type, `${at}.body`, arm.body, AREA.types);
      ctx = release(matchedPattern.added);
      if (!isNever(unfold(env, body.type))) {
        successful[successful.length] = refinements.snapshot();
      }
      refinements = refinements.restore(branch);
      parts[parts.length] = body;
    }
    if (
      !tracker.hadFault() &&
      (domain.kind === "unsupported" || domain.kind === "mixed")
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.subject`,
        `a match cannot take a value of type ${show(subject.type)}`,
        e.subject.span,
      );
    }
    if (e.arms.length === 0) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.arms`,
        "a match must have at least one arm",
        e.span,
      );
    } else if (!tracker.hadFault() && !tracker.wildcardSeen()) {
      const missing = matchMissing(
        domain,
        tracker.covered(),
        tracker.tagField(),
      );
      if (missing !== undefined && missing.length > 0) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.arms`,
          `the match is not exhaustive; it needs ${missing.join(", ")}`,
          e.span,
        );
      }
    }
    refinements = refinements.join(successful);
    return checkedResult(combine(parts));
  }

  function pattern(
    p: Pattern,
    subject: Type,
    domain: MatchDomain,
    initialTracker: MatchArmTracker,
    path: string,
  ): { readonly added: string[]; readonly tracker: MatchArmTracker } {
    const added: string[] = [];
    let tracker = initialTracker;
    function bind(binding: Parameter, expected: Type | undefined): Ctx {
      ctx = declareLocal(binding, `${path}.binding`, undefined, false);
      added[added.length] = binding.id;
      if (expected !== undefined && !same(env, binding.type, expected)) {
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.binding.type`,
          `expected ${show(expected)}, recorded ${show(binding.type)}`,
          binding.span,
        );
      }
      return ctx;
    }
    function foreign(what: string): Ctx {
      tracker = tracker.markFault();
      ctx = flag(
        ctx,
        AREA.types,
        path,
        `${what} does not belong to the subject of type ${show(subject)}`,
        p.span,
      );
      return ctx;
    }
    function reach(key: string | undefined): {
      readonly reachable: boolean;
      readonly next: MatchArmTracker;
    } {
      if (tracker.wildcardSeen()) {
        ctx = flag(
          ctx,
          AREA.types,
          path,
          "this arm is unreachable, because an earlier wildcard arm matches every value",
          p.span,
        );
        return { reachable: false, next: tracker.markFault() };
      }
      if (key !== undefined) {
        if (tracker.covered().has(key)) {
          ctx = flag(
            ctx,
            AREA.types,
            path,
            "this arm is unreachable, because an earlier arm matches the same value",
            p.span,
          );
          return { reachable: false, next: tracker.markFault() };
        }
        return { reachable: true, next: tracker.cover(key) };
      }
      return { reachable: true, next: tracker };
    }
    if (p.kind === "wildcard") {
      const reached = reach(undefined);
      tracker = reached.next;
      if (reached.reachable) {
        const needed = matchMissing(
          domain,
          tracker.covered(),
          tracker.tagField(),
        );
        if (needed !== undefined && needed.length === 0) {
          tracker = tracker.markFault();
          ctx = flag(
            ctx,
            AREA.types,
            path,
            "this arm is unreachable, because earlier arms already cover every value",
            p.span,
          );
        }
      }
      tracker = tracker.markWildcard();
      return { added: added, tracker: tracker };
    }
    if (p.kind === "literal") {
      let fitting = false;
      if (domain.kind === "cycle") {
        fitting = tagMayEqual(env, subject, p.value);
      } else if (domain.kind === "literals") {
        fitting = domain.values.includes(p.value);
      } else if (domain.kind === "open" && domain.closedUnit === undefined) {
        fitting = literalFitsOpen(p.value, domain.primitive);
      }
      if (!fitting) {
        ctx = foreign(`the literal ${JSON.stringify(p.value)}`);
      } else {
        tracker = reach(`L:${JSON.stringify(p.value)}`).next;
      }
      return { added: added, tracker: tracker };
    }
    if (p.kind === "duration") {
      if (!Number.isSafeInteger(p.millis)) {
        tracker = tracker.markFault();
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.millis`,
          `a duration pattern needs a safe integer of milliseconds, found ${p.millis}`,
          p.span,
        );
      }
      if (domain.kind !== "open" || domain.closedUnit !== "duration") {
        ctx = foreign(`the duration ${p.millis}ms`);
      } else {
        tracker = reach(`D:${p.millis}`).next;
      }
      return { added: added, tracker: tracker };
    }
    if (p.kind === "none") {
      if (domain.kind !== "option") {
        ctx = foreign("None");
      } else {
        tracker = reach("none").next;
      }
      return { added: added, tracker: tracker };
    }
    if (p.kind === "some") {
      if (domain.kind !== "option") {
        ctx = foreign("Some");
        ctx = bind(p.binding, undefined);
      } else {
        tracker = reach("some").next;
        ctx = bind(p.binding, domain.element);
      }
      return { added: added, tracker: tracker };
    }
    if (p.kind === "error" || p.kind === "nominal") {
      // A name pattern needs a subject of data and error types only, and the name must be one of them.
      const id = p.kind === "error" ? p.error : p.nominal;
      const ok = domain.kind === "nominal" && domain.ids.includes(id) &&
        (p.kind === "error" ? env.errors.has(id) : env.taggedRecords.has(id));
      if (!ok) {
        ctx = foreign(
          `the ${p.kind === "error" ? "error" : "tagged record"} ${id}`,
        );
      } else {
        tracker = reach(`N:${id}`).next;
      }
      ctx = bind(p.binding, ok ? { kind: "named", id: id } : undefined);
      return { added: added, tracker: tracker };
    }
    if (typeof p.value !== "string") {
      tracker = tracker.markFault();
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.value`,
        "a tag pattern value must be a string",
        p.span,
      );
    }
    const taggedMembers = domain.kind === "tagged" ? domain.members : undefined;
    let sameField = true;
    if (taggedMembers !== undefined) {
      const earlier = tracker.tagField();
      if (earlier !== undefined && earlier !== p.field) {
        sameField = false;
        tracker = tracker.markFault();
        ctx = flag(
          ctx,
          AREA.types,
          `${path}.field`,
          `an earlier arm matches on the field ${earlier}; every arm must use the same discriminator field`,
          p.span,
        );
      } else {
        tracker = tracker.markTagField(p.field);
      }
    }
    const narrowed = taggedMembers === undefined ? [] : taggedMembers
      .filter((m) => {
        const field = m.record.fields.find((f) => f.name === p.field);
        return field !== undefined && tagMayEqual(env, field.type, p.value);
      })
      .map((m) => m.record);
    if (taggedMembers === undefined || narrowed.length === 0) {
      ctx = foreign(`the tag ${p.field}: ${JSON.stringify(p.value)}`);
    } else if (typeof p.value === "string" && sameField) {
      tracker = reach(`T:${p.field}:${JSON.stringify(p.value)}`).next;
    }
    if (p.binding !== null) {
      ctx = bind(
        p.binding,
        narrowed.length > 0 ? unionOf(env, narrowed) : undefined,
      );
    }
    return { added: added, tracker: tracker };
  }

  function fail(e: Extract<Expr, { kind: "fail" }>, path: string): Comp {
    const err = check(e.error, `${path}.error`);
    const unfolded = unfold(env, err.type);
    const declaration = unfolded.kind === "named"
      ? ctx.world.errors.get(unfolded.id)
      : undefined;
    let failures: ErrorId[] = [];
    if (declaration !== undefined) {
      failures = [declaration.id];
    } else {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.error`,
        `fail needs a value of a named error type, but the value has type ${
          show(err.type)
        }`,
        e.error.span,
      );
    }
    return derivedResult(
      NEVER,
      combine([
        err,
        effectOf(failures, []),
      ]),
    );
  }

  function isolateRefinements<T>(run: () => T): T {
    const base = refinements.snapshot();
    const result = run();
    refinements = refinements.restore(base);
    return result;
  }

  function catchExpr(e: Extract<Expr, { kind: "catch" }>, path: string): Comp {
    const base = refinements.snapshot();
    const body = check(e.body, `${path}.body`);
    ctx = branchFits(body, e.type, `${path}.body`, e.body, AREA.recovery);
    refinements = refinements.restore(base);
    let handled = emptySet<string>();
    let seen = emptySet<string>();
    const outs: Out[] = [];
    for (const entry of e.handlers.entries()) {
      const h = entry[1];
      const i = entry[0];
      const at = `${path}.handlers[${i}]`;
      if (!ctx.world.errors.has(h.error)) {
        ctx = flag(
          ctx,
          AREA.identity,
          `${at}.error`,
          `the handled error ${h.error} is not declared`,
          h.span,
        );
      }
      if (seen.has(h.error)) {
        ctx = flag(
          ctx,
          AREA.recovery,
          `${at}.error`,
          `the error ${h.error} has two handlers`,
          h.span,
        );
      } else if (!body.failures.includes(h.error)) {
        ctx = flag(
          ctx,
          AREA.recovery,
          `${at}.error`,
          `the protected block cannot fail with ${h.error}; its failures are ${
            list(body.failures)
          }`,
          h.span,
        );
      } else {
        handled = handled.add(h.error);
      }
      seen = seen.add(h.error);
      refinements = refinements.restore(base);
      const out = withLocals((declare) => {
        ctx = declare(h.binding, `${at}.binding`, undefined, false);
        if (
          ctx.world.errors.has(h.error) &&
          !same(env, h.binding.type, { kind: "named", id: h.error })
        ) {
          ctx = flag(
            ctx,
            AREA.types,
            `${at}.binding.type`,
            `expected ${h.error}, recorded ${show(h.binding.type)}`,
            h.binding.span,
          );
        }
        const result = check(h.body, `${at}.body`);
        ctx = branchFits(result, e.type, `${at}.body`, h.body, AREA.recovery);
        return result;
      });
      refinements = refinements.restore(base);
      outs[outs.length] = out;
    }
    const d = e.defect;
    if (d !== undefined) {
      const at = `${path}.defect`;
      refinements = refinements.restore(base);
      const out = withLocals((declare) => {
        ctx = declare(d.binding, `${at}.binding`, undefined, false);
        if (!same(env, d.binding.type, DEFECT_RECORD)) {
          ctx = flag(
            ctx,
            AREA.types,
            `${at}.binding.type`,
            `expected { message: string }, recorded ${show(d.binding.type)}`,
            d.binding.span,
          );
        }
        const result = check(d.body, `${at}.body`);
        ctx = branchFits(result, e.type, `${at}.body`, d.body, AREA.recovery);
        return result;
      });
      refinements = refinements.restore(base);
      outs[outs.length] = out;
    }
    const remaining: Active = {
      failures: minus(body.failures, [...handled]),
      requirements: body.requirements,
      execution: body.execution,
    };
    return checkedResult(combine([remaining, ...outs, EFFECT_ONLY]));
  }

  /**
   * The function type of a retry job. A job with parameters is
   * reported, but its sets still count. A job that is no function is
   * reported, and the caller keeps the recorded annotation of the node.
   */
  function jobFunction(
    job: Out,
    path: string,
    span: Span,
    what: string,
  ): ReturnType<typeof asFunction> {
    const fn = asFunction(env, job.type);
    if (fn === undefined) {
      ctx = flag(
        ctx,
        AREA.control,
        path,
        `${what} needs a function that takes no arguments, but the job has type ${
          show(job.type)
        }`,
        span,
      );
    } else if (fn.parameters.length > 0) {
      ctx = flag(
        ctx,
        AREA.control,
        path,
        `${what} needs a function that takes no arguments, but the job takes ${fn.parameters.length}`,
        span,
      );
    }
    return fn;
  }

  function binary(e: Extract<Expr, { kind: "binary" }>, path: string): Comp {
    const left = check(e.left, `${path}.left`);
    const branch = refinements.snapshot();
    if (e.operator === "&&") {
      refinements = refinements.addBranch(refinements.thenCondition(e.left));
    } else if (e.operator === "||") {
      refinements = refinements.addBranch(
        negateRefinement(refinements.condition(e.left)),
      );
    }
    const right = check(e.right, `${path}.right`);
    refinements = refinements.restore(branch);
    const active = combine([left, right]);
    function mismatch(): Comp {
      ctx = flag(
        ctx,
        AREA.types,
        path,
        `the operator ${e.operator} does not accept operands of type ${
          show(left.type)
        } and ${show(right.type)}`,
        e.span,
      );
      return checkedResult(active);
    }
    const l = comparisonClass(env, left.type);
    const r = comparisonClass(env, right.type);
    if (
      (e.operator === "+" || e.operator === "-" || e.operator === "*" ||
        e.operator === "/" || e.operator === "%") &&
      (foreignSealedOf(env, left.type) !== undefined ||
        foreignSealedOf(env, right.type) !== undefined)
    ) {
      ctx = flag(
        ctx,
        AREA.types,
        path,
        "arithmetic cannot use a foreign sealed type",
        e.span,
      );
    }
    // Two values of one numeric identity add and subtract (D32).
    const leftIdentity = numericIdentityOf(env, left.type);
    const shared =
      leftIdentity !== undefined && same(env, leftIdentity, right.type)
        ? leftIdentity
        : undefined;
    if (e.operator === "&&" || e.operator === "||") {
      return isBooleanLike(env, left.type) && isBooleanLike(env, right.type)
        ? derivedResult(BOOLEAN, active)
        : mismatch();
    }
    if (
      e.operator === "<" || e.operator === "<=" || e.operator === ">" ||
      e.operator === ">="
    ) {
      // `isNumeric` widens an identity to its base, so the classes decide. A
      // closed unit type compares only with its own type.
      const comparable = !closedUnitsDiffer(env, l, r) && l !== undefined &&
        r !== undefined && compatibleClasses(env, l, r) &&
        isNumericClass(env, l) && isNumericClass(env, r);
      return comparable ? derivedResult(BOOLEAN, active) : mismatch();
    }
    if (e.operator === "===" || e.operator === "!==") {
      if (containsSecret(env, left.type) || containsSecret(env, right.type)) {
        return mismatch();
      }
      if (l !== undefined && r !== undefined) {
        const comparable = compatibleClasses(env, l, r) &&
          !closedUnitsDiffer(env, l, r);
        return comparable ? derivedResult(BOOLEAN, active) : mismatch();
      }
      const structural = dataOnly(env, left.type, "schema") &&
        dataOnly(env, right.type, "schema") &&
        (fitsEquality(env, left.type, right.type) ||
          fitsEquality(env, right.type, left.type));
      return structural ? derivedResult(BOOLEAN, active) : mismatch();
    }
    function finishArithmetic(resultType: Type): Comp {
      if (
        (e.operator === "+" || e.operator === "-" || e.operator === "*") &&
        fits(env, resultType, INT) &&
        e.proofs?.some((proof) => proof.target === SAFE_INT_ID)
      ) {
        refinements = refinements.builtinSafeInt(
          e,
          e.left,
          e.operator,
          e.right,
          path,
        );
      }
      return derivedResult(resultType, active);
    }
    const instant = instantArithmetic(e.operator, left.type, right.type);
    if (instant === "mismatch") return mismatch();
    if (instant !== undefined) return finishArithmetic(instant);
    const duration = durationArithmetic(e.operator, left.type, right.type);
    if (duration === "mismatch") return mismatch();
    if (duration !== undefined) {
      if (e.operator === "/") {
        if (isDurationType(env, duration)) {
          refinements = refinements.builtinPredicate(
            e.right,
            NON_ZERO_INT_ID,
            NON_ZERO_INT_PREDICATE,
            `${path}.right`,
          );
        } else {
          refinements = refinements.builtinPredicate(
            e.right,
            NON_ZERO_NUMBER_ID,
            NON_ZERO_NUMBER_PREDICATE,
            `${path}.right`,
          );
        }
      }
      return finishArithmetic(duration);
    }
    if (l === undefined || r === undefined || !compatibleClasses(env, l, r)) {
      return mismatch();
    }
    if (shared !== undefined && (e.operator === "+" || e.operator === "-")) {
      refinements = refinements.retain(e, shared, path);
      return finishArithmetic(shared);
    }
    // One named operand and one unnamed operand that fits its body keep the name.
    const adopted = e.operator !== "/"
      ? adoptedNumericIdentity(env, left.type, right.type)
      : undefined;
    if (adopted !== undefined) {
      if (e.operator === "%" && fits(env, adopted, INT)) {
        refinements = refinements.builtinPredicate(
          e.right,
          NON_ZERO_INT_ID,
          NON_ZERO_INT_PREDICATE,
          `${path}.right`,
        );
      }
      refinements = refinements.retain(e, adopted, path);
      return finishArithmetic(adopted);
    }
    if (isNumericClass(env, l)) {
      const integral = e.operator !== "/" && fits(env, left.type, INT) &&
        fits(env, right.type, INT);
      if (e.operator === "%" && integral) {
        refinements = refinements.builtinPredicate(
          e.right,
          NON_ZERO_INT_ID,
          NON_ZERO_INT_PREDICATE,
          `${path}.right`,
        );
      }
      if (e.operator === "/") {
        refinements = refinements.builtinPredicate(
          e.right,
          NON_ZERO_NUMBER_ID,
          NON_ZERO_NUMBER_PREDICATE,
          `${path}.right`,
        );
      }
      return finishArithmetic(integral ? INT : NUMBER);
    }
    if (e.operator === "+" && isStringClass(env, l) && isStringClass(env, r)) {
      const sl = stringIdentityOf(env, left.type);
      const sr = stringIdentityOf(env, right.type);
      if (sl !== undefined && sr !== undefined && same(env, sl, sr)) {
        return derivedResult(sl, active);
      }
      const adoptedStr = adoptedStringIdentity(env, left.type, right.type);
      if (adoptedStr !== undefined) {
        return derivedResult(adoptedStr, active);
      }
      return derivedResult(STRING, active);
    }
    return mismatch();
  }

  /**
   * The arithmetic of `Instant`: undefined when no operand is an `Instant`, and
   * "mismatch" for every mix that the table does not list.
   */
  function instantArithmetic(
    operator: "+" | "-" | "*" | "/" | "%",
    left: Type,
    right: Type,
  ): Type | "mismatch" | undefined {
    const l = isInstantType(env, left);
    const r = isInstantType(env, right);
    if (!l && !r) return undefined;
    if (l && r) {
      return operator === "-" ? { kind: "named", id: DURATION_ID } : "mismatch";
    }
    const duration = isDurationType(env, l ? right : left);
    if (operator === "+" && duration) return { kind: "named", id: INSTANT_ID };
    if (operator === "-" && l && duration) {
      return { kind: "named", id: INSTANT_ID };
    }
    return "mismatch";
  }

  /**
   * The arithmetic of `Duration`: undefined when the general rules decide, and
   * "mismatch" when a bare number meets a `Duration` in `+` or `-`, and for `%`
   * with a `Duration` operand.
   */
  function durationArithmetic(
    operator: "+" | "-" | "*" | "/" | "%",
    left: Type,
    right: Type,
  ): Type | "mismatch" | undefined {
    const l = isDurationType(env, left);
    const r = isDurationType(env, right);
    if (!l && !r) return undefined;
    const duration: Type = { kind: "named", id: DURATION_ID };
    if (operator === "%") return "mismatch";
    if (l && r) {
      if (operator === "/") return NUMBER;
      return operator === "*" ? undefined : duration;
    }
    const integral = fits(env, l ? right : left, INT);
    if (operator === "+" || operator === "-") {
      return integral || fits(env, l ? right : left, NUMBER)
        ? "mismatch"
        : undefined;
    }
    if (operator === "*") return integral ? duration : undefined;
    return l && integral ? duration : undefined;
  }

  function proveBuiltinPredicate(
    expression: Expr,
    target: TypeId,
    predicate: Predicate,
    path: string,
  ): Report {
    refinements = refinements.builtinPredicate(
      expression,
      target,
      predicate,
      path,
    );
    return ctx.report;
  }

  function proveBuiltinComparison(
    expression: Expr,
    left: Expr,
    operator: "<" | "<=" | "===" | "!==" | ">=" | ">",
    right: Expr,
    target: TypeId,
    path: string,
  ): Report {
    refinements = refinements.builtinComparison(
      expression,
      left,
      operator,
      right,
      target,
      path,
    );
    return ctx.report;
  }

  function proveRetryScheduleDelay(
    step: Expr,
    fnResult: Type,
    path: string,
  ): Report {
    refinements = refinements.retryScheduleDelay(step, fnResult, path);
    return ctx.report;
  }

  const validator: BodyValidator = {
    ctx: ctx,
    env: env,
    activeLocals: () => scope.values(),
    add: add,
    accepts: accepts,
    proveBuiltinPredicate: proveBuiltinPredicate,
    proveBuiltinComparison: proveBuiltinComparison,
    proveRetryScheduleDelay: proveRetryScheduleDelay,
    check: check,
    isolateRefinements: isolateRefinements,
    poison: poison,
    checkConcurrency: checkConcurrency,
    jobFunction: jobFunction,
    checkFunction: checkFunction,
    checkConstant: checkConstant,
  };
  return validator;
}

/** `fold` lifts a callback return value to the accumulator type, as `updateRef` does. */
function foldCallbackFits(
  env: TypeEnv,
  sourceType: Type,
  targetType: Type,
): boolean {
  const source = asFunction(env, sourceType);
  const target = asFunction(env, targetType);
  if (source === undefined || target === undefined) return false;
  return fits(env, sourceType, { ...target, result: source.result }) &&
    fits(env, source.result, target.result);
}
