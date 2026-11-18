// @light-fp adapter
// The TypeScript backend contract: emitProject turns lowered modules into
// Effect-TS text, and a lowering failure becomes the typed `lowering` error.
// The real implementation is emitModule; this suite pins its typed errors.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  emitProject,
  type LowerError,
  lowerModule,
  memoryHost,
} from "../../src/core/mod.ts";

const files = {
  "effektive.json": "{}",
  "main.eff": "type Int = int\nexport const x: Int = 1\n",
};

Deno.test("emitProject emits a lowered module", () => {
  const result = checkProject(memoryHost(files), "", ["main.eff"]);
  assert(result.ok);
  const lowered = lowerModule(result.value, "main");
  assert(lowered.ok);

  const emitted = emitProject(
    new Map([["main", lowered]]),
    { config: result.value.analysis.project.config },
  );
  const out = emitted.get("main");
  assert(out?.ok, "the emitted module should succeed");
  assert(out.value.text.length > 0, "the emitted module should have text");
});

Deno.test("emitProject turns a lowering failure into a lowering error", () => {
  const result = checkProject(memoryHost(files), "", ["main.eff"]);
  assert(result.ok);

  const failure = {
    ok: false as const,
    error: { tag: "unknown-module", module: "nope" } as LowerError,
  };
  const emitted = emitProject(
    new Map([["nope", failure]]),
    { config: result.value.analysis.project.config },
  );
  const out = emitted.get("nope");
  assert(
    out !== undefined && !out.ok,
    "a lowering failure should stay a failure",
  );
  if (out !== undefined && !out.ok) {
    assertEquals(out.error.tag, "lowering");
  }
});
