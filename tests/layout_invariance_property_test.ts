// Laws of layout, trivia, local names, and declaration order. Each law runs on
// a literal table of seeds and counts each outcome. L1 puts a newline at each
// allowed token gap of generated record literals, constructor patterns, type
// applications, `with` and `fails` clauses, and service imports. L2 inserts
// whitespace and comments into example and generated programs. L3 renames
// locals. L4 permutes declarations. L5 draws `using` and `finally` binders.

import { assertEquals } from "@std/assert";
import { Program, TokenKind } from "../src/core/frontend.ts";
import type { Revision } from "../src/core/frontend.ts";
import { parse } from "../src/core/parse.ts";
import { stripSpans } from "../src/core/interface.ts";
import { canonicalJson } from "../src/core/content_id.ts";
import {
  childrenOf,
  kindName,
  kindOf,
  type NodeId,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "../src/core/syntax.ts";
import { makeRandom } from "../scripts/lib.ts";
import { exampleFiles } from "./helpers.ts";
import { allFiles, generateProject } from "./support/generate.ts";
import {
  editTokens,
  insertNewline,
  insertTrivia,
  permuteDeclarations,
  pick,
  type Random,
  renameLocal,
  type SeedProgram,
  seedPrograms,
  tokenize,
} from "./support/eff_program.ts";

const SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const GENERATED_SEEDS: readonly number[] = [1, 2, 3];

type Files = Readonly<Record<string, string>>;

function revisionOf(files: Files): Revision {
  const updated = Program("").update({
    set: new Map(Object.entries({ "effektive.json": "{}", ...files })),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  return updated.value;
}

/** The code and the message of each diagnostic, in the order of the revision. */
function linesOf(revision: Revision): readonly string[] {
  return revision.diagnostics.map((item) => `${item.code} ${item.message}`);
}

function hashesOf(revision: Revision): Map<string, string | undefined> {
  return new Map(
    revision.moduleNames().map((name) => [name, revision.interfaceHash(name)]),
  );
}

/** The canonical text of the interface payload of each module, without spans. */
function interfaceTextsOf(revision: Revision): Map<string, string> {
  return new Map(
    revision.moduleNames().map((name) => {
      const built = revision.checkedModule(name)?.interface;
      return [
        name,
        built === undefined || !built.ok
          ? "no interface"
          : canonicalJson(stripSpans(built.value.payload)),
      ];
    }),
  );
}

/** The tree of a node as text, with tokens and without Newline tokens. */
function shapeOf(tree: SyntaxTree, node: NodeId): string {
  const kind = kindOf(tree, node);
  if (kind === SyntaxKind.Token) {
    return tree.lexed.kinds[tree.tokens[node]] === TokenKind.Newline
      ? ""
      : nodeText(tree, node);
  }
  const kids = Array.from(childrenOf(tree, node), (kid) => shapeOf(tree, kid))
    .filter((text) => text !== "");
  return `${kindName(kind)}(${kids.join(" ")})`;
}

/** The kind names of the top-level nodes, without Newline tokens. */
function topKindsOf(tree: SyntaxTree): readonly string[] {
  return Array.from(childrenOf(tree, tree.root))
    .filter((kid) => kindOf(tree, kid) !== SyntaxKind.Token)
    .map((kid) => kindName(kindOf(tree, kid)));
}

// ---------------------------------------------------------------------- L1

const MARK = "¦";

/** A template with marks at the token gaps where a newline is allowed. */
interface Template {
  readonly family: string;
  readonly text: string;
  readonly files: Files;
}

function oneLine(template: string): string {
  return template.replaceAll(MARK, "");
}

/** Replaces the marks in `chosen` by a newline, and the other marks by nothing. */
function withNewlines(template: string, chosen: ReadonlySet<number>): string {
  let index = -1;
  return template.replaceAll(MARK, () => {
    index++;
    return chosen.has(index) ? "\n" : "";
  });
}

function markCount(template: string): number {
  return template.split(MARK).length - 1;
}

function oneOf<T>(random: Random, items: readonly T[]): T {
  return items[pick(random, items.length)];
}

function recordTemplate(random: Random): Template {
  const names = ["a", "b", "c", "while", "void"];
  const count = 1 + pick(random, 3);
  const labels = names.slice(pick(random, 3), 3 + pick(random, 3)).slice(
    0,
    count,
  );
  const types = labels.map((_, i) => i % 2 === 0 ? "Int" : "Text");
  const values = labels.map((_, i) => i % 2 === 0 ? "1" : '"x"');
  const fields = labels.map((label, i) =>
    `${label}${MARK}: ${MARK}${values[i]}`
  ).join(`,${MARK} `);
  const typeFields = labels.map((label, i) => `${label}: ${types[i]}`)
    .join(", ");
  return {
    family: "record",
    files: {},
    text: `type Int = int
type Text = string
export const f = (): { ${typeFields} } => ({${MARK} ${fields} ${MARK}})
`,
  };
}

function ctorTemplate(random: Random): Template {
  const name = oneOf(random, ["v", "n", "item"]);
  const arm = oneOf(random, [
    `Some(${MARK}${name}${MARK}) => ${name}`,
    `Some(${MARK}${name}${MARK}) => ${name} + 1`,
  ]);
  return {
    family: "ctor",
    files: {},
    text: `type Int = int
export const f = (x: Option<Int>): Int => match x {${MARK}
  ${arm},
  None => 0
}
`,
  };
}

function applicationTemplate(random: Random): Template {
  const words = [
    `Effect${MARK}<${MARK}Int,${MARK} Boom${MARK}>`,
    `Schema${MARK}<${MARK}Int${MARK}>`,
    `Sink${MARK}<${MARK}Int, Int,${MARK} Boom, never, never${MARK}>`,
    `Stream${MARK}<${MARK}Int,${MARK} Boom, never${MARK}>`,
  ];
  return {
    family: "application",
    files: {},
    text: `type Int = int
error Boom = {}
type Holder = { eff: ${oneOf(random, words)} }
type Tuple = [${oneOf(random, words)}]
export const f = (s: ${oneOf(random, words)}): Int => 1
`,
  };
}

function clauseTemplate(random: Random): Template {
  const clauses = (withAlways: boolean): string => {
    const fails = pick(random, 2) === 0 || !withAlways;
    const withLogger = withAlways || pick(random, 2) === 0;
    return (fails ? `${MARK} fails${MARK} Err` : "") +
      (withLogger ? `${MARK} with${MARK} Logger.log` : "");
  };
  const callback = clauses(false);
  return {
    family: "clauses",
    files: {},
    text: `type Int = int
error Err = {}
service Logger { log(n: Int): void }
service S {
  a(): Int${MARK} fails${MARK} Err
}
type Callback = () ~> Int${callback}
export const f = (): Int${clauses(true)}${MARK} ~> {
  Logger.log(1)
  1
}
`,
  };
}

const TEMPLATES: readonly ((random: Random) => Template)[] = [
  recordTemplate,
  ctorTemplate,
  clauseTemplate,
];

const L1_COUNTS: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  1: {
    "record": 24,
    "ctor": 24,
    "clauses": 24,
    "freeChanged": 4,
    "topLevelErrors": 8,
    "imports": 8,
  },
  2: {
    "record": 24,
    "ctor": 24,
    "clauses": 24,
    "freeChanged": 8,
    "topLevelErrors": 8,
    "imports": 8,
  },
  3: {
    "record": 24,
    "ctor": 24,
    "clauses": 24,
    "freeChanged": 2,
    "topLevelErrors": 8,
    "imports": 8,
  },
  4: {
    "record": 24,
    "ctor": 24,
    "clauses": 24,
    "freeChanged": 4,
    "topLevelErrors": 8,
    "imports": 8,
  },
  5: {
    "record": 24,
    "ctor": 24,
    "clauses": 24,
    "freeChanged": 3,
    "topLevelErrors": 8,
    "imports": 8,
  },
  6: {
    "record": 24,
    "ctor": 24,
    "clauses": 24,
    "freeChanged": 7,
    "topLevelErrors": 8,
    "imports": 8,
  },
  7: {
    "record": 24,
    "ctor": 24,
    "clauses": 24,
    "freeChanged": 2,
    "topLevelErrors": 8,
    "imports": 8,
  },
  8: {
    "record": 24,
    "ctor": 24,
    "clauses": 24,
    "freeChanged": 4,
    "topLevelErrors": 8,
    "imports": 8,
  },
};
const L1_APPLICATION_COUNTS: Readonly<Record<number, number>> = {
  1: 24,
  2: 24,
  3: 24,
  4: 24,
  5: 24,
  6: 24,
  7: 24,
  8: 24,
};

function shapeAndLines(
  files: Files,
): { shape: string; lines: readonly string[]; hashes: unknown } {
  const parsed = parse("m.eff", files["m.eff"], undefined);
  const revision = revisionOf(files);
  return {
    shape: shapeOf(parsed.tree, parsed.tree.root),
    lines: linesOf(revision),
    hashes: [...hashesOf(revision)],
  };
}

/**
 * Checks a whole, a random, and a single set of newlines at the marks of a
 * template against the one-line form. Returns the number of forms checked.
 */
function assertNewlinesKeepResult(
  where: string,
  template: Template,
  random: Random,
): number {
  const marks = markCount(template.text);
  const base = shapeAndLines({
    ...template.files,
    "m.eff": oneLine(template.text),
  });
  assertEquals(base.lines, [], `${where}: the one-line form`);
  const all = Array.from({ length: marks }, (_, i) => i);
  const chosenSets: ReadonlySet<number>[] = [
    new Set(all),
    new Set(all.filter(() => pick(random, 2) === 0)),
    new Set([pick(random, marks)]),
  ];
  for (const chosen of chosenSets) {
    const text = withNewlines(template.text, chosen);
    assertEquals(
      shapeAndLines({ ...template.files, "m.eff": text }),
      base,
      `${where}: newlines at marks ${JSON.stringify([...chosen])} of ${
        JSON.stringify(text)
      }`,
    );
  }
  return chosenSets.length;
}

const SERVICE_FILE = "type Int = int\nexport service Svc { ping(): Int }\n";
const TOP_LEVEL: readonly (readonly [string, string])[] = [
  ["Effect", "Int, Boom"],
  ["Schema", "Int"],
  ["Stream", "Int, Boom, never"],
];
const INCOMPLETE: readonly string[] = ["const x =", "export const x ="];
const PREFIX: readonly string[] = ["type Text = string", "error Boom = {}"];

for (const seed of SEEDS) {
  Deno.test(`BP2-15.L1 a newline at an allowed gap keeps the tree and the result: seed ${seed}`, () => {
    const random = makeRandom(seed);
    const tally: Record<string, number> = {
      record: 0,
      ctor: 0,
      clauses: 0,
      freeChanged: 0,
      topLevelErrors: 0,
      imports: 0,
    };
    for (let round = 0; round < 8; round++) {
      for (const make of TEMPLATES) {
        const template = make(random);
        const where = `seed ${seed}, round ${round}, ${template.family}`;
        tally[template.family] += assertNewlinesKeepResult(
          where,
          template,
          random,
        );
        // A newline at a free token gap is a token, and it can change the meaning.
        const one = oneLine(template.text);
        const free = insertNewline(tokenize(one), random);
        const base = shapeAndLines({ ...template.files, "m.eff": one });
        const moved = shapeAndLines({ ...template.files, "m.eff": free.text });
        if (
          moved.lines.join("|") !== base.lines.join("|") ||
          moved.shape !== base.shape
        ) tally.freeChanged++;
      }
      // The same newline at the top level of a type application is an error.
      const [word, args] = oneOf(random, TOP_LEVEL);
      const head = "type Int = int\nerror Boom = {}\n";
      assertEquals(
        linesOf(
          revisionOf({ "m.eff": `${head}type Bad = ${word}<${args}>\n` }),
        ),
        [],
        `seed ${seed}, round ${round}: ${word} on one line`,
      );
      const codes = linesOf(
        revisionOf({ "m.eff": `${head}type Bad = ${word}\n<${args}>\n` }),
      ).map((line) => line.split(" ")[0]);
      assertEquals(
        codes.includes("syntax/009"),
        true,
        `seed ${seed}, round ${round}: ${word} with a newline before <: ${codes}`,
      );
      tally.topLevelErrors++;
      // A service import after other declarations stays a declaration of its own.
      const prefix = PREFIX.filter(() => pick(random, 2) === 0);
      const module = [
        "type Int = int",
        ...prefix,
        oneOf(random, INCOMPLETE),
        'imports Svc from "./svc.eff"',
        "export const y: Int = 1",
        "",
      ].join("\n");
      const where = `seed ${seed}, round ${round}: ${JSON.stringify(module)}`;
      assertEquals(
        topKindsOf(parse("m.eff", module, undefined).tree),
        [
          "TypeDecl",
          ...prefix.map((line) =>
            line.startsWith("type") ? "TypeDecl" : "ErrorDecl"
          ),
          "ConstDecl",
          "ImportDecl",
          "ConstDecl",
        ],
        where,
      );
      assertEquals(
        linesOf(revisionOf({ "svc.eff": SERVICE_FILE, "m.eff": module })),
        [
          "syntax/008 expected an expression, found end of line",
          "syntax/008 a service import must precede ordinary imports and declarations",
        ],
        where,
      );
      tally.imports++;
    }
    assertEquals(tally, L1_COUNTS[seed], `seed ${seed}`);
  });

  Deno.test(`BP2-15.L1 a newline in a type application group keeps the type: seed ${seed}`, () => {
    const random = makeRandom(seed);
    let forms = 0;
    for (let round = 0; round < 8; round++) {
      forms += assertNewlinesKeepResult(
        `seed ${seed}, round ${round}, application`,
        applicationTemplate(random),
        random,
      );
    }
    assertEquals(forms, L1_APPLICATION_COUNTS[seed], `seed ${seed}`);
  });
}

// ------------------------------------------------------------- L2, L3, L4

const PROGRAMS: readonly SeedProgram[] = seedPrograms(GENERATED_SEEDS);

/** The files of one seed label, with one program that keeps its revisions. */
interface Project {
  readonly program: ReturnType<typeof Program>;
  readonly start: Revision;
}

const PROJECTS = new Map<string, Project>();

/** The whole project of a label, with its configuration and host files. */
function filesOf(label: string): Files {
  if (label === "examples") return exampleFiles();
  if (label.startsWith("generated seed ")) {
    const seed = Number(label.slice("generated seed ".length));
    return Object.fromEntries(
      allFiles(generateProject({ declarations: 8, seed })),
    );
  }
  return {
    "effektive.json": "{}",
    ...Object.fromEntries(
      PROGRAMS.filter((program) => program.label === label)
        .map((program) => [program.path, program.text]),
    ),
  };
}

function projectOf(label: string): Project {
  const known = PROJECTS.get(label);
  if (known !== undefined) return known;
  const program = Program("");
  const updated = program.update({
    set: new Map(Object.entries(filesOf(label))),
  });
  if (!updated.ok) throw new Error(`${label}: no valid configuration`);
  const project = { program, start: updated.value };
  PROJECTS.set(label, project);
  return project;
}

function setFile(project: Project, path: string, text: string): Revision {
  const updated = project.program.update({ set: new Map([[path, text]]) });
  if (!updated.ok) throw new Error(`${path}: no valid configuration`);
  return updated.value;
}

function lengthOfCommonStart(a: string, b: string): number {
  let at = 0;
  while (at < a.length && at < b.length && a[at] === b[at]) at++;
  return at;
}

function sortedLinesOf(revision: Revision): readonly string[] {
  return [...linesOf(revision)].sort();
}

const L2_COUNTS: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  1: {
    "cases": 25,
    "corrupted": 17,
    "withDiagnostics": 11,
    "shifted": 8,
    "comments": 15,
    "hashes": 118,
  },
  2: {
    "cases": 25,
    "corrupted": 14,
    "withDiagnostics": 10,
    "shifted": 16,
    "comments": 13,
    "hashes": 115,
  },
  3: {
    "cases": 25,
    "corrupted": 8,
    "withDiagnostics": 6,
    "shifted": 8,
    "comments": 15,
    "hashes": 118,
  },
  4: {
    "cases": 25,
    "corrupted": 15,
    "withDiagnostics": 7,
    "shifted": 6,
    "comments": 19,
    "hashes": 115,
  },
  5: {
    "cases": 25,
    "corrupted": 14,
    "withDiagnostics": 7,
    "shifted": 9,
    "comments": 11,
    "hashes": 126,
  },
  6: {
    "cases": 25,
    "corrupted": 13,
    "withDiagnostics": 10,
    "shifted": 15,
    "comments": 14,
    "hashes": 130,
  },
  7: {
    "cases": 25,
    "corrupted": 8,
    "withDiagnostics": 6,
    "shifted": 2,
    "comments": 16,
    "hashes": 130,
  },
  8: {
    "cases": 25,
    "corrupted": 12,
    "withDiagnostics": 8,
    "shifted": 6,
    "comments": 15,
    "hashes": 121,
  },
};

for (const seed of SEEDS) {
  Deno.test(`BP2-15.L2 trivia between tokens moves the spans and keeps the codes and the hash: seed ${seed}`, () => {
    const random = makeRandom(seed);
    const tally: Record<string, number> = {
      cases: 0,
      corrupted: 0,
      withDiagnostics: 0,
      shifted: 0,
      comments: 0,
      hashes: 0,
    };
    for (let draw = 0; draw < 25; draw++) {
      const seedProgram = PROGRAMS[pick(random, PROGRAMS.length)];
      const project = projectOf(seedProgram.label);
      const path = seedProgram.path;
      const corrupted = pick(random, 2) === 0;
      const baseText = corrupted
        ? editTokens(tokenize(seedProgram.text), random).text
        : seedProgram.text;
      const base = corrupted ? setFile(project, path, baseText) : project.start;
      const baseDiagnostics = base.diagnostics;
      const baseHashes = hashesOf(base);
      const trivia = insertTrivia(tokenize(baseText), random);
      const edited = setFile(project, path, trivia.text);
      const where =
        `seed ${seed}, draw ${draw}, ${seedProgram.label} ${path}: ${trivia.edit}${
          corrupted ? " after a corruption" : ""
        }`;
      const at = lengthOfCommonStart(baseText, trivia.text);
      const length = trivia.text.length - baseText.length;
      const moved = baseDiagnostics.map((item) => {
        const inFile = item.span.source === path;
        return {
          code: item.code,
          source: item.span.source,
          start: inFile && item.span.start >= at
            ? item.span.start + length
            : item.span.start,
          end: inFile && item.span.end > at
            ? item.span.end + length
            : item.span.end,
        };
      });
      assertEquals(
        edited.diagnostics.map((item) => ({
          code: item.code,
          source: item.span.source,
          start: item.span.start,
          end: item.span.end,
        })),
        moved,
        `${where}: the codes and the spans`,
      );
      assertEquals(
        hashesOf(edited),
        baseHashes,
        `${where}: the interface hash`,
      );
      tally.cases++;
      if (corrupted) tally.corrupted++;
      if (baseDiagnostics.length > 0) tally.withDiagnostics++;
      tally.shifted += moved.filter((item, i) =>
        item.start !== baseDiagnostics[i].span.start ||
        item.end !== baseDiagnostics[i].span.end
      ).length;
      if (trivia.edit.includes("/")) {
        tally.comments++;
      }
      tally.hashes += baseHashes.size;
      setFile(project, path, seedProgram.text);
    }
    assertEquals(tally, L2_COUNTS[seed], `seed ${seed}`);
  });
}

/** The programs that have a local `const` for `renameLocal` to rename. */
const WITH_LOCALS: readonly SeedProgram[] = PROGRAMS.filter((program) =>
  renameLocal(tokenize(program.text), () => 0).edit !== "none"
);

const L3_COUNTS: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  1: {
    "cases": 20,
    "renamed": 20,
    "corrupted": 12,
    "withDiagnostics": 6,
    "interfaces": 140,
  },
  2: {
    "cases": 20,
    "renamed": 20,
    "corrupted": 9,
    "withDiagnostics": 7,
    "interfaces": 140,
  },
  3: {
    "cases": 20,
    "renamed": 20,
    "corrupted": 10,
    "withDiagnostics": 7,
    "interfaces": 140,
  },
  4: {
    "cases": 20,
    "renamed": 20,
    "corrupted": 8,
    "withDiagnostics": 8,
    "interfaces": 140,
  },
  5: {
    "cases": 20,
    "renamed": 20,
    "corrupted": 6,
    "withDiagnostics": 4,
    "interfaces": 140,
  },
  6: {
    "cases": 20,
    "renamed": 20,
    "corrupted": 13,
    "withDiagnostics": 7,
    "interfaces": 140,
  },
  7: {
    "cases": 20,
    "renamed": 20,
    "corrupted": 10,
    "withDiagnostics": 5,
    "interfaces": 140,
  },
  8: {
    "cases": 20,
    "renamed": 20,
    "corrupted": 11,
    "withDiagnostics": 7,
    "interfaces": 140,
  },
};

for (const seed of SEEDS) {
  Deno.test(`BP2-15.L3 a rename of a local keeps the codes and the interface text: seed ${seed}`, () => {
    const random = makeRandom(seed);
    const tally: Record<string, number> = {
      cases: 0,
      renamed: 0,
      corrupted: 0,
      withDiagnostics: 0,
      interfaces: 0,
    };
    for (let draw = 0; draw < 20; draw++) {
      const seedProgram = WITH_LOCALS[pick(random, WITH_LOCALS.length)];
      const project = projectOf(seedProgram.label);
      const path = seedProgram.path;
      const corrupted = pick(random, 2) === 0;
      const baseText = corrupted
        ? editTokens(tokenize(seedProgram.text), random).text
        : seedProgram.text;
      const base = corrupted ? setFile(project, path, baseText) : project.start;
      const renamed = renameLocal(tokenize(baseText), random);
      const edited = setFile(project, path, renamed.text);
      const where =
        `seed ${seed}, draw ${draw}, ${seedProgram.label} ${path}: ${renamed.edit}${
          corrupted ? " after a corruption" : ""
        }`;
      assertEquals(
        edited.diagnostics.map((item) => item.code),
        base.diagnostics.map((item) => item.code),
        `${where}: the codes`,
      );
      const texts = interfaceTextsOf(edited);
      assertEquals(texts, interfaceTextsOf(base), `${where}: interface`);
      tally.cases++;
      if (renamed.edit !== "none") tally.renamed++;
      if (corrupted) tally.corrupted++;
      if (base.diagnostics.length > 0) tally.withDiagnostics++;
      tally.interfaces += texts.size;
      setFile(project, path, seedProgram.text);
    }
    assertEquals(tally, L3_COUNTS[seed], `seed ${seed}`);
  });
}

/** A module with a schema that names a later type, and maybe a bad schema. */
function schemaModule(
  random: Random,
  bad: boolean,
): { text: string; bad: boolean } {
  const laters = 1 + pick(random, 2);
  const lines = ["type Int = int"];
  for (let i = 0; i < laters; i++) {
    lines.push(`type L${i} = Int`, `error E${i} = { msg: string }`);
  }
  const schemas = 2 + pick(random, 2);
  for (let j = 0; j < schemas; j++) {
    const later = `L${pick(random, laters)}`;
    const error = `E${pick(random, laters)}`;
    const form = oneOf(random, [
      `Schema<${later}, Int>`,
      `Schema<Int, ${later}>`,
      `Schema<${error}>`,
    ]);
    lines.push(`type S${j} = ${form}`, `export const s${j}: S${j} = schema()`);
  }
  if (bad) {
    lines.push(
      "type BadS = Schema<LaterEff, Int>",
      "type LaterEff = Effect<Int>",
    );
  }
  return { text: lines.join("\n") + "\n", bad };
}

const L4_COUNTS: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  1: {
    "programs": 16,
    "permuted": 16,
    "schemaModules": 12,
    "schemaPermuted": 36,
    "withDiagnostics": 4,
  },
  2: {
    "programs": 16,
    "permuted": 16,
    "schemaModules": 12,
    "schemaPermuted": 36,
    "withDiagnostics": 4,
  },
  3: {
    "programs": 16,
    "permuted": 16,
    "schemaModules": 12,
    "schemaPermuted": 36,
    "withDiagnostics": 4,
  },
  4: {
    "programs": 16,
    "permuted": 16,
    "schemaModules": 12,
    "schemaPermuted": 36,
    "withDiagnostics": 4,
  },
  5: {
    "programs": 16,
    "permuted": 16,
    "schemaModules": 12,
    "schemaPermuted": 36,
    "withDiagnostics": 4,
  },
  6: {
    "programs": 16,
    "permuted": 16,
    "schemaModules": 12,
    "schemaPermuted": 36,
    "withDiagnostics": 4,
  },
  7: {
    "programs": 16,
    "permuted": 16,
    "schemaModules": 12,
    "schemaPermuted": 36,
    "withDiagnostics": 4,
  },
  8: {
    "programs": 16,
    "permuted": 16,
    "schemaModules": 12,
    "schemaPermuted": 36,
    "withDiagnostics": 4,
  },
};

for (const seed of SEEDS) {
  Deno.test(`BP2-15.L4 a permutation of the declarations keeps the diagnostics and the hash: seed ${seed}`, () => {
    const random = makeRandom(seed);
    const tally: Record<string, number> = {
      programs: 0,
      permuted: 0,
      schemaModules: 0,
      schemaPermuted: 0,
      withDiagnostics: 0,
    };
    for (let draw = 0; draw < 16; draw++) {
      const seedProgram = PROGRAMS[pick(random, PROGRAMS.length)];
      const project = projectOf(seedProgram.label);
      const permuted = permuteDeclarations(tokenize(seedProgram.text), random);
      const edited = setFile(project, seedProgram.path, permuted.text);
      const where =
        `seed ${seed}, draw ${draw}, ${seedProgram.label} ${seedProgram.path}: ${permuted.edit}`;
      assertEquals(
        sortedLinesOf(edited),
        sortedLinesOf(project.start),
        `${where}: the diagnostics`,
      );
      assertEquals(
        hashesOf(edited),
        hashesOf(project.start),
        `${where}: the interface hash`,
      );
      tally.programs++;
      if (permuted.edit !== "none") tally.permuted++;
      if (project.start.diagnostics.length > 0) tally.withDiagnostics++;
      setFile(project, seedProgram.path, seedProgram.text);
    }
    for (let draw = 0; draw < 12; draw++) {
      const module = schemaModule(random, draw % 3 === 0);
      const base = revisionOf({ "m.eff": module.text });
      assertEquals(
        linesOf(base).map((line) => line.split(" ")[0]),
        module.bad ? ["type-mismatch/010"] : [],
        `seed ${seed}, schema draw ${draw}: ${JSON.stringify(module.text)}`,
      );
      for (let round = 0; round < 3; round++) {
        const permuted = permuteDeclarations(tokenize(module.text), random);
        const edited = revisionOf({ "m.eff": permuted.text });
        const where = `seed ${seed}, schema draw ${draw}: ${permuted.edit} ${
          JSON.stringify(permuted.text)
        }`;
        assertEquals(sortedLinesOf(edited), sortedLinesOf(base), where);
        assertEquals(hashesOf(edited), hashesOf(base), where);
        if (permuted.edit !== "none") tally.schemaPermuted++;
      }
      tally.schemaModules++;
      if (module.bad) tally.withDiagnostics++;
    }
    assertEquals(tally, L4_COUNTS[seed], `seed ${seed}`);
  });
}

// ---------------------------------------------------------------------- L5

const BINDER_NAMES: readonly string[] = ["a", "b", "c"];
const L5_COUNTS: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  1: {
    "cases": 60,
    "redeclared": 44,
    "clean": 16,
    "withoutOutcome": 22,
    "parameterShadows": 50,
    "followOn": 14,
  },
  2: {
    "cases": 60,
    "redeclared": 43,
    "clean": 17,
    "withoutOutcome": 19,
    "parameterShadows": 47,
    "followOn": 18,
  },
  3: {
    "cases": 60,
    "redeclared": 46,
    "clean": 14,
    "withoutOutcome": 18,
    "parameterShadows": 47,
    "followOn": 18,
  },
  4: {
    "cases": 60,
    "redeclared": 44,
    "clean": 16,
    "withoutOutcome": 20,
    "parameterShadows": 44,
    "followOn": 23,
  },
  5: {
    "cases": 60,
    "redeclared": 45,
    "clean": 15,
    "withoutOutcome": 19,
    "parameterShadows": 50,
    "followOn": 16,
  },
  6: {
    "cases": 60,
    "redeclared": 44,
    "clean": 16,
    "withoutOutcome": 17,
    "parameterShadows": 49,
    "followOn": 22,
  },
  7: {
    "cases": 60,
    "redeclared": 49,
    "clean": 11,
    "withoutOutcome": 16,
    "parameterShadows": 39,
    "followOn": 28,
  },
  8: {
    "cases": 60,
    "redeclared": 44,
    "clean": 16,
    "withoutOutcome": 20,
    "parameterShadows": 41,
    "followOn": 19,
  },
};

for (const seed of SEEDS) {
  Deno.test(`BP2-15.L5 a using or finally binder redeclares a name exactly when the scopes are shared: seed ${seed}`, () => {
    const random = makeRandom(seed);
    const tally: Record<string, number> = {
      cases: 0,
      redeclared: 0,
      clean: 0,
      withoutOutcome: 0,
      parameterShadows: 0,
      followOn: 0,
    };
    for (let draw = 0; draw < 60; draw++) {
      const [parameter, resource, local, outcome, finalLocal] = [
        0,
        0,
        0,
        0,
        0,
      ].map(() => oneOf(random, BINDER_NAMES));
      const hasOutcome = pick(random, 3) !== 0;
      const module = `type Int = int
service Logger { log(): void }
service Jobs { open(): { read: () ~> Int, close: () ~> void } }
const f = (${parameter}: Int): Int with Jobs.open | Logger.log ~> using (${resource} = Jobs.open()) { const ${local} = 2; ${local} } finally${
        hasOutcome ? ` (${outcome})` : ""
      } { const ${finalLocal} = 3; Logger.log() }
`;
      // The resource, the using block, and the finally block share one scope each.
      const expected = (local === resource ? 1 : 0) +
        (hasOutcome && outcome === resource ? 1 : 0) +
        (finalLocal === resource || (hasOutcome && finalLocal === outcome)
          ? 1
          : 0);
      const codes = linesOf(revisionOf({ "m.eff": module })).map((line) =>
        line.split(" ")[0]
      );
      const redeclarations = codes.filter((code) => code === "declaration/001");
      // A redeclaration can give follow-on diagnostics, so a clean case must have none.
      assertEquals(
        expected === 0 ? codes : redeclarations,
        Array.from({ length: expected }, () => "declaration/001"),
        `seed ${seed}, draw ${draw}: ${JSON.stringify(module)}`,
      );
      if (codes.length > redeclarations.length) tally.followOn++;
      tally.cases++;
      if (expected > 0) tally.redeclared++;
      else tally.clean++;
      if (!hasOutcome) tally.withoutOutcome++;
      if (
        parameter === resource || parameter === local ||
        (hasOutcome && parameter === outcome) || parameter === finalLocal
      ) tally.parameterShadows++;
    }
    assertEquals(tally, L5_COUNTS[seed], `seed ${seed}`);
  });
}
