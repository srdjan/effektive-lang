// `borrow` is no longer a modifier, so a parameter may carry that name. Every
// test runs through the public entry `checkProject`.

import { assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/frontend.ts";

function messagesOf(files: Record<string, string>): string[] {
  const result = checkProject(memoryHost(files), "", ["main.eff"]);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.value.diagnostics.map((d) => `${d.code}: ${d.message}`);
}

Deno.test("a parameter named borrow before a colon is a plain parameter", () => {
  assertEquals(
    messagesOf({
      "effektive.json": "{}",
      "main.eff": "type Int = int\nconst a = (borrow : Int): Int => borrow\n",
    }),
    [],
  );
});
