// Laws BP2-22.L1 to L3: inlay hints and contract actions. L1 injects
// diagnostics into generated functions, and no hint or action appears for a
// function that holds one. L2 offers the quick fixes on generated functions
// with a missing clause and whitespace or comments before `=>`, and the fixed
// text checks with no diagnostic and a failure set equal to the inferred set.
// L3 asks again after the actions apply, and runs the CLI fix loop on a chain
// of closed callers in several modules. A law of tested seeds is not a proof.

import { assert, assertEquals } from "@std/assert";
import {
  applySourceEdits,
  clauseActionsAt,
  contractActionsAt,
  inlayHintsAt,
  Program,
  type Revision,
} from "../src/core/frontend.ts";
import { main } from "../src/cli/main.ts";
import { memoryIo } from "../src/host/memory_io.ts";
import { makeRandom } from "../scripts/lib.ts";
import { insertTrivia, pick, tokenize } from "./support/eff_program.ts";

type Random = () => number;

const PRELUDE =
  "type Int = int\nerror Stop = {}\nerror Other = {}\nerror Third = {}\n" +
  "service Clock { now(): Int }\n" +
  "service Log { write(n: Int): Int fails Third }\n";

/** The text that can stand between a header and `=>`. The first is empty. */
const GAPS: readonly string[] = [
  "",
  " ",
  "  ",
  "\t",
  "\n  ",
  " /* c */",
  "/* c */",
  " // c\n",
];

const tally = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const sorted = (counts: Map<string, number>): readonly [string, number][] =>
  [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

function project(text: string, where: string): Revision {
  const updated = Program("").update({
    set: new Map([["effektive.json", "{}"], ["m.eff", text]]),
  });
  if (!updated.ok) throw new Error(`${where}: no project`);
  return updated.value;
}

const codesOf = (revision: Revision): readonly string[] =>
  revision.diagnostics.map((d) => d.code).sort();

const short = (id: string): string => id.slice(id.indexOf("#") + 1);

/** The written sets and the mode of function `name` in module `m`. */
function contractOf(revision: Revision, name: string, where: string) {
  const module = revision.checkedModule("m");
  assert(module !== undefined, `${where}: module m`);
  for (const fn of module.functions.values()) {
    if (fn.signature.name !== name) continue;
    return {
      written: {
        failures: fn.signature.failures.map(short).sort(),
        uses: fn.signature.requirements.map(short).sort(),
      },
      inferred: {
        failures: fn.failures.map(short).sort(),
        uses: fn.requirements.map(short).sort(),
      },
      mode: fn.mode,
    };
  }
  throw new Error(`${where}: no function ${name}`);
}

// -- L2 and L3a: a function with a missing clause ---------------------------

type Template = {
  readonly label: string;
  /** The text after `export const f = ` and before the gap. */
  readonly head: string;
  /** The text after `=> `. */
  readonly tail: string;
  /** The diagnostic codes of the program as written. */
  readonly before: readonly string[];
  /** The title of the contract action, or none. */
  readonly contract: string | null;
  /** The title of the fails clause action, or none. */
  readonly fails: string | null;
  /** The failure and requirement sets that the body needs, in short names. */
  readonly failures: readonly string[];
  /** The failures that a written clause holds after the contract action. */
  readonly closed: readonly string[];
  readonly uses: readonly string[];
};

const TEMPLATES: readonly Template[] = [
  {
    label: "fails short",
    head: "(n: Int): Int fails Other",
    tail: "fail(Stop({}))",
    before: ["failure-contract/001"],
    contract: "Add missing fails entries",
    fails: null,
    failures: ["Other", "Stop"],
    closed: ["Other", "Stop"],
    uses: [],
  },
  {
    label: "fails never",
    head: "(n: Int): Int fails never",
    tail: "fail(Stop({}))",
    before: ["failure-contract/001"],
    contract: "Add missing fails entries",
    fails: null,
    failures: ["Stop"],
    closed: ["Stop"],
    uses: [],
  },
  {
    label: "with omitted",
    head: "(n: Int): Int",
    tail: "Clock.now()",
    before: ["requirement-contract/001"],
    contract: "Add missing with entries",
    fails: null,
    failures: [],
    closed: [],
    uses: ["Clock.now"],
  },
  {
    label: "with never",
    head: "(n: Int): Int with never",
    tail: "Clock.now()",
    before: ["requirement-contract/001"],
    contract: "Add missing with entries",
    fails: null,
    failures: [],
    closed: [],
    uses: ["Clock.now"],
  },
  {
    label: "fails and with",
    head: "(n: Int): Int fails Other",
    tail: "Log.write(n)",
    before: ["failure-contract/001", "requirement-contract/001"],
    contract: "Add missing fails and with entries",
    fails: null,
    failures: ["Other", "Third"],
    closed: ["Other", "Third"],
    uses: ["Log.write"],
  },
  {
    label: "with short",
    head: "(n: Int): Int with Clock.now",
    tail: "{ Clock.now()\n  Log.write(n) }",
    before: ["requirement-contract/001"],
    contract: "Add missing with entries",
    fails: null,
    failures: ["Third"],
    closed: [],
    uses: ["Clock.now", "Log.write"],
  },
  {
    label: "fails open with omitted",
    head: "(n: Int): Int",
    tail: "{ Clock.now()\n  fail(Stop({})) }",
    before: ["requirement-contract/001"],
    contract: "Add missing with entries",
    fails: null,
    failures: ["Stop"],
    closed: [],
    uses: ["Clock.now"],
  },
  {
    label: "write fails",
    head: "(n: Int): Int",
    tail: "fail(Stop({}))",
    before: [],
    contract: null,
    fails: "Write fails Stop",
    failures: ["Stop"],
    closed: [],
    uses: [],
  },
  {
    label: "write fails never",
    head: "(n: Int): Int",
    tail: "n",
    before: [],
    contract: null,
    fails: "Write fails never",
    failures: [],
    closed: [],
    uses: [],
  },
  {
    label: "write fails handled",
    head: "(n: Int): Int",
    tail: "try { fail(Stop({})) } catch { Stop(error) => 1 }",
    before: [],
    contract: null,
    fails: "Write fails never",
    failures: [],
    closed: [],
    uses: [],
  },
  {
    label: "write fails before with",
    head: "(n: Int): Int with Clock.now",
    tail: "{ Clock.now()\n  fail(Stop({})) }",
    before: [],
    contract: null,
    fails: "Write fails Stop",
    failures: ["Stop"],
    closed: [],
    uses: ["Clock.now"],
  },
  {
    label: "write fails two",
    head: "(n: Int): Int",
    tail:
      "if (n > 0) { fail(Stop({})) } else { if (n > 1) { fail(Other({})) } else { fail(Third({})) } }",
    before: [],
    contract: null,
    fails: "Write fails Other | Stop | Third",
    failures: ["Other", "Stop", "Third"],
    closed: [],
    uses: [],
  },
];

/** The function text with a gap before `=>`, and trivia at a token gap. */
function functionText(
  template: Template,
  name: string,
  gap: string,
  random: Random | undefined,
): string {
  const line = `export const ${name} = ${template.head}${gap}${
    template.tail === "n" ? "=>" : "~>"
  } ${template.tail}\n`;
  if (random === undefined) return line;
  return insertTrivia(tokenize(line), random).text;
}

function checkClean(
  revision: Revision,
  name: string,
  template: Template,
  written: readonly string[],
  where: string,
): void {
  assertEquals(codesOf(revision), [], `${where}: diagnostics after the action`);
  const contract = contractOf(revision, name, where);
  assertEquals(
    contract.written.failures,
    written,
    `${where}: written failure set`,
  );
  assertEquals(
    contract.inferred.failures,
    template.failures,
    `${where}: inferred failure set`,
  );
  assertEquals(contract.written.uses, template.uses, `${where}: written uses`);
}

/** One case of L2: the actions on one function. */
function runLawL2(
  seed: number,
  step: number,
  template: Template,
  gap: string,
  random: Random,
  counts: Map<string, number>,
): void {
  const where = `seed ${seed}, step ${step}, ${template.label}, gap ${
    JSON.stringify(gap)
  }`;
  const text = PRELUDE + functionText(template, "f", gap, random);
  const revision = project(text, where);
  assertEquals(codesOf(revision), template.before, `${where}: diagnostics`);
  const start = text.indexOf("export");
  const contract = contractActionsAt(
    revision,
    "m.eff",
    start,
    text.length,
    undefined,
  );
  assertEquals(
    contract.map((a) => a.title),
    template.contract === null ? [] : [template.contract],
    `${where}: contract action titles`,
  );
  for (const action of contract) {
    const fixedText = applySourceEdits(text, action.edits);
    // A written `never` is replaced, so the fixed text has no `never` left.
    assertEquals(fixedText.includes("never"), false, `${where}: ${fixedText}`);
    const edited = project(fixedText, where);
    checkClean(edited, "f", template, template.closed, `${where}: contract`);
    tally(counts, template.label);
    if (gap === "" || gap === "/* c */") tally(counts, "glued gap");
  }
  const fails = clauseActionsAt(revision, "m.eff", start);
  assertEquals(
    fails.map((a) => a.title),
    template.fails === null ? [] : [template.fails],
    `${where}: fails action titles`,
  );
  for (const action of fails) {
    const edited = project(applySourceEdits(text, action.edits), where);
    checkClean(edited, "f", template, template.failures, `${where}: fails`);
    const before = contractOf(revision, "f", where);
    const after = contractOf(edited, "f", where);
    assertEquals(
      after.inferred,
      before.inferred,
      `${where}: the inferred sets stay`,
    );
    assertEquals(after.mode, before.mode, `${where}: the mode stays`);
    tally(counts, template.label);
  }
}

const CONTRACT_TEMPLATES = TEMPLATES.slice(0, 7);
const FAILS_TEMPLATES = TEMPLATES.slice(7);

function lawL2(
  seeds: readonly number[],
  steps: number,
  templates: readonly Template[],
): readonly [string, number][] {
  const counts = new Map<string, number>();
  for (const seed of seeds) {
    const random = makeRandom(seed);
    for (let step = 0; step < steps; step++) {
      const template = templates[pick(random, templates.length)];
      const gap = GAPS[pick(random, GAPS.length)];
      runLawL2(seed, step, template, gap, random, counts);
    }
  }
  return sorted(counts);
}

Deno.test("BP2-22.L2: each contract quick fix gives clean text and the inferred failure set", () => {
  assertEquals(
    lawL2([1, 2, 3, 4], 20, CONTRACT_TEMPLATES),
    [
      ["fails and with", 17],
      ["fails never", 5],
      ["fails open with omitted", 17],
      ["fails short", 6],
      ["glued gap", 21],
      ["with never", 10],
      ["with omitted", 10],
      ["with short", 15],
    ],
  );
});

Deno.test("BP2-22.L2: each fails clause action gives clean text and the same contract", () => {
  assertEquals(
    lawL2([1, 2, 3, 4], 20, FAILS_TEMPLATES),
    [
      ["write fails", 6],
      ["write fails before with", 24],
      ["write fails handled", 19],
      ["write fails never", 10],
      ["write fails two", 21],
    ],
  );
});

// -- L1: a function with a diagnostic gets no hint and no action -------------

type Shape = {
  readonly label: string;
  /** The text after `NAME = ` and before ` => `. */
  readonly head: string;
  readonly exported: boolean;
  /** The last statement of the block body. */
  readonly last: string;
  /** The hint labels of the function when its body is clean. */
  readonly hints: readonly string[];
  /** The text that ends where each hint stands. */
  readonly at: string;
  readonly contract: string | null;
  readonly fails: string | null;
};

const SHAPES: readonly Shape[] = [
  {
    label: "inferred fails",
    at: "(n: Int): Int",
    head: "(n: Int): Int",
    exported: true,
    last: "fail(Stop({}))",
    hints: [" fails Stop"],
    contract: null,
    fails: "Write fails Stop",
  },
  {
    label: "short fails clause",
    at: "(n: Int): Int fails Other",
    head: "(n: Int): Int fails Other",
    exported: true,
    last: "fail(Stop({}))",
    hints: [],
    contract: "Add missing fails entries",
    fails: null,
  },
  {
    label: "missing with clause",
    at: "(n: Int): Int",
    head: "(n: Int): Int",
    exported: true,
    last: "Clock.now()",
    hints: [],
    contract: "Add missing with entries",
    fails: null,
  },
  {
    label: "inferred input",
    at: "(n",
    head: "(n): Int",
    exported: false,
    last: "n + 1",
    hints: [": Int"],
    contract: null,
    fails: "Write fails never",
  },
];

/** The first statement of a body: none, or one that gives a diagnostic. */
const INJECTIONS: readonly (readonly [string, string])[] = [
  ["clean", "const k = n"],
  ["unknown name", "ghost(n)"],
  ["unknown constructor", "Nope({})"],
  ["unknown type", "const k: Ghost = n"],
  ["type mismatch", 'n + "s"'],
  ["unknown field", "n.zzz"],
];

function lawL1(seeds: readonly number[], steps: number) {
  const counts = new Map<string, number>();
  for (const seed of seeds) {
    const random = makeRandom(seed);
    for (let step = 0; step < steps; step++) {
      const where = `seed ${seed}, step ${step}`;
      const picked = [0, 1, 2].map(() => ({
        shape: SHAPES[pick(random, SHAPES.length)],
        injection: INJECTIONS[pick(random, INJECTIONS.length)],
      }));
      const lines = picked.map(({ shape, injection }, i) => {
        const prefix = shape.exported ? "export const" : "const";
        return `${prefix} f${i} = ${shape.head} ${
          shape.label === "inferred input" ? "=>" : "~>"
        } { ${injection[1]}\n  ${shape.last} }\n`;
      });
      const text = PRELUDE + lines.join("");
      const revision = project(text, where);
      const module = revision.checkedModule("m");
      assert(module !== undefined, `${where}: module m`);
      const hints = inlayHintsAt(revision, "m.eff", {
        start: 0,
        end: text.length,
      });
      const actions = contractActionsAt(
        revision,
        "m.eff",
        0,
        text.length,
        true,
      );
      for (const fn of module.functions.values()) {
        const name = fn.signature.name;
        const { shape, injection } = picked[Number(name.slice(1))];
        const span = fn.signature.span;
        const what = `${where}, ${name} ${shape.label}, ${injection[0]}`;
        const own = hints.filter((h) =>
          h.position >= span.start && h.position <= span.end
        );
        const own_actions = actions.filter((a) =>
          a.function === `value:m#${name}`
        );
        const start = text.indexOf(`${name} =`);
        const fails = clauseActionsAt(revision, "m.eff", start);
        if (injection[0] !== "clean") {
          assert(
            revision.diagnostics.some((d) =>
              d.span.source === "m.eff" && d.span.start >= span.start &&
              d.span.end <= span.end && !d.code.endsWith("-contract/001")
            ),
            `${what}: the injection gives a diagnostic`,
          );
          assertEquals(own, [], `${what}: hints`);
          assertEquals(own_actions, [], `${what}: contract actions`);
          assertEquals(fails, [], `${what}: fails actions`);
          tally(counts, `blocked ${shape.label}`);
          tally(counts, `blocked by ${injection[0]}`);
          continue;
        }
        assertEquals(own.map((h) => h.label), shape.hints, `${what}: hints`);
        for (const hint of own) {
          // A hint stands at the end of the result type or of the parameters.
          assertEquals(
            text.slice(hint.position - shape.at.length, hint.position),
            shape.at,
            `${what}: hint position`,
          );
        }
        assertEquals(
          own_actions.map((a) => a.title),
          shape.contract === null ? [] : [shape.contract],
          `${what}: contract actions`,
        );
        assertEquals(
          fails.map((a) => a.title),
          shape.fails === null ? [] : [shape.fails],
          `${what}: fails actions`,
        );
        tally(counts, `clean ${shape.label}`);
      }
    }
  }
  return sorted(counts);
}

Deno.test("BP2-22.L1: a function with a diagnostic gets no hint and no action", () => {
  assertEquals(
    lawL1([1, 2, 3, 4, 5, 6], 10),
    [
      ["blocked by type mismatch", 27],
      ["blocked by unknown constructor", 30],
      ["blocked by unknown field", 38],
      ["blocked by unknown name", 29],
      ["blocked by unknown type", 22],
      ["blocked inferred fails", 28],
      ["blocked inferred input", 39],
      ["blocked missing with clause", 37],
      ["blocked short fails clause", 42],
      ["clean inferred fails", 6],
      ["clean inferred input", 7],
      ["clean missing with clause", 14],
      ["clean short fails clause", 7],
    ],
  );
});

// -- L3: the second query is empty, and the CLI fix loop ends ----------------

function lawL3Queries(seeds: readonly number[], steps: number) {
  const counts = new Map<string, number>();
  for (const seed of seeds) {
    const random = makeRandom(seed);
    for (let step = 0; step < steps; step++) {
      const where = `seed ${seed}, step ${step}`;
      const picked = [0, 1, 2].map(() => ({
        template: TEMPLATES[pick(random, TEMPLATES.length)],
        gap: GAPS[pick(random, GAPS.length)],
      }));
      const text = PRELUDE +
        picked.map(({ template, gap }, i) =>
          functionText(template, `f${i}`, gap, undefined)
        ).join("");
      const first = project(text, where);
      const edits = contractActionsAt(first, "m.eff", 0, text.length, true)
        .flatMap((a) => a.edits);
      const fixed = applySourceEdits(text, edits);
      const second = project(fixed, where);
      assertEquals(
        contractActionsAt(second, "m.eff", 0, text.length * 2, true),
        [],
        `${where}: a second contract query`,
      );
      tally(counts, edits.length === 0 ? "no contract edit" : "contract edit");
      // The fails clause action of each function, from the fixed text.
      let current = fixed;
      let revision = second;
      for (let i = 0; i < picked.length; i++) {
        const at = current.indexOf(`f${i} =`);
        const [action] = clauseActionsAt(revision, "m.eff", at);
        if (action === undefined) continue;
        current = applySourceEdits(current, action.edits);
        revision = project(current, where);
        assertEquals(
          clauseActionsAt(revision, "m.eff", current.indexOf(`f${i} =`)),
          [],
          `${where}: a second fails query for f${i}`,
        );
        tally(counts, "fails edit");
      }
      assertEquals(codesOf(revision), [], `${where}: diagnostics at the end`);
      assertEquals(
        contractActionsAt(revision, "m.eff", 0, current.length, true),
        [],
        `${where}: contract query at the end`,
      );
    }
  }
  return sorted(counts);
}

Deno.test("BP2-22.L3: after the actions apply, a second query offers no action", () => {
  assertEquals(
    lawL3Queries([1, 2, 3, 4], 8),
    [
      ["contract edit", 30],
      ["fails edit", 75],
      ["no contract edit", 2],
    ],
  );
});

const ROOT = "/proj";
const BASE = [
  "export type Id = int",
  "export error E0 = {}",
  "export error E1 = {}",
  "export error E2 = {}",
  "export error E3 = {}",
  "",
].join("\n");
const IMPORT_BASE = 'import { E0, E1, E2, E3, Id } from "./base.eff"\n';

/** A chain of modules, where each function calls the one before. */
const CHAINS = [
  { length: 2, modules: 3, fixed: "fixed 2 functions in 2 files" },
  { length: 3, modules: 4, fixed: "fixed 3 functions in 3 files" },
  { length: 4, modules: 5, fixed: "fixed 4 functions in 4 files" },
] as const;

const WRITTEN: readonly string[] = ["E0", "never", "E0 | E1"];

/** The nested `if` that fails with each error of the list. */
function failingBody(errors: readonly string[]): string {
  if (errors.length === 1) return `fail(${errors[0]}({}))`;
  return `if (n > ${errors.length}) { fail(${errors[0]}({})) } else { ${
    failingBody(errors.slice(1))
  } }`;
}

function chainFiles(
  random: Random,
  length: number,
): Record<string, string> {
  // E3 is always in the failures and in no written clause, so each function misses it.
  const bottom = [...["E1", "E2"].filter(() => random() < 0.5), "E3"];
  const files: Record<string, string> = {
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/base.eff`]: BASE,
  };
  for (let i = 0; i < length; i++) {
    const written = WRITTEN[pick(random, WRITTEN.length)];
    const gap = GAPS[pick(random, GAPS.length)];
    const body = i === 0 ? failingBody(bottom) : `f${i - 1}(n)`;
    const imports = i === 0
      ? IMPORT_BASE
      : IMPORT_BASE + `import { f${i - 1} } from "./c${i - 1}.eff"\n`;
    files[`${ROOT}/c${i}.eff`] = imports +
      `export const f${i} = (n: Id): Id fails ${written}${gap}~> ${body}\n`;
  }
  return files;
}

async function lawL3Fix(seeds: readonly number[]) {
  const counts = new Map<string, number>();
  for (const seed of seeds) {
    const random = makeRandom(seed);
    const chain = CHAINS[seed % CHAINS.length];
    const where = `seed ${seed}, chain ${chain.length}`;
    const io = memoryIo(chainFiles(random, chain.length));
    const original = new Map(io.files);
    const code = await main(["check", ROOT, "--fix"], io.io);
    const stderr = io.err.join("");
    assertEquals(code, 0, `${where}: first run: ${stderr}`);
    assertEquals(
      stderr,
      `${chain.modules} modules, 0 diagnostics, ${chain.fixed}\n`,
      `${where}: first run`,
    );
    assertEquals(io.out.join(""), "", `${where}: first run output`);
    const fixedFiles = new Map(io.files);
    assert(
      [...fixedFiles].some(([path, text]) => original.get(path) !== text),
      `${where}: the first run changes a file`,
    );
    io.out.length = 0;
    io.err.length = 0;
    const again = await main(["check", ROOT, "--fix"], io.io);
    assertEquals(again, 0, `${where}: second run`);
    assertEquals(
      io.err.join(""),
      `${chain.modules} modules, 0 diagnostics\n`,
      `${where}: second run`,
    );
    assertEquals(
      io.files,
      fixedFiles,
      `${where}: the second run changes a file`,
    );
    tally(counts, `chain ${chain.length}`);
  }
  return sorted(counts);
}

Deno.test("BP2-22.L3: the CLI fix loop ends and a second run changes no file", async () => {
  assertEquals(
    await lawL3Fix([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    [
      ["chain 2", 4],
      ["chain 3", 4],
      ["chain 4", 4],
    ],
  );
});
