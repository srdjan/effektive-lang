// Fast tests for Wave 3 CRU11 fixes across host adapters, CLI, and `parseDenoCheck`.

import { assert, assertEquals, assertRejects } from "@std/assert";
import { Program, type ReadError, type Result } from "../src/core/frontend.ts";
import { parseDenoCheck, TypeScriptOutputs } from "../src/core/typescript.ts";
import { main } from "../src/cli/main.ts";
import {
  debounceBatches,
  relativeWatchPaths,
  writeAll,
} from "../src/host/deno_io.ts";
import type { DirectoryEntry, HostFs } from "../src/host/io.ts";
import {
  type LogEntry,
  type LogFs,
  prepareLogFolder,
} from "../src/host/log.ts";
import { removeStaleOutputs } from "../src/host/outputs.ts";
import type { FileFailure } from "../src/host/ports.ts";
import { ownedByRoot, runSaveRound } from "../src/host/save_round.ts";
import { isTargetPath, readWorkspace } from "../src/host/workspace.ts";
import { memoryIo } from "./cli_helpers.ts";

const ROOT = "/proj";

const HOST_CONFIG = JSON.stringify({
  host: {
    users: {
      interface: "./users.effi",
      module: "./users-host.ts",
    },
  },
});

const USERS_EFF = "export type Label = string\n";
const USERS_EFFI = "export type Label = string\n";
const MAIN_WITH_EFF = [
  'import { Label } from "./users.eff"',
  "export const id = (x: Label): Label => x",
  "",
].join("\n");
const MAIN_WITH_EFFI = [
  'import { Label } from "host:users"',
  "export const id = (x: Label): Label => x",
  "",
].join("\n");

function outputsOf(m: ReturnType<typeof memoryIo>): string[] {
  return [...m.files.keys()]
    .map((path) => path.slice(ROOT.length + 1))
    .filter((path) => path.includes(".ts"))
    .sort();
}

// ------------------------------------------------------------------ H1

Deno.test("H1: watch removes stale .ts outputs when a module switches from .eff to .effi", async () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/users.eff`]: USERS_EFF,
    [`${ROOT}/main.eff`]: MAIN_WITH_EFF,
  });
  m.script = [() => {
    m.files.delete(`${ROOT}/users.eff`);
    m.files.set(`${ROOT}/users.effi`, USERS_EFFI);
    m.files.set(`${ROOT}/effektive.json`, HOST_CONFIG);
    m.files.set(`${ROOT}/main.eff`, MAIN_WITH_EFFI);
  }];
  assertEquals(await main(["watch", ROOT], m.io), 0);
  assertEquals(outputsOf(m), [
    "main.ts",
    "main.ts.map",
    "users.effi.ts",
    "users.effi.ts.map",
  ]);
  const err = m.err.join("");
  assert(err.includes("removed: users.ts.map\n"), err);
  assert(err.includes("removed: users.ts\n"), err);
});

Deno.test("H1: watch removes stale .effi.ts outputs when a module switches from .effi to .eff", async () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: HOST_CONFIG,
    [`${ROOT}/users.effi`]: USERS_EFFI,
    [`${ROOT}/main.eff`]: MAIN_WITH_EFFI,
  });
  m.script = [() => {
    m.files.delete(`${ROOT}/users.effi`);
    m.files.set(`${ROOT}/users.eff`, USERS_EFF);
    m.files.set(`${ROOT}/effektive.json`, "{}");
    m.files.set(`${ROOT}/main.eff`, MAIN_WITH_EFF);
  }];
  assertEquals(await main(["watch", ROOT], m.io), 0);
  assertEquals(outputsOf(m), [
    "main.ts",
    "main.ts.map",
    "users.ts",
    "users.ts.map",
  ]);
  const err = m.err.join("");
  assert(err.includes("removed: users.effi.ts.map\n"), err);
  assert(err.includes("removed: users.effi.ts\n"), err);
});

Deno.test("H1: runSaveRound retries failed inactive-extension removal and keeps hand-written files", () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/users.eff`]: USERS_EFF,
    [`${ROOT}/main.eff`]: MAIN_WITH_EFF,
    // Hand-written file at the inactive extension must stay untouched.
    [`${ROOT}/main.effi.ts`]: "export const manual = 1;\n",
  });
  const program = Program(ROOT);
  const outputs = new TypeScriptOutputs();
  const owns = (name: string) => ownedByRoot(m.io.fs, ROOT, name);

  const firstRev = program.update({
    set: {
      "effektive.json": "{}",
      "users.eff": USERS_EFF,
      "main.eff": MAIN_WITH_EFF,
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
      "effektive.json": HOST_CONFIG,
      "users.effi": USERS_EFFI,
      "main.eff": MAIN_WITH_EFFI,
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
    [`${ROOT}/effektive.json`]: HOST_CONFIG,
    [`${ROOT}/users.effi`]: USERS_EFFI,
    [`${ROOT}/main.eff`]: MAIN_WITH_EFFI,
    [`${ROOT}/users.ts`]:
      "// Generated from users.eff by the Effektive compiler. Do not edit.\nexport {};\n",
    [`${ROOT}/users.ts.map`]: "{}",
  });
  const program = Program(ROOT);
  const rev = program.update({
    set: {
      "effektive.json": HOST_CONFIG,
      "users.effi": USERS_EFFI,
      "main.eff": MAIN_WITH_EFFI,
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

// ------------------------------------------------------------------ H3

function linkedFs(
  files: Readonly<Record<string, string>>,
  links: Readonly<Record<string, string>>,
): HostFs {
  const resolve = (path: string): string => {
    let current = path;
    for (let hop = 0; hop < 64; hop++) {
      const parts = current.split("/");
      let changed = false;
      for (let i = 1; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join("/");
        const target = links[prefix];
        if (target !== undefined) {
          current = [target, ...parts.slice(i)].join("/");
          changed = true;
          break;
        }
      }
      if (!changed) return current;
    }
    throw new Error(`too many links: ${path}`);
  };
  return {
    readText(path: string): Result<string, ReadError> {
      const text = files[resolve(path)];
      return text === undefined
        ? { ok: false, error: { tag: "not-found", path } }
        : { ok: true, value: text };
    },
    writeText: () => ({ ok: false, error: { message: "read only" } }),
    remove: () => ({ ok: false, error: { message: "read only" } }),
    entryKind: (path) => ({
      ok: true,
      value: links[path] !== undefined
        ? "symlink"
        : files[path] !== undefined ||
            Object.keys(files).some((key) => key.startsWith(`${path}/`))
        ? "other"
        : "missing",
    }),
    kind: (path) => {
      const real = resolve(path);
      if (files[real] !== undefined) return "file";
      return Object.keys(files).some((key) => key.startsWith(`${real}/`))
        ? "directory"
        : "missing";
    },
    list(path: string): Result<readonly DirectoryEntry[], FileFailure> {
      const real = resolve(path);
      const found = new Map<string, boolean>();
      for (const key of Object.keys(files)) {
        if (!key.startsWith(`${real}/`)) continue;
        const rest = key.slice(real.length + 1);
        const slash = rest.indexOf("/");
        if (slash < 0) found.set(rest, false);
        else found.set(rest.slice(0, slash), true);
      }
      for (const link of Object.keys(links)) {
        const slash = link.lastIndexOf("/");
        if (resolve(link.slice(0, slash)) === real) {
          const target = resolve(link);
          const isDirectory = Object.keys(files).some((key) =>
            key.startsWith(`${target}/`)
          );
          found.set(link.slice(slash + 1), isDirectory);
        }
      }
      return {
        ok: true,
        value: [...found].map(([name, isDirectory]) => ({ name, isDirectory })),
      };
    },
    absolute: resolve,
  };
}

Deno.test("H3: readWorkspace visits real directories before alphabetically earlier symlink directories", () => {
  const fs = linkedFs(
    {
      "/p/effektive.json": "{}",
      "/p/realdir/b.eff": "b",
    },
    {
      "/p/a_link": "/p/realdir",
    },
  );
  const read = readWorkspace(fs, "/p");
  assert(read.ok);
  assertEquals([...read.value.keys()], ["effektive.json", "realdir/b.eff"]);
});

Deno.test("H3: readWorkspace prevents cross-directory symlinks from shadowing later real directories", () => {
  const fs = linkedFs(
    {
      "/p/effektive.json": "{}",
      "/p/a/first.eff": "first",
      "/p/z/real/target.eff": "target",
    },
    {
      "/p/a/link": "/p/z/real",
    },
  );
  const read = readWorkspace(fs, "/p");
  assert(read.ok);
  assertEquals([...read.value.keys()], [
    "a/first.eff",
    "effektive.json",
    "z/real/target.eff",
  ]);
});

Deno.test("H3: readWorkspace still visits a symlink pointing to an unvisited hidden directory inside root", () => {
  const fs = linkedFs(
    {
      "/p/effektive.json": "{}",
      "/p/.hidden/mod.eff": "mod",
    },
    {
      "/p/source": "/p/.hidden",
    },
  );
  const read = readWorkspace(fs, "/p");
  assert(read.ok);
  assertEquals([...read.value.keys()], ["effektive.json", "source/mod.eff"]);
});

Deno.test("H3: readWorkspace fails closed when entryKind fails on a directory", () => {
  const base = memoryIo({
    "/p/effektive.json": "{}",
    "/p/sub/a.eff": "a",
  }).io.fs;
  const read = readWorkspace(
    {
      ...base,
      entryKind: (path) =>
        path === "/p/sub"
          ? { ok: false, error: { message: "denied" } }
          : base.entryKind(path),
    },
    "/p",
  );
  assertEquals(read, { ok: false, error: "sub: denied" });
});

// ------------------------------------------------------------------ H4

Deno.test("H4: debounceBatches closes its underlying iterator on early break", async () => {
  let returnCalled = false;
  let step = 0;
  let releaseSecond: (() => void) | undefined;
  const source: AsyncIterable<readonly string[]> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          step += 1;
          if (step === 1) {
            return Promise.resolve({ value: ["a.eff"], done: false });
          }
          return new Promise((resolve) => {
            releaseSecond = () => resolve({ value: undefined, done: true });
          });
        },
        return() {
          returnCalled = true;
          releaseSecond?.();
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
  const batches: (readonly string[])[] = [];
  for await (const batch of debounceBatches(source, 5)) {
    batches.push(batch);
    break;
  }
  assertEquals(batches, [["a.eff"]]);
  assertEquals(returnCalled, true);
});

Deno.test("H4: debounceBatches clears timers and calls return when the source rejects", async () => {
  let returnCalled = false;
  let step = 0;
  const source: AsyncIterable<readonly string[]> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          step += 1;
          if (step === 1) {
            return Promise.resolve({ value: ["a.eff"], done: false });
          }
          return Promise.reject(new Error("watcher failed"));
        },
        return() {
          returnCalled = true;
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
  await assertRejects(
    async () => {
      for await (const _batch of debounceBatches(source, 50)) {
        // Wait for rejection during quiet window.
      }
    },
    Error,
    "watcher failed",
  );
  assertEquals(returnCalled, true);
});

Deno.test("H4: watch deduplicates consecutive identical read errors and resets on change or recovery", async () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/a.eff`]: "type I = int\nexport const a: I = 1\n",
  });
  let failureMessage: string | undefined;
  m.script = [
    () => {
      failureMessage = "disk glitch";
    },
    () => {
      // Same error on next poll tick: must be suppressed.
    },
    () => {
      failureMessage = "i/o timeout";
    },
    () => {
      // Same new error: must be suppressed.
    },
    () => {
      // Recovers with unchanged contents: clears lastReadError.
      failureMessage = undefined;
    },
    () => {
      // Same error after recovery: must be printed again.
      failureMessage = "i/o timeout";
    },
  ];
  const io = {
    ...m.io,
    fs: {
      ...m.io.fs,
      readText: (path: string) =>
        path === `${ROOT}/a.eff` && failureMessage !== undefined
          ? {
            ok: false as const,
            error: {
              tag: "unreadable" as const,
              path,
              message: failureMessage,
            },
          }
          : m.io.fs.readText(path),
    },
  };
  assertEquals(await main(["watch", ROOT], io), 0);
  const errorLines = m.err.filter((line) => line.startsWith("error: "));
  assertEquals(errorLines, [
    "error: a.eff cannot be read: disk glitch\n",
    "error: a.eff cannot be read: i/o timeout\n",
    "error: a.eff cannot be read: i/o timeout\n",
  ]);
  const loggedErrors = m.logs[0].events
    .filter((event) => event.kind === "cli.error")
    .map((event) => (event.data as { message: string }).message);
  assertEquals(loggedErrors, [
    "a.eff cannot be read: disk glitch",
    "a.eff cannot be read: i/o timeout",
    "a.eff cannot be read: i/o timeout",
  ]);
});

// ------------------------------------------------------------------ H5

Deno.test("H5: build --tsc succeeds without invoking deno check on an empty project", async () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
  });
  const code = await main(["build", ROOT, "--tsc"], m.io);
  assertEquals(code, 0);
  assertEquals(m.checks.length, 0);
  assertEquals(m.out.join(""), "");
  assertEquals(m.err.join(""), "0 modules, 0 diagnostics\n");
});

Deno.test("H5: build --tsc succeeds without invoking deno check when all modules are owned by nested projects", async () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/inner/effektive.json`]: "{}",
    [`${ROOT}/inner/m.eff`]: "type I = int\nexport const m: I = 1\n",
  });
  const code = await main(["build", ROOT, "--tsc"], m.io);
  assertEquals(code, 0);
  assertEquals(m.checks.length, 0);
});

// ------------------------------------------------------------------ H6

Deno.test("H6: parseDenoCheck strips the leading slash on Windows drive file URLs", () => {
  const stderr = [
    "TS2322 [ERROR]: Type 'a' is not assignable to type 'b'.",
    "const x: b = a;",
    "      ~",
    "    at file:///C:/proj/main.ts:4:9",
    "",
    "TS2304 [ERROR]: Cannot find name 'y'.",
    "    at file:///D:/other/a%20b.ts:2:3",
    "",
    "error: Type checking failed.",
  ].join("\n");

  const forward = parseDenoCheck(stderr, "C:/proj");
  assertEquals(forward.other, []);
  assertEquals(
    forward.diagnostics.map((d) => [d.file, d.line, d.column, d.code]),
    [
      ["main.ts", 4, 9, 2322],
      ["D:/other/a b.ts", 2, 3, 2304],
    ],
  );

  const backslash = parseDenoCheck(stderr, "C:\\proj");
  assertEquals(backslash.other, []);
  assertEquals(backslash.diagnostics[0].file, "main.ts");

  const lower = parseDenoCheck(
    "TS2322 [ERROR]: Bad.\n    at file:///c:/proj/sub/a%20b.ts:1:2\n",
    "c:\\proj\\",
  );
  assertEquals(lower.diagnostics[0].file, "sub/a b.ts");

  const posixLiteralBackslash = parseDenoCheck(
    "TS2322 [ERROR]: Bad.\n    at file:///project%5Cliteral/main.ts:1:1\n",
    "/project\\literal",
  );
  assertEquals(posixLiteralBackslash.diagnostics[0].file, "main.ts");
});

Deno.test("H6: parseDenoCheck accepts U+2028 and U+2029 inside TypeScript diagnostic messages", () => {
  const message =
    "Type '\"\\u2028\"' (\u2028) is not assignable to type '\"\\u2029\"' (\u2029).";
  const stderr = [
    `TS2322 [ERROR]: ${message}`,
    "    at file:///work/project/main.ts:3:7",
    "",
    "error: Type checking failed.",
  ].join("\n");
  const parsed = parseDenoCheck(stderr, "/work/project");
  assertEquals(parsed.other, []);
  assertEquals(parsed.diagnostics.length, 1);
  assertEquals(parsed.diagnostics[0].message, message);
  assertEquals(parsed.diagnostics[0].file, "main.ts");
});

// ------------------------------------------------------------------ Log GC throttle

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 26, 12, 0, 0);

function trackedLogFs(now: () => number): LogFs & {
  files: Map<string, { text: string; mtimeMs: number }>;
  sessionReads: number;
  blobLists: number;
} {
  const files = new Map<string, { text: string; mtimeMs: number }>();
  const state = {
    files,
    sessionReads: 0,
    blobLists: 0,
    mkdir: () => ({ ok: true as const, value: undefined }),
    readText(path: string) {
      if (path.endsWith(".jsonl")) state.sessionReads += 1;
      const file = files.get(path);
      return file === undefined
        ? { ok: false as const, error: { message: "not found" } }
        : { ok: true as const, value: file.text };
    },
    writeText(path: string, text: string) {
      files.set(path, { text, mtimeMs: now() });
      return { ok: true as const, value: undefined };
    },
    appendText(path: string, text: string) {
      const old = files.get(path);
      files.set(path, { text: (old?.text ?? "") + text, mtimeMs: now() });
      return { ok: true as const, value: undefined };
    },
    exists: (path: string) => files.has(path),
    list(path: string) {
      if (path.endsWith("/blobs")) state.blobLists += 1;
      const entries: LogEntry[] = [];
      for (const [name, file] of files) {
        const rest = name.startsWith(`${path}/`)
          ? name.slice(path.length + 1)
          : "";
        if (rest !== "" && !rest.includes("/")) {
          entries.push({ name: rest, mtimeMs: file.mtimeMs });
        }
      }
      return { ok: true as const, value: entries };
    },
    touch(path: string) {
      const file = files.get(path);
      if (file) file.mtimeMs = now();
      return { ok: true as const, value: undefined };
    },
    remove(path: string) {
      files.delete(path);
      return { ok: true as const, value: undefined };
    },
  };
  return state;
}

Deno.test("Log GC: prepareLogFolder throttles repeated startup scans while old blobs remain and clears the stamp once clean", () => {
  let clock = NOW;
  const fs = trackedLogFs(() => clock);
  const retainedSession = "/p/.effektive/logs/cli-recent.jsonl";
  const retainedBlob = "/p/.effektive/logs/blobs/keephash.txt";
  const orphanBlob = "/p/.effektive/logs/blobs/orphanhash.txt";
  const stamp = "/p/.effektive/logs/.gc";

  fs.files.set(retainedSession, {
    text: JSON.stringify({ data: { hash: "keephash" } }) + "\n",
    mtimeMs: NOW,
  });
  fs.files.set(retainedBlob, { text: "keep", mtimeMs: NOW - 8 * DAY });
  fs.files.set(orphanBlob, { text: "orphan", mtimeMs: NOW - 8 * DAY });

  // First startup sweeps: removes orphan, keeps referenced blob, writes stamp.
  assert(prepareLogFolder(fs, "/p", new Date(clock)).ok);
  assertEquals(fs.files.has(orphanBlob), false);
  assertEquals(fs.files.has(retainedBlob), true);
  assertEquals(fs.files.has(stamp), true);
  assertEquals(fs.sessionReads, 1);
  assertEquals(fs.blobLists, 1);

  // Within 1 hour: throttled (no blob list, no session read).
  clock += 10 * MINUTE;
  assert(prepareLogFolder(fs, "/p", new Date(clock)).ok);
  assertEquals(fs.sessionReads, 1);
  assertEquals(fs.blobLists, 1);

  // After 1 hour: sweeps again.
  clock += 51 * MINUTE;
  assert(prepareLogFolder(fs, "/p", new Date(clock)).ok);
  assertEquals(fs.sessionReads, 2);
  assertEquals(fs.blobLists, 2);

  // After the session expires: sweeps, removes retained blob and removes stamp.
  clock += 8 * DAY;
  assert(prepareLogFolder(fs, "/p", new Date(clock)).ok);
  assertEquals(fs.files.has(retainedSession), false);
  assertEquals(fs.files.has(retainedBlob), false);
  assertEquals(fs.files.has(stamp), false);
});

Deno.test("Log GC: prepareLogFolder throttles after damaged sessions, falls back to stamp mtime, and handles clock skew", () => {
  let clock = NOW;
  const fs = trackedLogFs(() => clock);
  const brokenSession = "/p/.effektive/logs/cli-broken.jsonl";
  const oldBlob = "/p/.effektive/logs/blobs/oldhash.txt";
  const stamp = "/p/.effektive/logs/.gc";

  fs.files.set(brokenSession, { text: "{broken\n", mtimeMs: NOW });
  fs.files.set(oldBlob, { text: "old", mtimeMs: NOW - 8 * DAY });

  assert(prepareLogFolder(fs, "/p", new Date(clock)).ok);
  assertEquals(fs.sessionReads, 1);
  assertEquals(fs.files.has(oldBlob), true);
  assertEquals(fs.files.has(stamp), true);

  // Corrupt stamp text falls back to stamp mtimeMs and still throttles.
  fs.files.set(stamp, { text: "not-a-number", mtimeMs: clock });
  clock += 5 * MINUTE;
  assert(prepareLogFolder(fs, "/p", new Date(clock)).ok);
  assertEquals(fs.sessionReads, 1);

  // Clock moving backwards before the stamp does not freeze GC.
  clock -= 10 * MINUTE;
  assert(prepareLogFolder(fs, "/p", new Date(clock)).ok);
  assertEquals(fs.sessionReads, 2);
});

// ---- PRU5: isTargetPath, watch --tsc logging, check --fix sync, writeAll,
//      Windows watch path normalization, deduplicated removeStaleOutputs

Deno.test("PRU5: isTargetPath excludes effektive.json and matches deno.lock", () => {
  assertEquals(isTargetPath("effektive.json"), false);
  assertEquals(isTargetPath("deno.lock"), true);
  assertEquals(isTargetPath("sub/deno.lock"), true);
  assertEquals(isTargetPath("deno.json"), true);
  assertEquals(isTargetPath("deno.jsonc"), true);
  assertEquals(isTargetPath("tsconfig.json"), true);
  assertEquals(isTargetPath("host.ts"), true);
  assertEquals(isTargetPath(".hidden/deno.lock"), false);
  assertEquals(isTargetPath("node_modules/deno.lock"), false);
  assertEquals(isTargetPath("README.md"), false);
});

Deno.test("PRU5: watch --tsc logs effektive.json once (not duplicated as a target input)", async () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/m.eff`]: "export type Int = int\n",
    [`${ROOT}/host.ts`]: "export const n = 1;\n",
  });
  m.script = [];
  assertEquals(await main(["watch", ROOT, "--tsc"], m.io), 0);
  const configInputs = m.logs[0].events.filter(
    (e) =>
      e.kind === "cli.input" &&
      (e.data as { path?: string }).path === "effektive.json",
  );
  assertEquals(configInputs.length, 1);
  assertEquals((configInputs[0].data as { target?: true }).target, undefined);
});

Deno.test("PRU5: check --fix skips redundant second sync when no files are edited", async () => {
  const m = memoryIo({
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/m.eff`]: "export type Int = int\n",
  });
  let reads = 0;
  const countingIo = {
    ...m.io,
    fs: {
      ...m.io.fs,
      readText: (path: string) => {
        reads += 1;
        return m.io.fs.readText(path);
      },
    },
  };
  assertEquals(await main(["check", ROOT, "--fix"], countingIo), 0);
  // One read for effektive.json + one read for m.eff (no second workspace read).
  assertEquals(reads, 2);
});

Deno.test("PRU5: writeAll loops until every byte of a short write is flushed", () => {
  const chunks: Uint8Array[] = [];
  const data = new TextEncoder().encode("hello world!");
  writeAll(
    {
      writeSync(bytes: Uint8Array): number {
        const take = Math.min(3, bytes.length);
        chunks.push(bytes.slice(0, take));
        return take;
      },
    },
    data,
  );
  const combined = new TextDecoder().decode(
    new Uint8Array(chunks.flatMap((c) => [...c])),
  );
  assertEquals(combined, "hello world!");
  assertEquals(chunks.length, 4);
});

Deno.test("PRU5: relativeWatchPaths normalizes Windows backslashes and filters sibling roots", () => {
  assertEquals(
    relativeWatchPaths("C:\\repo\\proj", [
      "C:\\repo\\proj\\effektive.json",
      "C:\\repo\\proj\\sub\\main.eff",
      "C:\\repo\\proj\\deno.lock",
      "C:\\repo\\proj-other\\main.eff",
      "C:\\repo\\proj\\notes.txt",
    ]),
    ["effektive.json", "sub/main.eff", "deno.lock"],
  );
  assertEquals(
    relativeWatchPaths("C:\\", ["C:\\main.eff", "D:\\main.eff"]),
    ["main.eff"],
  );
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
