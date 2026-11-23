// Fast regression tests for Wave 0 emitter fixes (B6, B7, B8, B21).

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/frontend.ts";
import { emitProject } from "../src/core/typescript.ts";
import { assertValidProject } from "./helpers.ts";

function emitValidated(source: string): string {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": source }),
    "",
    ["m.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  const lowered = assertValidProject(checked.value);
  const emitted = emitProject(lowered, {
    config: checked.value.analysis.project.config,
  });
  const module = emitted.get("m");
  assert(module !== undefined && module.ok, JSON.stringify(module));
  return module.value.text;
}

function emitValidatedProject(
  files: Readonly<Record<string, string>>,
  entry: string,
  moduleName: string,
): string {
  const checked = checkProject(memoryHost(files), "", [entry]);
  assert(checked.ok, JSON.stringify(checked));
  const lowered = assertValidProject(checked.value);
  const emitted = emitProject(lowered, {
    config: checked.value.analysis.project.config,
  });
  const module = emitted.get(moduleName);
  assert(module !== undefined && module.ok, JSON.stringify(module));
  return module.value.text;
}

// ------------------------------------------------------------------ B6

const LIFT_HEAD = `type Int = int
type Text = string
service Clock { tick(n: Int): Int }
type PureFn = pure () => Int
type EffFn = () => Int with Clock.tick
const pureFn = (): Int => 1
const effFn = (): Int with Clock.tick => Clock.tick(0)
const makePure = (): PureFn => pureFn
const getPureEff = (): PureFn with Clock.tick => { Clock.tick(1); pureFn }
const nextFn = (_: EffFn): PureFn => pureFn
const nextFnEff = (_: EffFn): PureFn with Clock.tick => { Clock.tick(2); pureFn }
const getNextFn = (): (pure (f: EffFn) => PureFn) with Clock.tick => {
  Clock.tick(3)
  (_) => pureFn
}
`;

Deno.test("B6.1: setRef lifts pure functions, closures, calls, and effectful producers", () => {
  const output = emitValidated(
    `${LIFT_HEAD}
export const refName = (): void => {
  const r = makeRef(effFn)
  setRef(r, pureFn)
}
export const refClosure = (): void => {
  const r = makeRef(effFn)
  setRef(r, () => 2)
}
export const refCall = (): void => {
  const r = makeRef(effFn)
  setRef(r, makePure())
}
export const refEff = (): void with Clock.tick => {
  const r = makeRef(effFn)
  setRef(r, getPureEff())
}
`,
  );
  assertStringIncludes(
    output,
    "SynchronizedRef.set(r, () => Effect.succeed(pureFn()))",
  );
  assertStringIncludes(
    output,
    "SynchronizedRef.set(r, () => Effect.succeed(2))",
  );
  assertStringIncludes(
    output,
    "(($t0) => () => Effect.succeed($t0()))(makePure())",
  );
  assertStringIncludes(
    output,
    "(($t1) => () =>\n        Effect.succeed($t1()))(yield* getPureEff())",
  );
});

Deno.test("B6.2: updateRef lifts pure function results from closures and function values", () => {
  const output = emitValidated(
    `${LIFT_HEAD}
export const updClosure = (): void => {
  const r = makeRef(effFn)
  updateRef(r, (_) => pureFn)
}
export const updBlock = (): void => {
  const r = makeRef(effFn)
  updateRef(r, (_) => { const n: Int = 2; () => n })
}
export const updEffClosure = (): void with Clock.tick => {
  const r = makeRef(effFn)
  updateRef(r, (_) => { Clock.tick(4); pureFn })
}
export const updNamed = (): void => {
  const r = makeRef(effFn)
  updateRef(r, nextFn)
}
export const updNamedEff = (): void with Clock.tick => {
  const r = makeRef(effFn)
  updateRef(r, nextFnEff)
}
export const updProducer = (): void with Clock.tick => {
  const r = makeRef(effFn)
  updateRef(r, getNextFn())
}
`,
  );
  assertStringIncludes(
    output,
    "(_: () => Effect.Effect<Int, never, Clock>) => () =>\n        Effect.succeed(pureFn())",
  );
  assertStringIncludes(
    output,
    "return () => Effect.succeed(n);",
  );
  assertStringIncludes(
    output,
    "return () => Effect.succeed(pureFn());",
  );
  assertStringIncludes(
    output,
    "const $t1 = nextFn($t0);\n      return () => Effect.succeed($t1());",
  );
  assertStringIncludes(
    output,
    "return Effect.map(nextFnEff($t0), ($t1) => () => Effect.succeed($t1()));",
  );
  assertStringIncludes(
    output,
    "const $t3 = $t1($t2);\n          return () => Effect.succeed($t3());",
  );
});

Deno.test("B6.3: fold lifts a pure initial value to an effect function accumulator", () => {
  const output = emitValidated(
    `${LIFT_HEAD}
export const pureFold = (): EffFn => fold([effFn], pureFn, (acc, _) => effFn)
export const effFold = (): EffFn with Clock.tick =>
  fold([effFn], pureFn, (acc, _) => { Clock.tick(1); effFn })
`,
  );
  assertStringIncludes(
    output,
    "[effFn].reduce<EffFn>((acc, _) => effFn, () => Effect.succeed(pureFn()))",
  );
  assertStringIncludes(
    output,
    "Effect.reduce([effFn], () => () => Effect.succeed(pureFn()),",
  );
});

Deno.test("B6.4: fold lifts a pure callback return value to an effect function accumulator", () => {
  const annotated = emitValidated(
    `${LIFT_HEAD}
export const foldAnn = (): EffFn =>
  fold([effFn], effFn, (acc, _): EffFn => pureFn)
export const foldEffAnn = (): EffFn with Clock.tick =>
  fold([effFn], effFn, (acc, _): EffFn => { Clock.tick(1); pureFn })
`,
  );
  assertStringIncludes(
    annotated,
    "[effFn].reduce<EffFn>((acc, _) => () => Effect.succeed(pureFn()), effFn)",
  );
  assertStringIncludes(
    annotated,
    "return () => Effect.succeed(pureFn());",
  );

  const unannotated = emitValidated(
    `${LIFT_HEAD}
const stepFn = (_acc: EffFn, _x: EffFn): pure () => Int => pureFn
export const foldUnann = (): EffFn =>
  fold([effFn], effFn, (acc, _) => pureFn)
export const foldEffUnann = (): EffFn with Clock.tick =>
  fold([effFn], effFn, (acc, _) => { Clock.tick(1); pureFn })
export const foldNamed = (): EffFn =>
  fold([effFn], effFn, stepFn)
`,
  );
  assertStringIncludes(
    unannotated,
    "[effFn].reduce<EffFn>((acc, _) => () => Effect.succeed(pureFn()), effFn)",
  );
  assertStringIncludes(
    unannotated,
    "return () => Effect.succeed(pureFn());",
  );
  assertStringIncludes(
    unannotated,
    "const $t2 = stepFn($t0, $t1);\n      return () => Effect.succeed($t2());",
  );
});

Deno.test("B6.5: unfold lifts a pure next-state function in the step tuple", () => {
  const output = emitValidated(
    `${LIFT_HEAD}
type ParamPure = pure (n: Int) => Int
type ParamEff = (n: Int) => Int with Clock.tick
const paramPure = (n: Int): Int => n + 1
const paramEff = (n: Int): Int with Clock.tick => Clock.tick(n)

export const stream0 = (): Stream<Int> => unfold(effFn, (s) => {
  const p: [Int, PureFn] = [1, pureFn]
  Some(p)
})
export const streamParam = (): Stream<Int, never, Clock.tick> => unfold(paramEff, (s) => {
  const x = s(1)
  const p: [Int, ParamPure] = [x, paramPure]
  Some(p)
})
export const streamUnlifted = (): Stream<Int> => unfold(0, (n) => {
  const p: [Int, Int] = [n, n + 1]
  Some(p)
})
`,
  );
  assertStringIncludes(
    output,
    "Option.map(\n              $t1,\n              ($t2) => [$t2[0], () => Effect.succeed($t2[1]())] as const,",
  );
  assertStringIncludes(
    output,
    "[$t2[0], ($t3: Int) => Effect.succeed($t2[1]($t3))] as const,",
  );
  assertStringIncludes(output, "Option.getOrUndefined,\n      ),");
});

// ------------------------------------------------------------------ B7

Deno.test("B7: fold hoists non-trivial operands in source order and keeps trivial folds inline", () => {
  const output = emitValidated(
    `type Int = int
type Text = string
service Log { log(msg: Text): void }
const getXs = (): Int[] with Log.log => { Log.log("xs"); [1, 2] }
const getInit = (): Int with Log.log => { Log.log("init"); 0 }
const getStep = (): (pure (acc: Int, x: Int) => Int) with Log.log => {
  Log.log("step")
  (acc, x) => acc + x
}
const makeStep = (): pure (acc: Int, x: Int) => Int => (acc, x) => acc + x

export const effOrder = (xs: Int[]): Int with Log.log =>
  fold(xs, getInit(), getStep())
export const effAllThree = (): Int with Log.log =>
  fold(getXs(), getInit(), getStep())
export const pureOrder = (xs: Int[]): Int =>
  fold(xs, div(10, 2), makeStep())
export const trivialInline = (xs: Int[]): Int =>
  fold(xs, 0, (acc, x) => acc + x)
`,
  );
  assertStringIncludes(
    output,
    "const $t0: Int = yield* getInit();\n      const $t1: (a: Int, b: Int) => Int = yield* getStep();\n      return xs.reduce<Int>($t1, $t0);",
  );
  assertStringIncludes(
    output,
    "const $t0: ReadonlyArray<Int> = yield* getXs();\n      const $t1: Int = yield* getInit();\n      const $t2: (a: Int, b: Int) => Int = yield* getStep();\n      return $t0.reduce<Int>($t2, $t1);",
  );
  assertStringIncludes(
    output,
    "(() => {\n    const $t0: Int = $div(10, 2);\n    const $t1: (a: Int, b: Int) => Int = makeStep();\n    return xs.reduce<Int>($t1, $t0);\n  })()",
  );
  assertStringIncludes(
    output,
    "export const trivialInline = (xs: ReadonlyArray<Int>): Int =>\n  xs.reduce<Int>((acc, x) => $int(acc + x), 0);",
  );
});

// ------------------------------------------------------------------ B8

Deno.test("B8: checked entry adapts prototype-sensitive parameters and leaves plain entries untouched", () => {
  const sensitive = emitValidated(
    `type Text = string
type HasToString = { toString?: Text }
const readOpt = (r: HasToString): Option<Text> => r.toString
export const readEntry = (input): Option<Text> fails SchemaError => readOpt(input)
`,
  );
  assertStringIncludes(sensitive, "function $fields(value: unknown): unknown");
  assertStringIncludes(
    sensitive,
    `Schema.decodeUnknownEffect(Schema.toType(HasToString), {
      onExcessProperty: "error",
    })($fields(input))`,
  );

  const plain = emitValidated(
    `type Int = int
const consume = (n: Int): Int => n
export const plainEntry = (input): Int fails SchemaError => consume(input.amount)
`,
  );
  assert(!plain.includes("$fields"), "plain entry should not emit $fields");
  assert(!plain.includes("$record"), "plain entry should not emit $record");
});

// ------------------------------------------------------------------ B21

Deno.test("B21: Duration / int uses $div and $int normalizes -0", () => {
  const output = emitValidated(
    `type Int = int
type Num = number
export const split = (d: Duration, n: Int): Duration => d / n
export const ratio = (a: Duration, b: Duration): Num => a / b
export const mul = (a: Int, b: Int): Int => a * b
`,
  );
  assertStringIncludes(
    output,
    'const $int = (value: number): number => {\n  if (!Number.isSafeInteger(value)) throw new RangeError("int overflow");\n  return value + 0;\n};',
  );
  assertStringIncludes(
    output,
    'const $div = (left: number, right: number): number => {\n  if (right === 0) throw new RangeError("division by zero");\n  return Number(BigInt(left) / BigInt(right));\n};',
  );
  assertStringIncludes(
    output,
    "export const split = (d: number, n: Int): number => $div(d, n);",
  );
  assertStringIncludes(
    output,
    "export const ratio = (a: number, b: number): Num => a / b;",
  );
  assert(
    !output.includes("Math.trunc"),
    "Duration / int should not emit Math.trunc",
  );
});

// ------------------------------------------------------------------ PRU4

Deno.test("PRU4.1: shorthand record and update fields lift pure local functions", () => {
  const output = emitValidated(
    `type Int = int
service Clock { tick(n: Int): Int }
type Handler = { run: () => Int with Clock.tick }
type ParamHandler = { run: (n: Int) => Int with Clock.tick }

export const fromShorthand = (run: pure () => Int): Handler => ({ run })
export const fromExplicit = (run: pure () => Int): Handler => ({ run: run })
export const fromLocal = (): Handler => {
  const run = (): Int => 1
  ({ run })
}
export const fromUpdate = (h: Handler, run: pure () => Int): Handler => ({ ...h, run })
export const fromParam = (run: pure (n: Int) => Int): ParamHandler => ({ run })
export const alreadyEffect = (run: () => Int with Clock.tick): Handler => ({ run })
`,
  );
  assertStringIncludes(
    output,
    "export const fromShorthand = (run: () => Int): Handler => ({\n  run: () => Effect.succeed(run()),\n});",
  );
  assertStringIncludes(
    output,
    "export const fromExplicit = (run: () => Int): Handler => ({\n  run: () => Effect.succeed(run()),\n});",
  );
  assertStringIncludes(
    output,
    "return { run: () => Effect.succeed(run()) };",
  );
  assertStringIncludes(
    output,
    "export const fromUpdate = (h: Handler, run: () => Int): Handler => ({\n  ...h,\n  run: () => Effect.succeed(run()),\n});",
  );
  assertStringIncludes(
    output,
    "export const fromParam = (run: (a: Int) => Int): ParamHandler => ({\n  run: ($t0: Int) => Effect.succeed(run($t0)),\n});",
  );
  assertStringIncludes(
    output,
    "export const alreadyEffect = (\n  run: () => Effect.Effect<Int, never, Clock>,\n): Handler => ({ run });",
  );
});

Deno.test("PRU4.2: host providers returning tagged data paired with Instant or Duration emit $hostCheck", () => {
  const output = emitValidatedProject(
    {
      "effektive.json": JSON.stringify({
        host: { feed: { interface: "./host.effi", module: "./host.ts" } },
      }),
      "host.effi": `export type Text = string
export type Ev = { label: Text }
export type Other = { label: Text }
export type EventUnion = Ev | Other
export service Feed {
  atInstant(): { ev: Ev, at: Instant }
  withDuration(): { ev: Ev, d: Duration }
}
export provider FeedLive provides Feed
`,
      "main.eff": `import { Ev, Feed, FeedLive } from "host:feed"
export const getAt = (): { ev: Ev, at: Instant } =>
  provide(FeedLive, () => Feed.atInstant())
export const getDur = (): { ev: Ev, d: Duration } =>
  provide(FeedLive, () => Feed.withDuration())
`,
    },
    "main.eff",
    "main",
  );
  assertStringIncludes(output, "const $hostCheck = ");
  assertStringIncludes(
    output,
    'const FeedLive$atInstant = $hostCheck(\n  Schema.Struct({ ev: Ev, at: $Int }),\n  "Feed.atInstant",\n);',
  );
  assertStringIncludes(
    output,
    'const FeedLive$withDuration = $hostCheck(\n  Schema.Struct({ ev: Ev, d: $Int }),\n  "Feed.withDuration",\n);',
  );
});

Deno.test("PRU4.3: coalesce optimization skips void | null, unknown | null, and opaque nullable unions", () => {
  const output = emitValidatedProject(
    {
      "effektive.json": JSON.stringify({
        host: { h: { interface: "./host.effi", module: "./host.ts" } },
      }),
      "host.effi": `export opaque type Handle
`,
      "main.eff": `import { Handle } from "host:h"
type Int = int
type Nil = null
type Unit = void
type AnyVal = unknown
type VoidOrNull = void | Nil
type UnknownOrNull = unknown | Nil
type UnitOrNull = Unit | Nil
type HandleOrNull = Handle | Nil
type IntOrNull = Int | Nil
type IntOrVoid = Int | void
type IntOrUnknown = Int | unknown
type IntOrUnit = Int | Unit

export const matchVoid = (x: VoidOrNull): IntOrVoid =>
  match x { null => 1, v => v }
export const matchUnknown = (x: UnknownOrNull): IntOrUnknown =>
  match x { null => 1, v => v }
export const matchUnitNominal = (x: UnitOrNull): IntOrUnit =>
  match x { null => 1, v => v }
export const matchAnyNominal = (x: AnyVal | Nil): Int | AnyVal =>
  match x { null => 1, v => v }
export const matchOpaque = (x: HandleOrNull, fallback: Handle): Handle =>
  match x { null => fallback, v => v }
export const matchInt = (x: IntOrNull): Int =>
  match x { null => 1, v => v }
`,
    },
    "main.eff",
    "main",
  );
  // Only `matchInt` may use `??`; the five undefined-admitting matches must test `=== null`.
  assertEquals(output.split("??").length - 1, 1, output);
  assertStringIncludes(
    output,
    "export const matchInt = (x: IntOrNull): Int => x ?? 1;",
  );
  assertEquals(output.split("$t0 === null").length - 1, 5, output);
});

Deno.test("PRU4.4: fieldAdapter deduplicates emitted $fields helpers across decode, encode, and make", () => {
  const output = emitValidated(
    `type Text = string
type HasToString = { toString?: Text }
const text: Schema<Text> = schema()
const namedSchema: Schema<HasToString> = schemaStruct({ toString: schemaOptionalKey(text) })
const inlineSchema: Schema<{ toString?: Text }> = schemaStruct({ toString: schemaOptionalKey(text) })

export const decNamed = (input: unknown): HasToString fails SchemaError =>
  schemaDecode(namedSchema, input)
export const encNamed = (input: HasToString): HasToString fails SchemaError =>
  schemaEncode(namedSchema, input)
export const makeNamed = (): HasToString fails SchemaIssue =>
  schemaMake(namedSchema, {})
export const decInline = (input: unknown): { toString?: Text } fails SchemaError =>
  schemaDecode(inlineSchema, input)
export const encInline = (input: { toString?: Text }): { toString?: Text } fails SchemaError =>
  schemaEncode(inlineSchema, input)
export const makeInline = (): { toString?: Text } fails SchemaIssue =>
  schemaMake(inlineSchema, {})
`,
  );
  // Exactly two adapters total: `$fields` for named `HasToString` and `$fields$1` for its record body `{ toString?: Text }`.
  // Without deduplication across decoded/encoded/make, this emitted 6 helpers with identical bodies.
  const adapterHeaders = output.match(/function \$fields(?:\$\d+)?\(/g) ?? [];
  assertEquals(adapterHeaders, [
    "function $fields(",
    "function $fields$1(",
  ], output);
  assertStringIncludes(
    output,
    "Schema.decodeUnknownEffect(namedSchema)($fields(input))",
  );
  assertStringIncludes(
    output,
    "Schema.encodeEffect(namedSchema)($record<HasToString>(input, $fields))",
  );
  assertStringIncludes(
    output,
    "Schema.decodeUnknownEffect(inlineSchema)($fields$1(input))",
  );
  assertStringIncludes(
    output,
    "Schema.encodeEffect(inlineSchema)($record<{ readonly toString?: Text }>(\n    input,\n    $fields$1,\n  ));",
  );
});
