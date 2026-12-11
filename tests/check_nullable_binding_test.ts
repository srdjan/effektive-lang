// Pattern rejection checks for bare names, constructors without bindings, and
// non-matchable unions now that `null` and nullable binding arms are retired.

import { assertEquals } from "@std/assert";
import { diagnosticsOf } from "./helpers.ts";

const TYPES = `type Int = int
type Text = string
tagged type Circle = { radius: Int }
tagged type Square = { side: Int }
type Shape = Circle | Square
type Opt = Option<Int>
`;

function matching(subject: string, arms: string, result = "Int"): string[] {
  return diagnosticsOf(
    `${TYPES}export const f = (s: ${subject}): ${result} =>\n  match s {\n${arms}\n  }\n`,
  );
}

Deno.test("a name that is not a constructor on an option subject is rejected", () => {
  assertEquals(
    matching("Opt", "    Nnoe => 0,\n    Some(v) => v"),
    [
      "pattern/001 the match is not exhaustive; it needs None",
      "pattern/004 `Nnoe` is not a constructor or literal pattern",
    ],
  );
});

Deno.test("a module constant as an arm on a primitive subject is rejected", () => {
  assertEquals(
    diagnosticsOf(
      `${TYPES}const f1 = 1\nexport const f = (s: Int): Int =>\n  match s {\n    f1 => 0,\n    _ => 1\n  }\n`,
    ),
    [
      "pattern/004 `f1` is not a constructor or literal pattern",
    ],
  );
});

Deno.test("an error name as a bare arm keeps the constructor message", () => {
  assertEquals(
    matching("Opt", "    None => 0,\n    TimeoutError => 1"),
    [
      "pattern/001 the match is not exhaustive; it needs Some(_)",
      "pattern/004 a constructor pattern needs a binding, as in `Some(x)` or `E(x)`",
    ],
  );
});

Deno.test("Some as a bare arm keeps the constructor message", () => {
  assertEquals(
    matching("Opt", "    None => 0,\n    Some => 1"),
    [
      "pattern/001 the match is not exhaustive; it needs Some(_)",
      "pattern/004 a constructor pattern needs a binding, as in `Some(x)` or `E(x)`",
    ],
  );
});

Deno.test("a type name as a bare arm keeps the constructor message", () => {
  assertEquals(matching("Shape", "    Circle => 0,\n    _ => 1"), [
    "pattern/004 a constructor pattern needs a binding, as in `Some(x)` or `E(x)`",
  ]);
});

Deno.test("a union of a primitive and a literal is not matchable", () => {
  assertEquals(
    diagnosticsOf(
      `${TYPES}type IntOrA = Int | "a"\nexport const f = (s: IntOrA): Int =>\n  match s {\n    _ => 1\n  }\n`,
    ),
    [
      "pattern/004 a match cannot take a value of type IntOrA; version 0 matches options, errors, tagged records, records with a literal discriminator field, literals, and primitives",
    ],
  );
});

Deno.test("a declared error name as a bare arm keeps the constructor message", () => {
  assertEquals(
    diagnosticsOf(
      `${TYPES}error Stop = {}\nexport const f = (s: Opt): Int =>\n  match s {\n    None => 0,\n    Stop => 1\n  }\n`,
    ),
    [
      "pattern/001 the match is not exhaustive; it needs Some(_)",
      "pattern/004 a constructor pattern needs a binding, as in `Some(x)` or `E(x)`",
    ],
  );
});
