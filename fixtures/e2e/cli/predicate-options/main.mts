import { Clock, Effect, Layer, Schedule } from "effect";
import { TestClock } from "effect/testing";
import * as M from "./main.ts";

type Failure = M.JobFailed | M.SetupFailed | M.PredicateFailed;
function services(
  events: string[],
  setupFails = false,
  predicateFails = false,
) {
  let attempt = 0;
  let next = 0;
  const retryPredicate = (name: "keep" | "stop") => (error: M.JobFailed) =>
    Effect.suspend(() => {
      events.push(`${name}:${error.attempt}`);
      return predicateFails && name === "keep" && error.attempt === 2
        ? Effect.fail(new M.PredicateFailed({ label: name, value: 2 }))
        : Effect.succeed(name === "keep");
    });
  const repeatPredicate = (name: "keep" | "stop") => (value: number) =>
    Effect.sync(() => {
      events.push(`${name}:${value}`);
      return name === "keep" && value < 2;
    });
  function built<A>(event: string, value: A) {
    return Effect.sync(() => {
      events.push(event);
      return value;
    });
  }
  return Layer.mergeAll(
    Layer.succeed(M.Jobs)({
      attempt: () =>
        Effect.gen(function* () {
          const current = ++attempt;
          events.push(`job:${current}@${yield* Clock.currentTimeMillis}`);
          return yield* Effect.fail(new M.JobFailed({ attempt: current }));
        }),
      next: () => built(`next:${++next}`, next),
    }),
    Layer.succeed(M.Build)({
      retryStop: () =>
        Effect.suspend(() => {
          events.push("build:stop");
          return setupFails
            ? Effect.fail(new M.SetupFailed({ label: "stop" }))
            : Effect.succeed(retryPredicate("stop"));
        }),
      schedule: () =>
        Effect.sync(() => {
          events.push("build:schedule");
          const spaced: Schedule.Schedule<number, M.JobFailed> = Schedule
            .spaced(10);
          return Schedule.tap(spaced, ({ input }) =>
            Effect.sync(() =>
              events.push(`schedule:${input.attempt}`)
            ));
        }),
      retryKeep: () => built("build:keep", retryPredicate("keep")),
      repeatStop: () => built("build:repeat-stop", repeatPredicate("stop")),
      repeatKeep: () => built("build:repeat-keep", repeatPredicate("keep")),
    }),
  );
}
const tick = Effect.gen(function* () {
  while (true) {
    yield* TestClock.adjust(1);
    yield* Effect.yieldNow;
  }
});
async function observe<A>(
  program: Effect.Effect<A, Failure, M.Build | M.Jobs>,
  layer: ReturnType<typeof services>,
) {
  const result = Effect.match(program, {
    onFailure: (failure) => ({ failure }),
    onSuccess: (value) => ({ ok: value }),
  });
  return await Effect.runPromise(
    Effect.raceFirst(result.pipe(Effect.provide(layer)), tick).pipe(
      Effect.provide(TestClock.layer()),
    ),
  );
}
async function runRetry(setupFails = false, predicateFails = false) {
  const events: string[] = [];
  const layer = services(events, setupFails, predicateFails);
  return { outcome: await observe(M.retryRun(), layer), events };
}

const repeatEvents: string[] = [];
console.log(JSON.stringify({
  retry: await runRetry(),
  setup: await runRetry(true),
  predicate: await runRetry(false, true),
  repeat: {
    outcome: await observe(M.repeatRun(), services(repeatEvents)),
    events: repeatEvents,
  },
  until: M.until(),
}));
