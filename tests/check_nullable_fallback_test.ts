// An exhaustive match accepts Option<T>. The retired `??` fallback operator
// directs the user to an exhaustive match.

import { assertEquals } from "@std/assert";
import { allExprs, diagnosticsOf, loweredModule } from "./helpers.ts";

const TYPES = `type Int = int
type Cents = int
`;

function matched(subject: string, body: string, result = "Int"): string[] {
  return diagnosticsOf(
    `${TYPES}export const f = (s: ${subject}): ${result} => ${body}\n`,
  );
}

Deno.test("an exhaustive match on Option checks and lowers to some and none arms", () => {
  assertEquals(
    matched(
      "Option<Int>",
      "match s { Some(value) => value, None => 0 }",
    ),
    [],
  );
  assertEquals(
    matched(
      "Option<Cents>",
      "match s { Some(value) => value, None => 0 }",
      "Cents",
    ),
    [],
  );
  const ir = loweredModule(
    `${TYPES}export const f = (s: Option<Int>): Int => match s { None => 0, Some(present) => present }\n`,
  );
  const match = allExprs(ir, "match")[0];
  assertEquals(
    match.arms.map((arm) => arm.pattern.kind),
    ["none", "some"],
  );
});

Deno.test("the retired fallback operator directs the user to an exhaustive match", () => {
  assertEquals(matched("Option<Int>", "s ?? 0"), [
    "syntax/020 write an exhaustive `match` for the fallback",
  ]);
});
