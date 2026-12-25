// Runtime behavior of `uninterruptible`. Each test compiles one
// module with independent validation, type-checks the emitted TypeScript under
// the strict target options, and runs it.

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

const PRELUDE = `import { Effect, Layer } from "effect";
import { Log, guarded, open, raced } from "./main.ts";
const events: string[] = [];
const Live = Layer.succeed(Log)({
  seen: (name) => Effect.sync(() => { events.push(name); }),
});
const tag = async (e: Effect.Effect<unknown, { readonly _tag: string }, Log>) => {
  const r = await Effect.runPromise(Effect.flip(e).pipe(Effect.provide(Live)));
  return r._tag;
};
`;

Deno.test("an uninterruptible job finishes before the TimeoutError surfaces", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const a = await tag(guarded());
const afterGuarded = [...events];
console.log(JSON.stringify({ a, afterGuarded }));
`,
  );
  assertEquals(result, {
    a: "TimeoutError",
    afterGuarded: ["done"],
  });
});

Deno.test("without uninterruptible the same job is cut off", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const a = await tag(open());
await new Promise((r) => setTimeout(r, 80));
console.log(JSON.stringify({ a, events }));
`,
  );
  assertEquals(result, { a: "TimeoutError", events: [] });
});

Deno.test("a race loser inside uninterruptible still completes its job", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const winner = await Effect.runPromise(raced().pipe(Effect.provide(Live)));
console.log(JSON.stringify({ winner, events }));
`,
  );
  assertEquals(result, { winner: 2, events: ["loser-done"] });
});
