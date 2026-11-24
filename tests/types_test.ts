import { TypeDepthMemo } from "../src/core/types.ts";
// Tests for the type intern table and the compatibility rules.

import {
  assert,
  assertEquals,
  assertNotEquals,
  assertStrictEquals,
} from "@std/assert";
import {
  type CapabilityId,
  DURATION_ID,
  type ErrorId,
  INSTANT_ID,
  SCHEMA_ERROR_ID,
  SCHEMA_ISSUE_ID,
  TIMEOUT_ERROR_ID,
  type Type,
  type TypeId,
} from "../src/core/ir.ts";
import {
  fits,
  INT as VALIDATOR_INT,
  same,
  STRING as VALIDATOR_STRING,
  type TypeEnv,
} from "../src/core/validate/typing.ts";
import type { Predicate } from "../src/core/predicates.ts";
import {
  containsDeferredType,
  containsUnknownPredicateInput,
  MAX_DEPTH,
  TypeTable,
} from "../src/core/types.ts";
import type { TypeRef } from "../src/core/frontend.ts";
import { canonicalJson } from "../src/core/content_id.ts";
import { guardedRecord } from "../src/core/recursion_guard.ts";
import { loadGraph, typeFromIr, typeToIr } from "../src/core/type_ir.ts";
import { showType, showTypes } from "../src/core/type_show.ts";

const USER = "type:m#User" as TypeId;
const ID_A = "type:m#IdA" as TypeId;
const ID_B = "type:m#IdB" as TypeId;
const MISSING = "error:m#Missing" as ErrorId;
const OTHER_FAIL = "error:m#Other" as ErrorId;

function fresh(): TypeTable {
  return TypeTable();
}

Deno.test("forks share interned nodes and preserve builtin references", () => {
  const original = fresh();
  const before = original.record([field("id", original.int)]);
  const fork = original.fork();
  const sibling = original.fork();
  const builtins = [
    "error",
    "string",
    "boolean",
    "int",
    "number",
    "unit",
    "never",
    "unknown",
  ] as const;
  for (const table of [fork, sibling]) {
    assertEquals(table.size(), original.size());
    for (const name of builtins) {
      assertStrictEquals(table[name], original[name]);
      assertStrictEquals(
        table.node(table[name]),
        original.node(original[name]),
      );
    }
    for (const id of [DURATION_ID, INSTANT_ID]) {
      assertEquals(table.identityBaseOf(id), table.int);
      assert(table.isIdentity(id));
    }
    for (const id of [SCHEMA_ERROR_ID, SCHEMA_ISSUE_ID, TIMEOUT_ERROR_ID]) {
      assertEquals(table.errorRecordOf(id), original.errorRecordOf(id));
      assert(table.isDefined(id));
    }
    assertStrictEquals(table.record([field("id", table.int)]), before);
  }
  const startSize = original.size();
  const additions = [
    original.literal("z"),
    fork.literal("a"),
    sibling.literal("m"),
  ];
  for (const table of [original, fork, sibling]) {
    assertEquals(table.size(), startSize + additions.length);
    for (const [index, value] of ["z", "a", "m"].entries()) {
      assertStrictEquals(table.literal(value), additions[index]);
      assertStrictEquals(
        table.node(additions[index]),
        original.node(additions[index]),
      );
    }
  }
  const union = original.union(additions);
  for (const table of [original, fork, sibling]) {
    assertStrictEquals(table.union([...additions].reverse()), union);
    assertEquals(typeToIr(table, union), {
      kind: "union",
      members: ["a", "m", "z"].map((value) => ({
        kind: "literal" as const,
        value,
      })),
    });
    assertEquals(table.size(), original.size());
  }
});

Deno.test("forks keep independent definitions after writes to each table", () => {
  const original = fresh();
  const opaque = "type:m#ForkOpaque" as TypeId;
  const recursive = "type:m#ForkRecursive" as TypeId;
  const read = (table: TypeTable) => ({
    alias: table.aliasOf(USER),
    unfolded: table.unfold(table.named(USER)),
    identity: table.identityBaseOf(ID_A),
    identitySealed: table.isSealed(ID_A),
    identityPredicate: table.predicateOf(ID_A),
    tagged: table.taggedRecordOf(ID_B),
    taggedId: table.taggedIdOf(table.named(ID_B)),
    taggedSealed: table.isSealed(ID_B),
    taggedPredicate: table.predicateOf(ID_B),
    opaque: table.isOpaque(opaque),
    opaqueBase: table.identityBaseOf(opaque),
    opaqueAlias: table.aliasOf(opaque),
    error: table.errorRecordOf(MISSING),
    exceedsDepth: table.exceedsDepth(
      table.named(recursive),
      2,
      TypeDepthMemo(),
    ),
  });
  const write = (
    table: TypeTable,
    body: TypeRef,
    sealed: boolean,
    predicate: Predicate | undefined,
    opaqueDefinition: boolean,
  ) => {
    const record = table.record([field("value", body)]);
    table.defineAlias(USER, body, false);
    table.defineIdentity(ID_A, body, sealed, false, predicate);
    table.defineTagged(ID_B, record, sealed, predicate);
    if (opaqueDefinition) table.defineOpaque(opaque);
    else table.defineIdentity(opaque, body, false, false, undefined);
    table.defineError(MISSING, record);
    table.defineAlias(
      recursive,
      table.array(sealed ? table.named(recursive) : body),
      sealed,
    );
    const expected = {
      alias: body,
      unfolded: body,
      identity: body,
      identitySealed: sealed,
      identityPredicate: predicate,
      tagged: record,
      taggedId: ID_B,
      taggedSealed: sealed,
      taggedPredicate: predicate,
      opaque: opaqueDefinition,
      opaqueBase: opaqueDefinition ? table.unknown : body,
      opaqueAlias: opaqueDefinition ? undefined : body,
      error: record,
      exceedsDepth: !sealed,
    };
    assertEquals(read(table), expected);
    return expected;
  };
  const inherited = write(original, original.int, true, {
    kind: "constant",
    value: true,
  }, true);
  const fork = original.fork();
  const sibling = original.fork();
  assertEquals(read(fork), inherited);
  assertEquals(read(sibling), inherited);

  const originalState = write(original, original.string, false, {
    kind: "constant",
    value: false,
  }, false);
  assertEquals(read(fork), inherited);
  assertEquals(read(sibling), inherited);

  const forkState = write(fork, fork.boolean, false, undefined, false);
  assertEquals(read(original), originalState);
  assertEquals(read(sibling), inherited);

  write(sibling, sibling.unit, true, {
    kind: "not",
    operand: { kind: "constant", value: false },
  }, false);
  assertEquals(read(original), originalState);
  assertEquals(read(fork), forkState);

  fork.defineAlias(ID_A, fork.number, false);
  fork.defineOpaque(ID_B);
  assert(!fork.isIdentity(ID_A));
  assertEquals(fork.predicateOf(ID_A), undefined);
  assertEquals(fork.taggedRecordOf(ID_B), undefined);
  assertEquals(fork.predicateOf(ID_B), undefined);
  assert(!fork.isSealed(ID_B));
  assertEquals(read(original), originalState);

  const descendant = fork.fork();
  assertEquals(read(descendant), read(fork));
  fork.defineAlias(USER, fork.never, false);
  assertEquals(descendant.aliasOf(USER), forkState.alias);
  descendant.defineAlias(USER, descendant.number, false);
  assertEquals(fork.aliasOf(USER), fork.never);
});

Deno.test("forks preserve replacements for builtin definitions", () => {
  const original = fresh();
  original.defineAlias(DURATION_ID, original.string, false);
  original.defineError(
    SCHEMA_ERROR_ID,
    original.record([field("detail", original.int)]),
  );
  const fork = original.fork();
  assertEquals(fork.aliasOf(DURATION_ID), fork.string);
  assert(!fork.isIdentity(DURATION_ID));
  assertEquals(
    fork.errorRecordOf(SCHEMA_ERROR_ID),
    original.errorRecordOf(SCHEMA_ERROR_ID),
  );
  fork.defineIdentity(DURATION_ID, fork.boolean, true, false, undefined);
  fork.defineError(SCHEMA_ERROR_ID, fork.record([]));
  assertEquals(original.aliasOf(DURATION_ID), original.string);
  assert(!original.isIdentity(DURATION_ID));
  assertNotEquals(
    fork.errorRecordOf(SCHEMA_ERROR_ID),
    original.errorRecordOf(SCHEMA_ERROR_ID),
  );
});

Deno.test("each writer replaces the whole earlier definition of a type", () => {
  const t = fresh();
  const named = t.named(USER);
  // A sealed tagged identity redefined as an alias keeps no identity metadata.
  t.defineTagged(USER, t.record([field("id", t.string)]), true, undefined);
  assert(t.isIdentity(USER) && t.isSealed(USER));
  assert(t.taggedRecordOf(USER) !== undefined);
  t.defineAlias(USER, t.int, false);
  assert(!t.isIdentity(USER));
  assert(!t.isSealed(USER));
  assertEquals(t.taggedRecordOf(USER), undefined);
  assertEquals(t.identityBaseOf(USER), undefined);
  assert(t.isAssignable(t.int, named));
  // An opaque type redefined as an identity is no longer opaque.
  t.defineOpaque(USER);
  assert(t.isOpaque(USER));
  assert(!t.isAssignable(t.int, named));
  assertEquals(t.aliasOf(USER), undefined);
  assertEquals(t.unfold(named), named);
  t.defineIdentity(USER, t.string, false, false, undefined);
  assert(!t.isOpaque(USER));
  assertEquals(t.identityBaseOf(USER), t.string);
  assertEquals(t.aliasOf(USER), t.string);
  // An identity redefined as an alias loses its base.
  t.defineAlias(USER, t.int, false);
  assertEquals(t.identityBaseOf(USER), undefined);
  assert(t.isAssignable(t.int, named));
  // A guarded alias redefined is no longer guarded.
  t.defineAlias(USER, t.array(named), true);
  assert(!t.exceedsDepth(named, 2, TypeDepthMemo()));
  t.defineAlias(USER, t.array(t.int), false);
  assert(t.exceedsDepth(named, 2, TypeDepthMemo()));
  // An opaque redefinition drops the guarded mark and the body.
  t.defineAlias(USER, t.array(named), true);
  t.defineOpaque(USER);
  assert(t.isOpaque(USER));
  assertEquals(t.aliasOf(USER), undefined);
});

function field(name: string, type: TypeRef, optional = false) {
  return { name, type, optional };
}

function pureFn(
  t: TypeTable,
  parameters: TypeRef[],
  result: TypeRef,
) {
  return t.function({
    execution: "pure",
    parameters,
    result,
    failures: [],
    requirements: [],
  });
}

function effectFn(
  t: TypeTable,
  parameters: TypeRef[],
  result: TypeRef,
  failures: ErrorId[] = [],
) {
  return t.function({
    execution: "effect",
    parameters,
    result,
    failures,
    requirements: [],
  });
}

// ------------------------------------------------------------------ interning

Deno.test("Sink leftovers are covariant and preserve legacy IR defaults", () => {
  const t = fresh();
  const legacy: Type = {
    kind: "sink",
    input: { kind: "primitive", name: "int" },
    result: { kind: "primitive", name: "unit" },
    effects: { failures: [], requirements: [] },
  };
  const omitted = typeFromIr(t, legacy);
  const explicit = typeFromIr(t, {
    ...legacy,
    leftover: { kind: "primitive", name: "never" },
  });
  assertEquals(omitted, explicit);
  assertEquals(typeToIr(t, explicit), legacy);
  const narrow = t.sink(t.number, t.unit, [], [], t.int);
  const broad = t.sink(t.int, t.unit, [], [], t.number);
  assert(t.isAssignable(narrow, broad));
  assert(!t.isAssignable(broad, narrow));
  assert(t.isAssignable(omitted, broad));
  assert(!t.isAssignable(broad, omitted));
  assertEquals(typeFromIr(t, typeToIr(t, narrow)), narrow);
  assertEquals(showType(t, narrow), "Sink<number, void, never, never, int>");
  const nested = t.sink(t.int, t.unit, [], [], t.array(t.array(t.int)));
  assert(t.exceedsDepth(nested, 3, TypeDepthMemo()));
});

Deno.test("equal structural types share one id", () => {
  const t = fresh();
  assertStrictEquals(t.array(t.int), t.array(t.int));
  assertNotEquals(t.array(t.int), t.array(t.number));
  assertStrictEquals(t.option(t.string), t.option(t.string));
  assertStrictEquals(t.tuple([t.int, t.string]), t.tuple([t.int, t.string]));
  assertNotEquals(t.tuple([t.int, t.string]), t.tuple([t.string, t.int]));
  assertStrictEquals(t.literal("a"), t.literal("a"));
  assertNotEquals(t.literal("1"), t.literal(1));
  assertStrictEquals(t.named(USER), t.named(USER));
  assertStrictEquals(t.primitive("int"), t.int);
});

Deno.test("records sort by field name, so field order does not matter", () => {
  const t = fresh();
  const a = t.record([field("b", t.int), field("a", t.string)]);
  const b = t.record([field("a", t.string), field("b", t.int)]);
  assertEquals(a, b);
  const node = t.node(a);
  assert(node.kind === "record");
  assertEquals(node.fields.map((f) => f.name), ["a", "b"]);
  const optional = t.record([
    field("a", t.string, true),
    field("b", t.int),
  ]);
  assertNotEquals(a, optional);
});

Deno.test("unions flatten, deduplicate, and sort; a one-member union is the member", () => {
  const t = fresh();
  const ab = t.union([t.literal("a"), t.literal("b")]);
  const ba = t.union([t.literal("b"), t.literal("a"), t.literal("b")]);
  assertEquals(ab, ba);
  const nested = t.union([t.union([t.literal("a")]), t.literal("b")]);
  assertEquals(nested, ab);
  const withThird = t.union([ab, t.literal("c")]);
  const node = t.node(withThird);
  assert(node.kind === "union");
  assertEquals(node.members.length, 3);
  assertEquals([...node.members], [...node.members].sort((x, y) => x - y));
  assertEquals(t.union([t.int]), t.int);
  assertEquals(t.union([t.int, t.int]), t.int);
  assertEquals(t.union([]), t.never);
});

Deno.test("a union with the error type is the error type", () => {
  const t = fresh();
  assertEquals(t.union([t.int, t.error]), t.error);
});

Deno.test("function types sort and deduplicate their sets", () => {
  const t = fresh();
  const a = t.function({
    execution: "effect",
    parameters: [t.int],
    result: t.string,
    failures: [OTHER_FAIL, MISSING, MISSING],
    requirements: ["cap:m#S.b", "cap:m#S.a"],
  });
  const b = t.function({
    execution: "effect",
    parameters: [t.int],
    result: t.string,
    failures: [MISSING, OTHER_FAIL],
    requirements: ["cap:m#S.a", "cap:m#S.b"],
  });
  assertEquals(a, b);
  const node = t.node(a);
  assert(node.kind === "function");
  assertEquals(node.failures, [MISSING, OTHER_FAIL]);
  assertEquals(node.requirements, ["cap:m#S.a", "cap:m#S.b"]);
  const pure = t.function({
    execution: "pure",
    parameters: [t.int],
    result: t.string,
    failures: [],
    requirements: [],
  });
  assertNotEquals(pure, effectFn(t, [t.int], t.string));
});

Deno.test("provider types sort what they provide", () => {
  const t = fresh();
  const a = t.provider({
    provides: ["cap:m#S.b", "cap:m#S.a"],
    execution: "effect",
    failures: [],
    requirements: [],
  });
  const b = t.provider({
    provides: ["cap:m#S.a", "cap:m#S.b"],
    execution: "effect",
    failures: [],
    requirements: [],
  });
  assertEquals(a, b);
});

// ------------------------------------------------------------------ IR conversion

Deno.test("fromIr and toIr round trip, and equal IR gives an equal ref", () => {
  const t = fresh();
  const ir: Type = {
    kind: "function",
    execution: "effect",
    parameters: [
      { kind: "array", element: { kind: "named", id: USER } },
      { kind: "option", element: { kind: "primitive", name: "int" } },
    ],
    result: {
      kind: "union",
      members: [
        { kind: "literal", value: "paid" },
        { kind: "literal", value: "pending" },
      ],
    },
    effects: { failures: [MISSING], requirements: ["cap:m#S.find"] },
  };
  const ref = typeFromIr(t, ir);
  assertEquals(canonicalJson(typeToIr(t, ref)), canonicalJson(ir));
  assertEquals(typeFromIr(t, typeToIr(t, ref)), ref);
});

Deno.test("toIr sorts union members by text, not by ref number", () => {
  const first = fresh();
  first.literal("zzz");
  const a = first.union([first.literal("b"), first.literal("a")]);
  const second = fresh();
  second.literal("a");
  const b = second.union([second.literal("b"), second.literal("a")]);
  assertEquals(
    canonicalJson(typeToIr(first, a)),
    canonicalJson(typeToIr(second, b)),
  );
});

Deno.test("the error type becomes unknown in IR", () => {
  const t = fresh();
  assertEquals(typeToIr(t, t.error), { kind: "primitive", name: "unknown" });
});

Deno.test("canonicalJson sorts object keys and keeps array order", () => {
  assertEquals(
    canonicalJson({ b: 1, a: [3, { z: 1, y: 2 }], c: undefined }),
    '{"a":[3,{"y":2,"z":1}],"b":1}',
  );
  assertEquals(canonicalJson(null), "null");
  assertEquals(canonicalJson("x"), '"x"');
});

// ------------------------------------------------------------------ compatibility

Deno.test("never fits every type, and the error type fits both ways", () => {
  const t = fresh();
  for (const target of [t.int, t.string, t.array(t.int), t.named(USER)]) {
    assert(t.isAssignable(t.never, target));
    assert(t.isAssignable(t.error, target));
    assert(t.isAssignable(target, t.error));
  }
  assert(!t.isAssignable(t.int, t.never));
});

Deno.test("int fits number, and number does not fit int", () => {
  const t = fresh();
  assert(t.isAssignable(t.int, t.number));
  assert(!t.isAssignable(t.number, t.int));
  assert(!t.isAssignable(t.int, t.string));
  assert(!t.isAssignable(t.boolean, t.int));
});

Deno.test("unknown is not a top type", () => {
  const t = fresh();
  assert(!t.isAssignable(t.int, t.unknown));
  assert(!t.isAssignable(t.unknown, t.int));
  assert(t.isAssignable(t.unknown, t.unknown));
});

Deno.test("a literal fits its primitive and a union that holds it", () => {
  const t = fresh();
  assert(t.isAssignable(t.literal("a"), t.string));
  assert(!t.isAssignable(t.literal("a"), t.int));
  assert(t.isAssignable(t.literal(true), t.boolean));
  assert(t.isAssignable(t.literal(3), t.number));
  assert(t.isAssignable(t.literal(3), t.int));
  assert(!t.isAssignable(t.literal(1.5), t.int));
  assert(!t.isAssignable(t.string, t.literal("a")));
  const status = t.union([t.literal("pending"), t.literal("paid")]);
  assert(t.isAssignable(t.literal("paid"), status));
  assert(!t.isAssignable(t.literal("late"), status));
  assert(!t.isAssignable(t.string, status));
});

Deno.test("a union source needs every member to fit; a union target needs one member", () => {
  const t = fresh();
  const small = t.union([t.literal("a"), t.literal("b")]);
  const large = t.union([t.literal("a"), t.literal("b"), t.literal("c")]);
  assert(t.isAssignable(small, large));
  assert(!t.isAssignable(large, small));
  assert(t.isAssignable(small, t.string));
  assert(
    t.isAssignable(t.union([t.int, t.string]), t.union([t.number, t.string])),
  );
  assert(!t.isAssignable(t.union([t.int, t.boolean]), t.string));
});

Deno.test("records need the same field names, optional flags, and compatible field types", () => {
  const t = fresh();
  const base = t.record([field("a", t.int), field("b", t.string)]);
  const wide = t.record([
    field("a", t.int),
    field("b", t.string),
    field("c", t.int),
  ]);
  assert(!t.isAssignable(wide, base), "no width subtyping");
  assert(!t.isAssignable(base, wide));
  const optional = t.record([
    field("a", t.int, true),
    field("b", t.string),
  ]);
  assert(!t.isAssignable(optional, base));
  assert(!t.isAssignable(base, optional));
  const renamed = t.record([field("a", t.int), field("x", t.string)]);
  assert(!t.isAssignable(renamed, base));
  const narrowFields = t.record([
    field("a", t.int),
    field("b", t.literal("x")),
  ]);
  assert(t.isAssignable(narrowFields, base));
  assert(!t.isAssignable(base, narrowFields));
  const wider = t.record([field("a", t.number), field("b", t.string)]);
  assert(t.isAssignable(base, wider));
  assert(!t.isAssignable(wider, base));
});

Deno.test("arrays, options, and tuples are covariant", () => {
  const t = fresh();
  assert(t.isAssignable(t.array(t.int), t.array(t.number)));
  assert(!t.isAssignable(t.array(t.number), t.array(t.int)));
  assert(t.isAssignable(t.option(t.int), t.option(t.number)));
  assert(t.isAssignable(t.option(t.never), t.option(t.string)));
  assert(!t.isAssignable(t.option(t.string), t.array(t.string)));
  assert(
    t.isAssignable(t.tuple([t.int, t.string]), t.tuple([t.number, t.string])),
  );
  assert(!t.isAssignable(t.tuple([t.int]), t.tuple([t.int, t.int])));
  assert(!t.isAssignable(t.tuple([t.number]), t.tuple([t.int])));
});

Deno.test("function parameters are contravariant and the result is covariant", () => {
  const t = fresh();
  const takesNumber = pureFn(t, [t.number], t.int);
  const takesInt = pureFn(t, [t.int], t.number);
  // (number) => int can stand in for (int) => number.
  assert(t.isAssignable(takesNumber, takesInt));
  assert(!t.isAssignable(takesInt, takesNumber));
  assert(
    !t.isAssignable(
      pureFn(t, [t.int], t.int),
      pureFn(t, [t.int, t.int], t.int),
    ),
  );
});

Deno.test("function effects: failures and requirements must be a subset of the target", () => {
  const t = fresh();
  const narrow = effectFn(t, [t.int], t.int, [MISSING]);
  const wide = effectFn(t, [t.int], t.int, [MISSING, OTHER_FAIL]);
  assert(t.isAssignable(narrow, wide));
  assert(!t.isAssignable(wide, narrow));
  const needs = t.function({
    execution: "effect",
    parameters: [],
    result: t.int,
    failures: [],
    requirements: ["cap:m#S.a"],
  });
  const noNeeds = effectFn(t, [], t.int);
  assert(t.isAssignable(noNeeds, needs));
  assert(!t.isAssignable(needs, noNeeds));
});

Deno.test("a pure function fits an effect target, and an effect function does not fit a pure target", () => {
  const t = fresh();
  const pure = pureFn(t, [t.int], t.int);
  const effect = effectFn(t, [t.int], t.int);
  assert(t.isAssignable(pure, effect));
  assert(!t.isAssignable(effect, pure));
  assert(t.isAssignable(pure, pure));
});

Deno.test("aliases unfold, so equal structures under different names are compatible", () => {
  const t = fresh();
  const record = t.record([field("a", t.int)]);
  t.defineAlias(USER, record, false);
  const other = "type:m#Other" as TypeId;
  t.defineAlias(other, record, false);
  assert(t.isAssignable(t.named(USER), t.named(other)));
  assert(t.isAssignable(record, t.named(USER)));
  assert(t.isAssignable(t.named(USER), record));
  assert(t.isAssignable(t.array(t.named(USER)), t.array(record)));
  assertEquals(t.unfold(t.named(USER)), record);
  const status = "type:m#Status" as TypeId;
  t.defineAlias(status, t.union([t.literal("a"), t.literal("b")]), false);
  assert(t.isAssignable(t.literal("a"), t.named(status)));
  assert(!t.isAssignable(t.string, t.named(status)));
});

Deno.test("an alias cycle that is left in the table ends with the error type", () => {
  const t = fresh();
  const a = "type:m#A" as TypeId;
  const b = "type:m#B" as TypeId;
  t.defineAlias(a, t.named(b), false);
  t.defineAlias(b, t.named(a), false);
  assertEquals(t.unfold(t.named(a)), t.error);
});

Deno.test("identities are nominal: an identity fits itself and its body, never another identity", () => {
  const t = fresh();
  t.defineIdentity(ID_A, t.string, false, false, undefined);
  t.defineIdentity(ID_B, t.string, false, false, undefined);
  const a = t.named(ID_A);
  const b = t.named(ID_B);
  assert(t.isAssignable(a, a));
  assert(!t.isAssignable(a, b));
  assert(t.isAssignable(a, t.string));
  assert(t.isAssignable(t.array(a), t.array(a)));
  assert(!t.isAssignable(t.array(a), t.array(b)));
  assert(t.isAssignable(t.array(a), t.array(t.string)));
  assert(t.isAssignable(t.option(a), t.option(t.string)));
  assert(t.isAssignable(a, t.union([a, t.int])));
  assert(t.isAssignable(a, t.union([t.string, t.int])));
  assert(!t.isAssignable(a, t.union([b, t.int])));
});

function identity(t: TypeTable, id: TypeId, body: TypeRef): TypeRef {
  t.defineIdentity(id, body, false, false, undefined);
  return t.named(id);
}

Deno.test("an alias with identity fits its body, takes unnamed values, and never mixes with another identity", () => {
  const t = fresh();
  const a = identity(t, ID_A, t.int);
  const b = identity(t, ID_B, t.int);
  const number = identity(t, USER, t.number);
  assert(t.isIdentity(ID_A));
  assertEquals(t.identityBaseOf(ID_A), t.int);
  assertEquals(t.unfoldTransparent(a), a);
  assertEquals(t.unfold(a), t.int);
  assert(t.isAssignable(a, t.int));
  assert(t.isAssignable(t.int, a));
  assert(t.isAssignable(t.literal(5), a));
  assert(!t.isAssignable(t.string, a));
  // Two different identities never mix, with equal bodies, or int into number.
  assert(!t.isAssignable(a, b));
  assert(!t.isAssignable(a, number));
  // A widened value takes no other name at that level.
  assert(t.isAssignable(t.array(a), t.array(t.int)));
  assert(t.isAssignable(t.array(t.int), t.array(a)));
  assert(!t.isAssignable(t.array(a), t.array(b)));
  // Ref and Schema positions fit in both directions.
  assert(t.isAssignable(t.ref(t.int), t.ref(a)));
  assert(t.isAssignable(t.ref(a), t.ref(t.int)));
  assert(!t.isAssignable(t.ref(a), t.ref(b)));
});

Deno.test("a union of identities takes no other name, and a literal union still fits one", () => {
  const t = fresh();
  const a = identity(t, ID_A, t.int);
  const b = identity(t, ID_B, t.int);
  const score = identity(t, USER, t.int);
  assert(!t.isAssignable(t.union([a, b]), score));
  assert(!t.isAssignable(t.union([a, t.literal(1)]), score));
  assert(!t.isAssignable(t.array(t.union([a, b])), t.array(score)));
  assert(t.isAssignable(t.union([t.literal(1), t.literal(2)]), a));
  assert(t.isAssignable(t.union([a, b]), t.int));
});

Deno.test("a sealed identity widens and takes unnamed values only in its own module", () => {
  const t = fresh();
  const id = identity(t, ID_A, t.string);
  assert(!t.isSealed(ID_A));
  t.defineIdentity(ID_A, t.string, true, false, undefined);
  assert(t.isSealed(ID_A));
  // A foreign module cannot widen the identity or give it an unnamed value.
  assert(!t.isAssignableIn("other", id, t.string));
  assert(!t.isAssignableIn("other", t.literal("x"), id));
  assert(t.isAssignableIn("m", id, t.string));
  assert(t.isAssignableIn("m", t.literal("x"), id));
  // `defineAlias` replaces the sealed identity, so nothing stays sealed.
  t.defineAlias(ID_A, t.string, false);
  assert(!t.isSealed(ID_A));
});

Deno.test("two ids with one short name show as module#Name", () => {
  const t = fresh();
  const a = identity(t, "type:a#Text" as TypeId, t.string);
  const b = identity(t, "type:b#Text" as TypeId, t.string);
  assertEquals(showTypes(t, [a, b]), ["a#Text", "b#Text"]);
  assertEquals(showTypes(t, [a, a]), ["Text", "Text"]);
  assertEquals(showTypes(t, [t.array(a), t.int]), ["Text[]", "int"]);
  assertEquals(showType(t, a), "Text");
});

Deno.test("a data type widens to its record, and the record does not fit back", () => {
  const t = fresh();
  const record = t.record([field("id", t.string)]);
  t.defineTagged(ID_A, record, false, undefined);
  t.defineTagged(ID_B, record, false, undefined);
  const a = t.named(ID_A);
  assert(t.isAssignable(a, record));
  assert(!t.isAssignable(record, a));
  assert(!t.isAssignable(a, t.named(ID_B)));
  assert(t.isAssignable(t.array(a), t.array(record)));
});

Deno.test("widening leaves invariant positions and parameters as they are", () => {
  const t = fresh();
  const record = t.record([field("id", t.string)]);
  t.defineTagged(ID_A, record, false, undefined);
  const a = t.named(ID_A);
  assert(!t.isAssignable(t.ref(a), t.ref(record)));
  assert(!t.isAssignable(t.ref(record), t.ref(a)));
  const fn = (parameter: TypeRef, result: TypeRef) =>
    pureFn(t, [parameter], result);
  assert(t.isAssignable(fn(record, record), fn(a, record)));
  assert(!t.isAssignable(fn(a, record), fn(record, record)));
  assert(t.isAssignable(fn(record, a), fn(record, record)));
});

Deno.test("an opaque type and an error do not widen", () => {
  const t = fresh();
  t.defineOpaque(ID_A);
  t.defineIdentity(ID_B, t.unknown, false, false, undefined);
  assert(!t.isAssignable(t.named(ID_A), t.unknown));
  assert(t.isAssignable(t.named(ID_B), t.unknown));
  t.defineError(MISSING, t.record([field("id", t.string)]));
  assert(!t.isAssignable(t.named(MISSING), t.unknown));
});

Deno.test("errors are nominal: two errors with equal fields are different", () => {
  const t = fresh();
  const record = t.record([field("id", t.string)]);
  t.defineError(MISSING, record);
  t.defineError(OTHER_FAIL, record);
  assert(t.isAssignable(t.named(MISSING), t.named(MISSING)));
  assert(!t.isAssignable(t.named(MISSING), t.named(OTHER_FAIL)));
  assert(!t.isAssignable(t.named(MISSING), record));
  assert(!t.isAssignable(record, t.named(MISSING)));
});

Deno.test("providers fit a provider with the same provision and no larger acquisition", () => {
  const t = fresh();
  const make = (failures: ErrorId[]) =>
    t.provider({
      provides: ["cap:m#S.a"],
      execution: "effect",
      failures,
      requirements: [],
    });
  assert(t.isAssignable(make([]), make([MISSING])));
  assert(!t.isAssignable(make([MISSING]), make([])));
  assert(!t.isAssignable(make([]), pureFn(t, [], t.int)));
});

Deno.test("show prints readable names", () => {
  const t = fresh();
  assertEquals(showType(t, t.unit), "void");
  assertEquals(
    showType(t, t.array(t.union([t.int, t.string]))).includes("[]"),
    true,
  );
  assertEquals(showType(t, t.option(t.named(USER))), "Option<User>");
  assertEquals(
    showType(t, effectFn(t, [t.int], t.string, [MISSING])),
    "(int) => string fails Missing",
  );
});

Deno.test("a pure function lifts to an effect function only at the top of a value", () => {
  const t = fresh();
  const pure = pureFn(t, [t.int], t.int);
  const effect = effectFn(t, [t.int], t.int);
  assert(t.isAssignable(pure, effect));
  assert(!t.isAssignable(pure, t.union([effect, t.string])));
  // Nested positions cannot be wrapped by the emitter.
  assert(
    !t.isAssignable(
      t.record([field("f", pure)]),
      t.record([field("f", effect)]),
    ),
  );
  assert(!t.isAssignable(t.array(pure), t.array(effect)));
  assert(!t.isAssignable(t.option(pure), t.option(effect)));
  assert(!t.isAssignable(pureFn(t, [], pure), pureFn(t, [], effect)));
  // A parameter that expects a pure callback cannot receive an effect one.
  assert(!t.isAssignable(pureFn(t, [pure], t.int), pureFn(t, [effect], t.int)));
  // Equal execution still works when nested.
  assert(t.isAssignable(t.array(effect), t.array(effect)));
});

const TAG_A = "type:m#TagA" as TypeId;
const TAG_B = "type:m#TagB" as TypeId;
const SEALED = "type:m#Sealed" as TypeId;
const TREE = "type:m#Tree" as TypeId;
const OPAQUE = "type:m#Opaque" as TypeId;

Deno.test("load defines opaque, tagged, guarded, and sealed types", () => {
  const t = fresh();
  const named = (id: TypeId): Type => ({ kind: "named", id });
  const tree = (id: TypeId): Type => ({
    kind: "record",
    fields: [{
      name: "children",
      type: { kind: "array", element: named(id) },
      optional: false,
    }],
  });
  loadGraph(t, {
    types: [
      {
        id: OPAQUE,
        opaque: true,
        definition: {
          kind: "nominal",
          base: { kind: "primitive", name: "unknown" },
        },
      },
      {
        id: TAG_A,
        definition: {
          kind: "nominal",
          base: {
            kind: "record",
            fields: [{
              name: "id",
              type: { kind: "primitive", name: "string" },
              optional: false,
            }],
          },
          tagged: true,
        },
      },
      {
        id: TAG_B,
        definition: {
          kind: "nominal",
          base: { kind: "primitive", name: "int" },
        },
      },
      {
        id: SEALED,
        definition: {
          kind: "nominal",
          base: { kind: "primitive", name: "int" },
          sealed: true,
        },
      },
      { id: USER, definition: { kind: "alias", type: tree(USER) } },
      { id: ID_A, definition: { kind: "alias", type: tree(ID_A) } },
      { id: TREE, definition: { kind: "nominal", base: tree(TREE) } },
    ],
    errors: [],
  });

  assert(t.isOpaque(OPAQUE));
  assert(t.isIdentity(OPAQUE));
  assertEquals(t.aliasOf(OPAQUE), undefined);
  assertEquals(t.identityBaseOf(OPAQUE), t.unknown);
  assert(!t.isSealed(OPAQUE));

  assert(t.isIdentity(TAG_A));
  assert(!t.isOpaque(TAG_A));
  assertEquals(t.taggedRecordOf(TAG_A), t.aliasOf(TAG_A));
  assertEquals(t.taggedIdOf(t.named(TAG_A)), TAG_A);
  assertEquals(t.identityBaseOf(TAG_A), undefined);

  assert(t.isIdentity(TAG_B));
  assertEquals(t.identityBaseOf(TAG_B), t.int);
  assertEquals(t.aliasOf(TAG_B), t.int);
  assertEquals(t.taggedRecordOf(TAG_B), undefined);
  assert(!t.isSealed(TAG_B));

  assert(t.isIdentity(SEALED));
  assert(t.isSealed(SEALED));
  assert(!t.ownsSealed("other", SEALED));
  assert(t.ownsSealed("m", SEALED));

  // A guarded alias and a guarded untagged identity are one unit of
  // recursion: they never fit each other, and their height stops at the name.
  assert(!t.isIdentity(USER));
  assert(t.isIdentity(TREE));
  assert(!t.isAssignable(t.named(USER), t.named(ID_A)));
  assert(!t.isAssignable(t.named(USER), t.named(TREE)));
  assert(!t.isAssignable(t.named(TREE), t.named(USER)));
  assert(t.isAssignable(t.named(USER), t.named(USER)));
  assert(!t.exceedsDepth(t.named(USER), 1, TypeDepthMemo()));
  assert(!t.exceedsDepth(t.named(TREE), 1, TypeDepthMemo()));
});

Deno.test("a sealed identity is found through transparent aliases", () => {
  const t = fresh();
  const middle = "type:m#Middle" as TypeId;
  const top = "type:m#Top" as TypeId;
  t.defineIdentity(SEALED, t.int, true, false, undefined);
  t.defineAlias(middle, t.named(SEALED), false);
  t.defineAlias(top, t.named(middle), false);
  assertEquals(t.sealedRootOf(t.named(top)), SEALED);
  assertEquals(t.sealedRootOf(t.named(SEALED)), SEALED);
  assertEquals(t.sealedRootOf(t.int), undefined);
  t.defineIdentity(ID_A, t.int, false, false, undefined);
  t.defineAlias(middle, t.named(ID_A), false);
  assertEquals(t.sealedRootOf(t.named(top)), undefined);
  assertEquals(t.foreignSealedOf("other", t.named(top)), undefined);
  t.defineAlias(middle, t.named(SEALED), false);
  assertEquals(t.foreignSealedOf("other", t.named(top)), SEALED);
  assertEquals(t.foreignSealedOf("m", t.named(top)), undefined);
});

const SELF = "type:m#Self" as TypeId;
const SELF_NAMED: Type = { kind: "named", id: SELF };

function literalOf(value: string): Type {
  return { kind: "literal", value };
}

function literalTag(type: Type): string | undefined {
  return type.kind === "literal" && typeof type.value === "string"
    ? type.value
    : undefined;
}

function irField(name: string, type: Type, optional = false) {
  return { name, type, optional };
}

Deno.test("guardedRecord rejects a tagged union whose member lacks the tag field", () => {
  const union: Type = {
    kind: "union",
    members: [
      {
        kind: "record",
        fields: [
          irField("kind", literalOf("a")),
          irField("next", SELF_NAMED, true),
        ],
      },
      { kind: "record", fields: [irField("other", literalOf("b"))] },
    ],
  };
  assertEquals(guardedRecord(union, SELF, literalTag), false);
});

Deno.test("guardedRecord rejects a tagged union whose member makes the tag optional", () => {
  const union: Type = {
    kind: "union",
    members: [
      {
        kind: "record",
        fields: [
          irField("kind", literalOf("a")),
          irField("next", SELF_NAMED),
        ],
      },
      { kind: "record", fields: [irField("kind", literalOf("b"), true)] },
    ],
  };
  assertEquals(guardedRecord(union, SELF, literalTag), false);
});

Deno.test("guardedRecord accepts a union with a distinct required tag in every member", () => {
  const union: Type = {
    kind: "union",
    members: [
      {
        kind: "record",
        fields: [
          irField("kind", literalOf("a")),
          irField("next", { kind: "array", element: SELF_NAMED }),
        ],
      },
      { kind: "record", fields: [irField("kind", literalOf("b"))] },
    ],
  };
  assertEquals(guardedRecord(union, SELF, literalTag), true);
});

Deno.test("guardedRecord rejects a record that holds an option or a tuple beside a guarded self", () => {
  const withOption: Type = {
    kind: "record",
    fields: [
      irField("next", SELF_NAMED, true),
      irField("note", {
        kind: "option",
        element: { kind: "primitive", name: "string" },
      }),
    ],
  };
  const withTuple: Type = {
    kind: "record",
    fields: [
      irField("next", SELF_NAMED, true),
      irField("pair", {
        kind: "tuple",
        elements: [{ kind: "primitive", name: "int" }],
      }),
    ],
  };
  assertEquals(guardedRecord(withOption, SELF, literalTag), false);
  assertEquals(guardedRecord(withTuple, SELF, literalTag), false);
});

Deno.test("two different guarded records never fit each other, even when their bodies would", () => {
  const t = fresh();
  const left = "type:m#Left" as TypeId;
  const right = "type:m#Right" as TypeId;
  const named = (id: TypeId): Type => ({ kind: "named", id });
  const array = (element: Type): Type => ({ kind: "array", element });
  // Left recurses through x. Right recurses through y and takes Left in x.
  // Without the guard rule, Left unfolds and fits Right.
  loadGraph(t, {
    types: [
      {
        id: left,
        definition: {
          kind: "alias",
          type: {
            kind: "record",
            fields: [
              irField("x", array(named(left))),
              irField("y", array({ kind: "primitive", name: "never" })),
            ],
          },
        },
      },
      {
        id: right,
        definition: {
          kind: "alias",
          type: {
            kind: "record",
            fields: [
              irField("x", array(named(left))),
              irField("y", array(named(right))),
            ],
          },
        },
      },
    ],
    errors: [],
  });
  assertEquals(t.isAssignable(t.named(left), t.named(right)), false);
});

Deno.test("a schema keeps a make input that fits the decoded type in one direction only", () => {
  const t = fresh();
  const widened = t.schema(t.number, t.string, [], [], { makeInput: t.int });
  const plain = t.schema(t.number, t.string, [], [], {});
  const node = t.node(widened);
  assertEquals(node.kind === "schema" ? node.makeInput : "not a schema", t.int);
  assertNotEquals(widened, plain);
});

Deno.test("foreignSealedOf finds a sealed type that only the make input of a schema holds", () => {
  const t = fresh();
  t.defineIdentity(SEALED, t.int, true, false, undefined);
  const viaMakeInput = t.schema(t.number, t.string, [], [], {
    makeInput: t.named(SEALED),
  });
  const withoutMakeInput = t.schema(t.number, t.string, [], [], {});
  assertEquals(t.foreignSealedOf("other", viaMakeInput), SEALED);
  assertEquals(t.foreignSealedOf("m", viaMakeInput), undefined);
  assertEquals(t.foreignSealedOf("other", withoutMakeInput), undefined);
  assertEquals(t.containsForeignSealed("other", withoutMakeInput), false);
});

const SEALED_B = "type:m#SealedB" as TypeId;

Deno.test("foreignSealedOf gives the first parameter of a function with two foreign sealed children", () => {
  const t = fresh();
  t.defineIdentity(SEALED, t.int, true, false, undefined);
  t.defineIdentity(SEALED_B, t.int, true, false, undefined);
  const inParameter = pureFn(t, [t.named(SEALED_B)], t.named(SEALED));
  assertEquals(t.foreignSealedOf("other", inParameter), SEALED_B);
});

Deno.test("foreignSealedOf enters an error field", () => {
  const t = fresh();
  t.defineIdentity(SEALED, t.int, true, false, undefined);
  t.defineError(MISSING, t.record([field("id", t.named(SEALED))]));
  assertEquals(t.foreignSealedOf("other", t.named(MISSING)), SEALED);
  assertEquals(t.foreignSealedOf("m", t.named(MISSING)), undefined);
});

Deno.test("foreignSealedOf enters a tagged body", () => {
  const t = fresh();
  t.defineIdentity(SEALED, t.int, true, false, undefined);
  t.defineTagged(
    USER,
    t.record([field("id", t.named(SEALED))]),
    false,
    undefined,
  );
  assertEquals(t.foreignSealedOf("other", t.named(USER)), SEALED);
  assertEquals(t.foreignSealedOf("m", t.named(USER)), undefined);
});

Deno.test("foreignSealedOf enters a guarded alias", () => {
  const t = fresh();
  t.defineIdentity(SEALED, t.int, true, false, undefined);
  t.defineAlias(ID_A, t.named(SEALED), true);
  assertEquals(t.foreignSealedOf("other", t.named(ID_A)), SEALED);
  assertEquals(t.foreignSealedOf("m", t.named(ID_A)), undefined);
});

Deno.test("aliasOf is undefined for an undefined type", () => {
  const t = fresh();
  assertEquals(t.aliasOf("type:m#Nowhere" as TypeId), undefined);
});

const NESTING_LIMIT = 1536;

function nestedArray(t: TypeTable, levels: number, leaf: TypeRef): TypeRef {
  return Array.from({ length: levels }).reduce<TypeRef>(
    (inner) => t.array(inner),
    leaf,
  );
}

function nestedRecord(t: TypeTable, levels: number, leaf: TypeRef): TypeRef {
  return Array.from({ length: levels }).reduce<TypeRef>(
    (inner) => t.record([field("a", inner)]),
    leaf,
  );
}

function differenceOf(path: readonly string[]): Predicate {
  return {
    kind: "difference",
    left: { kind: "field", path },
    right: { kind: "zero" },
    maximum: "0",
  };
}

Deno.test("unfold follows a chain of aliases that uses every definition in the table", () => {
  const t = fresh();
  t.defineAlias(DURATION_ID, t.named(INSTANT_ID), false);
  assertEquals(t.unfold(t.named(DURATION_ID)), t.int);
});

Deno.test("load registers an error declaration and keeps one that the table has", () => {
  const t = fresh();
  loadGraph(t, {
    types: [],
    errors: [
      {
        id: MISSING,
        fields: [irField("code", { kind: "primitive", name: "int" })],
      },
      {
        id: SCHEMA_ERROR_ID,
        fields: [irField("code", { kind: "primitive", name: "int" })],
      },
    ],
  });
  assert(t.isDefined(MISSING));
  assertEquals(
    t.errorRecordOf(MISSING),
    t.record([field("code", t.int)]),
  );
  assertEquals(
    t.errorRecordOf(SCHEMA_ERROR_ID),
    fresh().errorRecordOf(SCHEMA_ERROR_ID),
  );
});

Deno.test("a type that nests exactly to the depth limit still compares by its parts", () => {
  const t = fresh();
  assertEquals(
    t.isAssignable(
      nestedArray(t, NESTING_LIMIT, t.int),
      nestedArray(t, NESTING_LIMIT, t.number),
    ),
    true,
  );
});

Deno.test("a type that nests past the depth limit does not fit", () => {
  const t = fresh();
  assertEquals(
    t.isAssignable(
      nestedArray(t, NESTING_LIMIT + 1, t.int),
      nestedArray(t, NESTING_LIMIT + 1, t.number),
    ),
    false,
  );
});

Deno.test("a literal fits the primitive that holds its value and no other", () => {
  const t = fresh();
  assertEquals(t.isAssignable(t.literal("a"), t.string), true);
  assertEquals(t.isAssignable(t.literal(true), t.boolean), true);
  assertEquals(t.isAssignable(t.literal(2), t.int), true);
  assertEquals(t.isAssignable(t.literal(2.5), t.int), false);
  assertEquals(t.isAssignable(t.literal("a"), t.int), false);
  assertEquals(t.isAssignable(t.array(t.string), t.string), false);
});

Deno.test("an unknown predicate input is found at the depth limit and not past it", () => {
  const t = fresh();
  assertEquals(
    containsUnknownPredicateInput(
      t,
      nestedRecord(t, NESTING_LIMIT, t.unknown),
      differenceOf(Array.from({ length: NESTING_LIMIT }, () => "a")),
    ),
    true,
  );
  assertEquals(
    containsUnknownPredicateInput(
      t,
      nestedRecord(t, NESTING_LIMIT + 1, t.unknown),
      differenceOf(Array.from({ length: NESTING_LIMIT + 1 }, () => "a")),
    ),
    false,
  );
});

Deno.test("a field path into a type that is not a record finds no unknown input", () => {
  const t = fresh();
  assertEquals(
    containsUnknownPredicateInput(t, t.int, differenceOf(["a"])),
    false,
  );
});

Deno.test("a constant predicate has no unknown input", () => {
  const t = fresh();
  assertEquals(
    containsUnknownPredicateInput(t, t.unknown, {
      kind: "constant",
      value: true,
    }),
    false,
  );
});

Deno.test("containsDeferredType is false for a record that repeats a plain type", () => {
  const t = fresh();
  assertEquals(
    containsDeferredType(t, t.record([field("a", t.int), field("b", t.int)])),
    false,
  );
});

Deno.test("a cycle of aliases gives a tag field no tag, so the recursion stays unguarded", () => {
  const t = fresh();
  const a = "type:m#CycleA" as TypeId;
  const b = "type:m#CycleB" as TypeId;
  const named = (id: TypeId): Type => ({ kind: "named", id });
  loadGraph(t, {
    types: [
      { id: a, definition: { kind: "alias", type: named(b) } },
      { id: b, definition: { kind: "alias", type: named(a) } },
      {
        id: SELF,
        definition: {
          kind: "alias",
          type: {
            kind: "union",
            members: [
              {
                kind: "record",
                fields: [
                  irField("kind", named(a)),
                  irField("next", { kind: "array", element: SELF_NAMED }),
                ],
              },
              { kind: "record", fields: [irField("kind", named(b))] },
            ],
          },
        },
      },
    ],
    errors: [],
  });
  assertEquals(t.exceedsDepth(t.named(SELF), 3, TypeDepthMemo()), true);
});

Deno.test("a tagged type is no tag alias, even when its base is a literal", () => {
  const t = fresh();
  const tagA = "type:m#TagA" as TypeId;
  const tagB = "type:m#TagB" as TypeId;
  const named = (id: TypeId): Type => ({ kind: "named", id });
  loadGraph(t, {
    types: [
      {
        id: tagA,
        definition: { kind: "nominal", base: literalOf("a"), tagged: true },
      },
      {
        id: tagB,
        definition: { kind: "nominal", base: literalOf("b"), tagged: true },
      },
      {
        id: SELF,
        definition: {
          kind: "alias",
          type: {
            kind: "union",
            members: [
              {
                kind: "record",
                fields: [
                  irField("kind", named(tagA)),
                  irField("next", { kind: "array", element: SELF_NAMED }),
                ],
              },
              { kind: "record", fields: [irField("kind", named(tagB))] },
            ],
          },
        },
      },
    ],
    errors: [],
  });
  assertEquals(t.exceedsDepth(t.named(SELF), 3, TypeDepthMemo()), true);
});

Deno.test("an opaque type is no tag alias, even when its declared base is a literal", () => {
  const t = fresh();
  const tagA = "type:m#TagA" as TypeId;
  const tagB = "type:m#TagB" as TypeId;
  const named = (id: TypeId): Type => ({ kind: "named", id });
  loadGraph(t, {
    types: [
      {
        id: tagA,
        opaque: true,
        definition: { kind: "nominal", base: literalOf("a") },
      },
      {
        id: tagB,
        opaque: true,
        definition: { kind: "nominal", base: literalOf("b") },
      },
      {
        id: SELF,
        definition: {
          kind: "alias",
          type: {
            kind: "union",
            members: [
              {
                kind: "record",
                fields: [
                  irField("kind", named(tagA)),
                  irField("next", { kind: "array", element: SELF_NAMED }),
                ],
              },
              { kind: "record", fields: [irField("kind", named(tagB))] },
            ],
          },
        },
      },
    ],
    errors: [],
  });
  assertEquals(t.exceedsDepth(t.named(SELF), 3, TypeDepthMemo()), true);
});

Deno.test("loadGraph keeps forged nonboolean nominal flags disabled", () => {
  const table = TypeTable();
  const declaration = {
    id: USER,
    definition: {
      kind: "nominal" as const,
      base: { kind: "primitive" as const, name: "int" as const },
    },
  };
  Object.assign(declaration, { opaque: "true" });
  Object.assign(declaration.definition, { sealed: "true", tagged: "true" });
  loadGraph(table, { types: [declaration], errors: [] });
  assertEquals(table.isOpaque(USER), false);
  assertEquals(table.isSealed(USER), false);
  assertEquals(table.taggedRecordOf(USER), undefined);
  assertEquals(table.identityBaseOf(USER), table.int);
});

function optionAtDepth(table: TypeTable, n: number): TypeRef {
  const id = (k: number) => `type:m#A${k}` as const;
  for (let k = 0; k <= n + 1; k++) {
    const target = k === n + 1 ? table.int : table.union([
      table.named(id(k + 1)),
      k === n ? table.option(table.string) : table.int,
    ]);
    table.defineAlias(id(k), target, false);
  }
  return table.named(id(0));
}

Deno.test("optionElementOf finds an option in a union at the last visited depth", () => {
  const table = TypeTable();
  const root = optionAtDepth(table, MAX_DEPTH - 1);
  assertEquals(table.optionElementOf(root), table.string);
});

Deno.test("optionElementOf does not expand a union at the depth bound", () => {
  const table = TypeTable();
  const root = optionAtDepth(table, MAX_DEPTH);
  assertEquals(table.optionElementOf(root), undefined);
});

const MEMO_ALIAS_ID = "type:m#Alias" as TypeId;
const MEMO_A1_ID = "type:m#A1" as TypeId;
const MEMO_A2_ID = "type:m#A2" as TypeId;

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

Deno.test("TypeTable: depth-15 Schema and depth-30 Ref assignability (matching and mismatching)", () => {
  const table = TypeTable();
  table.defineAlias(MEMO_ALIAS_ID, table.int, false);
  const alias = table.named(MEMO_ALIAS_ID);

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
  table.defineAlias(MEMO_ALIAS_ID, table.int, false);
  const alias = table.named(MEMO_ALIAS_ID);

  const p = tableNestedArray(table, 2, table.int);
  const q = tableNestedArray(table, 2, alias);

  const deepP = tableNestedArray(table, MAX_DEPTH - 4, p);
  const deepQ = tableNestedArray(table, MAX_DEPTH - 4, q);
  const source = table.record([
    { name: "a", type: deepP, optional: false },
    { name: "b", type: p, optional: false },
  ]);
  table.defineAlias(
    MEMO_A1_ID,
    table.record([
      { name: "a", type: deepQ, optional: false },
      { name: "b", type: q, optional: false },
    ]),
    false,
  );
  table.defineAlias(
    MEMO_A2_ID,
    table.record([
      { name: "a", type: deepP, optional: false },
      { name: "b", type: q, optional: false },
    ]),
    false,
  );
  assertEquals(
    table.isAssignable(
      source,
      table.union([table.named(MEMO_A1_ID), table.named(MEMO_A2_ID)]),
    ),
    true,
  );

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

Deno.test("TypeTable: two-pointer isSubset handles all set relations", () => {
  const table = TypeTable();
  const err = (name: string) => `error:m#${name}` as ErrorId;
  const cap = (name: string) => `cap:m#${name}` as CapabilityId;
  const eff = (errs: readonly string[], caps: readonly string[] = []) =>
    table.effect(table.int, errs.map(err), caps.map(cap));

  assertEquals(table.isAssignable(eff([]), eff([])), true);
  assertEquals(table.isAssignable(eff([]), eff(["A", "B"])), true);
  assertEquals(table.isAssignable(eff(["A"]), eff([])), false);

  assertEquals(table.isAssignable(eff(["A", "B"]), eff(["A", "B"])), true);
  assertEquals(
    table.isAssignable(eff(["B", "A", "B"]), eff(["C", "B", "A"])),
    true,
  );

  assertEquals(
    table.isAssignable(eff(["A", "D"]), eff(["A", "B", "C", "D", "E"])),
    true,
  );
  assertEquals(
    table.isAssignable(eff(["E"]), eff(["A", "B", "C", "D", "E"])),
    true,
  );

  assertEquals(table.isAssignable(eff(["A", "B"]), eff(["A", "C"])), false);
  assertEquals(table.isAssignable(eff(["A", "Z"]), eff(["A", "C"])), false);
  assertEquals(
    table.isAssignable(eff(["A", "B", "C"]), eff(["A", "B"])),
    false,
  );
  assertEquals(table.isAssignable(eff(["A", "B"]), eff(["C", "D"])), false);
  assertEquals(table.isAssignable(eff(["C", "D"]), eff(["A", "B"])), false);

  assertEquals(
    table.isAssignable(eff([], ["Db", "Log"]), eff([], ["Auth", "Db", "Log"])),
    true,
  );
  assertEquals(
    table.isAssignable(eff([], ["Db", "Mail"]), eff([], ["Auth", "Db", "Log"])),
    false,
  );
});

Deno.test("PRU3-7: subtyping memoization keeps definitive false distinct from depthHit", () => {
  let table = TypeTable();
  const strRef = table.string;
  const intRef = table.int;
  const recA = table.record([
    { name: "a", type: strRef, optional: false },
    { name: "b", type: strRef, optional: false },
  ]);
  const recB = table.record([
    { name: "a", type: intRef, optional: false },
    { name: "b", type: intRef, optional: false },
  ]);
  assertEquals(table.isAssignable(recA, recB), false);

  const aliases = new Map<string, Type>();
  let prevTable = table.int;
  let prevIr: Type = VALIDATOR_INT;
  for (let i = 0; i < 70; i = i + 1) {
    const id = `type:m#A${i}` as const;
    table = table.defineAlias(id, prevTable, false);
    prevTable = table.named(id);
    aliases.set(id, prevIr);
    prevIr = { kind: "named", id: id };
  }
  const env: TypeEnv = {
    module: "m",
    aliases: aliases,
    identities: new Set(),
    opaqueBases: new Map(),
    taggedRecords: new Map(),
    errors: new Map(),
    opaque: new Set(),
    sealed: new Set(),
    refined: new Set(),
    predicates: new Map(),
  };
  assertEquals(table.isAssignable(prevTable, table.string), false);
  assertEquals(fits(env, prevIr, VALIDATOR_STRING), false);
  assertEquals(same(env, prevIr, VALIDATOR_STRING), false);
  const unionTarget = table.union([table.string, table.int]);
  assertEquals(table.isAssignable(table.int, unionTarget), true);
  assertEquals(
    fits(env, VALIDATOR_INT, {
      kind: "union",
      members: [VALIDATOR_STRING, VALIDATOR_INT],
    }),
    true,
  );
});
