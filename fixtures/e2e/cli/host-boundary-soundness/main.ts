import { Cause, Effect, Exit, Layer, Option, Stream } from "effect";
import * as C from "./contracts.ts";
import * as A from "./app.ts";

const defectOf = (exit: Exit.Exit<unknown, unknown>): string =>
  Exit.isFailure(exit) && Cause.hasDies(exit.cause)
    ? (Cause.squash(exit.cause) as Error).message
    : "no defect";

const tok = C.makeToken(5);
const rec = C.makeReceipt(tok, "paid");
const tree = C.makeTree([C.makeTree([])]);

const badCountLayer = Layer.succeed(C.Vault)({
  count: () => Effect.succeed(1.5),
  load: () => Effect.succeed({ items: [], note: Option.none() }),
});
const badCountDefect = defectOf(
  await Effect.runPromiseExit(A.getCount().pipe(Effect.provide(badCountLayer))),
);

const badErrorLayer = Layer.succeed(C.Vault)({
  count: () => Effect.succeed(1),
  load: () => Effect.fail({ _tag: "contracts#Wrong" } as never),
});
const badErrorDefect = defectOf(
  await Effect.runPromiseExit(
    A.loadIsolated().pipe(Effect.provide(badErrorLayer)),
  ),
);

const sharedItems = [10, 20];
const sharedNote = { tag: "orig" };
const sharedBox = { items: sharedItems, note: Option.some(sharedNote) };
const mutatingLoadLayer = Layer.succeed(C.Vault)({
  load: () => Effect.succeed(sharedBox),
  count: () =>
    Effect.sync(() => {
      sharedItems[0] = -1;
      sharedItems.push(99);
      sharedNote.tag = "tampered";
      return 1;
    }),
});
const loadIsolated = await Effect.runPromise(
  A.loadIsolated().pipe(Effect.provide(mutatingLoadLayer)),
);

const entryInput = [7, 8];
const mutatingEntryLayer = Layer.succeed(C.Vault)({
  load: () => Effect.succeed({ items: [], note: Option.none() }),
  count: () =>
    Effect.sync(() => {
      entryInput[0] = -999;
      entryInput.push(123);
      return 1;
    }),
});
const entryIsolated = await Effect.runPromise(
  A.inspectEntry(entryInput).pipe(Effect.provide(mutatingEntryLayer)),
);

// A getter of the host gives a different value at its second read.
const changingLoad = async (reads: ReadonlyArray<number>) => {
  let next = 0;
  const box = {
    get items() {
      return [reads[next++] ?? 1.5];
    },
    note: Option.none(),
  };
  const exit = await Effect.runPromiseExit(
    A.loadIsolated().pipe(Effect.provide(
      Layer.succeed(C.Vault)({
        load: () => Effect.succeed(box),
        count: () => Effect.succeed(1),
      }),
    )),
  );
  return Exit.isSuccess(exit) ? exit.value.first : defectOf(exit);
};
const validThenInvalid = await changingLoad([10]);
const invalidThenValid = await changingLoad([1.5, 10]);

// The host changes a field of a valid error after its construction.
const changed = (): C.Short =>
  Object.assign(new C.Short({ remaining: 5 }), { remaining: -1 });
const valid = new C.Short({ remaining: 5 });
const ledger = (failure: C.Short) =>
  Layer.succeed(C.Ledger)({
    balance: () => Effect.fail(failure),
    history: () => Effect.succeed(Stream.fail(failure)),
  });
const runLedger = async <A>(
  effect: Effect.Effect<A, unknown, C.Ledger>,
  failure: C.Short,
) => {
  const exit = await Effect.runPromiseExit(
    effect.pipe(Effect.provide(ledger(failure))),
  );
  if (Exit.isSuccess(exit)) return exit.value;
  if (Cause.hasDies(exit.cause)) return defectOf(exit);
  const error = Cause.squash(exit.cause);
  return {
    same: error === failure,
    instance: error instanceof C.Short,
    tag: failure._tag,
  };
};
const changedError = {
  direct: await runLedger(A.remaining(), changed()),
  streamed: await runLedger(A.streamedRemaining(), changed()),
};
const validError = {
  direct: await runLedger(A.remaining(), valid),
  streamed: await runLedger(A.streamedRemaining(), valid),
  passed: await runLedger(A.balance(), valid),
  passedStream: await runLedger(A.history(), valid),
};

console.log(JSON.stringify({
  changedError,
  validError,
  validThenInvalid,
  invalidThenValid,
  sealed: {
    token: C.readToken(tok),
    receipt: C.readReceipt(rec),
    treeSize: C.treeSize(tree),
  },
  badCountDefect,
  badErrorDefect,
  loadIsolated,
  entryIsolated,
}));
