// Runtime behavior of `race(jobs)` over an array. Each test compiles
// one module with independent validation, type-checks the emitted TypeScript
// under the strict target options, and runs it.

import { assertEquals } from "@std/assert";
import { compileAndRun } from "./target_helpers.ts";

const SOURCE = `type Int = int
type Name = string
export error Boom = {}
export service Log { seen(name: Name): void }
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
const none = (): Effect<Int, never, never>[] => []
export const noJobs = (): Int ~> race(none())
export const noJobsLiteral = (): Int ~> race([])
`;

const PRELUDE = `import { Effect, type Exit, Layer } from "effect";
import { Log, firstWins, allFail, noJobs, noJobsLiteral } from "./main.ts";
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

Deno.test("race over an empty array is a RangeError defect", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
function describe(exit: Exit.Exit<number, never>) {
  const cause = exit._tag === "Failure" ? exit.cause : undefined;
  const reason = cause?.reasons.find((r) => r._tag === "Die");
  const defect = reason?.defect;
  return defect instanceof RangeError ? defect.message : null;
}
console.log(JSON.stringify({
  stored: describe(await Effect.runPromiseExit(noJobs())),
  literal: describe(await Effect.runPromiseExit(noJobsLiteral())),
}));
`,
  );
  assertEquals(result, {
    stored: "race of no jobs",
    literal: "race of no jobs",
  });
});
