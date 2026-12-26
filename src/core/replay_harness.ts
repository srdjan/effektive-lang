// Pure deterministic TestClock / Random / Arbitrary replay harness generator.
//
// Reads checked project metadata and lowered ModuleIR declarations without any
// I/O and synthesizes a standalone Effect 4.1.2 TypeScript harness that:
// 1. Generates valid inputs via Effect `Arbitrary.schema(...)` with tight
//    interval and length bounds extracted directly from IR `where` predicates.
// 2. Runs pure and effectful exports under virtual `TestClock.layer()`,
//    `Random.withSeed(caseSeed)`, `Effect.scoped`, and deterministic seeded
//    service stubs (memoizing `readonly` methods by canonical arguments).
// 3. Verifies zero defects (`Cause.hasDies`), closed declared `fails` sets,
//    result `Schema.is(...)` conformance, and bit-for-bit deterministic replay
//    (`Equal.equals` + identical virtual elapsed milliseconds).

import type { CheckedProject } from "./check_project.ts";
import { moduleOfId, serviceOfCapability, tokenOfId } from "./ids.ts";
import {
  DURATION_ID,
  type ErrorDecl,
  type Expr,
  type FunctionDecl,
  INSTANT_ID,
  type MethodDecl,
  type ModuleIR,
  SCHEMA_ERROR_ID,
  SCHEMA_ISSUE_ID,
  SCOPE_CAPABILITY,
  type ServiceDecl,
  TIMEOUT_ERROR_ID,
  type Type,
  type TypeDecl,
} from "./ir.ts";
import {
  negateFiniteNumber,
  type Predicate,
  type Term,
  termKey,
} from "./predicates.ts";
import {
  bigInteger,
  emptyMap,
  emptySet,
  setFrom,
  stackValues,
} from "./runtime.ts";
import { parseJson, type Result } from "./source.ts";
import { compareText, isRecord } from "./util.ts";

export type ReplayHarnessOptions = {
  /** Deterministic base seed for Arbitrary sampling and Random.withSeed. Default: 1. */
  readonly seed?: number;
  /** Number of generated inputs per export. Default: 12. */
  readonly samples?: number;
  /** Maximum virtual-time steps per effect run. Default: 64. */
  readonly maxClockSteps?: number;
  /** Relative module import prefix for generated `.ts` files. Default: ".". */
  readonly modulePrefix?: string;
  /** Also run each service failure and the decoded inputs. Default: false. */
  readonly paths?: boolean;
  /** Run one export once, with the arguments of a case file. */
  readonly replayCase?: ReplayCase | undefined;
};

/** The case of `effektive test --case`: one export and its arguments. */
export type ReplayCase = {
  /** `<module>#<name>`. */
  readonly export: string;
  /** The text of the case file. Its `arguments` array holds the arguments. */
  readonly json: string;
  readonly argumentCount: number;
};

export type ReplayExportResult = {
  readonly module: string;
  readonly name: string;
  readonly execution: "pure" | "effect";
  readonly status: "pass" | "fail" | "skip";
  readonly samples: number;
  readonly passed: number;
  readonly expectedFailures: number;
  readonly replayed: boolean;
  readonly maxVirtualMs: number;
  readonly ambient: {
    readonly clock: boolean;
    readonly random: boolean;
  };
  readonly reason?: string;
  readonly failingSeed?: number;
  readonly failingInput?: unknown;
  /** The cases that `paths` added to a passing export. */
  readonly paths?: {
    readonly decoded?: {
      readonly samples: number;
      readonly successes: number;
    };
    readonly failures: readonly {
      readonly method: string;
      readonly error: string;
      readonly generated: boolean;
      /** The number of samples in which the failure occurred. */
      readonly samples: number;
      /** The number of samples in which the service recovered. */
      readonly recovered: number;
      /** The number of samples that reached the clock limit. */
      readonly unfinished: number;
    }[];
  };
  /** The added case that failed, such as `with decoded input`. */
  readonly failingPath?: string;
  /** Present for a case file. `failure` is the declared failure of the run. */
  readonly case?: { readonly failure?: string };
};

export type ReplayReport = {
  readonly seed: number;
  readonly samplesPerExport: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly results: readonly ReplayExportResult[];
};

export type GeneratedReplayHarness = {
  /** Standalone Effect 4.1.2 TypeScript source for the replay harness. */
  readonly code: string;
  /** Number of exported functions scheduled for execution. */
  readonly runnableCount: number;
  /** Number of exported functions skipped with a static reason. */
  readonly skippedCount: number;
  /** The reason that the export of `replayCase` cannot run. */
  readonly problem: string | undefined;
};

type WorldDecls = {
  readonly types: ReadonlyMap<string, TypeDecl>;
  readonly errors: ReadonlyMap<string, ErrorDecl>;
  readonly services: ReadonlyMap<string, ServiceDecl>;
  readonly recursiveTypes: ReadonlySet<string>;
};

const DEFAULT_SEED = 1;
const DEFAULT_SAMPLES = 12;
const DEFAULT_MAX_CLOCK_STEPS = 64;
/** The failures of one method in one run, before the service recovers. */
const FAILURE_BUDGET = 1000;
const SAFE_BOUND_MIN = -100_000;
const SAFE_BOUND_MAX = 100_000;

function isIdentChar(code: number): boolean {
  return (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95;
}

/** Writes each other character as `$<hex code>$`, so that two texts never share one identifier. */
function safeIdentifier(text: string): string {
  const out: string[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    out[out.length] = isIdentChar(code) ? ch : `$${code.toString(16)}$`;
  }
  return out.join("");
}

function collectWorld(modules: ReadonlyMap<string, ModuleIR>): WorldDecls {
  let types = emptyMap<string, TypeDecl>();
  let errors = emptyMap<string, ErrorDecl>();
  let services = emptyMap<string, ServiceDecl>();
  for (const name of [...modules.keys()].sort(compareText)) {
    const ir = modules.get(name);
    if (ir === undefined) continue;
    for (const d of ir.declarations) {
      if (d.kind === "type") types = types.set(d.id, d);
      else if (d.kind === "error") errors = errors.set(d.id, d);
      else if (d.kind === "service") services = services.set(d.id, d);
    }
    for (const imp of ir.imports) {
      for (const t of imp.types) {
        if (!types.has(t.id)) types = types.set(t.id, t);
      }
      for (const e of imp.errors) {
        if (!errors.has(e.id)) errors = errors.set(e.id, e);
      }
      for (const s of imp.services) {
        if (!services.has(s.id)) services = services.set(s.id, s);
      }
    }
  }
  const recursiveTypes = findRecursiveTypes(types);
  return {
    types: types,
    errors: errors,
    services: services,
    recursiveTypes: recursiveTypes,
  };
}

function directNamedRefs(type: Type, out: Set<string>): Set<string> {
  let acc = out;
  if (type.kind === "named") return acc.add(type.id);
  if (type.kind === "record") {
    for (const f of type.fields) acc = directNamedRefs(f.type, acc);
    return acc;
  }
  if (type.kind === "array" || type.kind === "option") {
    return directNamedRefs(type.element, acc);
  }
  if (type.kind === "tuple") {
    for (const el of type.elements) acc = directNamedRefs(el, acc);
    return acc;
  }
  if (type.kind === "union") {
    for (const m of type.members) acc = directNamedRefs(m, acc);
    return acc;
  }
  return acc;
}

function findRecursiveTypes(
  types: ReadonlyMap<string, TypeDecl>,
): ReadonlySet<string> {
  let recursive = emptySet<string>();
  for (const id of types.keys()) {
    const decl = types.get(id);
    if (decl === undefined) continue;
    const body = decl.definition.kind === "alias"
      ? decl.definition.type
      : decl.definition.base;
    const firstRefs = directNamedRefs(body, emptySet<string>());
    let seen = emptySet<string>();
    const stack: string[] = [...firstRefs];
    for (const cur of stackValues(stack)) {
      if (cur === id) {
        recursive = recursive.add(id);
        break;
      }
      if (seen.has(cur)) continue;
      seen = seen.add(cur);
      const nextDecl = types.get(cur);
      if (nextDecl === undefined) continue;
      const nextBody = nextDecl.definition.kind === "alias"
        ? nextDecl.definition.type
        : nextDecl.definition.base;
      for (const ref of directNamedRefs(nextBody, emptySet<string>())) {
        if (!seen.has(ref)) stack[stack.length] = ref;
      }
    }
  }
  return recursive;
}

function isSynthesizable(
  type: Type,
  world: WorldDecls,
  seen: ReadonlySet<string>,
): boolean {
  if (type.kind === "primitive") {
    return type.name !== "never";
  }
  if (type.kind === "literal") return true;
  if (type.kind === "named") {
    if (type.id === DURATION_ID || type.id === INSTANT_ID) return true;
    if (seen.has(type.id)) return true;
    const nextSeen = setFrom([...seen, type.id]);
    const decl = world.types.get(type.id);
    if (decl !== undefined) {
      const body = decl.definition.kind === "alias"
        ? decl.definition.type
        : decl.definition.base;
      return isSynthesizable(body, world, nextSeen);
    }
    const err = world.errors.get(type.id);
    if (err !== undefined) {
      return err.fields.every((f) => isSynthesizable(f.type, world, nextSeen));
    }
    return false;
  }
  if (type.kind === "record") {
    return type.fields.every((f) => isSynthesizable(f.type, world, seen));
  }
  if (type.kind === "array" || type.kind === "option") {
    return isSynthesizable(type.element, world, seen);
  }
  if (type.kind === "tuple") {
    return type.elements.every((el) => isSynthesizable(el, world, seen));
  }
  if (type.kind === "union") {
    return type.members.length > 0 &&
      type.members.every((m) => isSynthesizable(m, world, seen));
  }
  return false;
}

function clampSafe(value: bigint): number | undefined {
  if (
    value < bigInteger(SAFE_BOUND_MIN) || value > bigInteger(SAFE_BOUND_MAX)
  ) {
    return undefined;
  }
  return Number(value);
}

function extractBounds(predicate: Predicate): {
  readonly min: number | undefined;
  readonly minStrict: boolean;
  readonly max: number | undefined;
  readonly maxStrict: boolean;
  readonly minLen: number | undefined;
  readonly maxLen: number | undefined;
  readonly hasExtra: boolean;
} {
  let min: number | undefined;
  let minStrict = false;
  let max: number | undefined;
  let maxStrict = false;
  let minLen: number | undefined;
  let maxLen: number | undefined;
  let hasExtra = false;

  const stack: Predicate[] = [predicate];
  for (const item of stackValues(stack)) {
    if (item.kind === "constant") {
      if (!item.value) hasExtra = true;
      continue;
    }
    if (item.kind === "and") {
      for (const op of item.operands) stack[stack.length] = op;
      continue;
    }
    if (item.kind === "real-difference") {
      const num = Number(item.maximum);
      if (
        item.left.kind === "zero" && item.right.kind === "input" &&
        Number.isFinite(num)
      ) {
        const lower = num === 0 ? 0 : -num;
        if (
          min === undefined || lower > min ||
          (lower === min && item.strict && !minStrict)
        ) {
          min = lower;
          minStrict = item.strict;
        }
      } else if (
        item.left.kind === "input" && item.right.kind === "zero" &&
        Number.isFinite(num)
      ) {
        const upper = num;
        if (
          max === undefined || upper < max ||
          (upper === max && item.strict && !maxStrict)
        ) {
          max = upper;
          maxStrict = item.strict;
        }
      } else {
        hasExtra = true;
      }
      continue;
    }
    if (item.kind !== "difference") {
      hasExtra = true;
      continue;
    }
    const bound = bigInteger(item.maximum);
    if (item.left.kind === "zero" && item.right.kind === "input") {
      const lower = clampSafe(-bound);
      if (lower !== undefined) {
        if (min === undefined || lower > min) {
          min = lower;
          minStrict = false;
        }
      } else hasExtra = true;
    } else if (item.left.kind === "input" && item.right.kind === "zero") {
      const upper = clampSafe(bound);
      if (upper !== undefined) {
        if (max === undefined || upper < max) {
          max = upper;
          maxStrict = false;
        }
      } else hasExtra = true;
    } else if (
      item.left.kind === "zero" && item.right.kind === "length" &&
      item.right.path.length === 0
    ) {
      const lower = clampSafe(-bound);
      if (lower !== undefined && lower >= 0) {
        minLen = minLen === undefined ? lower : Math.max(minLen, lower);
      } else {
        hasExtra = true;
      }
    } else if (
      item.left.kind === "length" && item.left.path.length === 0 &&
      item.right.kind === "zero"
    ) {
      const upper = clampSafe(bound);
      if (upper !== undefined && upper >= 0) {
        maxLen = maxLen === undefined ? upper : Math.min(maxLen, upper);
      } else {
        hasExtra = true;
      }
    } else {
      hasExtra = true;
    }
  }
  return {
    min: min,
    minStrict: minStrict,
    max: max,
    maxStrict: maxStrict,
    minLen: minLen,
    maxLen: maxLen,
    hasExtra: hasExtra,
  };
}

type FieldHint = {
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly hints: readonly number[];
};

function extractRecordFieldHints(
  predicate: Predicate,
): ReadonlyMap<string, FieldHint> {
  let mins = emptyMap<string, number>();
  let maxs = emptyMap<string, number>();
  let hints = emptyMap<string, number[]>();

  function addHint(
    current: Map<string, number[]>,
    field: string,
    value: number,
  ): Map<string, number[]> {
    if (!Number.isFinite(value)) return current;
    const list = current.get(field) ?? [];
    list[list.length] = value;
    return current.set(field, list);
  }

  const stack: { readonly predicate: Predicate; readonly topLevel: boolean }[] =
    [
      { predicate: predicate, topLevel: true },
    ];
  for (const frame of stackValues(stack)) {
    const p = frame.predicate;
    const topLevel = frame.topLevel;
    if (p.kind === "and") {
      for (const op of p.operands) {
        stack[stack.length] = { predicate: op, topLevel: topLevel };
      }
      continue;
    }
    if (p.kind === "or") {
      for (const op of p.operands) {
        stack[stack.length] = { predicate: op, topLevel: false };
      }
      continue;
    }
    if (p.kind === "not") {
      stack[stack.length] = { predicate: p.operand, topLevel: false };
      continue;
    }
    if (p.kind === "difference") {
      const bound = bigInteger(p.maximum);
      if (
        p.left.kind === "zero" && p.right.kind === "field" &&
        p.right.path.length === 1
      ) {
        const lower = clampSafe(-bound);
        if (lower !== undefined) {
          const name = p.right.path[0];
          hints = addHint(hints, name, lower);
          if (topLevel) {
            const prev = mins.get(name);
            mins = mins.set(
              name,
              prev === undefined ? lower : Math.max(prev, lower),
            );
          }
        }
      } else if (
        p.left.kind === "field" && p.left.path.length === 1 &&
        p.right.kind === "zero"
      ) {
        const upper = clampSafe(bound);
        if (upper !== undefined) {
          const name = p.left.path[0];
          hints = addHint(hints, name, upper);
          if (topLevel) {
            const prev = maxs.get(name);
            maxs = maxs.set(
              name,
              prev === undefined ? upper : Math.min(prev, upper),
            );
          }
        }
      }
      continue;
    }
    if (p.kind === "real-difference") {
      const num = Number(p.maximum);
      if (!Number.isFinite(num)) continue;
      if (
        p.left.kind === "zero" && p.right.kind === "field" &&
        p.right.path.length === 1
      ) {
        const lower = num === 0 ? 0 : -num;
        const name = p.right.path[0];
        hints = addHint(hints, name, lower);
        if (topLevel) {
          const prev = mins.get(name);
          mins = mins.set(
            name,
            prev === undefined ? lower : Math.max(prev, lower),
          );
        }
      } else if (
        p.left.kind === "field" && p.left.path.length === 1 &&
        p.right.kind === "zero"
      ) {
        const name = p.left.path[0];
        hints = addHint(hints, name, num);
        if (topLevel) {
          const prev = maxs.get(name);
          maxs = maxs.set(
            name,
            prev === undefined ? num : Math.min(prev, num),
          );
        }
      }
    }
  }
  let out = emptyMap<string, FieldHint>();
  let names = emptySet<string>();
  for (const name of mins.keys()) names = names.add(name);
  for (const name of maxs.keys()) names = names.add(name);
  for (const name of hints.keys()) names = names.add(name);
  for (const name of names) {
    out = out.set(name, {
      min: mins.get(name),
      max: maxs.get(name),
      hints: hints.get(name) ?? [],
    });
  }
  return out;
}

function collectRealTermsJs(
  predicate: Predicate,
  out: Map<string, Term>,
): Map<string, Term> {
  let result = out;
  if (predicate.kind === "real-difference") {
    if (predicate.left.kind !== "zero") {
      result = result.set(termKey(predicate.left), predicate.left);
    }
    if (predicate.right.kind !== "zero") {
      result = result.set(termKey(predicate.right), predicate.right);
    }
    return result;
  }
  if (predicate.kind === "not") {
    return collectRealTermsJs(predicate.operand, result);
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    for (const op of predicate.operands) {
      result = collectRealTermsJs(op, result);
    }
  }
  return result;
}

function emitTermJs(term: Term, rootVar: string): string {
  if (term.kind === "zero") return "0";
  if (term.kind === "input") return rootVar;
  if (term.kind === "field") {
    return `${rootVar}${
      term.path.map((seg) => `[${JSON.stringify(seg)}]`).join("")
    }`;
  }
  const target = term.path.length === 0
    ? rootVar
    : `${rootVar}${
      term.path.map((seg) => `[${JSON.stringify(seg)}]`).join("")
    }`;
  return `${target}.length`;
}

function emitPredicateJs(predicate: Predicate, rootVar: string): string {
  if (predicate.kind === "constant") {
    return predicate.value ? "true" : "false";
  }
  if (predicate.kind === "not") {
    return `!(${emitPredicateJs(predicate.operand, rootVar)})`;
  }
  if (predicate.kind === "and") {
    return predicate.operands.length === 0
      ? "true"
      : `(${
        predicate.operands.map((op) => emitPredicateJs(op, rootVar)).join(
          " && ",
        )
      })`;
  }
  if (predicate.kind === "or") {
    return predicate.operands.length === 0
      ? "false"
      : `(${
        predicate.operands.map((op) => emitPredicateJs(op, rootVar)).join(
          " || ",
        )
      })`;
  }
  if (predicate.kind === "equals-literal") {
    const target = predicate.path.length === 0
      ? rootVar
      : `${rootVar}${
        predicate.path.map((seg) => `[${JSON.stringify(seg)}]`).join("")
      }`;
    return `(${target} === ${JSON.stringify(predicate.value)})`;
  }
  if (predicate.kind === "real-difference") {
    if (predicate.right.kind === "zero") {
      const op = predicate.strict ? "<" : "<=";
      return `(${
        emitTermJs(predicate.left, rootVar)
      } ${op} ${predicate.maximum})`;
    }
    if (predicate.left.kind === "zero") {
      const op = predicate.strict ? ">" : ">=";
      return `(${emitTermJs(predicate.right, rootVar)} ${op} ${
        negateFiniteNumber(predicate.maximum)
      })`;
    }
    const op = predicate.strict ? "<" : "<=";
    return `(${emitTermJs(predicate.left, rootVar)} ${op} ${
      emitTermJs(predicate.right, rootVar)
    })`;
  }
  const left = emitTermJs(predicate.left, rootVar);
  const right = emitTermJs(predicate.right, rootVar);
  const max = Number(predicate.maximum);
  if (predicate.right.kind === "zero") return `(${left} <= ${max})`;
  if (predicate.left.kind === "zero") return `(${right} >= ${-max})`;
  return `(${left} - ${right} <= ${max})`;
}

function emitFilterPredicateJs(predicate: Predicate, rootVar: string): string {
  const realTerms = collectRealTermsJs(predicate, emptyMap<string, Term>());
  const core = emitPredicateJs(predicate, rootVar);
  if (realTerms.size === 0) return core;
  const guards = [...realTerms.keys()].sort(compareText).map((key) => {
    const term = realTerms.get(key);
    return term === undefined
      ? "true"
      : `Number.isFinite(${emitTermJs(term, rootVar)})`;
  });
  return `(${guards.join(" && ")} && ${core})`;
}

function resolveNumericOrLengthBase(
  type: Type,
  world: WorldDecls,
  seen: ReadonlySet<string>,
): "int" | "number" | "string" | "array" | "other" {
  if (type.kind === "primitive") {
    if (type.name === "int") return "int";
    if (type.name === "number") return "number";
    if (type.name === "string") return "string";
    return "other";
  }
  if (type.kind === "array") return "array";
  if (type.kind === "named") {
    if (type.id === DURATION_ID || type.id === INSTANT_ID) return "int";
    if (seen.has(type.id)) return "other";
    const decl = world.types.get(type.id);
    if (decl === undefined) return "other";
    const next = decl.definition.kind === "alias"
      ? decl.definition.type
      : decl.definition.base;
    return resolveNumericOrLengthBase(next, world, setFrom([...seen, type.id]));
  }
  return "other";
}

function applyPredicateChecks(
  baseExpr: string,
  baseKind: "int" | "number" | "string" | "array" | "other",
  predicate: Predicate,
  label: string,
  predicateMessage: string | undefined,
): string {
  const bounds = extractBounds(predicate);
  const checks: string[] = [];
  if (baseKind === "int" || baseKind === "number") {
    if (
      bounds.min !== undefined && bounds.max !== undefined &&
      !bounds.minStrict && !bounds.maxStrict
    ) {
      checks[checks.length] =
        `Schema.isBetween({ minimum: ${bounds.min}, maximum: ${bounds.max} })`;
    } else {
      if (bounds.min !== undefined) {
        checks[checks.length] = bounds.minStrict
          ? `Schema.isGreaterThan(${bounds.min})`
          : `Schema.isGreaterThanOrEqualTo(${bounds.min})`;
      }
      if (bounds.max !== undefined) {
        checks[checks.length] = bounds.maxStrict
          ? `Schema.isLessThan(${bounds.max})`
          : `Schema.isLessThanOrEqualTo(${bounds.max})`;
      }
    }
  } else if (baseKind === "string" || baseKind === "array") {
    if (bounds.minLen !== undefined) {
      checks[checks.length] = `Schema.isMinLength(${bounds.minLen})`;
    }
    if (bounds.maxLen !== undefined) {
      checks[checks.length] = `Schema.isMaxLength(${bounds.maxLen})`;
    }
  }
  if (bounds.hasExtra || checks.length === 0) {
    checks[checks.length] = `Schema.makeFilter(($v: any) => ${
      emitFilterPredicateJs(predicate, "$v")
    } || ${JSON.stringify(predicateMessage ?? `expected ${label}`)})`;
  }
  return `${baseExpr}.check(${checks.join(", ")})`;
}

type SchemaEmitter = {
  readonly expr: (type: Type, forArbitrary: boolean) => string;
  readonly definitions: () => readonly string[];
};

function createSchemaEmitter(world: WorldDecls): SchemaEmitter {
  const defs: string[] = [];
  let emittedRec = emptySet<string>();

  function recName(id: string, forArbitrary: boolean): string {
    return `$S_${forArbitrary ? "arb" : "chk"}_${safeIdentifier(id)}`;
  }

  function emitType(type: Type, forArbitrary: boolean): string {
    if (type.kind === "primitive") {
      if (type.name === "string") return "Schema.String";
      if (type.name === "boolean") return "Schema.Boolean";
      if (type.name === "int") return "Schema.Int";
      if (type.name === "number") return "Schema.Finite";
      if (type.name === "unit") return "Schema.Undefined";
      if (type.name === "unknown") {
        return forArbitrary
          ? "Schema.Union([Schema.String, Schema.Int, Schema.Boolean])"
          : "Schema.Unknown";
      }
      return "Schema.Never";
    }
    if (type.kind === "literal") {
      return `Schema.Literal(${JSON.stringify(type.value)})`;
    }
    if (type.kind === "named") {
      if (type.id === DURATION_ID) {
        return forArbitrary
          ? "Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60000 }))"
          : "Schema.Int";
      }
      if (type.id === INSTANT_ID) {
        return forArbitrary
          ? "Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2000000000000 }))"
          : "Schema.Int";
      }
      if (world.recursiveTypes.has(type.id)) {
        const key = `${forArbitrary ? "arb" : "chk"}:${type.id}`;
        const name = recName(type.id, forArbitrary);
        if (!emittedRec.has(key)) {
          emittedRec = emittedRec.add(key);
          const decl = world.types.get(type.id);
          if (decl !== undefined) {
            const inner = emitTypeDecl(decl, forArbitrary);
            defs[defs.length] =
              `const ${name}: Schema.Top = Schema.suspend((): Schema.Top => ${inner});`;
          }
        }
        return name;
      }
      const decl = world.types.get(type.id);
      if (decl !== undefined) {
        return emitTypeDecl(decl, forArbitrary);
      }
      const err = world.errors.get(type.id);
      if (err !== undefined) {
        return emitTaggedRecord(
          tokenOfId(err.id),
          err.fields,
          forArbitrary,
          undefined,
        );
      }
      return "Schema.Unknown";
    }
    if (type.kind === "record") {
      const fields = type.fields.map((f) => {
        const inner = emitType(f.type, forArbitrary);
        const value = f.optional ? `Schema.optionalKey(${inner})` : inner;
        return `${JSON.stringify(f.name)}: ${value}`;
      });
      return `Schema.Struct({ ${fields.join(", ")} })`;
    }
    if (type.kind === "array") {
      const elem = emitType(type.element, forArbitrary);
      return forArbitrary
        ? `Schema.Array(${elem}).check(Schema.isMaxLength(6))`
        : `Schema.Array(${elem})`;
    }
    if (type.kind === "tuple") {
      return `Schema.Tuple([${
        type.elements.map((e) => emitType(e, forArbitrary)).join(", ")
      }])`;
    }
    if (type.kind === "option") {
      return `Schema.Option(${emitType(type.element, forArbitrary)})`;
    }
    if (type.kind === "union") {
      return `Schema.Union([${
        type.members.map((m) => emitType(m, forArbitrary)).join(", ")
      }])`;
    }
    return "Schema.Unknown";
  }

  function tightenFieldForArbitrary(
    fieldType: Type,
    hint: FieldHint | undefined,
  ): string {
    const base = emitType(fieldType, true);
    if (hint === undefined) return base;
    const kind = resolveNumericOrLengthBase(
      fieldType,
      world,
      emptySet<string>(),
    );
    if (kind !== "int" && kind !== "number") return base;
    let lo = hint.min;
    let hi = hint.max;
    if (lo === undefined || hi === undefined) {
      if (hint.hints.length > 0) {
        let minH = hint.hints[0];
        let maxH = hint.hints[0];
        for (const h of hint.hints) {
          if (h < minH) minH = h;
          if (h > maxH) maxH = h;
        }
        const pad = Math.max(50, Math.abs(maxH - minH) + 50);
        if (lo === undefined) lo = hi !== undefined ? hi - pad : minH - pad;
        if (hi === undefined) {
          hi = lo !== undefined ? Math.max(lo, maxH) + pad : maxH + pad;
        }
      }
    }
    if (lo === undefined || hi === undefined || lo > hi) return base;
    const clampedLo = kind === "int" ? Math.ceil(lo) : lo;
    const clampedHi = kind === "int" ? Math.floor(hi) : hi;
    if (clampedLo > clampedHi) return base;
    return `${base}.check(Schema.isBetween({ minimum: ${clampedLo}, maximum: ${clampedHi} }))`;
  }

  function emitRecordFields(
    fields: readonly {
      readonly name: string;
      readonly type: Type;
      readonly optional: boolean;
    }[],
    forArbitrary: boolean,
    fieldHints: ReadonlyMap<string, FieldHint> | undefined,
  ): string[] {
    return fields.map((f) => {
      const inner = forArbitrary && fieldHints !== undefined && !f.optional
        ? tightenFieldForArbitrary(f.type, fieldHints.get(f.name))
        : emitType(f.type, forArbitrary);
      const value = f.optional ? `Schema.optionalKey(${inner})` : inner;
      return `${JSON.stringify(f.name)}: ${value}`;
    });
  }

  function emitTaggedRecord(
    tag: string,
    fields: readonly {
      readonly name: string;
      readonly type: Type;
      readonly optional: boolean;
    }[],
    forArbitrary: boolean,
    fieldHints: ReadonlyMap<string, FieldHint> | undefined,
  ): string {
    const rendered = emitRecordFields(fields, forArbitrary, fieldHints);
    return `Schema.TaggedStruct(${JSON.stringify(tag)}, { ${
      rendered.join(", ")
    } })`;
  }

  function emitTypeDecl(decl: TypeDecl, forArbitrary: boolean): string {
    if (decl.definition.kind === "alias") {
      return emitType(decl.definition.type, forArbitrary);
    }
    const base = decl.definition.base;
    const baseKind = resolveNumericOrLengthBase(
      base,
      world,
      emptySet<string>(),
    );
    const fieldHints = forArbitrary && decl.predicate !== undefined &&
        base.kind === "record"
      ? extractRecordFieldHints(decl.predicate)
      : undefined;
    let inner: string;
    if (decl.definition.tagged && base.kind === "record") {
      const tag = tokenOfId(decl.id);
      inner = emitTaggedRecord(tag, base.fields, forArbitrary, fieldHints);
    } else if (base.kind === "record" && fieldHints !== undefined) {
      inner = `Schema.Struct({ ${
        emitRecordFields(base.fields, forArbitrary, fieldHints).join(", ")
      } })`;
    } else if (
      decl.predicate !== undefined &&
      base.kind === "named" &&
      (base.id === DURATION_ID || base.id === INSTANT_ID)
    ) {
      // Let the type's own predicate drive the bounds rather than clamping Duration twice.
      inner = "Schema.Int";
    } else if (
      decl.predicate !== undefined && base.kind === "array" && forArbitrary
    ) {
      inner = `Schema.Array(${emitType(base.element, forArbitrary)})`;
    } else {
      inner = emitType(base, forArbitrary);
    }
    if (decl.predicate !== undefined) {
      inner = applyPredicateChecks(
        inner,
        baseKind,
        decl.predicate,
        decl.name,
        decl.predicateMessage,
      );
    }
    if (decl.definition.secret) {
      return `Schema.RedactedFromValue(${inner})`;
    }
    return inner;
  }

  return {
    expr: emitType,
    definitions: () => defs,
  };
}

function errorTagOf(errorId: string): string {
  if (errorId === SCHEMA_ERROR_ID) return "SchemaError";
  if (errorId === SCHEMA_ISSUE_ID) return "SchemaIssue";
  if (errorId === TIMEOUT_ERROR_ID) return "TimeoutError";
  return tokenOfId(errorId);
}

type ExportSpec = {
  readonly module: string;
  readonly fn: FunctionDecl;
  readonly clock: boolean;
  readonly random: boolean;
  readonly usesScope: boolean;
  readonly requiredServices: readonly ServiceDecl[];
  readonly skipReason?: string;
};

function classifyExport(
  moduleName: string,
  fn: FunctionDecl,
  world: WorldDecls,
  checked: Pick<CheckedProject, "modules">,
): ExportSpec {
  const mod = checked.modules.get(moduleName);
  const usage = mod?.ambient.get(fn.id);
  const clock = usage !== undefined && usage.clock.length > 0;
  const random = usage !== undefined && usage.random.length > 0;
  const usesScope = fn.type.effects.requirements.includes(SCOPE_CAPABILITY);

  for (const param of fn.parameters) {
    if (!isSynthesizable(param.type, world, emptySet<string>())) {
      return {
        module: moduleName,
        fn: fn,
        clock: clock,
        random: random,
        usesScope: usesScope,
        requiredServices: [],
        skipReason: `parameter \`${param.name}\` has non-data type`,
      };
    }
  }
  if (!isSynthesizable(fn.type.result, world, emptySet<string>())) {
    return {
      module: moduleName,
      fn: fn,
      clock: clock,
      random: random,
      usesScope: usesScope,
      requiredServices: [],
      skipReason: "result has non-data type",
    };
  }

  let serviceIds = emptySet<string>();
  for (const cap of fn.type.effects.requirements) {
    if (cap === SCOPE_CAPABILITY) continue;
    const svcId = serviceOfCapability(cap);
    if (svcId !== undefined) serviceIds = serviceIds.add(svcId);
  }
  const requiredServices: ServiceDecl[] = [];
  for (const svcId of [...serviceIds].sort(compareText)) {
    const svc = world.services.get(svcId);
    if (svc === undefined) {
      return {
        module: moduleName,
        fn: fn,
        clock: clock,
        random: random,
        usesScope: usesScope,
        requiredServices: [],
        skipReason: `unknown service ${svcId}`,
      };
    }
    const methods = svc.methods.filter((method) =>
      fn.type.effects.requirements.includes(method.id)
    );
    for (const method of methods) {
      if (!isSynthesizable(method.type.result, world, emptySet<string>())) {
        return {
          module: moduleName,
          fn: fn,
          clock: clock,
          random: random,
          usesScope: usesScope,
          requiredServices: [],
          skipReason:
            `service method \`${svc.name}.${method.name}\` returns non-data type`,
        };
      }
    }
    requiredServices[requiredServices.length] = { ...svc, methods: methods };
  }

  return {
    module: moduleName,
    fn: fn,
    clock: clock,
    random: random,
    usesScope: usesScope,
    requiredServices: requiredServices,
  };
}

/** The reason that the export of `replayCase` cannot run, or undefined. */
function replayCaseProblem(
  replayCase: ReplayCase,
  spec: ExportSpec | undefined,
): string | undefined {
  const name = `\`${replayCase.export}\``;
  if (spec === undefined) return `${name} is not an exported function`;
  if (spec.skipReason !== undefined) {
    return `${name} cannot run: ${spec.skipReason}`;
  }
  const expected = spec.fn.parameters.length;
  if (expected === replayCase.argumentCount) return undefined;
  const word = expected === 1 ? "argument" : "arguments";
  return `${name} takes ${expected} ${word}, but the case has ${replayCase.argumentCount}`;
}

function emitMethodStub(
  method: MethodDecl,
  emitter: SchemaEmitter,
): string {
  const resultSchema = emitter.expr(method.type.result, true);
  if (
    method.type.result.kind === "primitive" &&
    method.type.result.name === "unit"
  ) {
    return `${JSON.stringify(method.name)}: () => Effect.void`;
  }
  if (method.replayability === "readonly") {
    return `${JSON.stringify(method.name)}: (...input: readonly unknown[]) => {
      const args = [${JSON.stringify(method.id)}, ...input];
      const found = memo.find((entry) => Equal.equals(entry[0], args));
      if (found !== undefined) {
        return Effect.succeed(found[1] as never);
      }
      const value = drawOne(${resultSchema}, seed + (callIdx++));
      memo.push([args, value]);
      return Effect.succeed(value as never);
    }`;
  }
  return `${
    JSON.stringify(method.name)
  }: () => Effect.sync(() => drawOne(${resultSchema}, seed + (callIdx++)) as never)`;
}

function isSchemaDecode(
  node: unknown,
): node is Extract<Expr, { readonly kind: "schema-decode" }> {
  return isRecord(node) && node.kind === "schema-decode";
}

/**
 * The encoded type of the schema that decodes `parameter`, when each direct
 * `schema-decode` of it in `body` uses the same schema type.
 */
function decodedInputType(body: Expr, parameter: string): Type | undefined {
  let found: Type | undefined;
  let key: string | undefined;
  const stack: unknown[] = [body];
  for (const node of stackValues(stack)) {
    if (typeof node !== "object" || node === null) continue;
    for (const child of Object.values(node)) stack[stack.length] = child;
    if (
      !isSchemaDecode(node) || node.input.kind !== "reference" ||
      node.input.target !== parameter
    ) continue;
    const schema = node.schema.type;
    if (schema.kind !== "schema") return undefined;
    const text = JSON.stringify(schema);
    if (key !== undefined && key !== text) return undefined;
    key = text;
    found = schema.encoded;
  }
  return found;
}

function moduleImportPath(prefix: string, moduleName: string): string {
  const clean = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return `${clean}/${moduleName}.ts`;
}

/**
 * Generates a standalone Effect 4.1.2 deterministic replay & property harness
 * for all exported functions of `modules`.
 */
export function generateReplayHarness(
  checked: Pick<CheckedProject, "modules">,
  modules: ReadonlyMap<string, ModuleIR>,
  options: ReplayHarnessOptions | undefined,
): GeneratedReplayHarness {
  const resolved = options ?? {};
  const seed = resolved.seed ?? DEFAULT_SEED;
  const replayCase = resolved.replayCase;
  const samples = replayCase === undefined
    ? resolved.samples ?? DEFAULT_SAMPLES
    : 1;
  const maxClockSteps = resolved.maxClockSteps ?? DEFAULT_MAX_CLOCK_STEPS;
  const modulePrefix = resolved.modulePrefix ?? ".";

  const world = collectWorld(modules);
  const emitter = createSchemaEmitter(world);
  const moduleNames = [...modules.keys()].sort(compareText);
  const specs: ExportSpec[] = [];
  let importedModules = emptySet<string>();

  for (const modName of moduleNames) {
    const ir = modules.get(modName);
    if (ir === undefined) continue;
    const exportSet = setFrom<string>(ir.exports);
    const fns = ir.declarations
      .filter((d): d is FunctionDecl =>
        d.kind === "function" && exportSet.has(d.id)
      )
      .sort((a, b) => compareText(a.name, b.name));
    for (const fn of fns) {
      if (
        replayCase !== undefined &&
        `${modName}#${fn.name}` !== replayCase.export
      ) continue;
      const spec = classifyExport(modName, fn, world, checked);
      specs[specs.length] = spec;
      if (spec.skipReason === undefined) {
        importedModules = importedModules.add(modName);
        for (const svc of spec.requiredServices) {
          const owner = moduleOfId(svc.id);
          if (owner !== undefined) importedModules = importedModules.add(owner);
        }
      }
    }
  }

  const modAlias = (name: string): string => `$M_${safeIdentifier(name)}`;
  const caseBlocks: string[] = [];
  let runnableCount = 0;
  let skippedCount = 0;

  for (const spec of specs) {
    const ambientLit = `{ clock: ${spec.clock}, random: ${spec.random} }`;
    if (spec.skipReason !== undefined) {
      skippedCount = skippedCount + 1;
      caseBlocks[caseBlocks.length] = `  results.push({
    module: ${JSON.stringify(spec.module)},
    name: ${JSON.stringify(spec.fn.name)},
    execution: ${JSON.stringify(spec.fn.type.execution)},
    status: "skip",
    samples: 0,
    passed: 0,
    expectedFailures: 0,
    replayed: false,
    maxVirtualMs: 0,
    ambient: ${ambientLit},
    reason: ${JSON.stringify(spec.skipReason)},
  });`;
      continue;
    }

    runnableCount = runnableCount + 1;
    const fnRef = `${modAlias(spec.module)}.${spec.fn.name}`;
    // Sampling needs the generator schemas. A given argument needs the check.
    const paramSchemas = spec.fn.parameters.map((p) =>
      emitter.expr(p.type, replayCase === undefined)
    );
    const resultSchema = emitter.expr(spec.fn.type.result, false);
    const allowedFailures = JSON.stringify(
      spec.fn.type.effects.failures.map(errorTagOf),
    );
    const sampleCount = spec.fn.parameters.length === 0 && !spec.random &&
        spec.requiredServices.length === 0
      ? 1
      : samples;

    let layerExpr = "Layer.empty";
    if (spec.requiredServices.length > 0) {
      const stubLayers = spec.requiredServices.map((svc) => {
        const owner = moduleOfId(svc.id) ?? spec.module;
        const methods = svc.methods.map((m) => emitMethodStub(m, emitter));
        return `Layer.succeed(${modAlias(owner)}.${svc.name}, withFault(${
          JSON.stringify(svc.id)
        }, { ${methods.join(", ")} }, fault) as never)`;
      });
      layerExpr = stubLayers.length === 1
        ? stubLayers[0]
        : `Layer.mergeAll(${stubLayers.join(", ")})`;
    }

    const tupleExpr = replayCase !== undefined || paramSchemas.length === 0
      ? "null"
      : `Schema.Tuple([${paramSchemas.join(", ")}])`;

    const buildLayerFn = spec.requiredServices.length === 0
      ? "(_seed: number) => Layer.empty"
      : `(seed: number, fault: Fault | undefined) => {
        const memo: Array<readonly [readonly unknown[], unknown]> = [];
        let callIdx = 1;
        return ${layerExpr};
      }`;

    let givenField = "";
    if (replayCase !== undefined) {
      const parameters = spec.fn.parameters.map((p, index) =>
        `[${JSON.stringify(p.name)}, ${paramSchemas[index]}]`
      );
      // `JSON.parse` keeps a `__proto__` key, which an object literal does not.
      givenField = `
    given: { args: JSON.parse(${
        JSON.stringify(replayCase.json)
      }).arguments, parameters: [${parameters.join(", ")}] },`;
    }

    let pathsField = "";
    if (resolved.paths) {
      const decodedTypes = spec.fn.parameters.map((p) => {
        if (p.type.kind !== "primitive" || p.type.name !== "unknown") {
          return undefined;
        }
        const encoded = decodedInputType(spec.fn.body, p.id);
        return encoded !== undefined &&
            isSynthesizable(encoded, world, emptySet<string>())
          ? encoded
          : undefined;
      });
      const decodedSchema = decodedTypes.some((type) => type !== undefined)
        ? `Schema.Tuple([${
          spec.fn.parameters.map((p, index) =>
            emitter.expr(decodedTypes[index] ?? p.type, true)
          ).join(", ")
        }])`
        : "null";
      const failures: string[] = [];
      for (const svc of spec.requiredServices) {
        for (const method of svc.methods) {
          for (const errorId of method.type.effects.failures) {
            const error = world.errors.get(errorId);
            const owner = moduleOfId(errorId);
            let make = "null";
            if (
              error !== undefined && owner !== undefined &&
              modules.has(owner) &&
              error.fields.every((f) =>
                isSynthesizable(f.type, world, emptySet<string>())
              )
            ) {
              importedModules = importedModules.add(owner);
              make = `(seed: number) => new ${
                modAlias(owner)
              }.${error.name}(drawOne(${
                emitter.expr({ kind: "record", fields: error.fields }, true)
              }, seed) as never)`;
            }
            failures[failures.length] = `{ service: ${
              JSON.stringify(svc.id)
            }, name: ${JSON.stringify(method.name)}, method: ${
              JSON.stringify(`${svc.name}.${method.name}`)
            }, error: ${
              JSON.stringify(error?.name ?? errorTagOf(errorId))
            }, make: ${make} }`;
          }
        }
      }
      pathsField = `
    paths: { decodedSchema: ${decodedSchema}, failures: [${
        failures.join(", ")
      }] },`;
    }

    caseBlocks[caseBlocks.length] = `  results.push(await runExport({
    module: ${JSON.stringify(spec.module)},
    name: ${JSON.stringify(spec.fn.name)},
    execution: ${JSON.stringify(spec.fn.type.execution)},
    fn: (${fnRef}) as (...args: readonly unknown[]) => unknown,
    argsSchema: ${tupleExpr},
    resultSchema: ${resultSchema},
    allowedFailures: new Set<string>(${allowedFailures}),
    usesScope: ${spec.usesScope},
    makeLayer: ${buildLayerFn},
    sampleCount: ${sampleCount},
    baseSeed: BASE_SEED,
    ambient: ${ambientLit},${givenField}${pathsField}
  }));`;
  }

  const imports: string[] = [
    'import { Arbitrary, Cause, Clock, Effect, Equal, Exit, Fiber, Layer, Option, Random, Schema } from "effect";',
    'import { TestClock } from "effect/testing";',
  ];
  for (const modName of [...importedModules].sort(compareText)) {
    imports[imports.length] = `import * as ${modAlias(modName)} from ${
      JSON.stringify(moduleImportPath(modulePrefix, modName))
    };`;
  }

  const schemaDefs = emitter.definitions();
  const lines: string[] = [
    "// Generated by `effektive test` — deterministic TestClock / Random / Arbitrary replay harness.",
    ...imports,
    "",
    `const BASE_SEED = ${seed};`,
    `const SAMPLES_PER_EXPORT = ${samples};`,
    `const MAX_CLOCK_STEPS = ${maxClockSteps};`,
    `const FAILURE_BUDGET = ${FAILURE_BUDGET};`,
    'const HARNESS_DIRECTORY = new URL(".", import.meta.url).href;',
    "",
    ...schemaDefs,
    schemaDefs.length > 0 ? "" : "",
    `function drawOne(schema: Schema.Top, seed: number): unknown {
  const arb = Arbitrary.schema(schema as never);
  const drawn = Effect.runSync(Arbitrary.sampleEffect(arb, { count: 1, seed }));
  return drawn[0];
}

function drawSamples(schema: Schema.Top | null, count: number, seed: number): readonly (readonly unknown[])[] {
  if (schema === null) {
    return Array.from({ length: count }, () => []);
  }
  const arb = Arbitrary.schema(schema as never);
  return Effect.runSync(Arbitrary.sampleEffect(arb, { count, seed })) as readonly (readonly unknown[])[];
}

function errorTagOf(err: unknown): string {
  if (err !== null && typeof err === "object" && "_tag" in err && typeof (err as { readonly _tag: unknown })._tag === "string") {
    return (err as { readonly _tag: string })._tag;
  }
  return typeof err;
}

type RunOutcome =
  | { readonly kind: "ok"; readonly value: unknown; readonly virtualMs: number }
  | { readonly kind: "fail"; readonly error: unknown; readonly tag: string; readonly virtualMs: number }
  | { readonly kind: "defect"; readonly message: string; readonly virtualMs: number; readonly unfinished?: true };

/** The one method that fails in a run, and the number of its calls. */
type Fault = {
  readonly service: string;
  readonly method: string;
  readonly error: unknown;
  calls: number;
};

type Methods = Readonly<Record<string, (...input: readonly unknown[]) => Effect.Effect<unknown, unknown>>>;

/** Fails the selected method until the budget is used. Then the normal stub runs again. */
function withFault(service: string, methods: Methods, fault: Fault | undefined): Methods {
  if (fault === undefined || fault.service !== service) return methods;
  const stub = methods[fault.method]!;
  return {
    ...methods,
    [fault.method]: (...input: readonly unknown[]) =>
      Effect.suspend(() => {
        fault.calls += 1;
        return fault.calls > FAILURE_BUDGET ? stub(...input) : Effect.fail(fault.error);
      }),
  };
}

/** The text of a defect, without the frames of dependencies and the directory of the harness. */
function defectText(cause: Cause.Cause<unknown>): string {
  return Cause.pretty(cause)
    .replaceAll(HARNESS_DIRECTORY, "")
    .split("\\n")
    .filter((line) => !(line.startsWith("    at ") && (line.includes("/npm/registry.npmjs.org/") || line.includes("/node_modules/"))))
    .join("\\n");
}

/** The reason that a run breaks the contract of the export, or undefined. */
function brokenContract(
  out: RunOutcome,
  allowedFailures: ReadonlySet<string>,
  checkResult: (value: unknown) => boolean,
): string | undefined {
  if (out.kind === "defect") return \`defect: \${out.message}\`;
  if (out.kind === "fail") {
    return allowedFailures.has(out.tag) ? undefined : \`undeclared failure tag \${out.tag}\`;
  }
  return checkResult(out.value) ? undefined : "result violated declared Schema contract";
}

async function runOnce(
  execution: "pure" | "effect",
  fn: (...args: readonly unknown[]) => unknown,
  args: readonly unknown[],
  caseSeed: number,
  usesScope: boolean,
  makeLayer: (seed: number, fault: Fault | undefined) => Layer.Layer<never, never, never>,
  fault: Fault | undefined,
): Promise<RunOutcome> {
  if (execution === "pure") {
    try {
      const value = fn(...args);
      return { kind: "ok", value, virtualMs: 0 };
    } catch (e) {
      return { kind: "defect", message: e instanceof Error ? e.message : String(e), virtualMs: 0 };
    }
  }
  const program = Effect.gen(function* () {
    const startMs = yield* Clock.currentTimeMillis;
    const raw = fn(...args) as Effect.Effect<unknown, unknown, unknown>;
    const scoped = usesScope ? Effect.scoped(raw) : raw;
    const provided = scoped.pipe(
      Effect.provide(makeLayer(caseSeed, fault) as never),
      Random.withSeed(caseSeed),
    ) as Effect.Effect<unknown, unknown, never>;
    const fiber = yield* Effect.forkChild(
      Effect.flatMap(Effect.exit(provided), (exit) =>
        Effect.map(Clock.currentTimeMillis, (doneMs) => ({ exit, doneMs }))
      ),
    );
    let step = 1;
    for (let i = 0; i < MAX_CLOCK_STEPS; i++) {
      yield* Effect.yieldNow;
      if (fiber.pollUnsafe() !== undefined) break;
      yield* TestClock.adjust(step);
      yield* Effect.yieldNow;
      step = Math.min(step * 2, 60_000_000);
    }
    const polled = fiber.pollUnsafe();
    if (polled === undefined) {
      yield* Fiber.interrupt(fiber);
      const endMs = yield* Clock.currentTimeMillis;
      return {
        kind: "defect" as const,
        message: \`effect did not complete within \${MAX_CLOCK_STEPS} virtual clock steps\`,
        virtualMs: endMs - startMs,
        unfinished: true as const,
      };
    }
    const { exit, doneMs } = yield* Fiber.join(fiber);
    const virtualMs = doneMs - startMs;
    if (Exit.isSuccess(exit)) {
      return { kind: "ok" as const, value: exit.value, virtualMs };
    }
    if (Cause.hasDies(exit.cause)) {
      return { kind: "defect" as const, message: defectText(exit.cause), virtualMs };
    }
    const found = Cause.findErrorOption(exit.cause);
    if (Option.isSome(found)) {
      return { kind: "fail" as const, error: found.value, tag: errorTagOf(found.value), virtualMs };
    }
    return { kind: "defect" as const, message: defectText(exit.cause), virtualMs };
  }).pipe(Effect.scoped, Effect.provide(TestClock.layer()));
  return await Effect.runPromise(program);
}

function safeJsonValue(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

async function runExport(spec: {
  readonly module: string;
  readonly name: string;
  readonly execution: "pure" | "effect";
  readonly fn: (...args: readonly unknown[]) => unknown;
  readonly argsSchema: Schema.Top | null;
  readonly resultSchema: Schema.Top;
  readonly allowedFailures: ReadonlySet<string>;
  readonly usesScope: boolean;
  readonly makeLayer: (seed: number, fault: Fault | undefined) => Layer.Layer<never, never, never>;
  readonly sampleCount: number;
  readonly baseSeed: number;
  readonly ambient: { readonly clock: boolean; readonly random: boolean };
  readonly given?: {
    readonly args: readonly unknown[];
    readonly parameters: readonly (readonly [string, Schema.Top])[];
  };
  readonly paths?: {
    readonly decodedSchema: Schema.Top | null;
    readonly failures: readonly {
      readonly service: string;
      readonly name: string;
      readonly method: string;
      readonly error: string;
      readonly make: ((seed: number) => unknown) | null;
    }[];
  };
}) {
  let sampled: readonly (readonly unknown[])[];
  try {
    sampled = spec.given === undefined
      ? drawSamples(spec.argsSchema, spec.sampleCount, spec.baseSeed)
      : [spec.given.args];
  } catch (e) {
    return {
      module: spec.module,
      name: spec.name,
      execution: spec.execution,
      status: "skip" as const,
      samples: 0,
      passed: 0,
      expectedFailures: 0,
      replayed: false,
      maxVirtualMs: 0,
      ambient: spec.ambient,
      reason: \`could not sample inputs: \${e instanceof Error ? e.message : String(e)}\`,
    };
  }
  const checkResult = Schema.is(spec.resultSchema as never);
  let passed = 0;
  let expectedFailures = 0;
  let maxVirtualMs = 0;
  let firstOutcome: RunOutcome | undefined;

  const failed = (samples: number, reason: string, caseSeed: number, args: readonly unknown[]) => ({
    module: spec.module,
    name: spec.name,
    execution: spec.execution,
    status: "fail" as const,
    samples,
    passed,
    expectedFailures,
    replayed: false,
    maxVirtualMs,
    ambient: spec.ambient,
    reason,
    failingSeed: caseSeed,
    failingInput: safeJsonValue(args),
    case: spec.given === undefined ? undefined : {},
  });
  const run = (args: readonly unknown[], caseSeed: number, fault: Fault | undefined) =>
    runOnce(spec.execution, spec.fn, args, caseSeed, spec.usesScope, spec.makeLayer, fault);

  if (spec.given !== undefined) {
    for (const [i, [name, schema]] of spec.given.parameters.entries()) {
      if (!Schema.is(schema as never)(spec.given.args[i])) {
        return failed(1, "argument \`" + name + "\` does not match its type", spec.baseSeed, spec.given.args);
      }
    }
  }

  for (let i = 0; i < sampled.length; i++) {
    const args = sampled[i]!;
    const caseSeed = spec.baseSeed + i;
    const out = await run(args, caseSeed, undefined);
    if (out.virtualMs > maxVirtualMs) maxVirtualMs = out.virtualMs;
    if (i === 0) firstOutcome = out;
    const reason = brokenContract(out, spec.allowedFailures, checkResult);
    if (reason !== undefined) return failed(i + 1, reason, caseSeed, args);
    if (out.kind === "fail") expectedFailures = expectedFailures + 1;
    passed = passed + 1;
  }

  let replayed = false;
  if (sampled.length > 0 && firstOutcome !== undefined) {
    const replay = await run(sampled[0]!, spec.baseSeed, undefined);
    const sameKind = replay.kind === firstOutcome.kind;
    const sameTime = replay.virtualMs === firstOutcome.virtualMs;
    const samePayload =
      (replay.kind === "ok" && firstOutcome.kind === "ok" && Equal.equals(replay.value, firstOutcome.value)) ||
      (replay.kind === "fail" && firstOutcome.kind === "fail" && replay.tag === firstOutcome.tag && Equal.equals(replay.error, firstOutcome.error));
    if (!sameKind || !sameTime || !samePayload) {
      return failed(sampled.length, "non-deterministic replay under identical seed and TestClock", spec.baseSeed, sampled[0]!);
    }
    replayed = true;
  }

  const passing = {
    module: spec.module,
    name: spec.name,
    execution: spec.execution,
    status: "pass" as const,
    samples: sampled.length,
    passed,
    expectedFailures,
    replayed,
    maxVirtualMs,
    ambient: spec.ambient,
  };
  if (spec.given !== undefined) {
    return { ...passing, case: { failure: firstOutcome?.kind === "fail" ? firstOutcome.tag : undefined } };
  }
  if (spec.paths === undefined) return passing;

  let decodedInputs: readonly (readonly unknown[])[] | undefined;
  try {
    decodedInputs = spec.paths.decodedSchema === null
      ? undefined
      : drawSamples(spec.paths.decodedSchema, spec.sampleCount, spec.baseSeed);
  } catch {
    decodedInputs = undefined;
  }
  let successes = 0;
  for (const [i, args] of (decodedInputs ?? []).entries()) {
    const caseSeed = spec.baseSeed + i;
    const out = await run(args, caseSeed, undefined);
    const reason = brokenContract(out, spec.allowedFailures, checkResult);
    if (reason !== undefined) {
      return { ...failed(sampled.length, reason, caseSeed, args), failingPath: "with decoded input" };
    }
    if (out.kind === "ok") successes = successes + 1;
  }

  const failures = [];
  for (const path of spec.paths.failures) {
    const tally = { method: path.method, error: path.error, generated: path.make !== null, samples: 0, recovered: 0, unfinished: 0 };
    for (const [i, args] of (decodedInputs ?? sampled).entries()) {
      if (path.make === null) break;
      const caseSeed = spec.baseSeed + i;
      let error: unknown;
      try {
        error = path.make(caseSeed);
      } catch {
        tally.generated = false;
        break;
      }
      const fault: Fault = { service: path.service, method: path.name, error, calls: 0 };
      const out = await run(args, caseSeed, fault);
      if (fault.calls > 0) tally.samples += 1;
      if (fault.calls > FAILURE_BUDGET) tally.recovered += 1;
      if (out.kind === "defect" && out.unfinished && fault.calls > 0) {
        tally.unfinished += 1;
        continue;
      }
      const reason = brokenContract(out, spec.allowedFailures, checkResult);
      if (reason !== undefined) {
        return { ...failed(sampled.length, reason, caseSeed, args), failingPath: \`while \${path.method} fails \${path.error}\` };
      }
    }
    failures.push(tally);
  }

  return {
    ...passing,
    paths: {
      decoded: decodedInputs === undefined ? undefined : { samples: decodedInputs.length, successes },
      failures,
    },
  };
}

async function main() {
  const results: Array<Record<string, unknown>> = [];
${caseBlocks.join("\n")}
  const passedCount = results.filter((r) => r.status === "pass").length;
  const failedCount = results.filter((r) => r.status === "fail").length;
  const skippedCount = results.filter((r) => r.status === "skip").length;
  const report = {
    seed: BASE_SEED,
    samplesPerExport: SAMPLES_PER_EXPORT,
    passed: passedCount,
    failed: failedCount,
    skipped: skippedCount,
    results,
  };
  console.log(JSON.stringify(report));
}

await main();
`,
  ];

  return {
    code: lines.filter((line, idx) =>
      !(line === "" && idx > 0 && lines[idx - 1] === "")
    ).join("\n"),
    runnableCount: runnableCount,
    skippedCount: skippedCount,
    problem: replayCase === undefined
      ? undefined
      : replayCaseProblem(replayCase, specs[0]),
  };
}

function isAmbientRecord(
  value: unknown,
): value is { readonly clock: boolean; readonly random: boolean } {
  return isRecord(value) &&
    typeof value.clock === "boolean" &&
    typeof value.random === "boolean";
}

function isReplayPaths(
  value: unknown,
): value is NonNullable<ReplayExportResult["paths"]> {
  return isRecord(value) &&
    (value.decoded === undefined ||
      (isRecord(value.decoded) && typeof value.decoded.samples === "number" &&
        typeof value.decoded.successes === "number")) &&
    Array.isArray(value.failures) &&
    value.failures.every((failure: unknown) =>
      isRecord(failure) && typeof failure.method === "string" &&
      typeof failure.error === "string" &&
      typeof failure.generated === "boolean" &&
      typeof failure.samples === "number" &&
      typeof failure.recovered === "number" &&
      typeof failure.unfinished === "number"
    );
}

function isReplayExportResult(value: unknown): value is ReplayExportResult {
  return isRecord(value) &&
    typeof value.module === "string" &&
    typeof value.name === "string" &&
    (value.execution === "pure" || value.execution === "effect") &&
    (value.status === "pass" || value.status === "fail" ||
      value.status === "skip") &&
    typeof value.samples === "number" &&
    typeof value.passed === "number" &&
    typeof value.expectedFailures === "number" &&
    typeof value.replayed === "boolean" &&
    typeof value.maxVirtualMs === "number" &&
    isAmbientRecord(value.ambient) &&
    (value.paths === undefined || isReplayPaths(value.paths)) &&
    (value.failingPath === undefined ||
      typeof value.failingPath === "string") &&
    (value.case === undefined ||
      (isRecord(value.case) &&
        (value.case.failure === undefined ||
          typeof value.case.failure === "string")));
}

/** Parses and validates the JSON report emitted by a generated replay harness. */
export function parseReplayReport(text: string): Result<ReplayReport, string> {
  const trimmed = text.trim();
  const lastLine = trimmed.split("\n").at(-1) ?? "";
  const parsed = parseJson(lastLine);
  if (!parsed.ok) {
    return { ok: false, error: "replay harness output is not valid JSON" };
  }
  const value = parsed.value;
  if (
    !isRecord(value) ||
    typeof value.seed !== "number" ||
    typeof value.samplesPerExport !== "number" ||
    typeof value.passed !== "number" ||
    typeof value.failed !== "number" ||
    typeof value.skipped !== "number" ||
    !Array.isArray(value.results) ||
    !value.results.every(isReplayExportResult)
  ) {
    return {
      ok: false,
      error: "replay harness output has an unexpected shape",
    };
  }
  return {
    ok: true,
    value: {
      seed: value.seed,
      samplesPerExport: value.samplesPerExport,
      passed: value.passed,
      failed: value.failed,
      skipped: value.skipped,
      results: value.results,
    },
  };
}

function formatVirtualMs(ms: number): string {
  if (ms === 0) return "";
  if (ms >= 3_600_000) {
    const hours = Math.floor(ms / 3_600_000);
    const rem = ms % 3_600_000;
    const mins = Math.floor(rem / 60_000);
    const secs = Math.floor((rem % 60_000) / 1000);
    return `, virtual ${hours}h ${mins}m ${secs}s`;
  }
  if (ms >= 1000) return `, virtual ${(ms / 1000).toFixed(1)}s`;
  return `, virtual ${ms}ms`;
}

function formatFailurePath(
  path: NonNullable<ReplayExportResult["paths"]>["failures"][number],
): string {
  const label = `${path.method} fails ${path.error}`;
  if (!path.generated) return `${label}: not generated`;
  if (path.samples === 0) return `${label}: did not occur`;
  const sampleWord = path.samples === 1 ? "sample" : "samples";
  const recovered = path.recovered > 0
    ? `, called more than ${FAILURE_BUDGET} times`
    : "";
  const unfinished = path.unfinished > 0
    ? `, ${path.unfinished} did not finish`
    : "";
  return `${label}: occurred in ${path.samples} ${sampleWord}${recovered}${unfinished}`;
}

/** Formats a deterministic replay test report for human-readable CLI output. */
export function formatReplayReport(report: ReplayReport): string {
  const inputs = report.results.some((item) => item.case !== undefined)
    ? "one case"
    : `${report.samplesPerExport} samples/export`;
  const lines: string[] = [
    `Deterministic replay (seed ${report.seed}, ${inputs}):`,
  ];
  for (const item of report.results) {
    const tags: string[] = [item.execution];
    if (item.ambient.clock) tags[tags.length] = "Clock";
    if (item.ambient.random) tags[tags.length] = "Random";
    const badge = item.status.toUpperCase().padEnd(4);
    const label = `${item.module}#${item.name} (${tags.join(", ")})`;
    if (item.status === "pass") {
      const sampleWord = item.samples === 1 ? "sample" : "samples";
      const failWord = item.expectedFailures === 1 ? "fail" : "fails";
      const failNote = item.expectedFailures > 0
        ? `, ${item.expectedFailures} expected ${failWord}`
        : "";
      const noneNote =
        item.samples > 0 && item.expectedFailures === item.samples
          ? ", no sample succeeded"
          : "";
      const replayNote = item.replayed ? ", replay OK" : "";
      let outcome = `${item.samples} ${sampleWord}${failNote}${noneNote}`;
      if (item.case !== undefined) {
        outcome = item.case.failure === undefined
          ? "succeeded"
          : `failed with ${item.case.failure}`;
      }
      lines[lines.length] = `  ${badge}  ${label} — ${outcome}${replayNote}${
        formatVirtualMs(item.maxVirtualMs)
      }`;
      const decoded = item.paths?.decoded;
      if (decoded !== undefined) {
        const word = decoded.samples === 1 ? "sample" : "samples";
        lines[lines.length] =
          `        decoded input: ${decoded.samples} ${word}, ${decoded.successes} succeeded`;
      }
      for (const path of item.paths?.failures ?? []) {
        lines[lines.length] = `        ${formatFailurePath(path)}`;
      }
    } else if (item.status === "skip") {
      lines[lines.length] = `  ${badge}  ${label} — skipped: ${
        item.reason ?? "unsupported"
      }`;
    } else {
      // The added case goes on the first line, before the frames of a defect.
      const reason = (item.reason ?? "failed").split("\n");
      const added = item.failingPath === undefined
        ? ""
        : `, ${item.failingPath}`;
      lines[lines.length] = `  ${badge}  ${label} — ${
        [`${reason[0]}${added}`, ...reason.slice(1)].join("\n")
      }`;
      if (item.case !== undefined) {
        lines[lines.length] = `        input: ${
          JSON.stringify(item.failingInput)
        }`;
      } else if (item.failingSeed !== undefined) {
        const flag = item.failingPath === undefined ? "" : "--paths ";
        lines[lines.length] =
          `        reproduce with: ${flag}--seed ${report.seed} --samples ${
            item.failingSeed - report.seed + 1
          }  input: ${JSON.stringify(item.failingInput)}`;
      }
    }
  }
  lines[lines.length] = "";
  lines[lines.length] =
    `Summary: ${report.passed} passed, ${report.failed} failed, ${report.skipped} skipped (seed ${report.seed})`;
  return `${lines.join("\n")}\n`;
}
