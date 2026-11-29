// Property tests of workspace reading and generated-output writing, on the
// link-aware memory file system of `tests/support/file_trees.ts`. Three laws,
// each tested on seeds and not proved. The byte law (L2) is in
// `tests/workspace_property_slow_test.ts`, because it reads real files.
//
// Each world has a project root `p`, a sibling `pp`, and a directory `out`
// outside the root. The project holds a generated tree with its own links,
// extra links named `a0` (sorts before the real directories) and `x0`, links
// to the parent of the root, to the root, and to outside directories, and in
// half of the worlds a hidden directory and a `node_modules` directory that
// links `lh` and `ln` point to.
//
// L1: `readWorkspace` returns, for each shuffle of every directory listing,
//     the same map in the same order. The map holds each accepted real file
//     once, under its real path, and the files of a hidden directory only
//     under the name of a link to it. A link to a visited directory, to the
//     root, or outside the root adds nothing, and a link cycle ends.
// L3: a second `checkProject` run, with a shuffled order of the entry paths and
//     of the file map, builds a new type table and gives the same diagnostics,
//     the same interface hashes, the same module order, and the same blocked
//     set as the first run. A broken `effektive.json` gives the same error.
// L4: `writeGenerated` writes no file whose path has an empty, `.`, or `..`
//     segment or a backslash, or whose existing components resolve outside the
//     root, and no file outside the root changes. When a transient failure
//     hits one call of an inspection sequence (`absolute`, `entryKind`, `list`,
//     or `readText`), `readWorkspace` returns an error or the full map (each
//     position gives an error on main), and a save round that removes stale
//     outputs after it keeps each generated output.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  buildSpanTable,
  type EmittedModule,
  type SourceMapV3,
} from "../src/core/mod.ts";
import {
  type CheckedProject,
  checkProject,
  memoryHost,
  type Result,
} from "../src/core/frontend.ts";
import type { ConfigError } from "../src/core/frontend.ts";
import type { HostFs } from "../src/host/io.ts";
import type { GeneratedSource } from "../src/host/generation.ts";
import { removeStaleOutputs, writeGenerated } from "../src/host/outputs.ts";
import { readWorkspace } from "../src/host/workspace.ts";
import { allFiles, generateProject } from "./support/generate.ts";
import {
  type FileTree,
  linkedMemoryFs,
  randomFileTree,
} from "./support/file_trees.ts";
import {
  type Random,
  randomBetween,
  randomChance,
  randomPick,
  shuffle,
} from "./support/random_values.ts";

const ROOT = "p";
const MEM = "/mem";

function tally(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function tallyOf(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].sort(([a], [b]) => a < b ? -1 : 1));
}

interface World {
  readonly tree: FileTree;
  /** The files that `readWorkspace` must return, by root-relative path. */
  readonly expected: ReadonlyMap<string, string>;
  /** The names of the extra links `a0` and `x0`, with the target of each. */
  readonly extraLinks: ReadonlyMap<string, string>;
}

/** The tree, moved under the root `p`, with the extra links and directories. */
function randomWorld(random: Random): World {
  const base = randomFileTree(random);
  const files = new Map<string, string>();
  base.files.forEach((text, path) => files.set(`${ROOT}/${path}`, text));
  const directories = new Set<string>([ROOT, "out", "out/sub", "pp"]);
  base.directories.forEach((d) => directories.add(`${ROOT}/${d}`));
  const links = new Map<string, string>();
  base.links.forEach((target, path) =>
    links.set(`${ROOT}/${path}`, `${ROOT}/${target}`)
  );
  files.set("out/o.eff", "outside");
  files.set("out/sub/o2.eff", "outside 2");
  files.set("pp/s.eff", "sibling");

  const expected = new Map<string, string>();
  base.files.forEach((text, path) => {
    if (path.endsWith(".eff")) expected.set(path, text);
  });

  if (randomChance(random, 0.5)) {
    directories.add(`${ROOT}/.h`);
    directories.add(`${ROOT}/node_modules`);
    files.set(`${ROOT}/.h/z.eff`, "hidden");
    files.set(`${ROOT}/node_modules/n.eff`, "module");
    links.set(`${ROOT}/lh`, `${ROOT}/.h`);
    links.set(`${ROOT}/ln`, `${ROOT}/node_modules`);
    expected.set("lh/z.eff", "hidden");
    expected.set("ln/n.eff", "module");
  }
  const targets = [
    ...[...directories].filter((d) =>
      d.startsWith(`${ROOT}/`) && !d.startsWith(`${ROOT}/.h`) &&
      !d.startsWith(`${ROOT}/node_modules`)
    ),
    "out",
    "out/sub",
    "pp",
    ROOT,
    "",
  ];
  const extraLinks = new Map<string, string>();
  for (const name of ["a0", "x0"]) {
    if (!randomChance(random, 0.7)) continue;
    const target = randomPick(random, targets);
    links.set(`${ROOT}/${name}`, target);
    extraLinks.set(name, target);
  }
  if (randomChance(random, 0.5)) links.set(`${ROOT}/dl`, "out/missing");
  return { tree: { files, directories, links }, expected, extraLinks };
}

function worldFs(world: World): HostFs {
  return linkedMemoryFs(world.tree);
}

/** A file system that throws when a walk lists more than 200 directories. */
function limited(fs: HostFs, label: string): HostFs {
  let lists = 0;
  return {
    ...fs,
    list: (path) => {
      if (++lists > 200) throw new Error(`${label}: the walk does not end`);
      return fs.list(path);
    },
  };
}

function shuffledFs(fs: HostFs, random: Random): HostFs {
  return {
    ...fs,
    list: (path) => {
      const listed = fs.list(path);
      return listed.ok
        ? { ok: true, value: shuffle(random, listed.value) }
        : listed;
    },
  };
}

function entriesOf(
  result: Result<ReadonlyMap<string, string>, string>,
): [string, string][] | string {
  return result.ok ? [...result.value] : result.error;
}

const SEEDS = [31, 32, 33, 34, 35, 36, 37, 38] as const;

// ---- L1: the workspace map ------------------------------------------------

Deno.test("BP2-38.L1: readWorkspace returns each accepted real file once for every listing order", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 24; step++) {
      const world = randomWorld(random);
      const fs = worldFs(world);
      const label = `seed ${seed} step ${step}: links ${
        JSON.stringify([...world.tree.links])
      }`;
      const clean = entriesOf(readWorkspace(limited(fs, label), ROOT));
      assert(typeof clean !== "string", `${label}: ${clean}`);
      assertEquals(
        [...clean].sort(([a], [b]) => a < b ? -1 : 1),
        [...world.expected].sort(([a], [b]) => a < b ? -1 : 1),
        label,
      );
      for (let round = 0; round < 3; round++) {
        assertEquals(
          entriesOf(
            readWorkspace(limited(shuffledFs(fs, random), label), ROOT),
          ),
          clean,
          `${label} shuffle ${round}`,
        );
      }
      const earlyTarget = world.extraLinks.get("a0");
      tally(
        counts,
        earlyTarget === undefined
          ? "no early link"
          : earlyTarget.startsWith(`${ROOT}/`)
          ? "early link to a real directory"
          : "early link to the root, the parent, or outside",
      );
      tally(counts, world.expected.has("lh/z.eff") ? "hidden" : "plain");
    }
  }
  assertEquals(tallyOf(counts), {
    "early link to a real directory": 42,
    "early link to the root, the parent, or outside": 83,
    "no early link": 67,
    hidden: 91,
    plain: 101,
  });
});

// ---- L3: the check result -------------------------------------------------

/** What a check result shows: errors, hashes, and orders, as plain data. */
function observed(
  result: Result<CheckedProject, ConfigError>,
): unknown {
  if (!result.ok) return { error: result.error };
  const project = result.value;
  return {
    diagnostics: project.diagnostics,
    order: [...project.modules.keys()],
    hashes: [...project.modules].map(([name, m]) => [name, m.hash]),
    own: [...project.modules].map(([name, m]) => [name, m.diagnostics]),
    blocked: [...project.blocked],
  };
}

/** Literal edits of a generated project: the text to append to `app.eff`, or a replacement of a file. */
const BREAKS: readonly (readonly [string, string, string])[] = [
  ["none", "app.eff", ""],
  ["mismatch", "app.eff", "\nexport const broken: Text = 1\n"],
  ["duplicate", "app.eff", "\nexport const dup = 1\nexport const dup = 2\n"],
  [
    "missing import",
    "app.eff",
    '\nimport { zz } from "./missing.eff"\nexport const z = zz\n',
  ],
  ["syntax", "m00.eff", "\nexport const = \n"],
  ["config", "effektive.json", "{"],
];

Deno.test("BP2-38.L3: checkProject gives equal results for each entry order and a second run", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const original = allFiles(generateProject({ declarations: 30, seed }));
    for (let step = 0; step < 3; step++) {
      const files = new Map(original);
      const [name, path, edit] = randomPick(random, BREAKS);
      const text = files.get(path);
      assert(text !== undefined, path);
      files.set(path, path === "effektive.json" ? edit : text + edit);
      const entries = [...files.keys()].filter((p) =>
        p.endsWith(".eff") || p.endsWith(".effi")
      );
      const label = `seed ${seed} step ${step}: ${name}`;
      const firstResult = checkProject(memoryHost(files), "", entries);
      const first = observed(firstResult);
      const shuffled = new Map(shuffle(random, [...files]));
      assertEquals(
        observed(
          checkProject(memoryHost(shuffled), "", shuffle(random, entries)),
        ),
        first,
        label,
      );
      tally(
        counts,
        `${name}: ${
          !firstResult.ok
            ? "error"
            : firstResult.value.diagnostics.length > 0
            ? "diagnostics"
            : "clean"
        }`,
      );
    }
  }
  assertEquals(tallyOf(counts), {
    "config: error": 5,
    "duplicate: diagnostics": 2,
    "mismatch: diagnostics": 6,
    "missing import: diagnostics": 6,
    "none: clean": 2,
    "syntax: diagnostics": 3,
  });
});

// ---- L4: containment of writes and incomplete snapshots -------------------

function generated(path: string): GeneratedSource {
  const source = path.replace(/\.ts$/, ".eff");
  const emitted: EmittedModule = {
    module: source.replace(/\.eff$/, ""),
    path,
    text:
      `// Generated from ${source} by the Effektive compiler. Do not edit.\nexport {};\n`,
    spans: [],
    hostAssertions: [],
  };
  const map: SourceMapV3 = {
    version: 3,
    file: path,
    sources: [source],
    names: [],
    mappings: "",
  };
  return {
    generated: () => ({
      kind: "ready",
      emitted,
      table: buildSpanTable(emitted, undefined),
      map,
    }),
  };
}

/** The part names of a generated output path. A segment `l0` or `a0` is a link. */
const NAME_PARTS: readonly string[] = [
  "d0",
  "d1",
  "d2",
  "l0",
  "l1",
  "a0",
  "x0",
  "lh",
  "ln",
  "out",
  "sub",
  "pp",
  "..",
  "..",
  ".",
  "",
  "new",
];

const LINK_PARTS: readonly string[] = [
  "l0",
  "l1",
  "a0",
  "x0",
  "lh",
  "ln",
  "dl",
];

function randomOutputPath(random: Random): string {
  const depth = randomBetween(random, 0, 4);
  const parts = Array.from(
    { length: depth },
    (_, index) =>
      index === 0 && randomChance(random, 0.6)
        ? randomPick(random, LINK_PARTS)
        : randomPick(random, NAME_PARTS),
  );
  const lead = randomChance(random, 0.1) ? randomPick(random, ["/", "\\"]) : "";
  const separator = randomChance(random, 0.05) ? "\\" : "/";
  return `${lead}${[...parts, "m.ts"].join(separator)}`;
}

/** The files outside `p`, with their texts. The walk does not follow links. */
function outsideSnapshot(fs: HostFs): [string, string][] {
  const found: [string, string][] = [];
  const walk = (directory: string): void => {
    const listed = fs.list(directory);
    assert(listed.ok, directory);
    for (const entry of listed.value) {
      const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
      if (path === ROOT) continue;
      const kind = fs.entryKind(path);
      if (kind.ok && kind.value === "symlink") {
        found.push([path, "link"]);
      } else if (entry.isDirectory) {
        found.push([path, "directory"]);
        walk(path);
      } else {
        const read = fs.readText(path);
        found.push([path, read.ok ? read.value : "unreadable"]);
      }
    }
  };
  walk("");
  return found.sort(([a], [b]) => a < b ? -1 : 1);
}

/** True when the components of `path` that exist resolve outside `p`. */
function leavesRoot(fs: HostFs, path: string): boolean {
  const parts = path.split("/");
  if (
    path.includes("\\") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) return true;
  if (parts[0] !== ROOT) return true;
  for (let i = 1; i <= parts.length; i++) {
    const prefix = parts.slice(0, i).join("/");
    const kind = fs.entryKind(prefix);
    if (!kind.ok) return true;
    if (kind.value === "missing") return false;
    try {
      const resolved = fs.absolute(prefix);
      if (
        resolved !== `${MEM}/${ROOT}` && !resolved.startsWith(`${MEM}/${ROOT}/`)
      ) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

Deno.test("BP2-38.L4: writeGenerated never writes outside the root", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 120; step++) {
      const world = randomWorld(random);
      const inner = worldFs(world);
      const writes: string[] = [];
      const escapes: string[] = [];
      const fs: HostFs = {
        ...inner,
        writeText: (path, text) => {
          writes.push(path);
          if (leavesRoot(inner, path)) escapes.push(path);
          return inner.writeText(path, text);
        },
      };
      const output = randomOutputPath(random);
      const before = outsideSnapshot(inner);
      const result = writeGenerated(
        fs,
        ROOT,
        generated(output),
        ["m"],
      );
      const label = `seed ${seed} step ${step}: ${JSON.stringify(output)}`;
      assertEquals(escapes, [], label);
      assertEquals(outsideSnapshot(inner), before, label);
      const bad = output.includes("\\") ||
        output.split("/").some((p) => p === "" || p === "." || p === "..");
      if (bad) {
        assertEquals(writes, [], label);
        assertEquals(result.notes, [
          `error: cannot write ${output}: path is not relative to the project root`,
        ], label);
      }
      tally(
        counts,
        bad
          ? "refused: bad segment"
          : result.written.length > 0
          ? "written"
          : result.notes[0].replace(
            /^error: cannot write [^:]*: /,
            "refused: ",
          ),
      );
    }
  }
  assertEquals(tallyOf(counts), {
    "refused: bad segment": 398,
    "refused: not a directory": 2,
    "refused: path resolves outside the project root": 31,
    "refused: symbolic link target cannot be resolved": 16,
    written: 513,
  });
});

type Failing = "absolute" | "entryKind" | "list" | "readText";

const FAILING: readonly Failing[] = [
  "absolute",
  "entryKind",
  "list",
  "readText",
];

/** A file system that fails the `index`-th call of one method, and counts the calls. */
function failingFs(
  fs: HostFs,
  method: Failing,
  index: number,
  calls: { count: number },
): HostFs {
  const tick = (name: Failing): boolean => {
    if (name !== method) return false;
    calls.count++;
    return calls.count === index;
  };
  return {
    ...fs,
    absolute: (path) => {
      if (tick("absolute")) throw new Error("transient failure");
      return fs.absolute(path);
    },
    entryKind: (path) =>
      tick("entryKind")
        ? { ok: false, error: { message: "transient failure" } }
        : fs.entryKind(path),
    list: (path) =>
      tick("list")
        ? { ok: false, error: { message: "transient failure" } }
        : fs.list(path),
    readText: (path) =>
      tick("readText")
        ? {
          ok: false,
          error: { tag: "unreadable", path, message: "transient failure" },
        }
        : fs.readText(path),
  };
}

const SOURCE_SUFFIX = /\.eff$/;

Deno.test("BP2-38.L4: a transient inspection failure gives an error or the full map and keeps each generated output", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 4; step++) {
      const world = randomWorld(random);
      const modules = [...world.expected.keys()].filter((p) =>
        SOURCE_SUFFIX.test(p) && !p.startsWith("lh/") && !p.startsWith("ln/")
      );
      const outputs = new Map<string, string>();
      for (const source of modules) {
        const stem = source.replace(SOURCE_SUFFIX, "");
        outputs.set(
          `${ROOT}/${stem}.ts`,
          `// Generated from ${source} by the Effektive compiler. Do not edit.\nexport {};\n`,
        );
        outputs.set(`${ROOT}/${stem}.ts.map`, "{}");
      }
      const tree: FileTree = {
        ...world.tree,
        files: new Map([...world.tree.files, ...outputs]),
      };
      const fs = linkedMemoryFs(tree);
      const clean = entriesOf(readWorkspace(fs, ROOT));
      assert(typeof clean !== "string", `seed ${seed} step ${step}: ${clean}`);
      for (const method of FAILING) {
        const total = { count: 0 };
        readWorkspace(failingFs(fs, method, -1, total), ROOT);
        for (let index = 1; index <= total.count; index++) {
          const label = `seed ${seed} step ${step}: ${method} call ${index}`;
          const read = readWorkspace(
            failingFs(fs, method, index, { count: 0 }),
            ROOT,
          );
          const shown = entriesOf(read);
          if (typeof shown !== "string") assertEquals(shown, clean, label);
          // The save round: remove the outputs of each module that the read lost.
          if (read.ok) {
            for (const source of modules) {
              if (!read.value.has(source)) {
                removeStaleOutputs(fs, ROOT, source.replace(SOURCE_SUFFIX, ""));
              }
            }
          }
          for (const path of outputs.keys()) {
            assertEquals(fs.kind(path), "file", `${label}: ${path}`);
          }
          tally(counts, `${method} ${read.ok ? "full map" : "error"}`);
        }
      }
    }
  }
  assertEquals(tallyOf(counts), {
    "absolute error": 504,
    "entryKind error": 406,
    "list error": 214,
    "readText error": 66,
  });
});
