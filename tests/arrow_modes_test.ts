import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/mod.ts";

/** The diagnostics of `main.eff` as `code line:col`, each note on its own line. */
function report(main: string): string[] {
  const result = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": main }),
    "",
    ["main.eff"],
  );
  assert(result.ok, JSON.stringify(result));
  const place = (offset: number): string => {
    const before = main.slice(0, offset).split("\n");
    return `${before.length}:${before[before.length - 1].length + 1}`;
  };
  return result.value.diagnostics.flatMap((diagnostic) => [
    `${diagnostic.code} ${place(diagnostic.span.start)}`,
    ...(diagnostic.related ?? []).map((note) =>
      `  ${place(note.span.start)} ${note.message}`
    ),
  ]);
}

Deno.test("arrow modes: a nested arrow is compared with its own mode", () => {
  assertEquals(
    report(`type Int = int
export const outer = (): Int ~> {
  const f = (x: Int) => sleep(1ms)
  const g = (x: Int) ~> x
  0
}
`),
    [
      "execution-mode/007 2:30",
      "execution-mode/006 3:22",
      "  3:25 runs an effect here",
      "execution-mode/007 4:22",
    ],
  );
});

Deno.test("arrow modes: a ~> refinement predicate is pure", () => {
  assertEquals(
    report(`type Pos = int where (n) ~> n > 0
type Neg = int where (n) => n < 0
`),
    ["execution-mode/007 1:26"],
  );
});

Deno.test("arrow modes: an error-typed parameter leaves the arrow unchecked", () => {
  assertEquals(
    report(`import { Gone } from "./missing.eff"
type Int = int
export const a = (x: Gone): Int ~> 1
export const b = (x: Int): Int ~> 1
`),
    ["module/002 1:22", "execution-mode/007 4:32"],
  );
});

Deno.test("arrow modes: an unresolved name hides the effects of its use", () => {
  assertEquals(
    report(`import { gone } from "./missing.eff"
type Int = int
export const a = (x: Int): Int ~> gone(x)
export const b = (x: Int): Int => gone(x)
export const c = (x: Int): Int ~> {
  const f = (y: Int) ~> gone(y)
  1
}
`),
    ["module/002 1:22"],
  );
});

Deno.test("arrow modes: a diagnostic outside the arrow does not hide the arrow diagnostic", () => {
  assertEquals(
    report(`type Int = int
service Clock { now(): Int }
export const early = (x: Int): Int => "t"
export const a = (x: Int): Int with Clock.now => Clock.now()
export const late = (x: Int): Int => "t"
`),
    [
      "type-mismatch/003 3:39",
      "execution-mode/006 4:47",
      "  4:50 requires `Clock.now` here",
      "type-mismatch/003 5:38",
    ],
  );
});

Deno.test("arrow modes: a diagnostic inside the arrow hides the arrow diagnostic", () => {
  assertEquals(
    report(`type Int = int
export const a = (x: Int): Int => sleep(1ms)
`),
    ["type-mismatch/003 2:35"],
  );
});

Deno.test("arrow modes: an effect arrow lists each failure, requirement, and effect", () => {
  assertEquals(
    report(`type Id = string
error Missing = { id: Id }
service Store {
  find(id: Id): Id fails Missing
}
export const lookup = (id: Id): Id fails Missing with Store.find => Store.find(id)
export const nap = (): void => sleep(1ms)
`),
    [
      "execution-mode/006 6:66",
      "  6:69 can fail with `Missing` here",
      "  6:69 requires `Store.find` here",
      "execution-mode/006 7:29",
      "  7:32 runs an effect here",
    ],
  );
});

Deno.test("arrow modes: a diagnostic on the whole arrow hides the arrow diagnostic", () => {
  assertEquals(
    report(`type Id = string
service Clock { now(): Id }
const apply = (callback: (x: Id) => Id): Id => callback("a")
export const bad = (): Id with Clock.now ~> apply((x: Id): Id with Clock.now => Clock.now())
`),
    ["type-mismatch/003 4:51"],
  );
});
