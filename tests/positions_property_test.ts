// Property tests for positions and text offsets. Five laws, each tested on
// seeds and not proved.
//
// L1: for text with LF, CRLF, lone CR, astral characters, and lone surrogates,
// each offset maps to a position and back to itself through `positionOf`, the
// emit span helpers, the LSP position helpers, and the CLI diagnostic format,
// and `lineIndexOf` puts each offset between two line starts. L2: the LSP
// offset is inside the text and does not decrease when the position increases.
// L3: `compareSpans` is a total order. L4: `applyContentChanges` equals a model
// that cuts the text at offsets. L5: `uriToPath` inverts `pathToUri` on both
// path platforms.
//
// Units. Every offset and column in these helpers counts UTF-16 code units, as
// a JavaScript string index does (`src/core/ir.ts` Span, `src/lsp/positions.ts`
// header). A position inside a surrogate pair is not corrected, so the round
// trip also holds for an offset between the two halves of a pair, and for a
// lone surrogate. An offset between the CR and the LF of a CRLF has no position
// of its own: the LSP helpers map it to the line end, and `positionOf` gives it
// the column after the CR.
//
// The oracle is a model of the text as a list of lines. It reads the text with
// one regular expression, `/\r\n|\n|\r/g`, and never calls `lineStarts`.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  buildSpanTable,
  type EmittedModule,
  offsetOfGenerated,
} from "../src/core/typescript.ts";
import {
  lineIndexOf,
  lineStarts,
  makeDiagnostic,
  makeDiagnosticWithRelated,
  positionOf,
  type Span,
} from "../src/core/frontend.ts";
import { compareSpans } from "../src/core/source.ts";
import { formatDiagnostics } from "../src/cli/format.ts";
import {
  applyContentChanges,
  offsetToPosition,
  type PathPlatform,
  pathToUri,
  positionToOffset,
  uriToPath,
} from "../src/lsp/positions.ts";
import type { Position, TextChange } from "../src/lsp/protocol.ts";
import {
  randomBelow,
  randomBetween,
  randomChance,
  randomPick,
} from "./support/random_values.ts";

type Random = () => number;
type Counts = Map<string, number>;

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

function tally(counts: Counts, key: string, by = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + by);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// ----------------------------------------------------------- text and model

const PIECES = [
  "a",
  "b",
  "x y",
  "\n",
  "\n",
  "\r\n",
  "\r\n",
  "\r",
  "\u{1F600}",
  "\u{1D11E}",
  "\u00e9",
  "\ud800",
  "\udc00",
] as const;

/** Text of 0 to `maxPieces` pieces: letters, the three terminators, pairs, and lone surrogates. */
function randomPositionText(random: Random, maxPieces: number): string {
  const count = randomBelow(random, maxPieces + 1);
  let text = "";
  for (let i = 0; i < count; i++) text += randomPick(random, PIECES);
  return text;
}

type Line = {
  /** The offset of the first character. */
  readonly start: number;
  /** The offset of the terminator, or of the text end. */
  readonly end: number;
  /** The start of the next line. The last line has `text.length + 1`. */
  readonly next: number;
};

/** The lines of a text, from one regular expression and no `lineStarts`. */
function modelLines(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (const match of text.matchAll(/\r\n|\n|\r/g)) {
    const end = match.index;
    lines.push({ start, end, next: end + match[0].length });
    start = end + match[0].length;
  }
  lines.push({ start, end: text.length, next: text.length + 1 });
  return lines;
}

function modelLineOf(lines: readonly Line[], offset: number): number {
  return lines.findIndex((l) => offset >= l.start && offset < l.next);
}

/** True for an offset between the CR and the LF of a CRLF. */
function insideCrlf(text: string, offset: number): boolean {
  return text.charAt(offset - 1) === "\r" && text.charAt(offset) === "\n";
}

const PAIR = /[\ud800-\udbff][\udc00-\udfff]/;
const LONE_SURROGATE =
  /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** The shape of a text, for the counts. */
function shapeOf(text: string): string[] {
  const shapes: string[] = [];
  if (text.includes("\r\n")) shapes.push("crlf");
  if (/\r(?!\n)/.test(text)) shapes.push("cr");
  if (/(?<!\r)\n/.test(text)) shapes.push("lf");
  if (PAIR.test(text)) shapes.push("pair");
  if (LONE_SURROGATE.test(text)) shapes.push("lone");
  if (text === "") shapes.push("empty");
  return shapes;
}

// --------------------------------------------------------------------- L1

const L1_TEXTS = 150;
const L1_PIECES = 36;

function assertCounts(
  actual: Counts,
  expected: readonly (readonly [string, number])[],
): void {
  assertEquals(sorted(actual), expected);
}

Deno.test("BP2-25.L1: lineStarts, lineIndexOf, and positionOf follow the line model", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < L1_TEXTS; step++) {
      const text = randomPositionText(random, L1_PIECES);
      const at = `seed ${seed} step ${step} text ${JSON.stringify(text)}`;
      const lines = modelLines(text);
      const starts = lineStarts(text);
      assertEquals([...starts], lines.map((l) => l.start), `${at}: starts`);
      for (let i = 1; i < starts.length; i++) {
        assert(starts[i - 1] < starts[i], `${at}: starts ascend at ${i}`);
      }
      for (const shape of shapeOf(text)) tally(counts, `text:${shape}`);
      for (let offset = 0; offset <= text.length; offset++) {
        const where = `${at} offset ${offset}`;
        const index = lineIndexOf(starts, offset);
        assertEquals(index, modelLineOf(lines, offset), `${where}: line`);
        assert(starts[index] <= offset, `${where}: start at or before`);
        assert(
          index + 1 === starts.length || offset < starts[index + 1],
          `${where}: next start after`,
        );
        const position = positionOf(starts, text, offset);
        assertEquals(
          position,
          { line: index + 1, column: offset - lines[index].start + 1 },
          `${where}: position`,
        );
        assertEquals(
          starts[position.line - 1] + position.column - 1,
          offset,
          `${where}: round trip`,
        );
        tally(counts, "offsets");
        if (insideCrlf(text, offset)) tally(counts, "offsets:inside-crlf");
      }
      assertEquals(
        positionOf(starts, text, text.length + 1 + randomBelow(random, 9)),
        positionOf(starts, text, text.length),
        `${at}: clamp past the end`,
      );
      assertEquals(
        positionOf(starts, text, -1 - randomBelow(random, 9)),
        { line: 1, column: 1 },
        `${at}: clamp before the start`,
      );
      tally(counts, "clamps");
    }
  }
  assertCounts(counts, COUNTS_L1_CORE);
});

const COUNTS_L1_CORE: readonly (readonly [string, number])[] = [
  ["clamps", 1200],
  ["offsets", 32102],
  ["offsets:inside-crlf", 3484],
  ["text:cr", 750],
  ["text:crlf", 1011],
  ["text:empty", 23],
  ["text:lf", 954],
  ["text:lone", 971],
  ["text:pair", 999],
];

Deno.test("BP2-25.L1: the emit helpers invert positionOf and refuse a position out of range", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed + 1000);
    for (let step = 0; step < L1_TEXTS; step++) {
      const text = randomPositionText(random, L1_PIECES);
      const at = `seed ${seed} step ${step} text ${JSON.stringify(text)}`;
      const emitted: EmittedModule = {
        module: "m",
        path: "m.ts",
        text,
        spans: [],
        hostAssertions: [],
      };
      const table = buildSpanTable(emitted, undefined);
      const lines = modelLines(text);
      for (let offset = 0; offset <= text.length; offset++) {
        const index = modelLineOf(lines, offset);
        const line = index + 1;
        const column = offset - lines[index].start + 1;
        assertEquals(
          offsetOfGenerated(table, line, column),
          offset,
          `${at} offset ${offset}: ${line}:${column}`,
        );
        tally(counts, "round-trips");
      }
      const last = lines.length - 1;
      const past = text.length - lines[last].start + 2;
      const refused: readonly (readonly [string, number, number])[] = [
        ["line 0", 0, 1],
        ["line below 0", -1, 1],
        ["line past the last", lines.length + 1, 1],
        ["column 0", 1, 0],
        ["column past the text end", lines.length, past],
        ["fractional line", 1.5, 1],
        ["fractional column", 1, 1.5],
        ["NaN column", 1, NaN],
      ];
      for (const [name, line, column] of refused) {
        assertEquals(
          offsetOfGenerated(table, line, column),
          undefined,
          `${at}: ${name}`,
        );
        tally(counts, `refused:${name}`);
      }
    }
  }
  assertCounts(counts, COUNTS_L1_EMIT);
});

const COUNTS_L1_EMIT: readonly (readonly [string, number])[] = [
  ["refused:NaN column", 1200],
  ["refused:column 0", 1200],
  ["refused:column past the text end", 1200],
  ["refused:fractional column", 1200],
  ["refused:fractional line", 1200],
  ["refused:line 0", 1200],
  ["refused:line below 0", 1200],
  ["refused:line past the last", 1200],
  ["round-trips", 33209],
];

Deno.test("BP2-25.L1: the LSP helpers round-trip each offset that is not inside a CRLF", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed + 2000);
    for (let step = 0; step < L1_TEXTS; step++) {
      const text = randomPositionText(random, L1_PIECES);
      const at = `seed ${seed} step ${step} text ${JSON.stringify(text)}`;
      const lines = modelLines(text);
      const starts = lineStarts(text);
      for (const shape of shapeOf(text)) tally(counts, `text:${shape}`);
      for (let offset = 0; offset <= text.length; offset++) {
        const where = `${at} offset ${offset}`;
        const index = modelLineOf(lines, offset);
        const line = lines[index];
        const expected: Position = {
          line: index,
          character: Math.min(offset, line.end) - line.start,
        };
        const position = offsetToPosition(text, starts, offset);
        assertEquals(position, expected, `${where}: position`);
        const back = positionToOffset(text, starts, position);
        if (insideCrlf(text, offset)) {
          assertEquals(back, offset - 1, `${where}: inside a CRLF`);
          tally(counts, "inside-crlf");
        } else {
          assertEquals(back, offset, `${where}: round trip`);
          tally(counts, "round-trips");
        }
        if (
          offset > 0 && offset < text.length &&
          /[\ud800-\udbff]/.test(text.charAt(offset - 1)) &&
          /[\udc00-\udfff]/.test(text.charAt(offset))
        ) {
          tally(counts, "inside-pair");
        }
      }
    }
  }
  assertCounts(counts, COUNTS_L1_LSP);
});

const COUNTS_L1_LSP: readonly (readonly [string, number])[] = [
  ["inside-crlf", 3439],
  ["inside-pair", 3339],
  ["round-trips", 28846],
  ["text:cr", 732],
  ["text:crlf", 997],
  ["text:empty", 26],
  ["text:lf", 983],
  ["text:lone", 985],
  ["text:pair", 992],
];

/** A diagnostic span with offsets of 0 to the text length plus 3. */
function randomOffset(random: Random, text: string): number {
  return randomBetween(random, 0, text.length + 3);
}

Deno.test("BP2-25.L1: a printed diagnostic position is a valid one-based position of the text", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed + 3000);
    for (let step = 0; step < L1_TEXTS; step++) {
      const text = randomPositionText(random, L1_PIECES);
      const at = `seed ${seed} step ${step} text ${JSON.stringify(text)}`;
      const lines = modelLines(text);
      const starts = lineStarts(text);
      const span = (path: string): Span => {
        const start = randomOffset(random, text);
        return { source: path, start, end: start };
      };
      const main = span("f.eff");
      const noteSpan = span("g.eff");
      const diagnostic = makeDiagnosticWithRelated(
        "unknown-name/001",
        "m",
        main,
        [{ span: noteSpan, message: "n" }],
      );
      const out = formatDiagnostics([diagnostic], () => text);
      assertEquals(out.length, 2, `${at}: one line and one note`);
      const head = /^f\.eff:(\d+):(\d+): error unknown-name\/001: m$/.exec(
        out[0],
      );
      const note = /^g\.eff:(\d+):(\d+): note: n$/.exec(out[1]);
      assert(head !== null && note !== null, `${at}: ${out.join(" | ")}`);
      for (const [match, given] of [[head, main], [note, noteSpan]] as const) {
        const line = Number(match[1]);
        const column = Number(match[2]);
        const where = `${at} offset ${given.start}`;
        assert(line >= 1 && line <= lines.length, `${where}: line ${line}`);
        const row = lines[line - 1];
        assert(
          column >= 1 && column <= row.next - row.start,
          `${where}: column ${column}`,
        );
        assertEquals(
          row.start + column - 1,
          Math.min(given.start, text.length),
          `${where}: round trip`,
        );
        assertEquals(
          { line, column },
          positionOf(starts, text, given.start),
          `${where}: same as positionOf`,
        );
        tally(counts, given.start > text.length ? "past-end" : "inside");
      }
      assertEquals(
        formatDiagnostics(
          [makeDiagnostic("unknown-name/001", "m", main)],
          () => undefined,
        ),
        ["f.eff:1:1: error unknown-name/001: m"],
        `${at}: no text gives 1:1`,
      );
      tally(counts, "unreadable");
    }
  }
  assertCounts(counts, COUNTS_L1_CLI);
});

const COUNTS_L1_CLI: readonly (readonly [string, number])[] = [
  ["inside", 1993],
  ["past-end", 407],
  ["unreadable", 1200],
];

// --------------------------------------------------------------------- L2

const L2_TEXTS = 150;

type Probe = { readonly line: number; readonly character: number };

function randomProbe(
  random: Random,
  text: string,
  lines: readonly Line[],
  negative: boolean,
): Probe {
  const low = negative ? -3 : 0;
  const line = randomChance(random, 0.1)
    ? 1_000_000_000
    : randomBetween(random, low, lines.length + 2);
  const character = randomChance(random, 0.1)
    ? 1_000_000_000
    : randomBetween(random, -3, text.length + 3);
  return { line, character };
}

/** The offset that the documented rule gives, without `lineEnd`. */
function modelOffset(
  text: string,
  lines: readonly Line[],
  position: Probe,
): number {
  if (position.line >= lines.length) return text.length;
  const line = lines[Math.max(0, position.line)];
  return Math.min(line.start + Math.max(0, position.character), line.end);
}

function compareProbes(a: Probe, b: Probe): number {
  return a.line - b.line || a.character - b.character;
}

Deno.test("BP2-25.L2: the LSP offset is inside the text and does not decrease", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed + 4000);
    for (let step = 0; step < L2_TEXTS; step++) {
      const text = randomPositionText(random, L1_PIECES);
      const at = `seed ${seed} step ${step} text ${JSON.stringify(text)}`;
      const lines = modelLines(text);
      const starts = lineStarts(text);
      const probes = Array.from(
        { length: 14 },
        (_, i) => randomProbe(random, text, lines, i < 4),
      );
      for (const probe of probes) {
        const where = `${at} position ${JSON.stringify(probe)}`;
        const offset = positionToOffset(text, starts, probe);
        assert(
          Number.isInteger(offset) && offset >= 0 && offset <= text.length,
          `${where}: offset ${offset} out of range`,
        );
        assertEquals(
          offset,
          modelOffset(text, lines, probe),
          `${where}: model`,
        );
        tally(
          counts,
          probe.line < 0
            ? "negative-line"
            : probe.line >= lines.length
            ? "line-past-end"
            : probe.character > lines[probe.line].end - lines[probe.line].start
            ? "character-past-line-end"
            : "inside",
        );
      }
      const ordered = probes.filter((p) => p.line >= 0).sort(compareProbes);
      for (let i = 1; i < ordered.length; i++) {
        const before = positionToOffset(text, starts, ordered[i - 1]);
        const after = positionToOffset(text, starts, ordered[i]);
        assert(
          before <= after,
          `${at}: ${JSON.stringify(ordered[i - 1])} gives ${before}, ` +
            `then ${JSON.stringify(ordered[i])} gives ${after}`,
        );
        tally(counts, "monotone-pairs");
      }
      const offsets = Array.from(
        { length: 10 },
        () => randomBetween(random, -3, text.length + 3),
      ).sort((a, b) => a - b);
      let previous: Position | undefined;
      for (const offset of offsets) {
        const position = offsetToPosition(text, starts, offset);
        const back = positionToOffset(text, starts, position);
        assert(
          back >= 0 && back <= text.length,
          `${at} offset ${offset}: back ${back} out of range`,
        );
        if (previous !== undefined) {
          assert(
            compareProbes(previous, position) <= 0,
            `${at} offset ${offset}: ${JSON.stringify(previous)} then ${
              JSON.stringify(position)
            }`,
          );
          tally(counts, "monotone-offsets");
        }
        previous = position;
      }
    }
  }
  assertCounts(counts, COUNTS_L2);
});

const COUNTS_L2: readonly (readonly [string, number])[] = [
  ["character-past-line-end", 7750],
  ["inside", 1786],
  ["line-past-end", 6247],
  ["monotone-offsets", 10800],
  ["monotone-pairs", 14583],
  ["negative-line", 1017],
];

// --------------------------------------------------------------------- L3

const L3_STEPS = 400;
const SOURCES = [
  "a",
  "a",
  "a",
  "a",
  "b",
  "\u00e9",
  "\u{1F600}",
  "\uffff",
] as const;

function randomSpan(random: Random): Span {
  return {
    source: randomPick(random, SOURCES),
    start: randomBetween(random, 0, 2),
    end: randomBetween(random, 0, 2),
  };
}

function sign(value: number): number {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

/** The expected sign: source in code-unit order, then start, then end. */
function modelCompare(a: Span, b: Span): number {
  if (a.source !== b.source) return a.source < b.source ? -1 : 1;
  if (a.start !== b.start) return a.start < b.start ? -1 : 1;
  if (a.end !== b.end) return a.end < b.end ? -1 : 1;
  return 0;
}

Deno.test("BP2-25.L3: compareSpans is a total order by source, start, and end", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed + 5000);
    for (let step = 0; step < L3_STEPS; step++) {
      const triple = [
        randomSpan(random),
        randomSpan(random),
        randomSpan(random),
      ];
      const [a, b, c] = triple;
      const at = `seed ${seed} step ${step} ${JSON.stringify(triple)}`;
      assertEquals(compareSpans(a, a), 0, `${at}: reflexive`);
      for (const [x, y] of [[a, b], [b, c], [a, c]] as const) {
        const forward = sign(compareSpans(x, y));
        assertEquals(
          forward,
          -sign(compareSpans(y, x)),
          `${at}: antisymmetric`,
        );
        assertEquals(forward, modelCompare(x, y), `${at}: model`);
        tally(
          counts,
          forward === 0
            ? "equal"
            : x.source !== y.source
            ? "by-source"
            : x.start !== y.start
            ? "by-start"
            : "by-end",
        );
      }
      for (const [x, y, z] of permutations(a, b, c)) {
        if (compareSpans(x, y) <= 0 && compareSpans(y, z) <= 0) {
          assert(compareSpans(x, z) <= 0, `${at}: transitive`);
          tally(counts, "chains");
        }
      }
      const order = [a, b, c].sort(compareSpans);
      assert(
        compareSpans(order[0], order[1]) <= 0 &&
          compareSpans(order[1], order[2]) <= 0 &&
          compareSpans(order[0], order[2]) <= 0,
        `${at}: sort`,
      );
    }
  }
  assertCounts(counts, COUNTS_L3);
});

const COUNTS_L3: readonly (readonly [string, number])[] = [
  ["by-end", 686],
  ["by-source", 6640],
  ["by-start", 1948],
  ["chains", 3542],
  ["equal", 326],
];

function permutations(
  a: Span,
  b: Span,
  c: Span,
): (readonly [Span, Span, Span])[] {
  return [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
}

// --------------------------------------------------------------------- L4

const L4_STEPS = 150;
const L4_CHANGES = 6;

/** An offset that is not inside a CRLF, so that it has its own position. */
function randomOwnOffset(random: Random, text: string): number {
  const offset = randomBetween(random, 0, text.length);
  return insideCrlf(text, offset) ? offset - 1 : offset;
}

/** The position of an own offset, from the line model. */
function modelPosition(text: string, offset: number): Position {
  const lines = modelLines(text);
  const index = modelLineOf(lines, offset);
  return { line: index, character: offset - lines[index].start };
}

Deno.test("BP2-25.L4: applyContentChanges equals a model that cuts the text at offsets", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed + 6000);
    for (let step = 0; step < L4_STEPS; step++) {
      const start = randomPositionText(random, 20);
      const at = `seed ${seed} step ${step} text ${JSON.stringify(start)}`;
      let model = start;
      const changes: TextChange[] = [];
      const count = randomBetween(random, 1, L4_CHANGES);
      for (let i = 0; i < count; i++) {
        const inserted = randomPositionText(random, 4);
        const kind = randomPick(
          random,
          [
            "range",
            "range",
            "range",
            "reversed",
            "overshoot",
            "full",
          ] as const,
        );
        if (kind === "full") {
          changes.push({ text: inserted });
          model = inserted;
        } else if (kind === "range") {
          const [from, to] = [
            randomOwnOffset(random, model),
            randomOwnOffset(random, model),
          ].sort((a, b) => a - b);
          changes.push({
            range: {
              start: modelPosition(model, from),
              end: modelPosition(model, to),
            },
            text: inserted,
          });
          model = model.slice(0, from) + inserted + model.slice(to);
        } else if (kind === "reversed") {
          const [low, high] = [
            randomOwnOffset(random, model),
            randomOwnOffset(random, model),
          ].sort((a, b) => a - b);
          changes.push({
            range: {
              start: modelPosition(model, high),
              end: modelPosition(model, low),
            },
            text: inserted,
          });
          // A range that ends before it starts counts as empty at the start.
          model = model.slice(0, high) + inserted + model.slice(high);
        } else {
          const lines = modelLines(model);
          const line = randomPick(random, lines);
          const from = randomBetween(random, line.start, line.end);
          changes.push({
            range: {
              start: modelPosition(model, from),
              end: {
                line: lines.indexOf(line),
                character: line.end - line.start + randomBetween(random, 1, 5),
              },
            },
            text: inserted,
          });
          // A character past the line end gives the line end.
          model = model.slice(0, from) + inserted + model.slice(line.end);
        }
        tally(counts, kind);
      }
      assertEquals(
        applyContentChanges(start, changes),
        model,
        `${at} changes ${JSON.stringify(changes)}`,
      );
      tally(counts, "sequences");
      tally(counts, "changes", changes.length);
    }
  }
  assertCounts(counts, COUNTS_L4);
});

const COUNTS_L4: readonly (readonly [string, number])[] = [
  ["changes", 4109],
  ["full", 726],
  ["overshoot", 668],
  ["range", 2069],
  ["reversed", 646],
  ["sequences", 1200],
];

// --------------------------------------------------------------------- L5

const L5_PATHS = 100;

const POSIX_SEGMENTS = [
  "a",
  "b c",
  "\u00e9",
  "\u65e5\u672c",
  "\u{1F600}",
  "#x",
  "q?",
  "50%",
  "%41",
  "a+b",
  "[x]",
  "(y)",
  "a&b",
  "a=b",
  "a;b",
  "a,b",
  "'q'",
  "~",
  "!",
  "$",
  "@",
  "{z}",
  "^",
  "`",
  "|",
  "a\\b",
  '"q"',
  "<>",
  "*",
  "a:b",
  "a.b",
  "..x",
] as const;

/** The special characters of the POSIX list that Windows forbids in a name are left out. */
const WINDOWS_SEGMENTS = POSIX_SEGMENTS.filter((s) => !/[?\\"<>*:|]/.test(s));

const WINDOWS_ROOTS = ["C:\\", "d:\\", "Z:\\", "\\\\host\\share\\"] as const;

/** An absolute path and the relative path of its segments. */
function randomPaths(
  random: Random,
  platform: PathPlatform,
): { readonly absolute: string; readonly relative: string } {
  const segments = platform === "windows" ? WINDOWS_SEGMENTS : POSIX_SEGMENTS;
  const separator = platform === "windows" ? "\\" : "/";
  const count = randomBetween(random, 1, 4);
  const relative = Array.from(
    { length: count },
    () => randomPick(random, segments),
  ).join(separator);
  const root = platform === "windows" ? randomPick(random, WINDOWS_ROOTS) : "/";
  return { absolute: root + relative, relative };
}

Deno.test("BP2-25.L5: uriToPath inverts pathToUri on POSIX and Windows paths", () => {
  const counts: Counts = new Map();
  for (const platform of ["posix", "windows"] as const) {
    for (const seed of SEEDS) {
      const random = makeRandom(seed + 7000);
      for (let step = 0; step < L5_PATHS; step++) {
        const { absolute: path, relative } = randomPaths(random, platform);
        const at = `${platform} seed ${seed} step ${step} path ${
          JSON.stringify(path)
        }`;
        const uri = pathToUri(path, platform);
        assert(uri !== undefined, `${at}: no URI`);
        assert(uri.startsWith("file:"), `${at}: ${uri}`);
        assertEquals(uriToPath(uri, platform), path, `${at}: ${uri}`);
        tally(counts, `${platform}:round-trips`);
        if (path.startsWith("\\\\")) tally(counts, `${platform}:unc`);
        if (/[^\x20-\x7e]/.test(path)) tally(counts, `${platform}:non-ascii`);
        if (path.includes(" ")) tally(counts, `${platform}:space`);
        assertEquals(
          pathToUri(relative, platform),
          undefined,
          `${at}: relative ${JSON.stringify(relative)}`,
        );
        tally(counts, `${platform}:relative`);
      }
    }
  }
  assertCounts(counts, COUNTS_L5);
});

const COUNTS_L5: readonly (readonly [string, number])[] = [
  ["posix:non-ascii", 174],
  ["posix:relative", 800],
  ["posix:round-trips", 800],
  ["posix:space", 61],
  ["windows:non-ascii", 203],
  ["windows:relative", 800],
  ["windows:round-trips", 800],
  ["windows:space", 85],
  ["windows:unc", 204],
];

Deno.test("BP2-25.L5: uriToPath refuses a URI that is not a file URI or has invalid UTF-8", () => {
  const cases: readonly (readonly [string, string | undefined])[] = [
    ["http://example.com/a", undefined],
    ["untitled:Untitled-1", undefined],
    ["not a uri", undefined],
    ["", undefined],
    ["file:///a%ff", undefined],
  ];
  for (const [uri, expected] of cases) {
    assertEquals(uriToPath(uri, "posix"), expected, `posix ${uri}`);
    assertEquals(uriToPath(uri, "windows"), expected, `windows ${uri}`);
  }
});
