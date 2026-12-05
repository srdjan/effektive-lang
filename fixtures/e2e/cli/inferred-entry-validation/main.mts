import { Cause, Effect, Exit } from "effect";
import { submit, transfer } from "./m.ts";

async function outcome<A, E>(effect: Effect.Effect<A, E>) {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return { ok: exit.value };
  const failure = exit.cause.reasons.find(Cause.isFailReason);
  const error = failure === undefined ? undefined : failure.error;
  return {
    failure: error instanceof Error ? error.name : String(error),
    message: error instanceof Error ? error.message : "",
  };
}

console.log(JSON.stringify({
  valid: await outcome(submit({ amount: 5 })),
  missing: await outcome(submit({})),
  extra: await outcome(submit({ amount: 5, tip: 1 })),
  text: await outcome(submit({ amount: "5" })),
  zero: await outcome(submit({ amount: 0 })),
  bothInvalid: await outcome(transfer({ amount: 0 }, { limit: -1 })),
  secondInvalid: await outcome(transfer({ amount: 1 }, { limit: -1 })),
  bothValid: await outcome(transfer({ amount: 1 }, { limit: 2 })),
}));
