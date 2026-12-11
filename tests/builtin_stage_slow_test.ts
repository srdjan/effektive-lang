import { assertEquals } from "@std/assert";
import { compileStrictTarget } from "./target_helpers.ts";

// `compileStrictTarget` checks the project, lowers it, validates the IR, and
// emits the module. Then it checks and runs `run.ts` with the strict settings.

async function runBuiltin(
  source: string,
  run: string,
  name: string,
): Promise<unknown> {
  return JSON.parse(
    await compileStrictTarget(
      { "main.eff": source },
      ["main.eff"],
      run,
      `effektive-builtin-${name}-`,
    ),
  );
}

Deno.test("all runs over an array and a record", async () => {
  const result = await runBuiltin(
    `type Int = int
type Pair = { left: Int, right: Int }
export const array = (): Int[] ~> {
  const jobs = [defer(1), defer(2)]
  all(jobs)
}
export const bounded = (): Int[] ~> {
  const jobs = [defer(3), defer(4)]
  all(jobs, { concurrency: "unbounded" })
}
export const record = (): Pair ~> {
  const jobs = { left: defer(5), right: defer(6) }
  all(jobs)
}
`,
    `import { Effect } from "effect";
import { array, bounded, record } from "./main.ts";
console.log(JSON.stringify({
  array: await Effect.runPromise(array()),
  bounded: await Effect.runPromise(bounded()),
  record: await Effect.runPromise(record()),
}));
`,
    "all",
  );
  assertEquals(result, {
    array: [1, 2],
    bounded: [3, 4],
    record: { left: 5, right: 6 },
  });
});

Deno.test("a direct call to retrySchedule makes a schedule that stops on None", async () => {
  const result = await runBuiltin(
    `type Int = int
type Delay = Duration where (d) => d >= 0ms
export error Stop = {}
export service Jobs { readonly next(): Int fails Stop }
const step = (error: Stop, attempt: Int): Option<Delay> => if (attempt < 3) { Some(0ms) } else { None }
const policy: RetrySchedule<Stop> = retrySchedule(step)
export const main = (): Int fails Stop with Jobs.next ~> retry(Jobs.next(), { schedule: policy })
`,
    `import { Effect, Layer } from "effect";
import { Jobs, Stop, main } from "./main.ts";
let attempts = 0;
const Live = Layer.succeed(Jobs)({ next: () => Effect.sync(() => { attempts++; }).pipe(Effect.andThen(Effect.fail(new Stop({})))) });
const error = await Effect.runPromise(Effect.flip(main().pipe(Effect.provide(Live))));
console.log(JSON.stringify({ attempts, tag: error._tag }));
`,
    "retry",
  );
  assertEquals(result, { attempts: 3, tag: "main#Stop" });
});

/** The source of the scope tests: a child that runs until its scope closes. */
const CHILD_SERVICE =
  `export service Child { run(): void; wait(): void; alive(): Bool }
type Bool = boolean
`;

/** The host layer of `Child`: `alive` is true while the child runs. */
const CHILD_RUN = `import { Deferred, Effect, Layer } from "effect";
import { Child, main } from "./main.ts";
const ready = Deferred.makeUnsafe<void>();
let active = false;
let released = 0;
const Live = Layer.succeed(Child)({
  run: () => Effect.sync(() => { active = true; }).pipe(
    Effect.andThen(Deferred.succeed(ready, undefined)),
    Effect.andThen(Effect.never),
    Effect.onInterrupt(() => Effect.sync(() => { active = false; released++; })),
  ),
  wait: () => Deferred.await(ready),
  alive: () => Effect.sync(() => active),
});
const observed = await Effect.runPromise(main().pipe(Effect.provide(Live)));
console.log(JSON.stringify({ observed, active, released }));
`;

Deno.test("scoped closes the child with its scope", async () => {
  const result = await runBuiltin(
    `${CHILD_SERVICE}const job = defer({
  forkScoped(Child.run())
  Child.wait()
  Child.alive()
})
export const main = (): Bool with Child.run | Child.wait | Child.alive ~> scoped(job)
`,
    CHILD_RUN,
    "scoped",
  );
  assertEquals(result, { observed: true, active: false, released: 1 });
});

Deno.test("forkScoped runs a deferred child until its scope closes", async () => {
  const result = await runBuiltin(
    `${CHILD_SERVICE}const job = defer({
  const child = defer(Child.run())
  forkScoped(child)
  Child.wait()
  Child.alive()
})
export const main = (): Bool with Child.run | Child.wait | Child.alive ~> scoped(job)
`,
    CHILD_RUN,
    "fork",
  );
  assertEquals(result, { observed: true, active: false, released: 1 });
});
