// Fast tests of `removeStaleOutputs` over the in-memory file system.

import { assert, assertEquals } from "@std/assert";
import { Program } from "../src/core/frontend.ts";
import { TypeScriptOutputs } from "../src/core/typescript.ts";
import type { HostFs } from "../src/host/io.ts";
import { removeStaleOutputs } from "../src/host/outputs.ts";
import { runSaveRound } from "../src/host/save_round.ts";
import { memoryIo } from "./cli_helpers.ts";

const ROOT = "/proj";
const HEADER =
  "// Generated from gone.eff by the Effektive compiler. Do not edit.";

Deno.test("removeStaleOutputs keeps the .ts file when its map cannot be removed", () => {
  const m = memoryIo({
    [`${ROOT}/gone.ts`]: `${HEADER}\nexport {}\n`,
    [`${ROOT}/gone.ts.map`]: "{}",
  });
  m.unwritable.add(`${ROOT}/gone.ts.map`);
  const first = removeStaleOutputs(m.io.fs, ROOT, "gone");
  assertEquals(first.removed, []);
  assertEquals(first.notes.length, 1);
  assertEquals(m.files.has(`${ROOT}/gone.ts`), true);
  m.unwritable.delete(`${ROOT}/gone.ts.map`);
  const second = removeStaleOutputs(m.io.fs, ROOT, "gone");
  assertEquals(second.removed, ["gone.ts.map", "gone.ts"]);
  assertEquals(second.notes, []);
  assertEquals(m.files.size, 0);
});

Deno.test("removeStaleOutputs removes the .ts file when its map is missing", () => {
  const m = memoryIo({ [`${ROOT}/gone.ts`]: `${HEADER}\nexport {}\n` });
  const result = removeStaleOutputs(m.io.fs, ROOT, "gone");
  assertEquals(result.removed, ["gone.ts"]);
  assertEquals(result.notes, []);
  assertEquals(m.files.size, 0);
});

Deno.test("removeStaleOutputs keeps a hand-written .ts file and its map", () => {
  const m = memoryIo({
    [`${ROOT}/kept.ts`]: "export const mine = 1;\n",
    [`${ROOT}/kept.ts.map`]: "{}",
  });
  const kept = removeStaleOutputs(m.io.fs, ROOT, "kept");
  assertEquals(kept.removed, []);
  assertEquals(kept.notes, []);
  assertEquals([...m.files.keys()].sort(), [
    `${ROOT}/kept.ts`,
    `${ROOT}/kept.ts.map`,
  ]);
});

Deno.test("removeStaleOutputs removes an output that the outer project root wrote", () => {
  const m = memoryIo({
    "/work/sub/gone.ts":
      "// Generated from sub/gone.eff by the Effektive compiler. Do not edit.\nexport {}\n",
    "/work/sub/gone.ts.map": "{}",
  });
  const result = removeStaleOutputs(m.io.fs, "/work/sub", "gone");
  assertEquals(result.removed, ["gone.ts.map", "gone.ts"]);
  assertEquals(result.notes, []);
  assertEquals([...m.files.keys()], []);
});

Deno.test("removeStaleOutputs keeps an output whose header names another file with the same tail", () => {
  const m = memoryIo({
    "/work/sub/gone.ts":
      "// Generated from zzz/sub/gone.eff by the Effektive compiler. Do not edit.\nexport {}\n",
    "/work/sub/gone.ts.map": "{}",
  });
  const result = removeStaleOutputs(m.io.fs, "/work/sub", "gone");
  assertEquals(result.removed, []);
  assertEquals([...m.files.keys()].sort(), [
    "/work/sub/gone.ts",
    "/work/sub/gone.ts.map",
  ]);
});

Deno.test("removeStaleOutputs keeps an output whose header is a suffix that does not start at a slash", () => {
  const m = memoryIo({
    "/work/sub/gone.ts":
      "// Generated from ub/gone.eff by the Effektive compiler. Do not edit.\nexport {}\n",
    "/work/sub/gone.ts.map": "{}",
  });
  const result = removeStaleOutputs(m.io.fs, "/work/sub", "gone");
  assertEquals(result.removed, []);
  assertEquals([...m.files.keys()].sort(), [
    "/work/sub/gone.ts",
    "/work/sub/gone.ts.map",
  ]);
});

const STALE_MAIN = "export const id = (x: Int): Int => x\n";

Deno.test("H1: runSaveRound reports unreadable or uncontained outputs of a left module without deleting them", () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/main.eff`]: STALE_MAIN,
    [`${ROOT}/users.ts`]:
      "// Generated from users.eff by the Effektive compiler. Do not edit.\nexport {};\n",
    [`${ROOT}/users.ts.map`]: "{}",
  });
  const program = Program(ROOT);
  const rev = program.update({
    set: { "effektive.json": "{}", "main.eff": STALE_MAIN },
  });
  assert(rev.ok);

  // Unreadable .ts file reports a read note.
  const unreadableFs: HostFs = {
    ...m.io.fs,
    readText: (path) =>
      path === `${ROOT}/users.ts`
        ? { ok: false, error: { tag: "unreadable", path, message: "denied" } }
        : m.io.fs.readText(path),
  };
  const unreadableRound = runSaveRound({
    fs: unreadableFs,
    root: ROOT,
    revision: rev.value,
    outputs: new TypeScriptOutputs(),
    previous: ["users", "main"],
    removal: "retry",
    owns: () => true,
  });
  assertEquals(unreadableRound.removals, [
    {
      name: "users",
      removed: [],
      notes: ["error: cannot read users.ts: denied"],
    },
  ]);

  // Uncontained .ts.map reports a removal note and keeps both files.
  const uncontainedMapFs: HostFs = {
    ...m.io.fs,
    absolute: (path) =>
      path === `${ROOT}/users.ts.map`
        ? "/outside/users.ts.map"
        : m.io.fs.absolute(path),
  };
  const uncontainedMapRound = runSaveRound({
    fs: uncontainedMapFs,
    root: ROOT,
    revision: rev.value,
    outputs: new TypeScriptOutputs(),
    previous: ["users", "main"],
    removal: "retry",
    owns: () => true,
  });
  assertEquals(uncontainedMapRound.removals, [
    {
      name: "users",
      removed: [],
      notes: [
        "error: cannot remove users.ts.map: path resolves outside the project root",
      ],
    },
  ]);
  assert(m.files.has(`${ROOT}/users.ts`));

  // Uncontained .ts reports a removal note.
  const uncontainedTsFs: HostFs = {
    ...m.io.fs,
    absolute: (path) =>
      path === `${ROOT}/users.ts`
        ? "/outside/users.ts"
        : m.io.fs.absolute(path),
  };
  const uncontainedTsRound = runSaveRound({
    fs: uncontainedTsFs,
    root: ROOT,
    revision: rev.value,
    outputs: new TypeScriptOutputs(),
    previous: ["users", "main"],
    removal: "retry",
    owns: () => true,
  });
  assertEquals(uncontainedTsRound.removals, [
    {
      name: "users",
      removed: [],
      notes: [
        "error: cannot remove users.ts: path resolves outside the project root",
      ],
    },
  ]);
});
