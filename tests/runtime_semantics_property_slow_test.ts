// A property test of the run-time semantics of emitted programs. Each law
// builds one program for each seed, compiles it once, and runs it in one
// subprocess. The seeds come from a literal table, and the test asserts
// literal counts of each outcome.
//
// L1: an emitted decoder of a refined type accepts a value exactly when the
//     source predicate holds, and a checked program returns only values that
//     satisfy the predicate (BP-A10, BP-O40, IV-F48).
// L2: the emitted coalesce of a nullable match returns the same result as the
//     source match, also for undefined (BP-A41).
// L3: each `_tag` that a run raises is in the inferred failure set (IV-F64).
// L4: a fold runs its operands in source order, and a factory expression that
//     the source writes once runs once (BP-B26, BP-N02).

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { lowerProject, Program } from "../src/core/frontend.ts";
import { checkProject, emitProject, memoryHost } from "../src/core/mod.ts";
import { compileStrictTarget, runStrictTarget } from "./target_helpers.ts";
import {
  type Assignment,
  compareIntegers,
  DOMAIN,
  type IntExpression,
  isAcceptedClause,
  printSourcePredicate,
  type SourcePredicate,
  sourcePredicate,
} from "./support/predicate_gen.ts";
import {
  randomBelow,
  randomBetween,
  randomChance,
  randomPick,
} from "./support/random_values.ts";

type Random = () => number;

/** The diagnostics of a one-module project, and its lowered function failures. */
function checkModule(source: string): {
  readonly diagnostics: readonly string[];
  readonly failures: ReadonlyMap<string, readonly string[]>;
} {
  const updated = Program("").update({
    set: new Map([["effektive.json", "{}"], ["main.eff", source]]),
  });
  assert(updated.ok, "the project has no valid configuration");
  const failures = new Map<string, readonly string[]>();
  const lowered = updated.value.lowered("main");
  if (lowered !== undefined && lowered.ok) {
    for (const declaration of lowered.value.declarations) {
      if (declaration.kind === "function") {
        failures.set(
          declaration.name,
          declaration.type.effects.failures.map((id) => id.split("#")[1]),
        );
      }
    }
  }
  return {
    diagnostics: updated.value.diagnostics.map((item) =>
      `${item.code} ${item.message}`
    ),
    failures: failures,
  };
}

/** The diagnostics of the checker alone, without the validator. */
function checkerDiagnostics(source: string): readonly string[] {
  const project = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(project.ok, JSON.stringify(project));
  return project.value.diagnostics.map((item) =>
    `${item.code} ${item.message}`
  );
}

/**
 * Checks, lowers, and emits `source` as the one module `main.eff` without the
 * validator, as the default build does, and returns the parsed output of `run`.
 * A program that the checker accepted reaches the run even when the validator
 * would reject it.
 */
async function compileUnvalidated(
  source: string,
  run: string,
): Promise<unknown> {
  const project = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(project.ok, JSON.stringify(project));
  assertEquals(project.value.diagnostics, []);
  const lowered = lowerProject(project.value);
  const emitted = emitProject(lowered);
  return JSON.parse(
    await runStrictTarget(emitted, run, "effektive-runtime-l1-"),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringRecord(value: unknown): Record<string, string> {
  assert(isRecord(value), "the output is not an object");
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    assert(typeof item === "string", `${key} is not a string`);
    result[key] = item;
  }
  return result;
}

function tally(counts: Map<string, number>, key: string, by = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + by);
}

function sortedCounts(counts: Map<string, number>): [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// ------------------------------------------------ L1: refined type decoders

function evaluateInt(expression: IntExpression, row: Assignment): number {
  switch (expression.kind) {
    case "literal":
      return expression.value;
    case "field":
      return row[expression.name];
    case "paren":
      return evaluateInt(expression.operand, row);
    case "negate":
      return -evaluateInt(expression.operand, row);
    case "add":
      return evaluateInt(expression.left, row) +
        evaluateInt(expression.right, row);
    case "subtract":
      return evaluateInt(expression.left, row) -
        evaluateInt(expression.right, row);
  }
}

/** The truth of a source clause on a row: the independent model of the emitted predicate. */
function holds(clause: SourcePredicate, row: Assignment): boolean {
  switch (clause.kind) {
    case "boolean":
      return clause.value;
    case "compare":
      return compareIntegers(
        clause.operator,
        BigInt(evaluateInt(clause.left, row)),
        BigInt(evaluateInt(clause.right, row)),
      );
    case "and":
      return holds(clause.left, row) && holds(clause.right, row);
    case "or":
      return holds(clause.left, row) || holds(clause.right, row);
  }
}

type Clause = { readonly tree: SourcePredicate; readonly text: string };

/** A clause that the refinement checker accepts, that has no literal, and that some row satisfies and some row violates. */
function drawClause(random: Random): Clause {
  for (;;) {
    const tree = sourcePredicate(random, 2);
    const text = printSourcePredicate(tree);
    if (
      isAcceptedClause(tree) && !/true|false/.test(text) &&
      DOMAIN.some((row) => holds(tree, row)) &&
      DOMAIN.some((row) => !holds(tree, row))
    ) return { tree, text };
  }
}

const TAUTOLOGY: Clause = {
  tree: {
    kind: "compare",
    left: { kind: "field", name: "x" },
    operator: ">=",
    right: { kind: "field", name: "x" },
  },
  text: "n.x >= n.x",
};

type Tree = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly kids: readonly Tree[];
};

const treeHolds = (clause: SourcePredicate, tree: Tree): boolean =>
  holds(clause, tree) && tree.kids.every((kid) => treeHolds(clause, kid));

/** A tree of depth up to `depth`. Each node satisfies the clause with a high chance. */
function drawTree(random: Random, clause: Clause, depth: number): Tree {
  const good = DOMAIN.filter((row) => holds(clause.tree, row));
  const node = randomChance(random, 0.8)
    ? randomPick(random, good)
    : randomPick(random, DOMAIN);
  const count = depth === 0 ? 0 : randomBelow(random, 3);
  const kids: Tree[] = [];
  for (let index = 0; index < count; index++) {
    kids.push(drawTree(random, clause, depth - 1));
  }
  return { x: node.x, y: node.y, z: node.z, kids };
}

const L1_HEAD = `export type Int = int
export type Row = { x: Int, y: Int, z: Int }
export error Stop = {}
`;

const rowOf = "{ x: n.x, y: n.y, z: n.z }";

function typesOf(k: number, clause: Clause): string {
  return `export type G${k} = { x: Int, y: Int, z: Int } where (n) => ${clause.text}
export type B${k} = { e: G${k} | Stop }
export type T${k} = { x: Int, y: Int, z: Int, kids: T${k}[] } where (n) => ${clause.text}
export const sch${k}: Schema<T${k}> = schema()
`;
}

function decodersOf(k: number): string {
  return `export const decG${k} = (input): G${k} fails SchemaError ~> input
export const decU${k} = (input): G${k} | Stop fails SchemaError ~> input
export const decB${k} = (input): B${k} fails SchemaError ~> input
export const decT${k} = (raw: unknown): T${k} fails SchemaError ~> schemaDecode(sch${k}, raw)
`;
}

type Builder = {
  readonly name: string;
  readonly box: boolean;
  readonly guarded: boolean;
  readonly source: string;
};

function buildersOf(k: number, clause: Clause): readonly Builder[] {
  return [
    {
      name: `unG${k}`,
      box: false,
      guarded: false,
      source: `export const unG${k} = (n: Row): G${k} | Stop => (${rowOf})\n`,
    },
    {
      name: `grG${k}`,
      box: false,
      guarded: true,
      source:
        `export const grG${k} = (n: Row): G${k} | Stop => if (${clause.text}) { ${rowOf} } else { Stop({}) }\n`,
    },
    {
      name: `unB${k}`,
      box: true,
      guarded: false,
      source: `export const unB${k} = (n: Row): B${k} => ({ e: ${rowOf} })\n`,
    },
    {
      name: `grB${k}`,
      box: true,
      guarded: true,
      source:
        `export const grB${k} = (n: Row): B${k} => if (${clause.text}) { { e: ${rowOf} } } else { { e: Stop({}) } }\n`,
    },
  ];
}

const L1_SCRIPT = (
  trees: readonly Tree[],
  names: {
    readonly rows: readonly string[];
    readonly boxes: readonly string[];
    readonly trees: readonly string[];
    readonly builders: readonly { name: string; box: boolean }[];
  },
) => `
import { Effect, Exit } from "effect";
import * as M from "./main.ts";

const mod: Record<string, unknown> = { ...M };
const call = (name: string): ((input: unknown) => unknown) => {
  const fn = mod[name];
  if (typeof fn !== "function") throw new Error("missing " + name);
  return (input) => fn(input);
};
const rows = ${JSON.stringify(DOMAIN)};
const trees: readonly unknown[] = ${JSON.stringify(trees)};
const accepts = async (name: string, input: unknown): Promise<string> => {
  const job = call(name)(input);
  if (!Effect.isEffect(job)) throw new Error(name + " is not an effect");
  const exit = await Effect.runPromiseExit(job as Effect.Effect<unknown, unknown>);
  return Exit.isSuccess(exit) ? "1" : "0";
};
const out: Record<string, string> = {};
for (const name of ${JSON.stringify(names.rows)}) {
  let bits = "";
  for (const row of rows) bits += await accepts(name, row);
  out[name] = bits;
}
for (const name of ${JSON.stringify(names.boxes)}) {
  let bits = "";
  for (const row of rows) bits += await accepts(name, { e: row });
  out[name] = bits;
}
for (const name of ${JSON.stringify(names.trees)}) {
  let bits = "";
  for (const tree of trees) bits += await accepts(name, tree);
  out[name] = bits;
}
const encode = (value: unknown, box: boolean): string => {
  const item = box ? (value as { e: unknown }).e : value;
  if (item instanceof M.Stop) return "S";
  const record = item as { x: number, y: number, z: number };
  return record.x + "," + record.y + "," + record.z;
};
for (const entry of ${JSON.stringify(names.builders)}) {
  const parts: string[] = [];
  for (const row of rows) {
    const made = call(entry.name)(row);
    parts.push(encode(made, entry.box));
  }
  out[entry.name] = parts.join(";");
}
console.log(JSON.stringify(out));
`;

const L1_SEEDS = [3, 17] as const;
const PREDICATES_PER_SEED = 5;
const TREES_PER_SEED = 24;

Deno.test("BP2-32.L1: refined decoders accept exactly the values of the predicate, and checked programs return only such values", async () => {
  const counts = new Map<string, number>();
  for (const seed of L1_SEEDS) {
    const random = makeRandom(seed);
    const clauses = [TAUTOLOGY];
    while (clauses.length < PREDICATES_PER_SEED + 1) {
      clauses.push(drawClause(random));
    }
    const trees: Tree[] = [];
    for (let index = 0; index < TREES_PER_SEED; index++) {
      trees.push(
        drawTree(random, clauses[1 + index % PREDICATES_PER_SEED], 2),
      );
    }
    let program = L1_HEAD;
    const accepted: Builder[] = [];
    clauses.forEach((clause, k) => {
      const prelude = L1_HEAD + typesOf(k, clause);
      const decoders = decodersOf(k);
      const result = checkerDiagnostics(prelude + decoders);
      assertEquals(
        result,
        [],
        `seed ${seed} predicate ${k}: ${clause.text}`,
      );
      program += typesOf(k, clause) + decoders;
      for (const builder of buildersOf(k, clause)) {
        const verdict = checkerDiagnostics(prelude + builder.source);
        const label = `${builder.guarded ? "guarded" : "unguarded"}-${
          builder.box ? "box" : "union"
        }`;
        if (verdict.length === 0) {
          tally(counts, `${label} accepted`);
          accepted.push(builder);
          program += builder.source;
        } else {
          assertEquals(
            verdict,
            [
              `type-mismatch/013 the record does not prove the required refinement G${k}`,
            ],
            `seed ${seed} builder ${builder.name}`,
          );
          tally(counts, `${label} rejected`);
        }
      }
    });
    const names = {
      rows: clauses.flatMap((_, k) => [`decG${k}`, `decU${k}`]),
      boxes: clauses.map((_, k) => `decB${k}`),
      trees: clauses.map((_, k) => `decT${k}`),
      builders: accepted.map((b) => ({ name: b.name, box: b.box })),
    };
    const out = stringRecord(
      await compileUnvalidated(program, L1_SCRIPT(trees, names)),
    );
    clauses.forEach((clause, k) => {
      const expectedRows = DOMAIN.map((row) =>
        holds(clause.tree, row) ? "1" : "0"
      )
        .join("");
      for (const name of [`decG${k}`, `decU${k}`, `decB${k}`]) {
        assertEquals(
          out[name],
          expectedRows,
          `seed ${seed} ${name} where ${clause.text}`,
        );
        tally(
          counts,
          "row accepted",
          [...out[name]].filter((c) => c === "1").length,
        );
        tally(
          counts,
          "row rejected",
          [...out[name]].filter((c) => c === "0").length,
        );
      }
      const expectedTrees = trees.map((tree) =>
        treeHolds(clause.tree, tree) ? "1" : "0"
      )
        .join("");
      assertEquals(
        out[`decT${k}`],
        expectedTrees,
        `seed ${seed} decT${k} where ${clause.text}`,
      );
      tally(
        counts,
        "tree accepted",
        [...out[`decT${k}`]].filter((c) => c === "1").length,
      );
      tally(
        counts,
        "tree rejected",
        [...out[`decT${k}`]].filter((c) => c === "0").length,
      );
    });
    for (const builder of accepted) {
      const k = Number(builder.name.slice(builder.name.search(/\d/)));
      const clause = clauses[k];
      const parts = out[builder.name].split(";");
      assertEquals(parts.length, DOMAIN.length, `seed ${seed} ${builder.name}`);
      parts.forEach((part, index) => {
        const row = DOMAIN[index];
        const where = `seed ${seed} ${builder.name} row ${JSON.stringify(row)}`;
        if (part === "S") {
          assert(
            builder.guarded && !holds(clause.tree, row),
            `${where}: Stop for a row that satisfies the predicate`,
          );
          tally(counts, "builder stop");
          return;
        }
        assertEquals(part, `${row.x},${row.y},${row.z}`, where);
        assert(
          holds(clause.tree, row),
          `${where}: the returned value breaks ${clause.text}`,
        );
        tally(counts, "builder value");
      });
    }
  }
  assertEquals(Object.fromEntries(sortedCounts(counts)), {
    "builder stop": 4038,
    "builder value": 5566,
    "guarded-box accepted": 12,
    "guarded-union accepted": 12,
    "row accepted": 6291,
    "row rejected": 6057,
    "tree accepted": 132,
    "tree rejected": 156,
    "unguarded-box accepted": 2,
    "unguarded-box rejected": 10,
    "unguarded-union accepted": 2,
    "unguarded-union rejected": 10,
  });
});

// ------------------------------------------------ L2: structural equality

const L2_SEEDS = [7, 23] as const;

const L2_SOURCE = `type Int = int
type Text = string
type Flag = boolean
export type Pair = { a: Int, b: Text, c?: Int }
export tagged type Circle = { r: Int }
export tagged type Square = { s: Int }
export type Shape = Circle | Square
export type Nested = { shape: Shape, items: Option<Pair>[] }

export const eqPair = (x: Pair, y: Pair): Flag => x === y
export const nePair = (x: Pair, y: Pair): Flag => x !== y
export const eqNested = (x: Nested, y: Nested): Flag => x === y
export const neNested = (x: Nested, y: Nested): Flag => x !== y
`;

Deno.test("BP2-32.L2: emitted Equal.equals matches structural value equality for composite data", async () => {
  const counts = new Map<string, number>();
  for (const seed of L2_SEEDS) {
    const random = makeRandom(seed);
    const pairs: Array<{
      readonly a: number;
      readonly b: string;
      readonly c?: number;
    }> = [];
    for (let i = 0; i < 6; i++) {
      const a = randomBetween(random, 0, 2);
      const b = randomPick(random, ["x", "y"]);
      const hasC = random() < 0.5;
      pairs.push(hasC ? { a, b, c: randomBetween(random, 0, 1) } : { a, b });
    }
    const cases: Array<readonly [number, number]> = [];
    for (let i = 0; i < pairs.length; i++) {
      for (let j = 0; j < pairs.length; j++) {
        cases.push([i, j]);
      }
    }
    const pairJson = JSON.stringify(pairs);
    const script = `
import { Option } from "effect";
import * as M from "./main.ts";
const pairs: ReadonlyArray<M.Pair> = ${pairJson};
const same = (x: Record<string, unknown>, y: Record<string, unknown>) =>
  Object.keys(x).length === Object.keys(y).length &&
  Object.keys(x).every((k) => Object.hasOwn(y, k) && x[k] === y[k]);
const out: Array<{ eq: boolean; ne: boolean; expected: boolean }> = [];
for (const [i, j] of ${
      JSON.stringify(cases)
    } as ReadonlyArray<readonly [number, number]>) {
  const pi = pairs[i]!;
  const pj = pairs[j]!;
  const left: M.Pair = pi.c === undefined ? { a: pi.a, b: pi.b } : { a: pi.a, b: pi.b, c: pi.c };
  const right: M.Pair = pj.c === undefined
    ? { b: pj.b, a: pj.a }
    : { c: pj.c, b: pj.b, a: pj.a };
  const eq = M.eqPair(left, right);
  const ne = M.nePair(left, right);
  const expected = same(left, right);
  out.push({ eq, ne, expected });
}
const first = pairs[0]!;
const n1 = { shape: { _tag: "main#Circle" as const, r: 3 }, items: [Option.some(first), Option.none()] };
const n2 = { shape: { _tag: "main#Circle" as const, r: 3 }, items: [Option.some({ ...first }), Option.none()] };
const n3 = { shape: { _tag: "main#Square" as const, s: 3 }, items: [Option.some(first), Option.none()] };
console.log(JSON.stringify({
  pairs: out,
  nestedSame: M.eqNested(n1, n2) && !M.neNested(n1, n2),
  nestedDiff: !M.eqNested(n1, n3) && M.neNested(n1, n3),
}));
`;
    const output = await compileStrictTarget(
      { "effektive.json": "{}", "main.eff": L2_SOURCE },
      ["main.eff"],
      script,
      "effektive-runtime-l2-",
    );
    const actual = JSON.parse(output) as {
      pairs: Array<{ eq: boolean; ne: boolean; expected: boolean }>;
      nestedSame: boolean;
      nestedDiff: boolean;
    };
    assert(actual.nestedSame, `seed ${seed} nestedSame`);
    assert(actual.nestedDiff, `seed ${seed} nestedDiff`);
    for (const row of actual.pairs) {
      assertEquals(row.eq, row.expected, `seed ${seed} eq`);
      assertEquals(row.ne, !row.expected, `seed ${seed} ne`);
      tally(counts, row.expected ? "equal" : "unequal");
    }
  }
  assert(
    (counts.get("equal") ?? 0) > 0 && (counts.get("unequal") ?? 0) > 0,
    JSON.stringify([...counts]),
  );
});

// ------------------------------------------------ L3: raised tags are in the inferred set

const ERRORS = ["E0", "E1", "E2", "E3"] as const;
const COMPARISONS = ["<", "<=", "===", "!==", ">=", ">"] as const;
const L3_SEEDS = [5, 29] as const;
const L3_FUNCTIONS = 12;

const L3_HEAD = `export type Int = int
${ERRORS.map((name) => `export error ${name} = {}`).join("\n")}
`;

/** A body expression of `n`, and the failures that the generator expects from it. */
type Body = { readonly text: string; readonly raises: ReadonlySet<string> };

function union(...sets: ReadonlySet<string>[]): Set<string> {
  return new Set(sets.flatMap((set) => [...set]));
}

function condition(random: Random): string {
  return `n ${randomPick(random, COMPARISONS)} ${randomBetween(random, -3, 3)}`;
}

function drawBody(
  random: Random,
  depth: number,
  known: ReadonlyMap<string, readonly string[]>,
): Body {
  const callable = [...known.keys()];
  const roll = depth === 0 ? randomBelow(random, 3) : randomBelow(random, 10);
  if (roll === 0 || (roll < 3 && callable.length === 0)) {
    return { text: String(randomBetween(random, 0, 50)), raises: new Set() };
  }
  if (roll < 3) {
    const name = randomPick(random, callable);
    return { text: `${name}(n)`, raises: new Set(known.get(name)) };
  }
  if (roll < 6) {
    const tag = randomPick(random, ERRORS);
    const rest = drawBody(random, depth - 1, known);
    return {
      text: `if (${
        condition(random)
      }) { fail(${tag}({})) } else { ${rest.text} }`,
      raises: union(new Set([tag]), rest.raises),
    };
  }
  if (roll === 6) {
    const left = drawBody(random, depth - 1, known);
    const right = drawBody(random, depth - 1, known);
    return {
      text: `${left.text} + ${right.text}`,
      raises: union(left.raises, right.raises),
    };
  }
  if (roll === 7) {
    const left = drawBody(random, depth - 1, known);
    const right = drawBody(random, depth - 1, known);
    return {
      text: `if (${condition(random)}) { ${left.text} } else { ${right.text} }`,
      raises: union(left.raises, right.raises),
    };
  }
  const inner = drawBody(random, depth - 1, known);
  const handled = [...inner.raises].filter(() => randomChance(random, 0.6));
  if (handled.length === 0) return inner;
  let raises = new Set(
    [...inner.raises].filter((tag) => !handled.includes(tag)),
  );
  const arms = handled.map((tag) => {
    const kind = randomBelow(random, 3);
    if (kind === 0 || (kind === 2 && callable.length === 0)) {
      return `${tag}(_) => ${randomBetween(random, 0, 50)}`;
    }
    if (kind === 1) {
      const other = randomPick(random, ERRORS);
      raises = union(raises, new Set([other]));
      return `${tag}(_) => fail(${other}({}))`;
    }
    const name = randomPick(random, callable);
    raises = union(raises, new Set(known.get(name)));
    return `${tag}(_) => ${name}(n)`;
  });
  return {
    text: `try { ${inner.text} } catch { ${arms.join(", ")} }`,
    raises,
  };
}

const L3_SCRIPT = (names: readonly string[], inputs: readonly number[]) => `
import { Cause, Effect, Exit, Result } from "effect";
import * as M from "./main.ts";

const mod: Record<string, unknown> = { ...M };
const out: Record<string, string[]> = {};
for (const name of ${JSON.stringify(names)}) {
  const fn = mod[name];
  if (typeof fn !== "function") throw new Error("missing " + name);
  const results: string[] = [];
  for (const n of ${JSON.stringify(inputs)}) {
    const job: unknown = fn(n);
    if (!Effect.isEffect(job)) {
      results.push("ok");
      continue;
    }
    const exit = await Effect.runPromiseExit(job as Effect.Effect<unknown, unknown>);
    if (Exit.isSuccess(exit)) {
      results.push("ok");
      continue;
    }
    const found = Cause.findError(exit.cause);
    const error = Result.isSuccess(found) ? found.success : undefined;
    const tag = typeof error === "object" && error !== null && "_tag" in error ? String(error._tag).slice(String(error._tag).indexOf("#") + 1) : "defect";
    results.push(tag);
  }
  out[name] = results;
}
console.log(JSON.stringify(out));
`;

Deno.test("BP2-32.L3: each failure tag that a run raises is in the inferred failure set", async () => {
  const counts = new Map<string, number>();
  for (const seed of L3_SEEDS) {
    const random = makeRandom(seed);
    let program = L3_HEAD;
    const known = new Map<string, readonly string[]>();
    for (let index = 0; known.size < L3_FUNCTIONS; index++) {
      const name = `f${index}`;
      const body = drawBody(random, 3, known);
      const candidate = `export const ${name} = (n: Int): Int ${
        body.raises.size > 0 || body.text.includes("try {") ? "~>" : "=>"
      } ${body.text}\n`;
      const checked = checkModule(program + candidate);
      assertEquals(checked.diagnostics, [], `seed ${seed} ${candidate}`);
      program += candidate;
      if (candidate.includes("try {")) tally(counts, "function with try");
      known.set(name, checked.failures.get(name) ?? []);
    }
    const inputs = Array.from(
      { length: 14 },
      () => randomBetween(random, -6, 6),
    );
    const names = [...known.keys()];
    const out = JSON.parse(
      await compileStrictTarget(
        { "main.eff": program },
        ["main.eff"],
        L3_SCRIPT(names, inputs),
        "effektive-runtime-l3-",
      ),
    );
    assert(isRecord(out), "the output is not an object");
    for (const name of names) {
      const set = known.get(name) ?? [];
      const results = out[name];
      assert(Array.isArray(results), `${name} has no results`);
      assertEquals(results.length, inputs.length, `seed ${seed} ${name}`);
      tally(counts, set.length === 0 ? "closed function" : "open function");
      for (const [index, result] of results.entries()) {
        const where = `seed ${seed} ${name}(${inputs[index]}) in {${set}}`;
        if (result === "ok") {
          tally(counts, "returned");
          continue;
        }
        assert(result !== "defect", `${where}: a defect, not a typed failure`);
        assert(
          typeof result === "string" && set.includes(result),
          `${where}: raised ${result}\n${program}`,
        );
        tally(counts, "raised");
      }
    }
  }
  assertEquals(Object.fromEntries(sortedCounts(counts)), {
    "closed function": 7,
    "function with try": 5,
    "open function": 17,
    raised: 188,
    returned: 148,
  });
});

// ------------------------------------------------ L4: operand order of fold and evaluation count of a factory

const XS_FORMS = ["param", "literal", "call"] as const;
const INIT_FORMS = ["literal", "pure", "call"] as const;
const STEP_FORMS = ["closure", "call"] as const;

const FOLD_SEEDS = [13, 41] as const;
const FOLDS_PER_SEED = 24;

type Fold = {
  readonly name: string;
  readonly definitions: string;
  readonly text: string;
  /** The log entries that the run of the fold records, in source order. */
  readonly trace: readonly string[];
  readonly expected: number;
};

const numeral = (value: number): string =>
  value < 0 ? `(${value})` : `${value}`;

function drawFold(random: Random, index: number): Fold {
  const xsForm = randomPick(random, XS_FORMS);
  const initForm = randomPick(random, INIT_FORMS);
  const stepForm = randomPick(random, STEP_FORMS);
  const list = Array.from(
    { length: randomBetween(random, 1, 4) },
    () => randomBetween(random, -9, 9),
  );
  const start = randomBetween(random, -9, 9);
  const written = numeral(start);
  const weight = randomBetween(random, 1, 3);
  const trace: string[] = [];
  let definitions = "";
  let xs = "xs";
  if (xsForm === "literal") xs = `[${list.map(numeral).join(", ")}]`;
  if (xsForm === "call") {
    xs = `getXs${index}()`;
    trace.push(`xs${index}`);
    definitions +=
      `const getXs${index} = (): Int[] with Log.log ~> { Log.log("xs${index}"); [${
        list.map(numeral).join(", ")
      }] }\n`;
  }
  let init = written;
  if (initForm === "pure") init = `${written} + 1`;
  if (initForm === "call") {
    init = `getInit${index}()`;
    trace.push(`init${index}`);
    definitions +=
      `const getInit${index} = (): Int with Log.log ~> { Log.log("init${index}"); ${written} }\n`;
  }
  let step = `(acc, x) => acc + x * ${weight}`;
  if (stepForm === "call") {
    step = `getStep${index}()`;
    trace.push(`step${index}`);
    definitions +=
      `const getStep${index} = (): ((acc: Int, x: Int) => Int) with Log.log ~> {
  Log.log("step${index}")
  (acc, x) => acc + x * ${weight}
}\n`;
  }
  const given = [1, 2, 3];
  const values = xsForm === "param" ? given : list;
  return {
    name: `fold${index}`,
    definitions,
    text: `export const fold${index} = (xs: Int[]): Int with Log.log ~>
  fold(${xs}, ${init}, ${step})\n`,
    trace,
    expected: (initForm === "pure" ? start + 1 : start) +
      weight * values.reduce((sum, item) => sum + item, 0),
  };
}

Deno.test("BP2-32.L4: a fold records xs, then init, then step", async () => {
  const counts = new Map<string, number>();
  for (const seed of FOLD_SEEDS) {
    const random = makeRandom(seed);
    const folds = Array.from(
      { length: FOLDS_PER_SEED },
      (_, index) => drawFold(random, index),
    );
    const program = `type Int = int
type Text = string
service Log { log(msg: Text): void }
${folds.map((fold) => fold.definitions).join("")}${
      folds.map((fold) => fold.text).join("")
    }`;
    const script = `
import { Effect, Layer } from "effect";
import * as M from "./main.ts";
import { Log } from "./main.ts";

const mod: Record<string, unknown> = { ...M };
let events: string[] = [];
const live = Layer.succeed(Log)({
  log: (msg) => Effect.sync(() => { events.push(msg); }),
});
const out: Record<string, { events: string[], value: unknown }> = {};
for (const name of ${JSON.stringify(folds.map((fold) => fold.name))}) {
  const fn = mod[name];
  if (typeof fn !== "function") throw new Error("missing " + name);
  events = [];
  const job: Effect.Effect<unknown, never, never> = fn([1, 2, 3]).pipe(Effect.provide(live));
  const value = await Effect.runPromise(job);
  out[name] = { events, value };
}
console.log(JSON.stringify(out));
`;
    const out = JSON.parse(
      await compileStrictTarget(
        { "main.eff": program },
        ["main.eff"],
        script,
        "effektive-runtime-l4-",
      ),
    );
    assert(isRecord(out), "the output is not an object");
    for (const fold of folds) {
      assertEquals(
        out[fold.name],
        { events: fold.trace, value: fold.expected },
        `seed ${seed} ${fold.name}`,
      );
      tally(counts, `${fold.trace.length} logged operands`);
    }
  }
  assertEquals(Object.fromEntries(sortedCounts(counts)), {
    "0 logged operands": 13,
    "1 logged operands": 18,
    "2 logged operands": 14,
    "3 logged operands": 3,
  });
});

type Slot = {
  readonly form: string;
  readonly definition: (name: string, calls: number) => string;
  /** The source of the run of the function `name` with probe `probe` and the call count `calls`. */
  readonly run: (name: string, calls: number) => string;
  /** The value of one call of the produced callback, as the factory computes it. */
  readonly value: (base: number, calls: number) => unknown;
};

const FACTORY_HEAD = `type Int = int
type Probe = { n: Int }
const make = (p: Probe): () => Int => {
  const y = p.n + 1
  () => y
}
const mk1 = (p: Probe): (k: Int) => Int => {
  const y = p.n + 1
  (k: Int) => y + k
}
const apply2 = (cb: () ~> Int): Int ~> cb() + cb()
const apply3 = (cb: () ~> Int): Int ~> cb() + cb() + cb()
type Holder = { f: () ~> Int }
`;

const SLOTS: readonly Slot[] = [
  {
    form: "result",
    definition: (name) =>
      `export const ${name} = (p: Probe): () ~> Int => make(p)\n`,
    run: (name, calls) =>
      `const cb = M.${name}(probe); const values: unknown[] = []; for (let i = 0; i < ${calls}; i++) values.push(await Effect.runPromise(cb()));`,
    value: (base, calls) => Array.from({ length: calls }, () => base + 1),
  },
  {
    form: "field",
    definition: (name) =>
      `export const ${name} = (p: Probe): Holder => ({ f: make(p) })\n`,
    run: (name, calls) =>
      `const holder = M.${name}(probe); const values: unknown[] = []; for (let i = 0; i < ${calls}; i++) values.push(await Effect.runPromise(holder.f()));`,
    value: (base, calls) => Array.from({ length: calls }, () => base + 1),
  },
  {
    form: "argument",
    definition: (name, calls) =>
      `export const ${name} = (p: Probe): Int ~> apply${
        Math.min(Math.max(calls, 2), 3)
      }(make(p))\n`,
    run: (name) => `const values = await Effect.runPromise(M.${name}(probe));`,
    value: (base, calls) => (base + 1) * Math.min(Math.max(calls, 2), 3),
  },
  {
    form: "binding",
    definition: (name) =>
      `export const ${name} = (p: Probe): Int ~> {
  const cb: () ~> Int = make(p)
  cb() + cb()
}\n`,
    run: (name) => `const values = await Effect.runPromise(M.${name}(probe));`,
    value: (base) => (base + 1) * 2,
  },
  {
    form: "branch",
    definition: (name) =>
      `export const ${name} = (p: Probe, b: Int): () ~> Int => if (b > 0) { make(p) } else { make(p) }\n`,
    run: (name, calls) =>
      `const cb = M.${name}(probe, 1); const values: unknown[] = []; for (let i = 0; i < ${calls}; i++) values.push(await Effect.runPromise(cb()));`,
    value: (base, calls) => Array.from({ length: calls }, () => base + 1),
  },
  {
    form: "traverse",
    definition: (name) =>
      `export const ${name} = (p: Probe, items: Int[]): Int[] ~> map(items, mk1(p), { concurrency: 1 })\n`,
    run: (name, calls) =>
      `const values = await Effect.runPromise(M.${name}(probe, [${
        Array.from({ length: calls }, (_, i) => i).join(", ")
      }]));`,
    value: (base, calls) =>
      Array.from({ length: calls }, (_, i) => base + 1 + i),
  },
];

const FACTORY_SEEDS = [19, 37] as const;
const FACTORIES_PER_SEED = 18;

Deno.test("BP2-32.L4: a factory expression that the source writes once runs once", async () => {
  const counts = new Map<string, number>();
  for (const seed of FACTORY_SEEDS) {
    const random = makeRandom(seed);
    type Case = {
      readonly name: string;
      readonly slot: Slot;
      readonly calls: number;
      readonly base: number;
    };
    const cases: Case[] = [];
    for (let index = 0; index < FACTORIES_PER_SEED; index++) {
      cases.push({
        name: `g${index}`,
        slot: randomPick(random, SLOTS),
        calls: randomBetween(random, 2, 4),
        base: randomBetween(random, 1, 99),
      });
    }
    const program = FACTORY_HEAD +
      cases.map((item) => item.slot.definition(item.name, item.calls)).join("");
    const script = `
import { Effect } from "effect";
import * as M from "./main.ts";

const out: Record<string, { reads: number, values: unknown }> = {};
${
      cases.map((item) =>
        `{
  let reads = 0;
  const probe = { get n() { reads++; return ${item.base}; } };
  ${item.slot.run(item.name, item.calls)}
  out[${JSON.stringify(item.name)}] = { reads, values };
}`
      ).join("\n")
    }
console.log(JSON.stringify(out));
`;
    const out = JSON.parse(
      await compileStrictTarget(
        { "main.eff": program },
        ["main.eff"],
        script,
        "effektive-runtime-l4-factory-",
      ),
    );
    assert(isRecord(out), "the output is not an object");
    for (const item of cases) {
      assertEquals(
        out[item.name],
        { reads: 1, values: item.slot.value(item.base, item.calls) },
        `seed ${seed} ${item.name} (${item.slot.form}, ${item.calls} calls)`,
      );
      tally(counts, item.slot.form);
    }
  }
  assertEquals(Object.fromEntries(sortedCounts(counts)), {
    argument: 2,
    binding: 9,
    branch: 5,
    field: 8,
    result: 4,
    traverse: 8,
  });
});
