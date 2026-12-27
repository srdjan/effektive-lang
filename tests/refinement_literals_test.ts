import { assertEquals } from "@std/assert";
import { assertValidProject, checkModule } from "./helpers.ts";

function check(text: string) {
  return checkModule(text);
}

Deno.test("literal lengths establish string and array refinements", () => {
  const checked = check(`
type Nonempty = string where (s) => len(s) > 0
type Pair = int[] where (a) => len(a) === 2
const name: Nonempty = "😀"
const pair: Pair = [1, 2]
const local = (): Nonempty => { const text = "😀"; Nonempty(text) }
`);
  assertValidProject(checked);
});

Deno.test("contextual array and tuple literals cannot bypass predicates", () => {
  const checked = check(`
type Pair = int[] where (a) => len(a) === 2
type Empty = [int] where (t) => false
const badArray: Pair = [1]
const badTuple: Empty = [1]
`);
  assertEquals(checked.diagnostics.map((diagnostic) => diagnostic.code), [
    "declaration/023",
    "type-mismatch/013",
    "type-mismatch/013",
  ]);
});

Deno.test("a record literal constructs a tagged record and proves each predicate", () => {
  const types = `
type Id = string
tagged type Range = { lo: Id, hi: Id } where (r) => len(r.lo) > 0
type Wide = Range where (r) => len(r.hi) > 1
`;
  assertValidProject(check(`${types}
const wide = (): Wide => ({ lo: "1", hi: "22" })
`));
  const bad = check(`${types}
const noLow = (): Wide => ({ lo: "", hi: "22" })
const noHigh = (): Wide => ({ lo: "1", hi: "2" })
`);
  assertEquals(bad.diagnostics.map((diagnostic) => diagnostic.message), [
    "the function body does not satisfy the required refinement Wide",
    "the record does not satisfy the required refinement Range",
    "the function body does not satisfy the required refinement Wide",
  ]);
});
