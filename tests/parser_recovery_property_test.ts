// Laws of the parser on broken text. Each law runs on a literal table of seeds
// and counts each outcome. The first two laws use the edited, cut, and
// shuffled programs of tests/support/eff_program.ts. The third law uses a
// literal table of nesting depths and chain lengths near the limit of 512
// levels. The fourth law generates expression trees and prints them with the
// parentheses that the precedence table needs. The fifth law is a census of
// the reserved words.

import { assertEquals } from "@std/assert";
import { KEYWORDS, Program } from "../src/core/frontend.ts";
import type { ContextualWord } from "../src/core/lex.ts";
import { PARSER_CHECKED_WORDS } from "../src/core/lex.ts";
import { parse } from "../src/core/parse.ts";
import {
  childrenOf,
  type FileMode,
  hasProblem,
  kindName,
  kindOf,
  type NodeId,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "../src/core/syntax.ts";
import {
  argNodes,
  arrowBody,
  functionParts,
  hasModifier,
  initOf,
  isDurationLiteral,
  isOpaqueTypeDecl,
  kidsOf,
  kidsOfKind,
  literalOf,
  memberAccessParts,
  nameTextOf,
  numberTextOf,
  operatorOf,
  paramNodes,
  paramParts,
  pipeParts,
  recordFieldParts,
  stageParts,
  tokenKindOf,
  unaryOperatorOf,
  unparen,
} from "../src/core/syntax_queries.ts";
import { makeRandom } from "../scripts/lib.ts";
import {
  type Edited,
  editTokens,
  permuteDeclarations,
  pick,
  type Random,
  seedPrograms,
  tokenize,
  truncate,
} from "./support/eff_program.ts";

const SEEDS: readonly number[] = [1, 2, 3, 5, 8, 13, 21, 34];
const PROGRAMS = seedPrograms([1, 2, 3]);
const MODES: readonly FileMode[] = ["eff", "effi"];

/** One edited text, with the context for a failure message. */
interface Variant {
  readonly context: string;
  readonly path: string;
  readonly text: string;
}

type Edit = (text: string, random: Random) => Edited;

const EDITS: Readonly<Record<string, Edit>> = {
  editTokens: (text, random) => editTokens(tokenize(text), random),
  truncate: (text, random) => truncate(text, random),
  permuteDeclarations: (text, random) =>
    permuteDeclarations(tokenize(text), random),
};

/** Each program of the seed table after each edit, one draw for each pair. */
function variants(seed: number): readonly Variant[] {
  const random = makeRandom(seed);
  const all: Variant[] = [];
  PROGRAMS.forEach((program, index) => {
    for (const [name, edit] of Object.entries(EDITS)) {
      const edited = edit(program.text, random);
      all.push({
        context:
          `seed ${seed} program ${index} (${program.label} ${program.path}) ${name} (${edited.edit})`,
        path: program.path,
        text: edited.text,
      });
    }
  });
  return all;
}

/** The result of each syntax query on one node, with no throw. */
function queryProblem(tree: SyntaxTree, node: NodeId): string | undefined {
  try {
    const kids = kidsOf(tree, node);
    kidsOfKind(tree, node, SyntaxKind.Name);
    kids.forEach((kid, i) => {
      if (i > 0 && tree.starts[kid] < tree.ends[kids[i - 1]]) {
        throw new Error(
          `kidsOf: child ${kid} ${kindName(kindOf(tree, kid))} starts at ${
            tree.starts[kid]
          }, before the end ${tree.ends[kids[i - 1]]} of child ${kids[i - 1]}`,
        );
      }
    });
    const opaque: ContextualWord = "opaque";
    tokenKindOf(tree, node);
    hasModifier(tree, node, opaque);
    isOpaqueTypeDecl(tree, node);
    nameTextOf(tree, node);
    numberTextOf(tree, node);
    isDurationLiteral(tree, node);
    literalOf(tree, node);
    operatorOf(tree, node);
    unaryOperatorOf(tree, node);
    unparen(tree, node);
    arrowBody(tree, node);
    const parts = functionParts(tree, node);
    paramNodes(tree, parts.paramList);
    paramParts(tree, node);
    memberAccessParts(tree, node);
    recordFieldParts(tree, node);
    argNodes(tree, node);
    const pipe = pipeParts(tree, node);
    if (pipe.stage !== undefined) stageParts(tree, pipe.stage);
    stageParts(tree, node);
    initOf(tree, node, undefined);
    return undefined;
  } catch (error) {
    return `node ${node} ${kindName(kindOf(tree, node))}: ${String(error)}`;
  }
}

Deno.test("parse and each syntax query never throw, and hasProblem follows the syntax diagnostics", () => {
  const problems: string[] = [];
  const counts = {
    clean: 0,
    broken: 0,
    diagnosticOnly: 0,
    missing: 0,
    error: 0,
    nodes: 0,
  };
  for (const seed of SEEDS) {
    for (const variant of variants(seed)) {
      for (const mode of MODES) {
        const context = `${variant.context} ${mode}`;
        try {
          const parsed = parse(variant.path, variant.text, mode);
          const tree = parsed.tree;
          const syntax = parsed.diagnostics.some((d) =>
            d.code.startsWith("syntax/")
          );
          let missing = false;
          let error = false;
          for (let node = 0; node < tree.count; node++) {
            const kind = kindOf(tree, node);
            if (kind === SyntaxKind.Missing) missing = true;
            if (kind === SyntaxKind.Error) error = true;
            const problem = queryProblem(tree, node);
            if (problem !== undefined) problems.push(`${context}: ${problem}`);
          }
          counts.nodes += tree.count;
          if (missing) counts.missing++;
          if (error) counts.error++;
          const flagged = hasProblem(tree, tree.root);
          if (flagged !== (missing || error)) {
            problems.push(
              `${context}: hasProblem is ${flagged} with missing ${missing} and error ${error}`,
            );
          }
          if (flagged && !syntax) {
            problems.push(
              `${context}: hasProblem is true with no syntax diagnostic`,
            );
          }
          if (syntax && !flagged) counts.diagnosticOnly++;
          if (missing && !syntax) {
            problems.push(
              `${context}: a Missing node has no syntax diagnostic`,
            );
          }
          if (syntax) counts.broken++;
          else counts.clean++;
        } catch (thrown) {
          problems.push(`${context}: threw ${String(thrown)}`);
        }
      }
    }
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(counts, {
    clean: 299,
    broken: 661,
    diagnosticOnly: 303,
    missing: 298,
    error: 188,
    nodes: 141688,
  });
});

/** The kinds and token texts of a subtree in pre-order, without offsets. */
function shape(tree: SyntaxTree, node: NodeId): string {
  const kind = kindOf(tree, node);
  if (kind === SyntaxKind.Token) return JSON.stringify(nodeText(tree, node));
  const inner = Array.from(childrenOf(tree, node), (c) => shape(tree, c));
  return `${kindName(kind)}(${inner.join(" ")})`;
}

/** The shape of each top-level declaration that starts at or after `from`. */
function declarationsFrom(tree: SyntaxTree, from: number): string[] {
  return kidsOf(tree, tree.root)
    .filter((node) => tree.starts[node] >= from)
    .map((node) => shape(tree, node));
}

const DEEP_PAREN = `const deep = ${"(".repeat(300)}1${")".repeat(300)}`;

const CORRUPTIONS: readonly string[] = [
  "const broken = )",
  "=> => =>",
  "const",
  "type Broken =",
  "const broken = 1 +",
  DEEP_PAREN,
  `type Deep = ${"Option<".repeat(520)}int${">".repeat(520)}`,
];

/** The text with the top-level declaration `index` replaced, and the offset of the declaration after it. */
function corrupt(
  tree: SyntaxTree,
  declarations: readonly NodeId[],
  index: number,
  replacement: string,
): { readonly text: string; readonly after: number } {
  const start = tree.starts[declarations[index]];
  const end = tree.ends[declarations[index]];
  return {
    text: tree.text.slice(0, start) + replacement + tree.text.slice(end),
    after: start + replacement.length,
  };
}

Deno.test("a corrupted declaration leaves the later declarations unchanged", () => {
  const problems: string[] = [];
  const counts = { checked: 0, tooFew: 0, nestingReported: 0, laterNodes: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    PROGRAMS.forEach((program, index) => {
      const original = parse(program.path, program.text, undefined).tree;
      const declarations = kidsOf(original, original.root);
      if (declarations.length < 2) {
        counts.tooFew++;
        return;
      }
      const target = pick(random, declarations.length - 1);
      const replacement = CORRUPTIONS[pick(random, CORRUPTIONS.length)];
      const context =
        `seed ${seed} program ${index} (${program.label} ${program.path}) declaration ${target} of ${declarations.length} replaced by ${
          JSON.stringify(replacement.slice(0, 24))
        }`;
      const broken = corrupt(original, declarations, target, replacement);
      const result = parse(program.path, broken.text, undefined);
      const before = declarationsFrom(
        original,
        original.starts[declarations[target + 1]],
      );
      const after = declarationsFrom(result.tree, broken.after);
      counts.checked++;
      counts.laterNodes += after.length;
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        problems.push(
          `${context}: the later declarations differ: ${before.length} before, ${after.length} after`,
        );
      }
      if (result.diagnostics.length === 0) {
        problems.push(`${context}: no diagnostic`);
      }
      if (
        replacement === DEEP_PAREN &&
        result.diagnostics.some((d) => d.code === "syntax/009")
      ) counts.nestingReported++;
    });
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(counts, {
    checked: 160,
    tooFew: 0,
    nestingReported: 24,
    laterNodes: 535,
  });
});

Deno.test("a declaration error after a nesting-limit error is still reported", () => {
  const problems: string[] = [];
  const counts = { checked: 0, tooFew: 0, nesting: 0, later: 0, laterNodes: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    PROGRAMS.forEach((program, index) => {
      const original = parse(program.path, program.text, undefined).tree;
      const declarations = kidsOf(original, original.root);
      if (declarations.length < 3) {
        counts.tooFew++;
        return;
      }
      const first = pick(random, declarations.length - 2);
      const second = first + 1 + pick(random, declarations.length - first - 1);
      const context =
        `seed ${seed} program ${index} (${program.label} ${program.path}) declarations ${first} and ${second} of ${declarations.length}`;
      // Replace the later declaration first, so the earlier offsets stay valid.
      const late = corrupt(original, declarations, second, "const broken = )");
      const lateTree = parse(program.path, late.text, undefined).tree;
      const lateDeclarations = kidsOf(lateTree, lateTree.root);
      const both = corrupt(lateTree, lateDeclarations, first, DEEP_PAREN);
      const secondStart = both.after +
        (lateTree.starts[lateDeclarations[second]] -
          lateTree.ends[lateDeclarations[first]]);
      const result = parse(program.path, both.text, undefined);
      const nesting = result.diagnostics.filter((d) =>
        d.code === "syntax/009" && d.span.start < both.after
      );
      const reported = result.diagnostics.filter((d) =>
        d.code === "syntax/008" && d.span.start >= secondStart &&
        d.span.start <= secondStart + "const broken = )".length
      );
      counts.checked++;
      if (nesting.length === 1) counts.nesting++;
      else problems.push(`${context}: ${nesting.length} nesting errors`);
      if (reported.length === 1) counts.later++;
      else {
        problems.push(
          `${context}: ${reported.length} errors at the later declaration`,
        );
      }
      const before = declarationsFrom(
        original,
        original.ends[declarations[second]],
      );
      const after = declarationsFrom(
        result.tree,
        secondStart + "const broken = )".length,
      );
      counts.laterNodes += after.length;
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        problems.push(`${context}: the declarations after them differ`);
      }
    });
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(counts, {
    checked: 144,
    tooFew: 16,
    nesting: 144,
    later: 144,
    laterNodes: 250,
  });
});

/** The parse result, and the diagnostic codes of an update, of one source text. */
function parseRow(
  source: string,
  laterAt: number,
): {
  readonly codes: readonly string[];
  readonly updateCodes: readonly string[];
  readonly nodes: number;
  readonly later: number;
} {
  const parsed = parse("main.eff", source, undefined);
  const revision = Program(undefined).update({
    set: { "effektive.json": "{}", "main.eff": source },
  });
  if (!revision.ok) throw new Error(JSON.stringify(revision));
  let later = 0;
  for (let node = 0; node < parsed.tree.count; node++) {
    if (parsed.tree.starts[node] >= laterAt) later++;
  }
  return {
    codes: parsed.diagnostics.map((d) => d.code),
    updateCodes: revision.value.diagnostics.map((d) => d.code).filter((c) =>
      c.startsWith("syntax/")
    ),
    nodes: parsed.tree.count,
    later,
  };
}

const LATER = "const later = 1\n";

const FORMS: Readonly<Record<string, (n: number) => string>> = {
  paren: (n) => `const x = ${"(".repeat(n)}1${")".repeat(n)}\n`,
  bracket: (n) => `const x = ${"[".repeat(n)}1${"]".repeat(n)}\n`,
  option: (n) => `type T = ${"Option<".repeat(n)}int${">".repeat(n)}\n`,
  typeParen: (n) => `type T = ${"(".repeat(n)}int${")".repeat(n)}\n`,
  arrayType: (n) => `type T = int${"[]".repeat(n)}\n`,
  binary: (n) => `const x = 1${" + 1".repeat(n)}\n`,
  pipeline: (n) => `const x = 1${" |> id".repeat(n)}\n`,
  call: (n) => `const x = f${"()".repeat(n)}\n`,
  field: (n) => `const x = o${".a".repeat(n)}\n`,
};

/** A form, its depth or length, the syntax codes, and the node count of the whole tree. */
type NestingRow = readonly [string, number, string, number];

const NESTING_ROWS: readonly NestingRow[] = [
  ["paren", 255, "", 783],
  ["paren", 256, "syntax/009", 786],
  ["paren", 512, "syntax/009", 1298],
  ["bracket", 255, "", 783],
  ["bracket", 256, "syntax/009", 786],
  ["bracket", 512, "syntax/009", 1298],
  ["option", 511, "", 3085],
  ["option", 512, "syntax/009", 3090],
  ["option", 513, "syntax/009,syntax/008,syntax/008,syntax/008", 3098],
  ["typeParen", 511, "", 1552],
  ["typeParen", 512, "syntax/009", 1554],
  ["arrayType", 256, "", 787],
  ["arrayType", 257, "syntax/009", 790],
  ["arrayType", 512, "syntax/009,syntax/008", 1301],
  ["binary", 255, "", 1038],
  ["binary", 256, "syntax/009,syntax/008", 1042],
  ["binary", 512, "syntax/009,syntax/008", 1554],
  ["pipeline", 255, "", 1548],
  ["pipeline", 256, "syntax/009,syntax/008", 1552],
  ["pipeline", 512, "syntax/009,syntax/008", 2064],
  ["call", 255, "", 1038],
  ["call", 256, "syntax/009", 1041],
  ["call", 257, "syntax/009,syntax/008", 1044],
  ["call", 512, "syntax/009,syntax/008", 1554],
  ["field", 255, "", 1038],
  ["field", 256, "syntax/009,syntax/008", 1042],
  ["field", 512, "syntax/009,syntax/008", 1554],
];

Deno.test("nesting and chains near the limit of 512 levels never throw, and report the literal diagnostics", () => {
  const problems: string[] = [];
  for (const [form, n, codes, nodes] of NESTING_ROWS) {
    const source = FORMS[form](n) + LATER;
    const row = parseRow(source, source.indexOf("const later"));
    const actual = row.codes.join(",");
    if (actual !== codes) {
      problems.push(`${form} ${n}: codes ${actual}, expected ${codes}`);
    }
    if (row.updateCodes.join(",") !== codes) {
      problems.push(
        `${form} ${n}: update codes ${
          row.updateCodes.join(",")
        }, expected ${codes}`,
      );
    }
    if (row.nodes !== nodes) {
      problems.push(`${form} ${n}: ${row.nodes} nodes, expected ${nodes}`);
    }
    if (row.later !== 9) {
      problems.push(
        `${form} ${n}: ${row.later} nodes after the group, expected 9`,
      );
    }
  }
  assertEquals(problems, []);
  assertEquals(NESTING_ROWS.length, 27);
});

/** An expression tree over binary, unary, pipe, call, and field forms. */
type Expr =
  | { readonly tag: "atom"; readonly text: string }
  | {
    readonly tag: "binary";
    readonly op: string;
    readonly left: Expr;
    readonly right: Expr;
  }
  | { readonly tag: "unary"; readonly op: string; readonly operand: Expr }
  | {
    readonly tag: "pipe";
    readonly left: Expr;
    readonly callee: string;
    readonly args: readonly Expr[];
  }
  | {
    readonly tag: "call";
    readonly callee: Expr;
    readonly args: readonly Expr[];
  }
  | { readonly tag: "field"; readonly base: Expr; readonly name: string };

/** Binary operators by precedence level, from `||` at 1 to `*` at 6. */
const BINARY_LEVELS: readonly (readonly string[])[] = [
  ["||"],
  ["&&"],
  ["===", "!=="],
  ["<", "<=", ">", ">="],
  ["+", "-"],
  ["*", "/", "%"],
];
const UNARY_LEVEL = 7;
const POSTFIX_LEVEL = 8;
const ATOM_LEVEL = 9;
const ATOMS: readonly string[] = ["a", "b", "c", "x1", "7", "42"];
const NAMES: readonly string[] = ["f", "g", "h"];

function levelOf(expr: Expr): number {
  switch (expr.tag) {
    case "atom":
      return ATOM_LEVEL;
    case "binary":
      return BINARY_LEVELS.findIndex((ops) => ops.includes(expr.op)) + 1;
    case "unary":
      return UNARY_LEVEL;
    case "pipe":
      return 0;
    case "call":
    case "field":
      return POSTFIX_LEVEL;
  }
}

function randomExpr(random: Random, depth: number): Expr {
  const form = depth === 0 ? 0 : pick(random, 8);
  const sub = () => randomExpr(random, depth - 1);
  const args = () =>
    Array.from(
      { length: pick(random, 3) },
      () => randomExpr(random, depth - 1),
    );
  if (form <= 1) {
    return { tag: "atom", text: ATOMS[pick(random, ATOMS.length)] };
  }
  if (form <= 4) {
    const ops = BINARY_LEVELS[pick(random, BINARY_LEVELS.length)];
    return {
      tag: "binary",
      op: ops[pick(random, ops.length)],
      left: sub(),
      right: sub(),
    };
  }
  if (form === 5) {
    return {
      tag: "unary",
      op: pick(random, 2) === 0 ? "-" : "!",
      operand: sub(),
    };
  }
  if (form === 6) {
    return {
      tag: "pipe",
      left: sub(),
      callee: NAMES[pick(random, NAMES.length)],
      args: args(),
    };
  }
  return pick(random, 2) === 0
    ? { tag: "call", callee: sub(), args: args() }
    : { tag: "field", base: sub(), name: NAMES[pick(random, NAMES.length)] };
}

/** Prints an expression with the parentheses that its context needs: `min` is the lowest level that needs none. */
function printExpr(expr: Expr, min: number): string {
  const text = printBare(expr);
  return levelOf(expr) < min ? `(${text})` : text;
}

function printBare(expr: Expr): string {
  switch (expr.tag) {
    case "atom":
      return expr.text;
    case "binary": {
      const level = levelOf(expr);
      return `${printExpr(expr.left, level)} ${expr.op} ${
        printExpr(expr.right, level + 1)
      }`;
    }
    case "unary": {
      const operand = printExpr(expr.operand, UNARY_LEVEL);
      return operand.startsWith("-")
        ? `${expr.op} ${operand}`
        : `${expr.op}${operand}`;
    }
    case "pipe": {
      const stage = expr.args.length === 0
        ? expr.callee
        : `${expr.callee}(${expr.args.map((a) => printExpr(a, 0)).join(", ")})`;
      return `${printExpr(expr.left, 0)} |> ${stage}`;
    }
    case "call":
      return `${printExpr(expr.callee, POSTFIX_LEVEL)}(${
        expr.args.map((a) => printExpr(a, 0)).join(", ")
      })`;
    case "field":
      return `${printExpr(expr.base, POSTFIX_LEVEL)}.${expr.name}`;
  }
}

/** The tree structure of a parsed expression as text, with parentheses removed. */
function structure(tree: SyntaxTree, node: NodeId): string {
  const kind = kindOf(tree, node);
  const kids = kidsOf(tree, node);
  switch (kind) {
    case SyntaxKind.ParenExpr:
      return structure(tree, unparen(tree, node));
    case SyntaxKind.LiteralExpr:
    case SyntaxKind.NameExpr:
      return nodeText(tree, node).trim();
    case SyntaxKind.BinaryExpr:
      return `(${operatorOf(tree, node)} ${structure(tree, kids[0])} ${
        structure(tree, kids[1])
      })`;
    case SyntaxKind.UnaryExpr:
      return `(${unaryOperatorOf(tree, node)?.operator}u ${
        structure(tree, kids[0])
      })`;
    case SyntaxKind.PipeExpr: {
      const parts = pipeParts(tree, node);
      const stage = stageParts(tree, parts.stage ?? node);
      const callee = stage.callee === undefined
        ? "?"
        : nodeText(tree, stage.callee).trim();
      return `(|> ${structure(tree, kids[0])} ${callee}${
        stage.args.map((a) => ` ${structure(tree, a)}`).join("")
      })`;
    }
    case SyntaxKind.CallExpr:
      return `(call ${structure(tree, kids[0])}${
        argNodes(tree, node).map((a) => ` ${structure(tree, a)}`).join("")
      })`;
    case SyntaxKind.FieldExpr:
      return `(. ${
        structure(tree, memberAccessParts(tree, node).base ?? node)
      } ${
        nodeText(tree, memberAccessParts(tree, node).member ?? node).trim()
      })`;
    default:
      return `?${kindName(kind)}`;
  }
}

/** The same structure text, from the generated tree. */
function expected(expr: Expr): string {
  switch (expr.tag) {
    case "atom":
      return expr.text;
    case "binary":
      return `(${expr.op} ${expected(expr.left)} ${expected(expr.right)})`;
    case "unary":
      return `(${expr.op}u ${expected(expr.operand)})`;
    case "pipe":
      return `(|> ${expected(expr.left)} ${expr.callee}${
        expr.args.map((a) => ` ${expected(a)}`).join("")
      })`;
    case "call":
      return `(call ${expected(expr.callee)}${
        expr.args.map((a) => ` ${expected(a)}`).join("")
      })`;
    case "field":
      return `(. ${expected(expr.base)} ${expr.name})`;
  }
}

Deno.test("a generated expression printed with its needed parentheses parses back to the same structure", () => {
  const problems: string[] = [];
  const counts = { trees: 0, grouped: 0, ungrouped: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 120; step++) {
      const expr = randomExpr(random, 1 + pick(random, 4));
      const text = printExpr(expr, 0);
      const source = `const x = ${text}\n`;
      const context = `seed ${seed} step ${step} ${JSON.stringify(text)}`;
      const parsed = parse("main.eff", source, undefined);
      counts.trees++;
      // A grouping parenthesis follows a space, `!`, or `-`. A call parenthesis follows a name.
      if (/(^|[ !-])\(/.test(text)) counts.grouped++;
      else counts.ungrouped++;
      if (parsed.diagnostics.length > 0) {
        problems.push(
          `${context}: diagnostics ${
            parsed.diagnostics.map((d) => d.code).join(",")
          }`,
        );
        continue;
      }
      const declaration = kidsOf(parsed.tree, parsed.tree.root)[0];
      const value = initOf(parsed.tree, declaration, undefined);
      const actual = value === undefined
        ? "no initializer"
        : structure(parsed.tree, value);
      if (actual !== expected(expr)) {
        problems.push(
          `${context}: parsed as ${actual}, expected ${expected(expr)}`,
        );
      }
    }
  }
  assertEquals(problems.slice(0, 5), []);
  assertEquals(counts, { trees: 960, grouped: 349, ungrouped: 611 });
});

function codesOf(source: string): string {
  return parse("main.eff", source, undefined).diagnostics.map((d) => d.code)
    .join(",");
}

/** The positions of a word: a type, a pattern name, and three record labels. */
function positions(word: string): Readonly<Record<string, string>> {
  return {
    type: codesOf(`type T = ${word}\n`),
    pattern: codesOf(`const f = (x: int): int => match x { ${word} => 1 }\n`),
    literalLabel: codesOf(`const r = { ${word}: 1 }\n`),
    typeLabel: codesOf(`type R = { ${word}: int }\n`),
    bindingLabel: codesOf(
      `const f = (o: int): int => {\n  const { ${word}: c } = o\n  c\n}\n`,
    ),
    bindingShorthand: codesOf(
      `const f = (o: int): int => {\n  const { ${word} } = o\n  c\n}\n`,
    ),
  };
}

Deno.test("each parser-checked word is rejected as a pattern name, and parses as a record label", () => {
  const words = [...PARSER_CHECKED_WORDS];
  assertEquals(words, ["void", "while"]);
  const found = Object.fromEntries(words.map((w) => [w, positions(w)]));
  assertEquals(found, {
    void: {
      type: "",
      pattern: "syntax/007",
      literalLabel: "",
      typeLabel: "",
      bindingLabel: "",
      bindingShorthand: "syntax/007",
    },
    while: {
      type: "syntax/007",
      pattern: "syntax/007",
      literalLabel: "",
      typeLabel: "",
      bindingLabel: "",
      bindingShorthand: "syntax/007",
    },
  });
});

Deno.test("no lexer keyword gives syntax/007: each is a syntax/008 label error, and only a literal word is a type", () => {
  const counts = {
    words: 0,
    typeError: 0,
    typeClean: 0,
    labelError: 0,
    seven: 0,
  };
  const problems: string[] = [];
  for (const word of KEYWORDS.keys()) {
    const found = positions(word);
    counts.words++;
    if (found.type === "") counts.typeClean++;
    else if (found.type.split(",").every((c) => c === "syntax/008")) {
      counts.typeError++;
    } else problems.push(`${word}: type ${found.type}`);
    if (found.literalLabel !== "" && found.typeLabel !== "") {
      counts.labelError++;
    } else problems.push(`${word}: a label parses`);
    if (Object.values(found).some((codes) => codes.includes("syntax/007"))) {
      counts.seven++;
    }
  }
  assertEquals(problems, []);
  assertEquals(counts, {
    words: 13,
    typeError: 10,
    typeClean: 3,
    labelError: 13,
    seven: 0,
  });
});
