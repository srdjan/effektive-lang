// Tests that kill older mutation survivors of the type emitter.

import { assertStringIncludes } from "@std/assert";
import { emittedText } from "./helpers.ts";

const SCHEMA_SOURCE = `type Text = string
type Exact = SchemaOptional<Text>
type EncodedOnly = SchemaEncodedOptional<Option<Text>, Text>
type DecodedOnly = SchemaDecodedOptional<Text>
`;

Deno.test("a schema type states the optionality of the decoded and encoded keys", () => {
  const text = emittedText(SCHEMA_SOURCE);
  assertStringIncludes(
    text,
    `type Exact = (Schema.Codec<
  Text,
  Text,
  never,
  never
> & { readonly "~type.make.in": Text; readonly "~type.optionality": "optional"; readonly "~encoded.optionality": "optional"; readonly "~type.constructor.default": "no-default" });`,
  );
  assertStringIncludes(
    text,
    `type EncodedOnly = (Schema.Codec<
  Option.Option<Text>,
  Text,
  never,
  never
> & { readonly "~type.make.in": Option.Option<Text>; readonly "~type.optionality": "required"; readonly "~encoded.optionality": "optional"; readonly "~type.constructor.default": "no-default" });`,
  );
  assertStringIncludes(
    text,
    `type DecodedOnly = (Schema.Codec<
  Text,
  Text,
  never,
  never
> & { readonly "~type.make.in": Text; readonly "~type.optionality": "optional"; readonly "~encoded.optionality": "required"; readonly "~type.constructor.default": "no-default" });`,
  );
});

const METADATA_SOURCE = `type Text = string
type Row = { name: Text }
type RowInput = { name?: Text }
type Plain = Schema<Text>
type MakeOnly = Schema<Row, Row, never, never, RowInput>
type DefaultOnly = SchemaConstructorDefault<Text>
`;

Deno.test("hasSchemaMetadata emits metadata for make-input-only and default-only schemas, and omits it for plain schemas", () => {
  const text = emittedText(METADATA_SOURCE);
  assertStringIncludes(
    text,
    "type Plain = Schema.Codec<Text, Text, never, never>;",
  );
  assertStringIncludes(
    text,
    `type MakeOnly = (Schema.Codec<
  Row,
  Row,
  never,
  never
> & { readonly "~type.make.in": RowInput; readonly "~type.optionality": "required"; readonly "~encoded.optionality": "required"; readonly "~type.constructor.default": "no-default" });`,
  );
  assertStringIncludes(
    text,
    `type DefaultOnly = (Schema.Codec<
  Text,
  Text,
  never,
  never
> & { readonly "~type.make.in": Text; readonly "~type.optionality": "required"; readonly "~encoded.optionality": "required"; readonly "~type.constructor.default": "with-default" });`,
  );
});
