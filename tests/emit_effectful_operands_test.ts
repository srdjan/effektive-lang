// Tests for the text that the emitter writes when the job of retry, repeat, or
// a retry schedule is an effectful expression. The emitter runs the expression
// once, before the builtin, and passes the result to the builtin.

import { assert, assertStringIncludes } from "@std/assert";
import { emitFiles } from "./helpers.ts";

const HEAD = `type Int = int
type Bool = boolean
const make = (): Int => { sleep(1ms)
  1 }
`;

function emit(text: string): string {
  const emitted = emitFiles({ "effektive.json": "{}", "m.eff": text }, [
    "m.eff",
  ]).get("m");
  assert(emitted !== undefined, "module m was not emitted");
  return emitted.text;
}

Deno.test("a retry job suspends directly while an effectful while option binds first", () => {
  const output = emit(
    HEAD + `export const main = (): Int => retry(make(), { times: 0 })\n`,
  );
  assertStringIncludes(
    output,
    "Effect.retry(Effect.suspend(() => make()), { times: 0 })",
  );
});

const SERVICE = `service Clock { now(): Int }
const live = layer(Clock, { now: () => 1 })
const makeLayer = (): Layer<Clock> => { sleep(1ms)
  layer(Clock, { now: () => 1 }) }
const makeJob = (): Int with Clock.now => { sleep(1ms)
  Clock.now() }
`;

const SCHEDULE = `error E = { code: Int }
const stepNone = (error: E, attempt: Int): Option<Duration> => None
const makeStep = (n: Int): pure (error: E, attempt: Int) => Option<Duration> =>
  (error: E, attempt: Int) => None
const makeStepE = (): pure (error: E, attempt: Int) => Option<Duration> => { sleep(1ms)
  (error: E, attempt: Int) => None }
`;

Deno.test("a timeout duration is checked before timeout while its job is suspended", () => {
  const output = emit(
    HEAD +
      `export const main = (): Int fails TimeoutError => timeout(make(), 1s)\n`,
  );
  assertStringIncludes(
    output,
    '    const $t0: number = 1000;\n    if ($t0 < 0) throw new RangeError("negative duration");\n    return Effect.timeout(Effect.suspend(() => make()), $t0);\n',
  );
});

Deno.test("an uninterruptible job suspends directly inside Effect.uninterruptible", () => {
  const output = emit(
    HEAD + `export const main = (): Int => uninterruptible(make())\n`,
  );
  assertStringIncludes(
    output,
    "Effect.uninterruptible(Effect.suspend(() => make()))",
  );
});

Deno.test("an effectful provide layer is bound before provide", () => {
  const output = emit(
    HEAD + SERVICE +
      `export const main = (): Int => provide(makeLayer(), makeJob())\n`,
  );
  assertStringIncludes(
    output,
    "const $t0: Layer.Layer<Clock> = yield* makeLayer();\n" +
      "    return yield* Effect.provide(Effect.suspend(() => makeJob()), $t0);",
  );
});

Deno.test("an effectful provide layer is bound before inline provide job", () => {
  const output = emit(
    HEAD + SERVICE +
      `export const main = (): Int => provide(makeLayer(), Clock.now())\n`,
  );
  assertStringIncludes(
    output,
    "const $t0: Layer.Layer<Clock> = yield* makeLayer();\n" +
      "    return yield* Effect.provide(",
  );
});

Deno.test("an effectful retrySchedule step runs once, as the argument of the schedule helper", () => {
  const output = emit(
    HEAD + SCHEDULE +
      `export const main = (): RetrySchedule<E> => retrySchedule(makeStepE())\n`,
  );
  assertStringIncludes(
    output,
    "export const main = (): Effect.Effect<Schedule.Schedule<number, E>> =>\n" +
      "  Effect.gen(function* () {\n" +
      "    return $schedule(yield* makeStepE());\n" +
      "  });\n",
  );
});

Deno.test("a computed pure retrySchedule step runs once, as the argument of the schedule helper", () => {
  const output = emit(
    HEAD + SCHEDULE +
      `export const main = (n: Int): RetrySchedule<E> => retrySchedule(makeStep(n))\n`,
  );
  assertStringIncludes(
    output,
    "export const main = (n: Int): Schedule.Schedule<number, E> =>\n" +
      "  $schedule(makeStep(n));\n",
  );
});

Deno.test("the schedule helper applies the step on each attempt and checks the delay", () => {
  const output = emit(
    HEAD + SCHEDULE +
      `export const main = (): RetrySchedule<E> => retrySchedule(stepNone)\n`,
  );
  assertStringIncludes(
    output,
    "const $schedule = <E>(\n" +
      "  step: (error: E, attempt: number) => Option.Option<number>,\n" +
      "): Schedule.Schedule<number, E> =>\n" +
      "  Schedule.fromStepWithMetadata<E, number, never, never, never, never>(\n" +
      "    Effect.succeed((meta: Schedule.InputMetadata<E>) => {\n" +
      "      const delay = step(meta.input, meta.attempt);\n" +
      "      if (Option.isNone(delay)) return Cause.done(meta.attempt);\n" +
      '      if (delay.value < 0) throw new RangeError("negative retry delay");\n' +
      "      return Effect.succeed([meta.attempt, Duration.millis(delay.value)]);\n" +
      "    }),\n" +
      "  );\n",
  );
  assertStringIncludes(
    output,
    "export const main = (): Schedule.Schedule<number, E> => $schedule(stepNone);\n",
  );
});

Deno.test("a retry schedule type that does not fit breaks its type arguments", () => {
  const output = emit(
    `type Int = int
error RetryableUpstreamGatewayTimeoutFailure = { code: Int }
const stepNone = (error: RetryableUpstreamGatewayTimeoutFailure, attempt: Int): Option<Duration> => None
export const run = (attempt: Int): Int => {
  if (attempt > 0) {
    const policy = retrySchedule(stepNone)
  }
  1
}
`,
  );
  assertStringIncludes(
    output,
    "      const policy: Schedule.Schedule<\n" +
      "        number,\n" +
      "        RetryableUpstreamGatewayTimeoutFailure\n" +
      "      > = $schedule(stepNone);\n",
  );
});
