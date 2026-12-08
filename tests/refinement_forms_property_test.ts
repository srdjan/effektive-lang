// Law BP2-13.L5: over generated programs of six refinement forms, the checker
// and the validator of the lowered IR agree. The forms are number spellings in
// a proof condition, error record fields, tagged records and nominal
// constructors, closed units in a checked input, the option fallback, the
// widening of `makeRef` and `unfold`, and the guarded self of a recursive
// schema. The checker answers from the revision diagnostics, and the validator
// answers from `validateRevision`. A forged IR that the checker never lowers
// must make the validator reject with an exact message. A law of tested seeds
// is not a proof.

import { assertEquals } from "@std/assert";
import {
  type LowerError,
  type ModuleIR,
  Program,
  type Result,
  type Revision,
} from "../src/core/frontend.ts";
import { makeRandom } from "../scripts/lib.ts";
import { validateRevision } from "./validate_helpers.ts";
import { pick } from "./support/predicate_gen.ts";

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

type Compiled = {
  readonly revision: Revision;
  readonly codes: readonly string[];
  readonly messages: readonly string[];
  readonly lowered: Map<string, Result<ModuleIR, LowerError>>;
};

function compile(source: string): Compiled {
  const updated = Program("").update({
    set: new Map([["effektive.json", "{}"], ["m.eff", source]]),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  const revision = updated.value;
  const lowered = new Map<string, Result<ModuleIR, LowerError>>();
  for (const name of revision.moduleNames()) {
    const result = revision.lowered(name);
    if (result !== undefined) lowered.set(name, result);
  }
  return {
    revision,
    codes: revision.diagnostics.map((item) => item.code),
    messages: revision.diagnostics.map((item) =>
      `${item.code} ${item.message}`
    ),
    lowered,
  };
}

/** The validator messages of the module `m`. */
function validatorMessages(
  revision: Revision,
  lowered: ReadonlyMap<string, Result<ModuleIR, LowerError>>,
): readonly string[] {
  const found = validateRevision(revision, lowered).get("m");
  return found === undefined
    ? ["missing"]
    : found.map((item) => `${item.code} ${item.message.replace(/^\S+: /, "")}`);
}

const tally = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const sorted = (counts: Map<string, number>): readonly [string, number][] =>
  [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** One generated case: the program text and the diagnostics the checker gives. */
type Row = readonly [text: string, expected: "accept" | string];

/**
 * Compiles `source`. The checker must give exactly `expected`, or no
 * diagnostic for "accept". When the checker accepts, the validator must
 * accept the lowered IR too.
 */
function judge(
  source: string,
  expected: string,
  where: string,
  counts: Map<string, number>,
  label: string,
): void {
  const compiled = compile(source);
  assertEquals(
    compiled.messages,
    expected === "accept" ? [] : [expected],
    `${where}: ${source}`,
  );
  if (expected === "accept") {
    assertEquals(
      validatorMessages(compiled.revision, compiled.lowered),
      [],
      `${where}: validator on ${source}`,
    );
  }
  tally(counts, `${label} ${expected === "accept" ? "accept" : "reject"}`);
}

/** Runs `steps` seeded picks of `rows` for each seed through `render`. */
function sweep<T>(
  rows: readonly T[],
  steps: number,
  render: (row: T, step: number) => readonly [string, string],
  label: (row: T) => string,
): readonly [string, number][] {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < steps; step++) {
      const row = pick(random, rows);
      const [source, expected] = render(row, step);
      judge(source, expected, `seed ${seed}, step ${step}`, counts, label(row));
    }
  }
  return sorted(counts);
}

function nodesOf(
  value: unknown,
  keep: (node: Record<string, unknown>) => boolean,
  into: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    for (const item of value) nodesOf(item, keep, into);
  } else if (typeof value === "object" && value !== null) {
    const node = value as Record<string, unknown>;
    if (keep(node)) into.push(node);
    for (const item of Object.values(node)) nodesOf(item, keep, into);
  }
  return into;
}

/** The validator messages after `forge` changes a copy of the lowered IR. */
function forgedMessages(
  source: string,
  forge: (ir: ModuleIR) => void,
  where: string,
): readonly string[] {
  const compiled = compile(source);
  assertEquals(compiled.messages, [], `${where}: base ${source}`);
  const lowered = compiled.lowered.get("m");
  if (lowered === undefined || !lowered.ok) {
    throw new Error(`${where}: the base module must lower`);
  }
  const ir: ModuleIR = JSON.parse(JSON.stringify(lowered.value));
  forge(ir);
  return validatorMessages(
    compiled.revision,
    new Map([["m", { ok: true, value: ir }]]),
  );
}

const CERTIFICATE =
  "validation/002 the proof certificate is invalid: invalid-certificate";
const NO_PROOF = "type-mismatch/013 the value of ";

// ------------------------------------------ F1: number spellings in a proof

const SMALL_HEAD = `type Int = int
type Small = int where (n) => n < 10
`;
const POS_HEAD = `type Int = int
type Pos = int where (n) => n > 0
`;

const SPELLINGS: readonly (readonly [string, string, string])[] = [
  ["small", "n < 10", "accept"],
  ["small", "n < 10.0", "accept"],
  ["small", "n < 1e1", "accept"],
  ["small", "n < 1E1", "accept"],
  ["small", "n < 1.0e1", "accept"],
  ["small", "n < 100e-1", "accept"],
  ["small", "n < 0.1e2", "accept"],
  ["small", "n < 1e+1", "accept"],
  ["small", "n <= 9.0", "accept"],
  ["small", "n <= 0.9e1", "accept"],
  ["small", "10.0 > n", "accept"],
  ["small", "1e1 > n", "accept"],
  ["small", "n < 11.0", "reject"],
  ["small", "n <= 10.0", "reject"],
  ["small", "n < 1.1e1", "reject"],
  ["small", "n < 10.5", "reject"],
  ["small", "n < 1e-1", "reject"],
  ["small", "n < 1e16", "reject"],
  ["pos", "n > 0", "accept"],
  ["pos", "n > 0.0", "accept"],
  ["pos", "n > 0e0", "accept"],
  ["pos", "n >= 1.0", "accept"],
  ["pos", "n >= 1e0", "accept"],
  ["pos", "n >= 0.1e1", "accept"],
  ["pos", "0.0 < n", "accept"],
  ["pos", "n >= 0.0", "reject"],
  ["pos", "n >= 0.5", "reject"],
  ["pos", "n > 0.5", "reject"],
];

Deno.test("BP2-13.L5: a proof with a decimal, float, or exponent spelling of a number agrees in both implementations", () => {
  assertEquals(
    sweep(SPELLINGS, 4, ([kind, cond, verdict]) => {
      const target = kind === "small" ? "Small" : "Pos";
      const head = kind === "small" ? SMALL_HEAD : POS_HEAD;
      const fallback = kind === "small" ? "1" : "1";
      return [
        `${head}export const f = (n: Int): ${target} =>\n  if (${cond}) { ${target}(n) } else { ${target}(${fallback}) }\n`,
        verdict === "accept"
          ? "accept"
          : `${NO_PROOF}${target} does not prove the required refinement ${target}`,
      ];
    }, ([kind]) => kind),
    [
      ["pos accept", 7],
      ["pos reject", 3],
      ["small accept", 15],
      ["small reject", 7],
    ],
  );
});

const DECLARED: readonly string[] = [
  "n < 10.0",
  "n < 1e1",
  "n > 0.5",
  "n >= 1E0",
];

Deno.test("BP2-13.L5: a refinement declaration with a float or exponent spelling is rejected by the checker", () => {
  assertEquals(
    sweep(DECLARED, 2, (cond) => [
      `type Int = int\ntype S = int where (n) => ${cond}\nexport const f = (n: Int): Int => n\n`,
      "declaration/018 a refinement needs integer literals",
    ], () => "declared"),
    [["declared reject", 16]],
  );
});

const FORGED_TYPES: readonly (readonly [string, Record<string, unknown>])[] = [
  ["number", { kind: "primitive", name: "number" }],
  ["Duration", { kind: "named", id: "type:effect/Duration" }],
  ["Instant", { kind: "named", id: "type:effect/Instant" }],
];

const FORGED_CONDS: readonly (readonly [string, string, string])[] = [
  ["small", "n < 10", "10"],
  ["small", "n <= 9", "9"],
  ["pos", "n > 0", "0"],
  ["pos", "n >= 1", "1"],
];

Deno.test("BP2-13.L5: a literal of another type does not establish an integer fact in the validator", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 3; step++) {
      const [kind, cond, value] = pick(random, FORGED_CONDS);
      const [typeName, forgedType] = pick(random, FORGED_TYPES);
      const target = kind === "small" ? "Small" : "Pos";
      const head = kind === "small" ? SMALL_HEAD : POS_HEAD;
      const source =
        `${head}export const f = (n: Int): ${target} =>\n  if (${cond}) { ${target}(n) } else { ${target}(1) }\n`;
      const found = forgedMessages(source, (ir) => {
        const literals = nodesOf(
          ir.declarations,
          (node) =>
            node.kind === "binary" &&
            (node.right as Record<string, unknown>).kind === "literal",
        );
        assertEquals(
          literals.length,
          1,
          `seed ${seed}, step ${step}: ${source}`,
        );
        Object.assign(literals[0].right as Record<string, unknown>, {
          type: forgedType,
        });
      }, `seed ${seed}, step ${step}`);
      assertEquals(
        found,
        typeName === "number" ? [CERTIFICATE] : [
          `validation/002 the recomputed type ${value} does not fit the recorded type ${typeName}`,
          CERTIFICATE,
        ],
        `seed ${seed}, step ${step}: ${source}`,
      );
      tally(counts, typeName);
    }
  }
  assertEquals(sorted(counts), [["Duration", 9], ["Instant", 4], [
    "number",
    11,
  ]]);
});

// ------------------------------------------------- F2: error record fields

const FIELDS = ["n", "count", "value"] as const;
const BINDINGS = ["e", "err"] as const;

const ERROR_HEAD = (field: string): string =>
  `type Int = int
type Pos = int where (n) => n > 0
error PlainErr = { ${field}: int }
error PosErr = { ${field}: Pos }
const failPlain = (n: Int): Int fails PlainErr ~> fail(PlainErr({ ${field}: n }))
const failPos = (n: Pos): Int fails PosErr ~> fail(PosErr({ ${field}: n }))
`;

/** The lines that copy the error `depth` times, and the name of the last copy. */
function aliasLines(binding: string, depth: number): readonly [string, string] {
  const names = ["c1", "c2"].slice(0, depth);
  const lines = names.map((name, index) =>
    `const ${name} = ${index === 0 ? binding : names[index - 1]}\n      `
  ).join("");
  return [lines, depth === 0 ? binding : names[depth - 1]];
}

type ErrorRow = readonly [
  kind: "plain" | "refined",
  depth: number,
  guarded: boolean,
  template: string,
  verdict: string,
];

// A template is a guard or a use over the placeholder `$`. A plain field
// needs a guard that proves `$ > 0`. A refined field carries `$ > 0` already.
const ERROR_ROWS: readonly ErrorRow[] = [
  ["plain", 0, true, "$ > 0", "accept"],
  ["plain", 1, true, "$ > 0", "accept"],
  ["plain", 2, true, "$ > 3", "accept"],
  ["plain", 1, true, "$ >= 1", "accept"],
  ["plain", 2, true, "$ >= 4", "accept"],
  ["plain", 0, true, "$ >= 0", "reject"],
  ["plain", 1, true, "$ < 5", "reject"],
  ["plain", 2, true, "$ >= 0", "reject"],
  ["refined", 0, false, "$", "accept"],
  ["refined", 1, false, "$", "accept"],
  ["refined", 2, false, "$ + 1", "accept"],
  ["refined", 1, false, "$ + 2", "accept"],
  ["refined", 2, false, "$ - 1", "reject arithmetic"],
  ["refined", 0, false, "$ - 1", "reject arithmetic"],
];

Deno.test("BP2-13.L5: an error record field proves, aliases, and assumes a refinement the same way in both implementations", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 4; step++) {
      const [kind, depth, guarded, template, verdict] = pick(
        random,
        ERROR_ROWS,
      );
      const field = pick(random, FIELDS);
      const binding = pick(random, BINDINGS);
      const [lines, last] = aliasLines(binding, depth);
      // The guard reads the error itself, and the use reads the last copy.
      const use = template.replace("$", `${last}.${field}`);
      const guard = template.replace("$", `${binding}.${field}`);
      const body = guarded
        ? `if (${guard}) { Pos(${last}.${field}) } else { Pos(1) }`
        : `Pos(${use})`;
      const source = kind === "plain"
        ? `${ERROR_HEAD(field)}export const f = (n: Int): Pos ~>
  try {
    failPlain(n)
    Pos(1)
  } catch {
    PlainErr(${binding}) => {
      ${lines}${body}
    }
  }
`
        : `${ERROR_HEAD(field)}export const f = (n: Pos): Pos ~>
  try {
    failPos(n)
    Pos(1)
  } catch {
    PosErr(${binding}) => {
      ${lines}${body}
    }
  }
`;
      judge(
        source,
        verdict === "accept"
          ? "accept"
          : verdict === "reject"
          ? `${NO_PROOF}Pos does not prove the required refinement Pos`
          : "type-mismatch/013 the arithmetic result does not prove the required refinement Pos",
        `seed ${seed}, step ${step}`,
        counts,
        kind,
      );
    }
  }
  assertEquals(sorted(counts), [
    ["plain accept", 11],
    ["plain reject", 6],
    ["refined accept", 12],
    ["refined reject", 3],
  ]);
});

// ------------------------------------- F3: closed units in a checked input

const UNITS = ["10ms", "3s", "250ms", "2s"] as const;

// [schema type, head, call, result type, error] for a checked input.
const CHECKED_INPUTS: readonly (readonly [
  string,
  string,
  string,
  string,
  string,
  string,
])[] = [
  [
    "bare make",
    "",
    "schemaMake(sch, $)",
    "Duration",
    "SchemaIssue",
    "type-mismatch/003 the schema make input",
  ],
  [
    "bare encode",
    "",
    "schemaEncode(sch, $)",
    "Duration",
    "SchemaError",
    "type-mismatch/003 the schema encode input",
  ],
  [
    "record make",
    "type Ev = { at: Duration }\n",
    "schemaMake(sch, { at: $ })",
    "Ev",
    "SchemaIssue",
    "type-mismatch/003 the field `at`",
  ],
  [
    "record encode",
    "type Ev = { at: Duration }\n",
    "schemaEncode(sch, { at: $ })",
    "Ev",
    "SchemaError",
    "type-mismatch/003 the field `at`",
  ],
];

// [name, head, argument with `$` for the unit, exact validator message]
const FORGED_ARGUMENTS: readonly (readonly [
  string,
  string,
  string,
  string,
])[] = [
  [
    "bare",
    "const h = (d: Duration): Duration => d\n",
    "$",
    "validation/002 the argument has type int, which does not fit the parameter Duration",
  ],
  [
    "record",
    "type Ev = { at: Duration }\nconst h = (e: Ev): Duration => e.at\n",
    "{ at: $ }",
    "validation/002 the value of at has type int, which does not fit Duration",
  ],
];

Deno.test("BP2-13.L5: a raw number does not fit a closed unit in a checked input, in the checker and the validator", () => {
  const counts = new Map<string, number>();
  const forged = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 2; step++) {
      const [name, head, argument, message] = pick(random, FORGED_ARGUMENTS);
      const unit = pick(random, UNITS);
      // `f` has an inferred input, so a call of `f` checks its argument raw.
      const program = `${head}export const f = (x): Duration ~> h(x)
export const g = (): Duration fails SchemaError ~> f(${
        argument.replace("$", unit)
      })
`;
      const found = forgedMessages(program, (ir) => {
        const calls = nodesOf(
          ir.declarations,
          (node) =>
            node.kind === "call" &&
            JSON.stringify(node.callee).includes("m#f"),
        );
        assertEquals(calls.length, 1, `seed ${seed}, step ${step}`);
        // The forged argument is the number of the unit, without the unit.
        for (
          const nominal of nodesOf(
            calls[0].arguments,
            (node) => node.kind === "nominal",
          )
        ) {
          const inner = nominal.value as Record<string, unknown>;
          for (const key of Object.keys(nominal)) delete nominal[key];
          Object.assign(nominal, inner);
        }
      }, `seed ${seed}, step ${step}`);
      assertEquals(found, [message], `seed ${seed}, step ${step}: ${program}`);
      tally(forged, name);
    }
  }
  assertEquals(sorted(forged), [["bare", 7], ["record", 9]]);
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 2; step++) {
      const [name, head, call, result, error, rawMessage] = pick(
        random,
        CHECKED_INPUTS,
      );
      const unit = pick(random, UNITS);
      const schemaType = result;
      const program = (input: string): string =>
        `${head}const sch: Schema<${schemaType}> = schema()
export const f = (): ${result} fails ${error} ~> ${call.replace("$", input)}
`;
      const where = `seed ${seed}, step ${step}`;
      // The checker rejects a raw number where the unit is expected.
      const raw = compile(program("10"));
      assertEquals(
        raw.messages.map((item) => item.replace(/ has type .*/, "")),
        [rawMessage],
        `${where}: ${name}`,
      );
      // The unit literal is accepted by both implementations.
      judge(program(unit), "accept", where, counts, name);
    }
  }
  assertEquals(sorted(counts), [
    ["bare encode accept", 3],
    ["bare make accept", 4],
    ["record encode accept", 2],
    ["record make accept", 7],
  ]);
});

// ------------------------------- F4: tagged record aliasing and constructors

const ROW_HEAD = (tag: number, goal: number): string =>
  `type Int = int
type Num = number
type Gt = int where (n) => n > ${goal}
type Row = { value: int } where (row) => row.value > ${tag}
`;

const NO_GT = `${NO_PROOF}Gt does not prove the required refinement Gt`;
const SAT_GT = `${NO_PROOF}Gt does not satisfy the required refinement Gt`;
const SAT_ROW = `${NO_PROOF}Row does not satisfy the required refinement Row`;
const SAT_RECORD =
  "type-mismatch/013 the record does not satisfy the required refinement Row";
const NO_BRANCH =
  "type-mismatch/013 the branch does not prove the required refinement Pos";

// [name, tag, goal, value, verdict]
const TAGGED_ROWS:
  readonly (readonly [string, number, number, number, string])[] = [
    ["copy", 5, 5, 0, "accept"],
    ["copy", 7, 5, 0, "accept"],
    ["copy", 3, 5, 0, NO_GT],
    ["guarded copy", 0, 5, 0, "accept"],
    ["guarded copy", 9, 2, 0, "accept"],
    ["implicit", 3, 5, 7, "accept"],
    ["implicit", 0, 0, 1, "accept"],
    ["implicit", 3, 5, 5, SAT_GT],
    ["implicit", 6, 2, 4, SAT_RECORD],
    ["explicit", 3, 5, 7, "accept"],
    ["explicit", 0, 0, 1, "accept"],
    ["explicit", 3, 5, 5, SAT_GT],
    ["explicit", 6, 2, 4, SAT_ROW],
    ["identity", 5, 5, 6, "accept"],
    ["identity", 8, 5, 9, "accept"],
    ["identity", 3, 5, 6, "accept"],
    ["identity", 3, 5, 4, SAT_GT],
    ["num guard", 0, 5, 10, "accept"],
    ["num guard", 0, 5, 3, "accept"],
  ];

function taggedProgram(
  [name, tag, goal, value]: readonly [string, number, number, number, string],
): string {
  const head = ROW_HEAD(tag, goal);
  switch (name) {
    case "copy":
      return `${head}export const f = (r: Row): Gt => {
  const copy = r
  Gt(copy.value)
}
`;
    case "guarded copy":
      return `${head}export const f = (r: Row): Gt => {
  const copy = r
  if (r.value > ${goal}) { Gt(copy.value) } else { Gt(${goal + 1}) }
}
`;
    case "implicit":
      return `${head}export const f = (): Gt => {
  const r: Row = ({ value: ${value} })
  Gt(r.value)
}
`;
    case "explicit":
      return `${head}export const f = (): Gt => {
  const r = Row({ value: ${value} })
  Gt(r.value)
}
`;
    case "identity":
      return `${head}type P = int where (n) => n > ${tag}
export const f = (): Gt => {
  const p = P(${value})
  Gt(p)
}
`;
    default:
      return `${head}type RawBox = { n: int }
export const f = (b: RawBox): Gt => {
  const d = 10ms
  if (b.n < Num(${value})) { if (b.n > ${goal}) { Gt(b.n) } else { Gt(${
        goal + 1
      }) } } else { Gt(${goal + 1}) }
}
`;
  }
}

const SAT_SHORT =
  `${NO_PROOF}Short does not satisfy the required refinement Short`;

// [text, verdict] for `Short(Name(text))`, where `Short` bounds `len` by 3.
const LENGTH_ROWS: readonly (readonly [string, string])[] = [
  ["ab", "accept"],
  ["abc", "accept"],
  ["abcd", SAT_SHORT],
];

Deno.test("BP2-13.L5: tagged record aliasing and nominal constructors prove the same facts in both implementations", () => {
  assertEquals(
    sweep(
      LENGTH_ROWS,
      3,
      ([text, verdict]) => [
        `type Name = string
type Short = string where (s) => len(s) <= 3
export const f = (): Short => Short(Name("${text}"))
`,
        verdict,
      ],
      () => "nominal length",
    ),
    [["nominal length accept", 18], ["nominal length reject", 6]],
  );
  assertEquals(
    sweep(
      TAGGED_ROWS,
      6,
      (row) => [taggedProgram(row), row[4]],
      (row) => row[0],
    ),
    [
      ["copy accept", 9],
      ["copy reject", 1],
      ["explicit accept", 7],
      ["explicit reject", 7],
      ["guarded copy accept", 4],
      ["identity accept", 7],
      ["identity reject", 1],
      ["implicit accept", 5],
      ["implicit reject", 3],
      ["num guard accept", 4],
    ],
  );
});

// ----------------------------------------------------- F5: exhaustive absence matches

const FALLBACK_HEAD = `type OptInt = Option<int>
type MaybeInt = int | null
type OptStr = Option<string>
type MaybeStr = string | null
type Pos = int where (n) => n > 0
type AnyInt = int where (n) => 0 <= 1
type ValidLen = string where (s) => len(s) >= 0
service Source {
  readOpt(): OptInt
}
`;

const FALLBACK_ROWS: readonly (readonly [string, string, string])[] = [
  [
    "optional tautology",
    "(x: OptInt): AnyInt => match x { Some(value) => value, None => $ }",
    "accept",
  ],
  [
    "nullable tautology",
    "(x: MaybeInt): AnyInt => match x { null => $, present => present }",
    "accept",
  ],
  [
    "optional length",
    '(x: OptStr): ValidLen => match x { Some(value) => value, None => "a" }',
    "accept",
  ],
  [
    "nullable length",
    '(x: MaybeStr): ValidLen => match x { null => "a", present => present }',
    "accept",
  ],
  [
    "effect tautology",
    "(): AnyInt with Source.readOpt ~> match Source.readOpt() { Some(value) => value, None => $ }",
    "accept",
  ],
  [
    "refined element",
    "(x: Option<Pos>): Pos => match x { Some(value) => value, None => $ }",
    "accept",
  ],
  [
    "optional positive",
    "(x: OptInt): Pos => match x { Some(value) => value, None => $ }",
    "reject",
  ],
  [
    "nullable positive",
    "(x: MaybeInt): Pos => match x { null => $, present => present }",
    "reject",
  ],
  [
    "effect positive",
    "(): Pos with Source.readOpt ~> match Source.readOpt() { Some(value) => value, None => $ }",
    "reject",
  ],
];

Deno.test("BP2-13.L5: exhaustive matches prove both arms the same way in both implementations", () => {
  assertEquals(
    sweep(FALLBACK_ROWS, 12, ([, signature, verdict], step) => [
      `${FALLBACK_HEAD}export const f = ${
        signature.replace("$", ["1", "2", "7", "9"][step % 4])
      }\n`,
      verdict === "accept" ? "accept" : NO_BRANCH,
    ], ([label]) => label),
    [
      ["effect positive reject", 10],
      ["effect tautology accept", 19],
      ["nullable length accept", 5],
      ["nullable positive reject", 5],
      ["nullable tautology accept", 10],
      ["optional length accept", 11],
      ["optional positive reject", 13],
      ["optional tautology accept", 14],
      ["refined element accept", 9],
    ],
  );
});

// ------------------------------- F6: makeRef and unfold widening of a literal

const WIDEN_HEAD = `type Text = string
type Num = int
type OptText = string | null
type Box = { mode: "a" | "b", k: 1 | 2 }
type OptBox = { mode: "a" | "b" | null }
type Tag = "a"
type Mode = "a" | "b"
type Ones = 1 | 2
`;

const WIDENED = (kept: string, found: string): string =>
  `type-mismatch/003 the function body has type Ref<${found}>, but Ref<${kept}> is expected`;

const WIDEN_ROWS: readonly (readonly [string, string])[] = [
  ["(b: Box): Ref<Text> ~> makeRef(b.mode)", "accept"],
  ["(b: Box): Ref<Num> ~> makeRef(b.k)", "accept"],
  ["(b: OptBox): Ref<OptText> ~> makeRef(b.mode)", "accept"],
  ["(t: Tag): Ref<Tag> ~> makeRef(t)", "accept"],
  ["(m: Mode): Ref<Mode> => makeRef(m)", "accept"],
  ['(): Ref<Text> ~> makeRef("a")', "accept"],
  [
    '(b: Box): Stream<Text> => unfold(b.mode, (s): Option<[Text, Text]> => if (s === "a") { Some([s, "b"]) } else { None })',
    "accept",
  ],
  [
    '(t: Tag): Stream<Tag> => unfold(t, (s: Tag): Option<[Tag, Tag]> => if (s === "a") { None } else { Some([s, s]) })',
    "accept",
  ],
  [
    '(m: Mode): Stream<Mode> => unfold(m, (s: Mode): Option<[Mode, Mode]> => if (s === "a") { None } else { Some([s, s]) })',
    "accept",
  ],
  ["(b: Box): Ref<Mode> => makeRef(b.mode)", WIDENED("Mode", "string")],
  ["(b: Box): Ref<Ones> => makeRef(b.k)", WIDENED("Ones", "int")],
  ["(t: Tag): Ref<Text> ~> makeRef(t)", WIDENED("Text", "Tag")],
];

Deno.test("BP2-13.L5: makeRef and unfold widen an inline literal union, and keep a literal identity, the same way in both implementations", () => {
  assertEquals(
    sweep(
      WIDEN_ROWS,
      4,
      ([signature, verdict]) => [
        `${WIDEN_HEAD}export const f = ${signature}\n`,
        verdict,
      ],
      ([, verdict]) => (verdict === "accept" ? "kept" : "widened"),
    ),
    [
      ["kept accept", 28],
      ["widened reject", 4],
    ],
  );
});

// ------------------------------ F7: recursive schema self, proofs in a schema

const SCHEMA_HEAD = `type Int = int
type Node = { value: Int, next?: Node }
type Branch = "left" | "right"
const intSchema: Schema<Int> = schema()
const branch = (value: Branch): Branch => value
`;

const UNGUARDED =
  "type-mismatch/010 recursive schema self must occur beneath an array, optional key, or tagged union with a terminal branch";

const SELF_ROWS: readonly (readonly [string, string])[] = [
  ["schemaOptionalKey(self)", "accept"],
  ["schemaOptionalKey((self))", "accept"],
  ["(schemaOptionalKey(self))", "accept"],
  ["schemaOptionalKey(((self)))", "accept"],
  ["schemaOptionalKey(if (true) { self } else { self })", UNGUARDED],
  ["schemaOptionalKey(if (false) { self } else { self })", UNGUARDED],
  [
    'schemaOptionalKey(match branch("left") { "left" => self, "right" => self })',
    UNGUARDED,
  ],
  ["self |> schemaOptionalKey", UNGUARDED],
  [
    'schemaOptionalKey(match branch("right") { "left" => self, "right" => self })',
    UNGUARDED,
  ],
];

Deno.test("BP2-13.L5: a recursive schema accepts a parenthesized self and rejects self under if, match, or a pipe", () => {
  assertEquals(
    sweep(
      SELF_ROWS,
      4,
      ([next, verdict], step) => {
        const body = `schemaStruct({ value: intSchema, next: ${next} })`;
        return [
          `${SCHEMA_HEAD}export const s: Schema<Node> = schemaRecursive((self: Schema<Node>): Schema<Node> =>
  ${step % 2 === 0 ? body : `(${body})`}
)
`,
          verdict,
        ];
      },
      ([, verdict]) => (verdict === "accept" ? "guarded" : "unguarded"),
    ),
    [
      ["guarded accept", 15],
      ["unguarded reject", 17],
    ],
  );
});

const PROOF_HEAD = `type RawBox = { n: int }
type Pos = int where (n) => n > 0
const posSchema: Schema<Pos> = schema()
`;

// [sink, guard on `b.n`, verdict]
const SINK_ROWS: readonly (readonly [string, string, string])[] = [
  ["setRef", "b.n > 0", "accept"],
  ["setRef", "b.n >= 1", "accept"],
  ["setRef", "b.n > 4", "accept"],
  ["schemaEncode", "b.n > 0", "accept"],
  ["schemaEncode", "b.n >= 3", "accept"],
  ["schemaMake", "b.n > 2", "accept"],
  ["schemaMake", "b.n >= 1", "accept"],
  ["setRef", "b.n >= 0", "reject"],
  ["schemaEncode", "b.n >= 0", "reject"],
  ["schemaMake", "b.n < 5", "reject"],
];

const SINK_INPUT: Readonly<Record<string, string>> = {
  setRef: "new Ref value",
  schemaEncode: "schema encode input",
  schemaMake: "schema make input",
};

function sinkProgram(sink: string, guard: string): string {
  if (sink === "setRef") {
    return `${PROOF_HEAD}export const f = (b: RawBox): void ~> {
  const r = makeRef(Pos(1))
  if (${guard}) { setRef(r, b.n) }
}
`;
  }
  const failure = sink === "schemaEncode" ? "SchemaError" : "SchemaIssue";
  return `${PROOF_HEAD}export const f = (b: RawBox): Pos fails ${failure} ~>
  if (${guard}) { ${sink}(posSchema, b.n) } else { ${sink}(posSchema, 1) }
`;
}

Deno.test("BP2-13.L5: a proof reaches setRef, schemaEncode, and schemaMake the same way in both implementations", () => {
  assertEquals(
    sweep(
      SINK_ROWS,
      12,
      ([sink, guard, verdict]) => [
        sinkProgram(sink, guard),
        verdict === "accept"
          ? "accept"
          : `type-mismatch/013 the ${
            SINK_INPUT[sink]
          } does not prove the required refinement Pos`,
      ],
      ([sink]) => sink,
    ),
    [
      ["schemaEncode accept", 17],
      ["schemaEncode reject", 2],
      ["schemaMake accept", 23],
      ["schemaMake reject", 10],
      ["setRef accept", 32],
      ["setRef reject", 12],
    ],
  );
});
