// Slow end-to-end strict TypeScript & runtime tests for Wave 0 emitter fixes
// (B6, B7, B8, B21).

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import { emitProject } from "../src/core/typescript.ts";
import { compileStrictTarget, runStrictTarget } from "./target_helpers.ts";
import { withTempDir } from "../scripts/lib.ts";

Deno.test("B6: pure-to-effect lifting in setRef, updateRef, fold, and unfold passes strict check and runs", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Int = int
type Text = string
error Boom = { detail: Text }
service Clock { tick(n: Int): Int fails Boom }
type PureFn = pure () => Int
type EffFn = () => Int fails Boom with Clock.tick
type ParamPure = pure (n: Int) => Int
type ParamEff = (n: Int) => Int fails Boom with Clock.tick

const pureFn = (): Int => 7
const effFn = (): Int fails Boom with Clock.tick => Clock.tick(10)
const makePure = (): PureFn => pureFn
const getPureEff = (): PureFn fails Boom with Clock.tick => {
  Clock.tick(99)
  pureFn
}
const nextFn = (_: EffFn): PureFn => pureFn
const nextFnEff = (_: EffFn): PureFn fails Boom with Clock.tick => {
  Clock.tick(88)
  pureFn
}
const getNextFn = (): (pure (f: EffFn) => PureFn) fails Boom with Clock.tick => {
  Clock.tick(77)
  (_) => pureFn
}

export const runSetRef = (): Int[] fails Boom with Clock.tick => {
  const r = makeRef(effFn)
  const v0 = getRef(r)()
  setRef(r, pureFn)
  const v1 = getRef(r)()
  setRef(r, () => 2)
  const v2 = getRef(r)()
  setRef(r, makePure())
  const v3 = getRef(r)()
  setRef(r, getPureEff())
  const v4 = getRef(r)()
  [v0, v1, v2, v3, v4]
}

export const runUpdateRef = (): Int[] fails Boom with Clock.tick => {
  const r = makeRef(effFn)
  updateRef(r, (_) => pureFn)
  const v1 = getRef(r)()
  updateRef(r, (_) => { const n: Int = 3; () => n })
  const v2 = getRef(r)()
  updateRef(r, (_) => { Clock.tick(55); pureFn })
  const v3 = getRef(r)()
  updateRef(r, nextFn)
  const v4 = getRef(r)()
  updateRef(r, nextFnEff)
  const v5 = getRef(r)()
  updateRef(r, getNextFn())
  const v6 = getRef(r)()
  [v1, v2, v3, v4, v5, v6]
}

export const runFoldInit = (): Int[] fails Boom with Clock.tick => {
  const empty: EffFn[] = []
  const f1: EffFn = fold(empty, pureFn, (acc, _) => effFn)
  const f2: EffFn = fold(empty, pureFn, (acc, _) => { Clock.tick(1); effFn })
  const f3: EffFn = fold([effFn], effFn, (acc, _): EffFn => pureFn)
  [f1(), f2(), f3()]
}

const paramPure = (n: Int): Int => n + 1
const paramEff = (n: Int): Int fails Boom with Clock.tick => Clock.tick(n)

export const runUnfold = (): Stream<Int, Boom, Clock.tick> =>
  unfold(paramEff, (s) => {
    const x = s(5)
    if (x === 6) {
      None
    } else {
      const p: [Int, ParamPure] = [x, paramPure]
      Some(p)
    }
  })

export const runUnfold0 = (): Stream<Int, Boom, Clock.tick> =>
  unfold(effFn, (s) => {
    const x = s()
    if (x === 7) {
      None
    } else {
      const p: [Int, PureFn] = [x, pureFn]
      Some(p)
    }
  })
`,
    },
    ["main.eff"],
    `
import { Effect, Layer, Stream } from "effect";
import { Clock, runSetRef, runUpdateRef, runFoldInit, runUnfold, runUnfold0 } from "./main.ts";
const ticks: number[] = [];
const clock = Layer.succeed(Clock)({
  tick: (n) => Effect.sync(() => { ticks.push(n); return n * 2; }),
});
const setRes = await Effect.runPromise(runSetRef().pipe(Effect.provide(clock)));
const updRes = await Effect.runPromise(runUpdateRef().pipe(Effect.provide(clock)));
const foldRes = await Effect.runPromise(runFoldInit().pipe(Effect.provide(clock)));
const unfoldRes = await Effect.runPromise(
  Stream.runCollect(runUnfold()).pipe(Effect.provide(clock)),
);
const unfold0Res = await Effect.runPromise(
  Stream.runCollect(runUnfold0()).pipe(Effect.provide(clock)),
);
console.log(JSON.stringify({ setRes, updRes, foldRes, unfoldRes, unfold0Res, ticks }));
`,
    "effektive-review-b6-",
  );
  assertEquals(JSON.parse(output), {
    setRes: [20, 7, 2, 7, 7],
    updRes: [7, 3, 7, 7, 7, 7],
    foldRes: [7, 7, 7],
    unfoldRes: [10],
    unfold0Res: [20],
    ticks: [10, 99, 55, 88, 77, 5, 10],
  });
});

Deno.test("B6.4: unannotated fold callback returning pureFn at EffFn passes strict check and runs", async () => {
  const source = `
type Int = int
service Clock { tick(): Int }
type PureFn = pure () => Int
type EffFn = () => Int with Clock.tick
const pureFn = (): Int => 42
const effFn = (): Int with Clock.tick => Clock.tick()
const stepFn = (_acc: EffFn, _x: EffFn): pure () => Int => pureFn

export const foldPure = (): EffFn => fold([effFn], effFn, (acc, _) => pureFn)
export const foldEff = (): EffFn with Clock.tick =>
  fold([effFn], effFn, (acc, _) => { Clock.tick(); pureFn })
export const foldNamed = (): EffFn => fold([effFn], effFn, stepFn)
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered, {
    config: checked.value.analysis.project.config,
  });
  const output = await runStrictTarget(
    emitted,
    `
import { Effect, Layer } from "effect";
import { Clock, foldPure, foldEff, foldNamed } from "./main.ts";
let ticks = 0;
const clock = Layer.succeed(Clock)({
  tick: () => Effect.sync(() => { ticks++; return 1; }),
});
const r1 = await Effect.runPromise(foldPure()().pipe(Effect.provide(clock)));
const f2 = await Effect.runPromise(foldEff().pipe(Effect.provide(clock)));
const r2 = await Effect.runPromise(f2().pipe(Effect.provide(clock)));
const r3 = await Effect.runPromise(foldNamed()().pipe(Effect.provide(clock)));
console.log(JSON.stringify({ r1, r2, r3, ticks }));
`,
    "effektive-review-b64-",
  );
  assertEquals(JSON.parse(output), { r1: 42, r2: 42, r3: 42, ticks: 1 });
});

Deno.test("B7: fold evaluates xs, init, then step in source order at runtime", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Int = int
type Text = string
service Log { log(msg: Text): void }
const getXs = (): Int[] with Log.log => { Log.log("xs"); [10, 5] }
const getInit = (): Int with Log.log => { Log.log("init"); 0 }
const getStep = (): (pure (acc: Int, x: Int) => Int) with Log.log => {
  Log.log("step")
  (acc, x) => acc + x
}
const makeThrowingStep = (): pure (acc: Int, x: Int) => Int => {
  const _boom = div(1, 0)
  (acc, x) => acc + x
}
const makeOverflowStep = (): pure (acc: Int, x: Int) => Int => {
  const _boom = 9007199254740991 + 1
  (acc, x) => acc + x
}

export const orderTwo = (xs: Int[]): Int with Log.log =>
  fold(xs, getInit(), getStep())
export const orderThree = (): Int with Log.log =>
  fold(getXs(), getInit(), getStep())
export const initThrowsFirst = (xs: Int[]): Int with Log.log =>
  fold(xs, div(1, 0), getStep())
export const initRunsBeforeStepThrows = (xs: Int[]): Int with Log.log =>
  fold(xs, getInit(), makeThrowingStep())
export const pureInitThrowsFirst = (xs: Int[]): Int =>
  fold(xs, div(1, 0), makeOverflowStep())
`,
    },
    ["main.eff"],
    `
import { Cause, Effect, Exit, Layer } from "effect";
import {
  Log,
  orderTwo,
  orderThree,
  initThrowsFirst,
  initRunsBeforeStepThrows,
  pureInitThrowsFirst,
} from "./main.ts";

let events: string[] = [];
const logLayer = Layer.succeed(Log)({
  log: (msg) => Effect.sync(() => { events.push(msg); }),
});

events = [];
const sumTwo = await Effect.runPromise(orderTwo([1, 2, 3]).pipe(Effect.provide(logLayer)));
const orderTwoLog = [...events];

events = [];
const sumThree = await Effect.runPromise(orderThree().pipe(Effect.provide(logLayer)));
const orderThreeLog = [...events];

events = [];
const exit1 = await Effect.runPromiseExit(initThrowsFirst([1]).pipe(Effect.provide(logLayer)));
const initThrowsLog = [...events];
const initThrowsMsg = Exit.isFailure(exit1)
  ? String(Cause.squash(exit1.cause))
  : "none";

events = [];
const exit2 = await Effect.runPromiseExit(initRunsBeforeStepThrows([1]).pipe(Effect.provide(logLayer)));
const initBeforeStepLog = [...events];
const initBeforeStepMsg = Exit.isFailure(exit2)
  ? String(Cause.squash(exit2.cause))
  : "none";

let pureMsg = "none";
try {
  pureInitThrowsFirst([1]);
} catch (err) {
  pureMsg = err instanceof Error ? err.message : String(err);
}

console.log(JSON.stringify({
  sumTwo,
  orderTwoLog,
  sumThree,
  orderThreeLog,
  initThrowsLog,
  initThrowsMsg,
  initBeforeStepLog,
  initBeforeStepMsg,
  pureMsg,
}));
`,
    "effektive-review-b7-",
  );
  assertEquals(JSON.parse(output), {
    sumTwo: 6,
    orderTwoLog: ["init", "step"],
    sumThree: 15,
    orderThreeLog: ["xs", "init", "step"],
    initThrowsLog: [],
    initThrowsMsg: "RangeError: division by zero",
    initBeforeStepLog: ["init"],
    initBeforeStepMsg: "RangeError: division by zero",
    pureMsg: "division by zero",
  });
});

Deno.test("B8: checked entry adapts prototype-sensitive optional fields and still rejects excess/invalid inputs", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Text = string
type HasToString = { toString?: Text }
type Nested = { inner: HasToString }
const readOpt = (r: HasToString): Option<Text> => r.toString
const readNestedOpt = (n: Nested): Option<Text> => n.inner.toString
export const readEntry = (input): Option<Text> fails SchemaError => readOpt(input)
export const readNested = (input): Option<Text> fails SchemaError => readNestedOpt(input)
`,
    },
    ["main.eff"],
    `
import { Effect, Exit, Option } from "effect";
import { readEntry, readNested } from "./main.ts";

const empty = await Effect.runPromise(readEntry({}));
const present = await Effect.runPromise(readEntry({ toString: "hi" }));
const excess = await Effect.runPromiseExit(readEntry({ extra: 1 }));
const wrongType = await Effect.runPromiseExit(readEntry({ toString: 42 }));
const nullInput = await Effect.runPromiseExit(readEntry(null));
const numInput = await Effect.runPromiseExit(readEntry(42));
const arrInput = await Effect.runPromiseExit(readEntry([]));

let getterCalls = 0;
const lazy = readEntry({ get toString() { getterCalls++; return "lazy"; } });
const eagerCalls = getterCalls;
const lazyVal = await Effect.runPromise(lazy);

const nestedEmpty = await Effect.runPromise(readNested({ inner: {} }));
const nestedPresent = await Effect.runPromise(readNested({ inner: { toString: "ok" } }));
const nestedExcess = await Effect.runPromiseExit(readNested({ inner: { extra: 1 } }));

console.log(JSON.stringify({
  empty: Option.getOrNull(empty),
  present: Option.getOrNull(present),
  excessFailed: Exit.isFailure(excess),
  wrongTypeFailed: Exit.isFailure(wrongType),
  nullFailed: Exit.isFailure(nullInput),
  numFailed: Exit.isFailure(numInput),
  arrFailed: Exit.isFailure(arrInput),
  eagerCalls,
  lazyVal: Option.getOrNull(lazyVal),
  nestedEmpty: Option.getOrNull(nestedEmpty),
  nestedPresent: Option.getOrNull(nestedPresent),
  nestedExcessFailed: Exit.isFailure(nestedExcess),
}));
`,
    "effektive-review-b8-",
  );
  assertEquals(JSON.parse(output), {
    empty: null,
    present: "hi",
    excessFailed: true,
    wrongTypeFailed: true,
    nullFailed: true,
    numFailed: true,
    arrFailed: true,
    eagerCalls: 0,
    lazyVal: "lazy",
    nestedEmpty: null,
    nestedPresent: "ok",
    nestedExcessFailed: true,
  });
});

Deno.test("B21: Duration / 0 throws division by zero and $int normalizes -0 to +0", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Int = int
export const divDur = (d: Duration, n: Int): Duration => d / n
export const mulInt = (a: Int, b: Int): Int => a * b
export const negInt = (a: Int): Int => -a
`,
    },
    ["main.eff"],
    `
import { divDur, mulInt, negInt } from "./main.ts";

let divZeroName = "";
let divZeroMessage = "";
try {
  divDur(10, 0);
} catch (err) {
  if (err instanceof Error) {
    divZeroName = err.name;
    divZeroMessage = err.message;
  }
}

const negDurHalf = divDur(-1, 2);
const negDurThird = divDur(-10, 3);
const mulNegZero = mulInt(-1, 0);
const mulZeroNeg = mulInt(0, -5);
const negZero = negInt(0);

console.log(JSON.stringify({
  divZeroName,
  divZeroMessage,
  negDurHalfIsPosZero: Object.is(negDurHalf, 0),
  negDurThird,
  mulNegZeroIsPosZero: Object.is(mulNegZero, 0),
  mulZeroNegIsPosZero: Object.is(mulZeroNeg, 0),
  negZeroIsPosZero: Object.is(negZero, 0),
}));
`,
    "effektive-review-b21-",
  );
  assertEquals(JSON.parse(output), {
    divZeroName: "RangeError",
    divZeroMessage: "division by zero",
    negDurHalfIsPosZero: true,
    negDurThird: -3,
    mulNegZeroIsPosZero: true,
    mulZeroNegIsPosZero: true,
    negZeroIsPosZero: true,
  });
});

Deno.test("emitted TypeScript for B6, B7, and B21 passes deno fmt --check", async () => {
  const source = `type Int = int
type Text = string
service Clock { tick(n: Int): Int }
service Log { log(msg: Text): void }
type PureFn = pure () => Int
type EffFn = () => Int with Clock.tick
const pureFn = (): Int => 1
const effFn = (): Int with Clock.tick => Clock.tick(0)
const nextFn = (_: EffFn): PureFn => pureFn
const nextFnEff = (_: EffFn): PureFn with Clock.tick => { Clock.tick(1); pureFn }
const getInit = (): Int with Log.log => { Log.log("init"); 0 }
const getStep = (): (pure (acc: Int, x: Int) => Int) with Log.log => {
  Log.log("step")
  (acc, x) => acc + x
}
const makeStep = (): pure (acc: Int, x: Int) => Int => (acc, x) => acc + x

export const b6_1 = (): void => {
  const r = makeRef(effFn)
  setRef(r, pureFn)
}
export const b6_2 = (): void with Clock.tick => {
  const r = makeRef(effFn)
  updateRef(r, (_) => pureFn)
  updateRef(r, nextFn)
  updateRef(r, nextFnEff)
}
export const b6_3 = (): EffFn => fold([effFn], pureFn, (acc, _) => effFn)
export const b6_4 = (): EffFn => fold([effFn], effFn, (acc, _): EffFn => pureFn)
export const b6_5 = (): Stream<Int> => unfold(effFn, (s) => {
  const p: [Int, PureFn] = [1, pureFn]
  Some(p)
})
export const b7_eff = (xs: Int[]): Int with Log.log => fold(xs, getInit(), getStep())
export const b7_pure = (xs: Int[]): Int => fold(xs, div(10, 2), makeStep())
export const b21 = (d: Duration, n: Int): Duration => d / n + (n * 1ms)
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered, {
    config: checked.value.analysis.project.config,
  });
  const mod = emitted.get("main");
  assert(mod !== undefined && mod.ok, JSON.stringify(mod));
  await withTempDir("effektive-review-fmt-", async (dir) => {
    const file = `${dir}/main.ts`;
    Deno.writeTextFileSync(file, mod.value.text);
    const run = await new Deno.Command(Deno.execPath(), {
      args: ["fmt", "--check", file],
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      run.code,
      0,
      new TextDecoder().decode(run.stderr) + "\n" + mod.value.text,
    );
  });
});

// ------------------------------------------------------------------ PRU4

Deno.test("PRU4.1: shorthand { run } and { ...h, run } lift pure local functions, pass strict check, and execute", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Int = int
service Clock { tick(n: Int): Int }
type Handler = { run: () => Int with Clock.tick }
type ParamHandler = { run: (n: Int) => Int with Clock.tick }

export const fromShorthand = (run: pure () => Int): Handler => ({ run })
export const fromExplicit = (run: pure () => Int): Handler => ({ run: run })
export const fromLocal = (k: Int): Handler => {
  const run = (): Int => k + 1
  ({ run })
}
export const fromUpdate = (h: Handler, run: pure () => Int): Handler => ({ ...h, run })
export const fromParam = (run: pure (n: Int) => Int): ParamHandler => ({ run })
export const runAll = (): Int[] with Clock.tick => {
  const base: Handler = { run: () => Clock.tick(10) }
  const h1 = fromShorthand(() => 7)
  const h2 = fromExplicit(() => 8)
  const h3 = fromLocal(9)
  const h4 = fromUpdate(base, () => 11)
  const h5 = fromParam((n) => n * 3)
  [base.run(), h1.run(), h2.run(), h3.run(), h4.run(), h5.run(4)]
}
`,
    },
    ["main.eff"],
    `
import { Effect, Layer } from "effect";
import { Clock, runAll } from "./main.ts";

let ticks = 0;
const clock = Layer.succeed(Clock)({
  tick: (n) => Effect.sync(() => { ticks++; return n * 2; }),
});
const values = await Effect.runPromise(runAll().pipe(Effect.provide(clock)));
console.log(JSON.stringify({ values, ticks }));
`,
    "effektive-review-pru4-1-",
  );
  assertEquals(JSON.parse(output), {
    values: [20, 7, 8, 10, 11, 12],
    ticks: 1,
  });
});

Deno.test("PRU4.2: host provider returning { ev: Ev, at: Instant } or { ev: Ev, d: Duration } checks payloads at runtime", async () => {
  const output = await compileStrictTarget(
    {
      "effektive.json": JSON.stringify({
        host: { feed: { interface: "./host.effi", module: "./host.ts" } },
      }),
      "host.effi": `
export type Text = string
export type Ev = { label: Text }
export type Other = { label: Text }
export type EventUnion = Ev | Other
export service Feed {
  atInstant(mode: Text): { ev: Ev, at: Instant }
  withDuration(mode: Text): { ev: Ev, d: Duration }
}
export provider FeedLive provides Feed
`,
      "main.eff": `
import { Ev, Feed, FeedLive, Text } from "host:feed"
export const getAt = (mode: Text): { ev: Ev, at: Instant } =>
  provide(FeedLive, () => Feed.atInstant(mode))
export const getDur = (mode: Text): { ev: Ev, d: Duration } =>
  provide(FeedLive, () => Feed.withDuration(mode))
`,
    },
    ["main.eff"],
    `
import { Cause, Effect, Exit } from "effect";
import { getAt, getDur } from "./main.ts";

const goodAt = await Effect.runPromise(getAt("good"));
const badTagAt = await Effect.runPromiseExit(getAt("bad-tag"));
const badInstant = await Effect.runPromiseExit(getAt("bad-instant"));
const goodDur = await Effect.runPromise(getDur("good"));
const badDur = await Effect.runPromiseExit(getDur("bad-dur"));

const squashMsg = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "ok";

console.log(JSON.stringify({
  goodAt,
  badTagAtFailed: Exit.isFailure(badTagAt),
  badTagAtHasLabel: squashMsg(badTagAt).includes("Feed.atInstant"),
  badInstantFailed: Exit.isFailure(badInstant),
  badInstantHasLabel: squashMsg(badInstant).includes("Feed.atInstant"),
  goodDur,
  badDurFailed: Exit.isFailure(badDur),
  badDurHasLabel: squashMsg(badDur).includes("Feed.withDuration"),
}));
`,
    "effektive-review-pru4-2-",
    {
      "host.ts": `
import { Effect, Layer } from "effect";
import { Ev, Feed } from "./host.effi.ts";

export const FeedLive = Layer.succeed(Feed)({
  atInstant: (mode) => {
    if (mode === "good") {
      return Effect.succeed({ ev: Ev.make({ label: "ok" }), at: 1000 });
    }
    if (mode === "bad-tag") {
      return Effect.succeed(
        { ev: { label: "untagged" }, at: 1000 } as unknown as {
          readonly ev: Ev;
          readonly at: number;
        },
      );
    }
    return Effect.succeed({ ev: Ev.make({ label: "ok" }), at: 1.5 });
  },
  withDuration: (mode) => {
    if (mode === "good") {
      return Effect.succeed({ ev: Ev.make({ label: "dur" }), d: 250 });
    }
    return Effect.succeed(
      { ev: { label: "untagged" }, d: 250 } as unknown as {
        readonly ev: Ev;
        readonly d: number;
      },
    );
  },
});
`,
    },
  );
  assertEquals(JSON.parse(output), {
    goodAt: { ev: { _tag: "host#Ev", label: "ok" }, at: 1000 },
    badTagAtFailed: true,
    badTagAtHasLabel: true,
    badInstantFailed: true,
    badInstantHasLabel: true,
    goodDur: { ev: { _tag: "host#Ev", label: "dur" }, d: 250 },
    badDurFailed: true,
    badDurHasLabel: true,
  });
});

Deno.test("PRU4.3: match on void | null, unknown | null, and opaque Handle | null preserves undefined at runtime", async () => {
  const output = await compileStrictTarget(
    {
      "effektive.json": JSON.stringify({
        host: { h: { interface: "./host.effi", module: "./host.ts" } },
      }),
      "host.effi": `export opaque type Handle
`,
      "main.eff": `
import { Handle } from "host:h"
type Int = int
type Nil = null
type VoidOrNull = void | Nil
type UnknownOrNull = unknown | Nil
type HandleOrNull = Handle | Nil
type IntOrVoid = Int | void
type IntOrUnknown = Int | unknown

export const matchVoid = (x: VoidOrNull): IntOrVoid =>
  match x { null => 1, v => v }
export const matchUnknown = (x: UnknownOrNull): IntOrUnknown =>
  match x { null => 1, v => v }
export const matchOpaque = (x: HandleOrNull, fallback: Handle): Handle =>
  match x { null => fallback, v => v }
`,
    },
    ["main.eff"],
    `
import { matchVoid, matchUnknown, matchOpaque } from "./main.ts";

console.log(JSON.stringify({
  voidUndefIsUndef: matchVoid(undefined) === undefined,
  voidNull: matchVoid(null),
  unknownUndefIsUndef: matchUnknown(undefined) === undefined,
  unknownNull: matchUnknown(null),
  unknownValue: matchUnknown("keep"),
  opaqueUndefIsUndef: matchOpaque(undefined, 99) === undefined,
  opaqueNull: matchOpaque(null, 99),
  opaqueValue: matchOpaque(42, 99),
}));
`,
    "effektive-review-pru4-3-",
    {
      "host.ts": `export type Handle = number | undefined;\n`,
    },
  );
  assertEquals(JSON.parse(output), {
    voidUndefIsUndef: true,
    voidNull: 1,
    unknownUndefIsUndef: true,
    unknownNull: 1,
    unknownValue: "keep",
    opaqueUndefIsUndef: true,
    opaqueNull: 99,
    opaqueValue: 42,
  });
});

Deno.test("PRU4.4: deduplicated $fields helpers for schemaDecode, schemaEncode, and schemaMake pass deno fmt --check, strict check, and runtime", async () => {
  const source = `
type Text = string
export type HasToString = { toString?: Text }
const namedSchema: Schema<HasToString> = schema()

export const dec = (input: unknown): HasToString fails SchemaError =>
  schemaDecode(namedSchema, input)
export const enc = (input: HasToString): HasToString fails SchemaError =>
  schemaEncode(namedSchema, input)
export const mk = (): HasToString fails SchemaIssue =>
  schemaMake(namedSchema, {})
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered, {
    config: checked.value.analysis.project.config,
  });
  const mod = emitted.get("main");
  assert(mod !== undefined && mod.ok, JSON.stringify(mod));
  const adapterHeaders =
    mod.value.text.match(/function \$fields(?:\$\d+)?\(/g) ??
      [];
  assertEquals(adapterHeaders, [
    "function $fields(",
    "function $fields$1(",
  ], mod.value.text);
  await withTempDir("effektive-review-pru4-fmt-", async (dir) => {
    const file = `${dir}/main.ts`;
    Deno.writeTextFileSync(file, mod.value.text);
    const run = await new Deno.Command(Deno.execPath(), {
      args: ["fmt", "--check", file],
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      run.code,
      0,
      new TextDecoder().decode(run.stderr) + "\n" + mod.value.text,
    );
  });
  const output = await runStrictTarget(
    emitted,
    `
import { Effect } from "effect";
import { dec, enc, mk } from "./main.ts";

const empty = await Effect.runPromise(dec({}));
const present = await Effect.runPromise(dec({ toString: "ok" }));
const encodedEmpty = await Effect.runPromise(enc(empty));
const encodedPresent = await Effect.runPromise(enc(present));
const made = await Effect.runPromise(mk());

console.log(JSON.stringify({
  emptyHasToString: Object.hasOwn(empty, "toString"),
  presentToString: present.toString,
  encodedEmptyHasToString: Object.hasOwn(encodedEmpty, "toString"),
  encodedPresentToString: encodedPresent.toString,
  madeHasToString: Object.hasOwn(made, "toString"),
}));
`,
    "effektive-review-pru4-4-",
  );
  assertEquals(JSON.parse(output), {
    emptyHasToString: false,
    presentToString: "ok",
    encodedEmptyHasToString: false,
    encodedPresentToString: "ok",
    madeHasToString: false,
  });
});

Deno.test("REC2-2: selector match on narrowed block constants of nominal, tagged-record, and error unions passes deno fmt --check, strict check, and runtime", async () => {
  const source = `
type Int = int
type Text = string
export type A = { n: Int }
export type B = { s: Text }
export type AB = A | B
export type TagA = { kind: "a", n: Int }
export type TagB = { kind: "b", s: Text }
export type TagRec = { kind: "a", n: Int } | { kind: "b", s: Text }
export error E1 = { code: Int }
export error E2 = { msg: Text }

export const nominalNarrowed = (): Int => {
  const x: AB = A({ n: 1 })
  match x {
    A(a) => a.n,
    B(b) => len(b.s)
  }
}

export const nominalNarrowedB = (): Int => {
  const x: AB = B({ s: "hello" })
  match x {
    A(a) => a.n,
    B(b) => len(b.s)
  }
}

export const taggedRecordNarrowed = (): Int => {
  const x: TagRec = { kind: "a", n: 2 }
  match x {
    { kind: "a", ...a } => a.n,
    { kind: "b", ...b } => len(b.s)
  }
}

export const inlineTaggedRecordNarrowed = (): Int => {
  const x: TagA | TagB = { kind: "b", s: "abc" }
  match x {
    { kind: "a", ...a } => a.n,
    { kind: "b", ...b } => len(b.s)
  }
}

export const errorUnionNarrowed = (): Int => {
  const x: E1 | E2 = E1({ code: 7 })
  match x {
    E1(e) => e.code,
    E2(e) => len(e.msg)
  }
}

export const errorUnionNarrowed2 = (): Int => {
  const x: E1 | E2 = E2({ msg: "boom" })
  match x {
    E1(e) => e.code,
    E2(e) => len(e.msg)
  }
}
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered, {
    config: checked.value.analysis.project.config,
  });
  const mod = emitted.get("main");
  assert(mod !== undefined && mod.ok, JSON.stringify(mod));
  await withTempDir("effektive-review-rec2-fmt-", async (dir) => {
    const file = `${dir}/main.ts`;
    Deno.writeTextFileSync(file, mod.value.text);
    const run = await new Deno.Command(Deno.execPath(), {
      args: ["fmt", "--check", file],
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      run.code,
      0,
      new TextDecoder().decode(run.stderr) + "\n" + mod.value.text,
    );
  });
  const output = await runStrictTarget(
    emitted,
    `
import {
  nominalNarrowed,
  nominalNarrowedB,
  taggedRecordNarrowed,
  inlineTaggedRecordNarrowed,
  errorUnionNarrowed,
  errorUnionNarrowed2,
} from "./main.ts";

console.log(JSON.stringify({
  nominalNarrowed: nominalNarrowed(),
  nominalNarrowedB: nominalNarrowedB(),
  taggedRecordNarrowed: taggedRecordNarrowed(),
  inlineTaggedRecordNarrowed: inlineTaggedRecordNarrowed(),
  errorUnionNarrowed: errorUnionNarrowed(),
  errorUnionNarrowed2: errorUnionNarrowed2(),
}));
`,
    "effektive-review-rec2-2-",
  );
  assertEquals(JSON.parse(output), {
    nominalNarrowed: 1,
    nominalNarrowedB: 5,
    taggedRecordNarrowed: 2,
    inlineTaggedRecordNarrowed: 3,
    errorUnionNarrowed: 7,
    errorUnionNarrowed2: 4,
  });
});
