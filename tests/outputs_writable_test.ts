// Fast tests of `planWrites`: which modules a build writes. They use
// `Program` over in-memory files.

import { assertEquals } from "@std/assert";
import { Program } from "../src/core/mod.ts";
import { planWrites } from "../src/host/outputs.ts";

function writable(files: Readonly<Record<string, string>>): string[] {
  const revision = Program(undefined).update({
    set: { "effektive.json": "{}", ...files },
  });
  if (!revision.ok) throw new Error(JSON.stringify(revision));
  return [...planWrites(revision.value).writable];
}

Deno.test("planWrites writes no member of an import cycle with an error", () => {
  assertEquals(
    writable({
      "c.eff":
        'import { d } from "./d.eff"\ntype I = int\nexport const c = (): I => "text"\n',
      "d.eff":
        'import { c } from "./c.eff"\ntype I = int\nexport const d = (): I => c()\n',
    }),
    [],
  );
});

Deno.test("planWrites writes every module of a clean chain", () => {
  assertEquals(
    writable({
      "a.eff":
        'import { b } from "./b.eff"\nimport { I } from "./c.eff"\nexport const a = (): I => b()\n',
      "b.eff":
        'import { c, I } from "./c.eff"\nexport const b = (): I => c()\n',
      "c.eff": "export type I = int\nexport const c = (): I => 1\n",
    }).sort(),
    ["a", "b", "c"],
  );
});

Deno.test("planWrites writes no module whose imported module has an error", () => {
  const read = (path: string) =>
    Deno.readTextFileSync(
      new URL(`../fixtures/examples/${path}`, import.meta.url),
    );
  const revision = Program(undefined).update({
    set: {
      "effektive.json": read("effektive.json"),
      "users-service.eff": `${read("users-service.eff")}type Bad = Missing\n`,
      "users.eff": read("users.eff"),
      "main.eff": read("main.eff"),
    },
  });
  if (!revision.ok) throw new Error(JSON.stringify(revision));
  assertEquals(
    revision.value.diagnostics.map((d) => d.span.source),
    ["users-service.eff"],
  );
  // The broken module stays in the list, and `writeGenerated` skips it. Its importers are out.
  assertEquals([...planWrites(revision.value).writable].sort(), [
    "users-service",
  ]);
});
