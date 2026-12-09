import { TypeScriptOutputs } from "../src/core/typescript.ts";
const outputs = new TypeScriptOutputs();
import { assert, assertEquals } from "@std/assert";
import { hoverAt, Program, sourceHoverAt } from "../src/core/mod.ts";

const source = "type Int = int\nexport const value = (): Int => 1\n";

Deno.test("output characterization: lazy queries, old revisions, failures and unrelated edits", () => {
  const program = Program(undefined);
  const first = program.update({
    set: {
      "effektive.json": "{}",
      "main.eff": source,
      "other.eff": source,
    },
  });
  assert(first.ok);
  assertEquals(program.counts().lowerings, 0);
  assertEquals(outputs.counts.emits, 0);
  const emitted = outputs.emitted(first.value, "main");
  const table = outputs.spanTable(first.value, "main");
  const map = outputs.sourceMap(first.value, "main");
  assert(emitted?.ok && table?.ok && map?.ok);
  assertEquals(outputs.counts.emits, 1);
  const second = program.update({ set: { "other.eff": source + "\n" } });
  assert(second.ok);
  assert(outputs.emitted(second.value, "main") === emitted);
  assert(outputs.spanTable(second.value, "main") === table);
  assert(outputs.sourceMap(second.value, "main") === map);
  const broken = program.update({
    set: { "main.eff": source.replace("1", "missing") },
  });
  assert(broken.ok);
  assertEquals(outputs.emitted(broken.value, "main"), {
    ok: false,
    error: {
      tag: "lowering",
      module: "main",
      error: { tag: "diagnostics", module: "main", count: 1 },
    },
  });
  assertEquals(
    hoverAt(broken.value, "main.eff", source.indexOf("value"), outputs)
      ?.backend,
    { tag: "unavailable" },
  );
  assert(outputs.emitted(first.value, "main") === emitted);
  assert(outputs.sourceMap(first.value, "main") === map);
  assertEquals(outputs.emitted(first.value, "unknown"), undefined);
});

Deno.test("output characterization: imported spans replace lowering results", () => {
  const program = Program(undefined);
  const files = {
    "effektive.json": "{}",
    "a.eff": "export type Int = int\n",
    "main.eff": 'import { Int } from "./a.eff"\nexport const n: Int = 1\n',
  };
  const first = program.update({ set: files });
  assert(first.ok);
  const lowered = first.value.lowered("main");
  const emitted = outputs.emitted(first.value, "main");
  const moved = program.update({ set: { "a.eff": "\n" + files["a.eff"] } });
  assert(moved.ok);
  assertEquals(moved.value.rechecked, ["a"]);
  assert(moved.value.lowered("main") !== lowered);
  assert(outputs.emitted(moved.value, "main") !== emitted);
  assertEquals(
    outputs.emitted(moved.value, "main")?.ok && emitted?.ok &&
      outputs.emitted(moved.value, "main"),
    emitted,
  );
});

Deno.test("source hover stays in the frontend and separate output caches are independent", () => {
  const program = Program(undefined);
  const revision = program.update({
    set: { "effektive.json": "{}", "main.eff": source },
  });
  assert(revision.ok);
  const overlay = new TypeScriptOutputs();
  const disk = new TypeScriptOutputs();
  assertEquals(
    sourceHoverAt(revision.value, "main.eff", source.indexOf("value"))
      ?.declaration,
    "value:main#value",
  );
  assertEquals(program.counts().lowerings, 0);
  assertEquals(overlay.counts.emits, 0);
  const first = overlay.emitted(revision.value, "main");
  assert(first?.ok);
  assertEquals(disk.counts.emits, 0);
  assertEquals(disk.emitted(revision.value, "main"), first);
  assertEquals(disk.counts.emits, 1);
  assertEquals(overlay.counts.emits, 1);
});
