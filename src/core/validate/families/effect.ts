// Validation of the effect builtins: retry, repeat, timeout, sleep, retrySchedule, defer, run, and race.

import { AREA, type ValidationPath } from "../report.ts";
import { emptySet, setFrom } from "../../runtime.ts";
import {
  DURATION_ID,
  type Expr,
  LOG_LEVELS,
  SCOPE_CAPABILITY,
  type Span,
  TIMEOUT_ERROR_ID,
  type Type,
} from "../../ir.ts";
import { exprChildren } from "../expr_walk.ts";

const DURATION: Type = { kind: "named", id: DURATION_ID };
import {
  type Active,
  combine,
  EFFECT_ONLY,
  effectOf,
  invocationOf,
  isQuiet,
  unionEffects,
} from "../sets.ts";
import {
  asFunction,
  BOOLEAN,
  containsSecret,
  dataOnly,
  fits,
  INT,
  NEVER,
  show,
  STRING,
  unfold,
  UNIT,
} from "../typing.ts";
import { flagCore, type ValidatorCore } from "./context.ts";
import {
  NON_EMPTY_JOBS_ID,
  NON_EMPTY_JOBS_PREDICATE,
  NON_NEG_DURATION_ID,
  NON_NEG_DURATION_PREDICATE,
  ORDERED_BOUNDS_ID,
} from "../refinements.ts";
import { type Comp, derivedResult, type Out } from "../results.ts";

function isLocalRefExpr(
  expr: Expr,
  localRefs: ReadonlySet<string>,
): boolean {
  if (expr.kind === "make-ref") return true;
  if (expr.kind === "reference") return localRefs.has(expr.target);
  if (expr.kind === "block") {
    return expr.steps.length === 0 && isLocalRefExpr(expr.result, localRefs);
  }
  return expr.kind === "if" &&
    isLocalRefExpr(expr.then, localRefs) &&
    isLocalRefExpr(expr.else, localRefs);
}

function builtinPrefixOf(expr: Expr): string | undefined {
  if (expr.kind !== "reference" || !expr.target.startsWith("value:$builtin/")) {
    return undefined;
  }
  const rest = expr.target.slice("value:$builtin/".length);
  const slash = rest.indexOf("/");
  return slash < 0 ? undefined : rest.slice(0, slash);
}

export function hasOuterRefWrite(
  expr: Expr,
  localRefs: ReadonlySet<string>,
  setOnly: boolean,
): boolean {
  function checkClosure(
    candidate: Expr,
    refs: ReadonlySet<string>,
  ): boolean {
    return candidate.kind === "closure"
      ? hasOuterRefWrite(candidate.body, refs, setOnly)
      : hasOuterRefWrite(candidate, refs, setOnly);
  }

  function checkDeferred(
    candidate: Expr,
    refs: ReadonlySet<string>,
  ): boolean {
    return candidate.kind === "defer"
      ? checkClosure(candidate.job, refs)
      : hasOuterRefWrite(candidate, refs, setOnly);
  }

  if (
    expr.kind === "closure" || expr.kind === "defer" || expr.kind === "layer" ||
    expr.kind === "retry-schedule"
  ) {
    return false;
  }
  if (expr.kind === "set-ref") {
    return hasOuterRefWrite(expr.ref, localRefs, setOnly) ||
      hasOuterRefWrite(expr.value, localRefs, setOnly) ||
      !isLocalRefExpr(expr.ref, localRefs);
  }
  if (expr.kind === "update-ref") {
    return hasOuterRefWrite(expr.ref, localRefs, setOnly) ||
      (!setOnly && !isLocalRefExpr(expr.ref, localRefs)) ||
      checkClosure(expr.transform, localRefs);
  }
  if (expr.kind === "block") {
    let current = localRefs;
    for (const step of expr.steps) {
      if (hasOuterRefWrite(step.value, current, setOnly)) return true;
      if (step.kind === "bind" && isLocalRefExpr(step.value, current)) {
        current = setFrom(current).add(step.binding.id);
      }
    }
    return hasOuterRefWrite(expr.result, current, setOnly);
  }
  if (expr.kind === "run" || expr.kind === "scoped") {
    return checkDeferred(expr.value, localRefs);
  }
  if (expr.kind === "fork-scoped") return checkDeferred(expr.job, localRefs);
  if (expr.kind === "race") {
    return checkDeferred(expr.left, localRefs) ||
      checkDeferred(expr.right, localRefs);
  }
  if (expr.kind === "race-all") {
    return expr.jobs.kind === "array"
      ? expr.jobs.elements.some((el) => checkDeferred(el, localRefs))
      : hasOuterRefWrite(expr.jobs, localRefs, setOnly);
  }
  if (expr.kind === "with-resource") {
    return hasOuterRefWrite(expr.acquire.body, localRefs, setOnly) ||
      hasOuterRefWrite(expr.use.body, localRefs, setOnly) ||
      hasOuterRefWrite(expr.release.body, localRefs, setOnly);
  }
  if (expr.kind === "ensure") {
    return hasOuterRefWrite(expr.body, localRefs, setOnly) ||
      hasOuterRefWrite(expr.finalizer.body, localRefs, setOnly);
  }
  if (
    expr.kind === "retry" || expr.kind === "uninterruptible" ||
    expr.kind === "timeout"
  ) {
    return checkClosure(expr.job, localRefs) ||
      (expr.kind === "timeout" &&
        hasOuterRefWrite(expr.durationMs, localRefs, setOnly));
  }
  if (expr.kind === "retry-with-schedule" || expr.kind === "repeat") {
    if (checkClosure(expr.job, localRefs)) return true;
    const options = expr.options;
    return options !== null && options.kind === "record" &&
      options.fields.some((field) =>
        field.name === "while" || field.name === "until"
          ? checkClosure(field.value, localRefs)
          : hasOuterRefWrite(field.value, localRefs, setOnly)
      );
  }
  if (expr.kind === "call") {
    const builtin = builtinPrefixOf(expr.callee);
    if (
      builtin === "map" || builtin === "traverse" ||
      builtin === "filter" || builtin === "filterMap" ||
      builtin === "fold" || builtin === "reduce1"
    ) {
      const callbackIndex = builtin === "fold" ? 2 : 1;
      return expr.arguments.some((arg, index) =>
        index === callbackIndex
          ? checkClosure(arg, localRefs)
          : hasOuterRefWrite(arg, localRefs, setOnly)
      );
    }
  }
  return exprChildren(expr).some((child) =>
    hasOuterRefWrite(child, localRefs, setOnly)
  );
}

function checkRetrySafety(
  c: ValidatorCore,
  fn: Extract<Type, { kind: "function" }>,
  expr: Expr,
  path: ValidationPath,
  span: Span,
): ValidatorCore {
  for (const cap of fn.effects.requirements) {
    if (cap === SCOPE_CAPABILITY) {
      c = flagCore(
        c,
        AREA.contracts,
        path,
        "retry cannot replay unscoped Scope",
        span,
      );
      continue;
    }
    const method = c.ctx.world.methods.get(cap);
    if (
      method === undefined ||
      (method.replayability !== "readonly" &&
        method.replayability !== "idempotent")
    ) {
      c = flagCore(
        c,
        AREA.contracts,
        path,
        `retry cannot replay ${cap}, which is not declared readonly or idempotent`,
        span,
      );
    }
  }
  if (
    expr.kind === "closure" &&
    hasOuterRefWrite(expr.body, emptySet<string>(), false)
  ) {
    c = flagCore(
      c,
      AREA.contracts,
      path,
      "retry cannot write an outer Ref",
      span,
    );
  }
  return c;
}

function checkRaceSafety(
  c: ValidatorCore,
  requirements: readonly string[],
  branches: readonly Expr[],
  path: ValidationPath,
  span: Span,
): ValidatorCore {
  for (const cap of requirements) {
    if (cap === SCOPE_CAPABILITY) {
      c = flagCore(
        c,
        AREA.contracts,
        path,
        "race cannot run unscoped Scope",
        span,
      );
      continue;
    }
    const method = c.ctx.world.methods.get(cap);
    if (
      method === undefined ||
      (method.replayability !== "readonly" &&
        method.replayability !== "idempotent")
    ) {
      c = flagCore(
        c,
        AREA.contracts,
        path,
        `race cannot cancel ${cap}, which is not declared readonly or idempotent`,
        span,
      );
    }
  }
  const hasRefWrite = branches.some((branch) =>
    branch.kind === "defer" && branch.job.kind === "closure" &&
    hasOuterRefWrite(branch.job.body, emptySet<string>(), false)
  );
  if (hasRefWrite) {
    c = flagCore(
      c,
      AREA.contracts,
      path,
      "race cannot write an outer Ref",
      span,
    );
  }
  return c;
}

export function retry(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "retry" }>,
  path: ValidationPath,
): Comp {
  const job = c.check(e.job, `${path}.job`);
  const fn = c.jobFunction(job, `${path}.job`, e.job.span, "retry");
  if (!Number.isSafeInteger(e.times) || e.times < 0) {
    c = flagCore(
      c,
      AREA.control,
      `${path}.times`,
      `retry needs a finite nonnegative safe integer count, recorded ${e.times}`,
      e.span,
    );
  }
  if (fn === undefined) return c.poison();
  c = checkRetrySafety(c, fn, e.job, `${path}.job`, e.span);
  return derivedResult(
    fn.result,
    combine([job, invocationOf(fn), EFFECT_ONLY]),
  );
}

export function timeout(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "timeout" }>,
  path: ValidationPath,
): Comp {
  const job = c.check(e.job, `${path}.job`);
  const duration = c.check(e.durationMs, `${path}.durationMs`);
  const fn = c.jobFunction(job, `${path}.job`, e.job.span, "timeout");
  if (!fits(c.env, duration.type, DURATION)) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.durationMs`,
      `timeout needs a Duration, found ${show(duration.type)}`,
      e.durationMs.span,
    );
  } else {
    c = {
      ...c,
      ctx: {
        ...c.ctx,
        report: c.proveBuiltinPredicate(
          e.durationMs,
          NON_NEG_DURATION_ID,
          NON_NEG_DURATION_PREDICATE,
          `${path}.durationMs`,
        ),
      },
    };
  }
  if (fn === undefined) return c.poison();
  return derivedResult(
    fn.result,
    combine([
      job,
      duration,
      invocationOf(fn),
      effectOf([TIMEOUT_ERROR_ID], []),
    ]),
  );
}

export function uninterruptible(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "uninterruptible" }>,
  path: ValidationPath,
): Comp {
  const job = c.check(e.job, `${path}.job`);
  const fn = c.jobFunction(job, `${path}.job`, e.job.span, "uninterruptible");
  if (fn === undefined) return c.poison();
  return derivedResult(
    fn.result,
    combine([job, invocationOf(fn), EFFECT_ONLY]),
  );
}

export function sleep(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "sleep" }>,
  path: ValidationPath,
): Comp {
  const duration = c.check(e.durationMs, `${path}.durationMs`);
  if (!fits(c.env, duration.type, DURATION)) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.durationMs`,
      `sleep needs a Duration, found ${show(duration.type)}`,
      e.durationMs.span,
    );
  } else {
    c = {
      ...c,
      ctx: {
        ...c.ctx,
        report: c.proveBuiltinPredicate(
          e.durationMs,
          NON_NEG_DURATION_ID,
          NON_NEG_DURATION_PREDICATE,
          `${path}.durationMs`,
        ),
      },
    };
  }
  return derivedResult(UNIT, combine([duration, EFFECT_ONLY]));
}

export function log(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "log" }>,
  path: ValidationPath,
): Comp {
  const message = c.check(e.message, `${path}.message`);
  if (!fits(c.env, message.type, STRING)) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.message`,
      `log needs a string message, found ${show(message.type)}`,
      e.message.span,
    );
  }
  if (!LOG_LEVELS.some((level) => level === e.level)) {
    c = flagCore(
      c,
      AREA.control,
      `${path}.level`,
      `log needs a level of ${LOG_LEVELS.join(", ")}, recorded ${e.level}`,
      e.span,
    );
  }
  const fields = e.fields === null
    ? undefined
    : c.check(e.fields, `${path}.fields`);
  if (fields !== undefined && e.fields !== null) {
    const record = unfold(c.env, fields.type);
    if (record.kind !== "record") {
      c = flagCore(
        c,
        AREA.types,
        `${path}.fields`,
        `log needs a record of fields, found ${show(fields.type)}`,
        e.fields.span,
      );
    } else if (e.fields.kind !== "record") {
      c = flagCore(
        c,
        AREA.types,
        `${path}.fields`,
        "log needs a record literal of fields",
        e.fields.span,
      );
    } else {
      for (const field of record.fields) {
        if (containsSecret(c.env, field.type)) {
          c = flagCore(
            c,
            AREA.types,
            `${path}.fields`,
            `log field ${field.name} cannot hold a secret type`,
            e.fields.span,
          );
        } else if (!dataOnly(c.env, field.type, "value")) {
          c = flagCore(
            c,
            AREA.types,
            `${path}.fields`,
            `log field ${field.name} must be data, found ${show(field.type)}`,
            e.fields.span,
          );
        }
      }
    }
  }
  return derivedResult(
    UNIT,
    combine([message, ...(fields === undefined ? [] : [fields]), EFFECT_ONLY]),
  );
}

export function randomInt(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "random-int" }>,
  path: ValidationPath,
): Comp {
  const min = c.check(e.min, `${path}.min`);
  const max = c.check(e.max, `${path}.max`);
  for (
    const item of [["min", min, e.min], [
      "max",
      max,
      e.max,
    ]] as const
  ) {
    const name = item[0];
    const operand = item[1];
    const child = item[2];
    if (!fits(c.env, operand.type, INT)) {
      c = flagCore(
        c,
        AREA.types,
        `${path}.${name}`,
        `randomInt needs an int ${name}, found ${show(operand.type)}`,
        child.span,
      );
    }
  }
  if (fits(c.env, min.type, INT) && fits(c.env, max.type, INT)) {
    c = {
      ...c,
      ctx: {
        ...c.ctx,
        report: c.proveBuiltinComparison(
          e,
          e.min,
          "<",
          e.max,
          ORDERED_BOUNDS_ID,
          path,
        ),
      },
    };
  }
  return derivedResult(INT, combine([min, max, EFFECT_ONLY]));
}

export function retrySchedule(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "retry-schedule" }>,
  path: ValidationPath,
): Comp {
  const step = c.check(e.step, `${path}.step`);
  const fn = asFunction(c.env, step.type);
  if (fn === undefined || fn.parameters.length !== 2) {
    c = flagCore(
      c,
      AREA.control,
      `${path}.step`,
      "retry schedule needs a two-parameter callback",
      e.step.span,
    );
    return c.poison();
  }
  const error = unfold(c.env, fn.parameters[0]);
  if (error.kind !== "named" || !c.env.errors.has(error.id)) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.step`,
      "retry schedule needs a declared error parameter",
      e.step.span,
    );
  }
  if (
    !fits(c.env, INT, fn.parameters[1]) ||
    !fits(c.env, fn.result, { kind: "option", element: DURATION })
  ) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.step`,
      "retry schedule needs an Int attempt and Option<Duration> result",
      e.step.span,
    );
  }
  if (!isQuiet(invocationOf(fn))) {
    c = flagCore(
      c,
      AREA.control,
      `${path}.step`,
      "retry schedule callback must be pure",
      e.step.span,
    );
  }
  if (fits(c.env, fn.result, { kind: "option", element: DURATION })) {
    c = {
      ...c,
      ctx: {
        ...c.ctx,
        report: c.proveRetryScheduleDelay(e.step, fn.result, `${path}.step`),
      },
    };
  }
  return derivedResult(
    { kind: "retry-schedule", error: fn.parameters[0] },
    combine([step]),
  );
}

/** The option keys of each call. Only `retry` takes a `schedule`. */
const OPTION_KEYS: Readonly<Record<"retry" | "repeat", readonly string[]>> = {
  retry: ["times", "schedule", "while", "until"],
  repeat: ["times", "while", "until"],
};

/** What `optionExtras` needs to know about a retry or a repeat call. */
type OptionsSpec = {
  readonly name: "retry" | "repeat";
  /** The values that a schedule and a predicate must accept, with display labels. */
  readonly inputs: readonly { readonly label: string; readonly type: Type }[];
};

/**
 * Checks the options record of `retry` or `repeat` and returns the effects that
 * its schedule and predicates add.
 */
function optionExtras(
  c: ValidatorCore,
  options: Out,
  expr: Expr,
  path: string,
  spec: OptionsSpec,
): readonly Active[] {
  const call = spec.name;
  const extras: Active[] = [];
  function accepts(
    current: ValidatorCore,
    input: Type,
    at: string,
    what: string,
  ): ValidatorCore {
    for (const item of spec.inputs) {
      const label = item.label;
      const type = item.type;
      if (!fits(current.env, type, input)) {
        current = flagCore(
          current,
          AREA.control,
          at,
          `${what} does not accept ${label}`,
          expr.span,
        );
      }
    }
    return current;
  }
  if (expr.kind !== "record") {
    c = flagCore(
      c,
      AREA.control,
      `${path}.options`,
      `${call} needs an options record`,
      expr.span,
    );
    return extras;
  }
  const shape = unfold(c.env, options.type);
  function typeOf(name: string): Type | undefined {
    return shape.kind === "record"
      ? shape.fields.find((f) => f.name === name)?.type
      : undefined;
  }
  if (expr.fields.length === 0) {
    c = flagCore(
      c,
      AREA.control,
      `${path}.options`,
      `${call} needs at least one option`,
      expr.span,
    );
  }
  let seen = emptySet<string>();
  for (const entry of expr.fields.entries()) {
    const field = entry[1];
    const i = entry[0];
    const at = `${path}.options.fields[${i}]`;
    if (!OPTION_KEYS[call].includes(field.name)) {
      c = flagCore(
        c,
        AREA.control,
        at,
        `${call} has no option ${field.name}`,
        expr.span,
      );
      continue;
    }
    if (seen.has(field.name)) {
      c = flagCore(
        c,
        AREA.control,
        at,
        `${call} option ${field.name} appears twice`,
        expr.span,
      );
      continue;
    }
    seen = seen.add(field.name);
    const type = typeOf(field.name);
    if (field.name === "times") {
      const v = field.value;
      if (
        v.kind !== "literal" || typeof v.value !== "number" ||
        !Number.isSafeInteger(v.value) || v.value < 0
      ) {
        c = flagCore(
          c,
          AREA.control,
          `${at}.value`,
          `${call} needs a finite nonnegative safe integer literal for times`,
          expr.span,
        );
      }
    } else if (field.name === "schedule") {
      const policy = type === undefined ? undefined : unfold(c.env, type);
      if (policy?.kind === "retry-schedule") {
        c = accepts(c, policy.error, at, `${call} schedule`);
      } else {
        c = flagCore(
          c,
          AREA.control,
          at,
          `${call} needs a retry schedule in schedule`,
          expr.span,
        );
      }
    } else {
      const cb = type === undefined ? undefined : asFunction(c.env, type);
      if (cb === undefined || cb.parameters.length !== 1) {
        c = flagCore(
          c,
          AREA.control,
          at,
          `${call} ${field.name} needs a one-parameter function`,
          expr.span,
        );
        continue;
      }
      c = accepts(c, cb.parameters[0], at, `${call} ${field.name}`);
      if (!fits(c.env, cb.result, BOOLEAN)) {
        c = flagCore(
          c,
          AREA.control,
          at,
          `${call} ${field.name} needs a boolean result`,
          expr.span,
        );
      }
      if (call === "retry") {
        c = checkRetrySafety(c, cb, field.value, at, field.value.span);
      }
      extras[extras.length] = invocationOf(cb);
    }
  }
  return extras;
}

export function retryWithSchedule(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "retry-with-schedule" }>,
  path: ValidationPath,
): Comp {
  const job = c.check(e.job, `${path}.job`);
  const options = c.check(e.options, `${path}.options`);
  const fn = c.jobFunction(job, `${path}.job`, e.job.span, "retry");
  const extras = optionExtras(c, options, e.options, path, {
    name: "retry",
    inputs: (fn?.effects.failures ?? []).map((id) => ({
      label: id,
      type: { kind: "named", id: id },
    })),
  });
  if (fn === undefined) return c.poison();
  c = checkRetrySafety(c, fn, e.job, `${path}.job`, e.span);
  return derivedResult(
    fn.result,
    combine([job, options, invocationOf(fn), EFFECT_ONLY, ...extras]),
  );
}

export function repeat(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "repeat" }>,
  path: ValidationPath,
): Comp {
  const job = c.check(e.job, `${path}.job`);
  const options = e.options === null
    ? undefined
    : c.check(e.options, `${path}.options`);
  const fn = c.jobFunction(job, `${path}.job`, e.job.span, "repeat");
  let extras: readonly Active[] = [];
  if (options !== undefined && e.options !== null && fn !== undefined) {
    extras = optionExtras(c, options, e.options, path, {
      name: "repeat",
      inputs: [{ label: show(fn.result), type: fn.result }],
    });
  }
  if (fn === undefined) return c.poison();
  return derivedResult(
    options === undefined ? NEVER : fn.result,
    combine([
      job,
      ...(options === undefined ? [] : [options]),
      invocationOf(fn),
      EFFECT_ONLY,
      ...extras,
    ]),
  );
}

export function defer(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "defer" }>,
  path: ValidationPath,
): Comp {
  const job = c.check(e.job, `${path}.job`);
  const fn = c.jobFunction(job, `${path}.job`, e.job.span, "defer");
  if (fn === undefined) return c.poison();
  return derivedResult({
    kind: "effect",
    result: fn.result,
    effects: fn.effects,
  }, combine([job]));
}

export function run(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "run" }>,
  path: ValidationPath,
): Comp {
  const value = c.check(e.value, `${path}.value`);
  const type = unfold(c.env, value.type);
  if (type.kind !== "effect") {
    c = flagCore(
      c,
      AREA.control,
      `${path}.value`,
      `run needs an Effect value, but the expression has type ${
        show(value.type)
      }`,
      e.value.span,
    );
    return c.poison();
  }
  return derivedResult(
    type.result,
    combine([
      value,
      effectOf(type.effects.failures, type.effects.requirements),
    ]),
  );
}

export function race(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "race" }>,
  path: ValidationPath,
): Comp {
  const left = c.check(e.left, `${path}.left`);
  const right = c.check(e.right, `${path}.right`);
  const a = unfold(c.env, left.type);
  const b = unfold(c.env, right.type);
  if (a.kind !== "effect" || b.kind !== "effect") {
    c = flagCore(c, AREA.types, path, "race needs two Effect values", e.span);
    return c.poison();
  }
  const aFitsB = fits(c.env, a.result, b.result);
  const bFitsA = fits(c.env, b.result, a.result);
  if (!aFitsB && !bFitsA) {
    c = flagCore(
      c,
      AREA.types,
      path,
      "race needs compatible success types",
      e.span,
    );
  }
  const combined = unionEffects([a.effects, b.effects]);
  c = checkRaceSafety(
    c,
    combined.requirements,
    [e.left, e.right],
    path,
    e.span,
  );
  return derivedResult({
    kind: "effect",
    result: aFitsB ? b.result : a.result,
    effects: combined,
  }, combine([left, right]));
}

export function raceAll(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "race-all" }>,
  path: ValidationPath,
): Comp {
  const jobs = c.check(e.jobs, `${path}.jobs`);
  const array = unfold(c.env, jobs.type);
  const job = array.kind === "array" ? unfold(c.env, array.element) : undefined;
  if (job?.kind !== "effect") {
    c = flagCore(
      c,
      AREA.types,
      path,
      "race needs an array of Effect values",
      e.span,
    );
    return c.poison();
  }
  c = {
    ...c,
    ctx: {
      ...c.ctx,
      report: c.proveBuiltinPredicate(
        e.jobs,
        NON_EMPTY_JOBS_ID,
        NON_EMPTY_JOBS_PREDICATE,
        `${path}.jobs`,
      ),
    },
  };
  c = checkRaceSafety(
    c,
    job.effects.requirements,
    e.jobs.kind === "array" ? e.jobs.elements : [],
    `${path}.jobs`,
    e.span,
  );
  return derivedResult(
    { kind: "effect", result: job.result, effects: job.effects },
    combine([jobs]),
  );
}
