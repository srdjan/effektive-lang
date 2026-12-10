// BP2-16: the checker and the editor queries on edited programs. A seeded
// token edit, truncation, or splice of a generated project must not make the
// program or a query throw, and each diagnostic span must lie within its file.
// A program with one unresolved name must give exactly one diagnostic, and an
// editor answer must not show the internal error type.

import { assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  checkProject,
  completionsAt,
  definitionAt,
  type Diagnostic,
  inlayHintsAt,
  Program,
  referencesAt,
  type Revision,
  signatureHelpAt,
  sourceHoverAt,
} from "../src/core/frontend.ts";
import { memoryHost } from "../src/core/mod.ts";
import {
  type Edited,
  editTokens,
  pick,
  type Random,
  splice,
  tokenize,
  truncate,
} from "./support/eff_program.ts";
import { allFiles, generateProject } from "./support/generate.ts";

type Files = Record<string, string>;

const SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];

function projectFiles(seed: number): Files {
  return Object.fromEntries(
    allFiles(generateProject({ declarations: 8, seed })),
  );
}

function effPaths(files: Files): string[] {
  return Object.keys(files).filter((path) => path.endsWith(".eff")).sort();
}

type EditKind = "token" | "truncate" | "splice";

function applyEdit(kind: EditKind, text: string, random: Random): Edited {
  if (kind === "token") return editTokens(tokenize(text), random);
  if (kind === "truncate") return truncate(text, random);
  return splice(text, random);
}

/** The failures of one diagnostic list: a span outside its file text. */
function spanFailures(
  diagnostics: readonly Diagnostic[],
  files: Files,
  context: string,
): string[] {
  const failures: string[] = [];
  for (const diagnostic of diagnostics) {
    const { source, start, end } = diagnostic.span;
    const text = files[source];
    if (text === undefined) {
      failures.push(`${context}: diagnostic source ${source} is not a file`);
    } else if (!(0 <= start && start <= end && end <= text.length)) {
      failures.push(
        `${context}: ${diagnostic.code} span ${start}-${end} lies outside ${source} of ${text.length}`,
      );
    }
  }
  return failures;
}

interface Tally {
  withDiagnostics: number;
  clean: number;
  failures: string[];
}

/** Runs `Program.update` and `checkProject` on one edited project. */
function checkEdited(
  files: Files,
  context: string,
  tally: Tally,
): Revision | undefined {
  try {
    const updated = Program("").update({ set: files });
    if (!updated.ok) {
      tally.failures.push(
        `${context}: update failed ${JSON.stringify(updated)}`,
      );
      return undefined;
    }
    const checked = checkProject(memoryHost(files), "", effPaths(files));
    if (!checked.ok) {
      tally.failures.push(
        `${context}: checkProject failed ${JSON.stringify(checked)}`,
      );
      return undefined;
    }
    const diagnostics = updated.value.diagnostics;
    if (diagnostics.length > 0) tally.withDiagnostics++;
    else tally.clean++;
    tally.failures.push(...spanFailures(diagnostics, files, context));
    tally.failures.push(
      ...spanFailures(checked.value.diagnostics, files, `${context} (check)`),
    );
    return updated.value;
  } catch (error) {
    tally.failures.push(`${context}: threw ${String(error)}`);
    return undefined;
  }
}

function runEdits(seed: number, kind: EditKind, tally: Tally): void {
  const random = makeRandom(seed);
  const base = projectFiles(seed);
  const paths = effPaths(base);
  for (let step = 0; step < 10; step++) {
    const path = paths[pick(random, paths.length)];
    const edited = applyEdit(kind, base[path], random);
    checkEdited(
      { ...base, [path]: edited.text },
      `seed ${seed} step ${step} ${path} (${edited.edit})`,
      tally,
    );
  }
}

const NO_FAILURES: string[] = [];

for (const seed of SEEDS) {
  Deno.test(`L1: edits of the project of seed ${seed} give diagnostics within their files`, () => {
    const tally: Tally = { withDiagnostics: 0, clean: 0, failures: [] };
    for (const kind of ["token", "truncate", "splice"] as const) {
      runEdits(seed, kind, tally);
    }
    assertEquals(tally.failures.slice(0, 5), NO_FAILURES);
    assertEquals(
      [tally.withDiagnostics, tally.clean],
      EXPECTED_L1[seed],
    );
  });
}

const EXPECTED_L1: Record<number, readonly [number, number]> = {
  1: [27, 3],
  2: [27, 3],
  3: [27, 3],
  4: [20, 10],
  5: [29, 1],
  6: [26, 4],
  7: [24, 6],
  8: [24, 6],
};

const EXPECTED_SPREAD: Record<number, readonly [number, number]> = {
  1: [11, 1],
  2: [11, 1],
  3: [12, 0],
  4: [10, 2],
  5: [9, 3],
  6: [12, 0],
  7: [8, 4],
  8: [12, 0],
};

/** Programs with spread elements. A token edit can leave a spread with no operand. */
const SPREAD_PROGRAMS: readonly string[] = [
  "export type Int = int\nconst xs = [1, 2]\nconst a = [0, ...xs, 3]\n",
  "export type Int = int\nconst r = { x: 1 }\nconst b = { ...r, y: 2 }\nconst c = [...[1], ...[2]]\n",
];

for (const seed of SEEDS) {
  Deno.test(`L1: token edits of spread programs, seed ${seed}`, () => {
    const random = makeRandom(seed);
    const tally: Tally = { withDiagnostics: 0, clean: 0, failures: [] };
    for (const [index, text] of SPREAD_PROGRAMS.entries()) {
      const tokens = tokenize(text);
      for (let step = 0; step < 6; step++) {
        const edited = editTokens(tokens, random);
        checkEdited(
          { "effektive.json": "{}", "m.eff": edited.text },
          `seed ${seed} program ${index} step ${step} (${edited.edit})`,
          tally,
        );
      }
    }
    assertEquals(tally.failures.slice(0, 5), NO_FAILURES);
    assertEquals([tally.withDiagnostics, tally.clean], EXPECTED_SPREAD[seed]);
  });
}

// L2: a broken file with many errors returns one diagnostic for each error.

const ERROR_COUNTS: readonly number[] = [1, 10, 1000, 10000];

Deno.test("L2: a file with n error tokens gives n diagnostics", () => {
  for (const n of ERROR_COUNTS) {
    const files = { "effektive.json": "{}", "broken.eff": "@ ".repeat(n) };
    const updated = Program("").update({ set: files });
    const checked = checkProject(memoryHost(files), "", ["broken.eff"]);
    assertEquals(
      [
        updated.ok && updated.value.diagnostics.length,
        checked.ok && checked.value.diagnostics.length,
      ],
      [n, n],
      `n ${n}`,
    );
  }
});

// L3: one unresolved name gives exactly one diagnostic.

const NAMES: readonly string[] = ["missing", "nope", "ghost", "x1"];

const INT = "export type Int = int\n";

/** `X` stands for the unresolved name. Each template has one use of `X`. */
const BUILTIN_TEMPLATES: readonly string[] = [
  "const a = all(X)",
  "const probe = () => race([X, 2])",
  "const a = at(X, 0)",
  "const a = retrySchedule(X)",
  "const probe = (s: Stream<Int>) => transduceStream(s, X)",
  "const a = [1, 2] |> at(X)",
  "const a: Int = at(X, 0)",
  "service First { one(): Int }\nconst first = layer(First, { one: () => 1 })\nconst both = mergeLayers(first, X)",
];

const ARITHMETIC_TEMPLATES: readonly string[] = [
  "const a: Int = X - 1",
  "const a: Int = 2 - X",
  "const a: Int = X * 2",
  "const a: Int = 2 * X",
  "const a: Int = X / 2",
  "const a: Int = 2 / X",
  "const a: Int = X + 1",
  "const a: Int = X % 2",
  "const a: Int = -X",
  "const probe = (n: Int): Int => (X - 1) * n",
];

const L3_EXPECTED: Record<number, readonly [number, number]> = {
  1: [20, 20],
  2: [18, 22],
  3: [17, 23],
  4: [15, 25],
  5: [17, 23],
  6: [23, 17],
  7: [15, 25],
  8: [21, 19],
};

for (const seed of SEEDS) {
  Deno.test(`L3: one unresolved name gives one diagnostic, seed ${seed}`, () => {
    const random = makeRandom(seed);
    const program = Program("");
    const first = program.update({ set: projectFiles(seed) });
    assertEquals(first.ok && first.value.diagnostics.length, 0);
    const failures: string[] = [];
    let builtin = 0;
    let arithmetic = 0;
    for (let step = 0; step < 40; step++) {
      const useBuiltin = pick(random, 2) === 0;
      const templates = useBuiltin ? BUILTIN_TEMPLATES : ARITHMETIC_TEMPLATES;
      const template = templates[pick(random, templates.length)];
      const name = NAMES[pick(random, NAMES.length)];
      const text = INT + template.replace("X", name) + "\n";
      const context = `seed ${seed} step ${step} ${JSON.stringify(text)}`;
      const updated = program.update({ set: { "extra.eff": text } });
      if (!updated.ok) {
        failures.push(`${context}: update failed`);
        continue;
      }
      const found = updated.value.diagnostics.map((d) =>
        `${d.code}: ${d.message}`
      );
      const expected = [`unknown-name/001: unknown name \`${name}\``];
      if (JSON.stringify(found) !== JSON.stringify(expected)) {
        failures.push(`${context}: got ${JSON.stringify(found)}`);
      }
      if (useBuiltin) builtin++;
      else arithmetic++;
    }
    assertEquals(failures.slice(0, 5), NO_FAILURES);
    assertEquals([builtin, arithmetic], L3_EXPECTED[seed]);
  });
}

// L4: editor queries on edited programs.

interface Answers {
  readonly hover: unknown;
  readonly signature: unknown;
  readonly hints: unknown;
  readonly completions: unknown;
  readonly definition: unknown;
  readonly references: unknown;
}

function answersAt(
  revision: Revision,
  path: string,
  offset: number,
  length: number,
): Answers {
  return {
    hover: sourceHoverAt(revision, path, offset),
    signature: signatureHelpAt(revision, path, offset),
    hints: inlayHintsAt(revision, path, { start: 0, end: length }),
    completions: completionsAt(revision, path, offset),
    definition: definitionAt(revision, path, offset),
    references: referencesAt(revision, path, offset, undefined),
  };
}

/** The failures of the six queries at one offset of one file. */
function queryFailures(
  revision: Revision,
  path: string,
  length: number,
  offset: number,
  context: string,
  answered: Record<string, number>,
): string[] {
  try {
    const answers = answersAt(revision, path, offset, length);
    for (const [query, answer] of Object.entries(answers)) {
      const empty = answer === undefined ||
        (Array.isArray(answer) && answer.length === 0);
      if (!empty) answered[query] = (answered[query] ?? 0) + 1;
    }
    return Object.entries(answers)
      .filter(([, answer]) => JSON.stringify(answer)?.includes("<error>"))
      .map(([query]) => `${context} offset ${offset}: ${query} shows <error>`);
  } catch (error) {
    return [`${context} offset ${offset}: threw ${String(error)}`];
  }
}

/** The offsets of random token starts and ends of a text. */
function tokenOffsets(text: string, random: Random, count: number): number[] {
  const tokens = tokenize(text);
  const offsets: number[] = [0, text.length];
  let at = 0;
  const bounds: number[] = [];
  for (let i = 0; i < tokens.texts.length; i++) {
    at += tokens.gaps[i].length;
    bounds.push(at, at + tokens.texts[i].length);
    at += tokens.texts[i].length;
  }
  for (let i = 0; i < count && bounds.length > 0; i++) {
    offsets.push(bounds[pick(random, bounds.length)]);
  }
  return offsets;
}

for (const seed of SEEDS) {
  Deno.test(`L4: queries on edited programs of seed ${seed} do not throw or show <error>`, () => {
    const random = makeRandom(seed);
    const base = projectFiles(seed);
    const paths = effPaths(base);
    const failures: string[] = [];
    const answered: Record<string, number> = {};
    for (const kind of ["token", "truncate", "splice"] as const) {
      for (let step = 0; step < 6; step++) {
        const path = paths[pick(random, paths.length)];
        const edited = applyEdit(kind, base[path], random);
        const context =
          `seed ${seed} ${kind} step ${step} ${path} (${edited.edit})`;
        const updated = Program("").update({
          set: { ...base, [path]: edited.text },
        });
        if (!updated.ok) {
          failures.push(`${context}: update failed`);
          continue;
        }
        for (const offset of tokenOffsets(edited.text, random, 5)) {
          failures.push(
            ...queryFailures(
              updated.value,
              path,
              edited.text.length,
              offset,
              context,
              answered,
            ),
          );
        }
      }
    }
    assertEquals(failures.slice(0, 5), NO_FAILURES);
    assertEquals(answered, L4_ANSWERED[seed]);
  });
}

const L4_ANSWERED: Record<number, Record<string, number>> = {
  1: { completions: 107, definition: 18, hover: 5, references: 18 },
  2: {
    completions: 115,
    definition: 22,
    hover: 24,
    references: 22,
    signature: 2,
  },
  3: {
    completions: 105,
    definition: 20,
    hover: 12,
    references: 20,
    signature: 2,
  },
  4: { completions: 111, definition: 23, hover: 16, references: 23 },
  5: {
    completions: 108,
    definition: 25,
    hover: 18,
    references: 25,
    signature: 1,
  },
  6: {
    completions: 109,
    definition: 22,
    hover: 11,
    references: 22,
    signature: 1,
  },
  7: {
    completions: 105,
    definition: 25,
    hover: 17,
    references: 25,
    signature: 2,
  },
  8: {
    completions: 111,
    definition: 29,
    hover: 9,
    references: 29,
    signature: 1,
  },
};

/** Programs whose signatures hold an unresolved type name. */
const ERROR_SIGNATURES: readonly string[] = [
  "export type Int = int\nconst f = (x: Missing, y: Int): Int => y\nconst a = f(1, 2)\n",
  "export type Int = int\nconst f = (x: Int): Missing => 1\nconst a = f(1)\n",
  "export type Int = int\nconst f = (x: Missing) => x\nconst a = f(1)\nconst b = [1] |> map(f)\n",
  "export type Int = int\nservice S { op(x: Missing): Int }\nconst g = (n: Int) => n - missing\nconst a = g(1)\n",
  "type Text = string\nconst consume = (value: Text): Text => value\nexport const omitted = (input): Text fails SchemaError ~> consume(input.name + missing)\nexport const bad = (input: Missing): Text => consume(input)\n",
  "type Text = string\nconst consume = (value: Text): Text => value\nexport const omitted = (input): Text fails SchemaError ~> consume(input.name)\nexport const bad = (input: Missing): Text => consume(input)\n",
];

Deno.test("L4: every offset of programs with unresolved signature types gives clean answers", () => {
  const failures: string[] = [];
  const answered: Record<string, number> = {};
  for (const [index, text] of ERROR_SIGNATURES.entries()) {
    const updated = Program("").update({
      set: { "effektive.json": "{}", "m.eff": text },
    });
    if (!updated.ok) {
      failures.push(`program ${index}: update failed`);
      continue;
    }
    for (let offset = 0; offset <= text.length; offset++) {
      failures.push(
        ...queryFailures(
          updated.value,
          "m.eff",
          text.length,
          offset,
          `program ${index}`,
          answered,
        ),
      );
    }
  }
  assertEquals(failures.slice(0, 5), NO_FAILURES);
  assertEquals(answered, {
    completions: 573,
    definition: 279,
    references: 279,
    hover: 202,
    signature: 55,
    hints: 203,
  });
});
