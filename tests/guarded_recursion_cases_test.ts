// One table of guarded-recursion cases, run through the checker and through the
// independent validator. The two implementations stay separate. Only the case
// data is shared. The checker runs each source. The validator cannot see a
// rejected source, because the checker stops it before lowering. So the
// validator lowers an accepted seed source and forges the rejected shape.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import type { Field, ModuleIR, Type, TypeDecl } from "../src/core/ir.ts";
import { containsNamed } from "../src/core/recursion_guard.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { checkRecursion } from "../src/core/validate/recursion_checks.ts";
import { createReport } from "../src/core/validate/report.ts";
import { buildWorld } from "../src/core/validate/world_table.ts";
import { checkModule, diagnosticsOf } from "./helpers.ts";

/** Replaces one value inside a type declaration of the seed module. */
interface Forge {
  readonly declaration: string;
  readonly path: readonly (string | number)[];
  readonly value: Type | Field;
}

interface GuardedCase {
  readonly name: string;
  /** The checker input. */
  readonly source: string;
  /** The checker accepts the source and the validator accepts its lowering. */
  readonly accepted: boolean;
  /** An accepted source that the validator lowers before it applies `forge`. */
  readonly seed?: string;
  readonly forge?: readonly Forge[];
}

const TAGS = `type A = "a"\ntype B = "b"\n`;
const SEED = `${TAGS}type T = { tag: A, next: T } | { tag: B }`;
const T_ID = "type:m#T";
const literal = (value: string): Type => ({ kind: "literal", value });
const named = (id: `type:${string}`): Type => ({ kind: "named", id });
const primitive = (name: "int" | "string"): Type => ({
  kind: "primitive",
  name,
});
// A tag alias has a literal body, so it has identity and its body is `base`.
const aliasType = (declaration: string, value: Type): Forge => ({
  declaration,
  path: ["definition", declaration === "T" ? "type" : "base"],
  value,
});

const CASES: readonly GuardedCase[] = [
  {
    name: "inline tags",
    source: `type T = { tag: "a", next: T } | { tag: "b" }`,
    accepted: true,
  },
  {
    name: "tag aliases before the recursive alias",
    source: SEED,
    accepted: true,
  },
  {
    name: "tag aliases after the recursive alias",
    source:
      `type T = { tag: A, next: T } | { tag: B }\ntype A = "a"\ntype B = "b"`,
    accepted: true,
  },
  {
    name: "an alias of a tag alias",
    source:
      `type T = { tag: A2, next: T } | { tag: B }\ntype A2 = A\ntype A = "a"\ntype B = "b"`,
    accepted: true,
  },
  {
    name: "aliased and inline tags mix",
    source: `type A = "a"\ntype T = { tag: A, next: T } | { tag: "b" }`,
    accepted: true,
  },
  {
    name: "two tag aliases hold one value",
    source:
      `type A = "a"\ntype B = "a"\ntype T = { tag: A, next: T } | { tag: B }`,
    accepted: false,
    seed: SEED,
    forge: [aliasType("B", literal("a"))],
  },
  {
    name: "an aliased tag repeats an inline tag",
    source: `type A = "a"\ntype T = { tag: A, next: T } | { tag: "a" }`,
    accepted: false,
    seed: `type A = "a"\ntype T = { tag: A, next: T } | { tag: "b" }`,
    forge: [aliasType("A", literal("b"))],
  },
  {
    name: "every branch recurses, so no branch is terminal",
    source: `${TAGS}type T = { tag: A, next: T } | { tag: B, next: T }`,
    accepted: false,
    seed: SEED,
    forge: [{
      declaration: "T",
      path: ["definition", "type", "members", 1, "fields", 1],
      value: { name: "next", type: named(T_ID), optional: false },
    }],
  },
  {
    name: "a union of literals is not one tag value",
    source:
      `type A = "a" | "c"\ntype B = "b"\ntype T = { tag: A, next: T } | { tag: B }`,
    accepted: false,
    seed: SEED,
    forge: [aliasType("A", {
      kind: "union",
      members: [literal("a"), literal("c")],
    })],
  },
  {
    name: "a non-literal tag alias is not a discriminant",
    source:
      `type A = string\ntype B = "b"\ntype T = { tag: A, next: T } | { tag: B }`,
    accepted: false,
    seed: SEED,
    forge: [aliasType("A", primitive("string"))],
  },
  {
    name: "the tag aliases form a cycle",
    source: `type A = B\ntype B = A\ntype T = { tag: A, next: T } | { tag: B }`,
    accepted: false,
    seed: SEED,
    forge: [
      aliasType("A", named("type:m#B")),
      aliasType("B", named("type:m#A")),
    ],
  },
  {
    name: "an untagged union",
    source: `type T = { value: int, next: T } | { value: string }`,
    accepted: false,
    seed: `type T = { tag: "a", next: T } | { tag: "b" }`,
    forge: [
      {
        declaration: "T",
        path: ["definition", "type", "members", 0, "fields", 0, "type"],
        value: primitive("int"),
      },
      {
        declaration: "T",
        path: ["definition", "type", "members", 1, "fields", 0, "type"],
        value: primitive("string"),
      },
    ],
  },
  {
    name: "a record that contains itself",
    source: `type T = { next: T }`,
    accepted: false,
    seed: `type T = { tag: "a", next: T } | { tag: "b" }`,
    forge: [aliasType("T", {
      kind: "record",
      fields: [{ name: "next", type: named(T_ID), optional: false }],
    })],
  },
];

function lowerSource(text: string): ModuleIR {
  const checked = checkModule(text);
  assertEquals(checked.diagnostics.map((d) => d.code), [], text);
  const lowered = lowerProject(checked).get("m");
  assert(lowered?.ok === true, text);
  return structuredClone(lowered.value);
}

function validationCodes(ir: ModuleIR, source: string): string[] {
  const codes = validateModule(ir, new Map([["m.eff", source]])).map((d) =>
    d.code
  );
  return [...new Set(codes)].sort();
}

function objectAt(value: unknown): object {
  assert(typeof value === "object" && value !== null);
  return value;
}

function applyForge(ir: ModuleIR, forge: Forge): void {
  const found = ir.declarations.find((d) => d.name === forge.declaration);
  assert(found?.kind === "type", forge.declaration);
  const keys = [...forge.path];
  const last = keys.pop();
  assert(last !== undefined);
  let parent: object = found;
  for (const key of keys) parent = objectAt(Reflect.get(parent, key));
  Reflect.set(parent, last, structuredClone(forge.value));
}

Deno.test("the checker accepts guarded recursion only for distinct literal tags and a terminal branch", () => {
  for (const c of CASES) {
    const checked = checkModule(c.source);
    const codes = new Set(checked.diagnostics.map((d) => d.code));
    assertEquals(
      codes,
      c.accepted ? new Set() : new Set(["declaration/007"]),
      c.name,
    );
  }
});

Deno.test("the validator accepts guarded recursion only for distinct literal tags and a terminal branch", () => {
  for (const c of CASES) {
    if (c.accepted) {
      assertEquals(
        validationCodes(lowerSource(c.source), c.source),
        [],
        c.name,
      );
      continue;
    }
    assert(c.seed !== undefined && c.forge !== undefined, c.name);
    const ir = lowerSource(c.seed);
    assertEquals(validationCodes(ir, c.seed), [], `${c.name}: seed`);
    for (const forge of c.forge) applyForge(ir, forge);
    assertEquals(validationCodes(ir, c.seed), ["validation/002"], c.name);
  }
});

Deno.test("a record with an optional self field is a guarded recursion", () => {
  const text =
    `type Node = { value: int, next?: Node }\ntype Leaf = { x: int }\ntype Shape = Node | Leaf`;
  const checked = checkModule(text);
  assert(lowerProject(checked).get("m") !== undefined, text);
  assertEquals(
    checked.diagnostics.map((d) => `${d.code} ${d.message}`),
    [],
  );
});

const TARGET_ID = "type:m#T";
const TARGET_NAMED: Type = { kind: "named", id: TARGET_ID };
const INT_TYPE: Type = { kind: "primitive", name: "int" };

Deno.test("containsNamed finds the id under an array", () => {
  assertEquals(
    containsNamed({ kind: "array", element: TARGET_NAMED }, TARGET_ID),
    true,
  );
});

Deno.test("containsNamed returns false for an array without the id", () => {
  assertEquals(
    containsNamed({ kind: "array", element: INT_TYPE }, TARGET_ID),
    false,
  );
});

Deno.test("containsNamed finds the id under an option", () => {
  assertEquals(
    containsNamed({ kind: "option", element: TARGET_NAMED }, TARGET_ID),
    true,
  );
});

Deno.test("containsNamed returns false for an option without the id", () => {
  assertEquals(
    containsNamed({ kind: "option", element: INT_TYPE }, TARGET_ID),
    false,
  );
});

Deno.test("containsNamed does not look through a tuple", () => {
  assertEquals(
    containsNamed(
      { kind: "tuple", elements: [TARGET_NAMED, INT_TYPE] },
      TARGET_ID,
    ),
    false,
  );
});

type RecDefinition = TypeDecl["definition"];

const recNamed = (id: `type:${string}` | `error:${string}`): Type => ({
  kind: "named",
  id,
});
const recArray = (element: Type): Type => ({ kind: "array", element });
const recField = (name: string, type: Type, optional = false): Field => ({
  name,
  type,
  optional,
});
const recRecord = (...fields: Field[]): Type => ({ kind: "record", fields });
const recUnion = (...members: Type[]): Type => ({ kind: "union", members });
const recAlias = (type: Type): RecDefinition => ({ kind: "alias", type });
const recTagged = (base: Type): RecDefinition => ({
  kind: "nominal",
  base,
  tagged: true,
});
const recIdentity = (base: Type): RecDefinition => ({ kind: "nominal", base });

function recArrays(levels: number, leaf: Type): Type {
  let type = leaf;
  for (let i = 0; i < levels; i++) type = recArray(type);
  return type;
}

function recRecords(levels: number, leaf: Type): Type {
  let type = leaf;
  for (let i = 0; i < levels; i++) type = recRecord(recField("x", type));
  return type;
}

function lowerRecFiles(
  files: Readonly<Record<string, string>>,
  name = "m",
): ModuleIR {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    ["m.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value).get(name);
  assert(lowered?.ok === true, name);
  return structuredClone(lowered.value);
}

function redefineType(
  ir: ModuleIR,
  name: string,
  definition: RecDefinition,
  opaque = false,
): ModuleIR {
  const found = ir.declarations.find((d) => d.name === name);
  assert(found?.kind === "type", name);
  return {
    ...ir,
    declarations: ir.declarations.map((d) =>
      d === found ? { ...found, definition, ...(opaque ? { opaque } : {}) } : d
    ),
  };
}

function recursionReports(ir: ModuleIR): string[] {
  const report = createReport();
  checkRecursion({ world: buildWorld(ir), report }, ir);
  return report.items().map((d) => `${d.code} ${d.message}`);
}

const refersToSelf = (index: number, id: string) =>
  `validation/002 declarations[${index}]: the type ${id} refers to itself; version 0 has no recursive types`;
const tooDeep = (index: number) =>
  `validation/002 declarations[${index}]: type nesting exceeds 1536 levels`;

const TAG_SEED = `type A = "a"
type B = "b"
type T = { tag: A, next: T[] } | { tag: B }`;

const LEAF_SEED = `type Leaf = { v: int }
type Node = { left: Tree }
type Tree = Node | Leaf`;

const OPTIONAL_SEED = `type Node = { left?: Tree }
type Other = { right?: Tree }
type Tree = Node | Other`;

Deno.test("a guarded tagged union passes, and an option beside the guard makes it recur", () => {
  const seed = lowerRecFiles({ "m.eff": TAG_SEED });
  assertEquals(recursionReports(seed), []);
  const forged = redefineType(
    seed,
    "T",
    recAlias(recUnion(
      recRecord(
        recField("tag", recNamed("type:m#A")),
        recField("next", recArray(recNamed("type:m#T"))),
      ),
      recRecord(
        recField("tag", recNamed("type:m#B")),
        recField("opt", { kind: "option", element: INT_TYPE }),
      ),
    )),
  );
  assertEquals(recursionReports(forged), [refersToSelf(2, "type:m#T")]);
});

Deno.test("a union whose members all reach the group gives no base case", () => {
  const seed = lowerRecFiles({ "m.eff": OPTIONAL_SEED });
  assertEquals(recursionReports(seed), []);
  const required = (name: string) =>
    recTagged(recRecord(recField(name, recNamed("type:m#Tree"))));
  const forged = redefineType(
    redefineType(seed, "Node", required("left")),
    "Other",
    required("right"),
  );
  assertEquals(recursionReports(forged), [
    refersToSelf(0, "type:m#Node"),
    refersToSelf(2, "type:m#Tree"),
  ]);
});

Deno.test("a union member that is no name and no mention of the group is a base case", () => {
  const seed = lowerRecFiles({ "m.eff": LEAF_SEED });
  assertEquals(recursionReports(seed), []);
  const forged = redefineType(
    seed,
    "Tree",
    recAlias(recUnion(recNamed("type:m#Node"), INT_TYPE)),
  );
  assertEquals(recursionReports(forged), []);
});

Deno.test("optional fields and plain fields guard a union of records that all reach the group", () => {
  const ir = lowerRecFiles({
    "m.eff": `type Node = { next?: Tree, v: int }
type Other = { next?: Tree }
type Tree = Node | Other`,
  });
  assertEquals(recursionReports(ir), []);
});

Deno.test("a mention nested 1536 levels deep still counts as a mention", () => {
  const seed = lowerRecFiles({ "m.eff": LEAF_SEED });
  const forged = (levels: number) =>
    redefineType(
      seed,
      "Tree",
      recAlias(
        recUnion(
          recNamed("type:m#Node"),
          recArrays(levels, recNamed("type:m#Node")),
        ),
      ),
    );
  assertEquals(recursionReports(forged(1535)), [
    refersToSelf(1, "type:m#Node"),
  ]);
  assertEquals(recursionReports(forged(1536)), [
    refersToSelf(1, "type:m#Node"),
    tooDeep(2),
  ]);
});

Deno.test("a required edge at depth 1536 closes the cycle, and one at 1537 does not", () => {
  const seed = lowerRecFiles({ "m.eff": LEAF_SEED });
  const forged = (levels: number) =>
    redefineType(
      redefineType(seed, "Tree", recAlias(recNamed("type:m#Node"))),
      "Node",
      recTagged(recRecords(levels, recNamed("type:m#Tree"))),
    );
  assertEquals(recursionReports(forged(1535)), [
    refersToSelf(1, "type:m#Node"),
  ]);
  assertEquals(recursionReports(forged(1536)), [
    refersToSelf(1, "type:m#Node"),
  ]);
  assertEquals(recursionReports(forged(1537)), []);
});

Deno.test("a guarded edge at depth 1536 still joins the data group", () => {
  const seed = lowerRecFiles({
    "m.eff": `type Leaf = { v: int }
type Node = { left: A }
type A = Node[]
type Tree = Node | Leaf`,
  });
  assertEquals(recursionReports(seed), []);
  const forged = (levels: number) =>
    redefineType(
      seed,
      "A",
      recIdentity(recArrays(levels, recNamed("type:m#Node"))),
    );
  assertEquals(recursionReports(forged(1535)), []);
  assertEquals(recursionReports(forged(1536)), []);
  assertEquals(recursionReports(forged(1537)), [tooDeep(2)]);
});

Deno.test("a cycle through an error is reported at the error", () => {
  const seed = lowerRecFiles({
    "m.eff": `error E = { t: T }\ntype T = { n: int }`,
  });
  assertEquals(recursionReports(seed), []);
  const forged = redefineType(
    seed,
    "T",
    recIdentity(recRecord(recField("e", recNamed("error:m#E")))),
  );
  assertEquals(recursionReports(forged), [refersToSelf(0, "error:m#E")]);
});

Deno.test("an opaque type that holds itself under an array is still a cycle", () => {
  const seed = lowerRecFiles({ "m.eff": "type H = { n: int }" });
  assertEquals(recursionReports(seed), []);
  const body = recRecord(recField("kids", recArray(recNamed("type:m#H"))));
  assertEquals(
    recursionReports(redefineType(seed, "H", recIdentity(body))),
    [],
  );
  assertEquals(
    recursionReports(redefineType(seed, "H", recIdentity(body), true)),
    [refersToSelf(0, "type:m#H")],
  );
});

Deno.test("a cycle among imported types is left to the module that declares it", () => {
  const seed = lowerRecFiles({
    "lib.eff": "export type I = int\n",
    "m.eff": 'import { I } from "./lib.eff"\nexport type T = I\n',
  });
  assertEquals(recursionReports(seed), []);
  const [lib] = seed.imports;
  const [imported] = lib.types;
  const forged: ModuleIR = {
    ...seed,
    imports: [{
      ...lib,
      types: [{
        ...imported,
        definition: recIdentity(recNamed("type:lib#I")),
      }],
    }],
  };
  assertEquals(recursionReports(forged), []);
});

Deno.test("a type that holds itself in two fields gives one report", () => {
  const seed = lowerRecFiles({ "m.eff": "type T = { n: int }" });
  const forged = redefineType(
    seed,
    "T",
    recIdentity(recRecord(
      recField("a", recNamed("type:m#T")),
      recField("b", recNamed("type:m#T")),
    )),
  );
  assertEquals(recursionReports(forged), [refersToSelf(0, "type:m#T")]);
});

Deno.test("PRU3-5: recursive tagged data group with unknown field is rejected by checker", () => {
  const diags = diagnosticsOf(`
type Leaf = { value: int }
type Branch = { children: Tree[], raw: unknown }
type Tree = Leaf | Branch
`);
  assert(
    diags.some((d) => d.startsWith("declaration/007")),
    `expected declaration/007, got ${JSON.stringify(diags)}`,
  );
});
