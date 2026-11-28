// @light-fp adapter
// Seeded generators and transforms of `.eff` source text. A property test
// draws a program from `seedPrograms`, cuts it into tokens with `tokenize`,
// and applies one transform. Each transform takes a `Random` and gives back
// the new text and a label that names the edit for a failure message.
//
// `editTokens` keeps the draw order that tests/acceptance_property_slow_test.ts
// relies on for its literal counts. Change its draws only with that test.

import { lex, TokenKind, TriviaKind } from "../../src/core/frontend.ts";
import { exampleFiles } from "../helpers.ts";
import { allFiles, generateProject } from "./generate.ts";

export type Random = () => number;

/** A file cut at its tokens. Joining the parts gives back the file. */
export interface Tokens {
  /** The text before each token: whitespace and comments. */
  readonly gaps: readonly string[];
  readonly texts: readonly string[];
  readonly kinds: readonly number[];
  /** The text after the last token. */
  readonly tail: string;
}

/** The text after one transform, and a label for a failure message. */
export interface Edited {
  readonly text: string;
  readonly edit: string;
}

/** A source file name and its text. */
export interface SeedProgram {
  readonly label: string;
  readonly path: string;
  readonly text: string;
}

/** Where a cut prefix ends: inside a comment, inside a string, or elsewhere. */
export type CutPlace = "comment" | "string" | "elsewhere";

export interface Truncated extends Edited {
  readonly place: CutPlace;
}

/** Splits a file at its tokens. Joining the parts gives back the file. */
export function tokenize(text: string): Tokens {
  const lexed = lex("input", text);
  const gaps: string[] = [];
  const texts: string[] = [];
  const kinds: number[] = [];
  let at = 0;
  for (let i = 0; i < lexed.count; i++) {
    const kind = lexed.kinds[i];
    if (kind === TokenKind.Eof) continue;
    gaps.push(text.slice(at, lexed.starts[i]));
    texts.push(text.slice(lexed.starts[i], lexed.ends[i]));
    kinds.push(kind);
    at = lexed.ends[i];
  }
  return { gaps, texts, kinds, tail: text.slice(at) };
}

/** Joins token texts with the original gaps. A new position gets one space. */
export function joinTokens(
  tokens: Tokens,
  texts: readonly string[],
): string {
  let out = "";
  for (let i = 0; i < texts.length; i++) {
    out += (tokens.gaps[i] ?? " ") + texts[i];
  }
  return out + tokens.tail;
}

/** A random integer from 0 up to, and not including, `bound`. */
export function pick(random: Random, bound: number): number {
  return Math.floor(random() * bound);
}

/**
 * One token-level edit: delete a token, swap two adjacent tokens, replace a
 * token with another token of the same file, or duplicate a token. A
 * replacement takes a token of the same kind in four cases of five, which
 * keeps many programs valid.
 */
export function editTokens(tokens: Tokens, random: Random): Edited {
  const count = tokens.texts.length;
  const at = pick(random, count);
  const texts = [...tokens.texts];
  const label = (what: string) =>
    `${what} token ${at} ${JSON.stringify(texts[at])}`;
  const choice = pick(random, 8);
  if (choice < 1) {
    const edit = label("delete");
    texts.splice(at, 1);
    return { text: joinTokens(tokens, texts), edit };
  }
  if (choice < 3 && at + 1 < count) {
    const edit = `swap tokens ${at} ${JSON.stringify(texts[at])} and ${
      at + 1
    } ${JSON.stringify(texts[at + 1])}`;
    [texts[at], texts[at + 1]] = [texts[at + 1], texts[at]];
    return { text: joinTokens(tokens, texts), edit };
  }
  if (choice < 4) {
    const edit = label("duplicate");
    texts.splice(at, 0, texts[at]);
    return { text: joinTokens(tokens, texts), edit };
  }
  const sameKind = pick(random, 5) < 4;
  const pool = tokens.texts
    .map((_, i) => i)
    .filter((i) =>
      i !== at && (!sameKind || tokens.kinds[i] === tokens.kinds[at])
    );
  if (pool.length === 0) {
    return { text: joinTokens(tokens, texts), edit: "none" };
  }
  const from = pool[pick(random, pool.length)];
  const edit = `${label("replace")} with token ${from} ${
    JSON.stringify(tokens.texts[from])
  }`;
  texts[at] = tokens.texts[from];
  return { text: joinTokens(tokens, texts), edit };
}

/** Where a cut at `cut` falls, from the comments and strings of the full text. */
function placeOf(text: string, cut: number): CutPlace {
  const lexed = lex("input", text);
  for (let i = 0; i < lexed.trivia.kinds.length; i++) {
    if (lexed.trivia.kinds[i] === TriviaKind.Whitespace) continue;
    if (lexed.trivia.starts[i] < cut && cut < lexed.trivia.ends[i]) {
      return "comment";
    }
  }
  for (let i = 0; i < lexed.count; i++) {
    if (lexed.kinds[i] !== TokenKind.String) continue;
    if (lexed.starts[i] < cut && cut < lexed.ends[i]) return "string";
  }
  return "elsewhere";
}

/** The start and end of each comment and string of a text. */
function quotedRanges(text: string): readonly (readonly [number, number])[] {
  const lexed = lex("input", text);
  const ranges: (readonly [number, number])[] = [];
  for (let i = 0; i < lexed.trivia.kinds.length; i++) {
    if (lexed.trivia.kinds[i] === TriviaKind.Whitespace) continue;
    ranges.push([lexed.trivia.starts[i], lexed.trivia.ends[i]]);
  }
  for (let i = 0; i < lexed.count; i++) {
    if (lexed.kinds[i] === TokenKind.String) {
      ranges.push([lexed.starts[i], lexed.ends[i]]);
    }
  }
  return ranges;
}

/**
 * Cuts a text to a prefix. One case of two cuts at a random position. The
 * other case cuts strictly inside a random comment or string, when the text
 * has one.
 */
export function truncate(text: string, random: Random): Truncated {
  const inside = pick(random, 2) === 0;
  const ranges = inside ? quotedRanges(text).filter(([s, e]) => e - s > 1) : [];
  const cut = ranges.length > 0
    ? (() => {
      const [start, end] = ranges[pick(random, ranges.length)];
      return start + 1 + pick(random, end - start - 1);
    })()
    : pick(random, text.length + 1);
  return {
    text: text.slice(0, cut),
    edit: `truncate at ${cut} of ${text.length}`,
    place: placeOf(text, cut),
  };
}

/**
 * Replaces a random range of up to eight characters with a random piece of
 * up to eight characters of the same text, which makes a text-level cut that
 * ignores token borders.
 */
export function splice(text: string, random: Random): Edited {
  const length = text.length;
  const from = pick(random, length + 1);
  const to = Math.min(length, from + pick(random, 9));
  const pieceAt = pick(random, length + 1);
  const piece = text.slice(pieceAt, pieceAt + pick(random, 9));
  return {
    text: text.slice(0, from) + piece + text.slice(to),
    edit: `splice [${from}, ${to}) with ${JSON.stringify(piece)}`,
  };
}

const BLANK_PIECES: readonly string[] = [
  " ",
  "\t",
  "  ",
  "/* c */",
  "/**/",
  "/* é */",
];

/**
 * Inserts whitespace or a comment at a random token gap, or after the last
 * token. The tokens stay the same. A line comment goes only before a newline
 * token or at the end of the file, so that it does not hide a token.
 */
export function insertTrivia(tokens: Tokens, random: Random): Edited {
  const count = tokens.texts.length;
  const at = pick(random, count + 1);
  const lineAllowed = at === count || tokens.kinds[at] === TokenKind.Newline;
  const pool = lineAllowed ? [...BLANK_PIECES, "// c"] : BLANK_PIECES;
  const piece = pool[pick(random, pool.length)];
  return withGap(tokens, at, piece, `insert trivia ${JSON.stringify(piece)}`);
}

/**
 * Inserts a newline at a random token gap, or after the last token. A newline
 * is a token of the language, so the edit can change the meaning.
 */
export function insertNewline(tokens: Tokens, random: Random): Edited {
  const at = pick(random, tokens.texts.length + 1);
  return withGap(tokens, at, "\n", "insert newline");
}

function withGap(
  tokens: Tokens,
  at: number,
  piece: string,
  what: string,
): Edited {
  const edit = `${what} at gap ${at}`;
  if (at === tokens.texts.length) {
    const text = joinTokens(tokens, tokens.texts) + piece;
    return { text, edit };
  }
  const gaps = tokens.gaps.map((gap, i) => i === at ? gap + piece : gap);
  return { text: joinTokens({ ...tokens, gaps }, tokens.texts), edit };
}

/**
 * Renames a local `const` and each identifier token with its name. A `const`
 * counts as local when no `export` precedes it. A name that follows a dot is
 * a field, and the edit skips such a name. A name that is a record key or a
 * parameter of the same text can still make the program invalid.
 */
export function renameLocal(tokens: Tokens, random: Random): Edited {
  const names: string[] = [];
  tokens.kinds.forEach((kind, i) => {
    if (kind !== TokenKind.KwConst) return;
    if (tokens.kinds[i + 1] !== TokenKind.Ident) return;
    if (i > 0 && tokens.kinds[i - 1] === TokenKind.KwExport) return;
    const name = tokens.texts[i + 1];
    const isField = tokens.texts.some((text, j) =>
      text === name && tokens.kinds[j - 1] === TokenKind.Dot
    );
    if (!isField && !names.includes(name)) names.push(name);
  });
  if (names.length === 0) {
    return { text: joinTokens(tokens, tokens.texts), edit: "none" };
  }
  const name = names[pick(random, names.length)];
  const renamed = `${name}Renamed`;
  const texts = tokens.texts.map((text, i) =>
    tokens.kinds[i] === TokenKind.Ident && text === name ? renamed : text
  );
  return {
    text: joinTokens(tokens, texts),
    edit: `rename local ${name} to ${renamed}`,
  };
}

const DECLARATION_WORDS: readonly string[] = [
  "type",
  "error",
  "service",
  "provider",
];

/**
 * Shuffles the top-level declarations after the imports with a Fisher-Yates
 * pass. A declaration starts at a token at bracket depth zero and at the
 * start of a line: `export`, `const`, or a declaration word. Each declaration
 * keeps its text and ends with a newline.
 */
export function permuteDeclarations(tokens: Tokens, random: Random): Edited {
  const count = tokens.texts.length;
  const starts: number[] = [];
  let depth = 0;
  for (let i = 0; i < count; i++) {
    const kind = tokens.kinds[i];
    const atLineStart = i === 0 || tokens.kinds[i - 1] === TokenKind.Newline;
    const isStart = kind === TokenKind.KwImport ||
      kind === TokenKind.KwExport || kind === TokenKind.KwConst ||
      (kind === TokenKind.Ident && DECLARATION_WORDS.includes(tokens.texts[i]));
    if (depth === 0 && atLineStart && isStart) starts.push(i);
    if (
      kind === TokenKind.LParen || kind === TokenKind.LBrace ||
      kind === TokenKind.LBracket
    ) depth++;
    if (
      kind === TokenKind.RParen || kind === TokenKind.RBrace ||
      kind === TokenKind.RBracket
    ) depth = Math.max(0, depth - 1);
  }
  if (starts.length < 2) {
    return { text: joinTokens(tokens, tokens.texts), edit: "none" };
  }
  const chunk = (n: number): string => {
    let out = "";
    const end = n + 1 < starts.length ? starts[n + 1] : count;
    for (let i = starts[n]; i < end; i++) {
      out += tokens.gaps[i] + tokens.texts[i];
    }
    return out.endsWith("\n") ? out : out + "\n";
  };
  const head = tokens.gaps.slice(0, starts[0])
    .map((gap, i) => gap + tokens.texts[i])
    .join("");
  const chunks = starts.map((_, n) => chunk(n));
  const movable = chunks
    .map((_, n) => n)
    .filter((n) => tokens.kinds[starts[n]] !== TokenKind.KwImport);
  const order = [...movable];
  for (let i = order.length - 1; i > 0; i--) {
    const j = pick(random, i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const slots = chunks.map((_, n) => n);
  movable.forEach((slot, i) => slots[slot] = order[i]);
  return {
    text: head + slots.map((n) => chunks[n]).join("") + tokens.tail,
    edit: `permute declarations ${JSON.stringify(slots)}`,
  };
}

/** Pieces of the random lexer strings: quotes, escapes, comments, numbers. */
const LEXER_PIECES: readonly string[] = [
  ..." \t\n\r\"'`\\u0aZz_$09.eE+-*/|&=!<>()[]{},:;?@#x01",
  "é",
  "\u00a0",
  "\ufeff",
  "\u{1F600}",
  "\ud83d",
  "//",
  "/*",
  "*/",
  "\\u00",
  "\\n",
  "ms",
  "5s",
  "0x",
  "1e+",
  "...",
  "===",
  "=>",
  "??",
  "|>",
  "const ",
  "export ",
];

/** A random text of up to 40 pieces over the lexer alphabet. */
export function randomLexerString(random: Random): string {
  const length = pick(random, 41);
  let text = "";
  for (let i = 0; i < length; i++) {
    text += LEXER_PIECES[pick(random, LEXER_PIECES.length)];
  }
  return text;
}

/**
 * Pieces of a string literal body: plain characters, valid escapes, invalid
 * escapes, surrogates, and raw control characters. A raw double quote is not a
 * piece, because it would close the literal.
 */
const BODY_PIECES: readonly string[] = [
  "a",
  "Z",
  "0",
  " ",
  "é",
  "\u2028",
  "\u{1F600}",
  "\ud83d",
  "\ude00",
  "\\n",
  "\\t",
  "\\r",
  "\\b",
  "\\f",
  '\\"',
  "\\\\",
  "\\/",
  "\\u0041",
  "\\u00e9",
  "\\ud83d\\ude00",
  "\\ud800",
  "\\udc00",
  "\\u0000",
  "\\u001F",
  "\\x",
  "\\a",
  "\\u12",
  "\\u12G4",
  "\\u",
  "\\\u{1F600}",
  "\\é",
  "\\",
  "\u0000",
  "\u0001",
  "\u0008",
  "\u001f",
  "\u007f",
  "\n",
  "\r",
  "\t",
];

/** A string literal with up to eight body pieces, with its quotes. */
export function randomStringLiteral(random: Random): string {
  const length = pick(random, 9);
  let body = "";
  for (let i = 0; i < length; i++) {
    body += BODY_PIECES[pick(random, BODY_PIECES.length)];
  }
  return `"${body}"`;
}

const NUMBER_SUFFIXES: readonly string[] = [
  "",
  "",
  "",
  "",
  "ms",
  "s",
  "m",
  "h",
  "x",
  "ms2",
  "sm",
  "mss",
  "_",
  "abc",
];

function digits(random: Random, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += pick(random, 10);
  return out;
}

/**
 * A number text: an integer part with an optional leading zero run, an
 * optional fraction, an optional exponent of up to two digits, and a suffix
 * that is a duration unit or junk. A duration integer has up to nine digits,
 * so no duration value exceeds the largest safe integer.
 */
export function randomNumberText(random: Random): string {
  const suffix = NUMBER_SUFFIXES[pick(random, NUMBER_SUFFIXES.length)];
  const zeros = pick(random, 4) === 0 ? "0".repeat(1 + pick(random, 2)) : "";
  const length = 1 + pick(random, suffix === "" ? 18 : 9);
  const integer = length === 1 && pick(random, 4) === 0
    ? "0"
    : `${1 + pick(random, 9)}${digits(random, length - 1)}`;
  const fraction = pick(random, 4) === 0
    ? `.${digits(random, 1 + pick(random, 3))}`
    : "";
  const sign = ["", "+", "-"][pick(random, 3)];
  const exponent = pick(random, 4) === 0
    ? `${pick(random, 2) === 0 ? "e" : "E"}${sign}${
      digits(random, pick(random, 3))
    }`
    : "";
  return zeros + integer + fraction + exponent + suffix;
}

/** A valid program with each kind of comment, one at the end without a newline. */
const COMMENTED_PROGRAM = `// A line comment at the start.
/* A block comment
   over two lines. */
export type Text = string // after a declaration
export const greeting: Text = "caf\\u00e9 /* not a comment */" /* after a value */
// A line comment at the end without a newline`;

/**
 * The `.eff` and `.effi` files of the example project, one commented program,
 * and one generated project for each seed. The label names the origin of a file.
 */
export function seedPrograms(
  generatedSeeds: readonly number[],
): readonly SeedProgram[] {
  const seeds: SeedProgram[] = [];
  const add = (label: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      if (path.endsWith(".eff") || path.endsWith(".effi")) {
        seeds.push({ label, path, text });
      }
    }
  };
  add("examples", exampleFiles());
  add("commented", { "commented.eff": COMMENTED_PROGRAM });
  for (const seed of generatedSeeds) {
    const project = generateProject({ declarations: 8, seed });
    add(`generated seed ${seed}`, Object.fromEntries(allFiles(project)));
  }
  return seeds;
}
