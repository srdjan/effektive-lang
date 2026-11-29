// Laws BP2-28.L1 to L5 over the IR validator on lowered and forged IR. L1: one
// annotation of a lowered IR changes to a different type, execution mode, or
// effect set, and the validator reports it. L2: deletions, null values, and
// wrong-kind nodes at random paths give an array of diagnostics, never a throw.
// L3: two defects give one sorted list without repeats, and swapped declarations
// give the same list after the path rename. L4: each span lies within its source
// text, and the failure and requirement unions of each emitted function header
// equal the IR sets. L5: a producer with a changed export and a stale consumer
// IR gives validation/009. A law of tested seeds is not a proof.

import { assert, assertEquals } from "@std/assert";
import {
  type Diagnostic,
  type LowerError,
  type ModuleIR,
  normalizeDiagnostics,
  Program,
  type Result,
  type Revision,
} from "../src/core/frontend.ts";
import { createTypeScriptOutputs } from "../src/core/typescript.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { makeRandom } from "../scripts/lib.ts";
import { validateRevision } from "./validate_helpers.ts";
import { allFiles, generateProject } from "./support/generate.ts";
import { pick, type Random } from "./support/predicate_gen.ts";

// ------------------------------------------------------------------ helpers

type Files = Map<string, string>;

type Built = {
  readonly files: Files;
  readonly revision: Revision;
  readonly lowered: Map<string, Result<ModuleIR, LowerError>>;
  readonly modules: ReadonlyMap<string, ModuleIR>;
};

/** Compiles `files`, and checks that the checker and the validator accept each module. */
function buildFrom(files: Files, where: string): Built {
  const updated = Program("").update({ set: files });
  assert(updated.ok, `${where}: the project has no valid configuration`);
  const revision = updated.value;
  assertEquals(
    revision.diagnostics.map((item) => `${item.code} ${item.message}`),
    [],
    `${where}: checker`,
  );
  const lowered = new Map<string, Result<ModuleIR, LowerError>>();
  const modules = new Map<string, ModuleIR>();
  for (const name of revision.moduleNames()) {
    const result = revision.lowered(name);
    assert(result !== undefined && result.ok, `${where}: ${name} must lower`);
    lowered.set(name, result);
    modules.set(name, result.value);
    assertEquals(validateModule(result.value, files), [], `${where}: ${name}`);
  }
  return { files, revision, lowered, modules };
}

function build(seed: number, declarations: number): Built {
  return buildFrom(
    allFiles(generateProject({ declarations, seed })),
    `seed ${seed}`,
  );
}

const tally = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const sorted = (counts: Map<string, number>): readonly [string, number][] =>
  [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const below = (random: Random, bound: number): number =>
  Math.floor(random() * bound);

/** A forged IR is plain data of any shape. The validator must accept it as input. */
function isForged(value: unknown): value is ModuleIR {
  return typeof value === "object" && value !== null;
}

/**
 * A copy of the IR as plain data. The lowering shares a node between two
 * declarations, and a structured clone keeps that sharing. A JSON copy gives
 * each place its own node, as the serialized IR does.
 */
function forge(ir: ModuleIR): unknown {
  return JSON.parse(JSON.stringify(ir));
}

function asModule(value: unknown): ModuleIR {
  assert(isForged(value));
  return value;
}

type Container = Record<string, unknown> | unknown[];
type Path = readonly (string | number)[];

function isContainer(value: unknown): value is Container {
  return typeof value === "object" && value !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return isContainer(value) && !Array.isArray(value);
}

function childOf(container: Container, key: string | number): unknown {
  return Reflect.get(container, key);
}

function valueAt(root: unknown, path: Path): unknown {
  let current: unknown = root;
  for (const key of path) {
    if (!isContainer(current)) return undefined;
    current = childOf(current, key);
  }
  return current;
}

/** The path of each value below `root`, in visit order. */
function pathsOf(root: unknown): Path[] {
  const found: Path[] = [];
  const visit = (value: unknown, path: Path): void => {
    if (!isContainer(value)) return;
    const keys = Array.isArray(value)
      ? value.map((_, index) => index)
      : Object.keys(value);
    for (const key of keys) {
      const here = [...path, key];
      found.push(here);
      visit(childOf(value, key), here);
    }
  };
  visit(root, []);
  return found;
}

/** The text of a path in the form that the validator prints: `declarations[3].body.left`. */
function printPath(path: Path): string {
  return path.map((key, index) =>
    typeof key === "number" ? `[${key}]` : index === 0 ? key : `.${key}`
  ).join("");
}

function declarationIndex(path: Path): number {
  const index = path[1];
  assert(path[0] === "declarations" && typeof index === "number");
  return index;
}

/** The text of a diagnostic as `code message`. */
const lineOf = (item: Diagnostic): string => `${item.code} ${item.message}`;

// ------------------------------------------------------------------ L1

const NEVER = { kind: "primitive", name: "never" };
const UNKNOWN = { kind: "primitive", name: "unknown" };

type Mutation =
  | "type"
  | "execution"
  | "failure added"
  | "requirement added"
  | "failure dropped"
  | "requirement dropped";

/** The codes that report a mutation. Each mutated declaration prints its path first. */
const CODES: Readonly<Record<Mutation, readonly string[]>> = {
  "type": ["validation/002", "validation/005"],
  "execution": ["validation/004"],
  "failure added": ["validation/003"],
  "requirement added": ["validation/003"],
  "failure dropped": ["validation/003"],
  "requirement dropped": ["validation/003"],
};

/** The nodes that carry an annotation: type, execution mode, effects, and span. */
function annotatedPaths(ir: ModuleIR): Path[] {
  return pathsOf(ir).filter((path) => {
    if (path[0] !== "declarations") return false;
    const node = valueAt(ir, path);
    return isRecord(node) && typeof node.kind === "string" &&
      typeof node.execution === "string" && isRecord(node.effects) &&
      isRecord(node.type) && isRecord(node.span);
  });
}

function setOf(effects: Record<string, unknown>, key: string): string[] {
  const set = effects[key];
  assert(Array.isArray(set));
  return set.map(String);
}

/**
 * The mutations that change a recorded fact. The type of a `never` node
 * changes to `unknown`, so the new type always differs. A set shrinks only when
 * it has a member, and it grows by an identity that the set lacks. The new
 * set stays sorted, so the sort rule of the validator is not the finding.
 */
function applicable(node: Record<string, unknown>): readonly Mutation[] {
  assert(isRecord(node.effects));
  const failures = setOf(node.effects, "failures").length > 0;
  const requirements = setOf(node.effects, "requirements").length > 0;
  return [
    "type",
    "execution",
    "failure added",
    "requirement added",
    ...(failures ? ["failure dropped" as const] : []),
    ...(requirements ? ["requirement dropped" as const] : []),
  ];
}

function mutate(node: Record<string, unknown>, how: Mutation): void {
  assert(isRecord(node.effects));
  const effects = node.effects;
  switch (how) {
    case "type":
      node.type = JSON.stringify(node.type) === JSON.stringify(NEVER)
        ? { ...UNKNOWN }
        : { ...NEVER };
      return;
    case "execution":
      node.execution = node.execution === "pure" ? "effect" : "pure";
      return;
    case "failure added":
      effects.failures = [...setOf(effects, "failures"), "error:forged#Zed"]
        .sort();
      return;
    case "requirement added":
      effects.requirements = [
        ...setOf(effects, "requirements"),
        "cap:forged#Zed.run",
      ].sort();
      return;
    case "failure dropped":
      effects.failures = setOf(effects, "failures").slice(1);
      return;
    case "requirement dropped":
      effects.requirements = setOf(effects, "requirements").slice(1);
      return;
  }
}

/** Mutates the node at `path` of a forged copy of `ir`. */
function mutated(ir: ModuleIR, path: Path, how: Mutation): ModuleIR {
  const copy = forge(ir);
  const node = valueAt(copy, path);
  assert(isRecord(node));
  mutate(node, how);
  return asModule(copy);
}

const L1_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const L1_STEPS = 12;

Deno.test("BP2-28.L1: one changed annotation of a lowered IR gives diagnostics on its declaration", () => {
  const counts = new Map<string, number>();
  for (const seed of L1_SEEDS) {
    const random = makeRandom(seed);
    const built = build(seed, 8 + below(random, 8));
    const sites = [...built.modules].map(([name, ir]) => ({
      name,
      ir,
      paths: annotatedPaths(ir),
    })).filter((site) => site.paths.length > 0);
    for (let step = 0; step < L1_STEPS; step++) {
      const site = pick(random, sites);
      const path = pick(random, site.paths);
      const node = valueAt(site.ir, path);
      assert(isRecord(node));
      const how = pick(random, applicable(node));
      const where = `seed ${seed}, step ${step}, ${site.name} ${
        printPath(path)
      }, ${how}`;
      const found = validateModule(mutated(site.ir, path, how), built.files);
      assert(found.length > 0, `${where}: no diagnostic`);
      const prefix = `declarations[${declarationIndex(path)}]`;
      for (const item of found) {
        assert(
          item.message.startsWith(prefix),
          `${where}: ${lineOf(item)} is not on ${prefix}`,
        );
      }
      assert(
        found.some((item) => CODES[how].includes(item.code)),
        `${where}: no ${CODES[how].join(" or ")} in ${
          found.map(lineOf).join(" | ")
        }`,
      );
      tally(counts, how);
    }
  }
  assertEquals(sorted(counts), [
    ["execution", 21],
    ["failure added", 19],
    ["failure dropped", 7],
    ["requirement added", 18],
    ["requirement dropped", 5],
    ["type", 26],
  ]);
});

// ------------------------------------------------------------------ L2

type Corruption = "deleted" | "null" | "wrong kind";

/** The values that replace a node in a wrong-kind corruption, besides a node of the same IR. */
const WRONG_KINDS: readonly unknown[] = [
  7,
  "text",
  true,
  [],
  {},
  { kind: "nonsense" },
];

type Target =
  | "anywhere"
  | "declaration"
  | "declaration member"
  | "module field";

const TARGETS: readonly Target[] = [
  "anywhere",
  "declaration",
  "declaration member",
  "module field",
];

function pathsFor(all: readonly Path[], target: Target): readonly Path[] {
  switch (target) {
    case "anywhere":
      return all;
    case "declaration":
      return all.filter((p) => p.length === 2 && p[0] === "declarations");
    case "declaration member":
      return all.filter((p) => p.length === 3 && p[0] === "declarations");
    case "module field":
      return all.filter((p) => p.length === 1);
  }
}

function corrupt(
  copy: unknown,
  path: Path,
  how: Corruption,
  replacement: unknown,
): void {
  const parent = valueAt(copy, path.slice(0, -1));
  const key = path[path.length - 1];
  assert(isContainer(parent));
  if (how === "deleted") {
    if (Array.isArray(parent)) parent.splice(Number(key), 1);
    else Reflect.deleteProperty(parent, key);
  } else {
    Reflect.set(parent, key, how === "null" ? null : replacement);
  }
}

type Attempt =
  | { readonly threw: string; readonly diagnostics?: undefined }
  | { readonly threw?: undefined; readonly diagnostics: unknown };

function attempt(ir: ModuleIR, files: Files): Attempt {
  try {
    return { diagnostics: validateModule(ir, files) };
  } catch (e) {
    return {
      threw: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
    };
  }
}

/** True when `value` is a diagnostic: a code, a message, and a span with a source and two offsets. */
function isDiagnostic(value: unknown): boolean {
  return isRecord(value) && typeof value.code === "string" &&
    typeof value.message === "string" && isRecord(value.span) &&
    typeof value.span.source === "string" &&
    typeof value.span.start === "number" && typeof value.span.end === "number";
}

const L2_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const L2_STEPS = 24;

/**
 * Corrupts a lowered IR at a random path, `L2_STEPS` times for each seed. A
 * corruption that makes `validateModule` throw goes into `threws`. Every other
 * result must be an array of diagnostics.
 */
function sweepCorruptions(
  counts: Map<string, number>,
  threws: string[],
  corruptions: readonly Corruption[],
): void {
  for (const seed of L2_SEEDS) {
    const random = makeRandom(seed);
    const built = build(seed, 8 + below(random, 8));
    const sites = [...built.modules].map(([name, ir]) => ({
      name,
      ir,
      all: pathsOf(ir),
    }));
    for (let step = 0; step < L2_STEPS; step++) {
      const site = pick(random, sites);
      const target = pick(random, TARGETS);
      const pool = pathsFor(site.all, target);
      const path = pick(random, pool.length > 0 ? pool : site.all);
      const how = pick(random, corruptions);
      const donor = pick(random, site.all);
      const replacement = random() < 0.5
        ? pick(random, WRONG_KINDS)
        : valueAt(forge(site.ir), donor);
      const where = `seed ${seed}, step ${step}, ${site.name} ${
        printPath(path)
      }, ${how}`;
      const copy = forge(site.ir);
      corrupt(copy, path, how, replacement);
      const done = attempt(asModule(copy), built.files);
      tally(counts, how);
      if (done.threw !== undefined) {
        threws.push(
          `${where}${
            how === "wrong kind"
              ? `, replaced by ${JSON.stringify(replacement)?.slice(0, 160)}`
              : ""
          }: threw ${done.threw}`,
        );
        continue;
      }
      const found = done.diagnostics;
      assert(Array.isArray(found), `${where}: the result is not an array`);
      for (const item of found) {
        assert(
          isDiagnostic(item),
          `${where}: malformed ${JSON.stringify(item)}`,
        );
      }
      if (found.length === 0) tally(counts, `${how}, valid`);
    }
  }
}

Deno.test("BP2-28.L2: a lowered IR with deletions and null values gives an array of diagnostics and no exception", () => {
  const counts = new Map<string, number>();
  const threws: string[] = [];
  sweepCorruptions(counts, threws, ["deleted", "null"]);
  assertEquals(
    threws.length,
    0,
    `${threws.length} corrupted IR threw, first 4:\n${
      threws.slice(0, 4).join("\n")
    }`,
  );
  assertEquals(sorted(counts), [
    ["deleted", 97],
    ["deleted, valid", 13],
    ["null", 95],
    ["null, valid", 7],
  ]);
});

Deno.test("BP2-28.L2: a lowered IR with wrong-kind nodes gives an array of diagnostics and no exception", () => {
  const counts = new Map<string, number>();
  const threws: string[] = [];
  sweepCorruptions(counts, threws, ["wrong kind"]);
  assertEquals(
    threws.length,
    0,
    `${threws.length} corrupted IR threw, first 4:\n${
      threws.slice(0, 4).join("\n")
    }`,
  );
  assertEquals(sorted(counts), [
    ["wrong kind", 192],
    ["wrong kind, valid", 19],
  ]);
});

const SHAPE = "validation/008 : the IR has an unexpected shape: ";
const L2_NULL_DECLARATION =
  `${SHAPE}Cannot read properties of null (reading 'kind')`;

Deno.test("BP2-28.L2: a null declaration or a service without methods gives one validation/008 diagnostic", () => {
  const counts = new Map<string, number>();
  for (const seed of [1, 2, 3]) {
    const built = build(seed, 8 + seed);
    for (const [name, ir] of built.modules) {
      for (const [index, declaration] of ir.declarations.entries()) {
        const where = `seed ${seed}, ${name} declarations[${index}]`;
        const nulled = forge(ir);
        corrupt(nulled, ["declarations", index], "null", undefined);
        const done = attempt(asModule(nulled), built.files);
        assert(done.threw === undefined, `${where} null: threw ${done.threw}`);
        assertEquals(
          Array.isArray(done.diagnostics)
            ? done.diagnostics.map(lineOf)
            : done.diagnostics,
          [L2_NULL_DECLARATION],
          `${where} null`,
        );
        tally(counts, "null declaration");
        if (declaration.kind === "service") {
          const bare = forge(ir);
          corrupt(
            bare,
            ["declarations", index, "methods"],
            "deleted",
            undefined,
          );
          const found = attempt(asModule(bare), built.files);
          assert(
            found.threw === undefined,
            `${where} bare: threw ${found.threw}`,
          );
          const lines = Array.isArray(found.diagnostics)
            ? found.diagnostics.map(lineOf)
            : [];
          assertEquals(lines.length, 1, `${where} bare: ${lines.join(" | ")}`);
          assert(
            lines[0].startsWith(SHAPE) &&
              lines[0].endsWith("methods is not iterable"),
            `${where} bare: ${lines[0]}`,
          );
          tally(counts, "service without methods");
        }
      }
    }
  }
  assertEquals(sorted(counts), [
    ["null declaration", 69],
    ["service without methods", 6],
  ]);
});

// ------------------------------------------------------------------ L3

/** A declaration index in a diagnostic message moves with its declaration. */
function renamed(item: Diagnostic, from: number, to: number): Diagnostic {
  return {
    ...item,
    message: item.message.replace(
      /declarations\[(\d+)\]/g,
      (_, digits: string) => {
        const index = Number(digits);
        return `declarations[${
          index === from ? to : index === to ? from : index
        }]`;
      },
    ),
  };
}

function swapped(ir: ModuleIR, a: number, b: number): ModuleIR {
  const copy = forge(ir);
  const declarations = valueAt(copy, ["declarations"]);
  assert(Array.isArray(declarations));
  [declarations[a], declarations[b]] = [declarations[b], declarations[a]];
  return asModule(copy);
}

const L3_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const L3_STEPS = 4;

Deno.test("BP2-28.L3: two defects give one sorted list, and swapped declarations give the same list", () => {
  const counts = new Map<string, number>();
  for (const seed of L3_SEEDS) {
    const random = makeRandom(seed);
    const built = build(seed, 10 + below(random, 8));
    const ir = built.modules.get("m00");
    assert(ir !== undefined);
    const byDeclaration = new Map<number, Path[]>();
    for (const path of annotatedPaths(ir)) {
      const index = declarationIndex(path);
      byDeclaration.set(index, [...(byDeclaration.get(index) ?? []), path]);
    }
    const indices = [...byDeclaration.keys()];
    for (let step = 0; step < L3_STEPS; step++) {
      const first = pick(random, indices);
      const second = pick(random, indices.filter((i) => i !== first));
      const defects = [first, second].map((index) => {
        const path = pick(random, byDeclaration.get(index) ?? []);
        const node = valueAt(ir, path);
        assert(isRecord(node));
        return { path, how: pick(random, applicable(node)) };
      });
      const where = `seed ${seed}, step ${step}, ${
        defects.map((d) => `${printPath(d.path)} ${d.how}`).join(" and ")
      }`;
      let forged = ir;
      for (const d of defects) forged = mutated(forged, d.path, d.how);
      const found = validateModule(forged, built.files);
      assertEquals(
        found,
        normalizeDiagnostics(found),
        `${where}: sorted and unique`,
      );
      const alone = defects.flatMap((d) =>
        validateModule(mutated(ir, d.path, d.how), built.files)
      );
      assert(alone.length >= 2, `${where}: each defect gives a diagnostic`);
      assertEquals(
        found,
        normalizeDiagnostics(alone),
        `${where}: the list of both defects is the union of the lists of each`,
      );
      const a = pick(random, [
        first,
        second,
        below(random, ir.declarations.length),
      ]);
      const b = (a + 1 + below(random, ir.declarations.length - 1)) %
        ir.declarations.length;
      assertEquals(
        validateModule(swapped(ir, a, b), built.files),
        [],
        `${where}: swap ${a} and ${b} of the valid IR`,
      );
      const after = validateModule(swapped(forged, a, b), built.files);
      assertEquals(
        normalizeDiagnostics(after.map((item) => renamed(item, a, b))),
        found,
        `${where}: swap ${a} and ${b}`,
      );
      tally(
        counts,
        a === first || a === second || b === first || b === second
          ? "swap moves a defect"
          : "swap moves no defect",
      );
    }
  }
  assertEquals(sorted(counts), [
    ["swap moves a defect", 24],
    ["swap moves no defect", 8],
  ]);
});

// ------------------------------------------------------------------ L4

type SpanSite = {
  readonly path: Path;
  readonly span: { source: string; start: number; end: number };
};

/** Each `span` value of the IR, with its path. */
function spansOf(ir: ModuleIR): SpanSite[] {
  return pathsOf(ir).flatMap((path) => {
    const span = valueAt(ir, path);
    return path[path.length - 1] === "span" && isRecord(span) &&
        typeof span.source === "string" && typeof span.start === "number" &&
        typeof span.end === "number"
      ? [{
        path,
        span: { source: span.source, start: span.start, end: span.end },
      }]
      : [];
  });
}

const L4_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];

Deno.test("BP2-28.L4: each span of a lowered IR lies within its source text, and a span past the text is reported", () => {
  const counts = new Map<string, number>();
  for (const seed of L4_SEEDS) {
    const random = makeRandom(seed);
    const built = build(seed, 8 + below(random, 8));
    for (const [name, ir] of built.modules) {
      const sites = spansOf(ir);
      for (const { path, span } of sites) {
        const where = `seed ${seed}, ${name} ${printPath(path)}`;
        const text = built.files.get(span.source);
        assert(text !== undefined, `${where}: no text for ${span.source}`);
        assert(
          0 <= span.start && span.start <= span.end && span.end <= text.length,
          `${where}: ${span.start}..${span.end} in ${span.source} of ${text.length}`,
        );
        const own = ir.sources.includes(span.source);
        assert(
          own === (path[0] !== "imports"),
          `${where}: source ${span.source}`,
        );
        tally(counts, own ? "own span" : "payload span");
      }
      const own = sites.filter((s) => ir.sources.includes(s.span.source));
      const payload = sites.filter((s) => !ir.sources.includes(s.span.source));
      for (
        const [kind, pool] of [["own", own], ["payload", payload]] as const
      ) {
        if (pool.length === 0) continue;
        const { path, span } = pick(random, pool);
        const text = built.files.get(span.source);
        assert(text !== undefined);
        const end = text.length + 1 + below(random, 5);
        const copy = forge(ir);
        const node = valueAt(copy, path);
        assert(isRecord(node));
        node.end = end;
        const where = `seed ${seed}, ${name} ${printPath(path)} forged ${kind}`;
        assertEquals(
          validateModule(asModule(copy), built.files).map(lineOf),
          [
            `validation/008 ${
              printPath(path)
            }: the span ${span.start}..${end} ends after the end of ${span.source}, which has ${text.length} code units`,
          ],
          where,
        );
        tally(counts, `forged ${kind} span`);
        if (kind === "payload") {
          const without = new Map(built.files);
          without.delete(span.source);
          assertEquals(
            validateModule(asModule(copy), without).map(lineOf),
            [],
            `${where}: without the text of ${span.source}`,
          );
          tally(counts, "forged payload span without its text");
        }
      }
    }
  }
  assertEquals(sorted(counts), [
    ["forged own span", 24],
    ["forged payload span", 24],
    ["forged payload span without its text", 24],
    ["own span", 843],
    ["payload span", 662],
  ]);
});

/** The index after the bracket that closes the one at `open`. An arrow `=>` is no bracket. */
function closingIndex(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    const char = text[at];
    if (char === "=" && text[at + 1] === ">") {
      at++;
    } else if ("<([{".includes(char)) {
      depth++;
    } else if (">)]}".includes(char)) {
      depth--;
      if (depth === 0) return at + 1;
    }
  }
  return -1;
}

/** The type arguments of `Effect.Effect` in the header of `const name`, or undefined when the result type is another type. */
function effectArguments(text: string, name: string): string[] | undefined {
  const start = text.search(new RegExp(`\\bconst ${name} = \\(`));
  assert(start >= 0, `no header of ${name}`);
  const params = closingIndex(text, text.indexOf("(", start));
  const head = ": Effect.Effect<";
  if (!text.startsWith(head, params)) return undefined;
  const open = params + head.length - 1;
  const end = closingIndex(text, open);
  const inner = text.slice(open + 1, end - 1);
  const args: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < inner.length; at++) {
    const char = inner[at];
    if (char === "=" && inner[at + 1] === ">") at++;
    else if ("<([{".includes(char)) depth++;
    else if (">)]}".includes(char)) depth--;
    else if (char === "," && depth === 0) {
      args.push(inner.slice(from, at));
      from = at + 1;
    }
  }
  args.push(inner.slice(from));
  return args.map((arg) => arg.replace(/\s+/g, " ").trim()).filter((arg) =>
    arg !== ""
  );
}

/** The names of a union argument; `never` and a missing argument name nothing. */
function unionNames(arg: string | undefined): string[] {
  return arg === undefined || arg === "never" ? [] : arg.split(" | ");
}

const afterHash = (id: string): string => id.slice(id.indexOf("#") + 1);

/** The requirement names of a sorted capability set: services by identity, then `Scope.Scope`. */
function requirementNames(capabilities: readonly string[]): string[] {
  const services = [
    ...new Set(
      capabilities.filter((id) => id !== "cap:effect/Scope").map((id) =>
        afterHash(id.slice(0, id.lastIndexOf(".")))
      ),
    ),
  ];
  return [
    ...services,
    ...(capabilities.includes("cap:effect/Scope") ? ["Scope.Scope"] : []),
  ];
}

Deno.test("BP2-28.L4: the failure and requirement unions of each emitted function header equal the IR sets", () => {
  const counts = new Map<string, number>();
  const outputs = createTypeScriptOutputs();
  for (const seed of L4_SEEDS) {
    const random = makeRandom(seed);
    const built = build(seed, 24 + below(random, 24));
    for (const [name, ir] of built.modules) {
      const emitted = outputs.emitted(built.revision, name);
      assert(
        emitted !== undefined && emitted.ok,
        `seed ${seed}: ${name} emits`,
      );
      for (const declaration of ir.declarations) {
        if (declaration.kind !== "function") continue;
        const where = `seed ${seed}, ${name}.${declaration.name}`;
        const args = effectArguments(emitted.value.text, declaration.name);
        if (declaration.type.execution === "pure") {
          assertEquals(args, undefined, `${where}: a pure header`);
          tally(counts, "pure header");
          continue;
        }
        if (args === undefined) {
          assert(
            !ir.exports.includes(declaration.id),
            `${where}: an exported effect function has a header`,
          );
          tally(counts, "private effect function without a header");
          continue;
        }
        const { failures, requirements } = declaration.type.effects;
        assertEquals(
          unionNames(args[1]),
          failures.map(afterHash),
          `${where}: failures`,
        );
        assertEquals(
          unionNames(args[2]),
          requirementNames(requirements),
          `${where}: requirements`,
        );
        tally(
          counts,
          `${failures.length > 0 ? "failures" : "no failures"}, ${
            requirements.length > 0 ? "requirements" : "no requirements"
          }`,
        );
      }
    }
  }
  assertEquals(sorted(counts), [
    ["failures, no requirements", 25],
    ["failures, requirements", 43],
    ["no failures, requirements", 20],
    ["private effect function without a header", 5],
    ["pure header", 158],
  ]);
});

// ------------------------------------------------------------------ L5

type ProducerEdit = {
  readonly name: string;
  readonly find: string;
  readonly replace: string;
  /** The first difference that `validation/009` prints, or undefined when the exports do not change. */
  readonly difference: string | undefined;
};

/** Changes of one exported declaration of `base.eff`, the producer of every other module. */
const PRODUCER_EDITS: readonly ProducerEdit[] = [
  {
    name: "a literal of Status",
    find: `"open" | "done"`,
    replace: `"open" | "dont"`,
    difference:
      `type:base#Status.definition.base.members[1].value: the import has "done", the producer has "dont"`,
  },
  {
    name: "a member added to Status",
    find: `"open" | "done"`,
    replace: `"open" | "done" | "void"`,
    difference:
      "type:base#Status.definition.base.members: the import has 2 items, the producer has 3 items",
  },
  {
    name: "the type of qty",
    find: "qty: int,",
    replace: "qty: number,",
    difference:
      `type:base#Item.definition.base.fields[2].type.name: the import has "int", the producer has "number"`,
  },
  {
    name: "an optional field made required",
    find: "tag?: string,",
    replace: "tag: string,",
    difference:
      "type:base#Item.definition.base.fields[4].optional: the import has true, the producer has false",
  },
  {
    name: "a field added to NotFound",
    find: "error NotFound = { id: Id }",
    replace: "error NotFound = { id: Id, code: int }",
    difference:
      "error:base#NotFound.fields: the import has 1 items, the producer has 2 items",
  },
  {
    name: "a result type of Store",
    find: "readonly list(): Item[]",
    replace: "readonly list(): Id[]",
    difference:
      `service:base#Store.methods[2].type.result.element.id: the import has "type:base#Item", the producer has "type:base#Id"`,
  },
  {
    name: "the replayability of Gate",
    find: "idempotent charge(amount: Int)",
    replace: "readonly charge(amount: Int)",
    difference:
      `service:base#Gate.methods[0].replayability: the import has "idempotent", the producer has "readonly"`,
  },
  {
    name: "a comment after the last declaration",
    find: "export type Text = string",
    replace: "export type Text = string\n// a note",
    difference: undefined,
  },
];

const CONSUMERS: readonly string[] = ["host/providers", "m00", "app"];

const L5_SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
const L5_EDITS = 2;

Deno.test("BP2-28.L5: a project validates clean, and a producer that changes an export fails its stale consumers", () => {
  const counts = new Map<string, number>();
  for (const seed of L5_SEEDS) {
    const random = makeRandom(seed);
    const declarations = 8 + below(random, 8);
    const old = build(seed, declarations);
    assertEquals(
      [...validateRevision(old.revision, old.lowered)].flatMap(([, found]) =>
        found.map(lineOf)
      ),
      [],
      `seed ${seed}: the project validates clean`,
    );
    tally(counts, "clean project");
    for (let step = 0; step < L5_EDITS; step++) {
      const edit = pick(random, PRODUCER_EDITS);
      const where = `seed ${seed}, step ${step}, ${edit.name}`;
      const text = old.files.get("base.eff");
      assert(text !== undefined && text.includes(edit.find), `${where}: find`);
      const files = new Map(old.files);
      files.set("base.eff", text.replace(edit.find, edit.replace));
      const current = Program("").update({ set: files });
      assert(current.ok, `${where}: configuration`);
      const producer = current.value.lowered("base");
      assert(producer !== undefined && producer.ok, `${where}: base lowers`);
      // The consumers keep the IR of the old build. Only base changes.
      const lowered = new Map(old.lowered);
      lowered.set("base", producer);
      const found = validateRevision(current.value, lowered);
      assertEquals(found.get("base")?.map(lineOf), [], `${where}: producer`);
      for (const consumer of CONSUMERS) {
        const stale = (found.get(consumer) ?? []).filter((item) =>
          item.code === "validation/009"
        ).map(lineOf);
        assertEquals(
          stale,
          edit.difference === undefined ? [] : [
            `validation/009 imports[0]: the import of base in ${consumer} differs from the producer base at ${edit.difference}`,
          ],
          `${where}: ${consumer}`,
        );
      }
      assertEquals(
        [...found].filter(([, items]) => items.length > 0).length > 0,
        edit.difference !== undefined,
        `${where}: a diagnostic only for a changed export`,
      );
      tally(
        counts,
        edit.difference === undefined ? "equal export" : "stale consumers",
      );
    }
  }
  assertEquals(sorted(counts), [
    ["clean project", 8],
    ["equal export", 1],
    ["stale consumers", 15],
  ]);
});
