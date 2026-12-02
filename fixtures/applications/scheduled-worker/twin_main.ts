// @light-fp adapter
// Runs the compiled scheduled worker against its twins on a virtual clock and
// prints JSON lines: one `{"twin","events"}` line for each twin log, then one
// `{"result"}` line. Usage: twin_main.ts '<fault plan>' '<policy>'. The fault
// plan is a JSON object with `open` and `execute` lists of `{call,kind}`; an
// `open` fault can add `"position":"after"` (see JobFault). The `job-table` line
// gives the job table at the end of the run.
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { makeDriver } from "./driver.ts";
import { makeClockTwin, makeJobSystemTwin } from "./twins.ts";
import { runWorker } from "./worker.ts";

const fault = {
  call: Schema.Number,
  kind: Schema.Literals(["Transient", "Fatal"]),
};
const Plan = Schema.Struct({
  open: Schema.optionalKey(Schema.Array(Schema.Struct({
    ...fault,
    position: Schema.optionalKey(Schema.Literals(["before", "after"])),
  }))),
  execute: Schema.optionalKey(Schema.Array(Schema.Struct(fault))),
});
const [planText = "{}", policyText = "{}"] = Deno.args;
const plan = Schema.decodeUnknownSync(Plan)(JSON.parse(planText));
const policy: unknown = JSON.parse(policyText);

const jobs = makeJobSystemTwin(plan);
const clock = makeClockTwin();
const driver = makeDriver({
  open: jobs.open,
  execute: jobs.execute,
  close: jobs.close,
  wait: clock.wait,
});
// Each tick moves the virtual clock by one millisecond until the worker ends.
const tick = Effect.gen(function* () {
  while (true) {
    yield* TestClock.adjust(1);
    yield* Effect.yieldNow;
  }
});
const exit = await Effect.runPromiseExit(
  Effect.raceFirst(
    runWorker(policy).pipe(Effect.provide(driver.layer)),
    tick,
  ).pipe(Effect.provide(TestClock.layer())),
);
const print = (line: unknown) => console.log(JSON.stringify(line));
print({ twin: "jobs", events: jobs.events });
print({ twin: "clock", events: clock.events });
print({ twin: "job-table", events: jobs.table() });
if (Exit.isSuccess(exit)) {
  print({
    result: {
      outcome: "success",
      completed: exit.value.completed,
      last: Option.getOrNull(exit.value.last),
      active: driver.active.size,
    },
  });
} else {
  const error = Cause.findErrorOption(exit.cause);
  print({
    result: {
      outcome: "failure",
      error: Option.isSome(error) ? { ...error.value } : String(exit.cause),
      active: driver.active.size,
    },
  });
  Deno.exit(1);
}
