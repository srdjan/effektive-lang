// Property tests for input inference across call shapes. Three laws:
// a retired ordinary function stage and its direct call infer the same input
// types while only the stage gives its retirement diagnostic; an annotated
// callback binding, a direct callback parameter, a local arrow, and a local
// record field infer the same input type for a call argument; and a callback
// chain with omitted annotations gives the same inferred types and diagnostics
// for each order of its declarations, and keeps its interface hash when another
// module calls it.
// A law of tested seeds is not a proof.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { Program, type Revision, sourceHoverAt } from "../src/core/frontend.ts";
import { permuteDeclarations, tokenize } from "./support/eff_program.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

type Random = () => number;
type Counts = Map<string, number>;

function pick<T>(random: Random, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

function tally(counts: Counts, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

type Compiled = {
  readonly revision: Revision;
  /** The sorted `code message` lines of all diagnostics. */
  readonly diagnostics: readonly string[];
};

function compile(files: Readonly<Record<string, string>>): Compiled {
  const updated = Program("").update({
    set: new Map(Object.entries({ "effektive.json": "{}", ...files })),
  });
  assert(updated.ok, "the project has no valid configuration");
  return {
    revision: updated.value,
    diagnostics: updated.value.diagnostics
      .map((item) => `${item.code} ${item.message}`)
      .sort(),
  };
}

/** The hover contract of the function `name`. It shows the inferred inputs. */
function contractOf(
  revision: Revision,
  path: string,
  source: string,
  name: string,
): string {
  const at = source.indexOf(`const ${name} =`);
  assert(at >= 0, `no declaration ${name}`);
  const hover = sourceHoverAt(revision, path, at + "const ".length);
  assert(hover !== undefined, `no hover for ${name}`);
  return hover.contract;
}

/** The parameter list of a contract: `f(a: Int) => Int` gives `a: Int`. */
function parametersOf(contract: string): string {
  return contract.slice(
    contract.indexOf("(") + 1,
    contract.search(/\) [=~]>/),
  );
}

type Prim = "Int" | "Text";
const LITERAL: Readonly<Record<Prim, string>> = { Int: "1", Text: `"a"` };
const PRIMS: readonly Prim[] = ["Int", "Text"];
const TYPES = "export type Int = int\nexport type Text = string\n";

function primsOf(random: Random): readonly Prim[] {
  const size = 1 + Math.floor(random() * 3);
  return Array.from({ length: size }, () => pick(random, PRIMS));
}

/** An expression over the inferred input `input`, and the type that it demands. */
type Left = { readonly expr: string; readonly type: string };

function leftOf(random: Random, prim: Prim): Left {
  return pick<Left>(random, [
    { expr: "input", type: prim },
    { expr: "input.f", type: `{ f: ${prim} }` },
    { expr: "input.a.b", type: `{ a: { b: ${prim} } }` },
  ]);
}

/** The extra arguments of a call: a literal, or an inferred parameter `e<n>`. */
function extrasOf(
  random: Random,
  prims: readonly Prim[],
): { readonly args: readonly string[]; readonly params: readonly string[] } {
  const args: string[] = [];
  const params: string[] = [];
  prims.forEach((prim, index) => {
    if (random() < 0.5) {
      args.push(LITERAL[prim]);
    } else {
      args.push(`e${index + 1}`);
      params.push(`e${index + 1}: ${prim}`);
    }
  });
  return { args, params };
}

const namesOf = (prims: readonly Prim[]): string =>
  prims.map((prim, index) => `p${index}: ${prim}`).join(", ");

// ------------------------------------------------------------------- BP2-18.L1

/** One generated call shape, written once with `|>` and once as a call. */
type Shape = {
  readonly kind: "function" | "callback" | "unresolved" | "error";
  readonly source: (use: "pipe" | "call") => string;
  /** The parameter list that both forms infer, or the start of it. */
  readonly parameters: string;
  readonly pipeDiagnostics: readonly string[];
  readonly callDiagnostics: readonly string[];
};

const CALLBACK_UNKNOWN = [
  "type-mismatch/008 a value of type unknown is not a function",
  "type-mismatch/011 the parameter `cb` needs a type annotation because its callback type cannot be inferred",
];
const RETIRED_FUNCTION_STAGE = [
  "type-mismatch/015 write a direct call for this function stage",
];
const PIPE_INTO_ERROR = [
  "type-mismatch/010 the error `Issue` needs a record literal such as Issue({ field: value })",
];

function functionShape(random: Random): Shape {
  const prims = primsOf(random);
  const left = leftOf(random, prims[0]);
  const extras = extrasOf(random, prims.slice(1));
  const header = ["input", ...extras.params.map((p) => p.split(":")[0])]
    .join(", ");
  const rest = extras.args.length === 0 ? "" : `(${extras.args.join(", ")})`;
  return {
    kind: "function",
    source: (use) =>
      `${TYPES}const target = (${namesOf(prims)}): Int => 1\n` +
      `export const f = (${header}): Int ~> ${
        use === "pipe"
          ? `${left.expr} |> target${rest}`
          : `target(${[left.expr, ...extras.args].join(", ")})`
      }\n`,
    parameters: [`input: ${left.type}`, ...extras.params].join(", "),
    pipeDiagnostics: RETIRED_FUNCTION_STAGE,
    callDiagnostics: [],
  };
}

function callbackShape(random: Random): Shape {
  const prims = primsOf(random);
  const left = leftOf(random, prims[0]);
  const extras = extrasOf(random, prims.slice(1));
  const annotation = pick<"before" | "after" | "none">(random, [
    "before",
    "after",
    "none",
  ]);
  const header = [
    "cb",
    "input",
    ...extras.params.map((p) => p.split(":")[0]),
  ].join(", ");
  const rest = extras.args.length === 0 ? "" : `(${extras.args.join(", ")})`;
  const resolved = annotation !== "none";
  return {
    kind: resolved ? "callback" : "unresolved",
    source: (use) => {
      const call = use === "pipe"
        ? `${left.expr} |> cb${rest}`
        : `cb(${[left.expr, ...extras.args].join(", ")})`;
      const body = annotation === "before"
        ? `{\n  const fn: Cb = cb\n  ${call}\n}`
        : annotation === "after"
        ? `{\n  const r = ${call}\n  const fn: Cb = cb\n  r\n}`
        : call;
      return `${TYPES}export type Cb = (${namesOf(prims)}) ~> Int\n` +
        `const f = (${header}): Int ~> ${body}\n`;
    },
    parameters: resolved
      ? [`cb: Cb`, `input: ${left.type}`, ...extras.params].join(", ")
      : "cb: unknown, ",
    pipeDiagnostics: resolved ? RETIRED_FUNCTION_STAGE : CALLBACK_UNKNOWN,
    callDiagnostics: resolved ? [] : CALLBACK_UNKNOWN,
  };
}

function errorShape(random: Random): Shape {
  const [first, second] = [pick(random, PRIMS), pick(random, PRIMS)];
  const left = leftOf(random, first);
  const extras = extrasOf(random, [second]);
  const header = ["input", ...extras.params.map((p) => p.split(":")[0])]
    .join(", ");
  const record = `{ value: ${left.expr}, other: ${extras.args[0]} }`;
  return {
    kind: "error",
    source: (use) =>
      `${TYPES}export error Issue = { value: ${first}, other: ${second} }\n` +
      `export const f = (${header}): Issue ~> ${
        use === "pipe" ? `(${record}) |> Issue` : `Issue(${record})`
      }\n`,
    parameters: [`input: ${left.type}`, ...extras.params].join(", "),
    pipeDiagnostics: PIPE_INTO_ERROR,
    callDiagnostics: [],
  };
}

Deno.test("BP2-18.L1: a retired function stage and its direct call infer the same inputs", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 12; step++) {
      const make = [functionShape, callbackShape, errorShape][step % 3];
      const shape = make(random);
      const where = `seed ${seed}, step ${step}, ${shape.kind}`;
      const piped = compile({ "m.eff": shape.source("pipe") });
      const called = compile({ "m.eff": shape.source("call") });
      const pipeContract = contractOf(
        piped.revision,
        "m.eff",
        shape.source("pipe"),
        "f",
      );
      const callContract = contractOf(
        called.revision,
        "m.eff",
        shape.source("call"),
        "f",
      );
      assertEquals(pipeContract, callContract, where);
      assert(
        parametersOf(callContract).startsWith(shape.parameters),
        `${where}: ${callContract} does not start with ${shape.parameters}`,
      );
      assertEquals(piped.diagnostics, [...shape.pipeDiagnostics], where);
      assertEquals(called.diagnostics, [...shape.callDiagnostics], where);
      assertEquals(
        piped.revision.interfaceHash("m"),
        called.revision.interfaceHash("m"),
        where,
      );
      tally(counts, shape.kind);
    }
  }
  assertEquals(sorted(counts), [
    ["callback", 26],
    ["error", 32],
    ["function", 32],
    ["unresolved", 6],
  ]);
});

// ------------------------------------------------------------------- BP2-18.L2

/** One way to call a callback of a known contract with the inferred `input`. */
type Binding = {
  readonly name: string;
  /** The function `f`, for the contract `type Cb` and the argument list. */
  readonly make: (prims: readonly Prim[], args: string) => string;
  /** Whether the callback parameter `cb` has the type `Cb` in the contract. */
  readonly hasCallback: boolean;
};

const BINDINGS: readonly Binding[] = [
  {
    name: "direct",
    hasCallback: true,
    make: (_, args) => `const f = (cb: Cb, input): Int ~> cb(${args})\n`,
  },
  {
    name: "annotated",
    hasCallback: true,
    make: (_, args) =>
      `const f = (cb, input): Int ~> {\n  const fn: Cb = cb\n  cb(${args})\n}\n`,
  },
  {
    name: "annotated after",
    hasCallback: true,
    make: (_, args) =>
      `const f = (cb, input): Int ~> {\n  const r = cb(${args})\n  const fn: Cb = cb\n  r\n}\n`,
  },
  {
    name: "annotated local",
    hasCallback: true,
    make: (_, args) =>
      `const f = (cb, input): Int ~> {\n  const fn: Cb = cb\n  fn(${args})\n}\n`,
  },
  {
    name: "arrow",
    hasCallback: false,
    make: (prims, args) =>
      `const f = (input): Int => {\n  const fn = (${
        namesOf(prims)
      }): Int => 1\n  fn(${args})\n}\n`,
  },
  {
    name: "arrow alias",
    hasCallback: false,
    make: (prims, args) =>
      `const f = (input): Int => {\n  const fn = (${
        namesOf(prims)
      }): Int => 1\n  const alias = fn\n  alias(${args})\n}\n`,
  },
  {
    name: "record field",
    hasCallback: false,
    make: (prims, args) =>
      `const f = (input): Int => {\n  const r = { fn: (${
        namesOf(prims)
      }): Int => 1 }\n  r.fn(${args})\n}\n`,
  },
  {
    name: "record alias",
    hasCallback: false,
    make: (prims, args) =>
      `const f = (input): Int => {\n  const r = { fn: (${
        namesOf(prims)
      }): Int => 1 }\n  const alias = r\n  alias.fn(${args})\n}\n`,
  },
];

Deno.test("BP2-18.L2: each way to bind a callback infers the same input type", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 4; step++) {
      const prims = primsOf(random);
      const position = Math.floor(random() * prims.length);
      const args = prims
        .map((prim, index) => index === position ? "input" : LITERAL[prim])
        .join(", ");
      for (const binding of BINDINGS) {
        const where = `seed ${seed}, step ${step}, ${binding.name}, (${
          namesOf(prims)
        }), position ${position}`;
        const source = `${TYPES}export type Cb = (${namesOf(prims)}) ~> Int\n${
          binding.make(prims, args)
        }`;
        const compiled = compile({ "m.eff": source });
        assertEquals(compiled.diagnostics, [], where);
        const parameters = parametersOf(
          contractOf(compiled.revision, "m.eff", source, "f"),
        );
        assertEquals(
          parameters,
          binding.hasCallback
            ? `cb: Cb, input: ${prims[position]}`
            : `input: ${prims[position]}`,
          where,
        );
        tally(counts, binding.name);
      }
    }
  }
  assertEquals(sorted(counts), [
    ["annotated", 32],
    ["annotated after", 32],
    ["annotated local", 32],
    ["arrow", 32],
    ["arrow alias", 32],
    ["direct", 32],
    ["record alias", 32],
    ["record field", 32],
  ]);
});

// ------------------------------------------------------------------- BP2-18.L3

/** A chain of functions with omitted annotations. The last function calls the callback. */
type Chain = {
  readonly depth: number;
  readonly leaf: "param" | "annotated" | "pipe" | "bare";
  readonly hops: readonly ("call" | "pipe")[];
};

function chainOf(random: Random): Chain {
  const depth = 1 + Math.floor(random() * 4);
  return {
    depth,
    leaf: pick(random, ["param", "annotated", "pipe", "bare"] as const),
    hops: Array.from(
      { length: depth },
      () => pick(random, ["call", "pipe"] as const),
    ),
  };
}

const LEAVES: Readonly<Record<Chain["leaf"], string>> = {
  param: "const leaf = (v, cb: Fn): Int ~> cb(v)\n",
  annotated:
    "const leaf = (v, cb): Int ~> {\n  const fn: Fn = cb\n  cb(v)\n}\n",
  pipe: "const leaf = (v, cb: Fn): Int ~> v |> cb\n",
  bare: "const leaf = (v, cb): Int => cb(v)\n",
};

/** The chain, with each function called by the next: `leaf`, `hop1`, to `hop<depth>`. */
function chainSource(chain: Chain): string {
  let text = `${TYPES}export type Fn = (n: Int) ~> Int\n${LEAVES[chain.leaf]}`;
  chain.hops.forEach((hop, index) => {
    const next = index === 0 ? "leaf" : `hop${index}`;
    text += `const hop${index + 1} = (v, cb): Int ${
      chain.leaf === "bare" ? "=>" : "~>"
    } ${hop === "call" ? `${next}(v, cb)` : `v |> ${next}(cb)`}\n`;
  });
  return text;
}

type Observed = {
  readonly contracts: readonly string[];
  readonly diagnostics: readonly string[];
};

function observe(source: string, chain: Chain): Observed {
  const compiled = compile({ "m.eff": source });
  const names = ["leaf", ...chain.hops.map((_, index) => `hop${index + 1}`)];
  return {
    contracts: names.map((name) =>
      contractOf(compiled.revision, "m.eff", source, name)
    ),
    diagnostics: compiled.diagnostics,
  };
}

Deno.test("BP2-18.L3: the order of declarations does not change inferred inputs", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 4; step++) {
      const chain = chainOf(random);
      const source = chainSource(chain);
      const base = observe(source, chain);
      const top = base.contracts[chain.depth];
      const resolved = chain.leaf !== "bare";
      assertEquals(
        parametersOf(top),
        resolved ? "v: Int, cb: Fn" : "v: unknown, cb: unknown",
        `seed ${seed}, step ${step}, ${chain.leaf}`,
      );
      for (let round = 0; round < 2; round++) {
        const permuted = permuteDeclarations(tokenize(source), random);
        const where =
          `seed ${seed}, step ${step}, ${chain.leaf}, depth ${chain.depth}, ${permuted.edit}`;
        const found = observe(permuted.text, chain);
        assertEquals(found.contracts, base.contracts, where);
        assertEquals(found.diagnostics, base.diagnostics, where);
        tally(
          counts,
          `${resolved ? "resolved" : "unresolved"} ${
            permuted.text === source ? "same order" : "moved"
          }`,
        );
      }
    }
  }
  assertEquals(sorted(counts), [
    ["resolved moved", 42],
    ["unresolved moved", 22],
  ]);
});

/** Callers of `callee` in another module: valid, mistyped, and forwarding. */
const CALLERS: readonly string[] = [
  "export const useA = (): Int ~> callee({ f: 1 })\n",
  `export const useB = (): Int ~> callee({ f: "a" })\n`,
  "export const useC = (x): Int ~> callee(x)\n",
  "export const useD = (x): Int ~> x |> callee\n",
];

/** The library module: the chain, and an exported function that uses it. */
function librarySource(chain: Chain): string {
  return chainSource(chain) +
    `export const callee = (input): Int ~> hop${chain.depth}(input.f, (n: Int): Int => n)\n`;
}

Deno.test("BP2-18.L3: a caller in another module does not change the callee interface", () => {
  const counts: Counts = new Map();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 4; step++) {
      const chain = chainOf(random);
      const library = librarySource(chain);
      const alone = compile({ "lib.eff": library });
      const hash = alone.revision.interfaceHash("lib");
      assert(hash !== undefined, `seed ${seed}, step ${step}, no hash`);
      const contract = contractOf(alone.revision, "lib.eff", library, "callee");
      assertEquals(
        parametersOf(contract),
        chain.leaf === "bare" ? "input: { f: unknown }" : "input: { f: Int }",
        `seed ${seed}, step ${step}, ${chain.leaf}`,
      );
      for (let round = 0; round < 3; round++) {
        const callers = CALLERS.filter(() => random() < 0.6);
        const app = `import { callee, Int } from "./lib.eff"\n${
          callers.join("")
        }`;
        const where =
          `seed ${seed}, step ${step}, ${chain.leaf}, depth ${chain.depth}, callers ${callers.length}`;
        const joined = compile({ "lib.eff": library, "app.eff": app });
        assertEquals(joined.revision.interfaceHash("lib"), hash, where);
        assertEquals(
          contractOf(joined.revision, "lib.eff", library, "callee"),
          contract,
          where,
        );
        tally(
          counts,
          `${chain.leaf !== "bare" ? "resolved" : "unresolved"} ${
            callers.length === 0 ? "no callers" : "callers"
          }, ${
            joined.diagnostics.length > alone.diagnostics.length
              ? "rejected"
              : "accepted"
          }`,
        );
      }
    }
  }
  assertEquals(sorted(counts), [
    ["resolved callers, accepted", 8],
    ["resolved callers, rejected", 66],
    ["resolved no callers, accepted", 1],
    ["unresolved callers, accepted", 1],
    ["unresolved callers, rejected", 19],
    ["unresolved no callers, accepted", 1],
  ]);
});
