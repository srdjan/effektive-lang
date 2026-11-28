// @light-fp adapter
// Seeded generators of plain values for property tests: text with astral,
// lone surrogate, control, and mixed-case characters, string lists with
// repeats, diagnostics, JSON values, bytes, safe integers, digraphs, and a
// shuffle. Each generator takes the `() => number` of `makeRandom` in
// `scripts/lib.ts` as its first parameter and draws from it in a fixed order,
// so one seed gives one value.

import {
  type Diagnostic,
  type DiagnosticCode,
  makeDiagnostic,
  makeDiagnosticWithRelated,
  registeredCodes,
} from "../../src/core/frontend.ts";

/** The generator of `makeRandom`: a number in the range 0 up to, not including, 1. */
export type Random = () => number;

/** A JSON value. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A directed graph as adjacency lists: `edges[n]` holds the targets of node `n`. */
export type Digraph = readonly (readonly number[])[];

/** An integer in the range 0 up to, not including, `limit`. */
export function randomBelow(random: Random, limit: number): number {
  return Math.floor(random() * limit);
}

/** An integer in the range `low` up to and including `high`. */
export function randomBetween(
  random: Random,
  low: number,
  high: number,
): number {
  return low + randomBelow(random, high - low + 1);
}

/** One item of a nonempty list. */
export function randomPick<T>(random: Random, items: readonly T[]): T {
  return items[randomBelow(random, items.length)];
}

/** True with the probability `chance`. */
export function randomChance(random: Random, chance: number): boolean {
  return random() < chance;
}

/**
 * A copy of `items` in a random order (Fisher-Yates). The input does not
 * change.
 */
export function shuffle<T>(random: Random, items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomBelow(random, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const LOWER = ["a", "b", "c", "m", "z"];
const UPPER = ["A", "B", "C", "M", "Z"];
const DIGITS = ["0", "1", "9"];
const CONTROL = ["\u0000", "\u0001", "\t", "\n", "\r", "\u001f", "\u007f"];
const LONE_SURROGATES = ["\ud800", "\udbff", "\udc00", "\udfff"];
const ASTRAL = ["\u{10000}", "\u{1F600}", "\u{10FFFF}", "\u{1D11E}"];
const BMP_HIGH = ["\ue000", "\uf8ff", "\uff5e", "\uffff", "\u00e9", "\u0130"];

const POOLS: readonly (readonly string[])[] = [
  LOWER,
  UPPER,
  DIGITS,
  CONTROL,
  LONE_SURROGATES,
  ASTRAL,
  BMP_HIGH,
];

/**
 * Text of up to `maxLength` characters. Each character comes from a pool of
 * lower-case letters, upper-case letters, digits, control characters, lone
 * surrogates, astral characters, or high characters of the basic plane. The
 * mix puts code-unit order and code-point order in conflict.
 */
export function randomText(random: Random, maxLength: number): string {
  const length = randomBelow(random, maxLength + 1);
  const parts: string[] = [];
  for (let i = 0; i < length; i++) {
    parts.push(randomPick(random, randomPick(random, POOLS)));
  }
  return parts.join("");
}

/**
 * A list of up to `maxLength` strings. The strings come from a small pool of
 * `randomText` values, so the list has repeats, and it can be empty.
 */
export function randomStringList(
  random: Random,
  maxLength: number,
  maxTextLength = 3,
): string[] {
  const pool: string[] = [];
  const poolSize = randomBetween(random, 1, 6);
  for (let i = 0; i < poolSize; i++) {
    pool.push(randomText(random, maxTextLength));
  }
  const length = randomBelow(random, maxLength + 1);
  const list: string[] = [];
  for (let i = 0; i < length; i++) list.push(randomPick(random, pool));
  return list;
}

const SOURCES = ["a.eff", "b.eff", "src/c.eff"];
const MESSAGES = ["m", "M", "\u{1F600}", "\uffff", "x\ny", ""];
const CODES: readonly DiagnosticCode[] = registeredCodes().slice(0, 6);

/** A diagnostic on `source` with a random code, message, span, and sometimes a related span. */
export function randomDiagnostic(
  random: Random,
  textLength = 40,
  source = randomPick(random, SOURCES),
): Diagnostic {
  const code = randomPick(random, CODES);
  const message = randomChance(random, 0.7)
    ? randomPick(random, MESSAGES)
    : randomText(random, 4);
  const start = randomBelow(random, textLength + 1);
  const end = start + randomBelow(random, Math.min(6, textLength - start + 1));
  const span = { source: source, start: start, end: end };
  if (!randomChance(random, 0.3)) return makeDiagnostic(code, message, span);
  const relatedStart = randomBelow(random, textLength + 1);
  return makeDiagnosticWithRelated(code, message, span, [{
    span: {
      source: randomPick(random, SOURCES),
      start: relatedStart,
      end: relatedStart,
    },
    message: randomPick(random, MESSAGES),
  }]);
}

/** The names of the sources that `randomDiagnostic` uses. */
export const DIAGNOSTIC_SOURCES: readonly string[] = SOURCES;

/**
 * A list of up to `maxLength` diagnostics, drawn from a pool of at most six
 * distinct diagnostics, so the list repeats diagnostics. It can be empty.
 */
export function randomDiagnosticList(
  random: Random,
  maxLength: number,
  textLength = 40,
): Diagnostic[] {
  const pool: Diagnostic[] = [];
  const poolSize = randomBetween(random, 1, 6);
  for (let i = 0; i < poolSize; i++) {
    pool.push(randomDiagnostic(random, textLength));
  }
  const length = randomBelow(random, maxLength + 1);
  const list: Diagnostic[] = [];
  for (let i = 0; i < length; i++) list.push(randomPick(random, pool));
  return list;
}

/**
 * A JSON value at most `depth` levels deep. Objects have up to four keys, and
 * the keys come from `randomText`, so the keys can be astral or empty.
 */
export function randomJson(random: Random, depth: number): JsonValue {
  const kind = randomBelow(random, depth <= 0 ? 4 : 6);
  switch (kind) {
    case 0:
      return null;
    case 1:
      return randomChance(random, 0.5);
    case 2:
      return randomSafeInteger(random);
    case 3:
      return randomText(random, 4);
    case 4: {
      const items: JsonValue[] = [];
      const length = randomBelow(random, 4);
      for (let i = 0; i < length; i++) {
        items.push(randomJson(random, depth - 1));
      }
      return items;
    }
    default: {
      const entries: [string, JsonValue][] = [];
      const length = randomBelow(random, 5);
      for (let i = 0; i < length; i++) {
        entries.push([randomText(random, 3), randomJson(random, depth - 1)]);
      }
      return Object.fromEntries(entries);
    }
  }
}

/** Up to `maxLength` bytes, each a number from 0 to 255 and biased toward 0, 1, 127, 128, and 255. */
export function randomBytes(random: Random, maxLength: number): Uint8Array {
  const edges = [0, 1, 127, 128, 255];
  const length = randomBelow(random, maxLength + 1);
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = randomChance(random, 0.4)
      ? randomPick(random, edges)
      : randomBelow(random, 256);
  }
  return bytes;
}

/**
 * A safe integer of either sign. Half the values lie near a power of two, at
 * the power or one step from it, and the others are uniform in a random
 * magnitude from 1 to 2^53 - 1.
 */
export function randomSafeInteger(random: Random): number {
  const sign = randomChance(random, 0.5) ? 1 : -1;
  const exponent = randomBelow(random, 53);
  const power = 2 ** exponent;
  const magnitude = randomChance(random, 0.5)
    ? Math.max(0, power + randomBetween(random, -1, 1))
    : randomBelow(random, power) + 1;
  return sign * Math.min(magnitude, Number.MAX_SAFE_INTEGER);
}

/**
 * A digraph of 0 to `maxNodes` nodes, as adjacency lists. Each node has up to
 * three targets. A self-edge, a repeated edge, and a cycle can occur.
 */
export function randomDigraph(random: Random, maxNodes: number): Digraph {
  const size = randomBelow(random, maxNodes + 1);
  const edges: number[][] = [];
  for (let node = 0; node < size; node++) {
    const targets: number[] = [];
    const count = randomBelow(random, 4);
    for (let i = 0; i < count; i++) targets.push(randomBelow(random, size));
    edges.push(targets);
  }
  return edges;
}
