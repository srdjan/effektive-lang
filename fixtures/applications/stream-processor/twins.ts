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
   * The input pull with this index fails with `InputFailure`. A pull after a
   * full batch of items waits until the output accepted its first batch, so
   * the order of events does not depend on scheduling. An earlier pull has no
   * batch to wait for and fails at once.
   */
  readonly failPull?: number;
}

/** The batch size of the processor source (`takeSink(2)`). */
const BATCH_SIZE = 2;

const pullFailure = () => Effect.fail(new InputFailure({ stage: "pull" }));

/** The twin of the input, the transform, and the output. */
export function makeStreamTwin(plan: FaultPlan, count: number) {
  const written = Deferred.makeUnsafe<void>();
  const driver = makeDriver({
    items: sampleItems(count),
    next: (index) =>
      index !== plan.failPull
        ? Effect.void
        : index < BATCH_SIZE
        ? pullFailure()
        : Deferred.await(written).pipe(
          Effect.andThen(pullFailure()),
        ),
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
