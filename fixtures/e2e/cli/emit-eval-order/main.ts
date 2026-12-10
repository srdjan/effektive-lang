import { Cause, Deferred, Effect, Exit, Layer, Stream } from "effect";
import {
  AttemptFault,
  boundDefect,
  boundService,
  failBound,
  failInlined,
  filterBound,
  filterInlined,
  filterOrder,
  foldBound,
  foldInlined,
  foldOrder,
  inlinedDefect,
  Input,
  mapBound,
  mapInlined,
  Output,
  RaceJobs,
  raceOrder,
  Rejected,
  runBound,
  runInlined,
  S,
  streamBound,
  streamInlined,
  streamOuterBinding,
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

function pureFoldOrder(fold: typeof foldBound) {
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

async function mapReuse(map: typeof mapBound) {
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

async function filterFailure(filter: typeof filterBound) {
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

async function streamReuse(consume: typeof streamBound) {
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

async function runReuse(build: typeof runBound) {
  let reads = 0;
  const effect = build({
    get job() {
      return Effect.succeed(++reads);
    },
  });
  const beforeRun = reads;
  const first = await Effect.runPromise(effect);
  const second = await Effect.runPromise(effect);
  return { beforeRun, first, second, reads };
}

async function failReuse(build: typeof failBound) {
  let reads = 0;
  const effect = Effect.flip(build({
    get error() {
      return new AttemptFault({ attempt: ++reads });
    },
  }));
  const beforeRun = reads;
  const first = await Effect.runPromise(effect);
  const second = await Effect.runPromise(effect);
  return {
    beforeRun,
    tag: first._tag,
    first: first.attempt,
    second: second.attempt,
    reads,
  };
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

async function raceEvents(reject: boolean) {
  const events: string[] = [];
  const leftStarted = Deferred.makeUnsafe<void>();
  const jobs = Layer.succeed(RaceJobs)({
    left: () =>
      Effect.sync(() => {
        events.push("init:left");
        return Effect.gen(function* () {
          events.push("run:left");
          yield* Deferred.succeed(leftStarted, undefined);
          return yield* Effect.never;
        }).pipe(Effect.ensuring(Effect.sync(() => {
          events.push("close:left");
        })));
      }),
    right: () =>
      Effect.suspend(() => {
        events.push("init:right");
        if (reject) return Effect.fail(Rejected.make({}));
        return Effect.succeed(Effect.gen(function* () {
          yield* Deferred.await(leftStarted);
          events.push("run:right");
          return 7;
        }));
      }),
  });
  const exit = await Effect.runPromiseExit(
    raceOrder().pipe(Effect.provide(jobs)),
  );
  const value = Exit.isSuccess(exit)
    ? exit.value
    : exit.cause.reasons.find(Cause.isFailReason)?.error._tag ??
      defectMessage(exit.cause);
  return { value, events };
}

const result = {
  foldOrder: await effectCallDefect(() => foldOrder(), foldLog),
  foldLog,
  filterOrder: await effectCallDefect(() => filterOrder(), filterLog),
  filterLog,
  foldInlined: pureFoldOrder(foldInlined),
  foldBound: pureFoldOrder(foldBound),
  mapInlined: await mapReuse(mapInlined),
  mapBound: await mapReuse(mapBound),
  filterInlined: await filterFailure(filterInlined),
  filterBound: await filterFailure(filterBound),
  streamInlined: await streamReuse(streamInlined),
  streamBound: await streamReuse(streamBound),
  streamOuterBinding: await streamReuse(streamOuterBinding),
  boundService: await serviceOrder(false),
  boundFailure: await serviceOrder(true),
  boundDefect: await missingServiceDefect(boundDefect),
  inlinedDefect: await missingServiceDefect(inlinedDefect),
  runInlined: await runReuse(runInlined),
  runBound: await runReuse(runBound),
  failInlined: await failReuse(failInlined),
  failBound: await failReuse(failBound),
  raceOrder: await raceEvents(false),
  raceRejected: await raceEvents(true),
};
console.log(JSON.stringify(result));
