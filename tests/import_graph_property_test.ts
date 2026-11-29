// Import-graph laws over seeded generated projects, tested on seeds and not
// proved.
//
// L1: linking a generated graph (chains, rings, DAGs, random graphs) gives a
// module order that lists each import before its importer outside a cycle and
// equals the flattened `stronglyConnectedComponents` of the sorted module
// names. `checkProject` reports one `module/003` for each cyclic component
// with the member names in sorted order (a self-import also gives
// `declaration/001` in its own module), the diagnostics are sorted and unique,
// and `blocked` holds exactly the members of the cyclic components.
// The cyclic components come from a closure matrix that the test builds, not
// from `stronglyConnectedComponents`. Two long cases (a chain and a ring of
// 10000 modules) check that linking does not overflow the stack.
// L2: for each acyclic graph, `reachableModules` equals a brute-force closure
// and the module order of the analysis is topological.
// L3: for each payload of a generated project with chained imports, each type,
// error, and service identity that the payload mentions is declared in the
// same payload. The test collects the identities with its own walk of the JSON
// payload.
// L4: the lowered result of each module is the same JSON for four insertion
// orders of the files and the entries, and `lowerProject` lists each import
// before its importer outside a cycle.
//
// `loadProject`, `stronglyConnectedComponents`, `reachableModules`, and
// `moduleNameOf` are not exported by an entry point, so this file imports them
// from their own modules.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  checkProject,
  compareText,
  lowerProject,
  memoryHost,
  normalizeDiagnostics,
} from "../src/core/frontend.ts";
import { stronglyConnectedComponents } from "../src/core/graph.ts";
import { reachableModules } from "../src/core/interface.ts";
import { moduleNameOf, relativeSpecifier } from "../src/core/paths.ts";
import { loadProject } from "../src/core/project.ts";
import {
  IMPORT_GRAPH_KINDS,
  importGraphFiles,
  nodeExport,
  type ProjectFiles,
  randomImportGraph,
  randomNodePaths,
} from "./support/file_trees.ts";
import { allFiles, generateProject } from "./support/generate.ts";
import { type Digraph, randomPick, shuffle } from "./support/random_values.ts";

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

/**
 * The files of an import graph that check and lower when no import cycle
 * blocks them: each module declares a type and exports one constant of it.
 */
function typedGraphFiles(
  graph: Digraph,
  paths: readonly string[],
): ProjectFiles {
  const files: ProjectFiles = new Map([["effektive.json", "{}"]]);
  graph.forEach((targets, node) => {
    const imports = [...new Set(targets)].map((target) =>
      `import { ${nodeExport(target)} } from ${
        JSON.stringify(relativeSpecifier(paths[node], paths[target]))
      }\n`
    );
    files.set(
      paths[node],
      `${imports.join("")}export type I = int\n` +
        `export const ${nodeExport(node)} = (): I => ${node}\n`,
    );
  });
  return files;
}

/** The model: `reach[i][j]` is true when one or more edges lead from i to j. */
function closure(graph: Digraph): boolean[][] {
  const size = graph.length;
  const reach = graph.map((targets) => {
    const row = Array.from({ length: size }, () => false);
    for (const target of targets) row[target] = true;
    return row;
  });
  for (let via = 0; via < size; via++) {
    for (let from = 0; from < size; from++) {
      for (let to = 0; to < size; to++) {
        if (reach[from][via] && reach[via][to]) reach[from][to] = true;
      }
    }
  }
  return reach;
}

/** The node lists of the cyclic components: nodes that reach themselves, grouped by mutual reach. */
function cyclicComponents(reach: boolean[][]): number[][] {
  const components: number[][] = [];
  const placed = new Set<number>();
  reach.forEach((row, node) => {
    if (!row[node] || placed.has(node)) return;
    const members = reach.map((_, other) => other).filter((other) =>
      other === node || (reach[node][other] && reach[other][node])
    );
    members.forEach((member) => placed.add(member));
    components.push(members);
  });
  return components;
}

function cycleMessage(names: readonly string[]): string {
  return names.length === 1
    ? `${names[0]} imports itself`
    : `import cycle: ${names.join(" -> ")} -> ${names[0]}`;
}

Deno.test("BP2-41.L1: linking orders modules and reports one module/003 for each cyclic component", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 30; step++) {
      const kind = randomPick(random, IMPORT_GRAPH_KINDS);
      const graph = randomImportGraph(random, kind, 7);
      const paths = randomNodePaths(random, graph.length);
      const names = paths.map(moduleNameOf);
      const message = `${where(seed, step)} ${kind} ${JSON.stringify(graph)}`;
      const checked = checkProject(
        memoryHost(typedGraphFiles(graph, paths)),
        "",
        paths,
      );
      assert(checked.ok, `${message} ${JSON.stringify(checked)}`);
      const project = checked.value.analysis.project;
      const reach = closure(graph);
      const components = cyclicComponents(reach);

      // The order lists every module once, and each import before its importer.
      assertEquals(
        [...project.order].sort(compareText),
        [...names].sort(compareText),
        message,
      );
      graph.forEach((targets, from) => {
        for (const to of targets) {
          if (reach[to][from]) continue;
          assert(
            project.order.indexOf(names[to]) <
              project.order.indexOf(names[from]),
            `${message} ${names[to]} must come before ${names[from]}`,
          );
        }
      });
      // The order is the flattened components of the sorted module names.
      const sortedNames = [...names].sort(compareText);
      const edges = sortedNames.map((name) =>
        [
          ...new Set(graph[names.indexOf(name)].map((target) =>
            sortedNames.indexOf(names[target])
          )),
        ].sort((a, b) =>
          a - b
        )
      );
      assertEquals(
        stronglyConnectedComponents(sortedNames.length, edges).flat().map((
          index,
        ) => sortedNames[index]),
        project.order,
        message,
      );

      // One module/003 for each cyclic component. A self-import also declares
      // its own name twice, so a self-loop module has declaration/001 too.
      const expected = components
        .map((members) =>
          cycleMessage(members.map((n) => names[n]).sort(compareText))
        )
        .sort(compareText);
      const reported = checked.value.diagnostics;
      const cycleReports = reported.filter((d) => d.code === "module/003");
      const selfLoopPaths = graph.flatMap((targets, node) =>
        targets.includes(node) ? [paths[node]] : []
      );
      assertEquals(
        cycleReports.map((d) => d.message).sort(compareText),
        expected,
        message,
      );
      for (const diagnostic of reported) {
        if (diagnostic.code === "module/003") continue;
        assertEquals(diagnostic.code, "declaration/001", message);
        assert(selfLoopPaths.includes(diagnostic.span.source), message);
      }
      assertEquals(reported, normalizeDiagnostics(reported), message);
      assertEquals(
        new Set(reported.map((d) => JSON.stringify(d))).size,
        reported.length,
        message,
      );
      for (const diagnostic of cycleReports) {
        const members = components.find((c) =>
          diagnostic.message ===
            cycleMessage(c.map((n) => names[n]).sort(compareText))
        ) ?? [];
        assert(
          members.some((n) => paths[n] === diagnostic.span.source),
          `${message} ${diagnostic.span.source} is not a member of ${diagnostic.message}`,
        );
      }

      // Every member of a cyclic component is blocked, by the count of the
      // diagnostics that name its file or by 1, and does not lower.
      const cyclicNodes = components.flat().sort((a, b) =>
        compareText(names[a], names[b])
      );
      assertEquals(
        [...checked.value.blocked].sort(([a], [b]) => compareText(a, b)),
        cyclicNodes.map((node) => [
          names[node],
          Math.max(
            1,
            reported.filter((d) => d.span.source === paths[node]).length,
          ),
        ]),
        message,
      );
      const lowered = lowerProject(checked.value);
      for (const node of cyclicNodes) {
        assertEquals(lowered.get(names[node])?.ok, false, `${message} ${node}`);
      }
      bump(tally, `${kind} ${components.length > 0 ? "cyclic" : "acyclic"}`);
      bump(tally, `module/003 ${cycleReports.length}`);
      bump(tally, `declaration/001 ${reported.length - cycleReports.length}`);
    }
  }
  assertEquals(sortedTally(tally), EXPECTED_L1);
});

const EXPECTED_L1: Tally = {
  "chain acyclic": 55,
  "cycle cyclic": 63,
  "dag acyclic": 65,
  "declaration/001 0": 192,
  "declaration/001 1": 26,
  "declaration/001 2": 16,
  "declaration/001 3": 4,
  "declaration/001 4": 2,
  "module/003 0": 132,
  "module/003 1": 87,
  "module/003 2": 18,
  "module/003 3": 3,
  "random acyclic": 12,
  "random cyclic": 45,
};

const LONG_CHAIN = 10_000;

function longFiles(ring: boolean): ProjectFiles {
  const files: ProjectFiles = new Map([["effektive.json", "{}"]]);
  for (let node = 0; node < LONG_CHAIN; node++) {
    const next = ring ? (node + 1) % LONG_CHAIN : node + 1;
    const imports = next < LONG_CHAIN
      ? `import { v } from "./m${next}.eff"\n`
      : "";
    files.set(`m${node}.eff`, `${imports}export const v = 1\n`);
  }
  return files;
}

Deno.test("BP2-41.L1: a chain of 10000 modules links with each import before its importer", () => {
  const loaded = loadProject(
    memoryHost(longFiles(false)),
    "",
    ["m0.eff"],
    undefined,
  );
  assert(loaded.ok);
  const project = loaded.value;
  assertEquals(project.diagnostics, []);
  assertEquals(project.cyclic.size, 0);
  assertEquals(project.order.length, LONG_CHAIN);
  assertEquals(project.order[0], `m${LONG_CHAIN - 1}`);
  assertEquals(project.order[1], `m${LONG_CHAIN - 2}`);
  assertEquals(project.order[LONG_CHAIN - 1], "m0");
});

Deno.test("BP2-41.L1: a ring of 10000 modules links as one cyclic component", () => {
  const loaded = loadProject(
    memoryHost(longFiles(true)),
    "",
    ["m0.eff"],
    undefined,
  );
  assert(loaded.ok);
  const project = loaded.value;
  assertEquals(project.diagnostics.map((d) => d.code), ["module/003"]);
  assertEquals(project.cyclic.size, LONG_CHAIN);
  assertEquals(project.order.length, LONG_CHAIN);
  assertEquals(project.order[0], "m0");
  assertEquals(project.order[1], "m1");
  assertEquals(project.order[2], "m10");
});

Deno.test("BP2-41.L2: reachableModules equals a brute-force closure on acyclic graphs", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 30; step++) {
      const kind = randomPick(random, IMPORT_GRAPH_KINDS);
      const graph = randomImportGraph(random, kind, 7);
      const reach = closure(graph);
      if (graph.length === 0) {
        bump(tally, `${kind} empty`);
        continue;
      }
      if (reach.some((row, node) => row[node])) {
        bump(tally, `${kind} cyclic, skipped`);
        continue;
      }
      const paths = randomNodePaths(random, graph.length);
      const names = paths.map(moduleNameOf);
      const message = `${where(seed, step)} ${kind} ${JSON.stringify(graph)}`;
      const checked = checkProject(
        memoryHost(importGraphFiles(graph, paths)),
        "",
        paths,
      );
      assert(checked.ok, `${message} ${JSON.stringify(checked)}`);
      const analysis = checked.value.analysis;
      graph.forEach((_, node) => {
        assertEquals(
          reachableModules(analysis, names[node]),
          names.filter((_, other) => reach[node][other]).sort(compareText),
          `${message} node ${node}`,
        );
      });
      const order = analysis.project.order;
      graph.forEach((targets, from) => {
        for (const to of targets) {
          assert(
            order.indexOf(names[to]) < order.indexOf(names[from]),
            `${message} ${names[to]} must come before ${names[from]}`,
          );
        }
      });
      assertEquals([...analysis.resolutions.keys()], order, message);
      assertEquals([...checked.value.modules.keys()], order, message);
      bump(tally, `${kind} acyclic`);
    }
  }
  assertEquals(sortedTally(tally), EXPECTED_L2);
});

const EXPECTED_L2: Tally = {
  "chain acyclic": 63,
  "cycle cyclic, skipped": 60,
  "dag acyclic": 70,
  "random acyclic": 4,
  "random cyclic, skipped": 39,
  "random empty": 4,
};

/** The type, error, and service identities that a JSON payload mentions. */
function mentionedIds(value: unknown, ids: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) mentionedIds(item, ids);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record: Record<string, unknown> = { ...value };
  if (record.kind === "named" && typeof record.id === "string") {
    ids.add(record.id);
  }
  for (const [key, child] of Object.entries(record)) {
    if (key === "failures" && Array.isArray(child)) {
      for (const failure of child) {
        if (typeof failure === "string") ids.add(failure);
      }
    } else if (
      (key === "requirements" || key === "provides" ||
        key === "decodeRequirements" || key === "encodeRequirements") &&
      Array.isArray(child)
    ) {
      for (const capability of child) {
        if (typeof capability !== "string") continue;
        const hash = capability.indexOf("#");
        const dot = capability.indexOf(".", hash);
        ids.add(`service:${capability.slice("cap:".length, dot)}`);
      }
    } else {
      mentionedIds(child, ids);
    }
  }
}

const GENERATED_SIZES = [8, 30, 70, 130] as const;

Deno.test("BP2-41.L3: each identity that a payload mentions is declared in the payload", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    for (const declarations of GENERATED_SIZES) {
      const generated = generateProject({ declarations, seed });
      const entries = [...generated.sources.keys()].filter((path) =>
        path.endsWith(".eff") || path.endsWith(".effi")
      );
      const message = `seed ${seed} declarations ${declarations}`;
      const checked = checkProject(
        memoryHost(allFiles(generated)),
        "",
        entries,
      );
      assert(checked.ok, `${message} ${JSON.stringify(checked)}`);
      assertEquals(checked.value.diagnostics, [], message);
      for (const [name, module] of checked.value.modules) {
        assert(module.interface.ok, `${message} ${name}`);
        const payload = module.interface.value.payload;
        const declared = new Set<string>([
          ...payload.types.map((d) => d.id),
          ...payload.errors.map((d) => d.id),
          ...payload.services.map((d) => d.id),
        ]);
        const mentioned = new Set<string>();
        mentionedIds([
          payload.values,
          payload.types,
          payload.errors,
          payload.services,
        ], mentioned);
        assertEquals(
          [...mentioned].filter((id) => !declared.has(id)).sort(),
          [],
          `${message} ${name}`,
        );
        const foreign = [...declared].some((id) =>
          id.slice(id.indexOf(":") + 1, id.indexOf("#")) !== name
        );
        bump(
          tally,
          foreign
            ? "payload with foreign declarations"
            : "own declarations only",
        );
        bump(
          tally,
          mentioned.size > 0
            ? "payload that mentions ids"
            : "payload without ids",
        );
      }
    }
  }
  assertEquals(sortedTally(tally), EXPECTED_L3);
});

const EXPECTED_L3: Tally = {
  "own declarations only": 32,
  "payload that mentions ids": 152,
  "payload with foreign declarations": 120,
};

Deno.test("BP2-41.L4: the lowered modules do not depend on the insertion order of the files", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 12; step++) {
      const kind = randomPick(random, IMPORT_GRAPH_KINDS);
      const graph = randomImportGraph(random, kind, 6);
      if (graph.length === 0) {
        bump(tally, `${kind} empty`);
        continue;
      }
      const paths = randomNodePaths(random, graph.length);
      const files = typedGraphFiles(graph, paths);
      const message = `${where(seed, step)} ${kind} ${JSON.stringify(graph)}`;
      const names = paths.map(moduleNameOf);
      const reach = closure(graph);
      const lowerIn = (order: readonly string[]): Map<string, string> => {
        const ordered: ProjectFiles = new Map([
          ["effektive.json", "{}"],
          ...order.map((path): [string, string] => [
            path,
            files.get(path) ?? "",
          ]),
        ]);
        const checked = checkProject(memoryHost(ordered), "", order);
        assert(checked.ok, `${message} ${JSON.stringify(checked)}`);
        const lowered = lowerProject(checked.value);
        const listed = [...lowered.keys()];
        graph.forEach((targets, from) => {
          for (const to of targets) {
            if (reach[to][from]) continue;
            assert(
              listed.indexOf(names[to]) < listed.indexOf(names[from]),
              `${message} ${names[from]} lowers before its import ${names[to]}`,
            );
          }
        });
        for (const result of lowered.values()) {
          bump(tally, result.ok ? "lowered module" : "blocked module");
        }
        return new Map(
          [...lowered].map(([name, result]) => [name, JSON.stringify(result)]),
        );
      };
      const baseline = lowerIn(paths);
      const orders = [
        [...paths].reverse(),
        shuffle(random, paths),
        shuffle(random, paths),
      ];
      for (const order of orders) {
        const other = lowerIn(order);
        assertEquals(
          [...other.keys()].sort(compareText),
          [...baseline.keys()].sort(compareText),
          message,
        );
        for (const [name, text] of baseline) {
          assertEquals(
            other.get(name),
            text,
            `${message} module ${name} order ${JSON.stringify(order)}`,
          );
        }
      }
      bump(tally, `${kind} graph`);
    }
  }
  assertEquals(sortedTally(tally), EXPECTED_L4);
});

const EXPECTED_L4: Tally = {
  "blocked module": 432,
  "chain graph": 22,
  "cycle graph": 21,
  "dag graph": 27,
  "lowered module": 852,
  "random empty": 5,
  "random graph": 21,
};
