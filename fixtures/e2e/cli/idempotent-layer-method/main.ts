import { Effect, Layer } from "effect";
import { Audit, AuditFailure, liveRepo, saved, Store } from "./app.ts";

/** A host that counts each write and fails the first audit. */
const state = { puts: 0, audits: 0 };
const host = Layer.merge(
  Layer.succeed(Store)({
    put: (n) =>
      Effect.sync(() => {
        state.puts += 1;
        return n;
      }),
  }),
  Layer.succeed(Audit)({
    read: (n) =>
      Effect.suspend(() => {
        state.audits += 1;
        return state.audits < 2
          ? Effect.fail(new AuditFailure({ attempt: state.audits }))
          : Effect.succeed(n);
      }),
  }),
);

const result = await Effect.runPromise(
  saved(7).pipe(Effect.provide(liveRepo), Effect.provide(host)),
);
console.log(JSON.stringify({ result: result, ...state }));
