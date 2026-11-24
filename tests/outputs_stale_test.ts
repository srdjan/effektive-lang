// Fast tests of `removeStaleOutputs` over the in-memory file system.

import { assert, assertEquals } from "@std/assert";
import { Program } from "../src/core/frontend.ts";
import { TypeScriptOutputs } from "../src/core/typescript.ts";
import type { HostFs } from "../src/host/io.ts";
import { removeStaleOutputs } from "../src/host/outputs.ts";
import { ownedByRoot, runSaveRound } from "../src/host/save_round.ts";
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

Deno.test("removeStaleOutputs removes the companion module of a left interface, and keeps a hand-written one", () => {
  const header =
    "// Generated from gone.effi by the Effektive compiler. Do not edit.";
  const m = memoryIo({
    [`${ROOT}/gone.effi.ts`]: `${header}\n\nexport {};\n`,
    [`${ROOT}/gone.effi.ts.map`]: "{}",
    [`${ROOT}/kept.effi.ts`]: "export const mine = 1;\n",
    [`${ROOT}/kept.effi.ts.map`]: "{}",
  });
  const gone = removeStaleOutputs(m.io.fs, ROOT, "gone");
  const kept = removeStaleOutputs(m.io.fs, ROOT, "kept");
  assertEquals(gone.removed, ["gone.effi.ts.map", "gone.effi.ts"]);
  assertEquals(gone.notes, []);
  assertEquals(kept.removed, []);
  assertEquals(kept.notes, []);
  assertEquals([...m.files.keys()].sort(), [
    `${ROOT}/kept.effi.ts`,
    `${ROOT}/kept.effi.ts.map`,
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

const STALE_HOST_CONFIG = JSON.stringify({
  host: {
    users: {
      interface: "./users.effi",
      module: "./users-host.ts",
    },
  },
});
const STALE_USERS_EFF = "export type Label = string\n";
const STALE_USERS_EFFI = "export type Label = string\n";
const STALE_MAIN_WITH_EFF = [
  'import { Label } from "./users.eff"',
  "export const id = (x: Label): Label => x",
  "",
].join("\n");
const STALE_MAIN_WITH_EFFI = [
  'import { Label } from "host:users"',
  "export const id = (x: Label): Label => x",
  "",
].join("\n");

Deno.test("H1: runSaveRound retries failed inactive-extension removal and keeps hand-written files", () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/users.eff`]: STALE_USERS_EFF,
    [`${ROOT}/main.eff`]: STALE_MAIN_WITH_EFF,
    // Hand-written file at the inactive extension must stay untouched.
    [`${ROOT}/main.effi.ts`]: "export const manual = 1;\n",
  });
  const program = Program(ROOT);
  const outputs = new TypeScriptOutputs();
  const owns = (name: string) => ownedByRoot(m.io.fs, ROOT, name);

  const firstRev = program.update({
    set: {
      "effektive.json": "{}",
      "users.eff": STALE_USERS_EFF,
      "main.eff": STALE_MAIN_WITH_EFF,
    },
  });
  assert(firstRev.ok);
  const round1 = runSaveRound({
    fs: m.io.fs,
    root: ROOT,
    revision: firstRev.value,
    outputs,
    previous: [],
    removal: "retry",
    owns,
  });
  assertEquals(round1.removals, []);
  assert(m.files.has(`${ROOT}/users.ts`));
  assert(m.files.has(`${ROOT}/users.ts.map`));

  // Switch users.eff -> users.effi while users.ts.map cannot be removed.
  m.unwritable.add(`${ROOT}/users.ts.map`);
  const secondRev = program.update({
    set: {
      "effektive.json": STALE_HOST_CONFIG,
      "users.effi": STALE_USERS_EFFI,
      "main.eff": STALE_MAIN_WITH_EFFI,
    },
    remove: ["users.eff"],
  });
  assert(secondRev.ok);
  const round2 = runSaveRound({
    fs: m.io.fs,
    root: ROOT,
    revision: secondRev.value,
    outputs,
    previous: round1.modules,
    removal: "retry",
    owns,
  });
  assertEquals(round2.removals.length, 1);
  assertEquals(round2.removals[0].name, "users");
  assertEquals(round2.removals[0].removed, []);
  assertEquals(round2.removals[0].notes, [
    "error: cannot remove users.ts.map: permission denied",
  ]);
  assert(m.files.has(`${ROOT}/users.ts`));
  assert(m.files.has(`${ROOT}/users.effi.ts`));
  assertEquals(
    m.files.get(`${ROOT}/main.effi.ts`),
    "export const manual = 1;\n",
  );

  // Permit removal: next round retries and clears users.ts.map + users.ts.
  m.unwritable.clear();
  const round3 = runSaveRound({
    fs: m.io.fs,
    root: ROOT,
    revision: secondRev.value,
    outputs,
    previous: round2.modules,
    removal: "retry",
    owns,
  });
  assertEquals(round3.removals, [
    { name: "users", removed: ["users.ts.map", "users.ts"], notes: [] },
  ]);
  assertEquals(m.files.has(`${ROOT}/users.ts`), false);
  assertEquals(m.files.has(`${ROOT}/users.ts.map`), false);
  assertEquals(m.files.has(`${ROOT}/users.effi.ts`), true);
  assertEquals(
    m.files.get(`${ROOT}/main.effi.ts`),
    "export const manual = 1;\n",
  );
});

Deno.test("H1: runSaveRound reports unreadable or uncontained inactive outputs without deleting them", () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: STALE_HOST_CONFIG,
    [`${ROOT}/users.effi`]: STALE_USERS_EFFI,
    [`${ROOT}/main.eff`]: STALE_MAIN_WITH_EFFI,
    [`${ROOT}/users.ts`]:
      "// Generated from users.eff by the Effektive compiler. Do not edit.\nexport {};\n",
    [`${ROOT}/users.ts.map`]: "{}",
  });
  const program = Program(ROOT);
  const rev = program.update({
    set: {
      "effektive.json": STALE_HOST_CONFIG,
      "users.effi": STALE_USERS_EFFI,
      "main.eff": STALE_MAIN_WITH_EFFI,
    },
  });
  assert(rev.ok);

  // Unreadable inactive .ts file reports a read note.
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

  // Uncontained inactive .ts.map reports a removal note and keeps both files.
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

  // Uncontained inactive .ts reports a removal note.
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

Deno.test("PRU5: removeStaleOutputs keeps activeSources and removes only inactive extensions", () => {
  const m = memoryIo({
    [`${ROOT}/users.ts`]:
      "// Generated from users.eff by the Effektive compiler. Do not edit.\nexport {};\n",
    [`${ROOT}/users.ts.map`]: "{}",
    [`${ROOT}/users.effi.ts`]:
      "// Generated from users.effi by the Effektive compiler. Do not edit.\nexport {};\n",
    [`${ROOT}/users.effi.ts.map`]: "{}",
  });
  const result = removeStaleOutputs(
    m.io.fs,
    ROOT,
    "users",
    new Set(["users.effi"]),
  );
  assertEquals(result, {
    removed: ["users.ts.map", "users.ts"],
    notes: [],
  });
  assertEquals(m.files.has(`${ROOT}/users.effi.ts`), true);
  assertEquals(m.files.has(`${ROOT}/users.effi.ts.map`), true);
});
