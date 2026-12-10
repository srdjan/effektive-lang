// Property tests for recursive declarations and mode solving. Three laws:
// the checker, the validator, and a brute force cycle search agree on the
// guarded recursive type groups; `solveModeGroup` is a monotone loop that
// ends in a fixed point; and the solved modes and sets of a recursive group
// of functions do not depend on the order of the declarations.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import type { ErrorId, ModuleIR, ValueId } from "../src/core/ir.ts";
import { type Solved, solveModeGroup } from "../src/core/modes.ts";
import { isPendingMode } from "../src/core/signatures.ts";
import { checkRecursion } from "../src/core/validate/recursion_checks.ts";
import { createReport } from "../src/core/validate/report.ts";
import { buildWorld } from "../src/core/validate/world_table.ts";
import { permuteDeclarations, tokenize } from "./support/eff_program.ts";
import {
  CAPABILITIES,
  ERRORS,
  generateRecursionGraph,
  type RecursionBody,
  recursionDefinition,
  type RecursionNode,
  recursionSeedSource,
  recursionSource,
} from "./support/type_gen.ts";

const SEEDS = [11, 23, 37, 41, 59, 61, 73, 89] as const;

// ------------------------------------------------------------------- BP2-12.L1

type EdgeKind = "plain" | "guarded" | "union";
interface RawEdge {
  readonly from: number;
  readonly to: number;
  readonly kind: EdgeKind;
}

function edgesOf(body: RecursionBody): readonly {
  readonly target: string;
  readonly kind: EdgeKind;
}[] {
  if (body.kind === "record") {
    return body.fields.flatMap((f) =>
      f.form === "unknown" ? [] : [{
        target: f.target,
        kind: f.form === "required" ? "plain" as const : "guarded" as const,
      }]
    );
  }
  if (body.kind === "union") {
    return body.members.map((target) => ({ target, kind: "union" as const }));
  }
  return [{
    target: body.target,
    kind: body.wrap === "none" ? "plain" : "guarded",
  }];
}

function closure(
  size: number,
  edges: readonly [number, number][],
): boolean[][] {
  const reach = Array.from({ length: size }, () => Array(size).fill(false));
  for (const [from, to] of edges) reach[from][to] = true;
  for (let k = 0; k < size; k++) {
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) {
        if (reach[i][k] && reach[k][j]) reach[i][j] = true;
      }
    }
  }
  return reach;
}

/**
 * The brute force verdict of rule 11. A module is accepted when no group of
 * mutually reachable declarations has a cycle of aliases alone, a cycle with no
 * guard (an array, an `Option`, an optional field, or a union with a member
 * outside the group), or a data type that is not data-only.
 */
function oracleAccepts(nodes: readonly RecursionNode[]): boolean {
  const index = new Map(nodes.map((node, i) => [node.name, i]));
  const raw: RawEdge[] = nodes.flatMap((node, from) =>
    edgesOf(node.body).map((e) => ({
      from,
      to: index.get(e.target) ?? -1,
      kind: e.kind,
    }))
  );
  const size = nodes.length;
  const reach = closure(size, raw.map((e) => [e.from, e.to]));
  const same = (a: number, b: number) => reach[a][b] && reach[b][a];
  const guarded = (e: RawEdge): boolean => {
    if (e.kind !== "union") return e.kind === "guarded";
    const body = nodes[e.from].body;
    return body.kind === "union" &&
      body.members.some((m) => !same(e.from, index.get(m) ?? -1));
  };
  const unguarded = closure(
    size,
    raw.filter((e) => same(e.from, e.to) && !guarded(e)).map((
      e,
    ) => [e.from, e.to]),
  );
  const isAlias = (i: number) => nodes[i].body.kind !== "record";
  const aliasOnly = closure(
    size,
    raw.filter((e) => isAlias(e.from) && isAlias(e.to)).map((
      e,
    ) => [e.from, e.to]),
  );
  const hasUnknown = (i: number) => {
    const body = nodes[i].body;
    return body.kind === "record" &&
      body.fields.some((f) => f.form === "unknown");
  };
  return nodes.every((_, i) => {
    if (!reach[i][i]) return true;
    const reachesUnknown = nodes.some((_, j) =>
      (j === i || reach[i][j]) && hasUnknown(j)
    );
    return !unguarded[i][i] && !aliasOnly[i][i] && !reachesUnknown;
  });
}

function cyclic(nodes: readonly RecursionNode[]): boolean {
  const index = new Map(nodes.map((node, i) => [node.name, i]));
  const reach = closure(
    nodes.length,
    nodes.flatMap((node, from) =>
      edgesOf(node.body).map((e): [number, number] => [
        from,
        index.get(e.target) ?? -1,
      ])
    ),
  );
  return nodes.some((_, i) => reach[i][i]);
}

function checkerCodes(source: string): string[] {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": source }),
    "",
    ["m.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  return [...new Set(checked.value.diagnostics.map((d) => d.code))].sort();
}

function lowerSeed(source: string): ModuleIR {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": source }),
    "",
    ["m.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, [], source);
  const lowered = lowerProject(checked.value).get("m");
  assert(lowered?.ok === true, source);
  return structuredClone(lowered.value);
}

function forge(seed: ModuleIR, nodes: readonly RecursionNode[]): ModuleIR {
  const bodies = new Map(nodes.map((node) => [node.name, node.body]));
  return {
    ...seed,
    declarations: seed.declarations.map((d) => {
      const body = d.kind === "type" ? bodies.get(d.name) : undefined;
      return d.kind === "type" && body !== undefined
        ? { ...d, definition: recursionDefinition(body) }
        : d;
    }),
  };
}

function validatorReports(ir: ModuleIR): string[] {
  const report = createReport();
  checkRecursion({ world: buildWorld(ir), report }, ir);
  return [...new Set(report.items().map((d) => d.code))].sort();
}

Deno.test("BP2-12.L1: checker, validator, and cycle search agree on guarded recursive groups", () => {
  const counts = { accepted: 0, acyclic: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 20; step++) {
      const nodes = generateRecursionGraph(random);
      const source = recursionSource(nodes);
      const where = `seed ${seed} step ${step}:\n${source}`;
      const accepted = oracleAccepts(nodes);
      assertEquals(
        checkerCodes(source),
        accepted ? [] : ["declaration/007"],
        `checker, ${where}`,
      );
      const forged = forge(lowerSeed(recursionSeedSource(nodes)), nodes);
      assertEquals(
        validatorReports(forged),
        accepted ? [] : ["validation/002"],
        `validator, ${where}`,
      );
      if (!accepted) counts.rejected++;
      else if (cyclic(nodes)) counts.accepted++;
      else counts.acyclic++;
    }
  }
  assertEquals(counts, { accepted: 37, acyclic: 37, rejected: 86 });
});

// ------------------------------------------------------------------- BP2-12.L2

const PURE: Solved = { mode: "pure", failures: [], requirements: [] };

function sortedSet<T extends string>(items: readonly T[]): T[] {
  return [...new Set(items)].sort();
}

function joinSolved(a: Solved, b: Solved): Solved {
  return {
    mode: a.mode === "effect" || b.mode === "effect" ? "effect" : "pure",
    failures: sortedSet([...a.failures, ...b.failures]),
    requirements: sortedSet([...a.requirements, ...b.requirements]),
  };
}

function contains(big: Solved, small: Solved): boolean {
  return (big.mode === "effect" || small.mode === "pure") &&
    small.failures.every((e) => big.failures.includes(e)) &&
    small.requirements.every((c) => big.requirements.includes(c));
}

interface Member {
  readonly id: ValueId;
  readonly base: Solved;
  readonly deps: readonly ValueId[];
  /** The failures that this member handles from its callees. */
  readonly handled: readonly ErrorId[];
}

function randomSubset<T>(random: () => number, items: readonly T[]): T[] {
  return items.filter(() => random() < 0.4);
}

function generateMembers(random: () => number): Member[] {
  const size = 1 + Math.floor(random() * 6);
  const ids = Array.from({ length: size }, (_, i): ValueId => `value:m#f${i}`);
  return ids.map((id) => ({
    id,
    base: {
      mode: random() < 0.25 ? "effect" : "pure",
      failures: randomSubset(random, ERRORS),
      requirements: randomSubset(random, CAPABILITIES),
    },
    deps: randomSubset(random, ids),
    handled: randomSubset(random, ERRORS),
  }));
}

/** One monotone round: the base of a member, joined with the state of each callee. */
function roundOf(members: readonly Member[]) {
  return (assumed: ReadonlyMap<ValueId, Solved>) => {
    const computed = new Map(members.map((m) => {
      const state = m.deps.reduce((acc, dep): Solved => {
        const callee = assumed.get(dep) ?? PURE;
        return joinSolved(acc, {
          mode: callee.mode,
          failures: callee.failures.filter((e) => !m.handled.includes(e)),
          requirements: callee.requirements,
        });
      }, m.base);
      return [m.id, state] as const;
    }));
    return { results: undefined, computed };
  };
}

function leastFixedPoint(members: readonly Member[]): Map<ValueId, Solved> {
  const round = roundOf(members);
  let state = new Map(members.map((m) => [m.id, PURE] as const));
  for (let i = 0; i < 100; i++) {
    const computed = round(state).computed;
    const next = new Map(members.map((m) =>
      [
        m.id,
        joinSolved(state.get(m.id) ?? PURE, computed.get(m.id) ?? PURE),
      ] as const
    ));
    if (JSON.stringify([...next]) === JSON.stringify([...state])) return state;
    state = next;
  }
  throw new Error("the naive loop did not settle");
}

Deno.test("BP2-12.L2: solveModeGroup ends in the least fixed point through monotone rounds", () => {
  const counts = { settled: 0, capped: 0, rounds: 0, multiRound: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 40; step++) {
      const members = generateMembers(random);
      const where = `seed ${seed} step ${step}`;
      const ids = members.map((m) => m.id);
      const fixed = leastFixedPoint(members);
      for (const cap of [undefined, 1, 2, 3]) {
        const seen: ReadonlyMap<ValueId, Solved>[] = [];
        const round = roundOf(members);
        const result = solveModeGroup(ids, (assumed) => {
          seen[seen.length] = assumed;
          return round(assumed);
        }, cap);
        const label = `${where} cap ${cap}`;
        assertEquals(result.rounds, seen.length, label);
        assert(result.rounds <= (cap ?? 32), label);
        assertEquals(
          [...seen[0]].map(([, s]) => s),
          ids.map(() => PURE),
          `${label}: first state`,
        );
        seen.forEach((state, n) => {
          const next = seen[n + 1] ?? result.solved;
          for (const id of ids) {
            assert(
              contains(next.get(id) ?? PURE, state.get(id) ?? PURE),
              `${label}: round ${n} lost state of ${id}`,
            );
            assert(
              contains(fixed.get(id) ?? PURE, next.get(id) ?? PURE),
              `${label}: round ${n} passed the fixed point at ${id}`,
            );
          }
        });
        if (result.settled) {
          const after = round(result.solved).computed;
          for (const id of ids) {
            assertEquals(
              joinSolved(result.solved.get(id) ?? PURE, after.get(id) ?? PURE),
              result.solved.get(id),
              `${label}: ${id} is not a fixed point`,
            );
          }
          assertEquals(
            JSON.stringify([...result.solved]),
            JSON.stringify([...fixed]),
            `${label}: not the least fixed point`,
          );
        } else {
          assertEquals(result.rounds, cap, `${label}: unsettled below the cap`);
        }
        if (cap === undefined) {
          assert(result.settled, label);
          counts.settled++;
          if (result.rounds > 1) counts.multiRound++;
          counts.rounds += result.rounds;
        } else if (!result.settled) counts.capped++;
      }
    }
  }
  assertEquals(counts, {
    settled: 320,
    capped: 692,
    rounds: 1056,
    multiRound: 318,
  });
});

// ------------------------------------------------------------------- BP2-12.L3

const PRELUDE = `type Int = int
error Stop = { code: Int }
error Other = { code: Int }
service Clock { now(): Int fails Stop }
service Meter { read(): Int }
service Gate { open(): Int fails Other }
`;

interface Leaf {
  readonly text: string;
  readonly failures: readonly string[];
  readonly requirements: readonly string[];
}

const LEAVES: readonly Leaf[] = [
  { text: "0", failures: [], requirements: [] },
  { text: "Clock.now()", failures: ["Stop"], requirements: ["Clock.now"] },
  { text: "Meter.read()", failures: [], requirements: ["Meter.read"] },
  { text: "Gate.open()", failures: ["Other"], requirements: ["Gate.open"] },
];

/** Half of the draws are the pure leaf, so some groups stay pure. */
const LEAF_POOL: readonly Leaf[] = [
  LEAVES[0],
  LEAVES[0],
  LEAVES[0],
  ...LEAVES.slice(1),
];

interface Group {
  readonly text: string;
  /** The expected state of each member of the recursive group. */
  readonly mode: "pure" | "effect";
  readonly failures: readonly string[];
  readonly requirements: readonly string[];
  readonly size: number;
}

/**
 * A recursive group `g0..` where `g(i)` calls `g(i+1)` and one more member, and
 * each member has one leaf. Every member reaches the whole cycle, so each one
 * has the union of the leaf effects. `entry` calls `g0`, and `solo` calls a
 * helper that is not recursive.
 */
function generateGroup(random: () => number): Group {
  const size = 2 + Math.floor(random() * 3);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length)];
  const leaves = Array.from({ length: size }, () => pick(LEAF_POOL));
  const helper = pick(LEAVES);
  const clause = (fails: readonly string[], uses: readonly string[]): string =>
    ` fails ${fails.join(" | ") || "never"} with ${
      uses.join(" | ") || "never"
    }`;
  const all = {
    failures: sortedSet(leaves.flatMap((l) => l.failures)),
    requirements: sortedSet(leaves.flatMap((l) => l.requirements)),
  };
  const groupClause = clause(all.failures, all.requirements);
  const arrowOf = (leafTexts: readonly string[]): string =>
    leafTexts.some((text) => text !== "0") ? "~>" : "=>";
  const groupArrow = arrowOf(leaves.map((l) => l.text));
  const helperArrow = arrowOf([helper.text]);
  const members = leaves.map((leaf, i) => {
    const next = (i + 1) % size;
    const other = Math.floor(random() * size);
    const exported = i === 0 && random() < 0.5 ? "export " : "";
    return `${exported}const g${i} = (n: Int): Int${
      exported === "" ? "" : groupClause
    } ${groupArrow}\n  if (n === 0) { ${leaf.text} } else {\n    if (n === 1) { g${next}(n - 1) } else { g${other}(n - 1) }\n  }\n`;
  });
  const text =
    `${PRELUDE}${
      members.join("")
    }export const entry = (n: Int): Int${groupClause} ${groupArrow} g0(n)\n` +
    `const helper = (n: Int): Int ${helperArrow} ${helper.text}\n` +
    `export const solo = (n: Int): Int${
      clause(helper.failures, helper.requirements)
    } ${helperArrow} helper(n)\n`;
  return {
    text,
    mode: leaves.some((l) => l.text !== "0") ? "effect" : "pure",
    failures: sortedSet(leaves.flatMap((l) => l.failures)),
    requirements: sortedSet(leaves.flatMap((l) => l.requirements)),
    size,
  };
}

const shortName = (id: string): string => id.slice(id.indexOf("#") + 1);

function solvedOf(text: string) {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": text }),
    "",
    ["m.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  const module = checked.value.modules.get("m");
  assert(module !== undefined, text);
  const solved = [...module.solved].map(([id, s]) =>
    [shortName(id), {
      mode: s.mode,
      failures: s.failures.map(shortName),
      requirements: s.requirements.map(shortName),
    }] as const
  ).sort((a, b) => a[0] < b[0] ? -1 : 1);
  return { module, solved, diagnostics: checked.value.diagnostics };
}

Deno.test("BP2-12.L3: recursive groups solve the same modes and sets in each declaration order, with no pending mode", () => {
  const counts = { programs: 0, effect: 0, pure: 0, permuted: 0, pending: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 10; step++) {
      const group = generateGroup(random);
      const where = `seed ${seed} step ${step}:\n${group.text}`;
      const base = solvedOf(group.text);
      assertEquals(base.diagnostics.map((d) => d.code), [], where);
      const members = base.solved.filter(([name]) => /^g\d$/.test(name));
      assertEquals(members.length, group.size, where);
      for (const [name, state] of members) {
        assertEquals(
          state,
          {
            mode: group.mode,
            failures: group.failures,
            requirements: group.requirements,
          },
          `${name}, ${where}`,
        );
      }
      for (let round = 0; round < 3; round++) {
        const permuted = permuteDeclarations(tokenize(group.text), random);
        const found = solvedOf(permuted.text);
        assertEquals(
          found.diagnostics.map((d) => d.code),
          [],
          `${permuted.edit}, ${where}`,
        );
        assertEquals(found.solved, base.solved, `${permuted.edit}, ${where}`);
        if (permuted.text !== group.text) counts.permuted++;
      }
      const declared = base.module.declarations.values;
      assert(base.module.interface.ok, `interface, ${where}`);
      for (const signature of declared.values()) {
        if (
          signature.kind !== "function" || !signature.exported ||
          !isPendingMode(signature)
        ) continue;
        counts.pending++;
        assert(
          base.module.solved.has(signature.id),
          `${signature.id}, ${where}`,
        );
      }
      counts.programs++;
      counts[group.mode]++;
    }
  }
  assertEquals(counts, {
    programs: 80,
    effect: 71,
    pure: 9,
    permuted: 240,
    pending: 39,
  });
});

// Finding F8: two alias paths back to one union made `flattenUnion` double its
// work at each level, so the check ran for minutes and then threw.
Deno.test("BP2-12: a union alias with two alias paths back to itself gives declaration/007", () => {
  const source =
    "tagged type R1 = { v: int }\ntype A0 = R1 | A1 | A0\ntype A1 = A0\n";
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": source }),
    "",
    ["m.eff"],
  );
  assert(checked.ok);
  assertEquals(
    checked.value.diagnostics.map((d) => d.code),
    ["declaration/007"],
  );
});
