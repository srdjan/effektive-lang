// Laws of typed programs over generated operators, branches, and annotations.
// Each law builds one project of one-module programs with `Program`, and reads
// the checker diagnostics of each module. The validator is the second oracle:
// it must accept each module that the checker accepts, and it must reject a
// forged module whose operands the checker rejects.
//
// The laws test the rows `Identity operators`, `Identity arithmetic`,
// `Duration arithmetic`, `Instant arithmetic`, `Branch joins`, and `Retry
// schedules` of `docs/language-rules.md`, and the function rule of
// `TypeTable.isAssignable` (`src/core/types.ts`): a borrow flag of the target
// needs the same flag on the source. The laws are tested on the listed seeds.
// They are not proved.

import { assertEquals } from "@std/assert";
import {
  type Diagnostic,
  type LowerError,
  type ModuleIR,
  Program,
  type Result,
  type Revision,
} from "../src/core/frontend.ts";
import { makeRandom } from "../scripts/lib.ts";
import { validateRevision } from "./validate_helpers.ts";
import { insertTrivia, tokenize } from "./support/eff_program.ts";
import {
  changeFirstLeaf,
  dataShape,
  generateWorld,
  type Generator,
  report,
  SHAPE_INT,
  SHAPE_TEXT,
  typeSource,
} from "./support/type_gen.ts";
import type { Type } from "../src/core/ir.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

type Random = () => number;
type Lowered = ReadonlyMap<string, Result<ModuleIR, LowerError>>;

function pickOf<T>(random: Random, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

/** One project: the diagnostics and the lowered IR of each module. */
interface Built {
  readonly revision: Revision;
  readonly lowered: Lowered;
  /** The checker diagnostic codes of the module `name`, in the order of the checker. */
  readonly codes: (name: string) => readonly string[];
}

function build(files: Readonly<Record<string, string>>): Built {
  const updated = Program("").update({
    set: new Map(
      Object.entries({ "effektive.json": "{}", ...files }).map((
        [name, text],
      ) => [name.includes(".") ? name : `${name}.eff`, text]),
    ),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  const revision = updated.value;
  const lowered = new Map<string, Result<ModuleIR, LowerError>>();
  for (const name of revision.moduleNames()) {
    const result = revision.lowered(name);
    if (result !== undefined) lowered.set(name, result);
  }
  const byModule = new Map<string, string[]>();
  for (const item of revision.diagnostics) {
    const list = byModule.get(item.span.source) ?? [];
    list.push(item.code);
    byModule.set(item.span.source, list);
  }
  return {
    revision,
    lowered,
    codes: (name) => byModule.get(`${name}.eff`) ?? [],
  };
}

/** The validator diagnostics of each module, over the IR of `built` and the forged IR. */
function validate(
  built: Built,
  forged: ReadonlyMap<string, ModuleIR> = new Map(),
): ReadonlyMap<string, readonly Diagnostic[]> {
  const lowered = new Map(
    [...built.lowered].filter(([, result]) => result.ok),
  );
  for (const [name, ir] of forged) lowered.set(name, { ok: true, value: ir });
  return validateRevision(built.revision, lowered);
}

function accepted(built: Built, name: string): boolean {
  return built.codes(name).length === 0;
}

// ---------------------------------------------------------------- operators

const OPERANDS = [
  "Int",
  "Cents",
  "Num",
  "Text",
  "Bool",
  "Pos",
  "Duration",
  "Instant",
] as const;
const OPERATORS = [
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  "<=",
  ">",
  ">=",
  "===",
  "!==",
] as const;
const SYMMETRIC: readonly string[] = ["+", "*", "===", "!=="];

const OPERAND_HEAD = `type Int = int
type Cents = int
type Num = number
type Text = string
type Bool = boolean
type Pos = int where (n) => n > 0
`;

const OPERATOR_CASES_PER_SEED = 40;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("the IR has no record here");
  }
  return Object.fromEntries(Object.entries(value));
}

function items(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error("the IR has no list here");
  return value;
}

function functionOf(ir: unknown): Record<string, unknown> {
  const found = items(record(ir).declarations).find((declaration) =>
    record(declaration).kind === "function"
  );
  if (found === undefined) throw new Error("the module has no function");
  return record(found);
}

/** The body of `f` in a module of two `Num` operands, for the operator. */
function baseBody(operator: string): unknown {
  const built = build({
    base: `type Num = number\nconst f = (a: Num, b: Num) => a ${operator} b\n`,
  });
  const lowered = built.lowered.get("base");
  if (lowered === undefined || !lowered.ok) throw new Error("no base IR");
  return record(functionOf(lowered.value)).body;
}

/** The IR of the probe module with the binary operator of `body` over the operand types. */
function forgeBinary(probe: ModuleIR, body: unknown): ModuleIR {
  const ir = record(JSON.parse(JSON.stringify(probe)));
  const fn = functionOf(ir);
  const [left, right] = items(fn.parameters).map((parameter) =>
    record(parameter).type
  );
  const forged = record(JSON.parse(JSON.stringify(body)));
  forged.type = left;
  record(forged.left).type = left;
  record(forged.right).type = right;
  fn.body = forged;
  record(fn.type).result = left;
  return ir as unknown as ModuleIR;
}

Deno.test("each operator over generated operand pairs gives the checker result in the validator, in both orders", () => {
  const failures: string[] = [];
  const counts = { accepted: 0, rejected: 0, symmetric: 0, validated: 0 };
  const bodies = new Map(OPERATORS.map((op) => [op, baseBody(op)]));
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const files: Record<string, string> = {};
    const cases = Array.from({ length: OPERATOR_CASES_PER_SEED }, (_, step) => {
      const operator = pickOf(random, OPERATORS);
      const a = pickOf(random, OPERANDS);
      const b = pickOf(random, OPERANDS);
      const program = (x: string, y: string, expression: string) =>
        `${OPERAND_HEAD}const f = (a: ${x}, b: ${y}) => ${expression}\n`;
      files[`c${step}`] = program(a, b, `a ${operator} b`);
      files[`p${step}`] = program(a, b, "0");
      files[`s${step}`] = program(b, a, `a ${operator} b`);
      return { step, operator, a, b };
    });
    const built = build(files);
    const forged = new Map<string, ModuleIR>();
    for (const { step, operator } of cases) {
      if (accepted(built, `c${step}`)) continue;
      const probe = built.lowered.get(`p${step}`);
      if (probe === undefined || !probe.ok) {
        failures.push(`seed ${seed} step ${step}: the probe has no IR`);
        continue;
      }
      forged.set(`c${step}`, forgeBinary(probe.value, bodies.get(operator)));
    }
    const found = validate(built, forged);
    for (const { step, operator, a, b } of cases) {
      const label = `seed ${seed} step ${step}: ${a} ${operator} ${b}`;
      const checker = accepted(built, `c${step}`);
      const validator = (found.get(`c${step}`) ?? []).length === 0;
      if (checker !== validator) {
        failures.push(
          `${label}: checker ${checker}, validator ${validator}: ${
            built.codes(`c${step}`).join()
          }`,
        );
      }
      if (checker) counts.accepted++;
      else counts.rejected++;
      if (SYMMETRIC.includes(operator)) {
        counts.symmetric++;
        const swapped = built.codes(`s${step}`).join();
        if (swapped !== built.codes(`c${step}`).join()) {
          failures.push(
            `${label}: ${
              built.codes(`c${step}`).join()
            } but swapped ${swapped}`,
          );
        }
      }
      counts.validated++;
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    accepted: 27,
    rejected: 293,
    symmetric: 111,
    validated: 320,
  });
});

// -------------------------------------------------------------- closed units

const UNNAMED = ["5", "2 + 3", "div(7, 2)", 'len("ab")', "n"] as const;

interface UnitCase {
  readonly name: string;
  readonly program: string;
  readonly expected: boolean;
}

function unitCase(random: Random): UnitCase {
  const unit = pickOf(random, ["Duration", "Instant"] as const);
  const value = pickOf(random, UNNAMED);
  const head = `type Int = int\ntype Text = string\n`;
  const holder = unit === "Duration" ? "d" : "i";
  const forms = [
    ["assignment", `export const f = (n: Int): ${unit} => ${value}\n`, false],
    [
      "argument",
      `const w = (x: ${unit}): ${unit} => x\nexport const f = (n: Int): ${unit} => w(${value})\n`,
      false,
    ],
    [
      "operator",
      `export const f = (${holder}: ${unit}, n: Int): ${unit} => ${holder} + ${value}\n`,
      false,
    ],
    [
      "builtin div",
      `type U = ${unit} | Int\nexport const f = (u: U): Int => div(u, 2)\n`,
      false,
    ],
    [
      "builtin text",
      `type U = ${unit} | Int\nexport const f = (u: U): Text => text(u)\n`,
      false,
    ],
    [
      "builtin at",
      `type U = ${unit} | Int\nexport const f = (xs: Int[], u: U): Option<Int> => at(xs, u)\n`,
      false,
    ],
    [
      "control",
      `export const f = (${holder}: ${unit}): ${unit} => ${holder}\n`,
      true,
    ],
  ] as const;
  const [name, text, expected] = pickOf(random, forms);
  return { name: `${name} ${unit} ${value}`, program: head + text, expected };
}

const UNIT_CASES_PER_SEED = 24;

Deno.test("a closed-unit position never accepts an unnamed int", () => {
  const failures: string[] = [];
  const counts = { accepted: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const cases = Array.from(
      { length: UNIT_CASES_PER_SEED },
      () => unitCase(random),
    );
    const built = build(
      Object.fromEntries(cases.map((one, step) => [`u${step}`, one.program])),
    );
    cases.forEach((one, step) => {
      const found = accepted(built, `u${step}`);
      if (found) counts.accepted++;
      else counts.rejected++;
      if (found !== one.expected) {
        failures.push(
          `seed ${seed} step ${step}: ${one.name}: codes ${
            built.codes(`u${step}`).join()
          }`,
        );
      }
    });
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { accepted: 23, rejected: 169 });
});

// ----------------------------------------------------------------- branches

const BRANCH_HEAD = `type Int = int
type Text = string
type Bool = boolean
type Left = { tag: "l", v: Int }
type Right = { tag: "r", v: Int }
type Choice = Left | Right
error E1 = {}
error E2 = {}
`;

const NOMINAL_PAIRS: readonly (readonly [string, string])[] = [
  ["Left", "Right"],
  ["Left", "Choice"],
  ["Choice", "Right"],
  ["E1", "E2"],
  ["Left", "Left"],
  ["Left", "E1"],
];

function sourceOf(type: Type): string {
  const text = typeSource(type);
  if (text === undefined) throw new Error("no source for a generated type");
  return text;
}

/** The source text of the types of two branches. */
function branchTypes(g: Generator): readonly [string, string] {
  const roll = g.random();
  const shape = dataShape(g, 2);
  const text = sourceOf(shape);
  if (roll < 0.15) return [text, text];
  if (roll < 0.35) {
    return [text, sourceOf({ kind: "option", element: shape })];
  }
  if (roll < 0.5) {
    const changed = changeFirstLeaf(
      shape,
      (leaf) => leaf === SHAPE_INT ? SHAPE_TEXT : SHAPE_INT,
    );
    return [text, sourceOf(changed)];
  }
  if (roll < 0.7) return [text, sourceOf(dataShape(g, 2))];
  return pickOf(g.random, NOMINAL_PAIRS);
}

const BRANCH_CASES_PER_SEED = 24;

/** The joined type of `f`, as the JSON of the recorded IR type. */
function joinedType(built: Built, name: string): string | undefined {
  const lowered = built.lowered.get(name);
  if (lowered === undefined || !lowered.ok) return undefined;
  return JSON.stringify(record(functionOf(lowered.value).body).type).replace(
    /(type|error):[ow]\d+#/g,
    "$1:m#",
  );
}

Deno.test("swapped if branches give the same joined type and the same diagnostics", () => {
  const failures: string[] = [];
  const counts = { joined: 0, rejected: 0, trivia: 0, validated: 0 };
  for (const seed of SEEDS) {
    const g = generateWorld(seed).generator;
    const random = makeRandom(seed);
    const files: Record<string, string> = {};
    for (let step = 0; step < BRANCH_CASES_PER_SEED; step++) {
      const [a, b] = branchTypes(g);
      const program = (first: string, second: string) =>
        `${BRANCH_HEAD}const f = (c: Bool, a: ${a}, b: ${b}) => if (c) { ${first} } else { ${second} }\n`;
      files[`o${step}`] = program("a", "b");
      let swapped = program("b", "a");
      if (random() < 0.5) {
        swapped = insertTrivia(tokenize(swapped), random).text;
        counts.trivia++;
      }
      files[`w${step}`] = swapped;
    }
    const built = build(files);
    const found = validate(built);
    for (let step = 0; step < BRANCH_CASES_PER_SEED; step++) {
      const label = `seed ${seed} step ${step}`;
      const first = built.codes(`o${step}`).join();
      const second = built.codes(`w${step}`).join();
      const joined = joinedType(built, `o${step}`);
      if (first !== second || joined !== joinedType(built, `w${step}`)) {
        failures.push(
          `${label}: codes ${first} then ${second}, joined ${joined} then ${
            joinedType(built, `w${step}`)
          }: ${files[`o${step}`]}`,
        );
      }
      if (joined === undefined) counts.rejected++;
      else {
        counts.joined++;
        for (const name of [`o${step}`, `w${step}`]) {
          if ((found.get(name) ?? []).length > 0) {
            failures.push(`${label}: the validator rejects ${name}`);
          }
          counts.validated++;
        }
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    joined: 87,
    rejected: 105,
    trivia: 107,
    validated: 174,
  });
});

// ----------------------------------------------------------- function types

const HOST_FILES = {
  "effektive.json": JSON.stringify({
    host: { h: { interface: "./h.effi", module: "./h.ts" } },
  }),
  "h.effi": `export opaque type Handle
export type Text = string
export service Files {
  open(): Handle
  read(borrow handle: Handle): Text
  close(borrow handle: Handle): void
}
`,
};

type Kind = "H" | "I" | "T" | "U" | "K";
const KIND_TEXT: Readonly<Record<Kind, string>> = {
  H: "Handle",
  I: "Int",
  T: "Txt",
  U: "Int | Txt",
  K: "unknown",
};
const KINDS: readonly Kind[] = ["H", "I", "T", "U", "K"];
const RESULTS: readonly Kind[] = ["I", "T", "U"];

/** A table of the rules: a member fits its union, and no other type changes. */
function fitsKind(source: Kind, target: Kind): boolean {
  return source === target ||
    (target === "U" && (source === "I" || source === "T"));
}

const FUNCTION_HEAD = `import { Handle } from "host:h"
type Int = int
type Txt = string
const takeInt = (n: Int): Int => n
const makeI = (): Int => 1
const makeT = (): Txt => "a"
const makeU = (): Int | Txt => 1
`;

interface FunctionCase {
  readonly target: readonly { kind: Kind; borrow: boolean }[];
  readonly arrow: readonly { kind: Kind; borrow: boolean }[];
  readonly result: Kind;
  readonly targetResult: Kind;
  readonly useFirst: boolean;
  readonly exported: boolean;
}

function parameterText(
  parameters: readonly { kind: Kind; borrow: boolean }[],
): string {
  return parameters.map((p, index) =>
    `${p.borrow ? "borrow " : ""}p${index}: ${KIND_TEXT[p.kind]}`
  ).join(", ");
}

function functionCase(random: Random): FunctionCase {
  const length = 1 + Math.floor(random() * 2);
  const target = Array.from({ length }, () => {
    const kind = pickOf(random, KINDS);
    return { kind, borrow: kind === "H" && random() < 0.7 };
  });
  const arrow = target.map((parameter) => {
    const kind = random() < 0.55 ? parameter.kind : pickOf(random, KINDS);
    const borrow = kind === "H" &&
      (parameter.borrow ? random() < 0.7 : random() < 0.4);
    return { kind, borrow };
  });
  return {
    target,
    arrow,
    result: pickOf(random, RESULTS),
    targetResult: pickOf(random, RESULTS),
    useFirst: random() < 0.3,
    // An exported function with an `unknown` input needs a `fails` clause.
    exported: random() < 0.5 && arrow.every((p) => p.kind !== "K"),
  };
}

/**
 * The oracle: flags, parameters, result, and body of the arrow. At module
 * level, a written `unknown` parameter marks an inferred input, which the body
 * reads as the type of its use. A local arrow keeps the written `unknown`.
 */
function expectedFunction(one: FunctionCase, variant: Variant): boolean {
  const local = variant === "local" || variant === "bare";
  const flags = one.target.every((parameter, index) =>
    !parameter.borrow || one.arrow[index].borrow
  );
  const parameters = one.target.every((parameter, index) =>
    fitsKind(parameter.kind, one.arrow[index].kind)
  );
  // A local arrow cannot declare a borrow parameter (F3).
  if (local && one.arrow.some((parameter) => parameter.borrow)) return false;
  const first = one.arrow[0].kind;
  const body = !one.useFirst ||
    ((first === "I" || (!local && first === "K")) && fitsKind("I", one.result));
  // A bare local arrow has no binding type, so only its body can fail.
  if (variant === "bare") return body;
  return flags && parameters && fitsKind(one.result, one.targetResult) && body;
}

function functionProgram(
  one: FunctionCase,
  variant: Variant,
): string {
  const type = `(${parameterText(one.target)}) => ${
    KIND_TEXT[one.targetResult]
  }`;
  const body = one.useFirst ? "takeInt(p0)" : `make${one.result}()`;
  const arrow = `(${parameterText(one.arrow)}): ${
    KIND_TEXT[one.result]
  } => ${body}`;
  const declared = variant === "inline"
    ? type
    : variant === "chain"
    ? "G"
    : "F";
  const aliases = variant === "inline"
    ? ""
    : `type F = ${type}\n${variant === "chain" ? "type G = F\n" : ""}`;
  if (variant === "bare") {
    return `${FUNCTION_HEAD}const outer = () => {\n  const f = ${arrow}\n  f\n}\n`;
  }
  if (variant === "local") {
    return `${FUNCTION_HEAD}${aliases}const outer = () => {\n  const f: ${declared} = ${arrow}\n  f\n}\n`;
  }
  return `${FUNCTION_HEAD}${aliases}${
    one.exported ? "export " : ""
  }const f: ${declared} = ${arrow}\n`;
}

const FUNCTION_CASES_PER_SEED = 12;
type Variant = "inline" | "alias" | "chain" | "local" | "bare";

const VARIANTS: readonly Variant[] = [
  "inline",
  "alias",
  "chain",
  "local",
  "bare",
];

Deno.test("a binding accepts an arrow exactly when its function type is assignable, inline or through aliases", () => {
  const failures: string[] = [];
  const counts = {
    accepted: 0,
    rejected: 0,
    borrowed: 0,
    localBorrow: 0,
    written: 0,
  };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const cases = Array.from(
      { length: FUNCTION_CASES_PER_SEED },
      () => functionCase(random),
    );
    const files: Record<string, string> = { ...HOST_FILES };
    cases.forEach((one, step) => {
      for (const variant of VARIANTS) {
        files[`${variant}${step}`] = functionProgram(one, variant);
      }
    });
    const built = build(files);
    const found = validate(built);
    cases.forEach((one, step) => {
      const expected = expectedFunction(one, "inline");
      if (expected) counts.accepted++;
      else counts.rejected++;
      if (one.target.some((parameter) => parameter.borrow)) counts.borrowed++;
      if (one.arrow.some((parameter) => parameter.borrow)) counts.localBorrow++;
      if (one.useFirst && one.arrow[0].kind !== "I") counts.written++;
      for (const variant of VARIANTS) {
        const name = `${variant}${step}`;
        const expected = expectedFunction(one, variant);
        if (accepted(built, name) !== expected) {
          failures.push(
            `seed ${seed} step ${step} ${variant}: expected ${expected}, codes ${
              built.codes(name).join()
            }: ${files[name]}`,
          );
        }
        if (expected && (found.get(name) ?? []).length > 0) {
          failures.push(`seed ${seed} step ${step} ${variant}: validator`);
        }
      }
    });
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    accepted: 18,
    rejected: 78,
    borrowed: 28,
    localBorrow: 15,
    written: 21,
  });
});

// --------------------------------------------------------- attempt parameter

const ATTEMPT_TYPES: readonly (readonly [string, boolean])[] = [
  ["Int", true],
  ["Cents", true],
  ["Num", true],
  ["Int | Text", true],
  ["Pos", false],
  ["Text", false],
  ["Bool", false],
  ["Duration", false],
  ["Instant", false],
  ["unknown", false],
];

const ATTEMPT_HEAD = `type Int = int
type Cents = int
type Num = number
type Text = string
type Bool = boolean
type Pos = int where (n) => n > 0
error E = {}
`;

Deno.test("an attempt callback is accepted exactly when int is assignable to its parameter", () => {
  const failures: string[] = [];
  const counts = { accepted: 0, rejected: 0, hinted: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const files: Record<string, string> = {};
    const cases = Array.from({ length: 12 }, (_, step) => {
      const [type, expected] = pickOf(random, ATTEMPT_TYPES);
      const hinted = random() < 0.4;
      files[`a${step}`] = hinted
        ? `${ATTEMPT_HEAD}const s: RetrySchedule<E> = retrySchedule((e: E, attempt: ${type}) => None)\n`
        : `${ATTEMPT_HEAD}const s = retrySchedule((e: E, attempt: ${type}): Option<Duration> => None)\n`;
      return { type, expected, hinted };
    });
    const built = build(files);
    cases.forEach(({ type, expected, hinted }, step) => {
      if (expected) counts.accepted++;
      else counts.rejected++;
      if (hinted) counts.hinted++;
      if (accepted(built, `a${step}`) !== expected) {
        failures.push(
          `seed ${seed} step ${step}: attempt ${type} hinted ${hinted}: expected ${expected}, codes ${
            built.codes(`a${step}`).join()
          }`,
        );
      }
    });
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { accepted: 35, rejected: 61, hinted: 51 });
});

// ------------------------------------------------------ opaque alias chains

const CHAIN_STEPS_PER_SEED = 4;

/** `type P1 = Handle`, `type P2 = P1`, and so on, with `prefix` before each line. */
function aliasChain(name: string, count: number, prefix: string): string {
  return Array.from(
    { length: count },
    (_, index) =>
      `${prefix}type ${name}${index + 1} = ${
        index === 0 ? "Handle" : `${name}${index}`
      }`,
  ).join("\n");
}

function chainFiles(host: number, local: number): Record<string, string> {
  const hostTail = host === 0 ? "Handle" : `A${host}`;
  const localTail = local === 0 ? "Handle" : `L${local}`;
  return {
    ...HOST_FILES,
    "h.effi": `export opaque type Handle
${aliasChain("A", host, "export ")}
export type Text = string
export service Files {
  open(): Handle
  read(borrow handle: ${hostTail}): Text
  close(borrow handle: ${hostTail}): void
}
`,
    main: `import { Handle, Files, Text } from "host:h"
${aliasChain("L", local, "")}
const g = (borrow h: ${localTail}): Text with Files.read ~> Files.read(h)
export const run = (): Text with Files.open | Files.read | Files.close ~>
  using (h = Files.open()) { g(h) } finally { Files.close(h) }
`,
  };
}

Deno.test("a borrow parameter over a chain of aliases of an opaque host type is accepted by both oracles", () => {
  const failures: string[] = [];
  const counts = { projects: 0, hostChains: 0, localChains: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < CHAIN_STEPS_PER_SEED; step++) {
      const host = Math.floor(random() * 5);
      const local = Math.floor(random() * 4);
      const files = chainFiles(host, local);
      const built = build(files);
      const validator = validate(built).get("main") ?? [];
      counts.projects++;
      if (host > 0) counts.hostChains++;
      if (local > 0) counts.localChains++;
      if (built.codes("main").length > 0 || validator.length > 0) {
        failures.push(
          `seed ${seed} step ${step} host ${host} local ${local}: checker ${
            built.codes("main").join()
          }, validator ${validator.map((item) => item.code).join()}`,
        );
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { projects: 32, hostChains: 25, localChains: 25 });
});
