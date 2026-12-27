// Emission of the Effect builtins: defer, race-all, the retry and repeat forms,
// timeout, sleep, now, log, random, uninterruptible, and run.
import {
  callArguments,
  type Emitted,
  emitted,
  type Kid,
  plainEmitted,
  PREC,
} from "../emitted.ts";
import {
  type ExprOf,
  hoistedOperands,
  type LeafOf,
  repeatOperands,
} from "../shape.ts";
import type { Expr, Type } from "../../ir.ts";
import type { ExprCore } from "./context.ts";
type EffectStructuralKind = "defer" | "retry-schedule" | "race-all";
type EffectLeafKind = LeafOf<
  | "retry"
  | "retry-with-schedule"
  | "run"
  | "timeout"
  | "repeat"
  | "sleep"
  | "now"
  | "log"
  | "random"
  | "random-int"
  | "uninterruptible"
>;
export function effectStructural(
  c: ExprCore,
  e: ExprOf<EffectStructuralKind>,
  kid: Kid,
): Emitted {
  if (e.kind === "defer") {
    const effect = c.scope.effect("Effect");
    const from = c.functionTypeOf(e.job.type);
    const job = from !== undefined && from.execution === "pure"
      ? kid(e.job, { ...from, execution: "effect" })
      : kid(e.job, undefined);
    return plainEmitted([`${effect}.suspend`, callArguments([job])]);
  }
  if (e.kind === "retry-schedule") {
    // The step expression runs once, at the call. The schedule applies its value on each attempt.
    const step = c.functionTypeOf(e.step.type);
    const attempt: Type = { kind: "primitive", name: "int" };
    const expected: Type | undefined = step === undefined
      ? undefined
      : { ...step, parameters: [step.parameters[0], attempt] };
    return plainEmitted([
      c.scope.schedule(),
      callArguments([kid(e.step, expected)]),
    ]);
  }
  if (e.kind === "race-all") {
    const effect = c.scope.effect("Effect");
    return plainEmitted([
      `${effect}.raceAll`,
      callArguments([kid(e.jobs, undefined)]),
    ]);
  }
  const unreachable: never = e;
  return unreachable;
}
/** The type of the options of a repeat, whose `while` reads the result of the job. */
function repeatOptionsType(c: ExprCore, options: Expr, result: Type): Type {
  const type = c.scope.resolve(options.type);
  if (type.kind !== "record") return type;
  const fields = type.fields.map((field) => {
    const condition = c.functionTypeOf(field.type);
    return condition === undefined
      ? field
      : { ...field, type: { ...condition, parameters: [result] } };
  });
  return { ...type, fields: fields };
}
export function effectLeaf(
  c: ExprCore,
  e: ExprOf<EffectLeafKind>,
  children: readonly Emitted[],
): Emitted {
  if (e.kind === "now") {
    return plainEmitted(`${c.scope.effect("Clock")}.currentTimeMillis`);
  }
  if (e.kind === "random") {
    return plainEmitted(`${c.scope.effect("Random")}.next`);
  }
  const effect = c.scope.effect("Effect");
  if (e.kind === "log") {
    // `annotateLogs(effect, record)` evaluates the message, then the fields, once.
    const entry = plainEmitted([
      // The Effect severity is the level name with a capital first letter.
      `${effect}.logWithLevel("${
        e.level.charAt(0).toUpperCase() + e.level.slice(1)
      }")`,
      callArguments([children[0]]),
    ]);
    return children[1] === undefined ? entry : plainEmitted([
      `${effect}.annotateLogs`,
      callArguments([entry, children[1]]),
    ]);
  }
  if (e.kind === "random-int") {
    const random = c.scope.effect("Random");
    return plainEmitted([
      `${random}.nextIntBetween`,
      callArguments([
        children[0],
        children[1],
        plainEmitted("{ halfOpen: true }"),
      ]),
    ]);
  }
  if (e.kind === "run") {
    return children[0];
  }
  if (e.kind === "retry") {
    const hoisted = hoistedOperands([e.job], children)[0];
    const job = c.suspended(e.job, hoisted);
    const options = emitted(`{ times: ${e.times} }`, PREC.member, {
      huggable: true,
    });
    return plainEmitted([`${effect}.retry`, callArguments([job, options])]);
  }
  if (e.kind === "retry-with-schedule") {
    const operands = hoistedOperands([e.job, e.options], children);
    const jobValue = operands[0];
    const options = operands[1];
    return plainEmitted([
      `${effect}.retry`,
      callArguments([
        c.suspended(e.job, jobValue),
        options ?? c.pure(e.options, undefined),
      ]),
    ]);
  }
  if (e.kind === "repeat") {
    const operands = hoistedOperands(repeatOperands(e), children);
    const jobValue = operands[0];
    const options = operands[1];
    const job = c.suspended(e.job, jobValue);
    return e.options === null
      ? plainEmitted([`${effect}.forever`, callArguments([job])])
      : plainEmitted([
        `${effect}.repeat`,
        callArguments([
          job,
          options ?? c.pure(e.options, repeatOptionsType(c, e.options, e.type)),
        ]),
      ]);
  }
  if (e.kind === "timeout") {
    const hoisted = e.job.execution === "effect";
    return plainEmitted([
      `${effect}.timeout`,
      callArguments([
        c.suspended(e.job, hoisted ? children[0] : undefined),
        children[hoisted ? 1 : 0],
      ]),
    ]);
  }
  if (e.kind === "uninterruptible") {
    const job = hoistedOperands([e.job], children)[0];
    return plainEmitted([
      `${effect}.uninterruptible`,
      callArguments([c.suspended(e.job, job)]),
    ]);
  }
  if (e.kind === "sleep") {
    return plainEmitted([`${effect}.sleep`, callArguments([children[0]])]);
  }
  const unreachable: never = e;
  return unreachable;
}
