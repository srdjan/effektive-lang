// Property tests for rename and the editor index. Three laws, each tested on
// seeds and not proved: `applySourceEdits` gives the same text for each order
// of non-overlapping edits that have distinct starts; a `renameAt` edit set
// gives a program with the same diagnostics, the same bindings, and the same
// lowered IR up to the names, and renaming back gives the original text; and
// the symbol index is sorted, bounded, and consistent between `byPath` and
// `byIdentity`.
//
// Two edits with the same start give a result that depends on their order, so
// the generator draws distinct starts. A rename never makes such a pair.
//
// "The same lowered IR up to the names" means: the canonical IR of each module
// after the spans are removed, after the old name and the new name are
// replaced by one placeholder in each string and key, and after the counters
// and hashes below are cut. A list may also match in another order.
// A shorthand `{ x }` comes back from a rename pair as `{ x: x }`.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  applySourceEdits,
  definitionAt,
  prepareRenameAt,
  Program,
  renameAt,
  type Revision,
  serializeModule,
  type SourceEdit,
} from "../src/core/frontend.ts";
import { editTokens, tokenize } from "./support/eff_program.ts";
import { generateProject } from "./support/generate.ts";
import {
  randomBelow,
  randomChance,
  randomPick,
  randomText,
  shuffle,
} from "./support/random_values.ts";

type Counts = Map<string, number>;
type Files = ReadonlyMap<string, string>;
type Occurrence = ReturnType<Revision["symbolIndex"]>["occurrences"][number];

function tally(counts: Counts, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// ------------------------------------------------------------------- BP2-23.L1

const EDIT_SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;
const EDIT_CASES = 25;

/** Non-overlapping edits with distinct starts, in source order. */
function randomEdits(
  random: () => number,
  length: number,
): readonly SourceEdit[] {
  const count = randomBelow(random, 6);
  const offsets = Array.from(
    { length: 2 * count },
    () => randomBelow(random, length + 1),
  ).sort((a, b) => a - b);
  const edits: SourceEdit[] = [];
  for (let i = 0; i < count; i++) {
    const start = offsets[2 * i];
    const previous = edits.at(-1);
    if (previous !== undefined && previous.span.start === start) continue;
    edits.push({
      span: { source: "m.eff", start, end: offsets[2 * i + 1] },
      text: randomChance(random, 0.3) ? "" : randomText(random, 4),
    });
  }
  return edits;
}

/** The edits applied from left to right into a new text. */
function leftToRight(text: string, edits: readonly SourceEdit[]): string {
  let result = "";
  let at = 0;
  for (const edit of edits) {
    result += text.slice(at, edit.span.start) + edit.text;
    at = edit.span.end;
  }
  return result + text.slice(at);
}

Deno.test("BP2-23.L1: applySourceEdits gives the same text for each order of non-overlapping edits", () => {
  const counts: Counts = new Map();
  for (const seed of EDIT_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < EDIT_CASES; step++) {
      const text = randomText(random, 30);
      const edits = randomEdits(random, text.length);
      const where = `seed ${seed}, step ${step}`;
      const expected = leftToRight(text, edits);
      const orders = [
        edits,
        [...edits].reverse(),
        shuffle(random, edits),
        shuffle(random, edits),
      ];
      for (const order of orders) {
        assertEquals(
          applySourceEdits(text, order),
          expected,
          `${where}: edits ${JSON.stringify(order)} on ${JSON.stringify(text)}`,
        );
      }
      tally(
        counts,
        edits.length === 0 ? "none" : edits.length === 1 ? "one" : "several",
      );
      if (edits.some((e) => e.span.start === e.span.end && e.text !== "")) {
        tally(counts, "insertion");
      }
      if (edits.some((e) => e.span.start < e.span.end && e.text === "")) {
        tally(counts, "deletion");
      }
      if (
        edits.some((e, i) => i > 0 && edits[i - 1].span.end === e.span.start)
      ) tally(counts, "touching");
    }
  }
  assertEquals(sorted(counts), [
    ["deletion", 102],
    ["insertion", 49],
    ["none", 37],
    ["one", 41],
    ["several", 122],
    ["touching", 40],
  ]);
});

// -------------------------------------------------------- shared rename helpers

const PROJECT_SEEDS = [1, 2, 3, 4, 5, 6] as const;
const DECLARATIONS = 24;

function projectFiles(seed: number): Files {
  return generateProject({ declarations: DECLARATIONS, seed }).sources;
}

function compile(files: Files): Revision {
  const updated = Program("").update({ set: files });
  assert(updated.ok, "the project has no valid configuration");
  return updated.value;
}

function codesOf(revision: Revision): readonly string[] {
  return revision.diagnostics.map((item) => item.code).sort();
}

function applyAll(files: Files, edits: readonly SourceEdit[]): Files {
  return new Map(
    [...files].map(([path, text]) => [
      path,
      applySourceEdits(text, edits.filter((e) => e.span.source === path)),
    ]),
  );
}

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The IR value without spans, with each string and key renamed to a placeholder. */
function normalized(value: unknown, names: readonly string[]): unknown {
  const pattern = new RegExp(`\\b(${names.map(escaped).join("|")})\\b`, "g");
  // A local id ends in `/<n>` when the function has an earlier local of the
  // same name, so a rename can add or remove the counter. A name that the
  // lowering makes, such as `$record133`, ends in a source offset. A builtin
  // instance id ends in a content hash of its types, and the types hold names.
  const replace = (text: string) =>
    text.replace(pattern, "§").replace(/^(local:.*)\/\d+$/, "$1")
      .replace(/(\$[A-Za-z]+)\d+/g, "$1")
      .replace(/(\$builtin\/[a-z]+\/)[0-9a-f]+/g, "$1#");
  if (typeof value === "string") return replace(value);
  if (Array.isArray(value)) return value.map((item) => normalized(item, names));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "span")
        .map(([key, item]): [string, unknown] => [
          replace(key),
          normalized(item, names),
        ])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  }
  return value;
}

/**
 * Equality of normalized IR. A list that the compiler sorts by name, such as an
 * import list, changes its order with a name, so a list also matches when both
 * lists hold the same items in another order.
 */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    const text = (items: readonly unknown[]) =>
      items.map((item) => JSON.stringify(item)).sort();
    return a.length === b.length &&
      (a.every((item, i) => same(item, b[i])) ||
        JSON.stringify(text(a)) === JSON.stringify(text(b)));
  }
  if (
    typeof a === "object" && typeof b === "object" && a !== null &&
    b !== null &&
    !Array.isArray(a) && !Array.isArray(b)
  ) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every((key) =>
        key in b && same(Reflect.get(a, key), Reflect.get(b, key))
      );
  }
  return a === b;
}

/** The canonical IR text of each module, or `none` for a module without IR. */
function irOf(revision: Revision): ReadonlyMap<string, string> {
  return new Map(
    [...revision.moduleInfos()].map((info) => {
      const lowered = revision.lowered(info.name);
      const text = lowered?.ok ? serializeModule(lowered.value) : undefined;
      return [info.name, text?.ok ? text.value : "none"];
    }),
  );
}

/** The modules whose IR differs up to the names `names`. */
function irDifferences(
  left: Revision,
  right: Revision,
  names: readonly string[],
): readonly string[] {
  const other = irOf(right);
  return [...irOf(left)].filter(([module, text]) => {
    const peer = other.get(module);
    return peer === undefined || text === "none" || peer === "none"
      ? text !== peer
      : !same(
        normalized(JSON.parse(text), names),
        normalized(JSON.parse(peer), names),
      );
  }).map(([module]) => module);
}

/** Where the span of `from` starts after `edits`, and the name inside an edit. */
function startAfter(
  edits: readonly SourceEdit[],
  source: string,
  start: number,
  end: number,
): number {
  let shift = 0;
  for (const edit of [...edits].sort((a, b) => a.span.start - b.span.start)) {
    if (edit.span.source !== source) continue;
    if (edit.span.start === start && edit.span.end === end) {
      const prefix = edit.text.includes(": ")
        ? edit.text.lastIndexOf(": ") + 2
        : 0;
      return start + shift + prefix;
    }
    if (edit.span.start < start) {
      shift += edit.text.length - (edit.span.end - edit.span.start);
    }
  }
  return start + shift;
}

/** An identifier that no file of the project holds. */
function freshName(random: () => number, files: Files): string {
  const prefix = randomPick(random, ["fr", "Fr", "fresh", "Nw", "q_"]);
  for (;;) {
    const name = `${prefix}${randomBelow(random, 1000)}`;
    if (![...files.values()].some((text) => text.includes(name))) return name;
  }
}

type Class = "local" | "type" | "value" | "error" | "service" | "cap" | "short";
const CLASSES: readonly Class[] = [
  "local",
  "type",
  "value",
  "error",
  "service",
  "cap",
  "short",
];

/** The occurrences that `prepareRenameAt` accepts, in each class. */
function candidates(revision: Revision, kind: Class): readonly Occurrence[] {
  return revision.symbolIndex().occurrences.filter((o) =>
    (kind === "short" ? o.shorthand && o.target.kind === "local" : (
      o.target.kind === kind && !o.shorthand
    )) &&
    prepareRenameAt(revision, o.span.source, o.span.start) !== undefined
  );
}

/** Each old occurrence keeps its kind, and its declaration moves with the edits. */
function assertBindingsKept(
  old: Revision,
  next: Revision,
  edits: readonly SourceEdit[],
  where: string,
): void {
  const oldIndex = old.symbolIndex();
  const nextIndex = next.symbolIndex();
  for (const o of oldIndex.occurrences) {
    if (o.target.kind === "field") continue;
    const at = startAfter(edits, o.span.source, o.span.start, o.span.end);
    const current = nextIndex.byPath.get(o.span.source)?.find((c) =>
      c.span.start === at
    );
    const label = `${where}: ${o.span.source}@${o.span.start} ${o.identity}`;
    assert(current !== undefined, `${label} has no occurrence after`);
    assertEquals(current.target.kind, o.target.kind, `${label} kind`);
    assertEquals(current.isDeclaration, o.isDeclaration, `${label} role`);
    if (o.declaration === undefined) {
      assertEquals(current.declaration, undefined, `${label} declaration`);
      continue;
    }
    const d = o.declaration;
    assertEquals(
      current.declaration?.start,
      startAfter(edits, d.source, d.start, d.end),
      `${label} declaration start`,
    );
    assertEquals(current.declaration?.source, d.source, `${label} source`);
  }
}

// ------------------------------------------------------------------- BP2-23.L2

/** The check of one rename to a fresh name, and of the rename back. */
function checkFreshRename(
  files: Files,
  original: Revision,
  originalIr: ReadonlyMap<string, string>,
  at: { readonly source: string; readonly start: number },
  name: string,
  where: string,
  counts: Counts,
): void {
  const renamed = renameAt(original, at.source, at.start, name);
  assert(renamed.ok, `${where}: refused: ${renamed.ok ? "" : renamed.error}`);
  const edits = renamed.value;
  const old = files.get(at.source)?.slice(
    edits.find((e) => e.span.source === at.source)?.span.start,
    edits.find((e) => e.span.source === at.source)?.span.end,
  );
  assert(old !== undefined, `${where}: no name`);
  const changed = applyAll(files, edits);
  const next = compile(changed);
  assertEquals(codesOf(next), [], `${where}: new diagnostics`);
  assertBindingsKept(original, next, edits, where);
  assertEquals(
    irDifferences(original, next, [old, name]),
    [],
    `${where}: IR differs in`,
  );
  // The rename back starts at the name that the first edit wrote.
  const first = edits[0];
  const back = renameAt(
    next,
    first.span.source,
    startAfter(edits, first.span.source, first.span.start, first.span.end),
    old,
  );
  assert(back.ok, `${where}: back refused: ${back.ok ? "" : back.error}`);
  const restored = applyAll(changed, back.value);
  // A shorthand `{ x }` comes back as `{ x: x }`; each other edit comes back exactly.
  const expected = applyAll(
    files,
    edits.map((e) => ({
      ...e,
      text: e.text.includes(": ") ? `${old}: ${old}` : old,
    })),
  );
  assertEquals(restored, expected, `${where}: back text`);
  if (edits.some((e) => e.text.includes(": "))) {
    assertEquals(
      irDifferences(original, compile(restored), [old]),
      [],
      `${where}: back IR differs in`,
    );
    tally(counts, "back expanded");
  } else {
    assertEquals(restored, files, `${where}: back is the original`);
    assertEquals(irOf(compile(restored)), originalIr, `${where}: back IR`);
    tally(counts, "back restored");
  }
}

function freshRenames(seed: number, classes: readonly Class[]): Counts {
  const counts: Counts = new Map();
  const random = makeRandom(seed);
  const files = projectFiles(seed);
  const original = compile(files);
  assertEquals(codesOf(original), [], `seed ${seed}: generated project`);
  const originalIr = irOf(original);
  for (const kind of classes) {
    const pool = candidates(original, kind);
    const step = `seed ${seed}, class ${kind}`;
    assert(pool.length > 0, `${step}: no candidate`);
    const hit = randomPick(random, pool);
    const name = freshName(random, files);
    const where = `${step}, ${hit.span.source}@${hit.span.start} -> ${name}`;
    checkFreshRename(
      files,
      original,
      originalIr,
      hit.span,
      name,
      where,
      counts,
    );
    tally(counts, `renamed ${kind}`);
  }
  return counts;
}

/** The outcome of one rename and its rename back, for each class of symbol. */
const FRESH_EXPECTED: Readonly<Record<Class, readonly [string, number][]>> = {
  local: [["back restored", 1], ["renamed local", 1]],
  type: [["back restored", 1], ["renamed type", 1]],
  value: [["back restored", 1], ["renamed value", 1]],
  error: [["back restored", 1], ["renamed error", 1]],
  service: [["back restored", 1], ["renamed service", 1]],
  cap: [["back restored", 1], ["renamed cap", 1]],
  short: [["back expanded", 1], ["renamed short", 1]],
};

for (const seed of PROJECT_SEEDS) {
  for (const kind of CLASSES) {
    Deno.test(`BP2-23.L2: a rename to a fresh name keeps diagnostics, bindings, and IR up to the name, and renaming back restores the text (seed ${seed}, ${kind})`, () => {
      assertEquals(sorted(freshRenames(seed, [kind])), FRESH_EXPECTED[kind]);
    });
  }
}

/** Parameters and a record binding with shorthand fields, for the shorthand declaration. */
const SHORTHAND = new Map([
  ["effektive.json", "{}"],
  [
    "m.eff",
    `export type Int = int
export const pair = (a: Int, b: Int): { a: Int, b: Int } => ({ a, b })
export const swap = (p: { a: Int, b: Int }): Int => {
  const { a, b: c } = p
  a + c
}
`,
  ],
]);

/** A name in `SHORTHAND`: the text before it, and the offset of the name in that text. */
const SHORTHAND_NAMES: readonly (readonly [string, number])[] = [
  ["(a: Int", 1],
  [", b: Int)", 2],
  ["a, b: c", 0],
  ["c }", 0],
  ["p: {", 0],
];

for (const name of ["zq", "Zq9"]) {
  Deno.test(`BP2-23.L2: a rename of a shorthand declaration expands each shorthand use and renames back (${name})`, () => {
    const counts: Counts = new Map();
    const original = compile(SHORTHAND);
    assertEquals(codesOf(original), [], "handwritten project");
    const text = SHORTHAND.get("m.eff") ?? "";
    for (const [needle, offset] of SHORTHAND_NAMES) {
      checkFreshRename(
        SHORTHAND,
        original,
        irOf(original),
        { source: "m.eff", start: text.indexOf(needle) + offset },
        name,
        `${JSON.stringify(needle)} -> ${name}`,
        counts,
      );
    }
    assertEquals(sorted(counts), [["back expanded", 3], ["back restored", 2]]);
  });
}

function programNameRenames(seed: number, classes: readonly Class[]): Counts {
  const counts: Counts = new Map();
  const random = makeRandom(seed * 7);
  const files = projectFiles(seed);
  const original = compile(files);
  const names = [
    ...new Set(
      original.symbolIndex().occurrences
        .filter((o) => o.target.kind !== "builtin")
        .map((o) => files.get(o.span.source)?.slice(o.span.start, o.span.end))
        .filter((name): name is string => name !== undefined),
    ),
  ].sort();
  for (const kind of classes) {
    const pool = candidates(original, kind);
    for (let round = 0; round < 3; round++) {
      const hit = randomPick(random, pool);
      const name = randomPick(random, names);
      const where =
        `seed ${seed}, class ${kind}, round ${round}, ${hit.span.source}@${hit.span.start} -> ${name}`;
      const renamed = renameAt(original, hit.span.source, hit.span.start, name);
      if (!renamed.ok) {
        tally(counts, `refused: ${renamed.error}`);
        continue;
      }
      const next = compile(applyAll(files, renamed.value));
      assertEquals(codesOf(next), [], `${where}: new diagnostics`);
      assertBindingsKept(original, next, renamed.value, where);
      tally(counts, renamed.value.length === 0 ? "same name" : "renamed");
    }
  }
  return counts;
}

const CONFLICT =
  "refused: The new name is reserved or conflicts with an existing binding.";
const RESERVED = "refused: The new name is reserved.";
const CAPTURE =
  "refused: The rename would capture or conflict with another binding.";

const NAME_GROUPS: readonly (readonly Class[])[] = [
  ["local", "short", "type"],
  ["value", "error", "service", "cap"],
];

const NAME_CASES: readonly {
  readonly seed: number;
  readonly group: number;
  readonly expected: readonly [string, number][];
}[] = [
  {
    seed: 1,
    group: 0,
    expected: [[CONFLICT, 3], [CAPTURE, 1], ["renamed", 5]],
  },
  { seed: 1, group: 1, expected: [[CONFLICT, 4], ["renamed", 8]] },
  {
    seed: 2,
    group: 0,
    expected: [[CONFLICT, 2], [RESERVED, 3], ["renamed", 4]],
  },
  {
    seed: 2,
    group: 1,
    expected: [[CONFLICT, 4], [RESERVED, 3], ["renamed", 5]],
  },
  {
    seed: 3,
    group: 0,
    expected: [[CONFLICT, 2], [RESERVED, 1], ["renamed", 6]],
  },
  {
    seed: 3,
    group: 1,
    expected: [[CONFLICT, 7], [RESERVED, 1], ["renamed", 4]],
  },
  { seed: 4, group: 0, expected: [[CONFLICT, 2], ["renamed", 7]] },
  {
    seed: 4,
    group: 1,
    expected: [[CONFLICT, 3], [RESERVED, 1], ["renamed", 8]],
  },
  {
    seed: 5,
    group: 0,
    expected: [[CONFLICT, 2], [RESERVED, 1], ["renamed", 6]],
  },
  {
    seed: 5,
    group: 1,
    expected: [[CONFLICT, 4], [RESERVED, 1], ["renamed", 7]],
  },
  {
    seed: 6,
    group: 0,
    expected: [[CONFLICT, 1], [RESERVED, 1], ["renamed", 7]],
  },
  {
    seed: 6,
    group: 1,
    expected: [[CONFLICT, 1], [RESERVED, 1], ["renamed", 10]],
  },
];

for (const { seed, group, expected } of NAME_CASES) {
  Deno.test(
    `BP2-23.L2: a rename to a name from the program is refused or keeps the bindings and the diagnostics (seed ${seed}, ${
      NAME_GROUPS[group].join(" ")
    })`,
    () => {
      assertEquals(
        sorted(programNameRenames(seed, NAME_GROUPS[group])),
        expected,
      );
    },
  );
}

// ------------------------------------------------------------------- BP2-23.L3

/** Checks the index laws, and returns the number of references that it checked. */
function assertIndexLaws(
  revision: Revision,
  files: Files,
  where: string,
): number {
  const index = revision.symbolIndex();
  for (const [path, file] of index.byPath) {
    const text = files.get(path);
    assert(text !== undefined, `${where}: ${path} has no text`);
    let previous = -1;
    for (const o of file) {
      const label = `${where}: ${path}@${o.span.start} ${o.identity}`;
      assert(o.span.start >= previous, `${label}: not sorted`);
      previous = o.span.start;
      assertEquals(o.span.source, path, `${label}: source`);
      assert(
        0 <= o.span.start && o.span.start <= o.span.end &&
          o.span.end <= text.length,
        `${label}: span ${o.span.start}-${o.span.end} outside ${text.length}`,
      );
      assert(
        index.byIdentity.get(o.identity)?.includes(o),
        `${label}: not in byIdentity`,
      );
    }
  }
  for (const [identity, group] of index.byIdentity) {
    for (const o of group) {
      assert(
        index.byPath.get(o.span.source)?.includes(o),
        `${where}: ${identity} at ${o.span.source}@${o.span.start} not in byPath`,
      );
    }
  }
  let references = 0;
  for (const o of index.occurrences) {
    if (o.declaration === undefined || o.target.kind === "field") continue;
    const own = index.byPath.get(o.declaration.source)?.find((c) =>
      c.span.start === o.declaration?.start && c.span.end === o.declaration.end
    );
    const label = `${where}: ${o.span.source}@${o.span.start} ${o.identity}`;
    assert(own !== undefined, `${label}: no occurrence at the declaration`);
    assertEquals(own.identity, o.identity, `${label}: declaration identity`);
    assertEquals(own.isDeclaration, true, `${label}: declaration role`);
    assertEquals(
      definitionAt(revision, o.span.source, o.span.start)?.start,
      o.declaration.start,
      `${label}: definitionAt`,
    );
    references++;
  }
  return references;
}

/** The references of the generated project of a seed, and of its token edits. */
function indexCounts(seed: number, edited: boolean): Counts {
  const counts: Counts = new Map();
  const files = projectFiles(seed);
  if (!edited) {
    counts.set(
      "references",
      assertIndexLaws(compile(files), files, `seed ${seed}`),
    );
    return counts;
  }
  const random = makeRandom(seed * 11);
  const paths = [...files.keys()].filter((path) => path.endsWith(".eff"));
  for (let step = 0; step < 4; step++) {
    const path = randomPick(random, paths);
    const edit = editTokens(tokenize(files.get(path) ?? ""), random);
    const changed = new Map(files).set(path, edit.text);
    const revision = compile(changed);
    const where = `seed ${seed}, step ${step}, ${path}, ${edit.edit}`;
    const references = assertIndexLaws(revision, changed, where);
    tally(
      counts,
      revision.diagnostics.length === 0 ? "valid" : "with diagnostics",
    );
    counts.set("references", (counts.get("references") ?? 0) + references);
  }
  return counts;
}

const INDEX_CASES: readonly {
  readonly seed: number;
  readonly whole: readonly [string, number][];
  readonly edited: readonly [string, number][];
}[] = [
  {
    seed: 1,
    whole: [["references", 244]],
    edited: [["references", 973], ["valid", 2], ["with diagnostics", 2]],
  },
  {
    seed: 2,
    whole: [["references", 231]],
    edited: [["references", 867], ["valid", 1], ["with diagnostics", 3]],
  },
  {
    seed: 3,
    whole: [["references", 232]],
    edited: [["references", 926], ["valid", 2], ["with diagnostics", 2]],
  },
  {
    seed: 4,
    whole: [["references", 208]],
    edited: [["references", 813], ["valid", 1], ["with diagnostics", 3]],
  },
  {
    seed: 5,
    whole: [["references", 217]],
    edited: [["references", 849], ["valid", 1], ["with diagnostics", 3]],
  },
  {
    seed: 6,
    whole: [["references", 216]],
    edited: [["references", 780], ["valid", 1], ["with diagnostics", 3]],
  },
];

for (const { seed, whole, edited } of INDEX_CASES) {
  Deno.test(`BP2-23.L3: the symbol index is sorted, bounded, and the same in byPath and byIdentity (seed ${seed})`, () => {
    assertEquals(sorted(indexCounts(seed, false)), whole);
  });
  Deno.test(`BP2-23.L3: the symbol index stays sorted, bounded, and the same after token edits (seed ${seed})`, () => {
    assertEquals(sorted(indexCounts(seed, true)), edited);
  });
}
