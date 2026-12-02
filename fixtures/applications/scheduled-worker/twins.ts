// @light-fp adapter
// Twins for the end-to-end scenarios. The job system twin is a stateful job
// table, and the clock twin sleeps on the Effect clock of the caller, which is
// the virtual clock of TestClock in the entry module. They plug into the hooks
// of the application driver (driver.ts), which runs unchanged.
import { Clock as EffectClock, Effect } from "effect";
import { JobFailure } from "./contracts.ts";

/** The numbered call of the operation fails with a failure of this kind. */
export interface JobFault {
  readonly call: number;
  readonly kind: "Transient" | "Fatal";
}

export interface JobFaultPlan {
  readonly open?: readonly JobFault[];
  readonly execute?: readonly JobFault[];
}

export interface JobEvent {
  readonly call: number;
  readonly op: "open" | "execute" | "close";
  readonly job: number;
  /** Virtual milliseconds of the Effect clock. */
  readonly at: number;
  readonly result: "ok" | "Transient" | "Fatal";
}

/** A job table with a numbered call log for each operation and a fault plan. */
export function makeJobSystemTwin(plan: JobFaultPlan) {
  const events: JobEvent[] = [];
  const calls = { open: 0, execute: 0, close: 0 };
  const run = (
    op: JobEvent["op"],
    job: number,
    faults: readonly JobFault[] | undefined,
  ) =>
    Effect.gen(function* () {
      const call = ++calls[op];
      const at = yield* EffectClock.currentTimeMillis;
      const fault = faults?.find((entry) => entry.call === call);
      events.push({ call, op, job, at, result: fault?.kind ?? "ok" });
      return fault === undefined
        ? undefined
        : yield* Effect.fail(new JobFailure({ kind: fault.kind, id: job }));
    });
  return {
    events,
    open: (id: number) => run("open", id, plan.open),
    execute: (id: number) =>
      run("execute", id, plan.execute).pipe(Effect.as(id * 10)),
    close: (id: number) => run("close", id, undefined).pipe(Effect.orDie),
  };
}

export interface WaitEvent {
  readonly op: "wait";
  readonly millis: number;
  readonly at: number;
}

/** A clock whose waits sleep on the Effect clock and are logged. */
export function makeClockTwin() {
  const events: WaitEvent[] = [];
  return {
    events,
    wait: (millis: number) =>
      Effect.gen(function* () {
        events.push({
          op: "wait",
          millis,
          at: yield* EffectClock.currentTimeMillis,
        });
        yield* Effect.sleep(millis);
      }),
  };
}
