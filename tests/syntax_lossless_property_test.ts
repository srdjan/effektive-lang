// Laws of the lexer and the parser on generated text. Each law runs on a
// literal table of seeds and counts each outcome. The inputs are random lexer
// strings, string and number literals, and the example and generated programs
// after seeded transforms (see tests/support/eff_program.ts).

import { assertEquals } from "@std/assert";
import { lex, Program, TokenKind } from "../src/core/frontend.ts";
import type { Diagnostic } from "../src/core/frontend.ts";
import { isDurationText, numberValue } from "../src/core/lex.ts";
import { parse } from "../src/core/parse.ts";
import {
  kindName,
  kindOf,
  printTree,
  SyntaxKind,
  type SyntaxTree,
} from "../src/core/syntax.ts";
import { makeRandom } from "../scripts/lib.ts";
import {
  type Edited,
  editTokens,
  insertNewline,
  insertTrivia,
  permuteDeclarations,
  type Random,
  randomLexerString,
  randomNumberText,
  randomStringLiteral,
  renameLocal,
  type SeedProgram,
  seedPrograms,
  splice,
  tokenize,
  truncate,
} from "./support/eff_program.ts";

const SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const GENERATED_SEEDS: readonly number[] = [1, 2, 3];

/** One transformed text, with the context for a failure message. */
interface Variant {
  readonly context: string;
  readonly path: string;
  readonly text: string;
}

type Transform = (
  seed: SeedProgram,
  random: Random,
) => Edited;

const TRANSFORMS: Readonly<Record<string, Transform>> = {
  editTokens: (seed, random) => editTokens(tokenize(seed.text), random),
  insertTrivia: (seed, random) => insertTrivia(tokenize(seed.text), random),
  insertNewline: (seed, random) => insertNewline(tokenize(seed.text), random),
  renameLocal: (seed, random) => renameLocal(tokenize(seed.text), random),
  permuteDeclarations: (seed, random) =>
    permuteDeclarations(tokenize(seed.text), random),
  splice: (seed, random) => splice(seed.text, random),
};

const PROGRAMS: readonly SeedProgram[] = seedPrograms(GENERATED_SEEDS);

/**
 * Each program of the seed table after each transform, with `perProgram`
 * draws for each pair. The counts of `byTransform` are the number of texts
 * that differ from the program.
 */
function variants(seed: number, perProgram: number): {
  readonly all: readonly Variant[];
  readonly changed: Readonly<Record<string, number>>;
} {
  const random = makeRandom(seed);
  const all: Variant[] = [];
  const changed: Record<string, number> = {};
  for (const name of Object.keys(TRANSFORMS)) changed[name] = 0;
  PROGRAMS.forEach((program, index) => {
    for (const [name, transform] of Object.entries(TRANSFORMS)) {
      for (let n = 0; n < perProgram; n++) {
        const edited = transform(program, random);
        if (edited.text !== program.text) changed[name]++;
        all.push({
          context:
            `seed ${seed} program ${index} (${program.label} ${program.path}) ${name} ${n} (${edited.edit})`,
          path: program.path,
          text: edited.text,
        });
      }
    }
  });
  return { all, changed };
}

/** The first problem of the lexer output for a text, or undefined. */
function lexProblem(text: string): string | undefined {
  try {
    const lexed = lex("input.eff", text);
    let at = 0;
    let out = "";
    for (let t = 0; t < lexed.count; t++) {
      const first = t === 0 ? 0 : lexed.triviaEnd[t - 1];
      for (let i = first; i < lexed.triviaEnd[t]; i++) {
        if (lexed.trivia.starts[i] !== at) {
          return `trivia ${i} starts at ${lexed.trivia.starts[i]}, not ${at}`;
        }
        out += text.slice(lexed.trivia.starts[i], lexed.trivia.ends[i]);
        at = lexed.trivia.ends[i];
      }
      if (lexed.starts[t] !== at) {
        return `token ${t} starts at ${lexed.starts[t]}, not ${at}`;
      }
      out += text.slice(lexed.starts[t], lexed.ends[t]);
      at = lexed.ends[t];
    }
    if (lexed.kinds[lexed.count - 1] !== TokenKind.Eof) {
      return "the last token is not Eof";
    }
    if (at !== text.length) {
      return `the last token ends at ${at}, not ${text.length}`;
    }
    return out === text ? undefined : "the parts do not give the input";
  } catch (error) {
    return `lex threw ${String(error)}`;
  }
}

type SpanStats = {
  withContent: number;
  empty: number;
  newlineOutside: number;
};

/**
 * Checks the span rule of `parserEnd`. A content child is a child that is not
 * a Newline token and not a Missing node. A node with content children starts
 * where its first content child starts and ends where its last one ends, and
 * each content child starts at or after the end of the previous one. A node
 * without a content child has a zero-length span. The root spans the whole text. A Newline child can lie
 * outside the span of its parent. The function adds to `stats` and returns the
 * first problem, or undefined.
 */
function spanProblem(tree: SyntaxTree, stats: SpanStats): string | undefined {
  let problem: string | undefined;
  for (let node = 0; node < tree.count; node++) {
    const kind = kindOf(tree, node);
    if (kind === SyntaxKind.Token || kind === SyntaxKind.Missing) continue;
    if (node === tree.root) {
      if (tree.starts[node] !== 0 || tree.ends[node] !== tree.text.length) {
        problem ??= `the root spans [${tree.starts[node]}, ${
          tree.ends[node]
        }), not the whole text of length ${tree.text.length}`;
      }
      continue;
    }
    const name = `node ${node} ${kindName(kind)} [${tree.starts[node]}, ${
      tree.ends[node]
    })`;
    const content: number[] = [];
    for (let k = tree.childStart[node]; k < tree.childEnd[node]; k++) {
      const child = tree.children[k];
      const childKind = kindOf(tree, child);
      const isNewline = childKind === SyntaxKind.Token &&
        tree.lexed.kinds[tree.tokens[child]] === TokenKind.Newline;
      if (isNewline) {
        if (
          tree.starts[child] < tree.starts[node] ||
          tree.ends[child] > tree.ends[node]
        ) stats.newlineOutside++;
      } else if (childKind !== SyntaxKind.Missing) content.push(child);
    }
    if (content.length === 0) {
      stats.empty++;
      if (tree.starts[node] !== tree.ends[node]) {
        problem ??= `${name} has no content child but a span of length ${
          tree.ends[node] - tree.starts[node]
        }`;
      }
      continue;
    }
    stats.withContent++;
    const first = content[0];
    const last = content[content.length - 1];
    if (tree.starts[node] !== tree.starts[first]) {
      problem ??=
        `${name} starts before or after its first content child ${first} ${
          kindName(kindOf(tree, first))
        } at ${tree.starts[first]}`;
    }
    if (tree.ends[node] !== tree.ends[last]) {
      problem ??=
        `${name} ends before or after its last content child ${last} ${
          kindName(kindOf(tree, last))
        } at ${tree.ends[last]}`;
    }
    content.forEach((child, i) => {
      if (i > 0 && tree.starts[child] < tree.ends[content[i - 1]]) {
        problem ??= `${name}: content child ${child} ${
          kindName(kindOf(tree, child))
        } starts at ${tree.starts[child]}, before the end ${
          tree.ends[content[i - 1]]
        } of the previous content child`;
      }
    });
  }
  return problem;
}

/** Each transformed program of a seed, and one prefix of each program. */
function treeCorpus(seed: number): readonly Variant[] {
  const random = makeRandom(seed);
  const texts: Variant[] = [...variants(seed, 1).all];
  PROGRAMS.forEach((program, index) => {
    const cut = truncate(program.text, random);
    texts.push({
      context: `seed ${seed} program ${index} (${program.path}) ${cut.edit}`,
      path: program.path,
      text: cut.text,
    });
  });
  return texts;
}

function withDiagnostics(text: string): boolean {
  return lex("input.eff", text).diagnostics.length > 0;
}

Deno.test("lex tiles each random string with its trivia and tokens", () => {
  const problems: string[] = [];
  const counts = { clean: 0, withDiagnostics: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 400; step++) {
      const text = randomLexerString(random);
      const problem = lexProblem(text);
      if (problem !== undefined) {
        problems.push(
          `seed ${seed} step ${step} ${JSON.stringify(text)}: ${problem}`,
        );
      }
      if (withDiagnostics(text)) counts.withDiagnostics++;
      else counts.clean++;
    }
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(counts, { clean: 401, withDiagnostics: 2799 });
});

Deno.test("lex tiles each transformed program with its trivia and tokens", () => {
  const problems: string[] = [];
  const counts = { clean: 0, withDiagnostics: 0 };
  const changed: Record<string, number> = {};
  for (const seed of SEEDS) {
    const result = variants(seed, 1);
    for (const [name, count] of Object.entries(result.changed)) {
      changed[name] = (changed[name] ?? 0) + count;
    }
    for (const variant of result.all) {
      const problem = lexProblem(variant.text);
      if (problem !== undefined) {
        problems.push(`${variant.context}: ${problem}`);
      }
      if (withDiagnostics(variant.text)) counts.withDiagnostics++;
      else counts.clean++;
    }
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(counts, { clean: 947, withDiagnostics: 13 });
  assertEquals(changed, {
    editTokens: 120,
    insertNewline: 160,
    insertTrivia: 160,
    permuteDeclarations: 117,
    renameLocal: 16,
    splice: 158,
  });
});

Deno.test("lex tiles each prefix of a program, also one that ends inside a comment or a string", () => {
  const problems: string[] = [];
  const places = { comment: 0, string: 0, elsewhere: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    PROGRAMS.forEach((program, index) => {
      for (let n = 0; n < 4; n++) {
        const cut = truncate(program.text, random);
        const problem = lexProblem(cut.text);
        if (problem !== undefined) {
          problems.push(
            `seed ${seed} program ${index} (${program.path}) cut ${n} (${cut.edit}): ${problem}`,
          );
        }
        places[cut.place]++;
      }
    });
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(places, { comment: 22, string: 286, elsewhere: 332 });
});

Deno.test("the printed tree of each transformed or cut program equals the input", () => {
  const problems: string[] = [];
  const counts = { clean: 0, broken: 0 };
  for (const seed of SEEDS) {
    for (const variant of treeCorpus(seed)) {
      const parsed = parse(variant.path, variant.text, undefined);
      if (printTree(parsed.tree) !== variant.text) {
        problems.push(`${variant.context}: the printed tree differs`);
      }
      if (parsed.diagnostics.length > 0) counts.broken++;
      else counts.clean++;
    }
  }
  assertEquals(counts, { clean: 719, broken: 401 });
  assertEquals(problems.slice(0, 5), []);
});

Deno.test("each node span equals the span of its content children, and an empty node has a zero-length span", () => {
  const problems: string[] = [];
  const stats = { withContent: 0, empty: 0, newlineOutside: 0 };
  for (const seed of SEEDS) {
    for (const variant of treeCorpus(seed)) {
      const parsed = parse(variant.path, variant.text, undefined);
      const problem = spanProblem(parsed.tree, stats);
      if (problem !== undefined) {
        problems.push(`${variant.context}: ${problem}`);
      }
    }
  }
  assertEquals(stats, { withContent: 76021, empty: 108, newlineOutside: 803 });
  assertEquals(problems.slice(0, 5), []);
});

Deno.test("two parses of one program give the same tree and diagnostics, with a parse between them", () => {
  const problems: string[] = [];
  const counts = { clean: 0, broken: 0 };
  const summary = (tree: SyntaxTree, diagnostics: readonly Diagnostic[]) =>
    JSON.stringify([
      printTree(tree),
      tree.count,
      [...tree.kinds.subarray(0, tree.count)],
      [...tree.starts.subarray(0, tree.count)],
      [...tree.ends.subarray(0, tree.count)],
      diagnostics,
    ]);
  for (const seed of SEEDS.slice(0, 4)) {
    const all = variants(seed, 1).all;
    all.forEach((variant, index) => {
      const other = all[(index * 7 + 3) % all.length];
      const first = parse(variant.path, variant.text, undefined);
      parse(other.path, other.text, undefined);
      const second = parse(variant.path, variant.text, undefined);
      if (
        summary(first.tree, first.diagnostics) !==
          summary(second.tree, second.diagnostics)
      ) {
        problems.push(`${variant.context}: the second parse differs`);
      }
      if (first.diagnostics.length > 0) counts.broken++;
      else counts.clean++;
    });
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(counts, { clean: 360, broken: 120 });
});

/** The lexer outcome for the generated literals of one seed. */
function literalRun(seed: number): {
  readonly counts: { accepted: number; rejected: number };
  readonly rejectProblems: readonly string[];
  readonly valueProblems: readonly string[];
} {
  const random = makeRandom(seed);
  const counts = { accepted: 0, rejected: 0 };
  const rejectProblems: string[] = [];
  const valueProblems: string[] = [];
  const kept: {
    readonly name: string;
    readonly literal: string;
    readonly value: string;
  }[] = [];
  for (let step = 0; step < 80; step++) {
    const literal = randomStringLiteral(random);
    const expected = jsonString(literal);
    const rejected = lex("s.eff", literal).diagnostics.length > 0;
    if (rejected !== (expected === undefined)) {
      rejectProblems.push(
        `seed ${seed} step ${step} ${JSON.stringify(literal)}: lexer ${
          rejected ? "rejects" : "accepts"
        }, JSON.parse ${expected === undefined ? "rejects" : "accepts"}`,
      );
    }
    if (expected === undefined) counts.rejected++;
    else counts.accepted++;
    if (expected !== undefined && !rejected) {
      kept.push({ name: `s${step}`, literal, value: expected });
    }
  }
  const values = literalValues(
    "export type Text = string\n" +
      kept.map((item) => `export const ${item.name}: Text = ${item.literal}\n`)
        .join(""),
  );
  for (const item of kept) {
    if (values.get(item.name) !== item.value) {
      valueProblems.push(
        `seed ${seed} ${item.name} ${
          JSON.stringify(item.literal)
        }: literal value ${
          JSON.stringify(values.get(item.name))
        }, JSON.parse value ${JSON.stringify(item.value)}`,
      );
    }
  }
  return { counts, rejectProblems, valueProblems };
}

Deno.test("the lexer rejects a string literal exactly when JSON.parse rejects it", () => {
  const problems: string[] = [];
  const counts = { accepted: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const run = literalRun(seed);
    problems.push(...run.rejectProblems);
    counts.accepted += run.counts.accepted;
    counts.rejected += run.counts.rejected;
  }
  assertEquals(counts, { accepted: 188, rejected: 452 });
  assertEquals(problems.slice(0, 5), []);
});

Deno.test("the value of an accepted string literal equals the JSON.parse value", () => {
  const problems: string[] = [];
  let checked = 0;
  for (const seed of SEEDS) {
    const run = literalRun(seed);
    problems.push(...run.valueProblems);
    checked += run.counts.accepted;
  }
  assertEquals(checked, 188);
  assertEquals(problems.slice(0, 5), []);
});

/** The value that JSON.parse gives for a text, or undefined when it throws. */
function jsonString(text: string): string | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The string value of each constant of a one-module program, by name. */
function literalValues(source: string): ReadonlyMap<string, unknown> {
  const values = new Map<string, unknown>();
  const updated = Program(undefined).update({
    set: { "effektive.json": "{}\n", "m.eff": source },
  });
  if (!updated.ok) return values;
  const lowered = updated.value.lowered("m");
  if (lowered === undefined || !lowered.ok) return values;
  for (const declaration of lowered.value.declarations) {
    if (
      declaration.kind === "constant" && declaration.value.kind === "literal"
    ) {
      values.set(declaration.name, declaration.value.value);
    }
  }
  return values;
}

interface NumberRow {
  readonly name: string;
  readonly pattern: RegExp;
  readonly codes: readonly string[];
}

/**
 * The expected token kind and diagnostic codes of a number text, from
 * docs/language-rules.md "Leading zeros in numbers" and "Duration literals".
 * The first row that matches decides. Every text is one Number token.
 */
const NUMBER_TABLE: readonly NumberRow[] = [
  { name: "leading zero", pattern: /^0[0-9]/, codes: ["syntax/006"] },
  {
    name: "plain",
    pattern: /^(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/,
    codes: [],
  },
  { name: "duration", pattern: /^(0|[1-9][0-9]*)(ms|s|m|h)$/, codes: [] },
  { name: "malformed", pattern: /^[0-9]/, codes: ["syntax/006"] },
];

const DURATION_UNITS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  m: 60000,
  h: 3600000,
};

Deno.test("the lexer reads a number text as the leading-zero and duration rules say", () => {
  const problems: string[] = [];
  const rows: Record<string, number> = {};
  for (const row of NUMBER_TABLE) rows[row.name] = 0;
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 150; step++) {
      const text = randomNumberText(random);
      const row = NUMBER_TABLE.find((candidate) =>
        candidate.pattern.test(text)
      );
      const where = `seed ${seed} step ${step} ${JSON.stringify(text)}`;
      if (row === undefined) {
        problems.push(`${where}: no row of the table matches`);
        continue;
      }
      rows[row.name]++;
      const lexed = lex("n.eff", text);
      const codes = lexed.diagnostics.map((d) => d.code);
      if (
        lexed.kinds[0] !== TokenKind.Number ||
        lexed.kinds[1] !== TokenKind.Eof || lexed.ends[0] !== text.length
      ) {
        problems.push(`${where}: not one Number token`);
      }
      if (JSON.stringify(codes) !== JSON.stringify(row.codes)) {
        problems.push(
          `${where}: codes ${JSON.stringify(codes)}, ${row.name} expects ${
            JSON.stringify(row.codes)
          }`,
        );
      }
      if (row.codes.length === 0) {
        const unit = /(ms|s|m|h)$/.exec(text);
        const isDuration = row.name === "duration" && unit !== null;
        const expected = isDuration
          ? Number(text.slice(0, -unit[0].length)) * DURATION_UNITS[unit[0]]
          : Number(text);
        if (isDurationText(text) !== isDuration) {
          problems.push(`${where}: isDurationText is ${isDurationText(text)}`);
        }
        if (numberValue(text) !== expected) {
          problems.push(
            `${where}: numberValue is ${
              numberValue(text)
            }, expected ${expected}`,
          );
        }
      }
    }
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(rows, {
    "leading zero": 333,
    plain: 204,
    duration: 159,
    malformed: 504,
  });
});

Deno.test("the lexer reports a number or duration above the limit as syntax/005", () => {
  const table: readonly (readonly [string, readonly string[]])[] = [
    ["1e308", []],
    ["1e999", ["syntax/005"]],
    ["9007199254740991ms", []],
    ["9007199254740992ms", ["syntax/005"]],
    ["9007199254740s", []],
    ["9007199254741s", ["syntax/005"]],
    ["150119987579m", []],
    ["150119987580m", ["syntax/005"]],
    ["2501999792h", []],
    ["2501999793h", ["syntax/005"]],
  ];
  const actual = table.map(([text]) => [
    text,
    lex("n.eff", text).diagnostics.map((d) => d.code),
  ]);
  assertEquals(actual, table.map(([text, codes]) => [text, codes]));
});
