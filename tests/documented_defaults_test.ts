// Fast suite covering DD1–DD5 Documented Defaults:
// - DD1: direct record bodies after => and optional else on void/never if

import { assert, assertEquals } from "@std/assert";
import { Program } from "../src/core/frontend.ts";
import { validateModule } from "../src/core/validate/index.ts";

function check(files: Readonly<Record<string, string>>) {
  const updated = Program(undefined).update({ set: files });
  assert(updated.ok, JSON.stringify(updated));
  return updated.value;
}

function validateOk(files: Readonly<Record<string, string>>) {
  const revision = check(files);
  assertEquals(revision.diagnostics, []);
  const sources = revision.sourceTexts();
  for (const name of revision.moduleNames()) {
    const ir = revision.lowered(name);
    assert(ir !== undefined && ir.ok, name);
    const problems = validateModule(ir.value, sources);
    assertEquals(problems, [], `${name}: ${JSON.stringify(problems)}`);
  }
  return revision;
}

Deno.test("DD1: direct record literal bodies validate cleanly while blocks stay blocks", () => {
  validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Pair = { a: Int, b: Int }
export type Single = { a: Int }
export error E = { code: Int }

export const mk = (): Pair => { a: 1, b: 2 }
export const spread = (p: Pair): Pair => { ...p, a: 9 }
export const shorthand = (a: Int, b: Int): Pair => { a: a, b: b }
export const singleComma = (a: Int): Single => { a: a, }
export const matched = (o: Option<Int>): Single => match o { Some(a) => { a: a }, None => { a: 0 } }
export const blockSingle = (x: Int): Int => { x }
export const unitBody = (): void => {}
`,
  });
});

Deno.test("DD1: optional else works for void and never guards, narrows refinements, and rejects non-void", () => {
  validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Bool = boolean
export type Pos = int where (n) => n > 0
export error Bad = {}
export service Note {
  logIt(): void
}

export const voidBranch = (flag: Bool): void with Note.logIt ~> {
  if (flag) { Note.logIt() }
}

export const guardNarrow = (x: Int): Pos fails Bad ~> {
  if (x <= 0) { fail(Bad({})) }
  Pos(x)
}

export const voidReturnFromGuard = (x: Int): void fails Bad ~>
  if (x <= 0) { fail(Bad({})) }
`,
  });

  const missingProof = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Pos = int where (n) => n > 0
export error Bad = {}
export const bad = (x: Int): Pos fails Bad ~> {
  if (x < 0) { fail(Bad({})) }
  Pos(x)
}
`,
  });
  assertEquals(
    missingProof.diagnostics.map((d) => d.code),
    ["type-mismatch/013"],
    JSON.stringify(missingProof.diagnostics),
  );

  const nonVoid = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Bool = boolean
const bad = (flag: Bool) => if (flag) { 42 }
`,
  });
  assertEquals(
    nonVoid.diagnostics.map((d) => d.code),
    ["type-mismatch/003"],
    JSON.stringify(nonVoid.diagnostics),
  );

  const assignNeverIfToInt = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Bool = boolean
export error Bad = {}
export const bad = (flag: Bool): Int fails Bad ~> if (flag) { fail(Bad({})) }
`,
  });
  assertEquals(
    assignNeverIfToInt.diagnostics.map((d) => d.code),
    ["type-mismatch/003"],
    JSON.stringify(assignNeverIfToInt.diagnostics),
  );

  const assignNeverIfToPos = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Pos = int where (n) => n > 0
export type Bool = boolean
export error Bad = {}
export const bad = (flag: Bool): Pos fails Bad ~> if (flag) { fail(Bad({})) }
`,
  });
  assertEquals(
    assignNeverIfToPos.diagnostics.map((d) => d.code),
    ["type-mismatch/003"],
    JSON.stringify(assignNeverIfToPos.diagnostics),
  );
});

Deno.test("DD2: 1-arg schemaDecode and schemaEncode use identity schema and enforce dataOnly & sealed", () => {
  validateOk({
    "effektive.json": "{}\n",
    "domain.eff": `
export type Int = int
export type Pos = int where (n) => n > 0
export type Text = string
export type User = { name: Text, age: Pos }
export sealed type Secret = { token: Text }
export const secretSchema: Schema<Secret> = schema()

export const parseUser = (raw: unknown): User fails SchemaError ~> schemaDecode(raw)
export const encodeUser = (u: User): User fails SchemaError ~> schemaEncode(u)
export const encodePos = (p: Pos): Pos fails SchemaError ~> schemaEncode(p)
export const decodeSecret = (raw: unknown): Secret fails SchemaError ~> schemaDecode(raw)
export const encodeSecret = (s: Secret): Secret fails SchemaError ~> schemaEncode(s)
`,
    "consumer.eff": `
import { Secret, encodeSecret, secretSchema } from "./domain.eff"
export const twoArgEncode = (s: Secret): Secret fails SchemaError ~> schemaEncode(secretSchema, s)
export const viaHelper = (s: Secret): Secret fails SchemaError ~> encodeSecret(s)
`,
  });

  // Missing expected target type on 1-arg schemaDecode
  const missingExpected = check({
    "effektive.json": "{}\n",
    "m.eff": `
const bad = (raw: unknown) ~> schemaDecode(raw)
`,
  });
  assertEquals(
    missingExpected.diagnostics.map((d) => d.code),
    ["type-mismatch/010"],
    JSON.stringify(missingExpected.diagnostics),
  );

  // Non-dataOnly expected type on 1-arg schemaDecode and value on 1-arg schemaEncode
  const nonDataDecode = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Fn = (x: Int) ~> Int
export const bad = (raw: unknown): Fn fails SchemaError ~> schemaDecode(raw)
`,
  });
  assertEquals(
    nonDataDecode.diagnostics.map((d) => d.code),
    ["type-mismatch/010"],
    JSON.stringify(nonDataDecode.diagnostics),
  );

  const nonDataEncode = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Fn = (x: Int) ~> Int
export const bad = (f: Fn): Fn fails SchemaError ~> schemaEncode(f)
`,
  });
  assertEquals(
    nonDataEncode.diagnostics.map((d) => d.code),
    ["type-mismatch/010"],
    JSON.stringify(nonDataEncode.diagnostics),
  );

  // Foreign sealed type rejected by 1-arg schemaDecode and 1-arg schemaEncode
  const foreignSealed = check({
    "effektive.json": "{}\n",
    "owner.eff": `
export sealed type Secret = { token: string }
`,
    "consumer.eff": `
import { Secret } from "./owner.eff"
export const badDecode = (raw: unknown): Secret fails SchemaError ~> schemaDecode(raw)
export const badEncode = (s: Secret): Secret fails SchemaError ~> schemaEncode(s)
`,
  });
  assertEquals(
    foreignSealed.diagnostics.map((d) => d.code),
    ["sealed/004", "sealed/004"],
    JSON.stringify(foreignSealed.diagnostics),
  );
});

Deno.test("DD2: variadic mergeLayers merges 3 or 4 layers, validates, and rejects duplicates or non-layers", () => {
  validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export error E1 = {}
export error E2 = {}
export service A { a(): Int }
export service B { b(): Int fails E1 }
export service C { c(): Int }
export service D { d(): Int fails E2 }

export const la: Layer<A> = layer(A, { a: () => 1 })
export const lb: Layer<B> = layer(B, { b: () => 2 })
export const lc: Layer<C, never, A.a> = layer(C, { c: () ~> A.a() + 3 })
export const ld: Layer<D> = layer(D, { d: () => 4 })

export const three: Layer<A | B | C, never, A.a> = mergeLayers(la, lb, lc)
export const four: Layer<A | B | C | D, never, A.a> = mergeLayers(la, lb, lc, ld)
export const useThree = (): Int fails E1 with A.a | B.b | C.c ~> A.a() + B.b() + C.c()
export const runAll = (): Int fails E1 | E2 with A.a ~>
  provide(four, A.a() + B.b() + C.c() + D.d())
`,
  });

  // Duplicate service between 1st and 3rd layer
  const duplicate = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service A { a(): Int }
export service B { b(): Int }
export const la: Layer<A> = layer(A, { a: () => 1 })
export const lb: Layer<B> = layer(B, { b: () => 2 })
const bad = mergeLayers(la, lb, la)
`,
  });
  assertEquals(
    duplicate.diagnostics.map((d) => d.code),
    ["type-mismatch/010"],
    JSON.stringify(duplicate.diagnostics),
  );

  // Non-layer 3rd argument
  const nonLayer = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service A { a(): Int }
export service B { b(): Int }
export const la: Layer<A> = layer(A, { a: () => 1 })
export const lb: Layer<B> = layer(B, { b: () => 2 })
const bad = mergeLayers(la, lb, 42)
`,
  });
  assertEquals(
    nonLayer.diagnostics.map((d) => d.code),
    ["type-mismatch/010"],
    JSON.stringify(nonLayer.diagnostics),
  );
});

Deno.test("DD3: map unifies array, concurrent array, and pure/effectful/piped stream mapping, and retires traverse/mapEffect", () => {
  validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export error Stop = {}
export service Work {
  step(n: Int): Int fails Stop
}
export service Source {
  next(n: Int): Option<[Int, Int]>
}

export const arrPure = (xs: Int[]): Int[] => map(xs, (n) => n + 1)
export const arrEff = (xs: Int[]): Int[] fails Stop with Work.step ~> map(xs, (n) ~> Work.step(n))
export const arrBounded = (xs: Int[]): Int[] fails Stop with Work.step ~> map(xs, (n) ~> Work.step(n), { concurrency: 2 })
export const arrUnbounded = (xs: Int[]): Int[] fails Stop with Work.step ~> xs |> map((n) ~> Work.step(n), { concurrency: "unbounded" })

const s = unfold(0, (n) ~> Source.next(n))
export const streamPure: Stream<Int, never, Source.next> = map(s, (n) => n + 1)
export const streamEff: Stream<Int, Stop, Source.next | Work.step> = map(s, (n) ~> Work.step(n))
export const streamPiped: Stream<Int, Stop, Source.next | Work.step> = s |> map((n) ~> Work.step(n), { concurrency: 4 })
`,
  });

  const retired = check({
    "effektive.json": "{}\n",
    "m.eff": `
type Int = int
const a = (xs: Int[]) => traverse(xs, (n: Int) => n + 1)
const b = (s: Stream<Int>) => mapEffect(s, (n: Int) => n + 1)
`,
  });
  assertEquals(
    retired.diagnostics.map((d) => d.code),
    ["unknown-name/001", "unknown-name/001"],
    JSON.stringify(retired.diagnostics),
  );
});

Deno.test("DD4: thunkless always-deferred builtins, primary blocks, and implicit suspension in concurrency builtins", () => {
  validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Text = string
export error Boom = {}
export service Store {
  readonly read(): Int fails Boom
  idempotent write(n: Int): Int
}
export service Audit {
  record(n: Int): void
}

type ReadEff = Effect<Int, Boom, Store.read>

const sched: RetrySchedule<Boom> = retrySchedule((_e: Boom, attempt: Int): Option<Duration> =>
  if (attempt < 2) { Some(0ms) } else { None })

export const storeDirect: Layer<Store> = layer(Store, {
  read: () => 10,
  write: (n) => n + 1,
})

export const storeBlock: Layer<Store, never, Audit.record> = layer(Store, {
  const base = 5
  Audit.record(base)
  {
    read: () => base,
    write: (n) => n + base,
  }
})

export const deferred: ReadEff = defer(Store.read())
export const retriedTimes = (): Int fails Boom with Store.read ~> retry(Store.read(), { times: 2 })
export const retriedSched = (): Int fails Boom with Store.read ~> retry(Store.read(), { schedule: sched })
export const timed = (): Int fails TimeoutError | Boom with Store.read ~> timeout(Store.read(), 100ms)
export const repeated = (): Int fails Boom with Store.read ~> repeat(Store.read(), { times: 2 })
export const masked = (): Int fails Boom with Store.read ~> uninterruptible(Store.read())
export const provided = (): Int fails Boom ~> provide(storeDirect, Store.read())

export const blockExpr = (): Int => {
  const x = {
    const a = 2
    const b = 3
    a + b
  }
  x * 2
}

export const scopedDirect = (): Int with Audit.record ~> scoped({
  forkScoped(Audit.record(1))
  42
})

export const scopedPiped = (): Int ~> defer(7) |> scoped
export const forkPiped = (): void ~> scoped(defer(log("piped")) |> forkScoped)

export const allInline = (): {
  arr: Int[],
  tup: [Int, Text],
  rec: { a: Int, b: Text },
  shorthand: { a: Int, c: Int },
} fails Boom with Store.read ~> {
  const a = 1
  const c = 2
  {
    arr: all([Store.read(), 3]),
    tup: all([Store.read(), "ok"]),
    rec: all({ a: Store.read(), b: "yes" }),
    shorthand: all({ a: a, c: c }),
  }
}

export const raceDirectTwo = (): Int fails Boom with Store.read ~> race(Store.read(), 9)
export const raceDirectArr = (): Int fails Boom with Store.read ~> race([Store.read(), 9])
export const raceDeferred = (): Effect<Int, Boom, Store.read> => defer(race(Store.read(), 9))
export const raceAlias = (eff: ReadEff): Int fails Boom with Store.read ~> race(eff, 11)
`,
  });
});

Deno.test("DD4: rejects duplicate record keys in all, handle/resource escapes across suspended args, and piped direct-only calls", () => {
  const dup = check({
    "effektive.json": "{}\n",
    "m.eff": `
const bad = () ~> all({ a: 1, a: 2 })
`,
  });
  assertEquals(
    dup.diagnostics.map((d) => d.code),
    ["type-mismatch/005"],
    JSON.stringify(dup.diagnostics),
  );

  // Borrowed handles and `using` operation records cannot escape into implicitly suspended slots.
  const hostFiles = {
    "effektive.json": JSON.stringify({
      host: { files: { interface: "./host.effi", module: "./files.ts" } },
    }),
    "host.effi": `
export opaque type Handle
export service Files {
  open(): Handle
  use(borrow h: Handle): int
  close(borrow h: Handle): void
}
`,
    "m.eff": `
import { Handle, Files } from "host:files"

export const badBorrowDefer = (borrow h: Handle) => defer(Files.use(h))
export const badBorrowAll = (borrow h: Handle) ~> all({ a: Files.use(h) })
export const badBorrowScoped = (borrow h: Handle) ~> scoped(forkScoped(Files.use(h)))
export const badUsingDefer = () ~> using (h = Files.open()) { defer(Files.use(h)) } finally { Files.close(h) }
export const badUsingShorthandAll = () ~> using (h = Files.open()) { all({ h: h }) } finally { Files.close(h) }
export const badUsingRace = () ~> using (h = Files.open()) { scoped(forkScoped(race(Files.use(h), 1))) } finally { Files.close(h) }
`,
  };
  const escapeDiags = check(hostFiles);
  assertEquals(
    escapeDiags.diagnostics.filter((d) => d.code === "type-mismatch/010")
      .length >= 6,
    true,
    JSON.stringify(escapeDiags.diagnostics),
  );

  // Pipeline rejection on direct-only builtins
  const piped = check({
    "effektive.json": "{}\n",
    "m.eff": `
service S { read(): int }
export const d = () => 1 |> defer
export const r = () ~> 1 |> retry({ times: 1 })
export const t = () ~> 1 |> timeout(5ms)
export const p = () ~> 1 |> repeat({ times: 1 })
export const u = () ~> 1 |> uninterruptible
export const l = () => S |> layer({ read: () => 1 })
export const c = () ~> 1 |> race(2)
`,
  });
  assertEquals(
    piped.diagnostics.filter((d) =>
      d.code === "type-mismatch/010" &&
      d.message.includes("requires direct call syntax")
    ).length,
    7,
    JSON.stringify(piped.diagnostics),
  );
});

Deno.test("DD4: container context, heterogeneous tuples, active forkScoped build effects, times: 0, and race widening", () => {
  validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Text = string
export type Cents = int
export type TagX = "x"
export type TagXY = "x" | "y"
export type Box = { a: Cents, b: Int }
export type TagBox = { a: TagX, b: Int }
export type TaggedA = { tag: "a", n: Int }
export type TaggedB = { tag: "b", n: Int }
export type Tagged = TaggedA | TaggedB
export service Audit { ping(): void }

const makeJob = (): Effect<Int, never, Audit.ping> ~> {
  Audit.ping()
  defer(1)
}
const makePureJob = (): Effect<Int> ~> {
  Audit.ping()
  defer(1)
}

export const recCtx = (): Box ~> all({ a: 1, b: 2 })
export const tagBoxFirst = (): TagBox ~> all({ a: "x", b: 2 })
export const tagBoxSecond = (): TagBox ~> all({ b: 2, a: "x" })
export const tagArrCtx = (): TagX[] ~> all(["x"])
export const arrCtx = (): TaggedA[] ~> all([{ tag: "a", n: 1 }])
export const tupCtx = (): [Cents, Int] ~> all([1, 2])
export const hetTup = (): [Int, Text] ~> all([1, "a"])
const taggedFirst = (u: Tagged, a: TaggedA) ~> all([u, a])
const taggedSecond = (a: TaggedA, u: Tagged) ~> all([a, u])
export const useTagged = (a: TaggedA, u: Tagged): [Tagged[], Tagged[]] ~> [taggedFirst(u, a), taggedSecond(a, u)]
export const retryZero = (): Int ~> retry(1, { times: 0 })
export const repeatZero = (): Int ~> repeat(1, { times: 0 })
export const repeatBare = (): never ~> repeat(1)
const raceLitPlain = () ~> race("x", "y")
export const racePlain = (): Text ~> raceLitPlain()
export const raceLitCtx = (m: TagXY): TagXY ~> race("x", m)
export const raceCtx = (): Cents ~> race(1, 2)
export const forkedActive = (): void with Audit.ping ~> scoped(forkScoped(makeJob()))
export const forkedPureActive = (): void with Audit.ping ~> scoped(forkScoped(makePureJob()))
`,
  });

  const errors = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Cents = int
const dupRec = () ~> all({ a: 1, a: 2 })
export const dupEff = (): { a: Int } ~> all({ a: defer(1), a: defer("x") })
export const badRec = (): { a: Cents } ~> all({ b: 1 })
export const badTupLen = (): [Int, Int, Int] ~> all([1, 2])
const badRace = () ~> race(1, "a")
`,
  });
  assertEquals(
    errors.diagnostics.map((d) => d.code),
    [
      "type-mismatch/005",
      "type-mismatch/005",
      "type-mismatch/003",
      "type-mismatch/003",
      "type-mismatch/010",
    ],
    JSON.stringify(errors.diagnostics),
  );
});
