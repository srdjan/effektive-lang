// Laws BP2-20.L1 to L3 over services. L1: for each prelude name, a pipeline
// stage `x |> s(a)` with an effectful left value and the call `s(x, a)` lower
// to IR with the same effect sets, and the validator accepts both. A prelude
// name that is direct-only gives one exact diagnostic as a stage, and its call
// form validates. L2: a `layer(...)` call changes no later checker result,
// rejects a service with a `borrow` parameter in the checker and the validator,
// and discharges `Scope` from its acquisition. L3: the architecture matrix
// couples two exports that share a mutable capability unless one access set is
// a strict subset of the other or one export calls the other, and it prints the
// same text for each render and each module order. A law of tested seeds is not
// a proof.

import { assert, assertEquals } from "@std/assert";
import {
  type LowerError,
  type ModuleIR,
  PRELUDE_NAMES,
  Program,
  type Result,
  type Revision,
} from "../src/core/frontend.ts";
import { formatArchitectureMatrix } from "../src/core/frontend.ts";
import { type Effects, type Expr, SCOPE_CAPABILITY } from "../src/core/ir.ts";
import { makeRandom } from "../scripts/lib.ts";
import { validateRevision } from "./validate_helpers.ts";
import { permuteDeclarations, tokenize } from "./support/eff_program.ts";
import { pick } from "./support/predicate_gen.ts";

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

type Compiled = {
  readonly revision: Revision;
  readonly messages: readonly string[];
  readonly lowered: Map<string, Result<ModuleIR, LowerError>>;
};

function compile(files: Readonly<Record<string, string>>): Compiled {
  const updated = Program("").update({
    set: new Map([["effektive.json", "{}"], ...Object.entries(files)]),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  return finish(updated.value);
}

/** Compiles a project whose configuration is one of its files. */
function updateFiles(files: Readonly<Record<string, string>>): Compiled {
  const updated = Program("").update({ set: new Map(Object.entries(files)) });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  return finish(updated.value);
}

function finish(revision: Revision): Compiled {
  const lowered = new Map<string, Result<ModuleIR, LowerError>>();
  for (const name of revision.moduleNames()) {
    const result = revision.lowered(name);
    if (result !== undefined) lowered.set(name, result);
  }
  return {
    revision,
    messages: revision.diagnostics.map((item) =>
      `${item.code} ${item.message}`
    ),
    lowered,
  };
}

/** The validator messages of all modules. A message has its path prefix cut. */
function validatorMessages(
  revision: Revision,
  lowered: ReadonlyMap<string, Result<ModuleIR, LowerError>>,
): readonly string[] {
  return [...validateRevision(revision, lowered)].flatMap(([name, found]) =>
    found.map((item) =>
      `${name} ${item.code} ${item.message.replace(/^\S+: /, "")}`
    )
  );
}

const tally = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const sorted = (counts: Map<string, number>): readonly [string, number][] =>
  [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const below = (random: () => number, bound: number): number =>
  Math.floor(random() * bound);

// ------------------------------------------------------------------ L1

/** The module head of each stage program. Each prefix method is readonly. */
const HEAD = `export type Int = int
export type Text = string
error Stop = {}
error Boom = { n: Int }
service Cfg {
  readonly limit(): Int
  readonly label(): Text
}
service Feed { readonly pull(): Int fails Stop }
service First { one(): Int }
service Src { feed(): Stream<Int> }
`;

/** The effect statements that make the left value effectful. */
const PREFIXES = ["Cfg.limit(); ", "Cfg.label(); ", "Feed.pull(); "] as const;

type StageRow = {
  readonly name: string;
  readonly value: string;
  readonly pipe: string;
  readonly call: string;
};

const INT = "Cfg.limit()";
const LIST = "[Cfg.limit()]";
const JOB = "defer(Feed.pull())";

/** The prelude names that accept a pipeline stage, with the call form. */
const STAGES: readonly StageRow[] = [
  { name: "text", value: INT, pipe: "text", call: "text(lead())" },
  { name: "Some", value: INT, pipe: "Some", call: "Some(lead())" },
  { name: "div", value: INT, pipe: "div(2)", call: "div(lead(), 2)" },
  { name: "trunc", value: INT, pipe: "trunc", call: "trunc(lead())" },
  { name: "floor", value: INT, pipe: "floor", call: "floor(lead())" },
  { name: "round", value: INT, pipe: "round", call: "round(lead())" },
  { name: "ceil", value: INT, pipe: "ceil", call: "ceil(lead())" },
  { name: "len", value: "Cfg.label()", pipe: "len", call: "len(lead())" },
  { name: "at", value: LIST, pipe: "at(0)", call: "at(lead(), 0)" },
  { name: "sort", value: LIST, pipe: "sort", call: "sort(lead())" },
  {
    name: "map",
    value: LIST,
    pipe: "map((n: Int) => n)",
    call: "map(lead(), (n: Int) => n)",
  },
  {
    name: "filter",
    value: LIST,
    pipe: "filter((n: Int) => true)",
    call: "filter(lead(), (n: Int) => true)",
  },
  {
    name: "fold",
    value: LIST,
    pipe: "fold(0, (a: Int, n: Int) => a)",
    call: "fold(lead(), 0, (a: Int, n: Int) => a)",
  },
  { name: "scoped", value: JOB, pipe: "scoped", call: "scoped(lead())" },
  { name: "run", value: JOB, pipe: "run", call: "run(lead())" },
  {
    name: "forkScoped",
    value: "defer(Cfg.limit())",
    pipe: "forkScoped",
    call: "forkScoped(lead())",
  },
  {
    name: "provide",
    value: "layer(First, { const v = Feed.pull(); { one: () => v } })",
    pipe: "provide(First.one())",
    call: "provide(lead(), First.one())",
  },
  {
    name: "retrySchedule",
    value: "((e: Stop, attempt: Int): Option<Duration> => None)",
    pipe: "retrySchedule",
    call: "retrySchedule(lead())",
  },
  { name: "fail", value: "Boom({ n: 1 })", pipe: "fail", call: "fail(lead())" },
  {
    name: "all",
    value: "[defer(Cfg.limit())]",
    pipe: "all({ concurrency: 2 })",
    call: "all(lead(), { concurrency: 2 })",
  },
];

type DirectRow = {
  readonly name: string;
  readonly value: string;
  readonly pipe: string;
  /** The direct call, or "" when no call form is built. */
  readonly call: string;
};

/** The prelude names that need direct call syntax. */
const DIRECT: readonly DirectRow[] = [
  { name: "defer", value: INT, pipe: "defer", call: "defer(lead())" },
  { name: "log", value: "Cfg.label()", pipe: "log", call: "log(lead())" },
  { name: "makeRef", value: INT, pipe: "makeRef", call: "makeRef(lead())" },
  {
    name: "race",
    value: "defer(Cfg.limit())",
    pipe: "race(defer(Cfg.limit()))",
    call: "race(lead(), defer(Cfg.limit()))",
  },
  {
    name: "repeat",
    value: "defer(Cfg.limit())",
    pipe: "repeat({ times: 2 })",
    call: "repeat(lead(), { times: 2 })",
  },
  {
    name: "retry",
    value: "Feed.pull()",
    pipe: "retry({ times: 1 })",
    call: "retry(lead(), { times: 1 })",
  },
  {
    name: "runStream",
    value: "Src.feed()",
    pipe: "runStream(takeSink(2))",
    call: "",
  },
  { name: "sleep", value: "5s", pipe: "sleep", call: "sleep(lead())" },
  {
    name: "timeout",
    value: "defer(Cfg.limit())",
    pipe: "timeout(5s)",
    call: "timeout(lead(), 5s)",
  },
  {
    name: "transduceStream",
    value: "Src.feed()",
    pipe: "transduceStream(takeSink(2))",
    call: "transduceStream(lead(), takeSink(2))",
  },
  {
    name: "uninterruptible",
    value: "defer(Cfg.limit())",
    pipe: "uninterruptible",
    call: "uninterruptible(lead())",
  },
];

/**
 * The remaining prelude names, with the exact diagnostics that the pipe form
 * `lead() |> name` gives. Each name has an arity or an argument form that a
 * single left value cannot meet, so none is a stage.
 */
const OTHER: readonly (readonly [string, readonly string[]])[] = [
  ["None", ["type-mismatch/008 `None` is a value, not a function"]],
  ["bufferStream", [
    "type-mismatch/004 `bufferStream` takes 2 arguments, but 1 is given",
  ]],
  ["getRef", [
    "type-mismatch/010 `getRef` needs a Ref value",
    "type-mismatch/010 `getRef` requires direct call syntax",
  ]],
  ["layer", ["type-mismatch/004 `layer` takes 2 arguments, but 1 is given"]],
  ["mergeLayers", [
    "type-mismatch/004 `mergeLayers` takes 2 arguments, but 1 is given",
  ]],
  ["now", ["type-mismatch/004 `now` takes 0 arguments, but 1 is given"]],
  ["random", ["type-mismatch/004 `random` takes 0 arguments, but 1 is given"]],
  ["randomInt", [
    "type-mismatch/004 `randomInt` takes 2 arguments, but 1 is given",
  ]],
  ["schema", ["type-mismatch/004 `schema` takes 0 arguments, but 1 is given"]],
  ["schemaArray", [
    "type-mismatch/010 `schemaArray` needs a Schema value",
    "type-mismatch/010 `schemaArray` requires direct call syntax",
  ]],
  ["schemaConstructorDefault", [
    "type-mismatch/004 `schemaConstructorDefault` takes 2 arguments, but 1 is given",
  ]],
  ["schemaDecode", [
    "type-mismatch/010 `schemaDecode` requires direct call syntax",
    "type-mismatch/010 `schemaDecode` with one argument needs an expected target type",
  ]],
  ["schemaDefaultKey", [
    "type-mismatch/004 `schemaDefaultKey` takes 2 arguments, but 1 is given",
  ]],
  ["schemaEncode", [
    "type-mismatch/010 `schemaEncode` requires direct call syntax",
  ]],
  ["schemaMake", [
    "type-mismatch/004 `schemaMake` takes 2 arguments, but 1 is given",
  ]],
  ["schemaNullToMissingKey", [
    "type-mismatch/010 `schemaNullToMissingKey` needs a Schema value",
    "type-mismatch/010 `schemaNullToMissingKey` requires direct call syntax",
  ]],
  ["schemaOptionFromOptionalKey", [
    "type-mismatch/010 `schemaOptionFromOptionalKey` needs a Schema value",
    "type-mismatch/010 `schemaOptionFromOptionalKey` requires direct call syntax",
  ]],
  ["schemaOptionalFromRequired", [
    "type-mismatch/004 `schemaOptionalFromRequired` takes 4 arguments, but 1 is given",
  ]],
  ["schemaOptionalKey", [
    "type-mismatch/010 `schemaOptionalKey` needs a Schema value",
    "type-mismatch/010 `schemaOptionalKey` requires direct call syntax",
  ]],
  ["schemaOptionalTransform", [
    "type-mismatch/004 `schemaOptionalTransform` takes 4 arguments, but 1 is given",
  ]],
  ["schemaRecursive", [
    "type-mismatch/010 `schemaRecursive` requires direct call syntax",
    "type-mismatch/010 `schemaRecursive` needs an expected Schema type",
  ]],
  ["schemaStruct", [
    "type-mismatch/010 `schemaStruct` needs a record of required Schema fields",
    "type-mismatch/010 `schemaStruct` requires direct call syntax",
  ]],
  ["schemaTransform", [
    "type-mismatch/004 `schemaTransform` takes 4 arguments, but 1 is given",
  ]],
  ["schemaUnion", [
    "type-mismatch/010 `schemaUnion` needs an inline list of Schema branches",
    "type-mismatch/010 `schemaUnion` requires direct call syntax",
  ]],
  ["setRef", [
    "type-mismatch/004 `setRef` takes 2 arguments, but 1 is given",
  ]],
  ["sinkForEach", [
    "type-mismatch/010 `sinkForEach` needs a one-argument callback with an annotated input",
    "type-mismatch/010 `sinkForEach` requires an inline arrow callback",
    "type-mismatch/010 `sinkForEach` requires direct call syntax",
  ]],
  ["takeSink", [
    "type-mismatch/010 `takeSink` needs a positive safe integer literal count",
    "type-mismatch/010 `takeSink` requires direct call syntax",
    "type-mismatch/010 `takeSink` needs an expected Sink type to determine its input",
  ]],
  ["unfold", ["type-mismatch/004 `unfold` takes 2 arguments, but 1 is given"]],
  ["updateRef", [
    "type-mismatch/004 `updateRef` takes 2 arguments, but 1 is given",
  ]],
];

/** A program with the left value `lead` and one probe expression. */
function stageProgram(prefix: string, value: string, probe: string): string {
  return `${HEAD}const lead = () ~> { ${prefix}${value} }
const probe = () ${probe.startsWith("defer(") ? "=>" : "~>"} ${probe}
`;
}

function probeBody(module: ModuleIR, where: string): Expr {
  const found = module.declarations.find((item) =>
    item.kind === "function" && item.name === "probe"
  );
  if (found === undefined || found.kind !== "function") {
    throw new Error(`${where}: the module has no function probe`);
  }
  return found.body;
}

const unique = <T extends string>(items: readonly T[]): readonly T[] =>
  [...new Set(items)].sort();

const union = (...sets: readonly Effects[]): Effects => ({
  failures: unique(sets.flatMap((set) => set.failures)),
  requirements: unique(sets.flatMap((set) => set.requirements)),
});

/** The sorted effect sets of one expression. */
const normalized = (set: Effects): Effects => union(set);

function lowerOk(compiled: Compiled, where: string): ModuleIR {
  assertEquals(compiled.messages, [], where);
  return lowerOkIn(compiled, where);
}

/** The IR of module `m`, after the validator accepts the whole project. */
function lowerOkIn(compiled: Compiled, where: string): ModuleIR {
  assertEquals(compiled.messages, [], where);
  const result = compiled.lowered.get("m");
  if (result === undefined || !result.ok) {
    throw new Error(`${where}: the module must lower`);
  }
  assertEquals(
    validatorMessages(compiled.revision, compiled.lowered),
    [],
    `${where}: validator`,
  );
  return result.value;
}

function sweepStages(
  counts: Map<string, number>,
  seeds: readonly number[],
): void {
  for (const seed of seeds) {
    const random = makeRandom(seed);
    for (const [step, row] of STAGES.entries()) {
      const picked = Array.from(
        { length: 1 + below(random, 3) },
        () => pick(random, PREFIXES),
      ).join("");
      const where = `seed ${seed}, step ${step}, ${row.name}, prefix ${picked}`;
      const piped = compile({
        "m.eff": stageProgram(picked, row.value, `lead() |> ${row.pipe}`),
      });
      const called = compile({
        "m.eff": stageProgram(picked, row.value, row.call),
      });
      const pipeIr = lowerOk(piped, `${where}: pipe`);
      const callIr = lowerOk(called, `${where}: call`);
      const pipeBody = probeBody(pipeIr, where);
      const callBody = probeBody(callIr, where);
      assertEquals(
        normalized(pipeBody.effects),
        normalized(callBody.effects),
        `${where}: body effects`,
      );
      assert(pipeBody.kind === "block", `${where}: the pipe lowers to a block`);
      assertEquals(pipeBody.steps.length, 1, `${where}: one binding`);
      const [bind] = pipeBody.steps;
      assert(bind.kind === "bind", `${where}: the step binds the left value`);
      assertEquals(
        union(bind.value.effects, pipeBody.result.effects),
        normalized(callBody.effects),
        `${where}: left value and stage give the call effects`,
      );
      tally(counts, "stage accepted");
    }
  }
}

for (const seeds of [[1, 2], [3, 4], [5, 6], [7, 8]]) {
  Deno.test(`BP2-20.L1: a stage and its call form lower to equal effect sets, seeds ${seeds.join(" and ")}`, () => {
    const counts = new Map<string, number>();
    sweepStages(counts, seeds);
    assertEquals(sorted(counts), [["stage accepted", 40]]);
  });
}

Deno.test("BP2-20.L1: a direct-only name rejects a stage with one message and validates as a call", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (const [step, row] of DIRECT.entries()) {
      const picked = Array.from(
        { length: 1 + below(random, 3) },
        () => pick(random, PREFIXES),
      ).join("");
      const where = `seed ${seed}, step ${step}, ${row.name}, prefix ${picked}`;
      const piped = compile({
        "m.eff": stageProgram(picked, row.value, `lead() |> ${row.pipe}`),
      });
      assertEquals(
        piped.messages,
        [`type-mismatch/010 \`${row.name}\` requires direct call syntax`],
        where,
      );
      tally(counts, "direct rejected");
      if (row.call === "") continue;
      const called = compile({
        "m.eff": stageProgram(picked, row.value, row.call),
      });
      lowerOk(called, `${where}: call`);
      tally(counts, "direct call accepted");
    }
  }
  assertEquals(sorted(counts), [
    ["direct call accepted", 80],
    ["direct rejected", 88],
  ]);
});

Deno.test("BP2-20.L1: each other prelude name gives its exact diagnostics as a stage", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (const [step, [name, expected]] of OTHER.entries()) {
      const picked = pick(random, PREFIXES);
      const piped = compile({
        "m.eff": stageProgram(picked, INT, `lead() |> ${name}`),
      });
      assertEquals(
        piped.messages,
        expected,
        `seed ${seed}, step ${step}, ${name}, prefix ${picked}`,
      );
      tally(counts, "other rejected");
    }
  }
  assertEquals(sorted(counts), [["other rejected", 232]]);
});

Deno.test("BP2-20.L1: the three tables cover each prelude name once", () => {
  const names = [
    ...STAGES.map((row) => row.name),
    ...DIRECT.map((row) => row.name),
    ...OTHER.map(([name]) => name),
  ].sort();
  assertEquals(names, [...PRELUDE_NAMES].sort());
});

// ------------------------------------------------------------------ L2

type LayerCase = {
  readonly files: Readonly<Record<string, string>>;
  readonly later: readonly string[];
};

/** A layer for a service of `count` methods, then a later record literal. */
const LATER_ROWS: readonly (readonly [
  methods: string,
  layerFields: string,
  laterFields: string,
  expected: readonly string[],
])[] = [
  [
    "one(): Int",
    "one: () => 1",
    "one: () ~> Cfg.limit()",
    [
      "type-mismatch/003 the field `one` has type () ~> Int with Cfg.limit, but () => Int is expected",
    ],
  ],
  [
    "one(): Int\n  two(): Int",
    "one: () => 1, two: () => 2",
    "one: () => 1, two: () ~> Cfg.limit()",
    [
      "type-mismatch/003 the field `two` has type () ~> Int with Cfg.limit, but () => Int is expected",
    ],
  ],
  [
    "one(): Int\n  two(): Int",
    "one: () => 1, two: () => 2",
    "one: () => 3, two: () => 4",
    [],
  ],
];

function layerModule(
  methods: string,
  layerFields: string,
  laterFields: string,
  layers: number,
): string {
  const type = methods.includes("two")
    ? "{ one: () => Int, two: () => Int }"
    : "{ one: () => Int }";
  const decls = Array.from(
    { length: layers },
    (_, i) =>
      `  const l${i}: Layer<First> = layer(First, { ${layerFields} })\n`,
  ).join("");
  return `export type Int = int
export service Cfg { readonly limit(): Int }
export service First {
  ${methods}
}
export const probe = (): Int => {
${decls}  const later: ${type} = { ${laterFields} }
  0
}
`;
}

Deno.test("BP2-20.L2: a preceding layer call does not change a later checker result", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 6; step++) {
      const [methods, layerFields, laterFields, expected] = pick(
        random,
        LATER_ROWS,
      );
      const layers = 1 + below(random, 3);
      const where =
        `seed ${seed}, step ${step}, layers ${layers}, ${laterFields}`;
      const without = compile({
        "m.eff": layerModule(methods, layerFields, laterFields, 0),
      });
      const withLayer = compile({
        "m.eff": layerModule(methods, layerFields, laterFields, layers),
      });
      assertEquals(without.messages, expected, `${where}: no layer`);
      assertEquals(withLayer.messages, expected, `${where}: with layer`);
      tally(
        counts,
        expected.length === 0 ? "later accepted" : "later rejected",
      );
    }
  }
  assertEquals(sorted(counts), [
    ["later accepted", 17],
    ["later rejected", 31],
  ]);
});

/** A host service in `host.effi` with a layer for it in `m.eff`. */
type BorrowRow = {
  /** The method lines of the host service, with `BORROW` for each borrow. */
  readonly methods: string;
  readonly fields: string;
  /** The index of the method that the validator forgery marks as borrowed. */
  readonly forged: number;
};

const BORROW_ROWS: readonly BorrowRow[] = [
  {
    methods: "  read(BORROWh: Handle): Txt",
    fields: 'read: (_h) => "ok"',
    forged: 0,
  },
  {
    methods: "  stat(): Txt\n  read(BORROWh: Handle): Txt",
    fields: 'stat: () => "ok", read: (_h) => "ok"',
    forged: 1,
  },
  {
    methods: "  read(BORROWh: Handle): Txt\n  stat(): Txt",
    fields: 'read: (_h) => "ok", stat: () => "ok"',
    forged: 0,
  },
];

function hostFiles(
  row: BorrowRow,
  borrow: boolean,
): Readonly<Record<string, string>> {
  return {
    "effektive.json": JSON.stringify({
      host: { files: { interface: "./host.effi", module: "./adapter.ts" } },
    }),
    "host.effi": `export opaque type Handle
export type Txt = string
export service Files {
${row.methods.replace("BORROW", borrow ? "borrow " : "")}
}
`,
    "m.eff": `import { Files } from "host:files"
export const impl: Layer<Files> = layer(Files, { ${row.fields} })
`,
  };
}

Deno.test("BP2-20.L2: a layer for a service with a borrow parameter is rejected by the checker and the validator", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 4; step++) {
      const row = pick(random, BORROW_ROWS);
      const where = `seed ${seed}, step ${step}, ${row.fields}`;
      const borrowed = updateFiles(hostFiles(row, true));
      assertEquals(
        borrowed.messages,
        [
          "type-mismatch/010 `layer` cannot implement Files: service methods with `borrow` parameters are host-interface only",
        ],
        `${where}: checker`,
      );
      tally(counts, "checker rejected");
      const plain = updateFiles(hostFiles(row, false));
      const ir = lowerOkIn(plain, `${where}: twin`);
      const forgedIr: ModuleIR = {
        ...ir,
        imports: ir.imports.map((imported) => ({
          ...imported,
          services: imported.services.map((service) => ({
            ...service,
            methods: service.methods.map((method, index) =>
              index === row.forged ? { ...method, borrows: [true] } : method
            ),
          })),
        })),
      };
      const lowered = new Map(plain.lowered);
      lowered.set("m", { ok: true, value: forgedIr });
      assertEquals(
        validatorMessages(plain.revision, lowered),
        [
          "m validation/002 layer cannot implement Files with borrow parameters",
        ],
        `${where}: validator`,
      );
      tally(counts, "validator rejected");
      tally(counts, "twin accepted");
    }
  }
  assertEquals(sorted(counts), [
    ["checker rejected", 32],
    ["twin accepted", 32],
    ["validator rejected", 32],
  ]);
});

type ScopeRow = {
  readonly statements: string;
  readonly type: string;
  readonly expected: readonly string[];
};

const SCOPE_ROWS: readonly ScopeRow[] = [
  {
    statements: "forkScoped(Note.write())",
    type: "Note.write",
    expected: ["cap:m#Note.write"],
  },
  {
    statements: "forkScoped(Note.write())\n  forkScoped(Note.write())",
    type: "Note.write",
    expected: ["cap:m#Note.write"],
  },
  {
    statements: "forkScoped(Note.write())\n  forkScoped(Note.read())",
    type: "Note.read | Note.write",
    expected: ["cap:m#Note.read", "cap:m#Note.write"],
  },
];

function scopeFiles(row: ScopeRow): Readonly<Record<string, string>> {
  return {
    "m.eff": `export type Int = int
export service Note {
  write(): void
  read(): void
}
export service Bg { idempotent ping(): Int }
export const bg: Layer<Bg, never, ${row.type}> = layer(Bg, {
  ${row.statements}
  { ping: () => 1 }
})
`,
  };
}

Deno.test("BP2-20.L2: an accepted layer has no Scope requirement and validates", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 4; step++) {
      const row = pick(random, SCOPE_ROWS);
      const where = `seed ${seed}, step ${step}, ${row.statements}`;
      const compiled = compile(scopeFiles(row));
      const ir = lowerOk(compiled, where);
      const found = ir.declarations.find((item) =>
        item.kind === "constant" && item.name === "bg"
      );
      assert(found?.kind === "constant", `${where}: no constant bg`);
      assert(found.type.kind === "provider", `${where}: bg is a provider`);
      assertEquals(
        found.type.acquisition.effects.requirements,
        row.expected,
        `${where}: acquisition requirements`,
      );
      tally(counts, "layer accepted");
      const forgedIr: ModuleIR = {
        ...ir,
        declarations: ir.declarations.map((item) =>
          item.kind === "constant" && item.name === "bg"
            ? {
              ...item,
              value: {
                ...item.value,
                effects: {
                  ...item.value.effects,
                  requirements: [
                    ...item.value.effects.requirements,
                    SCOPE_CAPABILITY,
                  ],
                },
              },
            }
            : item
        ),
      };
      const lowered = new Map(compiled.lowered);
      lowered.set("m", { ok: true, value: forgedIr });
      assertEquals(
        validatorMessages(compiled.revision, lowered),
        [
          "m validation/003 expected [], recorded [cap:effect/Scope]",
          "m validation/007 a module constant needs a pure initializer with empty sets; recorded pure, failures [], requirements [cap:effect/Scope]",
        ],
        `${where}: forged Scope`,
      );
      tally(counts, "forged Scope rejected");
    }
  }
  assertEquals(sorted(counts), [
    ["forged Scope rejected", 32],
    ["layer accepted", 32],
  ]);
});

// ------------------------------------------------------------------ L3

const METHODS = [
  ["S0", "peek", 0],
  ["S0", "put", 1],
  ["S0", "fire", 2],
  ["S1", "peek", 0],
  ["S1", "put", 1],
  ["S1", "fire", 2],
  ["S2", "peek", 0],
  ["S2", "put", 1],
  ["S2", "fire", 2],
] as const;

const SERVICE_PORTS = ["S0", "S1", "S2"]
  .map((name) =>
    `export service ${name} {
  readonly peek(): Int
  idempotent put(): Int
  fire(): Int
}
`
  )
  .join("");

const PORTS = `export type Int = int
${SERVICE_PORTS}`;

type Export = {
  readonly module: "a" | "b";
  readonly name: string;
  /** The own methods, as indexes into METHODS. */
  readonly own: readonly number[];
  /** The export that this export calls, or -1. */
  readonly callee: number;
  /** Whether the call goes through a non-exported helper. */
  readonly hidden: boolean;
};

/** The exports of one generated program. */
function drawExports(random: () => number): readonly Export[] {
  const count = 3 + below(random, 3);
  const exports: Export[] = [];
  for (let i = 0; i < count; i++) {
    const module = below(random, 2) === 0 ? "a" : "b";
    const own = Array.from(
      { length: below(random, 4) },
      () => below(random, METHODS.length),
    );
    const earlier = exports.flatMap((item, at) =>
      item.module === module ? [at] : []
    );
    const callee = earlier.length > 0 && below(random, 2) === 0
      ? pick(random, earlier)
      : -1;
    exports.push({
      module,
      name: `f${i}`,
      own: [...new Set(own)].sort(),
      callee,
      hidden: below(random, 2) === 0,
    });
  }
  return exports;
}

function moduleText(
  module: "a" | "b",
  exports: readonly Export[],
): string {
  const lines = [`import { Int, S0, S1, S2 } from "./ports.eff"`];
  const reached = (index: number): readonly string[] => {
    const methods: number[] = [];
    for (let at = index; at >= 0; at = exports[at].callee) {
      methods.push(...exports[at].own);
    }
    return [...new Set(methods)].sort((x, y) => x - y).map((at) =>
      `${METHODS[at][0]}.${METHODS[at][1]}`
    );
  };
  const runs = (index: number): boolean =>
    exports[index].own.length > 0 ||
    (exports[index].callee >= 0 && runs(exports[index].callee));
  for (const [index, item] of exports.entries()) {
    if (item.module !== module) continue;
    const callee = item.callee < 0 ? undefined : exports[item.callee];
    const arrow = runs(index) ? "~>" : "=>";
    const callText = callee === undefined
      ? []
      : [item.hidden ? `via${index}()` : `${callee.name}()`];
    if (callee !== undefined && item.hidden) {
      lines.push(
        `const via${index} = (): Int ${
          runs(item.callee) ? "~>" : "=>"
        } ${callee.name}()`,
      );
    }
    const calls = [
      ...item.own.map((at) => `${METHODS[at][0]}.${METHODS[at][1]}()`),
      ...callText,
    ];
    const clause = reached(index).join(" | ");
    lines.push(
      `export const ${item.name} = (): Int ${
        clause === "" ? "" : `with ${clause} `
      }${arrow} ${calls.length === 0 ? "0" : `{ ${calls.join("; ")}; 0 }`}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function matrixFiles(
  exports: readonly Export[],
): Readonly<Record<string, string>> {
  return {
    "ports.eff": PORTS,
    "a.eff": moduleText("a", exports),
    "b.eff": moduleText("b", exports),
  };
}

type Severities = ReadonlyMap<string, number>;

/** The access severity of each service that export `index` reaches. */
function reach(exports: readonly Export[], index: number): Severities {
  const found = new Map<string, number>();
  for (
    let at = index;
    at >= 0;
    at = exports[at].callee
  ) {
    for (const method of exports[at].own) {
      const [service, , severity] = METHODS[method];
      found.set(service, Math.max(found.get(service) ?? 0, severity));
    }
  }
  return found;
}

/** Whether export `from` calls export `to` through any chain. */
function delegates(
  exports: readonly Export[],
  from: number,
  to: number,
): boolean {
  for (let at = exports[from].callee; at >= 0; at = exports[at].callee) {
    if (at === to) return true;
  }
  return false;
}

/** `weak` is at most `strong` at each of its services, and the two differ. */
function strictlyBelow(weak: Severities, strong: Severities): boolean {
  const covered = [...weak].every(([key, severity]) =>
    (strong.get(key) ?? -1) >= severity
  );
  const same = weak.size === strong.size &&
    [...weak].every(([key, severity]) => strong.get(key) === severity);
  return covered && !same;
}

const labelOf = (exports: readonly Export[], index: number): string =>
  `${exports[index].module}#${exports[index].name}`;

/** Whether one service set is inside the other, ignoring access. */
function keysNest(left: Severities, right: Severities): boolean {
  return [...left.keys()].every((key) => right.has(key)) ||
    [...right.keys()].every((key) => left.has(key));
}

type Verdict = "coupled" | "read only" | "nested" | "delegated" | "disjoint";

/** The reference verdict of the pair `i < j` from the generated specification. */
function verdict(
  exports: readonly Export[],
  i: number,
  j: number,
): Verdict {
  const left = reach(exports, i);
  const right = reach(exports, j);
  const shared = [...left].filter(([key, severity]) =>
    right.has(key) && !(severity === 0 && right.get(key) === 0)
  );
  const related = [...left.keys()].some((key) => right.has(key));
  if (!related) return "disjoint";
  if (shared.length === 0) return "read only";
  if (delegates(exports, i, j) || delegates(exports, j, i)) {
    return strictlyBelow(left, right) || strictlyBelow(right, left)
      ? "nested"
      : "delegated";
  }
  return strictlyBelow(left, right) || strictlyBelow(right, left)
    ? "nested"
    : "coupled";
}

function pairKey(left: string, right: string): string {
  return left < right ? `${left} ${right}` : `${right} ${left}`;
}

Deno.test("BP2-20.L3: the matrix couples exports that share a mutable capability unless nested or delegated", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 6; step++) {
      const exports = drawExports(random);
      const where = `seed ${seed}, step ${step}`;
      const compiled = compile(matrixFiles(exports));
      assertEquals(
        compiled.messages,
        [],
        `${where}: ${JSON.stringify(exports)}`,
      );
      const matrix = compiled.revision.architectureMatrix();
      const actual = matrix.coupled.map((pair) =>
        pairKey(pair.left, pair.right)
      ).sort();
      const expected: string[] = [];
      for (let i = 0; i < exports.length; i++) {
        for (let j = i + 1; j < exports.length; j++) {
          const kind = verdict(exports, i, j);
          tally(counts, `pair ${kind}`);
          if (kind === "coupled") {
            expected.push(pairKey(labelOf(exports, i), labelOf(exports, j)));
          }
          if (
            kind === "coupled" && keysNest(reach(exports, i), reach(exports, j))
          ) {
            tally(counts, "coupled with nested services");
          }
          if (delegates(exports, i, j) || delegates(exports, j, i)) {
            tally(
              counts,
              exports[j].callee === i && !exports[j].hidden
                ? "delegation direct"
                : "delegation through a helper or a chain",
            );
            assertEquals(
              actual.includes(
                pairKey(labelOf(exports, i), labelOf(exports, j)),
              ),
              false,
              `${where}: delegating pair ${i} ${j} is coupled`,
            );
          }
        }
      }
      assertEquals(
        actual,
        expected.sort(),
        `${where}: ${JSON.stringify(exports)}`,
      );
    }
  }
  assertEquals(sorted(counts), [
    ["coupled with nested services", 44],
    ["delegation direct", 19],
    ["delegation through a helper or a chain", 34],
    ["pair coupled", 56],
    ["pair delegated", 19],
    ["pair disjoint", 132],
    ["pair nested", 66],
    ["pair read only", 9],
  ]);
});

/** A fixed program: two exports with crossed access, and the exact text. */
const CROSSED: readonly Export[] = [
  { module: "a", name: "f0", own: [2, 3], callee: -1, hidden: false },
  { module: "a", name: "f1", own: [0, 5], callee: -1, hidden: false },
];

Deno.test("BP2-20.L3: the matrix text of crossed access is exact", () => {
  const compiled = compile(matrixFiles(CROSSED));
  assertEquals(compiled.messages, []);
  assertEquals(
    formatArchitectureMatrix(compiled.revision.architectureMatrix()),
    `Axiomatic Design Matrix (coupled): 2 exports, 2 dependencies
FR    Mode    ports#S0  ports#S1
a#f0  effect  W         R
a#f1  effect  R         W
legend: R=readonly  I=idempotent  W=write  S=Scope  .=none
coupled pairs:
  a#f0 <-> a#f1 on ports#S0, ports#S1
`,
  );
});

/** The files in a shuffled order, each module with permuted declarations. */
function shuffledFiles(
  files: Readonly<Record<string, string>>,
  random: () => number,
): Readonly<Record<string, string>> {
  const entries = Object.entries(files).map(([path, text]) =>
    [path, permuteDeclarations(tokenize(text), random).text] as const
  );
  for (let i = entries.length - 1; i > 0; i--) {
    const j = below(random, i + 1);
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  return Object.fromEntries(entries);
}

Deno.test("BP2-20.L3: the matrix text is the same for each render and each module order", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 4; step++) {
      const exports = drawExports(random);
      const where = `seed ${seed}, step ${step}: ${JSON.stringify(exports)}`;
      const files = matrixFiles(exports);
      const base = compile(files);
      assertEquals(base.messages, [], where);
      const text = formatArchitectureMatrix(base.revision.architectureMatrix());
      assertEquals(
        formatArchitectureMatrix(base.revision.architectureMatrix()),
        text,
        `${where}: second render`,
      );
      const moved = shuffledFiles(files, random);
      assert(
        Object.entries(moved).some(([path, text]) => text !== files[path]),
        `${where}: the shuffle changed no module`,
      );
      tally(counts, "module text changed");
      const shuffled = compile(moved);
      assertEquals(shuffled.messages, [], `${where}: shuffled`);
      assertEquals(
        formatArchitectureMatrix(shuffled.revision.architectureMatrix()),
        text,
        `${where}: shuffled order`,
      );
      tally(
        counts,
        text.includes("coupled pairs:") ? "text coupled" : "text plain",
      );
    }
  }
  assertEquals(sorted(counts), [
    ["module text changed", 32],
    ["text coupled", 20],
    ["text plain", 12],
  ]);
});
