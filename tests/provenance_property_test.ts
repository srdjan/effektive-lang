// Property tests for requirement provenance and contract origins. Four laws:
// the service bound reports a value by its origin and not by the wrappers
// around it (L1); a record literal selects its explicit field, whatever the
// spread beside it holds (L2); a service header never adds a diagnostic to a
// module whose requirements it covers, and it bounds exactly the rest (L3);
// and each related location of a contract diagnostic lies on the node that
// adds the entry, in source order, inside the function body (L4).

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { checkProject, memoryHost } from "../src/core/frontend.ts";
import { pick, type Random } from "./support/eff_program.ts";

const SEEDS = [11, 23, 37, 41, 59, 61, 73, 89] as const;

const JOB = "Effect<Int, never, Users.read>";
const PAIR = `{ job: ${JOB}, other: ${JOB} }`;

const SERVICES = `
export type Int = int
export type Flag = boolean
export service Users { read(): Int }
export service Allowed {
  publish(job: ${JOB}): void
  publishOption(job: Option<${JOB}>): void
  publishNestedOption(job: Option<Option<${JOB}>>): void
  publishRecordOption(job: Option<{ job: ${JOB} }>): void
  publishPairOption(job: Option<{ inherited: ${JOB}, fresh: ${JOB} }>): void
  publishListOption(jobs: Option<${JOB}[]>): void
  publishMaybeRecord(input: { maybe: Option<${JOB}> }): void
  record(input: ${PAIR}): void
  nested(input: { payload: { job: ${JOB} } }): void
  tuple(input: [${JOB}, ${JOB}]): void
  list(input: ${JOB}[]): void
}
export const pending: ${JOB} = defer(Users.read())
export const makeJob = (): ${JOB} => pending
`;

const LOCAL_MESSAGE =
  "requirement-contract/002: `run` requires undeclared service methods Users.read";

/** The literal outcome of a function whose provenance report is clean. */
const CLEAN = "";

/** The outcome that each origin must give. A literal table. */
const OUTCOME_OF = {
  local: LOCAL_MESSAGE,
  input: CLEAN,
  provided: CLEAN,
} as const;

type Origin = keyof typeof OUTCOME_OF;

type Variant = "header" | "both-headers" | "no-header";

interface Built {
  readonly outcomes: ReadonlyMap<string, string>;
  readonly requirements: readonly string[];
}

/**
 * Checks one module of functions against `services.eff`. Each outcome is keyed
 * by the function name, and has the code and the message with that name
 * replaced by `run`.
 */
function checkModule(
  body: string,
  variant: Variant,
  names: readonly string[],
  seed: number,
): Built {
  const header = {
    "header": `imports Allowed from "./services.eff"
import { Flag, Int, Users, makeJob } from "./services.eff"`,
    "both-headers": `imports Allowed from "./services.eff"
imports Users from "./services.eff"
import { Flag, Int, makeJob } from "./services.eff"`,
    "no-header":
      `import { Allowed, Flag, Int, Users, makeJob } from "./services.eff"`,
  }[variant];
  const main = `${header}
const accept = (job: ${JOB}): void => {}
const live: Layer<Users> = layer(Users, { read: () => 1 })
${body}`;
  const result = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "services.eff": SERVICES,
      "main.eff": main,
    }),
    "",
    ["main.eff"],
  );
  assert(result.ok, `seed ${seed}: ${JSON.stringify(result)}`);
  const outcomes = new Map<string, string>();
  for (const diagnostic of result.value.diagnostics) {
    const name = names.find((candidate) =>
      diagnostic.message.includes(`\`${candidate}\``)
    );
    assert(
      name !== undefined,
      `seed ${seed}: stray diagnostic ${diagnostic.code}: ${diagnostic.message}\n${main}`,
    );
    assert(
      !outcomes.has(name),
      `seed ${seed}: two diagnostics for ${name}\n${main}`,
    );
    outcomes.set(
      name,
      `${diagnostic.code}: ${
        diagnostic.message.replace(`\`${name}\``, "`run`")
      }`,
    );
  }
  const module = result.value.modules.get("main")?.interface;
  assert(module?.ok, `seed ${seed}: no interface`);
  const requirements = module.value.payload.values.flatMap((value) =>
    value.type.kind === "function"
      ? [`${value.name}: ${value.type.effects.requirements.join(",")}`]
      : []
  );
  return { outcomes, requirements };
}

// ------------------------------------------------------------------- BP2-19.L1

interface Consumer {
  readonly name: string;
  /** The statement text. `$V` stands for the value that the origin gives. */
  readonly text: string;
  readonly local: readonly string[];
  readonly input: string;
  /** Whether the callback runs later, so the function has no requirement from it. */
  readonly deferred: boolean;
  /** The indirections that can wrap `$V`. */
  readonly wraps: "all" | "none";
}

const VALUE_LOCAL = ["defer(Users.read())", "makeJob()"];
const STREAM_LOCAL = ["map(xs, (_x) => defer(Users.read()))"];

function value(name: string, text: string): Consumer {
  return {
    name,
    text,
    deferred: false,
    local: VALUE_LOCAL,
    input: "input",
    wraps: "all",
  };
}

function stream(name: string, text: string): Consumer {
  return {
    name,
    text,
    deferred: false,
    local: STREAM_LOCAL,
    input: "jobs",
    wraps: "all",
  };
}

const CONSUMERS: readonly Consumer[] = [
  value("direct", "Allowed.publish($V)"),
  value("some", "Allowed.publishOption(Some($V))"),
  value("some-pipe", "Allowed.publishOption($V |> Some)"),
  value("some-stage", "$V |> Some |> Allowed.publishOption"),
  value("some-some", "Allowed.publishNestedOption(Some(Some($V)))"),
  value("some-record", "Allowed.publishRecordOption(Some({ job: $V }))"),
  value("some-list", "Allowed.publishListOption(Some([$V]))"),
  value("record-some", "Allowed.publishMaybeRecord({ maybe: Some($V) })"),
  value(
    "pair",
    "Allowed.publishPairOption(Some({ inherited: input, fresh: $V }))",
  ),
  value(
    "some-filter",
    "Allowed.publishListOption(Some(filter([$V], (_j) => true)))",
  ),
  value(
    "some-sort",
    "Allowed.publishListOption(Some([$V] |> sort((_j) => 1)))",
  ),
  ...[
    ["record-fields", "Allowed.record({ job: $V, other: pair.other })"],
    ["record-spread", "Allowed.record({ ...pair, job: $V })"],
    [
      "record-copy",
      "const alias = pair\n  const copied = { ...alias, job: $V }\n  Allowed.record(copied)",
    ],
    [
      "record-field-alias",
      "const other = pair.other\n  Allowed.record({ job: $V, other: other })",
    ],
    ["nested", "Allowed.nested({ payload: { job: $V } })"],
    ["tuple", "Allowed.tuple([$V, pair.other])"],
    ["list", "Allowed.list([$V, pair.other])"],
    ["list-spread", "Allowed.list([...[pair.other], $V])"],
  ].map(([name, text]): Consumer => ({
    ...value(name, text),
    input: "pair.job",
  })),
  value("some-bound", "const o = Some($V)\n  Allowed.publishOption(o)"),
  value("map", "const _ = map([$V], (j) ~> Allowed.publish(j))"),
  value("map-pipe", "const _ = [$V] |> map((j) ~> Allowed.publish(j))"),
  value(
    "map-bound",
    "const _ = map([$V], (j) ~> Allowed.publish(j), { concurrency: 1 })",
  ),
  value(
    "filter",
    "const _ = filter([$V], (j) ~> { Allowed.publish(j); true })",
  ),
  value("sort", "const _ = sort([$V], (j) => { accept(j); 1 })"),
  value(
    "fold-element",
    "const _ = fold([$V], 0, (acc, j) ~> { Allowed.publish(j); acc + 1 })",
  ),
  value(
    "fold-seed",
    "const _ = fold([1], $V, (acc, _x) ~> { Allowed.publish(acc); acc })",
  ),
  value(
    "ref",
    "const r = makeRef($V)\n  updateRef(r, (j) ~> { Allowed.publish(j); j })",
  ),
  value("set-ref", "const r = makeRef(input)\n  setRef(r, $V)"),
  value(
    "repeat",
    "const _ = repeat($V, { while: (j) ~> { Allowed.publish(j); false } })",
  ),
  {
    ...value(
      "unfold-seed",
      `const _ = unfold($V, (state): Option<[Int, ${JOB}]> ~> { Allowed.publish(state); None })`,
    ),
    deferred: true,
  },
  {
    ...value(
      "fold-result",
      "const _ = fold([1], input, (acc, _x) ~> { Allowed.publish(acc); $V })",
    ),
    wraps: "none",
  },
  {
    ...value(
      "ref-result",
      "const r = makeRef(input)\n  updateRef(r, (j) ~> { Allowed.publish(j); $V })",
    ),
    wraps: "none",
  },
  {
    ...value(
      "unfold-result",
      `const _ = unfold(input, (state): Option<[Int, ${JOB}]> ~> {
    Allowed.publish(state)
    if (cond) { Some([1, $V]) } else { None }
  })`,
    ),
    deferred: true,
    wraps: "none",
  },
  {
    ...stream("stream-map", "const _ = map($V, (j) ~> Allowed.publish(j))"),
    deferred: true,
  },
  stream("stream-map-local", "const _ = map($V, (j) => accept(j))"),
  stream("stream-run", "runStream($V, sinkForEach((j) ~> Allowed.publish(j)))"),
  {
    ...stream(
      "stream-transduce",
      "const _ = transduceStream($V, sinkForEach((j) ~> Allowed.publish(j)))",
    ),
    deferred: true,
  },
  stream(
    "stream-buffer",
    "runStream(bufferStream($V, { capacity: 2 }), sinkForEach((j) ~> Allowed.publish(j)))",
  ),
];

/** A statement with no value to forward, under a layer that provides `Users`. */
const PROVIDED: readonly string[] = [
  "const _ = provide(live, repeat(Users.read(), { until: (n) => n > 0 }))",
  `const s = unfold(0, (n): Option<[Int, Int]> ~> if (n < 1) { Some([Users.read(), n + 1]) } else { None })
  provide(live, runStream(s, sinkForEach((_n) => {})))`,
];

interface Indirection {
  readonly name: string;
  readonly prelude: (v: string) => string;
  readonly expr: (v: string) => string;
}

const INDIRECTIONS: readonly Indirection[] = [
  { name: "none", prelude: () => "", expr: (v) => v },
  { name: "bound", prelude: (v) => `const w = ${v}\n  `, expr: () => "w" },
  { name: "paren", prelude: () => "", expr: (v) => `(${v})` },
  {
    name: "record",
    prelude: (v) => `const rec = { job: ${v}, other: 1 }\n  `,
    expr: () => "rec.job",
  },
  {
    name: "field-alias",
    prelude: (v) =>
      `const rec = { job: ${v}, other: 1 }\n  const job = rec.job\n  `,
    expr: () => "job",
  },
  { name: "block", prelude: () => "", expr: (v) => `{ const t = ${v}; t }` },
  {
    name: "branch",
    prelude: () => "",
    expr: (v) => `if (cond) { ${v} } else { ${v} }`,
  },
];

interface ProvenanceCase {
  readonly step: number;
  readonly origin: Origin;
  readonly consumer: string;
  readonly indirection: string;
  /** The written `with` clause of the function, or an empty text. */
  readonly clause: string;
  readonly name: string;
  readonly source: string;
}

/** The consumers that only build a stream or sort, so their function is pure. */
const PURE_CONSUMERS: ReadonlySet<string> = new Set([
  "sort",
  "unfold-seed",
  "unfold-result",
  "stream-map",
  "stream-map-local",
  "stream-transduce",
]);

const HEAD =
  `(input: ${JOB}, jobs: Stream<${JOB}>, xs: Stream<Int>, cond: Flag, pair: ${PAIR}): void`;

/**
 * One function for each consumer, and one for each statement under a layer.
 * The origin alternates with the step and the seed, so that the seeds cover
 * each consumer with each origin. `random` picks the local expression and the
 * indirection.
 */
function provenanceCases(random: Random, seedIndex: number): ProvenanceCase[] {
  const forwarded = CONSUMERS.map((consumer, step): ProvenanceCase => {
    const origin: Origin = (seedIndex + step) % 2 === 0 ? "local" : "input";
    const expression = origin === "local"
      ? consumer.local[pick(random, consumer.local.length)]
      : consumer.input;
    const pool = INDIRECTIONS.slice(
      0,
      { all: INDIRECTIONS.length, none: 1 }[
        consumer.wraps
      ],
    );
    const indirection = pool[pick(random, pool.length)];
    const text = consumer.text.replaceAll("$V", indirection.expr(expression));
    return {
      step,
      origin,
      consumer: consumer.name,
      indirection: indirection.name,
      clause: consumer.deferred ? "" : /Allowed\.\w+/.exec(text)?.[0] ?? "",
      name: `run${step}`,
      source: `export const run${step} = ${HEAD} ${
        PURE_CONSUMERS.has(consumer.name) ? "=>" : "~>"
      } {\n  ${indirection.prelude(expression)}${text}\n}\n`,
    };
  });
  const provided = PROVIDED.map((text, index): ProvenanceCase => {
    const step = forwarded.length + index;
    return {
      step,
      origin: "provided",
      consumer: "provided",
      indirection: "none",
      clause: "",
      name: `run${step}`,
      source: `export const run${step} = ${HEAD} ~> {\n  ${text}\n}\n`,
    };
  });
  return [...forwarded, ...provided];
}

/** The module text of the cases. A `with` clause is added for `no-header`. */
function moduleOf(
  cases: readonly ProvenanceCase[],
  variant: Variant,
): string {
  return cases.map((c) =>
    variant === "no-header" && c.clause !== ""
      ? c.source.replace(
        /\): void ([=~]>) \{/,
        `): void with ${c.clause} $1 {`,
      )
      : c.source
  ).join("");
}

Deno.test("BP2-19.L1: a bounded service call reports a value by its origin", () => {
  const tally: Record<string, number> = {};
  for (const [seedIndex, seed] of SEEDS.entries()) {
    const cases = provenanceCases(makeRandom(seed), seedIndex);
    const built = checkModule(
      moduleOf(cases, "header"),
      "header",
      cases.map((c) => c.name),
      seed,
    );
    for (const c of cases) {
      const outcome = built.outcomes.get(c.name) ?? CLEAN;
      assertEquals(
        outcome,
        OUTCOME_OF[c.origin],
        `seed ${seed} step ${c.step} (${c.consumer}, ${c.indirection}, ${c.origin})\n${c.source}`,
      );
      const key = `${c.origin}: ${outcome === CLEAN ? "clean" : "002"}`;
      tally[key] = (tally[key] ?? 0) + 1;
    }
  }
  assertEquals(tally, {
    "input: clean": 156,
    "local: 002": 156,
    "provided: clean": 16,
  });
});

// F10: `addStreamElement` reported an input stream inside a block or an `if`
// as a local value, because it did not read either form, as `addValue` does.
Deno.test("BP2-19.L1 (F10): an input stream in a block or an if stays exempt", () => {
  const consumers = [
    ["=>", "const _ = map($V, (j) ~> Allowed.publish(j))"],
    ["~>", "runStream($V, sinkForEach((j) ~> Allowed.publish(j)))"],
  ] as const;
  const wrappers = [
    "{ const t = jobs; t }",
    "if (cond) { jobs } else { jobs }",
  ];
  const cases = consumers.flatMap(([arrow, consumer]) =>
    wrappers.map((wrapper, index) => ({
      name: `run${index}`,
      source: `export const run${index} = ${HEAD} ${arrow} {\n  ${
        consumer.replaceAll("$V", wrapper)
      }\n}\n`,
    }))
  );
  const outcomes = cases.map((
    c,
  ) => [...checkModule(c.source, "header", [c.name], 0).outcomes.values()]);
  assertEquals(outcomes, [[], [], [], []]);
});

// ------------------------------------------------------------------- BP2-19.L2

interface SpreadCase {
  readonly step: number;
  readonly label: string;
  readonly origin: Origin;
  /** The same function with no spread element. */
  readonly bare: string;
  readonly spread: string;
  readonly name: string;
}

/**
 * One function. A record literal has one spread, first, and the selected
 * label as an explicit field. The spread source is a parameter or a local
 * record, and its name is the selected label or `base`. Only a source with the
 * selected label as its name can hide an explicit field of that label.
 */
function spreadCases(random: Random, count: number): SpreadCase[] {
  return Array.from({ length: count }, (_, step) => {
    const name = `run${step}`;
    const label = ["job", "other"][pick(random, 2)];
    const otherLabel = label === "job" ? "other" : "job";
    const source = [label, "base"][pick(random, 2)];
    const sourceIsInput = pick(random, 2) === 0;
    const explicit = pick(random, 2) === 0 ? "local" : "input";
    const explicitValue = explicit === "local"
      ? VALUE_LOCAL[pick(random, VALUE_LOCAL.length)]
      : "input";
    const second = [
      "",
      `${otherLabel}: ${
        pick(random, 2) === 0 ? "input" : "defer(Users.read())"
      }`,
    ][pick(random, 2)];
    const fields = pick(random, 2) === 0
      ? [`${label}: ${explicitValue}`, second]
      : [second, `${label}: ${explicitValue}`];
    const written = fields.filter((field) => field !== "");
    const parameters = sourceIsInput
      ? `(${source}: ${PAIR}, input: ${JOB})`
      : `(input: ${JOB})`;
    const prelude = sourceIsInput
      ? ""
      : `const ${source} = { job: defer(Users.read()), other: defer(Users.read()) }\n  `;
    const selection = [
      { before: "", use: `updated.${label}`, wrap: "" },
      {
        before: `const kept = updated.${label}\n  `,
        use: "kept",
        wrap: "",
      },
      {
        before: "const outer = { box: updated }\n  ",
        use: `outer.box.${label}`,
        wrap: "",
      },
    ][pick(random, 3)];
    const build = (elements: readonly string[]) =>
      `export const ${name} = ${parameters}: void ~> {
  ${prelude}const updated = { ${elements.join(", ")} }
  ${selection.before}Allowed.publish(${selection.use})
}
`;
    return {
      step,
      label: `${label} ${source} ${
        sourceIsInput ? "input" : "local"
      } ${selection.use}`,
      origin: explicit,
      name,
      spread: build([`...${source}`, ...written]),
      bare: build(written),
    };
  });
}

Deno.test("BP2-19.L2: a record selection follows the explicit field, not the spread", () => {
  const tally: Record<string, number> = {};
  for (const seed of SEEDS) {
    const cases = spreadCases(makeRandom(seed), 24);
    const names = cases.map((c) => c.name);
    const withSpread = checkModule(
      cases.map((c) => c.spread).join(""),
      "header",
      names,
      seed,
    );
    const bare = checkModule(
      cases.map((c) => c.bare).join(""),
      "header",
      names,
      seed,
    );
    for (const c of cases) {
      const outcome = withSpread.outcomes.get(c.name) ?? CLEAN;
      const at =
        `seed ${seed} step ${c.step} (${c.label}, ${c.origin})\n${c.spread}`;
      assertEquals(outcome, OUTCOME_OF[c.origin], at);
      assertEquals(bare.outcomes.get(c.name) ?? CLEAN, outcome, at);
      const key = `${c.origin}: ${outcome === CLEAN ? "clean" : "002"}`;
      tally[key] = (tally[key] ?? 0) + 1;
    }
  }
  assertEquals(tally, {
    "input: clean": 108,
    "local: 002": 84,
  });
});

Deno.test("BP2-19.L2: a spread after a field, or a second spread, is rejected", () => {
  const cases = [
    "{ job: input, ...base }",
    "{ ...base, job: input, ...base }",
    "{ ...base, ...base }",
  ];
  const found = cases.map((literal) => {
    const source = `export const run = (base: ${PAIR}, input: ${JOB}): void ~> {
  const updated = ${literal}
  Allowed.publish(updated.job)
}
`;
    const result = checkProject(
      memoryHost({
        "effektive.json": "{}",
        "services.eff": SERVICES,
        "main.eff": `imports Allowed from "./services.eff"
import { Int, Users } from "./services.eff"
${source}`,
      }),
      "",
      ["main.eff"],
    );
    assert(result.ok, JSON.stringify(result));
    return result.value.diagnostics.map((d) => `${d.code}: ${d.message}`);
  });
  const syntax =
    "syntax/014: a spread must be the first field and appear only once";
  const checker = "type-mismatch/005: a record spread must come first";
  assertEquals(found.map((list) => list.includes(syntax)), [true, true, true]);
  assertEquals(found.map((list) => list.includes(checker)), [true, true, true]);
});

// ------------------------------------------------------------------- BP2-19.L3

/** The first four seeds of the table: the module is checked in three variants. */
const L3_SEEDS = [11, 23, 37, 41] as const;

/** What each header variant gives to a function of each origin. A literal table. */
const BOUND_OUTCOME = {
  "header": OUTCOME_OF,
  "both-headers": { local: CLEAN, input: CLEAN, provided: CLEAN },
  "no-header": { local: CLEAN, input: CLEAN, provided: CLEAN },
} as const;

Deno.test("BP2-19.L3: a service header never adds a diagnostic that it covers", () => {
  const tally: Record<string, number> = {};
  for (const [seedIndex, seed] of L3_SEEDS.entries()) {
    const cases = provenanceCases(makeRandom(seed), seedIndex);
    const names = cases.map((c) => c.name);
    const variants = (["header", "both-headers", "no-header"] as const).map(
      (variant) => ({
        variant,
        built: checkModule(moduleOf(cases, variant), variant, names, seed),
      }),
    );
    for (const { variant, built } of variants) {
      assertEquals(
        built.requirements,
        variants[0].built.requirements,
        `seed ${seed} (${variant}): produced requirement sets differ`,
      );
      for (const c of cases) {
        const outcome = built.outcomes.get(c.name) ?? CLEAN;
        assertEquals(
          outcome,
          BOUND_OUTCOME[variant][c.origin],
          `seed ${seed} step ${c.step} (${variant}, ${c.consumer}, ${c.indirection}, ${c.origin})\n${c.source}`,
        );
        const key = `${variant} ${c.origin}: ${
          outcome === CLEAN ? "clean" : "002"
        }`;
        tally[key] = (tally[key] ?? 0) + 1;
      }
    }
  }
  assertEquals(tally, {
    "both-headers input: clean": 78,
    "both-headers local: clean": 78,
    "both-headers provided: clean": 8,
    "header input: clean": 78,
    "header local: 002": 78,
    "header provided: clean": 8,
    "no-header input: clean": 78,
    "no-header local: clean": 78,
    "no-header provided: clean": 8,
  });
});

// ------------------------------------------------------------------- BP2-19.L4

const CONTRACT_PRELUDE = `type Int = int
type Text = string
error StoreDown = { code: Int }
error BookMissing = { id: Text }
error Boom = { id: Text }
service Shelf {
  find(id: Text): Option<Text> fails StoreDown
  count(): Int
}
service Store {
  get(): Text fails StoreDown
  put(value: Text): Text fails StoreDown
}
service Gate {
  each(cb: () ~> Int fails BookMissing): Int fails BookMissing
}
const raise = (n: Int): Int fails BookMissing ~> fail(BookMissing({ id: "r" }))
const raiseBoom = (n: Int): Int fails Boom ~> fail(Boom({ id: "r" }))
const each = (n: Int, cb: () ~> Int fails BookMissing): Int fails BookMissing ~> fail(BookMissing({ id: "e" }))
const mkStream = (n: Int): Stream<Int> fails BookMissing ~> fail(BookMissing({ id: "k" }))
const useCb = (n: Int, cb: () ~> Text fails StoreDown with Store.get): Text fails StoreDown with Store.get ~> cb()
`;

interface Statement {
  readonly name: string;
  /** The expression text. `$K` is the number of the statement in the module. */
  readonly text: string;
  /** The nodes of the text that add a missing entry, in source order. */
  readonly origins: readonly string[];
}

/**
 * Statements of a function that misses `BookMissing` and `Boom`. The first
 * eight add `BookMissing`, the next two add `Boom`, and the others add nothing:
 * a handled call, and builtins that run their callback later. In the three
 * builtins that take a stream or a seed, the host adds the entry through that
 * argument, and the callback also fails, so the call is the location.
 */
const FAILURES: readonly Statement[] = [
  {
    name: "fail",
    text: `fail(BookMissing({ id: "f$K" }))`,
    origins: [`fail(BookMissing({ id: "f$K" }))`],
  },
  { name: "call", text: "raise($K)", origins: ["raise($K)"] },
  {
    name: "map callback",
    text: `map(xs, (x) ~> fail(BookMissing({ id: "m$K" })))`,
    origins: [`fail(BookMissing({ id: "m$K" }))`],
  },
  {
    name: "call with closure",
    text: `each($K, () ~> fail(BookMissing({ id: "c$K" })))`,
    origins: [`each($K, () ~> fail(BookMissing({ id: "c$K" })))`],
  },
  {
    name: "perform with closure",
    text: `Gate.each(() ~> fail(BookMissing({ id: "p$K" })))`,
    origins: [`Gate.each(() ~> fail(BookMissing({ id: "p$K" })))`],
  },
  {
    name: "unfold with a failing seed",
    text:
      `unfold(raise($K), (n: Int): Option<[Int, Int]> fails BookMissing ~> fail(BookMissing({ id: "v$K" })))`,
    origins: ["raise($K)"],
  },
  {
    name: "stream map with a failing stream",
    text:
      `map(mkStream($K), (_x: Int): Int fails BookMissing ~> fail(BookMissing({ id: "w$K" })))`,
    origins: ["mkStream($K)"],
  },
  {
    name: "stream map with a failing stream and concurrency",
    text:
      `map(mkStream($K), (_x: Int): Int fails BookMissing ~> fail(BookMissing({ id: "x$K" })), { concurrency: 2 })`,
    origins: ["mkStream($K)"],
  },
  {
    name: "fail Boom",
    text: `fail(Boom({ id: "b$K" }))`,
    origins: [`fail(Boom({ id: "b$K" }))`],
  },
  { name: "call Boom", text: "raiseBoom($K)", origins: ["raiseBoom($K)"] },
  {
    name: "handled",
    text: "try { raise($K) } catch { BookMissing(e) => $K }",
    origins: [],
  },
  {
    name: "stream map",
    text:
      `map(s, (_x: Int): Int fails BookMissing ~> fail(BookMissing({ id: "s$K" })))`,
    origins: [],
  },
  {
    name: "stream map with concurrency",
    text:
      `map(s, (_x: Int): Int fails BookMissing ~> fail(BookMissing({ id: "t$K" })), { concurrency: 2 })`,
    origins: [],
  },
  {
    name: "unfold",
    text:
      `unfold($K, (n: Int): Option<[Int, Int]> fails BookMissing ~> fail(BookMissing({ id: "u$K" })))`,
    origins: [],
  },
  {
    name: "sink",
    text:
      `sinkForEach((n: Int): void fails BookMissing ~> fail(BookMissing({ id: "k$K" })))`,
    origins: [],
  },
];

/** Statements of a function that misses `Shelf.find`, `Store.put`, and `Store.get`. */
const REQUIREMENTS: readonly Statement[] = [
  {
    name: "find",
    text: `Shelf.find("q$K")`,
    origins: [`Shelf.find("q$K")`],
  },
  { name: "put", text: `Store.put("w$K")`, origins: [`Store.put("w$K")`] },
  {
    name: "map callback",
    text: `map(xs, (x) ~> Shelf.find("m$K"))`,
    origins: [`Shelf.find("m$K")`],
  },
  {
    name: "call with closure",
    text: `useCb($K, () ~> Store.get())`,
    origins: [`useCb($K, () ~> Store.get())`],
  },
  {
    name: "stream map",
    text:
      `map(s, (_x: Int): Text fails StoreDown with Shelf.find ~> match Shelf.find("s$K") { Some(value) => value, None => "" })`,
    origins: [],
  },
];

interface Written {
  readonly source: string;
  readonly code: string;
  /** The text of the body, which is the span of the diagnostic. */
  readonly body: string;
  readonly expected: readonly string[];
  readonly label: string;
}

/**
 * The function number `index` with 2 to 4 statements from `pool`. The first
 * `originCount` statements of the pool add an entry, and one of them is always
 * present. A statement can pair with the next one in the two branches of an
 * `if`.
 */
function contractFunction(
  random: Random,
  index: number,
  pool: readonly Statement[],
  originCount: number,
  head: { readonly name: string; readonly code: string; readonly text: string },
): Written {
  const count = 2 + pick(random, 3);
  const chosen = Array.from({ length: count }, () => pick(random, pool.length));
  if (chosen.every((i) => pool[i].origins.length === 0)) {
    chosen[0] = pick(random, originCount);
  }
  const statements: string[] = [];
  const expected: string[] = [];
  for (let k = 0; k < chosen.length; k++) {
    const fill = (statement: Statement, at: number) =>
      statement.text.replaceAll("$K", `${index * 10 + at + 1}`);
    const origins = (statement: Statement, at: number) =>
      statement.origins.map((origin) =>
        origin.replaceAll("$K", `${index * 10 + at + 1}`)
      );
    const statement = pool[chosen[k]];
    if (pick(random, 4) === 0 && k + 1 < chosen.length) {
      const other = pool[chosen[k + 1]];
      statements.push(
        `const _${k} = if (n === ${k}) { const _a = ${
          fill(statement, k)
        }; 0 } else { const _b = ${fill(other, k + 1)}; 0 }`,
      );
      expected.push(...origins(statement, k), ...origins(other, k + 1));
      k++;
    } else {
      statements.push(`const _${k} = ${fill(statement, k)}`);
      expected.push(...origins(statement, k));
    }
  }
  const body = `{\n  ${statements.join("\n  ")}\n  0\n}`;
  return {
    source:
      `const ${head.name} = (n: Int, xs: Int[], s: Stream<Int>): Int ${head.text} => ${body}\n`,
    code: head.code,
    body,
    expected,
    label: chosen.map((i) => pool[i].name).join(", "),
  };
}

const FAILURE_HEAD = (index: number) => ({
  name: `f${index}`,
  code: "failure-contract/001",
  text: "fails StoreDown with Gate.each | Shelf.count",
});
const REQUIREMENT_HEAD = (index: number) => ({
  name: `q${index}`,
  code: "requirement-contract/001",
  text: "fails StoreDown with Shelf.count",
});

Deno.test("BP2-19.L4: each related location lies on a node that adds the entry", () => {
  const tally: Record<string, number> = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const written = Array.from(
      { length: 12 },
      (_, index) =>
        index % 2 === 0
          ? contractFunction(random, index, FAILURES, 10, FAILURE_HEAD(index))
          : contractFunction(
            random,
            index,
            REQUIREMENTS,
            4,
            REQUIREMENT_HEAD(index),
          ),
    );
    const main = CONTRACT_PRELUDE + written.map((w) => w.source).join("");
    const result = checkProject(
      memoryHost({ "effektive.json": "{}", "m.eff": main }),
      "",
      ["m.eff"],
    );
    assert(result.ok, `seed ${seed}: ${JSON.stringify(result)}`);
    const diagnostics = result.value.diagnostics;
    assertEquals(diagnostics.length, written.length, `seed ${seed}`);
    for (const w of written) {
      const bodyStart = main.indexOf(w.body);
      const found = diagnostics.filter((d) => d.span.start === bodyStart);
      const at = `seed ${seed} (${w.label})\n${w.source}`;
      assertEquals(found.map((d) => d.code), [w.code], at);
      const spans = (found[0].related ?? []).map((r) => r.span);
      assertEquals(
        spans.map((span) => main.slice(span.start, span.end)),
        w.expected,
        at,
      );
      for (const span of spans) {
        assert(
          span.start >= bodyStart && span.end <= bodyStart + w.body.length,
          `a location lies outside the body: ${at}`,
        );
        assertEquals(
          main.indexOf(main.slice(span.start, span.end)),
          span.start,
          `the text of a location is not unique: ${at}`,
        );
      }
      assertEquals(
        spans.map((span) => span.start),
        spans.map((span) => span.start).toSorted((a, b) => a - b),
        `locations out of source order: ${at}`,
      );
      const key = `${w.code}: ${spans.length} locations`;
      tally[key] = (tally[key] ?? 0) + 1;
    }
  }
  assertEquals(tally, {
    "failure-contract/001: 1 locations": 13,
    "failure-contract/001: 2 locations": 21,
    "failure-contract/001: 3 locations": 12,
    "failure-contract/001: 4 locations": 2,
    "requirement-contract/001: 1 locations": 8,
    "requirement-contract/001: 2 locations": 21,
    "requirement-contract/001: 3 locations": 13,
    "requirement-contract/001: 4 locations": 6,
  });
});
