import { Effect, Layer } from "effect";
import {
  called,
  counted,
  finished,
  limited,
  raced,
  stored,
  streamed,
} from "./app.ts";
import { AuditFailure, Billing } from "./billing.ts";

/** A host that hangs in the first settlement and fails the first audit. */
function host() {
  const state = { charges: 0, settlements: 0, audits: 0 };
  const layer = Layer.succeed(Billing)({
    charge: () =>
      Effect.sync(() => {
        state.charges += 1;
      }),
    settle: () =>
      Effect.suspend(() => {
        state.settlements += 1;
        return state.settlements < 2 ? Effect.never : Effect.succeed(7);
      }),
    audit: () =>
      Effect.suspend(() => {
        state.audits += 1;
        return state.audits < 2
          ? Effect.fail(new AuditFailure({ attempt: state.audits }))
          : Effect.succeed(7);
      }),
  });
  return { state, layer };
}

async function charges<E>(job: Effect.Effect<number, E, Billing>) {
  const { state, layer } = host();
  const result = await Effect.runPromise(job.pipe(Effect.provide(layer)));
  return { result, charges: state.charges };
}

console.log(JSON.stringify({
  limited: await charges(limited()),
  called: await charges(called()),
  stored: await charges(stored()),
  finished: await charges(finished()),
  streamed: await charges(streamed()),
  counted: await Effect.runPromise(counted()),
  raced: await Effect.runPromise(raced()),
}));
