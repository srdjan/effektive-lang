// Small pure helpers that the front end and the edges share. Nothing here does I/O.

import { indices, setFrom, unknownMessage } from "./runtime.ts";

export type Text = string;
export type Ordering = number;
export type UnknownValue = unknown;
export type Count = number;

/** Orders two strings by UTF-16 code units, as the default `sort` does. */
export function compareText(a: Text, b: Text): Ordering {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Sorted copy without duplicates. */
export function sortedUnique<T extends string>(items: readonly T[]): T[] {
  return [...setFrom(items)].sort(compareText);
}

/** The message of a thrown value: the `message` of an `Error`, else its string form. */
export function errorMessage(thrown: UnknownValue): Text {
  return unknownMessage(thrown);
}

/** True for a plain JSON object: not null and not an array. */
export function isRecord(
  value: UnknownValue,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The text of an arity diagnostic, for example "`f` takes 1 argument, but 2 are given". */
export function arityMessage(
  subject: Text,
  noun: Text,
  expected: Count,
  given: Count,
): Text {
  return `${subject} takes ${expected} ${noun}${
    expected === 1 ? "" : "s"
  }, but ${given} ${given === 1 ? "is" : "are"} given`;
}

/** True only for the boolean `true`; any other value, including a forged flag, is false. */
export function trueFlag(value: UnknownValue): value is true {
  return typeof value === "boolean" && value;
}

/** Optimal string alignment (Damerau-Levenshtein) edit distance between two strings. */
function editDistance(a: Text, b: Text): Count {
  const m = a.length;
  const n = b.length;
  const rows: number[][] = [];
  for (const i of indices(m + 1)) {
    const row: number[] = [];
    for (const j of indices(n + 1)) {
      if (i === 0) {
        row[j] = j;
      } else if (j === 0) {
        row[j] = i;
      } else {
        row[j] = 0;
      }
    }
    rows[i] = row;
  }
  for (const i of indices(m)) {
    for (const j of indices(n)) {
      const cost = a.charCodeAt(i) === b.charCodeAt(j) ? 0 : 1;
      let best = Math.min(
        rows[i][j + 1] + 1,
        rows[i + 1][j] + 1,
        rows[i][j] + cost,
      );
      if (
        i > 0 && j > 0 &&
        a.charCodeAt(i) === b.charCodeAt(j - 1) &&
        a.charCodeAt(i - 1) === b.charCodeAt(j)
      ) {
        best = Math.min(best, rows[i - 1][j - 1] + 1);
      }
      rows[i + 1][j + 1] = best;
    }
  }
  return rows[m][n];
}

/**
 * The closest distinct candidate to `target` within edit distance 1 (for short
 * names) or 2, breaking ties alphabetically. Returns undefined when none is close.
 */
export function closestName(
  target: Text,
  candidates: Iterable<Text>,
): Text | undefined {
  if (target.length < 2) return undefined;
  const maxDistance = target.length <= 3 ? 1 : 2;
  let bestName: Text | undefined;
  let bestDistance = maxDistance + 1;
  for (const candidate of candidates) {
    if (candidate === "" || candidate === target) continue;
    if (Math.abs(candidate.length - target.length) > maxDistance) continue;
    const distance = editDistance(target, candidate);
    if (distance > maxDistance) continue;
    if (distance * 2 > Math.max(target.length, candidate.length)) continue;
    if (
      distance < bestDistance ||
      (distance === bestDistance && bestName !== undefined &&
        compareText(candidate, bestName) < 0)
    ) {
      bestDistance = distance;
      bestName = candidate;
    }
  }
  return bestName;
}

/** The hint for the word `return` in an expression. */
export const RETURN_HINT: Text =
  "remove `return`: the last expression of a block gives its result";

/** A "did you mean `x`?" hint when `candidates` holds a close spelling of `target`. */
export function didYouMean(
  target: Text,
  candidates: Iterable<Text>,
): Text | undefined {
  const suggestion = closestName(target, candidates);
  return suggestion === undefined
    ? undefined
    : `did you mean \`${suggestion}\`?`;
}
