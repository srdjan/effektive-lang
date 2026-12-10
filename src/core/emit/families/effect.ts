// Emission of the Effect builtins: defer, race-all, the retry and repeat forms,
// timeout, sleep, now, log, random, uninterruptible, and run.
import {
  callArguments,
  type Emitted,
  emitted,
  free,
  type Kid,
  plainEmitted,
  PREC,
} from "../emitted.ts";
import { alt, assignment, braces, type Doc, hard, indent } from "../doc.ts";
import {
  type ExprOf,
  hoistedOperands,
  type LeafOf,
  repeatOperands,
} from "../shape.ts";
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
    return plainEmitted([
      c.scope.schedule(),
      callArguments([kid(e.step, undefined)]),
    ]);
  }
  if (e.kind === "race-all") {
    const effect = c.scope.effect("Effect");
    if (e.jobs.kind === "array" && e.jobs.elements.length > 0) {
      return plainEmitted([
        `${effect}.raceAll`,
        callArguments([kid(e.jobs, undefined)]),
      ]);
    }
    const jobs = c.scope.temp();
    // Evaluate the array once before the empty check.
    return plainEmitted([
      `((${jobs}) => ${jobs}.length === 0 ? ${effect}.die(new RangeError("race of no jobs")) : ${effect}.raceAll(${jobs}))(`,
      free(kid(e.jobs, undefined)),
      ")",
    ]);
  }
  const unreachable: never = e;
  return unreachable;
}
/**
 * Runs `build` on a duration that has passed the negative check. The check is a
 * defect (a thrown RangeError inside `Effect.suspend`), like the retry delay.
 */
function guardedDuration(
  c: ExprCore,
  duration: Emitted,
  build: (ms: Emitted) => Emitted,
): Emitted {
  const ms = c.scope.temp();
  return suspendedBlock(c, [
    numberBinding(ms, duration),
    rangeGuard(`${ms} < 0`, "negative duration"),
    ["return ", free(build(plainEmitted(ms))), ";"],
  ]);
}
/** `Effect.suspend(() => { statements })`, one statement on each line. */
function suspendedBlock(c: ExprCore, statements: readonly Doc[]): Emitted {
  return plainEmitted([
    `${c.scope.effect("Effect")}.suspend(() => `,
    braces(statements),
    ")",
  ]);
}
function numberBinding(name: string, value: Emitted): Doc {
  return [assignment(`const ${name}: number`, free(value), undefined), ";"];
}
/**
 * `if (test) throw new RangeError(message);`. `deno fmt` adds braces when the
 * statement does not fit on its line.
 */
function rangeGuard(test: string, message: string): Doc {
  const raise: Doc = [
    "throw new RangeError",
    callArguments([plainEmitted(JSON.stringify(message))]),
    ";",
  ];
  return alt([
    [`if (${test}) `, raise],
    [`if (${test}) {`, indent([hard, raise]), hard, "}"],
  ]);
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
    // The bound check is a defect, like the negative duration.
    const random = c.scope.effect("Random");
    const min = c.scope.temp();
    const max = c.scope.temp();
    return suspendedBlock(c, [
      numberBinding(min, children[0]),
      numberBinding(max, children[1]),
      rangeGuard(`!(${max} > ${min})`, "randomInt needs max greater than min"),
      [
        "return ",
        `${random}.nextIntBetween`,
        callArguments([
          plainEmitted(min),
          plainEmitted(max),
          plainEmitted("{ halfOpen: true }"),
        ]),
        ";",
      ],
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
        callArguments([job, options ?? c.pure(e.options, undefined)]),
      ]);
  }
  if (e.kind === "timeout") {
    const hoisted = e.job.execution === "effect";
    return guardedDuration(
      c,
      children[hoisted ? 1 : 0],
      (ms) =>
        plainEmitted([
          `${effect}.timeout`,
          callArguments([
            c.suspended(e.job, hoisted ? children[0] : undefined),
            ms,
          ]),
        ]),
    );
  }
  if (e.kind === "uninterruptible") {
    const job = hoistedOperands([e.job], children)[0];
    return plainEmitted([
      `${effect}.uninterruptible`,
      callArguments([c.suspended(e.job, job)]),
    ]);
  }
  if (e.kind === "sleep") {
    return guardedDuration(
      c,
      children[0],
      (ms) => plainEmitted([`${effect}.sleep`, callArguments([ms])]),
    );
  }
  const unreachable: never = e;
  return unreachable;
}
