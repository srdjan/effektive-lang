// Tests for the Effect-TS emitter. The tests run through the public
// entries `emitModule` and `emitProject` and compare the emitted text.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import { emitModule, emitProject } from "../src/core/typescript.ts";
import { relativeSpecifier } from "../src/core/paths.ts";
import {
  COMPANION_FILES,
  emitExamples,
  emitFiles,
  FIXTURES,
  projectFiles,
} from "./helpers.ts";

function oneModule(text: string): string {
  const files = { "effektive.json": "{}", "m.eff": text };
  const emitted = emitFiles(files, ["m.eff"]).get("m");
  assert(emitted !== undefined, "module m was not emitted");
  return emitted.text;
}

function indexOfOrFail(text: string, needle: string): number {
  const at = text.indexOf(needle);
  assert(at >= 0, `the text does not contain ${needle}`);
  return at;
}

Deno.test("a literal fits a type with identity and emits with no call", () => {
  const output = oneModule(`
type Cents = int
const c: Cents = 50
export const d = (n: Cents): Cents => n * 2
`);
  assertStringIncludes(output, "const c: Cents = 50;");
  assertStringIncludes(output, "$int(n * 2)");
  assert(!output.includes("Cents.make"));
});

Deno.test("using emits acquireUseRelease with suspended callbacks", () => {
  const output = oneModule(`
service Files { open(): { read: () => Text, close: () => void } }
export const load = (): Text with Files.open =>
  using (file = Files.open()) { file.read() } finally { file.close() }
type Text = string
`);
  assertStringIncludes(output, "Effect.acquireUseRelease(");
  assertStringIncludes(output, "Effect.suspend(() =>");
  assertStringIncludes(output, "file.read()");
  assertStringIncludes(output, "file.close()");
});

Deno.test("effectful map, filter and fold emit forEach, curried filter and reduce", () => {
  const output = oneModule(`
error Stop = { at: int }
service Probe {
  step(n: Int): Int fails Stop
  keep(n: Int): Flag
}
export const m = (xs: Int[]): Int[] fails Stop with Probe.step => map(xs, (n) => Probe.step(n))
export const f = (xs: Int[]): Int[] with Probe.keep => filter(xs, (n) => Probe.keep(n))
export const g = (xs: Int[]): Int fails Stop with Probe.step => fold(xs, 0, (a, n) => a + Probe.step(n))
export const h = (xs: Int[]): Int[] => map(xs, (n) => n + 1)
type Int = int
type Flag = boolean
`);
  assertStringIncludes(output, "Effect.forEach(xs, (n: Int) =>");
  assertStringIncludes(output, "Effect.filter<Int, never, Probe>((n: Int) =>");
  assertStringIncludes(output, ")(xs)");
  assertStringIncludes(
    output,
    "Effect.reduce(xs, () => 0, (a: Int, n: Int) =>",
  );
  assertStringIncludes(output, "xs.map((n) => $int(n + 1))");
});

Deno.test("bounded traverse passes the concurrency literal to Effect.forEach", () => {
  const output = oneModule(
    `const f = (): Int[] => traverse([1, 2], (n) => n + 1, { concurrency: 2 })\ntype Int = int`,
  );
  assertStringIncludes(output, "Effect.forEach([1, 2]");
  assertStringIncludes(output, "concurrency: 2");
});

Deno.test("unbounded traverse passes its literal to Effect.forEach", () => {
  const output = oneModule(
    'const f = (): Int[] => traverse([1, 2], (n) => n + 1, { concurrency: "unbounded" })\ntype Int = int',
  );
  assertStringIncludes(output, "Effect.forEach([1, 2]");
  assertStringIncludes(output, 'concurrency: "unbounded"');
});

Deno.test("all emits heterogeneous Effect collections", () => {
  const output = oneModule(`
type Int = int
type Text = string
type Jobs = [Effect<Int>, Effect<Text>]
const jobs: Jobs = [defer(() => 1), defer(() => "ok")]
export const tuple = (): [Int, Text] => all(jobs, { concurrency: "unbounded" })
export const record = (): { number: Int, text: Text } =>
  all({ number: defer(() => 1), text: defer(() => "ok") }, { concurrency: 2 })
`);
  assertStringIncludes(
    output,
    'Effect.all(jobs, { concurrency: "unbounded" })',
  );
  assertStringIncludes(output, "Effect.all({");
  assertStringIncludes(output, "number: Effect.suspend(");
  assertStringIncludes(output, "concurrency: 2");
});

Deno.test("scoped emission provides a local scope", () => {
  const output = oneModule(`
type Int = int
export const main = (): Int => scoped(defer(() => {
  forkScoped(defer(() => 1))
  2
}))
`);
  assertStringIncludes(output, "Effect.scoped(");
  assertStringIncludes(output, "Effect.forkScoped(");
});

Deno.test("stream operations emit the Effect 4 Stream and Sink APIs", () => {
  const output = oneModule(`
service Source { next(state: Int): Option<[Int, Int]> }
service Consumer { accept(value: Int): void }
const source = unfold(0, (state) => Source.next(state))
const mapped = mapEffect(source, (value) => value + 1, { concurrency: 2 })
const sink = sinkForEach((value: Int) => Consumer.accept(value))
export const main = (): void with Source.next | Consumer.accept => runStream(mapped, sink)
type Int = int
`);
  assertStringIncludes(output, "Stream.unfold(");
  assertStringIncludes(output, "Option.getOrUndefined");
  assertStringIncludes(output, "Stream.mapEffect(");
  assertStringIncludes(output, "Sink.forEach(");
  assertStringIncludes(output, "Stream.run(mapped, sink)");
});

Deno.test("mapEffect with a pure callback emits pure Stream.map with a changed element type", () => {
  const output = oneModule(`
type Int = int
type Bool = boolean
service Source { next(state: Int): Option<[Int, Int]> }
const source = unfold(0, (state) => Source.next(state))
export const mapped: Stream<Bool, never, Source.next> =
  mapEffect(source, (n) => n < 3)
`);
  assertStringIncludes(output, "Stream.map(");
  assertStringIncludes(output, ") => n < 3");
  assertStringIncludes(output, "Stream.Stream<Bool, never, Source>");
});

Deno.test("mapEffect with a pure callback and a concurrency option stays Stream.mapEffect", () => {
  const output = oneModule(`
type Int = int
type Bool = boolean
service Source { next(state: Int): Option<[Int, Int]> }
const source = unfold(0, (state) => Source.next(state))
export const mapped: Stream<Bool, never, Source.next> =
  mapEffect(source, (n) => n < 3, { concurrency: 2 })
`);
  assertStringIncludes(output, "Stream.mapEffect(");
});

Deno.test("buffered streams emit bounded suspending buffers", () => {
  const output = oneModule(`
service Source { next(state: Int): Option<[Int, Int]> }
service Consumer { accept(value: Int): void }
const first = unfold(0, (state) => Source.next(state))
const buffered = bufferStream(first, { capacity: 2 })
const sink = sinkForEach((value: Int) => Consumer.accept(value))
export const main = (): void with Source.next | Consumer.accept => runStream(buffered, sink)
type Int = int
`);
  assertStringIncludes(output, "Stream.buffer(");
  assertStringIncludes(output, '{ capacity: 2, strategy: "suspend" }');
});

Deno.test("concurrent stream mapping emits pinned concurrency options", () => {
  const output = oneModule(`
type Int = int
service Source { next(n: Int): Option<[Int, Int]> }
service Worker { work(n: Int): Int }
const source = unfold(0, (n) => Source.next(n))
const mapped = mapEffect(source, (n) => Worker.work(n), { concurrency: 2 })
`);
  assertStringIncludes(output, "Stream.mapEffect(");
  assertStringIncludes(output, "{ concurrency: 2 }");
});

Deno.test("a source race emits Effect.race and executes only when run", () => {
  const output = oneModule(`
type Int = int
export const choose = (): Int =>
  run(race(defer(() => 1), defer(() => 2)))
`);
  assertStringIncludes(output, "Effect.race(");
  assertStringIncludes(output, "Effect.suspend(");
});

Deno.test("reference operations emit Effect 4 SynchronizedRef methods", () => {
  const output = oneModule(`
type Int = int
export const count = (): Int => {
  const ref = makeRef(0)
  updateRef(ref, (n) => n + 1)
  setRef(ref, 3)
  getRef(ref)
}
`);
  assertStringIncludes(output, "SynchronizedRef.make(0)");
  assertStringIncludes(
    output,
    "SynchronizedRef.update(ref, (n: number) => $int(n + 1))",
  );
  assertStringIncludes(output, "SynchronizedRef.set(ref, 3)");
  assertStringIncludes(output, "SynchronizedRef.get(ref)");
});

Deno.test("an effectful updateRef emits SynchronizedRef.updateEffect and the Ref type", () => {
  const output = oneModule(`
type Int = int
error Stop = { at: int }
service S { step(n: Int): Int fails Stop }
export const bump = (ref: Ref<Int>): void fails Stop with S.step =>
  updateRef(ref, (n) => S.step(n))
`);
  assertStringIncludes(output, "SynchronizedRef.updateEffect(ref, ");
  assertStringIncludes(output, "SynchronizedRef.SynchronizedRef<Int>");
});

Deno.test("source Layers emit service acquisition and merge", () => {
  const output = oneModule(`
service First { one(): Int }
service Second { two(): Int }
const first = layer(First, () => ({ one: () => 1 }))
const second = layer(Second, () => ({ two: () => 2 }))
const both: Layer<First | Second> = mergeLayers(first, second)
export const main = (): Int => provide(both, () => First.one() + Second.two())
type Int = int
`);
  assertStringIncludes(output, "Layer.effect(");
  assertStringIncludes(output, "Layer.merge(first, second)");
  assertStringIncludes(output, "Effect.provide(");
});

Deno.test("defer stores an Effect and run executes it in an effect function", () => {
  const output = oneModule(`
error Stop = {}
service Counter { next(): Int fails Stop }
export const make = (): Effect<Int, Stop, Counter.next> =>
  defer(() => Counter.next())
export const twice = (stored: Effect<Int, Stop, Counter.next>): Int fails Stop with Counter.next => {
  const first = run(stored)
  const second = run(stored)
  first + second
}
type Int = int
`);
  assertStringIncludes(output, "Effect.suspend(");
  assertStringIncludes(output, "yield* stored");
  assertStringIncludes(output, "Effect.Effect<Int, Stop, Counter>");
});

Deno.test("retry schedules emit the Effect 4 schedule step", () => {
  const output = oneModule(`
export error Stop = {}
export service Jobs { next(): Int fails Stop }
export const policy: RetrySchedule<Stop> = retrySchedule((error: Stop, attempt: Int): Option<Duration> =>
  if (attempt < 2) { Some(0ms) } else { None })
export const run = (): Int fails Stop with Jobs.next => retry(() => Jobs.next(), { schedule: policy })
type Int = int
`);
  assertStringIncludes(output, "Schedule.fromStepWithMetadata<");
  assertStringIncludes(output, "Cause.done(");
  assertStringIncludes(output, "Duration.millis(");
  assertStringIncludes(output, "Effect.retry(");
});

// ------------------------------------------------------------------ golden

Deno.test("each example emits exactly its golden file", () => {
  const emitted = emitExamples();
  assertEquals([...emitted.keys()].sort(), [
    "collections",
    "host/providers",
    "log",
    "main",
    "pay",
    "users",
    "users-service",
  ]);
  for (const module of emitted.values()) {
    const golden = Deno.readTextFileSync(
      new URL(`golden/${module.path}`, FIXTURES),
    );
    assertEquals(module.text, golden, `golden file ${module.path} differs`);
  }
  // The companion module of `host/providers.effi` is `host/providers.effi.ts`.
  assertEquals([...emitted.values()].map((module) => module.path).sort(), [
    "collections.ts",
    "host/providers.effi.ts",
    "log.ts",
    "main.ts",
    "pay.ts",
    "users-service.ts",
    "users.ts",
  ]);
});

Deno.test("an interface emits a companion module with every declaration exported", () => {
  const emitted = emitFiles(COMPANION_FILES, ["main.eff"]).get("host");
  assert(emitted !== undefined, "no companion module for host.effi");
  assertEquals(emitted.path, "host.effi.ts");
  const text = emitted.text;
  assert(
    text.startsWith(
      "// Generated from host.effi by the Effektive compiler. Do not edit.\n",
    ),
    text,
  );
  // The opaque type is a type import from the host module, and has no code here.
  assertStringIncludes(text, 'import { type Conn } from "./host.ts";');
  assertStringIncludes(text, 'import { Id, Item } from "./domain.ts";');
  assert(!/^(?:export )?(?:const|type|class) Conn\b/m.test(text), text);
  // An alias of the opaque type is a type alias, because the import has no value.
  assertStringIncludes(text, "export type Link = Conn;");
  // The provider has no code.
  assert(!text.includes("StoreLive"), text);
  // Every declaration is exported, also `Label`, `Boom`, and `Token`. The
  // record `Token` has no tag, because no union of the interface lists it.
  for (
    const form of [
      "export const Handle =",
      "export type Handle =",
      "export const Label =",
      "export class Boom ",
      "export const Token =",
      "export type Token =",
      "export class Store ",
    ]
  ) {
    assertStringIncludes(text, form);
  }
  assert(!/^(?:const|type|class) (?!\$)/m.test(text), text);
  // The tag of an error keeps the module name of the interface.
  assertStringIncludes(text, '"host#Boom"');
  assert(!text.includes("TaggedStruct"), text);
});

Deno.test("traverse emits exactly its golden file", () => {
  const emitted = emitFiles(
    projectFiles("emit/traverse"),
    ["traverse.eff"],
  ).get("traverse");
  assert(emitted !== undefined);
  assertEquals(
    emitted.text,
    Deno.readTextFileSync(new URL("golden/traverse.ts", FIXTURES)),
  );
});

Deno.test("emitting twice gives identical text", () => {
  const first = emitExamples();
  const second = emitExamples();
  assert(first.size > 0, "emitExamples returned no modules");
  for (const [name, module] of first) {
    assertEquals(second.get(name)?.text, module.text);
  }
  const forms = projectFiles("emit/forms");
  const firstForms = emitFiles(forms, ["forms.eff"]).get("forms");
  const secondForms = emitFiles(forms, ["forms.eff"]).get("forms");
  assert(firstForms !== undefined, "forms module was not emitted");
  assert(
    secondForms !== undefined,
    "forms module was not emitted on second run",
  );
  assertEquals(firstForms.text, secondForms.text);
});

Deno.test("a nominal record emits field reads and updates that keep the data type", () => {
  const emitted = emitFiles(projectFiles("emit/forms"), [
    "nominal-records.eff",
  ]).get("nominal-records");
  assert(emitted !== undefined, "module nominal-records was not emitted");
  const text = emitted.text;
  assertStringIncludes(text, '"nominal-records#User"');
  assertStringIncludes(text, "Schema.TaggedStruct(");
  assertStringIncludes(text, "export type User = typeof User.Type;");
  assertStringIncludes(text, "(user: User): Text => user.name;");
  // An optional field read through the data type becomes an Option.
  assertStringIncludes(text, "Option.fromUndefinedOr(user.nickname)");
  // The update is a plain spread; it keeps the data type in the TypeScript type.
  assertStringIncludes(text, "({ ...user, active: true })");
  assertStringIncludes(text, 'User.make({ id: "u1", name:');
});

Deno.test("a tagged record keeps the field order of its declaration", () => {
  const emitted = emitFiles({
    "effektive.json": "{}",
    "m.eff":
      "type A = { zeta: string, alpha: int }\ntype B = { zeta: string, alpha: int }\nexport type Both = A | B\n",
  }, ["m.eff"]).get("m");
  assert(emitted !== undefined);
  for (const name of ["A", "B"]) {
    assertStringIncludes(
      emitted.text,
      `Schema.TaggedStruct(\n  "m#${name}",\n  { zeta: Schema.String, alpha: $Int },\n)`,
    );
  }
});

Deno.test("a data type emits a TaggedStruct, a make call, and a copy without the tag for a widened argument", () => {
  const emitted = emitFiles(projectFiles("emit/forms"), ["data-types.eff"]).get(
    "data-types",
  );
  assert(emitted !== undefined, "module data-types was not emitted");
  const text = emitted.text;
  assertStringIncludes(
    text,
    'export const User = Schema.TaggedStruct(\n  "data-types#User"',
  );
  assertStringIncludes(text, "nick: Schema.optionalKey(Text)");
  assertStringIncludes(text, "export type User = typeof User.Type;");
  // An empty body gives a variant with no fields.
  assertStringIncludes(text, 'Schema.TaggedStruct("data-types#Marker", {})');
  assertStringIncludes(text, 'User.make({ id: "u1", name:');
  assertStringIncludes(text, "Marker.make({})");
  assertStringIncludes(text, "(user: User): Text => user.name;");
  assertStringIncludes(text, "Option.fromUndefinedOr(user.nick)");
  assertStringIncludes(text, "({ ...user, name })");
  // A data value in an error needs no adapter.
  assertStringIncludes(text, "{ user: User, reason: Text }");
  // A piped record literal reaches the constructor through a temporary, so it gets the copy too.
  assertStringIncludes(
    text,
    "return Pin.make($untagged<{ readonly id: UserId }>($p1));",
  );
  // A non-literal argument of `make` gets the copy that leaves the tag out. A
  // record literal written in the call does not.
  assertEquals(text.split("$untagged<").length - 1, 2);
  assertStringIncludes(text, "Twin.make(\n    $untagged<{");
  assertStringIncludes(text, 'key !== "_tag"');
});

Deno.test("a match over data and error types tests the tag of each arm and throws after the last", () => {
  const emitted = emitFiles(projectFiles("emit/forms"), ["data-types.eff"]).get(
    "data-types",
  );
  assert(emitted !== undefined, "module data-types was not emitted");
  const text = emitted.text;
  // The arms of `describe` over `Circle | Square`: each has a test, and the else branch throws.
  assertStringIncludes(text, '$t0._tag === "data-types#Circle"');
  assertStringIncludes(text, '$t0._tag === "data-types#Square"');
  assertStringIncludes(text, ": $unmatched($t0))(shape)");
  // The helper is emitted once, before the declarations.
  assertEquals(text.split("const $unmatched = ").length - 1, 1);
  assertStringIncludes(
    text,
    'const $unmatched = (_value: never): never => {\n  throw new TypeError("a match received a value outside its type");\n};',
  );
  // An error and a data type share one chain, and an empty variant has a tag test.
  assertStringIncludes(text, "((r) => r.reason)($t0)");
  assertStringIncludes(text, '$t0._tag === "data-types#Marker"');
});

Deno.test("a record literal at a tagged record emits make, and a spread update emits none", () => {
  const text = oneModule(`
type Cents = int
type Fixed = { amount: Cents }
type Times = { factor: Cents }
export type Rule = Fixed | Times
export const fixed: Fixed = { amount: 50 }
export const rule: Rule = Times({ factor: 2 })
export const nested = (): Option<Fixed> => Some({ amount: 1 })
export const update = (value: Fixed): Fixed => ({ ...value, amount: 1 })
`);
  assertStringIncludes(text, "Fixed.make({ amount: 50 })");
  assertStringIncludes(text, "Times.make({ factor: 2 })");
  assertStringIncludes(text, "Option.some<Fixed>(Fixed.make({ amount: 1 }))");
  assertStringIncludes(text, "({ ...value, amount: 1 })");
  assertEquals(text.split("Fixed.make(").length - 1, 2);
});

Deno.test("a record without a tag emits a plain object and no make", () => {
  const text = oneModule(`
type Cents = int
export type Plain = { amount: Cents }
export const plain: Plain = { amount: 50 }
export const wrapped = (): Plain => Plain({ amount: 2 })
`);
  assertStringIncludes(text, "Schema.Struct({ amount: Cents })");
  assert(!text.includes("TaggedStruct"), text);
  assert(!text.includes(".make("), text);
});

Deno.test("a match whose last arm is _ keeps the else branch and needs no helper", () => {
  const text = oneModule(`
type Text = string
export type Circle = { radius: Text }
export type Square = { side: Text }
export type Shape = Circle | Square
export const radius = (shape: Shape): Text =>
  match shape {
    Circle(c) => c.radius,
    _ => "other"
  }
`);
  assertStringIncludes(text, ': "other")(\n    shape,\n  )');
  assertEquals(text.includes("$unmatched"), false);
});

Deno.test("the helper name of a failed match is a fresh name", () => {
  const text = oneModule(`
type Text = string
export type Circle = { radius: Text }
export type Square = { side: Text }
export type Shape = Circle | Square
export const $unmatched = (shape: Shape): Text =>
  match shape {
    Circle(c) => c.radius,
    Square(q) => q.side
  }
`);
  assertStringIncludes(text, "const $unmatched$1 = ");
  assertStringIncludes(text, ": $unmatched$1($t0))(shape)");
});

Deno.test("a literal result in a generated function is as const", () => {
  const emitted = emitFiles(projectFiles("emit/forms"), ["literal-results.eff"])
    .get("literal-results");
  assert(emitted !== undefined, "module literal-results was not emitted");
  const text = emitted.text;
  assertStringIncludes(text, '((x) => "a" as const)($t0)');
  assertStringIncludes(text, "((x) => 1 as const)($t0)");
  assertStringIncludes(text, "((x) => true as const)($t0)");
  assertStringIncludes(text, 'Effect.succeed("a" as const)');
  assertStringIncludes(text, 'return "a" as const;');
  assertStringIncludes(text, 'Effect.succeed({ kind: "a" as const })');
  // A literal compared with a value has no literal slot.
  assertStringIncludes(text, 'k === "a"');
});

Deno.test("a data type with field names from Object.prototype keeps them valid", () => {
  const output = oneModule(`
type Text = string
export type Odd = { constructor: Text, __proto__: Text, toString?: Text }
export type Other = { n: Text }
export type Odds = Odd | Other
export const make = (): Odd => Odd({ constructor: "c", __proto__: "p" })
export const ts = (o: Odd): Option<Text> => o.toString
`);
  assertStringIncludes(output, '["__proto__"]: Text');
  assertStringIncludes(output, "Odd.make(");
  assertStringIncludes(output, '$optionalField<Text>(o, "toString")');
});

Deno.test("an optional field read through a union, a data type, or an error becomes an Option", () => {
  const emitted = emitFiles(projectFiles("emit/forms"), [
    "optional-fields.eff",
  ]).get("optional-fields");
  assert(emitted !== undefined, "module optional-fields was not emitted");
  const text = emitted.text;
  // nickOfUnion, nickOfNested, and nickOfBrand (a data type) each read x.nickname once.
  assertEquals(
    text.split("Option.fromUndefinedOr(x.nickname)").length - 1,
    3,
  );
  assertStringIncludes(text, "Option.fromUndefinedOr(e.detail)");
  // A field that is required in every member stays a plain read.
  assertStringIncludes(text, "(x: A | B): Text => x.kind;");
});

// ------------------------------------------------------------------ names

Deno.test("a module that declares generated names still emits valid names", () => {
  const emitted = emitFiles(projectFiles("emit/forms"), ["names.eff"]).get(
    "names",
  );
  assert(emitted !== undefined, "module names was not emitted");
  const text = emitted.text;
  // The helper takes the next free name and leaves the source names alone.
  assertStringIncludes(
    text,
    "const f = ($t0: Int, $int: Int): Int =>",
  );
  assertStringIncludes(text, "$int$1($t0 + $int)");
  assertStringIncludes(text, "const $int$1 = (value: number): number =>");
  // The `Option` import gets an alias, and the parameter keeps its name.
  assertStringIncludes(text, "Option as Option$1");
  assertStringIncludes(text, "(Option: Option$1.Option<Int>)");
  assertStringIncludes(text, "Option$1.match(Option, {");
  // The selector temporary skips the taken name.
  assertStringIncludes(text, '(($t1) => $t1 === "a" ? 1 : 2)($t0)');
  // A declaration named `Schema` or `Effect` moves the matching import.
  assertStringIncludes(text, "Schema as Schema$1");
  assertStringIncludes(text, "const Schema = Schema$1.Struct(");
  assertStringIncludes(text, "Effect as Effect$1");
  assertStringIncludes(text, "Effect$1.Effect<Int, never, Env>");
  // The service parameter skips the taken name `$s`.
  assertStringIncludes(text, "Env.use(($s$1) => $s$1.get($s))");
});

// ------------------------------------------------------------------ order

Deno.test("a type used before its definition is emitted after it", () => {
  const text = oneModule(`
export type Outer = { inner: Inner }
error Boom = { reason: Reason }
type Reason = "a" | "b"
type Inner = { n: int }
export const make = (n: Int): Outer => ({ inner: { n } })
type Int = int
`);
  assert(
    indexOfOrFail(text, "const Inner =") < indexOfOrFail(text, "const Outer ="),
  );
  assert(
    indexOfOrFail(text, "const Reason =") < indexOfOrFail(text, "class Boom"),
  );
});

Deno.test("a constant that calls a later function is emitted after the function and its inputs", () => {
  const text = oneModule(`
export const answer: Int = twice(base)
const twice = (x: Int): Int => x * 2
const base: Int = 21
type Int = int
`);
  const twice = indexOfOrFail(text, "const twice =");
  const base = indexOfOrFail(text, "const base:");
  const answer = indexOfOrFail(text, "const answer:");
  assert(twice < base, "functions come before constants");
  assert(base < answer, "a constant comes after its eager dependency");
});

Deno.test("a module with an initialization cycle has no IR to emit", () => {
  const checked = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "m.eff": "const a: Int = b\nconst b: Int = a\ntype Int = int\n",
    }),
    "",
    ["m.eff"],
  );
  assert(checked.ok);
  // The checker reports the cycle, so the module has no IR.
  const lowered = lowerProject(checked.value).get("m");
  assert(lowered !== undefined && !lowered.ok);
});

// ------------------------------------------------------------------ annotations

Deno.test("every const in a body carries a type annotation", () => {
  const sources = [
    ...[...emitExamples().values()].map((m) => m.text),
    emitFiles(projectFiles("emit/forms"), ["forms.eff"]).get("forms")?.text ??
      "",
  ];
  let seen = 0;
  for (const text of sources) {
    for (const line of text.split("\n")) {
      if (!/^\s+const /.test(line)) continue;
      seen += 1;
      assert(/^\s+const [^\s:=]+: \S/.test(line), `no annotation: ${line}`);
    }
  }
  assert(seen >= 10, `only ${seen} body consts were checked`);
});

Deno.test("a module constant and a host assertion carry a type annotation", () => {
  const text = oneModule(
    "export const answer: Int = 21\ntype Int = int\n",
  );
  assertStringIncludes(text, "export const answer: Int = 21;");
  const main = emitExamples().get("main")?.text ?? "";
  assertStringIncludes(
    main,
    "const UsersLive$host: Layer.Layer<Users> = UsersLive;",
  );
});

// ------------------------------------------------------------------ imports

Deno.test("specifiers are relative to the generated file", () => {
  assertEquals(relativeSpecifier("main.ts", "users.ts"), "./users.ts");
  assertEquals(relativeSpecifier("a/b.ts", "c.ts"), "../c.ts");
  assertEquals(relativeSpecifier("a/b.ts", "a/c.ts"), "./c.ts");
  assertEquals(relativeSpecifier("a/b/c.ts", "x/y.ts"), "../../x/y.ts");
  assertEquals(relativeSpecifier("a.ts", "impl/live.ts"), "./impl/live.ts");
});

Deno.test("imports and host modules are rewritten relative to a nested module", () => {
  const emitted = emitFiles({
    "effektive.json": JSON.stringify({
      host: { p: { interface: "./host/p.effi", module: "./impl/live.ts" } },
    }),
    "host/p.effi":
      'import { S } from "../s.eff"\nexport provider L provides S\n',
    "s.eff": "export service S { f(): Int }\nexport type Int = int\n",
    "sub/m.eff": [
      'import { S, Int } from "../s.eff"',
      'import { L } from "host:p"',
      "export const g = (): Int => provide(L, () => S.f())",
      "",
    ].join("\n"),
  }, ["s.eff", "sub/m.eff"]);
  const text = emitted.get("sub/m")?.text ?? "";
  assertEquals(emitted.get("sub/m")?.path, "sub/m.ts");
  assertStringIncludes(text, 'from "../s.ts";');
  assertStringIncludes(text, 'import { L } from "../impl/live.ts";');
  assertStringIncludes(text, "const L$host: Layer.Layer<S> = L;");
  assertStringIncludes(
    text,
    "Effect.provide(Effect.suspend(() => S.use(($s) => $s.f())), L$host)",
  );
});

// ------------------------------------------------------------------ host checks

function hostChecksMain(): { text: string; start: number; end: number } {
  const emitted = emitFiles(projectFiles("emit/host-checks"), ["main.eff"])
    .get("main");
  assert(emitted !== undefined, "module main was not emitted");
  assertEquals(emitted.hostAssertions.map((a) => a.name), [
    "RowsLive$host",
    "AuthLive$host",
  ]);
  const { start, end } = emitted.hostAssertions[0];
  return { text: emitted.text, start, end };
}

Deno.test("source code imports a host interface data type, error, and service from the companion module", () => {
  const emitted = emitFiles(projectFiles("emit/host-companion"), ["main.eff"]);
  const text = emitted.get("main")?.text ?? "";
  assertStringIncludes(
    text,
    'import { Boom, Clock, Count, Text, Tok } from "./h.effi.ts";',
  );
  assertStringIncludes(text, 'import { ClockLive } from "./adapter.ts";');
  // The record `Tok` has no tag, so the literal is a plain object.
  assertStringIncludes(text, "({ id })");
  assertStringIncludes(text, 'new Boom({ message: "x" })');
  assertEquals(text.includes('"./h.ts"'), false);
});

Deno.test("an opaque type that a module names without importing it comes from the host module", () => {
  const text = emitFiles({
    "effektive.json":
      '{ "host": { "db": { "interface": "./host.effi", "module": "./adapter.ts" } } }',
    "host.effi":
      "export opaque type Conn\nexport service Db { open(): Conn }\nexport provider DbLive provides Db\n",
    "lib.eff":
      'import { Conn, Db } from "host:db"\nexport const openIt = (): Conn with Db.open => Db.open()\n',
    "main.eff":
      'import { openIt } from "./lib.eff"\nconst twice = () => {\n  const c = openIt()\n  c\n}\n',
  }, ["main.eff"]).get("main")?.text ?? "";
  assertStringIncludes(text, "const c: Conn = yield* openIt();");
  assertStringIncludes(text, 'import { type Conn } from "./adapter.ts";');
  assertEquals(text.includes("host.effi.ts"), false);
});

Deno.test("a provider with data results is wrapped, with a check for each data method", () => {
  const { text, start, end } = hostChecksMain();
  // The helper and the check constants come once, before the assertion.
  assertEquals(text.split("const $hostCheck = ").length - 1, 1);
  for (
    const line of [
      'const RowsLive$get = $hostCheck(Entry, "Rows.get");',
      'const RowsLive$find = $hostCheck(Schema.Option(Row), "Rows.find");',
      'const RowsLive$list = $hostCheck(Schema.Array(Entry), "Rows.list");',
      'const RowsLive$watch = $hostCheck(Entry, "Rows.watch");',
      "Schema.Struct({ count: Count, first: Row }),",
      'const AuthLive$token = $hostCheck(Token, "Auth.token");',
    ]
  ) assertStringIncludes(text, line);
  assertEquals(text.split("= $hostCheck(").length - 1, 6);
  assert(
    indexOfOrFail(text, "const $hostCheck = ") <
      indexOfOrFail(text, "const RowsLive$get = "),
  );
  // Each service is rebuilt with every method named. The result and stream checks are synchronous.
  const wrapper = text.slice(start, end);
  assertStringIncludes(
    wrapper,
    "const RowsLive$host: Layer.Layer<Pings | Rows, Boom, Clock> = Layer.mergeAll(",
  );
  assertStringIncludes(wrapper, "Layer.effect(Pings)(");
  assertStringIncludes(wrapper, "Layer.effect(Rows)(");
  assertStringIncludes(wrapper, "const $s = yield* Rows;");
  assertStringIncludes(wrapper, "ping: () => $s.ping(),");
  assertStringIncludes(
    wrapper,
    "get: (a, b) => Effect.map($s.get(a, b), RowsLive$get),",
  );
  assertStringIncludes(wrapper, "total: () => $s.total(),");
  assertStringIncludes(
    wrapper,
    "(stream) => Stream.map(stream, RowsLive$watch)",
  );
  assertEquals(wrapper.includes("mapEffect"), false);
  assertEquals(wrapper.includes("..."), false);
  assert(wrapper.endsWith(").pipe(Layer.provide(RowsLive));"), wrapper);
  // The helper names the method and the issue, and throws a TypeError.
  assertStringIncludes(text, "throw new TypeError(");
  assertStringIncludes(text, "host value of ${label} does not match its type");
});

Deno.test("a provider whose data type comes from its host interface is checked against the companion module", () => {
  const { text } = hostChecksMain();
  assertStringIncludes(
    text,
    "const AuthLive$host: Layer.Layer<Auth> = Layer.effect(Auth)(",
  );
  assertStringIncludes(
    text,
    "token: () => Effect.map($s.token(), AuthLive$token),",
  );
  assertStringIncludes(text, 'import { Auth, Token } from "./host.effi.ts";');
  assertStringIncludes(text, 'import { AuthLive, RowsLive } from "./host.ts";');
});

Deno.test("a provider without data results keeps the plain assertion and emits no helper", () => {
  const main = emitExamples().get("main")?.text ?? "";
  assertStringIncludes(
    main,
    "const UsersLive$host: Layer.Layer<Users> = UsersLive;",
  );
  assertEquals(main.includes("$hostCheck"), false);
});

Deno.test("the names of the host check helper and constants are fresh names", () => {
  const files = projectFiles("emit/host-checks");
  files["main.eff"] += '\nexport const $hostCheck = (): Text => "x"\n' +
    'export const RowsLive$get = (): Text => "y"\n';
  const text = emitFiles(files, ["main.eff"]).get("main")?.text ?? "";
  assertStringIncludes(text, "const $hostCheck$1 = <T>(");
  assertStringIncludes(text, "const RowsLive$get$1 = $hostCheck$1(Entry,");
  assertStringIncludes(text, "Effect.map($s.get(a, b), RowsLive$get$1)");
});

// ------------------------------------------------------------------ forms

Deno.test("the forms fixture emits the plan's control forms", () => {
  const text = emitFiles(projectFiles("emit/forms"), ["forms.eff"]).get("forms")
    ?.text ?? "";
  // One Effect.catchTags call with all handlers, never a chain of catchTag.
  assertStringIncludes(text, "Effect.catchTags({");
  assert(!text.includes("catchTag("));
  // Parentheses by parent position.
  assertStringIncludes(
    text,
    "return $int((yield* Store.use(($s) => $s.count())) + n);",
  );
  assertStringIncludes(
    text,
    "const n: IntVal = yield* Store.use(($s) => $s.count());",
  );
  assertStringIncludes(text, "(yield* lookup(id)).name");
  // A leaf with an effectful child hoists it inside a nested Effect.gen.
  assertStringIncludes(text, "const $t0: number = yield* f(x);");
  assertStringIncludes(text, "return yield* f($t0);");
  // A pure child that comes before an effectful child keeps its place.
  assertStringIncludes(text, "const $t0: IntVal = add(x, 1);");
  assertStringIncludes(
    text,
    "const $t1: IntVal = yield* Store.use(($s) => $s.count());",
  );
  assertStringIncludes(text, "return yield* pair($t0, $t1);");
  // A pure function fits an effect function slot through a wrapper.
  assertStringIncludes(text, "Effect.succeed(addOne($t0))");
  // The optional field read.
  assertStringIncludes(text, "Option.fromUndefinedOr(p.nickname)");
  // A nominal type over a string has no brand: construction prints the value.
  assertStringIncludes(text, "(s: StrVal): Id => s;");
  assert(!text.includes("Schema.brand"));
});

Deno.test("the brand operators fixture prints the operators of the base type", () => {
  const text =
    emitFiles(projectFiles("emit/forms"), ["brand-operators.eff"]).get(
      "brand-operators",
    )?.text ?? "";
  // A nominal type over int keeps the $int check and has no brand constructor.
  assertStringIncludes(text, "$int(a + b)");
  assertStringIncludes(text, "$int(a - b)");
  assertStringIncludes(text, "$int($int(a + b) - c)");
  assertStringIncludes(
    text,
    "$int((yield* Counter.use(($s) => $s.read())) + a)",
  );
  // A nominal type over number has no $int.
  assertStringIncludes(
    text,
    "addPrice = (a: Price, b: Price): Price => a + b;",
  );
  assertStringIncludes(
    text,
    "subPrice = (a: Price, b: Price): Price => a - b;",
  );
  assert(!text.includes(".make("));
  // A comparison needs no brand wrapper.
  assertStringIncludes(text, "a < b;");
  assertStringIncludes(text, "a >= b;");
});

// ------------------------------------------------------------------ formatting

Deno.test("an arrow chain that is too long moves below the equals sign", () => {
  const forms = emitFiles(projectFiles("emit/forms"), ["forms.eff"]).get(
    "forms",
  );
  assert(forms !== undefined);
  assertStringIncludes(
    forms.text,
    "export const adder =\n  (n: IntVal): (a: IntVal) => Effect.Effect<IntVal> => (x: IntVal) =>\n    Effect.succeed($int(x + n));",
  );
  // A local closure keeps its type annotation on one line when it fits.
  assertStringIncludes(
    forms.text,
    "  const adder: (a: IntVal, b: IntVal, c: IntVal) => (a: IntVal) => IntVal = (\n    alphaValueNumberOne: IntVal,\n",
  );
  // A short chain stays on one line.
  const short = oneModule(
    "type F = (x: int) => int\nexport const f = (n: Int): F => (x) => x\ntype Int = int\n",
  );
  assertStringIncludes(
    short,
    "export const f = (n: Int): F => (x: number) => Effect.succeed(x);",
  );
});

Deno.test("a type argument that is too long breaks the brackets and keeps the value beside the equals sign", () => {
  const forms = emitFiles(projectFiles("emit/forms"), ["forms.eff"]).get(
    "forms",
  );
  assert(forms !== undefined);
  assertStringIncludes(
    forms.text,
    "  const $p1: ReadonlyArray<\n    (a: IntVal) => {\n      readonly leftSideWithLongName: IntVal;\n      readonly rightSideWithLongName: IntVal;\n      readonly totalWithLongName: IntVal;\n    }\n  > = sumMakers(xs);",
  );
  // A signature breaks its parameters before the brackets of its result type.
  const short = oneModule(
    "type Name = string\ntype User = { name: Name }\nexport const activeNames = (users: User[]): Name[] => users |> map((u) => u.name)\n",
  );
  assertStringIncludes(
    short,
    "export const activeNames = (\n  users: ReadonlyArray<User>,\n): ReadonlyArray<Name> => {",
  );
});

Deno.test("a match with three arms prints one flat chain of conditionals", () => {
  const forms = emitFiles(projectFiles("emit/forms"), ["forms.eff"]).get(
    "forms",
  );
  assert(forms !== undefined);
  assertStringIncludes(
    forms.text,
    "        : $t0 === 2\n        ? Effect.succeed(2000000000)\n        : $t0 === 3\n        ? Effect.succeed(3000000000)\n        : Effect.succeed(4000000000))(",
  );
});

Deno.test("a long binary expression breaks after an operator, and a short one stays on one line", () => {
  const forms = emitFiles(projectFiles("emit/forms"), ["forms.eff"]).get(
    "forms",
  );
  assert(forms !== undefined);
  // An arrow body: the lines after the first keep the indentation of the first.
  assertStringIncludes(
    forms.text,
    "): BoolVal =>\n  alphaValueNumberOne > betaValueNumberTwo &&\n  betaValueNumberTwo > gammaValueNumberThree && gammaValueNumberThree > 0 &&\n  alphaValueNumberOne < 1000;",
  );
  // A conditional test: the lines after the first sit one level deeper than `?`.
  assertStringIncludes(
    forms.text,
    '): StrVal =>\n  alphaValueNumberOne > betaValueNumberTwo &&\n    betaValueNumberTwo > gammaValueNumberThree && gammaValueNumberThree > 0 &&\n    alphaValueNumberOne < 1000\n    ? "a"\n    : "b";',
  );
  // After `return`, the lines after the first sit one level deeper.
  assertStringIncludes(
    forms.text,
    "  return first && alphaValueNumberOne > betaValueNumberTwo &&\n    betaValueNumberTwo > gammaValueNumberThree && gammaValueNumberThree > 0 &&\n    alphaValueNumberOne < 1000;",
  );
  // A sum of int values: each `$int` call breaks its argument list.
  assertStringIncludes(
    forms.text,
    "          $int(alphaValueNumberOne + betaValueNumberTwo) +\n            gammaValueNumberThree,\n        ) + alphaValueNumberOne,",
  );
  // A short expression is unchanged.
  assertStringIncludes(forms.text, "export const arith = ");
  assertStringIncludes(
    forms.text,
    "$int($int($int(a * b) + a) - b)",
  );
});

Deno.test("an arrow chain whose first parameter list breaks puts each next head on a line of its own", () => {
  const forms = emitFiles(projectFiles("emit/forms"), ["forms.eff"]).get(
    "forms",
  );
  assert(forms !== undefined);
  assertStringIncludes(
    forms.text,
    "  gammaValueNumberThree: IntVal,\n): WideG =>\n(gammaValueNumberThree: number, delta: number) =>\n  Effect.succeed(alphaValueNumberOne);",
  );
  // A later head that breaks does the same, and the body stays on its line.
  assertStringIncludes(
    forms.text,
    "export const wideChainLate = (z: IntVal): WideH =>\n(\n  alphaValueNumberOne: number,",
  );
  // In a call argument the arguments break, and the heads align with the first.
  assertStringIncludes(
    forms.text,
    "    ) =>\n    (q: IntVal) =>\n      $int(",
  );
  // A chain that fits below the equals sign keeps its heads on one line.
  assertStringIncludes(
    forms.text,
    "export const adder =\n  (n: IntVal): (a: IntVal) => Effect.Effect<IntVal> => (x: IntVal) =>\n    Effect.succeed($int(x + n));",
  );
});

Deno.test("an else-if chain prints every ? and : at one indentation level", () => {
  const forms = emitFiles(projectFiles("emit/forms"), ["forms.eff"]).get(
    "forms",
  );
  assert(forms !== undefined);
  assertStringIncludes(
    forms.text,
    '    : betaValueNumberTwo > gammaValueNumberThree\n    ? "bbbbbbbbbbbbbbbbbbbbbbb"\n    : gammaValueNumberThree > 100000 && alphaValueNumberOne < 10000000 &&\n        betaValueNumberTwo > 100\n    ? "c"\n    : "d";',
  );
});

// ------------------------------------------------------------------ spans and results

Deno.test("span records lie inside the text and cover each declaration", () => {
  const module = emitExamples().get("pay");
  assert(module !== undefined);
  assert(module.spans.length > 20);
  for (const record of module.spans) {
    assert(record.start >= 0 && record.start <= record.end);
    assert(record.end <= module.text.length);
  }
  const functionSpans = module.spans.filter((r) =>
    module.text.slice(r.start, r.end).startsWith("export const pay =")
  );
  assertEquals(functionSpans.length, 1);
});

Deno.test("a flattened run of binary operations keeps one span record for each operation", () => {
  const declaration =
    'export const f = (a: StrVal, b: StrVal, c: StrVal): StrVal => a + "-" + b + "-" + c\n';
  const source = declaration + "type StrVal = string\n";
  const files = { "effektive.json": "{}", "m.eff": source };
  const module = emitFiles(files, ["m.eff"]).get("m");
  assert(module !== undefined);
  const pairs = module.spans
    .filter((r) => module.text.slice(r.start, r.end).includes(" + "))
    .map((r) => [
      module.text.slice(r.start, r.end),
      source.slice(r.span.start, r.span.end),
    ]);
  assertEquals(pairs, [
    ['a + "-"', 'a + "-"'],
    ['a + "-" + b', 'a + "-" + b'],
    ['a + "-" + b + "-"', 'a + "-" + b + "-"'],
    ['a + "-" + b + "-" + c', 'a + "-" + b + "-" + c'],
    [
      'export const f = (a: StrVal, b: StrVal, c: StrVal): StrVal =>\n  a + "-" + b + "-" + c;',
      declaration.trimEnd(),
    ],
  ]);
});

Deno.test("emitProject reports a module that did not lower", () => {
  const checked = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "m.eff": 'export const x: Int = "no"\ntype Int = int\n',
    }),
    "",
    ["m.eff"],
  );
  assert(checked.ok);
  const emitted = emitProject(lowerProject(checked.value), {
    config: checked.value.analysis.project.config,
  });
  const result = emitted.get("m");
  assert(result !== undefined && !result.ok);
  assertEquals(result.error.tag, "lowering");
});

Deno.test("emitModule returns an error value for a host module that the project file lacks", () => {
  const files = {
    "effektive.json": JSON.stringify({
      host: { p: { interface: "./host/p.effi", module: "./live.ts" } },
    }),
    "host/p.effi":
      'import { S } from "../s.eff"\nexport provider L provides S\n',
    "s.eff": "export service S { f(): Int }\ntype Int = int\n",
    "m.eff":
      'import { L } from "host:p"\nexport const g = (): Int => provide(L, () => 1)\ntype Int = int\n',
  };
  const checked = checkProject(memoryHost(files), "", ["s.eff", "m.eff"]);
  assert(checked.ok);
  const lowered = lowerProject(checked.value).get("m");
  assert(lowered !== undefined && lowered.ok);
  const result = emitModule(lowered.value, {
    config: { host: new Map() },
  });
  assert(!result.ok);
  assertEquals(result.error.tag, "internal");
});

Deno.test("the emitted module lists the range of each host assertion", () => {
  const main = emitExamples().get("main");
  assert(main !== undefined);
  assertEquals(main.hostAssertions.length, 1);
  const found = main.hostAssertions[0];
  assertEquals(
    main.text.slice(found.start, found.end),
    "const UsersLive$host: Layer.Layer<Users> = UsersLive;",
  );
  assertEquals(
    [found.name, found.local, found.exported, found.key],
    ["UsersLive$host", "UsersLive", "UsersLive", "providers"],
  );
  assertEquals(emitExamples().get("users")?.hostAssertions, []);
});

Deno.test("a record type that breaks over lines ends its last field with a semicolon", () => {
  const output = oneModule(`
type Text = string
export const make = (a: Text): { firstVeryLongFieldName: Text, secondVeryLongFieldName: Text, thirdVeryLongFieldName: Text } => ({ firstVeryLongFieldName: a, secondVeryLongFieldName: a, thirdVeryLongFieldName: a })
`);
  assertStringIncludes(
    output,
    "  readonly secondVeryLongFieldName: Text;\n  readonly thirdVeryLongFieldName: Text;\n}",
  );
});

Deno.test("an array literal body that breaks over lines stays on the line of the arrow", () => {
  const output = oneModule(`
type Text = string
export const pair = (a: Text): [Text, Text] => ["aVeryLongStringLiteralNumberOneForTheTest", "aVeryLongStringLiteralNumberTwoForTheTest"]
`);
  assertStringIncludes(
    output,
    'export const pair = (a: Text): readonly [Text, Text] => [\n  "aVeryLongStringLiteralNumberOneForTheTest",\n  "aVeryLongStringLiteralNumberTwoForTheTest",\n];',
  );
});

Deno.test("a constant is emitted after the constants that its initializer reaches", () => {
  const output = oneModule(`
const total: Int = double(base)
const double = (n: Int): Int => n * scale
const scale: Int = 2
const base: Int = 21
type Int = int
`);
  assertStringIncludes(
    output,
    "const scale: Int = 2;\n\nconst base: Int = 21;\n\nconst total: Int = double(base);",
  );
});

Deno.test("composite pure arguments before an effectful argument keep their place", () => {
  const output = oneModule(`
type Int = int
type Id = string
type Rec = { a: Int }
service S {
  put(a: Int[], b: Int): Int
  tag(a: Id, b: Int): Int
  rec(a: Rec, b: [Int, Int], c: Rec, d: Option<Int>, e: Int, f: Int): Int
}
service T {
  get(): Int
}
export const f = (r: Rec): Int with S.put | T.get => S.put([1, 2], T.get())
export const h = (): Int with S.tag | T.get => S.tag(Id("x"), T.get())
export const g = (r: Rec): Int with S.rec | T.get =>
  S.rec({ a: 1 }, [1, 2], { ...r, a: 2 }, Some(1), r.a, T.get())
`);
  assertStringIncludes(
    output,
    "const $t0: Int = yield* T.use(($s) => $s.get());\n    return yield* S.use(($s) => $s.put([1, 2], $t0));",
  );
  assertStringIncludes(output, '$s.tag("x", $t0)');
  assertStringIncludes(
    output,
    "$s.rec({ a: 1 }, [1, 2], { ...r, a: 2 }, Option.some<Int>(1), r.a, $t0)",
  );
});

Deno.test("a negative literal pattern emits the strict comparison with the negative value", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "negative-pattern.eff",
  ]).get("negative-pattern");
  assert(emitted !== undefined, "module negative-pattern was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from negative-pattern.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

export const Int = $Int;
export type Int = typeof Int.Type;

export const Num = Schema.Number;
export type Num = typeof Num.Type;

export const Text = Schema.String;
export type Text = typeof Text.Type;

export const sign = (n: Int): Text =>
  (($t0) => $t0 === -1 ? "negative one" : $t0 === 0 ? "zero" : "other")(n);

export const half = (x: Num): Text =>
  (($t0) => $t0 === -1.5 ? "minus one and a half" : "other")(x);
//# sourceMappingURL=negative-pattern.ts.map
`,
  );
});

Deno.test("unary operators emit as the binary operators that they stand for", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), ["unary.eff"]).get(
    "unary",
  );
  assert(emitted !== undefined, "module unary was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from unary.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

const $int = (value: number): number => {
  if (!Number.isSafeInteger(value)) throw new RangeError("int overflow");
  return value + 0;
};

export const Int = $Int;
export type Int = typeof Int.Type;

export const Num = Schema.Number;
export type Num = typeof Num.Type;

export const Flag = Schema.Boolean;
export type Flag = typeof Flag.Type;

export const Cents = $Int;
export type Cents = typeof Cents.Type;

export const Sym = $Int.check(
  Schema.makeFilter(($t0) =>
    ((0n - BigInt($t0) <= 5n) && (BigInt($t0) - 0n <= 5n)) || "expected Sym"
  ),
);
export type Sym = typeof Sym.Type;

export const negate = (x: Int): Int => $int(0 - x);

export const subtract = (x: Int): Int => $int(0 - x);

export const invert = (b: Flag): Flag => b === false;

export const compare = (b: Flag): Flag => b === false;

export const negateCents = (c: Cents): Cents => $int(0 - c);

export const negateNumber = (n: Num): Num => 0 - n;

export const scale = (a: Int, b: Int): Int => $int($int(0 - a) * b);

export const twice = (x: Int): Int => $int(0 - $int(0 - x));

export const gap = (a: Int, b: Int): Int => $int(a - $int(0 - b));

export const mirror = (s: Sym): Sym => $int(0 - s);

export const below = (x: Int): Int => $int(0 - x);
//# sourceMappingURL=unary.ts.map
`,
  );
});

Deno.test("a comparison of constants widens a literal, so TypeScript accepts it", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "constant-comparison.eff",
  ]).get("constant-comparison");
  assert(emitted !== undefined, "module constant-comparison was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from constant-comparison.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

export const Flag = Schema.Boolean;
export type Flag = typeof Flag.Type;

const Tag = Schema.Literals(["a", "b"]);
type Tag = typeof Tag.Type;

export const Int = $Int;
export type Int = typeof Int.Type;

export const numbers = (): Flag => (1 as number) === 2;

export const negated = (): Flag => (true as boolean) === false;

export const texts = (): Flag => ("x" as string) === "y";

export const differ = (): Flag => (1 as number) !== 2;

export const flagIsOff = (): Flag => {
  const on: Flag = true as Flag;
  return on === false;
};

export const flagIsNot = (): Flag => {
  const on: Flag = true as Flag;
  return on === false;
};

export const tagIsB = (): Flag => {
  const t: Tag = "a" as Tag;
  return t === "b";
};

export const flagsEqual = (): Flag => {
  const on: Flag = true as Flag;
  const off: Flag = false as Flag;
  return on === off;
};

export const below = (): Flag => 1 < 2;

export const leftLiteral = (n: Int): Flag => 1 === n;

export const intIsFour = (): Flag => {
  const n: Int = 3;
  return n === 4;
};
//# sourceMappingURL=constant-comparison.ts.map
`,
  );
});

Deno.test("an int % emits the $rem helper, and a number % emits the plain operator", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "remainder.eff",
  ]).get("remainder");
  assert(emitted !== undefined, "module remainder was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from remainder.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

const $int = (value: number): number => {
  if (!Number.isSafeInteger(value)) throw new RangeError("int overflow");
  return value + 0;
};

const $rem = (left: number, right: number): number => {
  if (right === 0) throw new RangeError("division by zero");
  return left % right + 0;
};

export const Int = $Int;
export type Int = typeof Int.Type;

export const Num = Schema.Number;
export type Num = typeof Num.Type;

export const Cents = $Int;
export type Cents = typeof Cents.Type;

export const rest = (a: Int, b: Int): Int => $rem(a, b);

export const restCents = (a: Cents, b: Cents): Int => $rem(a, b);

export const cents = (a: Int, b: Int): Cents => $rem(a, b);

export const odd = (c: Cents): Cents => $rem(c, 2);

export const wrap = (c: Cents): Cents => $rem(7, c);

export const fraction = (a: Num, b: Num): Num => a % b;

export const mixed = (a: Num): Num => a % 2;

export const sum = (a: Int, b: Int, c: Int): Int => $int(a + $rem(b, c));

export const chain = (a: Int, b: Int, c: Int): Int => $int($rem(a, b) * c);

export const fractionChain = (a: Num, b: Num, c: Num): Num => a % b * c;

export const nested = (a: Int, b: Int, c: Int): Int => $rem(a, $rem(b, c));
//# sourceMappingURL=remainder.ts.map
`,
  );
});

Deno.test("div and the rounding builtins emit a helper or a Math call inside $int", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "numbers.eff",
  ]).get("numbers");
  assert(emitted !== undefined, "module numbers was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from numbers.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

const $int = (value: number): number => {
  if (!Number.isSafeInteger(value)) throw new RangeError("int overflow");
  return value + 0;
};

const $rem = (left: number, right: number): number => {
  if (right === 0) throw new RangeError("division by zero");
  return left % right + 0;
};

const $div = (left: number, right: number): number => {
  if (right === 0) throw new RangeError("division by zero");
  return Number(BigInt(left) / BigInt(right));
};

const $round = (value: number): number => {
  if (value < 0) return -Math.round(-value) + 0;
  return Math.round(value) + 0;
};

export const Int = $Int;
export type Int = typeof Int.Type;

export const Num = Schema.Number;
export type Num = typeof Num.Type;

export const Cents = $Int;
export type Cents = typeof Cents.Type;

export const quotient = (a: Int, b: Int): Int => $div(a, b);

export const share = (subtotal: Int): Int => {
  const $p1: Int = $int(subtotal * 90);
  return $div($p1, 100);
};

export const cut = (c: Cents): Int => $div(c, 100);

export const toCents = (x: Num): Cents => $int($round(x));

export const whole = (x: Num): Int => $int(Math.trunc(x) + 0);

export const down = (x: Num): Int => $int(Math.floor(x) + 0);

export const near = (x: Num): Int => $int($round(x));

export const up = (x: Num): Int => $int(Math.ceil(x) + 0);

export const nearPiped = (x: Num): Int => {
  const $p1: Num = x * 1.5;
  return $int($round($p1));
};

export const area = (a: Int, b: Int): Int =>
  $int($int($div(a, b) * b) + $rem(a, b));

export const nested = (x: Num): Int =>
  $int(Math.floor($int(Math.ceil(x) + 0) / 2) + 0);
//# sourceMappingURL=numbers.ts.map
`,
  );
});

Deno.test("text emits String and len emits the length member", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "text.eff",
  ]).get("text");
  assert(emitted !== undefined, "module text was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from text.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

export const Int = $Int;
export type Int = typeof Int.Type;

export const Num = Schema.Number;
export type Num = typeof Num.Type;

export const Text = Schema.String;
export type Text = typeof Text.Type;

export const Flag = Schema.Boolean;
export type Flag = typeof Flag.Type;

export const Ints = Schema.Array($Int);
export type Ints = typeof Ints.Type;

export const Cents = $Int;
export type Cents = typeof Cents.Type;

export const Name = Schema.String;
export type Name = typeof Name.Type;

export const fromInt = (n: Int): Text => String(n);

export const fromNumber = (x: Num): Text => String(x);

export const fromFlag = (f: Flag): Text => String(f);

export const fromCents = (c: Cents): Text => String(c);

export const label = (n: Int): Text => "n=" + String(n);

export const size = (s: Text): Int => s.length;

export const count = (xs: Ints): Int => xs.length;

export const nameSize = (n: Name): Int => n.length;

export const textPiped = (n: Int): Text => {
  const $p1: Int = n;
  return String($p1);
};

export const lenPiped = (xs: Ints): Int => {
  const $p1: Ints = xs;
  return $p1.length;
};

export const joined = (a: Text, b: Text): Int => (a + b).length;
//# sourceMappingURL=text.ts.map
`,
  );
});

Deno.test("at emits the $at helper", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "at.eff",
  ]).get("at");
  assert(emitted !== undefined, "module at was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from at.eff by the Effektive compiler. Do not edit.

import { Option, Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

const $int = (value: number): number => {
  if (!Number.isSafeInteger(value)) throw new RangeError("int overflow");
  return value + 0;
};

const $at = <T>(xs: ReadonlyArray<T>, i: number): Option.Option<T> => {
  return i >= 0 && i < xs.length ? Option.some(xs[i]!) : Option.none();
};

export const Int = $Int;
export type Int = typeof Int.Type;

export const Ints = Schema.Array($Int);
export type Ints = typeof Ints.Type;

export const Cents = $Int;
export type Cents = typeof Cents.Type;

export const Prices = Schema.Array(Cents);
export type Prices = typeof Prices.Type;

export const Maybe = Schema.Union([Int, Schema.Null]);
export type Maybe = typeof Maybe.Type;

export const Maybes = Schema.Array(Maybe);
export type Maybes = typeof Maybes.Type;

export const pick = (xs: Ints, i: Int): Option.Option<Int> => $at(xs, i);

export const second = (): Option.Option<Int> => $at([10, 20, 30], 1);

export const first = (xs: Ints): Int =>
  Option.match($at(xs, 0), {
    onNone: () => 0,
    onSome: ($option167) => $option167,
  });

export const priced = (ps: Prices): Option.Option<Cents> => $at(ps, 0);

export const piped = (xs: Ints): Option.Option<Int> => {
  const $p1: Ints = xs;
  return $at($p1, 0);
};

export const describe = (xs: Ints, i: Int): Int =>
  Option.match($at(xs, i), { onNone: () => $int(0 - 1), onSome: (v) => v });

export const head = (xs: Maybes): Option.Option<Maybe> => $at(xs, 0);
//# sourceMappingURL=at.ts.map
`,
  );
});

Deno.test("a list literal with a spread emits one array literal", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "spread.eff",
  ]).get("spread");
  assert(emitted !== undefined, "module spread was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from spread.eff by the Effektive compiler. Do not edit.

import { Effect, Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

export const Int = $Int;
export type Int = typeof Int.Type;

export const Ints = Schema.Array($Int);
export type Ints = typeof Ints.Type;

export type Job = Effect.Effect<Int>;

export type Jobs = ReadonlyArray<Job>;

export const middle = (): Ints => [0, 1, 2, 3];

export const joined = (xs: Ints, ys: Ints): Ints => [...xs, ...ys];

export const prepend = (x: Int, xs: Ints): Ints => [x, ...xs];

export const append = (xs: Ints, x: Int): Ints => [...xs, x];

export const run = (jobs: Jobs, job: Job): Effect.Effect<Ints> =>
  Effect.all([...jobs, job]);
//# sourceMappingURL=spread.ts.map
`,
  );
});

Deno.test("sort emits the $sort helper", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "sort.eff",
  ]).get("sort");
  assert(emitted !== undefined, "module sort was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from sort.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

function $sort<T extends number | string>(xs: ReadonlyArray<T>): T[];
function $sort<T, K extends number | string>(
  xs: ReadonlyArray<T>,
  key: (x: T) => K,
): T[];
function $sort<T, K extends number | string>(
  xs: ReadonlyArray<T>,
  key?: (x: T) => K,
): T[] {
  const compare = (x: K, y: K): number => {
    if (x < y) return -1;
    if (x > y) return 1;
    if (x === y || (x !== x && y !== y)) return 0;
    return x !== x ? 1 : -1;
  };
  if (key === undefined) {
    return [...xs].sort(compare as unknown as (a: T, b: T) => number);
  }
  const pairs = xs.map((value) => [value, key(value)] as const);
  pairs.sort((a, b) => compare(a[1], b[1]));
  return pairs.map((pair) => pair[0]);
}

export const Int = $Int;
export type Int = typeof Int.Type;

export const Ints = Schema.Array(Int);
export type Ints = typeof Ints.Type;

export const Num = Schema.Number;
export type Num = typeof Num.Type;

export const Nums = Schema.Array(Num);
export type Nums = typeof Nums.Type;

export const Text = Schema.String;
export type Text = typeof Text.Type;

export const Texts = Schema.Array(Text);
export type Texts = typeof Texts.Type;

export const Cents = $Int;
export type Cents = typeof Cents.Type;

export const Prices = Schema.Array(Cents);
export type Prices = typeof Prices.Type;

export const Name = Schema.String;
export type Name = typeof Name.Type;

export const Names = Schema.Array(Name);
export type Names = typeof Names.Type;

export const Durations = Schema.Array($Int);
export type Durations = typeof Durations.Type;

export const Row = Schema.Struct({ k: Int, tag: Text });
export type Row = typeof Row.Type;

export const Rows = Schema.Array(Row);
export type Rows = typeof Rows.Type;

export const Point = Schema.Struct({ k: Num, tag: Text });
export type Point = typeof Point.Type;

export const Points = Schema.Array(Point);
export type Points = typeof Points.Type;

export const ints = (xs: Ints): Ints => $sort(xs);

export const nums = (xs: Nums): Nums => $sort(xs);

export const texts = (xs: Texts): Texts => $sort(xs);

export const durations = (ds: Durations): Durations => $sort(ds);

export const prices = (ps: Prices): Prices => $sort(ps);

export const names = (ns: Names): Names => $sort(ns);

export const byK = (rows: Rows): Rows => $sort(rows, (r) => r.k);

export const byTag = (rows: Rows): Rows => $sort(rows, (r) => r.tag);

export const piped = (xs: Ints): Ints => {
  const $p1: Ints = xs;
  return $sort($p1);
};

export const pipedKey = (rows: Rows): Rows => {
  const $p1: Rows = rows;
  return $sort($p1, (r) => r.k);
};

export const literal = (): Ints => $sort([3, 1, 2]);

export const withNaN = (): Nums => $sort([2, 0 / 0, 1]);

export const byNum = (ps: Points): Points => $sort(ps, (p) => p.k);
//# sourceMappingURL=sort.ts.map
`,
  );
});

Deno.test("a binding arm in a nullable match emits a typed selector", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "nullable.eff",
  ]).get("nullable");
  assert(emitted !== undefined, "module nullable was not emitted");
  assertEquals(
    emitted.text,
    `// Generated from nullable.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

const $int = (value: number): number => {
  if (!Number.isSafeInteger(value)) throw new RangeError("int overflow");
  return value + 0;
};

const $unmatched = (_value: never): never => {
  throw new TypeError("a match received a value outside its type");
};

export const Int = $Int;
export type Int = typeof Int.Type;

export const Cents = $Int;
export type Cents = typeof Cents.Type;

const Text = Schema.String;
type Text = typeof Text.Type;

export const Nil = Schema.Null;
export type Nil = typeof Nil.Type;

export const Item = Schema.Struct({ r: Int });
export type Item = typeof Item.Type;

export const Circle = Schema.TaggedStruct("nullable#Circle", { radius: Int });
export type Circle = typeof Circle.Type;

export const Square = Schema.TaggedStruct("nullable#Square", { side: Int });
export type Square = typeof Square.Type;

export const Shape = Schema.Union([Circle, Square]);
export type Shape = typeof Shape.Type;

export const MaybeInt = Schema.Union([Int, Schema.Null]);
export type MaybeInt = typeof MaybeInt.Type;

export const MaybeCents = Schema.Union([Cents, Schema.Null]);
export type MaybeCents = typeof MaybeCents.Type;

const MaybeItem = Schema.Union([Item, Schema.Null]);
type MaybeItem = typeof MaybeItem.Type;

export const MaybeShape = Schema.Union([Shape, Schema.Null]);
export type MaybeShape = typeof MaybeShape.Type;

export const Flag = Schema.Boolean;
export type Flag = typeof Flag.Type;

export const MaybeBool = Schema.Union([Schema.Boolean, Schema.Null]);
export type MaybeBool = typeof MaybeBool.Type;

export const M2 = Schema.Literals(["a", "b"]);
export type M2 = typeof M2.Type;

export const MaybeM2 = Schema.Union([M2, Schema.Null]);
export type MaybeM2 = typeof MaybeM2.Type;

export const IntOrNil = Schema.Union([Int, Nil]);
export type IntOrNil = typeof IntOrNil.Type;

export const M2OrNil = Schema.Union([M2, Nil]);
export type M2OrNil = typeof M2OrNil.Type;

export const MaybeAnItemWithAVeryLongNameThatPushesTheSelectorAnnotationPastTheLimit =
  Schema.Union([Item, Schema.Null]);
export type MaybeAnItemWithAVeryLongNameThatPushesTheSelectorAnnotationPastTheLimit =
  typeof MaybeAnItemWithAVeryLongNameThatPushesTheSelectorAnnotationPastTheLimit.Type;

export const next = (x: MaybeInt): Int =>
  (($t0: MaybeInt) => $t0 === null ? 0 : ((n) => $int(n + 1))($t0))(x);

export const price = (c: MaybeCents): Cents => c ?? 0;

export const orNil = (x: IntOrNil): Int => x ?? 0;

export const fromConstant = (): Int =>
  (($t0: MaybeItem) => $t0 === null ? 0 : ((n) => n.r)($t0))(nothing);

export const fromBlock = (): Int => {
  const s: MaybeItem = null;
  return (($t0: MaybeItem) => $t0 === null ? 0 : ((n) => n.r)($t0))(s);
};

const measure = (s: Shape): Int =>
  (($t0: Shape) =>
    $t0._tag === "nullable#Circle"
      ? ((c) => c.radius)($t0)
      : $t0._tag === "nullable#Square"
      ? ((q) => q.side)($t0)
      : $unmatched($t0))(s);

export const shaped = (s: MaybeShape): Int =>
  (($t0: MaybeShape) => $t0 === null ? 0 : ((n) => measure(n))($t0))(s);

export const shapedNested = (s: MaybeShape): Int =>
  (($t0: MaybeShape) =>
    $t0 === null
      ? 0
      : ((n) =>
        (($t1: Circle | Square) =>
          $t1._tag === "nullable#Circle"
            ? ((c) => c.radius)($t1)
            : $t1._tag === "nullable#Square"
            ? ((q) => q.side)($t1)
            : $unmatched($t1))(n))($t0))(s);

export const wild = (x: MaybeInt): Int =>
  (($t0: MaybeInt) => $t0 === null ? 0 : 1)(x);

export const flag = (b: MaybeBool): Int =>
  (($t0: MaybeBool) =>
    $t0 === null ? 0 : $t0 === true ? 1 : $t0 === false ? 2 : $unmatched($t0))(
      b,
    );

export const mode = (m: MaybeM2): Int =>
  (($t0: MaybeM2) =>
    $t0 === null ? 0 : $t0 === "a" ? 1 : $t0 === "b" ? 2 : $unmatched($t0))(m);

export const modeNil = (m: M2OrNil): Int =>
  (($t0: M2OrNil) =>
    $t0 === null ? 0 : $t0 === "a" ? 1 : $t0 === "b" ? 2 : $unmatched($t0))(m);

export const longName = (
  x: MaybeAnItemWithAVeryLongNameThatPushesTheSelectorAnnotationPastTheLimit,
): Int =>
  ((
    $t0:
      MaybeAnItemWithAVeryLongNameThatPushesTheSelectorAnnotationPastTheLimit,
  ) => $t0 === null ? 0 : ((n) => n.r)($t0))(x);

export const orZero = (x: MaybeInt): Int => x ?? 0;

export const orCents = (c: MaybeCents): Cents => c ?? 0;

export const orIf = (x: MaybeInt, b: Flag): Int => x ?? (b ? 1 : 2);

export const orPlus = (x: MaybeInt): Int => $int((x ?? 0) + 1);

export const orNested = (x: MaybeInt, y: MaybeInt): Int => x ?? (y ?? 0);

export const orBlock = (): Int => {
  const s: MaybeInt = null;
  return s ?? 3;
};

const nothing: MaybeItem = null;
//# sourceMappingURL=nullable.ts.map
`,
  );
});

Deno.test("a binding arm on a type from another module annotates the selector with the imported name", () => {
  const emitted = emitFiles(projectFiles("emit/core-data"), [
    "nullable.eff",
    "nullable-use.eff",
  ]).get("nullable-use");
  assert(emitted !== undefined, "module nullable-use was not emitted");
  assertStringIncludes(
    emitted.text,
    "export const plusTen = (x: MaybeInt): Int =>\n  (($t0: MaybeInt) => $t0 === null ? 0 : ((n) => $int(n + 10))($t0))(x);",
  );
});

Deno.test("a tag arm on a union with a member that lacks the field guards the test with an in check", () => {
  const output = oneModule(`
type Int = int
export type Shape = { kind: "a", n: Int } | { m: Int }
export const f = (s: Shape): Int =>
  match s {
    { kind: "a", ...c } => c.n,
    _ => 0
  }
`);
  assertStringIncludes(
    output,
    '(($t0: Shape) => "kind" in $t0 && $t0.kind === "a" ? ((c) => c.n)($t0) : 0)(\n    s,\n  );',
  );
});

Deno.test("a long guarded tag test breaks after the in check and indents the comparison", () => {
  const output = oneModule(`
type Int = int
export type Shape = { discriminatorFieldWithLongName: "alphaVariantWithLongValue", n: Int } | { discriminatorFieldWithLongName: "betaVariantWithLongValue", n: Int } | { m: Int }
export const f = (s: Shape): Int =>
  match s {
    { discriminatorFieldWithLongName: "alphaVariantWithLongValue", ...c } => c.n,
    { discriminatorFieldWithLongName: "betaVariantWithLongValue", ...c } => c.n,
    _ => 0
  }
`);
  assertStringIncludes(
    output,
    '(($t0: Shape) =>\n    "discriminatorFieldWithLongName" in $t0 &&\n      $t0.discriminatorFieldWithLongName === "alphaVariantWithLongValue"\n      ? ((c) => c.n)($t0)\n      : "discriminatorFieldWithLongName" in $t0 &&\n          $t0.discriminatorFieldWithLongName === "betaVariantWithLongValue"\n      ? ((c) => c.n)($t0)\n      : 0)(s);',
  );
});
