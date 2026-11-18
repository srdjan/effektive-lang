// @light-fp adapter
// The typed-IR contract: the checker lowers a module to IR, the canonical
// serializer writes it, and the independent validator accepts it. This pins the
// wire contract end to end.

import { assert, assertEquals } from "@std/assert";
import { checkProject, lowerModule, memoryHost } from "../../src/core/mod.ts";
import { validateModule } from "../../src/core/validate/index.ts";

const files = {
  "effektive.json": "{}",
  "main.eff": "type Int = int\nexport const x: Int = 1\n",
};

Deno.test("the IR a module lowers to is accepted by the validator", () => {
  const result = checkProject(memoryHost(files), "", ["main.eff"]);
  assert(result.ok);
  const lowered = lowerModule(result.value, "main");
  assert(lowered.ok);

  const diagnostics = validateModule(
    lowered.value,
    new Map(Object.entries(files)),
  );
  assertEquals(diagnostics, [], "the validator should accept the lowered IR");
});
