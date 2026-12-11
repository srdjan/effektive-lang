// Runtime behavior of `timeout` and `sleep`. Each test compiles one
// module with independent validation, type-checks the emitted TypeScript under
// the strict target options, and runs it.

import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/mod.ts";
import { compileAndRun } from "./target_helpers.ts";

const SOURCE = `type Int = int
type Wait = { ms: Duration } where (w) => w.ms >= 0ms
export service Files {
  open(): { wait: () ~> Int, close: () ~> void }
  mark(): Int
}
export const fast = (): Int fails TimeoutError ~> timeout(7, 1s)
export const slow = (): Int with Files.open | Files.mark ~>
  try {
    timeout(
      using (file = Files.open()) { file.wait() } finally { file.close() },
      20ms
    )
  } catch {
    TimeoutError(e) => Files.mark()
  }
export const limit = (wait: Wait): Int fails TimeoutError ~> timeout(1, wait.ms)
export const hang = (): Int fails TimeoutError ~>
  timeout({ sleep(5s)
 1 }, 10ms)
export const nap = (ms: Int): void ~> {
  const wait = ms * 1ms
  if (wait >= 0ms) { sleep(wait) } else { sleep(0ms) }
}
`;

Deno.test("timeout returns the job value, raises TimeoutError, and finalizes before the handler", async () => {
  const result = await compileAndRun(
    SOURCE,
    `import { Effect, Layer } from "effect";
import { Files, fast, slow } from "./main.ts";
const events: string[] = [];
const Live = Layer.succeed(Files)({
  open: () => Effect.sync(() => ({
    wait: () => Effect.never,
    close: () => Effect.sync(() => { events.push("release"); }),
  })),
  mark: () => Effect.sync(() => { events.push("handler"); return -1; }),
});
const fastValue = await Effect.runPromise(fast());
const slowValue = await Effect.runPromise(slow().pipe(Effect.provide(Live)));
console.log(JSON.stringify({ fastValue, slowValue, events }));
`,
  );
  assertEquals(result, {
    fastValue: 7,
    slowValue: -1,
    events: ["release", "handler"],
  });
});

Deno.test("an uncaught timeout fails with the Cause.TimeoutError tag", async () => {
  const result = await compileAndRun(
    SOURCE,
    `import { Effect } from "effect";
import { hang } from "./main.ts";
const exit = await Effect.runPromise(Effect.flip(hang()));
console.log(JSON.stringify({ tag: exit._tag }));
`,
  );
  assertEquals(result, { tag: "TimeoutError" });
});

Deno.test("a negative or unproved duration is rejected at compile time for timeout and for sleep", () => {
  const rejected = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "main.eff": [
        "type Int = int",
        "export const negTimeout = (): Int fails TimeoutError ~> timeout(1, 0ms - 1ms)",
        "export const negSleep = (): void ~> sleep(0ms - 1ms)",
        "export const unguarded = (ms: Int): void ~> sleep(ms * 1ms)",
      ].join("\n"),
    }),
    "",
    ["main.eff"],
  );
  assert(rejected.ok);
  assertEquals(
    rejected.value.diagnostics.map((d) => d.code),
    ["type-mismatch/013", "type-mismatch/013", "type-mismatch/013"],
  );
});

Deno.test("sleep waits for the duration and returns void", async () => {
  const result = await compileAndRun(
    SOURCE,
    `import { Effect } from "effect";
import { limit, nap } from "./main.ts";
const start = Date.now();
const value = await Effect.runPromise(nap(60));
const limited = await Effect.runPromise(limit({ ms: 1000 }));
console.log(JSON.stringify({ elapsed: Date.now() - start >= 50, value: value === undefined, limited }));
`,
  );
  assertEquals(result, { elapsed: true, value: true, limited: 1 });
});
