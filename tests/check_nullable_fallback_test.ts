// An exhaustive match accepts an Option or a nullable union. A nullable match
// lowers to a null arm and a binding arm.

import { assertEquals } from "@std/assert";
import { allExprs, diagnosticsOf, loweredModule } from "./helpers.ts";

const TYPES = `type Int = int
type Cents = int
type Mode = "a" | "b" | null
type MaybeInt = Int | null
type MaybeCents = Cents | null
type Flag = boolean
type MaybeBool = boolean | null
`;

function matched(subject: string, body: string, result = "Int"): string[] {
  return diagnosticsOf(
    `${TYPES}export const f = (s: ${subject}): ${result} => ${body}\n`,
  );
}

Deno.test("an exhaustive match on an Option or nullable union checks", () => {
  assertEquals(
    matched("MaybeInt", "match s { null => 0, present => present }"),
    [],
  );
  assertEquals(
    matched(
      "MaybeCents",
      "match s { null => 0, present => present }",
      "Cents",
    ),
    [],
  );
  assertEquals(
    matched(
      "Option<Int>",
      "match s { Some(value) => value, None => 0 }",
    ),
    [],
  );
});

Deno.test("the retired fallback operator directs the user to an exhaustive match", () => {
  assertEquals(matched("MaybeInt", "s ?? 0"), [
    "syntax/020 write an exhaustive `match` for the fallback",
  ]);
});

Deno.test("a nullable match lowers to a null arm and a binding arm", () => {
  const ir = loweredModule(
    `${TYPES}export const f = (s: MaybeInt): Int => match s { null => 0, present => present }\n`,
  );
  const match = allExprs(ir, "match")[0];
  assertEquals(
    match.arms.map((arm) =>
      arm.pattern.kind === "literal"
        ? `literal ${arm.pattern.value}`
        : arm.pattern.kind
    ),
    ["literal null", "bind"],
  );
});
