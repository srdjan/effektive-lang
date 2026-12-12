// Type compatibility for the validator. The rules come from the spec ("Data
// and types", "Execution order and mode", "Retry and layers") and from the
// lift rule in docs/language-rules.md. This file does not use the checker.
//
//   - A transparent alias unfolds structurally. An alias with identity and an
//     error are nominal. Two different identities never mix. An
//     identity widens to its body, and an unnamed value fits an identity whose
//     body it fits. A sealed identity keeps both steps in its own module. A
//     comparison with `null` needs no sealed authority (`fitsNullComparison`).
//   - int fits number. A literal fits its primitive. never fits every type.
//   - A union fits a target when each member fits. A source fits a union
//     target when it fits one member.
//   - Records need equal field names and equal optional flags. Phase A has no
//     width subtyping. Field order does not matter.
//   - Arrays, options, and tuples are covariant.
//   - A function has contravariant parameters, a covariant result, and effect
//     sets that are subsets of the target sets. The execution modes must be
//     equal, except for the lift: a pure function fits an effect function type
//     only at the top of a value position.
//   - unknown is not a top type.

import type { ValidationFlag, ValidationText } from "./report.ts";
import { flagAt, isTrue } from "./guards.ts";
import { emptyMap, emptySet, indices, setFrom } from "../runtime.ts";
import {
  DURATION_ID,
  type Execution,
  type Field,
  type FunctionType,
  INSTANT_ID,
  isClosedUnitId,
  type Type,
} from "../ir.ts";
import { isReservedError } from "./prelude.ts";
import { effectsFit, isSubset, sameSet } from "./sets.ts";
import { MAX_DEPTH, typeChildren } from "./type_children.ts";
import type { Predicate, Term } from "../predicates.ts";

export type TypeEnv = {
  readonly module: string;
  /** Alias identity to the aliased type. */
  readonly aliases: ReadonlyMap<string, Type>;
  /** Identities of the aliases that have identity by name. */
  readonly identities: ReadonlySet<string>;
  /** Tagged record identity to its base record type. */
  readonly taggedRecords: ReadonlyMap<
    string,
    Extract<Type, { readonly kind: "record" }>
  >;
  /** Error identity to its fields. */
  readonly errors: ReadonlyMap<string, readonly Field[]>;
  /** Identities of sealed types. */
  readonly sealed: ReadonlySet<string>;
  /** Identities of secret types. */
  readonly secret: ReadonlySet<string>;
  /** Identities whose values must satisfy a declared predicate. */
  readonly refined?: ReadonlySet<string>;
  readonly predicates?: ReadonlyMap<string, Predicate>;
};

export const INT: Type = { kind: "primitive", name: "int" };
export const NUMBER: Type = { kind: "primitive", name: "number" };
export const STRING: Type = { kind: "primitive", name: "string" };
export const BOOLEAN: Type = { kind: "primitive", name: "boolean" };
export const UNIT: Type = { kind: "primitive", name: "unit" };
export const NEVER: Type = { kind: "primitive", name: "never" };

export type TypeDepth = number;

export function isNever(type: Type): ValidationFlag {
  return type.kind === "primitive" && type.name === "never";
}

/** True when a nominal type is open or belongs to the module under validation. */
export function ownsSealed(env: TypeEnv, id: ValidationText): ValidationFlag {
  return !env.sealed.has(id) || id.startsWith(`type:${env.module}#`);
}

/** The body of an alias with identity. */
export function identityBody(
  env: TypeEnv,
  id: ValidationText,
): Type | undefined {
  return env.identities.has(id) ? env.aliases.get(id) : undefined;
}

/** The body of a named type: an alias, a tagged record, or error fields. */
function namedBody(env: TypeEnv, id: string): Type | undefined {
  const fields = env.errors.get(id);
  return env.aliases.get(id) ?? env.taggedRecords.get(id) ??
    (fields === undefined ? undefined : { kind: "record", fields: fields });
}

/** Follows transparent aliases and stops at an alias with identity. */
export function unfoldTransparent(env: TypeEnv, type: Type): Type {
  return follow(env, type, true);
}

/** Follows aliases until the type is not an alias. A type with identity or an error stays named. */
export function unfold(env: TypeEnv, type: Type): Type {
  return follow(env, type, false);
}

function follow(env: TypeEnv, type: Type, stopAtIdentity: boolean): Type {
  let current = type;
  let seen = emptySet<string>();
  for (const _index of indices(MAX_DEPTH)) {
    if (current.kind !== "named") return current;
    if (env.secret.has(current.id)) return current;
    if (stopAtIdentity && env.identities.has(current.id)) return current;
    if (seen.has(current.id)) return current;
    const alias = env.aliases.get(current.id);
    if (alias === undefined) return current;
    seen = seen.add(current.id);
    current = alias;
  }
  return current;
}

/**
 * The data-only rules. They differ in two decisions.
 *
 * - "value": a value or an operation type. Accepts `unit` and the reserved
 *   Schema errors.
 * - "schema": a `Schema<...>` decoded/make-input type. Rejects `unit`, `unknown`,
 *   and the reserved Schema errors.
 * - "wire": a `Schema<...>` encoded wire type. Accepts `unknown` (for nullable
 *   wire codecs) while rejecting `unit` and reserved Schema errors.
 */
type DataRule = "value" | "wire-value" | "schema" | "wire";

/**
 * What each rule rejects. A `Record` over the closed union makes a new rule a
 * compile error until this table names its three decisions.
 */
const DATA_RULES: Readonly<
  Record<
    DataRule,
    {
      readonly unit: boolean;
      readonly reserved: boolean;
      readonly unknown: boolean;
    }
  >
> = {
  value: { unit: false, reserved: false, unknown: true },
  "wire-value": { unit: false, reserved: false, unknown: false },
  schema: { unit: true, reserved: true, unknown: true },
  wire: { unit: true, reserved: true, unknown: false },
};

/** Whether `type` is data only under `rule`. A cycle through `seen` counts as data. */
export function dataOnly(
  env: TypeEnv,
  type: Type,
  rule: DataRule,
): ValidationFlag {
  return dataOnlySeen(env, type, rule, emptySet());
}

function dataOnlySeen(
  env: TypeEnv,
  type: Type,
  rule: DataRule,
  seen: Set<Type>,
): ValidationFlag {
  const value = unfold(env, type);
  if (seen.has(value)) return true;
  seen = seen.add(value);
  const rejects = DATA_RULES[rule];
  function nested(child: Type): boolean {
    return dataOnlySeen(env, child, rule, seen);
  }
  if (value.kind === "primitive") {
    return !(rejects.unknown && value.name === "unknown") &&
      !(rejects.unit && value.name === "unit");
  }
  if (value.kind === "literal") return true;
  if (value.kind === "record") {
    return value.fields.every((field) => nested(field.type));
  }
  if (value.kind === "array") return nested(value.element);
  if (value.kind === "option") return nested(value.element);
  if (value.kind === "tuple") return value.elements.every(nested);
  if (value.kind === "union") return value.members.every(nested);
  if (value.kind !== "named") return false;
  if (rejects.reserved && isReservedError(value.id)) return false;
  const errorFields = env.errors.get(value.id);
  const base =
    (env.secret.has(value.id) ? env.aliases.get(value.id) : undefined) ??
      env.taggedRecords.get(value.id) ??
      (errorFields !== undefined
        ? { kind: "record" as const, fields: errorFields }
        : undefined);
  return base !== undefined && nested(base);
}

/** The members of a type after aliases unfold and unions flatten. */
export function members(env: TypeEnv, type: Type): readonly Type[] {
  return membersAtDepth(env, type, 0);
}

export function membersAtDepth(
  env: TypeEnv,
  type: Type,
  depth: TypeDepth,
): readonly Type[] {
  return flatten(env, type, depth, unfold);
}

/** As `members`, but an alias with identity stops the unfold. */
export function identityMembers(env: TypeEnv, type: Type): readonly Type[] {
  return identityMembersAtDepth(env, type, 0);
}

export function identityMembersAtDepth(
  env: TypeEnv,
  type: Type,
  depth: TypeDepth,
): readonly Type[] {
  return flatten(env, type, depth, unfoldTransparent);
}

function flatten(
  env: TypeEnv,
  type: Type,
  depth: number,
  step: (env: TypeEnv, type: Type) => Type,
): readonly Type[] {
  const unfolded = step(env, type);
  if (unfolded.kind === "union" && depth < MAX_DEPTH) {
    return unfolded.members.flatMap((member) =>
      flatten(env, member, depth + 1, step)
    );
  }
  return [unfolded];
}

function literalFits(
  value: string | number | boolean,
  name: string,
): boolean {
  if (typeof value === "string") return name === "string";
  if (typeof value === "boolean") return name === "boolean";
  return name === "number" ||
    (name === "int" && Number.isSafeInteger(value));
}

/** A pure function fits an effect target. An effect function does not fit a pure target. */
function executionFits(source: Execution, target: Execution): boolean {
  return source === "pure" || target === "effect";
}

type MemoFrame = {
  readonly maxDepth: number;
  readonly depthHit: boolean;
};

type DepthMemo = {
  readonly idOf: (type: Type) => number;
  readonly markDepth: (depth: number) => boolean;
  readonly lookup: (key: string, depth: number) => boolean | undefined;
  readonly enter: (depth: number) => MemoFrame;
  readonly leave: (
    key: string,
    depth: number,
    frame: MemoFrame,
    result: boolean,
  ) => boolean;
};

/** Per-invocation memoization for depth-bounded recursive type checks. */
function createDepthMemo(): DepthMemo {
  let ids = emptyMap<Type, number>();
  let nextId = 0;
  let memo = emptyMap<string, number>();
  let maxDepth = 0;
  let depthHit = false;

  function idOf(type: Type): number {
    const existing = ids.get(type);
    if (existing !== undefined) return existing;
    const id = nextId;
    nextId = nextId + 1;
    ids = ids.set(type, id);
    return id;
  }

  function markDepth(depth: number): boolean {
    if (depth > MAX_DEPTH) {
      depthHit = true;
      return false;
    }
    maxDepth = Math.max(maxDepth, depth);
    return true;
  }

  function lookup(key: string, depth: number): boolean | undefined {
    if (depth > MAX_DEPTH) {
      depthHit = true;
      return false;
    }
    const cached = memo.get(key);
    if (cached === undefined) return undefined;
    if (cached === -1) return false;
    if (cached < -1) {
      if (depth >= -cached - 2) {
        depthHit = true;
        return false;
      }
      return undefined;
    }
    if (depth + cached <= MAX_DEPTH) {
      maxDepth = Math.max(maxDepth, depth + cached);
      return true;
    }
    return undefined;
  }

  function enter(depth: number): MemoFrame {
    const frame: MemoFrame = { maxDepth: maxDepth, depthHit: depthHit };
    maxDepth = depth;
    depthHit = false;
    return frame;
  }

  function leave(
    key: string,
    depth: number,
    frame: MemoFrame,
    result: boolean,
  ): boolean {
    if (result) {
      memo = memo.set(key, maxDepth - depth);
      maxDepth = Math.max(frame.maxDepth, maxDepth);
      depthHit = frame.depthHit;
    } else {
      memo = memo.set(key, depthHit ? -depth - 2 : -1);
      maxDepth = frame.maxDepth;
      depthHit = frame.depthHit || depthHit;
    }
    return result;
  }

  return {
    idOf: idOf,
    markDepth: markDepth,
    lookup: lookup,
    enter: enter,
    leave: leave,
  };
}

type AssignMode = {
  readonly allowAdoption: boolean;
  readonly equality: boolean;
};

const ASSIGN_ADOPT: AssignMode = { allowAdoption: true, equality: false };
const ASSIGN_STRICT: AssignMode = { allowAdoption: false, equality: false };
const ASSIGN_EQUALITY: AssignMode = { allowAdoption: false, equality: true };

function assignable(
  env: TypeEnv,
  s: Type,
  t: Type,
  lift: boolean,
  depth: number,
  adopt: boolean,
  memo: DepthMemo,
  mode: AssignMode,
): boolean {
  const key = `${memo.idOf(s)}:${memo.idOf(t)}:${lift ? 1 : 0}:${
    adopt ? 1 : 0
  }`;
  const cached = memo.lookup(key, depth);
  if (cached !== undefined) return cached;
  const frame = memo.enter(depth);
  const next = depth + 1;
  if (s.kind === "named" && t.kind === "named" && s.id === t.id) {
    return memo.leave(key, depth, frame, true);
  }
  // Preserve a recursive alias's identity before unfolding it into a union arm.
  if (
    s.kind === "named" && t.kind === "union" &&
    t.members.some((member) => member.kind === "named" && member.id === s.id)
  ) return memo.leave(key, depth, frame, true);
  if (
    s.kind === "named" && t.kind === "named" && s.id !== t.id &&
    guardedAlias(env, s.id) && guardedAlias(env, t.id)
  ) return memo.leave(key, depth, frame, false);
  if (s.kind === "primitive" && s.name === "never") {
    return memo.leave(key, depth, frame, true);
  }
  // A transparent alias unfolds. An alias with identity stays a name.
  if (s.kind === "named" && !env.identities.has(s.id)) {
    const alias = env.aliases.get(s.id);
    if (alias !== undefined) {
      return memo.leave(
        key,
        depth,
        frame,
        assignable(env, alias, t, lift, next, adopt, memo, mode),
      );
    }
  }
  if (t.kind === "named" && !env.identities.has(t.id)) {
    const alias = env.aliases.get(t.id);
    if (alias !== undefined) {
      return memo.leave(
        key,
        depth,
        frame,
        assignable(env, s, alias, lift, next, adopt, memo, mode),
      );
    }
  }
  // A union is not one value: each member keeps its name.
  if (s.kind === "union") {
    for (const member of s.members) {
      if (!assignable(env, member, t, false, next, adopt, memo, mode)) {
        return memo.leave(key, depth, frame, false);
      }
    }
    return memo.leave(key, depth, frame, true);
  }
  // An identity widens to its body, and a tagged record to its record. It takes
  // no other name there. A sealed one needs its own module. In equality mode,
  // tagged records and closed units do not widen.
  if (s.kind === "named" && ownsSealed(env, s.id) && !env.secret.has(s.id)) {
    let body: Type | undefined;
    if (env.identities.has(s.id)) {
      if (!(mode.equality && isClosedUnitId(s.id))) {
        body = env.aliases.get(s.id);
      }
    } else if (!mode.equality) {
      body = env.taggedRecords.get(s.id);
    }
    if (
      body !== undefined &&
      assignable(env, body, t, lift, next, false, memo, mode)
    ) return memo.leave(key, depth, frame, true);
  }
  // A named target takes only its own name, or an unnamed value through the
  // body of an untagged identity.
  if (t.kind === "named") {
    const body = env.identities.has(t.id) ? env.aliases.get(t.id) : undefined;
    // `Duration`, `Instant`, and `secret` types never adopt unnamed values.
    return memo.leave(
      key,
      depth,
      frame,
      adopt && mode.allowAdoption && !isTrue(env.refined?.has(t.id)) &&
        !env.secret.has(t.id) &&
        s.kind !== "named" &&
        !isClosedUnitId(t.id) && body !== undefined &&
        ownsSealed(env, t.id) &&
        assignable(env, s, body, lift, next, mode.allowAdoption, memo, mode),
    );
  }
  if (t.kind === "union") {
    for (const member of t.members) {
      if (assignable(env, s, member, false, next, adopt, memo, mode)) {
        return memo.leave(key, depth, frame, true);
      }
    }
    return memo.leave(key, depth, frame, false);
  }
  if (t.kind === "primitive") {
    const fitsPrimitive = s.kind === "primitive"
      ? s.name === t.name || (s.name === "int" && t.name === "number")
      : s.kind === "literal" && literalFits(s.value, t.name);
    return memo.leave(key, depth, frame, fitsPrimitive);
  }
  if (t.kind === "literal") {
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "literal" && s.value === t.value,
    );
  }
  if (t.kind === "record") {
    if (s.kind !== "record" || s.fields.length !== t.fields.length) {
      return memo.leave(key, depth, frame, false);
    }
    for (const tf of t.fields) {
      const sf = s.fields.find((f) => f.name === tf.name);
      if (
        sf === undefined || sf.optional !== tf.optional ||
        !assignable(
          env,
          sf.type,
          tf.type,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        )
      ) return memo.leave(key, depth, frame, false);
    }
    return memo.leave(key, depth, frame, true);
  }
  if (t.kind === "array") {
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "array" &&
        assignable(
          env,
          s.element,
          t.element,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ),
    );
  }
  if (t.kind === "option") {
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "option" &&
        assignable(
          env,
          s.element,
          t.element,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ),
    );
  }
  if (t.kind === "ref") {
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "ref" &&
        assignable(
          env,
          s.element,
          t.element,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        assignable(
          env,
          t.element,
          s.element,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ),
    );
  }
  if (t.kind === "retry-schedule") {
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "retry-schedule" &&
        assignable(
          env,
          s.error,
          t.error,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        assignable(
          env,
          t.error,
          s.error,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ),
    );
  }
  if (t.kind === "schema") {
    const sm = s.kind === "schema" ? s.makeInput ?? s.decoded : NEVER;
    const tm = t.makeInput ?? t.decoded;
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "schema" && s.optionalKey === t.optionalKey &&
        s.encodedOptionalKey === t.encodedOptionalKey &&
        s.decodedOptionalKey === t.decodedOptionalKey &&
        s.constructorDefault === t.constructorDefault &&
        assignable(env, sm, tm, false, next, mode.allowAdoption, memo, mode) &&
        assignable(env, tm, sm, false, next, mode.allowAdoption, memo, mode) &&
        assignable(
          env,
          s.decoded,
          t.decoded,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        assignable(
          env,
          t.decoded,
          s.decoded,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        assignable(
          env,
          s.encoded,
          t.encoded,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        assignable(
          env,
          t.encoded,
          s.encoded,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        isSubset(s.decodeRequirements, t.decodeRequirements) &&
        isSubset(s.encodeRequirements, t.encodeRequirements),
    );
  }
  if (t.kind === "effect") {
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "effect" &&
        assignable(
          env,
          s.result,
          t.result,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        effectsFit(s.effects, t.effects),
    );
  }
  if (t.kind === "stream") {
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "stream" &&
        assignable(
          env,
          s.element,
          t.element,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        effectsFit(s.effects, t.effects),
    );
  }
  if (t.kind === "sink") {
    return memo.leave(
      key,
      depth,
      frame,
      s.kind === "sink" &&
        assignable(
          env,
          t.input,
          s.input,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        assignable(
          env,
          s.result,
          t.result,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        assignable(
          env,
          s.leftover ?? NEVER,
          t.leftover ?? NEVER,
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        ) &&
        effectsFit(s.effects, t.effects),
    );
  }
  if (t.kind === "tuple") {
    if (s.kind !== "tuple" || s.elements.length !== t.elements.length) {
      return memo.leave(key, depth, frame, false);
    }
    for (const i of indices(s.elements.length)) {
      if (
        !assignable(
          env,
          s.elements[i],
          t.elements[i],
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        )
      ) {
        return memo.leave(key, depth, frame, false);
      }
    }
    return memo.leave(key, depth, frame, true);
  }
  if (t.kind === "function") {
    if (s.kind !== "function") return memo.leave(key, depth, frame, false);
    if (s.parameters.length !== t.parameters.length) {
      return memo.leave(key, depth, frame, false);
    }
    const sourceChecked = s.checked;
    if (
      t.checked?.some((checked, i) => checked && !flagAt(sourceChecked, i))
    ) return memo.leave(key, depth, frame, false);
    if (
      s.execution !== t.execution &&
      !(lift && executionFits(s.execution, t.execution))
    ) return memo.leave(key, depth, frame, false);
    if (!effectsFit(s.effects, t.effects)) {
      return memo.leave(key, depth, frame, false);
    }
    if (
      !assignable(
        env,
        s.result,
        t.result,
        false,
        next,
        mode.allowAdoption,
        memo,
        mode,
      )
    ) {
      return memo.leave(key, depth, frame, false);
    }
    for (const i of indices(t.parameters.length)) {
      if (
        !assignable(
          env,
          t.parameters[i],
          s.parameters[i],
          false,
          next,
          mode.allowAdoption,
          memo,
          mode,
        )
      ) {
        return memo.leave(key, depth, frame, false);
      }
    }
    return memo.leave(key, depth, frame, true);
  }
  return memo.leave(
    key,
    depth,
    frame,
    s.kind === "layer" && sameSet(s.provides, t.provides) &&
      executionFits(s.acquisition.execution, t.acquisition.execution) &&
      effectsFit(s.acquisition.effects, t.acquisition.effects),
  );
}

function guardedAlias(env: TypeEnv, id: string): boolean {
  const alias = env.aliases.get(id);
  if (alias?.kind !== "record" && alias?.kind !== "union") return false;
  function visit(type: Type, guarded: boolean): boolean {
    if (type.kind === "named") return type.id === id && guarded;
    if (type.kind === "array") return visit(type.element, true);
    if (type.kind === "record") {
      return type.fields.some((field) =>
        visit(field.type, guarded || field.optional)
      );
    }
    if (type.kind === "union") {
      return type.members.some((member) => visit(member, true));
    }
    return false;
  }
  return visit(alias, false);
}

/** A value of type `source` fits a value position of type `target`. The lift applies at the top. */
export function fits(env: TypeEnv, source: Type, target: Type): ValidationFlag {
  return assignable(
    env,
    source,
    target,
    true,
    0,
    true,
    createDepthMemo(),
    ASSIGN_ADOPT,
  );
}

/** Value compatibility without unnamed adoption into untagged identities (used for identity-erased expressions). */
export function fitsStrict(
  env: TypeEnv,
  source: Type,
  target: Type,
): ValidationFlag {
  return assignable(
    env,
    source,
    target,
    true,
    0,
    false,
    createDepthMemo(),
    ASSIGN_STRICT,
  );
}

/** Structural equality compatibility: no unnamed adoption and no tagged/closed-unit widening. */
export function fitsEquality(
  env: TypeEnv,
  source: Type,
  target: Type,
): ValidationFlag {
  return assignable(
    env,
    source,
    target,
    true,
    0,
    false,
    createDepthMemo(),
    ASSIGN_EQUALITY,
  );
}

/**
 * A checked entry accepts unknown values recursively. Every known shape and
 * identity still follows ordinary assignment rules.
 */
export function fitsCheckedInput(
  env: TypeEnv,
  source: Type,
  target: Type,
): ValidationFlag {
  return fitsCheckedInputAtDepth(env, source, target, 0);
}

export function fitsCheckedInputAtDepth(
  env: TypeEnv,
  source: Type,
  target: Type,
  depth: TypeDepth,
): ValidationFlag {
  if (depth > MAX_DEPTH) return false;
  if (fits(env, source, target)) return true;
  const s = unfoldTransparent(env, source);
  const t = unfoldTransparent(env, target);
  if (s.kind === "primitive" && s.name === "unknown") return true;
  if (s.kind === "union") {
    return s.members.every((member) =>
      fitsCheckedInputAtDepth(env, member, t, depth + 1)
    );
  }
  if (t.kind === "union") {
    return t.members.some((member) =>
      fitsCheckedInputAtDepth(env, s, member, depth + 1)
    );
  }
  if (t.kind === "named" && s.kind !== "named") {
    const base = identityBody(env, t.id);
    const predicate = env.predicates?.get(t.id);
    if (
      !ownsSealed(env, t.id) ||
      env.secret.has(t.id) ||
      isClosedUnitId(t.id) ||
      (isTrue(env.refined?.has(t.id)) &&
        (predicate === undefined ||
          !unknownPredicateInput(env, s, predicate))) ||
      env.taggedRecords.has(t.id)
    ) return false;
    return base !== undefined &&
      fitsCheckedInputAtDepth(env, s, base, depth + 1);
  }
  if (s.kind === "named" && t.kind !== "named") {
    if (!ownsSealed(env, s.id) || env.secret.has(s.id)) return false;
    const base = identityBody(env, s.id) ?? env.taggedRecords.get(s.id);
    return base !== undefined &&
      fitsCheckedInputAtDepth(env, base, t, depth + 1);
  }
  if (s.kind === "record" && t.kind === "record") {
    if (s.fields.length !== t.fields.length) return false;
    return t.fields.every((targetField) => {
      const sourceField = s.fields.find((field) =>
        field.name === targetField.name
      );
      return sourceField !== undefined &&
        sourceField.optional === targetField.optional &&
        fitsCheckedInputAtDepth(
          env,
          sourceField.type,
          targetField.type,
          depth + 1,
        );
    });
  }
  if (s.kind === "array" && t.kind === "array") {
    return fitsCheckedInputAtDepth(env, s.element, t.element, depth + 1);
  }
  if (s.kind === "option" && t.kind === "option") {
    return fitsCheckedInputAtDepth(env, s.element, t.element, depth + 1);
  }
  if (s.kind === "tuple" && t.kind === "tuple") {
    return s.elements.length === t.elements.length &&
      s.elements.every((element, index) =>
        fitsCheckedInputAtDepth(env, element, t.elements[index], depth + 1)
      );
  }
  return false;
}

/** True when a member on the path of `term` through `source` has the type unknown. */
function termReachesUnknown(env: TypeEnv, source: Type, term: Term): boolean {
  if (term.kind === "zero") return false;
  const path = term.kind === "input" ? [] : term.path;
  let candidates = [source];
  for (const index of indices(path.length + 1)) {
    const next: Type[] = [];
    for (
      const candidate of candidates.flatMap((type) => members(env, type))
    ) {
      const value = unfold(env, candidate);
      if (value.kind === "primitive" && value.name === "unknown") return true;
      if (index < path.length) {
        const field = fieldsOf(env, candidate)?.find((field) =>
          field.name === path[index]
        );
        if (field !== undefined) next[next.length] = field.type;
      }
    }
    candidates = next;
  }
  return false;
}

function unknownPredicateInput(
  env: TypeEnv,
  source: Type,
  predicate: Predicate,
): boolean {
  let pending = [predicate];
  let seen = emptySet<Predicate>();
  for (const _depth of indices(MAX_DEPTH + 1)) {
    const nextPredicates: Predicate[] = [];
    for (const current of pending) {
      if (seen.has(current)) continue;
      seen = seen.add(current);
      if (current.kind === "not") {
        nextPredicates[nextPredicates.length] = current.operand;
      } else if (current.kind === "and" || current.kind === "or") {
        for (const operand of current.operands) {
          nextPredicates[nextPredicates.length] = operand;
        }
      } else if (
        (current.kind === "difference" || current.kind === "real-difference") &&
        [current.left, current.right].some((term) =>
          termReachesUnknown(env, source, term)
        )
      ) return true;
      else if (
        current.kind === "equals-literal" &&
        termReachesUnknown(
          env,
          source,
          current.path.length === 0
            ? { kind: "input" }
            : { kind: "field", path: current.path },
        )
      ) return true;
    }
    if (nextPredicates.length === 0) break;
    pending = nextPredicates;
  }
  return false;
}

/** True when the generated entry validator can derive a closed schema. */
export function entrySchemaDerivable(env: TypeEnv, type: Type): ValidationFlag {
  let seen = emptySet<string>();
  function visit(current: Type): boolean {
    if (current.kind === "named") {
      if (isReservedError(current.id)) return false;
      if (seen.has(current.id)) return true;
      seen = seen.add(current.id);
      const body = namedBody(env, current.id);
      return body !== undefined && visit(body);
    }
    if (current.kind === "primitive" || current.kind === "literal") return true;
    if (current.kind === "record") {
      return current.fields.every((field) => visit(field.type));
    }
    if (current.kind === "array" || current.kind === "option") {
      return visit(current.element);
    }
    if (current.kind === "tuple") return current.elements.every(visit);
    if (current.kind === "union") return current.members.every(visit);
    return false;
  }
  return visit(type);
}

function sameEffects(
  a: {
    readonly failures: readonly string[];
    readonly requirements: readonly string[];
  },
  b: {
    readonly failures: readonly string[];
    readonly requirements: readonly string[];
  },
): boolean {
  return sameSet(a.failures, b.failures) &&
    sameSet(a.requirements, b.requirements);
}

function sameFlags(
  a: readonly boolean[] | undefined,
  b: readonly boolean[] | undefined,
): boolean {
  const length = Math.max(a?.length ?? 0, b?.length ?? 0);
  for (const i of indices(length)) {
    if (flagAt(a, i) !== flagAt(b, i)) return false;
  }
  return true;
}

/** Flattens nested unions through transparent aliases only, stopping at identities and `MAX_DEPTH`. */
function sameUnionMembers(
  env: TypeEnv,
  type: Type,
  depth: number,
  seen: ReadonlySet<string>,
  memo: DepthMemo,
): readonly Type[] | undefined {
  if (!memo.markDepth(depth)) return undefined;
  if (type.kind === "named" && !env.identities.has(type.id)) {
    const alias = env.aliases.get(type.id);
    if (alias !== undefined) {
      if (seen.has(type.id)) return [type];
      return sameUnionMembers(
        env,
        alias,
        depth + 1,
        setFrom(seen).add(type.id),
        memo,
      );
    }
  }
  if (type.kind === "union") {
    const out: Type[] = [];
    for (const member of type.members) {
      const part = sameUnionMembers(env, member, depth + 1, seen, memo);
      if (part === undefined) return undefined;
      for (const item of part) out[out.length] = item;
    }
    return out;
  }
  return [type];
}

function sameAt(
  env: TypeEnv,
  a: Type,
  b: Type,
  depth: number,
  seen: ReadonlySet<string>,
  seenKey: string,
  memo: DepthMemo,
): boolean {
  const key = `${memo.idOf(a)}:${memo.idOf(b)}:${seenKey}`;
  const cached = memo.lookup(key, depth);
  if (cached !== undefined) return cached;
  const frame = memo.enter(depth);
  const next = depth + 1;
  if (a.kind === "named" && b.kind === "named" && a.id === b.id) {
    if (env.identities.has(a.id) || !env.aliases.has(a.id)) {
      return memo.leave(key, depth, frame, true);
    }
    if (seen.has(a.id)) return memo.leave(key, depth, frame, true);
    const alias = env.aliases.get(a.id);
    return memo.leave(
      key,
      depth,
      frame,
      alias !== undefined &&
        sameAt(
          env,
          alias,
          alias,
          next,
          setFrom(seen).add(a.id),
          `${seenKey}\0${a.id}`,
          memo,
        ),
    );
  }
  if (
    a.kind === "named" && b.kind === "named" && a.id !== b.id &&
    guardedAlias(env, a.id) && guardedAlias(env, b.id)
  ) return memo.leave(key, depth, frame, false);
  if (a.kind === "named" && !env.identities.has(a.id)) {
    const alias = env.aliases.get(a.id);
    if (alias !== undefined) {
      return memo.leave(
        key,
        depth,
        frame,
        sameAt(env, alias, b, next, seen, seenKey, memo),
      );
    }
  }
  if (b.kind === "named" && !env.identities.has(b.id)) {
    const alias = env.aliases.get(b.id);
    if (alias !== undefined) {
      return memo.leave(
        key,
        depth,
        frame,
        sameAt(env, a, alias, next, seen, seenKey, memo),
      );
    }
  }
  if (a.kind === "union" || b.kind === "union") {
    const left = sameUnionMembers(env, a, depth, seen, memo);
    const right = sameUnionMembers(env, b, depth, seen, memo);
    if (left === undefined || right === undefined) {
      return memo.leave(key, depth, frame, false);
    }
    for (const m of left) {
      let matched = false;
      for (const n of right) {
        if (sameAt(env, m, n, next, seen, seenKey, memo)) {
          matched = true;
          break;
        }
      }
      if (!matched) return memo.leave(key, depth, frame, false);
    }
    for (const n of right) {
      let matched = false;
      for (const m of left) {
        if (sameAt(env, n, m, next, seen, seenKey, memo)) {
          matched = true;
          break;
        }
      }
      if (!matched) return memo.leave(key, depth, frame, false);
    }
    return memo.leave(key, depth, frame, true);
  }
  if (a.kind !== b.kind) return memo.leave(key, depth, frame, false);
  if (a.kind === "primitive") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "primitive" && a.name === b.name,
    );
  }
  if (a.kind === "literal") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "literal" && a.value === b.value,
    );
  }
  if (a.kind === "named") {
    return memo.leave(key, depth, frame, b.kind === "named" && a.id === b.id);
  }
  if (a.kind === "record") {
    if (b.kind !== "record" || a.fields.length !== b.fields.length) {
      return memo.leave(key, depth, frame, false);
    }
    for (const af of a.fields) {
      const bf = b.fields.find((f) => f.name === af.name);
      if (
        bf === undefined || af.optional !== bf.optional ||
        !sameAt(env, af.type, bf.type, next, seen, seenKey, memo)
      ) return memo.leave(key, depth, frame, false);
    }
    return memo.leave(
      key,
      depth,
      frame,
      b.fields.every((bf) => a.fields.some((af) => af.name === bf.name)),
    );
  }
  if (a.kind === "array") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "array" &&
        sameAt(env, a.element, b.element, next, seen, seenKey, memo),
    );
  }
  if (a.kind === "option") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "option" &&
        sameAt(env, a.element, b.element, next, seen, seenKey, memo),
    );
  }
  if (a.kind === "ref") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "ref" &&
        sameAt(env, a.element, b.element, next, seen, seenKey, memo),
    );
  }
  if (a.kind === "retry-schedule") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "retry-schedule" &&
        sameAt(env, a.error, b.error, next, seen, seenKey, memo),
    );
  }
  if (a.kind === "tuple") {
    if (b.kind !== "tuple" || a.elements.length !== b.elements.length) {
      return memo.leave(key, depth, frame, false);
    }
    for (const i of indices(a.elements.length)) {
      if (
        !sameAt(env, a.elements[i], b.elements[i], next, seen, seenKey, memo)
      ) {
        return memo.leave(key, depth, frame, false);
      }
    }
    return memo.leave(key, depth, frame, true);
  }
  if (a.kind === "schema") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "schema" &&
        a.optionalKey === b.optionalKey &&
        a.encodedOptionalKey === b.encodedOptionalKey &&
        a.decodedOptionalKey === b.decodedOptionalKey &&
        a.constructorDefault === b.constructorDefault &&
        sameAt(env, a.decoded, b.decoded, next, seen, seenKey, memo) &&
        sameAt(env, a.encoded, b.encoded, next, seen, seenKey, memo) &&
        sameAt(
          env,
          a.makeInput ?? a.decoded,
          b.makeInput ?? b.decoded,
          next,
          seen,
          seenKey,
          memo,
        ) &&
        sameSet(a.decodeRequirements, b.decodeRequirements) &&
        sameSet(a.encodeRequirements, b.encodeRequirements),
    );
  }
  if (a.kind === "effect") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "effect" &&
        sameAt(env, a.result, b.result, next, seen, seenKey, memo) &&
        sameEffects(a.effects, b.effects),
    );
  }
  if (a.kind === "stream") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "stream" &&
        sameAt(env, a.element, b.element, next, seen, seenKey, memo) &&
        sameEffects(a.effects, b.effects),
    );
  }
  if (a.kind === "sink") {
    return memo.leave(
      key,
      depth,
      frame,
      b.kind === "sink" &&
        sameAt(env, a.input, b.input, next, seen, seenKey, memo) &&
        sameAt(env, a.result, b.result, next, seen, seenKey, memo) &&
        sameAt(
          env,
          a.leftover ?? NEVER,
          b.leftover ?? NEVER,
          next,
          seen,
          seenKey,
          memo,
        ) &&
        sameEffects(a.effects, b.effects),
    );
  }
  if (a.kind === "function") {
    if (
      b.kind !== "function" ||
      a.execution !== b.execution ||
      a.parameters.length !== b.parameters.length ||
      !sameFlags(a.checked, b.checked) ||
      !sameEffects(a.effects, b.effects) ||
      !sameAt(env, a.result, b.result, next, seen, seenKey, memo)
    ) return memo.leave(key, depth, frame, false);
    for (const i of indices(a.parameters.length)) {
      if (
        !sameAt(
          env,
          a.parameters[i],
          b.parameters[i],
          next,
          seen,
          seenKey,
          memo,
        )
      ) return memo.leave(key, depth, frame, false);
    }
    return memo.leave(key, depth, frame, true);
  }
  return memo.leave(
    key,
    depth,
    frame,
    b.kind === "layer" &&
      sameSet(a.provides, b.provides) &&
      a.acquisition.execution === b.acquisition.execution &&
      sameEffects(a.acquisition.effects, b.acquisition.effects),
  );
}

/**
 * Structural type equality after unfolding only transparent aliases, with no
 * identity widening or adoption. Union membership and record field order do not
 * matter.
 */
export function same(env: TypeEnv, a: Type, b: Type): ValidationFlag {
  return sameAt(env, a, b, 0, emptySet(), "", createDepthMemo());
}

/** A union of the given types without duplicates. One type stands for itself. */
export function unionOf(env: TypeEnv, types: readonly Type[]): Type {
  const kept: Type[] = [];
  for (const type of types) {
    if (!kept.some((k) => same(env, k, type))) kept[kept.length] = type;
  }
  if (kept.length === 0) return NEVER;
  return kept.length === 1 ? kept[0] : { kind: "union", members: kept };
}

/** Widens literal types to their primitives, matching inferred function results and mutable state. */
export function widenType(env: TypeEnv, type: Type): Type {
  if (type.kind === "literal") {
    if (typeof type.value === "string") return STRING;
    if (typeof type.value === "boolean") return BOOLEAN;
    return Number.isSafeInteger(type.value) ? INT : NUMBER;
  }
  if (
    type.kind === "union" &&
    type.members.some((member) => member.kind === "literal")
  ) {
    return unionOf(env, type.members.map((member) => widenType(env, member)));
  }
  return type;
}

/** The fields of a record type, or of a named error or data type. */
export function fieldsOf(
  env: TypeEnv,
  type: Type,
): readonly Field[] | undefined {
  const unfolded = unfold(env, type);
  if (unfolded.kind === "record") return unfolded.fields;
  if (unfolded.kind === "named") {
    const error = env.errors.get(unfolded.id);
    if (error !== undefined) return error;
    return env.taggedRecords.get(unfolded.id)?.fields;
  }
  return undefined;
}

/** The secret nominal identity below transparent aliases, if this type is one. */
export function secretRootOf(
  env: TypeEnv,
  type: Type,
): ValidationText | undefined {
  const current = unfoldTransparent(env, type);
  return current.kind === "named" && env.secret.has(current.id)
    ? current.id
    : undefined;
}

/** A secret nominal identity contained anywhere in this type, if one exists. */
export function secretOf(
  env: TypeEnv,
  type: Type,
): ValidationText | undefined {
  let seen = emptySet<Type>();
  function visit(current: Type): string | undefined {
    if (seen.has(current)) return undefined;
    seen = seen.add(current);
    if (current.kind === "named") {
      if (env.secret.has(current.id)) return current.id;
      const target = namedBody(env, current.id);
      return target === undefined ? undefined : visit(target);
    }
    for (const child of typeChildren(current)) {
      const found = visit(child.type);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  return visit(type);
}

/** True when a type contains a secret nominal identity anywhere. */
export function containsSecret(env: TypeEnv, type: Type): ValidationFlag {
  return secretOf(env, type) !== undefined;
}

/** The sealed nominal identity below aliases, if this type is one. */
export function sealedRootOf(
  env: TypeEnv,
  type: Type,
): ValidationText | undefined {
  let current = type;
  let seen = emptySet<Type>();
  for (const _index of indices(MAX_DEPTH + 1)) {
    if (seen.has(current)) break;
    seen = seen.add(current);
    if (current.kind !== "named") return undefined;
    if (env.sealed.has(current.id)) return current.id;
    const alias = env.aliases.get(current.id);
    if (alias === undefined) return undefined;
    current = alias;
  }
  return undefined;
}

/** A foreign sealed nominal identity contained in this type, if one exists. */
export function foreignSealedOf(
  env: TypeEnv,
  type: Type,
): ValidationText | undefined {
  let seen = emptySet<Type>();
  function visit(current: Type): string | undefined {
    if (seen.has(current)) return undefined;
    seen = seen.add(current);
    if (current.kind === "named") {
      if (!ownsSealed(env, current.id)) return current.id;
      const target = namedBody(env, current.id);
      return target === undefined ? undefined : visit(target);
    }
    for (const child of typeChildren(current)) {
      const found = visit(child.type);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  return visit(type);
}

export function asFunction(env: TypeEnv, type: Type): FunctionType | undefined {
  const unfolded = unfold(env, type);
  return unfolded.kind === "function" ? unfolded : undefined;
}

/** True when the type, or a type that it contains, is a refined type. */
export function containsRefinement(
  env: TypeEnv,
  type: Type,
): ValidationFlag {
  return containsRefinementSeen(env, type, emptySet());
}

function containsRefinementSeen(
  env: TypeEnv,
  type: Type,
  seen: Set<Type>,
): ValidationFlag {
  if (seen.has(type)) return false;
  seen = seen.add(type);
  if (type.kind === "named") {
    if (env.refined?.has(type.id)) return true;
    const fields = env.errors.get(type.id);
    const body = env.aliases.get(type.id) ??
      env.taggedRecords.get(type.id);
    return body !== undefined
      ? containsRefinementSeen(env, body, seen)
      : isTrue(
        fields?.some((field) => containsRefinementSeen(env, field.type, seen)),
      );
  }
  return typeChildren(type).some((child) =>
    containsRefinementSeen(env, child.type, seen)
  );
}

/** True when a structural input contains an unknown component. */
export function containsUnknown(
  env: TypeEnv,
  type: Type,
): ValidationFlag {
  return containsUnknownSeen(env, type, emptySet());
}

function containsUnknownSeen(
  env: TypeEnv,
  type: Type,
  seen: Set<Type>,
): ValidationFlag {
  const current = unfoldTransparent(env, type);
  if (seen.has(current)) return false;
  seen = seen.add(current);
  if (current.kind === "primitive") return current.name === "unknown";
  if (
    current.kind === "named" && ownsSealed(env, current.id) &&
    !env.secret.has(current.id)
  ) {
    const body = identityBody(env, current.id) ??
      env.taggedRecords.get(current.id);
    return body !== undefined && containsUnknownSeen(env, body, seen);
  }
  return typeChildren(current).some((child) =>
    containsUnknownSeen(env, child.type, seen)
  );
}

export function isBooleanLike(env: TypeEnv, type: Type): ValidationFlag {
  return fits(env, type, BOOLEAN) && !isNever(type);
}

/** True when the type, after transparent aliases, is `Duration` or a refined `Duration`. */
export function isDurationType(env: TypeEnv, type: Type): ValidationFlag {
  let current = unfoldTransparent(env, type);
  let seen = emptySet<string>();
  for (const _step of indices(MAX_DEPTH)) {
    if (current.kind !== "named") return false;
    if (current.id === DURATION_ID) return true;
    if (env.secret.has(current.id) || seen.has(current.id)) return false;
    seen = seen.add(current.id);
    const base = identityBody(env, current.id);
    if (base === undefined) return false;
    current = unfoldTransparent(env, base);
  }
  return false;
}

/** The closed unit class in `cls` or its nominal base chain, if any. */
function closedUnitOfClass(
  env: TypeEnv,
  cls: string | undefined,
): string | undefined {
  if (cls === undefined) return undefined;
  return classChain(env, cls).find((entry) =>
    entry.startsWith(IDENTITY_CLASS) &&
    isClosedUnitId(entry.slice(IDENTITY_CLASS.length))
  );
}

/** A closed unit type compares only with a value of the same closed unit type. */
export function closedUnitsDiffer(
  env: TypeEnv,
  l: ValidationText | undefined,
  r: ValidationText | undefined,
): ValidationFlag {
  const lu = closedUnitOfClass(env, l);
  const ru = closedUnitOfClass(env, r);
  return (lu !== undefined || ru !== undefined) && lu !== ru;
}

export function isInstantType(env: TypeEnv, type: Type): ValidationFlag {
  let current = unfoldTransparent(env, type);
  let seen = emptySet<string>();
  for (const _step of indices(MAX_DEPTH)) {
    if (current.kind !== "named") return false;
    if (current.id === INSTANT_ID) return true;
    if (env.secret.has(current.id) || seen.has(current.id)) return false;
    seen = seen.add(current.id);
    const base = identityBody(env, current.id);
    if (base === undefined) return false;
    current = unfoldTransparent(env, base);
  }
  return false;
}

/**
 * The identity type when the type, after transparent aliases, is an identity
 * over `int` or `number`. An identity over a literal union is not numeric.
 */
export function numericIdentityOf(env: TypeEnv, type: Type): Type | undefined {
  const unfolded = unfoldTransparent(env, type);
  if (unfolded.kind !== "named" || env.secret.has(unfolded.id)) {
    return undefined;
  }
  const base = identityBody(env, unfolded.id);
  if (base === undefined) return undefined;
  const baseType = unfold(env, base);
  return baseType.kind === "primitive" &&
      (baseType.name === "int" || baseType.name === "number")
    ? unfolded
    : undefined;
}

/**
 * The comparison class of a type for `===` and `!==`: a primitive class, or a
 * primitive identity. Every member of a union must have the same class.
 */
export function comparisonClass(
  env: TypeEnv,
  type: Type,
): ValidationText | undefined {
  return comparisonClassAtDepth(env, type, 0);
}

export function comparisonClassAtDepth(
  env: TypeEnv,
  type: Type,
  depth: TypeDepth,
): ValidationText | undefined {
  if (depth > MAX_DEPTH) return undefined;
  let found: string | undefined;
  for (const member of identityMembers(env, type)) {
    let current: string | undefined;
    if (member.kind === "literal") {
      current = typeof member.value;
    } else if (member.kind === "primitive") {
      if (member.name === "int" || member.name === "number") current = "number";
      else if (member.name === "string" || member.name === "boolean") {
        current = member.name;
      }
    } else if (member.kind === "named" && !env.secret.has(member.id)) {
      const base = identityBody(env, member.id);
      if (
        base !== undefined &&
        comparisonClassAtDepth(env, base, depth + 1) !== undefined
      ) {
        current = `${IDENTITY_CLASS}${member.id}`;
      }
    }
    if (current === undefined) return undefined;
    if (found !== undefined && found !== current) return undefined;
    found = current;
  }
  return found;
}

const IDENTITY_CLASS = "identity:";

/** The class of the body of an identity class, or undefined for another class. */
function baseClass(env: TypeEnv, cls: string): string | undefined {
  if (!cls.startsWith(IDENTITY_CLASS)) return undefined;
  const id = cls.slice(IDENTITY_CLASS.length);
  if (env.secret.has(id)) return undefined;
  const base = identityBody(env, id);
  return base === undefined ? undefined : comparisonClass(env, base);
}

/** The class and the classes of its bases, as far as widening reaches. */
function classChain(env: TypeEnv, cls: string): readonly string[] {
  const chain = [cls];
  let next = baseClass(env, cls);
  for (const _index of indices(MAX_DEPTH + 1)) {
    if (next === undefined) break;
    if (chain.includes(next)) break;
    chain[chain.length] = next;
    next = baseClass(env, next);
  }
  return chain;
}

/** Two classes are compatible when one widens to the other. */
export function compatibleClasses(
  env: TypeEnv,
  l: ValidationText,
  r: ValidationText,
): ValidationFlag {
  return classChain(env, l).includes(r) || classChain(env, r).includes(l);
}

/** True when the class widens to `number`. */
export function isNumericClass(
  env: TypeEnv,
  cls: ValidationText,
): ValidationFlag {
  return classChain(env, cls).includes("number");
}

export function isStringClass(
  env: TypeEnv,
  cls: ValidationText,
): ValidationFlag {
  return classChain(env, cls).includes("string");
}

/** The members of an identity set, or `never` for the empty set. */
function orNever(items: readonly string[]): string {
  return items.join(" | ") || "never";
}

/** A readable form for messages. */
export function show(type: Type): ValidationText {
  if (type.kind === "primitive") {
    return type.name === "unit" ? "void" : type.name;
  }
  if (type.kind === "literal") return JSON.stringify(type.value);
  if (type.kind === "named") {
    return isClosedUnitId(type.id)
      ? type.id.slice(type.id.indexOf("/") + 1)
      : type.id;
  }
  if (type.kind === "record") {
    if (type.fields.length === 0) return "{}";
    return `{ ${
      type.fields.map((f) =>
        `${f.name}${f.optional ? "?" : ""}: ${show(f.type)}`
      ).join(", ")
    } }`;
  }
  if (type.kind === "array") {
    const inner = show(type.element);
    return type.element.kind === "union" || type.element.kind === "function"
      ? `(${inner})[]`
      : `${inner}[]`;
  }
  if (type.kind === "tuple") return `[${type.elements.map(show).join(", ")}]`;
  if (type.kind === "union") return type.members.map(show).join(" | ");
  if (type.kind === "option") return `Option<${show(type.element)}>`;
  if (type.kind === "ref") return `Ref<${show(type.element)}>`;
  if (type.kind === "retry-schedule") {
    return `RetrySchedule<${show(type.error)}>`;
  }
  if (type.kind === "schema") {
    let name = "Schema";
    if (isTrue(type.optionalKey)) name = "SchemaOptional";
    else if (isTrue(type.encodedOptionalKey)) name = "SchemaEncodedOptional";
    else if (isTrue(type.decodedOptionalKey)) name = "SchemaDecodedOptional";
    return `${name}${
      isTrue(type.constructorDefault) ? "ConstructorDefault" : ""
    }<${show(type.decoded)}, ${show(type.encoded)}, ${
      orNever(type.decodeRequirements)
    }, ${orNever(type.encodeRequirements)}${
      type.makeInput === undefined ? "" : `, ${show(type.makeInput)}`
    }>`;
  }
  if (type.kind === "effect") {
    return `Effect<${show(type.result)}, ${orNever(type.effects.failures)}, ${
      orNever(type.effects.requirements)
    }>`;
  }
  if (type.kind === "stream") {
    return `Stream<${show(type.element)}, ${orNever(type.effects.failures)}, ${
      orNever(type.effects.requirements)
    }>`;
  }
  if (type.kind === "sink") {
    return `Sink<${show(type.input)}, ${show(type.result)}, ${
      orNever(type.effects.failures)
    }, ${orNever(type.effects.requirements)}${
      type.leftover === undefined ? "" : `, ${show(type.leftover)}`
    }>`;
  }
  if (type.kind === "function") {
    const fails = type.effects.failures.length === 0
      ? ""
      : ` fails ${type.effects.failures.join(" | ")}`;
    const withText = type.effects.requirements.length === 0
      ? ""
      : ` with ${type.effects.requirements.join(" | ")}`;
    return `(${type.parameters.map(show).join(", ")}) => ${
      show(type.result)
    }${fails}${withText} [${type.execution}]`;
  }
  return `layer provides ${
    type.provides.join(" | ")
  } [${type.acquisition.execution}]`;
}
