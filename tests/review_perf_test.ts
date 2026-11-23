// Regression tests for Wave 3 unit CRU10: per-invocation memoization in
// `assignable` (checker & validator) and `same` (validator), two-pointer
// `isSubset`, hoisted `kindName`, pre-grouped diagnostics in `Program.check`,
// and Schwartzian-transform `$sort`.

import { assert, assertEquals } from "@std/assert";
import type {
  CapabilityId,
  ErrorId,
  Field,
  Type,
  TypeId,
} from "../src/core/ir.ts";
import {
  checkProject,
  lowerProject,
  memoryHost,
  Program,
  type TypeRef,
} from "../src/core/frontend.ts";
import { emitProject } from "../src/core/typescript.ts";
import { MAX_DEPTH, TypeTable } from "../src/core/types.ts";
import { fits, same, type TypeEnv } from "../src/core/validate/typing.ts";
import { MAX_DEPTH as VALIDATOR_MAX_DEPTH } from "../src/core/validate/type_children.ts";
import { kindName, SyntaxKind } from "../src/core/syntax.ts";

const ALIAS_ID = "type:m#Alias" as TypeId;
const DEEP_SCHEMA_ID = "type:m#DeepSchema" as TypeId;
const A1_ID = "type:m#A1" as TypeId;
const A2_ID = "type:m#A2" as TypeId;

const INT_IR: Type = { kind: "primitive", name: "int" };
const NUMBER_IR: Type = { kind: "primitive", name: "number" };
const STRING_IR: Type = { kind: "primitive", name: "string" };
const BOOLEAN_IR: Type = { kind: "primitive", name: "boolean" };
const ALIAS_IR: Type = { kind: "named", id: ALIAS_ID };

function baseEnv(
  extraAliases: readonly (readonly [string, Type])[] = [],
): TypeEnv {
  return {
    module: "m",
    aliases: new Map<string, Type>([
      [ALIAS_ID, INT_IR],
      ...extraAliases,
    ]),
    identities: new Set<string>(),
    opaqueBases: new Map<string, Type>(),
    taggedRecords: new Map(),
    errors: new Map<string, readonly Field[]>(),
    opaque: new Set<string>(),
    sealed: new Set<string>(),
  };
}

function tableNestedSchema(
  table: TypeTable,
  depth: number,
  leaf: TypeRef,
): TypeRef {
  let current = leaf;
  for (let i = 0; i < depth; i++) {
    current = table.schema(current, current, [], [], {});
  }
  return current;
}

function tableNestedRef(
  table: TypeTable,
  depth: number,
  leaf: TypeRef,
): TypeRef {
  let current = leaf;
  for (let i = 0; i < depth; i++) {
    current = table.ref(current);
  }
  return current;
}

function tableNestedArray(
  table: TypeTable,
  depth: number,
  leaf: TypeRef,
): TypeRef {
  let current = leaf;
  for (let i = 0; i < depth; i++) {
    current = table.array(current);
  }
  return current;
}

function irNestedSchema(depth: number, leaf: Type): Type {
  let current = leaf;
  for (let i = 0; i < depth; i++) {
    current = {
      kind: "schema",
      decoded: current,
      encoded: current,
      decodeRequirements: [],
      encodeRequirements: [],
    };
  }
  return current;
}

function irNestedRef(depth: number, leaf: Type): Type {
  let current = leaf;
  for (let i = 0; i < depth; i++) {
    current = { kind: "ref", element: current };
  }
  return current;
}

function irNestedArray(depth: number, leaf: Type): Type {
  let current = leaf;
  for (let i = 0; i < depth; i++) {
    current = { kind: "array", element: current };
  }
  return current;
}

function irNestedUnion(depth: number, leaf: Type): Type {
  let current = leaf;
  for (let i = 0; i < depth; i++) {
    current = { kind: "union", members: [current] };
  }
  return current;
}

// ------------------------------------------------ TypeTable memoization

Deno.test("TypeTable: depth-15 Schema and depth-30 Ref assignability (matching and mismatching)", () => {
  const table = TypeTable();
  table.defineAlias(ALIAS_ID, table.int, false);
  const alias = table.named(ALIAS_ID);

  const schemaInt = tableNestedSchema(table, 15, table.int);
  const schemaAlias = tableNestedSchema(table, 15, alias);
  const schemaString = tableNestedSchema(table, 15, table.string);
  const schemaNumber = tableNestedSchema(table, 15, table.number);

  assertEquals(table.isAssignable(schemaInt, schemaAlias), true);
  assertEquals(table.isAssignableIn("m", schemaAlias, schemaInt), true);
  assertEquals(table.isAssignable(schemaInt, schemaString), false);
  assertEquals(table.isAssignableIn("m", schemaString, schemaInt), false);
  assertEquals(table.isAssignable(schemaInt, schemaNumber), false);

  const refInt = tableNestedRef(table, 30, table.int);
  const refAlias = tableNestedRef(table, 30, alias);
  const refString = tableNestedRef(table, 30, table.string);
  const refNumber = tableNestedRef(table, 30, table.number);

  assertEquals(table.isAssignable(refInt, refAlias), true);
  assertEquals(table.isAssignableIn("m", refAlias, refInt), true);
  assertEquals(table.isAssignable(refInt, refString), false);
  assertEquals(table.isAssignableIn("m", refString, refInt), false);
  assertEquals(table.isAssignable(refInt, refNumber), false);
});

Deno.test("TypeTable: memoization preserves exact MAX_DEPTH boundaries and asymmetric DAG soundness", () => {
  const table = TypeTable();
  table.defineAlias(ALIAS_ID, table.int, false);
  const alias = table.named(ALIAS_ID);

  // Pair (p, q): p = int[][], q = Alias[][]. Comparing (p, q) takes height 2
  // (array -> array -> int vs Alias; unfolding Alias -> int hits s === t).
  const p = tableNestedArray(table, 2, table.int);
  const q = tableNestedArray(table, 2, alias);

  // 1. Depth-limited false on arm 1 (A1) must not poison shallow arm 2 (A2).
  // At depth = 0 -> union arm A1 at depth 1 -> alias unfold at depth 2 ->
  // record at depth 3 -> field `a` unwraps MAX_DEPTH - 4 arrays -> (p, q) is
  // reached at depth MAX_DEPTH - 1, where (int, Alias) sits at MAX_DEPTH + 1
  // and fails due to MAX_DEPTH. Arm A2 succeeds on field `a` (same ref) and
  // compares (p, q) at depth 3, where it fits.
  const deepP = tableNestedArray(table, MAX_DEPTH - 4, p);
  const deepQ = tableNestedArray(table, MAX_DEPTH - 4, q);
  const source = table.record([
    { name: "a", type: deepP, optional: false },
    { name: "b", type: p, optional: false },
  ]);
  table.defineAlias(
    A1_ID,
    table.record([
      { name: "a", type: deepQ, optional: false },
      { name: "b", type: q, optional: false },
    ]),
    false,
  );
  table.defineAlias(
    A2_ID,
    table.record([
      { name: "a", type: deepP, optional: false },
      { name: "b", type: q, optional: false },
    ]),
    false,
  );
  assertEquals(
    table.isAssignable(
      source,
      table.union([table.named(A1_ID), table.named(A2_ID)]),
    ),
    true,
  );

  // 2. Cached true height must still respect MAX_DEPTH on a deeper branch.
  // Field `a` compares (p, q) at depth 1 and caches height 2 (int vs Alias at
  // depth 3; Alias unfolds to int === int). Field `b` then reaches (p, q) at
  // depth 1 + pad:
  // - pad = MAX_DEPTH - 3 -> depth + height = MAX_DEPTH -> fits (true)
  // - pad = MAX_DEPTH - 2 -> depth + height = MAX_DEPTH + 1 -> fails (false)
  const exactFitSource = table.record([
    { name: "a", type: p, optional: false },
    {
      name: "b",
      type: tableNestedArray(table, MAX_DEPTH - 3, p),
      optional: false,
    },
  ]);
  const exactFitTarget = table.record([
    { name: "a", type: q, optional: false },
    {
      name: "b",
      type: tableNestedArray(table, MAX_DEPTH - 3, q),
      optional: false,
    },
  ]);
  assertEquals(table.isAssignable(exactFitSource, exactFitTarget), true);

  const tooDeepSource = table.record([
    { name: "a", type: p, optional: false },
    {
      name: "b",
      type: tableNestedArray(table, MAX_DEPTH - 2, p),
      optional: false,
    },
  ]);
  const tooDeepTarget = table.record([
    { name: "a", type: q, optional: false },
    {
      name: "b",
      type: tableNestedArray(table, MAX_DEPTH - 2, q),
      optional: false,
    },
  ]);
  assertEquals(table.isAssignable(tooDeepSource, tooDeepTarget), false);

  // Nested Schema positioned exactly at MAX_DEPTH so every memoized level sits
  // on `depth + cached === MAX_DEPTH` (and one level deeper rejects).
  const deepSchemaInt = tableNestedSchema(table, 15, table.int);
  const deepSchemaAlias = tableNestedSchema(table, 15, alias);
  assertEquals(
    table.isAssignable(
      tableNestedArray(table, MAX_DEPTH - 15, deepSchemaInt),
      tableNestedArray(table, MAX_DEPTH - 15, deepSchemaAlias),
    ),
    true,
  );
  assertEquals(
    table.isAssignable(
      tableNestedArray(table, MAX_DEPTH - 14, deepSchemaInt),
      tableNestedArray(table, MAX_DEPTH - 14, deepSchemaAlias),
    ),
    false,
  );

  // 3. Repeated unconditional false hits the negative cache and returns false.
  const badSource = table.record([
    { name: "a", type: table.array(table.int), optional: false },
    { name: "b", type: table.string, optional: false },
  ]);
  const badArm1 = table.record([
    { name: "a", type: table.array(table.boolean), optional: false },
    { name: "b", type: table.int, optional: false },
  ]);
  const badArm2 = table.record([
    { name: "a", type: table.array(table.boolean), optional: false },
    { name: "b", type: table.string, optional: false },
  ]);
  assertEquals(
    table.isAssignable(badSource, table.union([badArm1, badArm2])),
    false,
  );
});

// ------------------------------------------------ Validator memoization

Deno.test("validate/typing: depth-15 Schema and depth-30 Ref in fits and same (matching and mismatching)", () => {
  const schemaInt = irNestedSchema(15, INT_IR);
  const schemaAlias = irNestedSchema(15, ALIAS_IR);
  const schemaString = irNestedSchema(15, STRING_IR);
  const schemaNumber = irNestedSchema(15, NUMBER_IR);
  const env = baseEnv([[DEEP_SCHEMA_ID, schemaInt]]);

  assertEquals(fits(env, schemaInt, schemaAlias), true);
  assertEquals(fits(env, schemaAlias, schemaInt), true);
  assertEquals(fits(env, schemaInt, schemaString), false);
  assertEquals(fits(env, schemaString, schemaInt), false);
  assertEquals(fits(env, schemaInt, schemaNumber), false);

  assertEquals(same(env, schemaInt, schemaAlias), true);
  assertEquals(same(env, schemaAlias, schemaInt), true);
  assertEquals(same(env, schemaInt, schemaString), false);
  assertEquals(same(env, schemaInt, schemaNumber), false);

  // Self-comparison of a transparent alias wrapping depth-15 Schema exercises
  // memoization with a non-empty `seen` set.
  const deepNamed: Type = { kind: "named", id: DEEP_SCHEMA_ID };
  assertEquals(same(env, deepNamed, deepNamed), true);

  const refInt = irNestedRef(30, INT_IR);
  const refAlias = irNestedRef(30, ALIAS_IR);
  const refString = irNestedRef(30, STRING_IR);
  const refNumber = irNestedRef(30, NUMBER_IR);

  assertEquals(fits(env, refInt, refAlias), true);
  assertEquals(fits(env, refAlias, refInt), true);
  assertEquals(fits(env, refInt, refString), false);
  assertEquals(fits(env, refString, refInt), false);
  assertEquals(fits(env, refInt, refNumber), false);

  assertEquals(same(env, refInt, refAlias), true);
  assertEquals(same(env, refInt, refString), false);
  assertEquals(same(env, refInt, refNumber), false);
});

Deno.test("validate/typing: memoization preserves exact MAX_DEPTH boundaries and asymmetric DAG soundness", () => {
  const p = irNestedArray(2, INT_IR);
  const q = irNestedArray(2, ALIAS_IR);
  // In validator `fits`/`same`, (p, q) has height 3:
  // depth d: p vs q -> d+1: array -> d+2: int vs Alias -> d+3: int vs int.
  const deepP = irNestedArray(VALIDATOR_MAX_DEPTH - 5, p);
  const deepQ = irNestedArray(VALIDATOR_MAX_DEPTH - 5, q);

  const a1Body: Type = {
    kind: "record",
    fields: [
      { name: "a", type: deepQ, optional: false },
      { name: "b", type: q, optional: false },
    ],
  };
  const a2Body: Type = {
    kind: "record",
    fields: [
      { name: "a", type: deepP, optional: false },
      { name: "b", type: q, optional: false },
    ],
  };
  const env = baseEnv([
    [A1_ID, a1Body],
    [A2_ID, a2Body],
  ]);

  // 1. Asymmetric DAG: arm A1 reaches (p, q) at depth MAX_DEPTH - 2 (needs +3
  // -> MAX_DEPTH + 1 -> fails due to depth limit). Arm A2 reaches (p, q) at
  // depth 3 and must succeed (depth-limited false must not poison cache).
  const source: Type = {
    kind: "record",
    fields: [
      { name: "a", type: deepP, optional: false },
      { name: "b", type: p, optional: false },
    ],
  };
  const targetUnion: Type = {
    kind: "union",
    members: [
      { kind: "named", id: A1_ID },
      { kind: "named", id: A2_ID },
    ],
  };
  assertEquals(fits(env, source, targetUnion), true);

  // 2. Exact MAX_DEPTH boundary on cached true height for both `fits` and `same`.
  // Field `a` caches (p, q) with height 3. Field `b` reaches (p, q) at 1 + pad:
  // - pad = MAX_DEPTH - 4 -> 1 + (MAX_DEPTH - 4) + 3 = MAX_DEPTH -> true
  // - pad = MAX_DEPTH - 3 -> 1 + (MAX_DEPTH - 3) + 3 = MAX_DEPTH + 1 -> false
  const exactLeft: Type = {
    kind: "record",
    fields: [
      { name: "a", type: p, optional: false },
      {
        name: "b",
        type: irNestedArray(VALIDATOR_MAX_DEPTH - 4, p),
        optional: false,
      },
    ],
  };
  const exactRight: Type = {
    kind: "record",
    fields: [
      { name: "a", type: q, optional: false },
      {
        name: "b",
        type: irNestedArray(VALIDATOR_MAX_DEPTH - 4, q),
        optional: false,
      },
    ],
  };
  assertEquals(fits(env, exactLeft, exactRight), true);
  assertEquals(same(env, exactLeft, exactRight), true);

  const overLeft: Type = {
    kind: "record",
    fields: [
      { name: "a", type: p, optional: false },
      {
        name: "b",
        type: irNestedArray(VALIDATOR_MAX_DEPTH - 3, p),
        optional: false,
      },
    ],
  };
  const overRight: Type = {
    kind: "record",
    fields: [
      { name: "a", type: q, optional: false },
      {
        name: "b",
        type: irNestedArray(VALIDATOR_MAX_DEPTH - 3, q),
        optional: false,
      },
    ],
  };
  assertEquals(fits(env, overLeft, overRight), false);
  assertEquals(same(env, overLeft, overRight), false);

  // Nested Schema positioned exactly at MAX_DEPTH so every memoized level sits
  // on `depth + cached === MAX_DEPTH` (and one level deeper rejects).
  const deepSchemaInt = irNestedSchema(15, INT_IR);
  const deepSchemaAlias = irNestedSchema(15, ALIAS_IR);
  assertEquals(
    fits(
      env,
      irNestedArray(VALIDATOR_MAX_DEPTH - 16, deepSchemaInt),
      irNestedArray(VALIDATOR_MAX_DEPTH - 16, deepSchemaAlias),
    ),
    true,
  );
  assertEquals(
    fits(
      env,
      irNestedArray(VALIDATOR_MAX_DEPTH - 15, deepSchemaInt),
      irNestedArray(VALIDATOR_MAX_DEPTH - 15, deepSchemaAlias),
    ),
    false,
  );
  assertEquals(
    same(
      env,
      irNestedArray(VALIDATOR_MAX_DEPTH - 16, deepSchemaInt),
      irNestedArray(VALIDATOR_MAX_DEPTH - 16, deepSchemaAlias),
    ),
    true,
  );
  assertEquals(
    same(
      env,
      irNestedArray(VALIDATOR_MAX_DEPTH - 15, deepSchemaInt),
      irNestedArray(VALIDATOR_MAX_DEPTH - 15, deepSchemaAlias),
    ),
    false,
  );

  // 3. Repeated unconditional false hits negative cache in `fits` and `same`.
  const badLeft: Type = { kind: "array", element: INT_IR };
  const badRight: Type = { kind: "array", element: BOOLEAN_IR };
  assertEquals(
    fits(
      env,
      {
        kind: "record",
        fields: [
          { name: "a", type: badLeft, optional: false },
          { name: "b", type: STRING_IR, optional: false },
        ],
      },
      {
        kind: "union",
        members: [
          {
            kind: "record",
            fields: [
              { name: "a", type: badRight, optional: false },
              { name: "b", type: INT_IR, optional: false },
            ],
          },
          {
            kind: "record",
            fields: [
              { name: "a", type: badRight, optional: false },
              { name: "b", type: STRING_IR, optional: false },
            ],
          },
        ],
      },
    ),
    false,
  );
  assertEquals(
    same(
      env,
      { kind: "union", members: [badLeft, STRING_IR] },
      { kind: "union", members: [badRight, STRING_IR] },
    ),
    false,
  );

  // 4. `sameUnionMembers` respects exact MAX_DEPTH boundary.
  assertEquals(
    same(
      env,
      irNestedUnion(VALIDATOR_MAX_DEPTH, INT_IR),
      irNestedUnion(VALIDATOR_MAX_DEPTH, INT_IR),
    ),
    true,
  );
  assertEquals(
    same(
      env,
      irNestedUnion(VALIDATOR_MAX_DEPTH + 1, INT_IR),
      irNestedUnion(VALIDATOR_MAX_DEPTH + 1, INT_IR),
    ),
    false,
  );
});

// ------------------------------------------------ Two-pointer isSubset

Deno.test("TypeTable: two-pointer isSubset handles all set relations", () => {
  const table = TypeTable();
  const err = (name: string) => `error:m#${name}` as ErrorId;
  const cap = (name: string) => `cap:m#${name}` as CapabilityId;
  const eff = (errs: readonly string[], caps: readonly string[] = []) =>
    table.effect(table.int, errs.map(err), caps.map(cap));

  // Empty cases
  assertEquals(table.isAssignable(eff([]), eff([])), true);
  assertEquals(table.isAssignable(eff([]), eff(["A", "B"])), true);
  assertEquals(table.isAssignable(eff(["A"]), eff([])), false);

  // Equal sets and duplicates/unsorted normalization
  assertEquals(table.isAssignable(eff(["A", "B"]), eff(["A", "B"])), true);
  assertEquals(
    table.isAssignable(eff(["B", "A", "B"]), eff(["C", "B", "A"])),
    true,
  );

  // Strict subsets with gaps (first, middle, last)
  assertEquals(
    table.isAssignable(eff(["A", "D"]), eff(["A", "B", "C", "D", "E"])),
    true,
  );
  assertEquals(
    table.isAssignable(eff(["E"]), eff(["A", "B", "C", "D", "E"])),
    true,
  );

  // Non-subsets: early exit (`small[i] < item`), tail overflow (`small[i] > all`),
  // length check (`small.length > large.length`), and disjoint in both orders
  assertEquals(table.isAssignable(eff(["A", "B"]), eff(["A", "C"])), false);
  assertEquals(table.isAssignable(eff(["A", "Z"]), eff(["A", "C"])), false);
  assertEquals(
    table.isAssignable(eff(["A", "B", "C"]), eff(["A", "B"])),
    false,
  );
  assertEquals(table.isAssignable(eff(["A", "B"]), eff(["C", "D"])), false);
  assertEquals(table.isAssignable(eff(["C", "D"]), eff(["A", "B"])), false);

  // Capability requirements use the same `isSubset` helper.
  assertEquals(
    table.isAssignable(eff([], ["Db", "Log"]), eff([], ["Auth", "Db", "Log"])),
    true,
  );
  assertEquals(
    table.isAssignable(eff([], ["Db", "Mail"]), eff([], ["Auth", "Db", "Log"])),
    false,
  );
});

// ------------------------------------------------ Hoisted kindName

Deno.test("syntax: hoisted kindName returns the exact name for every SyntaxKind and fallback for unknown", () => {
  const entries = Object.entries(SyntaxKind);
  assertEquals(entries.length, 74);
  for (const [name, value] of entries) {
    assertEquals(kindName(value), name);
  }
  assertEquals(kindName(999 as SyntaxKind), "Kind999");
  assertEquals(kindName(-1 as SyntaxKind), "Kind-1");
});

// ------------------------------------------------ db.ts pre-grouped diagnostics

Deno.test("Program.update: pre-grouped analysis diagnostics match fresh checks across multi-file edits", () => {
  const files: Record<string, string> = {
    "effektive.json": "{}",
    "a.eff":
      'import { missing1 } from "./nope1"\nimport { missing2 } from "./nope2"\ntype Int = int\nexport const ok: Int = 1\n',
    "b.eff":
      'import { ghost } from "./missing"\nexport type Int = int\nexport const value: Int = 1\n',
    "c.eff":
      'import { Int, value } from "./b.eff"\nexport const use = (): Int => value\n',
    "d.eff": "type Int = int\nexport const clean: Int = 42\n",
  };
  const program = Program("");

  const checkEqual = (
    set: Readonly<Record<string, string>>,
  ) => {
    Object.assign(files, set);
    const updated = program.update({ set });
    assert(updated.ok, JSON.stringify(updated));
    const entries = Object.keys(files).filter((p) => p.endsWith(".eff")).sort();
    const fresh = checkProject(memoryHost(files), "", entries);
    assert(fresh.ok, JSON.stringify(fresh));
    assertEquals(updated.value.diagnostics, fresh.value.diagnostics);
    return updated.value;
  };

  // Cold check: analysis diagnostics from a.eff (2) and b.eff (1).
  const rev0 = checkEqual(files);
  assertEquals(
    rev0.diagnostics.map((d) => d.span.source),
    ["a.eff", "a.eff", "b.eff"],
  );

  // Edit a.eff to have 1 analysis diagnostic: only `a` rechecks; `b`, `c`, `d` reuse memo.
  const rev1 = checkEqual({
    "a.eff":
      'import { missing1 } from "./nope1"\ntype Int = int\nexport const ok: Int = 1\n',
  });
  assertEquals(rev1.rechecked, ["a"]);
  assertEquals(
    rev1.diagnostics.map((d) => d.span.source),
    ["a.eff", "b.eff"],
  );

  // Fix b.eff without changing its exported interface: only `b` rechecks;
  // `a`, `c`, and `d` reuse memo (early cutoff).
  const rev2 = checkEqual({
    "b.eff": "export type Int = int\nexport const value: Int = 7\n",
  });
  assertEquals(rev2.rechecked, ["b"]);
  assertEquals(rev2.diagnostics.map((d) => d.span.source), ["a.eff"]);

  // Change b.eff's exported interface: `b` and importer `c` recheck; `a` and `d` reuse memo.
  const rev3 = checkEqual({
    "b.eff": "export type Int = number\nexport const value: Int = 7\n",
  });
  assertEquals([...rev3.rechecked].sort(), ["b", "c"]);
  assertEquals(rev3.diagnostics.map((d) => d.span.source), ["a.eff"]);
});

// ------------------------------------------------ $sort Schwartzian transform

Deno.test("emit: $sort uses Schwartzian transform with fast path for plain sort", () => {
  const source = `type Int = int
type Text = string
type Ints = Int[]
type Row = { k: Int, tag: Text }
type Rows = Row[]
export const plain = (xs: Ints): Ints => sort(xs)
export const keyed = (rows: Rows): Rows => sort(rows, (r) => r.k)
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "sort.eff": source }),
    "",
    ["sort.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered, {
    config: checked.value.analysis.project.config,
  });
  const out = emitted.get("sort");
  assert(out !== undefined && out.ok, JSON.stringify(out));
  const expectedHelper =
    `function $sort<T extends number | string>(xs: ReadonlyArray<T>): T[];
function $sort<T, K extends number | string>(
  xs: ReadonlyArray<T>,
  key: (x: T) => K,
): T[];
function $sort<T, K extends number | string>(
  xs: ReadonlyArray<T>,
  key?: (x: T) => K,
): T[] {
  const compare = (x: K, y: K): number => {
    if (x < y) return -1;
    if (x > y) return 1;
    if (x === y || (x !== x && y !== y)) return 0;
    return x !== x ? 1 : -1;
  };
  if (key === undefined) {
    return [...xs].sort(compare as unknown as (a: T, b: T) => number);
  }
  const pairs = xs.map((value) => [value, key(value)] as const);
  pairs.sort((a, b) => compare(a[1], b[1]));
  return pairs.map((pair) => pair[0]);
}`;
  assert(
    out.value.text.includes(expectedHelper),
    `emitted text did not contain expected $sort helper:\n${out.value.text}`,
  );
});
