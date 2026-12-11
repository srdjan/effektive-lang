// Operator typing of binary expressions (src/core/check_binary.ts), reached
// through `.eff` source programs and their diagnostics.

import { assertEquals } from "@std/assert";
import { diagnosticsOf } from "./helpers.ts";

const TYPES = `type Int = int
type Flag = boolean
type Mixed = "a" | 1
type Rec = { a: int }
`;

function body(
  params: string,
  expression: string,
  result: string,
): string[] {
  return diagnosticsOf(
    `${TYPES}export const f = (${params}): ${result} => ${expression}\n`,
  );
}

Deno.test("an identity over literals of two classes equals no literal", () => {
  // The members "a" and 1 are a string and a number, so the identity has no
  // comparison class and a literal cannot widen to it.
  assertEquals(body("x: Mixed", `x === "a"`, "Flag"), [
    `type-mismatch/007 the operator \`===\` does not accept operands of type Mixed and "a"`,
  ]);
  assertEquals(body("x: Mixed", `1 === x`, "Flag"), [
    `type-mismatch/007 the operator \`===\` does not accept operands of type int and Mixed`,
  ]);
});

Deno.test("a literal of one class equals a value of the same class only", () => {
  assertEquals(body("", `"x" === "y"`, "Flag"), []);
  assertEquals(body("", `"x" === 1`, "Flag"), [
    "type-mismatch/007 the operator `===` does not accept operands of type string and int",
  ]);
  assertEquals(body("", `1 === "x"`, "Flag"), [
    "type-mismatch/007 the operator `===` does not accept operands of type int and string",
  ]);
});

Deno.test("a record equals no scalar, in either operand order", () => {
  assertEquals(body("o: Rec, x: Int", "o === x", "Flag"), [
    "type-mismatch/007 the operator `===` does not accept operands of type Rec and Int",
  ]);
  assertEquals(body("o: Rec, x: Int", "x === o", "Flag"), [
    "type-mismatch/007 the operator `===` does not accept operands of type Int and Rec",
  ]);
});

Deno.test("a Duration times a Duration erases identity and requires an explicit constructor", () => {
  assertEquals(body("a: Duration, b: Duration", "Int(a * b)", "Int"), []);
  assertEquals(body("a: Duration, b: Duration", "a * b", "Int"), [
    "type-mismatch/003 the function body has type int (after erasing a type identity), which cannot implicitly adopt Int; construct `Int(...)` explicitly",
  ]);
  assertEquals(body("a: Duration, b: Duration", "a * b", "Duration"), [
    "type-mismatch/003 the function body has type int, but Duration is expected",
  ]);
  assertEquals(body("a: Duration, b: Duration", "a + b", "Duration"), []);
  assertEquals(body("a: Duration, b: Duration", "a - b", "Duration"), []);
});

Deno.test("structural === and !== accept compatible dataOnly composites and reject functions, unknown, and mismatched shapes", () => {
  const extra = `
type Text = string
type Pair = [Int, Text]
tagged type Circle = { radius: Int }
tagged type Square = { side: Int }
type Shape = Circle | Square
error Boom = { code: Int }
`;
  const ok = (params: string, expr: string) =>
    diagnosticsOf(
      `${TYPES}${extra}export const f = (${params}): Flag => ${expr}\n`,
    );
  assertEquals(ok("a: Rec, b: Rec", "a === b"), []);
  assertEquals(ok("a: Rec, b: Rec", "a !== b"), []);
  assertEquals(ok("a: Circle, b: Circle", "a === b"), []);
  assertEquals(ok("a: Shape, b: Shape", "a === b"), []);
  assertEquals(ok("a: Shape, b: Circle", "a === b"), []);
  assertEquals(ok("a: Option<Int>, b: Option<Int>", "a === b"), []);
  assertEquals(ok("a: Option<Int>", "a === None"), []);
  assertEquals(ok("a: Pair, b: Pair", "a === b"), []);
  assertEquals(ok("a: Int[], b: Int[]", "a === b"), []);
  assertEquals(ok("a: Boom, b: Boom", "a === b"), []);

  assertEquals(ok("a: Circle, b: Square", "a === b"), [
    "type-mismatch/007 the operator `===` does not accept operands of type Circle and Square",
  ]);
  assertEquals(ok("a: Circle, b: { radius: Int }", "a === b"), [
    "type-mismatch/007 the operator `===` does not accept operands of type Circle and { radius: Int }",
  ]);
  assertEquals(ok("a: Option<Duration>, b: Option<Int>", "a === b"), [
    "type-mismatch/007 the operator `===` does not accept operands of type Option<Duration> and Option<Int>",
  ]);
  assertEquals(ok("a: unknown, b: unknown", "a === b"), [
    "type-mismatch/007 the operator `===` does not accept operands of type unknown and unknown",
  ]);
  assertEquals(ok("f: (x: Int) => Int, g: (x: Int) => Int", "f === g"), [
    "type-mismatch/007 the operator `===` does not accept operands of type (Int) => Int and (Int) => Int",
  ]);
});
