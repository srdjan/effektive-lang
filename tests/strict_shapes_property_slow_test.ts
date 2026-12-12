// A property test of the shapes that the strict target check covers. Each seed
// builds one project of generated programs, one module for each program. One
// strict check and one run of the emitted project cover the whole seed. The
// seeds come from a literal table, and the tests assert literal counts.
//
// L1: a literal through `match`, a block, an effect, or a record field; a
//     handler of `try` with `catch` or `finally` at a literal type or a pure
//     function type; a pure function at an effect function slot (a record
//     field, an update, an array, a tuple, a collection callback); and a pure
//     job of an effect builtin pass the strict check and run to the value of
//     the source model (BP-R10, BP-O37, BP-A11, BP-A39, BP-N01, BP-N61,
//     BP-O24, IV-B42).
// L2: a `match` over a union-typed constant, and a pure or effect function at
//     a reference, fold, or stream position, run to the value of the source
//     model (BP-A15, BP-B25).
// L3: an effectful operand at each value position of a builtin gives the value
//     of its bind-first form. The test also checks that each prelude name has a
//     table row or an exemption with a reason (BP-N03, BP-N04).

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { PRELUDE_NAMES } from "../src/core/frontend.ts";
import { compileStrictTarget } from "./target_helpers.ts";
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
}

interface Ran {
  readonly programs: readonly Program[];
  readonly values: readonly unknown[];
}

const HEAD = `type Int = int
type Text = string
error E = { code: Int }
const risky = (n: Int): Int fails E ~> if (n > 0) { fail(E({ code: n })) } else { n }
`;

const STRINGS = ["a", "b", "c", "d", "e"] as const;

/** The call of an effect: the run of its value. */
const run = (expression: string): string =>
  `await Effect.runPromise(${expression})`;

/** The members of a literal type, in order, as source and as value. */
interface Literals {
  readonly type: string;
  readonly source: readonly string[];
  readonly value: readonly (string | number)[];
}

function literals(random: Random): Literals {
  if (randomChance(random, 0.5)) {
    const value = [...STRINGS].sort(() => random() - 0.5).slice(0, 3);
    return {
      type: value.map((s) => `"${s}"`).join(" | "),
      source: value.map((s) => `"${s}"`),
      value,
    };
  }
  const value = [1, 2, 3, 4, 5, 6, 7, 8, 9].sort(() => random() - 0.5).slice(
    0,
    3,
  );
  return {
    type: value.join(" | "),
    source: value.map(String),
    value,
  };
}

// ------------------------------------------------------------------ L1 shapes

type Maker = (random: Random) => Program;

/** A match, a block, an effect, or an effect with a failing arm at a literal type. */
function literalMatch(mode: "pure" | "block" | "effect" | "fails"): Maker {
  return (random) => {
    const lit = literals(random);
    const n = randomBetween(random, 0, mode === "fails" ? 1 : 2);
    const last = mode === "fails" ? "fail(E({ code: n }))" : lit.source[2];
    const arms = `match n { 0 => ${lit.source[0]}, 1 => ${
      lit.source[1]
    }, _ => ${last} }`;
    const body = mode === "pure"
      ? arms
      : mode === "block"
      ? `{ const m = n + 1\n  ${arms} }`
      : `{ sleep(1ms)\n  ${arms} }`;
    const fails = mode === "fails" ? " fails E" : "";
    return {
      variant: `literal match, ${mode}`,
      source: `${HEAD}type K = ${lit.type}
export const main = (n: Int): K${fails} ${
        mode === "pure" || mode === "block" ? "=>" : "~>"
      } ${body}
`,
      call: (m) =>
        mode === "pure" || mode === "block"
          ? `${m}.main(${n})`
          : run(`${m}.main(${n})`),
      expected: lit.value[n],
      outcome: `arm ${n}`,
    };
  };
}

/** A literal in a record field, through an effect. */
function literalRecord(random: Random): Program {
  const lit = literals(random);
  const n = randomBetween(random, 0, 1);
  return {
    variant: "literal record",
    source: `${HEAD}type K = ${lit.type}
type S = { kind: K }
export const main = (n: Int): S fails E ~>
  match n { 0 => ({ kind: ${lit.source[0]} }), 1 => ({ kind: ${
      lit.source[1]
    } }), _ => fail(E({ code: n })) }
`,
    call: (m) => run(`${m}.main(${n})`),
    expected: { kind: lit.value[n] },
    outcome: `arm ${n}`,
  };
}

/** A handler of `try` at a literal type, with `catch` or `finally`. */
function literalHandler(mode: "catch" | "finally"): Maker {
  return (random) => {
    const lit = literals(random);
    const n = mode === "finally" ? 0 : randomPick(random, [0, 3, 7]);
    const body = mode === "catch"
      ? `try { risky(n)\n  ${lit.source[0]} } catch { E(e) => ${
        lit.source[1]
      } }`
      : `try { risky(n)\n  ${lit.source[0]} } finally { sleep(1ms) }`;
    return {
      variant: `literal handler, ${mode}`,
      source: `${HEAD}type K = ${lit.type}
export const main = (n: Int): K ~> ${body}
`,
      call: (m) => run(`${m}.main(${n})`),
      expected: n > 0 ? lit.value[1] : lit.value[0],
      outcome: n > 0 ? "handler" : "body",
    };
  };
}

/** A handler of `try` at a pure function type. */
function functionHandler(random: Random): Program {
  const n = randomPick(random, [0, 4]);
  const [a, b, x] = [
    randomBetween(random, 1, 9),
    randomBetween(random, 10, 19),
    randomBetween(random, 20, 29),
  ];
  return {
    variant: "function handler",
    source: `${HEAD}export const main = (n: Int): (m: Int) => Int ~>
  try { risky(n)
    (m: Int) => m + ${a} } catch { E(e) => (m: Int) => m + ${b} }
`,
    call: (m) => `(${run(`${m}.main(${n})`)})(${x})`,
    expected: x + (n > 0 ? b : a),
    outcome: n > 0 ? "handler" : "body",
  };
}

/** A pure function at an effect function slot of a record, array, or tuple. */
function functionSlot(
  form: "record" | "update" | "array" | "tuple" | "field",
): Maker {
  return (random) => {
    const [a, b] = [
      randomBetween(random, 1, 9),
      randomBetween(random, 10, 19),
    ];
    const head = `${HEAD}type H = { run: () ~> Int }\n`;
    const slot = (source: string, call: (m: string) => string): Program => ({
      variant: `slot, ${form}`,
      source: head + source,
      call,
      expected: form === "update" ? b : a,
      outcome: form,
    });
    switch (form) {
      case "record":
        return slot(
          `export const main = (k: Int): H => {
  const run = (): Int => k + 1
  ({ run: run })
}
`,
          (m) => run(`${m}.main(${a - 1}).run()`),
        );
      case "update":
        return slot(
          `const make = (k: Int): H => ({ run: () => k })
export const main = (k: Int, j: Int): H => {
  const run = (): Int => j
  ({ ...make(k), run: run })
}
`,
          (m) => run(`${m}.main(${a}, ${b}).run()`),
        );
      case "array":
        return slot(
          `export const main = (k: Int): (() ~> Int)[] => [() => k]\n`,
          (m) => run(`first(${m}.main(${a}))()`),
        );
      case "tuple":
        return slot(
          `export const main = (k: Int): [() ~> Int, Int] => [() => k, 2]\n`,
          (m) => run(`${m}.main(${a})[0]()`),
        );
      case "field":
        return slot(
          `type Fs = { fs: (() ~> Int)[] }
export const main = (k: Int): Fs => ({ fs: [() => k] })
`,
          (m) => run(`first(${m}.main(${a}).fs)()`),
        );
    }
  };
}

/** A pure job at an effect builtin. */
function pureJob(builtin: "retry" | "repeat" | "uninterruptible" | "timeout") {
  return (random: Random): Program => {
    const a = randomBetween(random, 1, 9);
    const job = randomPick(random, [`${a}`, `plus(${a - 1})`]);
    const call = builtin === "retry"
      ? `retry(${job}, { times: 1 })`
      : builtin === "repeat"
      ? `repeat(${job}, { times: 1 })`
      : builtin === "timeout"
      ? `timeout(${job}, 1s)`
      : `uninterruptible(${job})`;
    const fails = builtin === "timeout" ? " fails TimeoutError" : "";
    return {
      variant: `pure job, ${builtin}`,
      source: `${HEAD}const plus = (n: Int): Int => n + 1
export const main = (): Int${fails} ~> ${call}
`,
      call: (m) => run(`${m}.main()`),
      expected: a,
      outcome: job.startsWith("plus") ? "named call" : "literal",
    };
  };
}

/** A pure function that a fold or map callback gives to an effect function. */
function callbackLift(
  form: "unannotated" | "annotated" | "named" | "effect" | "map",
): Maker {
  return (random) => {
    const [a, b] = [
      randomBetween(random, 1, 9),
      randomBetween(random, 10, 19),
    ];
    const head = `${HEAD}type EffFn = () ~> Int
const pureFn = (): Int => ${a}
const effFn = (): Int ~> { sleep(1ms)
  ${b} }
const stepFn = (_acc: EffFn, _x: EffFn): () => Int => pureFn
`;
    const [body, effect] = ((): [string, boolean] => {
      switch (form) {
        case "unannotated":
          return [`fold([effFn], effFn, (acc, _) => pureFn)`, false];
        case "annotated":
          return [`fold([effFn], effFn, (acc, _): EffFn => pureFn)`, false];
        case "named":
          return [`fold([effFn], effFn, stepFn)`, false];
        case "effect":
          return [
            `fold([effFn], effFn, (acc, _) ~> { sleep(1ms)\n  pureFn })`,
            true,
          ];
        case "map":
          return [`map([1, 2], (n): EffFn => pureFn)`, false];
      }
    })();
    const type = form === "map" ? "EffFn[]" : "EffFn";
    return {
      variant: `callback lift, ${form}`,
      source: `${head}export const main = (): ${type} ${
        effect ? "~>" : "=>"
      } ${body}\n`,
      call: (m) =>
        effect
          ? run(`(${run(`${m}.main()`)})()`)
          : form === "map"
          ? run(`first(${m}.main())()`)
          : run(`${m}.main()()`),
      expected: a,
      outcome: form,
    };
  };
}

const L1_MAKERS: readonly Maker[] = [
  literalMatch("pure"),
  literalMatch("block"),
  literalMatch("effect"),
  literalMatch("fails"),
  literalRecord,
  literalHandler("catch"),
  literalHandler("finally"),
  functionHandler,
  functionSlot("record"),
  functionSlot("update"),
  functionSlot("array"),
  functionSlot("tuple"),
  functionSlot("field"),
  pureJob("retry"),
  pureJob("repeat"),
  pureJob("uninterruptible"),
  pureJob("timeout"),
  callbackLift("unannotated"),
  callbackLift("annotated"),
  callbackLift("named"),
  callbackLift("effect"),
  callbackLift("map"),
];

// ------------------------------------------------------------------ the run

const RUN_HEAD = `import { Effect, Option, Stream } from "effect";
const first = <A>(xs: readonly A[]): A => {
  const x = xs[0];
  if (x === undefined) throw new Error("empty");
  return x;
};
`;

/** Compiles the programs as one project, runs it once, and returns the values. */
async function runPrograms(
  programs: readonly Program[],
  prefix: string,
): Promise<Ran> {
  const files: Record<string, string> = {};
  const names = programs.map((_, i) => `m${i}`);
  programs.forEach((p, i) => files[`${names[i]}.eff`] = p.source);
  const imports = names.map((n) => `import * as ${n} from "./${n}.ts";`);
  const statements = programs.map((p, i) => `out.push(${p.call(names[i])});`);
  const script = `${RUN_HEAD}${imports.join("\n")}
const out: unknown[] = [];
${statements.join("\n")}
console.log("RESULT " + JSON.stringify(out));
`;
  const output = await compileStrictTarget(
    files,
    names.map((n) => `${n}.eff`),
    script,
    prefix,
  ).catch((error: unknown) => {
    const modules = programs.map((p, i) => `${names[i]}: ${p.variant}`);
    throw new Error(`${String(error)}\n${modules.join("\n")}`);
  });
  const line = output.split("\n").find((l) => l.startsWith("RESULT "));
  assert(line !== undefined, output);
  const values = JSON.parse(line.slice("RESULT ".length));
  assert(Array.isArray(values), output);
  return { programs, values };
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
function assertValues(seed: number, ran: Ran): void {
  ran.programs.forEach((p, i) => {
    assertEquals(
      ran.values[i],
      p.expected,
      `seed ${seed}, step ${i} (${p.variant}):\n${p.source}`,
    );
  });
}

const L1_SEEDS = [11, 29] as const;
const L1_ROUNDS = 2;

/** The literal counts of each outcome of the programs of one L1 seed. */
const L1_OUTCOMES: Readonly<Record<number, Record<string, number>>> = {
  11: {
    "arm 0": 3,
    "arm 1": 6,
    "arm 2": 1,
    "named call": 5,
    annotated: 2,
    array: 2,
    body: 2,
    effect: 2,
    field: 2,
    handler: 4,
    literal: 3,
    map: 2,
    named: 2,
    record: 2,
    tuple: 2,
    unannotated: 2,
    update: 2,
  },
  29: {
    "arm 0": 3,
    "arm 1": 6,
    "arm 2": 1,
    "named call": 6,
    annotated: 2,
    array: 2,
    body: 4,
    effect: 2,
    field: 2,
    handler: 2,
    literal: 2,
    map: 2,
    named: 2,
    record: 2,
    tuple: 2,
    unannotated: 2,
    update: 2,
  },
};

for (const seed of L1_SEEDS) {
  Deno.test(`BP2-33.L1: seed ${seed} literal and function shapes pass the strict check and run to the model`, async () => {
    const programs = programsOf(L1_MAKERS, seed, L1_ROUNDS);
    assertEquals(programs.length, 44);
    const ran = await runPrograms(programs, "effektive-shapes-l1-");
    assertValues(seed, ran);
    assertEquals(counts(programs.map((p) => p.outcome)), L1_OUTCOMES[seed]);
  });
}

// ------------------------------------------------------------------ L2 shapes

/** A match over a constant of a union type. */
function unionMatch(form: "nominal" | "tagged" | "errors"): Maker {
  return (random) => {
    const first = randomChance(random, 0.5);
    const n = randomBetween(random, 1, 9);
    const word = randomPick(random, ["", "ab", "xyz", "hello"]);
    const types = {
      nominal: `export tagged type A = { n: Int }
export tagged type B = { s: Text }
export type U = A | B\n`,
      tagged:
        `export type U = { kind: "a", n: Int } | { kind: "b", s: Text }\n`,
      errors: `export error E1 = { code: Int }
export error E2 = { msg: Text }
export type U = E1 | E2\n`,
    }[form];
    const make = {
      nominal: first ? `A({ n: ${n} })` : `B({ s: "${word}" })`,
      tagged: first ? `{ kind: "a", n: ${n} }` : `{ kind: "b", s: "${word}" }`,
      errors: first ? `E1({ code: ${n} })` : `E2({ msg: "${word}" })`,
    }[form];
    const arms = {
      nominal: `A(a) => a.n, B(b) => len(b.s)`,
      tagged: `{ kind: "a", ...a } => a.n, { kind: "b", ...b } => len(b.s)`,
      errors: `E1(e) => e.code, E2(e) => len(e.msg)`,
    }[form];
    return {
      variant: `union match, ${form}`,
      source: `type Int = int
type Text = string
${types}export const main = (): Int => {
  const x: U = ${make}
  match x { ${arms} }
}
`,
      call: (m) => `${m}.main()`,
      expected: first ? n : word.length,
      outcome: first ? "first member" : "second member",
    };
  };
}

const FUNCTION_HEAD = `type Int = int
type EffFn = () ~> Int
type PureFn = () => Int
const pureFn = (): Int => A
const effFn = (): Int ~> { sleep(1ms)
  B }
const nextFn = (_f: EffFn): PureFn => pureFn
const mkPure = (): PureFn ~> { sleep(1ms)
  pureFn }
`;

type Position =
  | "setRef name"
  | "setRef closure"
  | "setRef effect"
  | "updateRef closure"
  | "updateRef named"
  | "updateRef effect"
  | "fold init"
  | "fold callback"
  | "unfold";

/** A pure or effectful function at a reference, fold, or stream position. */
function functionPosition(position: Position): Maker {
  return (random) => {
    const [a, b] = [
      randomBetween(random, 1, 9),
      randomBetween(random, 10, 19),
    ];
    const head = FUNCTION_HEAD.replace("A", String(a)).replace("B", String(b));
    const ref = (steps: string) =>
      `export const main = (): Int ~> {
  const r = makeRef(effFn)
${steps}
  const f = getRef(r)
  f()
}
`;
    const xs = (empty: boolean) =>
      `  const xs: EffFn[] = ${empty ? "[]" : "[effFn]"}\n`;
    const stream = (limit: number) =>
      `export const main = (): Stream<Int> =>
  unfold(effFn, (s) ~> {
    const x = s()
    if (x === ${limit}) { None } else {
      const p: [Int, PureFn] = [x, pureFn]
      Some(p)
    }
  })
`;
    const empty = randomChance(random, 0.5);
    const limit = randomPick(random, [a, b]);
    const [body, expected, outcome]: [string, unknown, string] = ((): [
      string,
      unknown,
      string,
    ] => {
      switch (position) {
        case "setRef name":
          return [ref("  setRef(r, pureFn)"), a, "pure value"];
        case "setRef closure":
          return [ref(`  setRef(r, () => ${a + 1})`), a + 1, "pure value"];
        case "setRef effect":
          return [ref("  setRef(r, mkPure())"), a, "effect value"];
        case "updateRef closure":
          return [ref("  updateRef(r, (_) => pureFn)"), a, "pure value"];
        case "updateRef named":
          return [ref("  updateRef(r, nextFn)"), a, "pure value"];
        case "updateRef effect":
          return [
            ref("  updateRef(r, (_) ~> { sleep(1ms)\n  pureFn })"),
            a,
            "effect value",
          ];
        case "fold init":
          return [
            `export const main = (): Int ~> {
${xs(empty)}  const f: EffFn = fold(xs, pureFn, (acc, _) => effFn)
  f()
}
`,
            empty ? a : b,
            empty ? "empty fold" : "one step",
          ];
        case "fold callback":
          return [
            `export const main = (): Int ~> {
${xs(empty)}  const f: EffFn = fold(xs, effFn, (acc, _) ~> { sleep(1ms)\n  pureFn })
  f()
}
`,
            empty ? b : a,
            empty ? "empty fold" : "one step",
          ];
        case "unfold":
          return [
            stream(limit),
            limit === b ? [] : [b],
            limit === b ? "empty stream" : "one element",
          ];
      }
    })();
    return {
      variant: `function position, ${position}`,
      source: head + body,
      call: (m) =>
        position === "unfold"
          ? `Array.from(await Effect.runPromise(Stream.runCollect(${m}.main())))`
          : run(`${m}.main()`),
      expected,
      outcome,
    };
  };
}

const L2_MAKERS: readonly Maker[] = [
  unionMatch("nominal"),
  unionMatch("tagged"),
  unionMatch("errors"),
  functionPosition("setRef name"),
  functionPosition("setRef closure"),
  functionPosition("setRef effect"),
  functionPosition("updateRef closure"),
  functionPosition("updateRef named"),
  functionPosition("updateRef effect"),
  functionPosition("fold init"),
  functionPosition("fold callback"),
  functionPosition("unfold"),
];

const L2_SEEDS = [7, 43] as const;
const L2_ROUNDS = 3;

const L2_OUTCOMES: Readonly<Record<number, Record<string, number>>> = {
  7: {
    "effect value": 6,
    "empty fold": 1,
    "empty stream": 1,
    "first member": 6,
    "one element": 2,
    "one step": 5,
    "pure value": 12,
    "second member": 3,
  },
  43: {
    "effect value": 6,
    "empty fold": 2,
    "empty stream": 1,
    "first member": 5,
    "one element": 2,
    "one step": 4,
    "pure value": 12,
    "second member": 4,
  },
};

for (const seed of L2_SEEDS) {
  Deno.test(`BP2-33.L2: seed ${seed} union matches and function positions run to the model`, async () => {
    const programs = programsOf(L2_MAKERS, seed, L2_ROUNDS);
    assertEquals(programs.length, 36);
    const ran = await runPrograms(programs, "effektive-shapes-l2-");
    assertValues(seed, ran);
    assertEquals(counts(programs.map((p) => p.outcome)), L2_OUTCOMES[seed]);
  });
}

// ------------------------------------------------------------------ L3 shapes

/** The values that an operand producer of one L3 program returns. */
interface Draws {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly ms: number;
}

/**
 * A value position of a builtin. `operand` is the call of an effectful
 * producer. `body` is the source of the program from the operand text.
 */
interface Position3 {
  readonly name: string;
  readonly label: string;
  readonly result: string;
  readonly operand: string;
  readonly body: (operand: string, d: Draws) => string;
  /** The TypeScript expression of the value, given the module namespace. Default: the run of `main()`. */
  readonly call?: (m: string) => string;
  readonly expected: (d: Draws) => unknown;
}

/** The sum of both services of a merged layer, supplied by the host script. */
const mergedSum = (m: string): string =>
  run(
    `${m}.main().pipe(Effect.flatMap((layer) => Effect.all([${m}.Clock.use(($s) => $s.now()), ${m}.Other.use(($s) => $s.val())]).pipe(Effect.map(([a, b]) => a + b), Effect.provide(layer))))`,
  );

const caught = (expression: string): string =>
  `try { ${expression} } catch { E(e) => e.code }`;
const BIG = "[5, 6, 7, 8, 9, 10, 11, 12, 13, 14]";

const POSITIONS: readonly Position3[] = [
  {
    name: "fail",
    label: "error",
    result: "Int",
    operand: "mkErr()",
    body: (o) => caught(`fail(${o})`),
    expected: (d) => d.a,
  },
  {
    name: "sleep",
    label: "duration",
    result: "Int",
    operand: "mkDur()",
    body: (o, d) =>
      `{ const w = ${o}\n  if (w >= 0ms) { sleep(w) }\n  ${d.a} }`,
    expected: (d) => d.a,
  },
  {
    name: "log",
    label: "message",
    result: "Int",
    operand: "mkText()",
    body: (o, d) => `{ log(${o})\n  ${d.a} }`,
    expected: (d) => d.a,
  },
  {
    name: "randomInt",
    label: "minimum",
    result: "Int",
    operand: "mkInt()",
    body: (o, d) =>
      `{ const lo = ${o}\n  if (lo < ${d.a + 9}) { const r = randomInt(lo, ${
        d.a + 9
      })\n    if (r >= ${d.a}) { ${d.a} } else { 0 } } else { 0 } }`,
    expected: (d) => d.a,
  },
  {
    name: "randomInt",
    label: "maximum",
    result: "Int",
    operand: "mkInt()",
    body: (o, d) =>
      `{ const hi = ${o}\n  if (0 < hi) { const r = randomInt(0, hi)\n    if (r <= ${d.a}) { ${d.a} } else { 0 } } else { 0 } }`,
    expected: (d) => d.a,
  },
  {
    name: "makeRef",
    label: "initial value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `{ const r = makeRef(${o})\n  getRef(r) }`,
    expected: (d) => d.a,
  },
  {
    name: "getRef",
    label: "reference",
    result: "Int",
    operand: "mkRef()",
    body: (o) => `getRef(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "setRef",
    label: "reference",
    result: "Int",
    operand: "mkRef()",
    body: (o, d) => `{ setRef(${o}, 5)\n  ${d.a} }`,
    expected: (d) => d.a,
  },
  {
    name: "setRef",
    label: "value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `{ const r = makeRef(0)\n  setRef(r, ${o})\n  getRef(r) }`,
    expected: (d) => d.a,
  },
  {
    name: "updateRef",
    label: "function",
    result: "Int",
    operand: "mkFn()",
    body: (o, d) =>
      `{ const r = makeRef(${d.a})\n  updateRef(r, ${o})\n  getRef(r) }`,
    expected: (d) => d.a + d.b,
  },
  {
    name: "Some",
    label: "value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `match Some(${o}) { Some(value) => value, None => 0 }`,
    expected: (d) => d.a,
  },
  {
    name: "map",
    label: "array",
    result: "Int[]",
    operand: "mkInts()",
    body: (o) => `map(${o}, (n) => n + 1)`,
    expected: (d) => [d.a + 1, d.b + 1, d.c + 1],
  },
  {
    name: "map",
    label: "callback",
    result: "Int[]",
    operand: "mkFn()",
    body: (o) => `map([1, 2], ${o})`,
    expected: (d) => [1 + d.b, 2 + d.b],
  },
  {
    name: "filter",
    label: "array",
    result: "Int[]",
    operand: "mkInts()",
    body: (o) => `filter(${o}, (n) => n > 4)`,
    expected: (d) => [d.a, d.b, d.c].filter((n) => n > 4),
  },
  {
    name: "fold",
    label: "array",
    result: "Int",
    operand: "mkInts()",
    body: (o) => `fold(${o}, 0, (s, n) => s + n)`,
    expected: (d) => d.a + d.b + d.c,
  },
  {
    name: "fold",
    label: "initial value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `fold([1, 2], ${o}, (s, n) => s + n)`,
    expected: (d) => d.a + 3,
  },
  {
    name: "all",
    label: "element",
    result: "Int[]",
    operand: "mkInt()",
    body: (o) => `all([${o}, ${o}])`,
    expected: (d) => [d.a, d.a],
  },
  {
    name: "race",
    label: "job",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `race([${o}, ${o}])`,
    expected: (d) => d.a,
  },
  {
    name: "div",
    label: "dividend",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `div(${o}, 2)`,
    expected: (d) => Math.floor(d.a / 2),
  },
  {
    name: "div",
    label: "divisor",
    result: "Int",
    operand: "mkPosInt()",
    body: (o) => `div(100, ${o})`,
    expected: (d) => Math.floor(100 / d.a),
  },
  {
    name: "trunc",
    label: "value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `trunc(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "floor",
    label: "value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `floor(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "round",
    label: "value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `round(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "ceil",
    label: "value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `ceil(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "text",
    label: "value",
    result: "Text",
    operand: "mkInt()",
    body: (o) => `text(${o})`,
    expected: (d) => String(d.a),
  },
  {
    name: "len",
    label: "text",
    result: "Int",
    operand: "mkText()",
    body: (o) => `len(${o})`,
    expected: () => 3,
  },
  {
    name: "at",
    label: "array",
    result: "Int",
    operand: "mkInts()",
    body: (o) => `match at(${o}, 1) { Some(value) => value, None => 0 }`,
    expected: (d) => d.b,
  },
  {
    name: "at",
    label: "index",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `match at(${BIG}, ${o}) { Some(value) => value, None => 0 }`,
    expected: (d) => 5 + d.a,
  },
  {
    name: "get",
    label: "array",
    result: "Int",
    operand: "mkPairInts()",
    body: (o) => `get(${o}, 1)`,
    expected: (d) => d.b,
  },
  {
    name: "get",
    label: "index",
    result: "Int",
    operand: "mkInt()",
    body: (o) =>
      `{ const i = ${o}\n  if (i >= 0 && i < len(${BIG})) { get(${BIG}, i) } else { 0 } }`,
    expected: (d) => 5 + d.a,
  },
  {
    name: "tryInt",
    label: "value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `match tryInt(${o}) { Some(value) => value, None => 0 }`,
    expected: (d) => d.a,
  },
  {
    name: "first",
    label: "array",
    result: "Int",
    operand: "mkPairInts()",
    body: (o) => `first(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "last",
    label: "array",
    result: "Int",
    operand: "mkPairInts()",
    body: (o) => `last(${o})`,
    expected: (d) => d.c,
  },
  {
    name: "parse",
    label: "value",
    result: "Int",
    operand: "mkInt()",
    body: (o) =>
      `match parse<PosInt>(${o}) { Some(value) => Int(value), None => 0 }`,
    expected: (d) => d.a,
  },
  {
    name: "filterMap",
    label: "array",
    result: "Int[]",
    operand: "mkInts()",
    body: (o, d) =>
      `filterMap(${o}, (x: Int) => if (x >= ${d.a}) { Some(x) } else { None })`,
    expected: (d) => [d.a, d.b, d.c].filter((x) => x >= d.a),
  },
  {
    name: "reduce1",
    label: "array",
    result: "Int",
    operand: "mkPairInts()",
    body: (o) => `reduce1(${o}, (acc: Int, x: Int) => acc + x)`,
    expected: (d) => d.a + d.b + d.c,
  },
  {
    name: "declassify",
    label: "secret",
    result: "Int",
    operand: "mkSecret()",
    body: (o) => `declassify(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "sort",
    label: "array",
    result: "Int[]",
    operand: "mkInts()",
    body: (o) => `sort(${o})`,
    expected: (d) => [d.a, d.b, d.c].sort((x, y) => x - y),
  },
  {
    name: "retry",
    label: "job",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `retry(${o}, { times: 0 })`,
    expected: (d) => d.a,
  },
  {
    name: "retry",
    label: "while option",
    result: "Int",
    operand: "mkWhile()",
    body: (o) => caught(`retry(failing(), { while: ${o} })`),
    expected: (d) => d.a,
  },
  {
    name: "retry",
    label: "schedule option",
    result: "Int",
    operand: "mkSchedule()",
    body: (o) => caught(`retry(failing(), { schedule: ${o} })`),
    expected: (d) => d.a,
  },
  {
    name: "retrySchedule",
    label: "step",
    result: "Int",
    operand: "mkStep()",
    body: (o) => caught(`retry(failing(), { schedule: retrySchedule(${o}) })`),
    expected: (d) => d.a,
  },
  {
    name: "repeat",
    label: "job",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `repeat(${o}, { times: 0 })`,
    expected: (d) => d.a,
  },
  {
    name: "repeat",
    label: "negated stop predicate",
    result: "Int",
    operand: "mkStop()",
    body: (o, d) =>
      `{ const stop: (n: Int) => Bool = ${o}
  repeat(${d.a}, { while: (n: Int) => !stop(n) }) }`,
    expected: (d) => d.a,
  },
  {
    name: "timeout",
    label: "job",
    result: "Int fails TimeoutError",
    operand: "mkInt()",
    body: (o) => `timeout(${o}, 1s)`,
    expected: (d) => d.a,
  },
  {
    name: "timeout",
    label: "duration",
    result: "Int fails TimeoutError",
    operand: "mkDur()",
    body: (o, d) =>
      `{ const w = ${o}\n  if (w >= 0ms) { timeout(${d.a}, w) } else { ${d.a} } }`,
    expected: (d) => d.a,
  },
  {
    name: "uninterruptible",
    label: "job",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `uninterruptible(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "run",
    label: "effect value",
    result: "Int",
    operand: "mkEffect()",
    body: (o) => `run(${o})`,
    expected: (d) => d.a,
  },
  {
    name: "defer",
    label: "block value",
    result: "Int",
    operand: "mkInt()",
    body: (o) => `run(defer(${o}))`,
    expected: (d) => d.a,
  },
  {
    name: "unfold",
    label: "initial state",
    result: "Int[]",
    operand: "mkInt()",
    body: (o) =>
      `runStream(unfold(${o}, (n) => { const p: [Int, Int] = [n, n + 1]\n  Some(p) }), takeSink(3))`,
    expected: (d) => [d.a, d.a + 1, d.a + 2],
  },
  {
    name: "runStream",
    label: "stream",
    result: "Int[]",
    operand: "mkStream()",
    body: (o) => `runStream(${o}, takeSink(3))`,
    expected: (d) => [d.a, d.a + 1, d.a + 2],
  },
  {
    name: "mergeLayers",
    label: "first layer",
    result: "Layer<Clock | Other>",
    operand: "mkLayer()",
    body: (o) => `mergeLayers(${o}, otherLive)`,
    call: mergedSum,
    expected: (d) => d.a + d.b,
  },
  {
    name: "mergeLayers",
    label: "second layer",
    result: "Layer<Clock | Other>",
    operand: "mkOtherLayer()",
    body: (o) => `mergeLayers(live, ${o})`,
    call: mergedSum,
    expected: (d) => d.a + d.b,
  },
];

/** The prelude names that the table does not cover, with the reason. The test does not run these. */
const EXEMPT: Readonly<Record<string, string>> = {
  None: "a constructor without an operand",
  now: "a call without an operand",
  random: "a call without an operand",
  layer:
    "the operand is a service record that the compiler checks as a service argument",
  scoped: "a block of scope steps, with a void result",
  forkScoped: "a scope step with a void result",
  takeSink: "the count is a positive integer literal",
  bufferStream: "the capacity is an option with a positive integer literal",
  sinkForEach: "the operand is a callback, and the result is a sink",
  transduceStream: "the operands are a stream and a transducer callback",
  schema: "the operand is a type, with no value",
  schemaArray: "the operand is a schema value from a declaration",
  schemaStruct: "the operand is a record of schema values from declarations",
  schemaOptionalKey: "the operand is a schema value from a declaration",
  schemaNullable: "the operand is a schema value from a declaration",
  schemaNullToMissingKey: "the operand is a schema value from a declaration",
  schemaOptionFromOptionalKey:
    "the operand is a schema value from a declaration",
  schemaDefaultKey: "the operands are a schema value and a default literal",
  schemaConstructorDefault:
    "the operands are a schema value and a default literal",
  schemaOptionalTransform: "the operands are schema values and callbacks",
  schemaOptionalFromRequired:
    "the operand is a schema value from a declaration",
  schemaUnion: "the operands are schema values from declarations",
  schemaTransform: "the operands are schema values and callbacks",
  schemaRecursive: "the operand is a callback that returns a schema value",
  schemaDecode: "the operand is a raw value of type unknown",
  schemaEncode: "the operand is a typed value, and the result is unknown",
  schemaMake: "the operand is a record value, and the check is the schema",
};

const HEAD3 = (d: Draws): string =>
  `type Int = int
type PosInt = int where (n) => n > 0
type PairInts = Int[] where (xs) => len(xs) > 1
type Bool = boolean
type Text = string
secret type SecretInt = int
type Delay = Duration where (d) => d >= 0ms
error E = { code: Int }
export service Clock { now(): Int }
export service Other { val(): Int }
const otherLive = layer(Other, { val: () => ${d.b} })
const live = layer(Clock, { now: () => ${d.a} })
const failing = (): Int fails E ~> fail(E({ code: ${d.a} }))
const mkInt = (): Int ~> { sleep(1ms)
  ${d.a} }
const mkSecret = (): SecretInt ~> { sleep(1ms)
  SecretInt(${d.a}) }
const mkPosInt = (): PosInt ~> { sleep(1ms)
  PosInt(${d.a}) }
const mkInts = (): Int[] ~> { sleep(1ms)
  [${d.a}, ${d.b}, ${d.c}] }
const mkPairInts = (): PairInts ~> { sleep(1ms)
  PairInts([${d.a}, ${d.b}, ${d.c}]) }
const mkText = (): Text ~> { sleep(1ms)
  "abc" }
const mkDur = (): Duration ~> { sleep(1ms)
  ${d.ms}ms }
const mkErr = (): E ~> { sleep(1ms)
  E({ code: ${d.a} }) }
const mkFn = (): (n: Int) => Int ~> { sleep(1ms)
  (n: Int) => n + ${d.b} }
const mkRef = (): Ref<Int> ~> { sleep(1ms)
  makeRef(${d.a}) }
const mkWhile = (): (e: E) => Bool ~> { sleep(1ms)
  (e: E) => false }
const mkStop = (): (n: Int) => Bool ~> { sleep(1ms)
  (n: Int) => true }
const mkLayer = (): Layer<Clock> ~> { sleep(1ms)
  layer(Clock, { now: () => ${d.a} }) }
const mkStep = (): (error: E, attempt: Int) => Option<Delay> ~> { sleep(1ms)
  (error: E, attempt: Int) => None }
const mkEffect = (): Effect<Int> ~> { sleep(1ms)
  defer({ ${d.a} }) }
const mkStream = (): Stream<Int> ~> { sleep(1ms)
  unfold(${d.a}, (n) => { const p: [Int, Int] = [n, n + 1]
    Some(p) }) }
const mkOtherLayer = (): Layer<Other> ~> { sleep(1ms)
  otherLive }
const mkSchedule = (): RetrySchedule<E> ~> { sleep(1ms)
  retrySchedule((error: E, attempt: Int) => None) }
`;

/** The direct and the bind-first program of each position, for one draw. */
function operandPrograms(random: Random): Program[] {
  const d: Draws = {
    a: randomBetween(random, 1, 9),
    b: randomBetween(random, 1, 9),
    c: randomBetween(random, 1, 9),
    ms: randomBetween(random, 1, 3),
  };
  return POSITIONS.flatMap((p) => {
    const program = (form: "direct" | "bound", body: string): Program => ({
      variant: `${p.name} ${p.label}, ${form}`,
      source: `${HEAD3(d)}export const main = (): ${p.result} ~> ${body}\n`,
      call: p.call ?? ((m) => run(`${m}.main()`)),
      expected: p.expected(d),
      outcome: p.name,
    });
    return [
      program("direct", p.body(p.operand, d)),
      program("bound", `{ const t = ${p.operand}\n  ${p.body("t", d)} }`),
    ];
  });
}

const L3_SEEDS = [3] as const;

for (const seed of L3_SEEDS) {
  Deno.test(`BP2-33.L3: seed ${seed} an effectful operand gives the value of its bind-first form`, async () => {
    const programs = operandPrograms(makeRandom(seed));
    assertEquals(programs.length, 106);
    const ran = await runPrograms(programs, "effektive-shapes-l3-");
    assertValues(seed, ran);
  });
}

Deno.test("BP2-33.L3: each prelude name has a table position or an exemption", () => {
  const covered = new Set(POSITIONS.map((p) => p.name));
  const exempt = new Set(Object.keys(EXEMPT));
  assertEquals(
    [...PRELUDE_NAMES].filter((n) => !covered.has(n) && !exempt.has(n)).sort(),
    [],
  );
  assertEquals(
    [...covered, ...exempt].filter((n) => !PRELUDE_NAMES.has(n)).sort(),
    [],
  );
  assertEquals([...covered].filter((n) => exempt.has(n)), []);
});
