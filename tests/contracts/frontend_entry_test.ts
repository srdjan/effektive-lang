// @light-fp adapter
// The frontend entry contract: the public core API, driven through the
// in-memory SourceHost fake. This pins the typed errors of checkProject,
// lowerModule, and serializeModule.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  lowerModule,
  memoryHost,
  serializeModule,
} from "../../src/core/mod.ts";

const files = {
  "effektive.json": "{}",
  "main.eff": "type Int = int\nexport const x: Int = 1\n",
};

Deno.test("checkProject returns a checked project for valid source", () => {
  const result = checkProject(memoryHost(files), "", ["main.eff"]);
  assert(result.ok);
  assertEquals(result.value.diagnostics, []);
  assert(result.value.modules.has("main"));
});

Deno.test("lowerModule of an unknown module is the unknown-module error", () => {
  const result = checkProject(memoryHost(files), "", ["main.eff"]);
  assert(result.ok);
  const lowered = lowerModule(result.value, "nope");
  assert(!lowered.ok);
  assertEquals(lowered.error.tag, "unknown-module");
});

Deno.test("serializeModule writes canonical JSON with a trailing newline", () => {
  const result = checkProject(memoryHost(files), "", ["main.eff"]);
  assert(result.ok);
  const lowered = lowerModule(result.value, "main");
  assert(lowered.ok);
  const serialized = serializeModule(lowered.value);
  assert(serialized.ok);
  assert(serialized.value.endsWith("\n"));
  const parsed: unknown = JSON.parse(serialized.value);
  assert(typeof parsed === "object" && parsed !== null);
});
