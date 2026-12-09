// Laws BP2-24.L1 to L3 over editor tokens and completion. L1: after random
// token edits and LF, CR, CRLF, or mixed line ends, `semanticClassifications`
// is sorted without overlap, and the LSP reply decodes to the same tokens cut
// at each line break. L2: a completion list is sorted, unique, and filtered by
// the typed prefix, is empty inside a comment or a string, is not empty right
// after a closed string, and gives no field name after the `:` of a record
// expression. L3: the editor class, the playground class, and a literal class
// agree for each token kind, and the TextMate builtin-types rule matches each
// builtin type name. A law of tested seeds is not a proof.

import { assert, assertEquals } from "@std/assert";
import {
  BUILTIN_TYPE_NAMES,
  completionsAt,
  lex,
  Program,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  semanticClassifications,
  TokenKind,
  TriviaKind,
} from "../src/core/frontend.ts";
import type { Revision } from "../src/core/frontend.ts";
import { kindOf, SyntaxKind, typeWords } from "../src/core/syntax.ts";
import { EFFECT_ERROR_IDS } from "../src/core/resolve.ts";
import type { ResponseMessage } from "../src/lsp/jsonrpc.ts";
import { highlightTokens } from "../playground/src/highlight.ts";
import { makeRandom } from "../scripts/lib.ts";
import {
  didClose,
  didOpen,
  makeHarness,
  request,
  uriOf,
} from "./lsp_helpers.ts";
import {
  editTokens,
  pick,
  type Random,
  type SeedProgram,
  seedPrograms,
  tokenize,
} from "./support/eff_program.ts";

const SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const GENERATED_SEEDS: readonly number[] = [1, 2, 3];

type Classification = ReturnType<typeof semanticClassifications>[number];

/** A program with a record expression in a block. */
const RECORD_PROGRAM: SeedProgram = {
  label: "record expression",
  path: "record.eff",
  text: `export type Text = string
export type Point = { x: Text, y: Text, z: Text }
export const swap = (p: Point): Text => {
  const a = p.x
  const b = p.y
  const pair = { x: a, y: b }
  pair.x
}
`,
};

const PROGRAMS: readonly SeedProgram[] = [
  ...seedPrograms(GENERATED_SEEDS),
  RECORD_PROGRAM,
];

/** The seed programs by label, for the two programs that every seed edits. */
function programNamed(label: string): SeedProgram {
  const found = PROGRAMS.find((program) => program.label === label);
  if (found === undefined) throw new Error(`no seed program ${label}`);
  return found;
}

/** The file name that a program gets in a one-file project. */
function fileNameOf(program: SeedProgram): string {
  return program.path.endsWith(".effi") ? "m.effi" : "m.eff";
}

function revisionOf(path: string, text: string): Revision {
  const updated = Program("").update({
    set: new Map([["effektive.json", "{}"], [path, text]]),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  return updated.value;
}

// ---------------------------------------------------------------------- L1

interface Line {
  readonly start: number;
  /** The offset of the line break, or the text end for the last line. */
  readonly end: number;
}

/** The lines of a text, cut at LF, CRLF, and a lone CR. */
function linesOf(text: string): readonly Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  lines.push({ start, end: text.length });
  return lines;
}

/** One token per line piece, as "start-end:type:modifier bits". */
function expectedPieces(
  text: string,
  classes: readonly Classification[],
): readonly string[] {
  const lines = linesOf(text);
  const pieces: string[] = [];
  for (const item of classes) {
    const bits = item.modifiers.reduce(
      (all, modifier) => all | 1 << SEMANTIC_TOKEN_MODIFIERS.indexOf(modifier),
      0,
    );
    for (const line of lines) {
      const start = Math.max(item.span.start, line.start);
      const end = Math.min(item.span.end, line.end);
      if (end > start) {
        pieces.push(
          `${start}-${end}:${SEMANTIC_TOKEN_TYPES.indexOf(item.type)}:${bits}`,
        );
      }
    }
  }
  return pieces;
}

/** The pieces of an LSP delta array, in the format of `expectedPieces`. */
function decodedPieces(
  text: string,
  data: readonly number[],
): readonly string[] {
  const lines = linesOf(text);
  const pieces: string[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    line += data[i];
    character = data[i] === 0 ? character + data[i + 1] : data[i + 1];
    const start = lines[line].start + character;
    pieces.push(
      `${start}-${start + data[i + 2]}:${data[i + 3]}:${data[i + 4]}`,
    );
  }
  return pieces;
}

function dataOf(message: ResponseMessage | undefined): readonly number[] {
  if (message === undefined || !("result" in message)) {
    throw new Error(`no result: ${JSON.stringify(message)}`);
  }
  const result: unknown = message.result;
  if (typeof result !== "object" || result === null || !("data" in result)) {
    throw new Error(`no data: ${JSON.stringify(result)}`);
  }
  const data: unknown = result.data;
  if (!Array.isArray(data)) throw new Error("data is not an array");
  const numbers: readonly unknown[] = data;
  return numbers.map((value) => {
    if (typeof value !== "number") throw new Error("data holds a non-number");
    return value;
  });
}

const LINE_END_NAMES: readonly string[] = ["lf", "cr", "crlf", "mixed"];

/** Rewrites each LF: 0 LF, 1 CR, 2 CRLF, 3 a random choice for each break. */
function withLineEnds(text: string, mode: number, random: Random): string {
  const ends = ["\n", "\r", "\r\n"];
  return text.replaceAll("\n", () => ends[mode === 3 ? pick(random, 3) : mode]);
}

/** The first classification that does not follow the one before it, or "". */
function disorderIn(classes: readonly Classification[]): string {
  for (let i = 1; i < classes.length; i++) {
    const before = classes[i - 1].span;
    const here = classes[i].span;
    if (here.start < before.start || here.start < before.end) {
      return `${before.start}-${before.end} then ${here.start}-${here.end}`;
    }
  }
  return "";
}

Deno.test("BP2-24.L1: semantic tokens are sorted, disjoint, and cut at each line break", () => {
  const counts: Record<string, number> = {
    steps: 0,
    lf: 0,
    cr: 0,
    crlf: 0,
    mixed: 0,
    broken: 0,
    spanning: 0,
    pieces: 0,
  };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const harness = makeHarness({
      files: { "/work/bp24/effektive.json": "{}" },
    });
    harness.start();
    for (let step = 0; step < 6; step++) {
      const program = step < 2
        ? programNamed("commented")
        : PROGRAMS[pick(random, PROGRAMS.length)];
      const edited = editTokens(tokenize(program.text), random);
      const mode = pick(random, 4);
      const text = withLineEnds(edited.text, mode, random);
      const where = `seed ${seed} step ${step} mode ${mode} ${program.label} ${
        JSON.stringify(edited.edit)
      }`;
      const path = fileNameOf(program);
      const classes = semanticClassifications(
        revisionOf(path, text),
        path,
        text,
      );
      const lexical = semanticClassifications(undefined, path, text);
      assertEquals(disorderIn(classes), "", `${where}: resolved order`);
      assertEquals(disorderIn(lexical), "", `${where}: lexical order`);
      const uri = uriOf(`/work/bp24/${path}`);
      const id = seed * 100 + step;
      harness.deliver(
        didOpen(uri, 1, text),
        request(id, "textDocument/semanticTokens/full", {
          textDocument: { uri },
        }),
        didClose(uri),
      );
      const decoded = decodedPieces(
        text,
        dataOf(harness.responses(id)[0]),
      );
      const expected = expectedPieces(text, classes);
      assertEquals(decoded, expected, `${where}: LSP data`);
      counts.steps++;
      counts[LINE_END_NAMES[mode]]++;
      counts.pieces += decoded.length;
      counts.spanning += classes.filter((item) =>
        /[\r\n]/.test(text.slice(item.span.start, item.span.end))
      ).length;
      counts.broken += revisionOf(path, text).diagnostics.length > 0 ? 1 : 0;
    }
  }
  assertEquals(counts, {
    steps: 48,
    lf: 10,
    cr: 12,
    crlf: 10,
    mixed: 16,
    broken: 25,
    spanning: 18,
    pieces: 2056,
  });
});

// ---------------------------------------------------------------------- L2

interface Quoted {
  readonly start: number;
  readonly end: number;
  /** A string that ends with an unescaped quote. A comment is never closed. */
  readonly closed: boolean;
}

const CLOSED_STRING = /^"(?:[^"\\]|\\[\s\S])*"$/;

/** The comments and the strings of a text. */
function quotedOf(text: string): {
  readonly comments: readonly Quoted[];
  readonly strings: readonly Quoted[];
} {
  const lexed = lex("m.eff", text);
  const comments: Quoted[] = [];
  const strings: Quoted[] = [];
  for (let i = 0; i < lexed.trivia.kinds.length; i++) {
    if (lexed.trivia.kinds[i] !== TriviaKind.Whitespace) {
      comments.push({
        start: lexed.trivia.starts[i],
        end: lexed.trivia.ends[i],
        closed: false,
      });
    }
  }
  for (let i = 0; i < lexed.count; i++) {
    if (lexed.kinds[i] === TokenKind.String) {
      const token = text.slice(lexed.starts[i], lexed.ends[i]);
      strings.push({
        start: lexed.starts[i],
        end: lexed.ends[i],
        closed: CLOSED_STRING.test(token),
      });
    }
  }
  return { comments, strings };
}

/** True when the cursor is strictly inside a comment or a string, as defined by L2. */
function insideQuoted(
  offset: number,
  quoted: ReturnType<typeof quotedOf>,
): boolean {
  return quoted.comments.some((item) =>
    item.start < offset && offset < item.end
  ) ||
    quoted.strings.some((item) =>
      item.start < offset &&
      (item.closed ? offset < item.end : offset <= item.end)
    );
}

/** The offsets after the colon and at the value name in each record field. */
function fieldValueOffsetsOf(
  revision: Revision,
  path: string,
): readonly number[] {
  const tree = revision.moduleInfoAt(path)?.tree;
  if (tree === undefined) return [];
  const lexed = tree.lexed;
  const offsets: number[] = [];
  for (let node = 0; node < tree.count; node++) {
    if (kindOf(tree, node) !== SyntaxKind.RecordField) continue;
    for (let i = 0; i + 1 < lexed.count; i++) {
      if (
        lexed.kinds[i] !== TokenKind.Colon ||
        lexed.starts[i] < tree.starts[node] ||
        lexed.ends[i] > tree.ends[node]
      ) continue;
      offsets.push(lexed.ends[i]);
      if (lexed.kinds[i + 1] === TokenKind.Ident) {
        offsets.push(lexed.starts[i + 1], lexed.ends[i + 1]);
      }
    }
  }
  return offsets;
}

/** The identifier characters before the cursor. */
function prefixAt(text: string, offset: number): string {
  let start = offset;
  while (start > 0 && /[A-Za-z0-9_$]/.test(text[start - 1])) start--;
  return text.slice(start, offset);
}

Deno.test("BP2-24.L2: completions are sorted, unique, prefix-filtered, and empty in trivia", () => {
  const counts: Record<string, number> = {
    steps: 0,
    offsets: 0,
    listed: 0,
    comment: 0,
    string: 0,
    closedEnd: 0,
    closedEndListed: 0,
    fieldValues: 0,
  };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 8; step++) {
      const program = step === 0
        ? RECORD_PROGRAM
        : step === 1
        ? programNamed("commented")
        : PROGRAMS[pick(random, PROGRAMS.length)];
      const text = step === 0
        ? program.text
        : editTokens(tokenize(program.text), random).text;
      const where = `seed ${seed} step ${step} ${program.label}`;
      const path = fileNameOf(program);
      const revision = revisionOf(path, text);
      const quoted = quotedOf(text);
      const offsets: number[] = [];
      for (let k = 0; k < 6; k++) offsets.push(pick(random, text.length + 1));
      const comment = quoted.comments.filter((item) =>
        item.end - item.start > 1
      );
      if (comment.length > 0) {
        const item = comment[pick(random, comment.length)];
        offsets.push(item.start + 1 + pick(random, item.end - item.start - 1));
      }
      const string = quoted.strings.filter((item) => item.end - item.start > 1);
      if (string.length > 0) {
        const item = string[pick(random, string.length)];
        offsets.push(item.start + 1 + pick(random, item.end - item.start - 1));
        offsets.push(item.end);
      }
      const values = fieldValueOffsetsOf(revision, path);
      offsets.push(...values);
      for (const offset of offsets) {
        const list = completionsAt(revision, path, offset);
        const labels = list.map((item) => item.label);
        const at = `${where} offset ${offset}`;
        for (let i = 1; i < labels.length; i++) {
          assert(labels[i - 1] < labels[i], `${at}: not sorted and unique`);
        }
        const prefix = prefixAt(text, offset);
        assertEquals(
          labels.filter((label) => !label.startsWith(prefix)),
          [],
          `${at}: prefix ${JSON.stringify(prefix)}`,
        );
        if (insideQuoted(offset, quoted)) {
          assertEquals(labels, [], `${at}: inside a comment or a string`);
          counts[
            quoted.comments.some((item) =>
                item.start < offset && offset < item.end
              )
              ? "comment"
              : "string"
          ]++;
        }
        if (values.includes(offset)) {
          assertEquals(
            list.filter((item) => item.kind === "property"),
            [],
            `${at}: field name after a colon`,
          );
          counts.fieldValues++;
        }
        if (quoted.strings.some((item) => item.closed && item.end === offset)) {
          counts.closedEnd++;
          counts.closedEndListed += labels.length > 0 ? 1 : 0;
        }
        counts.offsets++;
        counts.listed += labels.length > 0 ? 1 : 0;
      }
      counts.steps++;
    }
  }
  assertEquals(counts, {
    steps: 64,
    offsets: 593,
    listed: 293,
    comment: 54,
    string: 79,
    closedEnd: 51,
    closedEndListed: 35,
    fieldValues: 103,
  });
});

// ---------------------------------------------------------------------- L3

type EditorClass = "keyword" | "string" | "number" | "operator" | "none";

/**
 * A text that lexes to one token of each kind, and the class that both editors
 * give it. A name or a punctuation mark has no class.
 */
const KIND_CLASSES: readonly (readonly [
  kind: string,
  sample: string,
  expected: EditorClass,
])[] = [
  ["Eof", "", "none"],
  ["Newline", "\n", "none"],
  ["Ident", "x", "none"],
  ["KwImport", "import", "keyword"],
  ["KwExport", "export", "keyword"],
  ["KwConst", "const", "keyword"],
  ["KwMatch", "match", "keyword"],
  ["KwTry", "try", "keyword"],
  ["KwCatch", "catch", "keyword"],
  ["KwIf", "if", "keyword"],
  ["KwElse", "else", "keyword"],
  ["KwTrue", "true", "keyword"],
  ["KwFalse", "false", "keyword"],
  ["KwNull", "null", "keyword"],
  ["String", '"a"', "string"],
  ["Number", "1", "number"],
  ["LParen", "(", "none"],
  ["RParen", ")", "none"],
  ["LBrace", "{", "none"],
  ["RBrace", "}", "none"],
  ["LBracket", "[", "none"],
  ["RBracket", "]", "none"],
  ["Comma", ",", "none"],
  ["Colon", ":", "none"],
  ["Semicolon", ";", "none"],
  ["Dot", ".", "none"],
  ["DotDotDot", "...", "operator"],
  ["Question", "?", "none"],
  ["Eq", "=", "operator"],
  ["Arrow", "=>", "operator"],
  ["EqEqEq", "===", "operator"],
  ["BangEqEq", "!==", "operator"],
  ["Lt", "<", "operator"],
  ["LtEq", "<=", "operator"],
  ["Gt", ">", "operator"],
  ["GtEq", ">=", "operator"],
  ["AmpAmp", "&&", "operator"],
  ["PipePipe", "||", "operator"],
  ["Pipe", "|", "operator"],
  ["PipeGt", "|>", "operator"],
  ["Plus", "+", "operator"],
  ["Minus", "-", "operator"],
  ["Star", "*", "operator"],
  ["Slash", "/", "operator"],
  ["Bang", "!", "operator"],
  ["Unknown", "#", "none"],
  ["QuestionQuestion", "??", "operator"],
  ["KwFinally", "finally", "keyword"],
  ["KwWith", "with", "keyword"],
  ["Percent", "%", "operator"],
  ["EffectArrow", "~>", "operator"],
];

/** The class of the semantic token editor for a one-token text. */
function editorClassOf(sample: string): EditorClass {
  const found = semanticClassifications(undefined, "m.eff", sample);
  const type = found.length === 1 ? found[0].type : "none";
  return type === "keyword" || type === "string" || type === "number" ||
      type === "operator"
    ? type
    : "none";
}

/** The class of the playground highlighter for a one-token text. */
function playgroundClassOf(sample: string): EditorClass {
  const found = highlightTokens(sample);
  const kind = found.length === 1 ? found[0].kind : "none";
  if (kind === "effect-arrow") return "operator";
  return kind === "keyword" || kind === "string" || kind === "number" ||
      kind === "operator"
    ? kind
    : "none";
}

Deno.test("BP2-24.L3: the editor and the playground give each token kind the same class", () => {
  assertEquals(
    KIND_CLASSES.map(([kind]) => kind).sort(),
    Object.keys(TokenKind).sort(),
  );
  const counts: Record<EditorClass, number> = {
    keyword: 0,
    string: 0,
    number: 0,
    operator: 0,
    none: 0,
  };
  for (const [kind, sample, expected] of KIND_CLASSES) {
    const lexed = lex("m.eff", sample);
    assertEquals(
      lexed.kinds[0],
      Object.entries(TokenKind).find(([name]) => name === kind)?.[1],
      `${kind}: the sample ${JSON.stringify(sample)} lexes to another kind`,
    );
    assertEquals(editorClassOf(sample), expected, `${kind}: editor class`);
    assertEquals(
      playgroundClassOf(sample),
      expected,
      `${kind}: playground class`,
    );
    counts[expected]++;
  }
  assertEquals(counts, {
    keyword: 13,
    string: 1,
    number: 1,
    operator: 21,
    none: 15,
  });
});

/** The JSON value at `key` of a JSON object, or undefined. */
function fieldOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? Object.entries(value).find(([name]) => name === key)?.[1]
    : undefined;
}

Deno.test("BP2-24.L3: the builtin-types rule of the TextMate grammar matches each builtin type name", () => {
  const grammar: unknown = JSON.parse(
    Deno.readTextFileSync(
      new URL(
        "../editors/vscode/syntaxes/effektive.tmLanguage.json",
        import.meta.url,
      ),
    ),
  );
  const rule = fieldOf(fieldOf(grammar, "repository"), "builtin-types");
  const match = fieldOf(rule, "match");
  assert(typeof match === "string", "the rule has no match expression");
  const matcher = new RegExp(match);
  const registries: readonly (readonly [string, readonly string[]])[] = [
    ["BUILTIN_TYPE_NAMES", [...BUILTIN_TYPE_NAMES]],
    ["type words", [...typeWords()]],
    ["EFFECT_ERROR_IDS", [...EFFECT_ERROR_IDS.keys()]],
  ];
  const counts: Record<string, number> = {};
  for (const [registry, names] of registries) {
    counts[registry] = names.length;
    for (const name of names) {
      assertEquals(
        matcher.exec(name)?.[0],
        name,
        `${registry}: the rule must match the whole name ${name}`,
      );
    }
  }
  assertEquals(counts, {
    BUILTIN_TYPE_NAMES: 12,
    "type words": 12,
    EFFECT_ERROR_IDS: 3,
  });
});
