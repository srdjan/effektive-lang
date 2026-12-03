// @light-fp adapter
// Twins for the end-to-end scenarios. The job system twin is a stateful job
// table, and the clock twin sleeps on the Effect clock of the caller, which is
// the virtual clock of TestClock in the entry module. They plug into the hooks
// of the application driver (driver.ts), which runs unchanged.
import { Clock as EffectClock, Effect } from "effect";
import { JobFailure } from "./contracts.ts";

/**
 * The numbered call of the operation fails with a failure of this kind. At
 * `before` (the default) the job system does nothing. At `after` the operation
 * takes effect first: `open` creates the job, then the call fails.
 */
export interface JobFault {
  readonly call: number;
  readonly kind: "Transient" | "Fatal";
  readonly position?: "before" | "after";
}

export interface JobFaultPlan {
  readonly open?: readonly JobFault[];
  readonly execute?: readonly JobFault[];
}

export interface JobEvent {
  readonly call: number;
  readonly op: "open" | "execute" | "close";
  /** The job of the call. A failed `open` before its effect creates none, so it names the requested id. */
  readonly job: number;
  /** Virtual milliseconds of the Effect clock. */
  readonly at: number;
  readonly result: "ok" | "Transient" | "Fatal";
}

/** One job of the job table: its last state. */
export interface JobRow {
  readonly job: number;
  readonly state: "created" | "executed" | "closed";
}

/**
 * A job system twin: a job table, a numbered call log for each operation, and
 * a fault plan. An `open` call with the key of a job that is not closed creates
 * no job and names that job, so a retry after a fault at `after` keeps one job.
 * Any other `open` call creates a new job. `execute` and `close` act on the job
 * that the caller names.
 */
export function makeJobSystemTwin(plan: JobFaultPlan) {
  const events: JobEvent[] = [];
  const table: { job: number; state: JobRow["state"]; key: number }[] = [];
  const calls = { open: 0, execute: 0, close: 0 };
  const failure = (fault: JobFault, job: number) =>
    Effect.fail(new JobFailure({ kind: fault.kind, id: job }));
  const call = (op: JobEvent["op"], faults: readonly JobFault[] | undefined) =>
    Effect.gen(function* () {
      const number = ++calls[op];
      return {
        call: number,
        at: yield* EffectClock.currentTimeMillis,
        fault: faults?.find((entry) => entry.call === number),
      };
    });
  const step = (
    op: "execute" | "close",
    id: number,
    state: JobRow["state"],
    faults: readonly JobFault[] | undefined,
  ) =>
    Effect.gen(function* () {
      const { call: number, at, fault } = yield* call(op, faults);
      const row = table.find((entry) => entry.job === id);
      if (row === undefined) return yield* Effect.die(`no job ${id}`);
      events.push({
        call: number,
        op,
        job: id,
        at,
        result: fault?.kind ?? "ok",
      });
      if (fault !== undefined) return yield* failure(fault, id);
      row.state = state;
    });
  return {
    events,
    /** A copy of the job table. */
    table: (): readonly JobRow[] =>
      table.map(({ job, state }) => ({ job, state })),
    open: (id: number, key: number) =>
      Effect.gen(function* () {
        const { call: number, at, fault } = yield* call("open", plan.open);
        const held = table.find((row) =>
          row.key === key && row.state !== "closed"
        );
        if (
          held === undefined && fault !== undefined &&
          fault.position !== "after"
        ) {
          events.push({
            call: number,
            op: "open",
            job: id,
            at,
            result: fault.kind,
          });
          return yield* failure(fault, id);
        }
        const job = held?.job ?? table.length + 1;
        if (held === undefined) table.push({ job, state: "created", key });
        events.push({
          call: number,
          op: "open",
          job,
          at,
          result: fault?.kind ?? "ok",
        });
        if (fault !== undefined) return yield* failure(fault, job);
      }),
    execute: (id: number) =>
      step("execute", id, "executed", plan.execute).pipe(Effect.as(id * 10)),
    close: (id: number) =>
      step("close", id, "closed", undefined).pipe(Effect.orDie),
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
