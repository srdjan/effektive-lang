// @light-fp adapter
// The digital twin of the stream processor's external parties. The input, the
// transform, and the output are replicas that live in this process: the
// recording driver (`driver.ts`) runs unchanged and keeps the ordered event
// log. The twin adds a scripted fault plan. It uses no clock and no random value.
import { Deferred, Effect } from "effect";
import { InputFailure } from "./contracts.ts";
import { makeDriver, sampleItems } from "./driver.ts";

/** The scripted faults of one run. */
export interface FaultPlan {
  /**
   * The input pull with this index fails with `InputFailure`. The failure
   * waits until the output accepted its first batch, so the order of events
   * does not depend on scheduling.
   */
  readonly failPull?: number;
}

/** The twin of the input, the transform, and the output. */
export function makeStreamTwin(plan: FaultPlan, count: number) {
  const written = Deferred.makeUnsafe<void>();
  const driver = makeDriver({
    items: sampleItems(count),
    next: (index) =>
      index === plan.failPull
        ? Deferred.await(written).pipe(
          Effect.andThen(Effect.fail(new InputFailure({ stage: "pull" }))),
        )
        : Effect.void,
    write: () => Deferred.succeed(written, undefined).pipe(Effect.asVoid),
  });
  return {
    layer: driver.layer,
    /** The ordered event log of the twin. */
    events: driver.events,
    batches: driver.batches,
    active: () => driver.activeSessions.size,
  };
}
