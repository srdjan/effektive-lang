// Laws of data shapes over generated programs: sealed literals, record unions,
// alias chains to error and option types, literal patterns, and the
// exhaustiveness of `match`. Each law builds whole programs with `Program`.
// The checker answers from the revision diagnostics, and the validator answers
// from `validateRevision`. The laws test the rows `Sealed type authority`,
// `Match by name`, and `Binding arm` of `docs/language-rules.md`. A law of
// tested seeds is not a proof.

import { assertEquals } from "@std/assert";
import type { ModuleIR, Type } from "../src/core/ir.ts";
import {
  type LowerError,
  PRELUDE_NAMES,
  Program,
  type Result,
  type Revision,
} from "../src/core/frontend.ts";
import { makeRandom } from "../scripts/lib.ts";
import { validateRevision } from "./validate_helpers.ts";
import { DURATION, INSTANT, report } from "./support/type_gen.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

type Random = () => number;

function pick<T>(random: Random, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

function revisionOf(files: Readonly<Record<string, string>>): Revision {
  const updated = Program("").update({
    set: new Map(Object.entries({ "effektive.json": "{}", ...files })),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  return updated.value;
}

function codesOf(revision: Revision): readonly string[] {
  return revision.diagnostics.map((item) => item.code);
}

function loweredOf(
  revision: Revision,
): Map<string, Result<ModuleIR, LowerError>> {
  const lowered = new Map<string, Result<ModuleIR, LowerError>>();
  for (const name of revision.moduleNames()) {
    const result = revision.lowered(name);
    if (result !== undefined) lowered.set(name, result);
  }
  return lowered;
}

/** The validator codes of `module`, where the lowered modules are `lowered`. */
function validatorCodes(
  revision: Revision,
  lowered: ReadonlyMap<string, Result<ModuleIR, LowerError>>,
  module: string,
): readonly string[] {
  const found = validateRevision(revision, lowered).get(module);
  return found === undefined ? ["missing"] : found.map((item) => item.code);
}

/** The validator messages of `module`, where the lowered modules are `lowered`. */
function validatorMessages(
  revision: Revision,
  lowered: ReadonlyMap<string, Result<ModuleIR, LowerError>>,
  module: string,
): readonly string[] {
  const found = validateRevision(revision, lowered).get(module);
  return found === undefined ? ["missing"] : found.map((item) => item.message);
}

// -------------------------------------------------------- sealed literals

const SEALED_LIB = `export type Int = int
export type Text = string
export sealed type Rec = { a: Int, b: Text }
export sealed type Tup = [Int, Text]
export sealed type Bag = Int[]
export sealed type Sec = { k: "s", v: Int }
export type Open = Int[]
`;

interface Literal {
  readonly name: string;
  readonly type: string;
  readonly value: string;
  /** Whether a module that does not declare the sealed type may write the value. */
  readonly foreignAllowed: boolean;
}

const LITERALS: readonly Literal[] = [
  {
    name: "record",
    type: "Rec",
    value: "{ a: a, b: b }",
    foreignAllowed: false,
  },
  { name: "tuple", type: "Tup", value: "[a, b]", foreignAllowed: false },
  { name: "array", type: "Bag", value: "[a]", foreignAllowed: false },
  {
    name: "foreign union member",
    type: "U",
    value: '{ k: "s", v: a }',
    foreignAllowed: false,
  },
  {
    name: "local union member",
    type: "U",
    value: '{ k: "l", v: a }',
    foreignAllowed: true,
  },
];

const CONTEXTS: readonly (readonly [
  string,
  (type: string) => string,
  (value: string) => string,
])[] = [
  ["direct", (type) => type, (value) => `(${value})`],
  ["array", (type) => `${type}[]`, (value) => `[(${value})]`],
  ["field", (type) => `{ f: ${type} }`, (value) => `({ f: (${value}) })`],
  ["option", (type) => `Option<${type}>`, (value) => `Some((${value}))`],
];

function sealedFunction(
  literal: Literal,
  context: (typeof CONTEXTS)[number],
): string {
  return `export const make = (a: Int, b: Text): ${
    context[1](literal.type)
  } => ${context[2](literal.value)}\n`;
}

const SEALED_STEPS_PER_SEED = 24;

// BP-N08, BP-B31. A literal at a sealed type constructs it, so only the module
// that declares the type may write it. A union member that the module declares
// itself is not sealed.
Deno.test("a literal at a foreign sealed type reports sealed/001 and a local member does not", () => {
  const failures: string[] = [];
  const counts = { foreign: 0, unionMember: 0, local: 0, programs: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < SEALED_STEPS_PER_SEED; step++) {
      const literal = pick(random, LITERALS);
      const context = pick(random, CONTEXTS);
      const members = random() < 0.5
        ? 'Sec | { k: "l", v: Int }'
        : '{ k: "l", v: Int } | Sec';
      const union = `type U = ${members}\n`;
      const lib = `${SEALED_LIB}${union}${sealedFunction(literal, context)}`;
      const main =
        `import { Int, Text, Rec, Tup, Bag, Sec } from "./lib.eff"\n${union}${
          sealedFunction(literal, context)
        }`;
      const found = codesOf(revisionOf({ "lib.eff": lib, "main.eff": main }));
      const expected = literal.foreignAllowed ? [] : ["sealed/001"];
      if (literal.foreignAllowed) counts.local++;
      else if (literal.type === "U") counts.unionMember++;
      else counts.foreign++;
      if (found.join() !== expected.join()) {
        failures.push(
          `seed ${seed} step ${step} ${literal.name} in ${
            context[0]
          }: expected ${expected.join()}, found ${found.join()}`,
        );
      }
      counts.programs++;
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    foreign: 109,
    unionMember: 38,
    local: 45,
    programs: 192,
  });
});

const COLLECTIONS: readonly (readonly [string, string, string])[] = [
  ["map", "map(xs, (x) => x)", "=>"],
  ["filter", "filter(xs, (x) => true)", "=>"],
  ["fold", "fold(xs, 0, (acc, x) => acc)", "=>"],
  ["map", "map(xs, (x) => x, { concurrency: 1 })", "~>"],
  ["sort", "sort(xs)", "=>"],
];

// BP-B32. A collection builtin unpacks an array, so it must not unpack a
// foreign sealed array.
Deno.test("a collection builtin rejects a foreign sealed array and takes a plain array", () => {
  const failures: string[] = [];
  const counts = { sealed: 0, plain: 0 };
  const lib = `export type Int = int
export sealed type SecretList = Int[]
export type Open = Int[]
`;
  for (const [name, expression, arrow] of COLLECTIONS) {
    if (!PRELUDE_NAMES.has(name)) {
      failures.push(`${name} is not a prelude name`);
    }
    for (const type of ["SecretList", "Open"]) {
      const main = `import { Int, SecretList, Open } from "./lib.eff"
const f = (xs: ${type}) ${arrow} ${expression}\n`;
      const found = codesOf(revisionOf({ "lib.eff": lib, "main.eff": main }));
      if (type === "SecretList") counts.sealed++;
      else counts.plain++;
      if ((found.length > 0) !== (type === "SecretList")) {
        failures.push(`${expression} at ${type}: codes ${found.join()}`);
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { sealed: 5, plain: 5 });
});

// ------------------------------------------------------------ record unions

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((
      rest,
    ) => [item, ...rest])
  );
}

const UNION_STEPS_PER_SEED = 12;

// BP-O06. The members of a record union have no order. A literal whose fields
// are names of brand types selects the member by those types, whatever the order.
Deno.test("a record literal gets one answer for each order of the union members", () => {
  const failures: string[] = [];
  const counts = { accepted: 0, rejected: 0, programs: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < UNION_STEPS_PER_SEED; step++) {
      const size = 2 + Math.floor(random() * 2);
      const indexes = Array.from({ length: size }, (_, index) => index);
      const arrayType = Math.floor(random() * size);
      const valueType = random() < 0.5
        ? arrayType
        : (arrayType + 1 + Math.floor(random() * (size - 1))) % size;
      const accepted = arrayType === valueType;
      const brands = indexes.map((index) => `type T${index} = string\n`).join(
        "",
      );
      const answers = permutations(indexes).map((order) => {
        const members = order.map((index) => `{ k: T${index}[], v: T${index} }`)
          .join(" | ");
        counts.programs++;
        return codesOf(revisionOf({
          "main.eff": `${brands}type U = ${members}
export const f = (xs: T${arrayType}[], a: T${valueType}): U => ({ k: xs, v: a })\n`,
        }));
      });
      if (accepted) counts.accepted++;
      else counts.rejected++;
      const first = answers[0].join();
      if (
        answers.some((answer) => answer.join() !== first) ||
        (first === "") !== accepted
      ) {
        failures.push(
          `seed ${seed} step ${step} size ${size} array T${arrayType} value T${valueType}: ${
            answers.map((answer) => answer.join() || "ok").join(" / ")
          }`,
        );
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { accepted: 61, rejected: 35, programs: 388 });
});

// ------------------------------------------------------------- alias chains

const CHAIN_STEPS_PER_SEED = 12;

function chainOf(length: number, base: string): string {
  return Array.from(
    { length },
    (_, index) => `type C${index + 1} = ${index === 0 ? base : `C${index}`}\n`,
  ).join("");
}

type ChainKind = "error" | "option" | "record";

const CHAIN_KINDS: readonly ChainKind[] = ["error", "option", "record"];

/** The IR of the program `source`, with the update in `f` taking the base of `use`. */
function forgedUpdateOn(revision: Revision): ModuleIR {
  const lowered = revision.lowered("main");
  if (lowered === undefined || !lowered.ok) throw new Error("no module IR");
  const forged: ModuleIR = structuredClone(lowered.value);
  const update = forged.declarations.find((item) =>
    item.kind === "function" && item.name === "f"
  );
  const use = forged.declarations.find((item) =>
    item.kind === "function" && item.name === "use"
  );
  if (
    update?.kind !== "function" || update.body.kind !== "update" ||
    use?.kind !== "function" || use.body.kind !== "reference"
  ) throw new Error("the program has no update and no reference");
  const base = structuredClone(use.body);
  Object.assign(use, {
    body: { ...structuredClone(update.body), record: base, type: base.type },
  });
  return forged;
}

/**
 * The IR of `g`, a `some` value, with the type of the value set to the alias
 * `id`. When `wrong` is true, the value is the string "oops".
 */
function someOfAlias(revision: Revision, id: string, wrong: boolean): ModuleIR {
  const lowered = revision.lowered("main");
  if (lowered === undefined || !lowered.ok) throw new Error("no module IR");
  const forged: ModuleIR = structuredClone(lowered.value);
  const found = forged.declarations.find((item) =>
    item.kind === "function" && item.name === "g"
  );
  if (found?.kind !== "function" || found.body.kind !== "some") {
    throw new Error("the program has no some value");
  }
  Object.assign(found.body, { type: { kind: "named", id } });
  if (wrong) {
    Object.assign(found.body, {
      value: {
        ...found.body.value,
        kind: "literal",
        value: "oops",
        type: { kind: "primitive", name: "string" },
      },
    });
  }
  return forged;
}

// BP-A14, BP-A62. An alias to an error type is not a record, and an alias to an
// option type takes a `some` value, in the checker and in the validator.
Deno.test("an alias chain to an error rejects a record update and an alias chain to an option takes some", () => {
  const failures: string[] = [];
  const counts = { error: 0, option: 0, record: 0, rejected: 0, accepted: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < CHAIN_STEPS_PER_SEED; step++) {
      const kind = pick(random, CHAIN_KINDS);
      const length = 1 + Math.floor(random() * 5);
      counts[kind]++;
      const head = "type Int = int\ntype Text = string\n";
      const here = `seed ${seed} step ${step} ${kind} length ${length}`;
      if (kind === "option") {
        const base = `${head}${chainOf(length, "Option<Int>")}`;
        const good = revisionOf({
          "main.eff":
            `${base}export const g = (x: Int): C${length} => Some(x)\n`,
        });
        const bad = revisionOf({
          "main.eff":
            `${base}export const g = (x: Text): C${length} => Some(x)\n`,
        });
        const validator = validatorCodes(
          good,
          new Map([[
            "main",
            {
              ok: true,
              value: someOfAlias(good, `type:main#C${length}`, false),
            } as const,
          ]]),
          "main",
        );
        const wrong = validatorMessages(
          good,
          new Map([[
            "main",
            {
              ok: true,
              value: someOfAlias(good, `type:main#C${length}`, true),
            } as const,
          ]]),
          "main",
        ).filter((message) => message.includes("the Some value"));
        if (
          wrong.length !== 1 ||
          !wrong[0].endsWith(
            ": the Some value has type string, which does not fit type:main#Int",
          )
        ) {
          failures.push(`${here}: forged wrong Some value, ${wrong.join()}`);
        }
        if (codesOf(good).length > 0 || validator.length > 0) {
          failures.push(
            `${here}: some rejected, checker ${
              codesOf(good).join()
            }, validator ${validator.join()}`,
          );
        }
        if (codesOf(bad).length === 0) {
          failures.push(`${here}: some of a wrong value accepted`);
        }
        counts.accepted++;
        counts.rejected++;
        continue;
      }
      const base = kind === "error"
        ? `${head}error Boom = { code: Int }\n${chainOf(length, "Boom")}`
        : `${head}${chainOf(length, "{ code: Int }")}`;
      const update =
        `export const f = (b: { code: Int }): { code: Int } => ({ ...b, code: 2 })
export const use = (e: C${length}): C${length} => e\n`;
      const bad = revisionOf({
        "main.eff":
          `${base}export const g = (e: C${length}): C${length} => ({ ...e, code: 2 })\n`,
      });
      const checker = codesOf(bad).join();
      const expected = kind === "error" ? "type-mismatch/005" : "";
      if (checker !== expected) {
        failures.push(`${here}: checker ${checker}, expected ${expected}`);
      }
      if (kind === "record") {
        counts.accepted++;
        continue;
      }
      counts.rejected++;
      const valid = revisionOf({ "main.eff": base + update });
      const forged = new Map([[
        "main",
        { ok: true, value: forgedUpdateOn(valid) } as const,
      ]]);
      const found = validatorCodes(valid, forged, "main");
      if (found.join() !== "validation/002") {
        failures.push(`${here}: validator ${found.join()}`);
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    error: 33,
    option: 36,
    record: 27,
    rejected: 69,
    accepted: 63,
  });
});

// ---------------------------------------------------------- literal patterns

interface Pattern {
  readonly text: string;
  readonly kind: "int" | "string" | "duration";
  readonly value: number | string;
}

const PATTERNS: readonly Pattern[] = [
  { text: "1", kind: "int", value: 1 },
  { text: "7", kind: "int", value: 7 },
  { text: "5000", kind: "int", value: 5000 },
  { text: '"a"', kind: "string", value: "a" },
  { text: '"z"', kind: "string", value: "z" },
  { text: "5s", kind: "duration", value: 5000 },
  { text: "1m", kind: "duration", value: 60000 },
];

type Base = "Int" | "Text" | "Duration" | "Instant" | "Mode";

const BASES: readonly Base[] = ["Int", "Text", "Duration", "Instant", "Mode"];

/** The literal values of `Mode`. */
const MODE_VALUES: readonly (number | string)[] = ["a", "b", 1, 2];

function fits(base: Base, pattern: Pattern): boolean {
  switch (base) {
    case "Int":
      return pattern.kind === "int";
    case "Text":
      return pattern.kind === "string";
    case "Duration":
      return pattern.kind === "duration";
    case "Instant":
      return false;
    case "Mode":
      return pattern.kind !== "duration" && MODE_VALUES.includes(pattern.value);
  }
}

const PATTERN_HEAD = `type Int = int
type Text = string
type Mode = "a" | "b" | 1 | 2
`;

const PATTERN_STEPS_PER_SEED = 32;
const CHAIN_DEPTHS = [0, 1, 2, 3, 5, 8, 13, 40, 100] as const;

// BP-N50, BP-O56. A literal pattern fits a subject exactly when the literal has
// the type of the subject. The checker rejects a pattern that does not fit, and
// the validator accepts the lowered form of each pattern that fits.
Deno.test("a literal pattern fits a subject exactly when the literal belongs to its type", () => {
  const failures: string[] = [];
  const counts = { fit: 0, rejected: 0, validated: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < PATTERN_STEPS_PER_SEED; step++) {
      const base = pick(random, BASES);
      const pattern = pick(random, PATTERNS);
      const depth = pick(random, CHAIN_DEPTHS);
      const subject = depth === 0 ? base : `C${depth}`;
      const revision = revisionOf({
        "main.eff": `${PATTERN_HEAD}${chainOf(depth, base)}
export const f = (x: ${subject}): Int => match x { ${pattern.text} => 1, _ => 2 }\n`,
      });
      const expected = fits(base, pattern) ? "" : "pattern/003";
      const found = codesOf(revision).join();
      if (expected === "") counts.fit++;
      else counts.rejected++;
      if (found !== expected) {
        failures.push(
          `seed ${seed} step ${step} ${base} depth ${depth} pattern ${pattern.text}: expected ${
            expected || "none"
          }, checker ${found || "none"}`,
        );
        continue;
      }
      if (expected === "") {
        counts.validated++;
        const validator = validatorCodes(revision, loweredOf(revision), "main");
        if (validator.length > 0) {
          failures.push(
            `seed ${seed} step ${step} ${base} depth ${depth} pattern ${pattern.text}: validator ${validator.join()}`,
          );
        }
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { fit: 64, rejected: 192, validated: 64 });
});

const FORGE_SOURCE = `type Int = int
type Text = string
type A = Int
type B = Text
type Mode = "a" | "b" | 1 | 2
export const f = (x: A): Int => match x { 1 => 1, _ => 2 }
`;

const BASE_TYPES: Readonly<Record<Base, Type>> = {
  Int: { kind: "primitive", name: "int" },
  Text: { kind: "primitive", name: "string" },
  Duration: DURATION,
  Instant: INSTANT,
  Mode: { kind: "named", id: "type:main#Mode" },
};

/**
 * The largest chain of aliases that the validator reads to its end for an
 * `int` subject. A closed unit such as `Duration` uses one level more, so the
 * table of depths keeps away from the limit.
 */
const VALIDATOR_CHAIN_LIMIT = 1534;
const FORGED_DEPTHS = [3, 100, 600, 1] as const;

/** The forged chains are long and the validator is slow on them, so fewer seeds run. */
const FORGED_SEEDS = [1, 2, 3] as const;

/** Cases at the first length past the bound, where a wrong literal must still fail. */
const PAST_BOUND_CASES: readonly (readonly [Base, Pattern])[] = [
  ["Int", PATTERNS[3]],
  ["Text", PATTERNS[0]],
  ["Int", PATTERNS[5]],
];

const FORGED_STEPS_PER_SEED = 4;

/** The IR of `FORGE_SOURCE` with a chain of `length` aliases under `A`, and the pattern `pattern`. */
function forgedPattern(
  revision: Revision,
  length: number,
  base: Type,
  pattern: Pattern,
): ModuleIR {
  const lowered = revision.lowered("main");
  if (lowered === undefined || !lowered.ok) throw new Error("no module IR");
  const ir: ModuleIR = structuredClone(lowered.value);
  const head = ir.declarations.find((item) =>
    item.kind === "type" && item.name === "A"
  );
  const template = ir.declarations.find((item) =>
    item.kind === "type" && item.name === "B"
  );
  const match = ir.declarations.find((item) => item.kind === "function");
  if (
    head?.kind !== "type" || template?.kind !== "type" ||
    match?.kind !== "function" || match.body.kind !== "match"
  ) throw new Error("the program has no match");
  const links = Array.from({ length }, (_, index) => ({
    ...structuredClone(template),
    id: `type:main#N${index}`,
    name: `N${index}`,
    definition: index === length - 1 && base.kind === "primitive"
      ? { kind: "nominal" as const, base }
      : {
        kind: "alias" as const,
        type: index === length - 1
          ? base
          : { kind: "named" as const, id: `type:main#N${index + 1}` },
      },
  }));
  Object.assign(head, {
    definition: {
      kind: "alias",
      type: { kind: "named", id: "type:main#N0" },
    },
  });
  Object.assign(ir, { declarations: [...ir.declarations, ...links] });
  const span = match.body.arms[0].pattern.span;
  Object.assign(match.body.arms[0], {
    pattern: pattern.kind === "duration"
      ? { kind: "duration", millis: pattern.value, span }
      : { kind: "literal", value: pattern.value, span },
  });
  return ir;
}

// BP-R18. The validator reads a chain of aliases to its end, and a chain past
// its depth bound fails, also for a literal that fits.
Deno.test("the validator takes a literal pattern exactly when it fits and the chain is inside the bound", () => {
  const failures: string[] = [];
  const counts = { inside: 0, past: 0, accepted: 0, rejected: 0 };
  const revision = revisionOf({ "main.eff": FORGE_SOURCE });
  const forgedCase = (
    where: string,
    base: Base,
    pattern: Pattern,
    length: number,
  ) => {
    const forged = forgedPattern(revision, length, BASE_TYPES[base], pattern);
    const found = validatorCodes(
      revision,
      new Map([["main", { ok: true, value: forged } as const]]),
      "main",
    );
    const expected = fits(base, pattern) && length <= VALIDATOR_CHAIN_LIMIT;
    if (length <= VALIDATOR_CHAIN_LIMIT) counts.inside++;
    else counts.past++;
    if (expected) counts.accepted++;
    else counts.rejected++;
    if ((found.length === 0) !== expected) {
      failures.push(
        `${where} ${base} length ${length} pattern ${pattern.text}: expected ${expected}, validator ${
          found.join() || "none"
        }`,
      );
    }
  };
  for (const seed of FORGED_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < FORGED_STEPS_PER_SEED; step++) {
      const base = pick(random, BASES);
      const pattern = pick(random, PATTERNS);
      const length = FORGED_DEPTHS[step % FORGED_DEPTHS.length];
      forgedCase(`seed ${seed} step ${step}`, base, pattern, length);
    }
  }
  for (const [base, pattern] of PAST_BOUND_CASES) {
    forgedCase("past the bound", base, pattern, VALIDATOR_CHAIN_LIMIT + 1);
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { inside: 12, past: 3, accepted: 2, rejected: 13 });
});

const TAG_SOURCE = `type Int = int
type K = "x"
type B = Int
type T = { k: K, v: Int } | { k: "y" }
export const f = (t: T): Int => match t { { k: "x" } => 1, { k: "y" } => 2 }
`;

/** The IR of `TAG_SOURCE`, where the tag field `k` of `T` reaches `K` through `length` aliases. */
function forgedTagChain(revision: Revision, length: number): ModuleIR {
  const lowered = revision.lowered("main");
  if (lowered === undefined || !lowered.ok) throw new Error("no module IR");
  const ir: ModuleIR = structuredClone(lowered.value);
  const tagged = ir.declarations.find((item) =>
    item.kind === "type" && item.name === "T"
  );
  const template = ir.declarations.find((item) =>
    item.kind === "type" && item.name === "B"
  );
  if (
    tagged?.kind !== "type" || template?.kind !== "type" ||
    tagged.definition.kind !== "alias" ||
    tagged.definition.type.kind !== "union" ||
    tagged.definition.type.members[0].kind !== "record"
  ) throw new Error("the program has no tagged union");
  Object.assign(tagged.definition.type.members[0].fields[0], {
    type: { kind: "named", id: "type:main#N0" },
  });
  const links = Array.from({ length }, (_, index) => ({
    ...structuredClone(template),
    id: `type:main#N${index}`,
    name: `N${index}`,
    definition: {
      kind: "alias" as const,
      type: {
        kind: "named" as const,
        id: index === length - 1 ? "type:main#K" : `type:main#N${index + 1}`,
      },
    },
  }));
  Object.assign(ir, { declarations: [...ir.declarations, ...links] });
  return ir;
}

/** The validator messages about the arms of `f` when the tag field has a chain of `length` aliases. */
function tagArmMessages(revision: Revision, length: number): readonly string[] {
  const forged = forgedTagChain(revision, length);
  return validatorMessages(
    revision,
    new Map([["main", { ok: true, value: forged } as const]]),
    "main",
  ).filter((message) => message.startsWith("declarations[4].body.arms"));
}

// BP-R18. A tag pattern reads the type of the tag field to the end of its alias
// chain. A chain past the depth bound fails, also for a tag that fits.
Deno.test("a tag pattern fails when the tag field reaches its type through a chain past the bound", () => {
  const revision = revisionOf({ "main.eff": TAG_SOURCE });
  assertEquals(tagArmMessages(revision, 1), []);
  assertEquals(tagArmMessages(revision, 1533), []);
  assertEquals(tagArmMessages(revision, 1535), [
    'declarations[4].body.arms[0].pattern: the tag k: "x" does not belong to the subject of type type:main#T',
  ]);
});

// ------------------------------------------------------------- exhaustiveness

interface Arm {
  readonly text: string;
  /** The values of the subject that the arm matches. */
  readonly covers: readonly string[];
}

interface Subject {
  readonly name: string;
  readonly values: readonly string[];
  readonly arms: readonly Arm[];
}

const WILDCARD = (values: readonly string[]): Arm => ({
  text: "_",
  covers: values,
});

const SUBJECTS: readonly Subject[] = [
  {
    name: "Mode",
    values: ['"a"', '"b"', "1"],
    arms: [
      { text: '"a"', covers: ['"a"'] },
      { text: '"b"', covers: ['"b"'] },
      { text: "1", covers: ["1"] },
      WILDCARD(['"a"', '"b"', "1"]),
    ],
  },
  {
    name: "Flag",
    values: ["true", "false"],
    arms: [
      { text: "true", covers: ["true"] },
      { text: "false", covers: ["false"] },
      WILDCARD(["true", "false"]),
    ],
  },
  {
    name: "Option<Int>",
    values: ["none", "some"],
    arms: [
      { text: "None", covers: ["none"] },
      { text: "Some(x)", covers: ["some"] },
      WILDCARD(["none", "some"]),
    ],
  },
  {
    name: "Nullable",
    values: ['"a"', '"b"', "null"],
    arms: [
      { text: '"a"', covers: ['"a"'] },
      { text: '"b"', covers: ['"b"'] },
      { text: "null", covers: ["null"] },
      WILDCARD(['"a"', '"b"', "null"]),
    ],
  },
  {
    name: "Tag",
    values: ["x", "y"],
    arms: [
      { text: '{ k: "x" }', covers: ["x"] },
      { text: '{ k: "y" }', covers: ["y"] },
      WILDCARD(["x", "y"]),
    ],
  },
];

const EXHAUSTIVE_HEAD = `type Int = int
type Mode = "a" | "b" | 1
type Flag = boolean
type Nullable = "a" | "b" | null
type Tag = { k: "x", v: Int } | { k: "y" }
`;

const MATCH_STEPS_PER_SEED = 60;

// IV-F34. The first arm that matches a value takes it. A value that no arm
// matches gives pattern/001, and an arm that no value reaches gives pattern/002.
Deno.test("match reports an uncovered value and a hidden arm exactly as the enumeration of values does", () => {
  const failures: string[] = [];
  const counts = { complete: 0, uncovered: 0, hidden: 0, both: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < MATCH_STEPS_PER_SEED; step++) {
      const subject = pick(random, SUBJECTS);
      const arms = Array.from(
        { length: 1 + Math.floor(random() * 4) },
        () => pick(random, subject.arms),
      );
      const reached = new Set<string>();
      const expected: string[] = [];
      for (const arm of arms) {
        if (arm.covers.every((value) => reached.has(value))) {
          expected.push("pattern/002");
        }
        for (const value of arm.covers) reached.add(value);
      }
      const uncovered = subject.values.some((value) => !reached.has(value));
      if (uncovered) expected.push("pattern/001");
      if (
        subject.name === "Flag" && arms.length === 2 && expected.length === 0 &&
        arms.every((arm) => arm.text !== "_")
      ) expected.push("pattern/005");
      expected.sort();
      const body = arms.map((arm) => `${arm.text} => 1`).join(", ");
      const found = [
        ...codesOf(revisionOf({
          "main.eff":
            `${EXHAUSTIVE_HEAD}export const f = (d: ${subject.name}): Int => match d { ${body} }\n`,
        })),
      ].sort();
      const hidden = expected.includes("pattern/002");
      if (uncovered && hidden) counts.both++;
      else if (uncovered) counts.uncovered++;
      else if (hidden) counts.hidden++;
      else counts.complete++;
      if (found.join() !== expected.join()) {
        failures.push(
          `seed ${seed} step ${step} ${subject.name} { ${body} }: expected ${
            expected.join() || "none"
          }, found ${found.join() || "none"}`,
        );
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    complete: 75,
    uncovered: 111,
    hidden: 227,
    both: 67,
  });
});
