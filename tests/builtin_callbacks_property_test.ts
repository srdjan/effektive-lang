// Laws BP2-21.L1 to L4 over builtin callbacks and sinks. L1: a generated
// `retry` with `while` and `until` callbacks that call service methods is
// accepted exactly when each called method is `readonly` or `idempotent`, and
// the effects of the call include each callback failure and requirement; an
// effectful non-literal `times` option reaches the result effects of the call.
// L2: `all` over an array, a tuple, or a record, also an empty one, is
// effect-only, and the checker, the lowering, and the validator agree. L3: a
// scoped handle in a record gives the same escape diagnostic when the field
// has the local name or a different name. L4: a sink argument that composes
// `takeSink` calls and named sinks through parentheses, blocks, `if`, and
// `match` checks in `runStream` and `transduceStream`. A law of tested seeds
// is not a proof.

import { assert, assertEquals } from "@std/assert";
import {
  type LowerError,
  type ModuleIR,
  Program,
  type Result,
  type Revision,
} from "../src/core/frontend.ts";
import { validateModule } from "../src/core/validate/index.ts";
import type { CapabilityId, Effects, ErrorId, Expr } from "../src/core/ir.ts";
import { makeRandom } from "../scripts/lib.ts";
import { validateRevision } from "./validate_helpers.ts";
import { pick, type Random } from "./support/predicate_gen.ts";

type Compiled = {
  readonly revision: Revision;
  readonly messages: readonly string[];
  readonly lowered: Map<string, Result<ModuleIR, LowerError>>;
  readonly source: string;
};

/** Compiles a project of one module `m.eff`, or of the files given. */
function compile(
  source: string,
  extra: Readonly<Record<string, string>> = {},
): Compiled {
  const updated = Program("").update({
    set: new Map([
      ["effektive.json", "{}"],
      ["m.eff", source],
      ...Object.entries(extra),
    ]),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  return finish(updated.value, source);
}

function finish(revision: Revision, source: string): Compiled {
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
    source,
  };
}

/** The validator messages of all modules. */
function validatorMessages(compiled: Compiled): readonly string[] {
  return [...validateRevision(compiled.revision, compiled.lowered)].flatMap((
    [name, found],
  ) => found.map((item) => `${name} ${item.code} ${item.message}`));
}

/** The module `name` of a compiled project, after checker and validator accept it. */
function loweredOk(compiled: Compiled, name: string, where: string): ModuleIR {
  assertEquals(compiled.messages, [], `${where}: checker`);
  const result = compiled.lowered.get(name);
  if (result === undefined || !result.ok) {
    throw new Error(`${where}: the module ${name} must lower`);
  }
  assertEquals(validatorMessages(compiled), [], `${where}: validator`);
  return result.value;
}

/** The function declaration `probe` of a module, with its position. */
function probeOf(module: ModuleIR, where: string): {
  readonly index: number;
  readonly body: Expr;
  readonly execution: string;
} {
  const index = module.declarations.findIndex((item) =>
    item.kind === "function" && item.name === "probe"
  );
  const found = module.declarations[index];
  if (found === undefined || found.kind !== "function") {
    throw new Error(`${where}: the module has no function probe`);
  }
  return { index, body: found.body, execution: found.type.execution };
}

const tally = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const sorted = (counts: Map<string, number>): readonly [string, number][] =>
  [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const below = (random: Random, bound: number): number =>
  Math.floor(random() * bound);

const unique = <T extends string>(items: readonly T[]): T[] =>
  [...new Set(items)].sort();

// ------------------------------------------------------------------ L1

const RETRY_HEAD = `export type Int = int
export type Bool = boolean
error Stop = {}
error Other = {}
service Jobs { readonly next(): Int fails Stop }
service Cfg { readonly limit(): Int }
service Fl { readonly boom(): Int fails Other }
service Gate {
  readonly ro(e: Stop): Bool
  readonly roF(e: Stop): Bool fails Other
  idempotent id(e: Stop): Bool
  idempotent idF(e: Stop): Bool fails Other
  pl(e: Stop): Bool
  plF(e: Stop): Bool fails Other
}
`;

type Method = {
  readonly name: string;
  readonly replayable: boolean;
  readonly fails: boolean;
};

const METHODS: readonly Method[] = [
  { name: "ro", replayable: true, fails: false },
  { name: "roF", replayable: true, fails: true },
  { name: "id", replayable: true, fails: false },
  { name: "idF", replayable: true, fails: true },
  { name: "pl", replayable: false, fails: false },
  { name: "plF", replayable: false, fails: true },
];

/** The option keys of a generated `retry`, in source order. */
const OPTION_KEYS: readonly (readonly string[])[] = [
  ["while"],
  ["until"],
  ["while", "until"],
  ["times", "while"],
  ["times", "until"],
  ["times", "while", "until"],
];

type Callback = { readonly key: string; readonly methods: readonly Method[] };

function drawCallback(random: Random, key: string): Callback {
  const length = 1 + below(random, 3);
  return {
    key,
    methods: Array.from({ length }, () => pick(random, METHODS)),
  };
}

const callbackText = (callback: Callback): string => {
  const calls = callback.methods.map((m) => `Gate.${m.name}(e)`);
  const body = calls.length === 1 ? calls[0] : `{ ${calls.join("; ")} }`;
  return `${callback.key}: (e) ~> ${body}`;
};

/** The diagnostic of a callback that calls a method that cannot replay. */
function replayMessage(callback: Callback): readonly string[] {
  const names = unique(
    callback.methods.filter((m) => !m.replayable).map((m) => `Gate.${m.name}`),
  );
  if (names.length === 0) return [];
  const verb = names.length === 1 ? "is" : "are";
  return [
    `requirement-contract/003 \`retry\` cannot replay ${
      names.join(", ")
    }, which ${verb} not declared \`readonly\` or \`idempotent\``,
  ];
}

/** The module with the method of `Gate` that has the given name stripped of its replayability. */
function withoutReplayability(module: ModuleIR, method: string): ModuleIR {
  return {
    ...module,
    declarations: module.declarations.map((item) => {
      if (item.kind !== "service" || item.name !== "Gate") return item;
      return {
        ...item,
        methods: item.methods.map((entry) => {
          if (entry.name !== method) return entry;
          const { replayability: _removed, ...rest } = entry;
          return rest;
        }),
      };
    }),
  };
}

function sweepRetry(
  counts: Map<string, number>,
  seeds: readonly number[],
  cases: number,
): void {
  for (const seed of seeds) {
    const random = makeRandom(seed);
    for (let step = 0; step < cases; step++) {
      const keys = pick(random, OPTION_KEYS);
      const callbacks = keys.filter((key) => key !== "times").map((key) =>
        drawCallback(random, key)
      );
      const options = keys.map((key) =>
        key === "times"
          ? "times: 2"
          : callbackText(callbacks.find((cb) => cb.key === key)!)
      ).join(", ");
      const source =
        `${RETRY_HEAD}const probe = () ~> retry(Jobs.next(), { ${options} })\n`;
      const where = `seed ${seed}, step ${step}, options ${options}`;
      const compiled = compile(source);
      const expected = callbacks.flatMap(replayMessage);
      if (expected.length > 0) {
        assertEquals(compiled.messages, expected, `${where}: rejected`);
        tally(counts, "rejected");
        continue;
      }
      const module = loweredOk(compiled, "m", where);
      const called = callbacks.flatMap((cb) => cb.methods);
      const effects: Effects = {
        failures: unique<ErrorId>([
          "error:m#Stop",
          ...called.filter((m) => m.fails).map((): ErrorId => "error:m#Other"),
        ]),
        requirements: unique<CapabilityId>([
          "cap:m#Jobs.next",
          ...called.map((m): CapabilityId => `cap:m#Gate.${m.name}`),
        ]),
      };
      assertEquals(
        probeOf(module, where).body.effects,
        effects,
        `${where}: result effects`,
      );
      tally(counts, "accepted");
      // The validator reads the replayability of each method: a method that
      // loses it in forged IR is rejected where a callback calls it.
      const forgedMethod = pick(random, called);
      const forged = withoutReplayability(module, forgedMethod.name);
      const at = probeOf(module, where).index;
      assertEquals(
        validateModule(forged, new Map([["m.eff", source]])).map((d) =>
          d.message
        ),
        keys.flatMap((key, field) =>
          callbacks.some((cb) =>
              cb.key === key &&
              cb.methods.some((m) => m.name === forgedMethod.name)
            )
            ? [
              `declarations[${at}].body.options.fields[${field}]: retry cannot replay cap:m#Gate.${forgedMethod.name}, which is not declared readonly or idempotent`,
            ]
            : []
        ),
        `${where}: forged method ${forgedMethod.name}`,
      );
      if (called.some((m) => m.fails)) tally(counts, "callback failure");
    }
  }
}

Deno.test("BP2-21.L1: retry callbacks are accepted exactly when each method replays", () => {
  const counts = new Map<string, number>();
  sweepRetry(counts, [1, 2, 3, 4, 5, 6, 7, 8], 14);
  assertEquals(sorted(counts), [
    ["accepted", 45],
    ["callback failure", 25],
    ["rejected", 67],
  ]);
});

const BAD_TIMES =
  "type-mismatch/010 `retry` needs `{ times: N }`, where N is a finite nonnegative safe integer literal";
const BAD_TIMES_WITH =
  "type-mismatch/010 `retry` needs `times` to be a finite nonnegative safe integer literal";
const LIMIT =
  "requirement-contract/001 the body requires Cfg.limit, which the `with` clause does not list";
const BOOM =
  "requirement-contract/001 the body requires Fl.boom, which the `with` clause does not list";
const OTHER =
  "failure-contract/001 the body can fail with Other, which the `fails` clause does not list";

/** A `times` option that is not a literal, with the exact diagnostics. */
const TIMES_ROWS: readonly {
  readonly options: string;
  readonly messages: readonly string[];
}[] = [
  { options: "times: Cfg.limit()", messages: [LIMIT, BAD_TIMES] },
  { options: "times: Fl.boom()", messages: [OTHER, BOOM, BAD_TIMES] },
  {
    options: "times: Cfg.limit(), while: (e) => true",
    messages: [LIMIT, BAD_TIMES_WITH],
  },
  {
    options: "times: Fl.boom(), until: (e) => false",
    messages: [OTHER, BOOM, BAD_TIMES_WITH],
  },
];

Deno.test("BP2-21.L1: an effectful times option reaches the result effects of retry", () => {
  for (const [step, row] of TIMES_ROWS.entries()) {
    const source =
      `${RETRY_HEAD}export const probe = (): Int fails Stop with Jobs.next ~> retry(Jobs.next(), { ${row.options} })\n`;
    assertEquals(
      compile(source).messages,
      row.messages,
      `step ${step}, options ${row.options}`,
    );
  }
});

// ------------------------------------------------------------------ L2

const ALL_HEAD = `export type Int = int
export type Text = string
error Stop = {}
service Cfg {
  readonly limit(): Int
  readonly label(): Text
}
service Feed { readonly pull(): Int fails Stop }
`;

type Member = {
  readonly source: string;
  readonly requirement?: CapabilityId;
  readonly failure?: ErrorId;
};

/** Members of type Int, as an Effect value or a plain value. */
const INTS: readonly Member[] = [
  { source: "Cfg.limit()", requirement: "cap:m#Cfg.limit" },
  {
    source: "Feed.pull()",
    requirement: "cap:m#Feed.pull",
    failure: "error:m#Stop",
  },
  { source: "defer(Cfg.limit())", requirement: "cap:m#Cfg.limit" },
  { source: "7" },
];

/** Members of type Text. */
const TEXTS: readonly Member[] = [
  { source: "Cfg.label()", requirement: "cap:m#Cfg.label" },
  { source: '"x"' },
];

type AllCase = {
  /** The source of the `all` call. */
  readonly call: string;
  /** The result type annotation of `probe`, or "" for none. */
  readonly annotation: string;
  readonly shape: "array" | "tuple" | "record";
  readonly members: readonly Member[];
};

const FIELDS = ["a", "b", "c"] as const;

/** A generated `all` call over an array, a tuple, or a record, possibly empty. */
function drawAll(random: Random): AllCase {
  const shape = pick(random, ["array", "tuple", "record"] as const);
  const options = pick(random, ["", ", { concurrency: 2 }"] as const);
  if (shape === "array") {
    const members = Array.from(
      { length: below(random, 4) },
      () => pick(random, INTS),
    );
    return {
      call: `all([${members.map((m) => m.source).join(", ")}]${options})`,
      annotation: "",
      shape,
      members,
    };
  }
  if (shape === "tuple") {
    const length = below(random, 4);
    const members = Array.from(
      { length },
      (_, index) =>
        length > 1 && index === 0
          ? pick(random, TEXTS)
          : pick(random, index === 1 ? INTS : [...INTS, ...TEXTS]),
    );
    return {
      call: `all([${members.map((m) => m.source).join(", ")}]${options})`,
      annotation: length === 0 ? ": []" : "",
      shape: length === 1 ? "array" : shape,
      members,
    };
  }
  const members = FIELDS.slice(0, below(random, 4)).map(() =>
    pick(random, [...INTS, ...TEXTS])
  );
  const fields = members.map((m, index) => `${FIELDS[index]}: ${m.source}`);
  return {
    call: `all({ ${fields.join(", ")} }${options})`,
    annotation: "",
    shape,
    members,
  };
}

function sweepAll(
  counts: Map<string, number>,
  seeds: readonly number[],
  cases: number,
): void {
  for (const seed of seeds) {
    const random = makeRandom(seed);
    for (let step = 0; step < cases; step++) {
      const drawn = drawAll(random);
      const source =
        `${ALL_HEAD}const probe = ()${drawn.annotation} ~> ${drawn.call}\n`;
      const where = `seed ${seed}, step ${step}, ${drawn.call}`;
      const compiled = compile(source);
      const module = loweredOk(compiled, "m", where);
      const probe = probeOf(module, where);
      assertEquals(probe.execution, "effect", `${where}: function execution`);
      assertEquals(probe.body.execution, "effect", `${where}: body execution`);
      assertEquals(probe.body.type.kind, drawn.shape, `${where}: result shape`);
      assertEquals(
        probe.body.effects,
        {
          failures: unique(drawn.members.flatMap((m) => m.failure ?? [])),
          requirements: unique(
            drawn.members.flatMap((m) => m.requirement ?? []),
          ),
        },
        `${where}: effects`,
      );
      // The validator recomputes the mode: a body forged to `pure` is rejected.
      const forged: ModuleIR = JSON.parse(JSON.stringify(module));
      const target = forged.declarations[probe.index];
      assert(target.kind === "function", `${where}: forged function`);
      assertEquals(
        validateModule(
          {
            ...forged,
            declarations: forged.declarations.map((d) =>
              d === target
                ? {
                  ...target,
                  body: { ...target.body, execution: "pure" as const },
                }
                : d
            ),
          },
          new Map([["m.eff", source]]),
        ).map((item) => `${item.code} ${item.message}`),
        [
          `validation/004 declarations[${probe.index}].body.execution: expected effect, recorded pure`,
        ],
        `${where}: forged execution`,
      );
      tally(
        counts,
        drawn.members.length === 0 ? `empty ${drawn.shape}` : drawn.shape,
      );
    }
  }
}

Deno.test("BP2-21.L2: all over an array, a tuple, or a record is effect-only", () => {
  const counts = new Map<string, number>();
  sweepAll(counts, [1, 2, 3, 4, 5, 6, 7, 8], 12);
  assertEquals(sorted(counts), [
    ["array", 33],
    ["empty array", 5],
    ["empty record", 6],
    ["empty tuple", 13],
    ["record", 19],
    ["tuple", 20],
  ]);
});
// ------------------------------------------------------------------ L3

/** The record literals that hold the handle. `$` is the field of the handle. */
const RECORDS: readonly string[] = [
  "{ $ }",
  "{ n: 1, $ }",
  "{ $, n: 1 }",
  "{ n: 1, $, m: 2 }",
];

/** The statements that bind the record and then end with `end`. */
const WRAPS: readonly string[] = [
  "const saved = RECORD; END",
  "const saved = RECORD; const again = saved; END",
  "const outer = { inner: RECORD }; END",
  "const saved = RECORD; USE; END",
];

const ESCAPE_RECORD =
  "type-mismatch/010 a scoped operation record may only be used as the direct receiver of an operation call";
const ESCAPE_HANDLE =
  "type-mismatch/010 a borrowed handle may only pass to a borrow-qualified method";

const HOST_FILES = {
  "effektive.json": JSON.stringify({
    host: { files: { interface: "./host.effi", module: "./host.ts" } },
  }),
  "host.effi": `export opaque type Handle
export type Text = string
export service Files {
  open(): Handle
  read(borrow handle: Handle): Text
  close(borrow handle: Handle): void
}
`,
};

function diagnosticsOfFiles(files: Readonly<Record<string, string>>): string[] {
  const updated = Program("").update({ set: new Map(Object.entries(files)) });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  return updated.value.diagnostics.map((item) =>
    `${item.code} ${item.message}`
  );
}

/** A scoped operation record `file` in a record, with the selected field name. */
function scopedProgram(field: string, wrap: string, record: string): string {
  const text = wrap.replace("RECORD", record.replace("$", field))
    .replace("USE", "file.read()")
    .replace("END", "1");
  return `type Text = string
service Files { open(): { read: () ~> Text, close: () ~> void } }
const probe = () ~> using (file = Files.open()) { ${text} } finally { file.close() }
`;
}

/** A borrowed host handle in a record, with the selected field name. */
function handleFiles(
  field: string,
  wrap: string,
  record: string,
): Readonly<Record<string, string>> {
  const text = wrap.replace("RECORD", record.replace("$", field))
    .replace("USE", "Files.read(handle)")
    .replace("END", "Files.read(handle)");
  return {
    ...HOST_FILES,
    "main.eff": `import { Handle, Text, Files } from "host:files"
const probe = (): Text with Files.open | Files.read | Files.close ~>
  using (handle = Files.open()) { ${text} } finally { Files.close(handle) }
`,
  };
}

function sweepScoped(
  counts: Map<string, number>,
  seeds: readonly number[],
  cases: number,
): void {
  for (const seed of seeds) {
    const random = makeRandom(seed);
    for (let step = 0; step < cases; step++) {
      const record = pick(random, RECORDS);
      const wrap = pick(random, WRAPS);
      const where = `seed ${seed}, step ${step}, ${wrap} with ${record}`;
      const sameRecord = diagnosticsOfFiles({
        "effektive.json": "{}",
        "m.eff": scopedProgram("file: file", wrap, record),
      });
      const renamedRecord = diagnosticsOfFiles({
        "effektive.json": "{}",
        "m.eff": scopedProgram("captured: file", wrap, record),
      });
      assertEquals(sameRecord, [ESCAPE_RECORD], `${where}: same scoped name`);
      assertEquals(
        renamedRecord,
        [ESCAPE_RECORD],
        `${where}: changed scoped name`,
      );
      tally(counts, "scoped record");
      const sameHandle = diagnosticsOfFiles(
        handleFiles("handle: handle", wrap, record),
      );
      const renamedHandle = diagnosticsOfFiles(
        handleFiles("captured: handle", wrap, record),
      );
      assertEquals(sameHandle, [ESCAPE_HANDLE], `${where}: same handle name`);
      assertEquals(
        renamedHandle,
        [ESCAPE_HANDLE],
        `${where}: changed handle name`,
      );
      tally(counts, "borrowed handle");
    }
  }
}

Deno.test("BP2-21.L3: a scoped handle in a record escapes with the local name or another field name", () => {
  const counts = new Map<string, number>();
  sweepScoped(counts, [1, 2, 3, 4, 5, 6, 7, 8], 8);
  assertEquals(sorted(counts), [
    ["borrowed handle", 64],
    ["scoped record", 64],
  ]);
});
// ------------------------------------------------------------------ L4

const SINK_HEAD = `export type Int = int
export type Text = string
export type Flag = boolean
type Choice = "a" | "b"
export error Stop = {}
export service Count { tick(value: Int): Int fails Stop }
type Take = Sink<Int, Int[], never, never, Int>
type Named = Sink<Int, Text, Stop, Count.tick, Int>
`;

/** The leaves of a sink argument. A `Take` pool also has `takeSink` calls. */
const LEAVES: Readonly<Record<"take" | "named", readonly string[]>> = {
  take: ["takeSink(2)", "takeSink(3)", "a", "b"],
  named: ["a", "b"],
};

/** A sink expression of the given depth built from the leaves. */
function drawSink(
  random: Random,
  leaves: readonly string[],
  depth: number,
): string {
  if (depth === 0) return pick(random, leaves);
  const inner = (): string => drawSink(random, leaves, depth - 1);
  switch (below(random, 6)) {
    case 0:
      return `(${inner()})`;
    case 1: {
      // A local binding forces a block when its result is a single name.
      const last = inner();
      return /^\w+$/.test(last) ? `{ const k = 1; ${last} }` : `{ ${last} }`;
    }
    case 2:
      return `{ const k = 1; ${inner()} }`;
    case 3:
      return `if (flag) { ${inner()} } else { ${inner()} }`;
    case 4:
      return `match (choice) { "a" => ${inner()}, "b" => ${inner()} }`;
    default:
      return pick(random, leaves);
  }
}

type SinkRow = {
  readonly kind: "take" | "named";
  readonly builtin: "runStream" | "transduceStream";
  readonly type: string;
  readonly effects: Effects;
};

const SINK_ROWS: readonly SinkRow[] = [
  {
    kind: "take",
    builtin: "runStream",
    type: "array",
    effects: { failures: [], requirements: [] },
  },
  {
    kind: "take",
    builtin: "transduceStream",
    type: "stream",
    effects: { failures: [], requirements: [] },
  },
  {
    kind: "named",
    builtin: "runStream",
    type: "named",
    effects: { failures: ["error:m#Stop"], requirements: ["cap:m#Count.tick"] },
  },
  {
    kind: "named",
    builtin: "transduceStream",
    type: "stream",
    effects: { failures: [], requirements: [] },
  },
];

function sweepSinks(
  counts: Map<string, number>,
  seeds: readonly number[],
  cases: number,
): void {
  for (const seed of seeds) {
    const random = makeRandom(seed);
    for (let step = 0; step < cases; step++) {
      const row = pick(random, SINK_ROWS);
      const sink = drawSink(random, LEAVES[row.kind], below(random, 4));
      const named = row.kind === "take" ? "Take" : "Named";
      const where = `seed ${seed}, step ${step}, ${row.builtin}(s, ${sink})`;
      const source =
        `${SINK_HEAD}const probe = (s: Stream<Int>, flag: Flag, choice: Choice, a: ${named}, b: ${named}) ${
          row.builtin === "runStream" ? "~>" : "=>"
        }
  ${row.builtin}(s, ${sink})
`;
      const module = loweredOk(compile(source), "m", where);
      const body = probeOf(module, where).body;
      assertEquals(body.type.kind, row.type, `${where}: result type`);
      assertEquals(body.effects, row.effects, `${where}: effects`);
      tally(counts, `${row.builtin} ${row.kind}`);
      if (sink.includes("takeSink") && /^[({]|^if|^match/.test(sink)) {
        tally(counts, "takeSink under a composition");
      }
    }
  }
}

Deno.test("BP2-21.L4: a sink argument of a stream builtin checks, for each composition of sinks", () => {
  const counts = new Map<string, number>();
  sweepSinks(counts, [1, 2, 3, 4, 5, 6, 7, 8], 14);
  assertEquals(sorted(counts), [
    ["runStream named", 32],
    ["runStream take", 23],
    ["takeSink under a composition", 23],
    ["transduceStream named", 30],
    ["transduceStream take", 27],
  ]);
});
