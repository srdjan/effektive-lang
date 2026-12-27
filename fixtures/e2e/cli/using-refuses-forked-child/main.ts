import { Effect, Layer } from "effect";
import { Lines, save, saveWithHeartbeat } from "./app.ts";

/** The calls that the resource gets, in order. */
async function calls<E>(
  job: Effect.Effect<void, E, Lines>,
): Promise<readonly string[]> {
  const seen: string[] = [];
  const note = (name: string) => () =>
    Effect.sync(() => {
      seen.push(name);
    });
  const layer = Layer.succeed(Lines)({
    open: () => Effect.sync(() => (seen.push("open"), 1)),
    write: note("write"),
    close: note("close"),
  });
  await Effect.runPromise(job.pipe(Effect.provide(layer)));
  return seen;
}

console.log(JSON.stringify({
  save: await calls(save()),
  saveWithHeartbeat: await calls(saveWithHeartbeat()),
}));
