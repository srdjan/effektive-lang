import { Cause, Effect, Exit, Layer } from "effect";
import {
  boundDefect,
  boundService,
  filterOrder,
  foldOrder,
  inlinedDefect,
  Input,
  Output,
  pipedDefect,
  pipedService,
  Rejected,
  S,
} from "./m.ts";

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

async function serviceOrder(run: typeof pipedService, reject: boolean) {
  const events: string[] = [];
  const input = Layer.succeed(Input)({
    read: (reject) =>
      Effect.suspend(() => {
        events.push("left");
        return reject ? Effect.fail(new Rejected({})) : Effect.succeed(2);
      }),
    extra: () =>
      Effect.sync(() => {
        events.push("argument");
        return 7;
      }),
  });
  const output = Layer.succeed(Output)({
    choose: (left, right) =>
      Effect.sync(() => {
        events.push("stage");
        return left + right;
      }),
  });
  const exit = await Effect.runPromiseExit(
    run(reject).pipe(Effect.provide(Layer.merge(input, output))),
  );
  const value = Exit.isSuccess(exit)
    ? exit.value
    : exit.cause.reasons.find(Cause.isFailReason)?.error._tag ??
      defectMessage(exit.cause);
  return { value, events };
}

async function missingServiceDefect(
  build: typeof pipedDefect,
): Promise<string> {
  // Deliberately omit Output to observe when the host lookup runs.
  const exit = await Effect.runPromiseExit(
    Effect.suspend(build) as Effect.Effect<number>,
  );
  return Exit.isFailure(exit) ? defectMessage(exit.cause) : "no-defect";
}

const result = {
  foldOrder: await effectCallDefect(() => foldOrder(), foldLog),
  foldLog,
  filterOrder: await effectCallDefect(() => filterOrder(), filterLog),
  filterLog,
  pipedService: await serviceOrder(pipedService, false),
  boundService: await serviceOrder(boundService, false),
  pipedFailure: await serviceOrder(pipedService, true),
  boundFailure: await serviceOrder(boundService, true),
  pipedDefect: await missingServiceDefect(pipedDefect),
  boundDefect: await missingServiceDefect(boundDefect),
  inlinedDefect: await missingServiceDefect(inlinedDefect),
};
console.log(JSON.stringify(result));
