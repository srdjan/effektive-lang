// BP2-16, law L2 for large counts: a file with n error tokens gives n
// diagnostics, with no stack overflow. The two counts take more than 333 ms,
// so they are here. The small counts are in edit_robustness_property_test.ts.

import { assertEquals } from "@std/assert";
import { checkProject, Program } from "../src/core/frontend.ts";
import { memoryHost } from "../src/core/mod.ts";

for (const n of [130000, 200000]) {
  Deno.test(`L2: a file with ${n} error tokens gives ${n} diagnostics`, () => {
    const files = { "effektive.json": "{}", "broken.eff": "@ ".repeat(n) };
    const updated = Program("").update({ set: files });
    const checked = checkProject(memoryHost(files), "", ["broken.eff"]);
    assertEquals(
      [
        updated.ok && updated.value.diagnostics.length,
        checked.ok && checked.value.diagnostics.length,
      ],
      [n, n],
    );
  });
}
