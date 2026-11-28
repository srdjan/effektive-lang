// Laws of the type table over generated types. The first test covers the
// interning structure: the same type from a permuted description has the same
// ref, and a union subject has the same pattern domain. The second covers the
// two tables that differ only in earlier interning, and the memo of assignment.
// The third covers the IR round trip and the id walkers. The fourth covers
// `dataOnly` and `unfold` over aliases. A law holds on the listed seeds. It is
// not proved.

import { assertEquals } from "@std/assert";
import type { CapabilityId, Type } from "../src/core/ir.ts";
import { DURATION_ID, INSTANT_ID } from "../src/core/ir.ts";
import { canonicalJson } from "../src/core/content_id.ts";
import { serviceOfCapability } from "../src/core/ids.ts";
import { domainOf } from "../src/core/patterns.ts";
import { referencedIds } from "../src/core/referenced_ids.ts";
import { emptySet, type TypeRef } from "../src/core/frontend.ts";
import { typeFromIr, typeToIr } from "../src/core/type_ir.ts";
import { childTypes, isContainerKind } from "../src/core/type_kinds.ts";
import { showType } from "../src/core/type_show.ts";
import type { TypeNode, TypeTable } from "../src/core/types.ts";
import { dataOnly, fits, unfold } from "../src/core/validate/typing.ts";
import {
  type AliasChain,
  anyType,
  type ChainEnd,
  type Definitions,
  envOf,
  ERRORS,
  generateAliasChain,
  generatePair,
  generateWorld,
  type Generator,
  INT,
  LITERALS,
  named,
  OWNER,
  permuteType,
  perturb,
  pick,
  sidesOf,
  STRING,
  unionOf,
  type World,
} from "./support/type_gen.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34];
const STEPS = 36;

/** The refs that a node mentions, in the order of its fields. */
function refsOf(node: TypeNode): readonly TypeRef[] {
  switch (node.kind) {
    case "primitive":
    case "literal":
    case "named":
    case "error":
    case "provider":
      return [];
    case "record":
      return node.fields.map((field) => field.type);
    case "array":
    case "option":
    case "ref":
    case "stream":
      return [node.element];
    case "tuple":
      return node.elements;
    case "union":
      return node.members;
    case "retry-schedule":
      return [node.error];
    case "schema":
      return [
        node.decoded,
        node.encoded,
        ...(node.makeInput === undefined ? [] : [node.makeInput]),
      ];
    case "effect":
      return [node.result];
    case "sink":
      return [node.input, node.result, node.leftover];
    case "function":
      return [...node.parameters, node.result];
  }
}

/** Every ref that is reachable from `ref`, once each. */
function reachable(table: TypeTable, ref: TypeRef): readonly TypeRef[] {
  const found = new Set<TypeRef>();
  const visit = (current: TypeRef): void => {
    if (found.has(current)) return;
    found.add(current);
    refsOf(table.node(current)).forEach(visit);
  };
  visit(ref);
  return [...found];
}

/** The failure, requirement, and capability lists of a node. */
function listsOf(node: TypeNode): readonly (readonly string[])[] {
  switch (node.kind) {
    case "effect":
    case "stream":
    case "sink":
      return [node.failures, node.requirements];
    case "function":
      return [node.failures, node.requirements];
    case "provider":
      return [node.provides, node.failures, node.requirements];
    case "schema":
      return [node.decodeRequirements, node.encodeRequirements];
    default:
      return [];
  }
}

function sortedUnique(list: readonly string[]): boolean {
  return list.every((item, index) => index === 0 || list[index - 1] < item);
}

/** A table of the world's definitions with `count` unrelated generated types interned. */
function disturbed(world: World, g: Generator, count: number): TypeTable {
  const table = sidesOf(world.definitions).table;
  Array.from({ length: count }, () => typeFromIr(table, anyType(g, 3)));
  return table;
}

const NOMINALS: readonly Type[] = [
  ...ERRORS.map(named),
  named("type:owner#Tag"),
  named("type:owner#SealedTag"),
];

/** A subject type that is a union of literals, nominal types, records, or a nullable member. */
function subjectOf(g: Generator): Type {
  const flavor = Math.floor(g.random() * 6);
  const members = Math.floor(g.random() * 4) + 2;
  const draw = (make: () => Type) => Array.from({ length: members }, make);
  if (flavor === 0) return unionOf(g, draw(() => pick(g, LITERALS)));
  if (flavor === 1) {
    return unionOf(g, [
      { kind: "literal", value: null },
      ...draw(() => pick(g, [STRING, INT, ...LITERALS])),
    ]);
  }
  if (flavor === 2) {
    return unionOf(g, draw(() => pick(g, NOMINALS)));
  }
  if (flavor === 3) {
    return unionOf(
      g,
      draw(() => ({
        kind: "record",
        fields: [
          { name: "kind", type: pick(g, LITERALS), optional: false },
          { name: "a", type: pick(g, [STRING, INT]), optional: false },
        ],
      })),
    );
  }
  if (flavor === 4) return unionOf(g, draw(() => anyType(g, 2)));
  return { kind: "option", element: anyType(g, 2) };
}

Deno.test("type table: a permuted description interns to the same ref and the same domain", () => {
  let steps = 0;
  let withUnion = 0;
  let withLists = 0;
  const domains: Record<string, number> = {};
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    const table = world.table;
    for (let step = 0; step < STEPS; step = step + 1) {
      const where = `seed ${seed} step ${step}`;
      const type = anyType(g, 3);
      const permuted = permuteType(g, type);
      const ref = typeFromIr(table, type);
      assertEquals(
        typeFromIr(table, permuted),
        ref,
        `${where}: ${canonicalJson(type)} vs ${canonicalJson(permuted)}`,
      );
      const refs = reachable(table, ref);
      const lists = refs.flatMap((r) => listsOf(table.node(r)));
      assertEquals(
        lists.filter((list) => !sortedUnique(list)),
        [],
        `${where}: a node list is not sorted and unique`,
      );
      if (refs.some((r) => table.node(r).kind === "union")) {
        withUnion = withUnion + 1;
      }
      if (lists.some((list) => list.length > 1)) withLists = withLists + 1;
      steps = steps + 1;

      const subject = subjectOf(g);
      const shuffled = permuteType(g, subject);
      const subjectRef = typeFromIr(table, subject);
      assertEquals(
        typeFromIr(table, shuffled),
        subjectRef,
        `${where}: subject ref`,
      );
      const domain = domainOf(table, subjectRef);
      assertEquals(
        domainOf(table, typeFromIr(table, shuffled)),
        domain,
        `${where}: domain of ${canonicalJson(subject)}`,
      );
      domains[domain.kind] = (domains[domain.kind] ?? 0) + 1;
    }
  }
  assertEquals(
    { steps, withUnion, withLists, domains },
    {
      steps: 288,
      withUnion: 52,
      withLists: 123,
      domains: {
        literals: 77,
        mixed: 7,
        nominal: 50,
        nullable: 21,
        option: 38,
        tagged: 44,
        unsupported: 51,
      },
    },
  );
});

Deno.test("type table: union is flat, idempotent, commutative, and associative", () => {
  let steps = 0;
  let unionOperands = 0;
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    const table = world.table;
    for (let step = 0; step < STEPS; step = step + 1) {
      const where = `seed ${seed} step ${step}`;
      const [x, y, z] = [1, 2, 3].map(() => typeFromIr(table, anyType(g, 2)));
      assertEquals(table.union([]), table.never, `${where}: empty`);
      assertEquals(table.union([x]), x, `${where}: one member`);
      assertEquals(table.union([x, x]), x, `${where}: idempotent`);
      assertEquals(
        table.union([x, y]),
        table.union([y, x]),
        `${where}: commutative`,
      );
      assertEquals(
        table.union([table.union([x, y]), z]),
        table.union([x, table.union([y, z])]),
        `${where}: associative`,
      );
      assertEquals(
        table.union([x, table.error]),
        table.error,
        `${where}: error member`,
      );
      if (reachable(table, x).some((r) => table.node(r).kind === "union")) {
        unionOperands = unionOperands + 1;
      }
      steps = steps + 1;
    }
  }
  assertEquals({ steps, unionOperands }, { steps: 288, unionOperands: 32 });
});

Deno.test("type table: two tables with different earlier interning give equal IR and text", () => {
  let steps = 0;
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    for (let step = 0; step < STEPS; step = step + 1) {
      const where = `seed ${seed} step ${step}`;
      const type = anyType(g, 3);
      const first = disturbed(world, g, 1 + (step % 4));
      const second = disturbed(world, g, 5 + (step % 3));
      const firstRef = typeFromIr(first, type);
      const secondRef = typeFromIr(second, type);
      assertEquals(
        canonicalJson(typeToIr(second, secondRef)),
        canonicalJson(typeToIr(first, firstRef)),
        `${where}: IR of ${canonicalJson(type)}`,
      );
      assertEquals(
        showType(second, secondRef),
        showType(first, firstRef),
        `${where}: text of ${canonicalJson(type)}`,
      );
      steps = steps + 1;
    }
  }
  assertEquals(steps, 288);
});

Deno.test("type table: a memo warmed by other targets does not change an answer", () => {
  const counts = { compared: 0, skipped: 0, fit: 0, notFit: 0 };
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    for (let step = 0; step < STEPS; step = step + 1) {
      const where = `seed ${seed} step ${step}`;
      const [source, target] = generatePair(g);
      const others = [
        perturb(g, target),
        anyType(g, 2),
        perturb(g, source),
      ];
      const unfolded = unfold(world.env, source);
      if (unfolded.kind === "union") {
        counts.skipped = counts.skipped + 1;
        continue;
      }
      // An array is never lifted at the top, so the comparison is the plain one.
      const inArray = (element: Type): Type => ({ kind: "array", element });
      const asked = inArray(source);
      const warmed = inArray(unionOf(g, [target, ...others]));
      const parts = [target, ...others].map(inArray);
      const checkerFresh = parts.some((part) =>
        checkerAnswer(world, asked, part)
      );
      const validatorFresh = parts.some((part) => fits(world.env, asked, part));
      assertEquals(
        checkerAnswer(world, asked, warmed),
        checkerFresh,
        `${where}: checker, ${canonicalJson(asked)} to ${
          canonicalJson(warmed)
        }`,
      );
      assertEquals(
        fits(world.env, asked, warmed),
        validatorFresh,
        `${where}: validator, ${canonicalJson(asked)} to ${
          canonicalJson(warmed)
        }`,
      );
      counts.compared = counts.compared + 1;
      if (checkerFresh) counts.fit = counts.fit + 1;
      else counts.notFit = counts.notFit + 1;
    }
  }
  assertEquals(counts, { compared: 264, skipped: 24, fit: 183, notFit: 81 });
});

function checkerAnswer(world: World, source: Type, target: Type): boolean {
  return world.table.isAssignableIn(
    OWNER,
    typeFromIr(world.table, source),
    typeFromIr(world.table, target),
  );
}

/** The ids that the nodes below `ref` name, with the failures and the services of capabilities. */
function namedIds(table: TypeTable, ref: TypeRef): readonly string[] {
  const ids = reachable(table, ref).flatMap((r) => {
    const node = table.node(r);
    const own = node.kind === "named" ? [node.id] : [];
    const lists = listsOf(node);
    const failures = node.kind === "effect" || node.kind === "stream" ||
        node.kind === "sink" || node.kind === "function" ||
        node.kind === "provider"
      ? node.failures
      : [];
    const capabilities = lists.flat()
      .filter((item): item is CapabilityId => item.startsWith("cap:"))
      .flatMap((item) => serviceOfCapability(item) ?? []);
    return [...own, ...failures, ...capabilities];
  });
  return [...new Set(ids)].sort();
}

/** The refs that a walk by `childTypes` of the container nodes visits. */
function containerRefs(table: TypeTable, ref: TypeRef): readonly TypeRef[] {
  const found = new Set<TypeRef>();
  const visit = (current: TypeRef): void => {
    found.add(current);
    const node = table.node(current);
    if (isContainerKind(node)) childTypes(node).forEach(visit);
  };
  visit(ref);
  return [...found].sort((a, b) => a - b);
}

/** The refs that a walk of the IR from `typeToIr` visits, with the same descent. */
function irRefs(table: TypeTable, type: Type): readonly TypeRef[] {
  const found = new Set<TypeRef>();
  const visit = (current: Type): void => {
    found.add(typeFromIr(table, current));
    if (isContainerKind(current)) childTypes(current).forEach(visit);
  };
  visit(type);
  return [...found].sort((a, b) => a - b);
}

Deno.test("type table: the IR round trip and the id walkers agree on generated types", () => {
  const counts = { steps: 0, schema: 0, function: 0, deferred: 0, named: 0 };
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    for (let step = 0; step < STEPS; step = step + 1) {
      const where = `seed ${seed} step ${step}`;
      const table = world.table;
      const ref = typeFromIr(table, anyType(g, 3));
      const first = typeToIr(table, ref);
      const fresh = sidesOf(world.definitions).table;
      const freshRef = typeFromIr(fresh, first);
      assertEquals(
        canonicalJson(typeToIr(fresh, freshRef)),
        canonicalJson(first),
        `${where}: round trip of ${canonicalJson(first)}`,
      );
      assertEquals(typeFromIr(table, first), ref, `${where}: same table`);
      assertEquals(
        [...referencedIds(first, emptySet<string>())].sort(),
        namedIds(table, ref),
        `${where}: referenced ids of ${canonicalJson(first)}`,
      );
      assertEquals(
        irRefs(table, first),
        containerRefs(table, ref),
        `${where}: container refs of ${canonicalJson(first)}`,
      );
      const kinds = reachable(table, ref).map((r) => table.node(r).kind);
      if (kinds.includes("schema")) counts.schema = counts.schema + 1;
      if (kinds.includes("function")) counts.function = counts.function + 1;
      if (kinds.some((k) => k === "effect" || k === "stream" || k === "sink")) {
        counts.deferred = counts.deferred + 1;
      }
      if (kinds.includes("named")) counts.named = counts.named + 1;
      counts.steps = counts.steps + 1;
    }
  }
  assertEquals(counts, {
    steps: 288,
    schema: 56,
    function: 60,
    deferred: 127,
    named: 142,
  });
});

/** The recursive rule of data-only types: unknown, functions, and opaque types are not data. */
function dataRule(
  definitions: Definitions,
  type: Type,
  seen: ReadonlySet<string>,
): boolean {
  if (type.kind === "primitive") return type.name !== "unknown";
  if (type.kind === "literal") return true;
  if (isContainerKind(type)) {
    return childTypes(type).every((child) =>
      dataRule(definitions, child, seen)
    );
  }
  if (type.kind !== "named") return false;
  if (seen.has(type.id)) return true;
  const visited = new Set([...seen, type.id]);
  const decl = definitions.types.find((entry) => entry.id === type.id);
  if (decl !== undefined) {
    if (decl.opaque === true) return false;
    const body = decl.definition.kind === "alias"
      ? decl.definition.type
      : decl.definition.base;
    return dataRule(definitions, body, visited);
  }
  const error = definitions.errors.find((entry) => entry.id === type.id);
  if (error !== undefined) {
    return error.fields.every((field) =>
      dataRule(definitions, field.type, visited)
    );
  }
  return type.id === DURATION_ID || type.id === INSTANT_ID;
}

Deno.test("type table: dataOnly follows the rule over the child types", () => {
  const counts = { steps: 0, data: 0, notData: 0 };
  for (const seed of SEEDS) {
    const world = generateWorld(seed);
    const g = world.generator;
    for (let step = 0; step < STEPS * 4; step = step + 1) {
      const type = anyType(g, 3);
      const expected = dataRule(world.definitions, type, new Set());
      assertEquals(
        dataOnly(world.env, type, "value"),
        expected,
        `seed ${seed} step ${step}: ${canonicalJson(type)}`,
      );
      if (expected) counts.data = counts.data + 1;
      else counts.notData = counts.notData + 1;
      counts.steps = counts.steps + 1;
    }
  }
  assertEquals(counts, { steps: 1152, data: 257, notData: 895 });
});

Deno.test("type table: unfold stops at an opaque type and at a repeat, and dataOnly rejects both", () => {
  const ends: readonly ChainEnd[] = ["data", "opaque", "cycle"];
  const counts = { data: 0, opaque: 0, cycle: 0, dataTrue: 0, dataFalse: 0 };
  for (const seed of SEEDS) {
    const g = generateWorld(seed).generator;
    for (let step = 0; step < STEPS; step = step + 1) {
      const end = ends[step % 3];
      const chain: AliasChain = generateAliasChain(g, end);
      const env = envOf(chain.definitions);
      const where = `seed ${seed} step ${step} (${end})`;
      assertEquals(unfold(env, chain.start), chain.stop, `${where}: unfold`);
      const expected = end === "data"
        ? dataRule(chain.definitions, chain.stop, new Set())
        : false;
      assertEquals(
        dataOnly(env, chain.start, "value"),
        expected,
        `${where}: dataOnly of ${canonicalJson(chain.definitions)}`,
      );
      counts[end] = counts[end] + 1;
      if (end === "data") {
        if (expected) counts.dataTrue = counts.dataTrue + 1;
        else counts.dataFalse = counts.dataFalse + 1;
      }
    }
  }
  assertEquals(counts, {
    data: 96,
    opaque: 96,
    cycle: 96,
    dataTrue: 92,
    dataFalse: 4,
  });
});
