import { Effect } from "effect";
import { execute, Guard, optionalValue, reject } from "./guards.ts";

async function observeGuard(active: boolean) {
  const events: string[] = [];
  const live = {
    condition: () =>
      Effect.sync(() => {
        events.push("condition");
        return active;
      }),
    act: () =>
      Effect.sync(() => {
        events.push("act");
      }),
  };
  const result = await Effect.runPromise(
    Effect.provideService(execute(), Guard, live),
  );
  return { events, returnsVoid: result === undefined };
}

const failure = await Effect.runPromise(
  Effect.match(reject(true), {
    onFailure: (error) => error._tag,
    onSuccess: () => "success",
  }),
);

console.log(JSON.stringify({
  enabled: await observeGuard(true),
  disabled: await observeGuard(false),
  failure,
  skippedFailureReturnsVoid:
    await Effect.runPromise(reject(false)) === undefined,
  present: optionalValue(true),
  absentReturnsVoid: optionalValue(false) === undefined,
}));
