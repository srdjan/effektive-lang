// @light-fp adapter
// The digital twins of the publisher's external parties. The platform twin
// replaces the key-value store: it is an in-process replica that wraps the
// memory backend (`memory.ts`), so the real `platformLayer` and the real
// `runner.ts` run unchanged against it. It records each call in order and
// accepts a scripted fault plan. The clock twin replaces the host clock with a
// fixed instant and records each read. Text rules and the article codec call
// nothing outside the program, so they are not twins: the application's own
// implementations run. Neither twin uses a wall clock or a random value.
import { Effect, Option } from "effect";
import { type PlatformBackend, platformLayer } from "./backend.ts";
import { makeMemoryPlatform } from "./memory.ts";
import {
  type Key,
  type KeyValue,
  type Payload,
  PlatformUnavailable,
} from "./platform.ts";

/** The scripted faults of one run. */
export interface FaultPlan {
  /** The call with this number (counted from 1 across `get` and `set`) fails with `PlatformUnavailable`. */
  readonly failCall?: number;
}

/** One recorded call of a twin. */
export type TwinEvent = Readonly<Record<string, string | number>>;

/** The name of a typed failure, for the event log and the observable results. */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.constructor.name : "unknown";
}

/** The twin of the key-value store. */
export function makePlatformTwin(plan: FaultPlan) {
  const memory = makeMemoryPlatform();
  const events: TwinEvent[] = [];
  let calls = 0;

  const call = <A, E>(
    op: string,
    key: Key,
    run: Effect.Effect<A, E>,
    describe: (value: A) => string,
  ): Effect.Effect<A, E | PlatformUnavailable> =>
    Effect.suspend((): Effect.Effect<A, E | PlatformUnavailable> => {
      const n = ++calls;
      if (n === plan.failCall) {
        events.push({ call: n, op, key, outcome: "fault:PlatformUnavailable" });
        return Effect.fail(new PlatformUnavailable({ cause: "twin fault" }));
      }
      return run.pipe(
        Effect.tap((value) =>
          Effect.sync(() => {
            events.push({ call: n, op, key, outcome: describe(value) });
          })
        ),
        Effect.tapError((error) =>
          Effect.sync(() => {
            events.push({
              call: n,
              op,
              key,
              outcome: `error:${errorName(error)}`,
            });
          })
        ),
      );
    });

  const wrap = (operations: KeyValue): KeyValue => ({
    get: (key) =>
      call(
        "get",
        key,
        operations.get(key),
        (found) =>
          Option.isSome(found) ? `found:${found.value.version}` : "absent",
      ),
    set: (key, payload, expected) =>
      call(
        "set",
        key,
        operations.set(key, payload, expected),
        (version) => `wrote:${version}`,
      ),
  });

  const backend: PlatformBackend = {
    acquire: Effect.gen(function* () {
      events.push({ op: "acquire" });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          events.push({ op: "release" });
        })
      );
      return wrap(yield* memory.backend.acquire);
    }),
  };

  return {
    backend,
    layer: platformLayer(backend),
    /** The ordered event log. */
    events,
    /** Stores a payload before the workload starts; it is not a call of the application. */
    seed: (key: Key, payload: Payload) =>
      memory.control.set(key, payload, Option.none()).pipe(
        Effect.tap(() => Effect.sync(() => events.push({ op: "seed", key }))),
      ),
    /** Reads the stored payload without a call event. */
    stored: (key: Key) => memory.control.get(key),
    active: memory.active,
  };
}

/** The twin of the host clock: a fixed instant, and a log of each read. */
export function makeClockTwin(fixedMillis: number) {
  const events: TwinEvent[] = [];
  return {
    nowMillis: (): number => {
      events.push({ op: "now", millis: fixedMillis });
      return fixedMillis;
    },
    events,
  };
}
