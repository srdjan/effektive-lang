// Laws of diagnostic lists and ordered sets, over seeded generated values:
// `normalizeDiagnostics`, `diagnosticDelta`, `formatDiagnostics`, the string
// order of `compareText`, the sorted set helpers of the validator and the
// serializer, and the algebra of effect sets. The oracles are a `Set`, the
// default `sort` (UTF-16 code-unit order), and multiset counts.
//
// This file imports `sets.ts` and `serialization.ts` from the validator
// directory, because the laws are about the independent validator copies and no
// entry point exports them.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  type CapabilityId,
  compareText,
  type Diagnostic,
  type ErrorId,
  makeDiagnostic,
  makeDiagnosticWithRelated,
  type ModuleIR,
  normalizeDiagnostics,
  serializeModule,
} from "../src/core/frontend.ts";
import { diagnosticDelta } from "../src/core/diagnostic_delta.ts";
import {
  combine,
  type EffectSet,
  PURE_EFFECTS,
  sortedUnion,
  without,
} from "../src/core/effect_set.ts";
import { sortedUnique } from "../src/core/util.ts";
import * as validatorSets from "../src/core/validate/sets.ts";
import { checkSerialization } from "../src/core/validate/serialization.ts";
import { createReport } from "../src/core/validate/report.ts";
import { formatDiagnostics } from "../src/cli/format.ts";
import {
  DIAGNOSTIC_SOURCES,
  randomBelow,
  randomBetween,
  randomChance,
  randomDiagnostic,
  randomDiagnosticList,
  randomPick,
  randomStringList,
  randomText,
  shuffle,
} from "./support/random_values.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;
const CASES_PER_SEED = 400;

type Tally = Record<string, number>;

function bump(tally: Tally, outcome: string): void {
  tally[outcome] = (tally[outcome] ?? 0) + 1;
}

function where(seed: number, step: number): string {
  return `seed ${seed} step ${step}`;
}

/** Runs `body` once for each seed and step, and adds the outcomes of all cases. */
function sweep(
  body: (random: () => number, step: number, tally: Tally, at: string) => void,
): Tally {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < CASES_PER_SEED; step++) {
      body(random, step, tally, where(seed, step));
    }
  }
  return tally;
}

/** The key of a diagnostic for the laws of `normalizeDiagnostics`. */
function fullKey(d: Diagnostic): string {
  return JSON.stringify([
    d.code,
    d.span.source,
    d.span.start,
    d.span.end,
    d.message,
  ]);
}

/** The key of `diagnosticDelta`: the message is not part of it. */
function deltaKey(d: Diagnostic): string {
  return JSON.stringify([d.code, d.span.source, d.span.start, d.span.end]);
}

/** The order of a list of strings by UTF-16 code units, as the default `sort` gives it. */
function codeUnitOrder(a: string, b: string): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) {
      return Math.sign(a.charCodeAt(i) - b.charCodeAt(i));
    }
  }
  return Math.sign(a.length - b.length);
}

/** The order of strings by code point, which differs from code-unit order after an astral character. */
function codePointOrder(a: string, b: string): number {
  const left = Array.from(a, (c) => c.codePointAt(0) ?? 0);
  const right = Array.from(b, (c) => c.codePointAt(0) ?? 0);
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i++) {
    if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  }
  return Math.sign(left.length - right.length);
}

/** The oracle of a sorted unique list: a `Set`, then the default `sort`. */
function oracleSortedUnique<T extends string>(items: readonly T[]): T[] {
  return [...new Set(items)].sort();
}

Deno.test("normalizeDiagnostics sorts, removes repeats, keeps the set, and is idempotent", () => {
  const tally = sweep((random, _step, tally, at) => {
    const input = randomDiagnosticList(random, 12);
    const output = normalizeDiagnostics(input);
    const keys = output.map(fullKey);
    const expected = oracleSortedUniqueBy(input);
    assertEquals(keys, expected, at);
    assertEquals(new Set(keys).size, keys.length, at);
    assertEquals(new Set(input.map(fullKey)), new Set(keys), at);
    assertEquals(normalizeDiagnostics(output), output, at);
    bump(
      tally,
      input.length === 0
        ? "empty"
        : output.length < input.length
        ? "with repeats"
        : "without repeats",
    );
  });
  assertEquals(tally, {
    "empty": 257,
    "with repeats": 2460,
    "without repeats": 483,
  });
});

/** Keys of the diagnostics in span, code, message order, without repeats. */
function oracleSortedUniqueBy(input: readonly Diagnostic[]): string[] {
  const rows = [...new Set(input.map(fullKey))].map((key) =>
    JSON.parse(key) as [string, string, number, number, string]
  );
  rows.sort((a, b) =>
    codeUnitOrder(a[1], b[1]) || a[2] - b[2] || a[3] - b[3] ||
    codeUnitOrder(a[0], b[0]) || codeUnitOrder(a[4], b[4])
  );
  return rows.map((row) => JSON.stringify(row));
}

Deno.test("diagnosticDelta gives the multiset differences", () => {
  const tally = sweep((random, _step, tally, at) => {
    const before = randomDiagnosticList(random, 8);
    const kept = shuffle(random, before).filter(() =>
      !randomChance(random, 0.3)
    );
    const extra: Diagnostic[] = [];
    const extraCount = randomBelow(random, 3);
    for (let i = 0; i < extraCount; i++) {
      extra.push(
        randomChance(random, 0.5) ? randomDiagnostic(random) : renamed(
          randomPick(
            random,
            before.length === 0 ? [randomDiagnostic(random)] : before,
          ),
        ),
      );
    }
    const after = shuffle(random, [...kept, ...extra]);
    const delta = diagnosticDelta(before, after, []);
    assertEquals(delta.added, oracleSurplus(after, before), at);
    assertEquals(delta.removed, oracleSurplus(before, after), at);
    bump(
      tally,
      delta.added.length === 0
        ? (delta.removed.length === 0 ? "equal" : "removed only")
        : (delta.removed.length === 0 ? "added only" : "both"),
    );
  });
  assertEquals(tally, {
    "equal": 493,
    "removed only": 851,
    "added only": 933,
    "both": 923,
  });
});

/** The same diagnostic with another message, which the delta key ignores. */
function renamed(d: Diagnostic): Diagnostic {
  return makeDiagnostic(d.code, `${d.message}!`, d.span);
}

/**
 * The items of `side` that the multiset of `other` does not cover. An item
 * is surplus when more items with its key come before it in `side` than
 * `other` holds in all.
 */
function oracleSurplus(
  side: readonly Diagnostic[],
  other: readonly Diagnostic[],
): Diagnostic[] {
  return side.filter((item, index) => {
    const key = deltaKey(item);
    const rank = side.slice(0, index).filter((d) => deltaKey(d) === key).length;
    const cover = other.filter((d) => deltaKey(d) === key).length;
    return rank >= cover;
  });
}

Deno.test("diagnosticDelta of diagnostics moved through the edits is empty", () => {
  const tally = sweep((random, _step, tally, at) => {
    const text = randomText(random, 30);
    const edits = randomEdits(random, text.length);
    const gaps = gapsOf(edits, text.length);
    const newText = gaps.map((gap, i) =>
      text.slice(gap.start, gap.end) + (edits[i]?.text ?? "")
    ).join("");
    const before: Diagnostic[] = [];
    const after: Diagnostic[] = [];
    const count = randomBelow(random, 6);
    let newStart = 0;
    const newStarts = gaps.map((gap, i) => {
      const here = newStart;
      newStart += gap.end - gap.start + (edits[i]?.text.length ?? 0);
      return here;
    });
    for (let i = 0; i < count; i++) {
      const gapIndex = randomBelow(random, gaps.length);
      const gap = gaps[gapIndex];
      const span = spanInGap(random, gap.start, gap.end);
      if (span === undefined) continue;
      const code = randomPick(random, ["syntax/001", "syntax/002"] as const);
      const shift = newStarts[gapIndex] - gap.start;
      before.push(
        makeDiagnostic(code, "old", { source: "a.eff", ...span }),
      );
      after.push(
        makeDiagnostic(code, randomChance(random, 0.5) ? "old" : "new", {
          source: "a.eff",
          start: span.start + shift,
          end: span.end + shift,
        }),
      );
      assertEquals(
        newText.slice(span.start + shift, span.end + shift),
        text.slice(span.start, span.end),
        at,
      );
    }
    if (randomChance(random, 0.5)) {
      const other = randomDiagnostic(random, 40, "b.eff");
      before.push(other);
      after.push(other);
    }
    const sourceEdits = edits.map((e) => ({
      span: { source: "a.eff", start: e.start, end: e.end },
      text: e.text,
    }));
    const shuffledAfter = shuffle(random, after);
    assertEquals(
      diagnosticDelta(before, shuffledAfter, sourceEdits),
      { added: [], removed: [] },
      at,
    );
    const bare = diagnosticDelta(before, shuffledAfter, []);
    const sameWithoutEdits = JSON.stringify(before.map(deltaKey).sort()) ===
      JSON.stringify(after.map(deltaKey).sort());
    assertEquals(
      bare.added.length === 0 && bare.removed.length === 0,
      sameWithoutEdits,
      at,
    );
    bump(
      tally,
      before.length === 0
        ? "no diagnostic"
        : sameWithoutEdits
        ? "edits do not move a diagnostic"
        : "edits move a diagnostic",
    );
  });
  assertEquals(tally, {
    "no diagnostic": 410,
    "edits do not move a diagnostic": 1419,
    "edits move a diagnostic": 1371,
  });
});

type Edit = {
  readonly start: number;
  readonly end: number;
  readonly text: string;
};
type Gap = { readonly start: number; readonly end: number };

/** Up to three edits that do not overlap, in order, inside text of `length` code units. */
function randomEdits(random: () => number, length: number): Edit[] {
  const count = randomBelow(random, 4);
  const points: number[] = [];
  for (let i = 0; i < count * 2; i++) {
    points.push(randomBetween(random, 0, length));
  }
  points.sort((a, b) => a - b);
  const edits: Edit[] = [];
  for (let i = 0; i < count; i++) {
    edits.push({
      start: points[2 * i],
      end: points[2 * i + 1],
      text: randomText(random, 3),
    });
  }
  return edits;
}

/** The stretches of text outside the edits: one before the first edit, one after each edit. */
function gapsOf(edits: readonly Edit[], length: number): Gap[] {
  return [0, ...edits.map((e) => e.end)].map((start, i) => ({
    start: start,
    end: i < edits.length ? edits[i].start : length,
  }));
}

/**
 * A span inside the gap, or undefined. A span without length lies strictly
 * inside the gap, because at the border of an edit the side of the edit is not
 * defined.
 */
function spanInGap(
  random: () => number,
  low: number,
  high: number,
): { start: number; end: number } | undefined {
  if (high <= low) return undefined;
  const start = randomBetween(random, low, high);
  const end = randomBetween(random, start, high);
  if (start < end) return { start: start, end: end };
  if (low < start && start < high) return { start: start, end: start };
  return { start: low, end: high };
}

Deno.test("formatDiagnostics prints the same lines for each order of the input", () => {
  const text = "abcdefghij\n".repeat(4);
  const textOf = (path: string): string | undefined =>
    DIAGNOSTIC_SOURCES.includes(path) ? text : undefined;
  const tally = sweep((random, _step, tally, at) => {
    const input = randomDiagnosticList(random, 8);
    const lines = formatDiagnostics(input, textOf);
    assertEquals(formatDiagnostics(shuffle(random, input), textOf), lines, at);
    assertEquals(formatDiagnostics(shuffle(random, input), textOf), lines, at);
    bump(
      tally,
      input.length === 0
        ? "empty"
        : lines.length > input.length
        ? "with notes"
        : "without notes",
    );
  });
  assertEquals(tally, {
    "empty": 377,
    "with notes": 1526,
    "without notes": 1297,
  });
});

Deno.test("formatDiagnostics prints the same lines for diagnostics that differ only in their notes", () => {
  const text = "abcdefghij\n".repeat(4);
  const textOf = (path: string): string | undefined =>
    DIAGNOSTIC_SOURCES.includes(path) ? text : undefined;
  const tally = sweep((random, _step, tally, at) => {
    const base = randomDiagnostic(random);
    const twin = makeDiagnosticWithRelated(
      base.code,
      base.message,
      base.span,
      [{ span: { source: "a.eff", start: 0, end: 0 }, message: "twin" }],
    );
    const lines = formatDiagnostics([base, twin], textOf);
    assertEquals(formatDiagnostics([twin, base], textOf), lines, at);
    bump(tally, "pair with equal heads");
  });
  assertEquals(tally, { "pair with equal heads": 3200 });
});

Deno.test("sortedUnique and compareText follow code-unit order", () => {
  const tally = sweep((random, _step, tally, at) => {
    const list = randomStringList(random, 8);
    const expected = oracleSortedUnique(list);
    assertEquals(sortedUnique(list), expected, at);
    assertEquals(validatorSets.sortedUnique(list), expected, at);
    assertEquals(sortedUnique(expected), expected, at);
    const probe = [...list, randomText(random, 3), randomText(random, 3)];
    const a = randomPick(random, probe);
    const b = randomPick(random, probe);
    const c = randomPick(random, probe);
    assertEquals(compareText(a, b) + 0, codeUnitOrder(a, b), at);
    assertEquals(compareText(a, b) + compareText(b, a), 0, at);
    const ordered = [a, b, c].sort(compareText);
    assertEquals(ordered, [a, b, c].sort(), at);
    assert(compareText(ordered[0], ordered[1]) <= 0, at);
    assert(compareText(ordered[1], ordered[2]) <= 0, at);
    assert(compareText(ordered[0], ordered[2]) <= 0, at);
    bump(
      tally,
      list.length === 0
        ? "empty"
        : [...new Set(list)].sort(codePointOrder).join("\u0000") ===
            expected.join("\u0000")
        ? "code point order agrees"
        : "code point order differs",
    );
    bump(tally, `compare ${Math.sign(compareText(a, b))}`);
  });
  assertEquals(tally, {
    "empty": 356,
    "code point order agrees": 2685,
    "code point order differs": 159,
    "compare -1": 1013,
    "compare 0": 1187,
    "compare 1": 1000,
  });
});

function errors(list: readonly string[]): ErrorId[] {
  return list.map((item): ErrorId => `error:${item}`);
}

function caps(list: readonly string[]): CapabilityId[] {
  return list.map((item): CapabilityId => `cap:${item}`);
}

function memberOf(list: readonly string[]): (item: string) => boolean {
  const set = new Set(list);
  return (item) => set.has(item);
}

/** A second list for a pair: sometimes a reordering of the first with repeats. */
function secondList(random: () => number, first: readonly string[]): string[] {
  return randomChance(random, 0.4)
    ? shuffle(random, [
      ...first,
      ...first.filter(() => randomChance(random, 0.3)),
    ])
    : randomStringList(random, 8);
}

Deno.test("the validator set functions equal a Set and a union is commutative, associative, and idempotent", () => {
  const tally = sweep((random, _step, tally, at) => {
    const a = randomStringList(random, 8);
    const b = secondList(random, a);
    const c = randomStringList(random, 8);
    const d = secondList(random, c);
    const subset = a.every(memberOf(b));
    assertEquals(validatorSets.isSubset(a, b), subset, at);
    assertEquals(
      validatorSets.sameSet(a, b),
      subset && b.every(memberOf(a)),
      at,
    );
    assertEquals(
      validatorSets.effectsFit(
        { failures: errors(a), requirements: caps(c) },
        { failures: errors(b), requirements: caps(d) },
      ),
      subset && c.every(memberOf(d)),
      at,
    );
    assertEquals(
      validatorSets.minus(a, b),
      a.filter((x) => !memberOf(b)(x)),
      at,
    );
    const x = { failures: errors(a), requirements: caps(c) };
    const y = { failures: errors(b), requirements: caps(d) };
    const z = { failures: errors(d), requirements: caps(a) };
    const union = validatorSets.unionEffects([x, y]);
    assertEquals(union.failures, oracleSortedUnique(errors([...a, ...b])), at);
    assertEquals(
      union.requirements,
      oracleSortedUnique(caps([...c, ...d])),
      at,
    );
    assertEquals(validatorSets.unionEffects([y, x]), union, at);
    assertEquals(
      validatorSets.unionEffects([validatorSets.unionEffects([x, y]), z]),
      validatorSets.unionEffects([x, validatorSets.unionEffects([y, z])]),
      at,
    );
    assertEquals(validatorSets.unionEffects([union, union]), union, at);
    bump(tally, subset ? "subset" : "not a subset");
    bump(
      tally,
      validatorSets.sameSet(a, b) ? "same set" : "different sets",
    );
    bump(
      tally,
      validatorSets.minus(a, b).length < a.length
        ? "minus removes"
        : "minus keeps",
    );
  });
  assertEquals(tally, {
    "subset": 1588,
    "not a subset": 1612,
    "same set": 1316,
    "different sets": 1884,
    "minus removes": 1458,
    "minus keeps": 1742,
  });
});

function moduleWithSets(
  failures: readonly string[],
  requirements: readonly string[],
): ModuleIR {
  const span = { source: "a.eff", start: 0, end: 0 };
  const effects = {
    failures: failures.map((f) => `error:${f}` as const),
    requirements: requirements.map((r) => `cap:${r}` as const),
  };
  return {
    format: "light-functional-ir",
    version: 16,
    module: "a",
    sources: ["a.eff"],
    imports: [],
    declarations: [{
      kind: "constant",
      id: "value:a/k",
      name: "k",
      type: {
        kind: "effect",
        result: { kind: "primitive", name: "unit" },
        effects: effects,
      },
      value: {
        kind: "literal",
        value: null,
        type: { kind: "primitive", name: "unit" },
        execution: "effect",
        effects: effects,
        span: span,
      },
      span: span,
    }],
    exports: [],
  };
}

/** A list that is sorted and unique in about a quarter of the draws. */
function maybeSortedList(random: () => number): string[] {
  const raw = randomStringList(random, 6);
  switch (randomBelow(random, 4)) {
    case 0:
      return oracleSortedUnique(raw);
    case 1:
      return raw;
    case 2: {
      const sorted = oracleSortedUnique(raw);
      return sorted.length === 0
        ? sorted
        : sorted.flatMap((item, i) => i === 0 ? [item, item] : [item]);
    }
    default:
      return oracleSortedUnique(raw).reverse();
  }
}

Deno.test("the serializer and the validator accept the same effect sets", () => {
  const sources = new Map([["a.eff", ""]]);
  const tally = sweep((random, _step, tally, at) => {
    const failures = maybeSortedList(random);
    const requirements = maybeSortedList(random);
    const ir = moduleWithSets(failures, requirements);
    const sorted = (list: readonly string[]) =>
      JSON.stringify(list) === JSON.stringify(oracleSortedUnique(list));
    const expected = sorted(failures) && sorted(requirements);
    const serialized = serializeModule(ir);
    const findings = checkSerialization(ir, sources, createReport()).items();
    assertEquals(serialized.ok, expected, at);
    assertEquals(findings.length === 0, expected, at);
    bump(tally, expected ? "both accept" : "both reject");
  });
  assertEquals(tally, { "both accept": 797, "both reject": 2403 });
});

function randomEffectSet(random: () => number): EffectSet {
  const failures = sortedUnique(
    randomStringList(random, 4).map((s) => `error:${s}` as const),
  );
  const requirements = sortedUnique(
    randomStringList(random, 4).map((s) => `cap:${s}` as const),
  );
  const empty = failures.length === 0 && requirements.length === 0;
  return {
    failures: failures,
    requirements: requirements,
    mode: !empty || randomChance(random, 0.5) ? "effect" : "pure",
  };
}

Deno.test("combine, sortedUnion, and without obey the laws of sets", () => {
  const tally = sweep((random, _step, tally, at) => {
    const parts: EffectSet[] = [];
    const count = randomBelow(random, 5);
    for (let i = 0; i < count; i++) parts.push(randomEffectSet(random));
    const all = combine(parts);
    assertEquals(
      all.failures,
      oracleSortedUnique(parts.flatMap((p) => [...p.failures])),
      at,
    );
    assertEquals(
      all.requirements,
      oracleSortedUnique(parts.flatMap((p) => [...p.requirements])),
      at,
    );
    assertEquals(
      all.mode,
      parts.some((p) => p.mode === "effect") ? "effect" : "pure",
      at,
    );
    assertEquals(combine(shuffle(random, parts)), all, at);
    const cut = randomBelow(random, parts.length + 1);
    assertEquals(
      combine([combine(parts.slice(0, cut)), combine(parts.slice(cut))]),
      all,
      at,
    );
    assertEquals(combine([...parts, ...parts]), all, at);
    assertEquals(combine([all, all]), all, at);
    assertEquals(combine([...parts, PURE_EFFECTS]), all, at);
    const lists = parts.map((p) => p.failures);
    const union = sortedUnion(lists);
    assertEquals(union, all.failures, at);
    assertEquals(sortedUnion(shuffle(random, lists)), union, at);
    assertEquals(sortedUnion([...lists, ...lists]), union, at);
    assertEquals(sortedUnion([union, union]), union, at);
    const items = randomStringList(random, 8);
    const removed = secondList(
      random,
      items.filter(() => randomChance(random, 0.5)),
    );
    const rest = without(items, removed);
    assertEquals(rest, items.filter((item) => !removed.includes(item)), at);
    assertEquals(
      items.length - rest.length,
      items.filter((item) => removed.includes(item)).length,
      at,
    );
    bump(tally, parts.length === 0 ? "no parts" : "some parts");
    bump(
      tally,
      rest.length < items.length ? "without removes" : "without keeps",
    );
    bump(tally, all.mode === "effect" ? "combined effect" : "combined pure");
  });
  assertEquals(tally, {
    "no parts": 631,
    "some parts": 2569,
    "without removes": 1294,
    "without keeps": 1906,
    "combined effect": 2555,
    "combined pure": 645,
  });
});
