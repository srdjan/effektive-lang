// Property tests of revision sequences. A long-lived `Program` that gets the
// changes of each revision, and one that gets the full file set, give the same
// diagnostics, module names, and lowered modules as a new `Program` on the same
// files (L1). A replay of each fork of a type table on a fresh table gives the
// same definitions (L2). An edit that changes only comments, whitespace, or a
// body leaves the interface hash unchanged, and `stripSpans` is idempotent (L3).
// The sequences come from tests/support/revisions.ts. The literal counts prove
// that the sequences reached cycles, proof limits, config errors, and unions.

import { assertEquals } from "@std/assert";
import {
  compareText,
  type ConfigError,
  errorMessage,
  Program,
  type Result,
  type Revision,
  serializeModule,
  type TypeRef,
} from "../src/core/frontend.ts";
import type { TypeId } from "../src/core/ir.ts";
import { TypeScriptOutputs } from "../src/core/typescript.ts";
import { fnv1a64, stripSpans } from "../src/core/interface.ts";
import { canonicalJson } from "../src/core/content_id.ts";
import { TypeTable } from "../src/core/types.ts";
import { typeToIr } from "../src/core/type_ir.ts";
import { makeRandom } from "../scripts/lib.ts";
import {
  allFiles,
  applyBodyEdit,
  applyInterfaceEdit,
  generateProject,
} from "./support/generate.ts";
import {
  insertTrivia,
  pick,
  type Random,
  tokenize,
} from "./support/eff_program.ts";
import {
  generateRevisions,
  REVISION_DECLARATIONS,
  type RevisionProfile,
} from "./support/revisions.ts";

type Observation = Readonly<Record<string, unknown>>;
type Update = Result<Revision, ConfigError>;

// ------------------------------------------------------------------ L1

/**
 * The diagnostics, the module names, the lowered text of each module, and the
 * emitted text. The emitted text of a companion module names the first host
 * for an opaque interface, so it depends on the host order.
 */
function observe(update: Update, outputs: TypeScriptOutputs): Observation {
  if (!update.ok) return { config: update.error };
  const revision = update.value;
  const names = revision.moduleNames();
  const observation: Record<string, unknown> = {
    diagnostics: revision.diagnostics,
    modules: names,
  };
  for (const name of names) {
    const lowered = revision.lowered(name);
    observation[`${name} lowered`] = lowered?.ok
      ? serializeModule(lowered.value)
      : lowered;
    const emitted = outputs.emitted(revision, name);
    observation[`${name} emitted`] = emitted?.ok ? emitted.value.text : emitted;
  }
  return observation;
}

function assertCovers(actual: Observation, expected: Observation): void {
  assertEquals(Object.keys(actual), Object.keys(expected), "observation keys");
  for (const key of Object.keys(expected)) {
    assertEquals(actual[key], expected[key], key);
  }
}

/**
 * The outcomes of a sequence. A count that is zero is left out, so a literal
 * lists only the outcomes that the sequence reached.
 */
type Tally = Readonly<Record<string, number | readonly string[]>>;

/** The counts of the outcomes of one sequence, named in the keys of `tally`. */
function runSequence(seed: number, profile: RevisionProfile): Tally {
  const sequence = generateRevisions(seed, profile);
  const delta = Program("");
  const full = Program("");
  const deltaOutputs = new TypeScriptOutputs();
  const fullOutputs = new TypeScriptOutputs();
  const categories = new Set<string>();
  const tally = {
    steps: 0,
    configErrors: 0,
    clean: 0,
    withDiagnostics: 0,
    lowered: 0,
    failed: 0,
    cycles: 0,
    exhausted: 0,
    unionErrors: 0,
  };
  const check = (
    label: string,
    changes: { set: ReadonlyMap<string, string>; remove: readonly string[] },
    files: ReadonlyMap<string, string>,
  ): void => {
    try {
      const incremental = delta.update(changes);
      const whole = full.update({ set: files, remove: changes.remove });
      const fresh = Program("").update({ set: files });
      const expected = observe(fresh, new TypeScriptOutputs());
      assertCovers(observe(incremental, deltaOutputs), expected);
      assertCovers(observe(whole, fullOutputs), expected);
      tally.steps++;
      if (!incremental.ok) {
        tally.configErrors++;
        return;
      }
      const revision = incremental.value;
      const { diagnostics } = revision;
      if (diagnostics.length === 0) tally.clean++;
      else tally.withDiagnostics++;
      for (const { code } of diagnostics) {
        categories.add(code.split("/")[0] ?? code);
      }
      if (diagnostics.some(({ message }) => message.includes("cycle"))) {
        tally.cycles++;
      }
      if (diagnostics.some(({ code }) => code === "type-mismatch/013")) {
        tally.exhausted++;
      }
      if (diagnostics.some(({ span }) => span.source === "un.eff")) {
        tally.unionErrors++;
      }
      for (const name of revision.moduleNames()) {
        if (revision.lowered(name)?.ok) tally.lowered++;
        else tally.failed++;
      }
    } catch (error) {
      throw new Error(
        `${profile} seed ${seed}, ${label}: ${errorMessage(error)}`,
      );
    }
  };
  check("step 0 (start)", { set: sequence.start, remove: [] }, sequence.start);
  for (const step of sequence.steps) check(step.label, step, step.files);
  return {
    ...Object.fromEntries(Object.entries(tally).filter(([, n]) => n !== 0)),
    categories: [...categories].sort(compareText),
  };
}

interface L1Case {
  readonly profile: RevisionProfile;
  readonly seed: number;
  readonly expected: Tally;
}

const L1_CASES: readonly L1Case[] = [
  {
    profile: "graph",
    seed: 1,
    expected: {
      steps: 9,
      clean: 4,
      withDiagnostics: 5,
      lowered: 91,
      failed: 15,
      cycles: 5,
      categories: ["module"],
    },
  },
  {
    profile: "graph",
    seed: 2,
    expected: {
      steps: 9,
      clean: 5,
      withDiagnostics: 4,
      lowered: 85,
      failed: 12,
      cycles: 4,
      categories: ["module"],
    },
  },
  {
    profile: "graph",
    seed: 3,
    expected: {
      steps: 9,
      clean: 1,
      withDiagnostics: 8,
      lowered: 80,
      failed: 23,
      cycles: 6,
      categories: ["module"],
    },
  },
  {
    profile: "graph",
    seed: 5,
    expected: {
      steps: 9,
      clean: 3,
      withDiagnostics: 6,
      lowered: 86,
      failed: 11,
      cycles: 2,
      categories: ["module"],
    },
  },
  {
    profile: "graph",
    seed: 8,
    expected: {
      steps: 9,
      clean: 4,
      withDiagnostics: 5,
      lowered: 92,
      failed: 13,
      cycles: 5,
      categories: ["module"],
    },
  },
  {
    profile: "graph",
    seed: 13,
    expected: {
      steps: 9,
      clean: 4,
      withDiagnostics: 5,
      lowered: 88,
      failed: 15,
      cycles: 5,
      categories: ["module"],
    },
  },
  {
    profile: "unions",
    seed: 1,
    expected: {
      steps: 8,
      clean: 1,
      withDiagnostics: 7,
      lowered: 96,
      failed: 7,
      unionErrors: 7,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "unions",
    seed: 2,
    expected: {
      steps: 8,
      clean: 4,
      withDiagnostics: 4,
      lowered: 99,
      failed: 4,
      unionErrors: 4,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "unions",
    seed: 3,
    expected: {
      steps: 8,
      clean: 3,
      withDiagnostics: 5,
      lowered: 98,
      failed: 5,
      unionErrors: 5,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "unions",
    seed: 5,
    expected: {
      steps: 8,
      clean: 6,
      withDiagnostics: 2,
      lowered: 101,
      failed: 2,
      unionErrors: 2,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "unions",
    seed: 8,
    expected: {
      steps: 8,
      clean: 3,
      withDiagnostics: 5,
      lowered: 98,
      failed: 5,
      unionErrors: 5,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "unions",
    seed: 13,
    expected: {
      steps: 8,
      clean: 4,
      withDiagnostics: 4,
      lowered: 99,
      failed: 4,
      unionErrors: 4,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "proofs",
    seed: 1,
    expected: {
      steps: 4,
      clean: 3,
      withDiagnostics: 1,
      lowered: 52,
      failed: 1,
      exhausted: 1,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "proofs",
    seed: 2,
    expected: {
      steps: 4,
      clean: 3,
      withDiagnostics: 1,
      lowered: 52,
      failed: 1,
      exhausted: 1,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "proofs",
    seed: 3,
    expected: {
      steps: 4,
      clean: 3,
      withDiagnostics: 1,
      lowered: 52,
      failed: 1,
      exhausted: 1,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "proofs",
    seed: 5,
    expected: {
      steps: 4,
      clean: 3,
      withDiagnostics: 1,
      lowered: 52,
      failed: 1,
      exhausted: 1,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "proofs",
    seed: 8,
    expected: {
      steps: 4,
      clean: 3,
      withDiagnostics: 1,
      lowered: 52,
      failed: 1,
      exhausted: 1,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "proofs",
    seed: 13,
    expected: {
      steps: 4,
      clean: 3,
      withDiagnostics: 1,
      lowered: 52,
      failed: 1,
      exhausted: 1,
      categories: ["type-mismatch"],
    },
  },
  {
    profile: "config",
    seed: 1,
    expected: {
      steps: 8,
      configErrors: 4,
      clean: 4,
      lowered: 48,
      categories: [],
    },
  },
  {
    profile: "config",
    seed: 2,
    expected: {
      steps: 8,
      configErrors: 2,
      clean: 6,
      lowered: 72,
      categories: [],
    },
  },
  {
    profile: "config",
    seed: 3,
    expected: {
      steps: 8,
      configErrors: 2,
      clean: 6,
      lowered: 72,
      categories: [],
    },
  },
  {
    profile: "config",
    seed: 5,
    expected: {
      steps: 8,
      configErrors: 3,
      clean: 5,
      lowered: 60,
      categories: [],
    },
  },
  {
    profile: "config",
    seed: 8,
    expected: {
      steps: 8,
      configErrors: 2,
      clean: 6,
      lowered: 72,
      categories: [],
    },
  },
  {
    profile: "config",
    seed: 13,
    expected: {
      steps: 8,
      configErrors: 4,
      clean: 4,
      lowered: 48,
      categories: [],
    },
  },
];

for (const { profile, seed, expected } of L1_CASES) {
  Deno.test(`BP2-06.L1 a revision equals a fresh build: ${profile}, seed ${seed}`, () => {
    assertEquals(runSequence(seed, profile), expected);
  });
}

// ------------------------------------------------------------------ L2

type Primitive = "int" | "string" | "boolean" | "number";

type Spec =
  | { readonly kind: "primitive"; readonly name: Primitive }
  | { readonly kind: "named"; readonly id: TypeId }
  | { readonly kind: "array"; readonly element: Spec }
  | { readonly kind: "option"; readonly element: Spec }
  | { readonly kind: "union"; readonly members: readonly Spec[] }
  | {
    readonly kind: "record";
    readonly fields: readonly { readonly name: string; readonly of: Spec }[];
  };

type Define =
  | { readonly kind: "alias"; readonly id: TypeId; readonly body: Spec }
  | { readonly kind: "identity"; readonly id: TypeId; readonly body: Spec }
  | { readonly kind: "opaque"; readonly id: TypeId };

const TYPE_IDS: readonly TypeId[] = [
  "type:m#A",
  "type:m#B",
  "type:m#C",
  "type:m#D",
  "type:m#E",
];
const PRIMITIVES: readonly Primitive[] = ["int", "string", "boolean", "number"];
const FIELD_NAMES: readonly string[] = ["a", "b", "c"];
const MOST_TABLES = 6;
const OPERATIONS = 40;

function randomSpec(random: Random, depth: number): Spec {
  if (depth === 0 || random() < 0.3) {
    return random() < 0.5
      ? { kind: "primitive", name: PRIMITIVES[pick(random, PRIMITIVES.length)] }
      : { kind: "named", id: TYPE_IDS[pick(random, TYPE_IDS.length)] };
  }
  switch (pick(random, 4)) {
    case 0:
      return { kind: "array", element: randomSpec(random, depth - 1) };
    case 1:
      return { kind: "option", element: randomSpec(random, depth - 1) };
    case 2:
      return {
        kind: "union",
        members: Array.from(
          { length: 2 + pick(random, 2) },
          () => randomSpec(random, depth - 1),
        ),
      };
    default:
      return {
        kind: "record",
        fields: FIELD_NAMES.slice(0, 1 + pick(random, FIELD_NAMES.length))
          .map((name) => ({ name, of: randomSpec(random, depth - 1) })),
      };
  }
}

function randomDefine(random: Random): Define {
  const id = TYPE_IDS[pick(random, TYPE_IDS.length)];
  switch (pick(random, 3)) {
    case 0:
      return { kind: "alias", id, body: randomSpec(random, 3) };
    case 1:
      return { kind: "identity", id, body: randomSpec(random, 3) };
    default:
      return { kind: "opaque", id };
  }
}

function build(table: TypeTable, spec: Spec): TypeRef {
  switch (spec.kind) {
    case "primitive":
      return table.primitive(spec.name);
    case "named":
      return table.named(spec.id);
    case "array":
      return table.array(build(table, spec.element));
    case "option":
      return table.option(build(table, spec.element));
    case "union":
      return table.union(spec.members.map((member) => build(table, member)));
    case "record":
      return table.record(
        spec.fields.map(({ name, of }) => ({
          name,
          type: build(table, of),
          optional: false,
        })),
      );
  }
}

function define(table: TypeTable, definition: Define): void {
  if (definition.kind === "alias") {
    table.defineAlias(definition.id, build(table, definition.body), false);
  } else if (definition.kind === "identity") {
    table.defineIdentity(
      definition.id,
      build(table, definition.body),
      false,
      false,
      undefined,
    );
  } else {
    table.defineOpaque(definition.id);
  }
}

interface View {
  readonly alias: string | null;
  readonly identity: string | null;
  readonly opaque: boolean;
}

/** What a table says about each id, as IR text. Refs differ between tables. */
function read(table: TypeTable): readonly View[] {
  const ir = (ref: TypeRef | undefined) =>
    ref === undefined ? null : canonicalJson(typeToIr(table, ref));
  return TYPE_IDS.map((id) => ({
    alias: ir(table.aliasOf(id)),
    identity: ir(table.identityBaseOf(id)),
    opaque: table.isOpaque(id),
  }));
}

interface ForkTally {
  readonly tables: number;
  readonly definitions: number;
  /** The tables whose definitions differ from the first table. */
  readonly distinct: number;
  /** The aliases that the tables define, summed over the tables. */
  readonly aliases: number;
}

function runForks(seed: number): ForkTally {
  const random = makeRandom(seed);
  const tables: TypeTable[] = [TypeTable()];
  const lineages: Define[][] = [[]];
  let definitions = 0;
  for (let step = 0; step < OPERATIONS; step++) {
    if (tables.length < MOST_TABLES && random() < 0.2) {
      const from = pick(random, tables.length);
      tables.push(tables[from].fork());
      lineages.push([...lineages[from]]);
    } else {
      const at = pick(random, tables.length);
      const definition = randomDefine(random);
      define(tables[at], definition);
      lineages[at].push(definition);
      definitions++;
    }
  }
  const views = tables.map(read);
  tables.forEach((_, index) => {
    const replay = TypeTable();
    for (const definition of lineages[index]) define(replay, definition);
    assertEquals(
      read(replay),
      views[index],
      `seed ${seed}, table ${index} of ${tables.length}`,
    );
  });
  return {
    tables: tables.length,
    definitions,
    distinct:
      views.filter((view) => canonicalJson(view) !== canonicalJson(views[0]))
        .length,
    aliases: views.reduce(
      (sum, view) => sum + view.filter(({ alias }) => alias !== null).length,
      0,
    ),
  };
}

interface L2Case {
  readonly seed: number;
  readonly expected: ForkTally;
}

const L2_CASES: readonly L2Case[] = [
  {
    seed: 1,
    expected: { tables: 6, definitions: 35, distinct: 5, aliases: 17 },
  },
  {
    seed: 2,
    expected: { tables: 5, definitions: 36, distinct: 4, aliases: 17 },
  },
  {
    seed: 3,
    expected: { tables: 6, definitions: 35, distinct: 5, aliases: 19 },
  },
  {
    seed: 5,
    expected: { tables: 6, definitions: 35, distinct: 5, aliases: 18 },
  },
  {
    seed: 8,
    expected: { tables: 6, definitions: 35, distinct: 5, aliases: 17 },
  },
  {
    seed: 13,
    expected: { tables: 6, definitions: 35, distinct: 5, aliases: 16 },
  },
];

for (const { seed, expected } of L2_CASES) {
  Deno.test(`BP2-06.L2 a replay of each fork equals the fork: seed ${seed}`, () => {
    assertEquals(runForks(seed), expected);
  });
}

// ------------------------------------------------------------------ L3

interface HashTally {
  /** Edited texts that the program checked. */
  readonly variants: number;
  /** Interface payloads that `stripSpans` cleaned. */
  readonly payloads: number;
  /** Payloads that held a span before `stripSpans`. */
  readonly withSpans: number;
  /** Interface edits that changed the hash of the edited module. */
  readonly controls: number;
}

function hashes(revision: Revision): Map<string, string | undefined> {
  return new Map(
    revision.moduleNames().map((name) => [name, revision.interfaceHash(name)]),
  );
}

function runHashes(seed: number): HashTally {
  const project = generateProject({
    declarations: REVISION_DECLARATIONS,
    seed,
  });
  const files = allFiles(project);
  const random = makeRandom(seed);
  const program = Program("");
  const change = (path: string, text: string): Revision => {
    const update = program.update({ set: new Map([[path, text]]) });
    if (!update.ok) throw new Error(`seed ${seed}, ${path}: config error`);
    return update.value;
  };
  const start = program.update({ set: files });
  if (!start.ok) throw new Error(`seed ${seed}: config error`);
  assertEquals(start.value.diagnostics, [], `seed ${seed}: the start`);
  const base = hashes(start.value);
  let payloads = 0;
  let withSpans = 0;
  for (const name of start.value.moduleNames()) {
    const built = start.value.checkedModule(name)?.interface;
    if (built === undefined || !built.ok) continue;
    const once = stripSpans(built.value.payload);
    const where = `seed ${seed}, ${name}`;
    assertEquals(stripSpans(once), once, `${where}: stripSpans twice`);
    assertEquals(
      JSON.stringify(once).includes('"span"'),
      false,
      `${where}: a span key remains`,
    );
    assertEquals(
      start.value.interfaceHash(name),
      fnv1a64(canonicalJson(once)),
      `${where}: the hash covers the payload without spans`,
    );
    payloads++;
    if (JSON.stringify(built.value.payload).includes('"span"')) withSpans++;
  }

  let variants = 0;
  for (const path of project.sources.keys()) {
    if (!path.endsWith(".eff")) continue;
    const text = files.get(path) ?? "";
    const edited = [
      insertTrivia(tokenize(text), random).text,
      insertTrivia(tokenize(text), random).text,
      ...(path === project.edit.path
        ? [applyBodyEdit(text, 2), applyBodyEdit(text, 3)]
        : []),
    ];
    for (const variant of edited) {
      const revision = change(path, variant);
      variants++;
      assertEquals(revision.diagnostics, [], `seed ${seed}, ${path}: errors`);
      assertEquals(hashes(revision), base, `seed ${seed}, ${path}: hashes`);
    }
    change(path, text);
  }
  const edited = change(
    project.edit.path,
    applyInterfaceEdit(files.get(project.edit.path) ?? ""),
  );
  const module = project.edit.path.replace(/\.eff$/, "");
  const controls = edited.interfaceHash(module) === base.get(module) ? 0 : 1;
  return { variants, payloads, withSpans, controls };
}

interface L3Case {
  readonly seed: number;
  readonly expected: HashTally;
}

const L3_CASES: readonly L3Case[] = [
  {
    seed: 1,
    expected: { variants: 10, payloads: 5, withSpans: 5, controls: 1 },
  },
  {
    seed: 2,
    expected: { variants: 10, payloads: 5, withSpans: 5, controls: 1 },
  },
  {
    seed: 3,
    expected: { variants: 10, payloads: 5, withSpans: 5, controls: 1 },
  },
  {
    seed: 5,
    expected: { variants: 10, payloads: 5, withSpans: 5, controls: 1 },
  },
  {
    seed: 8,
    expected: { variants: 10, payloads: 5, withSpans: 5, controls: 1 },
  },
  {
    seed: 13,
    expected: { variants: 10, payloads: 5, withSpans: 5, controls: 1 },
  },
];

for (const { seed, expected } of L3_CASES) {
  Deno.test(`BP2-06.L3 a trivia or body edit keeps the interface hash: seed ${seed}`, () => {
    assertEquals(runHashes(seed), expected);
  });
}
