// Effect construction, execution, failure and retry checking.
import { isErrorId, serviceOfCapability, shortName } from "../ids.ts";
import type { DiagnosticCode, RelatedSpan } from "../diagnostics.ts";
import {
  type CapabilityId,
  DURATION_ID,
  type ErrorId,
  INSTANT_ID,
  LOG_LEVELS,
  type LogLevel,
  type Replayability,
  SCOPE_CAPABILITY,
  type ServiceDecl,
  type ServiceId,
  TIMEOUT_ERROR_ID,
} from "../ir.ts";
import type { ContractEntry } from "../contract_origins.ts";
import type { RepeatedSuccess } from "../repeated_success.ts";
import { kindOf, type NodeId, SyntaxKind } from "../syntax.ts";
import {
  arrowBodyOrSelf,
  literalOf,
  recordFieldParts,
} from "../syntax_queries.ts";
import {
  combine,
  EFFECT_ONLY,
  type EffectSet,
  PURE_EFFECTS,
} from "../effect_set.ts";
import type { NodeFact, NodeInfo } from "../tables.ts";
import { dataOnly, type TypeNode, type TypeRef } from "../types.ts";
import { showType } from "../type_show.ts";
import { emptySet, setFrom } from "../runtime.ts";
import {
  type Arg,
  type BuiltinContext,
  invocationOf,
  isEffectfulFunction,
  literalIntegerOption,
  type LiteralRecordView,
  type SyntaxView,
} from "./context.ts";
import { direct, piped, type PreludeCallName, type Rows } from "./rows.ts";
export type EffectContext =
  & Pick<
    BuiltinContext,
    | "table"
    | "assignable"
    | "argInfo"
    | "callback"
    | "finish"
    | "functionOf"
    | "isError"
    | "widen"
  >
  & SyntaxView
  & LiteralRecordView
  & {
    checkFit(
      node: NodeId,
      found: TypeRef,
      expected: TypeRef | undefined,
      what: string,
    ): EffectContext;
    requireNonNegDuration(
      node: NodeId,
      exprType: TypeRef,
      what: string,
    ): EffectContext;
    requireRetryScheduleDelay(
      stepNode: NodeId,
      fnResult: TypeRef,
    ): EffectContext;
    requireOrderedBounds(
      node: NodeId,
      min: NodeId,
      max: NodeId,
    ): EffectContext;
    requireNonEmptyJobs(node: NodeId, exprType: TypeRef): EffectContext;
    report(code: DiagnosticCode, message: string, node: NodeId): EffectContext;
    reportRelated(
      code: DiagnosticCode,
      message: string,
      node: NodeId,
      related: readonly RelatedSpan[],
    ): EffectContext;
    originsOf(
      root: NodeId,
      entries: readonly ContractEntry[],
    ): readonly RelatedSpan[];
    outerRefWrites(root: NodeId): readonly RelatedSpan[];
    outerRefDeferredWrites(root: NodeId): readonly RelatedSpan[];
    repeatedWrite(root: NodeId): RepeatedSuccess | undefined;
    deferBodyOrSelf(root: NodeId): NodeId;
    readonly services: Pick<ReadonlyMap<ServiceId, ServiceDecl>, "get">;
    fact(node: NodeId, fact: NodeFact): EffectContext;
    arity(
      node: NodeId,
      name: string,
      expectedCount: number,
      args: readonly Arg[],
      usage: string | undefined,
    ): boolean;
    suspendExpr(node: NodeId, expected: TypeRef | undefined): NodeInfo;
    suspendNonEffect(node: NodeId, expected: TypeRef | undefined): NodeInfo;
  };

/**
 * The Effect element type of an array of Effect values, or undefined after a
 * diagnostic (`race` needs an array of Effect values).
 */
function effectArrayMember(
  c: Pick<EffectContext, "table" | "isError" | "report">,
  jobs: NodeInfo,
  at: NodeId,
): Extract<TypeNode, { readonly kind: "effect" }> | undefined {
  const shape = c.table.node(c.table.unfold(jobs.type));
  const member = shape.kind === "array"
    ? c.table.node(c.table.unfold(shape.element))
    : undefined;
  if (member?.kind === "effect") return member;
  if (!c.isError(jobs.type)) {
    c = c.report(
      "type-mismatch/010",
      "`race` needs an array of Effect values",
      at,
    );
  }
  return undefined;
}

function failCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  c = c.fact(node, { kind: "fail" });
  const rightCount = c.arity(node, "fail", 1, args, undefined);
  const infos = args.map((arg) => c.argInfo(arg, undefined));
  let failure: ErrorId | undefined;
  if (rightCount) {
    const unfolded = c.table.node(c.table.unfold(infos[0].type));
    if (unfolded.kind === "named" && isErrorId(unfolded.id)) {
      failure = unfolded.id;
    } else if (!c.isError(infos[0].type)) {
      c = c.report(
        "type-mismatch/010",
        `\`fail\` needs a value of a named error type, but the value has type ${
          showType(c.table, infos[0].type)
        }`,
        args[0].node,
      );
    }
  }
  const own: EffectSet = {
    failures: failure === undefined ? [] : [failure],
    requirements: [],
    mode: "effect",
  };
  return c.finish(node, c.table.never, combine([...infos, own]));
}

function unsafeCapabilities(
  c: EffectContext,
  requirements: readonly CapabilityId[],
  safe: readonly Replayability[],
): {
  readonly hasScope: boolean;
  readonly unsafeMethods: readonly CapabilityId[];
} {
  const hasScope = requirements.includes(SCOPE_CAPABILITY);
  const unsafeMethods = requirements.filter((cap) => {
    if (cap === SCOPE_CAPABILITY) return false;
    const serviceId = serviceOfCapability(cap);
    const service = serviceId === undefined
      ? undefined
      : c.services.get(serviceId);
    const method = service?.methods.find((candidate) => candidate.id === cap);
    return method?.replayability === undefined ||
      !safe.includes(method.replayability);
  });
  return { hasScope: hasScope, unsafeMethods: unsafeMethods };
}

function checkRetrySafety(
  c: EffectContext,
  node: NodeId,
  bodyRoot: NodeId,
  requirements: readonly CapabilityId[],
  isJob: boolean,
): EffectContext {
  const unsafe = unsafeCapabilities(c, requirements, [
    "readonly",
    "idempotent",
  ]);
  const hasScope = unsafe.hasScope;
  const unsafeMethods = unsafe.unsafeMethods;
  const refWrites = c.outerRefWrites(bodyRoot);
  // An unmarked method comes first: the retry cannot run it even one time more.
  const repeated = isJob && unsafeMethods.length === 0
    ? c.repeatedWrite(bodyRoot)
    : undefined;
  if (
    unsafeMethods.length === 0 && !hasScope && refWrites.length === 0 &&
    repeated === undefined
  ) {
    return c;
  }
  if (unsafeMethods.length > 0) {
    const related = c.originsOf(
      bodyRoot,
      unsafeMethods.map((capability) => ({
        kind: "requirement" as const,
        capability: capability,
      })),
    );
    const verb = unsafeMethods.length === 1 ? "is" : "are";
    c = c.reportRelated(
      "requirement-contract/003",
      `\`retry\` cannot replay ${
        unsafeMethods.map(shortName).join(", ")
      }, which ${verb} not declared \`readonly\` or \`idempotent\``,
      node,
      related,
    );
  }
  if (hasScope) {
    const related = c.originsOf(bodyRoot, [{
      kind: "requirement" as const,
      capability: SCOPE_CAPABILITY,
    }]);
    c = c.reportRelated(
      "requirement-contract/003",
      "`retry` cannot replay unscoped `Scope`; wrap `forkScoped` in `scoped(...)` inside the `retry` body",
      node,
      related,
    );
  }
  if (refWrites.length > 0) {
    c = c.reportRelated(
      "requirement-contract/003",
      "`retry` cannot write an outer `Ref`; create the `Ref` inside `retry` or move the write outside `retry`",
      node,
      refWrites,
    );
  }
  if (repeated !== undefined) {
    c = c.reportRelated(
      "requirement-contract/003",
      `\`retry\` can repeat ${
        repeated.methods.map(shortName).join(", ")
      } after it succeeds, because a later call can fail; give each call its own \`retry\``,
      node,
      repeated.related,
    );
  }
  return c;
}

function checkRaceSafety(
  c: EffectContext,
  node: NodeId,
  inlineBranches: readonly NodeId[] | undefined,
  requirements: readonly CapabilityId[],
): EffectContext {
  const uniqueReqs = [...setFrom(requirements)];
  // `idempotent` covers a repeated call, not a cancelled call beside another success.
  const unsafe = unsafeCapabilities(c, uniqueReqs, ["readonly"]);
  const hasScope = unsafe.hasScope;
  const unsafeMethods = unsafe.unsafeMethods;
  const refWrites = inlineBranches === undefined
    ? []
    : inlineBranches.flatMap((branch) => c.outerRefDeferredWrites(branch));
  if (unsafeMethods.length === 0 && !hasScope && refWrites.length === 0) {
    return c;
  }
  const roots = inlineBranches === undefined
    ? []
    : inlineBranches.map((branch) => c.deferBodyOrSelf(branch));
  if (unsafeMethods.length > 0) {
    const entries = unsafeMethods.map((capability) => ({
      kind: "requirement" as const,
      capability: capability,
    }));
    const related = roots.flatMap((root) => c.originsOf(root, entries));
    const verb = unsafeMethods.length === 1 ? "is" : "are";
    c = c.reportRelated(
      "requirement-contract/003",
      `\`race\` cannot cancel ${
        unsafeMethods.map(shortName).join(", ")
      }, which ${verb} not declared \`readonly\``,
      node,
      related,
    );
  }
  if (hasScope) {
    const related = roots.flatMap((root) =>
      c.originsOf(root, [{
        kind: "requirement" as const,
        capability: SCOPE_CAPABILITY,
      }])
    );
    c = c.reportRelated(
      "requirement-contract/003",
      "`race` cannot run unscoped `Scope`; wrap `forkScoped` in `scoped(...)` inside each raced branch",
      node,
      related,
    );
  }
  if (refWrites.length > 0) {
    c = c.reportRelated(
      "requirement-contract/003",
      "`race` cannot write an outer `Ref`; create the `Ref` inside the raced branch or move the write outside `race`",
      node,
      refWrites,
    );
  }
  return c;
}

function retryCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const job = c.suspendExpr(args[0].node, expected);
  c = checkRetrySafety(c, node, args[0].node, job.requirements, true);
  if (!timesOnlyOption(c, args[1])) {
    const failures = job.failures;
    const options = callOptions(c, args[1], {
      name: "retry",
      inputs: failures.map((f) => ({ label: f, type: c.table.named(f) })),
      element: c.table.union(failures.map((f) => c.table.named(f))),
    });
    const record = c.table.node(options.info.type);
    c = c.fact(node, {
      kind: "retry-with-schedule",
      schedule: record.kind === "record" &&
        record.fields.some((field) => field.name === "schedule"),
    });
    return c.finish(
      node,
      job.type,
      combine([
        job,
        options.info,
        ...options.own,
        EFFECT_ONLY,
      ]),
    );
  }
  const retry = literalIntegerOption(c, args[1], {
    key: "times",
    minimum: 0,
    message:
      "`retry` needs `{ times: N }`, where N is a finite nonnegative safe integer literal",
  });
  c = retry.context;
  c = c.fact(node, { kind: "retry", times: retry.value });
  return c.finish(
    node,
    job.type,
    combine([job, retry.info, EFFECT_ONLY]),
  );
}

/** The option keys of each call. Only `retry` takes a `schedule`. */
const OPTION_KEYS: Readonly<Record<"retry" | "repeat", readonly string[]>> = {
  retry: ["times", "schedule", "while"],
  repeat: ["times", "while"],
};

/** The option keys of a call as source text. */
function keyList(call: "retry" | "repeat"): string {
  const keys = OPTION_KEYS[call].map((key) => `\`${key}\``);
  if (keys.length === 2) return keys.join(" or ");
  return `${keys.slice(0, -1).join(", ")}, or ${keys[keys.length - 1]}`;
}

/** True for a literal record of the one field `times`: the form that lowers to `retry`. */
function timesOnlyOption(c: EffectContext, arg: Arg): boolean {
  if (
    arg.pre !== undefined ||
    kindOf(c.tree, arg.node) !== SyntaxKind.RecordExpr
  ) return false;
  const fields = c.kids(arg.node);
  if (
    fields.length !== 1 || kindOf(c.tree, fields[0]) !== SyntaxKind.RecordField
  ) {
    return false;
  }
  return recordFieldParts(c.tree, fields[0])?.label === "times";
}

/** What `callOptions` needs to know about a retry or a repeat call. */
type OptionsSpec = {
  /** The builtin name, used in messages. */
  readonly name: "retry" | "repeat";
  /** The values that a `schedule` input must accept, each with its display label. Empty for `repeat`. */
  readonly inputs: readonly {
    readonly label: string;
    readonly type: TypeRef;
  }[];
  /** The one type that the predicate receives. */
  readonly element: TypeRef;
};

/** The label, name, and value of a `name: value` option field, or undefined after a diagnostic. */
function optionField(
  c: EffectContext,
  call: string,
  field: NodeId,
):
  | { readonly label: NodeId; readonly name: string; readonly value: NodeId }
  | undefined {
  const parts = recordFieldParts(c.tree, field);
  if (parts?.value === undefined) {
    c = c.report(
      "type-mismatch/010",
      `\`${call}\` options need the form \`name: value\``,
      field,
    );
    return undefined;
  }
  return { label: parts.labelNode, name: parts.label, value: parts.value };
}

/** The parts of an options record that differ between the calls that take one. */
type OptionFrame = {
  readonly call: string;
  readonly keys: readonly string[];
  /** The keys as source text, for the messages. */
  readonly keyText: string;
  /** Checks the value of one field and gives its info. */
  readonly check: (name: string, value: NodeId) => NodeInfo;
};

/**
 * Checks an options record literal: each key is one of `frame.keys`, at most
 * once. A record of another form reports and gives the info of its value
 * alone. The result is the info of the record with its checked fields.
 */
function optionRecord(
  c: EffectContext,
  arg: Arg,
  frame: OptionFrame,
): NodeInfo {
  const call = frame.call;
  if (
    arg.pre !== undefined ||
    kindOf(c.tree, arg.node) !== SyntaxKind.RecordExpr
  ) {
    c = c.report(
      "type-mismatch/010",
      `\`${call}\` needs an options record with ${frame.keyText}`,
      arg.node,
    );
    return c.argInfo(arg, undefined);
  }
  const fields = c.kids(arg.node);
  if (fields.length === 0) {
    c = c.report(
      "type-mismatch/010",
      `\`${call}\` needs at least one of ${frame.keyText}`,
      arg.node,
    );
  }
  const infos: NodeInfo[] = [];
  const types: { name: string; type: TypeRef; optional: boolean }[] = [];
  let seen = emptySet<string>();
  for (const field of fields) {
    const parsed = optionField(c, call, field);
    if (parsed === undefined) continue;
    const name = parsed.name;
    const info = frame.check(name, parsed.value);
    if (!frame.keys.includes(name)) {
      const message =
        name === "until" && (call === "retry" || call === "repeat")
          ? `replace the \`until\` option of \`${call}\` with \`while\` using \`!stop(value)\`. With both predicates, use \`keep(value) && !stop(value)\``
          : `\`${call}\` has no option \`${name}\`; the options are ${
            frame.keys.join(", ")
          }`;
      c = c.report(
        "type-mismatch/010",
        message,
        parsed.label,
      );
    } else if (seen.has(name)) {
      c = c.report(
        "type-mismatch/010",
        `\`${call}\` option \`${name}\` appears twice`,
        parsed.label,
      );
    } else {
      types[types.length] = { name: name, type: info.type, optional: false };
    }
    seen = seen.add(name);
    infos[infos.length] = info;
  }
  return c.finish(arg.node, c.table.record(types), combine(infos));
}

/**
 * Checks the options and carries the predicate's effects into the call.
 * Only `retry` takes a `schedule` option.
 */
function callOptions(
  c: EffectContext,
  arg: Arg,
  spec: OptionsSpec,
): { readonly info: NodeInfo; readonly own: readonly EffectSet[] } {
  const call = spec.name;
  const own: EffectSet[] = [];
  const info = optionRecord(c, arg, {
    call: call,
    keys: OPTION_KEYS[call],
    keyText: keyList(call),
    check: (name, value) => {
      const valueArg: Arg = { node: value };
      // Preserve the old input context for a rejected `until` predicate.
      if (name === "while" || name === "until") {
        const checked = c.callback(
          call,
          valueArg,
          [spec.element],
          c.table.boolean,
          true,
        ).info;
        const cb = c.functionOf(checked.type);
        if (cb !== undefined) {
          c = c.checkFit(
            value,
            cb.result,
            c.table.boolean,
            `the ${call} \`${name}\` result`,
          );
          if (call === "retry") {
            c = checkRetrySafety(
              c,
              value,
              arrowBodyOrSelf(c.tree, value) ?? value,
              cb.requirements,
              false,
            );
          }
          own[own.length] = invocationOf(cb);
        }
        return checked;
      }
      const checked = c.argInfo(valueArg, undefined);
      if (name === "schedule" && call === "retry") {
        c = schedulePolicy(c, value, checked, spec);
      } else if (name === "times") {
        c = timesValue(c, value, call);
      }
      return checked;
    },
  });
  return { info: info, own: own };
}

function timesValue(
  c: EffectContext,
  value: NodeId,
  call: string,
): EffectContext {
  const literal = kindOf(c.tree, value) === SyntaxKind.LiteralExpr
    ? literalOf(c.tree, value)
    : undefined;
  if (
    typeof literal !== "number" || !Number.isSafeInteger(literal) || literal < 0
  ) {
    c = c.report(
      "type-mismatch/010",
      `\`${call}\` needs \`times\` to be a finite nonnegative safe integer literal`,
      value,
    );
  }
  return c;
}

/** Checks that the RetrySchedule of a `retry` `schedule` option accepts every failure of the call. */
function schedulePolicy(
  c: EffectContext,
  value: NodeId,
  info: NodeInfo,
  spec: OptionsSpec,
): EffectContext {
  const policy = c.table.node(c.table.unfold(info.type));
  if (policy.kind === "retry-schedule") {
    for (const input of spec.inputs) {
      const label = input.label;
      const type = input.type;
      if (!c.assignable(type, policy.error)) {
        c = c.report(
          "type-mismatch/003",
          `the ${spec.name} schedule does not accept ${label}`,
          value,
        );
      }
    }
    return c;
  }
  if (!c.isError(info.type)) {
    c = c.report(
      "type-mismatch/010",
      `\`${spec.name}\` needs a RetrySchedule in \`schedule\``,
      value,
    );
  }
  return c;
}

/** `repeat(job)` runs without end; `repeat(job, options)` returns the last success. */
function repeatCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const job = c.suspendExpr(
    args[0].node,
    args[1] === undefined ? undefined : expected,
  );
  c = c.fact(node, { kind: "repeat", options: args.length === 2 });
  if (args[1] === undefined) {
    return c.finish(
      node,
      c.table.never,
      combine([job, EFFECT_ONLY]),
    );
  }
  const options = callOptions(c, args[1], {
    name: "repeat",
    inputs: [],
    element: job.type,
  });
  return c.finish(
    node,
    job.type,
    combine([
      job,
      options.info,
      ...options.own,
      EFFECT_ONLY,
    ]),
  );
}

function retryScheduleCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const expectedType = expected === undefined
    ? undefined
    : c.table.node(c.table.unfold(expected));
  const errorHint = expectedType?.kind === "retry-schedule"
    ? expectedType.error
    : undefined;
  const info = errorHint === undefined
    ? c.argInfo(args[0], undefined)
    : c.callback(
      "retrySchedule",
      args[0],
      [errorHint, c.table.int],
      c.table.option(c.table.named(DURATION_ID)),
      false,
    ).info;
  const fn = c.functionOf(info.type);
  if (fn === undefined) {
    if (!c.isError(info.type)) {
      c = c.report(
        "type-mismatch/010",
        "`retrySchedule` needs a function",
        args[0].node,
      );
    }
    return c.finish(node, c.table.error, combine([info]));
  }
  if (fn.parameters.length !== 2) {
    c = c.report(
      "type-mismatch/004",
      "the retry schedule callback takes an error and an attempt number",
      args[0].node,
    );
    return c.finish(node, c.table.error, combine([info]));
  }
  const error = c.table.node(c.table.unfold(fn.parameters[0]));
  if (error.kind !== "named" || !isErrorId(error.id)) {
    c = c.report(
      "type-mismatch/010",
      "the retry schedule callback needs a declared error parameter",
      args[0].node,
    );
  }
  if (
    errorHint === undefined &&
    !c.isError(fn.parameters[1]) &&
    !c.assignable(c.table.int, fn.parameters[1])
  ) {
    c = c.report(
      "type-mismatch/003",
      `the retry attempt number has type ${
        showType(c.table, fn.parameters[1])
      }, which does not accept int`,
      args[0].node,
    );
  }
  c = c.checkFit(
    args[0].node,
    fn.result,
    c.table.option(c.table.named(DURATION_ID)),
    "the retry delay",
  );
  if (isEffectfulFunction(fn)) {
    c = c.report(
      "execution-mode/001",
      "the retry schedule callback must be pure",
      args[0].node,
    );
  } else if (
    args[0].pre === undefined && !c.isError(fn.result) &&
    c.assignable(fn.result, c.table.option(c.table.named(DURATION_ID)))
  ) {
    c = c.requireRetryScheduleDelay(args[0].node, fn.result);
  }
  const type = error.kind === "named" && isErrorId(error.id)
    ? c.table.retrySchedule(fn.parameters[0])
    : c.table.error;
  return c.finish(node, type, combine([info]));
}

function deferCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const expectedEffect = expected === undefined
    ? undefined
    : c.table.node(c.table.unfold(expected));
  const hint = expectedEffect?.kind === "effect"
    ? expectedEffect.result
    : undefined;
  const job = c.suspendExpr(args[0].node, hint);
  const resultType = hint !== undefined ? job.type : c.widen(job.type);
  return c.finish(
    node,
    c.table.effect(resultType, job.failures, job.requirements),
    PURE_EFFECTS,
  );
}

function timeoutCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const job = c.suspendExpr(args[0].node, expected);
  const duration = durationInfo(c, args[1], "timeout");
  const own: EffectSet = {
    failures: [TIMEOUT_ERROR_ID],
    requirements: [],
    mode: "effect",
  };
  return c.finish(
    node,
    job.type,
    combine([job, duration, own]),
  );
}

function uninterruptibleCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const job = c.suspendExpr(args[0].node, expected);
  return c.finish(
    node,
    job.type,
    combine([job, EFFECT_ONLY]),
  );
}

function sleepCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const duration = durationInfo(c, args[0], "sleep");
  return c.finish(node, c.table.unit, combine([duration, EFFECT_ONLY]));
}

function randomIntCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const infos = args.map((arg, index) => {
    const info = c.argInfo(arg, c.table.int);
    c = c.checkFit(
      arg.node,
      info.type,
      c.table.int,
      index === 0 ? "the randomInt minimum" : "the randomInt maximum",
    );
    return info;
  });
  if (
    !c.isError(infos[0].type) && !c.isError(infos[1].type) &&
    c.assignable(infos[0].type, c.table.int) &&
    c.assignable(infos[1].type, c.table.int)
  ) {
    c = c.requireOrderedBounds(node, args[0].node, args[1].node);
  }
  return c.finish(node, c.table.int, combine([...infos, EFFECT_ONLY]));
}

const LOG_KEYS: readonly string[] = ["level", "fields"];

/** `log(message)` and `log(message, { level?, fields? })`: one log entry, with no failure. */
function logCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const message = c.argInfo(args[0], c.table.string);
  const messageSecret = c.table.secretOf(message.type);
  if (messageSecret !== undefined) {
    c = c.report(
      "secret/001",
      `\`log\` cannot log secret type \`${
        shortName(messageSecret)
      }\`; use \`declassify\` only at an authorized boundary`,
      args[0].node,
    );
  } else {
    c = c.checkFit(
      args[0].node,
      message.type,
      c.table.string,
      "the log message",
    );
  }
  const infos: NodeInfo[] = [message];
  let level: LogLevel = "info";
  let fields = false;
  if (args[1] !== undefined) {
    const options = logOptions(c, args[1]);
    infos[infos.length] = options.info;
    level = options.level;
    fields = options.fields;
  }
  c = c.fact(node, { kind: "log", level: level, fields: fields });
  return c.finish(node, c.table.unit, combine([...infos, EFFECT_ONLY]));
}

/** Checks the literal options record of `log`: `level` and `fields`, each at most once. */
function logOptions(
  c: EffectContext,
  arg: Arg,
): {
  readonly info: NodeInfo;
  readonly level: LogLevel;
  readonly fields: boolean;
} {
  let level: LogLevel = "info";
  let hasFields = false;
  const info = optionRecord(c, arg, {
    call: "log",
    keys: LOG_KEYS,
    keyText: "`level` or `fields`",
    check: (name, value) => {
      const checked = c.argInfo({ node: value }, undefined);
      if (name === "level") level = logLevel(c, value) ?? level;
      else if (name === "fields") {
        c = logFields(c, value, checked);
        hasFields = true;
      }
      return checked;
    },
  });
  return { info: info, level: level, fields: hasFields };
}

/** The level of a literal `level` option, or undefined after a diagnostic. */
function logLevel(c: EffectContext, value: NodeId): LogLevel | undefined {
  const literal = kindOf(c.tree, value) === SyntaxKind.LiteralExpr
    ? literalOf(c.tree, value)
    : undefined;
  const level = LOG_LEVELS.find((candidate) => candidate === literal);
  if (level === undefined) {
    c = c.report(
      "type-mismatch/010",
      `\`log\` needs \`level\` to be one of the string literals ${
        LOG_LEVELS.map((l) => `"${l}"`).join(", ")
      }`,
      value,
    );
  }
  return level;
}

/** A `fields` option is a record literal whose field values are data. */
function logFields(
  c: EffectContext,
  value: NodeId,
  info: NodeInfo,
): EffectContext {
  if (kindOf(c.tree, value) !== SyntaxKind.RecordExpr) {
    c = c.report(
      "type-mismatch/010",
      "`log` needs `fields` to be a record literal",
      value,
    );
    return c;
  }
  const record = c.table.node(c.table.unfold(info.type));
  if (record.kind !== "record") return c;
  for (const field of record.fields) {
    const fieldSecret = c.table.secretOf(field.type);
    if (fieldSecret !== undefined) {
      c = c.report(
        "secret/001",
        `\`log\` field \`${field.name}\` holds secret type \`${
          shortName(fieldSecret)
        }\`, which cannot be logged; use \`declassify\` only at an authorized boundary`,
        value,
      );
    } else if (!dataOnly(c.table, field.type, "value", true)) {
      c = c.report(
        "type-mismatch/010",
        `\`log\` field \`${field.name}\` must be data, but has type ${
          showType(c.table, field.type)
        }`,
        value,
      );
    }
  }
  return c;
}

function durationInfo(c: EffectContext, arg: Arg, name: string): NodeInfo {
  const duration = c.table.named(DURATION_ID);
  const info = c.argInfo(arg, duration);
  c = c.checkFit(arg.node, info.type, duration, `the ${name} duration`);
  if (
    arg.pre === undefined && !c.isError(info.type) &&
    c.assignable(info.type, duration)
  ) {
    c = c.requireNonNegDuration(
      arg.node,
      info.type,
      `the ${name} duration`,
    );
  }
  return info;
}

function runCall(
  c: EffectContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const value = c.argInfo(args[0], undefined);
  const type = c.table.node(c.table.unfold(value.type));
  if (type.kind !== "effect") {
    if (!c.isError(value.type)) {
      c = c.report(
        "type-mismatch/010",
        `\`run\` needs an Effect value, but the argument has type ${
          showType(c.table, value.type)
        }`,
        args[0].node,
      );
    }
    return c.finish(node, c.table.error, combine([value, EFFECT_ONLY]));
  }
  return c.finish(
    node,
    type.result,
    combine([
      value,
      {
        failures: type.failures,
        requirements: type.requirements,
        mode: "effect",
      },
    ]),
  );
}

function raceListInput(
  c: EffectContext,
  arg: Arg,
  expected: TypeRef | undefined,
): {
  readonly listInfo: NodeInfo;
  readonly result: TypeRef;
  readonly failures: readonly ErrorId[];
  readonly requirements: readonly CapabilityId[];
} | undefined {
  if (
    arg.pre !== undefined ||
    kindOf(c.tree, arg.node) !== SyntaxKind.ListExpr
  ) {
    return undefined;
  }
  const elements = c.kids(arg.node);
  if (elements.some((el) => kindOf(c.tree, el) === SyntaxKind.SpreadElement)) {
    return undefined;
  }
  const table = c.table;
  const eagerInfos: EffectSet[] = [];
  const results: TypeRef[] = [];
  const failures: ErrorId[] = [];
  const requirements: CapabilityId[] = [];
  for (const element of elements) {
    const checked = c.suspendNonEffect(element, expected);
    const unfolded = table.node(table.unfold(checked.type));
    if (unfolded.kind === "effect") {
      eagerInfos[eagerInfos.length] = checked;
      results[results.length] = unfolded.result;
      for (const f of unfolded.failures) failures[failures.length] = f;
      for (const r of unfolded.requirements) {
        requirements[requirements.length] = r;
      }
    } else {
      eagerInfos[eagerInfos.length] = PURE_EFFECTS;
      results[results.length] = expected !== undefined
        ? checked.type
        : c.widen(checked.type);
      for (const f of checked.failures) failures[failures.length] = f;
      for (const r of checked.requirements) {
        requirements[requirements.length] = r;
      }
    }
  }
  let common: TypeRef | undefined;
  for (const candidate of results) {
    if (c.isError(candidate)) {
      common = table.error;
      break;
    }
    if (common === undefined) {
      common = candidate;
    } else if (c.assignable(candidate, common)) {
      // keep common
    } else if (c.assignable(common, candidate)) {
      common = candidate;
    } else {
      c = c.report(
        "type-mismatch/010",
        "`race` needs compatible success types",
        arg.node,
      );
      common = table.error;
      break;
    }
  }
  const joined = common ?? table.never;
  c = c.fact(arg.node, { kind: "list", shape: "array" });
  const listInfo = c.finish(
    arg.node,
    table.array(table.effect(joined, failures, requirements)),
    combine(eagerInfos),
  );
  return {
    listInfo: listInfo,
    result: joined,
    failures: failures,
    requirements: requirements,
  };
}

function raceCall(
  c: EffectContext,
  node: NodeId,
  arg: Arg,
  expected: TypeRef | undefined,
): NodeInfo {
  const inlineList = raceListInput(c, arg, expected);
  if (inlineList !== undefined) {
    c = c.requireNonEmptyJobs(arg.node, inlineList.listInfo.type);
    c = checkRaceSafety(
      c,
      node,
      c.kids(arg.node),
      inlineList.requirements,
    );
    return c.finish(
      node,
      inlineList.result,
      combine([
        inlineList.listInfo,
        {
          failures: inlineList.failures,
          requirements: inlineList.requirements,
          mode: "effect",
        },
      ]),
    );
  }
  const jobs = c.argInfo(arg, undefined);
  const member = effectArrayMember(c, jobs, arg.node);
  if (arg.pre === undefined && member !== undefined) {
    c = c.requireNonEmptyJobs(arg.node, jobs.type);
    c = checkRaceSafety(c, node, undefined, member.requirements);
  }
  return c.finish(
    node,
    member === undefined ? c.table.error : member.result,
    combine([
      jobs,
      member === undefined ? EFFECT_ONLY : {
        failures: member.failures,
        requirements: member.requirements,
        mode: "effect",
      },
    ]),
  );
}

export function effectRows(): Pick<
  Rows<PreludeCallName, EffectContext>,
  | "fail"
  | "retry"
  | "repeat"
  | "retrySchedule"
  | "timeout"
  | "uninterruptible"
  | "now"
  | "log"
  | "random"
  | "randomInt"
  | "sleep"
  | "defer"
  | "run"
  | "race"
> {
  return {
    fail: {
      prologue: "own-arity",
      handle: (c, node, _name, args) => failCall(c, node, args),
    },
    retry: {
      prologue: direct(2, "effect", {
        bailFact: { kind: "retry", times: undefined },
      }),
      handle: (c, node, _name, args, expected) =>
        retryCall(c, node, args, expected),
    },
    repeat: {
      prologue: {
        arity: (_name, args) => args.length === 2 ? 2 : 1,
        bail: "effect",
        pipeline: "direct",
        usage: "`repeat` takes a job and optional options",
      },
      handle: (c, node, _name, args, expected) =>
        repeatCall(c, node, args, expected),
    },
    retrySchedule: {
      prologue: piped(1, "pure", { fact: { kind: "retry-schedule" } }),
      handle: (c, node, _name, args, expected) =>
        retryScheduleCall(c, node, args, expected),
    },
    timeout: {
      prologue: direct(2, "effect", { fact: { kind: "timeout" } }),
      handle: (c, node, _name, args, expected) =>
        timeoutCall(c, node, args, expected),
    },
    uninterruptible: {
      prologue: direct(1, "effect", { fact: { kind: "uninterruptible" } }),
      handle: (c, node, _name, args, expected) =>
        uninterruptibleCall(c, node, args, expected),
    },
    now: {
      prologue: direct(0, "effect", { fact: { kind: "now" } }),
      handle: (c, node) =>
        c.finish(node, c.table.named(INSTANT_ID), EFFECT_ONLY),
    },
    log: {
      prologue: {
        arity: (_name, args) => args.length === 2 ? 2 : 1,
        bail: "effect",
        pipeline: "direct",
        usage: "`log` takes a message and optional options",
        bailFact: { kind: "log", level: undefined, fields: false },
      },
      handle: (c, node, _name, args) => logCall(c, node, args),
    },
    random: {
      prologue: direct(0, "effect", { fact: { kind: "random" } }),
      handle: (c, node) => c.finish(node, c.table.number, EFFECT_ONLY),
    },
    randomInt: {
      prologue: direct(2, "effect", { fact: { kind: "random-int" } }),
      handle: (c, node, _name, args) => randomIntCall(c, node, args),
    },
    sleep: {
      prologue: direct(1, "effect", { fact: { kind: "sleep" } }),
      handle: (c, node, _name, args) => sleepCall(c, node, args),
    },
    defer: {
      prologue: direct(1, "pure", { fact: { kind: "defer" } }),
      handle: (c, node, _name, args, expected) =>
        deferCall(c, node, args, expected),
    },
    run: {
      prologue: piped(1, "effect", { fact: { kind: "run" } }),
      handle: (c, node, _name, args) => runCall(c, node, args),
    },
    race: {
      prologue: {
        arity: 1,
        bail: "effect",
        pipeline: "direct",
        usage:
          "`race` takes one array of jobs. Use `race([left, right])` for two jobs",
        fact: () => ({ kind: "race-all" }),
      },
      handle: (c, node, _name, args, expected) =>
        raceCall(c, node, args[0], expected),
    },
  };
}
