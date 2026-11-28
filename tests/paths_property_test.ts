// Laws of paths over seeded generated values: `normalizeRelative`,
// `moduleNameOf` with `modulePathsOf`, `generatedHeader` with
// `generatedSourceOf`, `relativeSpecifier`, and the import specifiers that
// `loadProject` resolves. The memory file system of `tests/support/file_trees.ts`
// is compared with the real file system in `tests/paths_property_slow_test.ts`.
//
// `normalizeRelative`, `moduleNameOf`, `relativeSpecifier`, and `loadProject`
// are not exported by an entry point, so this file imports them from their own
// modules.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  generatedHeader,
  generatedSourceOf,
  memoryHost,
  modulePathsOf,
} from "../src/core/frontend.ts";
import {
  moduleNameOf,
  normalizeRelative,
  relativeSpecifier,
} from "../src/core/paths.ts";
import { loadProject } from "../src/core/project.ts";
import {
  IMPORT_GRAPH_KINDS,
  importGraphFiles,
  randomDottedPath,
  randomImportGraph,
  randomModuleName,
  randomNodePaths,
} from "./support/file_trees.ts";
import {
  randomBelow,
  randomBetween,
  randomChance,
  randomPick,
} from "./support/random_values.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

type Tally = Record<string, number>;

function bump(tally: Tally, outcome: string): void {
  tally[outcome] = (tally[outcome] ?? 0) + 1;
}

function where(seed: number, step: number): string {
  return `seed ${seed} step ${step}`;
}

function sortedTally(tally: Tally): Tally {
  return Object.fromEntries(Object.entries(tally).sort());
}

Deno.test("BP2-05.L2: normalizeRelative is idempotent and leaves no dot segment", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 300; step++) {
      const path = randomDottedPath(random);
      const once = normalizeRelative(path);
      if (once === undefined) {
        bump(tally, "rejected");
        continue;
      }
      assertEquals(
        normalizeRelative(once),
        once,
        `${where(seed, step)} ${JSON.stringify(path)}`,
      );
      assertEquals(
        once.split("/").filter((s) => s === "" || s === "." || s === ".."),
        [],
        `${where(seed, step)} ${JSON.stringify(path)}`,
      );
      bump(tally, path === once ? "unchanged" : "changed");
    }
  }
  assertEquals(sortedTally(tally), {
    changed: 884,
    rejected: 858,
    unchanged: 658,
  });
});

Deno.test("BP2-05.L3: moduleNameOf inverts modulePathsOf", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 300; step++) {
      const name = randomModuleName(random);
      const paths = modulePathsOf(name);
      assertEquals(moduleNameOf(paths[0]), name, where(seed, step));
      assertEquals(moduleNameOf(paths[1]), name, where(seed, step));
      bump(tally, name.includes(".") ? "dotted" : "plain");
    }
  }
  assertEquals(sortedTally(tally), { dotted: 1025, plain: 1375 });
});

const HEADER_LINE =
  /^\/\/ Generated from (.+\.effi?) by the Effektive compiler\. Do not edit\.$/;
const SOURCE_PIECES: readonly string[] = ["a", "b/c", " ", ".", "é", "x.eff"];
const TERMINATORS: readonly string[] = ["\r", "\u2028", "\u2029", "\n"];
const EXTENSIONS: readonly string[] = [".eff", ".eff", ".effi", ".ts", ".eff "];
const PREFIXES: readonly string[] = [
  ...Array.from({ length: 7 }, () => "// Generated from "),
  "// generated from ",
];
const SUFFIXES: readonly string[] = [
  ...Array.from(
    { length: 6 },
    () => " by the Effektive compiler. Do not edit.",
  ),
  " by the Effektive compiler. Do not edit",
  " by the Effektive compiler! Do not edit.",
];
const TAILS: readonly string[] = [
  "",
  "\nconst x = 1\n",
  "\r\nmore",
  "\r",
  "\n",
];

function randomFirstLine(random: () => number): string {
  const pieces = randomChance(random, 0.1) ? 0 : randomBetween(random, 1, 3);
  const body = Array.from(
    { length: pieces },
    () => randomPick(random, SOURCE_PIECES),
  );
  if (randomChance(random, 0.15)) {
    body.splice(
      randomBelow(random, body.length + 1),
      0,
      randomPick(random, TERMINATORS),
    );
  }
  const source = body.join("") + randomPick(random, EXTENSIONS);
  return `${randomPick(random, PREFIXES)}${source}${
    randomPick(random, SUFFIXES)
  }${randomPick(random, TAILS)}`;
}

const FRAME =
  /^\/\/ Generated from (.*) by the Effektive compiler\. Do not edit\.$/su;

function modelSource(text: string): string | undefined {
  const first = text.split("\n", 1)[0];
  const line = first.endsWith("\r") ? first.slice(0, -1) : first;
  return HEADER_LINE.exec(line)?.[1];
}

Deno.test("BP2-05.L4: generatedSourceOf matches the header pattern, and round-trips", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 400; step++) {
      const text = randomFirstLine(random);
      const found = generatedSourceOf(text);
      assertEquals(
        found,
        modelSource(text),
        `${where(seed, step)} ${JSON.stringify(text)}`,
      );
      if (found === undefined) {
        bump(
          tally,
          FRAME.test(text.split("\n", 1)[0].replace(/\r$/, ""))
            ? "rejected source"
            : "rejected frame",
        );
        continue;
      }
      assertEquals(
        generatedSourceOf(generatedHeader(found)),
        found,
        `${where(seed, step)} ${JSON.stringify(text)}`,
      );
      bump(tally, "accepted");
    }
  }
  assertEquals(sortedTally(tally), {
    accepted: 978,
    "rejected frame": 1172,
    "rejected source": 1050,
  });
});

const DIRECTORIES: readonly string[] = ["a", "b", "c"];

function randomFilePath(random: () => number): string {
  const depth = randomBelow(random, 4);
  const directories = Array.from(
    { length: depth },
    () => randomPick(random, DIRECTORIES),
  );
  return [...directories, randomPick(random, ["x.eff", "y.eff"])].join("/");
}

Deno.test("BP2-05.L5: a relative specifier resolves back to its target", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 300; step++) {
      const from = randomFilePath(random);
      const to = randomFilePath(random);
      const specifier = relativeSpecifier(from, to);
      const slash = from.lastIndexOf("/");
      const directory = slash < 0 ? "" : from.slice(0, slash);
      const resolved = normalizeRelative(
        directory === "" ? specifier : `${directory}/${specifier}`,
      );
      assertEquals(
        resolved,
        to,
        `${where(seed, step)} ${from} -> ${to} gave ${specifier}`,
      );
      assert(
        specifier.startsWith("./") || specifier.startsWith("../"),
        `${where(seed, step)} ${specifier}`,
      );
      bump(tally, specifier.startsWith("./") ? "down" : "up");
    }
  }
  assertEquals(sortedTally(tally), { down: 780, up: 1620 });
});

const SPECIFIER_SEGMENTS: readonly string[] = [
  ".",
  "..",
  "",
  "a",
  "b",
  "t.eff",
];
const SPECIFIER_PREFIXES: readonly string[] = [
  "./",
  "../",
  "./",
  "../",
  "",
  "/",
];
const IMPORTERS: readonly string[] = ["m.eff", "a/m.eff", "a/b/m.eff"];
const TARGETS: readonly string[] = ["t.eff", "a/t.eff", "a/b/t.eff", "b/t.eff"];

/** The path that a specifier names from an importer, by a stack of segments. */
function stackResolve(importer: string, specifier: string): string | undefined {
  const stack = importer.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return undefined;
      stack.pop();
    } else stack.push(part);
  }
  return stack.join("/");
}

function randomSpecifier(random: () => number): string {
  const count = randomBetween(random, 1, 4);
  const body = Array.from(
    { length: count },
    () => randomPick(random, SPECIFIER_SEGMENTS),
  ).join("/");
  return randomPick(random, SPECIFIER_PREFIXES) + body +
    (randomChance(random, 0.8) ? "/t.eff" : "");
}

Deno.test("BP2-05.L5: an import specifier gives a diagnostic or a module inside the root", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 200; step++) {
      const importer = randomPick(random, IMPORTERS);
      const specifier = randomSpecifier(random);
      const files = new Map<string, string>([
        ["effektive.json", "{}"],
        [importer, `import { v } from ${JSON.stringify(specifier)}\n`],
        ...TARGETS.map((target): [string, string] => [
          target,
          "export const v = 1\n",
        ]),
      ]);
      const loaded = loadProject(memoryHost(files), "", [importer], undefined);
      assert(loaded.ok, `${where(seed, step)} ${JSON.stringify(loaded)}`);
      const names = [...loaded.value.modules.keys()].sort();
      const wellFormed = (specifier.startsWith("./") ||
        specifier.startsWith("../")) && specifier.endsWith(".eff");
      const target = wellFormed ? stackResolve(importer, specifier) : undefined;
      const outcome = !wellFormed
        ? "bad form"
        : target === undefined
        ? "outside root"
        : files.has(target)
        ? "resolved"
        : "missing file";
      const expectedNames = outcome === "resolved"
        ? [importer, target].sort()
        : [importer];
      const message = `${where(seed, step)} ${importer} imports ${specifier}`;
      assertEquals(
        names,
        expectedNames.map((path) => moduleNameOf(path ?? "")),
        message,
      );
      assertEquals(
        loaded.value.diagnostics.length,
        outcome === "resolved" ? 0 : 1,
        message,
      );
      bump(tally, outcome);
    }
  }
  assertEquals(sortedTally(tally), {
    "bad form": 597,
    "missing file": 405,
    "outside root": 257,
    resolved: 341,
  });
});

function reaches(
  graph: readonly (readonly number[])[],
  from: number,
): Set<number> {
  const seen = new Set<number>();
  const pending = [...graph[from]];
  while (pending.length > 0) {
    const node = pending.pop() ?? 0;
    if (seen.has(node)) continue;
    seen.add(node);
    pending.push(...graph[node]);
  }
  return seen;
}

Deno.test("BP2-05.L5: a generated import graph loads with its edges and cycles", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 40; step++) {
      const kind = randomPick(random, IMPORT_GRAPH_KINDS);
      const graph = randomImportGraph(random, kind, 8);
      const paths = randomNodePaths(random, graph.length);
      const files = importGraphFiles(graph, paths);
      const loaded = loadProject(memoryHost(files), "", paths, undefined);
      assert(loaded.ok, `${where(seed, step)} ${JSON.stringify(loaded)}`);
      const project = loaded.value;
      const message = `${where(seed, step)} ${kind} ${JSON.stringify(graph)}`;
      assertEquals(
        project.diagnostics.map((d) => d.code),
        project.diagnostics.map(() => "module/003"),
        message,
      );
      graph.forEach((targets, node) => {
        assertEquals(
          project.graph.get(moduleNameOf(paths[node])),
          [...new Set(targets.map((t) => moduleNameOf(paths[t])))].sort(),
          `${message} node ${node}`,
        );
      });
      assertEquals(
        [...project.cyclic].sort(),
        graph
          .map((_, node) => node)
          .filter((node) => reaches(graph, node).has(node))
          .map((node) => moduleNameOf(paths[node]))
          .sort(),
        message,
      );
      assertEquals(
        project.diagnostics.length > 0,
        project.cyclic.size > 0,
        message,
      );
      bump(tally, `${kind} ${project.cyclic.size > 0 ? "cyclic" : "acyclic"}`);
    }
  }
  assertEquals(sortedTally(tally), {
    "chain acyclic": 60,
    "cycle cyclic": 88,
    "dag acyclic": 90,
    "random acyclic": 17,
    "random cyclic": 65,
  });
});
