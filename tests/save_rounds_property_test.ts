// Property tests of the save rounds, the CLI session, and the host I/O.
//
// L1: after each step of a generated sequence of module adds, removals,
// renames, and switches between `.eff` and `.effi`, the files of a `watch` run
// on the memory file system equal the files of a one-shot `build` of the tree
// of that step, and the hand-written files stay.
// L2: `ownedByRoot` equals a direct search of the ancestors of a module for an
// `effektive.json` file, over trees with nested configs, directory links, and a
// file where a directory must be.
// L3: after each step of a generated revision sequence, `Session.sync` gives
// `unchanged` when no file changed, and otherwise the revision of a fresh
// program on the same files. A `watch --tsc` run that gets edits of local host
// files prints the diagnostics of a fresh `check`, and runs one `deno check`
// exactly after a change of a host input of a clean project.
// L4: `build --tsc` on a tree with zero owned modules exits 0 and runs no
// `deno check`, and `build` of a module with a generated count of diagnostics
// prints each diagnostic and exits 1.
// L5: the batches of `debounceBatches` hold each input path, each sorted and
// unique, and `writeAll` delivers each byte in order through short writes.
//
// Each count is literal. The sequences come from `makeRandom` with a literal
// seed table.

import { assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { describeConfigError, Program } from "../src/core/frontend.ts";
import { main } from "../src/cli/main.ts";
import { Session } from "../src/cli/session.ts";
import {
  debounceBatches,
  type Schedule,
  writeAll,
} from "../src/host/deno_io.ts";
import { memoryIo } from "../src/host/memory_io.ts";
import { ownedByRoot } from "../src/host/save_round.ts";
import { type FileTree, linkedMemoryFs } from "./support/file_trees.ts";
import { generateRevisions } from "./support/revisions.ts";
import {
  randomBelow,
  randomBetween,
  randomBytes,
  randomChance,
  randomPick,
} from "./support/random_values.ts";

type Counts = Map<string, number>;

function tally(counts: Counts, key: string, by = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + by);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

const ROOT = "/work/p";

/** Joins the root to each relative path. */
function under(files: ReadonlyMap<string, string>): Record<string, string> {
  return Object.fromEntries([...files].map(([path, text]) => [
    `${ROOT}/${path}`,
    text,
  ]));
}

/** The files of a memory io without the root, in path order. */
function relativeFiles(files: ReadonlyMap<string, string>): [string, string][] {
  return [...files]
    .map((
      [path, text],
    ): [string, string] => [path.slice(ROOT.length + 1), text])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// ------------------------------------------------------------------ L1

type Extension = "eff" | "effi";
type ModuleSet = ReadonlyMap<string, Extension>;

const POOL: readonly string[] = ["a", "b", "c", "sub/d", "sub/e"];

/**
 * The sources of a module set, the project file that names each `.effi` host,
 * and the module `use`, which imports each `.effi` module. A host interface
 * module is part of a build only when a module imports it.
 */
function sourcesOf(modules: ModuleSet): Map<string, string> {
  const files = new Map<string, string>();
  const host: Record<string, { interface: string; module: string }> = {};
  const uses: string[] = [];
  for (const [name, extension] of modules) {
    if (extension === "eff") {
      const index = POOL.indexOf(name);
      files.set(
        `${name}.eff`,
        `type I = int\nexport const v${index}: I = ${index}\n`,
      );
    } else {
      const key = name.replace("/", "_");
      files.set(`${name}.effi`, `export type T_${key} = string\n`);
      host[key] = { interface: `./${name}.effi`, module: `./${name}-host.ts` };
      uses.push(
        `import { T_${key} } from "host:${key}"\nexport const f_${key} = (x: T_${key}): T_${key} => x\n`,
      );
    }
  }
  files.set("use.eff", uses.join(""));
  files.set("effektive.json", JSON.stringify({ host }));
  return files;
}

/** Hand-written files: two beside no module, and one at the output path of module `c`. */
const HAND_FILES: readonly (readonly [string, string])[] = [
  ["hand.ts", "// mine\nexport const h = 1\n"],
  ["sub/hand.ts.map", "{}"],
  ["notes.txt", "notes\n"],
  ["c.ts", "// mine too\nexport const c = 1\n"],
];

interface ModuleStep {
  readonly label: string;
  readonly modules: ModuleSet;
}

/** One step: one to two edits of the module set. */
function nextStep(
  random: () => number,
  before: ModuleSet,
  counts: Counts,
): ModuleStep {
  const modules = new Map(before);
  const labels: string[] = [];
  const edits = randomBetween(random, 1, 2);
  for (let edit = 0; edit < edits; edit++) {
    const present = POOL.filter((name) => modules.has(name));
    const absent = POOL.filter((name) => !modules.has(name));
    const kind = randomPick(random, ["add", "remove", "rename", "switch"]);
    if (kind === "add" && absent.length > 0) {
      const name = randomPick(random, absent);
      const extension = randomPick<Extension>(random, ["eff", "effi"]);
      modules.set(name, extension);
      labels.push(`add ${name}.${extension}`);
      tally(counts, "add");
    } else if (kind === "remove" && present.length > 0) {
      const name = randomPick(random, present);
      modules.delete(name);
      labels.push(`remove ${name}`);
      tally(counts, "remove");
    } else if (kind === "rename" && present.length > 0 && absent.length > 0) {
      const from = randomPick(random, present);
      const to = randomPick(random, absent);
      modules.set(to, modules.get(from) ?? "eff");
      modules.delete(from);
      labels.push(`rename ${from} to ${to}`);
      tally(counts, "rename");
    } else if (kind === "switch" && present.length > 0) {
      const name = randomPick(random, present);
      const next = modules.get(name) === "eff" ? "effi" : "eff";
      modules.set(name, next);
      labels.push(`switch ${name} to ${next}`);
      tally(counts, "switch");
    }
  }
  return { label: labels.join(", "), modules };
}

/** The files of a one-shot `build` of a module set. */
async function oneShot(
  modules: ModuleSet,
): Promise<[string, string][]> {
  const files = sourcesOf(modules);
  for (const [path, text] of HAND_FILES) files.set(path, text);
  const m = memoryIo(under(files));
  await main(["build", ROOT], m.io);
  return relativeFiles(m.files);
}

const L1_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const L1_SEQUENCES = 2;
const L1_STEPS = 6;

const L1_COUNTS: readonly (readonly [string, number])[] = [
  ["add", 31],
  ["c under a hand file", 59],
  ["compared", 112],
  ["hand files kept", 448],
  ["remove", 30],
  ["rename", 32],
  ["step with an .effi output", 67],
  ["step with generated outputs", 98],
  ["switch", 34],
];

Deno.test("BP2-40.L1: the files of a watch run equal a one-shot build of each step", async () => {
  const counts: Counts = new Map();
  for (const seed of L1_SEEDS) {
    const random = makeRandom(seed);
    for (let sequence = 0; sequence < L1_SEQUENCES; sequence++) {
      let current: ModuleSet = new Map(
        POOL.filter(() => randomChance(random, 0.5)).map((
          name,
        ): [string, Extension] => [
          name,
          randomPick<Extension>(random, ["eff", "effi"]),
        ]),
      );
      const trees: ModuleStep[] = [{ label: "start", modules: current }];
      for (let step = 0; step < L1_STEPS; step++) {
        const next = nextStep(random, current, counts);
        trees.push(next);
        current = next.modules;
      }
      const start = sourcesOf(trees[0].modules);
      for (const [path, text] of HAND_FILES) start.set(path, text);
      const m = memoryIo(under(start));
      const snapshots: [string, string][][] = [];
      const apply = (modules: ModuleSet): void => {
        const wanted = sourcesOf(modules);
        for (const path of [...m.files.keys()]) {
          const relative = path.slice(ROOT.length + 1);
          if (
            /\.effi?$|effektive\.json$/.test(relative) && !wanted.has(relative)
          ) {
            m.files.delete(path);
          }
        }
        for (const [path, text] of wanted) m.files.set(`${ROOT}/${path}`, text);
      };
      m.script = [
        ...trees.slice(1).map((tree) => () => {
          snapshots.push(relativeFiles(m.files));
          apply(tree.modules);
        }),
        () => {
          snapshots.push(relativeFiles(m.files));
        },
      ];
      assertEquals(await main(["watch", ROOT], m.io), 0);
      for (let index = 0; index < trees.length; index++) {
        const where = `seed ${seed} sequence ${sequence} step ${index} (${
          trees[index].label
        })`;
        const expected = await oneShot(trees[index].modules);
        assertEquals(snapshots[index], expected, where);
        tally(counts, "compared");
        tally(counts, "hand files kept", HAND_FILES.length);
        const has = (pattern: RegExp): boolean =>
          snapshots[index].some(([path]) => pattern.test(path));
        if (
          has(/^(use|a|b|c|sub\/[de])\.ts$/) && trees[index].modules.size > 0
        ) {
          tally(counts, "step with generated outputs");
        }
        if (has(/\.effi\.ts$/)) tally(counts, "step with an .effi output");
        if (trees[index].modules.has("c")) tally(counts, "c under a hand file");
      }
    }
  }
  assertEquals(sorted(counts), L1_COUNTS);
});

// ------------------------------------------------------------------ L2

const CONFIG_DIRS: readonly string[] = [
  "d0",
  "d1",
  "d2",
  "d0/d1",
  "d0/d2",
  "d1/d2",
];
const BLOCKERS: readonly string[] = ["d2", "d1/d2", "d0/d2"];
const LINK_TARGETS: readonly string[] = ["d0", "d1", "d0/d1"];
const CONFIG = "effektive.json";

function ancestorsOf(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

/**
 * A tree with nested configs. A config path is a file, a directory, or
 * missing. One path may hold a plain file where a directory must be. The link
 * `l0` may point to a directory.
 */
function configTree(random: () => number): FileTree {
  const files = new Map<string, string>();
  const directories = new Set<string>();
  const addFile = (path: string): void => {
    files.set(path, "{}");
    ancestorsOf(path).forEach((a) => directories.add(a));
  };
  const blocker = randomChance(random, 0.3)
    ? randomPick(random, BLOCKERS)
    : undefined;
  if (blocker !== undefined) addFile(blocker);
  const blocked = (dir: string): boolean =>
    blocker !== undefined && (dir === blocker || dir.startsWith(`${blocker}/`));
  if (randomChance(random, 0.8)) addFile(CONFIG);
  for (const dir of CONFIG_DIRS) {
    if (blocked(dir)) continue;
    const roll = random();
    if (roll < 0.3) addFile(`${dir}/${CONFIG}`);
    else if (roll < 0.5) addFile(`${dir}/${CONFIG}/inner.txt`);
    else if (roll < 0.8) {
      directories.add(dir);
      ancestorsOf(`${dir}/x`).forEach((a) => directories.add(a));
    }
  }
  const links = new Map<string, string>();
  const target = randomPick(random, LINK_TARGETS);
  if (directories.has(target) && randomChance(random, 0.5)) {
    links.set("l0", target);
  }
  return { files, directories, links };
}

/** A module path of 0 to 3 directories, which may name the link or a missing directory. */
function moduleNameIn(random: () => number): string {
  const depth = randomBelow(random, 4);
  const names = ["d0", "d1", "d2", "l0"];
  const dirs = Array.from({ length: depth }, () => randomPick(random, names));
  return [...dirs, "m"].join("/");
}

/**
 * The direct ancestor search: a module is not owned when a directory above it
 * holds an `effektive.json` file, or when a file stands where a directory must
 * be. A config directory leaves the module owned. The link `l0` stands for its
 * target.
 */
function ownershipOf(tree: FileTree, name: string): string {
  const parts = name.split("/").slice(0, -1);
  for (let count = 1; count <= parts.length; count++) {
    const written = parts.slice(0, count);
    const link = tree.links.get(written[0]);
    const resolved = link === undefined
      ? written
      : [...link.split("/"), ...written.slice(1)];
    const through = resolved.map((_, i) => resolved.slice(0, i + 1).join("/"));
    if (through.some((path) => tree.files.has(path))) return "file in the way";
    if (tree.files.has(`${resolved.join("/")}/${CONFIG}`)) {
      return "nested config";
    }
  }
  return "owned";
}

const L2_SEEDS: readonly number[] = [1, 2, 3, 5, 8, 13, 21, 34];
const L2_TREES = 30;
const L2_NAMES = 20;

const L2_COUNTS: readonly (readonly [string, number])[] = [
  ["file in the way", 105],
  ["nested config", 1041],
  ["owned", 3654],
  ["owned past a config directory", 534],
  ["owned through a link", 430],
];

Deno.test("BP2-40.L2: ownedByRoot equals a search of the ancestors for a config file", () => {
  const counts: Counts = new Map();
  for (const seed of L2_SEEDS) {
    const random = makeRandom(seed);
    for (let index = 0; index < L2_TREES; index++) {
      const tree = configTree(random);
      const fs = linkedMemoryFs(tree);
      for (let n = 0; n < L2_NAMES; n++) {
        const name = moduleNameIn(random);
        const expected = ownershipOf(tree, name);
        assertEquals(
          ownedByRoot(fs, "", name),
          expected === "owned",
          `seed ${seed} tree ${index} name ${name}: ${expected}`,
        );
        tally(counts, expected);
        const owned = expected === "owned";
        if (
          owned && tree.links.has("l0") &&
          name.split("/").slice(0, -1).includes("l0")
        ) {
          tally(counts, "owned through a link");
        }
        if (
          owned &&
          [...tree.files.keys()].some((path) => path.includes(`${CONFIG}/`)) &&
          ancestorsOf(name).some((dir) =>
            tree.directories.has(`${dir}/${CONFIG}`)
          )
        ) {
          tally(counts, "owned past a config directory");
        }
      }
    }
  }
  assertEquals(sorted(counts), L2_COUNTS);
});

// ------------------------------------------------------------------ L3

const GOOD_MODULE = "type I = int\nexport const v: I = 1\n";
const ONE_ERROR = 'type I = int\nexport const v: I = "x"\n';
const TWO_ERRORS =
  'type I = int\nexport const v: I = "x"\nexport const w: I = "y"\n';
const MODULE_TEXTS: readonly string[] = [GOOD_MODULE, ONE_ERROR, TWO_ERRORS];

/** Replaces the files of a memory io with a project file set. */
function syncFiles(
  m: ReturnType<typeof memoryIo>,
  files: ReadonlyMap<string, string>,
): void {
  for (const path of [...m.files.keys()]) m.files.delete(path);
  for (const [path, text] of files) m.files.set(`${ROOT}/${path}`, text);
}

const L3A_SEEDS: readonly number[] = [1, 2, 3, 4];
const L3A_PROFILES = ["graph", "unions", "proofs", "config"] as const;

const L3A_COUNTS: Readonly<
  Record<number, readonly (readonly [string, number])[]>
> = {
  1: [["config error", 4], ["repeat sync", 29], ["revision", 25], [
    "revision with diagnostics",
    13,
  ]],
  2: [["config error", 2], ["repeat sync", 29], ["revision", 27], [
    "revision with diagnostics",
    9,
  ]],
  3: [["config error", 2], ["repeat sync", 29], ["revision", 27], [
    "revision with diagnostics",
    14,
  ]],
  4: [["config error", 2], ["repeat sync", 29], ["revision", 27], [
    "revision with diagnostics",
    12,
  ]],
};

for (const seed of L3A_SEEDS) {
  Deno.test(`BP2-40.L3: each Session sync gives the revision of a fresh program (seed ${seed})`, () => {
    const counts: Counts = new Map();
    for (const profile of L3A_PROFILES) {
      const sequence = generateRevisions(seed, profile);
      const steps = [
        { label: "start", files: sequence.start },
        ...sequence.steps,
      ];
      const m = memoryIo({});
      const session = new Session(m.io, ROOT, false);
      let before: ReadonlyMap<string, string> = new Map();
      steps.forEach((step, index) => {
        const where = `seed ${seed} ${profile} step ${index} (${step.label})`;
        syncFiles(m, step.files);
        const synced = session.sync();
        const fresh = Program("").update({ set: step.files });
        const changed = [...step.files].some(([path, text]) =>
          before.get(path) !== text
        ) || [...before.keys()].some((path) => !step.files.has(path));
        if (!changed) {
          assertEquals(synced.tag, "unchanged", where);
          tally(counts, "no change");
        } else if (!fresh.ok) {
          assertEquals(
            synced,
            { tag: "config-error", message: describeConfigError(fresh.error) },
            where,
          );
          tally(counts, "config error");
        } else {
          assertEquals(synced.tag, "revision", where);
          if (synced.tag === "revision") {
            assertEquals(
              synced.revision.diagnostics,
              fresh.value.diagnostics,
              where,
            );
            assertEquals(
              synced.revision.moduleNames(),
              fresh.value.moduleNames(),
              where,
            );
            tally(counts, "revision");
            if (fresh.value.diagnostics.length > 0) {
              tally(counts, "revision with diagnostics");
            }
          }
        }
        assertEquals(session.sync().tag, "unchanged", `${where} again`);
        tally(counts, "repeat sync");
        before = step.files;
      });
    }
    assertEquals(sorted(counts), L3A_COUNTS[seed]);
  });
}

/** A local path and whether the watch counts it as a host input. */
const HOST_PATHS: readonly (readonly [string, boolean])[] = [
  ["helper.ts", true],
  ["lib/util.mjs", true],
  ["data/cfg.json", true],
  ["deno.lock", true],
  ["a/b/types.d.ts", true],
  ["node_modules/skip.ts", false],
  [".cache/skip.ts", false],
  ["notes.txt", false],
  ["sub/note.md", false],
];

interface WatchState {
  readonly module: string;
  readonly hosts: ReadonlyMap<string, string>;
}

function watchFiles(state: WatchState): Map<string, string> {
  const files = new Map<string, string>();
  files.set(CONFIG, "{}");
  files.set("m.eff", state.module);
  files.set("n.eff", GOOD_MODULE.replace("v", "n"));
  for (const [path, text] of state.hosts) files.set(path, text);
  return files;
}

/** The host inputs that the watch must see: the local paths that count. */
function targetsOf(hosts: ReadonlyMap<string, string>): string {
  const counted = new Set(
    HOST_PATHS.filter(([, counts]) => counts).map(([path]) => path),
  );
  return JSON.stringify(
    [...hosts].filter(([path]) => counted.has(path)).sort(),
  );
}

const L3B_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const L3B_STEPS = 12;

const L3B_COUNTS: readonly (readonly [string, number])[] = [
  ["host change, clean", 23],
  ["host change, with diagnostics", 24],
  ["ignored edit", 20],
  ["no edit", 52],
  ["revision, clean", 18],
  ["revision, with diagnostics", 19],
];

Deno.test("BP2-40.L3: a watch run rechecks host edits and prints the diagnostics of a fresh check", async () => {
  const counts: Counts = new Map();
  for (const seed of L3B_SEEDS) {
    const random = makeRandom(seed);
    const states: WatchState[] = [{
      module: GOOD_MODULE,
      hosts: new Map([["helper.ts", "export const n = 0\n"]]),
    }];
    for (let step = 0; step < L3B_STEPS; step++) {
      const before = states[states.length - 1];
      const hosts = new Map(before.hosts);
      for (let edit = randomBelow(random, 3); edit > 0; edit--) {
        const [path] = randomPick(random, HOST_PATHS);
        if (hosts.has(path) && randomChance(random, 0.4)) hosts.delete(path);
        else hosts.set(path, `export const n = ${randomBelow(random, 3)}\n`);
      }
      const module = randomChance(random, 0.3)
        ? randomPick(random, MODULE_TEXTS)
        : before.module;
      states.push({ module, hosts });
    }
    const m = memoryIo(under(watchFiles(states[0])));
    const marks: {
      out: number;
      err: number;
      checks: number;
      files: Map<string, string>;
    }[] = [];
    const mark = (): void => {
      marks.push({
        out: m.out.length,
        err: m.err.length,
        checks: m.checks.length,
        files: new Map(m.files),
      });
    };
    m.script = [
      ...states.slice(1).map((state, index) => () => {
        mark();
        for (const path of watchFiles(states[index]).keys()) {
          m.files.delete(`${ROOT}/${path}`);
        }
        for (const [path, text] of watchFiles(state)) {
          m.files.set(`${ROOT}/${path}`, text);
        }
      }),
      mark,
    ];
    assertEquals(await main(["watch", ROOT, "--tsc"], m.io), 0);
    for (let round = 0; round < states.length; round++) {
      const where = `seed ${seed} round ${round}`;
      const from = round === 0
        ? { out: 0, err: 0, checks: 0 }
        : marks[round - 1];
      const to = marks[round];
      const out = m.out.slice(from.out, to.out).join("");
      const err = m.err.slice(from.err, to.err).filter((line) =>
        !line.startsWith("watching ")
      );
      const checks = to.checks - from.checks;
      const before = round === 0 ? undefined : states[round - 1];
      const state = states[round];
      const tag = before === undefined || before.module !== state.module
        ? "revision"
        : targetsOf(before.hosts) !== targetsOf(state.hosts)
        ? "host change"
        : "no change";
      if (tag === "no change") {
        assertEquals([out, err, checks], ["", [], 0], where);
        const edited = before !== undefined &&
          JSON.stringify([...before.hosts].sort()) !==
            JSON.stringify([...state.hosts].sort());
        tally(counts, edited ? "ignored edit" : "no edit");
        continue;
      }
      const fresh = memoryIo(under(watchFiles(state)));
      assertEquals(
        await main(["check", ROOT], fresh.io),
        fresh.out.length > 0 ? 1 : 0,
      );
      assertEquals(out, fresh.out.join(""), where);
      const summary = err[err.length - 1]?.replace(
        /, wrote \d+ files?\n$/,
        "\n",
      );
      assertEquals(summary, fresh.err.join(""), where);
      const clean = fresh.out.length === 0;
      assertEquals(checks, clean ? 1 : 0, where);
      if (tag === "host change") {
        assertEquals(
          err.filter((line) =>
            line === "host inputs changed; rechecked: (none)\n"
          ).length,
          1,
          where,
        );
      }
      tally(counts, `${tag}, ${clean ? "clean" : "with diagnostics"}`);
    }
  }
  assertEquals(sorted(counts), L3B_COUNTS);
});

// ------------------------------------------------------------------ L4

const NESTED_DIRS: readonly string[] = ["inner", "inner/deep", "x/y", "other"];
const VALID_MODULE = "type I = int\nexport const m: I = 1\n";

/**
 * A root project and nested projects. Each nested project, and each directory
 * under it, holds 0 to 2 valid modules. Modules under `node_modules` and a
 * directory with a dot are no input. Hand-written files lie around.
 */
function nestedTree(
  random: () => number,
): { files: Map<string, string>; modules: number } {
  const files = new Map<string, string>([[CONFIG, "{}"]]);
  let modules = 0;
  for (const dir of NESTED_DIRS) {
    if (!randomChance(random, 0.6)) continue;
    files.set(`${dir}/${CONFIG}`, "{}");
    for (let index = randomBelow(random, 3); index > 0; index--) {
      files.set(`${dir}/m${index}.eff`, VALID_MODULE);
      modules += 1;
    }
    if (randomChance(random, 0.4)) {
      files.set(`${dir}/sub/z.eff`, VALID_MODULE);
      modules += 1;
    }
  }
  if (randomChance(random, 0.5)) files.set("node_modules/q.eff", "@@@");
  if (randomChance(random, 0.5)) files.set(".hidden/r.eff", "@@@");
  if (randomChance(random, 0.5)) files.set("hand.ts", "// mine\n");
  if (randomChance(random, 0.5)) files.set("inner/hand.ts", "// mine\n");
  return { files, modules };
}

const L4_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const L4_TREES = 6;
const L4_COUNTS_PER_SEED = 2;
const L4_LARGE: readonly number[] = [130_000];

/** The stdout lines of a file with `count` unexpected characters. */
function diagnosticLines(count: number): string {
  return Array.from(
    { length: count },
    (_, index) =>
      `m.eff:1:${index + 1}: error syntax/001: unexpected character '@'\n`,
  ).join("");
}

const L4A_COUNTS: readonly (readonly [string, number])[] = [
  ["nested modules", 42],
  ["no module", 6],
];

Deno.test("BP2-40.L4: build --tsc on a tree with no owned module runs no deno check", async () => {
  const counts: Counts = new Map();
  for (const seed of L4_SEEDS) {
    const random = makeRandom(seed);
    for (let index = 0; index < L4_TREES; index++) {
      const { files, modules } = nestedTree(random);
      const where = `seed ${seed} tree ${index}`;
      const m = memoryIo(under(files));
      assertEquals(await main(["build", ROOT, "--tsc"], m.io), 0, where);
      assertEquals(m.checks.length, 0, where);
      assertEquals(m.out, [], where);
      assertEquals(
        m.err,
        [`${modules} module${modules === 1 ? "" : "s"}, 0 diagnostics\n`],
        where,
      );
      assertEquals(
        relativeFiles(m.files),
        relativeFiles(memoryIo(under(files)).files),
        where,
      );
      tally(counts, modules === 0 ? "no module" : "nested modules");
    }
  }
  // A tree with one owned module runs one `deno check`.
  const owned = memoryIo(
    under(new Map([[CONFIG, "{}"], ["m.eff", VALID_MODULE]])),
  );
  assertEquals(await main(["build", ROOT, "--tsc"], owned.io), 0);
  assertEquals(owned.checks.map((request) => request.files), [["m.ts"]]);
  assertEquals(sorted(counts), L4A_COUNTS);
});

const L4B_COUNTS: readonly (readonly [string, number])[] = [
  ["large count", 1],
  ["small count", 16],
];

Deno.test("BP2-40.L4: build prints each of a generated count of diagnostics and exits 1", async () => {
  const counts: Counts = new Map();
  const wanted: number[] = [...L4_LARGE];
  for (const seed of L4_SEEDS) {
    const random = makeRandom(seed);
    for (let index = 0; index < L4_COUNTS_PER_SEED; index++) {
      wanted.push(randomBetween(random, 1, 3000));
    }
  }
  for (const count of wanted) {
    const m = memoryIo(under(
      new Map([[CONFIG, "{}"], ["m.eff", "@".repeat(count)]]),
    ));
    const where = `count ${count}`;
    assertEquals(await main(["build", ROOT], m.io), 1, where);
    assertEquals(m.out.join("") === diagnosticLines(count), true, where);
    assertEquals(m.out.length, count, where);
    assertEquals(
      m.err,
      [`1 module, ${count} diagnostic${count === 1 ? "" : "s"}\n`],
      where,
    );
    tally(counts, count >= 100_000 ? "large count" : "small count");
  }
  assertEquals(sorted(counts), L4B_COUNTS);
});

// ------------------------------------------------------------------ L5

const EVENT_PATHS: readonly string[] = [
  "a.eff",
  "b.eff",
  "sub/c.effi",
  "helper.ts",
  "Z.eff",
  "effektive.json",
  "d/e/f.eff",
];
const DELAY_MS = 4;
const GAP_MS = 20;

/**
 * A fixed clock. `run` lets the promise work settle, then fires the timer with
 * the earliest deadline, and repeats until `work` settles. Wall time and
 * machine load do not change the order.
 */
function virtualClock() {
  let now = 0;
  let order = 0;
  let timers: {
    readonly at: number;
    readonly order: number;
    readonly callback: () => void;
  }[] = [];
  const schedule: Schedule = (callback, ms) => {
    const timer = { at: now + ms, order: order++, callback };
    timers = [...timers, timer];
    return () => {
      timers = timers.filter((other) => other !== timer);
    };
  };
  async function run<T>(work: Promise<T>): Promise<T> {
    let settled = false;
    const result = work.finally(() => {
      settled = true;
    });
    result.catch(() => {});
    while (!settled) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (settled) break;
      const next = [...timers].sort((a, b) =>
        a.at - b.at || a.order - b.order
      )[0];
      if (next === undefined) {
        throw new Error("the work waits, and the virtual clock has no timer");
      }
      timers = timers.filter((timer) => timer !== next);
      now = next.at;
      next.callback();
    }
    return await result;
  }
  return { schedule, run };
}

/** A source that yields each batch at once, and waits `GAP_MS` before the first batch of a group. */
function scriptedSource(
  groups: readonly (readonly (readonly string[])[])[],
  schedule: Schedule,
): AsyncIterable<readonly string[]> {
  const items = groups.flatMap((group, groupIndex) =>
    group.map((batch, index) => ({
      batch,
      wait: groupIndex > 0 && index === 0,
    }))
  );
  return {
    [Symbol.asyncIterator]() {
      let next = 0;
      return {
        next(): Promise<IteratorResult<readonly string[]>> {
          const item = items[next++];
          if (item === undefined) {
            return Promise.resolve({ value: undefined, done: true });
          }
          const result = { value: item.batch, done: false } as const;
          return item.wait
            ? new Promise((resolve) => schedule(() => resolve(result), GAP_MS))
            : Promise.resolve(result);
        },
      };
    },
  };
}

function uniqueSorted(paths: readonly string[]): string[] {
  return [...new Set(paths)].sort();
}

const L5_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const L5_SEQUENCES = 3;

const L5A_COUNTS: readonly (readonly [string, number])[] = [
  ["batch", 55],
  ["input path", 133],
  ["sequence", 24],
  ["sequence with a pause", 16],
  ["sequence with a repeated path", 11],
  ["sequence with an empty batch", 7],
];

Deno.test("BP2-40.L5: debounceBatches keeps each path, sorted and unique, in each batch", async () => {
  const counts: Counts = new Map();
  const clock = virtualClock();
  const runs: Promise<void>[] = [];
  for (const seed of L5_SEEDS) {
    const random = makeRandom(seed);
    for (let sequence = 0; sequence < L5_SEQUENCES; sequence++) {
      const groups = Array.from(
        { length: randomBetween(random, 1, 4) },
        () =>
          Array.from(
            { length: randomBetween(random, 1, 3) },
            () =>
              Array.from(
                { length: randomBelow(random, 4) },
                () => randomPick(random, EVENT_PATHS),
              ),
          ),
      );
      runs.push((async () => {
        const where = `seed ${seed} sequence ${sequence}`;
        const batches: (readonly string[])[] = [];
        for await (
          const batch of debounceBatches(
            scriptedSource(groups, clock.schedule),
            DELAY_MS,
            clock.schedule,
          )
        ) batches.push(batch);
        const input = groups.flat(2);
        assertEquals(
          uniqueSorted(batches.flat()),
          uniqueSorted(input),
          where,
        );
        for (const batch of batches) {
          assertEquals(batch, uniqueSorted(batch), where);
        }
        assertEquals(
          batches,
          groups.map((group) => uniqueSorted(group.flat())),
          where,
        );
        tally(counts, "sequence");
        tally(counts, "batch", batches.length);
        tally(counts, "input path", input.length);
        if (batches.some((batch) => batch.length === 0)) {
          tally(counts, "sequence with an empty batch");
        }
        if (
          groups.some((group) =>
            group.flat().length !== uniqueSorted(group.flat()).length
          )
        ) {
          tally(counts, "sequence with a repeated path");
        }
        if (groups.length > 1) tally(counts, "sequence with a pause");
      })());
    }
  }
  await clock.run(Promise.all(runs));
  assertEquals(sorted(counts), L5A_COUNTS);
});

const L5_WRITE_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const L5_WRITE_CASES = 40;

const L5B_COUNTS: readonly (readonly [string, number])[] = [["empty", 7], [
  "one write",
  46,
], ["several writes", 267]];

Deno.test("BP2-40.L5: writeAll delivers each byte in order through short writes", () => {
  const counts: Counts = new Map();
  for (const seed of L5_WRITE_SEEDS) {
    const random = makeRandom(seed);
    for (let index = 0; index < L5_WRITE_CASES; index++) {
      const bytes = randomBytes(random, 40);
      const schedule = Array.from(
        { length: randomBetween(random, 1, 4) },
        () => randomBetween(random, 1, 9),
      );
      let calls = 0;
      const delivered: number[] = [];
      writeAll({
        writeSync(chunk: Uint8Array): number {
          const take = Math.min(
            schedule[calls % schedule.length],
            chunk.length,
          );
          calls += 1;
          delivered.push(...chunk.subarray(0, take));
          return take;
        },
      }, bytes);
      const where = `seed ${seed} case ${index} schedule ${schedule}`;
      assertEquals(delivered, [...bytes], where);
      tally(
        counts,
        bytes.length === 0
          ? "empty"
          : calls > 1
          ? "several writes"
          : "one write",
      );
    }
  }
  assertEquals(sorted(counts), L5B_COUNTS);
});
