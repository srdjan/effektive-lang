// Messages and spans of checker diagnostics that other tests assert by code only
// or not at all: block-local recursion, error-construction arity, a stream
// callback that is not an inline arrow, a duplicate record binding field, and
// constructor and wildcard pattern messages.
// Every test runs through the public entry `checkProject`.

import { assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/mod.ts";

function located(files: Readonly<Record<string, string>>): string[] {
  const result = checkProject(memoryHost(files), "", ["main.eff"]);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.value.diagnostics.map((d) =>
    `${d.code} ${d.message} ${d.span.start}-${d.span.end}`
  );
}

function locatedModule(source: string): string[] {
  return located({ "effektive.json": "{}", "main.eff": source });
}

Deno.test("a local function that refers to itself is execution-mode/003", () => {
  assertEquals(
    locatedModule(`type Int = int
export const f = (n: Int): Int => {
  const loop = (k: Int): Int => loop(k)
  loop(n)
}
`),
    [
      "execution-mode/003 a local function cannot refer to itself; a recursive function must be a module-level function with an explicit signature 83-87",
    ],
  );
});

Deno.test("an error construction takes exactly one record argument", () => {
  assertEquals(
    locatedModule(`type Int = int
error Issue = { code: Int }
export const f = (): Issue => Issue({ code: 1 }, 2)
`),
    [
      "type-mismatch/004 the error `Issue` takes one record argument, but 2 are given 73-94",
    ],
  );
  assertEquals(
    locatedModule(`type Int = int
error Issue = { code: Int }
export const f = (): Issue => Issue()
`),
    [
      "type-mismatch/004 the error `Issue` takes one record argument, but 0 are given 73-80",
    ],
  );
});

Deno.test("a stream callback that is not an inline arrow is rejected", () => {
  assertEquals(
    locatedModule(`type Int = int
const f = unfold(0, 5)
`),
    [
      "type-mismatch/010 `unfold` requires an inline arrow callback 35-36",
      "type-mismatch/010 the callback of `unfold` must be a function, but the value has type int 35-36",
    ],
  );
  assertEquals(
    locatedModule(`type Int = int
const g = (n: Int) => n
const f = unfold(0, g)
`),
    [
      "type-mismatch/010 `unfold` callback must return Option<[Element, State]> 59-60",
      "type-mismatch/010 `unfold` requires an inline arrow callback 59-60",
    ],
  );
});

Deno.test("a retired record binding that names a field twice also reports the duplicate", () => {
  assertEquals(
    locatedModule(`type Int = int
type R = { x: Int, y: Int }
export const f = (r: R): Int => {
  const { x, x: y } = r
  x
}
`),
    [
      "syntax/019 bind the record once and read each field in order 85-86",
      "declaration/001 duplicate record binding field `x` 90-91",
    ],
  );
});

Deno.test("a wildcard arm after arms that cover every value is unreachable", () => {
  assertEquals(
    locatedModule(`type Int = int
type Text = string
type Tagged = { kind: "a", v: Int } | { kind: "b", v: Int }
export const f = (s: Tagged): Text =>
  match s {
    { kind: "a", ...r } => "a",
    { kind: "b", ...r } => "b",
    _ => "c"
  }
`),
    [
      "pattern/002 this arm is unreachable, because the earlier arms already cover every value 212-213",
    ],
  );
});

Deno.test("an exhaustive Boolean match must use if", () => {
  assertEquals(
    locatedModule(`type Flag = boolean
type Int = int
const first = (flag: Flag): Int => match flag { true => 1, false => 0 }
const second = (flag: Flag): Int => match flag { false => 0, true => 1 }
`),
    [
      "pattern/005 write an `if` for this Boolean decision 70-75",
      "pattern/005 write an `if` for this Boolean decision 143-148",
    ],
  );
});

Deno.test("foreign sealed Boolean matches remain data matches", () => {
  assertEquals(
    located({
      "effektive.json": "{}",
      "flag.eff": "export sealed type Flag = boolean\n",
      "main.eff": `import { Flag } from "./flag.eff"
type Int = int
const select = (flag: Flag): Int => match flag { true => 1, false => 0 }
`,
    }),
    [],
  );
});

Deno.test("tagged record arms must use the same discriminator field", () => {
  assertEquals(
    locatedModule(`type Int = int
type Text = string
type Tagged = { kind: "a", v: Int } | { kind: "b", v: Int }
export const f = (s: Tagged): Text =>
  match s {
    { kind: "a", ...r } => "a",
    { v: "b", ...r } => "b",
    _ => "c"
  }
`),
    [
      "pattern/004 an earlier arm matches on the field `kind`; every arm must use the same discriminator field 180-196",
    ],
  );
});
