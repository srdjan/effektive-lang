// Laws of type assignment, over seeded generated types. The compiler has two
// independent implementations on purpose: `TypeTable.isAssignableIn` in the
// checker and `fits` in the validator. This file imports both directly, because
// the laws are about these two functions and no public surface exposes them.
//
// One generated set of definitions feeds both sides. `TypeTable.load` reads the
// definitions for the checker, and `envOf` reads them for the validator in the
// same way as `src/core/validate/world_table.ts`. The module `owner` has authority
// over the sealed types of `owner` and none over the sealed types of `other`.

import { assertEquals } from "@std/assert";
import type { ErrorId, Execution, Type } from "../src/core/ir.ts";
import { type ModuleIR, Program, type Result } from "../src/core/frontend.ts";
import type { LowerError } from "../src/core/frontend.ts";
import { typeFromIr } from "../src/core/type_ir.ts";
import { fits, show } from "../src/core/validate/typing.ts";
import {
  anyType,
  bothAnswers,
  checkerFits,
  generatePair,
  generateWorld,
  INT,
  named,
  pairText,
  plainType,
  report,
  sidesOf,
  STRING,
  UNIT,
  widen,
} from "./support/type_gen.ts";
import { validateRevision } from "./validate_helpers.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;
const PAIRS_PER_SEED = 5000;
const TYPES_PER_SEED = 2000;
const PLAIN_ROOTS_PER_SEED = 30;

// ------------------------------------------------------------------- the laws

Deno.test("each generated type fits itself on both implementations", () => {
  const failures: string[] = [];
  let checked = 0;
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    const types = [...g.names];
    for (let index = 0; index < TYPES_PER_SEED; index++) {
      types.push(anyType(g, 3));
    }
    for (const type of types) {
      const answers = bothAnswers(world, type, type);
      checked++;
      if (!answers.checker || !answers.validator) {
        failures.push(pairText(seed, type, type, JSON.stringify(answers)));
      }
    }
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals(checked, 16240);
});

Deno.test("assignment of plain types is transitive on both implementations", () => {
  const failures: string[] = [];
  let checker = 0;
  let validator = 0;
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    const pool: Type[] = [];
    for (let index = 0; index < PLAIN_ROOTS_PER_SEED; index++) {
      const root = plainType(g, 2);
      pool.push(root, widen(g, root), widen(g, widen(g, root)));
    }
    const decide = (fit: (source: Type, target: Type) => boolean) =>
      pool.map((source) => pool.map((target) => fit(source, target)));
    const checkerTable = decide((s, t) => checkerFits(world, s, t));
    const validatorTable = decide((s, t) => fits(world.env, s, t));
    const check = (name: string, table: readonly (readonly boolean[])[]) => {
      let premises = 0;
      for (let a = 0; a < pool.length; a++) {
        for (let b = 0; b < pool.length; b++) {
          if (!table[a][b] || a === b) continue;
          for (let c = 0; c < pool.length; c++) {
            if (!table[b][c] || b === c) continue;
            premises++;
            if (!table[a][c]) {
              failures.push(
                `${name} ${
                  pairText(seed, pool[a], pool[c], `through ${show(pool[b])}`)
                }`,
              );
            }
          }
        }
      }
      return premises;
    };
    checker += check("checker", checkerTable);
    validator += check("validator", validatorTable);
  }
  assertEquals(failures.length, 0, report(failures));
  assertEquals({ checker, validator }, { checker: 14371, validator: 14371 });
});

Deno.test("the checker and the validator agree on generated pairs", () => {
  const disagreements: string[] = [];
  const answers = { fit: 0, rejected: 0 };
  const kinds = new Map<string, number>();
  let authorityDecided = 0;
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    for (let index = 0; index < PAIRS_PER_SEED; index++) {
      const [first, second] = generatePair(g);
      kinds.set(first.kind, (kinds.get(first.kind) ?? 0) + 1);
      for (const [source, target] of [[first, second], [second, first]]) {
        const { checker, validator } = bothAnswers(world, source, target);
        if (checker !== validator) {
          disagreements.push(
            pairText(
              seed,
              source,
              target,
              `checker ${checker}, validator ${validator}`,
            ),
          );
          continue;
        }
        if (checker) answers.fit++;
        else answers.rejected++;
        // `isAssignable` takes no module, so it has every sealed authority.
        const withoutModule = world.table.isAssignable(
          typeFromIr(world.table, source),
          typeFromIr(world.table, target),
        );
        if (withoutModule !== checker) authorityDecided++;
      }
    }
  }
  assertEquals(disagreements.length, 0, report(disagreements));
  assertEquals(answers, { fit: 33678, rejected: 46322 });
  assertEquals(authorityDecided, 1042);
  assertEquals(Object.fromEntries([...kinds].sort()), {
    "retry-schedule": 1497,
    array: 2350,
    effect: 5539,
    function: 5111,
    layer: 1591,
    literal: 885,
    named: 5265,
    option: 2411,
    primitive: 1445,
    record: 1603,
    ref: 1589,
    schema: 1572,
    sink: 3670,
    stream: 1545,
    tuple: 1546,
    union: 2381,
  });
});

// ------------------------------------------------------------ literal cases

const IDENTITY_A: Type = named("type:owner#A");
const IDENTITY_B: Type = named("type:owner#B");
const OWN_SEALED: Type = named("type:owner#OwnSealed");
const FOREIGN_SEALED: Type = named("type:other#ForeignSealed");
const E0: ErrorId = "error:owner#E0";
const E1: ErrorId = "error:owner#E1";

const LITERAL_SIDES = sidesOf({
  types: [
    { id: "type:owner#A", definition: { kind: "nominal", base: INT } },
    { id: "type:owner#B", definition: { kind: "nominal", base: INT } },
    {
      id: "type:owner#OwnSealed",
      definition: { kind: "nominal", base: INT, sealed: true },
    },
    {
      id: "type:other#ForeignSealed",
      definition: { kind: "nominal", base: INT, sealed: true },
    },
  ],
  errors: [
    { id: E0, fields: [] },
    { id: E1, fields: [] },
  ],
});

function execution(mode: Execution): Type {
  return {
    kind: "function",
    execution: mode,
    parameters: [INT],
    result: STRING,
    effects: { failures: [], requirements: [] },
  };
}

function schemaWith(makeInput?: Type): Type {
  return {
    kind: "schema",
    decoded: INT,
    encoded: INT,
    decodeRequirements: [],
    encodeRequirements: [],
    ...(makeInput === undefined ? {} : { makeInput }),
  };
}

const YES = { checker: true, validator: true };
const NO = { checker: false, validator: false };

Deno.test("nominal widening is not transitive", () => {
  assertEquals(bothAnswers(LITERAL_SIDES, IDENTITY_A, INT), YES);
  assertEquals(bothAnswers(LITERAL_SIDES, INT, IDENTITY_B), YES);
  assertEquals(bothAnswers(LITERAL_SIDES, IDENTITY_A, IDENTITY_B), NO);
});

Deno.test("function lifting is not transitive", () => {
  const union: Type = { kind: "union", members: [execution("effect"), UNIT] };
  assertEquals(
    bothAnswers(LITERAL_SIDES, execution("pure"), execution("effect")),
    YES,
  );
  assertEquals(bothAnswers(LITERAL_SIDES, execution("effect"), union), YES);
  assertEquals(bothAnswers(LITERAL_SIDES, execution("pure"), union), NO);
});

Deno.test("a sealed type widens and adopts only in its own module", () => {
  assertEquals(bothAnswers(LITERAL_SIDES, OWN_SEALED, INT), YES);
  assertEquals(bothAnswers(LITERAL_SIDES, INT, OWN_SEALED), YES);
  assertEquals(bothAnswers(LITERAL_SIDES, FOREIGN_SEALED, INT), NO);
  assertEquals(bothAnswers(LITERAL_SIDES, INT, FOREIGN_SEALED), NO);
});

Deno.test("a Schema make input keeps its sealed authority", () => {
  const wide = schemaWith(FOREIGN_SEALED);
  assertEquals(bothAnswers(LITERAL_SIDES, wide, schemaWith()), NO);
  assertEquals(bothAnswers(LITERAL_SIDES, schemaWith(), wide), NO);
  const own = schemaWith(OWN_SEALED);
  assertEquals(bothAnswers(LITERAL_SIDES, own, schemaWith()), YES);
  assertEquals(bothAnswers(LITERAL_SIDES, schemaWith(), own), YES);
});

/** The diagnostic codes of each side for the module `main` of a project. */
function sourceCodes(lib: string, main: string) {
  const updated = Program("").update({
    set: new Map([
      ["effektive.json", "{}"],
      ["lib.eff", lib],
      ["main.eff", main],
    ]),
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

Deno.test("an open identity make input interns as the plain Schema", () => {
  const plain = typeFromIr(LITERAL_SIDES.table, schemaWith());
  assertEquals(typeFromIr(LITERAL_SIDES.table, schemaWith(IDENTITY_A)), plain);
});

const POSITIVE_LIB = "export sealed type Positive = int\n";
const POSITIVE_IMPORT =
  `import { Positive } from "./lib.eff"\ntype Whole = int\n`;
const POSITIVE_TYPES = `type R = { s: Schema<int, int, never, never, Positive> }
type Q = { s: Schema<int> }
`;

Deno.test("a Schema with a foreign sealed make input does not widen", () => {
  const main = POSITIVE_IMPORT + POSITIVE_TYPES +
    "export const f = (r: R): Q => ({ s: r.s })\n";
  assertEquals(sourceCodes(POSITIVE_LIB, main), {
    checker: ["type-mismatch/003"],
    validator: undefined,
  });
});

Deno.test("the owner widens a Schema with its own sealed make input", () => {
  const main = "export sealed type Positive = int\n" + POSITIVE_TYPES +
    "export const f = (r: R): Q => ({ s: r.s })\n";
  assertEquals(sourceCodes("", main), { checker: [], validator: [] });
});

Deno.test("equal Schemas with a foreign sealed make input match", () => {
  const main = POSITIVE_IMPORT +
    `type R = { s: Schema<int, int, never, never, Positive> }
type Q = { s: Schema<int, int, never, never, Positive> }
export const f = (r: R): Q => ({ s: r.s })
`;
  assertEquals(sourceCodes(POSITIVE_LIB, main), { checker: [], validator: [] });
});

Deno.test("schema rejects a foreign sealed make input", () => {
  const main = POSITIVE_IMPORT +
    `type S = Schema<int, int, never, never, Positive>
export const s: S = schema()
`;
  assertEquals(sourceCodes(POSITIVE_LIB, main), {
    checker: ["type-mismatch/010"],
    validator: undefined,
  });
});

// An equivalent make input is not a changed make input, and the rule keeps
// equivalent aliases compatible. The result keeps the name of a named Schema.
Deno.test("schema accepts a named Schema type", () => {
  const main = `type S = Schema<int>
export const s: S = schema()
`;
  assertEquals(sourceCodes("", main), { checker: [], validator: [] });
});

Deno.test("schema accepts a sealed make input of the owner", () => {
  const main = `export sealed type Positive = int
type S = Schema<int, int, never, never, Positive>
export const s: S = schema()
`;
  assertEquals(sourceCodes("", main), { checker: [], validator: [] });
});

Deno.test("schema accepts an open identity make input", () => {
  const main = `export type Cents = int
type S = Schema<int, int, never, never, Cents>
export const s: S = schema()
`;
  assertEquals(sourceCodes("", main), { checker: [], validator: [] });
});

Deno.test("schema accepts a transparent alias make input", () => {
  const main = `type Rec = { a: int }
type A = Rec
type S = Schema<Rec, Rec, never, never, A>
export const s: S = schema()
`;
  assertEquals(sourceCodes("", main), { checker: [], validator: [] });
});

Deno.test("schema accepts an owned make input without a named Schema", () => {
  const main = `type Int = int
export sealed type Rec = { a: Int }
export const s: Schema<{ a: Int }, { a: Int }, never, never, Rec> = schema()
`;
  assertEquals(sourceCodes("", main), { checker: [], validator: [] });
});

/** A recursive Schema with the given annotations and body. */
function recursiveProgram(
  annotation: string,
  self: string,
  result: string,
  body: string,
): string {
  return `type Int = int
type Tree = { value: Int, children: Tree[] }
type S = Schema<Tree>
const integer: Schema<Int> = schema()
export const s: ${annotation} = schemaRecursive((self: ${self}): ${result} =>
  ${body}
)
`;
}

const RECURSIVE_BODY =
  "schemaStruct({ value: integer, children: schemaArray(self) })";

// The checker tests that the expected type fits the parameter, and that the
// result fits the expected type. A named Schema and its body fit each other.
Deno.test("schemaRecursive accepts a named Schema type in each position", () => {
  const passes = { checker: [], validator: [] };
  assertEquals(
    sourceCodes("", recursiveProgram("S", "S", "S", RECURSIVE_BODY)),
    passes,
  );
  assertEquals(
    sourceCodes(
      "",
      recursiveProgram("S", "Schema<Tree>", "Schema<Tree>", RECURSIVE_BODY),
    ),
    passes,
  );
  assertEquals(
    sourceCodes("", recursiveProgram("S", "S", "Schema<Tree>", RECURSIVE_BODY)),
    passes,
  );
  assertEquals(
    sourceCodes("", recursiveProgram("S", "Schema<Tree>", "S", RECURSIVE_BODY)),
    passes,
  );
  assertEquals(
    sourceCodes("", recursiveProgram("Schema<Tree>", "S", "S", RECURSIVE_BODY)),
    passes,
  );
  assertEquals(
    sourceCodes(
      "",
      recursiveProgram(
        "Schema<Tree>",
        "Schema<Tree>",
        "Schema<Tree>",
        RECURSIVE_BODY,
      ),
    ),
    passes,
  );
});

Deno.test("schemaRecursive rejects a parameter that the Schema does not fit", () => {
  assertEquals(
    sourceCodes(
      "",
      recursiveProgram("S", "Schema<Int>", "S", RECURSIVE_BODY),
    ),
    {
      checker: ["type-mismatch/003", "type-mismatch/003"],
      validator: undefined,
    },
  );
});

Deno.test("schemaMake with a literal and a foreign sealed make input", () => {
  const main = POSITIVE_IMPORT +
    `type R = { s: Schema<int, int, never, never, Positive> }
export const f = (r: R): Whole fails SchemaIssue ~> schemaMake(r.s, 1)
`;
  assertEquals(sourceCodes(POSITIVE_LIB, main), {
    checker: ["type-mismatch/003"],
    validator: undefined,
  });
});

Deno.test("schemaMake with a foreign sealed value and make input", () => {
  const main = POSITIVE_IMPORT +
    `type R = { s: Schema<int, int, never, never, Positive> }
export const f = (r: R, p: Positive): Whole fails SchemaIssue ~>
  schemaMake(r.s, p)
`;
  assertEquals(sourceCodes(POSITIVE_LIB, main), { checker: [], validator: [] });
});

// The rule lets another module compare compatible data values, including
// Option<Sealed> against None and Sealed against Sealed, without sealed
// construction authority, while rejecting foreign sealed vs raw base record.
Deno.test("an Option comparison of a foreign sealed type passes on both sides", () => {
  const lib =
    "export sealed type Code = { id: int }\nexport type Flag = boolean\n";
  const main = `import { Code, Flag } from "./lib.eff"
export const f = (c: Option<Code>): Flag => c === None
`;
  assertEquals(sourceCodes(lib, main), { checker: [], validator: [] });
});

Deno.test("a not-equal Option comparison of a foreign sealed type passes on both sides", () => {
  const lib =
    "export sealed type Code = { id: int }\nexport type Flag = boolean\n";
  const main = `import { Code, Flag } from "./lib.eff"
export const f = (c: Option<Code>): Flag => c !== None
`;
  assertEquals(sourceCodes(lib, main), { checker: [], validator: [] });
});

Deno.test("a structural comparison of two values of a foreign sealed record passes on both sides", () => {
  const lib =
    "export sealed type Code = { id: int }\nexport type Flag = boolean\n";
  const main = `import { Code, Flag } from "./lib.eff"
export const f = (a: Code, b: Code): Flag => a === b
`;
  assertEquals(sourceCodes(lib, main), { checker: [], validator: [] });
});

Deno.test("a comparison of a foreign sealed record against a plain record stays rejected", () => {
  const lib =
    "export type Int = int\nexport sealed type Code = { id: Int }\nexport type Flag = boolean\n";
  const main = `import { Code, Flag, Int } from "./lib.eff"
export const f = (a: Code, b: { id: Int }): Flag => a === b
`;
  assertEquals(sourceCodes(lib, main), {
    checker: ["type-mismatch/007"],
    validator: undefined,
  });
});
