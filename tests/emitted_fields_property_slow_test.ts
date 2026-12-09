// A property test of emitted record fields and host payloads. For each seed,
// one project holds three groups of generated declarations, and one subprocess
// runs them.
//
// L1: records whose field names come from `Object.prototype`, the error names,
// and plain names. Construction, read, update, schema decode and encode, and a
// checked entry keep each own field and its presence. The entry accepts the
// declared inputs and rejects the others. Decode reads no undeclared accessor.
// The checked entry reads one once, in the excess-property check of Effect.
// L2: unions of records that share a literal field, and unions of tagged
// records. Decode selects the declared branch for each member value.
// L3: host provider methods whose result mixes tagged data with `Instant` or
// `Duration`. The emitted module accepts a right payload, keeps own optional
// presence, ignores an undeclared accessor, and rejects a wrong payload.
//
// The expected values come from a model in this file, not from the compiler.
// The seeds come from a literal table, and the test asserts literal counts.

import { assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { compileStrictTarget } from "./target_helpers.ts";
import {
  type Random,
  randomBetween,
  randomChance,
  randomPick,
  shuffle,
} from "./support/random_values.ts";

const SEEDS = [3, 17, 41, 59, 83, 101] as const;

/** The own names of `Object.prototype`, the error names, and plain names. */
const NAMES = [
  "__proto__",
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "message",
  "name",
  "stack",
  "alpha",
  "beta",
  "gamma",
] as const;

/** A JSON value. An object is a list of own pairs, so no key is special. */
type Tree = string | number | boolean | readonly (readonly [string, Tree])[];
type Obj = Extract<Tree, readonly unknown[]>;

/** The read values of an input, or a rejection. */
type Outcome = readonly (string | null)[] | "reject";

interface Field {
  readonly name: string;
  readonly optional: boolean;
}

interface RecordModel {
  readonly fields: readonly Field[];
  readonly full: Obj;
  readonly partial: Obj;
  readonly required: Obj;
  readonly target: string;
}

interface L1Result {
  readonly made: Outcome;
  readonly updated: Outcome;
  readonly madeError: Outcome;
  readonly decoded: readonly Outcome[];
  readonly encoded: readonly Outcome[];
  readonly decodeTrap: readonly [Outcome, number];
  readonly entry: readonly Outcome[];
  readonly entryTrap: readonly [Outcome, number];
}

type HostOut =
  | { readonly ok: readonly (string | null)[] | boolean }
  | { readonly rejected: string };

interface L3Result {
  readonly texts: HostOut;
  readonly unknown: HostOut;
}

interface SeedResult {
  readonly l1: readonly L1Result[];
  readonly l2: readonly (Tree | "reject")[];
  readonly l3: readonly L3Result[];
}

interface Generated {
  readonly files: Readonly<Record<string, string>>;
  readonly extra: Readonly<Record<string, string>>;
  readonly run: string;
  readonly expected: SeedResult;
}

function json(tree: Tree): string {
  return typeof tree === "object"
    ? `{${tree.map(([k, v]) => `${JSON.stringify(k)}:${json(v)}`).join(",")}}`
    : JSON.stringify(tree);
}

/** The pairs sorted by key at each level: the shape of `canon` in the run script. */
function canon(tree: Tree): Tree {
  return typeof tree === "object"
    ? tree.map(([k, v]) => [k, canon(v)] as const).sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
    )
    : tree;
}

function literalSource(object: Obj): string {
  return `{ ${object.map(([k, v]) => `${k}: ${json(v)}`).join(", ")} }`;
}

function readOf(fields: readonly Field[], object: Obj): Outcome {
  return fields.map((f) => {
    const value = object.find(([k]) => k === f.name)?.[1];
    return typeof value === "string" ? value : null;
  });
}

function setPair(object: Obj, name: string, value: Tree): Obj {
  return object.some(([k]) => k === name)
    ? object.map(([k, v]) => [k, k === name ? value : v] as const)
    : [...object, [name, value] as const];
}

function modelRecord(random: Random, index: number): RecordModel {
  const names = shuffle(random, NAMES).slice(0, randomBetween(random, 2, 5));
  const drawn = names.map((name) => ({
    name,
    optional: randomChance(random, 0.6),
  }));
  const last = drawn[drawn.length - 1];
  const fields = drawn.some((f) => f.optional)
    ? drawn
    : [...drawn.slice(0, -1), { ...last, optional: true }];
  const full = fields.map((f, j) =>
    [f.name, randomPick(random, [`v${index}${j}`, "", f.name, "a b"])] as const
  );
  return {
    fields,
    full,
    partial: full.filter((_, j) =>
      !fields[j].optional || randomChance(random, 0.5)
    ),
    required: full.filter((_, j) => !fields[j].optional),
    target: randomPick(random, fields).name,
  };
}

function recordSource(index: number, record: RecordModel): string {
  const type = `R${index}`;
  const members = record.fields.map((f) =>
    `${f.name}${f.optional ? "?" : ""}: Text`
  ).join(", ");
  const reads = record.fields.map((f) =>
    f.optional ? `r.${f.name}` : `Some(r.${f.name})`
  ).join(", ");
  const keys = record.fields.map((f) =>
    f.optional ? `${f.name}: schemaOptionalKey(text)` : `${f.name}: text`
  ).join(", ");
  return `export type ${type} = { ${members} }
export const mk${index} = (): ${type} => (${literalSource(record.partial)})
export const read${index} = (r: ${type}): Option<Text>[] => [${reads}]
export const upd${index} = (r: ${type}): ${type} => ({ ...r, ${record.target}: "upd" })
export const s${index}: Schema<${type}> = schemaStruct({ ${keys} })
export const dec${index} = (input: unknown): ${type} fails SchemaError ~> schemaDecode(s${index}, input)
export const enc${index} = (input: ${type}): ${type} fails SchemaError ~> schemaEncode(s${index}, input)
export const entry${index} = (input): Option<Text>[] fails SchemaError ~> read${index}(input)
export error E${index} = { ${members} }
export const mkE${index} = (): E${index} => E${index}(${
    literalSource(record.partial)
  })
export const readE${index} = (r: E${index}): Option<Text>[] => [${reads}]
`;
}

/** Three invalid entry inputs: an extra key, a wrong value type, and a second extra key. */
function invalidInputs(record: RecordModel): readonly Obj[] {
  return [
    setPair(record.required, "zz", "x"),
    setPair(record.full, record.fields[0].name, 7),
    setPair(record.partial, "yy", "x"),
  ];
}

const parse = (tree: Tree) => `JSON.parse(${JSON.stringify(json(tree))})`;

function recordRun(index: number, record: RecordModel): string {
  const trapped = `Object.defineProperty(${
    parse(record.required)
  }, "zzTrap", { enumerable: true, get() { calls++; throw new Error("trap read"); } })`;
  const valid = [record.full, record.partial, record.required];
  const entries = [...valid, ...invalidInputs(record)].map((t) =>
    `await en(m.entry${index}(${parse(t)}))`
  );
  const pair = (act: (t: Tree) => string) =>
    [record.full, record.required].map((t) => `await ${act(t)}`).join(", ");
  return `{
  calls = 0;
  const decodeTrap: [Flat, number] = [await rd(m.read${index}, m.dec${index}(${trapped})), calls];
  calls = 0;
  const entryTrap: [Flat, number] = [await en(m.entry${index}(${trapped})), calls];
  results.push({
    made: flat(m.read${index}(m.mk${index}())),
    updated: flat(m.read${index}(m.upd${index}(m.mk${index}()))),
    madeError: flat(m.readE${index}(m.mkE${index}())),
    decoded: [${pair((t) => `rd(m.read${index}, m.dec${index}(${parse(t)}))`)}],
    encoded: [${
    pair((t) =>
      `rd(m.read${index}, Effect.flatMap(m.dec${index}(${
        parse(t)
      }), m.enc${index}))`
    )
  }],
    decodeTrap,
    entry: [${entries.join(", ")}, await en(m.entry${index}(null))],
    entryTrap,
  });
}`;
}

function expectedRecord(record: RecordModel): L1Result {
  const read = (object: Obj) => readOf(record.fields, object);
  return {
    made: read(record.partial),
    updated: read(setPair(record.partial, record.target, "upd")),
    madeError: read(record.partial),
    decoded: [read(record.full), read(record.required)],
    encoded: [read(record.full), read(record.required)],
    decodeTrap: [read(record.required), 0],
    entry: [
      read(record.full),
      read(record.partial),
      read(record.required),
      "reject",
      "reject",
      "reject",
      "reject",
    ],
    // The excess-property check of Effect 4.1.2 reads the value of an undeclared
    // key once, and the entry rejects the input. A plain Effect schema with
    // `onExcessProperty: "error"` gives the same count.
    entryTrap: ["reject", 1],
  };
}

interface UnionCase {
  readonly decoder: "decU1" | "decU2";
  readonly tree: Tree;
  readonly accepted: boolean;
}

/**
 * Two unions for each seed. `U1` has inline record members that share one
 * literal field and differ in another. `U2` has tagged record members. Each
 * member has a nested record with a sensitive optional field.
 */
function modelUnions(random: Random): {
  readonly source: string;
  readonly cases: readonly UnionCase[];
} {
  const count = randomBetween(random, 2, 3);
  const names = shuffle(random, NAMES);
  const [shared, disc] = names;
  const literal = randomPick(random, [1, "s"] as const);
  const members: string[] = [];
  const tagged: string[] = [];
  const cases: UnionCase[] = [];
  for (let j = 0; j < count; j++) {
    const top = names[2 + 2 * j];
    const inner = names[3 + 2 * j];
    const head = [
      `${shared}: ${JSON.stringify(literal)}`,
      `${disc}: ${JSON.stringify(`k${j}`)}`,
    ];
    const ordered = randomChance(random, 0.7) ? head : head.reverse();
    const body = `${top}?: Text, n${j}: { ${inner}?: Text }`;
    members.push(`{ ${ordered.join(", ")}, ${body} }`);
    tagged.push(`export type T${j} = { ${body} }`);
    const base: Obj = [[shared, literal], [disc, `k${j}`]];
    const open: Obj = [[top, "x"], [`n${j}`, [[inner, "y"]]]];
    const closed: Obj = [[`n${j}`, []]];
    const tag: Obj = [["_tag", `rec#T${j}`]];
    const row = (
      decoder: UnionCase["decoder"],
      head: Obj,
      tail: Obj,
      accepted: boolean,
    ) => cases.push({ decoder, tree: [...head, ...tail], accepted });
    row("decU1", base, open, true);
    row("decU1", base, closed, true);
    row("decU1", [[shared, literal], [disc, "zz"]], closed, false);
    row("decU1", base, setPair(closed, top, 5), false);
    row("decU2", tag, open, true);
    row("decU2", tag, closed, true);
    row("decU2", [["_tag", "rec#Zed"]], closed, false);
    row("decU2", tag, setPair(closed, top, 5), false);
  }
  return {
    source: `export type U1 = ${members.join(" | ")}
${tagged.join("\n")}
export type U2 = ${tagged.map((_, j) => `T${j}`).join(" | ")}
const u1: Schema<U1> = schema()
const u2: Schema<U2> = schema()
export const decU1 = (input: unknown): U1 fails SchemaError ~> schemaDecode(u1, input)
export const decU2 = (input: unknown): U2 fails SchemaError ~> schemaDecode(u2, input)
`,
    cases,
  };
}

/** One host call: the payload that the host module builds. */
interface HostCase {
  readonly badTag: boolean;
  readonly badTime: boolean;
  readonly badMeta: boolean;
  readonly trap: boolean;
  /** Own meta fields as name, kind, and text. */
  readonly meta: readonly (readonly [string, "text" | "undefined", string])[];
}

type Shape = "at" | "d" | "both" | "none";

const SHAPES: readonly Shape[] = ["at", "d", "both", "none"];

/** The result type text of a host method with the shape. */
function shapeType(shape: Shape): string {
  const time = shape === "at"
    ? ", at: Instant"
    : shape === "d"
    ? ", d: Duration"
    : shape === "both"
    ? ", at: Instant, d: Duration"
    : "";
  return `{ ev: Ev${time}, meta: Meta }`;
}

function modelHost(random: Random) {
  const [t1, t2, u] = shuffle(random, NAMES);
  const names = [t1, t2];
  const drawMeta = (): HostCase["meta"] => {
    const own = names.filter(() => randomChance(random, 0.5)).map((name) =>
      [name, "text", `m${randomBetween(random, 0, 9)}`] as const
    );
    return randomChance(random, 0.6)
      ? [...own, [u, randomPick(random, ["text", "undefined"] as const), "z"]]
      : own;
  };
  const good: HostCase = {
    badTag: false,
    badTime: false,
    badMeta: false,
    trap: false,
    meta: [],
  };
  const cases: Record<string, readonly HostCase[]> = {};
  SHAPES.forEach((shape, k) => {
    const all: HostCase[] = [
      { ...good, meta: drawMeta() },
      {
        ...good,
        meta: [[t1, "text", "p"], [t2, "text", ""], [u, "undefined", ""]],
      },
      good,
      { ...good, meta: drawMeta(), trap: true },
      { ...good, badTag: true },
      { ...good, badTime: true },
      { ...good, badMeta: true, meta: [[t1, "text", "p"]] },
    ];
    cases[`${k}`] = all.filter((c) => !(c.badTime && shape === "none"));
  });
  return { t1, t2, u, cases };
}

function hostEffi(t1: string, t2: string, u: string): string {
  return `export type Text = string
export type Ev = { label: Text }
export type Other = { label: Text }
export type EventUnion = Ev | Other
export type Meta = { ${t1}?: Text, ${t2}?: Text, ${u}?: unknown }
export service Feed {
${SHAPES.map((s, k) => `  m${k}(mode: Text): ${shapeType(s)}`).join("\n")}
}
export provider FeedLive provides Feed
`;
}

function hostMain(t1: string, t2: string, u: string): string {
  return `import { Ev, Feed, FeedLive, Meta, Text } from "host:feed"
export const live: Layer<Feed> = FeedLive
${
    SHAPES.map((s, k) =>
      `const get${k} = (mode: Text): ${
        shapeType(s)
      } with Feed.m${k} ~> Feed.m${k}(mode)
export const texts${k} = (mode: Text): Option<Text>[] with Feed.m${k} ~> {
  const r = get${k}(mode);
  [r.meta.${t1}, r.meta.${t2}]
}
export const unknown${k} = (mode: Text): Option<unknown> with Feed.m${k} ~> get${k}(mode).meta.${u}`
    ).join("\n")
  }
`;
}

function hostModule(cases: Record<string, readonly HostCase[]>): string {
  const table = JSON.stringify(cases);
  return `import { Effect, Layer } from "effect";
import { Ev, Feed } from "./host.effi.ts";

interface Spec {
  badTag: boolean;
  badTime: boolean;
  badMeta: boolean;
  trap: boolean;
  meta: [string, string, string][];
}
const specs: Record<string, Spec[]> = JSON.parse(${JSON.stringify(table)});
const SHAPES = ${JSON.stringify(SHAPES)};

function build(k: number, mode: string): never {
  const spec = specs[String(k)]?.[Number(mode)];
  if (spec === undefined) throw new Error("no host case " + k + ":" + mode);
  const meta: object = {};
  for (const [name, kind, text] of spec.meta) {
    Object.defineProperty(meta, name, {
      value: kind === "undefined" ? undefined : text,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  if (spec.badMeta) {
    Object.defineProperty(meta, spec.meta[0]?.[0] ?? "", { value: 7, enumerable: true, configurable: true, writable: true });
  }
  if (spec.trap) {
    Object.defineProperty(meta, "zzTrap", { enumerable: true, get() { throw new Error("trap read"); } });
  }
  const shape = SHAPES[k];
  const value = {
    ev: spec.badTag ? { label: "ok" } : Ev.make({ label: "ok" }),
    ...(shape === "at" || shape === "both" ? { at: spec.badTime ? 1.5 : 1000 } : {}),
    ...(shape === "d" || shape === "both" ? { d: spec.badTime ? 2.5 : 250 } : {}),
    meta,
  };
  return value as never;
}

export const FeedLive = Layer.succeed(Feed)({
${
    SHAPES.map((_, k) =>
      `  m${k}: (mode) => Effect.succeed(build(${k}, mode)),`
    ).join("\n")
  }
});
`;
}

function expectedHost(
  k: number,
  c: HostCase,
  t1: string,
  t2: string,
  u: string,
): L3Result {
  const label = `host value of Feed.m${k} does not match its type`;
  const wrong = c.badTag || c.badTime || c.badMeta;
  if (wrong) {
    return {
      texts: { rejected: label },
      unknown: { rejected: label },
    };
  }
  const text = (name: string) => {
    const own = c.meta.find(([n, kind]) => n === name && kind === "text");
    return own === undefined ? null : own[2];
  };
  return {
    texts: { ok: [text(t1), text(t2)] },
    unknown: { ok: c.meta.some(([n]) => n === u) },
  };
}

const RUN_HEADER = `import { Cause, Effect, Exit, Option } from "effect";
import * as m from "./rec.ts";
import * as h from "./main.ts";
import { FeedLive } from "./host.ts";

type Flat = readonly (string | null)[] | "reject";
type Canon = unknown;
const flat = (xs: readonly Option.Option<string>[]): (string | null)[] => xs.map(Option.getOrNull);
async function rd<A>(read: (a: A) => readonly Option.Option<string>[], effect: Effect.Effect<A, unknown>): Promise<Flat> {
  const exit = await Effect.runPromiseExit(effect);
  return Exit.isSuccess(exit) ? flat(read(exit.value)) : "reject";
}
async function en(effect: Effect.Effect<readonly Option.Option<string>[], unknown>): Promise<Flat> {
  const exit = await Effect.runPromiseExit(effect);
  return Exit.isSuccess(exit) ? flat(exit.value) : "reject";
}
const canon = (v: unknown): Canon =>
  typeof v === "object" && v !== null
    ? Object.entries(v).map(([k, x]): [string, Canon] => [k, canon(x)]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    : v;
async function dc(effect: Effect.Effect<unknown, unknown>): Promise<Canon> {
  const exit = await Effect.runPromiseExit(effect);
  return Exit.isSuccess(exit) ? canon(exit.value) : "reject";
}
async function host<A>(effect: Effect.Effect<A, unknown>): Promise<{ ok: A } | { rejected: string }> {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return { ok: exit.value };
  const failure = Cause.squash(exit.cause);
  return { rejected: (failure instanceof Error ? failure.message : String(failure)).split(":")[0] ?? "" };
}
let calls = 0;
const results: unknown[] = [];
`;

function generate(seed: number): Generated {
  const random = makeRandom(seed);
  const records = [0, 1, 2].map((i) => modelRecord(random, i));
  const unions = modelUnions(random);
  const host = modelHost(random);
  const recText = `type Text = string
const text: Schema<Text> = schema()
${records.map((r, i) => recordSource(i, r)).join("")}${unions.source}`;
  const hostCalls = SHAPES.flatMap((_, k) =>
    host.cases[`${k}`].map((_c, i) =>
      `{ texts: await host(h.texts${k}(${
        JSON.stringify(`${i}`)
      }).pipe(Effect.map(flat), Effect.provide(FeedLive))), unknown: await host(h.unknown${k}(${
        JSON.stringify(`${i}`)
      }).pipe(Effect.map(Option.isSome), Effect.provide(FeedLive))) }`
    )
  );
  const run = `${RUN_HEADER}
${records.map((r, i) => recordRun(i, r)).join("\n")}
const l1 = results;
const l2 = [${
    unions.cases.map((c) => `await dc(m.${c.decoder}(${parse(c.tree)}))`).join(
      ", ",
    )
  }];
const l3 = [${hostCalls.join(",\n")}];
console.log(JSON.stringify({ l1, l2, l3 }));
`;
  return {
    files: {
      "rec.eff": recText,
      "main.eff": hostMain(host.t1, host.t2, host.u),
      "host.effi": hostEffi(host.t1, host.t2, host.u),
      "effektive.json": JSON.stringify({
        host: { feed: { interface: "./host.effi", module: "./host.ts" } },
      }),
    },
    extra: { "host.ts": hostModule(host.cases) },
    run,
    expected: {
      l1: records.map(expectedRecord),
      l2: unions.cases.map((c) => c.accepted ? canon(c.tree) : "reject"),
      l3: SHAPES.flatMap((_, k) =>
        host.cases[`${k}`].map((c) =>
          expectedHost(k, c, host.t1, host.t2, host.u)
        )
      ),
    },
  };
}

const outputs = new Map<number, Promise<unknown>>();

/** Compiles and runs each seed once, in parallel. Every law reads the same runs. */
function runSeeds(): Map<number, Promise<unknown>> {
  if (outputs.size === 0) {
    for (const seed of SEEDS) {
      const generated = generate(seed);
      outputs.set(
        seed,
        compileStrictTarget(
          generated.files,
          ["rec.eff", "main.eff"],
          generated.run,
          `effektive-fields-${seed}-`,
          generated.extra,
        ).then((text) => JSON.parse(text)),
      );
    }
  }
  return outputs;
}

async function actual(seed: number): Promise<Record<string, unknown>> {
  const output = await runSeeds().get(seed);
  assertEquals(typeof output, "object", `seed ${seed}`);
  return output as Record<string, unknown>;
}

Deno.test("BP2-31.L1: own fields, presence, and checked entries survive prototype-sensitive names", async () => {
  const count = { accepted: 0, rejected: 0, absent: 0, present: 0 };
  for (const seed of SEEDS) {
    const generated = generate(seed);
    assertEquals(
      (await actual(seed)).l1,
      generated.expected.l1,
      `seed ${seed}`,
    );
    for (const result of generated.expected.l1) {
      for (const outcome of result.entry) {
        if (outcome === "reject") count.rejected++;
        else {
          count.accepted++;
          for (const value of outcome) {
            if (value === null) count.absent++;
            else count.present++;
          }
        }
      }
    }
  }
  assertEquals(count, { accepted: 54, rejected: 72, absent: 68, present: 139 });
});

Deno.test("BP2-31.L2: the union adapter selects the declared branch", async () => {
  const count = { accepted: 0, rejected: 0, tagged: 0 };
  for (const seed of SEEDS) {
    const generated = generate(seed);
    assertEquals(
      (await actual(seed)).l2,
      generated.expected.l2,
      `seed ${seed}`,
    );
    for (const outcome of generated.expected.l2) {
      if (outcome === "reject") count.rejected++;
      else count.accepted++;
    }
    count.tagged += generated.expected.l2.filter((o) =>
      typeof o === "object" && o.some(([k]) =>
        k === "_tag"
      )
    ).length;
  }
  assertEquals(count, { accepted: 64, rejected: 64, tagged: 32 });
});

Deno.test("BP2-31.L3: host payloads with tagged data and time values are checked", async () => {
  const count = { ok: 0, rejected: 0, unknownPresent: 0, unknownAbsent: 0 };
  for (const seed of SEEDS) {
    const generated = generate(seed);
    assertEquals(
      (await actual(seed)).l3,
      generated.expected.l3,
      `seed ${seed}`,
    );
    for (const { texts, unknown } of generated.expected.l3) {
      if ("rejected" in texts) count.rejected++;
      else count.ok++;
      if ("ok" in unknown && unknown.ok === true) count.unknownPresent++;
      if ("ok" in unknown && unknown.ok === false) count.unknownAbsent++;
    }
  }
  assertEquals(count, {
    ok: 96,
    rejected: 66,
    unknownPresent: 48,
    unknownAbsent: 48,
  });
});
