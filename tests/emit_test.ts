// Tests for the Effect-TS emitter. The tests run through the public
// entries `emitModule` and `emitProject` and compare the emitted text.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import {
  type EmitContext,
  emitModule,
  emitProject,
} from "../src/core/typescript.ts";
import type { ModuleIR, Type } from "../src/core/ir.ts";
import { relativeSpecifier } from "../src/core/paths.ts";
import {
  allExprs,
  assertValidProject,
  COMPANION_FILES,
  emitExamples,
  emitFiles,
  emittedText,
  FIXTURES,
  listFixtures,
  loweredModule,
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
service Files { open(): { read: () ~> Text, close: () ~> void } }
export const load = (): Text with Files.open ~>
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
export const m = (xs: Int[]): Int[] fails Stop with Probe.step ~> map(xs, (n) ~> Probe.step(n))
export const f = (xs: Int[]): Int[] with Probe.keep ~> filter(xs, (n) ~> Probe.keep(n))
export const g = (xs: Int[]): Int fails Stop with Probe.step ~> fold(xs, 0, (a, n) ~> a + Probe.step(n))
export const h = (xs: Int[]): Int[] => map(xs, (n) => n + 1)
type Int = int
type Flag = boolean
`);
  assertStringIncludes(output, "Effect.forEach(xs, (n: Int) =>");
  // `deno fmt` keeps the arrow on one line and breaks the second call (F58).
  assertStringIncludes(
    output,
    "  Effect.filter<Int, never, Probe>((n: Int) => Probe.use(($s) => $s.keep(n)))(\n    xs,\n  );\n",
  );
  // `deno fmt` keeps this layout and the layout with the reducer beside the
  // call. It changes the second one in other modules (F39).
  assertStringIncludes(
    output,
    "Effect.reduce(\n    xs,\n    () => 0,\n    (a: Int, n: Int) =>\n",
  );
  assertStringIncludes(output, "xs.map((n) => $int(n + 1))");
});

Deno.test("bounded map passes the concurrency literal to Effect.forEach", () => {
  const output = oneModule(
    `const f = (): Int[] ~> map([1, 2], (n) => n + 1, { concurrency: 2 })\ntype Int = int`,
  );
  assertStringIncludes(output, "Effect.forEach([1, 2]");
  assertStringIncludes(output, "concurrency: 2");
});

Deno.test("unbounded map passes its literal to Effect.forEach", () => {
  const output = oneModule(
    'const f = (): Int[] ~> map([1, 2], (n) => n + 1, { concurrency: "unbounded" })\ntype Int = int',
  );
  assertStringIncludes(output, "Effect.forEach([1, 2]");
  assertStringIncludes(output, 'concurrency: "unbounded"');
});

const RESERVE_HEAD = `type Int = int
service Ssss {
  reserve(sku: Int, qty: Int): Int
}
type Tttttttttttttttttttt = { sku: Int, qty: Int }
`;

Deno.test("a map with options whose arrow does not fit beside the call puts each argument on a line of its own like deno fmt (F39)", () => {
  const output = oneModule(
    `${RESERVE_HEAD}export const go = (items: Tttttttttttttttttttt[]): Int with Ssss.reserve ~> {
  map(items, (item) ~> Ssss.reserve(item.sku, item.qty), { concurrency: "unbounded" })
  1
}
`,
  );
  assertStringIncludes(
    output,
    '    yield* Effect.forEach(\n      items,\n      (item: Tttttttttttttttttttt) =>\n        Ssss.use(($s) => $s.reserve(item.sku, item.qty)),\n      { concurrency: "unbounded" },\n    );\n',
  );
});

Deno.test("a map with options whose binding cannot hold Effect.forEach( breaks before the dot like deno fmt (F39)", () => {
  const output = oneModule(
    `${RESERVE_HEAD}export const go = (items: Tttttttttttttttttttt[]): Int with Ssss.reserve ~> {
  const rrrrrrrrrrrrrrrrrrrrrrrrrrrr = map(items, (item) => item.qty + 1, { concurrency: "unbounded" })
  1
}
`,
  );
  assertStringIncludes(
    output,
    '    const rrrrrrrrrrrrrrrrrrrrrrrrrrrr: ReadonlyArray<Int> = yield* Effect\n      .forEach(\n        items,\n        (item: Tttttttttttttttttttt) => Effect.succeed($int(item.qty + 1)),\n        { concurrency: "unbounded" },\n      );\n',
  );
});

Deno.test("an effectful fold puts each argument on a line of its own like deno fmt (F39)", () => {
  const output = oneModule(
    `${RESERVE_HEAD}export const go = (items: Tttttttttttttttttttt[]): Int with Ssss.reserve ~> fold(items, 0, (acc: Int, item: Tttttttttttttttttttt): Int ~> {
  Ssss.reserve(item.sku, item.qty)
  acc + item.qty
})
`,
  );
  assertStringIncludes(
    output,
    "  Effect.reduce(\n    items,\n    () => 0,\n    (acc: Int, item: Tttttttttttttttttttt) =>\n      Effect.gen(function* () {\n",
  );
});

const KEEP_HEAD = `type Int = int
type Flag = boolean
service Ssss {
  keep(sku: Int, qty: Int): Flag
}
type Tttt = { sku: Int, qty: Int }
`;

Deno.test("an effectful filter moves ) below an arrow body that moves down like deno fmt (F58)", () => {
  const output = oneModule(
    `${KEEP_HEAD}export const go = (items: Tttt[]): Int with Ssss.keep ~> {
  filter(items, (item: Tttt): Flag ~> Ssss.keep(item.sku, item.qty))
  1
}
`,
  );
  assertStringIncludes(
    output,
    "    yield* Effect.filter<Tttt, never, Ssss>((item: Tttt) =>\n      Ssss.use(($s) => $s.keep(item.sku, item.qty))\n    )(items);\n",
  );
});

Deno.test("an effectful filter whose binding cannot hold Effect.filter< breaks before the dot like deno fmt (F58)", () => {
  const output = oneModule(
    `${KEEP_HEAD}export const go = (items: Tttt[]): Int with Ssss.keep ~> {
  const rrrrrrrrrrrrrrrrrrrrrrrrrrrrrr = filter(items, (item: Tttt): Flag ~> Ssss.keep(item.sku, item.qty))
  1
}
`,
  );
  assertStringIncludes(
    output,
    "    const rrrrrrrrrrrrrrrrrrrrrrrrrrrrrr: ReadonlyArray<Tttt> = yield* Effect\n      .filter<\n        Tttt,\n        never,\n        Ssss\n      >((item: Tttt) => Ssss.use(($s) => $s.keep(item.sku, item.qty)))(items);\n",
  );
});

Deno.test("an effectful filter with a block body moves below a broken result type like deno fmt (F48)", () => {
  const output = oneModule(
    `${KEEP_HEAD}export const go = (items: Tttt[]): Tttt[] with Ssss.keep ~> filter(items, (item: Tttt): Flag ~> {
    const z = Ssss.keep(item.sku, item.qty)
    z
  })
`,
  );
  assertStringIncludes(
    output,
    "> =>\n  Effect.filter<Tttt, never, Ssss>((item: Tttt) =>\n    Effect.gen(function* () {\n",
  );
});

Deno.test("a stream map with a block arrow moves below a broken result type like deno fmt (F48)", () => {
  const output = oneModule(
    `type Int = int
export const run = (source: Stream<Int>, other: Int): Stream<Int> =>
  map(source, (s) => {
    const t = s + other
    t * 2
  })
`,
  );
  assertStringIncludes(
    output,
    "> =>\n  Stream.map(source, (s) => {\n    const t: Int = $int(s + other);\n",
  );
});

Deno.test("a match with a broken object argument moves below a broken parameter list like deno fmt (F48)", () => {
  const output = oneModule(
    `type Int = int
export const pick = (o: Option<Int>, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Int =>
  match o { Some(v) => { const w = v + 1
 w * 2 }, None => aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa }
`,
  );
  assertStringIncludes(
    output,
    "): Int =>\n  Option.match(o, {\n    onNone: () => aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n",
  );
});

Deno.test("all emits heterogeneous Effect collections", () => {
  const output = oneModule(`
type Int = int
type Text = string
type Jobs = [Effect<Int>, Effect<Text>]
const jobs: Jobs = [defer(1), defer("ok")]
export const tuple = (): [Int, Text] ~> all(jobs, { concurrency: "unbounded" })
export const record = (): { number: Int, text: Text } ~>
  all({ number: 1, text: "ok" }, { concurrency: 2 })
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
export const main = (): Int ~> scoped({
  forkScoped(1)
  2
})
`);
  assertStringIncludes(output, "Effect.scoped(");
  assertStringIncludes(output, "Effect.forkScoped(");
});

Deno.test("stream operations emit the Effect 4 Stream and Sink APIs", () => {
  const output = oneModule(`
service Source { next(state: Int): Option<[Int, Int]> }
service Consumer { accept(value: Int): void }
const source = unfold(0, (state) ~> Source.next(state))
const mapped = map(source, (value) => value + 1, { concurrency: 2 })
const sink = sinkForEach((value: Int) ~> Consumer.accept(value))
export const main = (): void with Source.next | Consumer.accept ~> runStream(mapped, sink)
type Int = int
`);
  assertStringIncludes(output, "Stream.unfold(");
  assertStringIncludes(output, "Option.getOrUndefined");
  assertStringIncludes(output, "Stream.mapEffect(");
  assertStringIncludes(output, "Sink.forEach(");
  assertStringIncludes(output, "Stream.run(mapped, sink)");
});

Deno.test("map on a Stream with a pure callback emits pure Stream.map with a changed element type", () => {
  const output = oneModule(`
type Int = int
type Bool = boolean
service Source { next(state: Int): Option<[Int, Int]> }
const source = unfold(0, (state) ~> Source.next(state))
export const mapped: Stream<Bool, never, Source.next> =
  map(source, (n) => n < 3)
`);
  assertStringIncludes(output, "Stream.map(");
  assertStringIncludes(output, ") => n < 3");
  assertStringIncludes(output, "Stream.Stream<Bool, never, Source>");
});

Deno.test("map on a Stream with a pure callback and a concurrency option stays Stream.mapEffect", () => {
  const output = oneModule(`
type Int = int
type Bool = boolean
service Source { next(state: Int): Option<[Int, Int]> }
const source = unfold(0, (state) ~> Source.next(state))
export const mapped: Stream<Bool, never, Source.next> =
  map(source, (n) => n < 3, { concurrency: 2 })
`);
  assertStringIncludes(output, "Stream.mapEffect(");
});

Deno.test("buffered streams emit bounded suspending buffers", () => {
  const output = oneModule(`
service Source { next(state: Int): Option<[Int, Int]> }
service Consumer { accept(value: Int): void }
const first = unfold(0, (state) ~> Source.next(state))
const buffered = bufferStream(first, { capacity: 2 })
const sink = sinkForEach((value: Int) ~> Consumer.accept(value))
export const main = (): void with Source.next | Consumer.accept ~> runStream(buffered, sink)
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
const source = unfold(0, (n) ~> Source.next(n))
const mapped = map(source, (n) ~> Worker.work(n), { concurrency: 2 })
`);
  assertStringIncludes(output, "Stream.mapEffect(");
  assertStringIncludes(output, "{ concurrency: 2 }");
});

Deno.test("a source race emits Effect.race", () => {
  const output = oneModule(`
type Int = int
export const choose = (): Int ~>
  race(1, 2)
`);
  assertStringIncludes(output, "Effect.race(");
  assertStringIncludes(output, "Effect.suspend(");
});

Deno.test("reference operations emit Effect 4 SynchronizedRef methods", () => {
  const output = oneModule(`
type Int = int
export const count = (): Int ~> {
  const ref = makeRef(0)
  updateRef(ref, (n) => n + 1)
  setRef(ref, 3)
  getRef(ref)
}
`);
  assertStringIncludes(output, "yield* SynchronizedRef\n      .make(0);");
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
export const bump = (ref: Ref<Int>): void fails Stop with S.step ~>
  updateRef(ref, (n) ~> S.step(n))
`);
  assertStringIncludes(output, "SynchronizedRef.updateEffect(ref, ");
  assertStringIncludes(output, "SynchronizedRef.SynchronizedRef<Int>");
});

Deno.test("source Layers emit service acquisition and merge", () => {
  const output = oneModule(`
service First { one(): Int }
service Second { two(): Int }
const first = layer(First, { one: () => 1 })
const second = layer(Second, { two: () => 2 })
export const both: Layer<First | Second> = mergeLayers(first, second)
export const main = (): Int with First.one | Second.two ~> First.one() + Second.two()
type Int = int
`);
  assertStringIncludes(output, "Layer.effect(");
  assertStringIncludes(output, "Layer.merge(first, second)");
  assertEquals(output.includes("Effect.provide("), false);
});

Deno.test("defer stores an Effect and run executes it in an effect function", () => {
  const output = oneModule(`
error Stop = {}
service Counter { next(): Int fails Stop }
export const make = (): Effect<Int, Stop, Counter.next> =>
  defer(Counter.next())
export const twice = (stored: Effect<Int, Stop, Counter.next>): Int fails Stop with Counter.next ~> {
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
export service Jobs { readonly next(): Int fails Stop }
export const policy: RetrySchedule<Stop> = retrySchedule((error: Stop, attempt: Int): Option<Duration> =>
  if (attempt < 2) { Some(0ms) } else { None })
export const run = (): Int fails Stop with Jobs.next ~> retry(Jobs.next(), { schedule: policy })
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
export const make = (n: Int): Outer => ({ inner: { n: n } })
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
      "export const live: Layer<S> = L",
      "export const g = (): Int with S.f ~> S.f()",
      "",
    ].join("\n"),
  }, ["s.eff", "sub/m.eff"]);
  const text = emitted.get("sub/m")?.text ?? "";
  assertEquals(emitted.get("sub/m")?.path, "sub/m.ts");
  assertStringIncludes(text, 'from "../s.ts";');
  assertStringIncludes(text, 'import { L } from "../impl/live.ts";');
  assertStringIncludes(text, "const L$host: Layer.Layer<S> = L;");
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
      'import { Conn, Db } from "host:db"\nexport const openIt = (): Conn with Db.open ~> Db.open()\n',
    "main.eff":
      'import { openIt } from "./lib.eff"\nconst twice = () ~> {\n  const c = openIt()\n  c\n}\n',
  }, ["main.eff"]).get("main")?.text ?? "";
  assertStringIncludes(text, "const c: Conn = yield* openIt();");
  assertStringIncludes(text, 'import { type Conn } from "./adapter.ts";');
  assertEquals(text.includes("host.effi.ts"), false);
});

Deno.test("a service call with a data result checks it, with one check constant for each method", () => {
  const { text, start, end } = hostChecksMain();
  // The helper and the check constants come once, before the functions.
  assertEquals(text.split("const $hostCheck = ").length - 1, 1);
  for (
    const line of [
      'const Rows$get = $hostCheck(Entry, "Rows.get");',
      'const Rows$find = $hostCheck(Schema.Option(Row), "Rows.find");',
      'const Rows$list = $hostCheck(Schema.Array(Entry), "Rows.list");',
      'const Rows$watch = $hostCheck(Entry, "Rows.watch");',
      "Schema.Struct({ count: Count, first: Row }),",
      'const Auth$token = $hostCheck(Token, "Auth.token");',
    ]
  ) assertStringIncludes(text, line);
  assertEquals(text.split("= $hostCheck(").length - 1, 6);
  assert(
    indexOfOrFail(text, "const $hostCheck = ") <
      indexOfOrFail(text, "const Rows$get = "),
  );
  assert(
    indexOfOrFail(text, "const Auth$token = ") <
      indexOfOrFail(text, "export const get = "),
  );
  // The provider import is a plain alias. Each call maps its result through the check.
  assertEquals(
    text.slice(start, end),
    "const RowsLive$host: Layer.Layer<Pings | Rows, Boom, Clock> = RowsLive;",
  );
  assertEquals(text.includes("Layer.mergeAll("), false);
  assertEquals(text.includes("Layer.effect("), false);
  assertStringIncludes(
    text,
    "Effect.map(Rows.use(($s) => $s.get(key, 1)), Rows$get)",
  );
  assertStringIncludes(
    text,
    "Effect.map(Rows.use(($s) => $s.list()), Rows$list)",
  );
  assertStringIncludes(
    text,
    "Effect.map(Rows.use(($s) => $s.watch()), Stream.map(Rows$watch))",
  );
  // A method without a data result has no check.
  assertStringIncludes(text, "Rows.use(($s) => $s.total())");
  assertStringIncludes(text, "Pings.use(($s) => $s.ping())");
  // The helper names the method and the issue, and throws a TypeError.
  assertStringIncludes(text, "throw new TypeError(");
  assertStringIncludes(text, "host value of ${label} does not match its type");
});

Deno.test("a service call whose data type comes from its host interface is checked against the companion module", () => {
  const { text } = hostChecksMain();
  assertStringIncludes(
    text,
    "const AuthLive$host: Layer.Layer<Auth> = AuthLive;",
  );
  assertStringIncludes(
    text,
    "Effect.map(Auth.use(($s) => $s.token()), Auth$token)",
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
    'export const Rows$get = (): Text => "y"\n';
  const text = emitFiles(files, ["main.eff"]).get("main")?.text ?? "";
  assertStringIncludes(text, "const $hostCheck$1 = <T>(");
  assertStringIncludes(text, "const Rows$get$1 = $hostCheck$1(Entry,");
  assertStringIncludes(text, "Rows.use(($s) => $s.get(key, 1)), Rows$get$1)");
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
    "type F = (x: int) ~> int\nexport const f = (n: Int): F => (x) => x\ntype Int = int\n",
  );
  assertStringIncludes(
    short,
    "export const f = (n: Int): F => (x: number) => Effect.succeed(x);",
  );
});

Deno.test("a closure chain with a wide head keeps its first head after the equals sign when that head fits there", () => {
  const output = oneModule(
    "export type Int = int\nexport const read = (n: Int): Int => {\n  const nnnnnnnnnnnnnnnnnnnnnnnnnnn = (a: Int) => (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int) => a + n\n  nnnnnnnnnnnnnnnnnnnnnnnnnnn(n)(n)\n}\n",
  );
  assertStringIncludes(
    output,
    "  const nnnnnnnnnnnnnnnnnnnnnnnnnnn: (a: Int) => (a: Int) => Int = (a: Int) =>\n  (\n    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int,\n  ) => $int(a + n);\n",
  );
});

Deno.test("a closure chain with a wide head moves the heads below the equals sign when the first head does not fit", () => {
  const output = oneModule(
    "export type Int = int\nexport const read = (n: Int): Int => {\n  const nnnnnnnnnnnnnnnnnnnnnnnnnnnn = (a: Int) => (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int) => a + n\n  nnnnnnnnnnnnnnnnnnnnnnnnnnnn(n)(n)\n}\n",
  );
  assertStringIncludes(
    output,
    "  const nnnnnnnnnnnnnnnnnnnnnnnnnnnn: (a: Int) => (a: Int) => Int =\n    (a: Int) =>\n    (\n      aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int,\n    ) => $int(a + n);\n",
  );
});

Deno.test("a closure chain counts the open brace of an object body when it decides that a head is wide", () => {
  // A head of 63 characters fits with `({`, so no head is wide.
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const sum = (a: Int) => (c: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => ({ left: a, right: n })\n  sum(n)(n)(n).left\n}\n",
    ),
    "    (c: Int) =>\n    (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => ({\n      left: a,\n      right: n,\n    });\n",
  );
  // One more character makes the head wide, so its list breaks.
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const sum = (a: Int) => (c: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => ({ left: a, right: n })\n  sum(n)(n)(n).left\n}\n",
    ),
    "    (c: Int) =>\n    (\n      bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int,\n    ) => ({ left: a, right: n });\n",
  );
});

Deno.test("a closure chain counts the open brace of a block body only after its last head", () => {
  // The head of 65 characters is wide only with ` {`, and the first head fits after `=`.
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const s = (a: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => {\n    const v = a + n\n    v\n  }\n  s(n)(n)\n}\n",
    ),
    "  const s: (a: Int) => (a: Int) => Int = (a: Int) =>\n  (\n    bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int,\n  ) => {\n",
  );
});

Deno.test("a closure chain breaks the list of its last head when the heads fit on a line and its object brace does not, like deno fmt", () => {
  // The heads fit below the equals sign, and ` ({` does not fit after them.
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const s = (a: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => (c: Int) => ({ left: a, right: n })\n  s(n)(n)(n).left\n}\n",
    ),
    "  const s: (\n    a: Int,\n  ) => (a: Int) => (a: Int) => { readonly left: Int; readonly right: Int } =\n    (a: Int) =>\n    (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) =>\n    (\n      c: Int,\n    ) => ({ left: a, right: n });\n",
  );
});

Deno.test("a closure chain of two heads breaks the list of its last head below the equals sign like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const s = (a: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => ({ left: a, right: n })\n  s(n)(n).left\n}\n",
    ),
    "  const s: (a: Int) => (a: Int) => { readonly left: Int; readonly right: Int } =\n    (a: Int) =>\n    (\n      bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int,\n    ) => ({ left: a, right: n });\n",
  );
});

Deno.test("a closure chain breaks the list of its last head when the heads fit on a line and its block brace does not, like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const s = (a: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => (c: Int) => {\n    const v = a + n\n    v\n  }\n  s(n)(n)(n)\n}\n",
    ),
    "  const s: (a: Int) => (a: Int) => (a: Int) => Int =\n    (a: Int) =>\n    (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) =>\n    (\n      c: Int,\n    ) => {\n      const v: Int = $int(a + n);\n      return v;\n    };\n",
  );
});

Deno.test("a closure chain in a call argument breaks the list of its last head when the heads fit on a line and its brace does not, like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nconst read = (xs: Int[]) => xs |> map((a: Int) => (c: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => ({ left: a, right: a }))\n",
    ),
    "  return $p1.map(\n    (a) =>\n    (c: Int) =>\n    (\n      bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int,\n    ) => ({ left: a, right: a }),\n  );\n",
  );
});

Deno.test("a closure chain moves a last head without parameters to a line of its own when its object brace does not fit, like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const s = (a: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => () => ({ left: a, right: n })\n  s(n)(n)().left\n}\n",
    ),
    "  ) => (a: Int) => () => { readonly left: Int; readonly right: Int } =\n    (a: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) =>\n    () => ({ left: a, right: n });\n",
  );
});

Deno.test("a closure chain in a call argument moves a last head without parameters to a line of its own like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nconst read = (xs: Int[]) => xs |> map((a: Int) => (c: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => () => ({ left: a, right: a }))\n",
    ),
    "  return $p1.map(\n    (a) => (c: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) =>\n    () => ({ left: a, right: a }),\n  );\n",
  );
});

Deno.test("a local closure of one head keeps its head beside the equals sign and breaks its parameter list like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const s = (b: Int) => ({ left: b, right: n })\n  s(n).left\n}\n",
    ),
    "  const s: (a: Int) => { readonly left: Int; readonly right: Int } = (\n    b: Int,\n  ) => ({ left: b, right: n });\n",
  );
});

Deno.test("a local closure of one head follows the last line of a broken type annotation like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const nnnnnnnnnnnnnnnnnnnn = (b: Int) => ({ left: b, right: n })\n  nnnnnnnnnnnnnnnnnnnn(n).left\n}\n",
    ),
    "  const nnnnnnnnnnnnnnnnnnnn: (a: Int) => {\n    readonly left: Int;\n    readonly right: Int;\n  } = (b: Int) => ({ left: b, right: n });\n",
  );
});

Deno.test("a local closure of one head with a long parameter breaks its parameter list beside the equals sign like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const s = (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb + n\n  s(n)\n}\n",
    ),
    "  const s: (a: Int) => Int = (\n    bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int,\n  ) => $int(bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb + n);\n",
  );
});

/** A ref update whose function lifts a pure function result. The emitter binds it as a call of a chain of two arrows. */
const liftedUpdate = (name: string): string =>
  `type Int = int\nservice Ccccc { tick(n: Int): Int }\ntype PureFn = () => Int\ntype ${name} = () ~> Int with Ccccc.tick\nconst pureFn = (): Int => 1\nconst effFn = (): Int with Ccccc.tick ~> Ccccc.tick(0)\nconst getNextFn = (): ((f: ${name}) => PureFn) with Ccccc.tick ~> {\n  Ccccc.tick(3)\n  (_) => pureFn\n}\nexport const upd = (): void with Ccccc.tick ~> {\n  const r = makeRef(effFn)\n  updateRef(r, getNextFn())\n}\n`;

Deno.test("a called arrow chain after a broken type moves below the equals sign when it fits there like deno fmt (F27)", () => {
  assertStringIncludes(
    oneModule(liftedUpdate("Effffffffffffffffffffffffffffffffffffffff")),
    "      const $t0: (\n        a: Effffffffffffffffffffffffffffffffffffffff,\n      ) => () => Effect.Effect<Int, never, Ccccc> =\n        (($t1) => ($t2: Effffffffffffffffffffffffffffffffffffffff) => {\n          const $t3 = $t1($t2);\n          return () => Effect.succeed($t3());\n        })(yield* getNextFn());\n",
  );
});

Deno.test("a called arrow chain whose heads fit on lines of their own moves below the equals sign like deno fmt (F26)", () => {
  assertStringIncludes(
    oneModule(
      liftedUpdate(
        "Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      ),
    ),
    "      const $t0: (\n        a: Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,\n      ) => () => Effect.Effect<Int, never, Ccccc> =\n        (($t1) =>\n        ($t2: Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffff) => {\n          const $t3 = $t1($t2);\n          return () => Effect.succeed($t3());\n        })(yield* getNextFn());\n",
  );
});

Deno.test("a lifted parameter whose type does not fit moves the type below its name like deno fmt (F26)", () => {
  assertStringIncludes(
    oneModule(
      liftedUpdate(
        "Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      ),
    ),
    "      const $t0: (\n        a: Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,\n      ) => () => Effect.Effect<Int, never, Ccccc> = (($t1) =>\n      (\n        $t2:\n          Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,\n      ) => {\n        const $t3 = $t1($t2);\n        return () => Effect.succeed($t3());\n      })(yield* getNextFn());\n",
  );
});

Deno.test("a parameter of two letters moves a type that does not fit below its name, and a parameter of one letter keeps it, like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\ntype Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff = { v: Int }\nexport const read = (n: Int): Int => {\n  const s = (ab: Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff) => ab.v + n\n  s({ v: n })\n}\n",
    ),
    "  const s: (\n    a: Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,\n  ) => Int = (\n    ab:\n      Efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,\n  ) => $int(ab.v + n);\n",
  );
});

Deno.test("a parameter of one letter keeps a type that does not fit on its line like deno fmt", () => {
  assertStringIncludes(
    oneModule(
      liftedUpdate(
        "Effffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      ),
    ),
    "      const $t0: (\n        a: Effffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,\n      ) => () => Effect.Effect<Int, never, Ccccc> = (($t1) =>\n      (\n        $t2:\n          Effffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,\n      ) => {\n",
  );
});

/** An exported alias of a function type with no parameters, and a function that calls it. */
const functionAlias = (name: string): string =>
  `type Int = int\nservice Ccccc { tick(n: Int): Int }\nexport type ${name} = () ~> Int with Ccccc.tick\nexport const f = (g: ${name}): Int with Ccccc.tick ~> g()\n`;

Deno.test("a function type whose result does not fit after the arrow moves the result below the arrow like deno fmt (F29)", () => {
  assertStringIncludes(
    oneModule(
      functionAlias("Effffffffffffffffffffffffffffffffffffffffffffffffff"),
    ),
    "export type Effffffffffffffffffffffffffffffffffffffffffffffffff = () =>\n  Effect.Effect<Int, never, Ccccc>;\n",
  );
});

Deno.test("a type alias whose arrow does not fit beside the equals sign moves the function type below it like deno fmt (F29)", () => {
  assertStringIncludes(
    oneModule(
      functionAlias(
        "Effffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      ),
    ),
    "export type Effffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff =\n  () => Effect.Effect<Int, never, Ccccc>;\n",
  );
});

Deno.test("a computed sleep duration puts each statement of its suspended block on a line of its own like deno fmt (F28)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport const wait = (n: Int): Int ~> {\n  sleep(10ms / n)\n  n\n}\n",
    ),
    '    yield* Effect.suspend(() => {\n      const $t0: number = $div(10, n);\n      if ($t0 < 0) throw new RangeError("negative duration");\n      return Effect.sleep($t0);\n    });\n',
  );
});

Deno.test("a randomInt guard that does not fit on its line gets braces like deno fmt (F28)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport const pick = (n: Int): Int ~> randomInt(n, n * 2)\n",
    ),
    '  Effect.suspend(() => {\n    const $t0: number = n;\n    const $t1: number = $int(n * 2);\n    if (!($t1 > $t0)) {\n      throw new RangeError("randomInt needs max greater than min");\n    }\n    return Random.nextIntBetween($t0, $t1, { halfOpen: true });\n  });\n',
  );
});

Deno.test("a call argument before the last that spans lines puts each argument on a line of its own like deno fmt (F32)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nconst make = (v: Int): Int ~> { sleep(1ms)\n  v }\nexport const run = (n: Int): Int ~> {\n  retry({ const a = make(n)\n make(a) }, { times: 2 })\n}\n",
    ),
    "    return yield* Effect.retry(\n      Effect.suspend(() =>\n        Effect.gen(function* () {\n          const a: Int = yield* make(n);\n          return yield* make(a);\n        })\n      ),\n      { times: 2 },\n    );\n",
  );
});

Deno.test("a function type with no parameters moves a result without parameters below its arrow like deno fmt (F29)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nservice Ccccc { tick(n: Int): Int }\nexport type Effffffffffffffffffffffffffffffffffffffffffffffffffffffffff = () => () ~> Int with Ccccc.tick\nexport const f = (g: Effffffffffffffffffffffffffffffffffffffffffffffffffffffffff): Int => 1\n",
    ),
    "export type Effffffffffffffffffffffffffffffffffffffffffffffffffffffffff = () =>\n  () => Effect.Effect<Int, never, Ccccc>;\n",
  );
});

Deno.test("a function type with no parameters keeps its arrow and breaks the parameters of a curried result like deno fmt (F29)", () => {
  assertStringIncludes(
    oneModule(
      "export type Int = int\nexport const read = (n: Int): Int => {\n  const nnn = () => (a: Int) => (bbbbbbbbbbbbbbbbbbbbbb: Int) => ({ left: a, right: n })\n  nnn()(n)(n).left\n}\n",
    ),
    "  const nnn: () => (\n    a: Int,\n  ) => (a: Int) => { readonly left: Int; readonly right: Int } =\n",
  );
});

Deno.test("a function result type that does not fit after its broken parameters breaks its type argument like deno fmt (F33)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nerror Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee = { code: Int }\nexport const pick = (a: Int, b: Int): Option<Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee> => None\n",
    ),
    "export const pick = (\n  a: Int,\n  b: Int,\n): Option.Option<\n  Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\n> => Option.none();\n",
  );
});

Deno.test("a function result type without parameters breaks its type argument beside the equals sign like deno fmt (F33)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nerror Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee = { code: Int }\nexport const pick = (): Option<Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee> => None\n",
    ),
    "export const pick = (): Option.Option<\n  Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\n> => Option.none();\n",
  );
});

Deno.test("an option inside an effect result type breaks its type argument when it does not fit like deno fmt (F33)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nerror Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee = { code: Int }\nexport const pick = (a: Int, b: Int): Option<Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee> ~> { sleep(1ms)\n  None }\n",
    ),
    "export const pick = (a: Int, b: Int): Effect.Effect<\n  Option.Option<\n    Eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\n  >\n> =>\n  Effect.gen(function* () {\n",
  );
});

/** The fixture that has Schema types with metadata, with `D` renamed to `decoded`. */
function metadataSchemaSource(decoded: string): string {
  const fixture = listFixtures("emit", /^schema-constructor-fields\.eff$/)[0];
  const lines = fixture.text.split("\n");
  const end = lines.findIndex((l) => l.startsWith("const child")) + 2;
  return lines.slice(0, end).join("\n").replaceAll(/\bD\b/g, decoded) + `
export const viaResult = (): Schema<${decoded}, E, Read.parse, Write.print, M> => child
export const viaBinding = (): Int => {
  const inner: Schema<${decoded}, E, Read.parse, Write.print, M> = child
  1
}
export const optionalField: SchemaOptionalConstructorDefault<${decoded}, E, Read.parse, Write.print, M> =
  schemaConstructorDefault(schemaOptionalKey(child), (): M => ({}))
`;
}

Deno.test("a Schema type with metadata in a type argument hugs its record when the first line fits like deno fmt (F35)", () => {
  assertStringIncludes(
    oneModule(metadataSchemaSource("D")),
    '} = Schema.make<\n  (Schema.Codec<D, E, Read, Write> & {\n    readonly "~type.make.in": M;\n    readonly "~type.optionality": "optional";\n    readonly "~encoded.optionality": "optional";\n    readonly "~type.constructor.default": "with-default";\n  })\n>(\n  Schema.make<',
  );
});

Deno.test("a Schema type with metadata in a type argument puts each member on a line when the first line does not fit like deno fmt (F35)", () => {
  assertStringIncludes(
    oneModule(metadataSchemaSource("D")),
    '} = Schema.make<\n  (\n    & Schema.Codec<\n      { readonly score: Int },\n      { readonly score: Text },\n      Read,\n      Write\n    >\n    & {\n      readonly "~type.make.in": { readonly score?: Int };\n',
  );
});

Deno.test("a constructor default type argument puts each member on a line and hugs a parenthesized member like deno fmt (F35)", () => {
  assertStringIncludes(
    oneModule(metadataSchemaSource("D")),
    '>(\n  Schema.make<\n    (\n      & (Schema.Codec<D, E, Read, Write> & {\n        readonly "~type.make.in": M;\n        readonly "~type.optionality": "optional";\n        readonly "~encoded.optionality": "optional";\n        readonly "~type.constructor.default": "no-default";\n      })\n      & { readonly "~type.make.in": M }\n      & Schema.WithoutConstructorDefault\n    )\n  >(\n',
  );
});

Deno.test("a Schema result type with metadata drops its parentheses and hugs its record like deno fmt (F35)", () => {
  assertStringIncludes(
    oneModule(metadataSchemaSource("D")),
    'export const viaResult = (): Schema.Codec<D, E, Read, Write> & {\n  readonly "~type.make.in": M;\n  readonly "~type.optionality": "required";\n  readonly "~encoded.optionality": "required";\n  readonly "~type.constructor.default": "no-default";\n} => child;\n',
  );
});

Deno.test("a Schema result type with metadata puts each member on a line below the colon when the first line does not fit like deno fmt (F35)", () => {
  assertStringIncludes(
    oneModule(metadataSchemaSource("Dddddddddddddddddddddddddddddddddddddd")),
    'export const viaResult = ():\n  & Schema.Codec<Dddddddddddddddddddddddddddddddddddddd, E, Read, Write>\n  & {\n    readonly "~type.make.in": M;\n    readonly "~type.optionality": "required";\n    readonly "~encoded.optionality": "required";\n    readonly "~type.constructor.default": "no-default";\n  } => child;\n',
  );
});

Deno.test("a Schema binding type with metadata puts each member on a line below the colon when the first line does not fit like deno fmt (F35)", () => {
  assertStringIncludes(
    oneModule(metadataSchemaSource("Dddddddddddddddddddddddddddddddddddddd")),
    '  const inner:\n    & Schema.Codec<Dddddddddddddddddddddddddddddddddddddd, E, Read, Write>\n    & {\n      readonly "~type.make.in": M;\n      readonly "~type.optionality": "required";\n      readonly "~encoded.optionality": "required";\n      readonly "~type.constructor.default": "no-default";\n    } = child;\n',
  );
});

Deno.test("a Schema type alias with metadata puts each member on a line below the equals sign when the first line does not fit like deno fmt (F35)", () => {
  assertStringIncludes(
    emittedText(`type Ttttttt = string
type EncodedOnly = SchemaEncodedOptional<Option<Ttttttt>, Ttttttt>
`),
    'type EncodedOnly =\n  & Schema.Codec<Option.Option<Ttttttt>, Ttttttt, never, never>\n  & {\n    readonly "~type.make.in": Option.Option<Ttttttt>;\n    readonly "~type.optionality": "required";\n    readonly "~encoded.optionality": "optional";\n    readonly "~type.constructor.default": "no-default";\n  };\n',
  );
});

Deno.test("a make input type that does not fit with its semicolon breaks its brackets like deno fmt (F35)", () => {
  assertStringIncludes(
    emittedText(`type Ttttttttttttttttttttttttttttttttttt = string
type EncodedOnly = SchemaEncodedOptional<Option<Ttttttttttttttttttttttttttttttttttt>, Ttttttttttttttttttttttttttttttttttt>
`),
    '  & {\n    readonly "~type.make.in": Option.Option<\n      Ttttttttttttttttttttttttttttttttttt\n    >;\n    readonly "~type.optionality": "required";\n',
  );
});

Deno.test("a make input type that does not fit beside its label moves below the label like deno fmt (F35)", () => {
  assertStringIncludes(
    emittedText(
      `type Tttttttttttttttttttttttttttttttttttttttttttttttttt = string
type Exact = SchemaOptional<Tttttttttttttttttttttttttttttttttttttttttttttttttt>
`,
    ),
    '  & {\n    readonly "~type.make.in":\n      Tttttttttttttttttttttttttttttttttttttttttttttttttt;\n    readonly "~type.optionality": "optional";\n',
  );
});

Deno.test("a codec type argument that does not fit with its comma breaks its brackets like deno fmt (F35)", () => {
  assertStringIncludes(
    emittedText(
      `type Ttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt = string
type EncodedOnly = SchemaEncodedOptional<Option<Ttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt>, Ttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt>
`,
    ),
    "  & Schema.Codec<\n    Option.Option<\n      Ttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt\n    >,\n    Ttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt,\n",
  );
});

Deno.test("a value after a Schema binding type with a member on each line keeps the indentation of the type like deno fmt (F35)", () => {
  assertStringIncludes(
    oneModule(metadataSchemaSource("Dddddddddddddddddddddddddddddddddddddd")),
    'export const optionalField:\n  & Schema.Codec<Dddddddddddddddddddddddddddddddddddddd, E, Read, Write>\n  & {\n    readonly "~type.make.in": M;\n    readonly "~type.optionality": "optional";\n    readonly "~encoded.optionality": "optional";\n    readonly "~type.constructor.default": "with-default";\n  } = Schema.make<\n    (Schema.Codec<Dddddddddddddddddddddddddddddddddddddd, E, Read, Write> & {\n      readonly "~type.make.in": M;\n      readonly "~type.optionality": "optional";\n      readonly "~encoded.optionality": "optional";\n      readonly "~type.constructor.default": "with-default";\n    })\n  >(',
  );
});

Deno.test("a Schema view argument that spans lines and a constructor default pipe break their arguments like deno fmt (F57)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nconst integer: Schema<Int> = schema()\nconst field = schemaStruct({ score: schemaConstructorDefault(integer, (): Int => 4) })\n",
    ),
    '  >(\n    Schema.Struct({\n      score: Schema.make<\n        (Schema.Codec<Int, Int, never, never> & {\n          readonly "~type.make.in": Int;\n          readonly "~type.optionality": "required";\n          readonly "~encoded.optionality": "required";\n          readonly "~type.constructor.default": "with-default";\n        })\n      >(\n        Schema.make<\n          (\n            & Schema.Codec<Int, Int, never, never>\n            & { readonly "~type.make.in": Int }\n            & Schema.WithoutConstructorDefault\n          )\n        >(integer.ast).pipe(\n          Schema.withConstructorDefault(Effect.sync(() => (() => 4)())),\n        ).ast,\n      ),\n    }).ast,\n  );\n',
  );
});

Deno.test("a null-to-missing key and the optional transformations break their calls like deno fmt (F57)", () => {
  assertStringIncludes(
    emittedText(`type Text = string
type Nullable = Text | null
const text: Schema<Text> = schema()
const collapsed: SchemaOptional<Text, Nullable> = schemaNullToMissingKey(text)
`),
    `  (($t0: Schema.Codec<Text, Text, never, never>) =>
    Schema.optionalKey(Schema.NullOr($t0)).pipe(
      Schema.decodeTo(Schema.optionalKey(Schema.toType($t0)), {
        decode: SchemaGetter.transformOptional(
          Option.filter(($t1) => $t1 !== null),
        ),
        encode: SchemaGetter.transformOptional(($t1) => $t1),
      }),
    ))(text).ast,
`,
  );
  assertStringIncludes(
    emittedText(`type Int = int
const integer: Schema<Int> = schema()
const exact: SchemaOptional<Int> = schemaOptionalKey(integer)
const normalized: SchemaOptional<Int> = schemaOptionalTransform(exact, exact, (value: Option<Int>): Option<Int> => value, (value: Option<Int>): Option<Int> => value)
`),
    `  exact.pipe(
    Schema.decodeTo(exact, {
      decode: SchemaGetter.transformOptional((value: Option.Option<Int>) =>
        value
      ),
      encode: SchemaGetter.transformOptional((value: Option.Option<Int>) =>
        value
      ),
    }),
  ).ast,
`,
  );
  assertStringIncludes(
    emittedText(`type Text = string
const text: Schema<Text> = schema()
const exact: SchemaOptional<Text> = schemaOptionalKey(text)
const required: SchemaDecodedOptional<Text> = schemaOptionalFromRequired(text, exact, (value: Text): Option<Text> => Some(value), (value: Option<Text>): Text => "")
`),
    `  text.pipe(
    Schema.decodeTo(exact, {
      decode: SchemaGetter.transformOptionalEffect(($t0) =>
        Option.isSome($t0)
          ? Effect.sync(() =>
            ((value: Text) => Option.some<Text>(value))($t0.value)
          )
          : Effect.fail(
            new SchemaIssue.InvalidValue({
              message: "required encoded key is missing",
            }),
          )
      ),
      encode: SchemaGetter.transformOptional(($t1) =>
        Option.some(((value: Option.Option<Text>) => "")($t1))
      ),
    }),
  ).ast,
`,
  );
});

Deno.test("a parameter of a Schema type with metadata puts each member on a line below the colon when the first line does not fit like deno fmt (F61)", () => {
  const text = emittedText(`type Int = int
type DecodedTreeWithAVeryLongName = { score: Int }
type EncodedTreeWithAVeryLongNameToo = { score: string }
type MakeInputWithAVeryLongNameAsWell = { score?: Int }
export const describe = (s: Schema<DecodedTreeWithAVeryLongName,EncodedTreeWithAVeryLongNameToo,never,never,MakeInputWithAVeryLongNameAsWell>): Int => 1
export const run = (): Int => {
  const inner = (s: Schema<DecodedTreeWithAVeryLongName,EncodedTreeWithAVeryLongNameToo,never,never,MakeInputWithAVeryLongNameAsWell>): Int => 1
  2
}
`);
  assertStringIncludes(
    text,
    `export const describe = (
  s:
    & Schema.Codec<
      DecodedTreeWithAVeryLongName,
      EncodedTreeWithAVeryLongNameToo,
      never,
      never
    >
    & {
      readonly "~type.make.in": MakeInputWithAVeryLongNameAsWell;
      readonly "~type.optionality": "required";
      readonly "~encoded.optionality": "required";
      readonly "~type.constructor.default": "no-default";
    },
): Int => 1;
`,
  );
  assertStringIncludes(
    text,
    `  const inner: (
    a:
      & Schema.Codec<
        DecodedTreeWithAVeryLongName,
        EncodedTreeWithAVeryLongNameToo,
        never,
        never
      >
      & {
        readonly "~type.make.in": MakeInputWithAVeryLongNameAsWell;
        readonly "~type.optionality": "required";
        readonly "~encoded.optionality": "required";
        readonly "~type.constructor.default": "no-default";
      },
  ) => Int = (
    s:
      & Schema.Codec<
`,
  );
  assertStringIncludes(
    emittedText(`type Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii = int
const integer: Schema<Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii> = schema()
const value = schemaDefaultKey(schemaConstructorDefault(integer, (): Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii => 4), (): Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii => 5, { on: "null" })
`),
    `    ((
      $t1:
        & Schema.Codec<
          Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii,
          Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii,
          never,
          never
        >
        & {
`,
  );
});

Deno.test("a layer method parameter and an unfold state parameter whose type does not fit beside the name move the type below the name like deno fmt (F61)", () => {
  const text = emittedText(`type Int = int
export error Boom = {}
type Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt = int
service S { one(x: Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt): Int }
export const live: Layer<S> = layer(S, { one: (x: Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt) => 1 })
export const main = (): Int with S.one ~> S.one(1)
service Clock { tick(n: Int): Int fails Boom }
type ParamPure = (n: Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt) => Int
const paramPure = (n: Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt): Int => 1
const paramEff = (n: Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt): Int fails Boom with Clock.tick ~> Clock.tick(1)
export const runUnfold = (): Stream<Int, Boom, Clock.tick> =>
  unfold(paramEff, (s) ~> {
    const x = s(1)
    if (x === 6) {
      None
    } else {
      const p: [Int, ParamPure] = [x, paramPure]
      Some(p)
    }
  })
`);
  assertStringIncludes(
    text,
    `      one: (
        $t1:
          Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt,
      ) => $t0.one($t1),
`,
  );
  assertStringIncludes(
    text,
    `                  (
                    $t3:
                      Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt,
                  ) => Effect.succeed($t2[1]($t3)),
`,
  );
});

Deno.test("a metadata member that does not fit beside its label moves below the label like deno fmt (F61)", () => {
  assertStringIncludes(
    emittedText(`type Int = int
const integer: Schema<Int> = schema()
const field = schemaStruct({ a: schemaStruct({ b: schemaStruct({ c: schemaStruct({ d: schemaStruct({ e: schemaStruct({ score: schemaConstructorDefault(integer, (): Int => 4) }) }) }) }) }) })
`),
    `                              readonly "~encoded.optionality": "required";
                              readonly "~type.constructor.default":
                                "with-default";
                            })
`,
  );
  assertStringIncludes(
    emittedText(`type Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii = int
const integer: Schema<Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii> = schema()
const field = schemaStruct({ score: schemaConstructorDefault(integer, (): Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii => 4) })
`),
    `            & {
              readonly "~type.make.in":
                Iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii;
            }
            & Schema.WithoutConstructorDefault
`,
  );
});

Deno.test("a union type argument of a codec that does not fit with its comma puts each member on a line after a bar like deno fmt (F62)", () => {
  assertStringIncludes(
    emittedText(
      `type Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt = int
const integer: Schema<Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt> = schema()
const value = schemaDefaultKey(integer, (): Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt => 5, { on: "null" })
`,
    ),
    `const value:
  & Schema.Codec<
    Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt,
    | Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt
    | null,
    never,
    never
  >
`,
  );
});

Deno.test("a local binding of a Schema type without metadata has no metadata record (F35)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nconst integer: Schema<Int> = schema()\nexport const viaBinding = (): Int => {\n  const inner: Schema<Int> = integer\n  1\n}\n",
    ),
    "  const inner: Schema.Codec<Int, Int, never, never> = integer;\n",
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

Deno.test("a later test joins the first line when its first operand fits there", () => {
  const text = oneModule(
    "export type Int = int\nexport const read = (leftaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, rightaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Int =>\n  if (leftaaaaaaaaaaaaaaaaaaaaaaaaaa > 1) { 1 } else if (leftaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 && rightaaaaaaaaaaaaaaaaaaaaaaaaa > 1000 && leftaaaaaaaaaaaaaaaaaaaaaaaaaa < 1000) { 2 } else { 4 }\n",
  );
  assertStringIncludes(
    text,
    "): Int =>\n  leftaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 ? 1 : leftaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 &&\n      rightaaaaaaaaaaaaaaaaaaaaaaaaa > 1000 &&\n      leftaaaaaaaaaaaaaaaaaaaaaaaaaa < 1000\n    ? 2\n    : 4;",
  );
});

Deno.test("a later test breaks after an operand that spans two lines, when the test does not fit", () => {
  const text = oneModule(
    "export type Int = int\nexport const read = (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, rightaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Int =>\n  if (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1) { 1 } else if (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 && rightaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1000 && leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa < 1000) { 2 } else { 4 }\n",
  );
  assertStringIncludes(
    text,
    "): Int =>\n  leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1\n    ? 1\n    : leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 &&\n        rightaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >\n          1000 &&\n        leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa < 1000\n    ? 2\n    : 4;",
  );
});

Deno.test("the first operand of a later test indents its second line like the other operands", () => {
  const text = oneModule(
    "export type Int = int\nexport const read = (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, rightaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Int =>\n  if (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1) { 1 } else if (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 && rightaaaaaaaaaaaaaaaaaaaaaaaaa > 1000 && leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa < 1000) { 2 } else { 4 }\n",
  );
  assertStringIncludes(
    text,
    "): Int =>\n  leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >\n      1\n    ? 1\n    : leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >\n          1 &&\n        rightaaaaaaaaaaaaaaaaaaaaaaaaa > 1000 &&\n        leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa <\n          1000\n    ? 2\n    : 4;",
  );
});

Deno.test("an equality first operand of a later test indents its second line like a comparison", () => {
  const text = oneModule(
    "export type Int = int\nexport const read = (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, rightaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Int =>\n  if (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1) { 1 } else if (leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa === 1 && rightaaaaaaaaaaaaaaaaaaaaaaaaa > 1000 && leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa < 1000) { 2 } else { 4 }\n",
  );
  assertStringIncludes(
    text,
    "): Int =>\n  leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >\n      1\n    ? 1\n    : leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ===\n          1 &&\n        rightaaaaaaaaaaaaaaaaaaaaaaaaa > 1000 &&\n        leftaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa <\n          1000\n    ? 2\n    : 4;",
  );
});

Deno.test("a joined test breaks after an operand that spans two lines", () => {
  const text = oneModule(
    "export type Int = int\nexport const read = (leftaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, rightaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Int =>\n  if (leftaaaaaaaaaaaaaaaaaaaaaaaaaa > 1) { 1 } else if (leftaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 && rightaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 1000 && leftaaaaaaaaaaaaaaaaaaaaaaaaaa < 1000) { 2 } else { 4 }\n",
  );
  assertStringIncludes(
    text,
    "): Int =>\n  leftaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 ? 1 : leftaaaaaaaaaaaaaaaaaaaaaaaaaa > 1 &&\n      rightaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >\n        1000 &&\n      leftaaaaaaaaaaaaaaaaaaaaaaaaaa < 1000\n    ? 2\n    : 4;",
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
      'import { S } from "./s.eff"\nimport { L } from "host:p"\nexport const live: Layer<S> = L\n',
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
export const f = (r: Rec): Int with S.put | T.get ~> S.put([1, 2], T.get())
export const h = (): Int with S.tag | T.get ~> S.tag(Id("x"), T.get())
export const g = (r: Rec): Int with S.rec | T.get ~>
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
  Option.match($at(xs, 0), { onNone: () => 0, onSome: (value) => value });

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

const $boolean = (value: boolean): boolean => {
  if (value === true || value === false) return value;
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

export const orIf = (x: MaybeInt, b: Flag): Int => x ?? ($boolean(b) ? 1 : 2);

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

const NO_EMIT_CONFIG: EmitContext = { config: { host: new Map() } };

function emittedModuleText(
  ir: ModuleIR,
  context: EmitContext = NO_EMIT_CONFIG,
): string {
  const result = emitModule(ir, context);
  assert(result.ok, JSON.stringify(result));
  return result.value.text;
}

Deno.test("repeat without options runs forever and repeat with options repeats", () => {
  const text = emittedText(`type Int = int
export service Jobs { next(): Int }
export const times = (): Int with Jobs.next ~>
  repeat(Jobs.next(), { times: 2 })
export const forever = (): never with Jobs.next ~>
  repeat(Jobs.next())
`);
  assertStringIncludes(
    text,
    `export const times = (): Effect.Effect<Int, never, Jobs> =>
  Effect.repeat(Effect.suspend(() => Jobs.use(($s) => $s.next())), {
    times: 2,
  });`,
  );
  assertStringIncludes(
    text,
    `export const forever = (): Effect.Effect<never, never, Jobs> =>
  Effect.forever(Effect.suspend(() => Jobs.use(($s) => $s.next())));`,
  );
});

Deno.test("defer rejects a job whose type is not a function type", () => {
  const ir = loweredModule(`type Int = int
export const a = (): Effect<Int> => defer(1)
`);
  const [defer] = allExprs(ir, "defer");
  Object.assign(defer.job, { type: { kind: "primitive", name: "int" } });

  assertEquals(emitModule(ir, NO_EMIT_CONFIG), {
    ok: false,
    error: {
      tag: "internal",
      module: "m",
      message: "a closure node has a type that is not a function type",
    },
  });
});

Deno.test("an error literal passes the type of each declared field to its value", () => {
  const text = emittedText(`type Int = int
type Code = "a" | "b"
export error Bad = { code: Code, n: Int }
export const mk = (): Bad => Bad({ code: "a", n: 1 })
`);
  assertStringIncludes(
    text,
    `export const mk = (): Bad => new Bad({ code: "a" as const, n: 1 });`,
  );
});

Deno.test("a service call passes the parameter types of its own method to its arguments", () => {
  const text = emittedText(`type Int = int
type Code = "x" | "y"
export service Svc {
  a(code: Code): Int
  b(n: Int): Int
}
export const f = (): Int with Svc.a | Svc.b ~> Svc.a("x")
export const g = (): Int with Svc.a | Svc.b ~> Svc.b(1)
`);
  assertStringIncludes(text, `Svc.use(($s) => $s.a("x" as const));`);
  assertStringIncludes(
    text,
    `export const g = (): Effect.Effect<Int, never, Svc> => Svc.use(($s) => $s.b(1));`,
  );
});

Deno.test("an effectful filter without an array parameter is an internal error", () => {
  const ir = loweredModule(`type Int = int
type Flag = boolean
service Probe { keep(n: Int): Flag }
export const f = (xs: Int[]): Int[] with Probe.keep ~> filter(xs, (n) ~> Probe.keep(n))
`);
  const [call] = allExprs(ir, "call");
  assert(call.callee.type.kind === "function");
  Object.assign(call.callee.type.parameters, [{
    kind: "primitive",
    name: "int",
  }]);

  assertEquals(emitModule(ir, NO_EMIT_CONFIG), {
    ok: false,
    error: {
      tag: "internal",
      module: "m",
      message: "filter has no array parameter",
    },
  });
});

Deno.test("a catch with only a SchemaIssue handler adds no fallback for tagged errors", () => {
  const text = emittedText(`type Int = int
export const one = (issue: SchemaIssue): Int ~>
  try { fail(issue) } catch { SchemaIssue(value) => 1 }
`);
  assertStringIncludes(
    text,
    `  }).pipe(
    Effect.catchIf(
      ($t0): $t0 is typeof $t0 & SchemaIssue.Issue => SchemaIssue.isIssue($t0),
      (value) => Effect.succeed(1),
    ),
  );`,
  );
});

Deno.test("a catch with a SchemaIssue handler and a tagged handler falls back to the tagged table", () => {
  const text = emittedText(`type Int = int
type Bool = boolean
export error Other = {}
export const two = (raise: Bool, issue: SchemaIssue): Int fails Other ~>
  try { if (raise) { fail(issue) } else { fail(Other({})) } } catch {
    SchemaIssue(value) => fail(Other({})),
    Other(value) => 2
  }
`);
  assertStringIncludes(
    text,
    `  }).pipe(
    Effect.catchIf(
      ($t1): $t1 is typeof $t1 & SchemaIssue.Issue => SchemaIssue.isIssue($t1),
      (value) => Effect.fail(new Other({})),
      ($t0) =>
        Effect.fail($t0).pipe(
          Effect.catchTags({ "m#Other": (value) => Effect.succeed(2) }),
        ),
    ),
  );`,
  );
});

const SCHEMA_DEFAULTS_SOURCE = `type Text = string
type Nil = null
type Nullable = Text | Nil
type Encoded = { name?: Nullable }
type Decoded = { name: Text }
type Missing = { name?: Text }
const text: Schema<Text> = schema()
const pure: Schema<Decoded, Encoded> = schemaStruct({ name: schemaDefaultKey(text, (): Text => "Ada", { on: "null" }) })
const failing: Schema<Decoded, Encoded> = schemaStruct({ name: schemaDefaultKey(text, (): Text fails SchemaError ~> schemaDecode(text, "x"), { on: "null" }) })
const omitted: Schema<Decoded, Encoded> = schemaStruct({ name: schemaDefaultKey(text, (): Text => "Ada", { on: "null", encodingStrategy: "omit" }) })
`;
const SCHEMA_MISSING_KEY =
  `const missing: Schema<Decoded, Missing> = schemaStruct({ name: schemaDefaultKey(text, (): Text => "Ada") })
`;
const SCHEMA_ENCODED_KEY =
  `const encoded: Schema<Decoded, Missing> = schemaStruct({ name: schemaDefaultKey(text, (): Text => "Ada", { on: "encoded" }) })
`;

Deno.test("a null default maps a SchemaError of its callback and passes the encoding through unless it omits", () => {
  const text = emittedText(SCHEMA_DEFAULTS_SOURCE);
  assertStringIncludes(
    text,
    `            return Option.isSome($t0)
              ? Effect.succeed($t0)
              : Effect.map(Effect.sync(() => (() => "Ada")()), Option.some);
          }),
          encode: SchemaGetter.passthrough(),
`,
  );
  assertStringIncludes(
    text,
    `            return Option.isSome($t0) ? Effect.succeed($t0) : Effect.map(
              Effect.mapError(
                Effect.suspend(() =>
                  (() => Schema.decodeUnknownEffect(text)("x"))()
                ),
                ($t0) => $t0.issue,
              ),
              Option.some,
            );
          }),
          encode: SchemaGetter.passthrough(),
`,
  );
  assertStringIncludes(
    text,
    `              : Effect.map(Effect.sync(() => (() => "Ada")()), Option.some);
          }),
          encode: SchemaGetter.omit(),
`,
  );
});

Deno.test("a missing-key default uses the type-key Schema default", () => {
  assertStringIncludes(
    emittedText(SCHEMA_DEFAULTS_SOURCE + SCHEMA_MISSING_KEY),
    `    text.pipe(
      Schema.withDecodingDefaultTypeKey(Effect.sync(() => (() => "Ada")())),
    ).ast,
`,
  );
});

Deno.test("an encoded-key default uses the key Schema default", () => {
  assertStringIncludes(
    emittedText(SCHEMA_DEFAULTS_SOURCE + SCHEMA_ENCODED_KEY),
    `    text.pipe(
      Schema.withDecodingDefaultKey(Effect.sync(() => (() => "Ada")())),
    ).ast,
`,
  );
});

Deno.test("schemaDecode and schemaEncode adapt their input to the encoded and the decoded type", () => {
  const text = emittedText(`type Text = string
type Proto = { __proto__: Text }
const text: Schema<Text> = schema()
const proto: Schema<Proto> = schemaStruct({ __proto__: text })
const wire: Schema<Text, Proto> = schemaTransform(
  proto,
  text,
  (value: Proto): Option<Text> => Some(value.__proto__),
  (value: Text): Option<Proto> => Some({ __proto__: value })
)
const model: Schema<Proto, Text> = schemaTransform(
  text,
  proto,
  (value: Text): Option<Proto> => Some({ __proto__: value }),
  (value: Proto): Option<Text> => Some(value.__proto__)
)
export const dec = (input: unknown): Text fails SchemaError ~> schemaDecode(wire, input)
export const enc = (input: Text): Proto fails SchemaError ~> schemaEncode(wire, input)
export const dec2 = (input: unknown): Proto fails SchemaError ~> schemaDecode(model, input)
export const enc2 = (input: Proto): Text fails SchemaError ~> schemaEncode(model, input)
`);
  assertStringIncludes(
    text,
    `Schema.decodeUnknownEffect(wire)($fields(input));`,
  );
  assertStringIncludes(text, `Schema.encodeEffect(wire)(input);`);
  assertStringIncludes(text, `Schema.decodeUnknownEffect(model)(input);`);
  assertStringIncludes(
    text,
    `Schema.encodeEffect(model)($record<Proto>(input, $fields));`,
  );
});

Deno.test("a schema type states the optionality of the decoded and encoded keys", () => {
  const text = emittedText(`type Text = string
type Exact = SchemaOptional<Text>
type EncodedOnly = SchemaEncodedOptional<Option<Text>, Text>
type DecodedOnly = SchemaDecodedOptional<Text>
`);
  assertStringIncludes(
    text,
    `type Exact = Schema.Codec<Text, Text, never, never> & {
  readonly "~type.make.in": Text;
  readonly "~type.optionality": "optional";
  readonly "~encoded.optionality": "optional";
  readonly "~type.constructor.default": "no-default";
};`,
  );
  assertStringIncludes(
    text,
    `type EncodedOnly = Schema.Codec<Option.Option<Text>, Text, never, never> & {
  readonly "~type.make.in": Option.Option<Text>;
  readonly "~type.optionality": "required";
  readonly "~encoded.optionality": "optional";
  readonly "~type.constructor.default": "no-default";
};`,
  );
  assertStringIncludes(
    text,
    `type DecodedOnly = Schema.Codec<Text, Text, never, never> & {
  readonly "~type.make.in": Text;
  readonly "~type.optionality": "optional";
  readonly "~encoded.optionality": "required";
  readonly "~type.constructor.default": "no-default";
};`,
  );
});

Deno.test("hasSchemaMetadata emits metadata for make-input-only and default-only schemas, and omits it for plain schemas", () => {
  const text = emittedText(`type Text = string
type Row = { name: Text }
type RowInput = { name?: Text }
type Plain = Schema<Text>
type MakeOnly = Schema<Row, Row, never, never, RowInput>
type DefaultOnly = SchemaConstructorDefault<Text>
`);
  assertStringIncludes(
    text,
    "type Plain = Schema.Codec<Text, Text, never, never>;",
  );
  assertStringIncludes(
    text,
    `type MakeOnly = Schema.Codec<Row, Row, never, never> & {
  readonly "~type.make.in": RowInput;
  readonly "~type.optionality": "required";
  readonly "~encoded.optionality": "required";
  readonly "~type.constructor.default": "no-default";
};`,
  );
  assertStringIncludes(
    text,
    `type DefaultOnly = Schema.Codec<Text, Text, never, never> & {
  readonly "~type.make.in": Text;
  readonly "~type.optionality": "required";
  readonly "~encoded.optionality": "required";
  readonly "~type.constructor.default": "with-default";
};`,
  );
});

Deno.test("an error record with __proto__ uses the safe record helper", () => {
  const text = emittedModuleText(loweredModule(`type Text = string
export error Stop = { __proto__: { value: Text } }
export const stop = (): Stop => Stop({ __proto__: { value: "p" } })
`));

  assertStringIncludes(
    text,
    `new Stop(
    $record<{ readonly __proto__: { readonly value: Text } }>({
      ["__proto__"]: { value: "p" },
    }),
  )`,
  );
});

Deno.test("schemaDefaultKey on null emits the null-default path", () => {
  const text = emittedModuleText(loweredModule(`type Text = string
const text: Schema<Text> = schema()
const value = schemaDefaultKey(text, (): Text => "Ada", { on: "null" })
`));

  assertStringIncludes(
    text,
    `    Schema.optionalKey(Schema.NullOr($t1)).pipe(
      Schema.decodeTo(Schema.toType($t1), {
        decode: SchemaGetter.transformOptionalEffect(($t2) => {
`,
  );
});

Deno.test("with-resource rejects a forged nonclosure use callback", () => {
  const ir = loweredModule(`type Int = int
export const run = (): Int ~>
  using (resource = ({ close: () => {} })) { 1 } finally { resource.close() }
`);
  const run = ir.declarations.find((declaration) => declaration.name === "run");
  assert(run?.kind === "function" && run.body.kind === "with-resource");
  Object.assign(run.body, { use: run.body.use.body });

  assertEquals(emitModule(ir, NO_EMIT_CONFIG), {
    ok: false,
    error: {
      tag: "internal",
      module: "m",
      message: "with-resource requires three closures",
    },
  });
});

Deno.test("a forged host schema field emits no field adapter", () => {
  const files = {
    "effektive.json": JSON.stringify({
      host: { p: { interface: "./host.effi", module: "./adapter.ts" } },
    }),
    "host.effi": [
      "export type Row = { count: int }",
      "export type Empty = { reason: string }",
      "export type Outcome = Row | Empty",
      "export service Rows { get(): Row }",
      "export provider RowsLive provides Rows",
      "",
    ].join("\n"),
    "main.eff": [
      'import { Row, Rows, RowsLive } from "host:p"',
      "export const live: Layer<Rows> = RowsLive",
      "export const load = (): Row with Rows.get ~> Rows.get()",
      "",
    ].join("\n"),
  };
  const checked = checkProject(memoryHost(files), "", ["main.eff"]);
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value).get("main");
  assert(lowered?.ok, JSON.stringify(lowered));
  const row = lowered.value.imports.flatMap((imported) => imported.types).find(
    (declaration) => declaration.name === "Row",
  );
  assert(
    row?.kind === "type" && row.definition.kind === "nominal" &&
      row.definition.base.kind === "record",
  );
  const integer: Type = { kind: "primitive", name: "int" };
  const schema: Type = {
    kind: "schema",
    decoded: integer,
    encoded: integer,
    decodeRequirements: [],
    encodeRequirements: [],
  };
  Object.assign(row.definition.base.fields[0], { type: schema });

  const text = emittedModuleText(lowered.value, {
    config: checked.value.analysis.project.config,
  });
  assertStringIncludes(
    text,
    'const Rows$get = $hostCheck(Row, "Rows.get");',
  );
  assertEquals(text.includes("function $fields"), false);
});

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

const LIFT_HEAD = `type Int = int
type Text = string
service Clock { tick(n: Int): Int }
type PureFn = () => Int
type EffFn = () ~> Int with Clock.tick
const pureFn = (): Int => 1
const effFn = (): Int with Clock.tick ~> Clock.tick(0)
const makePure = (): PureFn => pureFn
const getPureEff = (): PureFn with Clock.tick ~> { Clock.tick(1); pureFn }
const nextFn = (_: EffFn): PureFn => pureFn
const nextFnEff = (_: EffFn): PureFn with Clock.tick ~> { Clock.tick(2); pureFn }
const getNextFn = (): ((f: EffFn) => PureFn) with Clock.tick ~> {
  Clock.tick(3)
  (_) => pureFn
}
`;

Deno.test("B6.1: setRef lifts pure functions, closures, calls, and effectful producers", () => {
  const output = emitValidated(
    `${LIFT_HEAD}
export const refName = (): void ~> {
  const r = makeRef(effFn)
  setRef(r, pureFn)
}
export const refClosure = (): void ~> {
  const r = makeRef(effFn)
  setRef(r, () => 2)
}
export const refCall = (): void ~> {
  const r = makeRef(effFn)
  setRef(r, makePure())
}
export const refEff = (): void with Clock.tick ~> {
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
export const updClosure = (): void ~> {
  const r = makeRef(effFn)
  updateRef(r, (_) => pureFn)
}
export const updBlock = (): void ~> {
  const r = makeRef(effFn)
  updateRef(r, (_) => { const n: Int = 2; () => n })
}
export const updEffClosure = (): void with Clock.tick ~> {
  const r = makeRef(effFn)
  updateRef(r, (_) ~> { Clock.tick(4); pureFn })
}
export const updNamed = (): void ~> {
  const r = makeRef(effFn)
  updateRef(r, nextFn)
}
export const updNamedEff = (): void with Clock.tick ~> {
  const r = makeRef(effFn)
  updateRef(r, nextFnEff)
}
export const updProducer = (): void with Clock.tick ~> {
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
export const effFold = (): EffFn with Clock.tick ~>
  fold([effFn], pureFn, (acc, _) ~> { Clock.tick(1); effFn })
`,
  );
  assertStringIncludes(
    output,
    "[effFn].reduce<EffFn>((acc, _) => effFn, () => Effect.succeed(pureFn()))",
  );
  assertStringIncludes(
    output,
    "Effect.reduce(\n    [effFn],\n    () => () => Effect.succeed(pureFn()),\n",
  );
});

Deno.test("B6.4: fold lifts a pure callback return value to an effect function accumulator", () => {
  const annotated = emitValidated(
    `${LIFT_HEAD}
export const foldAnn = (): EffFn =>
  fold([effFn], effFn, (acc, _): EffFn => pureFn)
export const foldEffAnn = (): EffFn with Clock.tick ~>
  fold([effFn], effFn, (acc, _): EffFn ~> { Clock.tick(1); pureFn })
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
const stepFn = (_acc: EffFn, _x: EffFn): () => Int => pureFn
export const foldUnann = (): EffFn =>
  fold([effFn], effFn, (acc, _) => pureFn)
export const foldEffUnann = (): EffFn with Clock.tick ~>
  fold([effFn], effFn, (acc, _) ~> { Clock.tick(1); pureFn })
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
type ParamPure = (n: Int) => Int
type ParamEff = (n: Int) ~> Int with Clock.tick
const paramPure = (n: Int): Int => n + 1
const paramEff = (n: Int): Int with Clock.tick ~> Clock.tick(n)

export const stream0 = (): Stream<Int> => unfold(effFn, (s) => {
  const p: [Int, PureFn] = [1, pureFn]
  Some(p)
})
export const streamParam = (): Stream<Int, never, Clock.tick> => unfold(paramEff, (s) ~> {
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

Deno.test("B7: fold hoists non-trivial operands in source order and keeps trivial folds inline", () => {
  const output = emitValidated(
    `type Int = int
type Text = string
service Log { log(msg: Text): void }
const getXs = (): Int[] with Log.log ~> { Log.log("xs"); [1, 2] }
const getInit = (): Int with Log.log ~> { Log.log("init"); 0 }
const getStep = (): ((acc: Int, x: Int) => Int) with Log.log ~> {
  Log.log("step")
  (acc, x) => acc + x
}
const makeStep = (): (acc: Int, x: Int) => Int => (acc, x) => acc + x

export const effOrder = (xs: Int[]): Int with Log.log ~>
  fold(xs, getInit(), getStep())
export const effAllThree = (): Int with Log.log ~>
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

Deno.test("B8: checked entry adapts prototype-sensitive parameters and leaves plain entries untouched", () => {
  const sensitive = emitValidated(
    `type Text = string
type HasToString = { toString?: Text }
const readOpt = (r: HasToString): Option<Text> => r.toString
export const readEntry = (input): Option<Text> fails SchemaError ~> readOpt(input)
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
export const plainEntry = (input): Int fails SchemaError ~> consume(input.amount)
`,
  );
  assert(!plain.includes("$fields"), "plain entry should not emit $fields");
  assert(!plain.includes("$record"), "plain entry should not emit $record");
});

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

Deno.test("PRU4.1: record literals and updates lift pure local functions", () => {
  const output = emitValidated(
    `type Int = int
service Clock { tick(n: Int): Int }
type Handler = { run: () ~> Int with Clock.tick }
type ParamHandler = { run: (n: Int) ~> Int with Clock.tick }

export const fromExplicit = (run: () => Int): Handler => ({ run: run })
export const fromLocal = (): Handler => {
  const run = (): Int => 1
  ({ run: run })
}
export const fromUpdate = (h: Handler, run: () => Int): Handler => ({ ...h, run: run })
export const fromParam = (run: (n: Int) => Int): ParamHandler => ({ run: run })
export const alreadyEffect = (run: () ~> Int with Clock.tick): Handler => ({ run: run })
`,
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

Deno.test("PRU4.2: service calls returning tagged data paired with Instant or Duration emit $hostCheck", () => {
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
export const live: Layer<Feed> = FeedLive
export const getAt = (): { ev: Ev, at: Instant } with Feed.atInstant ~>
  Feed.atInstant()
export const getDur = (): { ev: Ev, d: Duration } with Feed.withDuration ~>
  Feed.withDuration()
`,
    },
    "main.eff",
    "main",
  );
  assertStringIncludes(output, "const $hostCheck = ");
  assertStringIncludes(
    output,
    'const Feed$atInstant = $hostCheck(\n  Schema.Struct({ ev: Ev, at: $Int }),\n  "Feed.atInstant",\n);',
  );
  assertStringIncludes(
    output,
    'const Feed$withDuration = $hostCheck(\n  Schema.Struct({ ev: Ev, d: $Int }),\n  "Feed.withDuration",\n);',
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

export const decNamed = (input: unknown): HasToString fails SchemaError ~>
  schemaDecode(namedSchema, input)
export const encNamed = (input: HasToString): HasToString fails SchemaError ~>
  schemaEncode(namedSchema, input)
export const makeNamed = (): HasToString fails SchemaIssue ~>
  schemaMake(namedSchema, {})
export const decInline = (input: unknown): { toString?: Text } fails SchemaError ~>
  schemaDecode(inlineSchema, input)
export const encInline = (input: { toString?: Text }): { toString?: Text } fails SchemaError ~>
  schemaEncode(inlineSchema, input)
export const makeInline = (): { toString?: Text } fails SchemaIssue ~>
  schemaMake(inlineSchema, {})
`,
  );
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
    "Schema.encodeEffect(inlineSchema)(\n    $record<{ readonly toString?: Text }>(input, $fields$1),\n  );",
  );
});

Deno.test("emit: $sort uses Schwartzian transform with fast path for plain sort", () => {
  const source = `type Int = int
type Text = string
type Ints = Int[]
type Row = { k: Int, tag: Text }
type Rows = Row[]
export const plain = (xs: Ints): Ints => sort(xs)
export const keyed = (rows: Rows): Rows => sort(rows, (r) => r.k)
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "sort.eff": source }),
    "",
    ["sort.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered, {
    config: checked.value.analysis.project.config,
  });
  const out = emitted.get("sort");
  assert(out !== undefined && out.ok, JSON.stringify(out));
  const expectedHelper =
    `function $sort<T extends number | string>(xs: ReadonlyArray<T>): T[];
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
}`;
  assert(
    out.value.text.includes(expectedHelper),
    `emitted text did not contain expected $sort helper:\n${out.value.text}`,
  );
});

Deno.test("a refined record with wide names breaks the predicate calls like deno fmt", () => {
  const text = oneModule(
    `export type Wide = { aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: int } where (w) => w.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > 0 && w.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb - w.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >= 1
`,
  );
  assertStringIncludes(
    text,
    `export const Wide = Schema.Struct({
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:
    $Int,
  bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:
    $Int,
}).check(
  Schema.makeFilter(($t0) =>
    ((0n -
        BigInt(
          $t0[
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
          ],
        ) <= -1n) &&
      (BigInt(
            $t0[
              "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            ],
          ) -
          BigInt(
            $t0[
              "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
            ],
          ) <= -1n)) || "expected Wide"
  ),
);
export type Wide = typeof Wide.Type;
`,
  );
});

Deno.test("a refined record with middle-width names breaks only the predicate calls that do not fit", () => {
  const text = oneModule(
    `export type Mid = { llllllllllllllllllllllllllllllllllllllllllllllllllllllll: int, hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh: int } where (w) => w.llllllllllllllllllllllllllllllllllllllllllllllllllllllll > 0 && w.hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh - w.llllllllllllllllllllllllllllllllllllllllllllllllllllllll >= 1
`,
  );
  assertStringIncludes(
    text,
    `export const Mid = Schema.Struct({
  llllllllllllllllllllllllllllllllllllllllllllllllllllllll: $Int,
  hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh: $Int,
}).check(
  Schema.makeFilter(($t0) =>
    ((0n -
        BigInt(
          $t0["llllllllllllllllllllllllllllllllllllllllllllllllllllllll"],
        ) <= -1n) &&
      (BigInt($t0["llllllllllllllllllllllllllllllllllllllllllllllllllllllll"]) -
          BigInt(
            $t0["hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh"],
          ) <= -1n)) || "expected Mid"
  ),
);
export type Mid = typeof Mid.Type;
`,
  );
});

Deno.test("a nested record field with a wide name keeps the object call on the field line when its opening fits", () => {
  const text = oneModule(
    `export type Box = { aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { x: string, y: string } }
`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Schema.Struct({
    x: Schema.String,
    y: Schema.String,
  }),
});
`,
  );
});

Deno.test("a nested record field with a wider name moves its object below the open parenthesis like deno fmt", () => {
  const text = oneModule(
    `export type Box = { aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { x: string, y: string } }
`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Schema.Struct(
    { x: Schema.String, y: Schema.String },
  ),
});
`,
  );
});

Deno.test("a nested record field with a wide name breaks before .Struct like deno fmt", () => {
  const text = oneModule(
    `export type Box = { aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { x: string, y: string } }
`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Schema
    .Struct({ x: Schema.String, y: Schema.String }),
});
`,
  );
});

Deno.test("a nested record field with a very wide name moves its value below the colon", () => {
  const text = oneModule(
    `export type Box = { aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { x: string, y: string } }
`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:
    Schema.Struct({ x: Schema.String, y: Schema.String }),
});
`,
  );
});

Deno.test("an array field with a wide name keeps Schema.Array on the field line when its opening fits", () => {
  const text = oneModule(
    `export type Box = { aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: int[] }
`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Schema.Array(
    $Int,
  ),
});
`,
  );
});

Deno.test("an array field with a wider name breaks before .Array like deno fmt", () => {
  const text = oneModule(
    `export type Box = { aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: int[] }
`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Schema
    .Array($Int),
});
`,
  );
});

Deno.test("a record declaration whose name fills the line to Schema.Struct( moves the object below the open parenthesis", () => {
  const text = oneModule(
    `export type AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA = { x: string, y: string }
`,
  );
  assertStringIncludes(
    text,
    `export const AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA = Schema.Struct(
  { x: Schema.String, y: Schema.String },
);
`,
  );
});

Deno.test("a record declaration with a wide name breaks before .Struct like deno fmt", () => {
  const text = oneModule(
    `export type AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA = { x: string, y: string }
`,
  );
  assertStringIncludes(
    text,
    `export const AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA = Schema
  .Struct({ x: Schema.String, y: Schema.String });
`,
  );
});

Deno.test("a record declaration with a very wide name moves the schema below the equals sign", () => {
  const text = oneModule(
    `export type AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA = { x: string, y: string }
`,
  );
  assertStringIncludes(
    text,
    `export const AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA =
  Schema.Struct({ x: Schema.String, y: Schema.String });
`,
  );
});

Deno.test("a refined record with a wide name indents its check call below the broken head like deno fmt", () => {
  const text = oneModule(
    `export type AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA = { x: int, y: int } where (w) => w.x > 0 && w.y - w.x >= 1
`,
  );
  assertStringIncludes(
    text,
    `export const AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA = Schema
  .Struct({
    x: $Int,
    y: $Int,
  }).check(
    Schema.makeFilter(($t0) =>
      ((0n - BigInt($t0["x"]) <= -1n) &&
        (BigInt($t0["x"]) - BigInt($t0["y"]) <= -1n)) ||
      "expected AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    ),
  );
`,
  );
});

Deno.test("an option field with a wide name breaks before .Option like deno fmt", () => {
  const text = oneModule(
    `export type Box = { ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: Option<string> }\n`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({\n  ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: Schema\n    .Option(Schema.String),\n});\n`,
  );
});

Deno.test("a tuple field with a wide name breaks before .Tuple like deno fmt", () => {
  const text = oneModule(
    `export type Box = { ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: [int, string] }\n`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({\n  ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: Schema\n    .Tuple([$Int, Schema.String]),\n});\n`,
  );
});

Deno.test("a tuple field whose name fills the line to Schema.Tuple( moves the array below the open parenthesis", () => {
  const text = oneModule(
    `export type Box = { fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: [int, string] }\n`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({\n  fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: Schema.Tuple(\n    [$Int, Schema.String],\n  ),\n});\n`,
  );
});

Deno.test("a literal union field with a wide name breaks before .Literals like deno fmt", () => {
  const text = oneModule(
    `export type Box = { ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: "alpha" | "beta" }\n`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({\n  ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: Schema\n    .Literals(["alpha", "beta"]),\n});\n`,
  );
});

Deno.test("a literal field with a wide name breaks before .Literal like deno fmt", () => {
  const text = oneModule(
    `export type Box = { ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: "alpha" }\n`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({\n  ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: Schema\n    .Literal("alpha"),\n});\n`,
  );
});

Deno.test("a union field with a wide name breaks before .Union like deno fmt", () => {
  const text = oneModule(
    `export type Box = { ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: string | int }\n`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({\n  ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: Schema\n    .Union([Schema.String, $Int]),\n});\n`,
  );
});

Deno.test("a nullable literal field with a wide name breaks before .Union like deno fmt", () => {
  const text = oneModule(
    `export type Box = { ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: "alpha" | null }\n`,
  );
  assertStringIncludes(
    text,
    `export const Box = Schema.Struct({\n  ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff: Schema\n    .Union([Schema.Literal("alpha"), Schema.Null]),\n});\n`,
  );
});

Deno.test("a recursive declaration head that fits beside the colon breaks its type arguments like deno fmt", () => {
  const text = oneModule(
    `export type Treeabcdefghijabcdefghijabcdef = { value: int, children: Treeabcdefghijabcdefghijabcdef[] }\n`,
  );
  assertStringIncludes(
    text,
    `export const Treeabcdefghijabcdefghijabcdef: Schema.Codec<\n  Treeabcdefghijabcdefghijabcdef,\n  TreeabcdefghijabcdefghijabcdefEncoded\n> = Schema.Struct({\n  value: $Int,\n`,
  );
});

Deno.test("a recursive declaration head that does not fit beside the colon moves below it and indents the initializer like deno fmt", () => {
  const text = oneModule(
    `export type Treeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghija = { value: int, children: Treeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghija[] }\n`,
  );
  assertStringIncludes(
    text,
    `export const Treeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghija:\n  Schema.Codec<\n    Treeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghija,\n    TreeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijaEncoded\n  > = Schema.Struct({\n    value: $Int,\n    children: Schema.Array(\n`,
  );
});

Deno.test("the suspend return type of a recursive reference breaks its type arguments like deno fmt", () => {
  const text = oneModule(
    `export type Treeabcdefghijabcdefghijabcdef = { value: int, children: Treeabcdefghijabcdefghijabcdef[] }\n`,
  );
  assertStringIncludes(
    text,
    `  children: Schema.Array(\n    Schema.suspend((): Schema.Codec<\n      Treeabcdefghijabcdefghijabcdef,\n      TreeabcdefghijabcdefghijabcdefEncoded\n    > => Treeabcdefghijabcdefghijabcdef),\n  ),\n`,
  );
});

Deno.test("an array field of a recursive record breaks its brackets after the colon like deno fmt", () => {
  const text = oneModule(
    `export type Treeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghija = { value: int, children: Treeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghija[] }\n`,
  );
  assertStringIncludes(
    text,
    `export type Treeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghija = {\n  readonly value: number;\n  readonly children: ReadonlyArray<\n    Treeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghija\n  >;\n};\nexport type TreeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijaEncoded = {\n  readonly value: number;\n  readonly children: ReadonlyArray<\n    TreeabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijaEncoded\n  >;\n};\n`,
  );
});

Deno.test("an option and a nested array field of a record type break their brackets after the colon like deno fmt", () => {
  const text = oneModule(
    `export type Int = int\nexport type Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij = { a: Int }\nexport const f = (box: { kid: Option<Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij>, groups: Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij[][] }): Int => 1\n`,
  );
  assertStringIncludes(
    text,
    `export const f = (\n  box: {\n    readonly kid: Option.Option<\n      Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij\n    >;\n    readonly groups: ReadonlyArray<\n      ReadonlyArray<Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij>\n    >;\n  },\n): Int => 1;\n`,
  );
});

Deno.test("an encoded field of a wide named type in a recursive record breaks its type arguments like deno fmt", () => {
  const text = oneModule(
    `export type Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij = { a: int }\nexport type Tree = { item: Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij, children: Tree[] }\n`,
  );
  assertStringIncludes(
    text,
    `export type TreeEncoded = {\n  readonly item: Schema.Codec.Encoded<\n    typeof Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij\n  >;\n  readonly children: ReadonlyArray<TreeEncoded>;\n};\nexport const Tree: Schema.Codec<Tree, TreeEncoded> = Schema.Struct({\n  item: Itemabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij,\n  children: Schema.Array(\n    Schema.suspend((): Schema.Codec<Tree, TreeEncoded> => Tree),\n  ),\n});\n`,
  );
});

Deno.test("a recursive type with a name of 70 characters moves its braces below the equal sign and the suspend body below the arrow like deno fmt", () => {
  const text = oneModule(
    `export type Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa = { value: int, children: Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa[] }\n`,
  );
  assertStringIncludes(
    text,
    `export type Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa =\n  {\n    readonly value: number;\n    readonly children: ReadonlyArray<\n      Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n    >;\n  };\nexport type TaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaEncoded =\n  {\n    readonly value: number;\n    readonly children: ReadonlyArray<\n      TaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaEncoded\n    >;\n  };\nexport const Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:\n  Schema.Codec<\n    Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n    TaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaEncoded\n  > = Schema.Struct({\n    value: $Int,\n    children: Schema.Array(\n      Schema.suspend((): Schema.Codec<\n        Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n        TaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaEncoded\n      > =>\n        Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n      ),\n    ),\n  });\n`,
  );
});

const TRANSFORM_HEAD = `export type Int = int
export type Text = string
export service Read { parse(value: Text): Int fails SchemaIssue }
export service Write { print(value: Int): Text fails SchemaIssue }
export service ReadO { parseO(value: Text): Option<Int> }
export service WriteO { printO(value: Int): Option<Text> }
const integer: Schema<Int> = schema()
const text: Schema<Text> = schema()
`;

Deno.test("a transform with an effectful Option conversion lays out like deno fmt (F34)", () => {
  const text = oneModule(
    TRANSFORM_HEAD +
      `export const shifted: Schema<Int, Text, ReadO.parseO, WriteO.printO> = schemaTransform(text, integer, (value: Text): Option<Int> with ReadO.parseO ~> ReadO.parseO(value), (value: Int): Option<Text> with WriteO.printO ~> WriteO.printO(value))\n`,
  );
  assertStringIncludes(
    text,
    `export const shifted: Schema.Codec<Int, Text, ReadO, WriteO> = text.pipe(
  Schema.decodeTo(
    integer,
    SchemaTransformation.transformEffect({
      decode: ($t0) =>
        Effect.flatMap(
          ((value: Text) => ReadO.use(($s) => $s.parseO(value)))($t0),
          ($t1) =>
            Option.isSome($t1) ? Effect.succeed($t1.value) : Effect.fail(
              new SchemaIssue.InvalidValue({
                message: "schema transformation rejected",
              }, $t0),
            ),
        ),
      encode: ($t0) =>
        Effect.flatMap(
          ((value: Int) => WriteO.use(($s) => $s.printO(value)))($t0),
          ($t1) =>
            Option.isSome($t1) ? Effect.succeed($t1.value) : Effect.fail(
              new SchemaIssue.InvalidValue({
                message: "schema transformation rejected",
              }, $t0),
            ),
        ),
    }),
  ),
);
`,
  );
});

Deno.test("a transform with a pure Option conversion wraps the call in Effect.succeed (F34)", () => {
  const text = oneModule(
    TRANSFORM_HEAD +
      `export const s: Schema<Int, Text> = schemaTransform(text, integer, (v: Text): Option<Int> => None, (v: Int): Option<Text> => None)\n`,
  );
  assertStringIncludes(
    text,
    `export const s: Schema.Codec<Int, Text, never, never> = text.pipe(
  Schema.decodeTo(
    integer,
    SchemaTransformation.transformEffect({
      decode: ($t0) =>
        Effect.flatMap(
          Effect.succeed(((v: Text) => Option.none())($t0)),
          ($t1) =>
            Option.isSome($t1) ? Effect.succeed($t1.value) : Effect.fail(
              new SchemaIssue.InvalidValue({
                message: "schema transformation rejected",
              }, $t0),
            ),
        ),
      encode: ($t0) =>
        Effect.flatMap(
          Effect.succeed(((v: Int) => Option.none())($t0)),
          ($t1) =>
            Option.isSome($t1) ? Effect.succeed($t1.value) : Effect.fail(
              new SchemaIssue.InvalidValue({
                message: "schema transformation rejected",
              }, $t0),
            ),
        ),
    }),
  ),
);
`,
  );
});

Deno.test("a transform with an issue-mode conversion lays out like deno fmt (F34)", () => {
  const text = oneModule(
    TRANSFORM_HEAD +
      `export const shifted: Schema<Int, Text, Read.parse, Write.print> = schemaTransform(text, integer, (value: Text): Int fails SchemaIssue with Read.parse ~> Read.parse(value), (value: Int): Text fails SchemaIssue with Write.print ~> Write.print(value))\n`,
  );
  assertStringIncludes(
    text,
    `export const shifted: Schema.Codec<Int, Text, Read, Write> = text.pipe(
  Schema.decodeTo(
    integer,
    SchemaTransformation.transformEffect({
      decode: ($t0) =>
        ((value: Text) => Read.use(($s) => $s.parse(value)))($t0),
      encode: ($t0) =>
        ((value: Int) => Write.use(($s) => $s.print(value)))($t0),
    }),
  ),
);
`,
  );
});

Deno.test("a recursive schema puts each statement of its suspend wrapper on its own line (F36)", () => {
  const text = oneModule(
    TRANSFORM_HEAD +
      `export type Tree = { score: Int, children: Tree[] }
export type WireTree = { score: Int, children: WireTree[] }
export const tree: Schema<Tree, WireTree> = schemaRecursive((self: Schema<Tree, WireTree>): Schema<Tree, WireTree> => schemaStruct({ score: integer, children: schemaArray(self) }))\n`,
  );
  assertStringIncludes(
    text,
    `export const tree: Schema.Codec<Tree, WireTree, never, never> = (() => {
  let $t0: Schema.Codec<Tree, WireTree, never, never>;
  const $t1: Schema.Codec<Tree, WireTree, never, never> = Schema.suspend(() =>
    $t0
  );
  $t0 =
    ((self: Schema.Codec<Tree, WireTree, never, never>) =>
      Schema.Struct({ score: integer, children: Schema.Array(self) }))($t1);
  return $t1;
})();
`,
  );
});

const RECURSIVE_HEAD = `type Int = int
type EndTag = "end"
type MoreTag = "more"
const integer: Schema<Int> = schema()
const endTag: Schema<EndTag> = schema()
const moreTag: Schema<MoreTag> = schema()
`;

Deno.test("a recursive schema whose body spans lines stays beside the = only when the first line of the body fits beside the arrow like deno fmt (F60)", () => {
  const tagged = (name: string) =>
    oneModule(
      RECURSIVE_HEAD +
        `type ${name} = { kind: "end" } | { kind: "more", next: ${name} }
export const node: Schema<${name}> = schemaRecursive((self: Schema<${name}>): Schema<${name}> => schemaUnion([schemaStruct({ kind: endTag }), schemaStruct({ kind: moreTag, next: self })]))\n`,
    );
  assertStringIncludes(
    tagged("TaggedN"),
    `  $t0 = ((self: Schema.Codec<TaggedN, TaggedN, never, never>) =>
    Schema.Union([
      Schema.Struct({ kind: endTag }),
      Schema.Struct({ kind: moreTag, next: self }),
    ]))($t1);
`,
  );
  assertStringIncludes(
    tagged("TaggedNo"),
    `  $t0 =
    ((self: Schema.Codec<TaggedNo, TaggedNo, never, never>) =>
      Schema.Union([
        Schema.Struct({ kind: endTag }),
        Schema.Struct({ kind: moreTag, next: self }),
      ]))($t1);
`,
  );
});

Deno.test("a recursive schema whose body fits below the arrow only without the call breaks the call like deno fmt (F60)", () => {
  assertStringIncludes(
    oneModule(
      RECURSIVE_HEAD +
        `type Node = { childCount: Int, children: Node[] }
export const node: Schema<Node> = schemaRecursive((self: Schema<Node>): Schema<Node> => schemaStruct({ childCount: integer, children: schemaArray(self) }))\n`,
    ),
    `  $t0 =
    ((self: Schema.Codec<Node, Node, never, never>) =>
      Schema.Struct({ childCount: integer, children: Schema.Array(self) }))(
        $t1,
      );
`,
  );
});

Deno.test("a recursive schema measures the first line of a union body one column shorter than a struct body like deno fmt (F60)", () => {
  const encoded = (types: string, body: string) =>
    oneModule(
      RECURSIVE_HEAD + types +
        `export const node: Schema<Node, EncodedNode> = schemaRecursive((self: Schema<Node, EncodedNode>): Schema<Node, EncodedNode> => ${body})\n`,
    );
  assertStringIncludes(
    encoded(
      `type Node = { kind: "end" } | { kind: "more", next: Node }
type EncodedNode = { kind: "end" } | { kind: "more", next: EncodedNode }
`,
      "schemaUnion([schemaStruct({ kind: endTag }), schemaStruct({ kind: moreTag, next: self })])",
    ),
    `  $t0 = ((self: Schema.Codec<Node, EncodedNode, never, never>) =>
    Schema.Union([
      Schema.Struct({ kind: endTag }),
      Schema.Struct({ kind: moreTag, next: self }),
    ]))($t1);
`,
  );
  assertStringIncludes(
    encoded(
      `type Node = { score: Int, total: Int, children: Node[] }
type EncodedNode = { score: Int, total: Int, children: EncodedNode[] }
`,
      "schemaStruct({ score: integer, total: integer, children: schemaArray(self) })",
    ),
    `  $t0 =
    ((self: Schema.Codec<Node, EncodedNode, never, never>) =>
      Schema.Struct({
        score: integer,
        total: integer,
        children: Schema.Array(self),
      }))($t1);
`,
  );
});

Deno.test("a recursive schema whose body always spans lines stays beside the = only when the first line of the body fits beside the arrow like deno fmt (F60)", () => {
  const optional = (name: string) =>
    oneModule(
      RECURSIVE_HEAD +
        `type ${name} = { next?: ${name} }
export const node: Schema<${name}> = schemaRecursive((self: Schema<${name}>): Schema<${name}> => schemaStruct({ next: schemaOptionalKey(self) }))\n`,
    );
  assertStringIncludes(
    optional("OptNode"),
    `  $t0 = ((self: Schema.Codec<OptNode, OptNode, never, never>) =>
    Schema.Struct({
      next: Schema.make<
        (Schema.Codec<OptNode, OptNode, never, never> & {
          readonly "~type.make.in": OptNode;
          readonly "~type.optionality": "optional";
          readonly "~encoded.optionality": "optional";
          readonly "~type.constructor.default": "no-default";
        })
      >(Schema.optionalKey(self).ast),
    }))($t1);
`,
  );
  assertStringIncludes(
    optional("OptNodes"),
    `  $t0 =
    ((self: Schema.Codec<OptNodes, OptNodes, never, never>) =>
      Schema.Struct({
        next: Schema.make<
          (Schema.Codec<OptNodes, OptNodes, never, never> & {
            readonly "~type.make.in": OptNodes;
            readonly "~type.optionality": "optional";
            readonly "~encoded.optionality": "optional";
            readonly "~type.constructor.default": "no-default";
          })
        >(Schema.optionalKey(self).ast),
      }))($t1);
`,
  );
});

Deno.test("a suspended field value beside a long label breaks after suspend( or before .suspend like deno fmt (F63)", () => {
  const linked = (label: string) =>
    oneModule(
      `type Node = { kind: "end" } | { kind: "more", ${label}: Node }\nexport const node: Schema<Node> = schema()\n`,
    );
  assertStringIncludes(
    linked("theNextNodeOfThisLinkedChainOfTaggedRecords"),
    `    theNextNodeOfThisLinkedChainOfTaggedRecords: Schema.suspend(
      (): Schema.Codec<Node, NodeEncoded> => Node,
    ),
`,
  );
  assertStringIncludes(
    linked("theNextNodeOfThisLinkedChainOfTaggedRecordsThatTheParserRead"),
    `    theNextNodeOfThisLinkedChainOfTaggedRecordsThatTheParserRead: Schema
      .suspend((): Schema.Codec<Node, NodeEncoded> => Node),
`,
  );
});

Deno.test("a failure union that does not fit in broken type arguments takes one line for each member like deno fmt (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nerror Aaaaaaaaaaaaaaaaaaaaaaaa = { code: Int }\nerror Bbbbbbbbbbbbbbbbbbbbbbbbb = { code: Int }\nerror Cccccccccccccccccccccccc = { code: Int }\nerror Dddddddddddddddddddddddd = { code: Int }\nexport const pick = (a: Int): Int fails Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc | Dddddddddddddddddddddddd ~> { sleep(1ms)\n  a }\n",
    ),
    "export const pick = (a: Int): Effect.Effect<\n  Int,\n  | Aaaaaaaaaaaaaaaaaaaaaaaa\n  | Bbbbbbbbbbbbbbbbbbbbbbbbb\n  | Cccccccccccccccccccccccc\n  | Dddddddddddddddddddddddd\n> =>\n",
  );
});

Deno.test("a failure union that fits its line in broken type arguments stays on one line (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nerror Aaaaaaaaaaaaaaaaaaaaaaaa = { code: Int }\nerror Bbbbbbbbbbbbbbbbbbbbbbbbb = { code: Int }\nexport const pick = (a: Int): Int fails Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb ~> { sleep(1ms)\n  a }\n",
    ),
    "export const pick = (a: Int): Effect.Effect<\n  Int,\n  Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb\n> =>\n",
  );
});

Deno.test("a failure union whose line and comma end at column 80 stays on one line (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nservice Clk { now(): Int }\nerror Aaaaaaaaaaaaaaaaaaaaaaaa = { code: Int }\nerror Bbbbbbbbbbbbbbbbbbbbbbbbb = { code: Int }\nerror Cccccccccccccccccccccc = { code: Int }\nexport const pick = (a: Int): Int fails Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccc with Clk.now ~> Clk.now()\n",
    ),
    "  Int,\n  Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccc,\n  Clk\n",
  );
});

Deno.test("a failure union whose line and comma end at column 81 takes one line for each member (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nservice Clk { now(): Int }\nerror Aaaaaaaaaaaaaaaaaaaaaaaa = { code: Int }\nerror Bbbbbbbbbbbbbbbbbbbbbbbbb = { code: Int }\nerror Ccccccccccccccccccccccc = { code: Int }\nexport const pick = (a: Int): Int fails Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Ccccccccccccccccccccccc with Clk.now ~> Clk.now()\n",
    ),
    "  Int,\n  | Aaaaaaaaaaaaaaaaaaaaaaaa\n  | Bbbbbbbbbbbbbbbbbbbbbbbbb\n  | Ccccccccccccccccccccccc,\n  Clk\n",
  );
});

Deno.test("a single requirement that does not fit in broken type arguments has no leading bar (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nservice Ssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssss { op(): Int }\nexport const pick = (a: Int): Int with Ssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssss.op ~> Ssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssss.op()\n",
    ),
    "export const pick = (a: Int): Effect.Effect<\n  Int,\n  never,\n  Ssss",
  );
});

Deno.test("a recursive union alias that ends at column 81 takes one line for each member like deno fmt (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\ntype Node = { next: Tree }\ntype Tree = Aaaaaaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb | Node\n",
    ),
    "type Tree =\n  | Aaaaaaaaaaaaaaaaaaaaaaaaaaaa\n  | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n  | Node;\ntype TreeEncoded =\n  | Schema.Codec.Encoded<typeof Aaaaaaaaaaaaaaaaaaaaaaaaaaaa>\n  | Schema.Codec.Encoded<typeof Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb>\n  | NodeEncoded;\n",
  );
});

Deno.test("a recursive union alias that ends at column 80 stays on one line (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\ntype Node = { next: Tree }\ntype Tree = Aaaaaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb | Node\n",
    ),
    "type Tree = Aaaaaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb | Node;\ntype TreeEncoded =\n  | Schema.Codec.Encoded<typeof Aaaaaaaaaaaaaaaaaaaaaaaaaaa>\n",
  );
});

Deno.test("a union parameter that does not fit takes one line for each member below its label (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\ntype Cccccccccccccccccccccccc = { n: Int }\nexport const run = (f: (a: Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc, b: Int) ~> Int): Int => 1\n",
    ),
    "  f: (\n    a:\n      | Aaaaaaaaaaaaaaaaaaaaaaaa\n      | Bbbbbbbbbbbbbbbbbbbbbbbb\n      | Cccccccccccccccccccccccc,\n    b: Int,\n  ) => Effect.Effect<Int>,\n",
  );
});

Deno.test("a union parameter whose line and comma end at column 80 stays beside its label (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\nexport const run = (f: (a: Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, b: Int) ~> Int): Int => 1\n",
    ),
    "    a: Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n    b: Int,\n",
  );
});

Deno.test("a union parameter whose line and comma end at column 81 takes one line for each member (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\nexport const run = (f: (a: Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, b: Int) ~> Int): Int => 1\n",
    ),
    "    a:\n      | Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n      | Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n    b: Int,\n",
  );
});

Deno.test("a union record field that does not fit takes one line for each member below its label (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\ntype Cccccccccccccccccccccccc = { n: Int }\nexport const run = (f: (a: { f: Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc, g: Int }) ~> Int): Int => 1\n",
    ),
    "    a: {\n      readonly f:\n        | Aaaaaaaaaaaaaaaaaaaaaaaa\n        | Bbbbbbbbbbbbbbbbbbbbbbbb\n        | Cccccccccccccccccccccccc;\n      readonly g: Int;\n    },\n",
  );
});

Deno.test("a union record field that fits stays on one line (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype A = { n: Int }\ntype B = { n: Int }\nexport const run = (f: (a: { f: A | B, g: Int }) ~> Int): Int => 1\n",
    ),
    "f: (a: { readonly f: A | B; readonly g: Int }) => Effect.Effect<Int>,\n",
  );
});

Deno.test("a union result of a function type without parameters takes one line for each member below the arrow (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\ntype Cccccccccccccccccccccccc = { n: Int }\nexport const run = (f: () => Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc): Int => 1\n",
    ),
    "  f: () =>\n    | Aaaaaaaaaaaaaaaaaaaaaaaa\n    | Bbbbbbbbbbbbbbbbbbbbbbbb\n    | Cccccccccccccccccccccccc,\n",
  );
});

Deno.test("a union result that does not fit after the broken parameters takes one line for each member (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\ntype Cccccccccccccccccccccccc = { n: Int }\nexport const run = (f: (x: Int) => Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc): Int => 1\n",
    ),
    "  f: (\n    a: Int,\n  ) =>\n    | Aaaaaaaaaaaaaaaaaaaaaaaa\n    | Bbbbbbbbbbbbbbbbbbbbbbbb\n    | Cccccccccccccccccccccccc,\n",
  );
});

Deno.test("a union result that fits after the broken parameters stays on one line (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbb = { n: Int }\nexport const run = (f: (x: Int) => Aaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbb): Int => 1\n",
    ),
    "  f: (a: Int) => Aaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbb,\n",
  );
});

Deno.test("a union result of an effect that does not fit takes one line for each member in the type arguments (F37)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaa = { n: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbb = { n: Int }\ntype Cccccccccccccccccccccccc = { n: Int }\nexport const run = (f: (x: Int) ~> Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc): Int => 1\n",
    ),
    "  f: (a: Int) => Effect.Effect<\n    | Aaaaaaaaaaaaaaaaaaaaaaaa\n    | Bbbbbbbbbbbbbbbbbbbbbbbb\n    | Cccccccccccccccccccccccc\n  >,\n",
  );
});

const LONG_UNION_TYPES =
  "type Int = int\ntype Aaaaaaaaaaaaaaaaaaaaaaaa = { a: Int }\ntype Bbbbbbbbbbbbbbbbbbbbbbbbb = { b: Int }\ntype Cccccccccccccccccccccccc = { c: Int }\n";

Deno.test("a union option parameter that does not fit in its brackets takes one line for each member (F37)", () => {
  assertStringIncludes(
    oneModule(
      LONG_UNION_TYPES +
        "export const f = (x: Option<Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc>): Int => 1\n",
    ),
    "export const f = (\n  x: Option.Option<\n    | Aaaaaaaaaaaaaaaaaaaaaaaa\n    | Bbbbbbbbbbbbbbbbbbbbbbbbb\n    | Cccccccccccccccccccccccc\n  >,\n): Int => 1;\n",
  );
});

Deno.test("a union tuple element that does not fit takes one line for each member (F37)", () => {
  assertStringIncludes(
    oneModule(
      LONG_UNION_TYPES +
        "export const f = (x: [Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc, Int]): Int => 1\n",
    ),
    "export const f = (\n  x: readonly [\n    | Aaaaaaaaaaaaaaaaaaaaaaaa\n    | Bbbbbbbbbbbbbbbbbbbbbbbbb\n    | Cccccccccccccccccccccccc,\n    Int,\n  ],\n): Int => 1;\n",
  );
});

Deno.test("a union option result that does not fit in its brackets takes one line for each member (F37)", () => {
  assertStringIncludes(
    oneModule(
      LONG_UNION_TYPES +
        "export const f = (x: Int): Option<Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc> => None\n",
    ),
    "export const f = (\n  x: Int,\n): Option.Option<\n  | Aaaaaaaaaaaaaaaaaaaaaaaa\n  | Bbbbbbbbbbbbbbbbbbbbbbbbb\n  | Cccccccccccccccccccccccc\n> => Option.none();\n",
  );
});

Deno.test("a union stream element that does not fit in its brackets takes one line for each member (F37)", () => {
  assertStringIncludes(
    oneModule(
      LONG_UNION_TYPES +
        "export const f = (s: Stream<Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc>): Int => 1\n",
    ),
    "export const f = (\n  s: Stream.Stream<\n    | Aaaaaaaaaaaaaaaaaaaaaaaa\n    | Bbbbbbbbbbbbbbbbbbbbbbbbb\n    | Cccccccccccccccccccccccc\n  >,\n): Int => 1;\n",
  );
});

Deno.test("a union option field of a record type that does not fit in its brackets takes one line for each member (F37)", () => {
  assertStringIncludes(
    oneModule(
      LONG_UNION_TYPES +
        "export type R = { run: (x: Int) ~> Int, field: Option<Aaaaaaaaaaaaaaaaaaaaaaaa | Bbbbbbbbbbbbbbbbbbbbbbbbb | Cccccccccccccccccccccccc> }\nexport const f = (r: R): Int => 1\n",
    ),
    "  readonly field: Option.Option<\n    | Aaaaaaaaaaaaaaaaaaaaaaaa\n    | Bbbbbbbbbbbbbbbbbbbbbbbbb\n    | Cccccccccccccccccccccccc\n  >;\n};\n",
  );
});

Deno.test("a function member of a union alias keeps its parentheses (F37)", () => {
  const text = oneModule(
    `export type Int = int
export type Handler = ((value: Int) ~> Int) | Int
export const pick = (h: Handler): Int => 1
`,
  );
  assertStringIncludes(
    text,
    "export type Handler = ((a: Int) => Effect.Effect<Int>) | Int;\n",
  );
});

Deno.test("a conditional that fits on one line stays flat (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const pick = (tttt: Bool, aaaaaa: Int): Option<Int> =>\n  if (tttt) { None } else { Some(aaaaaa) }\n",
    ),
    "  $boolean(tttt) ? Option.none() : Option.some<Int>(aaaaaa);\n",
  );
});

Deno.test("a conditional whose alternate fits on a line of its own puts ? and : on their own lines (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const pick = (tttt: Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Option<Int> =>\n  if (tttt) { None } else { Some(aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) }\n",
    ),
    "  $boolean(tttt)\n    ? Option.none()\n    : Option.some<Int>(aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa);\n",
  );
});

Deno.test("a conditional whose alternate ends at column 81 on its own line breaks inside the alternate (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const pick = (tttt: Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Option<Int> =>\n  if (tttt) { None } else { Some(aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) }\n",
    ),
    "  $boolean(tttt) ? Option.none() : Option.some<Int>(\n    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n  );\n",
  );
});

Deno.test("a conditional whose first line does not fit puts ? and : on their own lines and breaks the alternate (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const pick = (tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt: Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Option<Int> =>\n  if (tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt) { None } else { Some(aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) }\n",
    ),
    "  $boolean(tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt)\n    ? Option.none()\n    : Option.some<Int>(\n      aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n    );\n",
  );
});

Deno.test("a conditional with a call that hugs an array keeps the test and the head of the alternate on one line (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const pick = (done: Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): Option<[Int, Int]> =>\n  if (done) { None } else { Some([aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb]) }\n",
    ),
    "  $boolean(done) ? Option.none() : Option.some<readonly [Int, Int]>([\n    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n    bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n  ]);\n",
  );
});

Deno.test("a conditional whose alternate is a parenthesized arrow puts ? and : on their own lines (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const pick = (ttt: Bool, aaa: Int, bbb: Int): (x: Int) ~> Int =>\n  if (ttt) { (x: Int): Int => x } else { (x: Int): Int => x + aaa + bbb }\n",
    ),
    "  $boolean(ttt)\n    ? (($t0: Int) => Effect.succeed(((x: Int) => x)($t0)))\n    : (($t1: Int) =>\n      Effect.succeed(((x: Int) => $int($int(x + aaa) + bbb))($t1)));\n",
  );
});

Deno.test("a conditional whose alternate head holds a record type argument measures the type argument flat (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const other = (ttt: Bool, aaa: Int, bbb: Int): Option<Option<{ k: Int, j: Int }>> =>\n  if (ttt) { None } else { Some(if (ttt) { None } else { Some({ k: aaa, j: bbb }) }) }\n",
    ),
    "  $boolean(ttt)\n    ? Option.none()\n    : Option.some<Option.Option<{ readonly j: Int; readonly k: Int }>>(\n      $boolean(ttt)\n        ? Option.none()\n        : Option.some<{ readonly j: Int; readonly k: Int }>({ k: aaa, j: bbb }),\n    );\n",
  );
});

Deno.test("a conditional with an array alternate keeps the test and the opening bracket on one line (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const pick = (ttt: Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): Int[] =>\n  if (ttt) { [] } else { [aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb] }\n",
    ),
    "  $boolean(ttt) ? [] : [\n    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n    bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n  ];\n",
  );
});

Deno.test("a conditional whose consequent spans lines puts ? and : on their own lines (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\ntype R = { f: (x: Int) ~> Int }\nconst make = (n: Int, m: Int): R => ({ f: (x: Int): Int => x + n + m })\nexport const hard = (ttt: Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): R =>\n  if (ttt) { { f: (x: Int): Int => { const y = x + 1\n    y } } } else { make(aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) }\n",
    ),
    "  $boolean(ttt)\n    ? {\n      f: (x: Int) =>\n        Effect.succeed(\n          (() => {\n            const y: Int = $int(x + 1);\n            return y;\n          })(),\n        ),\n    }\n    : make(\n      aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n      bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n    );\n",
  );
});

Deno.test("a conditional with a record alternate keeps the test and the opening brace on one line (F42)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\ntype P = { k: Int, j: Int }\nexport const pick = (ttt: Bool, r: P, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): P =>\n  if (ttt) { r } else { { k: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, j: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb } }\n",
    ),
    "  $boolean(ttt) ? r : {\n    k: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n    j: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n  };\n",
  );
});

Deno.test("an object argument with a property that spans lines puts each property on a line of its own like deno fmt (F41)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport error Bad = { kind: Int }\nconst risky = (n: Int): Int fails Bad ~> if (n > 0) { n } else { fail(Bad({ kind: n })) }\nexport const run = (n: Int): Int fails Bad ~>\n  try { risky(n) } catch { Bad(error) => if (error.kind === 1) { 0 } else { fail(error) } }\n",
    ),
    '  }).pipe(\n    Effect.catchTags({\n      "m#Bad": (error) =>\n        Effect.gen(function* () {\n          return error.kind === 1 ? 0 : (yield* Effect.fail(error));\n        }),\n    }),\n  );\n',
  );
});

Deno.test("a tuple type that does not fit puts each element on a line of its own like deno fmt (F43)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport const tupleInTuple = (): [(() ~> Int)[], Int] => [[() => 1], 2]\n",
    ),
    "export const tupleInTuple = (): readonly [\n  ReadonlyArray<() => Effect.Effect<Int>>,\n  Int,\n] => [[() => Effect.succeed(1)], 2];\n",
  );
});

Deno.test("a tuple element that does not fit breaks its type argument like deno fmt (F43)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport type Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa = { k: Int }\nexport const f = (x: [Option<Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa>, Int]): Int => 1\n",
    ),
    "export const f = (\n  x: readonly [\n    Option.Option<\n      Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n    >,\n    Int,\n  ],\n): Int => 1;\n",
  );
});

Deno.test("a curried closure with an array body keeps the bracket beside the last arrow like deno fmt (F44)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport const closureResult = (): () => (() ~> Int)[] => () => [() => 1]\n",
    ),
    "export const closureResult =\n  (): () => ReadonlyArray<() => Effect.Effect<Int>> => () => [\n    () => Effect.succeed(1),\n  ];\n",
  );
});

Deno.test("a conditional with a parenthesized yield alternate keeps the test and the head of the call on one line like deno fmt (F47)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttt: Bool, g: (x: Int) ~> Int[], aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): Int[] ~>\n  if (ttt) { [] } else { g(aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) }\n",
    ),
    "    return $boolean(ttt) ? [] : (yield* g(\n      $int(\n        $int(\n          aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa +\n            bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n        ) + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n      ),\n    ));\n",
  );
});

Deno.test("a conditional whose alternate calls a lifted arrow puts the question mark and the colon on lines of their own like deno fmt (F49)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nservice Clock { tick(n: Int): Int }\ntype PureFn = () => Int\nconst pureFn = (): Int => 1\nconst effFn = (): Int with Clock.tick ~> Clock.tick(0)\nconst makePure = (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): PureFn => pureFn\nexport const upd = (flag: Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): void with Clock.tick ~> {\n  const r = makeRef(effFn)\n  setRef(r, if (flag) { effFn } else { makePure(aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) })\n}\n",
    ),
    "      $boolean(flag)\n        ? effFn\n        : (($t0) => () => Effect.succeed($t0()))(\n          makePure(\n            aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n            bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n          ),\n        ),\n",
  );
});

Deno.test("a constant type that does not fit beside its colon moves below it like deno fmt (F45)", () => {
  assertStringIncludes(
    oneModule(
      "type Text = string\nexport const aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Schema<Text> = schema()\n",
    ),
    "export const aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:\n  Schema.Codec<Text, Text, never, never> = Schema.toType(Text);\n",
  );
});

Deno.test("a constant value that does not fit moves below its equals sign like deno fmt (F45)", () => {
  const text = oneModule(
    "type Int = int\nexport const cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc: Int = 1\nexport const dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd: Int = 1\n",
  );
  assertStringIncludes(
    text,
    "export const cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc: Int =\n  1;\n",
  );
  assertStringIncludes(
    text,
    "export const dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd:\n  Int = 1;\n",
  );
});

Deno.test("a local binding whose name does not fit beside its type breaks after the colon like deno fmt (PH24)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport const f = (n: Int): Int => {\n  const nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn: Int = n + 1\n  nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn\n}\n",
    ),
    "  const nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn:\n    Int = $int(n + 1);\n",
  );
});

Deno.test("a Some whose type argument does not fit puts it on lines of its own like deno fmt (PH23)", () => {
  assertStringIncludes(
    oneModule(
      "type IntVal = int\nconst sumMaker = (n: IntVal) => (m: IntVal) => ({ leftSideWithLongName: n, rightSideWithLongName: m, totalWithLongName: n + m })\nexport const firstLeft = (n: IntVal): IntVal => {\n  const maybe = Some(sumMaker(n))\n  match (maybe) { Some(f) => f(1).leftSideWithLongName, None => 0 }\n}\n",
    ),
    "  > = Option.some<\n    (a: IntVal) => {\n      readonly leftSideWithLongName: IntVal;\n      readonly rightSideWithLongName: IntVal;\n      readonly totalWithLongName: IntVal;\n    }\n  >(sumMaker(n));\n",
  );
});

Deno.test("a Some of an array of records puts its type argument on a line of its own like deno fmt (PH23)", () => {
  assertStringIncludes(
    oneModule(
      "type IntVal = int\nexport const run = (n: IntVal): Option<{ fffffff: IntVal, ggggggg: IntVal }[]> => Some([{ fffffff: n, ggggggg: n }])\n",
    ),
    "  Option.some<\n    ReadonlyArray<{ readonly fffffff: IntVal; readonly ggggggg: IntVal }>\n  >([{ fffffff: n, ggggggg: n }]);\n",
  );
});

Deno.test("a local binding whose Option.some< does not fit beside the = breaks before the dot like deno fmt (F67)", () => {
  assertStringIncludes(
    oneModule(
      "type Ttttttttttttttttttttttt = int\nexport const run = (x: Ttttttttttttttttttttttt): Option<Ttttttttttttttttttttttt[]> => {\n  const maybe = Some([x])\n  maybe\n}\n",
    ),
    "  const maybe: Option.Option<ReadonlyArray<Ttttttttttttttttttttttt>> = Option\n    .some<ReadonlyArray<Ttttttttttttttttttttttt>>([x]);\n",
  );
});

Deno.test("a constant whose Option.some< does not fit beside the = breaks before the dot like deno fmt (F67)", () => {
  assertStringIncludes(
    oneModule(
      "type Tttttttttttttttt = int\nexport const maybe: Option<Tttttttttttttttt[]> = Some([])\n",
    ),
    "export const maybe: Option.Option<ReadonlyArray<Tttttttttttttttt>> = Option\n  .some<ReadonlyArray<Tttttttttttttttt>>([]);\n",
  );
});

Deno.test("a constant type that fits with its = keeps a tuple type argument on one line like deno fmt (F68)", () => {
  assertStringIncludes(
    oneModule(
      "type Tttttttttttt = int\ntype Uuuuuuuuuuuu = int\nexport const maybe: Option<[Tttttttttttt, Uuuuuuuuuuuu]> = Some([1, 2])\n",
    ),
    "export const maybe: Option.Option<readonly [Tttttttttttt, Uuuuuuuuuuuu]> =\n  Option.some<readonly [Tttttttttttt, Uuuuuuuuuuuu]>([1, 2]);\n",
  );
});

Deno.test("a constant type that fits with its = keeps a nested tuple type argument on one line like deno fmt (F68)", () => {
  assertStringIncludes(
    oneModule(
      "type Ttttt = int\ntype Uuuuu = int\nexport const maybe: Option<[Ttttt, Uuuuu][]> = Some([[1, 2]])\n",
    ),
    "export const maybe: Option.Option<ReadonlyArray<readonly [Ttttt, Uuuuu]>> =\n  Option.some<ReadonlyArray<readonly [Ttttt, Uuuuu]>>([[1, 2]]);\n",
  );
});

Deno.test("a constant type whose opening bracket fits beside its colon breaks at its brackets like deno fmt (F45)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport const cccccccccccccccccccccccccccccccccccccccccccccccccc: Int[] = [1, 2, 3]\n",
    ),
    "export const cccccccccccccccccccccccccccccccccccccccccccccccccc: ReadonlyArray<\n  Int\n> = [1, 2, 3];\n",
  );
});

Deno.test("a constant value whose name does not fit beside the last line of a broken type moves below its equals sign like deno fmt (F64)", () => {
  const text = oneModule(
    "type Int = int\nconst bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int[] = [1]\nconst eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee: Int[] = [1]\nexport const cccccccccccccccccccccccccccccccccccccccccccccccccc: Int[] = bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\nexport const dccccccccccccccccccccccccccccccccccccccccccccccccc: Int[] = eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\n",
  );
  assertStringIncludes(
    text,
    "export const cccccccccccccccccccccccccccccccccccccccccccccccccc: ReadonlyArray<\n  Int\n> = bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb;\n",
  );
  assertStringIncludes(
    text,
    "export const dccccccccccccccccccccccccccccccccccccccccccccccccc: ReadonlyArray<\n  Int\n> =\n  eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee;\n",
  );
});

Deno.test("a constant type that breaks keeps its value beside = when the value fits after the last line (F64)", () => {
  assertStringIncludes(
    oneModule(
      "type Text = string\nconst tttttttttttttttttt: Schema<Text> = schema()\nexport const u: Schema<Text> = tttttttttttttttttt\n",
    ),
    "const tttttttttttttttttt: Schema.Codec<\n  Text,\n  Text,\n  never,\n  never\n> = Schema.toType(Text);\n",
  );
});

Deno.test("a conditional whose alternate is an arrow keeps the line up to the arrow together when the body does not fit below it like deno fmt (F51)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttt: Bool, ggggggggggg: (a: Int) ~> Int, aaaaaaaaaaa: Int): (a: Int) ~> Int =>\n  if (ttttttttttt) { ggggggggggg } else { (x: Int): Int => x + aaaaaaaaaaa + aaaaaaaaaaa }\n",
    ),
    "  $boolean(ttttttttttt) ? ggggggggggg : (($t0: Int) =>\n    Effect.succeed(\n      ((x: Int) => $int($int(x + aaaaaaaaaaa) + aaaaaaaaaaa))($t0),\n    ));\n",
  );
});

Deno.test("a conditional whose alternate is an arrow puts ? and : on lines of their own when the body fits below the arrow (F51)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttt: Bool, ggggggg: (a: Int) ~> Int, aaaaaaa: Int): (a: Int) ~> Int =>\n  if (ttttttt) { ggggggg } else { (x: Int): Int => x + aaaaaaa + aaaaaaa }\n",
    ),
    "  $boolean(ttttttt)\n    ? ggggggg\n    : (($t0: Int) =>\n      Effect.succeed(((x: Int) => $int($int(x + aaaaaaa) + aaaaaaa))($t0)));\n",
  );
});

Deno.test("a conditional whose alternate calls an arrow with a block keeps the line up to the brace together like deno fmt (F52)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt: Bool, xs: Int[], aaa: Int): Int[] =>\n  if (tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt) { [] } else { xs |> map((x) => x + aaa) }\n",
    ),
    "  $boolean(tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt)\n    ? []\n    : (() => {\n      const $p1: ReadonlyArray<Int> = xs;\n      return $p1.map((x) => $int(x + aaa));\n    })();\n",
  );
});

Deno.test("a conditional whose alternate calls an arrow with a block puts ? and : on lines of their own when the line up to the brace does not fit (F52)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt: Bool, xs: Int[], aaa: Int): Int[] =>\n  if (ttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt) { [] } else { xs |> map((x) => x + aaa) }\n",
    ),
    "  $boolean(ttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt)\n    ? []\n    : (() => {\n      const $p1: ReadonlyArray<Int> = xs;\n      return $p1.map((x) => $int(x + aaa));\n    })();\n",
  );
});

Deno.test("a conditional whose alternate is an effectful arrow keeps the line up to the arrow together like deno fmt (F55)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport error Stop = {}\nexport service Probe { next(n: Int): Int fails Stop }\nexport const one = (ttttttttttttttt: Bool, ggggggggggggggg: (a: Int) ~> Int[] fails Stop with Probe.next, aaaaaaaaaaaaaaa: Int): (a: Int) ~> Int[] fails Stop with Probe.next =>\n  if (ttttttttttttttt) { ggggggggggggggg } else { (x: Int): Int[] fails Stop with Probe.next ~> [Probe.next(x), aaaaaaaaaaaaaaa] }\n",
    ),
    "  $boolean(ttttttttttttttt)\n    ? ggggggggggggggg\n    : ((x: Int) =>\n      Effect.gen(function* () {\n        return [yield* Probe.use(($s) => $s.next(x)), aaaaaaaaaaaaaaa];\n      }));\n",
  );
});

Deno.test("a conditional whose alternate is an effectful arrow puts ? and : on lines of their own when the line through the brace passes 80 columns (F55)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport error Stop = {}\nexport service Probe { next(n: Int): Int fails Stop }\nexport const one = (tttttttttttttttttt: Bool, ggggggggggggggggg: (a: Int) ~> Int[] fails Stop with Probe.next, aaaaaaaaaaaaaaa: Int): (a: Int) ~> Int[] fails Stop with Probe.next =>\n  if (tttttttttttttttttt) { ggggggggggggggggg } else { (x: Int): Int[] fails Stop with Probe.next ~> [Probe.next(x), aaaaaaaaaaaaaaa] }\n",
    ),
    "  $boolean(tttttttttttttttttt)\n    ? ggggggggggggggggg\n    : ((x: Int) =>\n      Effect.gen(function* () {\n        return [yield* Probe.use(($s) => $s.next(x)), aaaaaaaaaaaaaaa];\n      }));\n",
  );
});

Deno.test("a lifted arrow keeps the line through the open parenthesis of its call and puts the argument on a line of its own like deno fmt (F54)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttttttttttt: Bool, ggggggggggggggggggg: (a: Int) ~> Int, aaaaaaaaaaaaaaaaaaa: Int): (a: Int) ~> Int =>\n  if (ttttttttttttttttttt) { ggggggggggggggggggg } else { (x: Int): Int => x + aaaaaaaaaaaaaaaaaaa + aaaaaaaaaaaaaaaaaaa }\n",
    ),
    "  $boolean(ttttttttttttttttttt)\n    ? ggggggggggggggggggg\n    : (($t0: Int) =>\n      Effect.succeed(\n        ((x: Int) => $int($int(x + aaaaaaaaaaaaaaaaaaa) + aaaaaaaaaaaaaaaaaaa))(\n          $t0,\n        ),\n      ));\n",
  );
});

Deno.test("a lifted arrow indents the argument of its call one level deeper when its body moves below the arrow like deno fmt (F54)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttttttttttttttt: Bool, ggggggggggggggggggggggg: (a: Int) ~> Int, aaaaaaaaaaaaaaaaaaaaaaa: Int): (a: Int) ~> Int =>\n  if (ttttttttttttttttttttttt) { ggggggggggggggggggggggg } else { (x: Int): Int => x + aaaaaaaaaaaaaaaaaaaaaaa + aaaaaaaaaaaaaaaaaaaaaaa }\n",
    ),
    "  $boolean(ttttttttttttttttttttttt)\n    ? ggggggggggggggggggggggg\n    : (($t0: Int) =>\n      Effect.succeed(\n        ((x: Int) =>\n          $int($int(x + aaaaaaaaaaaaaaaaaaaaaaa) + aaaaaaaaaaaaaaaaaaaaaaa))(\n            $t0,\n          ),\n      ));\n",
  );
});

Deno.test("a lifted curried arrow indents the argument of its call one level deeper when its body moves below the last arrow like deno fmt (F54)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttttttttttttttttttttttt: Bool, ggggggggggggggggggggggggggggggg: (a: Int) ~> (b: Int) ~> Int, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): (a: Int) ~> (b: Int) ~> Int =>\n  if (ttttttttttttttttttttttttttttttt) { ggggggggggggggggggggggggggggggg } else { (x: Int): (b: Int) ~> Int => (y: Int): Int => x + y + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa }\n",
    ),
    "  $boolean(ttttttttttttttttttttttttttttttt)\n    ? ggggggggggggggggggggggggggggggg\n    : (($t0: Int) =>\n      Effect.succeed(\n        ((x: Int) => (y: Int) =>\n          Effect.succeed($int($int(x + y) + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)))(\n            $t0,\n          ),\n      ));\n",
  );
});

Deno.test("a broken comparison in an arrow body indents its second line like deno fmt (F54)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttttttttttttttttttttttt: Bool, ggggggggggggggggggggggggggggggg: (a: Int) ~> Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): (a: Int) ~> Bool =>\n  if (ttttttttttttttttttttttttttttttt) { ggggggggggggggggggggggggggggggg } else { (x: Int): Bool => x > aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa }\n",
    ),
    "  $boolean(ttttttttttttttttttttttttttttttt)\n    ? ggggggggggggggggggggggggggggggg\n    : (($t0: Int) =>\n      Effect.succeed(\n        ((x: Int) =>\n          x >\n            $int(\n              aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,\n            ))($t0),\n      ));\n",
  );
});

Deno.test("a conditional whose consequent hugs an arrow with a block puts the question mark and the colon on lines of their own like deno fmt (F46)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const hard = (ttt: Bool, aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): Option<(x: Int) ~> Int> =>\n  if (ttt) { Some((x: Int): Int => { const y = x + 1\n    y }) } else { Some((x: Int): Int => x + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) }\n",
    ),
    "  $boolean(ttt)\n    ? Option.some<(a: Int) => Effect.Effect<Int>>((x: Int) =>\n      Effect.succeed(\n        (() => {\n          const y: Int = $int(x + 1);\n          return y;\n        })(),\n      )\n    )\n    : Option.some<(a: Int) => Effect.Effect<Int>>((x: Int) =>\n      Effect.succeed(\n        $int(\n          $int(x + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) +\n            bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n        ),\n      )\n    );\n",
  );
});

Deno.test("a binding of a builtin call keeps yield* beside the equals sign and breaks before the dot when the call does not fit, like deno fmt (F40)", () => {
  assertStringIncludes(
    oneModule(
      "type Tttt = int\nexport const one = (x: Tttt): Tttt ~> {\n  const v = makeRef(x)\n  getRef(v)\n}\n",
    ),
    "    const v: SynchronizedRef.SynchronizedRef<Tttt> = yield* SynchronizedRef\n      .make(x);\n",
  );
});

Deno.test("a binding of a race breaks before the dot when the line through the module name fits and the open parenthesis does not, like deno fmt (F40)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport const one = (aaaa: Int, bbbb: Int): Int ~> {\n  const vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv = race(aaaa, bbbb)\n  vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv\n}\n",
    ),
    "    const vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv: Int = yield* Effect\n      .race(\n        Effect.suspend(() => Effect.succeed(aaaa)),\n        Effect.suspend(() => Effect.succeed(bbbb)),\n      );\n",
  );
});

Deno.test("a constant whose None ends at column 80 before its semicolon breaks before the dot like deno fmt (F40)", () => {
  assertStringIncludes(
    oneModule(
      "type Tttt = int\nexport const vvvvvvvvvvvvvvvvvvvvvvvvvvvvvv: Option<Tttt> = None\n",
    ),
    "export const vvvvvvvvvvvvvvvvvvvvvvvvvvvvvv: Option.Option<Tttt> = Option\n  .none();\n",
  );
});

Deno.test("a binding whose type fits through its open bracket and not through the equals sign breaks the type argument like deno fmt (F40)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport const one = (): Int ~> {\n  const vvvvvvvvvvvvvvvvvvvvvvvvvvvv = makeRef(0)\n  getRef(vvvvvvvvvvvvvvvvvvvvvvvvvvvv)\n}\n",
    ),
    "    const vvvvvvvvvvvvvvvvvvvvvvvvvvvv: SynchronizedRef.SynchronizedRef<\n      number\n    > = yield* SynchronizedRef.make(0);\n",
  );
});

Deno.test("a constant whose type fits through its open bracket and not through the equals sign breaks the type argument like deno fmt (F40)", () => {
  assertStringIncludes(
    oneModule(
      "type Tttt = int\nexport const vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv: Option<Tttt> = None\n",
    ),
    "export const vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv: Option.Option<\n  Tttt\n> = Option.none();\n",
  );
});

Deno.test("a tuple element that ends at column 80 before its comma breaks its type argument like deno fmt (F43)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport type Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa = { k: Int }\nexport const f = (x: [Option<Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa>, Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa[]]): [Option<Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa>, Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa[]] => x\n",
    ),
    "): readonly [\n  Option.Option<\n    Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n  >,\n  ReadonlyArray<\n    Taaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n  >,\n] => x;\n",
  );
});

Deno.test("an inner type argument of a constant type breaks when it does not fit on its own line like deno fmt (F40)", () => {
  assertStringIncludes(
    oneModule(
      "type Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt = int\nexport const v: Option<Option<Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt>> = None\n",
    ),
    "export const v: Option.Option<\n  Option.Option<\n    Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt\n  >\n> = Option.none();\n",
  );
});

Deno.test("a function parameter that ends at column 80 before its comma breaks its type argument like deno fmt (F56)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt = int\nexport const f = (x: Option<Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt>): Int => 1\n",
    ),
    "export const f = (\n  x: Option.Option<\n    Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt\n  >,\n): Int => 1;\n",
  );
});

Deno.test("a function type parameter that ends at column 80 before its comma breaks its type argument like deno fmt (F56)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt = int\nexport type F = (x: Option<Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt>) ~> Int\n",
    ),
    "export type F = (\n  a: Option.Option<\n    Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttttt\n  >,\n) => Effect.Effect<Int>;\n",
  );
});

Deno.test("a closure parameter that ends at column 80 before its comma breaks its type argument like deno fmt (F56)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttt = int\nexport const f = (): Int => {\n  const g = (x: Option<Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttt>): Int => 1\n  g(None)\n}\n",
    ),
    "  ) => Int = (\n    x: Option.Option<\n      Tttttttttttttttttttttttttttttttttttttttttttttttttttttttttt\n    >,\n  ) => 1;\n",
  );
});

Deno.test("a lifted parameter that ends at column 80 before its comma breaks its type argument like deno fmt (F56)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Tttttttttttttttttttttttttttttttttttttttttttttttttttttttt = int\nservice Ccccc { tick(n: Int): Int }\nconst pureF = (x: Option<Tttttttttttttttttttttttttttttttttttttttttttttttttttttttt>): Int => 1\nconst run = (g: (x: Option<Tttttttttttttttttttttttttttttttttttttttttttttttttttttttt>) ~> Int with Ccccc.tick): Int with Ccccc.tick ~> 1\nexport const go = (): Int with Ccccc.tick ~> run(pureF)\n",
    ),
    "  run((\n    $t0: Option.Option<\n      Tttttttttttttttttttttttttttttttttttttttttttttttttttttttt\n    >,\n  ) => Effect.succeed(pureF($t0)));\n",
  );
});

Deno.test("a layer method parameter that ends at column 80 before its comma breaks its type argument like deno fmt (F59)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Tttttttttttttttttttttttttttttttttttttttttttttttttttt = int\nservice S { one(x: Option<Tttttttttttttttttttttttttttttttttttttttttttttttttttt>): Int }\nexport const live: Layer<S> = layer(S, { one: (x: Option<Tttttttttttttttttttttttttttttttttttttttttttttttttttt>) => 1 })\nexport const main = (): Int with S.one ~> S.one(None)\n",
    ),
    "    ($t0) => ({\n      one: (\n        $t1: Option.Option<\n          Tttttttttttttttttttttttttttttttttttttttttttttttttttt\n        >,\n      ) => $t0.one($t1),\n    }),\n",
  );
});

Deno.test("an unfold state parameter that ends at column 80 before its comma breaks its type argument like deno fmt (F59)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport error Boom = {}\ntype Tttttttttttttttttttttttttttttttttttttttt = int\nservice Clock { tick(n: Int): Int fails Boom }\ntype ParamPure = (n: Option<Tttttttttttttttttttttttttttttttttttttttt>) => Int\nconst paramPure = (n: Option<Tttttttttttttttttttttttttttttttttttttttt>): Int => 1\nconst paramEff = (n: Option<Tttttttttttttttttttttttttttttttttttttttt>): Int fails Boom with Clock.tick ~> Clock.tick(1)\nexport const runUnfold = (): Stream<Int, Boom, Clock.tick> =>\n  unfold(paramEff, (s) ~> {\n    const x = s(None)\n    if (x === 6) {\n      None\n    } else {\n      const p: [Int, ParamPure] = [x, paramPure]\n      Some(p)\n    }\n  })\n",
    ),
    "                  (\n                    $t3: Option.Option<\n                      Tttttttttttttttttttttttttttttttttttttttt\n                    >,\n                  ) => Effect.succeed($t2[1]($t3)),\n",
  );
});

/** A function that binds a decoded array of a record type with the name `name`. */
const decodedBinding = (name: string): string =>
  `type Int = int\nexport type ${name} = { k: Int }\nconst take = (xs: ${name}[]): Int => 1\nexport const go = (input: unknown): Int ~> {\n  const v: ${name}[] = schemaDecode(input)\n  take(v)\n}\n`;

Deno.test("a binding of a schema decode keeps yield* beside the equals sign and breaks the arguments when the line through the open parenthesis fits, like deno fmt (F40)", () => {
  assertStringIncludes(
    oneModule(decodedBinding("Llll")),
    "    const v: ReadonlyArray<Llll> = yield* Schema.decodeUnknownEffect(\n      Schema.toType(Schema.Array(Llll)),\n    )(input);\n",
  );
});

Deno.test("a binding of a schema decode breaks before the dot when the line through the open parenthesis does not fit, like deno fmt (F40)", () => {
  assertStringIncludes(
    oneModule(decodedBinding("Llllllllllllllll")),
    "    const v: ReadonlyArray<Llllllllllllllll> = yield* Schema\n      .decodeUnknownEffect(\n        Schema.toType(Schema.Array(Llllllllllllllll)),\n      )(input);\n",
  );
});

Deno.test("a call of two arguments puts an arrow that returns a called arrow on a line of its own like deno fmt (F38)", () => {
  assertStringIncludes(
    oneModule(
      'type Text = string\ntype Status = "pending" | "paid"\nexport const statusStream = (source: Stream<Status>): Stream<Text> =>\n  map(source, (s) => match s { "pending" => "p", "paid" => "q" })\n',
    ),
    '  Stream.map(\n    source,\n    (s) =>\n      (($t0: Status) =>\n        $t0 === "pending" ? "p" : $t0 === "paid" ? "q" : $unmatched($t0))(s),\n  );\n',
  );
});

Deno.test("a call of two arguments puts an arrow with a call body on a line of its own like deno fmt (F38)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nconst foooooooooooooooooooooooooooooooooooooooooooo = (a: Int, b: Int): Int => a\nexport const callStream = (source: Stream<Int>, other: Int): Stream<Int> =>\n  map(source, (s) => foooooooooooooooooooooooooooooooooooooooooooo(s, other))\n",
    ),
    "  Stream.map(\n    source,\n    (s) => foooooooooooooooooooooooooooooooooooooooooooo(s, other),\n  );\n",
  );
});

Deno.test("a call of two arguments puts an arrow with a conditional body on a line of its own like deno fmt (F38)", () => {
  assertStringIncludes(
    oneModule(
      'type Int = int\ntype Text = string\nexport const condStream = (source: Stream<Int>, other: Int): Stream<Text> =>\n  map(source, (s) => if (s === other) { "cccccccccccccccccccccccccccccccccccccccccccc" } else { "d" })\n',
    ),
    '  Stream.map(\n    source,\n    (s) => s === other ? "cccccccccccccccccccccccccccccccccccccccccccc" : "d",\n  );\n',
  );
});

Deno.test("a call of two arguments keeps an arrow with a block body on the line of the call like deno fmt (F38)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nconst foooooooooooooooooooooooooooooooooooooooooooo = (a: Int, b: Int): Int => a\nexport const blocked = (source: Stream<Int>): Stream<Int> =>\n  map(source, (s) => { const t = foooooooooooooooooooooooooooooooooooooooooooo(s, s)\n t })\n",
    ),
    "  Stream.map(source, (s) => {\n    const t: Int = foooooooooooooooooooooooooooooooooooooooooooo(s, s);\n    return t;\n  });\n",
  );
});

Deno.test("an effectful map of two arguments puts each argument on a line of its own when its arrow does not fit like deno fmt (F39)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\nexport error Stop = {}\nexport service Probe { next(n: Int): Int fails Stop }\nexport const run = (xsssssssssssssssssssssssssssssssssssssssssss: Int[], aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: Int): Int[] with Probe.next ~>\n  map(xsssssssssssssssssssssssssssssssssssssssssss, (x) ~> Probe.next(x + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa))\n",
    ),
    "  Effect.forEach(\n    xsssssssssssssssssssssssssssssssssssssssssss,\n    (x: Int) =>\n      Probe.use(($s) =>\n        $s.next($int(x + aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa))\n      ),\n  );\n",
  );
});

Deno.test("a conditional puts ? and : on lines of their own when a call alternate holds an arrow whose body fits below it like deno fmt (F50)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttt: Bool, aaa: Int): Option<(x: Int) ~> Int> =>\n  if (ttt) { None } else { Some((x: Int): Int => x + aaa) }\n",
    ),
    "  $boolean(ttt)\n    ? Option.none()\n    : Option.some<(a: Int) => Effect.Effect<Int>>((x: Int) =>\n      Effect.succeed($int(x + aaa))\n    );\n",
  );
});

Deno.test("a conditional keeps its test and the head of a call alternate on one line when the arrow of the call has an array body like deno fmt (F50)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (tttttttttttt: Bool, aaaaaaaaaaaa: Int): Option<(x: Int) => Int[]> =>\n  if (tttttttttttt) { None } else { Some((x: Int): Int[] => [x, aaaaaaaaaaaa]) }\n",
    ),
    "  $boolean(tttttttttttt)\n    ? Option.none()\n    : Option.some<(a: Int) => ReadonlyArray<Int>>((x: Int) => [\n      x,\n      aaaaaaaaaaaa,\n    ]);\n",
  );
});

Deno.test("a conditional keeps its test and the head of a call alternate on one line when the arrow of the call has an object body like deno fmt (F50)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\ntype Rec = { k: Int, j: Int }\nexport const one = (tttttttttttttttttt: Bool, aaaaaaaaaaaaaaaaaa: Int): Option<(x: Int) => Rec> =>\n  if (tttttttttttttttttt) { None } else { Some((x: Int): Rec => { k: x, j: aaaaaaaaaaaaaaaaaa }) }\n",
    ),
    "  $boolean(tttttttttttttttttt) ? Option.none() : Option.some<(a: Int) => Rec>((\n    x: Int,\n  ) => ({ k: x, j: aaaaaaaaaaaaaaaaaa }));\n",
  );
});

Deno.test("a conditional keeps a call alternate on one line when the arrow of the call has a body without a head like deno fmt (F50)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (tt: Bool, aa: Int): Option<(x: Int) => Int> =>\n  if (tt) { None } else { Some((x: Int): Int => x) }\n",
    ),
    "  $boolean(tt) ? Option.none() : Option.some<(a: Int) => Int>((x: Int) => x);\n",
  );
});

Deno.test("a conditional puts ? and : on lines of their own when the arrow body of a call alternate fits below the arrow with no text after it like deno fmt (F65)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttt: Bool, g: (f: (x: Int) ~> Int) ~> Int[], aaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbb: Int): Int[] ~>\n  if (ttttt) { [] } else { g((x: Int): Int => x + aaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbbbb) }\n",
    ),
    "    return $boolean(ttttt)\n      ? []\n      : (yield* g((x: Int) =>\n        Effect.succeed($int($int(x + aaaaaaaaaaaaaaa) + bbbbbbbbbbbbbbbbbbbbbb))\n      ));\n",
  );
});

Deno.test("a conditional that keeps the head of an arrow alternate on its line breaks the first bracket of the arrow body like deno fmt (F50)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttttttt: Bool, g: (f: (x: Int) ~> Int) ~> Int[], aaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbb: Int): Int[] ~>\n  if (ttttttttttttttt) { [] } else { g((x: Int): Int => x + aaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbbbbb) }\n",
    ),
    "    return $boolean(ttttttttttttttt) ? [] : (yield* g((x: Int) =>\n      Effect.succeed(\n        $int($int(x + aaaaaaaaaaaaaaa) + bbbbbbbbbbbbbbbbbbbbbbb),\n      )\n    ));\n",
  );
});

Deno.test("a conditional with an arrow alternate stays on one line when it fits like deno fmt (F50)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport error Stop = {}\nexport const one = (ttt: Bool, ggg: (a: Int) ~> Int fails Stop, aaa: Int): (a: Int) ~> Int fails Stop =>\n  if (ttt) { ggg } else { (x: Int): Int => x + aaa }\n",
    ),
    "): (a: Int) => Effect.Effect<Int, Stop> =>\n  $boolean(ttt)\n    ? ggg\n    : (($t0: Int) => Effect.succeed(((x: Int) => $int(x + aaa))($t0)));\n",
  );
});

Deno.test("a conditional keeps the head of an arrow alternate on its line two columns past the page for each arrow body below its arrow like deno fmt (F66)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (tttttttttttttttttttttttttt: Bool, g: (f: (x: Int) ~> Int) ~> Int[], aaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbb: Int): Int[] ~>\n  if (tttttttttttttttttttttttttt) { [] } else { g((x: Int): Int => x + aaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbbbbb) }\n",
    ),
    "    return $boolean(tttttttttttttttttttttttttt)\n      ? []\n      : (yield* g((x: Int) =>\n        Effect.succeed(\n          $int($int(x + aaaaaaaaaaaaaaa) + bbbbbbbbbbbbbbbbbbbbbbb),\n        )\n      ));\n",
  );
});

Deno.test("a conditional measures the parenthesis of a call alternate in the head of its arrow like deno fmt (F66)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttttttttttttttttttt: Bool, g: (f: (x: Int) ~> Int) ~> Int[], aaaaaaaaaaaaaaa: Int, bbbbbbbbbbbbbbbbbbbbbbb: Int): Int[] ~>\n  if (ttttttttttttttttttttttttttt) { [] } else { g((x: Int): Int => x + aaaaaaaaaaaaaaa + bbbbbbbbbbbbbbbbbbbbbbb) }\n",
    ),
    "    return $boolean(ttttttttttttttttttttttttttt)\n      ? []\n      : (yield* g((x: Int) =>\n        Effect.succeed(\n          $int($int(x + aaaaaaaaaaaaaaa) + bbbbbbbbbbbbbbbbbbbbbbb),\n        )\n      ));\n",
  );
});

Deno.test("a conditional that is the body of an arrow measures the head of an arrow alternate on the page like deno fmt (F66)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\ntype F = (a: Int) ~> Int\nexport const one = (tttttttttttttttttttttttttttttttttttttttt: Bool, ggg: F, aaaaaaaaaaaaaaa: Int, bbbbbbbbbb: Int): F =>\n  if (tttttttttttttttttttttttttttttttttttttttt) { ggg } else { (x: Int): Int => x + aaaaaaaaaaaaaaa + bbbbbbbbbb }\n",
    ),
    "): F =>\n  $boolean(tttttttttttttttttttttttttttttttttttttttt)\n    ? ggg\n    : (($t0: Int) =>\n      Effect.succeed(\n        ((x: Int) => $int($int(x + aaaaaaaaaaaaaaa) + bbbbbbbbbb))($t0),\n      ));\n",
  );
});

Deno.test("a conditional inside arrow bodies measures the head of a call alternate without an arrow on the page like deno fmt (F66)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nexport const one = (ttttttttttttttttttttttttttttttttttttttt: Bool, h: (f: (y: Int) ~> Option<Int>) ~> Int, bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int): Int ~>\n  h((y: Int): Option<Int> => if (ttttttttttttttttttttttttttttttttttttttt) { None } else { Some(y + bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) })\n",
    ),
    "    Effect.succeed(\n      $boolean(ttttttttttttttttttttttttttttttttttttttt)\n        ? Option.none()\n        : Option.some<Int>(\n          $int(\n            y + bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,\n          ),\n        ),\n    )\n",
  );
});

Deno.test("a conditional inside the arrow body of an arrow body keeps the head of an arrow alternate on its line like deno fmt (F66)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\ntype F = (a: Int) ~> Int\nexport const one = (tttttttttttttttttttttttttttttttttttt: Bool, h: (f: (y: Int) ~> F) ~> Int, ggg: F, aaaaaaaaaaaaaaa: Int, bbbbbbbbbb: Int): Int ~>\n  h((y: Int): F => if (tttttttttttttttttttttttttttttttttttt) { ggg } else { (x: Int): Int => x + aaaaaaaaaaaaaaa + bbbbbbbbbb + y })\n",
    ),
    "      $boolean(tttttttttttttttttttttttttttttttttttt)\n        ? ggg\n        : (($t0: Int) =>\n          Effect.succeed(\n            ((x: Int) =>\n              $int($int($int(x + aaaaaaaaaaaaaaa) + bbbbbbbbbb) + y))($t0),\n          )),\n",
  );
});

Deno.test("a call of two arguments puts each argument on a line of its own when the head of a body with a block does not fit beside the call like deno fmt (F38)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nconst ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff = (a: Int, b: Int): Int => a\nexport const go = (source: Stream<Int>, other: Int): Stream<Int> =>\n  map(source, (s) => ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff(s, if (s > other) { const y = s\n y } else { other }))\n",
    ),
    "  Stream.map(\n    source,\n    (s) =>\n      ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff(\n        s,\n        s > other\n          ? (() => {\n            const y: Int = s;\n            return y;\n          })()\n          : other,\n      ),\n  );\n",
  );
});

Deno.test("a call of two arguments keeps the closing parenthesis after a body that moves below the arrow like deno fmt (F38)", () => {
  assertStringIncludes(
    oneModule(
      "type Int = int\ntype Bool = boolean\nconst foo = (a: Int, b: Int): Int => a\nexport const go = (source: Stream<Int>, aa: Int): Stream<Int> =>\n  map(source, (s) => if (s > aa) { const y = foo(s, aa)\n y } else { 0 })\n",
    ),
    "  Stream.map(source, (s) =>\n    s > aa\n      ? (() => {\n        const y: Int = foo(s, aa);\n        return y;\n      })()\n      : 0);\n",
  );
});
