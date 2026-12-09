import { Cause, Effect, Exit, Layer, Stream } from "effect";
import {
  boundDefect,
  boundService,
  filterBound,
  filterInlined,
  filterOrder,
  filterPiped,
  foldBound,
  foldInlined,
  foldOrder,
  foldPiped,
  inlinedDefect,
  Input,
  mapBound,
  mapInlined,
  mapPiped,
  Output,
  Rejected,
  S,
  streamBound,
  streamInlined,
  streamOuterBinding,
  streamPiped,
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

function pureFoldOrder(fold: typeof foldPiped) {
  const events: string[] = [];
  const bag = {
    get xs(): readonly number[] {
      events.push("read");
      return [2, 3];
    },
  };
  const value = fold(bag, () => {
    events.push("init");
    return 1;
  }, () => {
    events.push("step");
    return (acc, x) => acc + x;
  });
  return { value, events };
}

async function mapReuse(map: typeof mapPiped) {
  const events: string[] = [];
  let reads = 0;
  const bag = {
    get xs(): readonly number[] {
      events.push("read");
      reads += 1;
      return [reads, reads + 1];
    },
  };
  const effect = map(bag, () => {
    events.push("project");
    return (n) => n * 10;
  });
  const beforeRun = [...events];
  const first = await Effect.runPromise(effect);
  const second = await Effect.runPromise(effect);
  return { beforeRun, first, second, events };
}

async function filterFailure(filter: typeof filterPiped) {
  const events: string[] = [];
  const bag = {
    get xs(): readonly number[] {
      events.push("read");
      return [1, 2, 3];
    },
  };
  const effect = filter(bag, () => {
    events.push("keep");
    return (n) =>
      Effect.suspend(() => {
        events.push(`item:${n}`);
        return n === 2 ? Effect.fail(new Rejected({})) : Effect.succeed(true);
      });
  });
  const beforeRun = [...events];
  const error = await Effect.runPromise(Effect.flip(effect));
  return { beforeRun, failure: error._tag, events };
}

async function streamReuse(consume: typeof streamPiped) {
  let reads = 0;
  const box = {
    get source() {
      reads += 1;
      return Stream.make(reads, reads + 1);
    },
  };
  const effect = consume(box);
  const beforeRun = reads;
  const first = await Effect.runPromise(effect);
  const second = await Effect.runPromise(effect);
  return { beforeRun, first, second, reads };
}

async function serviceOrder(reject: boolean) {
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
    boundService(reject).pipe(Effect.provide(Layer.merge(input, output))),
  );
  const value = Exit.isSuccess(exit)
    ? exit.value
    : exit.cause.reasons.find(Cause.isFailReason)?.error._tag ??
      defectMessage(exit.cause);
  return { value, events };
}

async function missingServiceDefect(
  build: typeof boundDefect,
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
  foldPiped: pureFoldOrder(foldPiped),
  foldInlined: pureFoldOrder(foldInlined),
  foldBound: pureFoldOrder(foldBound),
  mapPiped: await mapReuse(mapPiped),
  mapInlined: await mapReuse(mapInlined),
  mapBound: await mapReuse(mapBound),
  filterPiped: await filterFailure(filterPiped),
  filterInlined: await filterFailure(filterInlined),
  filterBound: await filterFailure(filterBound),
  streamPiped: await streamReuse(streamPiped),
  streamInlined: await streamReuse(streamInlined),
  streamBound: await streamReuse(streamBound),
  streamOuterBinding: await streamReuse(streamOuterBinding),
  boundService: await serviceOrder(false),
  boundFailure: await serviceOrder(true),
  boundDefect: await missingServiceDefect(boundDefect),
  inlinedDefect: await missingServiceDefect(inlinedDefect),
};
console.log(JSON.stringify(result));
