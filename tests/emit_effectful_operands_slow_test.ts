// Slow test for an effectful option/job operand of retry and repeat, and a
// step factory of retrySchedule. Option and step factories run once; a
// suspended job runs on each attempt.

import { assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { TARGET_COMPILER_OPTIONS, TARGET_IMPORTS } from "../src/cli/tsc.ts";
import { deno, runScript } from "./process_helpers.ts";
import { withTempDir } from "../scripts/lib.ts";

const CLI = fromFileUrl(new URL("../src/cli/main.ts", import.meta.url));

const PROGRAM = `type Int = int
type Bool = boolean
type Delay = Duration where (d) => d >= 0ms
error E = { code: Int }

// The host counts the calls. It fails the first two and then gives the count.
service Tries { readonly next(): Int fails E }

const makeJob = (factoryRuns: Ref<Int>): Effect<Int, E, Tries.next> ~> {
  updateRef(factoryRuns, (n) => n + 1)
  defer(Tries.next())
}
const makeTick = (factoryRuns: Ref<Int>, jobRuns: Ref<Int>): Effect<Int> ~> {
  updateRef(factoryRuns, (n) => n + 1)
  defer({
    updateRef(jobRuns, (n) => n + 1)
    getRef(jobRuns)
  })
}
const tickOnce = (jobRuns: Ref<Int>): Int ~> {
  updateRef(jobRuns, (n) => n + 1)
  getRef(jobRuns)
}
const whileSmall = (optRuns: Ref<Int>): (n: Int) => Bool ~> {
  updateRef(optRuns, (n) => n + 1)
  (n: Int) => n < 3
}

const makeStep = (stepRuns: Ref<Int>): (error: E, attempt: Int) => Option<Delay> ~> {
  updateRef(stepRuns, (n) => n + 1)
  (error: E, attempt: Int) => if (attempt <= 2) { Some(0ms) } else { None }
}
const stepUpTo = (limit: Int): (error: E, attempt: Int) => Option<Delay> =>
  (error: E, attempt: Int) => if (attempt <= limit) { Some(0ms) } else { None }

export const retryDirect = (): Int fails E with Tries.next ~>
  retry(Tries.next(), { times: 2 })
export const retryBound = (): [Int, Int] fails E with Tries.next ~> {
  const factoryRuns = makeRef(0)
  const job = makeJob(factoryRuns)
  const jobRuns = retry(run(job), { times: 2 })
  [getRef(factoryRuns), jobRuns]
}

export const scheduleFactory = (): [Int, Int] fails E with Tries.next ~> {
  const stepRuns = makeRef(0)
  const jobRuns = retry(Tries.next(), {
    schedule: retrySchedule(makeStep(stepRuns)),
  })
  [getRef(stepRuns), jobRuns]
}
export const scheduleBound = (): [Int, Int] fails E with Tries.next ~> {
  const stepRuns = makeRef(0)
  const step = makeStep(stepRuns)
  const jobRuns = retry(Tries.next(), { schedule: retrySchedule(step) })
  [getRef(stepRuns), jobRuns]
}
export const scheduleComputed = (): Int fails E with Tries.next ~>
  retry(Tries.next(), { schedule: retrySchedule(stepUpTo(2)) })
export const repeatOptionOnce = (): [Int, Int] ~> {
  const optRuns = makeRef(0)
  const jobRuns = makeRef(0)
  repeat(tickOnce(jobRuns), { while: whileSmall(optRuns) })
  [getRef(optRuns), getRef(jobRuns)]
}
export const repeatBound = (): [Int, Int] ~> {
  const factoryRuns = makeRef(0)
  const jobRuns = makeRef(0)
  const job = makeTick(factoryRuns, jobRuns)
  repeat(run(job), { times: 2 })
  [getRef(factoryRuns), getRef(jobRuns)]
}
`;

const SCRIPT = `
import { Effect } from "effect";
import {
  E,
  repeatBound,
  repeatOptionOnce,
  retryBound,
  retryDirect,
  scheduleBound,
  scheduleComputed,
  scheduleFactory,
  Tries,
} from "./m.ts";

function counted<A>(job: Effect.Effect<A, E, Tries>): Promise<A> {
  let calls = 0;
  return Effect.runPromise(Effect.provideService(job, Tries, Tries.of({
    next: () => Effect.suspend(() => {
      calls += 1;
      return calls < 3 ? Effect.fail(new E({ code: calls })) : Effect.succeed(calls);
    }),
  })));
}

console.log(JSON.stringify({
  retryDirect: await counted(retryDirect()),
  retryBound: await counted(retryBound()),
  repeatOptionOnce: await Effect.runPromise(repeatOptionOnce()),
  repeatBound: await Effect.runPromise(repeatBound()),
  scheduleFactory: await counted(scheduleFactory()),
  scheduleBound: await counted(scheduleBound()),
  scheduleComputed: await counted(scheduleComputed()),
}));
`;

Deno.test("suspended retry/repeat jobs run per attempt while option and step factories run once", async () => {
  await withTempDir("effektive-operands-", async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(`${dir}/m.eff`, PROGRAM);
    const build = await deno(dir, [
      "run",
      "-q",
      "--no-lock",
      "--allow-read",
      "--allow-write",
      "--allow-run=deno",
      CLI,
      "build",
      dir,
      "--tsc",
    ]);
    assertEquals(
      build.code,
      0,
      `build failed:\n${build.stdout}\n${build.stderr}`,
    );
    Deno.writeTextFileSync(
      `${dir}/deno.json`,
      JSON.stringify({
        compilerOptions: TARGET_COMPILER_OPTIONS,
        imports: TARGET_IMPORTS,
      }),
    );
    const result = await runScript(dir, SCRIPT);
    // Each pair is [factory/option runs, job runs]. A pure step factory cannot count its
    // runs, so scheduleComputed gives only the job runs.
    assertEquals(result, {
      retryDirect: 3,
      retryBound: [1, 3],
      repeatOptionOnce: [1, 3],
      repeatBound: [1, 3],
      scheduleFactory: [1, 3],
      scheduleBound: [1, 3],
      scheduleComputed: 3,
    });
  });
});
