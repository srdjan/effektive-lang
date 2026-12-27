// Slow tests of the emitter: type check and formatting. Each test copies a
// fixture project to a temporary directory, builds there, and runs `deno
// check`, `deno fmt`, or `deno run` on the result. Nothing is written under
// fixtures/.

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { copyDirectory, FIXTURES, listFixtures } from "./helpers.ts";
import { deno, runScript } from "./process_helpers.ts";
import {
  build,
  buildExamples,
  buildForms,
  check,
  LONG_NAMES,
  withTemporary,
} from "./emit_slow_helpers.ts";

// ------------------------------------------------------------------ type check

Deno.test("the emitted examples and users-live.ts pass deno check under strict settings", async () => {
  await withTemporary(async (dir) => {
    const generated = buildExamples(dir);
    assertEquals(
      [...generated].sort(),
      [
        "collections.ts",
        "log.ts",
        "main.ts",
        "pay.ts",
        "users-service.ts",
        "users.ts",
      ],
    );
    await check(dir, [...generated, "users-live.ts"]);
  });
});

Deno.test("the emitted forms and name-collision modules pass deno check", async () => {
  await withTemporary(async (dir) => {
    await check(dir, buildForms(dir));
  });
});

Deno.test("the emitted fixtures pass deno check with nominalBrands", async () => {
  await withTemporary(async (dir) => {
    for (const source of ["emit", "examples"]) {
      const root = `${dir}/${source}`;
      copyDirectory(new URL(`${source}/`, FIXTURES), root);
      Deno.writeTextFileSync(
        `${root}/effektive.json`,
        JSON.stringify({ nominalBrands: true }),
      );
      const entries = listFixtures(source, /\.eff$/)
        .map((file) => file.path.slice(source.length + 1));
      await check(root, build(root, entries));
    }
  });
});

Deno.test("contextual Some payloads retain tuple shape and literals through Effect callbacks", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.copyFileSync(
      new URL("emit/contextual-options.eff", FIXTURES),
      `${dir}/main.eff`,
    );
    build(dir, ["main.eff"]);
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer, Option, Stream } from "effect";
import { source, nested, record, array, tupleArray, emptyTuple, selected, effectful, Probe, Stop } from "./main.ts";
const unwrap = <A>(value: Option.Option<A>): A => {
  if (Option.isNone(value)) throw new Error("expected Some");
  return value.value;
};
let calls = 0;
const live = Layer.succeed(Probe)({ next: () => Effect.sync(() => { calls++; return 7; }) });
const first = await Effect.runPromise(Stream.runCollect(source));
const second = await Effect.runPromise(Stream.runCollect(source));
const nestedValue = unwrap(await Effect.runPromise(nested));
const present = unwrap(await Effect.runPromise(effectful(false).pipe(Effect.provide(live))));
const absent = await Effect.runPromise(effectful(true).pipe(Effect.provide(live)));
const failed = await Effect.runPromiseExit(effectful(false).pipe(Effect.provide(
  Layer.succeed(Probe)({ next: () => Effect.fail(new Stop({})) }),
)));
const error = Exit.isFailure(failed) ? Option.getOrUndefined(Cause.findErrorOption(failed.cause)) : undefined;
console.log(JSON.stringify({ first, second, nested: [unwrap(nestedValue[0]), nestedValue[1]],
  record: unwrap(await Effect.runPromise(record)), array: unwrap(await Effect.runPromise(array)),
  tupleArray: unwrap(await Effect.runPromise(tupleArray)), emptyTuple: unwrap(await Effect.runPromise(emptyTuple)),
  selectedSome: unwrap(selected(Option.some(9))), selectedNone: unwrap(selected(Option.none())),
  present, absent: Option.isNone(absent), calls, failed: error instanceof Stop,
}));
`,
    );
    assertEquals(result, {
      first: [{ kind: "End", value: 0 }],
      second: [{ kind: "End", value: 0 }],
      nested: [{ kind: "Value", value: 1 }, [2, "ok"]],
      record: { kind: "End", value: 3 },
      array: [1, 2, 3],
      tupleArray: [[{ kind: "Value", value: 4 }, false]],
      emptyTuple: [],
      selectedSome: [{ kind: "Value", value: 9 }, false],
      selectedNone: [{ kind: "End", value: 0 }, true],
      present: [{ kind: "Value", value: 7 }, true],
      absent: true,
      calls: 1,
      failed: true,
    });
  });
});

// ------------------------------------------------------------------ formatting (A6b)

Deno.test("deno fmt does not exclude the golden files, and it accepts them unchanged", async () => {
  const config = JSON.parse(
    Deno.readTextFileSync(new URL("../deno.json", import.meta.url)),
  );
  const excluded: unknown = config.fmt.exclude;
  assert(Array.isArray(excluded));
  assert(
    !excluded.some((entry) => String(entry).startsWith("fixtures/golden")),
    "deno.json excludes the golden files from deno fmt",
  );
  const root = fromFileUrl(new URL("../", import.meta.url));
  const run = await deno(root, ["fmt", "--check", "fixtures/golden"]);
  assertEquals(run.code, 0, `deno fmt --check failed:\n${run.stderr}`);
  const goldenCount = listFixtures("golden", /\.ts$/).length;
  assert(
    run.stderr.includes(`Checked ${goldenCount} files`),
    `deno fmt did not check all ${goldenCount} golden files:\n${run.stderr}`,
  );
});

Deno.test("the emitted forms are a fixed point of deno fmt", async () => {
  await withTemporary(async (dir) => {
    const generated = buildForms(dir);
    assertEquals(
      [...generated].sort(),
      [
        LONG_NAMES + ".ts",
        "array-bodies.ts",
        "brand-operators.ts",
        "conditional-chains.ts",
        "data-types.ts",
        "forms.ts",
        "inline-records.ts",
        "literal-results.ts",
        "names.ts",
        "nominal-records.ts",
        "optional-fields.ts",
        "recursive-data.ts",
      ],
    );
    const run = await deno(dir, ["fmt", "--check", ...generated]);
    assertEquals(run.code, 0, `deno fmt --check failed:\n${run.stderr}`);
    assert(
      run.stderr.includes("Checked 12 files"),
      `deno fmt did not check the twelve files:\n${run.stderr}`,
    );
  });
});

Deno.test("refined types, checked entries, and sensitive-field helpers are a fixed point of deno fmt", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/refined.eff`,
      `export type Pos = int where (n) => n > 0
export type Sym = int where (n) => n >= -5 && n <= 5
export type Outer = int where (n) => n <= 0 || n >= 10
export type Pair = string where (s) => len(s) === 2
export tagged type Tiny = { n: int } where (t) => t.n > 0
export tagged type Medium = { a: int, b: int } where (m) => m.a > 0 && m.b > 0
export tagged type Window = { name: string, low: int, high: int } where (w) =>
  len(w.name) > 0 && w.high - w.low >= 1
export tagged type Wide = {
  veryLongFieldNameOne: int,
  veryLongFieldNameTwo: int,
  alpha: int,
  beta: int,
} where (w) =>
  w.veryLongFieldNameOne - w.veryLongFieldNameTwo <= 1000000 &&
    w.alpha > 0 && w.beta > 0
export type Domain = Tiny | Medium | Window | Wide
export type LongRefinedTypeNameForTestingWrappingBehaviorInDeclarations = int where (n) => n > 0
export type LongStringTypeNameForTestingExactWidthBoundaryHere12 = string where (s) => len(s) > 0
`,
    );
    Deno.writeTextFileSync(
      `${dir}/checked.eff`,
      `type Text = string
type Count = int
type Pos = int where (n) => n > 0
type HasToString = { toString?: Text }
service Audit { note(n: Count): Count }
const consume = (value: Count): Count => value
const usePos = (value: Pos): Pos => value
const readToString = (value: HasToString): Option<Text> => value.toString
export const readPos = (x): Pos fails SchemaError ~> usePos(x)
export const read = (input): Count fails SchemaError ~> consume(input.amount)
export const pair = (first, second): Count fails SchemaError ~> {
  consume(first.amount)
  consume(second.amount)
}
export const effectfulBlock = (first, second): Count fails SchemaError with Audit.note ~> {
  const a = Audit.note(consume(first.amount))
  Audit.note(a + consume(second.amount))
}
export const mixed = (a: Count, input): Count fails SchemaError ~>
  a + consume(input.amount)
export const readSensitive = (input): Option<Text> fails SchemaError ~>
  readToString(input)
export const readDeep = (input): Count fails SchemaError ~>
  consume(input.nested.amount) + consume(input.nested.extra)
export const many = (
  firstParameterOne,
  secondParameterTwo,
  thirdParameterThree,
  fourthParameterFour,
): Count fails SchemaError ~>
  consume(firstParameterOne.amount) +
    consume(secondParameterTwo.amount) +
    consume(thirdParameterThree.amount) +
    consume(fourthParameterFour.amount)
`,
    );
    Deno.writeTextFileSync(
      `${dir}/sensitive.eff`,
      `type Text = string
type Count = int
export type Sensitive = { __proto__?: Text, toString?: Text }
export type Wrapper = { inner: Sensitive, label: Text }
export type OptBox = { item: Option<Sensitive> }
export type ArrBox = { items: Sensitive[] }
export type TupBox = { pair: [Count, Sensitive] }
export type TaggedUnion = { kind: "a", toString?: Text } | { kind: "b", inner: Sensitive }
export type PlainUnion = Sensitive | Count
export type Pin = { id: Text }
export type Twin = { id: Text }

export const $record = (): Text => "collision"
export const $optionalField = (): Text => "collision"
export const $fields = (): Text => "collision"
export const empty = (): Sensitive => ({})
export const updated = (value: Sensitive): Sensitive => ({ ...value, __proto__: "next" })
export const readOpt = (value: Sensitive): Option<Text> => value.toString
export const widen = (pin: Pin): Twin => Twin(pin)

const wrapperSchema: Schema<Wrapper> = schema()
const optSchema: Schema<OptBox> = schema()
const arrSchema: Schema<ArrBox> = schema()
const tupSchema: Schema<TupBox> = schema()
const taggedUnionSchema: Schema<TaggedUnion> = schema()
const plainUnionSchema: Schema<PlainUnion> = schema()

export const decodeWrapper = (input: unknown): Wrapper fails SchemaError ~>
  schemaDecode(wrapperSchema, input)
export const decodeOpt = (input: unknown): OptBox fails SchemaError ~>
  schemaDecode(optSchema, input)
export const decodeArr = (input: unknown): ArrBox fails SchemaError ~>
  schemaDecode(arrSchema, input)
export const decodeTup = (input: unknown): TupBox fails SchemaError ~>
  schemaDecode(tupSchema, input)
export const decodeTagged = (input: unknown): TaggedUnion fails SchemaError ~>
  schemaDecode(taggedUnionSchema, input)
export const decodePlain = (input: unknown): PlainUnion fails SchemaError ~>
  schemaDecode(plainUnionSchema, input)
`,
    );
    const generated = build(dir, [
      "refined.eff",
      "checked.eff",
      "sensitive.eff",
    ]);
    assertEquals(
      [...generated].sort(),
      ["checked.ts", "refined.ts", "sensitive.ts"],
    );
    await check(dir, generated);
    const run = await deno(dir, ["fmt", "--check", ...generated]);
    assertEquals(run.code, 0, `deno fmt --check failed:\n${run.stderr}`);
    assert(
      run.stderr.includes("Checked 3 files"),
      `deno fmt did not check the three files:\n${run.stderr}`,
    );
  });
});
