// Laws of type assignment over generated identities, unions, and aliases. The
// checker (`TypeTable.isAssignableIn`) and the validator (`fits`) answer each
// law separately, and a law fixes the answer. A sealed type is declared by one
// of two modules, `owner` and `other`, and each law asks from both modules.
//
// The laws test the rules of `docs/language-rules.md`: the rows `unknown`,
// `Identity assignability`, and `Sealed type authority`. A table that fixes an
// answer holds literal values, copied from those rows. The invariant laws are
// tested on the listed seeds. They are not proved.

import { assertEquals } from "@std/assert";
import type { Type } from "../src/core/ir.ts";
import {
  type LowerError,
  type ModuleIR,
  Program,
  type Result,
} from "../src/core/frontend.ts";
import { makeRandom } from "../scripts/lib.ts";
import { validateRevision } from "./validate_helpers.ts";
import { typeFromIr } from "../src/core/type_ir.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { fits, show } from "../src/core/validate/typing.ts";
import {
  aliasPair,
  answersIn,
  anyType,
  bothAnswers,
  changeFirstLeaf,
  dataShape,
  DURATION,
  functionType,
  generateClosedUnitCase,
  generateIdentityWorld,
  generatePair,
  generateUnionPair,
  generateWorld,
  type IdentityInfo,
  INT,
  mapLeaves,
  named,
  NEVER,
  OTHER,
  OWNER,
  report,
  SHAPE_INT,
  SHAPE_TEXT,
  sidesOf,
  STRING,
  typeSource,
  unionMembers,
  UNKNOWN,
  wrongValueOf,
} from "./support/type_gen.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

const array = (element: Type): Type => ({ kind: "array", element });
const option = (element: Type): Type => ({ kind: "option", element });

// ------------------------------------------------------------------- unions

const UNIONS_PER_SEED = 800;

// BP-R03, BP-O38, IV-F27. A union is not one value: each member keeps its name.
// A member answer is read inside an array, where no function lifts, because a
// union does not lift its members either.
Deno.test("a union source fits a target exactly when each member fits", () => {
  const failures: string[] = [];
  const counts = { unions: 0, collapsed: 0, fit: 0, rejected: 0, listed: 0 };
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    for (let step = 0; step < UNIONS_PER_SEED; step++) {
      const [source, target] = generateUnionPair(world.generator);
      if (source.kind !== "union") {
        counts.collapsed++;
        continue;
      }
      counts.unions++;
      const direct = bothAnswers(world, source, target);
      const members = unionMembers(source).map((member) =>
        bothAnswers(world, array(member), array(target))
      );
      const expected = {
        checker: members.every((answer) => answer.checker),
        validator: members.every((answer) => answer.validator),
      };
      if (direct.checker !== expected.checker) {
        failures.push(
          `seed ${seed} step ${step}: checker ${direct.checker}, members ${expected.checker}: ${
            show(source)
          } to ${show(target)}`,
        );
      }
      if (direct.validator !== expected.validator) {
        failures.push(
          `seed ${seed} step ${step}: validator ${direct.validator}, members ${expected.validator}: ${
            show(source)
          } to ${show(target)}`,
        );
      }
      if (direct.checker) counts.fit++;
      else counts.rejected++;
      for (const member of unionMembers(source)) {
        const listed = bothAnswers(world, member, source);
        if (!listed.checker || !listed.validator) {
          failures.push(
            `seed ${seed} step ${step}: ${show(member)} does not fit ${
              show(source)
            }`,
          );
        }
        counts.listed++;
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    unions: 6338,
    collapsed: 62,
    fit: 1123,
    rejected: 5215,
    listed: 14964,
  });
});

// ------------------------------------------------------------ identity rules

type Column = readonly [boolean, boolean, boolean, boolean];

/** Answers in the order: open and owned, open and foreign, sealed and owned, sealed and foreign. */
interface Row {
  readonly name: string;
  readonly expected: Column;
  readonly pair: (x: IdentityInfo, y: Type, z: Type) => readonly [Type, Type];
}

const ALL: Column = [true, true, true, true];
const NONE: Column = [false, false, false, false];
const AUTHORITY: Column = [true, true, true, false];

const UNTAGGED_ROWS: readonly Row[] = [
  { name: "same name", expected: ALL, pair: (x) => [named(x.id), named(x.id)] },
  {
    name: "unnamed value of the body",
    expected: AUTHORITY,
    pair: (x) => [x.body, named(x.id)],
  },
  {
    name: "unnamed value of another type",
    expected: NONE,
    pair: (x) => [wrongValueOf(x.body), named(x.id)],
  },
  {
    name: "another identity",
    expected: NONE,
    pair: (x, y) => [y, named(x.id)],
  },
  {
    name: "union of two other identities",
    expected: NONE,
    pair: (x, y, z) => [{ kind: "union", members: [y, z] }, named(x.id)],
  },
  {
    name: "identity at its body",
    expected: AUTHORITY,
    pair: (x) => [named(x.id), x.body],
  },
  {
    name: "identity in an option at the body in an option",
    expected: AUTHORITY,
    pair: (x) => [option(named(x.id)), option(x.body)],
  },
  {
    name: "body in an array at the identity in an array",
    expected: AUTHORITY,
    pair: (x) => [array(x.body), array(named(x.id))],
  },
  { name: "never", expected: ALL, pair: (x) => [NEVER, named(x.id)] },
  { name: "unknown", expected: NONE, pair: (x) => [UNKNOWN, named(x.id)] },
  {
    name: "identity at unknown",
    expected: NONE,
    pair: (x) => [named(x.id), UNKNOWN],
  },
];

const TAGGED_ROWS: readonly Row[] = [
  { name: "same name", expected: ALL, pair: (x) => [named(x.id), named(x.id)] },
  {
    name: "untagged value of the base record",
    expected: NONE,
    pair: (x) => [x.body, named(x.id)],
  },
  {
    name: "another tagged type",
    expected: NONE,
    pair: (x, y) => [y, named(x.id)],
  },
  {
    name: "union of two tagged types",
    expected: NONE,
    pair: (x, y, z) => [{ kind: "union", members: [y, z] }, named(x.id)],
  },
  {
    name: "tagged type at its base record",
    expected: AUTHORITY,
    pair: (x) => [named(x.id), x.body],
  },
  {
    name: "base record in an array at the tagged type in an array",
    expected: NONE,
    pair: (x) => [array(x.body), array(named(x.id))],
  },
  { name: "never", expected: ALL, pair: (x) => [NEVER, named(x.id)] },
  { name: "unknown", expected: NONE, pair: (x) => [UNKNOWN, named(x.id)] },
  {
    name: "tagged type at unknown",
    expected: NONE,
    pair: (x) => [named(x.id), UNKNOWN],
  },
];

function columnOf(info: IdentityInfo, module: string): number {
  return (info.sealed ? 2 : 0) + (module === info.module ? 0 : 1);
}

const MODULES = [OWNER, OTHER] as const;

Deno.test("identities and tagged types follow the rows of the identity rules", () => {
  const failures: string[] = [];
  const counts = { fit: 0, rejected: 0, rows: 0 };
  for (const seed of SEEDS) {
    const world = generateIdentityWorld(seed);
    const identities = world.identities;
    const untagged = identities.filter((info) =>
      !info.tagged && info.id !== "type:owner#UnknownId" &&
      info.id !== "type:owner#NeverId"
    );
    const tagged = identities.filter((info) => info.tagged);
    const random = generateWorld(seed).generator.random;
    for (const info of [...untagged, ...tagged]) {
      const others = info.tagged ? tagged : untagged;
      const rows = info.tagged ? TAGGED_ROWS : UNTAGGED_ROWS;
      for (const module of MODULES) {
        const pickOther = () => {
          const candidates = others.filter((other) => other.id !== info.id);
          return named(candidates[Math.floor(random() * candidates.length)].id);
        };
        const y = pickOther();
        const z = pickOther();
        for (const row of rows) {
          const [source, target] = row.pair(info, y, z);
          const expected = row.expected[columnOf(info, module)];
          const found = answersIn(world.sides, module, source, target);
          counts.rows++;
          if (found.checker !== expected || found.validator !== expected) {
            failures.push(
              `seed ${seed} module ${module} row ${row.name}: ${
                show(source)
              } to ${
                show(target)
              }: expected ${expected}, checker ${found.checker}, validator ${found.validator}`,
            );
          }
          if (expected) counts.fit++;
          else counts.rejected++;
        }
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { fit: 816, rejected: 1168, rows: 1984 });
});

Deno.test("an identity over unknown or never keeps the rules of its body", () => {
  const failures: string[] = [];
  const cases: readonly (readonly [string, Type, Type, boolean])[] = [
    [
      "unknown at an identity over unknown",
      UNKNOWN,
      named("type:owner#UnknownId"),
      true,
    ],
    [
      "never at an identity over unknown",
      NEVER,
      named("type:owner#UnknownId"),
      true,
    ],
    [
      "int at an identity over unknown",
      INT,
      named("type:owner#UnknownId"),
      false,
    ],
    [
      "an identity over unknown at unknown",
      named("type:owner#UnknownId"),
      UNKNOWN,
      true,
    ],
    [
      "an identity over unknown at int",
      named("type:owner#UnknownId"),
      INT,
      false,
    ],
    ["an identity over never at int", named("type:owner#NeverId"), INT, true],
    [
      "an identity over never at unknown",
      named("type:owner#NeverId"),
      UNKNOWN,
      true,
    ],
    [
      "unknown at an identity over never",
      UNKNOWN,
      named("type:owner#NeverId"),
      false,
    ],
  ];
  for (const seed of SEEDS) {
    const world = generateIdentityWorld(seed);
    for (const module of MODULES) {
      for (const [name, source, target, expected] of cases) {
        const found = answersIn(world.sides, module, source, target);
        if (found.checker !== expected || found.validator !== expected) {
          failures.push(
            `seed ${seed} module ${module} ${name}: expected ${expected}, checker ${found.checker}, validator ${found.validator}`,
          );
        }
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
});

// ---------------------------------------------------------- unknown as target

interface UnknownRow {
  readonly name: string;
  readonly expected: boolean;
  readonly source: (world: ReturnType<typeof generateWorld>) => Type;
}

const UNKNOWN_ROWS: readonly UnknownRow[] = [
  { name: "unknown", expected: true, source: () => UNKNOWN },
  { name: "never", expected: true, source: () => NEVER },
  { name: "a primitive", expected: false, source: () => INT },
  {
    name: "a literal",
    expected: false,
    source: () => ({ kind: "literal", value: "a" }),
  },
  {
    name: "null",
    expected: false,
    source: () => ({ kind: "literal", value: null }),
  },
  {
    name: "an array",
    expected: false,
    source: (w) => array(anyType(w.generator, 1)),
  },
  {
    name: "an option",
    expected: false,
    source: (w) => option(anyType(w.generator, 1)),
  },
  {
    name: "a record",
    expected: false,
    source: () => ({
      kind: "record",
      fields: [{ name: "a", type: UNKNOWN, optional: false }],
    }),
  },
  {
    name: "a function",
    expected: false,
    source: (w) => functionType(w.generator, 1),
  },
  {
    name: "a union of unknown and an array",
    expected: false,
    source: () => ({ kind: "union", members: [UNKNOWN, array(UNKNOWN)] }),
  },
  {
    name: "a union of unknown and never",
    expected: true,
    source: () => ({ kind: "union", members: [UNKNOWN, NEVER] }),
  },
  { name: "an error", expected: false, source: () => named("error:owner#E0") },
];

Deno.test("only unknown and never fit unknown", () => {
  const failures: string[] = [];
  const counts = { fit: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    for (let round = 0; round < 40; round++) {
      for (const row of UNKNOWN_ROWS) {
        const source = row.source(world);
        const found = bothAnswers(world, source, UNKNOWN);
        if (
          found.checker !== row.expected || found.validator !== row.expected
        ) {
          failures.push(
            `seed ${seed} round ${round} ${row.name}: ${
              show(source)
            }: expected ${row.expected}, checker ${found.checker}, validator ${found.validator}`,
          );
        }
        if (row.expected) counts.fit++;
        else counts.rejected++;
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { fit: 960, rejected: 2880 });
});

// ------------------------------------------------------------- sealed authority

Deno.test("a sealed type widens and adopts only in its declaring module", () => {
  const failures: string[] = [];
  const counts = { owned: 0, foreign: 0, withoutModule: 0 };
  for (const seed of SEEDS) {
    const world = generateIdentityWorld(seed);
    const table = world.sides.table;
    for (const info of world.identities) {
      if (
        info.tagged || info.id.endsWith("UnknownId") ||
        info.id.endsWith("NeverId")
      ) continue;
      const x = named(info.id);
      const rows: readonly (readonly [string, Type, Type])[] = [
        ["widen", x, info.body],
        ["adopt", info.body, x],
        ["widen in an array", array(x), array(info.body)],
        ["adopt in an option", option(info.body), option(x)],
      ];
      for (const module of MODULES) {
        const authority = module === info.module || !info.sealed;
        for (const [name, source, target] of rows) {
          const found = answersIn(world.sides, module, source, target);
          if (found.checker !== authority || found.validator !== authority) {
            failures.push(
              `seed ${seed} ${info.id} in ${module} ${name}: expected ${authority}, checker ${found.checker}, validator ${found.validator}`,
            );
          }
          if (module === info.module) counts.owned++;
          else counts.foreign++;
        }
      }
      // A call without a module has every sealed authority.
      for (const [name, source, target] of rows) {
        const without = table.isAssignable(
          typeFromIr(table, source),
          typeFromIr(table, target),
        );
        if (!without) {
          failures.push(`seed ${seed} ${info.id} ${name}: no authority`);
        }
        counts.withoutModule++;
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { owned: 256, foreign: 256, withoutModule: 256 });
});

// -------------------------------------------------------------- alias chains

const ALIAS_PAIRS_PER_SEED = 400;

// BP-N46, BP-N59 at the type level. A transparent alias stands for the type
// under it, so a chain of length 1 to 5 never changes an answer.
Deno.test("a chain of transparent aliases never changes an answer", () => {
  const failures: string[] = [];
  const counts = { cases: 0, aliased: 0, fit: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    for (let step = 0; step < ALIAS_PAIRS_PER_SEED; step++) {
      const [source, target] = generatePair(world.generator);
      const plain = bothAnswers(world, source, target);
      const aliased = aliasPair(
        world.generator,
        world.definitions,
        source,
        target,
      );
      const found = bothAnswers(aliased.sides, aliased.source, aliased.target);
      counts.cases++;
      if (aliased.declared > 0) counts.aliased++;
      if (plain.checker) counts.fit++;
      else counts.rejected++;
      if (
        found.checker !== plain.checker || found.validator !== plain.validator
      ) {
        failures.push(
          `seed ${seed} step ${step}: plain ${JSON.stringify(plain)}, aliased ${
            JSON.stringify(found)
          }: ${show(source)} to ${show(target)}, as ${
            show(aliased.source)
          } to ${show(aliased.target)}`,
        );
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    cases: 3200,
    aliased: 2578,
    fit: 1672,
    rejected: 1528,
  });
});

// ------------------------------------------------------------ program helpers

/** The diagnostic codes of the checker for the files of one project. */
function checkerCodes(
  files: Readonly<Record<string, string>>,
): readonly string[] {
  const updated = Program("").update({
    set: new Map(Object.entries({ "effektive.json": "{}", ...files })),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  return updated.value.diagnostics.map((item) => item.code);
}

/** The text of a data type in a program, with its leaves written as names. */
function sourceOf(type: Type): string {
  const text = typeSource(type);
  if (text === undefined) throw new Error(`no source for ${show(type)}`);
  return text;
}

// BP-N46. `schema()` takes a Schema type whose decoded and encoded types are
// equal after transparent aliases unfold.
Deno.test("schema() treats a chain of transparent aliases as the type under it", () => {
  const failures: string[] = [];
  const counts = { identical: 0, different: 0, accepted: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const g = generateWorld(seed).generator;
    for (let step = 0; step < 12; step++) {
      const shape = dataShape(g, 2);
      const different = g.random() < 0.5;
      const encoded = different
        ? changeFirstLeaf(
          shape,
          (leaf) => leaf === SHAPE_INT ? SHAPE_TEXT : SHAPE_INT,
        )
        : shape;
      const declarations: string[] = [];
      let chains = 0;
      const aliased = mapLeaves(shape, (leaf) => {
        const length = 1 + Math.floor(g.random() * 5);
        let previous = sourceOf(leaf);
        for (let link = 1; link <= length; link++) {
          const name = `C${chains}x${link}`;
          declarations.push(`type ${name} = ${previous}`);
          previous = name;
        }
        chains++;
        return named(`type:main#${previous}`);
      });
      const head = "type Int = int\ntype Text = string\n";
      const program = (
        decoded: Type,
        encoding: Type,
        extra: readonly string[],
      ) =>
        `${head}${extra.join("\n")}\nexport const s: Schema<${
          sourceOf(decoded)
        }, ${sourceOf(encoding)}> = schema()\n`;
      const plain = checkerCodes({ "main.eff": program(shape, encoded, []) });
      const withAliases = checkerCodes({
        "main.eff": program(aliased, encoded, declarations),
      });
      if (different) counts.different++;
      else counts.identical++;
      if (plain.length === 0) counts.accepted++;
      else counts.rejected++;
      if (plain.length === 0 !== !different) {
        failures.push(`seed ${seed} step ${step}: plain codes ${plain.join()}`);
      }
      if (withAliases.join() !== plain.join()) {
        failures.push(
          `seed ${seed} step ${step}: plain ${plain.join()}, aliased ${withAliases.join()}`,
        );
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, {
    identical: 51,
    different: 45,
    accepted: 51,
    rejected: 45,
  });
});

const HOST = {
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

/** A program that passes a borrowed handle to a function through a chain of aliases. */
function borrowProgram(links: number, borrow: boolean): string {
  const qualifier = borrow ? "borrow " : "";
  const chain = Array.from(
    { length: links },
    (_, index) => `type F${index + 1} = F${index}`,
  ).join("\n");
  return `import { Handle, Files, Text } from "host:files"
type F0 = (${qualifier}handle: Handle) ~> Text with Files.read
${chain}
const impl = (${qualifier}handle: Handle): Text with Files.read =>
  Files.read(handle)
const callBorrow: F${links} = impl
export const run = (): Text with Files.open | Files.read | Files.close =>
  using (h = Files.open()) { callBorrow(h) } finally { Files.close(h) }
`;
}

/** The checker codes and the validator codes of the module `main`. */
function bothCodes(files: Readonly<Record<string, string>>) {
  const updated = Program("").update({
    set: new Map(Object.entries(files)),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  const revision = updated.value;
  const lowered = new Map<string, Result<ModuleIR, LowerError>>();
  for (const name of revision.moduleNames()) {
    const result = revision.lowered(name);
    if (result !== undefined) lowered.set(name, result);
  }
  return {
    checker: revision.diagnostics.map((item) => item.code),
    validator: validateRevision(revision, lowered).get("main")?.map((item) =>
      item.code
    ),
  };
}

// BP-N59. The validator unfolds a chain of function aliases to read the borrow
// marks of a callee.
Deno.test("a borrowed handle passes through a chain of function aliases", () => {
  const failures: string[] = [];
  const counts = { borrow: 0, plain: 0, accepted: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 6; step++) {
      const links = Math.floor(random() * 6);
      const borrow = random() < 0.7;
      const found = bothCodes({
        ...HOST,
        "main.eff": borrowProgram(links, borrow),
      });
      if (borrow) counts.borrow++;
      else counts.plain++;
      const accepted = found.checker.length === 0 &&
        found.validator !== undefined && found.validator.length === 0;
      if (accepted) counts.accepted++;
      else counts.rejected++;
      if (accepted !== borrow) {
        failures.push(
          `seed ${seed} step ${step} links ${links} borrow ${borrow}: ${
            JSON.stringify(found)
          }`,
        );
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { borrow: 36, plain: 12, accepted: 36, rejected: 12 });
});

// -------------------------------------------------------------- closed units

const CLOSED_UNIT_CASES_PER_SEED = 40;

/** The program of a case: a checked entry of the target type and a caller. */
function closedUnitProgram(expression: string, target: Type): string {
  const text = sourceOf(target);
  return `export const w = (d): ${text} => d
export const c = (i: Instant): ${text} => w(${expression})
`;
}

// BP-N49. A checked entry takes an argument of closed-unit shape exactly when
// the shape fits: a bare `int` is not a `Duration`.
Deno.test("a checked entry takes closed-unit shapes exactly when they fit", () => {
  const failures: string[] = [];
  const counts = { accepted: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const g = generateWorld(seed).generator;
    const sides = sidesOf({ types: [], errors: [] });
    for (let step = 0; step < CLOSED_UNIT_CASES_PER_SEED; step++) {
      const found = generateClosedUnitCase(g);
      const expected = fits(sides.env, found.source, found.target);
      const codes = checkerCodes({
        "main.eff": closedUnitProgram(found.expression, found.target),
      });
      const accepted = codes.length === 0;
      if (accepted) counts.accepted++;
      else counts.rejected++;
      if (accepted !== expected) {
        failures.push(
          `seed ${seed} step ${step}: ${found.expression} at ${
            show(found.target)
          }: fits ${expected}, codes ${codes.join()}`,
        );
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { accepted: 128, rejected: 192 });
});

/** The module IR of a caller whose parameter has the type `source`, and its text. */
function forgedCaller(
  source: Type,
  target: Type,
): { readonly ir: ModuleIR; readonly program: string } {
  const text = sourceOf(target);
  const program = `export const w = (d): ${text} => d
export const c = (p: unknown): ${text} => w(p)
`;
  const updated = Program("").update({
    set: new Map([["effektive.json", "{}"], ["main.eff", program]]),
  });
  if (!updated.ok) throw new Error("the project has no valid configuration");
  const lowered = updated.value.lowered("main");
  if (lowered === undefined || !lowered.ok) throw new Error("no module IR");
  const unknown = JSON.stringify(UNKNOWN);
  const forged: unknown = JSON.parse(
    JSON.stringify(lowered.value).replaceAll(unknown, JSON.stringify(source)),
  );
  return { ir: forged as ModuleIR, program };
}

Deno.test("the validator takes closed-unit arguments of a checked entry exactly when they fit", () => {
  const failures: string[] = [];
  const counts = { accepted: 0, rejected: 0 };
  for (const seed of SEEDS) {
    const g = generateWorld(seed).generator;
    const sides = sidesOf({ types: [], errors: [] });
    for (let step = 0; step < CLOSED_UNIT_CASES_PER_SEED; step++) {
      const found = generateClosedUnitCase(g);
      const expected = fits(sides.env, found.source, found.target);
      const forged = forgedCaller(found.source, found.target);
      const codes = validateModule(
        forged.ir,
        new Map([["main.eff", forged.program]]),
      ).map((item) => item.code);
      const accepted = codes.length === 0;
      if (accepted) counts.accepted++;
      else counts.rejected++;
      if (accepted !== expected) {
        failures.push(
          `seed ${seed} step ${step}: ${show(found.source)} at ${
            show(found.target)
          }: fits ${expected}, codes ${codes.join()}`,
        );
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(counts, { accepted: 128, rejected: 192 });
});

// ------------------------------------------------------------ typeSource

Deno.test("typeSource prints the source text of a type", () => {
  const record: Type = {
    kind: "record",
    fields: [
      { name: "a", type: INT, optional: false },
      { name: "b", type: { kind: "array", element: STRING }, optional: true },
    ],
  };
  const union: Type = {
    kind: "union",
    members: [{ kind: "literal", value: "x" }, { kind: "literal", value: 1 }, {
      kind: "literal",
      value: null,
    }],
  };
  const effect: Type = {
    kind: "effect",
    result: INT,
    effects: { failures: [], requirements: [] },
  };
  assertEquals(
    [
      typeSource(INT),
      typeSource(record),
      typeSource(array(union)),
      typeSource({ kind: "tuple", elements: [INT, option(STRING)] }),
      typeSource(named("type:owner#Id0")),
      typeSource(DURATION),
      typeSource(effect),
    ],
    [
      "int",
      "{ a: int, b?: string[] }",
      '("x" | 1 | null)[]',
      "[int, Option<string>]",
      "Id0",
      "Duration",
      undefined,
    ],
  );
});
