// Runtime behavior of `race(jobs)` over an array. Each test compiles
// one module with independent validation, type-checks the emitted TypeScript
// under the strict target options, and runs it.

import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/mod.ts";
import { compileAndRun } from "./target_helpers.ts";

// `race` accepts only `readonly` methods, so the recorder `Log.seen` has that marker.
const SOURCE = `type Int = int
type Name = string
export error Boom = {}
export service Log { readonly seen(name: Name): void }
const slow = (): Int with Log.seen ~> {
  try { sleep(200ms)
 3 } finally { Log.seen("slow-closed") }
}
const medium = (): Int with Log.seen ~> {
  try { sleep(100ms)
 2 } finally { Log.seen("medium-closed") }
}
const fast = (): Int ~> { sleep(10ms)
 1 }
export const firstWins = (): Int with Log.seen ~>
  race([slow(), medium(), fast()])
export const failSlow = (): Int fails Boom ~> { sleep(30ms)
 fail(Boom({})) }
export const failFast = (): Int fails Boom ~> { sleep(5ms)
 fail(Boom({})) }
export const allFail = (): Int fails Boom ~>
  race([failSlow(), failFast()])
export const guardedRace = (jobs: Effect<Int, never, never>[]): Int ~>
  if (len(jobs) > 0) { race(jobs) } else { 0 }
`;

const PRELUDE = `import { Effect, Layer } from "effect";
import { Log, firstWins, allFail, guardedRace } from "./main.ts";
const events: string[] = [];
const Live = Layer.succeed(Log)({
  seen: (name) => Effect.sync(() => { events.push(name); }),
});
`;

Deno.test("race over an array returns the first success and completes the loser finalizers", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const winner = await Effect.runPromise(firstWins().pipe(Effect.provide(Live)));
console.log(JSON.stringify({ winner, events: [...events].sort() }));
`,
  );
  assertEquals(result, {
    winner: 1,
    events: ["medium-closed", "slow-closed"],
  });
});

Deno.test("race over an array fails with a job failure when every job fails", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const failure = await Effect.runPromise(Effect.flip(allFail()));
console.log(JSON.stringify({ tag: failure._tag }));
`,
  );
  const { tag } = result as { tag: string };
  assertEquals(tag, "main#Boom");
});

Deno.test("race over an empty or unproved array is rejected at compile time and guarded race works", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
console.log(JSON.stringify({
  empty: await Effect.runPromise(guardedRace([])),
  one: await Effect.runPromise(guardedRace([Effect.succeed(42)])),
}));
`,
  );
  assertEquals(result, { empty: 0, one: 42 });

  const rejected = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "main.eff": [
        "type Int = int",
        "const none = (): Effect<Int, never, never>[] => []",
        "export const noJobs = (): Int ~> race(none())",
        "export const noJobsLiteral = (): Int ~> race([])",
      ].join("\n"),
    }),
    "",
    ["main.eff"],
  );
  assert(rejected.ok);
  assertEquals(
    rejected.value.diagnostics.map((d) => d.code),
    ["type-mismatch/013", "type-mismatch/013"],
  );
});
