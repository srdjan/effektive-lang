// Tests for the lexical fallback of semantic classification: each keyword
// token, including the `with` contract keyword, classifies as a keyword.

import { assert, assertEquals } from "@std/assert";
import { Program, semanticClassifications } from "../src/core/mod.ts";

Deno.test("lexical classification marks the first and last keyword tokens, with, finally, and contextual words", () => {
  const text = "import null with finally fails uses value";
  const classes = semanticClassifications(undefined, "m.eff", text).map((c) =>
    `${text.slice(c.span.start, c.span.end)}:${c.type}`
  );
  assertEquals(classes, [
    "import:keyword",
    "null:keyword",
    "with:keyword",
    "finally:keyword",
    "fails:keyword",
    "uses:variable",
    "value:variable",
  ]);
});

Deno.test("lexical classification marks the equals sign as an operator and an unused character as no operator", () => {
  const text = "const x: Int = 1 # y";
  const classes = semanticClassifications(undefined, "m.eff", text).map((c) =>
    `${text.slice(c.span.start, c.span.end)}:${c.type}`
  );
  assertEquals(classes, [
    "const:keyword",
    "x:variable",
    "Int:variable",
    "=:operator",
    "1:number",
    "y:variable",
  ]);
});

Deno.test("lexical classification marks % as an operator", () => {
  const text = "const x = 7 % 3";
  const classes = semanticClassifications(undefined, "m.eff", text).map((c) =>
    `${text.slice(c.span.start, c.span.end)}:${c.type}`
  );
  assertEquals(classes, [
    "const:keyword",
    "x:variable",
    "=:operator",
    "7:number",
    "%:operator",
    "3:number",
  ]);
});

Deno.test("lexical classification marks from as a keyword before a module path and as a name elsewhere", () => {
  const importText = 'import { a } from "./a.eff"';
  const imported = semanticClassifications(undefined, "m.eff", importText).map((
    c,
  ) => `${importText.slice(c.span.start, c.span.end)}:${c.type}`);
  assertEquals(imported, [
    "import:keyword",
    "a:variable",
    "from:keyword",
    '"./a.eff":string',
  ]);
  const constText = "const from = 1";
  const bound = semanticClassifications(undefined, "m.eff", constText).map((
    c,
  ) => `${constText.slice(c.span.start, c.span.end)}:${c.type}`);
  assertEquals(bound, [
    "const:keyword",
    "from:variable",
    "=:operator",
    "1:number",
  ]);
});

Deno.test("lexical classification marks ... as an operator", () => {
  const text = "const y = { ...x, a: 1 }";
  const classes = semanticClassifications(undefined, "m.eff", text).map((c) =>
    `${text.slice(c.span.start, c.span.end)}:${c.type}`
  );
  assertEquals(classes, [
    "const:keyword",
    "y:variable",
    "=:operator",
    "...:operator",
    "x:variable",
    "a:variable",
    "1:number",
  ]);
});

Deno.test("semantic classification marks readonly and idempotent method modifiers as keywords while preserving method name idempotent", () => {
  const source = `type Int = int
service S {
  readonly read(): Int
  idempotent write(): void
  readonly idempotent(): Int
}
export const idempotent: Int = 1
`;
  const rev = Program("").update({
    set: { "effektive.json": "{}", "m.eff": source },
  });
  assert(rev.ok);
  const classes = semanticClassifications(rev.value, "m.eff", source).map((c) =>
    `${source.slice(c.span.start, c.span.end)}:${c.type}`
  );
  assert(classes.includes("readonly:keyword"));
  assert(classes.includes("idempotent:keyword"));
  assert(classes.includes("read:method"));
  assert(classes.includes("write:method"));
  assert(classes.includes("idempotent:method"));
  assert(classes.includes("idempotent:variable"));
  // Lexical fallback preserves modifier keyword classification too.
  const lexClasses = semanticClassifications(undefined, "m.eff", source).map(
    (c) => `${source.slice(c.span.start, c.span.end)}:${c.type}`,
  );
  assertEquals(
    lexClasses.filter((c) => c === "readonly:keyword").length,
    2,
  );
  assertEquals(
    lexClasses.filter((c) => c === "idempotent:keyword").length,
    1,
  );
});
