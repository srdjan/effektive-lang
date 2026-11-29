// @light-fp adapter
// Generators for the assignability property tests. One generated set of
// definitions feeds both implementations of type assignment: `TypeTable` in the
// checker and `fits` in the validator. `tests/type_laws_property_test.ts` and
// `tests/assignability_property_test.ts` share this file. A change to the draw
// order of a function here changes the literal counts of those tests.

import { makeRandom } from "../../scripts/lib.ts";
import type {
  CapabilityId,
  Effects,
  ErrorId,
  Execution,
  Field,
  FunctionType,
  Type,
  TypeId,
} from "../../src/core/ir.ts";
import { DURATION_ID, INSTANT_ID } from "../../src/core/ir.ts";
import type { Predicate } from "../../src/core/predicates.ts";
import { loadGraph, typeFromIr } from "../../src/core/type_ir.ts";
import { TypeTable } from "../../src/core/types.ts";
import { fits, show, type TypeEnv } from "../../src/core/validate/typing.ts";

export const OWNER = "owner";

export const INT: Type = { kind: "primitive", name: "int" };
export const NUMBER: Type = { kind: "primitive", name: "number" };
export const STRING: Type = { kind: "primitive", name: "string" };
export const BOOLEAN: Type = { kind: "primitive", name: "boolean" };
export const UNIT: Type = { kind: "primitive", name: "unit" };
export const NEVER: Type = { kind: "primitive", name: "never" };
export const UNKNOWN: Type = { kind: "primitive", name: "unknown" };

export const PRIMITIVES: readonly Type[] = [
  INT,
  NUMBER,
  STRING,
  BOOLEAN,
  UNIT,
  NEVER,
  UNKNOWN,
];

export const LITERALS: readonly Type[] = [
  { kind: "literal", value: 0 },
  { kind: "literal", value: 1 },
  { kind: "literal", value: 1.5 },
  { kind: "literal", value: 9007199254740992 },
  { kind: "literal", value: "a" },
  { kind: "literal", value: "b" },
  { kind: "literal", value: "" },
  { kind: "literal", value: true },
  { kind: "literal", value: false },
  { kind: "literal", value: null },
];

export const ERRORS: readonly ErrorId[] = [
  "error:owner#E0",
  "error:owner#E1",
  "error:other#E2",
];
export const CAPABILITIES: readonly CapabilityId[] = [
  "cap:owner#A",
  "cap:other#B",
];
export const FIELD_NAMES = ["a", "b", "c"] as const;
export const EXECUTIONS: readonly Execution[] = ["pure", "effect"];

// ---------------------------------------------------------------- definitions

export interface TypeDecl {
  readonly id: TypeId;
  readonly opaque?: boolean;
  readonly predicate?: Predicate;
  readonly definition:
    | { readonly kind: "alias"; readonly type: Type }
    | {
      readonly kind: "nominal";
      readonly base: Type;
      readonly tagged?: true;
      readonly sealed?: true;
    };
}

export interface Definitions {
  readonly types: readonly TypeDecl[];
  readonly errors: readonly {
    readonly id: ErrorId;
    readonly fields: readonly Field[];
  }[];
}

/**
 * The validator's view of the definitions. It follows the definition loop of
 * `buildWorld` in src/core/validate/world_table.ts.
 */
export function envOf(definitions: Definitions): TypeEnv {
  const aliases = new Map<string, Type>();
  const identities = new Set<string>();
  const opaqueBases = new Map<string, Type>();
  const taggedRecords = new Map<string, Extract<Type, { kind: "record" }>>();
  const opaque = new Set<string>();
  const sealed = new Set<string>();
  const refined = new Set<string>();
  const predicates = new Map<string, Predicate>();
  const builtins: readonly TypeDecl[] = [
    { id: DURATION_ID, definition: { kind: "nominal", base: INT } },
    { id: INSTANT_ID, definition: { kind: "nominal", base: INT } },
  ];
  for (const decl of [...builtins, ...definitions.types]) {
    if (decl.opaque === true) opaque.add(decl.id);
    if (decl.predicate !== undefined) {
      refined.add(decl.id);
      predicates.set(decl.id, decl.predicate);
    }
    if (decl.definition.kind === "alias") {
      aliases.set(decl.id, decl.definition.type);
      continue;
    }
    if (decl.definition.sealed === true) sealed.add(decl.id);
    if (
      decl.definition.tagged === true && decl.definition.base.kind === "record"
    ) {
      taggedRecords.set(decl.id, decl.definition.base);
    } else if (decl.opaque === true) {
      opaqueBases.set(decl.id, decl.definition.base);
    } else {
      aliases.set(decl.id, decl.definition.base);
      identities.add(decl.id);
    }
  }
  const errors = new Map<string, readonly Field[]>();
  for (const error of definitions.errors) errors.set(error.id, error.fields);
  return {
    module: OWNER,
    aliases,
    identities,
    opaqueBases,
    taggedRecords,
    errors,
    opaque,
    sealed,
    refined,
    predicates,
  };
}

// ----------------------------------------------------------------- generation

/**
 * The random source and the names and bodies that are defined so far. `scratch`
 * is a table without definitions. It only tells which union members intern to
 * one ref. It must stay separate, because `TypeTable.schema` reads definitions
 * when a node is interned first.
 */
export interface Generator {
  readonly random: () => number;
  readonly names: Type[];
  readonly bodies: Map<string, Type>;
  readonly scratch: TypeTable;
}

export function pick<T>(g: Generator, items: readonly T[]): T {
  return items[Math.floor(g.random() * items.length)];
}

export function subset<T>(g: Generator, items: readonly T[]): T[] {
  return items.filter(() => g.random() < 0.4);
}

/** Adds the item when the list does not hold it, and removes it otherwise. */
export function toggle<T>(
  g: Generator,
  items: readonly T[],
  pool: readonly T[],
): T[] {
  const item = pick(g, pool);
  return items.includes(item)
    ? items.filter((other) => other !== item)
    : [...items, item];
}

export function effects(g: Generator): Effects {
  return {
    failures: subset(g, ERRORS),
    requirements: subset(g, CAPABILITIES),
  };
}

/**
 * A union in the form that the compiler emits. A union with one distinct member
 * is that member: `TypeLowerer.union` (src/core/type_lower.ts), `TypeTable.union`
 * (src/core/types.ts), and `unionOf` (src/core/validate/typing.ts) all collapse
 * it. So the IR never holds that union, and the checker, which interns it to the
 * member, would keep the top-level lift that the validator drops at a union (the
 * union case of `assignable` in src/core/validate/typing.ts).
 */
export function unionOf(g: Generator, members: readonly Type[]): Type {
  const union: Type = { kind: "union", members };
  const node = g.scratch.node(typeFromIr(g.scratch, union));
  return node.kind === "union" ? union : members[0];
}

export function leaf(g: Generator): Type {
  const roll = g.random();
  if (roll < 0.35) return pick(g, PRIMITIVES);
  if (roll < 0.6) return pick(g, LITERALS);
  if (roll < 0.95 && g.names.length > 0) return pick(g, g.names);
  return STRING;
}

export function record(g: Generator, inner: () => Type): Type {
  const fields = subset(g, FIELD_NAMES).map((name) => ({
    name,
    type: inner(),
    optional: g.random() < 0.25,
  }));
  return { kind: "record", fields };
}

export function tuple(g: Generator, inner: () => Type): Type {
  const elements = [inner(), inner(), inner()];
  return {
    kind: "tuple",
    elements: elements.slice(0, Math.floor(g.random() * 4)),
  };
}

export function functionType(g: Generator, depth: number): FunctionType {
  const inner = () => anyType(g, depth - 1);
  const parameters = [inner(), inner()].slice(0, Math.floor(g.random() * 3));
  const borrows = parameters.map(() => g.random() < 0.1);
  const checked = parameters.map(() => g.random() < 0.1);
  return {
    kind: "function",
    execution: pick(g, EXECUTIONS),
    parameters,
    ...(borrows.some(Boolean) ? { borrows } : {}),
    ...(checked.some(Boolean) ? { checked } : {}),
    result: inner(),
    effects: effects(g),
  };
}

export const COMPOSITE_KINDS = [
  "array",
  "tuple",
  "record",
  "option",
  "union",
  "function",
  "effect",
  "stream",
  "sink",
  "ref",
  "retry-schedule",
  "schema",
  "provider",
] as const;

/** A type over every kind of the IR, with nesting up to `depth`. */
export function anyType(g: Generator, depth: number): Type {
  if (depth === 0 || g.random() < 0.15) return leaf(g);
  const inner = () => anyType(g, depth - 1);
  const kind = pick(g, COMPOSITE_KINDS);
  switch (kind) {
    case "array":
    case "option":
    case "ref":
      return { kind, element: inner() };
    case "tuple":
      return tuple(g, inner);
    case "record":
      return record(g, inner);
    case "union":
      return unionOf(g, [inner(), inner()]);
    case "function":
      return functionType(g, depth);
    case "effect":
      return { kind, result: inner(), effects: effects(g) };
    case "stream":
      return { kind, element: inner(), effects: effects(g) };
    case "sink":
      return {
        kind,
        input: inner(),
        result: inner(),
        ...(g.random() < 0.5 ? { leftover: inner() } : {}),
        effects: effects(g),
      };
    case "retry-schedule":
      return { kind, error: inner() };
    case "schema":
      return {
        kind,
        decoded: inner(),
        encoded: inner(),
        decodeRequirements: subset(g, CAPABILITIES),
        encodeRequirements: subset(g, CAPABILITIES),
        ...(g.random() < 0.25 ? { optionalKey: true as const } : {}),
        ...(g.random() < 0.25 ? { makeInput: inner() } : {}),
        ...(g.random() < 0.25 ? { constructorDefault: true as const } : {}),
      };
    case "provider":
      return {
        kind,
        provides: subset(g, CAPABILITIES),
        acquisition: { execution: pick(g, EXECUTIONS), effects: effects(g) },
      };
  }
}

/** A type that the given type should fit in most cases. */
export function widen(g: Generator, type: Type, top = true): Type {
  const next = (part: Type) => widen(g, part, false);
  switch (type.kind) {
    case "primitive":
      return type.name === "int" ? NUMBER : type;
    case "literal":
      if (typeof type.value === "string") return STRING;
      if (typeof type.value === "boolean") return BOOLEAN;
      return typeof type.value === "number" ? NUMBER : type;
    case "named":
      return g.bodies.get(type.id) ?? type;
    case "array":
    case "option":
      return { ...type, element: next(type.element) };
    case "tuple":
      return { ...type, elements: type.elements.map(next) };
    case "record":
      return {
        ...type,
        fields: [...type.fields].reverse().map((field) => ({
          ...field,
          type: next(field.type),
        })),
      };
    case "union":
      return { ...type, members: [...type.members, leaf(g)] };
    case "effect":
      return {
        ...type,
        result: next(type.result),
        effects: { ...type.effects, failures: ERRORS },
      };
    case "stream":
      return {
        ...type,
        element: next(type.element),
        effects: { ...type.effects, failures: ERRORS },
      };
    case "function":
      return {
        ...type,
        execution: top ? "effect" : type.execution,
        result: next(type.result),
        effects: { ...type.effects, requirements: CAPABILITIES },
      };
    default:
      return type;
  }
}

/** A near miss: one local change that usually breaks assignment. */
export function perturb(g: Generator, type: Type): Type {
  switch (type.kind) {
    case "primitive":
    case "literal":
      return pick(g, [...PRIMITIVES, ...LITERALS]);
    case "named":
      return pick(g, g.names);
    case "array":
    case "option":
      return { ...type, element: perturb(g, type.element) };
    case "tuple":
      return type.elements.length === 0
        ? { ...type, elements: [INT] }
        : { ...type, elements: type.elements.slice(1) };
    case "record": {
      const [first, ...rest] = type.fields;
      return first === undefined
        ? {
          ...type,
          fields: [{ name: "a", type: INT, optional: false }],
        }
        : {
          ...type,
          fields: [{ ...first, optional: !first.optional }, ...rest],
        };
    }
    case "union":
      return unionOf(g, type.members.slice(1));
    case "effect":
    case "stream":
      return {
        ...type,
        effects: {
          ...type.effects,
          failures: toggle(g, type.effects.failures, ERRORS),
        },
      };
    case "function":
      return g.random() < 0.5
        ? {
          ...type,
          execution: type.execution === "pure" ? "effect" : "pure",
        }
        : {
          ...type,
          effects: {
            ...type.effects,
            failures: toggle(g, type.effects.failures, ERRORS),
          },
        };
    default:
      return anyType(g, 1);
  }
}

/** The same position around both sides, so a lift can apply only at the top. */
export function wrapBoth(
  g: Generator,
  first: Type,
  second: Type,
): readonly [Type, Type] {
  const other = leaf(g);
  switch (Math.floor(g.random() * 5)) {
    case 0:
      return [first, second];
    case 1:
      return [first, unionOf(g, [other, second])];
    case 2:
      return [
        { kind: "array", element: first },
        { kind: "array", element: second },
      ];
    case 3:
      return [
        { kind: "option", element: first },
        { kind: "option", element: second },
      ];
    default:
      return [unionOf(g, [other, first]), unionOf(g, [other, second])];
  }
}

/** The first type takes a wider input than the second type, so it should fit. */
export function contravariantPair(g: Generator): readonly [Type, Type] {
  const input = anyType(g, 1);
  const wider = widen(g, input, false);
  const { borrows: _borrows, checked: _checked, ...plain } = functionType(g, 1);
  const shared = { effects: effects(g) };
  switch (Math.floor(g.random() * 2)) {
    case 0:
      return [
        { ...plain, parameters: [wider] },
        { ...plain, parameters: [input] },
      ];
    default: {
      const result = anyType(g, 1);
      return [
        { kind: "sink", input: wider, result, ...shared },
        { kind: "sink", input, result, ...shared },
      ];
    }
  }
}

/** A pair that fits, nearly fits, or has no relation. */
export function generatePair(g: Generator): readonly [Type, Type] {
  const source = anyType(g, 2);
  switch (Math.floor(g.random() * 10)) {
    case 0:
      return [source, widen(g, source)];
    case 1:
      return [source, widen(g, widen(g, source))];
    case 2:
      return [source, perturb(g, source)];
    case 3:
      return [source, anyType(g, 2)];
    case 4:
      return [source, unionOf(g, [leaf(g), source])];
    case 5: {
      const name = pick(g, g.names);
      return [name, widen(g, name)];
    }
    case 6:
      return [source, pick(g, g.names)];
    case 7: {
      const result = anyType(g, 1);
      return [
        { kind: "effect", result, effects: effects(g) },
        { kind: "effect", result, effects: effects(g) },
      ];
    }
    case 8: {
      const type = functionType(g, 1);
      const execution = type.execution === "pure" ? "effect" : "pure";
      return wrapBoth(g, type, { ...type, execution });
    }
    default:
      return contravariantPair(g);
  }
}

/** A type over primitives and literals, and arrays, tuples, and records of them. */
export function plainType(g: Generator, depth: number): Type {
  const roll = g.random();
  if (depth === 0 || roll < 0.2) {
    return g.random() < 0.5 ? pick(g, PRIMITIVES) : pick(g, LITERALS);
  }
  const inner = () => plainType(g, depth - 1);
  if (roll < 0.45) return { kind: "array", element: inner() };
  if (roll < 0.7) return tuple(g, inner);
  return record(g, inner);
}

// ---------------------------------------------------------------------- world

/** Both implementations over one set of definitions. */
export interface Sides {
  readonly table: TypeTable;
  readonly env: TypeEnv;
}

export interface World extends Sides {
  readonly seed: number;
  readonly generator: Generator;
  readonly definitions: Definitions;
}

export function sidesOf(definitions: Definitions): Sides {
  const table = TypeTable();
  loadGraph(table, definitions);
  return { table, env: envOf(definitions) };
}

export function checkerFits(sides: Sides, source: Type, target: Type): boolean {
  return sides.table.isAssignableIn(
    OWNER,
    typeFromIr(sides.table, source),
    typeFromIr(sides.table, target),
  );
}

export function bothAnswers(
  sides: Sides,
  source: Type,
  target: Type,
): { readonly checker: boolean; readonly validator: boolean } {
  return {
    checker: checkerFits(sides, source, target),
    validator: fits(sides.env, source, target),
  };
}

export function named(id: TypeId | ErrorId): Type {
  return { kind: "named", id };
}

export function selfRecord(
  id: TypeId,
  optional: boolean,
  array: boolean,
): Type {
  const self = named(id);
  return {
    kind: "record",
    fields: [
      { name: "value", type: INT, optional: false },
      {
        name: "next",
        type: array ? { kind: "array", element: self } : self,
        optional,
      },
    ],
  };
}

export function taggedList(id: TypeId): Type {
  return {
    kind: "union",
    members: [
      {
        kind: "record",
        fields: [{
          name: "kind",
          type: { kind: "literal", value: "nil" },
          optional: false,
        }],
      },
      {
        kind: "record",
        fields: [
          {
            name: "kind",
            type: { kind: "literal", value: "cons" },
            optional: false,
          },
          { name: "next", type: named(id), optional: false },
        ],
      },
    ],
  };
}

export function tagRecord(tag: string): Extract<Type, { kind: "record" }> {
  return {
    kind: "record",
    fields: [
      {
        name: "_tag",
        type: { kind: "literal", value: tag },
        optional: false,
      },
      { name: "value", type: INT, optional: false },
    ],
  };
}

/** One set of definitions: fixed shapes with generated bodies. */
export function generateWorld(seed: number): World {
  const g: Generator = {
    random: makeRandom(seed),
    names: [named(DURATION_ID), named(INSTANT_ID)],
    bodies: new Map([[DURATION_ID, INT], [INSTANT_ID, INT]]),
    scratch: TypeTable(),
  };
  const errors = ERRORS.map((id, index) => {
    g.names.push(named(id));
    return {
      id,
      fields: [{
        name: `field${index}`,
        type: index === 0 ? INT : STRING,
        optional: false,
      }],
    };
  });
  const types: TypeDecl[] = [];
  const alias = (id: TypeId, type: Type) => {
    types.push({ id, definition: { kind: "alias", type } });
    g.names.push(named(id));
    g.bodies.set(id, type);
  };
  const identity = (id: TypeId, base: Type, sealed = false) => {
    types.push({
      id,
      definition: {
        kind: "nominal",
        base,
        ...(sealed ? { sealed: true as const } : {}),
      },
    });
    g.names.push(named(id));
    g.bodies.set(id, base);
  };
  const tagged = (id: TypeId, sealed: boolean) => {
    const base = tagRecord(id);
    types.push({
      id,
      definition: {
        kind: "nominal",
        base,
        tagged: true,
        ...(sealed ? { sealed: true as const } : {}),
      },
    });
    g.names.push(named(id));
    g.bodies.set(id, base);
  };

  alias("type:owner#Alias0", anyType(g, 1));
  alias("type:owner#Alias1", anyType(g, 2));
  alias("type:owner#Alias2", leaf(g));
  identity("type:owner#Id0", INT);
  identity("type:owner#Id1", STRING);
  identity("type:owner#Id2", anyType(g, 1));
  identity("type:owner#Id3", anyType(g, 2));
  identity("type:owner#IdOverName", pick(g, g.names));
  identity("type:owner#IdOverFunction", functionType(g, 1));
  identity("type:owner#Sealed0", INT, true);
  identity("type:owner#Sealed1", anyType(g, 1), true);
  identity("type:other#Sealed0", INT, true);
  identity("type:other#Sealed1", anyType(g, 1), true);
  identity("type:other#Open", anyType(g, 1));
  tagged("type:owner#Tag", false);
  tagged("type:owner#SealedTag", true);
  tagged("type:other#SealedTag", true);
  types.push({
    id: "type:owner#Handle",
    opaque: true,
    definition: { kind: "nominal", base: UNKNOWN },
  });
  g.names.push(named("type:owner#Handle"));
  types.push({
    id: "type:owner#Refined",
    predicate: { kind: "constant", value: true },
    definition: { kind: "nominal", base: INT },
  });
  g.names.push(named("type:owner#Refined"));
  g.bodies.set("type:owner#Refined", INT);
  alias("type:owner#Tree", selfRecord("type:owner#Tree", false, true));
  alias("type:owner#Forest", selfRecord("type:owner#Forest", false, true));
  alias("type:owner#Chain", selfRecord("type:owner#Chain", true, false));
  alias("type:owner#List", taggedList("type:owner#List"));
  alias("type:owner#Queue", taggedList("type:owner#Queue"));
  identity("type:owner#Node", selfRecord("type:owner#Node", true, false));
  alias("type:owner#AliasOfTree", named("type:owner#Tree"));
  const definitions = { types, errors };
  return { ...sidesOf(definitions), seed, generator: g, definitions };
}
// ----------------------------------------------------------------- the reports

/** The shortest messages first, so a report leads with a near-minimal case. */
export function report(found: readonly string[]): string {
  const shortest = [...found].sort((a, b) => a.length - b.length);
  return `${found.length} cases:\n${shortest.slice(0, 8).join("\n")}`;
}

export function pairText(
  seed: number,
  source: Type,
  target: Type,
  detail: string,
): string {
  return `seed ${seed}: source ${show(source)}, target ${
    show(target)
  }: ${detail}`;
}

// ------------------------------------------------------------ identity worlds

/** A type that a program of module `module` declares with identity. */
export interface IdentityInfo {
  readonly id: TypeId;
  readonly module: string;
  readonly sealed: boolean;
  readonly tagged: boolean;
  readonly body: Type;
}

export interface IdentityWorld {
  readonly seed: number;
  readonly sides: Sides;
  readonly identities: readonly IdentityInfo[];
}

export const OTHER = "other";

const IDENTITY_BODIES: readonly Type[] = [
  INT,
  STRING,
  BOOLEAN,
  { kind: "record", fields: [{ name: "a", type: INT, optional: false }] },
  { kind: "array", element: INT },
  { kind: "tuple", elements: [INT, STRING] },
];

/** A value type that does not fit the body at the same index, as a literal. */
const WRONG_VALUES: readonly Type[] = [
  STRING,
  INT,
  STRING,
  INT,
  STRING,
  INT,
];

/** A value type that does not fit the body of a generated identity. */
export function wrongValueOf(body: Type): Type {
  return WRONG_VALUES[IDENTITY_BODIES.indexOf(body)];
}

/**
 * Identities in two owners: open and sealed ones with a generated body, tagged
 * records, and open identities over `unknown` and `never`. The names are
 * `type:<module>#<Kind><index>`. The draw order is part of the contract of the
 * seeds of `tests/assignability_property_test.ts`.
 */
export function generateIdentityWorld(seed: number): IdentityWorld {
  const random = makeRandom(seed);
  const identities: IdentityInfo[] = [];
  for (const module of [OWNER, OTHER]) {
    for (const sealed of [false, true]) {
      for (const index of [0, 1]) {
        identities.push({
          id: `type:${module}#${sealed ? "Sealed" : "Open"}${index}`,
          module,
          sealed,
          tagged: false,
          body: IDENTITY_BODIES[Math.floor(random() * IDENTITY_BODIES.length)],
        });
      }
      const id: TypeId = `type:${module}#${sealed ? "SealedTag" : "Tag"}`;
      identities.push({
        id,
        module,
        sealed,
        tagged: true,
        body: tagRecord(id),
      });
    }
  }
  identities.push(
    {
      id: "type:owner#UnknownId",
      module: OWNER,
      sealed: false,
      tagged: false,
      body: UNKNOWN,
    },
    {
      id: "type:owner#NeverId",
      module: OWNER,
      sealed: false,
      tagged: false,
      body: NEVER,
    },
  );
  const types: TypeDecl[] = identities.map((info) => ({
    id: info.id,
    definition: {
      kind: "nominal",
      base: info.body,
      ...(info.tagged ? { tagged: true as const } : {}),
      ...(info.sealed ? { sealed: true as const } : {}),
    },
  }));
  return { seed, sides: sidesOf({ types, errors: [] }), identities };
}

/** The answers of both implementations for code in the module `module`. */
export function answersIn(
  sides: Sides,
  module: string,
  source: Type,
  target: Type,
): { readonly checker: boolean; readonly validator: boolean } {
  return {
    checker: sides.table.isAssignableIn(
      module,
      typeFromIr(sides.table, source),
      typeFromIr(sides.table, target),
    ),
    validator: fits({ ...sides.env, module }, source, target),
  };
}

// ------------------------------------------------------------------ unions

/** The members of a union source, with nested unions flattened. */
export function unionMembers(type: Type): readonly Type[] {
  return type.kind === "union" ? type.members.flatMap(unionMembers) : [type];
}

/**
 * A union source and a target. The names of the world give identities, sealed
 * identities, aliases, and tagged types as members and targets.
 */
export function generateUnionPair(g: Generator): readonly [Type, Type] {
  const member = () => g.random() < 0.6 ? pick(g, g.names) : anyType(g, 1);
  const members = [member(), member()];
  if (g.random() < 0.3) members.push(member());
  const source = unionOf(g, members);
  switch (Math.floor(g.random() * 6)) {
    case 0:
      return [source, widen(g, source)];
    case 1:
      return [source, pick(g, g.names)];
    case 2:
      return [source, anyType(g, 2)];
    case 3:
      return [source, unionOf(g, [leaf(g), members[0]])];
    case 4:
      return [source, perturb(g, source)];
    default:
      return [source, unionOf(g, [pick(g, g.names), pick(g, g.names)])];
  }
}

// ------------------------------------------------------------- alias chains

/** Where a pair takes its transparent aliases. */
export type AliasSite = "source" | "target" | "both" | "functions";

export const ALIAS_SITES: readonly AliasSite[] = [
  "source",
  "target",
  "both",
  "functions",
];

/**
 * Declares `length` transparent aliases over `base`, each over the one before,
 * and returns the name of the last one. `prefix` keeps the names of two chains
 * of one case apart.
 */
function aliasChain(
  types: TypeDecl[],
  prefix: string,
  base: Type,
  length: number,
): Type {
  let previous = base;
  for (let step = 1; step <= length; step++) {
    const id: TypeId = `type:owner#${prefix}${step}`;
    types.push({ id, definition: { kind: "alias", type: previous } });
    previous = named(id);
  }
  return previous;
}

/** The type with each function type that it holds replaced by `wrap` of it. */
function aliasFunctions(type: Type, wrap: (type: Type) => Type): Type {
  const next = (part: Type) => aliasFunctions(part, wrap);
  switch (type.kind) {
    case "array":
    case "option":
      return { ...type, element: next(type.element) };
    case "tuple":
      return { ...type, elements: type.elements.map(next) };
    case "record":
      return {
        ...type,
        fields: type.fields.map((field) => ({
          ...field,
          type: next(field.type),
        })),
      };
    case "union":
      return { ...type, members: type.members.map(next) };
    case "effect":
      return { ...type, result: next(type.result) };
    case "function":
      return wrap({
        ...type,
        parameters: type.parameters.map(next),
        result: next(type.result),
      });
    default:
      return type;
  }
}

/** One case of the alias law: both sides over the definitions with aliases. */
export interface AliasedPair {
  readonly sides: Sides;
  readonly source: Type;
  readonly target: Type;
  /** How many alias declarations the case adds. */
  readonly declared: number;
}

/**
 * The pair with transparent alias chains of length 1 to 5 at the site, over
 * the definitions of the world. A chain stands for the type under it.
 */
export function aliasPair(
  g: Generator,
  definitions: Definitions,
  source: Type,
  target: Type,
): AliasedPair {
  const site = pick(g, ALIAS_SITES);
  const length = () => 1 + Math.floor(g.random() * 5);
  const added: TypeDecl[] = [];
  let counter = 0;
  const wrapFunction = (type: Type) =>
    aliasChain(added, `Fn${counter++}x`, type, length());
  const whole = (prefix: string, type: Type) =>
    aliasChain(added, prefix, type, length());
  let aliasedSource = source;
  let aliasedTarget = target;
  if (site === "source" || site === "both") {
    aliasedSource = whole("Source", source);
  }
  if (site === "target" || site === "both") {
    aliasedTarget = whole("Target", target);
  }
  if (site === "functions") {
    aliasedSource = aliasFunctions(source, wrapFunction);
    aliasedTarget = aliasFunctions(target, wrapFunction);
  }
  return {
    sides: sidesOf({
      types: [...definitions.types, ...added],
      errors: definitions.errors,
    }),
    source: aliasedSource,
    target: aliasedTarget,
    declared: added.length,
  };
}

// -------------------------------------------------------------- source text

/** The `.eff` name of a type id: `type:owner#Id0` is `Id0`. */
function nameOf(id: TypeId | ErrorId): string {
  return id.slice(Math.max(id.lastIndexOf("#"), id.lastIndexOf("/")) + 1);
}

/** The `.eff` text of a generated type, in a position that holds a type. */
function typeText(type: Type, atom: boolean): string | undefined {
  const parts = (items: readonly Type[]) => {
    const texts = items.map((item) => typeText(item, false));
    return texts.every((text) => text !== undefined)
      ? texts as string[]
      : undefined;
  };
  const wrap = (text: string, needed: boolean) => needed ? `(${text})` : text;
  switch (type.kind) {
    case "primitive":
      return type.name === "unit" ? "void" : type.name;
    case "literal":
      return JSON.stringify(type.value);
    case "named":
      return nameOf(type.id);
    case "array": {
      const element = typeText(type.element, true);
      return element === undefined ? undefined : `${element}[]`;
    }
    case "option": {
      const element = typeText(type.element, false);
      return element === undefined ? undefined : `Option<${element}>`;
    }
    case "tuple": {
      const elements = parts(type.elements);
      return elements === undefined ? undefined : `[${elements.join(", ")}]`;
    }
    case "record": {
      const fields = type.fields.map((field) => {
        const text = typeText(field.type, false);
        return text === undefined
          ? undefined
          : `${field.name}${field.optional ? "?" : ""}: ${text}`;
      });
      return fields.every((field) => field !== undefined)
        ? `{ ${(fields as string[]).join(", ")} }`
        : undefined;
    }
    case "union": {
      const members = parts(type.members);
      return members === undefined
        ? undefined
        : wrap(members.join(" | "), atom);
    }
    case "function": {
      if (
        type.execution !== "pure" ||
        type.effects.failures.length > 0 ||
        type.effects.requirements.length > 0 ||
        type.borrows !== undefined || type.checked !== undefined
      ) return undefined;
      const parameters = parts(type.parameters);
      const result = typeText(type.result, false);
      return parameters === undefined || result === undefined
        ? undefined
        : wrap(
          `(${
            parameters.map((text, index) => `p${index}: ${text}`).join(", ")
          }) => ${result}`,
          atom,
        );
    }
    default:
      return undefined;
  }
}

/**
 * Prints a generated type as `.eff` type text, or `undefined` for a type that
 * has no source form here: an Effect, a Stream, a Sink, a Ref, a Schema with
 * services, a provider, a function with effects, and a retry schedule. A bare
 * `int`, `number`, `string`, `boolean`, or literal is legal only inside the
 * body of a `type` declaration (rule `declaration/013`), so a caller prints
 * such a type there, and refers to it by name elsewhere.
 */
export function typeSource(type: Type): string | undefined {
  return typeText(type, false);
}

// ------------------------------------------------------------- data shapes

export const SHAPE_INT: Type = named("type:main#Int");
export const SHAPE_TEXT: Type = named("type:main#Text");

/** A data type over the identities `Int` and `Text`, with its fields named. */
export function dataShape(g: Generator, depth: number): Type {
  const roll = g.random();
  if (depth === 0 || roll < 0.3) {
    return g.random() < 0.5 ? SHAPE_INT : SHAPE_TEXT;
  }
  const inner = () => dataShape(g, depth - 1);
  if (roll < 0.5) return { kind: "array", element: inner() };
  if (roll < 0.65) return { kind: "option", element: inner() };
  if (roll < 0.8) {
    return { kind: "tuple", elements: [inner(), inner()] };
  }
  const fields = ["a", "b"].map((name) => ({
    name,
    type: inner(),
    optional: g.random() < 0.25,
  }));
  return { kind: "record", fields };
}

/** The first leaf of the shape, in reading order, with `change` applied. */
export function changeFirstLeaf(
  shape: Type,
  change: (leaf: Type) => Type,
): Type {
  switch (shape.kind) {
    case "named":
      return change(shape);
    case "array":
    case "option":
      return { ...shape, element: changeFirstLeaf(shape.element, change) };
    case "tuple":
      return {
        ...shape,
        elements: [
          changeFirstLeaf(shape.elements[0], change),
          ...shape.elements.slice(1),
        ],
      };
    case "record": {
      const [first, ...rest] = shape.fields;
      return {
        ...shape,
        fields: [
          { ...first, type: changeFirstLeaf(first.type, change) },
          ...rest,
        ],
      };
    }
    default:
      return shape;
  }
}

/** Replaces each leaf of the shape by the type that `leaf` returns. */
export function mapLeaves(shape: Type, leaf: (leaf: Type) => Type): Type {
  const next = (part: Type) => mapLeaves(part, leaf);
  switch (shape.kind) {
    case "named":
      return leaf(shape);
    case "array":
    case "option":
      return { ...shape, element: next(shape.element) };
    case "tuple":
      return { ...shape, elements: shape.elements.map(next) };
    case "record":
      return {
        ...shape,
        fields: shape.fields.map((field) => ({
          ...field,
          type: next(field.type),
        })),
      };
    default:
      return shape;
  }
}

// ------------------------------------------------------------- closed units

/** An expression of closed-unit shape, its IR type, and a target type. */
export interface ClosedUnitCase {
  readonly expression: string;
  readonly source: Type;
  readonly target: Type;
}

export const DURATION: Type = named(DURATION_ID);
export const INSTANT: Type = named(INSTANT_ID);

interface Leaf {
  readonly expression: string;
  readonly type: Type;
  /** The type that a program would write at this position. */
  readonly natural: Type;
}

const CLOSED_LEAVES: readonly Leaf[] = [
  { expression: "5", type: INT, natural: DURATION },
  { expression: "5s", type: DURATION, natural: DURATION },
  { expression: "i", type: INSTANT, natural: INSTANT },
];

function closedShape(
  g: Generator,
  depth: number,
): {
  readonly expression: string;
  readonly source: Type;
  readonly target: Type;
} {
  const roll = g.random();
  if (depth === 0 || roll < 0.4) {
    const leaf = pick(g, CLOSED_LEAVES);
    const target = g.random() < 0.75
      ? leaf.natural
      : pick(g, [DURATION, INSTANT]);
    return { expression: leaf.expression, source: leaf.type, target };
  }
  if (roll < 0.65) {
    const element = closedShape(g, depth - 1);
    return {
      expression: `[${element.expression}]`,
      source: { kind: "array", element: element.source },
      target: { kind: "array", element: element.target },
    };
  }
  const first = closedShape(g, depth - 1);
  const second = closedShape(g, depth - 1);
  const both = g.random() < 0.5;
  const fields = (kind: "source" | "target") => [
    { name: "d", type: first[kind], optional: false },
    ...(both ? [{ name: "e", type: second[kind], optional: false }] : []),
  ];
  return {
    expression: both
      ? `{ d: ${first.expression}, e: ${second.expression} }`
      : `{ d: ${first.expression} }`,
    source: { kind: "record", fields: fields("source") },
    target: { kind: "record", fields: fields("target") },
  };
}

/**
 * A closed-unit shape: a literal, a `Duration`, an `Instant`, and arrays and
 * records of them. A quarter of the cases have a target of another shape.
 */
export function generateClosedUnitCase(g: Generator): ClosedUnitCase {
  const shape = closedShape(g, 2);
  if (g.random() >= 0.25) return shape;
  const other = closedShape(g, 1);
  return {
    expression: shape.expression,
    source: shape.source,
    target: other.target,
  };
}

// ------------------------------------------------------- type table structure

// Generators for `tests/type_table_property_test.ts`. They add to this file and
// leave the draw order of the functions above unchanged.

/** A permutation of the items. It draws one number for each item after the first. */
export function shuffle<T>(g: Generator, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i = i - 1) {
    const j = Math.floor(g.random() * (i + 1));
    const held = out[i];
    out[i] = out[j];
    out[j] = held;
  }
  return out;
}

/** The items in random order, and each item twice in about one case of three. */
export function shuffleWithRepeats<T>(g: Generator, items: readonly T[]): T[] {
  return shuffle(
    g,
    items.flatMap((item) => (g.random() < 0.3 ? [item, item] : [item])),
  );
}

function permuteEffects(g: Generator, value: Effects): Effects {
  return {
    failures: shuffleWithRepeats(g, value.failures),
    requirements: shuffleWithRepeats(g, value.requirements),
  };
}

/**
 * A description of the same type with permuted record fields, permuted and
 * repeated union members, nested unions, and permuted and repeated failure,
 * requirement, and capability lists. The order of tuple elements and function
 * parameters is part of the type, so it stays.
 */
export function permuteType(g: Generator, type: Type): Type {
  const next = (part: Type) => permuteType(g, part);
  switch (type.kind) {
    case "primitive":
    case "literal":
    case "named":
      return type;
    case "record":
      return {
        kind: "record",
        fields: shuffle(
          g,
          type.fields.map((field) => ({ ...field, type: next(field.type) })),
        ),
      };
    case "array":
    case "option":
    case "ref":
      return { kind: type.kind, element: next(type.element) };
    case "tuple":
      return { kind: "tuple", elements: type.elements.map(next) };
    case "union": {
      const members = shuffleWithRepeats(g, type.members.map(next));
      if (members.length > 2 && g.random() < 0.4) {
        const inner: Type = { kind: "union", members: members.slice(0, 2) };
        return { kind: "union", members: [inner, ...members.slice(2)] };
      }
      return { kind: "union", members };
    }
    case "retry-schedule":
      return { kind: "retry-schedule", error: next(type.error) };
    case "schema":
      return {
        ...type,
        decoded: next(type.decoded),
        encoded: next(type.encoded),
        decodeRequirements: shuffleWithRepeats(g, type.decodeRequirements),
        encodeRequirements: shuffleWithRepeats(g, type.encodeRequirements),
        ...(type.makeInput === undefined
          ? {}
          : { makeInput: next(type.makeInput) }),
      };
    case "effect":
      return {
        kind: "effect",
        result: next(type.result),
        effects: permuteEffects(g, type.effects),
      };
    case "stream":
      return {
        kind: "stream",
        element: next(type.element),
        effects: permuteEffects(g, type.effects),
      };
    case "sink":
      return {
        ...type,
        input: next(type.input),
        result: next(type.result),
        ...(type.leftover === undefined
          ? {}
          : { leftover: next(type.leftover) }),
        effects: permuteEffects(g, type.effects),
      };
    case "function":
      return {
        ...type,
        parameters: type.parameters.map(next),
        result: next(type.result),
        effects: permuteEffects(g, type.effects),
      };
    case "provider":
      return {
        kind: "provider",
        provides: shuffleWithRepeats(g, type.provides),
        acquisition: {
          execution: type.acquisition.execution,
          effects: permuteEffects(g, type.acquisition.effects),
        },
      };
  }
}

/** The end of an alias chain. */
export type ChainEnd = "data" | "opaque" | "cycle";

/**
 * A chain of aliases `type:owner#C0 -> C1 -> ...` that ends in a data type, in
 * an opaque type, or in a return to one of its own aliases. The opaque type
 * has an alias body, an unknown body, or a data body, so a walk that does not
 * stop at an opaque type goes on through it or reads it as data. `stop` is the
 * type that `unfold` must return for `start`.
 */
export interface AliasChain {
  readonly end: ChainEnd;
  readonly definitions: Definitions;
  readonly start: Type;
  readonly stop: Type;
}

export function generateAliasChain(g: Generator, end: ChainEnd): AliasChain {
  const length = 1 + Math.floor(g.random() * 5);
  const ids = Array.from(
    { length },
    (_unused, index) => `type:owner#C${index}` as const,
  );
  const opaqueId = "type:owner#End";
  const body = plainType(g, 1);
  const types: TypeDecl[] = ids.map((id, index) => {
    const next = ids[index + 1];
    if (next !== undefined) {
      return { id, definition: { kind: "alias", type: named(next) } };
    }
    if (end === "opaque") {
      return { id, definition: { kind: "alias", type: named(opaqueId) } };
    }
    if (end === "cycle") {
      const entry = ids[Math.floor(g.random() * length)];
      return { id, definition: { kind: "alias", type: named(entry) } };
    }
    return { id, definition: { kind: "alias", type: body } };
  });
  const lastBody = types[types.length - 1].definition;
  const cycleEntry = lastBody.kind === "alias" ? lastBody.type : body;
  if (end === "opaque") {
    // An alias body, a nominal body that is unknown, and a nominal body that is data.
    const variant = Math.floor(g.random() * 3);
    types.push(
      variant === 0
        ? {
          id: opaqueId,
          opaque: true,
          definition: { kind: "alias", type: INT },
        }
        : {
          id: opaqueId,
          opaque: true,
          definition: { kind: "nominal", base: variant === 1 ? UNKNOWN : INT },
        },
    );
  }
  const stop = end === "data"
    ? body
    : end === "opaque"
    ? named(opaqueId)
    : cycleEntry;
  return {
    end,
    definitions: { types, errors: [] },
    start: named(ids[0]),
    stop,
  };
}

// ------------------------------------------------------------- depth chains

/** The type forms that wrap one inner type and add one level of nesting. */
export type WrapForm =
  | "array"
  | "option"
  | "ref"
  | "stream"
  | "effect"
  | "record"
  | "tuple"
  | "schema"
  | "sink"
  | "function";

export const WRAP_FORMS: readonly WrapForm[] = [
  "array",
  "option",
  "ref",
  "stream",
  "effect",
  "record",
  "tuple",
  "schema",
  "sink",
  "function",
];

const NO_EFFECTS: Effects = { failures: [], requirements: [] };

/** One level of `form` around `inner`. Each other slot holds `int`, so the type is a chain. */
export function wrapType(form: WrapForm, inner: Type): Type {
  switch (form) {
    case "array":
    case "option":
    case "ref":
      return { kind: form, element: inner };
    case "stream":
      return { kind: "stream", element: inner, effects: NO_EFFECTS };
    case "effect":
      return { kind: "effect", result: inner, effects: NO_EFFECTS };
    case "record":
      return {
        kind: "record",
        fields: [{ name: "a", type: inner, optional: false }],
      };
    case "tuple":
      return { kind: "tuple", elements: [inner, INT] };
    case "schema":
      return {
        kind: "schema",
        decoded: inner,
        encoded: INT,
        decodeRequirements: [],
        encodeRequirements: [],
        makeInput: INT,
      };
    case "sink":
      return { kind: "sink", input: inner, result: INT, effects: NO_EFFECTS };
    case "function":
      return {
        kind: "function",
        execution: "pure",
        parameters: [inner],
        result: INT,
        effects: NO_EFFECTS,
      };
  }
}

/** A chain of `height` levels: `height - 1` wrappers of `form` over `leaf`. */
export function wrapChain(form: WrapForm, height: number, leaf: Type): Type {
  let type = leaf;
  for (let level = 1; level < height; level = level + 1) {
    type = wrapType(form, type);
  }
  return type;
}

/** The forms of a nested pair, with the variance of the form in its inner type. */
export const PAIR_FORMS: readonly (readonly [
  WrapForm,
  "covariant" | "invariant",
])[] = [
  ["array", "covariant"],
  ["option", "covariant"],
  ["ref", "invariant"],
  ["ref", "invariant"],
  ["ref", "invariant"],
  ["schema", "invariant"],
  ["schema", "invariant"],
  ["schema", "invariant"],
];

/** The alias that the nested pairs use as an `int` leaf: `type:owner#Whole = int`. */
export const WHOLE_ID: TypeId = "type:owner#Whole";
export const PAIR_DEFINITIONS: Definitions = {
  types: [{ id: WHOLE_ID, definition: { kind: "alias", type: INT } }],
  errors: [],
};

export interface NestedPair {
  readonly source: Type;
  readonly target: Type;
  /** The answer that follows from the leaf and the variance of each level. */
  readonly expected: boolean;
}

/**
 * Two chains of `depth` levels that differ only at the leaf: `int` against the
 * alias of `int`, against `string`, or against `number`. A `Ref` level and a
 * `Schema` level compare their inner type in both directions, so a comparison
 * without a memo takes time exponential in the depth. A `Schema` level sets
 * `makeInput`, because `typeFromIr` converts `decoded` twice without it.
 */
export function generateNestedPair(g: Generator, depth: number): NestedPair {
  const forms = Array.from({ length: depth - 1 }, () => pick(g, PAIR_FORMS));
  const [sourceLeaf, targetLeaf, leafFits] = pick<
    readonly [Type, Type, "always" | "never" | "covariant"]
  >(g, [
    [INT, named(WHOLE_ID), "always"],
    [INT, STRING, "never"],
    [INT, NUMBER, "covariant"],
  ]);
  const wrap = (leafType: Type): Type =>
    forms.reduce<Type>((inner, [form]) => wrapType(form, inner), leafType);
  const covariant = forms.every(([, variance]) => variance === "covariant");
  return {
    source: wrap(sourceLeaf),
    target: wrap(targetLeaf),
    expected: leafFits === "always" || (leafFits === "covariant" && covariant),
  };
}

// ------------------------------------------- recursive declaration graphs

/** How a record field reaches its target. `unknown` has no target. */
export type RecursionForm = "required" | "optional" | "array" | "option";

export type RecursionField =
  | {
    readonly name: string;
    readonly form: RecursionForm;
    readonly target: string;
  }
  | { readonly name: string; readonly form: "unknown" };

export type RecursionBody =
  | { readonly kind: "record"; readonly fields: readonly RecursionField[] }
  | { readonly kind: "union"; readonly members: readonly string[] }
  | {
    readonly kind: "ref";
    readonly target: string;
    readonly wrap: "none" | "array" | "option";
  };

/** One declaration of module `m`: a record (tagged by `All`) or an alias. */
export interface RecursionNode {
  readonly name: string;
  readonly body: RecursionBody;
}

function recursionPick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

/**
 * A graph of 2 to 4 records `R0..`, 0 to 2 aliases `A0..`, the record `Leaf`,
 * and the union alias `All` that lists `Leaf` and every record, so each record
 * is tagged and each cycle through `All` has a base case. A field or alias
 * member names any declaration. One field in 8 is `unknown`.
 */
export function generateRecursionGraph(
  random: () => number,
): readonly RecursionNode[] {
  const records = 2 + Math.floor(random() * 3);
  const aliases = Math.floor(random() * 3);
  const recordNames = Array.from({ length: records }, (_, i) => `R${i}`);
  const aliasNames = Array.from({ length: aliases }, (_, i) => `A${i}`);
  const pool = [...recordNames, ...aliasNames, "All", "Leaf"];
  const forms: readonly RecursionForm[] = [
    "required",
    "required",
    "optional",
    "array",
    "option",
  ];
  const recordNodes = recordNames.map((name): RecursionNode => {
    const count = Math.floor(random() * 3);
    const fields = Array.from({ length: count }, (_, i): RecursionField => ({
      name: `f${i}`,
      form: recursionPick(random, forms),
      target: recursionPick(random, pool),
    }));
    const raw: RecursionField[] = random() < 0.125
      ? [{ name: "raw", form: "unknown" }]
      : [];
    return { name, body: { kind: "record", fields: [...fields, ...raw] } };
  });
  const aliasNodes = aliasNames.map((name): RecursionNode => {
    if (random() < 0.5) {
      const wraps: readonly ("none" | "array" | "option")[] = [
        "none",
        "none",
        "array",
        "option",
      ];
      const wrap = recursionPick(random, wraps);
      return {
        name,
        body: { kind: "ref", target: recursionPick(random, pool), wrap },
      };
    }
    const size = 2 + Math.floor(random() * 2);
    const members = Array.from(
      new Set(Array.from({ length: size }, () => recursionPick(random, pool))),
    );
    return { name, body: { kind: "union", members } };
  });
  return [
    { name: "Leaf", body: { kind: "record", fields: [] } },
    ...recordNodes,
    { name: "All", body: { kind: "union", members: ["Leaf", ...recordNames] } },
    ...aliasNodes,
  ];
}

function recursionFieldType(field: RecursionField, module: string): Type {
  if (field.form === "unknown") return UNKNOWN;
  const target = named(`type:${module}#${field.target}`);
  return field.form === "array"
    ? { kind: "array", element: target }
    : field.form === "option"
    ? { kind: "option", element: target }
    : target;
}

/** The IR definition of a node in module `m`, as the lowering of a tagged group gives it. */
export function recursionDefinition(
  body: RecursionBody,
): TypeDecl["definition"] {
  const ref = (name: string): Type => named(`type:m#${name}`);
  if (body.kind === "record") {
    const fields: Field[] = [
      { name: "v", type: INT, optional: false },
      ...body.fields.map((f): Field => ({
        name: f.name,
        type: recursionFieldType(f, "m"),
        optional: f.form === "optional",
      })),
    ];
    return {
      kind: "nominal",
      base: { kind: "record", fields },
      tagged: true,
    };
  }
  if (body.kind === "union") {
    return {
      kind: "alias",
      type: { kind: "union", members: body.members.map(ref) },
    };
  }
  const target = ref(body.target);
  return {
    kind: "alias",
    type: body.wrap === "array"
      ? { kind: "array", element: target }
      : body.wrap === "option"
      ? { kind: "option", element: target }
      : target,
  };
}

function recursionFieldText(field: RecursionField): string {
  if (field.form === "unknown") return "raw: unknown";
  const key = field.form === "optional" ? `${field.name}?` : field.name;
  const value = field.form === "array"
    ? `${field.target}[]`
    : field.form === "option"
    ? `Option<${field.target}>`
    : field.target;
  return `${key}: ${value}`;
}

/** Source text of the graph, one `type` declaration for each node. */
export function recursionSource(nodes: readonly RecursionNode[]): string {
  return nodes.map(({ name, body }) => {
    if (body.kind === "record") {
      const fields = ["v: int", ...body.fields.map(recursionFieldText)];
      return `type ${name} = { ${fields.join(", ")} }`;
    }
    if (body.kind === "union") {
      return `type ${name} = ${body.members.join(" | ")}`;
    }
    const text = body.wrap === "array"
      ? `${body.target}[]`
      : body.wrap === "option"
      ? `Option<${body.target}>`
      : body.target;
    return `type ${name} = ${text}`;
  }).join("\n") + "\n";
}

/** The same names with no cycle: each record is `{ v: int }`, each other alias is `Leaf`. */
export function recursionSeedSource(nodes: readonly RecursionNode[]): string {
  return nodes.map(({ name, body }) =>
    body.kind === "record"
      ? `type ${name} = { v: int }`
      : name === "All"
      ? `type All = ${
        body.kind === "union" ? body.members.join(" | ") : "Leaf"
      }`
      : `type ${name} = Leaf`
  ).join("\n") + "\n";
}
