// Runtime behavior of `uninterruptible`. Each test compiles one
// module with independent validation, type-checks the emitted TypeScript under
// the strict target options, and runs it. A test clock drives the delays, so
// machine load cannot change the order of the timers.

import { assertEquals } from "@std/assert";
import { compileAndRun } from "./target_helpers.ts";

// `race` accepts only `readonly` methods, so the recorder `Log.seen` has that marker.
const SOURCE = `type Int = int
type Name = string
export service Log { readonly seen(name: Name): void }
export const guarded = (): Int fails TimeoutError with Log.seen ~>
  timeout(uninterruptible({ sleep(40ms)
 Log.seen("done")
 1 }), 10ms)
export const open = (): Int fails TimeoutError with Log.seen ~>
  timeout({ sleep(40ms)
 Log.seen("done")
 1 }, 10ms)
export const raced = (): Int with Log.seen ~>
  race([
    uninterruptible({ sleep(40ms)
 Log.seen("loser-done")
 1 }),
    { sleep(5ms)
 2 }
  ])
`;

// Runs a program for 100 virtual milliseconds. Returns the events in order: each
// `Log.seen` call, and the result of the program or the tag of its failure.
const PRELUDE = `import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { guarded, Log, open, raced } from "./main.ts";
const run = (program: Effect.Effect<number, { readonly _tag: string }, Log>) => {
  const events: unknown[] = [];
  const add = (event: unknown) => { events.push(event); };
  const Live = Layer.succeed(Log)({
    seen: (name) => Effect.sync(() => add(name)),
  });
  return Effect.runPromise(Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      Effect.match(program.pipe(Effect.provide(Live)), {
        onFailure: (error) => add(error._tag),
        onSuccess: add,
      }),
    );
    for (let ms = 0; ms < 100; ms++) {
      yield* Effect.yieldNow;
      yield* TestClock.adjust(1);
    }
    yield* Fiber.join(fiber);
    return events;
  }).pipe(Effect.provide(TestClock.layer())));
};
`;

Deno.test("an uninterruptible job finishes before the TimeoutError surfaces", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
console.log(JSON.stringify(await run(guarded())));
`,
  );
  assertEquals(result, ["done", "TimeoutError"]);
});

Deno.test("without uninterruptible the same job is cut off", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
console.log(JSON.stringify(await run(open())));
`,
  );
  assertEquals(result, ["TimeoutError"]);
});

Deno.test("a race loser inside uninterruptible still completes its job", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
console.log(JSON.stringify(await run(raced())));
`,
  );
  assertEquals(result, ["loser-done", 2]);
});
