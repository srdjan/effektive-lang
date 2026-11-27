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
export const shorthand = (a: Int, b: Int): Pair => { a, b }
export const singleComma = (a: Int): Single => { a, }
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
export type Pos = int where n => n > 0
export error Bad = {}
export service Note {
  logIt(): void
}

export const voidBranch = (flag: Bool): void with Note.logIt => {
  if (flag) { Note.logIt() }
}

export const guardNarrow = (x: Int): Pos fails Bad => {
  if (x <= 0) { fail(Bad({})) }
  Pos(x)
}

export const voidReturnFromGuard = (x: Int): void fails Bad =>
  if (x <= 0) { fail(Bad({})) }
`,
  });

  const missingProof = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Pos = int where n => n > 0
export error Bad = {}
export const bad = (x: Int): Pos fails Bad => {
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
export const bad = (flag: Bool): Int fails Bad => if (flag) { fail(Bad({})) }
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
export type Pos = int where n => n > 0
export type Bool = boolean
export error Bad = {}
export const bad = (flag: Bool): Pos fails Bad => if (flag) { fail(Bad({})) }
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
export type Pos = int where n => n > 0
export type Text = string
export type User = { name: Text, age: Pos }
export sealed type Secret = { token: Text }
export const secretSchema: Schema<Secret> = schema()

export const parseUser = (raw: unknown): User fails SchemaError => schemaDecode(raw)
export const encodeUser = (u: User): User fails SchemaError => schemaEncode(u)
export const encodePos = (p: Pos): Pos fails SchemaError => schemaEncode(p)
export const decodeSecret = (raw: unknown): Secret fails SchemaError => schemaDecode(raw)
export const encodeSecret = (s: Secret): Secret fails SchemaError => schemaEncode(s)
`,
    "consumer.eff": `
import { Secret, encodeSecret, secretSchema } from "./domain.eff"
export const twoArgEncode = (s: Secret): Secret fails SchemaError => schemaEncode(secretSchema, s)
export const viaHelper = (s: Secret): Secret fails SchemaError => encodeSecret(s)
`,
  });

  // Missing expected target type on 1-arg schemaDecode
  const missingExpected = check({
    "effektive.json": "{}\n",
    "m.eff": `
const bad = (raw: unknown) => schemaDecode(raw)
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
export type Fn = (x: Int) => Int
export const bad = (raw: unknown): Fn fails SchemaError => schemaDecode(raw)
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
export type Fn = (x: Int) => Int
export const bad = (f: Fn): Fn fails SchemaError => schemaEncode(f)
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
export const badDecode = (raw: unknown): Secret fails SchemaError => schemaDecode(raw)
export const badEncode = (s: Secret): Secret fails SchemaError => schemaEncode(s)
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

export const la: Layer<A> = layer(A, () => ({ a: () => 1 }))
export const lb: Layer<B> = layer(B, () => ({ b: () => 2 }))
export const lc: Layer<C, never, A.a> = layer(C, () => ({ c: () => A.a() + 3 }))
export const ld: Layer<D> = layer(D, () => ({ d: () => 4 }))

export const three: Layer<A | B | C, never, A.a> = mergeLayers(la, lb, lc)
export const four: Layer<A | B | C | D, never, A.a> = mergeLayers(la, lb, lc, ld)
export const useThree = (): Int fails E1 with A.a | B.b | C.c => A.a() + B.b() + C.c()
export const runAll = (): Int fails E1 | E2 with A.a =>
  provide(four, () => A.a() + B.b() + C.c() + D.d())
`,
  });

  // Duplicate service between 1st and 3rd layer
  const duplicate = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service A { a(): Int }
export service B { b(): Int }
export const la: Layer<A> = layer(A, () => ({ a: () => 1 }))
export const lb: Layer<B> = layer(B, () => ({ b: () => 2 }))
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
export const la: Layer<A> = layer(A, () => ({ a: () => 1 }))
export const lb: Layer<B> = layer(B, () => ({ b: () => 2 }))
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
export const arrEff = (xs: Int[]): Int[] fails Stop with Work.step => map(xs, (n) => Work.step(n))
export const arrBounded = (xs: Int[]): Int[] fails Stop with Work.step => map(xs, (n) => Work.step(n), { concurrency: 2 })
export const arrUnbounded = (xs: Int[]): Int[] fails Stop with Work.step => xs |> map((n) => Work.step(n), { concurrency: "unbounded" })

const s = unfold(0, (n) => Source.next(n))
export const streamPure: Stream<Int, never, Source.next> = map(s, (n) => n + 1)
export const streamEff: Stream<Int, Stop, Source.next | Work.step> = map(s, (n) => Work.step(n))
export const streamPiped: Stream<Int, Stop, Source.next | Work.step> = s |> map((n) => Work.step(n), { concurrency: 4 })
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
