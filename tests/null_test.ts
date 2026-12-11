import { assert, assertEquals } from "@std/assert";
import { assertValidProject, checkModule } from "./helpers.ts";

const checked = (source: string) => checkModule(source, "main.eff");

Deno.test("null is rejected in domain types, expressions, patterns, and record pattern fields", () => {
  for (
    const source of [
      "type Nil = null",
      "type Text = string\ntype Maybe = Text | null",
      "const x = null",
      "type Opt = { name?: unknown }\nconst x = (): Opt => ({ name: null })",
      "type Text = string\nconst f = (x: Option<Text>): boolean => x === null",
      "type Int = int\nconst f = (x: Int): Int => match x { null => 0, _ => 1 }",
      'type Rec = { k: "a" }\nconst f = (r: Rec): int => match r { { k: null } => 0, _ => 1 }',
    ]
  ) {
    const project = checked(source);
    assert(
      project.diagnostics.some((d) => d.code === "syntax/020"),
      source + "\n" + JSON.stringify(project.diagnostics),
    );
  }
});

Deno.test("schemaNullable maps wire null into Option<T> with unknown encoded type and is shadowable", () => {
  const project = checked(`type Text = string
type Int = int
service Read { parse(v: Text): Int }
service Write { print(v: Int): Text }
const text: Schema<Text> = schema()
const intS: Schema<Int> = schema()
const shifted: Schema<Int, Text, Read.parse, Write.print> = schemaTransform(
  text,
  intS,
  (v: Text): Option<Int> with Read.parse ~> Some(Read.parse(v)),
  (v: Int): Option<Text> with Write.print ~> Some(Write.print(v))
)
export const maybeText: Schema<Option<Text>, unknown> = schemaNullable(text)
export const maybeInt: Schema<Option<Int>, unknown, Read.parse, Write.print> =
  schemaNullable(shifted)
export const record: Schema<{ name: Option<Text> }, { name: unknown }> =
  schemaStruct({ name: maybeText })
export const read = (input: unknown): Option<Int> fails SchemaError with Read.parse ~>
  schemaDecode(maybeInt, input)
export const write = (value: Option<Int>): unknown fails SchemaError with Write.print ~>
  schemaEncode(maybeInt, value)`);
  assertValidProject(project);

  assertEquals(
    checked(`type Text = string
const schemaNullable = (value: Text): Text => value
const result: Text = schemaNullable("Ada")`).diagnostics,
    [],
  );
});

Deno.test("schemaNullable and schemaNullToMissingKey reject already-nullable sources, descriptors, and non-schemas", () => {
  assertEquals(
    checked(`type Text = string
const schemaNullToMissingKey = (value: Text): Text => value
const result: Text = schemaNullToMissingKey("Ada")`).diagnostics,
    [],
  );
  const prefix = `type Text = string
const text: Schema<Text> = schema()
const nullable: Schema<Option<Text>, unknown> = schemaNullable(text)
const raw: Schema<Text, unknown> = schemaTransform(
  text,
  text,
  (v: Text): Option<Text> => Some(v),
  (v: Text): Option<Text> => Some(v)
)
`;
  for (
    const source of [
      "const bad = schemaNullable(nullable)",
      "const bad = schemaNullable(schemaOptionalKey(text))",
      "const bad = schemaNullable(3)",
      "const bad = schemaNullToMissingKey(nullable)",
      "const bad = schemaNullToMissingKey(schemaOptionalKey(text))",
      "const bad = schemaDecode(schemaNullToMissingKey(text), 1)",
      "const bad = schemaNullToMissingKey(3)",
    ]
  ) {
    assert(
      checked(prefix + source).diagnostics.some((diagnostic) =>
        diagnostic.code.startsWith("type-mismatch/")
      ),
      source,
    );
  }
});
