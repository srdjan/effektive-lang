// Property tests for span tables, source maps, and tool output. Four laws,
// each tested on seeds and not proved.
//
// L1: `buildSpanTable` of generated programs and of generated nesting
//     families equals a brute-force containment search, `recordAtOffset` at
//     each offset equals a linear scan for the shortest containing record, and
//     a nesting of 20,000 records does not throw.
// L2: `decodeVlqList(encodeVlq(n))` gives `[n]` for safe integers, an overlong
//     or malformed input gives the tagged error of a BigInt model, and
//     generated delta sequences give safe absolute positions or an overflow.
// L3: the decoded source map of a generated program, read at each generated
//     offset, equals `mapOffset`, and its segments follow the three rules of
//     the header of `src/core/emit/sourcemap.ts`.
// L4: `parseDenoCheck` of generated `deno check` output equals a model that
//     is built from regular expressions.
//
// "Shortest containing record" in L1 means: among the records that contain the
// offset, the one with the smallest range. Of two records with one range, the
// record that closed first is the inner record. The model uses the closing
// index of the emitter (the position in `EmittedModule.spans`) for this tie.

import { assert, assertEquals, assertThrows } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { Program } from "../src/core/frontend.ts";
import type { Span } from "../src/core/ir.ts";
import {
  buildSourceMap,
  buildSpanTable,
  type EmittedModule,
  encodeVlq,
  mapOffset,
  parseDenoCheck,
  recordAtOffset,
  type SpanTable,
  TypeScriptOutputs,
} from "../src/core/typescript.ts";
import { scanLines } from "./support/line_scan.ts";
import {
  randomBelow,
  randomBetween,
  randomChance,
  randomPick,
  randomSafeInteger,
  shuffle,
} from "./support/random_values.ts";
import { generateProject } from "./support/generate.ts";
import {
  decodeMappings,
  decodeVlqList,
  lookupMapping,
} from "./support/source_map_decoder.ts";

type Counts = Map<string, number>;
type SpanRecordOf = EmittedModule["spans"][number];

function tally(counts: Counts, key: string, by = 1): void {
  if (by === 0) return;
  counts.set(key, (counts.get(key) ?? 0) + by);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// ------------------------------------------------------------------- programs

/** The emitted modules of one generated program, with the outputs that own them. */
interface CompiledProgram {
  readonly label: string;
  readonly texts: ReadonlyMap<string, string>;
  readonly modules: readonly {
    readonly name: string;
    readonly emitted: EmittedModule;
    readonly table: SpanTable;
    readonly mappings: string;
    readonly sources: readonly string[];
  }[];
}

function compile(seed: number, declarations: number): CompiledProgram {
  const label = `seed ${seed}, ${declarations} declarations`;
  const project = generateProject({ declarations, seed });
  const updated = Program("").update({ set: project.sources });
  assert(updated.ok, `${label}: ${JSON.stringify(updated)}`);
  const revision = updated.value;
  const outputs = new TypeScriptOutputs();
  const modules = revision.moduleNames().map((name) => {
    const emitted = outputs.emitted(revision, name);
    const table = outputs.spanTable(revision, name);
    const map = outputs.sourceMap(revision, name);
    assert(emitted?.ok, `${label}, module ${name}: no emit`);
    assert(table?.ok, `${label}, module ${name}: no span table`);
    assert(map?.ok, `${label}, module ${name}: no source map`);
    return {
      name: name,
      emitted: emitted.value,
      table: table.value,
      mappings: map.value.mappings,
      sources: map.value.sources,
    };
  });
  return { label: label, texts: revision.sourceTexts(), modules: modules };
}

// ----------------------------------------------------------------------- L1

/** The closing index of each record: its place in the list of the emitter. */
function closingIndex(
  spans: readonly SpanRecordOf[],
): Map<SpanRecordOf, number> {
  return new Map(spans.map((record, closed) => [record, closed]));
}

function contains(outer: SpanRecordOf, inner: SpanRecordOf): boolean {
  return outer.start <= inner.start && inner.end <= outer.end;
}

/**
 * The innermost record that contains the offset, by a scan of the records in
 * the order of the emitter: the smallest range, and for one range the record
 * that closed first.
 */
function scanRecordAt(
  spans: readonly SpanRecordOf[],
  offset: number,
): SpanRecordOf | undefined {
  let best: SpanRecordOf | undefined;
  for (const record of spans) {
    if (record.end <= record.start) continue;
    if (offset < record.start || offset >= record.end) continue;
    if (
      best === undefined || record.end - record.start < best.end - best.start
    ) {
      best = record;
    }
  }
  return best;
}

/** The smallest record that contains `record` and lies outside it, by a scan. */
function scanParent(
  spans: readonly SpanRecordOf[],
  closed: ReadonlyMap<SpanRecordOf, number>,
  record: SpanRecordOf,
): SpanRecordOf | undefined {
  const own = closed.get(record) ?? -1;
  let best: SpanRecordOf | undefined;
  for (const candidate of spans) {
    if (candidate === record || candidate.end <= candidate.start) continue;
    if (!contains(candidate, record)) continue;
    const sameRange = candidate.start === record.start &&
      candidate.end === record.end;
    if (sameRange && (closed.get(candidate) ?? -1) < own) continue;
    if (
      best === undefined ||
      candidate.end - candidate.start < best.end - best.start ||
      (candidate.end - candidate.start === best.end - best.start &&
        (closed.get(candidate) ?? -1) < (closed.get(best) ?? -1))
    ) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Compares the span table of one emitted module with the scans: the records,
 * their order, the parents, and the answer at each offset from -1 past the
 * end of the text.
 */
function assertTable(
  module: EmittedModule,
  where: string,
  counts: Counts,
): void {
  const table = buildSpanTable(module, undefined);
  const closed = closingIndex(module.spans);
  const nonEmpty = module.spans.filter((record) => record.end > record.start);
  assertEquals(table.records.length, nonEmpty.length, `${where}: records`);
  assertEquals(
    new Set(table.records).size,
    nonEmpty.length,
    `${where}: each record once`,
  );
  for (const record of table.records) {
    assert(closed.has(record), `${where}: a record that was not emitted`);
  }
  for (let i = 1; i < table.records.length; i++) {
    const a = table.records[i - 1];
    const b = table.records[i];
    const inOrder = a.start < b.start ||
      (a.start === b.start &&
        (a.end > b.end ||
          (a.end === b.end && (closed.get(a) ?? 0) > (closed.get(b) ?? 0))));
    assert(inOrder, `${where}: records ${i - 1} and ${i} are out of order`);
    if (a.start === b.start && a.end === b.end) tally(counts, "tied pair");
  }
  table.records.forEach((record, i) => {
    const parent = scanParent(module.spans, closed, record);
    const expected = parent === undefined ? -1 : table.records.indexOf(parent);
    assertEquals(table.parents[i], expected, `${where}: parent of record ${i}`);
    tally(counts, parent === undefined ? "root record" : "nested record");
  });
  for (let offset = -1; offset <= module.text.length + 1; offset++) {
    const expected = scanRecordAt(module.spans, offset);
    const actual = recordAtOffset(table, offset);
    if (actual !== expected) {
      assertEquals(actual, expected, `${where}: offset ${offset}`);
    }
    const span = mapOffset(table, offset);
    if (span !== expected?.span) {
      assertEquals(span, expected?.span, `${where}: mapOffset ${offset}`);
    }
    tally(counts, expected === undefined ? "outside offset" : "inside offset");
  }
  tally(counts, "table");
}

const L1_PROGRAMS = [
  [1, 12],
  [2, 20],
  [3, 28],
  [4, 36],
  [5, 16],
  [6, 24],
] as const;

Deno.test("BP2-29.L1: the span table of generated programs equals the scans", () => {
  const counts: Counts = new Map();
  for (const [seed, declarations] of L1_PROGRAMS) {
    const program = compile(seed, declarations);
    for (const module of program.modules) {
      assertTable(module.emitted, `${program.label}, ${module.name}`, counts);
    }
  }
  assertEquals(sorted(counts), [
    ["inside offset", 25820],
    ["nested record", 731],
    ["outside offset", 10059],
    ["root record", 214],
    ["table", 24],
    ["tied pair", 33],
  ]);
});

/** A generated family of nested records, in the order in which they close. */
function nestingFamily(random: () => number, depth: number): EmittedModule {
  const width = 4 * depth + randomBetween(random, 8, 40);
  const spans: SpanRecordOf[] = [];
  let id = 0;
  function record(start: number, end: number): void {
    spans.push({
      start: start,
      end: end,
      span: { source: "family.eff", start: id, end: id + 1 },
    });
    id++;
  }
  function build(start: number, end: number, levels: number): void {
    if (levels > 0 && end - start >= 2) {
      if (randomChance(random, 0.35)) {
        build(start, end, levels - 1);
      } else if (randomChance(random, 0.5)) {
        build(start + 1, end - 1, levels - 1);
      } else {
        const middle = randomBetween(random, start + 1, end - 1);
        build(start, middle, levels - 1);
        if (randomChance(random, 0.5)) build(middle, end, levels - 1);
      }
    }
    if (randomChance(random, 0.15)) record(start, start);
    record(start, end);
  }
  build(0, width, depth);
  return {
    module: "family",
    path: "family.ts",
    text: "x".repeat(width),
    spans: randomChance(random, 0.5) ? spans : shuffle(random, spans),
    hostAssertions: [],
  };
}

const L1_FAMILY_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const L1_FAMILY_DEPTHS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

Deno.test("BP2-29.L1: the span table of generated nesting families equals the scans", () => {
  const counts: Counts = new Map();
  for (const seed of L1_FAMILY_SEEDS) {
    const random = makeRandom(seed);
    for (const depth of L1_FAMILY_DEPTHS) {
      const module = nestingFamily(random, depth);
      assertTable(module, `seed ${seed}, depth ${depth}`, counts);
    }
  }
  assertEquals(sorted(counts), [
    ["inside offset", 4304],
    ["nested record", 1074],
    ["outside offset", 192],
    ["root record", 64],
    ["table", 64],
    ["tied pair", 337],
  ]);
});

const DEEP_DEPTHS = [1, 2, 3, 1000, 20_000] as const;

Deno.test("BP2-29.L1: a nesting of 20,000 records builds and answers without a throw", () => {
  const counts: Counts = new Map();
  for (const depth of DEEP_DEPTHS) {
    // Strict nesting: record i spans [i, 2 * depth - i), and closes after its child.
    const width = 2 * depth;
    const strict = Array.from({ length: depth }, (_, k): SpanRecordOf => {
      const i = depth - 1 - k;
      return {
        start: i,
        end: width - i,
        span: { source: "deep.eff", start: i, end: i + 1 },
      };
    });
    const strictTable = buildSpanTable({
      module: "deep",
      path: "deep.ts",
      text: "x".repeat(width),
      spans: strict,
      hostAssertions: [],
    }, undefined);
    for (let i = 0; i < depth; i++) {
      assertEquals(
        strictTable.parents[i],
        i - 1,
        `depth ${depth}: parent ${i}`,
      );
    }
    for (const offset of [-1, 0, depth - 1, depth, width - 1, width]) {
      const innermost = Math.min(offset, width - 1 - offset);
      const expected: Span | undefined = innermost < 0 || offset >= width
        ? undefined
        : { source: "deep.eff", start: innermost, end: innermost + 1 };
      assertEquals(
        mapOffset(strictTable, offset),
        expected,
        `depth ${depth}: strict nesting, offset ${offset}`,
      );
      tally(counts, "strict lookup");
    }
    // One range: `depth` records of [0, 1), then one outer record of [0, 2).
    const tied = [
      ...Array.from({ length: depth }, (_, k): SpanRecordOf => ({
        start: 0,
        end: 1,
        span: { source: "deep.eff", start: k, end: k + 1 },
      })),
      {
        start: 0,
        end: 2,
        span: { source: "deep.eff", start: depth, end: depth + 1 },
      },
    ];
    const tiedTable = buildSpanTable({
      module: "deep",
      path: "deep.ts",
      text: "xy",
      spans: tied,
      hostAssertions: [],
    }, undefined);
    assertEquals(
      [-1, 0, 1, 2].map((offset) => mapOffset(tiedTable, offset)),
      [
        undefined,
        { source: "deep.eff", start: 0, end: 1 },
        { source: "deep.eff", start: depth, end: depth + 1 },
        undefined,
      ],
      `depth ${depth}: one range`,
    );
    tally(counts, "tied lookup", 4);
    tally(counts, "depth");
  }
  assertEquals(sorted(counts), [
    ["depth", 5],
    ["strict lookup", 30],
    ["tied lookup", 20],
  ]);
});

// ----------------------------------------------------------------------- L2

const L2_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const L2_INTEGERS = 150;

/** Digits of `rest` in base 32 by BigInt division, as a count. */
function digitCount(value: number): number {
  const rest = value < 0 ? BigInt(-value) * 2n + 1n : BigInt(value) * 2n;
  return Math.max(1, Math.ceil(rest.toString(2).length / 5));
}

Deno.test("BP2-29.L2: a safe integer round trips through the encoder and the decoder", () => {
  const counts: Counts = new Map();
  const edges = [
    0,
    1,
    -1,
    15,
    16,
    -16,
    2 ** 31,
    -(2 ** 31),
    2 ** 52,
    -(2 ** 52),
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
  ];
  for (const seed of L2_SEEDS) {
    const random = makeRandom(seed);
    const drawn = Array.from(
      { length: L2_INTEGERS },
      () => randomSafeInteger(random),
    );
    for (const [step, value] of [...edges, ...drawn].entries()) {
      const n = value + 0;
      const text = encodeVlq(n);
      assertEquals(
        decodeVlqList(text),
        { ok: true, value: [n] },
        `seed ${seed}, step ${step}: ${n} encoded as ${text}`,
      );
      assertEquals(
        text.length,
        digitCount(n),
        `seed ${seed}, step ${step}: ${n}`,
      );
      tally(counts, n < 0 ? "negative" : "non-negative");
      if (Math.abs(n) > 2 ** 40) tally(counts, "large");
    }
  }
  assertEquals(sorted(counts), [
    ["large", 293],
    ["negative", 663],
    ["non-negative", 633],
  ]);
});

Deno.test("BP2-29.L2: the encoder rejects each integer outside the safe range", () => {
  const rejected: readonly (readonly [number, string])[] = [
    [2 ** 53, "cannot encode 9007199254740992 as VLQ"],
    [-(2 ** 53), "cannot encode -9007199254740992 as VLQ"],
    [1.5, "cannot encode 1.5 as VLQ"],
    [Number.NaN, "cannot encode NaN as VLQ"],
    [Infinity, "cannot encode Infinity as VLQ"],
    [-Infinity, "cannot encode -Infinity as VLQ"],
  ];
  for (const [value, message] of rejected) {
    assertThrows(() => encodeVlq(value), Error, message);
  }
  assertEquals(encodeVlq(-0), "A");
});

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const MAX_VLQ = BigInt(Number.MAX_SAFE_INTEGER) * 2n + 1n;

/** One generated group of digits: the low five bits of each digit and whether the last digit continues. */
interface DigitGroup {
  readonly lows: readonly number[];
  readonly unterminated: boolean;
}

function digitGroup(random: () => number, last: boolean): DigitGroup {
  const length = randomBetween(random, 1, 14);
  const lows = Array.from(
    { length: length },
    () => randomPick(random, [0, 0, 0, 1, 31, randomBelow(random, 32)]),
  );
  return { lows: lows, unterminated: last && randomChance(random, 0.25) };
}

/** The text of a digit group: each digit but the last continues. */
function groupText(group: DigitGroup): string {
  return group.lows.map((low, i) =>
    BASE64[low + (i < group.lows.length - 1 || group.unterminated ? 32 : 0)]
  ).join("");
}

type ModelVlq =
  | { readonly ok: true; readonly value: number[] }
  | {
    readonly ok: false;
    readonly error:
      | { readonly tag: "overflow"; readonly index: number }
      | { readonly tag: "truncated"; readonly index: number };
  };

/** The decoding of the groups by the sum of each digit times its place, in BigInt. */
function modelVlq(groups: readonly DigitGroup[]): ModelVlq {
  const values: number[] = [];
  let index = 0;
  for (const group of groups) {
    let sum = 0n;
    for (const [place, low] of group.lows.entries()) {
      sum += BigInt(low) * 32n ** BigInt(place);
      if (sum > MAX_VLQ) {
        return { ok: false, error: { tag: "overflow", index: index + place } };
      }
    }
    index += group.lows.length;
    if (group.unterminated) {
      return { ok: false, error: { tag: "truncated", index: index } };
    }
    const magnitude = Number(sum / 2n);
    values.push(sum % 2n === 1n ? -magnitude : magnitude);
  }
  return { ok: true, value: values };
}

Deno.test("BP2-29.L2: an overlong or unterminated input gives the tagged error of the model", () => {
  const counts: Counts = new Map();
  for (const seed of L2_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 60; step++) {
      const count = randomBetween(random, 1, 3);
      const groups = Array.from(
        { length: count },
        (_, i) => digitGroup(random, i === count - 1),
      );
      const text = groups.map(groupText).join("");
      const expected = modelVlq(groups);
      const actual = decodeVlqList(text);
      assertEquals(actual, expected, `seed ${seed}, step ${step}: ${text}`);
      tally(counts, expected.ok ? "decoded" : expected.error.tag);
    }
  }
  assertEquals(sorted(counts), [
    ["decoded", 249],
    ["overflow", 155],
    ["truncated", 76],
  ]);
});

Deno.test("BP2-29.L2: literal overlong and malformed inputs give exact errors", () => {
  assertEquals(decodeVlqList("gggggggggggB"), {
    ok: false,
    error: { tag: "overflow", index: 11 },
  });
  assertEquals(decodeVlqList("ggggggggggggggggggggA"), {
    ok: true,
    value: [0],
  });
  assertEquals(decodeVlqList("/////////////"), {
    ok: false,
    error: { tag: "overflow", index: 10 },
  });
  assertEquals(decodeVlqList("A!"), {
    ok: false,
    error: { tag: "bad-character", index: 1 },
  });
  assertEquals(decodeVlqList("Ag"), {
    ok: false,
    error: { tag: "truncated", index: 2 },
  });
});

type ModelPositions =
  | {
    readonly ok: true;
    readonly lines: readonly (readonly (readonly (number | undefined)[])[])[];
  }
  | { readonly ok: false; readonly line: number };

/** The deltas of each segment, summed in BigInt, with the safe range checked after each segment. */
function modelPositions(
  lines: readonly (readonly (readonly number[])[])[],
): ModelPositions {
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  const safe = (value: bigint): boolean => value >= -limit && value <= limit;
  const result: (readonly (number | undefined)[])[][] = [];
  let source = 0n;
  let sourceLine = 0n;
  let sourceColumn = 0n;
  for (const [lineIndex, segments] of lines.entries()) {
    let generated = 0n;
    const absolute: (readonly (number | undefined)[])[] = [];
    for (const fields of segments) {
      generated += BigInt(fields[0]);
      if (!safe(generated)) return { ok: false, line: lineIndex };
      if (fields.length === 1) {
        absolute.push([Number(generated), undefined, undefined, undefined]);
        continue;
      }
      source += BigInt(fields[1]);
      sourceLine += BigInt(fields[2]);
      sourceColumn += BigInt(fields[3]);
      if (!safe(source) || !safe(sourceLine) || !safe(sourceColumn)) {
        return { ok: false, line: lineIndex };
      }
      absolute.push([
        Number(generated),
        Number(source),
        Number(sourceLine),
        Number(sourceColumn),
      ]);
    }
    result.push(absolute);
  }
  return { ok: true, lines: result };
}

/** A small delta, a safe integer, or a delta near the limit of the safe range. */
function delta(random: () => number): number {
  const kind = random();
  if (kind < 0.8) return randomBetween(random, -40, 40);
  if (kind < 0.93) return randomSafeInteger(random);
  const sign = randomChance(random, 0.5) ? 1 : -1;
  return sign * (Number.MAX_SAFE_INTEGER - randomBelow(random, 5));
}

Deno.test("BP2-29.L2: generated delta sequences give safe absolute positions or an overflow", () => {
  const counts: Counts = new Map();
  for (const seed of L2_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 60; step++) {
      const lines = Array.from(
        { length: randomBetween(random, 1, 3) },
        () =>
          Array.from({ length: randomBetween(random, 1, 4) }, () => {
            const fields = randomChance(random, 0.2) ? 1 : 4;
            return Array.from({ length: fields }, () => delta(random) + 0);
          }),
      );
      const mappings = lines
        .map((segments) =>
          segments.map((fields) => fields.map(encodeVlq).join("")).join(",")
        )
        .join(";");
      const model = modelPositions(lines);
      const actual = decodeMappings(mappings);
      const where = `seed ${seed}, step ${step}: ${mappings}`;
      if (!model.ok) {
        assertEquals(
          actual,
          { ok: false, error: { tag: "overflow", line: model.line } },
          where,
        );
        tally(counts, "overflow");
        continue;
      }
      assert(actual.ok, where);
      assertEquals(
        actual.value.map((line) =>
          line.map((s) => [s.generatedColumn, s.source, s.line, s.column])
        ),
        model.lines,
        where,
      );
      tally(counts, "safe positions");
    }
  }
  assertEquals(sorted(counts), [
    ["overflow", 222],
    ["safe positions", 258],
  ]);
});

// ----------------------------------------------------------------------- L3

const L3_PROGRAMS = [
  [11, 10],
  [12, 18],
  [13, 26],
  [14, 34],
  [15, 14],
  [16, 22],
] as const;

/** The target of a generated offset: the source file, and the zero-based line and column of the span start. */
function targetAt(
  table: SpanTable,
  texts: ReadonlyMap<string, string>,
  offset: number,
): readonly [string, number, number] | undefined {
  const span = mapOffset(table, offset);
  if (span === undefined) return undefined;
  const position = scanLines(texts.get(span.source) ?? "").at(span.start);
  return [span.source, position.line - 1, position.column - 1];
}

Deno.test("BP2-29.L3: the decoded source map equals mapOffset and has the three segment rules", () => {
  const counts: Counts = new Map();
  for (const [seed, declarations] of L3_PROGRAMS) {
    const program = compile(seed, declarations);
    for (const module of program.modules) {
      const { table, emitted } = module;
      const where = `${program.label}, module ${module.name}`;
      const decoded = decodeMappings(module.mappings);
      assert(decoded.ok, `${where}: ${JSON.stringify(decoded)}`);
      const lines = decoded.value;
      assertEquals(lines.length, table.lineStarts.length, `${where}: lines`);
      const directory = table.path.slice(0, table.path.lastIndexOf("/") + 1);
      const segmentTarget = (
        segment: (typeof lines)[number][number],
      ): readonly [string, number, number] | undefined =>
        segment.source === undefined ? undefined : [
          directory + module.sources[segment.source],
          segment.line ?? -1,
          segment.column ?? -1,
        ];
      const scan = scanLines(emitted.text);
      // The decoded map at each generated offset equals mapOffset.
      for (let offset = 0; offset < emitted.text.length; offset++) {
        const at = scan.at(offset);
        const found = lookupMapping(lines, at.line - 1, at.column - 1);
        const actual = found === undefined ? undefined : segmentTarget(found);
        const expected = targetAt(table, program.texts, offset);
        if (
          actual?.[0] !== expected?.[0] || actual?.[1] !== expected?.[1] ||
          actual?.[2] !== expected?.[2]
        ) {
          assertEquals(actual, expected, `${where}: offset ${offset}`);
        }
        tally(
          counts,
          expected === undefined ? "unmapped offset" : "mapped offset",
        );
      }
      // Rule 1 and rule 2 of the header: segments at record starts, record
      // ends, and line starts, and only there.
      const points = new Set<number>(table.lineStarts);
      for (const record of table.records) {
        points.add(record.start);
        if (record.end < table.textLength) points.add(record.end);
      }
      const segmentOffsets = new Set<number>();
      for (const [lineIndex, segments] of lines.entries()) {
        const lineStart = table.lineStarts[lineIndex];
        const lineEnd = lineIndex + 1 < table.lineStarts.length
          ? table.lineStarts[lineIndex + 1]
          : table.textLength;
        let previous: (typeof segments)[number] | undefined;
        for (const segment of segments) {
          const offset = lineStart + segment.generatedColumn;
          assert(
            offset < lineEnd,
            `${where}: a segment past line ${lineIndex}`,
          );
          assert(
            points.has(offset),
            `${where}: segment at ${offset} is at no record start, end, or line start`,
          );
          segmentOffsets.add(offset);
          if (previous !== undefined) {
            assert(
              segment.generatedColumn > previous.generatedColumn,
              `${where}: segments of line ${lineIndex} are not ordered`,
            );
            assertEquals(
              segmentTarget(segment) === undefined &&
                segmentTarget(previous) === undefined,
              false,
              `${where}: two unmapped segments in a row at ${offset}`,
            );
            const a = segmentTarget(segment);
            const b = segmentTarget(previous);
            assert(
              a === undefined || b === undefined ||
                a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2],
              `${where}: equal targets in a row at ${offset}`,
            );
          } else {
            assert(
              segmentTarget(segment) !== undefined,
              `${where}: line ${lineIndex} starts with an unmapped segment`,
            );
          }
          previous = segment;
          tally(counts, "segment");
        }
      }
      for (const point of points) {
        if (point >= table.textLength) continue;
        const line = scan.at(point).line - 1;
        const isLineStart = point === table.lineStarts[line];
        const here = targetAt(table, program.texts, point);
        const before = isLineStart
          ? undefined
          : targetAt(table, program.texts, point - 1);
        const changes = here === undefined
          ? before !== undefined
          : before === undefined || here[0] !== before[0] ||
            here[1] !== before[1] || here[2] !== before[2];
        assertEquals(
          segmentOffsets.has(point),
          changes,
          `${where}: segment at point ${point}`,
        );
        tally(counts, changes ? "point with a segment" : "point merged");
      }
      tally(counts, "module");
    }
  }
  assertEquals(sorted(counts), [
    ["mapped offset", 25600],
    ["module", 24],
    ["point merged", 887],
    ["point with a segment", 1786],
    ["segment", 1786],
    ["unmapped offset", 9606],
  ]);
});

Deno.test("BP2-29.L3: a missing source text gives the tagged error", () => {
  const program = compile(11, 10);
  const module = program.modules[2];
  assertEquals(buildSourceMap(module.table, new Map()), {
    ok: false,
    error: { tag: "missing-source", source: "m00.eff" },
  });
});

// ----------------------------------------------------------------------- L4

const UNDEFINED_ADVICE =
  " Consider adding 'undefined' to the types of the target's properties.";

/** The expected diagnostics, by a model from regular expressions. */
function modelDenoCheck(text: string, root: string): {
  readonly diagnostics: readonly {
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly code: number;
    readonly message: string;
    readonly detail: string;
  }[];
  readonly other: readonly string[];
} {
  const HEADER = /^TS(\d+) \[(?:ERROR|WARN)\]: ([^\r\n]*)$/;
  const LOCATION = /^\s+at (file:\/\/\S+):(\d+):(\d+)$/;
  const PROGRESS = /^(Check|Download|Resolving|Initialize) /;
  const SUMMARY = /^error: Type checking failed\.$|^Found \d+ errors?\.$/;
  const windows = /\\/.test(root) && !/^\//.test(root);
  const slashed = windows ? root.replace(/\\/g, "/") : root;
  const prefix = /\/$/.test(slashed) ? slashed : slashed + "/";
  const pathOf = (url: string): string => {
    const raw = url.replace(/^file:\/\//, "");
    let path = raw;
    try {
      path = decodeURIComponent(raw);
    } catch {
      path = raw;
    }
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
  };
  const diagnostics: {
    file: string;
    line: number;
    column: number;
    code: number;
    message: string;
    detail: string;
  }[] = [];
  const other: string[] = [];
  let open:
    | {
      code: number;
      message: string;
      detail: string[];
      location: { file: string; line: number; column: number } | undefined;
    }
    | undefined;
  const close = (): void => {
    if (open === undefined) return;
    if (open.location === undefined) {
      other.push(`TS${open.code}: ${open.message}`);
    } else {
      diagnostics.push({
        file: open.location.file.startsWith(prefix)
          ? open.location.file.slice(prefix.length)
          : open.location.file,
        line: open.location.line,
        column: open.location.column,
        code: open.code,
        message: open.message,
        detail: open.detail.join("\n"),
      });
    }
    open = undefined;
  };
  for (const raw of text.split(/\r?\n/)) {
    const header = HEADER.exec(raw);
    if (header !== null) {
      close();
      open = {
        code: Number(header[1]),
        message: header[2].endsWith(UNDEFINED_ADVICE)
          ? header[2].slice(0, -UNDEFINED_ADVICE.length)
          : header[2],
        detail: [],
        location: undefined,
      };
      continue;
    }
    if (open !== undefined) {
      if (SUMMARY.test(raw) || /^error: /.test(raw)) {
        close();
      } else {
        if (open.location !== undefined) continue;
        const location = LOCATION.exec(raw);
        if (location !== null) {
          open.location = {
            file: pathOf(location[1]),
            line: Number(location[2]),
            column: Number(location[3]),
          };
        } else {
          open.detail.push(raw);
        }
        continue;
      }
    }
    if (raw.trim() === "" || PROGRESS.test(raw) || SUMMARY.test(raw)) continue;
    other.push(raw);
  }
  close();
  return { diagnostics: diagnostics, other: other };
}

const ROOTS = [
  "/work/proj",
  "/work/proj/",
  "/",
  "C:\\work\\proj",
  "C:/work/proj",
] as const;

const URL_PATHS = [
  "/work/proj/src/x.ts",
  "/work/proj/a%20b.ts",
  "/work/proj/%zz.ts",
  "/work/proj/%E2%80%A8.ts",
  "/work/other/y.ts",
  "/x.ts",
  "/C:/work/proj/z.ts",
  "/c:/work/proj/w.ts",
  "/%43:/work/proj/q.ts",
  "/C:x.ts",
  "/C:/",
  "/work/proj/a:b.ts",
] as const;

const MESSAGE_PARTS = [
  "Type 'string' is not assignable to type 'number'.",
  " [ERROR]: ",
  " [WARN]: ",
  "[ERROR]: ",
  "TS2322",
  "\u2028",
  "\u2029",
  "\r",
  "\t",
  "\u00e9",
  "",
  UNDEFINED_ADVICE,
] as const;

const BAD_HEADERS = [
  "TS [ERROR]: no code",
  "TS12x [ERROR]: letters in the code",
  "TS12  [ERROR]: two spaces",
  "TS12 [INFO]: another severity",
  "TS12 [ERROR]:no space",
  "ts12 [ERROR]: lower case",
  "TS\uFF11\uFF12 [ERROR]: wide digits",
  " TS12 [ERROR]: leading space",
  "TS12[ERROR]: no space before",
] as const;

const DETAIL_LINES = [
  "",
  "    ",
  "    const x: number = 'a';",
  "          ~",
  "  The expected type comes from property 'a'.",
  "TS99 [ERROR]: a header inside the detail",
  "Found 3 errors.",
  "Check file:///work/proj/x.ts",
  "warning: unrelated",
] as const;

const OTHER_LINES = [
  'error: Module not found "file:///work/proj/missing.ts".',
  "error: Type checking failed.",
  "Found 2 errors.",
  "Found 1 error.",
  "Found  errors.",
  "Found x errors.",
  "Check file:///work/proj/a.ts",
  "Download https://example.com/x.ts",
  "Resolving jsr:@std/assert",
  "Initialize x",
  "Checking file:///work/proj/a.ts",
  "",
  "   ",
  "\t",
  "warning: something",
  "plain text",
  "\u2028",
] as const;

const LOCATION_FORMS = [
  (url: string) => `    at file://${url}:3:7`,
  (url: string) => `\tat file://${url}:12:1`,
  (url: string) => `  at file://${url}:3:7:9`,
  (url: string) => `at file://${url}:3:7`,
  (url: string) => `    at file://${url}:3`,
  (url: string) => `    at file://${url}:x:7`,
  (url: string) => `    at file://${url}:3:7 `,
  (url: string) => `    at https://example.com${url}:3:7`,
  (url: string) => `    at file://${url} x:3:7`,
  (url: string) => `\u00a0\u00a0at file://${url}:4:9`,
  (url: string) => `    at file://${url}::7`,
] as const;

function messageOf(random: () => number): string {
  return Array.from(
    { length: randomBetween(random, 1, 4) },
    () => randomPick(random, MESSAGE_PARTS),
  ).join("");
}

function headerOf(random: () => number): string {
  if (randomChance(random, 0.15)) return randomPick(random, BAD_HEADERS);
  const severity = randomChance(random, 0.7) ? "ERROR" : "WARN";
  const code = randomChance(random, 0.1)
    ? "0" + randomBelow(random, 1000)
    : String(randomBetween(random, 1000, 7999));
  return `TS${code} [${severity}]: ${messageOf(random)}`;
}

/** A block of lines: a header, detail lines, a location, and a note after it. */
function blockOf(random: () => number): readonly string[] {
  const lines: string[] = [headerOf(random)];
  for (let i = randomBelow(random, 3); i > 0; i--) {
    lines.push(randomPick(random, DETAIL_LINES));
  }
  if (randomChance(random, 0.85)) {
    const form = randomPick(random, LOCATION_FORMS);
    lines.push(form(randomPick(random, URL_PATHS)));
    if (randomChance(random, 0.3)) {
      lines.push(`    at file:///work/proj/related.ts:1:1`);
    }
    if (randomChance(random, 0.3)) {
      lines.push(randomPick(random, DETAIL_LINES));
    }
  }
  return lines;
}

/** One output of `deno check`: progress lines, blocks, noise, and a summary. */
function outputOf(random: () => number): string {
  const lines: string[] = [];
  for (let i = randomBelow(random, 3); i > 0; i--) {
    lines.push(randomPick(random, OTHER_LINES));
  }
  for (let i = randomBetween(random, 1, 5); i > 0; i--) {
    if (randomChance(random, 0.3)) {
      lines.push(randomPick(random, OTHER_LINES));
    } else {
      lines.push(...blockOf(random));
    }
  }
  if (randomChance(random, 0.7)) lines.push("Found 2 errors.");
  const separator = randomPick(random, ["\n", "\r\n", "mixed"]);
  return lines
    .map((line, i) =>
      i === lines.length - 1
        ? line
        : line + (separator === "mixed"
          ? randomPick(random, ["\n", "\r\n"])
          : separator)
    )
    .join("");
}

const L4_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const L4_OUTPUTS = 120;

Deno.test("BP2-29.L4: parseDenoCheck of generated output equals the model from regular expressions", () => {
  const counts: Counts = new Map();
  for (const seed of L4_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < L4_OUTPUTS; step++) {
      const text = outputOf(random);
      const root = randomPick(random, ROOTS);
      const actual = parseDenoCheck(text, root);
      const expected = modelDenoCheck(text, root);
      assertEquals(
        actual,
        expected,
        `seed ${seed}, step ${step}, root ${root}: ${JSON.stringify(text)}`,
      );
      tally(counts, "output");
      tally(counts, "diagnostic", expected.diagnostics.length);
      tally(counts, "other line", expected.other.length);
      for (const diagnostic of expected.diagnostics) {
        if (/[\u2028\u2029]/.test(diagnostic.message)) {
          tally(counts, "separator in a message");
        }
        if (/\[(?:ERROR|WARN)\]: /.test(diagnostic.message)) {
          tally(counts, "marker in a message");
        }
        if (!diagnostic.file.startsWith("/")) tally(counts, "relative file");
      }
    }
  }
  assertEquals(sorted(counts), [
    ["diagnostic", 673],
    ["marker in a message", 262],
    ["other line", 2663],
    ["output", 960],
    ["relative file", 438],
    ["separator in a message", 208],
  ]);
});

Deno.test("BP2-29.L4: literal outputs give exact diagnostics", () => {
  assertEquals(
    parseDenoCheck(
      "TS2322 [WARN]: a [ERROR]: b\n    at file:///work/proj/x.ts:3:4\n",
      "/work/proj",
    ),
    {
      diagnostics: [{
        file: "x.ts",
        line: 3,
        column: 4,
        code: 2322,
        message: "a [ERROR]: b",
        detail: "",
      }],
      other: [],
    },
  );
  assertEquals(
    parseDenoCheck(
      "TS2322 [ERROR]: a\u2028b\u2029c\n    at file:///work/proj/x.ts:3:4\n",
      "/work/proj",
    ),
    {
      diagnostics: [{
        file: "x.ts",
        line: 3,
        column: 4,
        code: 2322,
        message: "a\u2028b\u2029c",
        detail: "",
      }],
      other: [],
    },
  );
  assertEquals(
    parseDenoCheck(
      "TS2322 [ERROR]: m\n    at file:///C:/work/proj/src/x.ts:1:2\n",
      "C:\\work\\proj",
    ),
    {
      diagnostics: [{
        file: "src/x.ts",
        line: 1,
        column: 2,
        code: 2322,
        message: "m",
        detail: "",
      }],
      other: [],
    },
  );
  assertEquals(
    parseDenoCheck("TS1 [ERROR]: a\rb\nFound 1 error.\n", "/work/proj"),
    { diagnostics: [], other: ["TS1 [ERROR]: a\rb"] },
  );
});
