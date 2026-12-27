import { Cause, Effect, Exit, Layer } from "effect";
import {
  Audit,
  cleanAfterBody,
  cleanOnDefect,
  recover,
  recoverAndClean,
} from "./protected.ts";

const events: string[] = [];
const layer = Layer.succeed(Audit)({
  started: () =>
    Effect.sync(() => {
      events.push("started");
      return 1;
    }),
  done: () =>
    Effect.sync(() => {
      events.push("done");
    }),
});

function message(error: unknown): string {
  if (error instanceof RangeError) return error.message;
  throw error;
}

async function run(effect: Effect.Effect<number>) {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return exit.value;
  const defect = exit.cause.reasons.find(Cause.isDieReason);
  return message(defect?.defect);
}

async function observe(
  name: string,
  build: () => Effect.Effect<number, never, Audit>,
) {
  let effect: Effect.Effect<number, never, Audit>;
  try {
    effect = build();
  } catch (error) {
    return { constructionDefect: message(error) };
  }
  const beforeRun = events.splice(0);
  const provided = effect.pipe(Effect.provide(layer));
  const first = await run(provided);
  const firstEvents = events.splice(0);
  const second = await run(provided);
  console.log(JSON.stringify({
    twin: name,
    events: [beforeRun, firstEvents, events.splice(0)],
  }));
  return { first, second };
}

const max = 9007199254740991;
console.log(JSON.stringify({
  standalone: await observe("standalone", () => recover(max)),
  withCleanup: await observe("withCleanup", () => recoverAndClean(max)),
  bodyDefect: await observe("bodyDefect", () => cleanOnDefect(max)),
  finalizerDefect: await observe("finalizerDefect", () =>
    cleanAfterBody(() => {
      events.push("finalizer");
      return max;
    })),
}));
