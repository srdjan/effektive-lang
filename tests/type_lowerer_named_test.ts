// Error paths of the built-in type names in the declaration checker
// (`TypeLowerer.named` in src/core/type_lower.ts): a wrong number of type arguments
// for Ref and RetrySchedule, and a RetrySchedule over a type that is not a
// declared error. Each case pins the code, the text of the node that carries
// the span, and the message.

import { assertEquals } from "@std/assert";
import { checkModule, loweredModule } from "./helpers.ts";

const PRELUDE = "type Int = int\nerror E = {}\nerror F = {}\n";

/** The diagnostics for one type alias `T`, as [code, node text, message]. */
function reportsFor(body: string): string[][] {
  const text = `${PRELUDE}type T = ${body}\n`;
  const result = checkModule(text);
  return result.diagnostics.map((d) => [
    d.code,
    text.slice(d.span.start, d.span.end),
    d.message,
  ]);
}

const ARITY = "type-mismatch/001";

Deno.test("a wrong number of type arguments names the type and the counts", () => {
  const cases: readonly (readonly [body: string, message: string])[] = [
    ["Ref<>", "`Ref` takes 1 type argument, but 0 are given"],
    ["Ref<Int, Int>", "`Ref` takes 1 type argument, but 2 are given"],
    [
      "RetrySchedule<>",
      "`RetrySchedule` takes 1 type argument, but 0 are given",
    ],
    [
      "RetrySchedule<E, F>",
      "`RetrySchedule` takes 1 type argument, but 2 are given",
    ],
  ];
  for (const [body, message] of cases) {
    assertEquals(reportsFor(body), [[ARITY, body, message]], body);
  }
});

Deno.test("a RetrySchedule needs a declared error type", () => {
  assertEquals(reportsFor("RetrySchedule<E>"), []);
  assertEquals(reportsFor("RetrySchedule<Int>"), [
    [ARITY, "Int", "RetrySchedule needs a declared error type"],
  ]);
  assertEquals(reportsFor("RetrySchedule<Option<E>>"), [
    [ARITY, "Option<E>", "RetrySchedule needs a declared error type"],
  ]);
});

const UNION_FLATTENING_SOURCE = `type A = "a"
type B = "b"
type C = "c"
type D = "d"
type Nested = (A | B) | C
type Wrapped = (A) | D
type Right = A | (B | C)
type RightWrapped = A | (B)
`;

function aliasMembers(name: string): readonly unknown[] {
  const declaration = loweredModule(UNION_FLATTENING_SOURCE).declarations.find(
    (d) => d.name === name,
  );
  if (declaration?.kind !== "type") throw new Error(name);
  const definition = declaration.definition;
  if (definition.kind !== "alias" || definition.type.kind !== "union") {
    throw new Error(name);
  }
  return definition.type.members;
}

Deno.test("a union flattens its parenthesized unions into one list of members", () => {
  assertEquals(aliasMembers("Nested"), [
    { kind: "named", id: "type:m#A" },
    { kind: "named", id: "type:m#B" },
    { kind: "named", id: "type:m#C" },
  ]);
  assertEquals(aliasMembers("Right"), [
    { kind: "named", id: "type:m#A" },
    { kind: "named", id: "type:m#B" },
    { kind: "named", id: "type:m#C" },
  ]);
});

Deno.test("a union keeps the member of a parenthesized type that is no union", () => {
  assertEquals(aliasMembers("Wrapped"), [
    { kind: "named", id: "type:m#A" },
    { kind: "named", id: "type:m#D" },
  ]);
  assertEquals(aliasMembers("RightWrapped"), [
    { kind: "named", id: "type:m#A" },
    { kind: "named", id: "type:m#B" },
  ]);
});
