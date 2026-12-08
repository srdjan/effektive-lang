// Property tests for lowering, serialization, and emit determinism. Five laws,
// each tested on seeds and not proved.
//
// L1: lowering a checked project twice gives the same `serializeModule` text,
//     a serialize, parse, and serialize cycle gives the same text, and the
//     parsed value passes `validateModule`.
// L2: a fresh emit, a second fresh emit, a warm `TypeScriptOutputs` cache, a
//     delayed query of a retained revision, and a program that went through a
//     revision sequence give the same emitted modules.
// L3: a program with its builtin calls in a permuted order has the same builtin
//     instance ids and the same helper declarations, and two instance types
//     share an id exactly when their canonical texts are equal.
// L4: each set key of lowered IR holds a strictly increasing list, and a
//     reversed, repeating, or `NaN` set, or a non-finite number, gives the
//     exact path of the first violation in tree order.
// L5: the body table of a checked program has an info entry for each
//     expression node except the heads of resolved calls, and each accepted
//     module lowers.
//
// "The same up to the permutation" in L3 means: the emitted text without its
// last line (the source map comment), cut at blank lines into top-level
// blocks, and the blocks as a sorted list. The test compares the prelude
// import of the IR and the emitted text only. It does not compare local ids,
// `$record` names, or spans, which hold source offsets and move with the order.
//
// "Table facts" in the ledger row IV-F61 means `BodyTable.info`, one entry for
// each checked expression node (`src/core/tables.ts:200`). `BodyTable.facts`
// holds only the nodes that carry a lowering fact, such as a builtin or a
// field. The checker leaves the callee of a call with a resolved target, and
// the qualifier of such a field callee, without an info entry, because it
// checks the call with `invoke` and not as an expression
// (`src/core/check_expr.ts:962-973`). L5 states that exception exactly.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  type CheckedProject,
  checkProject,
  lowerProject,
  memoryHost,
  type ModuleIR,
  Program,
  type Revision,
  serializeModule,
} from "../src/core/frontend.ts";
import { TypeScriptOutputs } from "../src/core/typescript.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { canonicalJson } from "../src/core/content_id.ts";
import { kindOf, nodeText, SyntaxKind, walk } from "../src/core/syntax.ts";
import { kidsOf } from "../src/core/syntax_queries.ts";
import { editTokens, tokenize } from "./support/eff_program.ts";
import { EXAMPLE_ENTRIES, exampleFiles } from "./helpers.ts";
import { generateProject } from "./support/generate.ts";
import { generateRevisions } from "./support/revisions.ts";
import {
  randomBelow,
  randomChance,
  randomPick,
  shuffle,
} from "./support/random_values.ts";

type Counts = Map<string, number>;
type Files = ReadonlyMap<string, string>;

function tally(counts: Counts, key: string, by = 1): void {
  if (by === 0) return;
  counts.set(key, (counts.get(key) ?? 0) + by);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** One program to check: a label for a failure message, its files, and its entries. */
interface Case {
  readonly label: string;
  readonly files: Files;
  readonly entries: readonly string[];
}

const DECLARATIONS = 12;

/** The generated project of a seed, and `edits` token edits of one feature module. */
function generatedCases(seed: number, edits: number): readonly Case[] {
  const project = generateProject({ declarations: DECLARATIONS, seed });
  const random = makeRandom(seed);
  const cases: Case[] = [
    { label: `seed ${seed}, step 0`, files: project.sources, entries: APP },
  ];
  for (let step = 1; step <= edits; step++) {
    const path = `${randomPick(random, project.featureModules)}.eff`;
    const tokens = tokenize(project.sources.get(path) ?? "");
    const edited = editTokens(tokens, random);
    cases.push({
      label: `seed ${seed}, step ${step} (${edited.edit} in ${path})`,
      files: new Map(project.sources).set(path, edited.text),
      entries: APP,
    });
  }
  return cases;
}

const APP: readonly string[] = ["app.eff"];

function checked(item: Case): CheckedProject {
  const result = checkProject(memoryHost(item.files), "", item.entries);
  assert(result.ok, `${item.label}: ${JSON.stringify(result)}`);
  return result.value;
}

function revisionOf(files: Files): Revision {
  const updated = Program("").update({ set: files });
  assert(updated.ok, `no valid configuration: ${JSON.stringify(updated)}`);
  return updated.value;
}

/** The serialized text of each lowered module, or the lowering error, by module. */
function loweredTexts(project: CheckedProject): ReadonlyMap<string, string> {
  return new Map(
    [...lowerProject(project)].map(([name, result]) => {
      if (!result.ok) {
        return [name, `lowering: ${JSON.stringify(result.error)}`];
      }
      const text = serializeModule(result.value);
      return [name, text.ok ? text.value : `serializing: ${text.error.path}`];
    }),
  );
}

// ------------------------------------------------------------------- BP2-27.L1

const L1_SEEDS = [1, 2, 3, 4, 5, 6] as const;
const L1_EDITS = 3;

Deno.test("BP2-27.L1: lowering twice, and a serialize and parse cycle, give equal text that validates", () => {
  const counts: Counts = new Map();
  for (const seed of L1_SEEDS) {
    for (const item of generatedCases(seed, L1_EDITS)) {
      const project = checked(item);
      if (project.diagnostics.length > 0) {
        tally(counts, "rejected program");
        continue;
      }
      tally(counts, "accepted program");
      const first = loweredTexts(project);
      const again = loweredTexts(project);
      const fresh = loweredTexts(checked(item));
      const revision = revisionOf(item.files);
      assertEquals(again, first, `${item.label}: lowering the same project`);
      assertEquals(fresh, first, `${item.label}: lowering a fresh project`);
      for (const [name, text] of first) {
        const where = `${item.label}, module ${name}`;
        const viaRevision = revision.lowered(name);
        assert(viaRevision?.ok, `${where}: the revision does not lower`);
        const revisionText = serializeModule(viaRevision.value);
        assert(revisionText.ok, `${where}: the revision does not serialize`);
        assertEquals(revisionText.value, text, `${where}: revision text`);
        // The parse gives plain data. The validator reads it as a ModuleIR.
        const parsed: ModuleIR = JSON.parse(text);
        const again = serializeModule(parsed);
        assert(again.ok, `${where}: the parsed value does not serialize`);
        assertEquals(
          again.value,
          text,
          `${where}: serialize, parse, serialize`,
        );
        assertEquals(
          validateModule(parsed, item.files),
          [],
          `${where}: the parsed value does not validate`,
        );
        tally(counts, "module round trip");
      }
    }
  }
  assertEquals(sorted(counts), [
    ["accepted program", 12],
    ["module round trip", 48],
    ["rejected program", 12],
  ]);
});

// ------------------------------------------------------------------- BP2-27.L2

type Emitted = ReturnType<TypeScriptOutputs["emitted"]>;

/** The emit result of each module of a revision, by module name. */
function emitAll(
  revision: Revision,
  outputs: TypeScriptOutputs,
): ReadonlyMap<string, Emitted> {
  return new Map(
    revision.moduleNames().map((
      name,
    ) => [name, outputs.emitted(revision, name)]),
  );
}

/** Equal module names, and for each module equal text, spans, and host assertions. */
function assertSameEmits(
  actual: ReadonlyMap<string, Emitted>,
  expected: ReadonlyMap<string, Emitted>,
  where: string,
): void {
  assertEquals([...actual.keys()], [...expected.keys()], `${where}: modules`);
  for (const [name, result] of expected) {
    assertEquals(
      JSON.stringify(actual.get(name)),
      JSON.stringify(result),
      `${where}: module ${name}`,
    );
  }
}

interface L2Case {
  readonly profile: "graph" | "unions" | "proofs" | "config";
  readonly seed: number;
}

/** The emit of each step, in four ways, for one revision sequence. */
function runL2(item: L2Case, counts: Counts): void {
  const sequence = generateRevisions(item.seed, item.profile);
  const warm = Program("");
  const warmOutputs = new TypeScriptOutputs();
  const retained: {
    readonly where: string;
    readonly revision: Revision;
    readonly expected: ReadonlyMap<string, Emitted>;
  }[] = [];
  const steps = [
    { label: "start", set: sequence.start, remove: [], files: sequence.start },
    ...sequence.steps,
  ];
  for (const step of steps) {
    const where = `${item.profile} seed ${item.seed}, ${step.label}`;
    const one = Program("").update({ set: step.files });
    const two = Program("").update({ set: step.files });
    const updated = warm.update(step);
    tally(counts, "step");
    if (!one.ok) {
      assertEquals(two, one, `${where}: two fresh programs`);
      assertEquals(updated, one, `${where}: the warm program`);
      tally(counts, "configuration error");
      continue;
    }
    assert(two.ok && updated.ok, `${where}: a program has no configuration`);
    const expected = emitAll(one.value, new TypeScriptOutputs());
    assertSameEmits(
      emitAll(two.value, new TypeScriptOutputs()),
      expected,
      `${where}: a second fresh emit`,
    );
    const first = emitAll(updated.value, warmOutputs);
    const emitsAfterFirst = warmOutputs.counts.emits;
    assertSameEmits(first, expected, `${where}: the warm program, first query`);
    assertSameEmits(
      emitAll(updated.value, warmOutputs),
      expected,
      `${where}: the warm program, second query`,
    );
    assertEquals(
      warmOutputs.counts.emits,
      emitsAfterFirst,
      `${where}: a second query emits again`,
    );
    retained.push({ where, revision: updated.value, expected });
    for (const result of expected.values()) {
      tally(counts, result?.ok ? "module emitted" : "module not emitted");
    }
  }
  for (const { where, revision, expected } of retained) {
    assertSameEmits(
      emitAll(revision, new TypeScriptOutputs()),
      expected,
      `${where}: a delayed emit with new outputs`,
    );
    assertSameEmits(
      emitAll(revision, warmOutputs),
      expected,
      `${where}: a delayed emit with the warm outputs`,
    );
  }
  tally(
    counts,
    "module reused",
    [...retained].reduce(
      (total, { expected }) => total + expected.size,
      0,
    ) - warmOutputs.counts.emits,
  );
}

const L2_CASES: readonly (L2Case & {
  readonly expected: readonly (readonly [string, number])[];
})[] = [
  {
    profile: "unions",
    seed: 1,
    expected: [["module emitted", 96], ["module not emitted", 7], [
      "module reused",
      84,
    ], ["step", 8]],
  },
  {
    profile: "config",
    seed: 1,
    expected: [["configuration error", 4], ["module emitted", 48], ["step", 8]],
  },
  {
    profile: "graph",
    seed: 2,
    expected: [["module emitted", 85], ["module not emitted", 12], [
      "module reused",
      71,
    ], ["step", 9]],
  },
  {
    profile: "unions",
    seed: 2,
    expected: [["module emitted", 99], ["module not emitted", 4], [
      "module reused",
      84,
    ], ["step", 8]],
  },
  {
    profile: "proofs",
    seed: 2,
    expected: [["module emitted", 52], ["module not emitted", 1], [
      "module reused",
      38,
    ], ["step", 4]],
  },
  {
    profile: "config",
    seed: 2,
    expected: [["configuration error", 2], ["module emitted", 72], [
      "module reused",
      21,
    ], ["step", 8]],
  },
];

for (const item of L2_CASES) {
  Deno.test(`BP2-27.L2: fresh, warm, delayed, and revision emits give equal modules (${item.profile}, seed ${item.seed})`, () => {
    const counts: Counts = new Map();
    runL2(item, counts);
    assertEquals(sorted(counts), item.expected);
  });
}

// ------------------------------------------------------------------- BP2-27.L3

/** An element type of a generated builtin call, and the source texts that fit it. */
interface Element {
  readonly type: string;
  /** A boolean expression over `x`, when the type has one. */
  readonly predicate?: string;
  readonly sortable?: true;
}

const ELEMENTS: readonly Element[] = [
  { type: "Int", predicate: "x > 2", sortable: true },
  { type: "Num", predicate: "x > 1.5", sortable: true },
  { type: "Text", predicate: 'x !== "a"', sortable: true },
  { type: "Bool", predicate: "x" },
  { type: "Item", predicate: "x.qty > 2" },
  { type: "Int[]" },
];

/** One function with a builtin call. `{k}` stands for the function number. */
function candidates(): readonly string[] {
  const found: string[] = [];
  for (const { type, predicate, sortable } of ELEMENTS) {
    found.push(
      `const f{k} = (xs: ${type}[]): ${type}[] => xs |> map((x) => x)`,
      `const f{k} = (xs: ${type}[]): ${type}[][] => xs |> map((x) => [x])`,
      `const f{k} = (xs: ${type}[]): Int => len(xs)`,
      `const f{k} = (xs: ${type}[]): Option<${type}> => xs |> at(0)`,
      `const f{k} = (xs: ${type}[], ys: ${type}[]): ${type}[] => [...xs, ...ys]`,
    );
    if (predicate !== undefined) {
      found.push(
        `const f{k} = (xs: ${type}[]): ${type}[] => xs |> filter((x) => ${predicate})`,
      );
    }
    if (sortable) {
      found.push(`const f{k} = (xs: ${type}[]): ${type}[] => sort(xs)`);
    }
  }
  found.push(
    "const f{k} = (xs: Item[]): Text[] => xs |> map((x) => x.name)",
    "const f{k} = (xs: Item[]): Item[] => sort(xs, (x) => x.qty)",
    "const f{k} = (xs: Int[]): Int => xs |> fold(0, (a, x) => a + x)",
    "const f{k} = (xs: Num[]): Num => xs |> fold(0.5, (a, x) => a + x)",
    "const f{k} = (a: Int, b: Int): Int => div(a, b)",
    "const f{k} = (x: Num): Int => floor(x)",
    "const f{k} = (x: Num): Int => ceil(x)",
    "const f{k} = (x: Num): Int => round(x)",
    "const f{k} = (x: Num): Int => trunc(x)",
    "const f{k} = (x: Int): Text => text(x)",
  );
  return found;
}

const CANDIDATES = candidates();

const BUILTIN_HEADER = `export type Text = string
export type Int = int
export type Num = number
export type Bool = boolean
type Item = { name: Text, qty: Int }
`;

const BUILTIN_FUNCTIONS = 10;

/** The text of a program whose functions come in the given order. */
function builtinProgram(functions: readonly string[]): string {
  return `${BUILTIN_HEADER}${
    functions.join("\n")
  }\nexport const main = (): Int => 1\n`;
}

interface BuiltinProgram {
  readonly functions: readonly string[];
  /** The same functions, in another order. */
  readonly permuted: readonly string[];
}

function generateBuiltins(random: () => number): BuiltinProgram {
  const functions = Array.from(
    { length: BUILTIN_FUNCTIONS },
    (_, k) => randomPick(random, CANDIDATES).replace("{k}", String(k)),
  );
  const permuted = shuffle(random, functions);
  const moved = permuted.some((text, i) => text !== functions[i]);
  return {
    functions,
    // A shuffle that keeps the order becomes a rotation by one.
    permuted: moved ? permuted : [...functions.slice(1), functions[0]],
  };
}

const MODULE_FILES = (text: string): Files =>
  new Map([["effektive.json", "{}"], ["main.eff", text]]);

/** The emitted text and the prelude import of the module `main` of a program. */
function emitBuiltins(text: string): {
  readonly emitted: string;
  readonly instances: ReadonlyMap<string, string>;
} {
  const revision = revisionOf(MODULE_FILES(text));
  assertEquals(revision.diagnostics, [], `program:\n${text}`);
  const lowered = revision.lowered("main");
  assert(lowered?.ok, "the module does not lower");
  const prelude = lowered.value.imports.find((i) =>
    i.module === "effektive:prelude"
  );
  const emitted = new TypeScriptOutputs().emitted(revision, "main");
  assert(emitted?.ok, "the module does not emit");
  return {
    emitted: emitted.value.text,
    instances: new Map(
      (prelude?.values ?? []).map((v) => [v.id, canonicalJson(v.type)]),
    ),
  };
}

/** The top-level blocks of emitted text without its source map comment, sorted. */
function blocksOf(text: string): readonly string[] {
  return text.replace(/\/\/# sourceMappingURL=[^\n]*\n$/, "").trimEnd()
    .split("\n\n").sort();
}

const isHelper = (block: string): boolean =>
  block.startsWith("const $") || block.startsWith("function $");

const L3_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const L3_PROGRAMS = 4;

Deno.test("BP2-27.L3: permuted builtin calls give the same instance ids and helper declarations", () => {
  const counts: Counts = new Map();
  const idOfType = new Map<string, string>();
  const typeOfId = new Map<string, string>();
  for (const seed of L3_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < L3_PROGRAMS; step++) {
      const where = `seed ${seed}, step ${step}`;
      const program = generateBuiltins(random);
      const original = emitBuiltins(builtinProgram(program.functions));
      const permuted = emitBuiltins(builtinProgram(program.permuted));
      assertEquals(
        [...permuted.instances].sort(),
        [...original.instances].sort(),
        `${where}: instance ids and types`,
      );
      const blocks = blocksOf(original.emitted);
      assertEquals(
        blocksOf(permuted.emitted).filter(isHelper),
        blocks.filter(isHelper),
        `${where}: helper declarations`,
      );
      assertEquals(
        blocksOf(permuted.emitted),
        blocks,
        `${where}: the blocks of the emitted text`,
      );
      for (const [id, type] of original.instances) {
        const name = id.split("/")[1];
        const key = `${name} ${type}`;
        assertEquals(idOfType.get(key) ?? id, id, `${where}: the id of ${key}`);
        assertEquals(
          typeOfId.get(id) ?? key,
          key,
          `${where}: the type of ${id}`,
        );
        if (!idOfType.has(key)) tally(counts, "distinct instance type");
        idOfType.set(key, id);
        typeOfId.set(id, key);
      }
      tally(counts, "program");
      if (permuted.emitted !== original.emitted) tally(counts, "text moved");
      tally(counts, "instance", original.instances.size);
      tally(counts, "helper declaration", blocks.filter(isHelper).length);
      tally(
        counts,
        "other block",
        blocks.length - blocks.filter(isHelper).length,
      );
    }
  }
  assertEquals(typeOfId.size, idOfType.size);
  assertEquals(sorted(counts), [
    ["distinct instance type", 47],
    ["helper declaration", 104],
    ["instance", 294],
    ["other block", 576],
    ["program", 32],
    ["text moved", 32],
  ]);
});

// ------------------------------------------------------------------- BP2-27.L4

const SET_KEYS: readonly string[] = [
  "failures",
  "requirements",
  "decodeRequirements",
  "encodeRequirements",
  "provides",
];

type Segment = string | number;

/** A set list or a number in the IR, with its place in tree order. */
interface Site {
  readonly kind: "set" | "number";
  readonly segments: readonly Segment[];
}

/** The path text that `serializeModule` gives, for example `$.declarations[2].failures`. */
function pathOf(segments: readonly Segment[]): string {
  return "$" +
    segments.map((s) => typeof s === "number" ? `[${s}]` : `.${s}`).join("");
}

/** Each set list and each number of a value, in tree order. A set comes before its items. */
function sitesOf(value: unknown, segments: readonly Segment[]): Site[] {
  if (typeof value === "number") return [{ kind: "number", segments }];
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => sitesOf(item, [...segments, i]));
  }
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => [
    ...(SET_KEYS.includes(key) && Array.isArray(item)
      ? [{ kind: "set" as const, segments: [...segments, key] }]
      : []),
    ...sitesOf(item, [...segments, key]),
  ]);
}

function valueAt(root: unknown, segments: readonly Segment[]): unknown {
  return segments.reduce<unknown>(
    (value, segment) => Reflect.get(Object(value), segment),
    root,
  );
}

/** The list at a place of the IR, or a failure when the place holds no list. */
function listAt(
  root: unknown,
  segments: readonly Segment[],
): readonly unknown[] {
  const value = valueAt(root, segments);
  assert(Array.isArray(value), `${pathOf(segments)} is not a list`);
  return value;
}

function setAt(
  root: unknown,
  segments: readonly Segment[],
  value: unknown,
): void {
  const parent = valueAt(root, segments.slice(0, -1));
  Reflect.set(Object(parent), segments[segments.length - 1], value);
}

type Tamper =
  | "reversed set"
  | "repeating set"
  | "NaN in set"
  | "NaN number"
  | "infinite number";

const TAMPERS: readonly Tamper[] = [
  "reversed set",
  "repeating set",
  "NaN in set",
  "NaN number",
  "infinite number",
];

/** The tampers that fit a site: a set of one item cannot be reversed. */
function tampersFor(site: Site, root: unknown): readonly Tamper[] {
  if (site.kind === "number") return ["NaN number", "infinite number"];
  const length = listAt(root, site.segments).length;
  return length >= 2
    ? ["reversed set", "repeating set", "NaN in set"]
    : ["repeating set", "NaN in set"];
}

function applyTamper(
  root: unknown,
  site: Site,
  tamper: Tamper,
  random: () => number,
): void {
  const list = site.kind === "set" ? listAt(root, site.segments) : [];
  switch (tamper) {
    case "reversed set":
      return setAt(root, site.segments, [...list].reverse());
    case "repeating set":
      return setAt(root, site.segments, [...list, list[list.length - 1]]);
    case "NaN in set":
      return setAt(root, site.segments, [...list.slice(0, -1), NaN]);
    case "NaN number":
      return setAt(root, site.segments, NaN);
    case "infinite number":
      return setAt(
        root,
        site.segments,
        randomChance(random, 0.5) ? Infinity : -Infinity,
      );
  }
}

const SCHEMA_SET_PROGRAM = `type Text = string
service Need { a(): Text
  b(): Text }
const text: Schema<Text> = schema()
const adapted = schemaTransform(
  text, text,
  (x: Text): Option<Text> with Need.a | Need.b ~> { Need.a(); Some(Need.b()) },
  (x: Text): Option<Text> with Need.a | Need.b ~> { Need.a(); Some(Need.b()) }
)
`;

const PROVIDES_FILES: Files = new Map([
  [
    "effektive.json",
    JSON.stringify({
      host: { p: { interface: "./host/p.effi", module: "./live.ts" } },
    }),
  ],
  [
    "host/p.effi",
    'import { S } from "../s.eff"\nexport provider L provides S\n',
  ],
  [
    "s.eff",
    "export service S { a(): Int\n  b(): Int }\nexport error Down = { why: string }\nexport type Int = int\n",
  ],
  [
    "m.eff",
    'import { L } from "host:p"\nimport { S, Int } from "./s.eff"\nexport const g = (): Int ~> provide(L, S.a())\n',
  ],
]);

/** The lowered modules of the example project, and of programs with every set key. */
function irCases(): readonly { label: string; ir: ModuleIR }[] {
  const cases: Case[] = [
    ...L4_SEEDS.flatMap((seed) => generatedCases(seed, 0)),
    {
      label: "examples",
      files: new Map(Object.entries(exampleFiles())),
      entries: EXAMPLE_ENTRIES,
    },
    {
      label: "schema sets",
      files: new Map([["effektive.json", "{}"], ["m.eff", SCHEMA_SET_PROGRAM]]),
      entries: ["m.eff"],
    },
    { label: "provides", files: PROVIDES_FILES, entries: ["m.eff"] },
  ];
  return cases.flatMap((item) =>
    [...lowerProject(checked(item))].map(([name, result]) => {
      assert(result.ok, `${item.label}, module ${name}: does not lower`);
      return { label: `${item.label}, module ${name}`, ir: result.value };
    })
  );
}

const L4_SEEDS = [1, 2, 3, 4, 5, 6] as const;
const L4_ROUNDS = 3;

Deno.test("BP2-27.L4: set keys are sorted and unique, and a forged set gives the exact path", () => {
  const counts: Counts = new Map();
  const random = makeRandom(27);
  for (const { label, ir: lowered } of irCases()) {
    // A JSON copy has no shared objects: the lowering reuses one span object
    // at two places, and a forgery of one place would show at the other.
    const ir: ModuleIR = JSON.parse(JSON.stringify(lowered));
    const sites = sitesOf(ir, []);
    const pristine = serializeModule(ir);
    assert(pristine.ok, `${label}: ${JSON.stringify(pristine)}`);
    for (const site of sites) {
      const value = valueAt(ir, site.segments);
      if (site.kind === "number") {
        assert(Number.isFinite(value), `${label}: ${pathOf(site.segments)}`);
        continue;
      }
      const items = listAt(ir, site.segments);
      const list = items.filter((item) => typeof item === "string");
      assertEquals(
        list.length,
        items.length,
        `${label}: a set item is no string`,
      );
      tally(counts, `set ${String(site.segments[site.segments.length - 1])}`);
      assertEquals(
        list.filter((item, i) => i > 0 && !(list[i - 1] < item)),
        [],
        `${label}: ${pathOf(site.segments)} is not strictly increasing`,
      );
    }
    tally(counts, "module");
    for (let round = 0; round < L4_ROUNDS; round++) {
      const where = `${label}, round ${round}`;
      const forged: ModuleIR = JSON.parse(JSON.stringify(ir));
      const count = 1 + randomBelow(random, 2);
      const applied: { index: number; tamper: Tamper }[] = [];
      for (let n = 0; n < count; n++) {
        const free = (tamper: Tamper) =>
          sites.map((_, i) => i).filter((i) =>
            tampersFor(sites[i], ir).includes(tamper) &&
            !applied.some((a) => a.index === i)
          );
        // Draw the kind first, so that a rare kind is not lost among many sets.
        const tamper = randomPick(
          random,
          TAMPERS.filter((t) => free(t).length > 0),
        );
        const index = randomPick(random, free(tamper));
        applyTamper(forged, sites[index], tamper, random);
        applied.push({ index, tamper });
      }
      const first = applied.reduce((a, b) => b.index < a.index ? b : a);
      const site = sites[first.index];
      assertEquals(
        serializeModule(forged),
        {
          ok: false,
          error: {
            tag: site.kind === "set" ? "unsorted-set" : "non-finite-number",
            path: pathOf(site.segments),
          },
        },
        `${where}: ${JSON.stringify(applied)}`,
      );
      tally(counts, `first violation: ${first.tamper}`);
      tally(counts, count === 1 ? "one forgery" : "two forgeries");
    }
  }
  assertEquals(sorted(counts), [
    ["first violation: NaN in set", 17],
    ["first violation: NaN number", 24],
    ["first violation: infinite number", 23],
    ["first violation: repeating set", 29],
    ["first violation: reversed set", 12],
    ["module", 35],
    ["one forgery", 57],
    ["set decodeRequirements", 6],
    ["set encodeRequirements", 6],
    ["set failures", 888],
    ["set provides", 36],
    ["set requirements", 888],
    ["two forgeries", 48],
  ]);
});

// ------------------------------------------------------------------- BP2-27.L5

// A `...xs` element of a list is not an expression node: `listExpr` reads its
// child (`src/core/check_expr.ts:1808-1811`).
const EXPRESSION_KINDS: ReadonlySet<number> = new Set([
  SyntaxKind.LiteralExpr,
  SyntaxKind.NameExpr,
  SyntaxKind.ParenExpr,
  SyntaxKind.ArrowExpr,
  SyntaxKind.CallExpr,
  SyntaxKind.FieldExpr,
  SyntaxKind.BinaryExpr,
  SyntaxKind.UnaryExpr,
  SyntaxKind.PipeExpr,
  SyntaxKind.PipeStage,
  SyntaxKind.RecordExpr,
  SyntaxKind.ListExpr,
  SyntaxKind.Block,
  SyntaxKind.IfExpr,
  SyntaxKind.MatchExpr,
  SyntaxKind.TryExpr,
  SyntaxKind.OptionFallbackExpr,
  SyntaxKind.UsingExpr,
]);

/** The programs of L5: accepted edits of generated projects, the examples, and builtin calls. */
function acceptedFiles(): readonly { label: string; files: Files }[] {
  return [
    ...L5_SEEDS.flatMap((seed) => generatedCases(seed, L5_EDITS)),
    { label: "examples", files: new Map(Object.entries(exampleFiles())) },
    ...L5_SEEDS.map((seed) => ({
      label: `builtins, seed ${seed}`,
      files: MODULE_FILES(
        builtinProgram(generateBuiltins(makeRandom(seed)).functions),
      ),
    })),
  ];
}

/** The target kinds whose call the checker checks without an info entry for the callee. */
const HEAD_TARGETS: readonly string[] = ["builtin", "type", "error", "cap"];

const L5_SEEDS = [1, 2, 3, 4, 5, 6] as const;
const L5_EDITS = 3;

Deno.test("BP2-27.L5: each expression node has an info entry except resolved call heads, and accepted modules lower", () => {
  const counts: Counts = new Map();
  for (const { label, files } of acceptedFiles()) {
    const revision = revisionOf(files);
    if (revision.diagnostics.length > 0) {
      tally(counts, "rejected program");
      continue;
    }
    tally(counts, "accepted program");
    for (const name of revision.moduleNames()) {
      const where = `${label}, module ${name}`;
      assert(
        revision.lowered(name)?.ok,
        `${where}: an accepted module fails to lower`,
      );
      tally(counts, "module lowered");
      const module = revision.checkedModule(name);
      const targets = revision.resolution(name)?.targets;
      assert(module !== undefined && targets !== undefined, where);
      const tree = module.tree;
      const bodies = [
        ...[...module.functions.values()].map((f) => ({
          root: f.bodyNode,
          info: f.table.info,
        })),
        ...[...module.constants.values()].map((c) => ({
          root: c.initNode,
          info: c.table.info,
        })),
      ];
      for (const { root, info } of bodies) {
        if (root === undefined) continue;
        const nodes: number[] = [];
        walk(tree, root, (node) => {
          nodes.push(node);
        });
        const expressions = nodes.filter((n) =>
          EXPRESSION_KINDS.has(kindOf(tree, n))
        );
        // The head of a call: a callee name or field with a builtin, type,
        // error, or capability target, and the qualifier of a field callee.
        const heads = expressions
          .filter((n) => kindOf(tree, n) === SyntaxKind.CallExpr)
          .map((call) => kidsOf(tree, call)[0])
          .filter((callee) =>
            (kindOf(tree, callee) === SyntaxKind.NameExpr ||
              kindOf(tree, callee) === SyntaxKind.FieldExpr) &&
            HEAD_TARGETS.includes(targets.get(callee)?.kind ?? "")
          )
          .flatMap((callee) =>
            kindOf(tree, callee) === SyntaxKind.FieldExpr
              ? [callee, kidsOf(tree, callee)[0]]
              : [callee]
          );
        const without = expressions.filter((n) => !info.has(n));
        assertEquals(
          [...without].sort((a, b) => a - b),
          [...heads].sort((a, b) => a - b),
          `${where}: expression nodes without an info entry: ${
            JSON.stringify(
              without.map((n) => [kindOf(tree, n), nodeText(tree, n)]),
            )
          }`,
        );
        assertEquals(
          [...info.keys()].filter((n) => !nodes.includes(n)),
          [],
          `${where}: info entries outside the body`,
        );
        tally(counts, "body");
        tally(counts, "expression node", expressions.length);
        tally(
          counts,
          "info entry on an expression",
          expressions.length - without.length,
        );
        tally(counts, "call head", heads.length);
      }
    }
  }
  assertEquals(sorted(counts), [
    ["accepted program", 19],
    ["body", 231],
    ["call head", 129],
    ["expression node", 1105],
    ["info entry on an expression", 976],
    ["module lowered", 61],
    ["rejected program", 12],
  ]);
});
