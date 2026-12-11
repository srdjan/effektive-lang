// A property test of the emitted runtime helpers. For each seed, one program
// and one subprocess run seeded cases through `int` and `Duration` arithmetic,
// the rounding builtins, `at`, `sort`, and a host layer with data results.
//
// L1: `+`, `-`, `*`, unary minus, `Duration` arithmetic, and the rounding
// builtins equal a BigInt model near the safe limits. An unsafe result throws
// "int overflow", `Duration / 0` throws "division by zero", and no result is
// `-0`. `div` and `%` on `int` are in `division_property_slow_test.ts`.
// L2: `at` follows the index rule of its helper, `sort` orders numbers with NaN
// and strings by code unit and keeps equal keys in input order, and a key
// function reads each element once.
// L3: a host layer result fits its type exactly when the checked boundary
// accepts it, `Schema.is` agrees, and a rejection is a `TypeError` that names
// the method.

import { assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { build, withTemporary } from "./emit_slow_helpers.ts";
import { runScript } from "./process_helpers.ts";
import {
  type Random,
  randomBelow,
  randomBetween,
  randomChance,
  randomPick,
  randomSafeInteger,
  randomText,
} from "./support/random_values.ts";

const SEEDS = [3, 17, 31, 59] as const;
const LIMIT = Number.MAX_SAFE_INTEGER;
const BIG_LIMIT = BigInt(LIMIT);

const PROGRAM = `type Int = int
type NonZero = int where (n) => n !== 0
type Num = number
type Text = string
type Maybe = unknown
type Maybes = Maybe[]
type Nums = Num[]
type Texts = Text[]
type NRow = { v: Num, id: Int }
type NRows = NRow[]
type SRow = { s: Text, id: Int }
type SRows = SRow[]
export type Count = int
export tagged type Row = { id: Text, n: Count }
export tagged type Gap = { id: Text }
export type Entry = Row | Gap
type Entries = Entry[]

export service Store {
  get(): Entry
  list(): Entry[]
}

export const add = (a: Int, b: Int): Int => a + b
export const sub = (a: Int, b: Int): Int => a - b
export const mul = (a: Int, b: Int): Int => Int(a * b)
export const neg = (a: Int): Int => -a
export const dadd = (a: Duration, b: Duration): Duration => a + b
export const dsub = (a: Duration, b: Duration): Duration => a - b
export const dmul = (a: Duration, n: Int): Duration => a * n
export const imul = (n: Int, a: Duration): Duration => n * a
export const ddiv = (a: Duration, n: NonZero): Duration => a / n
export const near = (x: Num): Int => round(x)
export const whole = (x: Num): Int => trunc(x)
export const down = (x: Num): Int => floor(x)
export const up = (x: Num): Int => ceil(x)
export const item = (xs: Maybes, i: Int): Option<Maybe> => at(xs, i)
export const sortNums = (xs: Nums): Nums => sort(xs)
export const sortTexts = (xs: Texts): Texts => sort(xs)
export const byNum = (rows: NRows): NRows => sort(rows, (r) => r.v)
export const byText = (rows: SRows): SRows => sort(rows, (r) => r.s)
export const get = (): Entry with Store.get ~> Store.get()
export const list = (): Entries with Store.list ~> Store.list()
`;

const HOST_MODULE = `import { Effect, Layer } from "effect";
import { Store } from "./main.ts";

export const state: { get: unknown; list: unknown } = { get: 0, list: [] };

export const StoreLive = Layer.succeed(Store)({
  get: () => Effect.succeed(state.get as never),
  list: () => Effect.succeed(state.list as never),
});
`;

/** The script of the subprocess, with the cases of the plan as a literal. */
const script = (plan: unknown): string => `
import { Cause, Effect, Exit, Option, Schema } from "effect";
import * as M from "./main.ts";
import { Entry, Gap, Row } from "./main.ts";
import { state, StoreLive } from "./host.ts";

type Slot = readonly ["s" | "n" | "null", string];
type Spec =
  | { readonly kind: "made-row" | "made-gap" | "null" | "undefined" | "array" | "text" }
  | { readonly kind: "object"; readonly fields: Record<string, Slot> };
interface Input {
  readonly arithmetic: readonly (readonly [string, string, string])[];
  readonly at: readonly (readonly [readonly (number | null)[], string])[];
  readonly plain: readonly (readonly [readonly string[], readonly string[]])[];
  readonly keyed: readonly (readonly [readonly string[], readonly string[]])[];
  readonly host: readonly { readonly method: string; readonly specs: readonly Spec[] }[];
}
const input: Input = ${JSON.stringify(plan)};

const parse = (s: string): number => Number(s);
const show = (x: number): number | string =>
  Object.is(x, -0) ? "-0" : Number.isFinite(x) ? x : String(x);
const attempt = (run: () => number): number | string => {
  try {
    return show(run());
  } catch (e) {
    return e instanceof RangeError ? e.message : "other";
  }
};
const binary: Record<string, (a: number, b: number) => number> = {
  add: M.add, sub: M.sub, mul: M.mul, dadd: M.dadd, dsub: M.dsub,
  dmul: M.dmul, imul: M.imul, ddiv: M.ddiv,
};
const unary: Record<string, (a: number) => number> = {
  neg: M.neg, near: M.near, whole: M.whole, down: M.down, up: M.up,
};
const arithmetic = input.arithmetic.map(([op, a, b]) => {
  const one = unary[op];
  const two = binary[op];
  if (one !== undefined) return attempt(() => one(parse(a)));
  if (two !== undefined) return attempt(() => two(parse(a), parse(b)));
  return "no operation";
});

const at = input.at.map(([xs, i]) => {
  const found = M.item([...xs], parse(i));
  return Option.isSome(found)
    ? { some: true, value: found.value === undefined ? "undefined" : found.value }
    : { some: false };
});

const plain = input.plain.map(([nums, texts]) => {
  const copy = nums.map(parse);
  return {
    nums: M.sortNums(copy).map(show),
    numsAfter: copy.map(show),
    texts: M.sortTexts([...texts]),
  };
});

const bump = (reads: number[], id: number): void => {
  reads[id] = (reads[id] ?? 0) + 1;
};
const keyed = input.keyed.map(([nums, texts]) => {
  const numReads = nums.map(() => 0);
  const textReads = texts.map(() => 0);
  const byNum = M.byNum(nums.map((v, id) => ({
    get v() { bump(numReads, id); return parse(v); },
    id,
  })));
  const byText = M.byText(texts.map((s, id) => ({
    get s() { bump(textReads, id); return s; },
    id,
  })));
  return {
    byNum: byNum.map((r) => r.id),
    byText: byText.map((r) => r.id),
    numReads,
    textReads,
  };
});

const slot = ([kind, text]: Slot): unknown =>
  kind === "s" ? text : kind === "n" ? Number(text) : null;
const makeValue = (spec: Spec): unknown => {
  switch (spec.kind) {
    case "made-row": return Row.make({ id: "r", n: 4 });
    case "made-gap": return Gap.make({ id: "g" });
    case "null": return null;
    case "undefined": return undefined;
    case "array": return [];
    case "text": return "main#Row";
    case "object":
      return Object.fromEntries(
        Object.entries(spec.fields).map(([key, value]) => [key, slot(value)]),
      );
  }
};
const isEntry = Schema.is(Entry);
const host = [];
for (const { method, specs } of input.host) {
  const values = specs.map(makeValue);
  state.get = values[0];
  state.list = values;
  const exit: Exit.Exit<unknown> = method === "get"
    ? await Effect.runPromiseExit(M.get().pipe(Effect.provide(StoreLive)))
    : await Effect.runPromiseExit(M.list().pipe(Effect.provide(StoreLive)));
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (typeof v === "object" && v !== null) {
      const r = v as Record<string, unknown>;
      if (r._tag === "main#Row") return { _tag: r._tag, id: r.id, n: r.n };
      if (r._tag === "main#Gap") return { _tag: r._tag, id: r.id };
    }
    return v;
  };
  const expected = method === "get" ? state.get : state.list;
  const result = Exit.isSuccess(exit)
    ? {
      ok: true,
      equal: JSON.stringify(exit.value) === JSON.stringify(strip(expected)),
      frozen: typeof exit.value === "object" && exit.value !== null
        ? Object.isFrozen(exit.value)
        : true,
      unaliased: typeof exit.value === "object" && exit.value !== null
        ? exit.value !== expected
        : true,
    }
    : (() => {
      const error = Cause.squash(exit.cause);
      return {
        ok: false,
        typeError: error instanceof TypeError,
        message: error instanceof Error ? error.message : "no message",
      };
    })();
  host.push({ result, is: method === "get" ? isEntry(values[0]) : values.every(isEntry) });
}
console.log(JSON.stringify({ arithmetic, at, plain, keyed, host }));
`;

// ------------------------------------------------------------------ cases

type Slot = readonly ["s" | "n" | "null", string];
type Spec =
  | {
    readonly kind:
      | "made-row"
      | "made-gap"
      | "null"
      | "undefined"
      | "array"
      | "text";
  }
  | { readonly kind: "object"; readonly fields: Record<string, Slot> };
type Method = "get" | "list";
interface HostCase {
  readonly method: Method;
  readonly specs: readonly Spec[];
}
type ArithCase = readonly [string, string, string];

interface Plan {
  readonly arithmetic: readonly ArithCase[];
  readonly at: readonly (readonly [readonly (number | null)[], string])[];
  readonly plain: readonly (readonly [readonly string[], readonly string[]])[];
  readonly keyed: readonly (readonly [readonly string[], readonly string[]])[];
  readonly host: readonly HostCase[];
}

/** A number as text, so that `-0`, NaN, and the infinities survive JSON. */
function encode(x: number): string {
  return Object.is(x, -0) ? "-0" : String(x);
}

const BINARY_OPS = [
  "add",
  "sub",
  "mul",
  "dadd",
  "dsub",
  "dmul",
  "imul",
  "ddiv",
];
const UNARY_OPS = ["neg"];
const ROUND_OPS = ["near", "whole", "down", "up"];
const DURATION_OPS = ["dadd", "dsub", "dmul", "imul", "ddiv"];

/** An operand near the safe limits, near zero, or near a power of two. */
function operand(random: Random): number {
  const draw = randomBelow(random, 6);
  if (draw === 0) return randomBetween(random, -3, 3);
  if (draw === 1) {
    return randomPick(random, [1, -1]) * (LIMIT - randomBelow(random, 4));
  }
  if (draw === 2) return randomBetween(random, -1000, 1000);
  return randomSafeInteger(random);
}

/** The operand pairs that bring `-0` and the limits. */
const ARITHMETIC_EDGES: readonly (readonly [string, number, number])[] = [
  ["mul", 0, -5],
  ["mul", -5, 0],
  ["imul", 0, -5],
  ["dmul", 0, -5],
  ["ddiv", 0, -5],
  ["ddiv", 0, 5],
  ["ddiv", LIMIT, -1],
  ["ddiv", -LIMIT, 7],
  ["ddiv", -1, LIMIT],
  ["neg", 0, 0],
  ["add", LIMIT, 1],
  ["add", -LIMIT, -1],
  ["sub", -LIMIT, 1],
  ["sub", LIMIT, -1],
  ["dadd", LIMIT, LIMIT],
  ["dsub", -LIMIT, LIMIT],
  ["mul", 94906267, 94906267],
  ["mul", 94906265, 94906265],
  ["dmul", LIMIT, 2],
  ["neg", -LIMIT, 0],
];

/** The inputs of the rounding builtins that sit on a half, a limit, or a non-number. */
const ROUND_EDGES: readonly number[] = [
  0.5,
  -0.5,
  1.5,
  2.5,
  -2.5,
  0.49999999999999994,
  -0.49999999999999994,
  -0.4,
  -0,
  4503599627370497,
  -4503599627370497,
  LIMIT,
  -LIMIT,
  LIMIT + 1,
  -LIMIT - 1,
  1e300,
  NaN,
  Infinity,
  -Infinity,
];

function roundInput(random: Random): number {
  const draw = randomBelow(random, 4);
  if (draw === 0) return randomBetween(random, -9, 9) + 0.5;
  if (draw === 1) return (random() - 0.5) * 10 ** randomBelow(random, 18);
  if (draw === 2) return randomSafeInteger(random) + (random() < 0.5 ? 0.5 : 0);
  return (random() - 0.5) * 4;
}

const NUMBER_POOL = [
  "NaN",
  "NaN",
  "-3",
  "-1",
  "0",
  "0",
  "1",
  "2",
  "10",
  "Infinity",
  "-Infinity",
  "1e21",
];

function arrayOf<T>(random: Random, maxLength: number, item: () => T): T[] {
  return Array.from({ length: randomBelow(random, maxLength + 1) }, item);
}

function atCase(random: Random): readonly [(number | null)[], string] {
  const xs = arrayOf(
    random,
    5,
    () => randomChance(random, 0.3) ? null : randomBetween(random, -5, 5),
  );
  const index = randomChance(random, 0.7)
    ? randomBetween(random, -2, xs.length + 1)
    : randomPick(random, [
      -0.5,
      0.5,
      1.5,
      xs.length - 0.5,
      NaN,
      Infinity,
      -Infinity,
    ]);
  return [xs, encode(index)];
}

const TAGS: readonly (Slot | undefined)[] = [
  ["s", "main#Row"],
  ["s", "main#Row"],
  ["s", "main#Row"],
  ["s", "main#Gap"],
  ["s", "main#Gap"],
  ["s", "main#Gap"],
  ["s", "main#Other"],
  ["n", "7"],
  ["null", ""],
  undefined,
];
const IDS: readonly (Slot | undefined)[] = [
  ["s", "a"],
  ["s", "a"],
  ["s", "a"],
  ["s", "a"],
  ["s", ""],
  ["n", "5"],
  ["null", ""],
  undefined,
];
const COUNTS: readonly (Slot | undefined)[] = [
  ["n", "1"],
  ["n", "1"],
  ["n", "1"],
  ["n", "0"],
  ["n", "-3"],
  ["n", "1.5"],
  ["n", "NaN"],
  ["n", "9007199254740992"],
  ["n", "Infinity"],
  ["s", "1"],
  undefined,
];

function specOf(random: Random): Spec {
  if (randomChance(random, 0.25)) {
    return {
      kind: randomPick(
        random,
        [
          "made-row",
          "made-gap",
          "null",
          "undefined",
          "array",
          "text",
        ] as const,
      ),
    };
  }
  const fields: Record<string, Slot> = {};
  const slots = {
    _tag: randomPick(random, TAGS),
    id: randomPick(random, IDS),
    n: randomPick(random, COUNTS),
  };
  for (const [key, value] of Object.entries(slots)) {
    if (value !== undefined) fields[key] = value;
  }
  return { kind: "object", fields };
}

function hostCase(random: Random): HostCase {
  const method = randomPick(random, ["get", "list"] as const);
  const length = method === "get" ? 1 : randomBelow(random, 4);
  return {
    method,
    specs: Array.from({ length }, () => specOf(random)),
  };
}

function planOf(seed: number): Plan {
  const random = makeRandom(seed);
  const operations = [...BINARY_OPS, ...UNARY_OPS];
  const arithmetic: ArithCase[] = [
    ...ARITHMETIC_EDGES.map((
      [op, a, b],
    ) => [op, encode(a), encode(b)] as const),
    ...Array.from({ length: 90 }, () => {
      const op = randomPick(random, operations);
      const a = operand(random);
      const b = operand(random);
      return [op, encode(a), encode(op === "ddiv" && b === 0 ? 1 : b)] as const;
    }),
    ...ROUND_EDGES.flatMap((x) =>
      ROUND_OPS.map((op) => [op, encode(x), "0"] as const)
    ),
    ...Array.from({ length: 40 }, () => {
      const op = randomPick(random, ROUND_OPS);
      return [op, encode(roundInput(random)), "0"] as const;
    }),
  ];
  const texts = Array.from({ length: 4 }, () => randomText(random, 4));
  return {
    arithmetic,
    at: Array.from({ length: 40 }, () => atCase(random)),
    plain: Array.from({ length: 25 }, () =>
      [
        arrayOf(random, 8, () => randomPick(random, NUMBER_POOL)),
        arrayOf(random, 8, () => randomPick(random, texts)),
      ] as const),
    keyed: Array.from({ length: 25 }, () =>
      [
        arrayOf(random, 8, () => randomPick(random, NUMBER_POOL)),
        arrayOf(random, 8, () => randomPick(random, texts)),
      ] as const),
    host: Array.from({ length: 40 }, () => hostCase(random)),
  };
}

// ------------------------------------------------------------------ models

/** The result of a BigInt value as the emitted `$int` gives it. */
function intResult(r: bigint): number | string {
  return r > BIG_LIMIT || r < -BIG_LIMIT ? "int overflow" : Number(r);
}

/** The BigInt model of an arithmetic operation. */
function arithmeticModel(
  op: string,
  a: bigint,
  b: bigint,
): number | string {
  switch (op) {
    case "add":
    case "dadd":
      return intResult(a + b);
    case "sub":
    case "dsub":
      return intResult(a - b);
    case "mul":
    case "dmul":
    case "imul":
      return intResult(a * b);
    case "neg":
      return intResult(-a);
    case "ddiv":
      return b === 0n ? "division by zero" : intResult(a / b);
    default:
      throw new Error(`no model for ${op}`);
  }
}

/**
 * The exact model of a rounding builtin: the whole part and the fraction of
 * `|x|` are exact in a double, so no sum of doubles rounds the half.
 */
function roundingModel(op: string, x: number): number | string {
  if (!Number.isFinite(x)) return "int overflow";
  const magnitude = Math.abs(x);
  const whole = BigInt(Math.floor(magnitude));
  const fraction = magnitude - Math.floor(magnitude);
  const negative = x < 0;
  switch (op) {
    case "whole":
      return intResult(negative ? -whole : whole);
    case "down":
      return intResult(
        negative ? -(fraction > 0 ? whole + 1n : whole) : whole,
      );
    case "up":
      return intResult(negative ? -whole : fraction > 0 ? whole + 1n : whole);
    case "near": {
      const half = fraction >= 0.5 ? whole + 1n : whole;
      return intResult(negative ? -half : half);
    }
    default:
      throw new Error(`no model for ${op}`);
  }
}

function expectedArithmetic(op: string, a: string, b: string): number | string {
  return ROUND_OPS.includes(op)
    ? roundingModel(op, Number(a))
    : arithmeticModel(op, BigInt(a), BigInt(b));
}

/** A stable insertion sort, as the model of `sort`: an item goes after each equal item. */
function stableSorted<T>(
  items: readonly T[],
  less: (a: T, b: T) => boolean,
): T[] {
  const out: T[] = [];
  for (const item of items) {
    let at = out.length;
    while (at > 0 && less(item, out[at - 1])) at--;
    out.splice(at, 0, item);
  }
  return out;
}

/** NaN sorts after every number, and two NaN are equal. */
function lessNumber(a: number, b: number): boolean {
  return !Number.isNaN(a) && (Number.isNaN(b) || a < b);
}

function isUnitSlot(slot: Slot | undefined, kind: "s" | "n"): boolean {
  return slot !== undefined && slot[0] === kind;
}

/** Whether a generated host value fits `Row | Gap`. */
function fitsEntry(spec: Spec): boolean {
  if (spec.kind === "made-row" || spec.kind === "made-gap") return true;
  if (spec.kind !== "object") return false;
  const { _tag, id, n } = spec.fields;
  const idFits = isUnitSlot(id, "s");
  const countFits = isUnitSlot(n, "n") && Number.isSafeInteger(Number(n[1]));
  return (_tag?.[1] === "main#Row" && _tag[0] === "s" && idFits &&
    countFits) ||
    (_tag?.[1] === "main#Gap" && _tag[0] === "s" && idFits);
}

// ------------------------------------------------------------------ results

interface HostResult {
  readonly result: {
    readonly ok: boolean;
    readonly equal?: boolean;
    readonly frozen?: boolean;
    readonly unaliased?: boolean;
    readonly typeError?: boolean;
    readonly message?: string;
  };
  readonly is: boolean;
}

interface Outcome {
  readonly arithmetic: readonly (number | string)[];
  readonly at: readonly { readonly some: boolean; readonly value?: unknown }[];
  readonly plain: readonly {
    readonly nums: readonly (number | string)[];
    readonly numsAfter: readonly (number | string)[];
    readonly texts: readonly string[];
  }[];
  readonly keyed: readonly {
    readonly byNum: readonly number[];
    readonly byText: readonly number[];
    readonly numReads: readonly number[];
    readonly textReads: readonly number[];
  }[];
  readonly host: readonly HostResult[];
}

interface Run {
  readonly plan: Plan;
  readonly outcome: Outcome;
}

/** One build and one subprocess for a seed, shared by the tests of the laws. */
const runs = new Map<number, Promise<Run>>();
function runOf(seed: number): Promise<Run> {
  const known = runs.get(seed);
  if (known !== undefined) return known;
  const plan = planOf(seed);
  const started = withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(`${dir}/main.eff`, PROGRAM);
    Deno.writeTextFileSync(`${dir}/host.ts`, HOST_MODULE);
    build(dir, ["main.eff"]);
    const outcome = await runScript(dir, script(plan));
    return { plan, outcome: outcome as Outcome };
  });
  runs.set(seed, started);
  return started;
}

// ------------------------------------------------------------------ expectations

type AtResult = { readonly some: boolean; readonly value?: unknown };

/** The rule of `$at`: `Some(xs[i])` for `0 <= i < length`, else `None`. */
function expectedAt(xs: readonly (number | null)[], encoded: string): AtResult {
  const index = Number(encoded);
  if (!(index >= 0 && index < xs.length)) return { some: false };
  return {
    some: true,
    value: Number.isInteger(index) ? xs[index] : "undefined",
  };
}

const showNumber = (x: number): number | string =>
  Number.isFinite(x) ? x : String(x);

function expectedKeyedIds(
  keys: readonly string[],
  less: (a: string, b: string) => boolean,
): number[] {
  return stableSorted(
    keys.map((_, id) => id),
    (a, b) => less(keys[a], keys[b]),
  );
}

const lessText = (a: string, b: string): boolean => a < b;
const lessEncoded = (a: string, b: string): boolean =>
  lessNumber(Number(a), Number(b));

function hostFits(method: Method, specs: readonly Spec[]): boolean {
  return method === "get" ? fitsEntry(specs[0]) : specs.every(fitsEntry);
}

// ------------------------------------------------------------------ the laws

for (const seed of SEEDS) {
  Deno.test(`BP2-30.L1: seed ${seed}: arithmetic and rounding equal the BigInt model`, async () => {
    const { plan, outcome } = await runOf(seed);
    assertEquals(outcome.arithmetic.length, plan.arithmetic.length);
    const failures = plan.arithmetic.flatMap(([op, a, b], step) => {
      const expected = expectedArithmetic(op, a, b);
      const actual = outcome.arithmetic[step];
      return Object.is(actual, expected) ? [] : [
        `seed ${seed} step ${step}: ${op}(${a}, ${b}) is ${actual}, not ${expected}`,
      ];
    });
    assertEquals(failures, []);
  });
}

for (const seed of SEEDS) {
  Deno.test(`BP2-30.L2: seed ${seed}: at, sort, and the key reads follow their rules`, async () => {
    const { plan, outcome } = await runOf(seed);
    const failures: string[] = [];
    const check = (step: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(
          `seed ${seed} ${step}: ${JSON.stringify(actual)}, not ${
            JSON.stringify(expected)
          }`,
        );
      }
    };
    plan.at.forEach(([xs, encoded], step) => {
      check(
        `at step ${step} at(${JSON.stringify(xs)}, ${encoded})`,
        outcome.at[step],
        expectedAt(xs, encoded),
      );
    });
    plan.plain.forEach(([nums, texts], step) => {
      const actual = outcome.plain[step];
      const input = nums.map(Number).map(showNumber);
      check(
        `plain step ${step} nums`,
        actual.nums,
        stableSorted(nums.map(Number), lessNumber).map(showNumber),
      );
      check(`plain step ${step} argument`, actual.numsAfter, input);
      check(
        `plain step ${step} texts`,
        actual.texts,
        stableSorted(texts, lessText),
      );
    });
    plan.keyed.forEach(([nums, texts], step) => {
      const actual = outcome.keyed[step];
      check(
        `keyed step ${step} nums`,
        actual.byNum,
        expectedKeyedIds(nums, lessEncoded),
      );
      check(
        `keyed step ${step} texts`,
        actual.byText,
        expectedKeyedIds(texts, lessText),
      );
      check(
        `keyed step ${step} number reads`,
        actual.numReads,
        nums.map(() => 1),
      );
      check(
        `keyed step ${step} text reads`,
        actual.textReads,
        texts.map(() => 1),
      );
    });
    assertEquals(failures, []);
  });
}

for (const seed of SEEDS) {
  Deno.test(`BP2-30.L3: seed ${seed}: the host boundary accepts what Schema.is accepts`, async () => {
    const { plan, outcome } = await runOf(seed);
    const failures = plan.host.flatMap(({ method, specs }, step) => {
      const fits = hostFits(method, specs);
      const { result, is } = outcome.host[step];
      const message = result.message ?? "";
      const found: string[] = [];
      if (is !== fits) found.push(`Schema.is gave ${is}, the model ${fits}`);
      if (result.ok !== fits) found.push(`the boundary gave ok ${result.ok}`);
      if (fits && result.equal !== true) found.push("the value changed");
      if (fits && result.frozen !== true) found.push("the value is not frozen");
      if (fits && result.unaliased !== true) {
        found.push("the value remained aliased to host memory");
      }
      if (!fits && result.typeError !== true) {
        found.push("the defect is no TypeError");
      }
      if (
        !fits &&
        !message.startsWith(
          `host value of Store.${method} does not match its type: `,
        )
      ) {
        found.push(`the message is ${message}`);
      }
      if (message.includes("\n")) found.push("the message has a line break");
      return found.map((text) =>
        `seed ${seed} step ${step} (${method}, ${
          JSON.stringify(specs)
        }): ${text}`
      );
    });
    assertEquals(failures, []);
  });
}

// ------------------------------------------------------------------ outcome counts

/** The plans of all seeds, in seed order. */
async function allRuns(): Promise<Run[]> {
  return await Promise.all(SEEDS.map(runOf));
}

Deno.test("BP2-30.L1: each outcome occurs a literal number of times", async () => {
  const plans = (await allRuns()).flatMap((run) => run.plan.arithmetic);
  const results = plans.map(([op, a, b]) => ({
    op,
    expected: expectedArithmetic(op, a, b),
  }));
  const rounding = results.filter((r) => ROUND_OPS.includes(r.op));
  const arithmetic = results.filter((r) => !ROUND_OPS.includes(r.op));
  const duration = arithmetic.filter((r) => DURATION_OPS.includes(r.op));
  const tally = (list: typeof results) => ({
    exact: list.filter((r) => typeof r.expected === "number").length,
    overflow: list.filter((r) => r.expected === "int overflow").length,
    zero: list.filter((r) => r.expected === 0).length,
  });
  assertEquals(tally(arithmetic), {
    exact: 347,
    overflow: 93,
    zero: 59,
  });
  assertEquals(tally(duration), {
    exact: 190,
    overflow: 48,
    zero: 46,
  });
  assertEquals(tally(rounding), {
    exact: 367,
    overflow: 97,
    zero: 83,
  });
});

Deno.test("BP2-30.L2: each outcome occurs a literal number of times", async () => {
  const runs = (await allRuns()).map((run) => run.plan);
  const at = runs.flatMap((plan) =>
    plan.at.map(([xs, i]) => ({
      xs,
      i: Number(i),
      expected: expectedAt(xs, i),
    }))
  );
  const plain = runs.flatMap((plan) => plan.plain);
  const keyed = runs.flatMap((plan) => plan.keyed);
  assertEquals({
    some: at.filter((c) => c.expected.some).length,
    none: at.filter((c) => !c.expected.some).length,
    nullElement: at.filter((c) =>
      c.expected.some && c.expected.value === null
    ).length,
    fractionalIndex:
      at.filter((c) => c.expected.some && !Number.isInteger(c.i)).length,
    nanNumbers: plain.filter(([nums]) => nums.includes("NaN")).length,
    textArrays: plain.filter(([, texts]) => texts.length > 1).length,
    equalKeys: keyed.filter(([nums, texts]) =>
      new Set(nums).size < nums.length && new Set(texts).size < texts.length
    ).length,
    keyedArrays: keyed.filter(([nums]) => nums.length > 1).length,
  }, {
    some: 62,
    none: 98,
    nullElement: 10,
    fractionalIndex: 23,
    nanNumbers: 41,
    textArrays: 72,
    equalKeys: 35,
    keyedArrays: 76,
  });
});

Deno.test("BP2-30.L3: each outcome occurs a literal number of times", async () => {
  const cases = (await allRuns()).flatMap((run) => run.plan.host);
  const accepted = cases.filter((c) => hostFits(c.method, c.specs));
  assertEquals({
    accepted: accepted.length,
    rejected: cases.length - accepted.length,
    get: cases.filter((c) => c.method === "get").length,
    list: cases.filter((c) => c.method === "list").length,
    emptyList: cases.filter((c) =>
      c.method === "list" && c.specs.length === 0
    ).length,
  }, { accepted: 44, rejected: 116, get: 82, list: 78, emptyList: 17 });
});
