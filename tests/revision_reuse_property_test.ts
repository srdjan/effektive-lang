// Property tests of revision reuse and query counts. A generated revision
// sequence goes through one long-lived `Program`.
//
// L1: after each change set, a second update with the same change set rechecks
// no module and leaves the query counts as they were. The lowered result of
// each module is then the same object, and querying it counts no lowering. A
// repeat of a change set that gives a config error gives an error again and
// leaves the counts as they were. A change set of one file that changes only a
// body, a comment, or the order of declarations puts exactly the module of that
// file in `rechecked`, when the update before it was accepted.
// L2: for each accepted revision and the accepted revision before it, a module
// with no rechecked module among its transitive imports keeps its checked
// module object and its diagnostics, and a module outside `rechecked` keeps its
// interface hash. A module outside `rechecked` with a rechecked import is only
// counted (`refreshed`), because its checked module can be a new object.
// `interfaceChanged` of `revisionDelta` equals the modules that the earlier
// revision lacks or whose `interfaceHash` differs, for each pair of accepted
// revisions of a sequence. For consecutive revisions it holds only rechecked
// modules or new modules. A revision against itself gives an empty list, and
// no previous revision gives every module.
// L3: `configKey` differs for two configurations that differ in one field, for
// 18 kinds of change on a host entry, an import rule, or an architecture rule,
// and it is equal for a deep copy. `diffFiles` gives `set` and `remove` equal
// to a model of its definition, in map order, and applying them to `known`
// gives `wanted`, for random pairs of file maps and for each pair of the file
// sets of a generated sequence.
//
// The sequences come from tests/support/revisions.ts. The literal counts show
// that each law reached its outcomes. Each count that is not zero is listed.

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  compareText,
  diffFiles,
  errorMessage,
  Program,
  type ProjectConfig,
  type Revision,
  revisionDelta,
} from "../src/core/frontend.ts";
import { configKey } from "../src/core/project_config.ts";
import { makeRandom } from "../scripts/lib.ts";
import { pick, type Random } from "./support/eff_program.ts";
import {
  generateRevisions,
  type RevisionProfile,
  type RevisionSequence,
} from "./support/revisions.ts";

type Tally = Readonly<Record<string, number>>;

interface SequenceCase {
  readonly profile: RevisionProfile;
  readonly seed: number;
  readonly expected: Tally;
}

function counted(tally: Record<string, number>): Tally {
  return Object.fromEntries(Object.entries(tally).filter(([, n]) => n !== 0));
}

/** The module names of a revision. */
function namesOf(revision: Revision): readonly string[] {
  return revision.moduleNames();
}

/** All modules that a module imports, directly or through other modules. */
function reached(revision: Revision, name: string): ReadonlySet<string> {
  const seen = new Set<string>();
  const queue = [...revision.imports(name)];
  while (queue.length > 0) {
    const next = queue.pop();
    if (next === undefined || seen.has(next)) continue;
    seen.add(next);
    queue.push(...revision.imports(next));
  }
  return seen;
}

/** The diagnostics whose span lies in one file. */
function diagnosticsOf(revision: Revision, path: string): readonly unknown[] {
  return revision.diagnostics.filter(({ span }) => span.source === path);
}

// ------------------------------------------------------------------ L1

const SINGLE_FILE_KINDS: readonly string[] = ["body", "trivia", "move"];

function queryAllLowered(revision: Revision): ReadonlyMap<string, unknown> {
  return new Map(
    namesOf(revision).map((name) => [name, revision.lowered(name)]),
  );
}

function runRepeats(sequence: RevisionSequence): Tally {
  const program = Program("");
  const tally = {
    updates: 0,
    configErrors: 0,
    repeats: 0,
    sameObjects: 0,
    singleFile: 0,
  };
  let previous: Revision | undefined;
  const steps = [
    { label: "step 0 (start)", kind: "start", set: sequence.start, remove: [] },
    ...sequence.steps,
  ];
  for (const step of steps) {
    const at = `seed ${sequence.seed}, ${step.label}`;
    try {
      const first = program.update(step);
      tally.updates++;
      if (!first.ok) {
        tally.configErrors++;
        const before = program.counts();
        const again = program.update(step);
        assertEquals(again.ok, false, "repeat of a config error");
        assertEquals(program.counts(), before, "counts after a repeat");
        tally.repeats++;
        previous = undefined;
        continue;
      }
      const revision = first.value;
      if (
        previous !== undefined && SINGLE_FILE_KINDS.includes(step.kind) &&
        step.set.size === 1
      ) {
        const [path] = [...step.set.keys()];
        const name = revision.moduleInfoAt(path)?.name;
        assert(name !== undefined, `no module for ${path}`);
        assertEquals(revision.rechecked, [name], "rechecked after a body edit");
        tally.singleFile++;
      }
      const lowered = queryAllLowered(revision);
      const before = program.counts();
      const again = program.update(step);
      assert(again.ok, "a repeat of an accepted change set is accepted");
      assertEquals(again.value.rechecked, [], "rechecked after a repeat");
      assertEquals(program.counts(), before, "counts after a repeat");
      for (const name of namesOf(again.value)) {
        assert(
          again.value.lowered(name) === lowered.get(name),
          `${name}: the lowered result is a new object after a repeat`,
        );
        tally.sameObjects++;
      }
      assertEquals(program.counts(), before, "counts after querying a repeat");
      tally.repeats++;
      previous = revision;
    } catch (error) {
      throw new Error(`${at}: ${errorMessage(error)}`);
    }
  }
  return counted(tally);
}

const L1_CASES: readonly SequenceCase[] = [
  {
    profile: "graph",
    seed: 1,
    expected: { updates: 9, repeats: 9, sameObjects: 106, singleFile: 2 },
  },
  {
    profile: "graph",
    seed: 3,
    expected: { updates: 9, repeats: 9, sameObjects: 103, singleFile: 2 },
  },
  {
    profile: "unions",
    seed: 1,
    expected: { updates: 8, repeats: 8, sameObjects: 103, singleFile: 1 },
  },
  {
    profile: "config",
    seed: 2,
    expected: {
      updates: 8,
      configErrors: 2,
      repeats: 8,
      sameObjects: 72,
      singleFile: 1,
    },
  },
  {
    profile: "config",
    seed: 9,
    expected: {
      updates: 8,
      configErrors: 1,
      repeats: 8,
      sameObjects: 84,
      singleFile: 1,
    },
  },
];

for (const { profile, seed, expected } of L1_CASES) {
  Deno.test(`BP2-36.L1: a repeated change set reuses everything: ${profile}, seed ${seed}`, () => {
    assertEquals(runRepeats(generateRevisions(seed, profile)), expected);
  });
}

// ------------------------------------------------------------------ L2

function runReuse(sequence: RevisionSequence): Tally {
  const program = Program("");
  const tally = {
    revisions: 0,
    configErrors: 0,
    notRechecked: 0,
    sameObjects: 0,
    refreshed: 0,
    hashPairs: 0,
    interfaceChangedPairs: 0,
    interfaceChangedModules: 0,
    absentFromPrevious: 0,
  };
  const retained: Revision[] = [];
  const steps = [
    { label: "step 0 (start)", set: sequence.start, remove: [] },
    ...sequence.steps,
  ];
  for (const step of steps) {
    const at = `seed ${sequence.seed}, ${step.label}`;
    try {
      const update = program.update(step);
      if (!update.ok) {
        tally.configErrors++;
        continue;
      }
      const next = update.value;
      tally.revisions++;
      const previous = retained.at(-1);
      if (previous !== undefined) {
        const rechecked = new Set(next.rechecked);
        for (const name of namesOf(next)) {
          if (rechecked.has(name)) continue;
          tally.notRechecked++;
          assertEquals(
            next.interfaceHash(name),
            previous.interfaceHash(name),
            `${name}: interface hash of a module that was not rechecked`,
          );
          const imported = [...reached(next, name)];
          if (imported.some((other) => rechecked.has(other))) {
            tally.refreshed++;
            continue;
          }
          const path = next.moduleInfo(name)?.path;
          assert(path !== undefined, `no path for ${name}`);
          assert(
            next.checkedModule(name) === previous.checkedModule(name),
            `${name}: a new checked module object`,
          );
          assertEquals(
            diagnosticsOf(next, path),
            diagnosticsOf(previous, path),
            `${name}: diagnostics`,
          );
          tally.sameObjects++;
        }
        const delta = revisionDelta(previous, next);
        for (const name of delta.interfaceChanged) {
          assert(
            rechecked.has(name) || !namesOf(previous).includes(name),
            `${name}: interface changed without a recheck`,
          );
          tally.interfaceChangedModules++;
        }
      }
      for (const earlier of retained) {
        const expected = namesOf(next).filter((name) =>
          !namesOf(earlier).includes(name) ||
          earlier.interfaceHash(name) !== next.interfaceHash(name)
        );
        assertEquals(
          revisionDelta(earlier, next).interfaceChanged,
          expected,
          `interfaceChanged against revision ${earlier.number}`,
        );
        tally.hashPairs++;
        if (expected.length > 0) tally.interfaceChangedPairs++;
        tally.absentFromPrevious += namesOf(next).filter((name) =>
          !namesOf(earlier).includes(name)
        ).length;
      }
      assertEquals(
        revisionDelta(next, next).interfaceChanged,
        [],
        "interfaceChanged of a revision against itself",
      );
      assertEquals(
        revisionDelta(undefined, next).interfaceChanged,
        namesOf(next),
        "interfaceChanged without a previous revision",
      );
      retained.push(next);
    } catch (error) {
      throw new Error(`${at}: ${errorMessage(error)}`);
    }
  }
  return counted(tally);
}

const L2_CASES: readonly SequenceCase[] = [
  {
    profile: "graph",
    seed: 1,
    expected: {
      revisions: 9,
      notRechecked: 81,
      sameObjects: 76,
      refreshed: 5,
      hashPairs: 36,
      interfaceChangedPairs: 12,
      interfaceChangedModules: 1,
      absentFromPrevious: 12,
    },
  },
  {
    profile: "graph",
    seed: 3,
    expected: {
      revisions: 9,
      notRechecked: 78,
      sameObjects: 71,
      refreshed: 7,
      hashPairs: 36,
      interfaceChangedPairs: 20,
      interfaceChangedModules: 3,
      absentFromPrevious: 15,
    },
  },
  {
    profile: "unions",
    seed: 1,
    expected: {
      revisions: 8,
      notRechecked: 84,
      sameObjects: 83,
      refreshed: 1,
      hashPairs: 28,
      interfaceChangedPairs: 27,
      interfaceChangedModules: 6,
      absentFromPrevious: 7,
    },
  },
  {
    profile: "config",
    seed: 2,
    expected: {
      revisions: 6,
      configErrors: 2,
      notRechecked: 21,
      sameObjects: 20,
      refreshed: 1,
      hashPairs: 15,
      interfaceChangedPairs: 8,
      interfaceChangedModules: 1,
    },
  },
  {
    profile: "config",
    seed: 9,
    expected: {
      revisions: 7,
      configErrors: 1,
      notRechecked: 33,
      sameObjects: 32,
      refreshed: 1,
      hashPairs: 21,
      interfaceChangedPairs: 10,
      interfaceChangedModules: 1,
    },
  },
];

for (const { profile, seed, expected } of L2_CASES) {
  Deno.test(`BP2-36.L2: an unaffected module keeps its objects and the delta follows the hashes: ${profile}, seed ${seed}`, () => {
    assertEquals(runReuse(generateRevisions(seed, profile)), expected);
  });
}

// ------------------------------------------------------------------ L3

const HOST_KEYS = ["providers", "a", "b", "c", "d"] as const;
const PATHS = ["./a.effi", "./b.effi", "./c.effi", "./d.effi"] as const;
const MODULES = ["./a.ts", "./b.ts", "./c.ts", "./d.ts"] as const;
const GLOBS = ["*", "app/*", "lib/**", "a", "b/c"] as const;
const SERVICES = ["*", "app#Store", "lib#*", "a#B"] as const;

type HostEntry = { interfacePath: string; modulePath: string };
type Rule = {
  from: string;
  pure?: true;
  allowServices?: string[];
  forbidServices?: string[];
  forbidScope?: true;
  writtenContracts?: true;
};
type Draft = {
  host: Map<string, HostEntry>;
  imports?: { from: string; allow: string[] }[];
  architecture?: Rule[];
};

function other<T>(random: Random, pool: readonly T[], not: T): T {
  const rest = pool.filter((item) => item !== not);
  return rest[pick(random, rest.length)];
}

function take<T>(
  random: Random,
  pool: readonly T[],
  least: number,
  most: number,
): T[] {
  const rest = [...pool];
  const out: T[] = [];
  const count = least + pick(random, most - least + 1);
  for (let i = 0; i < count; i++) {
    out.push(...rest.splice(pick(random, rest.length), 1));
  }
  return out;
}

function draftRule(random: Random): Rule {
  const rule: Rule = { from: GLOBS[pick(random, GLOBS.length)] };
  if (random() < 0.5) rule.pure = true;
  if (random() < 0.5) rule.allowServices = take(random, SERVICES, 0, 2);
  if (random() < 0.5) rule.forbidServices = take(random, SERVICES, 0, 2);
  if (random() < 0.5) rule.forbidScope = true;
  if (random() < 0.5) rule.writtenContracts = true;
  return rule;
}

function draft(random: Random): Draft {
  const host = new Map<string, HostEntry>();
  const keys = take(random, HOST_KEYS, 2, 3);
  for (const key of keys) {
    host.set(key, {
      interfacePath: PATHS[pick(random, PATHS.length)],
      modulePath: MODULES[pick(random, MODULES.length)],
    });
  }
  const result: Draft = { host };
  if (random() < 0.8) {
    result.imports = Array.from({ length: 1 + pick(random, 2) }, () => ({
      from: GLOBS[pick(random, GLOBS.length)],
      allow: take(random, GLOBS, 0, 2),
    }));
  }
  if (random() < 0.8) {
    result.architecture = Array.from(
      { length: 1 + pick(random, 2) },
      () => draftRule(random),
    );
  }
  return result;
}

function copyDraft(source: Draft): Draft {
  return structuredClone(source);
}

function toConfig(source: Draft): ProjectConfig {
  return source;
}

/**
 * The kinds of change. Each returns a copy that differs in one field, or
 * `undefined` when the draft has no such field.
 */
const CHANGES: Readonly<
  Record<string, (source: Draft, random: Random) => Draft | undefined>
> = {
  hostKey(source) {
    const next = copyDraft(source);
    const [key, entry] = [...next.host][0];
    const fresh = HOST_KEYS.find((candidate) => !next.host.has(candidate));
    if (fresh === undefined) return undefined;
    next.host = new Map(
      [...next.host].map(([k, v]) => k === key ? [fresh, entry] : [k, v]),
    );
    return next;
  },
  hostInterface(source, random) {
    const next = copyDraft(source);
    const entry = [...next.host.values()][pick(random, next.host.size)];
    entry.interfacePath = other(random, PATHS, entry.interfacePath);
    return next;
  },
  hostModule(source, random) {
    const next = copyDraft(source);
    const entry = [...next.host.values()][pick(random, next.host.size)];
    entry.modulePath = other(random, MODULES, entry.modulePath);
    return next;
  },
  hostAdd(source) {
    const next = copyDraft(source);
    const fresh = HOST_KEYS.find((candidate) => !next.host.has(candidate));
    if (fresh === undefined) return undefined;
    next.host.set(fresh, { interfacePath: PATHS[0], modulePath: MODULES[0] });
    return next;
  },
  hostRemove(source, random) {
    const next = copyDraft(source);
    next.host.delete([...next.host.keys()][pick(random, next.host.size)]);
    return next;
  },
  importsPresence(source) {
    const next = copyDraft(source);
    if (next.imports === undefined) next.imports = [];
    else delete next.imports;
    return next;
  },
  importsFrom(source, random) {
    const next = copyDraft(source);
    const rule = next.imports?.[0];
    if (rule === undefined) return undefined;
    rule.from = other(random, GLOBS, rule.from);
    return next;
  },
  importsAllow(source, random) {
    const next = copyDraft(source);
    const rule = next.imports?.[0];
    if (rule === undefined) return undefined;
    rule.allow.push(GLOBS[pick(random, GLOBS.length)]);
    return next;
  },
  importsRule(source, random) {
    const next = copyDraft(source);
    if (next.imports === undefined) return undefined;
    next.imports.push({ from: GLOBS[pick(random, GLOBS.length)], allow: [] });
    return next;
  },
  architecturePresence(source) {
    const next = copyDraft(source);
    if (next.architecture === undefined) next.architecture = [];
    else delete next.architecture;
    return next;
  },
  architectureFrom(source, random) {
    const next = copyDraft(source);
    const rule = next.architecture?.[0];
    if (rule === undefined) return undefined;
    rule.from = other(random, GLOBS, rule.from);
    return next;
  },
  architecturePure(source) {
    const next = copyDraft(source);
    const rule = next.architecture?.[0];
    if (rule === undefined) return undefined;
    if (rule.pure === undefined) rule.pure = true;
    else delete rule.pure;
    return next;
  },
  architectureAllow(source, random) {
    const next = copyDraft(source);
    const rule = next.architecture?.[0];
    if (rule === undefined) return undefined;
    rule.allowServices = [
      ...(rule.allowServices ?? []),
      SERVICES[pick(random, SERVICES.length)],
    ];
    return next;
  },
  architectureForbid(source, random) {
    const next = copyDraft(source);
    const rule = next.architecture?.[0];
    if (rule === undefined) return undefined;
    rule.forbidServices = [
      ...(rule.forbidServices ?? []),
      SERVICES[pick(random, SERVICES.length)],
    ];
    return next;
  },
  architectureScope(source) {
    const next = copyDraft(source);
    const rule = next.architecture?.[0];
    if (rule === undefined) return undefined;
    if (rule.forbidScope === undefined) rule.forbidScope = true;
    else delete rule.forbidScope;
    return next;
  },
  architectureWritten(source) {
    const next = copyDraft(source);
    const rule = next.architecture?.[0];
    if (rule === undefined) return undefined;
    if (rule.writtenContracts === undefined) rule.writtenContracts = true;
    else delete rule.writtenContracts;
    return next;
  },
  architectureRule(source, random) {
    const next = copyDraft(source);
    if (next.architecture === undefined) return undefined;
    next.architecture.push(draftRule(random));
    return next;
  },
  architectureDrop(source) {
    const next = copyDraft(source);
    if (next.architecture === undefined || next.architecture.length === 0) {
      return undefined;
    }
    next.architecture.pop();
    return next;
  },
  importsDrop(source) {
    const next = copyDraft(source);
    if (next.imports === undefined || next.imports.length === 0) {
      return undefined;
    }
    next.imports.pop();
    return next;
  },
};

const CONFIG_PAIRS = 40;
const CONFIG_SEEDS = [3, 11] as const;
const CHANGE_NAMES = Object.keys(CHANGES).sort(compareText);

function runConfigKeys(seed: number): Tally {
  const random = makeRandom(seed);
  const tally: Record<string, number> = { copies: 0 };
  for (const name of CHANGE_NAMES) tally[name] = 0;
  for (let pair = 0; pair < CONFIG_PAIRS; pair++) {
    for (const name of CHANGE_NAMES) {
      let base = draft(random);
      let changed = CHANGES[name](base, random);
      for (let attempt = 0; changed === undefined && attempt < 50; attempt++) {
        base = draft(random);
        changed = CHANGES[name](base, random);
      }
      assert(changed !== undefined, `seed ${seed}: no base for ${name}`);
      const message = `seed ${seed}, pair ${pair}, ${name}`;
      assertNotEquals(
        configKey(toConfig(base)),
        configKey(toConfig(changed)),
        message,
      );
      tally[name]++;
      assertEquals(
        configKey(toConfig(copyDraft(base))),
        configKey(toConfig(base)),
        `${message}: copy`,
      );
      tally.copies++;
    }
  }
  return counted(tally);
}

const CONFIG_EXPECTED: Tally = {
  copies: 760,
  architectureAllow: 40,
  architectureDrop: 40,
  architectureForbid: 40,
  architectureFrom: 40,
  architecturePresence: 40,
  architecturePure: 40,
  architectureRule: 40,
  architectureScope: 40,
  architectureWritten: 40,
  hostAdd: 40,
  hostInterface: 40,
  hostKey: 40,
  hostModule: 40,
  hostRemove: 40,
  importsAllow: 40,
  importsDrop: 40,
  importsFrom: 40,
  importsPresence: 40,
  importsRule: 40,
};

for (const seed of CONFIG_SEEDS) {
  Deno.test(`BP2-36.L3: configurations that differ in one field have different keys: seed ${seed}`, () => {
    assertEquals(runConfigKeys(seed), CONFIG_EXPECTED);
  });
}

const FILE_PATHS = [
  "a.eff",
  "b.eff",
  "c.eff",
  "d.effi",
  "effektive.json",
  "e/f.eff",
] as const;
const FILE_TEXTS = ["", "x", "y", "export const a = 1\n"] as const;

type Files = ReadonlyMap<string, string>;

function randomFiles(random: Random): Files {
  const files = new Map<string, string>();
  for (const path of FILE_PATHS) {
    if (random() < 0.6) {
      files.set(path, FILE_TEXTS[pick(random, FILE_TEXTS.length)]);
    }
  }
  return files;
}

function derivedFiles(random: Random, known: Files): Files {
  const wanted = new Map<string, string>();
  for (const path of FILE_PATHS) {
    const text = known.get(path);
    const roll = random();
    if (text === undefined) {
      if (roll < 0.3) {
        wanted.set(path, FILE_TEXTS[pick(random, FILE_TEXTS.length)]);
      }
    } else if (roll < 0.5) wanted.set(path, text);
    else if (roll < 0.75) wanted.set(path, other(random, FILE_TEXTS, text));
  }
  return wanted;
}

function sortedEntries(files: Files): readonly (readonly [string, string])[] {
  return [...files].sort((a, b) => compareText(a[0], b[0]));
}

interface DiffTally {
  readonly equal: number;
  readonly setOnly: number;
  readonly removeOnly: number;
  readonly both: number;
}

function checkDiff(
  known: Files,
  wanted: Files,
  label: string,
): keyof DiffTally {
  const diff = diffFiles(known, wanted);
  const expectedSet = [...wanted].filter(([path, text]) =>
    known.get(path) !== text
  );
  const expectedRemove = [...known.keys()].filter((path) => !wanted.has(path));
  assertEquals([...diff.set], expectedSet, `${label}: set`);
  assertEquals(diff.remove, expectedRemove, `${label}: remove`);
  const applied = new Map(known);
  for (const path of diff.remove) applied.delete(path);
  for (const [path, text] of diff.set) applied.set(path, text);
  assertEquals(
    sortedEntries(applied),
    sortedEntries(wanted),
    `${label}: applied`,
  );
  assertEquals(
    diffFiles(wanted, wanted).set.size +
      diffFiles(wanted, wanted).remove.length,
    0,
    `${label}: a map against itself`,
  );
  if (diff.set.size === 0 && diff.remove.length === 0) return "equal";
  if (diff.remove.length === 0) return "setOnly";
  if (diff.set.size === 0) return "removeOnly";
  return "both";
}

const DIFF_PAIRS = 200;
const DIFF_CASES: readonly {
  readonly seed: number;
  readonly expected: Tally;
}[] = [
  { seed: 5, expected: { equal: 8, setOnly: 74, removeOnly: 24, both: 94 } },
  { seed: 21, expected: { equal: 7, setOnly: 83, removeOnly: 14, both: 96 } },
];

for (const { seed, expected } of DIFF_CASES) {
  Deno.test(`BP2-36.L3: diffFiles turns known into wanted: random maps, seed ${seed}`, () => {
    const random = makeRandom(seed);
    const tally: Record<string, number> = {
      equal: 0,
      setOnly: 0,
      removeOnly: 0,
      both: 0,
    };
    for (let pair = 0; pair < DIFF_PAIRS; pair++) {
      const known = randomFiles(random);
      const wanted = derivedFiles(random, known);
      tally[checkDiff(known, wanted, `seed ${seed}, pair ${pair}`)]++;
    }
    assertEquals(tally, expected);
  });
}

for (
  const { profile, seed, expected } of [
    {
      profile: "graph",
      seed: 1,
      expected: { equal: 11, setOnly: 56, removeOnly: 2, both: 12 },
    },
    {
      profile: "unions",
      seed: 1,
      expected: { equal: 8, setOnly: 49, removeOnly: 3, both: 4 },
    },
  ] as const
) {
  Deno.test(`BP2-36.L3: diffFiles turns known into wanted: file sets of ${profile}, seed ${seed}`, () => {
    const sequence = generateRevisions(seed, profile);
    const sets = [sequence.start, ...sequence.steps.map(({ files }) => files)];
    const tally: Record<string, number> = {
      equal: 0,
      setOnly: 0,
      removeOnly: 0,
      both: 0,
    };
    for (let i = 0; i < sets.length; i++) {
      for (let j = 0; j < sets.length; j++) {
        tally[checkDiff(sets[i], sets[j], `seed ${seed}, ${i} to ${j}`)]++;
      }
    }
    assertEquals(tally, expected);
  });
}
