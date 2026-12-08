// @light-fp adapter
// Seeded revision sequences over a generated project, for the property tests
// of incremental compilation. `generateRevisions` starts from the output of
// `generateProject` with two feature modules, adds the small modules that the
// edits below need, and returns every revision as a change set and as the full
// file set after the change. The sequence is pure data, so a test can feed it
// to any number of programs and compare their results.
//
// The edit kinds beyond the ones of tests/incremental_property_test.ts:
//
// - `union`: a module with record unions of aliases, whose aliases and helper
//   records are declared in a new order in each revision, so that the shared
//   type table interns them in a new order.
// - `edge`: import edges among three modules, added and removed, with cycles.
//   Only the importing module changes its text.
// - `proofs`: two modules with refinement proofs near the limit of one module.
// - `hosts`: the order of the host declarations in `effektive.json`. Two host
//   keys name the same opaque interface, so the first key selects the
//   companion import.
// - `trivia` and `move`: a comment, whitespace, or moved declarations that
//   change spans and nothing else. The next edit of the file starts from the
//   text without them.
// - `module`: a module and its importer leave the project and come back with a
//   new definition.
// - `config`: a break and a fix of `effektive.json`.

import { makeRandom } from "../../scripts/lib.ts";
import {
  applyAliasEdit,
  applyBodyEdit,
  applyInterfaceEdit,
  applyModeFlipEdit,
  type GeneratedProject,
  generateProject,
} from "./generate.ts";
import {
  insertTrivia,
  permuteDeclarations,
  pick,
  type Random,
  tokenize,
} from "./eff_program.ts";

export type RevisionKind =
  | "body"
  | "interface"
  | "alias"
  | "mode"
  | "trivia"
  | "move"
  | "union"
  | "edge"
  | "proofs"
  | "hosts"
  | "module"
  | "config";

export type RevisionSchedule = Readonly<Partial<Record<RevisionKind, number>>>;

/**
 * The number of steps of each kind in a sequence. A step costs one fresh build,
 * so a profile has 4 to 8 steps to keep a fast test under a second.
 */
export const REVISION_PROFILES = {
  /** Import edges with cycles, and modules that leave and come back. */
  graph: { edge: 4, module: 2, trivia: 1, move: 1 },
  /** Record unions in a new intern order. */
  unions: { union: 6, body: 1 },
  /** Proofs near the limit of one module. */
  proofs: { proofs: 3 },
  /** Host order, a broken `effektive.json`, and the contract edits. */
  config: { hosts: 3, config: 2, body: 1, interface: 1 },
} as const satisfies Readonly<Record<string, RevisionSchedule>>;

export type RevisionProfile = keyof typeof REVISION_PROFILES;

/** One revision: the change set, and the whole file set after the change. */
export interface RevisionStep {
  readonly kind: RevisionKind;
  /** The kind and the detail of the edit, for a failure message. */
  readonly label: string;
  readonly set: ReadonlyMap<string, string>;
  readonly remove: readonly string[];
  readonly files: ReadonlyMap<string, string>;
}

export interface RevisionSequence {
  readonly seed: number;
  readonly project: GeneratedProject;
  readonly start: ReadonlyMap<string, string>;
  readonly steps: readonly RevisionStep[];
}

/** The feature declarations of the project: two feature modules. */
export const REVISION_DECLARATIONS = 62;

/** The most proofs of `PROOF_PREDICATE` that one module can check. */
export const PROOF_LIMIT = 26;

const EDGE_SCRIPT: readonly string[] = ["2>0", "1>2"];

const PROOF_SCRIPT: readonly (readonly [string, number])[] = [
  ["pa", 14],
  ["pb", 14],
  ["pa", PROOF_LIMIT + 1],
];

const PROOF_PREDICATE = "n !== 1 && n !== 2 && n !== 3 && n !== 4 && n !== 5";

const CONFIG_PATH = "effektive.json";
const HOST_KEYS = ["providers", "a", "b"] as const;
const HOST_ENTRIES: Readonly<
  Record<typeof HOST_KEYS[number], { interface: string; module: string }>
> = {
  providers: {
    interface: "./host/providers.effi",
    module: "./store-live.ts",
  },
  a: { interface: "./opaque.effi", module: "./a.ts" },
  b: { interface: "./opaque.effi", module: "./b.ts" },
};
const BROKEN_CONFIGS: readonly string[] = ["{", "[]", '{"host": 1}'];

const OPAQUE =
  "export opaque type Handle\nexport type Box = { value: Handle }\n";
const HOST_USER =
  'import { Box } from "host:a"\nexport const keep = (box: Box): Box => box\n';

const ALIAS_BODIES: Readonly<Record<string, string>> = {
  A: "int",
  B: "string",
  C: "boolean",
  D: "number",
};
const X_DEFINITIONS: readonly string[] = [
  "int",
  "string",
  "{ v: int }",
  "int | string",
  "int[]",
];
const X_IMPORTER =
  'import { Tx } from "./x.eff"\nexport const keepx = (t: Tx): Tx => t\n';

const CYCLE_MODULES = 3;
type Edges = ReadonlySet<string>;

function shuffled<T>(random: Random, items: readonly T[]): T[] {
  const rest = [...items];
  const out: T[] = [];
  while (rest.length > 0) {
    const [item] = rest.splice(pick(random, rest.length), 1);
    out.push(item);
  }
  return out;
}

function choose<T>(random: Random, items: readonly T[]): T {
  return items[pick(random, items.length)];
}

function configText(order: readonly string[]): string {
  const host = Object.fromEntries(
    order.map((key) => [key, HOST_ENTRIES[key as typeof HOST_KEYS[number]]]),
  );
  return `${JSON.stringify({ host }, null, 2)}\n`;
}

function cycleModule(index: number, edges: Edges): string {
  const targets = [...edges]
    .map((edge) => edge.split(">").map(Number))
    .filter(([from]) => from === index)
    .map(([, to]) => to)
    .sort((a, b) => a - b);
  const lines = ['import { Int } from "./base.eff"'];
  for (const to of targets) {
    lines.push(`import { g${to} } from "./c${to}.eff"`);
  }
  lines.push("", `export const g${index} = (n: Int): Int => n + 1`);
  for (const to of targets) {
    lines.push(`const e${index}${to} = (n: Int): Int => g${to}(n)`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Record unions of aliases. The aliases and the helper records come in a new
 * order, so the table interns the record types of the union in a new order.
 * `bad` has a type error whose message names the first member of the union.
 */
function unionModule(random: Random): string {
  const names = shuffled(random, Object.keys(ALIAS_BODIES)).slice(
    0,
    2 + pick(random, 3),
  );
  const record = (name: string) => `{ k: ${name}[], v: ${name} }`;
  const lines = names.map((name) => `type ${name} = ${ALIAS_BODIES[name]}`);
  const helpers = shuffled(random, names).slice(0, 1 + pick(random, 3));
  for (const name of helpers) lines.push(`type H${name} = ${record(name)}`);
  const members = shuffled(random, names).map(record).join(" | ");
  lines.push(
    `export type U = ${members}`,
    `export const f = (x: ${choose(random, names)}): U => ({ k: [], v: x })`,
  );
  if (random() < 0.7) {
    lines.push(
      "type Z = { z: int }",
      "export const bad = (x: Z): U => ({ k: [], v: x })",
    );
  }
  return `${lines.join("\n")}\n`;
}

/** A module with `count` proofs. Each proof costs about a 26th of the limit of one module. */
function proofModule(count: number): string {
  const head =
    `type Int = int\ntype Positive = int where (n) => ${PROOF_PREDICATE}\nerror Invalid = {}\n`;
  const proofs = Array.from(
    { length: count },
    (_, i) =>
      `const f${i} = (n: Int): Positive fails Invalid ~> {\n  if (${PROOF_PREDICATE}) {} else { fail(Invalid({})) }\n  Positive(n)\n}\n`,
  );
  return head + proofs.join("");
}

/** The edits, with the state that an edit reads and changes. */
class Editor {
  readonly files: Map<string, string>;
  private readonly clean: Map<string, string>;
  private edges: Set<string> = new Set(["0>1", "1>2"]);
  private hostOrder: readonly string[] = [...HOST_KEYS];
  private broken = false;
  private proofsDone = 0;
  private edgeSteps = 0;
  private present = { x: true, importer: true };
  private set = new Map<string, string>();
  private remove: string[] = [];

  constructor(
    private readonly project: GeneratedProject,
    private readonly random: Random,
  ) {
    this.files = new Map(project.sources);
    for (const [path, text] of project.hostModules) this.files.set(path, text);
    this.files.set(CONFIG_PATH, configText(this.hostOrder));
    this.files.set("opaque.effi", OPAQUE);
    this.files.set("ho.eff", HOST_USER);
    for (let i = 0; i < CYCLE_MODULES; i++) {
      this.files.set(`c${i}.eff`, cycleModule(i, this.edges));
    }
    this.files.set("x.eff", `export type Tx = ${X_DEFINITIONS[0]}\n`);
    this.files.set("xi.eff", X_IMPORTER);
    this.clean = new Map(this.files);
  }

  private write(path: string, text: string): void {
    this.set.set(path, text);
    this.files.set(path, text);
  }

  private drop(path: string): void {
    this.remove.push(path);
    this.files.delete(path);
  }

  private cleanText(path: string): string {
    const text = this.clean.get(path);
    if (text === undefined) throw new Error(`no clean text for ${path}`);
    return text;
  }

  /** A change of the text of a feature module that later edits keep. */
  private commit(path: string, change: (text: string) => string): void {
    const before = this.cleanText(path);
    const after = change(before);
    if (after === before) {
      throw new Error(`the edit of ${path} changed nothing`);
    }
    this.clean.set(path, after);
    this.write(path, after);
  }

  /** A change of spans only. The next edit of the file starts from the clean text. */
  private cosmetic(
    path: string,
    change: (text: string) => string,
  ): string {
    const before = this.files.get(path);
    for (let attempt = 0; attempt < 20; attempt++) {
      const after = change(this.cleanText(path));
      if (after !== before) {
        this.write(path, after);
        return path;
      }
    }
    throw new Error(`the cosmetic edit of ${path} changed nothing`);
  }

  private modulePaths(): readonly string[] {
    return [this.project.edit.path, "m00.eff", this.project.edit.importer];
  }

  next(kind: RevisionKind, number: number): RevisionStep {
    this.set = new Map();
    this.remove = [];
    const detail = this.apply(kind, number);
    return {
      kind,
      label: `step ${number} (${kind}: ${detail})`,
      set: this.set,
      remove: this.remove,
      files: new Map(this.files),
    };
  }

  private apply(kind: RevisionKind, number: number): string {
    const { random } = this;
    const main = this.project.edit.path;
    switch (kind) {
      case "body":
        this.commit(main, (text) => applyBodyEdit(text, number + 1));
        return "bump literal";
      case "interface":
        this.commit(main, applyInterfaceEdit);
        return "extra type";
      case "alias":
        this.commit(main, applyAliasEdit);
        return "Amount alias";
      case "mode":
        this.commit(main, applyModeFlipEdit);
        return "flip body";
      case "trivia":
        return this.cosmetic(
          choose(random, this.modulePaths()),
          (text) => insertTrivia(tokenize(text), random).text,
        );
      case "move":
        return this.cosmetic(
          choose(random, this.modulePaths()),
          (text) => permuteDeclarations(tokenize(text), random).text,
        );
      case "union": {
        const text = unionModule(random);
        this.write("un.eff", text);
        return text.includes("bad") ? "with a type error" : "clean";
      }
      case "edge":
        return this.toggleEdge();
      case "proofs":
        return this.proofs();
      case "hosts":
        return this.reorderHosts();
      case "module":
        return this.changeModules();
      case "config":
        return this.toggleConfig();
    }
  }

  /**
   * The first two edge steps follow `EDGE_SCRIPT`: a back edge makes a cycle,
   * and the removal of an edge breaks it, so that a module that did not change
   * leaves the cycle. Later steps toggle any edge between two modules.
   */
  private toggleEdge(): string {
    const { random } = this;
    const scripted = EDGE_SCRIPT[this.edgeSteps++];
    const edge = scripted ?? choose(
      random,
      Array.from(
        { length: CYCLE_MODULES * CYCLE_MODULES },
        (_, i) => `${Math.floor(i / CYCLE_MODULES)}>${i % CYCLE_MODULES}`,
      ).filter((pair) => pair[0] !== pair[2]),
    );
    const from = Number(edge[0]);
    const added = !this.edges.delete(edge);
    if (added) this.edges.add(edge);
    this.write(`c${from}.eff`, cycleModule(from, this.edges));
    return `${added ? "add" : "remove"} ${edge}`;
  }

  /**
   * The steps follow `PROOF_SCRIPT`: two modules that exceed the limit together,
   * and an edit of `pa.eff` above the limit that leaves `pb.eff` unchanged.
   */
  private proofs(): string {
    const scripted = PROOF_SCRIPT[this.proofsDone++];
    if (scripted === undefined) throw new Error("the proof script has ended");
    const [name, count] = scripted;
    this.write(`${name}.eff`, proofModule(count));
    return `${name} with ${count} proofs`;
  }

  private reorderHosts(): string {
    const before = this.hostOrder.join();
    let order = shuffled(this.random, HOST_KEYS);
    while (order.join() === before) order = shuffled(this.random, HOST_KEYS);
    this.hostOrder = order;
    this.broken = false;
    this.write(CONFIG_PATH, configText(order));
    return order.join(" ");
  }

  private toggleConfig(): string {
    this.broken = !this.broken;
    this.write(
      CONFIG_PATH,
      this.broken
        ? choose(this.random, BROKEN_CONFIGS)
        : configText(this.hostOrder),
    );
    return this.broken ? "break" : "fix";
  }

  /** Removes or adds `x.eff` and its importer. Each new `x.eff` has a new definition. */
  private changeModules(): string {
    const { random } = this;
    const { x, importer } = this.present;
    const options: string[] = [];
    if (x) options.push("remove x");
    if (importer) options.push("remove importer");
    if (x && importer) options.push("remove both");
    if (!x) options.push("add x");
    if (!importer) options.push("add importer");
    if (!x && !importer) options.push("add both");
    const option = choose(random, options);
    if (option === "remove x" || option === "remove both") this.drop("x.eff");
    if (option === "remove importer" || option === "remove both") {
      this.drop("xi.eff");
    }
    if (option === "add x" || option === "add both") {
      const definition = choose(random, X_DEFINITIONS);
      this.write("x.eff", `export type Tx = ${definition}\n`);
    }
    if (option === "add importer" || option === "add both") {
      this.write("xi.eff", X_IMPORTER);
    }
    this.present = {
      x: this.files.has("x.eff"),
      importer: this.files.has("xi.eff"),
    };
    return option;
  }
}

/** The kinds of the steps, in a seeded order. */
function scheduledKinds(
  random: Random,
  schedule: RevisionSchedule,
): RevisionKind[] {
  const kinds: RevisionKind[] = [];
  for (const [kind, count] of Object.entries(schedule)) {
    for (let i = 0; i < count; i++) kinds.push(kind as RevisionKind);
  }
  return shuffled(random, kinds);
}

/** A revision sequence for a seed and a profile. The same input gives the same sequence. */
export function generateRevisions(
  seed: number,
  profile: RevisionProfile,
): RevisionSequence {
  const project = generateProject({
    declarations: REVISION_DECLARATIONS,
    seed,
  });
  const random = makeRandom(seed);
  const editor = new Editor(project, random);
  const start = new Map(editor.files);
  const steps = scheduledKinds(random, REVISION_PROFILES[profile]).map((
    kind,
    index,
  ) => editor.next(kind, index + 1));
  return { seed, project, start, steps };
}
