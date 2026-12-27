import { assertEquals } from "@std/assert";
import { compileStrictTarget } from "./target_helpers.ts";

Deno.test("optional error presence survives imports", async () => {
  const result = await compileStrictTarget(
    {
      "errors.eff":
        "export error Stop = { stack?: string, message?: string, name?: string }\nexport const empty = (): Stop => Stop({})\n",
      "m.eff":
        'import { Stop, empty } from "./errors.eff"\ntype Text = string\nexport const read = (): Option<Text>[] => { const value = empty(); [value.stack, value.message, value.name] }\n',
    },
    ["m.eff"],
    'import { Option } from "effect";\nimport { read } from "./m.ts";\nconsole.log(JSON.stringify(read().map(Option.getOrNull)));',
    "effektive-sensitive-import-",
  );
  assertEquals(JSON.parse(result), [null, null, null]);
});

Deno.test("sensitive schema adapters preserve defaults and directional service effects", async () => {
  const output = await compileStrictTarget(
    {
      "m.eff": `
type Int = int
type Text = string
export type D = { toString: Int }
export type E = { toString?: Text }
type M = { toString?: Int }
export service Read { parse(value: Text): Int }
export service Write { print(value: Int): Text }
const text: Schema<Text> = schema()
const integer: Schema<Int> = schema()
const shifted: Schema<Int, Text, Read.parse, Write.print> = schemaTransform(text, integer, (value: Text): Option<Int> with Read.parse ~> Some(Read.parse(value)), (value: Int): Option<Text> with Write.print ~> Some(Write.print(value)))
const child: Schema<D, E, Read.parse, Write.print, M> = schemaStruct({ toString: schemaConstructorDefault(schemaDefaultKey(shifted, (): Int => 7), (): Int => 9) })
export const readValue = (input: unknown): D fails SchemaError with Read.parse ~> schemaDecode(child, input)
export const writeValue = (input: D): E fails SchemaError with Write.print ~> schemaEncode(child, input)
export const makeValue = (): D fails SchemaIssue ~> schemaMake(child, {})
`,
    },
    ["m.eff"],
    `
import { Effect, Layer } from "effect";
import { Read, Write, readValue, writeValue, makeValue } from "./m.ts";
const calls: string[] = [];
const read = Layer.succeed(Read)({parse: (value) => Effect.sync(() => {calls.push("read"); return Number(value);})});
const write = Layer.succeed(Write)({print: (value) => Effect.sync(() => {calls.push("write"); return String(value);})});
const missing = await Effect.runPromise(readValue({}).pipe(Effect.provide(read)));
const present = await Effect.runPromise(readValue({toString: "3"}).pipe(Effect.provide(read)));
const made = await Effect.runPromise(makeValue());
const encoded = await Effect.runPromise(writeValue(present).pipe(Effect.provide(write)));
console.log(JSON.stringify({missing, present, made, encoded, calls}));
`,
    "effektive-sensitive-direction-",
  );
  assertEquals(JSON.parse(output), {
    missing: { toString: 7 },
    present: { toString: 3 },
    made: { toString: 9 },
    encoded: { toString: "3" },
    calls: ["read", "write"],
  });
});

Deno.test("nominal errors preserve prototype-sensitive payloads", async () => {
  const result = await compileStrictTarget(
    {
      "m.eff": `
type Text = string
export error Stop = { __proto__: { value: Text }, constructor?: Text, toString?: Text }
export const makeStop = (): Stop => Stop({ __proto__: {value: "p"}, constructor: "c", toString: "t" })
export const emptyStop = (): Stop => Stop({ __proto__: {value: "p"} })
export const read = (e: Stop): Option<Text>[] => [e.constructor, e.toString]
`,
    },
    ["m.eff"],
    `
import { Option } from "effect";
import { Stop, makeStop, emptyStop, read } from "./m.ts";
const present = makeStop(), absent = emptyStop();
console.log(JSON.stringify({nominal: [present, absent].every(e => e instanceof Stop), proto: present.__proto__.value, present: read(present).map(Option.getOrNull), absent: read(absent).map(Option.getOrNull)}));
`,
    "effektive-sensitive-error-prototype-",
  );
  assertEquals(JSON.parse(result), {
    nominal: true,
    proto: "p",
    present: ["c", "t"],
    absent: [null, null],
  });
});

Deno.test("sensitive records preserve absence, updates, nesting and one receiver evaluation", async () => {
  const output = await compileStrictTarget(
    {
      "m.eff": `
type Text = string
export type R = { __proto__?: Text, constructor?: Text, toString?: Text, valueOf?: Text, hasOwnProperty?: Text }
type Exclude = string
export const $record = (): Text => "collision"
export const $optionalField = (): Text => "collision"
export const Object = (): Text => "collision"
export const empty = (): R => ({})
export const full = (): R => ({ __proto__: "proto", constructor: "ctor", toString: "str", valueOf: "val", hasOwnProperty: "own" })
export const changed = (): R => ({ ...full(), __proto__: "changed" })
export const read = (value: R): Option<Text>[] => [value.__proto__, value.constructor, value.toString, value.valueOf, value.hasOwnProperty]
export const once = (get: () ~> R): Option<Text> ~> get().__proto__
export const nested = (): { inner: R } => ({ inner: {} })
`,
    },
    ["m.eff"],
    `
import { Effect, Option } from "effect";
import { empty, full, changed, read, once, nested } from "./m.ts";
let calls = 0;
const one = await Effect.runPromise(once(() => Effect.sync(() => { calls++; return full(); })));
console.log(JSON.stringify({ absent: read(empty()).map(Option.getOrNull), present: read(full()).map(Option.getOrNull), changed: read(changed()).map(Option.getOrNull), one: Option.getOrNull(one), calls, nested: read(nested().inner).map(Option.getOrNull) }));
`,
    "effektive-sensitive-records-",
  );
  assertEquals(JSON.parse(output), {
    absent: [null, null, null, null, null],
    present: ["proto", "ctor", "str", "val", "own"],
    changed: ["changed", "ctor", "str", "val", "own"],
    one: "proto",
    calls: 1,
    nested: [null, null, null, null, null],
  });
});

Deno.test("sensitive schema fields roundtrip with missing fields and nested defaults", async () => {
  const output = await compileStrictTarget(
    {
      "m.eff": `
type Text = string
export type R = { __proto__?: Text, constructor?: Text, toString?: Text }
export type Tree = { data: R, kids: Tree[] }
const text: Schema<Text> = schema()
export const record: Schema<R> = schemaStruct({ __proto__: schemaOptionalKey(text), constructor: schemaOptionalKey(text), toString: schemaOptionalKey(text) })
const tree: Schema<Tree> = schema()
export const readSchema = (input: unknown): R fails SchemaError ~> schemaDecode(record, input)
export const writeSchema = (input: R): R fails SchemaError ~> schemaEncode(record, input)
export const make = (): R fails SchemaIssue ~> schemaMake(record, {})
export const decodeTree = (input: unknown): Tree fails SchemaError ~> schemaDecode(tree, input)
export const encodeTree = (input: Tree): Tree fails SchemaError ~> schemaEncode(tree, input)
`,
    },
    ["m.eff"],
    `
import { Effect } from "effect";
import { readSchema, writeSchema, make, decodeTree, encodeTree } from "./m.ts";
const present = JSON.parse('{"__proto__":"p","constructor":"c","toString":"t"}');
const extra = Object.defineProperty({}, "ignored", { enumerable: true, get() { throw new Error("ignored field was evaluated"); } });
const absent = await Effect.runPromise(readSchema(extra));
const value = await Effect.runPromise(readSchema(present));
const tree = await Effect.runPromise(decodeTree(Object.freeze({data: Object.freeze({}), kids: Object.freeze([{data: Object.freeze(present), kids: []}])})));
console.log(JSON.stringify([absent, value, await Effect.runPromise(writeSchema(value)), await Effect.runPromise(make()), await Effect.runPromise(encodeTree(tree))]));
`,
    "effektive-sensitive-schema-",
  );
  const present = JSON.parse(
    '{"__proto__":"p","constructor":"c","toString":"t"}',
  );
  assertEquals(JSON.parse(output), [{}, present, present, {}, {
    data: {},
    kids: [{ data: present, kids: [] }],
  }]);
});

Deno.test("nominal errors retain supplied optional message, name and stack through recovery and schemas", async () => {
  const output = await compileStrictTarget(
    {
      "m.eff": `
type Text = string
export error Stop = { message?: Text, name?: Text, stack?: Text }
const stop: Schema<Stop> = schema()
export const empty = (): Stop => Stop({})
export const full = (): Stop => Stop({ message: "m", name: "n", stack: "s" })
export const read = (value: Stop): Option<Text>[] => [value.message, value.name, value.stack]
export const readSchema = (input: unknown): Stop fails SchemaError ~> schemaDecode(stop, input)
export const writeSchema = (value: Stop): Stop fails SchemaError ~> schemaEncode(stop, value)
export const recover = (): Option<Text>[] ~> try { fail(empty()) } catch { Stop(e) => read(e) }
`,
    },
    ["m.eff"],
    `
import { Effect, Option } from "effect";
import { Stop, empty, full, read, readSchema, writeSchema, recover } from "./m.ts";
const missing = empty();
const present = full();
const decoded = await Effect.runPromise(readSchema(empty()));
console.log(JSON.stringify({missing: read(missing).map(Option.getOrNull), present: read(present).map(Option.getOrNull), decoded: read(decoded).map(Option.getOrNull), nominal: [missing, present, decoded].every(e => e instanceof Stop), encoded: read(await Effect.runPromise(writeSchema(decoded))).map(Option.getOrNull), recovered: await Effect.runPromise(recover()).then(xs => xs.map(Option.getOrNull))}));
`,
    "effektive-sensitive-errors-",
  );
  assertEquals(JSON.parse(output), {
    missing: [null, null, null],
    present: ["m", "n", "s"],
    decoded: [null, null, null],
    nominal: true,
    encoded: [null, null, null],
    recovered: [null, null, null],
  });
});

Deno.test("a service check accepts a typed error with absent sensitive fields", async () => {
  const output = await compileStrictTarget(
    {
      "m.eff": `
type Stock = int where (n) => n >= 0
export error Stop = { message?: Stock, name?: Stock, stack?: Stock }
export service Store { read(): Stock fails Stop }
export const read = (): Stock with Store.read ~>
  try { Store.read() } catch { Stop(e) => match e.stack { Some(n) => n, None => 0 } }
`,
    },
    ["m.eff"],
    `
import { Cause, Effect, Exit } from "effect";
import { Stop, Store, read } from "./m.ts";
const run = async (failure: Stop) => {
  const exit = await Effect.runPromiseExit(Effect.provideService(read(), Store, { read: () => Effect.fail(failure) }));
  return Exit.isSuccess(exit) ? exit.value : (Cause.squash(exit.cause) as Error).message;
};
console.log(JSON.stringify([
  await run(new Stop({})),
  await run(new Stop({ stack: 3 })),
  await run(Object.assign(new Stop({ stack: 3 }), { stack: -1 })),
]));
`,
    "effektive-sensitive-checked-error-",
  );
  assertEquals(JSON.parse(output), [
    0,
    3,
    'host value of Store.read error does not match its type: expected Stock at ["stack"]',
  ]);
});

Deno.test("present optional sensitive unknown fields retain undefined", async () => {
  const result = await compileStrictTarget(
    {
      "m.eff": `type Value = unknown
 type R = { __proto__?: unknown }
 export const empty = (): R => ({})
 export const full = (value: Value): R => ({__proto__: value})
 export const read = (value: R): Option<Value> => value.__proto__
 `,
    },
    ["m.eff"],
    `import { Option } from "effect";
 import { empty, full, read } from "./m.ts";
 console.log(JSON.stringify([Option.isNone(read(empty())), Option.isSome(read(full(undefined)))]));
 `,
    "effektive-sensitive-undefined-",
  );
  assertEquals(JSON.parse(result), [true, true]);
});

Deno.test("absent optional fields stay absent in decoded and source records", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `type Text = string
type Int = int
export type Key = { a: Text, b?: Int }
export const mk = (a: Text): Key => ({ a: a })
export const mkb = (a: Text, b: Int): Key => ({ a: a, b: b })
`,
    },
    ["main.eff"],
    `import { Equal, Hash, Schema } from "effect";
import { Key, mk, mkb } from "./main.ts";
const decoded = Schema.decodeUnknownSync(Key)({ a: "x" });
const decodedWithB = Schema.decodeUnknownSync(Key)({ a: "x", b: 5 });
console.log(JSON.stringify({
  decodedKeys: Object.keys(decoded),
  builtKeys: Object.keys(mk("x")),
  absentEqual: Equal.equals(decoded, mk("x")),
  absentHash: Hash.hash(decoded) === Hash.hash(mk("x")),
  presentEqual: Equal.equals(decodedWithB, mkb("x", 5)),
  presentHash: Hash.hash(decodedWithB) === Hash.hash(mkb("x", 5)),
  undefinedEqual: Equal.equals(mk("x"), { a: "x", b: undefined }),
}));`,
    "effektive-record-presence-",
  );
  assertEquals(JSON.parse(output), {
    decodedKeys: ["a"],
    builtKeys: ["a"],
    absentEqual: true,
    absentHash: true,
    presentEqual: true,
    presentHash: true,
    undefinedEqual: false,
  });
});
