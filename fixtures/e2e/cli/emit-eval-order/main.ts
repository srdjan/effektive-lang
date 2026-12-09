import { Cause, Effect, Exit, Layer } from "effect";
import { filterOrder, foldOrder, S } from "./m.ts";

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

const foldLog: string[] = [];
const filterLog: string[] = [];

const result = {
  foldOrder: await effectCallDefect(() => foldOrder(), foldLog),
  foldLog,
  filterOrder: await effectCallDefect(() => filterOrder(), filterLog),
  filterLog,
};
console.log(JSON.stringify(result));
