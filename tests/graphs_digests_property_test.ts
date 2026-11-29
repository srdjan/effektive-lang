// Property tests for graphs, canonical JSON, and digests. Four laws, each
// tested on seeds and not proved: `stronglyConnectedComponents` and `isCycle`
// equal a closure of the edges; `checkInitialization` reports one `module/004`
// for each cycle that holds a constant, for each node order; `canonicalJson`
// and `canonicalJsonIndented` ignore key order and `undefined` keys, and parse
// back to the input; and `sha256Hex` equals the Web Crypto digest.
//
// Edge rule of `checkInitialization` that the oracle models: a node lists the
// ids that it references, a reference to a function is an edge like any other,
// and a cycle is reported only when one member is a constant. A cycle of
// functions only is allowed, and a reference to an id outside the nodes is
// dropped. The test does not model how the checker collects `references`
// (`check_project.ts`).

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { sha256Hex } from "../src/core/frontend.ts";
import {
  canonicalJson,
  canonicalJsonIndented,
} from "../src/core/content_id.ts";
import { isCycle, stronglyConnectedComponents } from "../src/core/graph.ts";
import {
  checkInitialization,
  referenceEdges,
} from "../src/core/initialization.ts";
import {
  type Digraph,
  type JsonValue,
  randomBelow,
  randomChance,
  randomDigraph,
  randomJson,
  randomPick,
  randomText,
  shuffle,
} from "./support/random_values.ts";

type Counts = Map<string, number>;

function tally(counts: Counts, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The closure of an edge list: `reach[i][j]` is true when a path of one or more edges leads from i to j. */
function reachability(edges: Digraph): boolean[][] {
  const size = edges.length;
  const reach = Array.from({ length: size }, () => Array(size).fill(false));
  edges.forEach((targets, from) => {
    for (const to of targets) reach[from][to] = true;
  });
  for (let k = 0; k < size; k++) {
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) {
        if (reach[i][k] && reach[k][j]) reach[i][j] = true;
      }
    }
  }
  return reach;
}

// ------------------------------------------------------------------- BP2-26.L1

const GRAPH_SEEDS = [3, 7, 19, 31, 47, 53, 71, 97] as const;
const GRAPH_CASES = 100;

Deno.test("BP2-26.L1: components partition the nodes, callees come first, members reach each other, and isCycle equals the closure", () => {
  const counts: Counts = new Map();
  for (const seed of GRAPH_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < GRAPH_CASES; step++) {
      const edges = randomDigraph(random, 10);
      const size = edges.length;
      const where = `seed ${seed}, step ${step}, edges ${
        JSON.stringify(edges)
      }`;
      const components = stronglyConnectedComponents(size, edges);
      const reach = reachability(edges);

      // Partition: each node once, and each component in ascending order.
      const listed = components.flat().toSorted((a, b) => a - b);
      assertEquals(
        listed,
        Array.from({ length: size }, (_, node) => node),
        `${where}: components ${
          JSON.stringify(components)
        } do not partition the nodes`,
      );
      for (const component of components) {
        assertEquals(
          component,
          component.toSorted((a, b) => a - b),
          `${where}: component ${JSON.stringify(component)} is not ascending`,
        );
      }

      const at: number[] = Array(size).fill(-1);
      components.forEach((component, position) => {
        for (const node of component) at[node] = position;
      });

      for (let i = 0; i < size; i++) {
        for (let j = 0; j < size; j++) {
          if (i === j) continue;
          // The same component exactly when each reaches the other.
          assertEquals(
            at[i] === at[j],
            reach[i][j] && reach[j][i],
            `${where}: nodes ${i} and ${j}, components ${
              JSON.stringify(components)
            }`,
          );
          // A component comes after each component that it reaches.
          if (reach[i][j] && at[i] !== at[j]) {
            assert(
              at[j] < at[i],
              `${where}: node ${i} reaches node ${j}, but its component comes first in ${
                JSON.stringify(components)
              }`,
            );
          }
        }
      }

      for (const component of components) {
        const expected = reach[component[0]][component[0]];
        assertEquals(
          isCycle(component, edges),
          expected,
          `${where}: isCycle of ${JSON.stringify(component)}`,
        );
        if (component.length > 1) tally(counts, "multi-node cycle");
        else if (expected) tally(counts, "self-loop");
        else tally(counts, "acyclic node");
        if (
          component.length === 1 && edges[component[0]].length > 1 &&
          !expected
        ) tally(counts, "acyclic node with several targets");
      }
      tally(counts, size === 0 ? "empty graph" : "graph");
    }
  }
  assertEquals(sorted(counts), [
    ["acyclic node", 2046],
    ["acyclic node with several targets", 569],
    ["empty graph", 77],
    ["graph", 723],
    ["multi-node cycle", 368],
    ["self-loop", 632],
  ]);
});

// ------------------------------------------------------------------- BP2-26.L2

const INITIALIZATION_SEEDS = [2, 5, 11, 29, 43, 59, 67, 83] as const;
const INITIALIZATION_CASES = 100;

type NodeKind = "function" | "constant";
type ValueName = `value:m#${string}`;
interface RefNode {
  readonly id: ValueName;
  readonly kind: NodeKind;
  readonly references: readonly ValueName[];
}

const OUTSIDE: ValueName = "value:m#outside";

function nodeId(index: number): ValueName {
  return `value:m#n${index}`;
}

/** A reference graph: kinds, references with repeats and an outside id, in a random order. */
function randomReferenceGraph(random: () => number): readonly RefNode[] {
  const edges = randomDigraph(random, 8);
  return edges.map((targets, index) => {
    const references = targets.map(nodeId);
    if (references.length > 0 && randomChance(random, 0.3)) {
      references.push(references[0]);
    }
    if (randomChance(random, 0.3)) references.push(OUTSIDE);
    return {
      id: nodeId(index),
      kind: randomChance(random, 0.5) ? "constant" : "function",
      references: shuffle(random, references),
    };
  });
}

interface ExpectedCycle {
  readonly message: string;
  readonly start: number;
  readonly related: readonly number[];
}

/** The cycles that hold a constant, found by a closure. A node at position `p` has the name span start `10 * p`. */
function expectedCycles(nodes: readonly RefNode[]): {
  readonly cycles: readonly ExpectedCycle[];
  readonly functionOnly: number;
} {
  const position = new Map(nodes.map((node, index) => [node.id, index]));
  const edges = nodes.map((node) =>
    node.references.flatMap((id) => {
      const target = position.get(id);
      return target === undefined ? [] : [target];
    })
  );
  const reach = reachability(edges);
  const seen = new Set<number>();
  const cycles: ExpectedCycle[] = [];
  let functionOnly = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (!reach[i][i] || seen.has(i)) continue;
    const members = nodes.flatMap((_, j) =>
      j === i || (reach[i][j] && reach[j][i]) ? [j] : []
    );
    for (const member of members) seen.add(member);
    const first = members.find((m) => nodes[m].kind === "constant");
    if (first === undefined) {
      functionOnly++;
      continue;
    }
    const names = [...members, members[0]].map((m) =>
      nodes[m].id.slice("value:m#".length)
    );
    cycles.push({
      message: `module initialization cycle: ${names.join(" -> ")}`,
      start: 10 * first,
      related: members.filter((m) => m !== first).map((m) => 10 * m),
    });
  }
  return { cycles, functionOnly };
}

function actualCycles(nodes: readonly RefNode[]): readonly ExpectedCycle[] {
  const diagnostics = checkInitialization(nodes.map((node, index) => ({
    ...node,
    nameSpan: { source: "m.eff", start: 10 * index, end: 10 * index + 1 },
  })));
  for (const diagnostic of diagnostics) {
    assertEquals(diagnostic.code, "module/004");
  }
  return diagnostics.map((d) => ({
    message: d.message,
    start: d.span.start,
    related: (d.related ?? []).map((r) => r.span.start),
  }));
}

/** The member names of a cycle message, in sorted order. */
function memberKey(message: string): string {
  const loop = message.slice("module initialization cycle: ".length);
  return loop.split(" -> ").slice(0, -1).toSorted().join(",");
}

Deno.test("BP2-26.L2: checkInitialization reports each cycle that holds a constant, for each node order, and referenceEdges drops outside ids", () => {
  const counts: Counts = new Map();
  for (const seed of INITIALIZATION_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < INITIALIZATION_CASES; step++) {
      const nodes = randomReferenceGraph(random);
      const where = `seed ${seed}, step ${step}, nodes ${
        JSON.stringify(nodes)
      }`;
      const expected = expectedCycles(nodes);
      assertEquals(
        actualCycles(nodes),
        expected.cycles,
        `${where}: identity order`,
      );

      // `referenceEdges`: sorted positions, no repeats, no outside id.
      const position = new Map(nodes.map((node, index) => [node.id, index]));
      assertEquals(
        referenceEdges(nodes),
        nodes.map((node) =>
          [
            ...new Set(node.references.flatMap((id) => {
              const target = position.get(id);
              return target === undefined ? [] : [target];
            })),
          ].sort((a, b) => a - b)
        ),
        `${where}: referenceEdges`,
      );

      // The set of reported cycles does not depend on the node order.
      const permuted = shuffle(random, nodes);
      const permutedExpected = expectedCycles(permuted);
      const permutedActual = actualCycles(permuted);
      assertEquals(
        permutedActual,
        permutedExpected.cycles,
        `${where}: permuted order ${permuted.map((n) => n.id).join(" ")}`,
      );
      assertEquals(
        permutedActual.map((c) => memberKey(c.message)).toSorted(),
        expected.cycles.map((c) => memberKey(c.message)).toSorted(),
        `${where}: permuted order ${
          permuted.map((n) => n.id).join(" ")
        } changes the cycles`,
      );

      tally(counts, nodes.length === 0 ? "empty" : "graph");
      if (expected.cycles.length > 0) tally(counts, "cycle reported");
      if (expected.cycles.length > 1) tally(counts, "several cycles");
      if (expected.functionOnly > 0) tally(counts, "function-only cycle");
      if (nodes.some((n) => n.references.includes(OUTSIDE))) {
        tally(counts, "outside id");
      }
    }
  }
  assertEquals(sorted(counts), [
    ["cycle reported", 487],
    ["empty", 92],
    ["function-only cycle", 275],
    ["graph", 708],
    ["outside id", 518],
    ["several cycles", 126],
  ]);
});

// ------------------------------------------------------------------- BP2-26.L3

const JSON_SEEDS = [1, 4, 9, 16, 25, 36, 49, 64] as const;
const JSON_CASES = 100;

/** The same value with each object's keys in a random order and extra keys with `undefined` values. */
function rebuild(
  random: () => number,
  value: JsonValue,
  extras: Counts,
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => rebuild(random, item, extras));
  }
  if (typeof value === "object" && value !== null) {
    const entries: [string, unknown][] = Object.entries(value).map((
      [key, item],
    ) => [key, rebuild(random, item, extras)]);
    const extraCount = randomBelow(random, 3);
    for (let i = 0; i < extraCount; i++) {
      entries.push([`~extra${i}`, undefined]);
      tally(extras, "extra key");
    }
    return Object.fromEntries(shuffle(random, entries));
  }
  return value;
}

/** The text without white space outside string literals. */
function withoutWhitespace(text: string): string {
  let result = "";
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      result += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      result += char;
    } else if (char !== " " && char !== "\n") result += char;
  }
  return result;
}

/** An object with one to three entries, so that each case has keys to reorder. */
function wrapped(random: () => number): JsonValue {
  const entries: [string, JsonValue][] = [];
  const count = 1 + randomBelow(random, 3);
  for (let i = 0; i < count; i++) {
    entries.push([randomText(random, 3), randomJson(random, 3)]);
  }
  return Object.fromEntries(entries);
}

function hasContainer(value: JsonValue): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "object" && value !== null &&
    Object.keys(value).length > 0;
}

Deno.test("BP2-26.L3: canonical JSON ignores key order and undefined keys, parses back to the input, and the indented text equals the compact text without white space", () => {
  const counts: Counts = new Map();
  for (const seed of JSON_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < JSON_CASES; step++) {
      const value = randomChance(random, 0.25)
        ? randomJson(random, 3)
        : wrapped(random);
      const rebuilt = rebuild(random, value, counts);
      const where = `seed ${seed}, step ${step}, value ${
        JSON.stringify(value)
      }`;
      const compact = canonicalJson(value);
      const indented = canonicalJsonIndented(value);
      assertEquals(canonicalJson(rebuilt), compact, `${where}: compact`);
      assertEquals(
        canonicalJsonIndented(rebuilt),
        indented,
        `${where}: indented`,
      );
      assertEquals(JSON.parse(compact), value, `${where}: parse compact`);
      assertEquals(JSON.parse(indented), value, `${where}: parse indented`);
      assertEquals(
        withoutWhitespace(indented),
        compact,
        `${where}: indented without white space`,
      );
      if (hasContainer(value)) {
        assertNotEquals(indented, compact, `${where}: indentation`);
        tally(counts, "container");
      } else tally(counts, "scalar or empty");
    }
  }
  assertEquals(sorted(counts), [
    ["container", 648],
    ["extra key", 1029],
    ["scalar or empty", 152],
  ]);
});

// ------------------------------------------------------------------- BP2-26.L4

const DIGEST_SEEDS = [6, 12, 24, 48, 96, 192, 384, 768] as const;
const DIGEST_CASES = 50;
const BYTE_LENGTHS = [54, 55, 56, 57, 63, 64, 65, 119, 120, 128] as const;
const PIECES = ["a", "Z", "é", "€", "\u{1F600}", "\ud800", "\n"];

/** A string whose UTF-8 encoding has exactly `bytes` bytes. A lone surrogate encodes as three bytes. */
function textOfBytes(random: () => number, bytes: number): string {
  const encoder = new TextEncoder();
  let text = "";
  let length = 0;
  for (;;) {
    const piece = randomPick(random, PIECES);
    const size = encoder.encode(piece).length;
    if (length + size > bytes) break;
    text += piece;
    length += size;
  }
  return text + "a".repeat(bytes - length);
}

Deno.test("BP2-26.L4: sha256Hex equals the Web Crypto digest around the padding boundaries", async () => {
  const counts: Counts = new Map();
  for (const seed of DIGEST_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < DIGEST_CASES; step++) {
      const bytes = randomPick(random, BYTE_LENGTHS);
      const text = textOfBytes(random, bytes);
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
      );
      const expected = Array.from(
        digest,
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      assertEquals(
        sha256Hex(text),
        expected,
        `seed ${seed}, step ${step}, text ${JSON.stringify(text)}`,
      );
      tally(counts, `${bytes} bytes`);
      if (text.split("").some((c) => c.charCodeAt(0) > 127)) {
        tally(counts, "non-ASCII");
      }
    }
  }
  assertEquals(sorted(counts), [
    ["119 bytes", 38],
    ["120 bytes", 36],
    ["128 bytes", 47],
    ["54 bytes", 36],
    ["55 bytes", 30],
    ["56 bytes", 43],
    ["57 bytes", 40],
    ["63 bytes", 43],
    ["64 bytes", 49],
    ["65 bytes", 38],
    ["non-ASCII", 400],
  ]);
});
