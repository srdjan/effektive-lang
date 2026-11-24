import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { checkModule, emitFiles } from "./helpers.ts";

const HEAD = `type Count = int
error Boom = { code: int }
service Svc {
  m(x: Count): Count fails Boom
}
`;

function messages(text: string): string[] {
  return checkModule(HEAD + text).diagnostics.map((d) =>
    `${d.code} ${d.message}`
  );
}

Deno.test("a module constant accepts an arrow through a function type alias", () => {
  assertEquals(
    messages(`type G = (x: Count) => Count
export const g: G = (x: Count): Count => x
export const h: G = (x: Count) => x
`),
    [],
  );
});

Deno.test("a module constant accepts an arrow with fails and uses through an alias", () => {
  assertEquals(
    messages(`type F = (x: Count) => Count fails Boom with Svc.m
export const f: F = (x: Count): Count fails Boom with Svc.m => Svc.m(x)
`),
    [],
  );
});

Deno.test("an alias of a function type reports an arity mismatch with the alias name", () => {
  assertEquals(
    messages(`type G = (x: Count) => Count
const g: G = (x: Count, y: Count) => x
`),
    ["type-mismatch/003 the function takes 2 parameters, but G is expected"],
  );
});

Deno.test("a type over a function type has identity and holds a function", () => {
  assertEquals(
    messages(`type G = (x: Count) => Count
export const g: G = (x: Count): Count => x
`),
    [],
  );
});

Deno.test("a binding keeps its written union order inside a checked entry", () => {
  const module = emitFiles({
    "effektive.json": "{}",
    "m.eff": `type B = string
type A = int
export const g: (x: B | A) => A fails SchemaError = (x) => 2
`,
  }, ["m.eff"]).get("m");
  assert(module !== undefined, "module m was not emitted");
  assertStringIncludes(module.text, "(x: unknown)");
  assertStringIncludes(module.text, "(x: B | A)");
  assertStringIncludes(module.text, "decodeUnknownEffect");
});

Deno.test("a binding type with an explicit arrow return type inherits omitted fails and with clauses", () => {
  assertEquals(
    messages(`export type User = { id: Count }
export type Handler = (u: User) => User fails Boom
export const f: Handler = (u: User): User => fail(Boom({ code: 1 }))
export type SvcHandler = (x: Count) => Count fails Boom with Svc.m
export const g: SvcHandler = (x: Count): Count => Svc.m(x)
export const h: SvcHandler = (x: Count): Count fails Boom => Svc.m(x)
export const k: SvcHandler = (x: Count): Count with Svc.m => Svc.m(x)
`),
    [],
  );
  assertEquals(
    messages(`error Other = {}
export type User = { id: Count }
export type Handler = (u: User) => User fails Boom
export const bad: Handler = (u: User): User => fail(Other({}))
`),
    [
      "failure-contract/001 the body can fail with Other, which the `fails` clause does not list",
    ],
  );
});
