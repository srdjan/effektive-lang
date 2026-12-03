import { Cause, Effect, Exit, Layer } from "effect";
import { filterOrder, foldOrder, S, wiredMixed, wiredPure } from "./m.ts";

function defectMessage(cause: Cause.Cause<unknown>): string {
  for (const reason of cause.reasons) {
    if (Cause.isDieReason(reason)) {
      return reason.defect instanceof Error
        ? reason.defect.message
        : String(reason.defect);
    }
  }
  return "no-defect";
}

function syncDefect(fn: () => unknown): string {
  try {
    fn();
    return "no-defect";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function effectDefect<A, E>(
  effect: Effect.Effect<A, E, S>,
  events: string[],
): Promise<string> {
  const layer = Layer.succeed(S)({
    log: (n) =>
      Effect.sync(() => {
        events.push(`log:${n}`);
      }),
  });
  const exit = await Effect.runPromiseExit(
    Effect.suspend(() => effect).pipe(Effect.provide(layer)),
  );
  return Exit.isFailure(exit) ? defectMessage(exit.cause) : "no-defect";
}

async function effectCallDefect<A, E>(
  build: () => Effect.Effect<A, E, S>,
  events: string[],
): Promise<string> {
  const layer = Layer.succeed(S)({
    log: (n) =>
      Effect.sync(() => {
        events.push(`log:${n}`);
      }),
  });
  const exit = await Effect.runPromiseExit(
    Effect.suspend(build).pipe(Effect.provide(layer)),
  );
  return Exit.isFailure(exit) ? defectMessage(exit.cause) : "no-defect";
}

const mixedLog: string[] = [];
const foldLog: string[] = [];
const filterLog: string[] = [];

const result = {
  wiredPure: syncDefect(() => wiredPure()),
  wiredMixed: await effectDefect(wiredMixed(), mixedLog),
  mixedLog,
  foldOrder: await effectCallDefect(() => foldOrder(), foldLog),
  foldLog,
  filterOrder: await effectCallDefect(() => filterOrder(), filterLog),
  filterLog,
};
console.log(JSON.stringify(result));
