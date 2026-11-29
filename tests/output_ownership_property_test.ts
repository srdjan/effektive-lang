// Property tests of the write plan and of output ownership, over the in-memory
// file system of src/host/memory_io.ts and its failing set `unwritable`.
//
// L1: for a generated import graph with a random subset of modules that have a
// type error (each member of an import cycle also fails to lower),
// `planWrites` lists exactly the modules of a brute-force greatest fixpoint
// (every import of a member is a member without an error of its own), in the
// order of `moduleNames()`. The modules that a build writes are the members
// without an error of their own. The held map holds the other modules and no
// module in the written set, with the reason `diagnostics` for a module with an
// error of its own, and the reason `import` with a target outside the written
// set for the others. A module with an error of its own and no held import
// stays in the list, and `writeGenerated` skips it.
// L2: `writeGenerated` writes the `.ts` file and the `.ts.map` file of each
// written module, and a second call writes nothing, on the same revision and on
// a fresh `Program` over the same files, and leaves the files as they were.
// L3: for a pre-existing `.ts` file with a random first line, `writeGenerated`
// replaces a file that names this source (also by a suffix at a slash) and
// leaves any other file, and its map, as they were, with one exact note.
// `removeStaleOutputs` removes the map and then the `.ts` file of a file that
// names the source and removes nothing otherwise. A map that cannot be
// removed keeps the `.ts` file, and a map that cannot be written leaves the
// written `.ts` file in place, each with one exact note.
// L4: for modules that leave the project and removals that fail on the
// failing set, `runSaveRound` returns the present modules plus the failed
// modules under the rule `retry`, and only the present modules under the rule
// `forget`. A map that remains has its `.ts` file with the header, the removals
// and notes are exact, and a second round without failures removes what is
// left.
//
// Each count is literal. The sequences come from `makeRandom` with a literal
// seed table.

import { assertEquals } from "@std/assert";
import { Program, type Revision } from "../src/core/frontend.ts";
import { TypeScriptOutputs } from "../src/core/typescript.ts";
import { memoryFs } from "../src/host/memory_io.ts";
import { generationSource } from "../src/host/generation.ts";
import {
  planWrites,
  removeStaleOutputs,
  writeGenerated,
} from "../src/host/outputs.ts";
import { runSaveRound } from "../src/host/save_round.ts";
import { relativeSpecifier } from "../src/core/paths.ts";
import { makeRandom } from "../scripts/lib.ts";
import {
  IMPORT_GRAPH_KINDS,
  randomImportGraph,
  randomNodePaths,
} from "./support/file_trees.ts";
import {
  randomBelow,
  randomBetween,
  randomChance,
  randomPick,
} from "./support/random_values.ts";

const ROOT = "/work/proj";
const NO_FAILURES: ReadonlySet<string> = new Set();

type Counts = Map<string, number>;

function tally(counts: Counts, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

const header = (source: string): string =>
  `// Generated from ${source} by the Effektive compiler. Do not edit.`;

/** The module name of a source path. */
const nameOf = (path: string): string => path.slice(0, -".eff".length);

/** One module: its imports by relative specifier, and a value or a type error. */
function moduleText(
  paths: readonly string[],
  node: number,
  targets: readonly number[],
  broken: boolean,
): string {
  const imports = targets.map((target) =>
    `import { v${target} } from ${
      JSON.stringify(relativeSpecifier(paths[node], paths[target]))
    }\n`
  );
  return `${imports.join("")}type I = int\nexport const v${node}: I = ${
    broken ? '"t"' : String(node)
  }\n`;
}

function update(files: Readonly<Record<string, string>>): Revision {
  const revision = Program(undefined).update({
    set: { "effektive.json": "{}", ...files },
  });
  if (!revision.ok) throw new Error(JSON.stringify(revision));
  return revision.value;
}

/** The greatest set in which each member imports only members without an error. */
function greatestFixpoint(
  edges: readonly (readonly number[])[],
  hasError: readonly boolean[],
): ReadonlySet<number> {
  const size = edges.length;
  const members = new Set<number>();
  for (let mask = 0; mask < 1 << size; mask++) {
    const inMask = (node: number): boolean => (mask & (1 << node)) !== 0;
    const closed = edges.every((targets, node) =>
      !inMask(node) ||
      targets.every((target) => inMask(target) && !hasError[target])
    );
    if (!closed) continue;
    for (let node = 0; node < size; node++) if (inMask(node)) members.add(node);
  }
  return members;
}

// ------------------------------------------------------------------ L1

/** One generated project: its revision and its graph. */
interface GeneratedProject {
  readonly kind: string;
  readonly paths: readonly string[];
  readonly names: readonly string[];
  readonly edges: readonly (readonly number[])[];
  readonly files: Readonly<Record<string, string>>;
  readonly revision: Revision;
  /** True for a module with a diagnostic in its own source or a member of an import cycle. */
  readonly hasError: readonly boolean[];
  readonly diagnosticCounts: readonly number[];
}

function generateProject(random: () => number): GeneratedProject | undefined {
  const kind = randomPick(random, IMPORT_GRAPH_KINDS);
  const graph = randomImportGraph(random, kind, 6);
  if (graph.length === 0) return undefined;
  const chance = randomPick(random, [0, 0.2, 0.5]);
  const paths = randomNodePaths(random, graph.length);
  const edges = graph.map((targets) => [...new Set(targets)]);
  const files: Record<string, string> = {};
  edges.forEach((targets, node) => {
    files[paths[node]] = moduleText(
      paths,
      node,
      targets,
      randomChance(random, chance),
    );
  });
  const revision = update(files);
  const diagnosticCounts = paths.map((path) =>
    revision.diagnostics.filter((d) => d.span.source === path).length
  );
  return {
    kind,
    paths,
    names: paths.map(nameOf),
    edges,
    files,
    revision,
    // The cycle diagnostic sits in one source, and each member of the cycle fails to lower.
    hasError: diagnosticCounts.map((count, node) =>
      count > 0 || inCycle(edges, node)
    ),
    diagnosticCounts,
  };
}

const L1_SEEDS: readonly number[] = [1, 2, 3, 4, 5];
const L1_CASES = 24;

Deno.test("BP2-39.L1: planWrites lists the greatest fixpoint and holds the rest", () => {
  const counts: Counts = new Map();
  for (const seed of L1_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < L1_CASES; step++) {
      const project = generateProject(random);
      if (project === undefined) {
        tally(counts, "empty graph");
        continue;
      }
      const where = `seed ${seed} step ${step} kind ${project.kind}`;
      const { names, edges, hasError, revision } = project;
      const members = greatestFixpoint(edges, hasError);
      const moduleNames = revision.moduleNames();
      assertEquals(
        [...moduleNames].sort(),
        [...names].sort(),
        `${where}: module names`,
      );
      const inList = (name: string): boolean =>
        members.has(names.indexOf(name));
      const written = (name: string): boolean =>
        inList(name) && !hasError[names.indexOf(name)];
      const plan = planWrites(revision);
      assertEquals(
        [...plan.writable],
        moduleNames.filter(inList),
        `${where}: writable list`,
      );
      const expectedHeld = moduleNames.filter((name) => !written(name));
      assertEquals(
        [...plan.held.keys()],
        expectedHeld,
        `${where}: held names`,
      );
      for (const [name, reason] of plan.held) {
        const node = names.indexOf(name);
        if (hasError[node]) {
          assertEquals(
            reason.tag,
            "diagnostics",
            `${where}: reason of ${name}`,
          );
          assertEquals(
            reason.tag === "diagnostics" &&
              (inCycle(edges, node)
                ? reason.count > 0
                : reason.count === project.diagnosticCounts[node]),
            true,
            `${where}: count of ${name}`,
          );
          continue;
        }
        const blockers = edges[node].map((t) => names[t])
          .filter((target) => !written(target));
        assertEquals(reason.tag, "import", `${where}: reason of ${name}`);
        assertEquals(
          reason.tag === "import" && blockers.includes(reason.target),
          true,
          `${where}: import target of ${name}`,
        );
      }
      const writtenCount = moduleNames.filter(written).length;
      tally(
        counts,
        writtenCount === 0
          ? "none written"
          : writtenCount === names.length
          ? "all written"
          : "some written",
      );
      if (
        [...plan.held.values()].some((reason) => reason.tag === "import")
      ) tally(counts, "held by import");
      if (
        plan.writable.some((name) => hasError[names.indexOf(name)])
      ) tally(counts, "error module in list");
    }
  }
  assertEquals(sorted(counts), [
    ["all written", 27],
    ["empty graph", 4],
    ["error module in list", 43],
    ["held by import", 27],
    ["none written", 59],
    ["some written", 30],
  ]);
});

/** True when `node` can reach itself through at least one import. */
function inCycle(
  edges: readonly (readonly number[])[],
  node: number,
): boolean {
  const seen = new Set<number>();
  const pending = [...edges[node]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next === node) return true;
    if (seen.has(next)) continue;
    seen.add(next);
    pending.push(...edges[next]);
  }
  return false;
}

// ------------------------------------------------------------------ L2

function snapshot(files: Map<string, string>): string {
  return JSON.stringify([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const L2_SEEDS: readonly number[] = [11, 12, 13];
const L2_CASES = 14;

Deno.test("BP2-39.L2: a second writeGenerated writes nothing", () => {
  const counts: Counts = new Map();
  for (const seed of L2_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < L2_CASES; step++) {
      const project = generateProject(random);
      if (project === undefined) continue;
      const where = `seed ${seed} step ${step} kind ${project.kind}`;
      const files = new Map<string, string>();
      const fs = memoryFs(files, NO_FAILURES);
      const outputs = new TypeScriptOutputs();
      const plan = planWrites(project.revision);
      const first = writeGenerated(
        fs,
        ROOT,
        generationSource(project.revision, outputs),
        plan.writable,
      );
      const expectedWritten = project.names.flatMap((name, node) =>
        [...plan.writable].includes(name) && !project.hasError[node]
          ? [`${name}.ts`, `${name}.ts.map`]
          : []
      ).sort();
      assertEquals([...first.written].sort(), expectedWritten, where);
      assertEquals(files.size, expectedWritten.length, where);
      const before = snapshot(files);
      const second = writeGenerated(
        fs,
        ROOT,
        generationSource(project.revision, outputs),
        plan.writable,
      );
      assertEquals(second.written, [], `${where}: same revision`);
      assertEquals(second.generated, first.generated, where);
      assertEquals(second.notes, [], where);
      assertEquals(snapshot(files), before, where);
      const fresh = update(project.files);
      const third = writeGenerated(
        fs,
        ROOT,
        generationSource(fresh, new TypeScriptOutputs()),
        planWrites(fresh).writable,
      );
      assertEquals(third.written, [], `${where}: fresh program`);
      assertEquals(snapshot(files), before, where);
      tally(
        counts,
        expectedWritten.length === 0 ? "nothing to write" : "files",
      );
    }
  }
  assertEquals(sorted(counts), [["files", 19], ["nothing to write", 23]]);
});

// ------------------------------------------------------------------ L3

/** A first line of a pre-existing `.ts` file, and whether it names the source. */
interface FirstLine {
  readonly label: string;
  readonly line: (source: string) => string;
  readonly owned: boolean;
}

const FIRST_LINES: readonly FirstLine[] = [
  { label: "hand-written", line: () => "export const mine = 1;", owned: false },
  { label: "empty", line: () => "", owned: false },
  { label: "header", line: (s) => header(s), owned: true },
  { label: "header CRLF", line: (s) => `${header(s)}\r`, owned: true },
  {
    label: "outer root",
    line: (s) => header(`work/proj/${s}`),
    owned: true,
  },
  { label: "last directory", line: (s) => header(`proj/${s}`), owned: true },
  {
    label: "no slash boundary",
    line: (s) => header(`roj/${s}`),
    owned: false,
  },
  {
    label: "another tail",
    line: (s) => header(`zzz/work/proj/${s}`),
    owned: false,
  },
  { label: "absolute", line: (s) => header(`/work/proj/${s}`), owned: false },
  { label: "other source", line: () => header("zz/other.eff"), owned: false },
  { label: "interface source", line: (s) => header(`${s}i`), owned: false },
  {
    label: "no final period",
    line: (s) => header(s).slice(0, -1),
    owned: false,
  },
  {
    label: "lower case",
    line: (s) => header(s).replace("Generated", "generated"),
    owned: false,
  },
  { label: "leading space", line: (s) => ` ${header(s)}`, owned: false },
];

type MapState = "absent" | "stale" | "same";

const L3_SEEDS: readonly number[] = [21, 22, 23, 24];
const L3_CASES = 30;

Deno.test("BP2-39.L3: a file without the header keeps its bytes, and a failed map keeps the .ts file", () => {
  const counts: Counts = new Map();
  for (const seed of L3_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < L3_CASES; step++) {
      const [path] = randomNodePaths(random, 1);
      const name = nameOf(path);
      const tsPath = `${name}.ts`;
      const mapPath = `${name}.ts.map`;
      const revision = update({ [path]: moduleText([path], 0, [], false) });
      const outputs = new TypeScriptOutputs();
      const source = generationSource(revision, outputs);
      const baseline = new Map<string, string>();
      writeGenerated(memoryFs(baseline, NO_FAILURES), ROOT, source, [name]);
      const emitted = baseline.get(`${ROOT}/${tsPath}`);
      const emittedMap = baseline.get(`${ROOT}/${mapPath}`);
      if (emitted === undefined || emittedMap === undefined) {
        throw new Error(`seed ${seed} step ${step}: no baseline`);
      }
      const first = randomPick(random, FIRST_LINES);
      const mapState = randomPick<MapState>(random, [
        "absent",
        "stale",
        "same",
      ]);
      const sameFile = randomChance(random, 0.1);
      const tail = randomPick(random, ["", "\nexport const x = 1;\n", "\n\n"]);
      const existing = sameFile ? emitted : `${first.line(path)}${tail}`;
      const owned = sameFile || first.owned;
      const existingMap = mapState === "stale"
        ? "{}"
        : mapState === "same"
        ? emittedMap
        : undefined;
      const failing = randomChance(random, 0.5);
      const where =
        `seed ${seed} step ${step} line ${first.label} same ${sameFile} map ${mapState} failing ${failing}`;
      const setup = (): Map<string, string> => {
        const files = new Map<string, string>([[
          `${ROOT}/${tsPath}`,
          existing,
        ]]);
        if (existingMap !== undefined) {
          files.set(`${ROOT}/${mapPath}`, existingMap);
        }
        return files;
      };

      // writeGenerated
      const writeFiles = setup();
      const writeFailing = new Set<string>(
        failing ? [`${ROOT}/${mapPath}`] : [],
      );
      const write = writeGenerated(
        memoryFs(writeFiles, writeFailing),
        ROOT,
        source,
        [name],
      );
      if (!owned) {
        assertEquals(writeFiles.get(`${ROOT}/${tsPath}`), existing, where);
        assertEquals(writeFiles.get(`${ROOT}/${mapPath}`), existingMap, where);
        assertEquals(write.written, [], where);
        assertEquals(write.generated, [], where);
        assertEquals(write.notes, [
          `error: cannot write ${tsPath}: the file exists and is not generated from ${path}. Move or delete it.`,
        ], where);
        assertEquals(write.failed, true, where);
        tally(counts, "write kept a foreign file");
      } else {
        assertEquals(writeFiles.get(`${ROOT}/${tsPath}`), emitted, where);
        const mapWritten = existingMap !== emittedMap;
        assertEquals(
          write.written,
          [
            ...(existing !== emitted ? [tsPath] : []),
            ...(mapWritten && !failing ? [mapPath] : []),
          ],
          where,
        );
        assertEquals(
          writeFiles.get(`${ROOT}/${mapPath}`),
          failing && mapWritten ? existingMap : emittedMap,
          where,
        );
        assertEquals(
          write.notes,
          failing && mapWritten
            ? [`error: cannot write ${mapPath}: permission denied`]
            : [],
          where,
        );
        assertEquals(write.generated, [tsPath], where);
        tally(
          counts,
          failing && mapWritten
            ? "write kept the .ts file after a failed map"
            : "write replaced an owned file",
        );
      }

      // removeStaleOutputs
      const removeFiles = setup();
      const removeFailing = new Set<string>(
        failing && existingMap !== undefined ? [`${ROOT}/${mapPath}`] : [],
      );
      const removal = removeStaleOutputs(
        memoryFs(removeFiles, removeFailing),
        ROOT,
        name,
      );
      if (!owned) {
        assertEquals(removal.removed, [], where);
        assertEquals(removal.notes, [], where);
        assertEquals(removeFiles.get(`${ROOT}/${tsPath}`), existing, where);
        assertEquals(removeFiles.get(`${ROOT}/${mapPath}`), existingMap, where);
        tally(counts, "removal kept a foreign file");
      } else if (removeFailing.size > 0) {
        assertEquals(removal.removed, [], where);
        assertEquals(removal.notes, [
          `error: cannot remove ${mapPath}: permission denied`,
        ], where);
        assertEquals(removeFiles.get(`${ROOT}/${tsPath}`), existing, where);
        assertEquals(removeFiles.get(`${ROOT}/${mapPath}`), existingMap, where);
        tally(counts, "removal kept the .ts file after a failed map");
      } else {
        assertEquals(
          removal.removed,
          existingMap === undefined ? [tsPath] : [mapPath, tsPath],
          where,
        );
        assertEquals(removal.notes, [], where);
        assertEquals(removeFiles.size, 0, where);
        tally(counts, "removal removed an owned file");
      }
    }
  }
  assertEquals(sorted(counts), [
    ["removal kept a foreign file", 76],
    ["removal kept the .ts file after a failed map", 21],
    ["removal removed an owned file", 23],
    ["write kept a foreign file", 76],
    ["write kept the .ts file after a failed map", 17],
    ["write replaced an owned file", 27],
  ]);
});

// ------------------------------------------------------------------ L4

const L4_SEEDS: readonly number[] = [31, 32, 33, 34];
const L4_CASES = 14;

type Rule = "retry" | "forget";

/** The files that remain for the failure kinds of the left modules. */
function leftFileCount(failure: readonly number[]): number {
  return failure.reduce(
    (sum, kind) => sum + (kind === 0 ? 0 : kind === 2 ? 1 : 2),
    0,
  );
}

Deno.test("BP2-39.L4: a failed removal is retried, and no owned file loses its header", () => {
  const counts: Counts = new Map();
  for (const seed of L4_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < L4_CASES; step++) {
      const total = randomBetween(random, 2, 6);
      const paths = randomNodePaths(random, total);
      const names = paths.map(nameOf);
      const files: Record<string, string> = {};
      paths.forEach((path, node) => {
        files[path] = moduleText(paths, node, [], false);
      });
      // A module leaves with probability 1/2. At least one stays and one leaves.
      const leaves = paths.map((_, node) =>
        node === 0 ? false : node === 1 ? true : randomChance(random, 0.5)
      );
      // A failure: none, the map, or the `.ts` file, of a module that leaves.
      const failure = paths.map((_, node) =>
        leaves[node] ? randomBelow(random, 4) : 0
      );
      const rule = randomPick<Rule>(random, ["retry", "forget"]);
      const where = `seed ${seed} step ${step} rule ${rule}`;

      const program = Program(undefined);
      const first = program.update({
        set: { "effektive.json": "{}", ...files },
      });
      if (!first.ok) throw new Error(JSON.stringify(first));
      const disk = new Map<string, string>();
      const failing = new Set<string>();
      const fs = memoryFs(disk, failing);
      const outputs = new TypeScriptOutputs();
      const round1 = runSaveRound({
        fs,
        root: ROOT,
        revision: first.value,
        outputs,
        previous: [],
        removal: rule,
        owns: () => true,
      });
      assertEquals(round1.modules, first.value.moduleNames(), where);
      assertEquals(disk.size, total * 2, where);

      const left = paths.filter((_, node) => leaves[node]);
      const second = program.update({ remove: left });
      if (!second.ok) throw new Error(JSON.stringify(second));
      // Failure 1: map. Failure 2: `.ts` file. Failure 3: both (the map wins).
      const mapFails = (node: number): boolean =>
        failure[node] === 1 || failure[node] === 3;
      const tsFails = (node: number): boolean =>
        failure[node] === 2 || failure[node] === 3;
      paths.forEach((_, node) => {
        if (mapFails(node)) failing.add(`${ROOT}/${names[node]}.ts.map`);
        if (tsFails(node)) failing.add(`${ROOT}/${names[node]}.ts`);
      });
      const round2 = runSaveRound({
        fs,
        root: ROOT,
        revision: second.value,
        outputs,
        previous: round1.modules,
        removal: rule,
        owns: () => true,
      });
      const order = round1.modules;
      const failureOf = (name: string): number => failure[names.indexOf(name)];
      const present = second.value.moduleNames();
      const failedNames = order.filter((name) => failureOf(name) !== 0);
      assertEquals(
        round2.modules,
        rule === "retry" ? [...present, ...failedNames] : present,
        where,
      );
      assertEquals(
        round2.removals.map((removal) => removal.name),
        order.filter((name) => left.includes(`${name}.eff`)),
        where,
      );
      for (const removal of round2.removals) {
        const node = names.indexOf(removal.name);
        const map = `${removal.name}.ts.map`;
        const ts = `${removal.name}.ts`;
        const expectedRemoved = mapFails(node)
          ? []
          : tsFails(node)
          ? [map]
          : [map, ts];
        assertEquals(removal.removed, expectedRemoved, `${where} ${ts}`);
        assertEquals(
          removal.notes,
          mapFails(node)
            ? [`error: cannot remove ${map}: permission denied`]
            : tsFails(node)
            ? [`error: cannot remove ${ts}: permission denied`]
            : [],
          `${where} ${ts}`,
        );
      }
      // No owned file is left without its header: a map stays only with its
      // `.ts` file, and that file starts with its header.
      for (const [index, name] of names.entries()) {
        if (!leaves[index]) continue;
        const text = disk.get(`${ROOT}/${name}.ts`);
        const map = disk.get(`${ROOT}/${name}.ts.map`);
        if (map !== undefined) {
          assertEquals(
            text?.split("\n", 1)[0],
            header(paths[index]),
            `${where} ${name}: map without header`,
          );
        }
        assertEquals(
          text !== undefined,
          failure[index] !== 0,
          `${where} ${name}: .ts file`,
        );
        assertEquals(
          map !== undefined,
          mapFails(index),
          `${where} ${name}: map`,
        );
      }
      assertEquals(
        [...disk.keys()].filter((key) => {
          const name = key.slice(ROOT.length + 1).replace(/\.ts(\.map)?$/, "");
          return leaves[names.indexOf(name)];
        }).length,
        leftFileCount(failure),
        where,
      );

      // The next round, without failures, retries and removes what is left.
      failing.clear();
      const round3 = runSaveRound({
        fs,
        root: ROOT,
        revision: second.value,
        outputs,
        previous: round2.modules,
        removal: rule,
        owns: () => true,
      });
      assertEquals(
        round3.removals.map((removal) => [removal.name, removal.removed]),
        rule === "retry"
          ? failedNames.map((name) => [
            name,
            failureOf(name) === 2
              ? [`${name}.ts`]
              : [`${name}.ts.map`, `${name}.ts`],
          ])
          : [],
        where,
      );
      assertEquals(round3.modules, present, where);
      const leftFiles = [...disk.keys()].filter((key) => {
        const name = key.slice(ROOT.length + 1).replace(/\.ts(\.map)?$/, "");
        return leaves[names.indexOf(name)];
      });
      assertEquals(
        leftFiles.length,
        rule === "retry" ? 0 : leftFileCount(failure),
        where,
      );
      tally(
        counts,
        `${rule} with ${failedNames.length > 0 ? "" : "no "}failure`,
      );
      if (failure.includes(1) || failure.includes(3)) {
        tally(counts, "map failed");
      }
      if (failure.includes(2)) tally(counts, "ts failed");
    }
  }
  assertEquals(sorted(counts), [
    ["forget with failure", 26],
    ["forget with no failure", 6],
    ["map failed", 35],
    ["retry with failure", 18],
    ["retry with no failure", 6],
    ["ts failed", 24],
  ]);
});
