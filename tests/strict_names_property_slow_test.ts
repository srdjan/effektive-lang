// A property test of the type shapes and the names that the strict target check
// covers. Each seed builds one project of generated programs, one module for
// each program. One strict check and one run of the emitted project cover the
// whole seed. The seeds come from a literal table, and the tests assert literal
// counts.
//
// L1: signatures of 0 to 5 parameters with a thunk, a pure thunk, or a unary
//     function as the result; comparisons of literal and constant operands;
//     nested `Option`, tuple, array, and literal-field payloads; and exported
//     declarations that reach a private type through `Ref`, `RetrySchedule`,
//     `Option`, an array, a tuple, a function, `Effect`, `Stream`, `Schema`, a
//     `Schema` make input, or a `fails` clause pass the strict check, run to the
//     value of the source model, and export each type name that they reach
//     (BP-N06, BP-N07, BP-O36, BP-O15). The `Fiber` and `Codec` types cannot be
//     named in source, so no program reaches a type through them.
// L2: each name of the literal tables (reserved and type-position words,
//     JavaScript globals, names that the emitter prints, generated-name forms,
//     long names) as a parameter, a local, a module constant, a type, or an
//     error, in seven body shapes, is rejected with a diagnostic, or builds,
//     passes the strict check, and runs to the value of the program with a
//     plain name (BP-B38, BP-O25, BP-N23, BP-O21, IV-B47).
// L3: a module with a named and an inline record type that has a required field
//     named like an `Object.prototype` property, and that decodes, encodes, and
//     makes each type in some directions, emits the same `$fields` helper
//     names as the same module with decode only. Each emitted file is a
//     `deno fmt --check` fixed point, and the project passes the strict check
//     and runs to the source model (BP-A42). The test does not compare helper
//     bodies: two types can give equal bodies.
// L4: each source file name that `check` accepts also passes `build --tsc`,
//     which runs `deno check` on the generated files (BP-N05).
// L5: the TypeScript compiler API finds no `any` keyword type node in the
//     emitted text of the programs of L1, L2, and L3 (IV-B41).

import ts from "typescript";
import { assert, assertEquals } from "@std/assert";
import { makeRandom, withTempDir } from "../scripts/lib.ts";
import { checkProject, memoryHost } from "../src/core/frontend.ts";
import { emitProject } from "../src/core/typescript.ts";
import { main } from "../src/cli/main.ts";
import { denoIo } from "../src/host/deno_io.ts";
import type { HostIo } from "../src/host/io.ts";
import { assertValidProject } from "./helpers.ts";
import { deno } from "./process_helpers.ts";
import { runStrictTarget } from "./target_helpers.ts";
import {
  type Random,
  randomBetween,
  randomChance,
  randomPick,
} from "./support/random_values.ts";

/** One generated program: a module, a TypeScript expression, and its value. */
interface Program {
  readonly variant: string;
  readonly source: string;
  /** The TypeScript expression of the value, given the module namespace. */
  readonly call: (m: string) => string;
  readonly expected: unknown;
  /** The path of the model that the draw took: a counted outcome. */
  readonly outcome: string;
  /** The private type names that an exported declaration of the module reaches. */
  readonly reached?: readonly string[];
  /** The source of the same program that uses the first direction only. */
  readonly baseline?: string;
}

type Maker = (random: Random) => Program;

const HEAD = `type Int = int
type Text = string
`;

/** The call of an effect: the run of its value. */
const run = (expression: string): string =>
  `await Effect.runPromise(${expression})`;

// ------------------------------------------------------------------ the build

/** Checks, lowers, validates, and emits the programs as one project. */
function build(programs: readonly Program[]): {
  readonly names: readonly string[];
  readonly texts: readonly string[];
  readonly emitted: ReturnType<typeof emitProject>;
} {
  const names = programs.map((_, i) => `m${i}`);
  const files: Record<string, string> = { "effektive.json": "{}" };
  programs.forEach((p, i) => files[`${names[i]}.eff`] = p.source);
  const project = checkProject(
    memoryHost(files),
    "",
    names.map((n) => `${n}.eff`),
  );
  assert(project.ok, JSON.stringify(project));
  const listing = programs.map((p, i) => `${names[i]}: ${p.variant}`).join(
    "\n",
  );
  assertEquals(
    project.value.diagnostics.map((d) => `${d.code}: ${d.message}`),
    [],
    listing,
  );
  const lowered = assertValidProject(project.value);
  const emitted = emitProject(lowered);
  const texts = names.map((n) => {
    const result = emitted.get(n);
    assert(result?.ok, `${n}: ${JSON.stringify(result)}\n${listing}`);
    return result.value.text;
  });
  return { names, texts, emitted };
}

const RUN_HEAD = `import { Effect, Option, Stream } from "effect";
`;

interface Ran {
  readonly texts: readonly string[];
  readonly values: readonly unknown[];
}

/** Compiles the programs as one project, runs it once, and returns the values. */
async function runPrograms(
  programs: readonly Program[],
  prefix: string,
): Promise<Ran> {
  const { names, texts, emitted } = build(programs);
  const imports = names.map((n) => `import * as ${n} from "./${n}.ts";`);
  const reexports = programs.flatMap((p, i) =>
    (p.reached ?? []).map((type) =>
      `export type { ${type} as ${names[i]}_${type} } from "./${names[i]}.ts";`
    )
  );
  const statements = programs.map((p, i) => `out.push(${p.call(names[i])});`);
  const script = `${RUN_HEAD}${imports.join("\n")}
${reexports.join("\n")}
const out: unknown[] = [];
${statements.join("\n")}
console.log("RESULT " + JSON.stringify(out));
`;
  const output = await runStrictTarget(emitted, script, prefix).catch(
    (error: unknown) => {
      const modules = programs.map((p, i) => `${names[i]}: ${p.variant}`);
      throw new Error(`${String(error)}\n${modules.join("\n")}`);
    },
  );
  const line = output.split("\n").find((l) => l.startsWith("RESULT "));
  assert(line !== undefined, output);
  const values: unknown = JSON.parse(line.slice("RESULT ".length));
  assert(Array.isArray(values), output);
  return { texts, values };
}

function programsOf(
  makers: readonly Maker[],
  seed: number,
  rounds: number,
): Program[] {
  const random = makeRandom(seed);
  return Array.from(
    { length: rounds },
    () => makers.map((make) => make(random)),
  ).flat();
}

/** The count of each key in `items`, sorted by key. */
function counts(items: readonly string[]): Record<string, number> {
  const table: Record<string, number> = {};
  for (const item of items) table[item] = (table[item] ?? 0) + 1;
  return Object.fromEntries(
    Object.entries(table).sort(([a], [b]) => a < b ? -1 : 1),
  );
}

/** Fails with the seed and the program of the first value that differs. */
function assertValues(
  seed: number,
  programs: readonly Program[],
  ran: Ran,
): void {
  programs.forEach((p, i) => {
    assertEquals(
      ran.values[i],
      p.expected,
      `seed ${seed}, step ${i} (${p.variant}):\n${p.source}`,
    );
  });
}

/** Fails when an exported declaration of a program does not export a reached name. */
function assertReachedExported(
  seed: number,
  programs: readonly Program[],
  ran: Ran,
): void {
  programs.forEach((p, i) => {
    for (const name of p.reached ?? []) {
      assert(
        new RegExp(`^export (type|class|const) ${name}\\b`, "m").test(
          ran.texts[i],
        ),
        `seed ${seed}, step ${i} (${p.variant}): ${name} is not exported in:\n${
          ran.texts[i]
        }`,
      );
    }
  });
}

// ------------------------------------------------------------------ L1 shapes

type SignatureResult = "thunk" | "pure thunk" | "unary";

/** A signature of `params` parameters, long enough to break, with a function result. */
function signature(params: number, result: SignatureResult): Maker {
  return (random) => {
    const long = randomChance(random, 0.7);
    const names = Array.from(
      { length: params },
      (_, i) => long ? `parameter${i + 1}` : `p${i + 1}`,
    );
    const args = names.map(() => randomBetween(random, 1, 9));
    const sum = params === 0 ? "0" : names.join(" + ");
    const type = result === "thunk"
      ? "() ~> Int"
      : result === "pure thunk"
      ? "() => Int"
      : "(d: Int) ~> Int";
    const body = result === "unary" ? `(d: Int) => d + ${sum}` : `() => ${sum}`;
    const call = (m: string) =>
      result === "thunk"
        ? run(`${m}.main(${args.join(", ")})()`)
        : result === "pure thunk"
        ? `${m}.main(${args.join(", ")})()`
        : run(`${m}.main(${args.join(", ")})(5)`);
    return {
      variant: `signature, ${params} parameters, ${result}`,
      source: `${HEAD}export const main = (${
        names.map((n) => `${n}: Int`).join(", ")
      }): ${type} => ${body}\n`,
      call,
      expected: args.reduce((a, b) => a + b, 0) + (result === "unary" ? 5 : 0),
      outcome: `${params} parameters`,
    };
  };
}

interface Operand {
  readonly source: string;
  readonly value: string | number | boolean;
}

type Kind = "number" | "text" | "flag" | "tag";

const OPERANDS: Readonly<Record<Kind, readonly [Operand, Operand]>> = {
  number: [{ source: "1", value: 1 }, { source: "2", value: 2 }],
  text: [{ source: '"a"', value: "a" }, { source: '"b"', value: "b" }],
  flag: [{ source: "true", value: true }, { source: "false", value: false }],
  tag: [{ source: '"a"', value: "a" }, { source: '"b"', value: "b" }],
};

const TYPES: Readonly<Record<Kind, string>> = {
  number: "Int",
  text: "Text",
  flag: "Flag",
  tag: "Tag",
};

type CompareForm = "literals" | "constant" | "constants" | "parameter";

/** A comparison of two literals, a constant and a literal, two constants, or a literal and a parameter. */
function compare(kind: Kind, form: CompareForm): Maker {
  return (random) => {
    const left = randomPick(random, OPERANDS[kind]);
    const right = randomPick(random, OPERANDS[kind]);
    const operator = randomPick(random, ["===", "!=="]);
    const type = TYPES[kind];
    const bodies: Readonly<Record<CompareForm, string>> = {
      literals: `${left.source} ${operator} ${right.source}`,
      constant:
        `{\n  const x: ${type} = ${left.source}\n  x ${operator} ${right.source}\n}`,
      constants:
        `{\n  const x: ${type} = ${left.source}\n  const y: ${type} = ${right.source}\n  x ${operator} y\n}`,
      parameter: `${left.source} ${operator} n`,
    };
    const signature = form === "parameter" ? `(n: ${type})` : "()";
    const truth = operator === "==="
      ? left.value === right.value
      : left.value !== right.value;
    return {
      variant: `compare ${kind}, ${form}, ${operator}`,
      source: `${HEAD}type Flag = boolean
type Tag = "a" | "b"
export const main = ${signature}: Flag => ${bodies[form]}
`,
      call: (m) =>
        form === "parameter"
          ? `${m}.main(${JSON.stringify(right.value)})`
          : `${m}.main()`,
      expected: truth,
      outcome: `compare ${truth}`,
    };
  };
}

const PAYLOAD_HEAD = `${HEAD}type Bool = boolean
export type Event = { kind: "Value" | "End", value: Int }
export type Pair = [Event, Bool]
export type Step = [Event, Int]
export type Nested = [Option<Event>, [Int, Text]]
`;

const some = (value: unknown) => ({ _id: "Option", _tag: "Some", value });
const none = { _id: "Option", _tag: "None" };

type Payload =
  | "tuple"
  | "nested"
  | "record"
  | "array"
  | "tuple array"
  | "branches"
  | "stream";

/** An option, a tuple, an array, or a literal field at a contextual position. */
function payload(form: Payload): Maker {
  return (random) => {
    const n = randomChance(random, 0.4) ? 0 : randomBetween(random, 1, 4);
    const positive = n > 0;
    const value = { kind: "Value", value: n };
    const end = { kind: "End", value: 0 };
    const [declarations, type, expected]: [string, string, unknown] = ((): [
      string,
      string,
      unknown,
    ] => {
      switch (form) {
        case "tuple":
          return [
            `const make = (n: Int): Option<Pair> =>
  if (n > 0) { Some([{ kind: "Value", value: n }, true]) } else { None }
const pick = (n: Int): Pair =>
  match make(n) { Some(p) => p, None => [{ kind: "End", value: 0 }, false] }
`,
            "Pair",
            positive ? [value, true] : [end, false],
          ];
        case "nested":
          return [
            `const make = (n: Int): Option<Nested> =>
  if (n > 0) { Some([Some({ kind: "Value", value: n }), [n + 1, "ok"]]) } else { None }
const pick = (n: Int): Nested =>
  match make(n) { Some(p) => p, None => [None, [0, "none"]] }
`,
            "Nested",
            positive ? [some(value), [n + 1, "ok"]] : [none, [0, "none"]],
          ];
        case "record":
          return [
            `const make = (n: Int): Option<Event> =>
  if (n > 0) { Some({ kind: "Value", value: n }) } else { None }
const pick = (n: Int): Event =>
  match make(n) { Some(e) => e, None => { kind: "End", value: 0 } }
`,
            "Event",
            positive ? value : end,
          ];
        case "array":
          return [
            `const make = (n: Int): Option<Int[]> =>
  if (n > 0) { Some([n, n + 1, n + 2]) } else { None }
const pick = (n: Int): Int[] =>
  match make(n) { Some(xs) => xs, None => [] }
`,
            "Int[]",
            positive ? [n, n + 1, n + 2] : [],
          ];
        case "tuple array":
          return [
            `const make = (n: Int): Option<Pair[]> =>
  if (n > 0) { Some([[{ kind: "Value", value: n }, false]]) } else { None }
const pick = (n: Int): Pair[] =>
  match make(n) { Some(ps) => ps, None => [] }
`,
            "Pair[]",
            positive ? [[value, false]] : [],
          ];
        case "branches":
          return [
            `const selected = (input: Option<Int>): Option<Pair> =>
  match input {
    Some(value) => Some([{ kind: "Value", value: value }, false]),
    None => Some([{ kind: "End", value: 0 }, true])
  }
const pick = (n: Int): Pair =>
  match selected(if (n > 0) { Some(n) } else { None }) {
    Some(p) => p,
    None => [{ kind: "End", value: 1 }, true]
  }
`,
            "Pair",
            positive ? [value, false] : [end, true],
          ];
        case "stream":
          return [
            `const pick = (n: Int): Stream<Event> =>
  unfold(0, (i): Option<Step> =>
    if (i >= n) { None } else { Some([{ kind: "Value", value: i }, i + 1]) })
`,
            "Stream<Event>",
            Array.from(
              { length: n },
              (_, i) => ({ kind: "Value", value: i }),
            ),
          ];
      }
    })();
    return {
      variant: `payload, ${form}`,
      source:
        `${PAYLOAD_HEAD}${declarations}export const main = (n: Int): ${type} => pick(n)\n`,
      call: (m) =>
        form === "stream"
          ? `Array.from(await Effect.runPromise(Stream.runCollect(${m}.main(${n}))))`
          : `${m}.main(${n})`,
      expected,
      outcome: `payload ${form}${form === "stream" ? "" : ` ${positive}`}`,
    };
  };
}

const PRIVATE_NAMES: readonly (readonly [string, string])[] = [
  ["B", "C"],
  ["Payload", "Wrapper"],
  ["Inner", "Outer"],
  ["PrivateTypeWithALongNameX", "AnotherPrivateTypeWithALongNameY"],
];

type Reach =
  | "Ref"
  | "Option"
  | "array"
  | "tuple"
  | "function"
  | "Effect"
  | "Stream"
  | "Schema"
  | "RetrySchedule"
  | "make input"
  | "fails";

const WRAPPERS: Readonly<Partial<Record<Reach, (name: string) => string>>> = {
  Ref: (t) => `Ref<${t}>`,
  Option: (t) => `Option<${t}>`,
  array: (t) => `${t}[]`,
  tuple: (t) => `[${t}, Int]`,
  function: (t) => `() => ${t}`,
  Effect: (t) => `Effect<${t}>`,
  Stream: (t) => `Stream<${t}>`,
  Schema: (t) => `Schema<${t}>`,
};

/** An exported declaration that reaches a private type through one type constructor. */
function reach(form: Reach): Maker {
  return (random) => {
    const [inner, outer] = randomPick(random, PRIVATE_NAMES);
    const chained = randomChance(random, 0.5);
    const wrapper = WRAPPERS[form];
    const main = "export const main = (): Int => 1\n";
    if (wrapper !== undefined) {
      const top = chained ? outer : inner;
      return {
        variant: `reach ${form}, ${chained ? "chained" : "direct"}`,
        source: `${HEAD}type ${inner} = { n: Int }
${chained ? `type ${outer} = { inner: ${inner} }\n` : ""}export type A = { f: ${
          wrapper(top)
        } }
${main}`,
        call: (m) => `${m}.main()`,
        expected: 1,
        outcome: `reach ${form}`,
        reached: chained ? [inner, outer] : [inner],
      };
    }
    const source: Readonly<Record<string, string>> = {
      RetrySchedule: `${HEAD}error ${inner} = { code: Int }
export const p: RetrySchedule<${inner}> = retrySchedule((e: ${inner}, attempt: Int): Option<Duration> => None)
${main}`,
      fails: `${HEAD}error ${inner} = { code: Int }
export const f = (): Int fails ${inner} ~> fail(${inner}({ code: 1 }))
${main}`,
      "make input": `${HEAD}type ${inner} = { score?: Int }
type D = { score: Int }
type E = { score: Text }
export service Read { parse(value: Text): Int }
export service Write { print(value: Int): Text }
const integer: Schema<Int> = schema()
const text: Schema<Text> = schema()
const shifted: Schema<Int, Text, Read.parse, Write.print> = schemaTransform(text, integer, (value: Text): Option<Int> with Read.parse ~> Some(Read.parse(value)), (value: Int): Option<Text> with Write.print ~> Some(Write.print(value)))
export const child: Schema<D, E, Read.parse, Write.print, ${inner}> = schemaStruct({ score: schemaConstructorDefault(shifted, (): Int => 4) })
${main}`,
    };
    return {
      variant: `reach ${form}`,
      source: source[form],
      call: (m) => `${m}.main()`,
      expected: 1,
      outcome: `reach ${form}`,
      reached: [inner],
    };
  };
}

const L1_MAKERS: readonly Maker[] = [
  ...(["thunk", "pure thunk", "unary"] as const).flatMap((result) =>
    [0, 1, 2, 3, 4, 5].map((params) => signature(params, result))
  ),
  ...(["number", "text", "flag", "tag"] as const).flatMap((kind) =>
    (["literals", "constant", "constants", "parameter"] as const).map((form) =>
      compare(kind, form)
    )
  ),
  ...(
    [
      "tuple",
      "nested",
      "record",
      "array",
      "tuple array",
      "branches",
      "stream",
    ] as const
  ).map(payload),
  ...(
    [
      "Ref",
      "Option",
      "array",
      "tuple",
      "function",
      "Effect",
      "Stream",
      "Schema",
      "RetrySchedule",
      "make input",
      "fails",
    ] as const
  ).map(reach),
];

const L1_SEEDS = [5, 17] as const;

/** The literal counts of each outcome of the programs of one L1 seed. */
const L1_OUTCOMES: Readonly<Record<number, Record<string, number>>> = {
  5: {
    "0 parameters": 6,
    "1 parameters": 6,
    "2 parameters": 6,
    "3 parameters": 6,
    "4 parameters": 6,
    "5 parameters": 6,
    "compare false": 14,
    "compare true": 18,
    "payload array false": 2,
    "payload branches false": 2,
    "payload nested false": 1,
    "payload nested true": 1,
    "payload record true": 2,
    "payload stream": 2,
    "payload tuple array false": 1,
    "payload tuple array true": 1,
    "payload tuple false": 1,
    "payload tuple true": 1,
    "reach Effect": 2,
    "reach Option": 2,
    "reach Ref": 2,
    "reach RetrySchedule": 2,
    "reach Schema": 2,
    "reach Stream": 2,
    "reach array": 2,
    "reach fails": 2,
    "reach function": 2,
    "reach make input": 2,
    "reach tuple": 2,
  },
  17: {
    "0 parameters": 6,
    "1 parameters": 6,
    "2 parameters": 6,
    "3 parameters": 6,
    "4 parameters": 6,
    "5 parameters": 6,
    "compare false": 15,
    "compare true": 17,
    "payload array false": 1,
    "payload array true": 1,
    "payload branches false": 2,
    "payload nested true": 2,
    "payload record false": 1,
    "payload record true": 1,
    "payload stream": 2,
    "payload tuple array false": 1,
    "payload tuple array true": 1,
    "payload tuple false": 2,
    "reach Effect": 2,
    "reach Option": 2,
    "reach Ref": 2,
    "reach RetrySchedule": 2,
    "reach Schema": 2,
    "reach Stream": 2,
    "reach array": 2,
    "reach fails": 2,
    "reach function": 2,
    "reach make input": 2,
    "reach tuple": 2,
  },
};

for (const seed of L1_SEEDS) {
  Deno.test(`BP2-34.L1: seed ${seed} shapes pass the strict check, run to the model, and export each reached type`, async () => {
    const programs = programsOf(L1_MAKERS, seed, 2);
    assertEquals(programs.length, 104);
    const ran = await runPrograms(programs, "effektive-names-l1-");
    assertValues(seed, programs, ran);
    assertReachedExported(seed, programs, ran);
    assertEquals(counts(programs.map((p) => p.outcome)), L1_OUTCOMES[seed]);
  });
}

// ------------------------------------------------------------------ L2 names

/** TypeScript reserved words, type-position words, and Effektive keywords. */
const RESERVED: readonly string[] = [
  "as",
  "infer",
  "keyof",
  "readonly",
  "unique",
  "any",
  "bigint",
  "object",
  "symbol",
  "never",
  "unknown",
  "number",
  "string",
  "boolean",
  "void",
  "null",
  "undefined",
  "class",
  "function",
  "new",
  "default",
  "delete",
  "typeof",
  "enum",
  "interface",
  "let",
  "static",
  "yield",
  "await",
  "package",
  "private",
  "public",
  "protected",
  "namespace",
  "declare",
  "abstract",
  "is",
  "asserts",
  "satisfies",
  "implements",
  "import",
  "export",
  "var",
  "with",
  "in",
  "of",
  "get",
  "set",
  "type",
  "const",
  "if",
  "else",
  "match",
  "return",
  "this",
  "super",
  "true",
  "false",
];

/** JavaScript and TypeScript globals. */
const GLOBALS: readonly string[] = [
  "Object",
  "Array",
  "Promise",
  "JSON",
  "Symbol",
  "Boolean",
  "Date",
  "RegExp",
  "Map",
  "Set",
  "WeakMap",
  "Reflect",
  "Proxy",
  "Function",
  "BigInt",
  "TypeError",
  "RangeError",
  "Number",
  "String",
  "Error",
  "Math",
  "globalThis",
  "NaN",
  "Infinity",
  "console",
  "parseInt",
  "Intl",
  "Uint8Array",
  "ReadonlyArray",
  "Record",
  "Partial",
  "structuredClone",
  "setTimeout",
  "Deno",
  "window",
  "self",
  "require",
  "module",
  "exports",
  "arguments",
  "eval",
];

/** The names that emitted code imports from `effect` or declares as helpers. */
const EMITTED: readonly string[] = [
  "Effect",
  "Context",
  "Layer",
  "Option",
  "HashMap",
  "HashSet",
  "Schema",
  "SchemaIssue",
  "SchemaError",
  "Stream",
  "Sink",
  "Schedule",
  "Duration",
  "Cause",
  "Clock",
  "Random",
  "Deferred",
  "Exit",
  "Scope",
  "Data",
  "pipe",
  "Match",
  "Predicate",
  "Ref",
  "Queue",
  "TimeoutError",
  "Defect",
];

/** The forms of the names that the emitter generates. */
const GENERATED: readonly string[] = [
  "$int",
  "$Int",
  "$s",
  "$t0",
  "$t1",
  "$unmatched",
  "$hostCheck",
  "$outcome",
  "$Outcome",
  "$fields",
  "$fields$1",
  "$sort",
  "$schedule",
  "$at",
  "$record",
  "$p1",
  "$p2",
  "$p3",
  "$fresh",
  "$",
];

const LONG: readonly string[] = [60, 100, 130].map((width) =>
  `long${"x".repeat(width)}`
);

const NAMES: readonly string[] = [
  ...RESERVED,
  ...GLOBALS,
  ...EMITTED,
  ...GENERATED,
  ...LONG,
];

type Place = "parameter" | "local" | "module" | "type" | "error";

const PLACES: readonly Place[] = [
  "parameter",
  "local",
  "module",
  "type",
  "error",
];

/** A body shape: the text of an `Int` expression from a value, and the model. */
interface Shape {
  readonly id: string;
  readonly effect: boolean;
  readonly extra: string;
  readonly body: (value: string) => string;
  readonly expected: (value: number) => number;
}

const SHAPES: readonly Shape[] = [
  {
    id: "plain",
    effect: false,
    extra: "",
    body: (v) => `${v} + 1`,
    expected: (v) => v + 1,
  },
  {
    id: "effect",
    effect: true,
    extra: "",
    body: (v) => `{ sleep(1ms)\n  ${v} + 1 }`,
    expected: (v) => v + 1,
  },
  {
    id: "option",
    effect: false,
    extra: "",
    body: (v) => `match Some(${v}) { Some(x) => x + 1, None => 0 }`,
    expected: (v) => v + 1,
  },
  {
    id: "duration",
    effect: true,
    extra: "",
    body: (v) =>
      `{ const divisor_value = ${v}\n  if (divisor_value > 0) { const wait = 10ms / divisor_value\n    if (wait >= 0ms) { sleep(wait) } else { sleep(0ms) } } else { sleep(0ms) }\n  ${v} + 1 }`,
    expected: (v) => v + 1,
  },
  {
    id: "defect",
    effect: true,
    extra: "",
    body: (v) =>
      `try { sleep(0ms)\n  const _ = 9007199254740991 + 1\n  ${v} } catch { Defect(d) => ${v} + 2 }`,
    expected: (v) => v + 2,
  },
  {
    id: "collection",
    effect: true,
    extra: "",
    body: (v) =>
      `{ const firstJobs = { first: defer(${v}) }\n  const t = all(firstJobs)\n  const secondJobs = { second: defer(t.first + 5) }\n  const u = all(secondJobs)\n  const resultJobs = { result: defer(u.second + ${v}) }\n  const pair = all(resultJobs)\n  pair.result }`,
    expected: (v) => 5 + 2 * v,
  },
  {
    id: "array",
    effect: false,
    extra: "",
    body: (v) =>
      `{ const xs: Int[] = [${v}, ${v} + 1]\n  fold(xs, 0, (s, n) => s + n) }`,
    expected: (v) => 2 * v + 1,
  },
];

/** The program that puts `name` at `place` in a body of `shape`. */
function namedProgram(
  name: string,
  place: Place,
  shape: Shape,
  value: number,
): Program {
  const head = HEAD + shape.extra;
  const arrow = shape.effect ? "~>" : "=>";
  const signature = place === "parameter" ? `(${name}: Int)` : "(k: Int)";
  const source = ((): string => {
    switch (place) {
      case "parameter":
        return `${head}export const main = ${signature}: Int ${arrow} ${
          shape.body(name)
        }\n`;
      case "local":
        return `${head}export const main = ${signature}: Int ${arrow} {\n  const ${name} = k\n  ${
          shape.body(name)
        }\n}\n`;
      case "module":
        return `${head}const ${name}: Int = ${value}\nexport const main = (k: Int): Int ${arrow} ${
          shape.body(name)
        }\n`;
      case "type":
        return `${head}type ${name} = { v: Int }\nexport const main = ${signature}: Int ${arrow} {\n  const r: ${name} = { v: k }\n  ${
          shape.body("r.v")
        }\n}\n`;
      case "error":
        return `${head}error ${name} = { v: Int }\nexport const main = ${signature}: Int ${arrow} {\n  const r = ${name}({ v: k })\n  ${
          shape.body("r.v")
        }\n}\n`;
    }
  })();
  const argument = place === "module" ? "0" : String(value);
  return {
    variant: `${name} as ${place}, ${shape.id}`,
    source,
    call: (m) =>
      shape.effect ? run(`${m}.main(${argument})`) : `${m}.main(${argument})`,
    expected: shape.expected(value),
    outcome: "",
  };
}

const VALUE_PLACES: readonly Place[] = ["parameter", "local", "module"];

/** Body shapes that exercise emitted names and former pipeline names. */
const AFFINITY: Readonly<Record<string, readonly string[]>> = {
  Math: ["duration"],
  RangeError: ["duration"],
  Error: ["defect"],
  String: ["defect"],
  Number: ["plain"],
  ReadonlyArray: ["array"],
  Option: ["option"],
  Effect: ["effect"],
  $p1: ["collection"],
  $p2: ["collection"],
  $p3: ["collection"],
};

function shapeOf(id: string): Shape {
  const shape = SHAPES.find((s) => s.id === id);
  assert(shape !== undefined, `no shape ${id}`);
  return shape;
}

/** One random program for each name, plus its assigned body shapes. */
function namePrograms(seed: number): Program[] {
  const random = makeRandom(seed);
  return NAMES.flatMap((name) => {
    const value = randomBetween(random, 1, 4);
    const drawn = namedProgram(
      name,
      randomPick(random, PLACES),
      randomPick(random, SHAPES),
      value,
    );
    const printed = (AFFINITY[name] ?? []).flatMap((id) =>
      VALUE_PLACES.map((place) => namedProgram(name, place, shapeOf(id), value))
    );
    return [drawn, ...printed];
  });
}

/** The first diagnostic code of the program, or "accepted". */
function verdict(program: Program): string {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": program.source }),
    "",
    ["m.eff"],
  );
  assert(checked.ok, `${program.variant}: ${JSON.stringify(checked)}`);
  const [first] = checked.value.diagnostics;
  return first === undefined ? "accepted" : first.code;
}

const L2_SEEDS = [4, 21] as const;

/** The literal counts of each verdict of the programs of one L2 seed. */
const L2_VERDICTS: Readonly<Record<number, Record<string, number>>> = {
  4: {
    accepted: 99,
    "declaration/002": 48,
    "syntax/007": 24,
    "syntax/008": 10,
    "unknown-name/004": 1,
  },
  21: {
    accepted: 101,
    "declaration/002": 47,
    "syntax/007": 24,
    "syntax/008": 10,
  },
};

for (const seed of L2_SEEDS) {
  Deno.test(`BP2-34.L2: seed ${seed} a name is rejected or builds, passes the strict check, and runs to the plain result`, async () => {
    const all = namePrograms(seed);
    assertEquals(all.length, 182);
    const verdicts = all.map(verdict);
    verdicts.forEach((code, i) => {
      assert(
        code === "accepted" ||
          /^(declaration|syntax|unknown-name)\//.test(code),
        `seed ${seed}, ${
          all[i].variant
        }: rejected with ${code}, not a declaration, syntax, or unknown-name diagnostic\n${
          all[i].source
        }`,
      );
    });
    const accepted = all.filter((_, i) => verdicts[i] === "accepted");
    const ran = await runPrograms(accepted, "effektive-names-l2-");
    assertValues(seed, accepted, ran);
    assertEquals(counts(verdicts), L2_VERDICTS[seed]);
  });
}

// ------------------------------------------------------------------ L3 helpers

const FIELDS: readonly string[] = [
  "toString",
  "valueOf",
  "constructor",
  "hasOwnProperty",
];

type Directions = readonly [boolean, boolean, boolean];

/** The nonempty subsets of decode, encode, and make. */
const SUBSETS: readonly Directions[] = [
  [true, false, false],
  [false, true, false],
  [false, false, true],
  [true, true, false],
  [true, false, true],
  [false, true, true],
  [true, true, true],
];

const DECODE_ONLY: Directions = [true, false, false];

/** The source of a module that uses a named and an inline type with some directions. */
function fieldsSource(
  named: string,
  inline: string,
  uses: readonly [Directions, Directions],
): string {
  const types = { N: "Named", I: `{ ${inline}: Text }` };
  const functions = (
    suffix: "N" | "I",
    field: string,
    [decode, encode, make]: Directions,
  ) => {
    const type = types[suffix];
    return [
      decode
        ? `export const dec${suffix} = (input: unknown): ${type} fails SchemaError ~>\n  schemaDecode(sch${suffix}, input)`
        : "",
      encode
        ? `export const enc${suffix} = (input: ${type}): ${type} fails SchemaError ~>\n  schemaEncode(sch${suffix}, input)`
        : "",
      make
        ? `export const mk${suffix} = (): ${type} fails SchemaIssue ~>\n  schemaMake(sch${suffix}, { ${field}: "z" })`
        : "",
    ].filter((text) => text !== "");
  };
  return `type Text = string
export type Named = { ${named}: Text }
const text: Schema<Text> = schema()
const schN: Schema<Named> = schemaStruct({ ${named}: text })
const schI: Schema<{ ${inline}: Text }> = schemaStruct({ ${inline}: text })
${
    [...functions("N", named, uses[0]), ...functions("I", inline, uses[1])]
      .join("\n")
  }
`;
}

/** A module with a named and an inline type of a required prototype field. */
function fieldsProgram(random: Random): Program {
  const named = randomPick(random, FIELDS);
  const inline = randomPick(random, FIELDS);
  const namedUse = randomPick(random, SUBSETS);
  const inlineUse = randomPick(random, SUBSETS);
  const calls = (
    suffix: "N" | "I",
    field: string,
    m: string,
    [decode, encode, make]: Directions,
  ) =>
    [
      decode ? run(`${m}.dec${suffix}({ ${field}: "x" })`) : "",
      encode ? run(`${m}.enc${suffix}({ ${field}: "y" })`) : "",
      make ? run(`${m}.mk${suffix}()`) : "",
    ].filter((text) => text !== "");
  const values = (field: string, [decode, encode, make]: Directions) => [
    ...(decode ? [{ [field]: "x" }] : []),
    ...(encode ? [{ [field]: "y" }] : []),
    ...(make ? [{ [field]: "z" }] : []),
  ];
  return {
    variant: `fields ${named} and ${inline}`,
    source: fieldsSource(named, inline, [namedUse, inlineUse]),
    baseline: fieldsSource(named, inline, [DECODE_ONLY, DECODE_ONLY]),
    call: (m) =>
      `[${
        [
          ...calls("N", named, m, namedUse),
          ...calls("I", inline, m, inlineUse),
        ].join(", ")
      }]`,
    expected: [...values(named, namedUse), ...values(inline, inlineUse)],
    outcome: `${namedUse.filter(Boolean).length} named, ${
      inlineUse.filter(Boolean).length
    } inline`,
  };
}

/** The names of the `$fields` helper functions of an emitted module, in order. */
function fieldHelpers(text: string): string[] {
  return [...text.matchAll(/^function (\$fields(?:\$\d+)?)\(/gm)].map((m) =>
    m[1]
  );
}

const L3_SEEDS = [8] as const;
const L3_PROGRAMS = 14;

/** The literal counts of each outcome of the programs of one L3 seed. */
const L3_OUTCOMES: Readonly<Record<number, Record<string, number>>> = {
  8: {
    "1 named, 1 inline": 1,
    "1 named, 2 inline": 3,
    "1 named, 3 inline": 4,
    "2 named, 1 inline": 4,
    "2 named, 2 inline": 1,
    "3 named, 2 inline": 1,
  },
};

for (const seed of L3_SEEDS) {
  Deno.test(`BP2-34.L3: seed ${seed} the $fields helpers do not depend on the directions, and the text is a deno fmt fixed point`, async () => {
    const programs = programsOf([fieldsProgram], seed, L3_PROGRAMS);
    assertEquals(programs.length, 14);
    const ran = await runPrograms(programs, "effektive-names-l3-");
    assertValues(seed, programs, ran);
    assertEquals(counts(programs.map((p) => p.outcome)), L3_OUTCOMES[seed]);
    const baselines = build(
      programs.map((p) => ({ ...p, source: p.baseline ?? p.source })),
    ).texts;
    ran.texts.forEach((text, i) => {
      assert(
        fieldHelpers(text).length > 0,
        `seed ${seed}, step ${i}: no helper`,
      );
      assertEquals(
        fieldHelpers(text),
        fieldHelpers(baselines[i]),
        `seed ${seed}, step ${i} (${
          programs[i].variant
        }): the directions change the helpers of:\n${text}`,
      );
    });
    await withTempDir("effektive-names-l3-fmt-", async (dir) => {
      ran.texts.forEach((text, i) =>
        Deno.writeTextFileSync(`${dir}/m${i}.ts`, text)
      );
      const fmt = await deno(dir, [
        "fmt",
        "--check",
        ...ran.texts.map((_, i) => `m${i}.ts`),
      ]);
      assertEquals(
        fmt.code,
        0,
        `seed ${seed}: deno fmt --check:\n${fmt.stderr}`,
      );
    });
  });
}

// ------------------------------------------------------------------ L4 names

const PREFIXES: readonly string[] = ["", "-", "--", "_", "-_", "a-"];
const STEMS: readonly string[] = [
  "main",
  "x1",
  "b-c",
  "long-name-with-hyphens",
];

/** An `HostIo` of the real file system that records what the command prints. */
function recordingIo(): {
  readonly io: HostIo;
  readonly out: string[];
  readonly err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  const io: HostIo = {
    ...denoIo(),
    stdout: (text) => {
      out.push(text);
      return undefined;
    },
    stderr: (text) => {
      err.push(text);
      return undefined;
    },
  };
  return { io, out, err };
}

const L4_SEEDS = [9] as const;
const L4_FILES = 30;

for (const seed of L4_SEEDS) {
  Deno.test(`BP2-34.L4: seed ${seed} each file name that check accepts passes build --tsc`, async () => {
    const random = makeRandom(seed);
    const names = [
      ...new Set(
        Array.from(
          { length: L4_FILES },
          () => `${randomPick(random, PREFIXES)}${randomPick(random, STEMS)}`,
        ),
      ),
    ].sort();
    assertEquals(names.length, 16, names.join(", "));
    const source = (i: number) =>
      `type Int = int\nexport const main = (): Int => ${i}\n`;
    const verdicts = names.map((name, i) => {
      const checked = checkProject(
        memoryHost({ "effektive.json": "{}", [`${name}.eff`]: source(i) }),
        "",
        [`${name}.eff`],
      );
      assert(checked.ok, `${name}: ${JSON.stringify(checked)}`);
      return checked.value.diagnostics.length === 0 ? "accepted" : "rejected";
    });
    assertEquals(counts(verdicts), { accepted: 16 });
    await withTempDir("effektive-names-l4-", async (dir) => {
      Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
      names.forEach((name, i) =>
        Deno.writeTextFileSync(`${dir}/${name}.eff`, source(i))
      );
      const checked = recordingIo();
      assertEquals(
        await main(["check", dir], checked.io),
        0,
        checked.err.join(""),
      );
      assertEquals(checked.err.join(""), "16 modules, 0 diagnostics\n");
      const built = recordingIo();
      const code = await main(["build", dir, "--tsc"], built.io);
      assertEquals(
        code,
        0,
        `seed ${seed}: build --tsc failed for ${names.join(", ")}:\n${
          built.out.join("")
        }${built.err.join("")}`,
      );
      assertEquals(built.out.join(""), "");
      assertEquals(
        built.err.join(""),
        "16 modules, 0 diagnostics, wrote 32 files\n",
      );
    });
  });
}

// ------------------------------------------------------------------ L5 any

/** The count of `any` keyword type nodes in a TypeScript text. */
function anyKeywords(name: string, text: string): number {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  let found = 0;
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) found++;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

Deno.test("BP2-34.L5: the reader finds an any keyword type node in text that has one", () => {
  assertEquals(
    anyKeywords(
      "t.ts",
      "const x: any = 1;\nfunction f(a: any[]): Array<any> { return a; }\n",
    ),
    3,
  );
  assertEquals(
    anyKeywords("t.ts", "const x: unknown = 1;\nconst y = 2 as unknown;\n"),
    0,
  );
});

Deno.test("BP2-34.L5: the emitted text of the programs of L1, L2, and L3 has no any keyword type node", () => {
  const groups = [
    ...L1_SEEDS.map((seed) => programsOf(L1_MAKERS, seed, 2)),
    ...L2_SEEDS.map((seed) =>
      namePrograms(seed).filter((p) => verdict(p) === "accepted")
    ),
    ...L3_SEEDS.map((seed) => programsOf([fieldsProgram], seed, L3_PROGRAMS)),
  ];
  const texts = groups.flatMap((programs) => build(programs).texts);
  assertEquals(texts.length, 422);
  texts.forEach((text, i) => {
    assertEquals(anyKeywords(`m${i}.ts`, text), 0, `text ${i}:\n${text}`);
  });
});
