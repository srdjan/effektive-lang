// Laws of refinement regions over generated programs: a proof in one region of
// `try`, `catch`, `finally`, or an arm does not reach another region, a
// refined expected type reads the binding of a handler or arm, a sequence of
// proving, keeping, and dropping steps agrees in the checker and the validator,
// and an explicit record field gives the same proof from a renamed local.
// The checker answers from the revision diagnostics. The validator answers
// from `validateRevision`. A law of tested seeds is not a proof.

import { assert, assertEquals } from "@std/assert";
import {
  type Expr,
  type LowerError,
  type ModuleIR,
  Program,
  type Result,
  type Revision,
} from "../src/core/frontend.ts";
import { makeRandom } from "../scripts/lib.ts";
import { validateRevision } from "./validate_helpers.ts";
import {
  DOMAIN,
  isAcceptedClause,
  OPERATORS,
  pick,
  printSourcePredicate,
  type Random,
  type SourcePredicate,
  sourcePredicate,
} from "./support/predicate_gen.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

type Compiled = {
  readonly revision: Revision;
  readonly codes: readonly string[];
  readonly messages: string;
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
    messages: revision.diagnostics.map((item) => `${item.code} ${item.message}`)
      .join(" | "),
    lowered,
  };
}

/** The validator codes of the module `m`. */
function validatorCodes(
  revision: Revision,
  lowered: ReadonlyMap<string, Result<ModuleIR, LowerError>>,
): readonly string[] {
  const found = validateRevision(revision, lowered).get("m");
  return found === undefined ? ["missing"] : found.map((item) => item.code);
}

/** The text of each validator finding about a proof certificate, without its path. */
function proofFindings(
  revision: Revision,
  lowered: ReadonlyMap<string, Result<ModuleIR, LowerError>>,
): readonly string[] {
  const found = validateRevision(revision, lowered).get("m") ?? [];
  return found.map((item) => item.message).filter((text) =>
    text.includes("proof")
  ).map((text) => text.replace(/^\S+: /, ""));
}

function loweredOk(compiled: Compiled): boolean {
  return compiled.lowered.get("m")?.ok === true;
}

/**
 * True when some assignment of the small domain makes the clause true in
 * JavaScript and some assignment makes it false. A clause that holds at every
 * point needs no fact, so a forged proof of it is valid.
 */
function contingent(clause: string): boolean {
  const holds = new Function("n", `return ${clause}`) as (
    n: unknown,
  ) => boolean;
  return DOMAIN.some((assignment) => holds(assignment)) &&
    DOMAIN.some((assignment) => !holds(assignment));
}

/** A clause over `n.x`, `n.y`, and `n.z` that the refinement checker accepts. */
function acceptedClause(random: Random, index: number): string {
  if (index % 4 === 1) return "n.x >= n.x";
  for (;;) {
    const clause: SourcePredicate = sourcePredicate(random, 2);
    const text = printSourcePredicate(clause);
    if (
      isAcceptedClause(clause) && !/true|false/.test(text) &&
      contingent(text)
    ) return text;
  }
}

const tally = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const sorted = (counts: Map<string, number>): readonly [string, number][] =>
  [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

// ------------------------------------------- L1: proofs stay in their region

type Region = "prove" | "use" | "fill" | "q";

function regionText(kind: Region, clause: string): string {
  switch (kind) {
    case "prove":
      return `if (${clause}) {} else { fail(G({})) }\n    Gate(n)`;
    case "use":
      return "Gate(n)";
    case "fill":
      return "fail(G({}))";
    case "q":
      return "fail(Mark({}))";
  }
}

function gateHead(clause: string): string {
  return `type Int = int
type Row = { x: Int, y: Int, z: Int }
type Gate = { x: Int, y: Int, z: Int } where (n) => ${clause}
error E = {}
error F = {}
error G = {}
error Mark = {}
const work = (n: Row): Row fails E | F ~> if (n.x === 0) { fail(E({})) } else { fail(F({})) }
`;
}

const CATCH_REGIONS = ["T", "H1", "H2", "D", "A"] as const;
const FINALLY_REGIONS = ["T", "Fin", "A"] as const;

type Shape = {
  readonly name: "catch" | "finally";
  readonly regions: readonly string[];
};

/** Prints a function of one `try` whose regions have the given kinds. */
function tryProgram(
  shape: Shape,
  kinds: Readonly<Record<string, Region>>,
  clause: string,
): string {
  const text = (region: string) => regionText(kinds[region], clause);
  const body = shape.name === "catch"
    ? `  const r = try {
    work(n)
    ${text("T")}
  } catch {
    E(_e) => { ${text("H1")} },
    F(_f) => { ${text("H2")} },
    Defect(_d) => { ${text("D")} }
  }
  ${text("A")}`
    : `  const r = try {
    ${text("T")}
  } finally {
    const _x = ${text("Fin")}
  }
  ${text("A")}`;
  return `${gateHead(clause)}export const f = (n: Row): Gate fails G | Mark ~> {
${body}
}
`;
}

function nominalNodes(
  value: unknown,
  into: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    for (const item of value) nominalNodes(item, into);
  } else if (typeof value === "object" && value !== null) {
    const node = value as Record<string, unknown>;
    if (node.kind === "nominal") into.push(node);
    for (const item of Object.values(node)) nominalNodes(item, into);
  }
  return into;
}

function failNodes(
  value: unknown,
  into: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    for (const item of value) failNodes(item, into);
  } else if (typeof value === "object" && value !== null) {
    const node = value as Record<string, unknown>;
    if (node.kind === "fail") into.push(node);
    for (const item of Object.values(node)) failNodes(item, into);
  }
  return into;
}

function referenceTarget(node: Record<string, unknown>): string {
  const value = node.value as Record<string, unknown> | undefined;
  return value?.kind === "reference" ? String(value.target) : "";
}

/** The validator codes of the base module after a proof is copied into `use`. */
function forgedCodes(compiled: Compiled): readonly string[] {
  const lowered = compiled.lowered.get("m");
  assert(lowered !== undefined && lowered.ok, "the base module must lower");
  const ir: ModuleIR = JSON.parse(JSON.stringify(lowered.value));
  const nodes = nominalNodes(ir.declarations);
  const proved = nodes.filter((node) => referenceTarget(node).endsWith("/n"));
  const marks = failNodes(ir.declarations).filter((node) =>
    (node.error as Record<string, unknown>).error === "error:m#Mark"
  );
  assertEquals([proved.length, marks.length], [1, 1]);
  const unproved = marks;
  const copy = JSON.parse(JSON.stringify(proved[0]));
  for (const key of Object.keys(unproved[0])) delete unproved[0][key];
  Object.assign(unproved[0], copy);
  return proofFindings(
    compiled.revision,
    new Map([["m", { ok: true, value: ir }]]),
  );
}

function checkRegions(
  select: (shape: Shape, proved: string) => boolean,
): readonly [string, number][] {
  const catchShape: Shape = { name: "catch", regions: CATCH_REGIONS };
  const finallyShape: Shape = { name: "finally", regions: FINALLY_REGIONS };
  const pairs: readonly (readonly [Shape, string, string])[] = [
    ...["T", "H1", "H2", "D"].flatMap((proved) =>
      CATCH_REGIONS.filter((used) => used !== proved).map((used) =>
        [catchShape, proved, used] as const
      )
    ),
    [finallyShape, "T", "Fin"],
    [finallyShape, "T", "A"],
  ];
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    pairs.filter(([shape, proved]) => select(shape, proved)).forEach((
      [shape, proved, used],
      index,
    ) => {
      const where = `seed ${seed}, pair ${proved}->${used}`;
      const clause = acceptedClause(random, index);
      const probe = compile(
        `${gateHead(clause)}export const t = (n: Row): Gate => Gate(n)\n`,
      );
      const needed = probe.codes.length === 0 ? "none" : "unproved";
      assert(
        needed === "none" || probe.codes.join() === "type-mismatch/013",
        `${where}: ${probe.codes.join()}`,
      );
      const fillers = Object.fromEntries(
        shape.regions.map((region) => [region, "fill" as Region]),
      );
      const base = compile(tryProgram(
        shape,
        { ...fillers, [proved]: "prove", [used]: "q" },
        clause,
      ));
      assertEquals(base.codes, [], `${where}: base ${clause}`);
      assertEquals(validatorCodes(base.revision, base.lowered), [], where);
      tally(counts, `base accepted`);
      const bad = compile(tryProgram(
        shape,
        { ...fillers, [proved]: "prove", [used]: "use" },
        clause,
      ));
      assertEquals(bad.codes, probe.codes, `${where}: bad ${clause}`);
      tally(counts, `checker ${needed}`);
      const forged = forgedCodes(base);
      assertEquals(
        forged,
        needed === "none"
          ? []
          : ["the proof certificate is invalid: invalid-certificate"],
        `${where}: forged ${clause}`,
      );
      tally(counts, `validator ${needed}`);
    });
  }
  return sorted(counts);
}

const REGION_CASES: readonly (readonly [
  string,
  (shape: Shape, proved: string) => boolean,
  readonly (readonly [string, number])[],
])[] = [
  ["try body", (shape, proved) => shape.name === "catch" && proved === "T", [
    ["base accepted", 32],
    ["checker none", 8],
    ["checker unproved", 24],
    ["validator none", 8],
    ["validator unproved", 24],
  ]],
  ["first handler", (_shape, proved) => proved === "H1", [
    ["base accepted", 32],
    ["checker none", 8],
    ["checker unproved", 24],
    ["validator none", 8],
    ["validator unproved", 24],
  ]],
  ["second handler", (_shape, proved) => proved === "H2", [
    ["base accepted", 32],
    ["checker none", 8],
    ["checker unproved", 24],
    ["validator none", 8],
    ["validator unproved", 24],
  ]],
  ["defect arm", (_shape, proved) => proved === "D", [
    ["base accepted", 32],
    ["checker none", 8],
    ["checker unproved", 24],
    ["validator none", 8],
    ["validator unproved", 24],
  ]],
  ["try body of a finally", (shape) => shape.name === "finally", [
    ["base accepted", 16],
    ["checker none", 8],
    ["checker unproved", 8],
    ["validator none", 8],
    ["validator unproved", 8],
  ]],
];

for (const [name, select, expected] of REGION_CASES) {
  Deno.test(`BP2-13.L1: a refinement proved in the ${name} does not reach another region`, () => {
    assertEquals(checkRegions(select), expected);
  });
}

// -------------------------------------- L2: refined expected type and arms

const CONTEXTS = ["handler", "block handler", "if arm", "match arm"] as const;

function bindingProgram(
  context: (typeof CONTEXTS)[number],
  needed: number,
  held: number,
): string {
  const head = `type Int = int
type Bool = boolean
type Pos = int where (n) => n > ${needed}
type Box = { a: int } where (b) => b.a > ${held}
error E = { r: Box }
const work = (b: Box): Pos fails E ~> fail(E({ r: b }))
`;
  switch (context) {
    case "handler":
      return `${head}export const f = (b: Box): Pos ~> try { work(b) } catch {
  E(e) => e.r.a,
  Defect(_d) => Pos(${needed + 1})
}\n`;
    case "block handler":
      return `${head}export const f = (b: Box): Pos ~> try { work(b) } catch {
  E(e) => { e.r.a },
  Defect(_d) => Pos(${needed + 1})
}\n`;
    case "if arm":
      return `${head}export const f = (b: Box, c: Bool): Pos =>
  if (c) { b.a } else { Pos(${needed + 1}) }\n`;
    case "match arm":
      return `${head}export const f = (b: Box, c: Bool): Pos => match (c) {
  true => { b.a },
  _ => { Pos(${needed + 1}) }
}\n`;
  }
}

function emptyArmProgram(
  context: (typeof CONTEXTS)[number],
  arm: "const" | "empty",
): string {
  const text = arm === "const" ? "const a: Int = 1" : "";
  const head = `type Int = int
type Bool = boolean
type Pos = int where (n) => n > 0
error E = {}
const work = (c: Bool): Pos fails E ~> fail(E({}))
`;
  switch (context) {
    case "handler":
    case "block handler":
      return `${head}export const f = (c: Bool): Pos ~> try { work(c) } catch {
  E(_e) => { ${text} },
  Defect(_d) => Pos(1)
}\n`;
    case "if arm":
      return `${head}export const f = (c: Bool): Pos =>
  if (c) { ${text} } else { Pos(1) }\n`;
    case "match arm":
      return `${head}export const f = (c: Bool): Pos => match (c) {
  true => { ${text} },
  _ => { Pos(1) }
}\n`;
  }
}

Deno.test("BP2-13.L2: a refined expected type reads the binding of a handler or arm", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (const context of CONTEXTS) {
      const needed = Math.floor(random() * 5) - 2;
      const held = Math.floor(random() * 5) - 2;
      const where = `seed ${seed}, ${context}, needed ${needed}, held ${held}`;
      const compiled = compile(bindingProgram(context, needed, held));
      if (held >= needed) {
        assertEquals(compiled.codes, [], where);
        assertEquals(
          validatorCodes(compiled.revision, compiled.lowered),
          [],
          where,
        );
        tally(counts, "binding follows");
      } else {
        assertEquals(
          compiled.codes,
          ["type-mismatch/013"],
          `${where}: ${compiled.messages}`,
        );
        assert(!loweredOk(compiled), where);
        tally(counts, "binding does not follow");
      }
    }
    for (const context of CONTEXTS) {
      for (const arm of ["const", "empty"] as const) {
        const where = `seed ${seed}, ${context}, ${arm} arm`;
        const compiled = compile(emptyArmProgram(context, arm));
        assertEquals(compiled.codes, ["type-mismatch/003"], where);
        tally(counts, `${arm} arm`);
      }
    }
  }
  assertEquals(sorted(counts), [
    ["binding does not follow", 13],
    ["binding follows", 19],
    ["const arm", 32],
    ["empty arm", 32],
  ]);
});

// ------------------------- L3: proving, keeping, and dropping steps

/** A step that keeps the proof. `#` becomes the index of the step. */
const KEEPS = [
  "const _p# = c.n + 1",
  "const _u# = if (flag) { Clock.tick() } else { Clock.tick() }",
  "match opt { Some(value) => value, None => Clock.tick() }",
] as const;

const SINKS: Record<string, (threshold: number) => readonly [string, string]> =
  {
    "Pos constructor": () => ["", "Pos(k)"],
    "setRef": (
      t,
    ) => [
      `const r = makeRef(Pos(${t + 1}))`,
      "setRef(r, k)\n  Pos(" + (t + 1) + ")",
    ],
    "schemaEncode": () => ["", "schemaEncode(sch, k)"],
    "schemaMake": () => ["", "schemaMake(sch, k)"],
    "uninterruptible": () => ["", "uninterruptible(Pos(k))"],
  };

/** An effectful step drops every derived fact, so the sink is rejected. */
const CLEARING_STEPS = [
  "const _m = makeRef(Pos(K))",
  "makeRef(Pos(K))",
  "Clock.tick()",
] as const;

type Variant = "full" | "dropped" | "shadowed" | "released";

function stepProgram(
  threshold: number,
  keeps: readonly string[],
  [setup, sink]: readonly [string, string],
  variant: Variant,
  before = "",
): string {
  const proof = `if (k > ${threshold}) {} else { fail(G({})) }`;
  const inner = (text: string) => text.replaceAll("\n  ", "\n    ");
  const lines = [
    before,
    setup,
    "const k = b.n",
    variant === "dropped"
      ? ""
      : variant === "released"
      ? `if (flag) {\n    const k = c.n\n    ${proof}\n  }`
      : proof,
    ...keeps,
    variant === "shadowed"
      ? `if (flag) {\n    const k = c.n\n    ${inner(sink)}\n  } else { Pos(${
        threshold + 1
      }) }`
      : sink,
  ].filter((line) => line !== "");
  return `type Bool = boolean
type RawBox = { n: int }
type Pos = int where (n) => n > ${threshold}
error G = {}
service Clock { tick(): void }
const sch: Schema<Pos> = schema()
export const f = (b: RawBox, c: RawBox, flag: Bool, opt: Option<void>): Pos fails G | SchemaError | SchemaIssue with Clock.tick ~> {
  ${lines.join("\n  ")}
}
`;
}

Deno.test("BP2-13.L3: a sequence of proving, keeping, and dropping steps agrees in both implementations", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (const [name, sinkOf] of Object.entries(SINKS)) {
      const threshold = Math.floor(random() * 7) - 2;
      const keeps = Array.from(
        { length: Math.floor(random() * 4) },
        (_, index) => pick(random, KEEPS).replace("#", String(index)),
      );
      const where =
        `seed ${seed}, ${name}, threshold ${threshold}, ${keeps.length} keeps`;
      const sink = sinkOf(threshold);
      const full = compile(stepProgram(threshold, keeps, sink, "full"));
      assertEquals(full.codes, [], `${where}: ${full.messages}`);
      assertEquals(validatorCodes(full.revision, full.lowered), [], where);
      tally(counts, `${name} accepted`);
      for (const variant of ["dropped", "shadowed", "released"] as const) {
        const broken = compile(stepProgram(threshold, keeps, sink, variant));
        assertEquals(
          broken.codes,
          ["type-mismatch/013"],
          `${where}, ${variant}`,
        );
        tally(counts, `${name} ${variant} rejected`);
      }
    }
  }
  assertEquals(sorted(counts), [
    ["Pos constructor accepted", 8],
    ["Pos constructor dropped rejected", 8],
    ["Pos constructor released rejected", 8],
    ["Pos constructor shadowed rejected", 8],
    ["schemaEncode accepted", 8],
    ["schemaEncode dropped rejected", 8],
    ["schemaEncode released rejected", 8],
    ["schemaEncode shadowed rejected", 8],
    ["schemaMake accepted", 8],
    ["schemaMake dropped rejected", 8],
    ["schemaMake released rejected", 8],
    ["schemaMake shadowed rejected", 8],
    ["setRef accepted", 8],
    ["setRef dropped rejected", 8],
    ["setRef released rejected", 8],
    ["setRef shadowed rejected", 8],
    ["uninterruptible accepted", 8],
    ["uninterruptible dropped rejected", 8],
    ["uninterruptible released rejected", 8],
    ["uninterruptible shadowed rejected", 8],
  ]);
  for (const step of CLEARING_STEPS) {
    const compiled = compile(
      stepProgram(
        2,
        [step.replace("K", "3")],
        SINKS["Pos constructor"](2),
        "full",
      ),
    );
    assertEquals(
      compiled.codes,
      ["type-mismatch/013"],
      `clearing step ${step}`,
    );
  }
});

// ---------------- L5: the validator drops a fact at a step the checker clears

type Located = {
  readonly ir: ModuleIR;
  readonly moved: boolean;
};

/**
 * Moves the first step of the body of `f` to the place after the proof step,
 * the first `if` step. The moved step is then between the proof and the sink.
 */
function clearingAfterProof(ir: ModuleIR): Located {
  let moved = false;
  const declarations = ir.declarations.map((declaration) => {
    if (
      declaration.kind !== "function" || declaration.name !== "f" ||
      declaration.body.kind !== "block"
    ) return declaration;
    const [first, ...rest] = declaration.body.steps;
    const proof = rest.findIndex((step) =>
      step.kind === "evaluate" && step.value.kind === "if"
    );
    if (proof < 0) return declaration;
    moved = true;
    const steps = [
      ...rest.slice(0, proof + 1),
      first,
      ...rest.slice(proof + 1),
    ];
    return { ...declaration, body: { ...declaration.body, steps } };
  });
  return { ir: { ...ir, declarations }, moved };
}

function checkClearing(step: string): readonly [string, number][] {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (const [name, sinkOf] of Object.entries(SINKS)) {
      const threshold = Math.floor(random() * 7) - 2;
      const where = `seed ${seed}, ${name}, threshold ${threshold}, ${step}`;
      const sink = sinkOf(threshold);
      const early = compile(
        stepProgram(
          threshold,
          [],
          sink,
          "full",
          step.replace("K", String(threshold + 1)),
        ),
      );
      assertEquals(early.codes, [], `${where}: ${early.messages}`);
      assertEquals(validatorCodes(early.revision, early.lowered), [], where);
      tally(counts, "step before the proof accepted");
      const lowered = early.lowered.get("m");
      assert(lowered !== undefined && lowered.ok, `${where}: lowered`);
      const forged = clearingAfterProof(lowered.value);
      assert(forged.moved, `${where}: the proof step was not found`);
      const found = validateRevision(
        early.revision,
        new Map([["m", { ok: true, value: forged.ir }]]),
      ).get("m") ?? [];
      assertEquals(
        found.map((item) =>
          `${item.code} ${item.message.replace(/^\S+: /, "")}`
        ),
        ["validation/002 the proof certificate is invalid: invalid-certificate"],
        where,
      );
      tally(counts, "step after the proof rejected");
    }
  }
  return sorted(counts);
}

for (const step of CLEARING_STEPS) {
  Deno.test(`BP2-13.L5: the validator drops a proof at the step ${step}`, () => {
    assertEquals(checkClearing(step), [
      ["step after the proof rejected", 40],
      ["step before the proof accepted", 40],
    ]);
  });
}

// ------------------ L6: a positional builtin call keeps its refinement proof

/** A refinement that holds for every integer, so no fact is needed. */
const TAUTOLOGIES = [
  "n >= n",
  "n <= n",
  "n + 1 > n",
  "n === n",
  "n > n - 1",
] as const;

/** Positional builtin calls that return an `int` and take no fact. */
const POSITIONAL_CALLS = {
  "uninterruptible": "uninterruptible(1)",
  "randomInt": "randomInt(0, 5)",
  "getRef": "getRef(makeRef(1))",
  "timeout": "timeout(1, 5ms)",
} as const;

Deno.test("BP2-13.L6: a positional builtin call keeps the proof of a refinement that holds for every value", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (const [name, call] of Object.entries(POSITIONAL_CALLS)) {
      const clause = pick(random, TAUTOLOGIES);
      const bound = Math.floor(random() * 5) - 2;
      const where = `seed ${seed}, ${name}, ${clause}`;
      const build = (predicate: string) =>
        compile(`type Int = int
type Result = int where (n) => ${predicate}
export const f = (): Result ~> ${call}
`);
      const held = build(clause);
      assertEquals(held.codes, [], `${where}: ${held.messages}`);
      assertEquals(validatorCodes(held.revision, held.lowered), [], where);
      tally(counts, `${name} accepted`);
      const open = build(`n > ${bound}`);
      assertEquals(open.codes, ["type-mismatch/013"], `${where}, n > ${bound}`);
      assert(!loweredOk(open), `${where}, n > ${bound}`);
      tally(counts, `${name} rejected`);
    }
  }
  assertEquals(sorted(counts), [
    ["getRef accepted", 8],
    ["getRef rejected", 8],
    ["randomInt accepted", 8],
    ["randomInt rejected", 8],
    ["timeout accepted", 8],
    ["timeout rejected", 8],
    ["uninterruptible accepted", 8],
    ["uninterruptible rejected", 8],
  ]);
});

// ------------- L7: a proof about a released local does not reach its namesake

const SHADOW_CONTEXTS = ["if arm", "match nullable", "match Some"] as const;

const SHADOW_HEAD = (threshold: number) =>
  `type Int = int
type Bool = boolean
type RawBox = { n: Int }
type Maybe = Int | null
type Pos = int where (n) => n > ${threshold}
error G = {}
export const f = (k: Int, c: RawBox, flag: Bool, o: Maybe, p: Option<Int>): Pos fails G ~> {
`;

/** A function whose scope proves an inner `k` and does not prove the outer `k`. */
function shadowProgram(
  context: (typeof SHADOW_CONTEXTS)[number],
  threshold: number,
): string {
  const proof = `if (k > ${threshold}) {} else { fail(G({})) }`;
  const scope = {
    "if arm": `if (flag) {
    const k = c.n
    ${proof}
  } else { fail(G({})) }`,
    "match nullable": `match (o) {
    null => { fail(G({})) },
    k => { ${proof} }
  }`,
    "match Some": `match (p) {
    Some(k) => { ${proof} },
    None => { fail(G({})) }
  }`,
  }[context];
  return `${SHADOW_HEAD(threshold)}  ${scope}
  Pos(${threshold + 1})
}
`;
}

/** A function that proves the outer `k` and returns it as a `Pos`. */
function donorProgram(threshold: number): string {
  return `${
    SHADOW_HEAD(threshold)
  }  if (k > ${threshold}) {} else { fail(G({})) }
  Pos(k)
}
`;
}

/** The text of the module with the proof of the donor on the result. */
function forgedShadow(base: Compiled, donor: Compiled): ModuleIR {
  const own = base.lowered.get("m");
  const other = donor.lowered.get("m");
  assert(own !== undefined && own.ok && other !== undefined && other.ok);
  const resultOf = (ir: ModuleIR): Expr => {
    const found = ir.declarations.find((declaration) =>
      declaration.kind === "function" && declaration.name === "f"
    );
    assert(found?.kind === "function" && found.body.kind === "block");
    return found.body.result;
  };
  const text = JSON.stringify(own.value).replaceAll(
    '"local:m#f/k/2"',
    '"local:m#f/k"',
  );
  const ir: ModuleIR = JSON.parse(text);
  const declarations = ir.declarations.map((declaration) =>
    declaration.kind === "function" && declaration.name === "f" &&
      declaration.body.kind === "block"
      ? {
        ...declaration,
        body: { ...declaration.body, result: resultOf(other.value) },
      }
      : declaration
  );
  return { ...ir, declarations };
}

Deno.test("BP2-13.L7: a proof about a released local does not prove a local of the same identity", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (const context of SHADOW_CONTEXTS) {
      const threshold = Math.floor(random() * 7) - 2;
      const where = `seed ${seed}, ${context}, threshold ${threshold}`;
      const base = compile(shadowProgram(context, threshold));
      assertEquals(base.codes, [], `${where}: ${base.messages}`);
      assertEquals(validatorCodes(base.revision, base.lowered), [], where);
      tally(counts, `${context} accepted`);
      const donor = compile(donorProgram(threshold));
      assertEquals(donor.codes, [], `${where}: donor ${donor.messages}`);
      const found = proofFindings(
        base.revision,
        new Map([["m", { ok: true, value: forgedShadow(base, donor) }]]),
      );
      assertEquals(
        found,
        ["the proof certificate is invalid: invalid-certificate"],
        where,
      );
      tally(counts, `${context} forged rejected`);
    }
  }
  assertEquals(sorted(counts), [
    ["if arm accepted", 8],
    ["if arm forged rejected", 8],
    ["match Some accepted", 8],
    ["match Some forged rejected", 8],
    ["match nullable accepted", 8],
    ["match nullable forged rejected", 8],
  ]);
});

// ----------------------------- L4: record fields with different local names

Deno.test("BP2-13.L4: an explicit record field gives the same proof from a renamed local", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let index = 0; index < 6; index++) {
      const operator = pick(random, OPERATORS);
      const bound = Math.floor(random() * 5) - 2;
      const value = bound + Math.floor(random() * 3) - 1;
      const where =
        `seed ${seed}, step ${index}, x ${operator} ${bound}, value ${value}`;
      const build = (localName: string) =>
        compile(`type Int = int
type Mark = int where (n) => n ${operator} ${bound}
type Box = { x: Mark, y: Int }
export const make = (): Box => {
  const ${localName} = ${value}
  const y = 0
  ({ x: ${localName}, y: y })
}
export const update = (b: Box): Box => {
  const ${localName} = ${value}
  ({ ...b, x: ${localName} })
}
`);
      const original = build("x");
      const renamed = build("local");
      const shown = (compiled: Compiled) =>
        compiled.revision.diagnostics.map((item) =>
          `${item.code} ${item.message}`
        );
      assertEquals(shown(original), shown(renamed), where);
      assertEquals(
        validatorCodes(original.revision, original.lowered),
        validatorCodes(renamed.revision, renamed.lowered),
        where,
      );
      tally(counts, original.codes.length === 0 ? "accepted" : "rejected");
    }
  }
  assertEquals(sorted(counts), [["accepted", 25], ["rejected", 23]]);
});
