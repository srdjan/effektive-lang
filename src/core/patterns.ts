// The pattern domain of a match subject. Given the type of a
// subject, `domainOf` says which pattern forms apply and which values a complete
// match must cover. The functions here are pure. The body checker walks the
// arms and reports the diagnostics.

import { DURATION_ID, type ErrorId, INSTANT_ID, type TypeId } from "./ir.ts";
import {
  flattenUnion,
  MAX_DEPTH,
  type TypeRef,
  type TypeTable,
} from "./types.ts";
import { isErrorId } from "./ids.ts";
import { emptyMap, emptySet, setFrom } from "./runtime.ts";

export type LiteralValue = string | number | boolean | null;
export type TaggedFieldName = string;
export type LiteralDescription = string;

/** One record member of a tagged union, with the literal values of each literal field. */
type TaggedMember = {
  readonly type: TypeRef;
  readonly literals: ReadonlyMap<string, readonly LiteralValue[]>;
};

export type Domain =
  /** `Option<T>`: arms `Some(x)` and `None`. */
  | { readonly kind: "option"; readonly element: TypeRef }
  /** One or more named errors or data types, and nothing else: arms `Name(x)`. */
  | { readonly kind: "nominal"; readonly ids: readonly (TypeId | ErrorId)[] }
  /** Named errors or data types together with other members. No arm applies. */
  | { readonly kind: "mixed" }
  /** Records with literal discriminator fields: arms `{ kind: "lit", ...name }`. */
  | { readonly kind: "tagged"; readonly members: readonly TaggedMember[] }
  /** A closed set of literal values, including `boolean`. */
  | { readonly kind: "literals"; readonly values: readonly LiteralValue[] }
  /**
   * A union with a `null` member and a member that is not a literal. The arms are
   * `null`, `_`, and a binding that has the type `rest`, the union without `null`.
   */
  | {
    readonly kind: "nullable";
    readonly subject: TypeRef;
    readonly rest: TypeRef;
  }
  /** An unbounded primitive. A complete match needs `_`. */
  | {
    readonly kind: "open";
    readonly primitive: "string" | "int" | "number";
    /** The subject is a closed unit: `Duration` admits duration literals, `Instant` admits no bare literal. */
    readonly closedUnit?: "duration" | "instant";
  }
  /** The subject has the error type. The checker reports nothing about it. */
  | { readonly kind: "error" }
  | { readonly kind: "unsupported" };

/**
 * The members of a type after aliases unfold and unions flatten. A type that is
 * not a union has itself as the only member.
 */
export function flattenMembers(table: TypeTable, ref: TypeRef): TypeRef[] {
  return flattenUnion(table, ref, (r) => table.unfold(r));
}

/** As `flattenMembers`, but an alias with identity stops the unfold. */
export function flattenIdentityMembers(
  table: TypeTable,
  ref: TypeRef,
): TypeRef[] {
  return flattenUnion(table, ref, (r) => table.unfoldTransparent(r));
}

function literalValuesOf(
  table: TypeTable,
  ref: TypeRef,
): LiteralValue[] | undefined {
  const values: LiteralValue[] = [];
  for (const member of flattenMembers(table, ref)) {
    const node = table.node(member);
    if (node.kind === "literal") {
      values[values.length] = node.value;
    } else if (node.kind === "primitive" && node.name === "boolean") {
      values[values.length] = true;
      values[values.length] = false;
    } else {
      return undefined;
    }
  }
  return values;
}

function unique(values: readonly LiteralValue[]): LiteralValue[] {
  return [...setFrom(values)];
}

export function isNull(table: TypeTable, ref: TypeRef): boolean {
  const node = table.node(table.unfold(ref));
  return node.kind === "literal" && node.value === null;
}

export function isIntegerType(table: TypeTable, ref: TypeRef): boolean {
  return flattenMembers(table, ref).every((member) => {
    const node = table.node(member);
    return node.kind === "primitive"
      ? node.name === "int"
      : node.kind === "literal" && typeof node.value === "number" &&
        Number.isSafeInteger(node.value);
  });
}

/**
 * The `nullable` domain of a subject, or undefined. A null member is an identity
 * member that unfolds to the literal `null`. A literal-only union keeps its literal
 * arms, and an identity member that hides a `null` in its body keeps no domain.
 */
function nullableOf(table: TypeTable, subject: TypeRef): Domain | undefined {
  const members = flattenIdentityMembers(table, subject);
  const rest = members.filter((m) => !isNull(table, m));
  if (rest.length === members.length) return undefined;
  if (literalValuesOf(table, subject) !== undefined) return undefined;
  if (
    rest.some((m) => flattenMembers(table, m).some((p) => isNull(table, p)))
  ) {
    return undefined;
  }
  return {
    kind: "nullable",
    subject: subject,
    rest: table.union(rest),
  };
}

export function domainOf(table: TypeTable, subject: TypeRef): Domain {
  const members = flattenMembers(table, subject);
  const nodes = members.map((m) => table.node(m));
  if (nodes.some((n) => n.kind === "error")) return { kind: "error" };

  if (nodes.length === 1 && nodes[0].kind === "option") {
    return { kind: "option", element: nodes[0].element };
  }

  const nullable = nullableOf(table, subject);
  if (nullable !== undefined) return nullable;

  // A tagged record is a name here, so the walk stops at each identity.
  const named = flattenIdentityMembers(table, subject).map((m) =>
    table.node(m)
  );
  const nominal: (TypeId | ErrorId)[] = [];
  for (const n of named) {
    if (n.kind === "named" && table.isErrorOrTagged(n.id)) {
      nominal[nominal.length] = n.id;
    }
  }
  if (nominal.length > 0) {
    return nominal.length === named.length
      ? { kind: "nominal", ids: [...setFrom(nominal)].sort() }
      : { kind: "mixed" };
  }

  const literals = literalValuesOf(table, subject);
  if (literals !== undefined && literals.length > 0) {
    return { kind: "literals", values: unique(literals) };
  }

  if (nodes.length > 0 && nodes.every((n) => n.kind === "record")) {
    const tagged: TaggedMember[] = [];
    for (const entry of members.entries()) {
      const index = entry[0];
      const member = entry[1];
      const node = nodes[index];
      let fields = emptyMap<string, readonly LiteralValue[]>();
      if (node.kind === "record") {
        for (const field of node.fields) {
          const values = literalValuesOf(table, field.type);
          if (!field.optional && values !== undefined && values.length > 0) {
            fields = fields.set(field.name, unique(values));
          }
        }
      }
      tagged[tagged.length] = { type: member, literals: fields };
    }
    return { kind: "tagged", members: tagged };
  }

  if (nodes.length === 1) {
    const only = nodes[0];
    if (
      only.kind === "primitive" &&
      (only.name === "string" || only.name === "int" ||
        only.name === "number")
    ) {
      if (named.length === 1 && named[0].kind === "named") {
        if (named[0].id === DURATION_ID) {
          return { kind: "open", primitive: only.name, closedUnit: "duration" };
        }
        if (named[0].id === INSTANT_ID) {
          return { kind: "open", primitive: only.name, closedUnit: "instant" };
        }
      }
      return { kind: "open", primitive: only.name };
    }
  }
  return { kind: "unsupported" };
}

/** All values of the discriminator field across the members of a tagged union. */
export function taggedValues(
  members: readonly TaggedMember[],
  field: TaggedFieldName,
): LiteralValue[] {
  const values: LiteralValue[] = [];
  for (const member of members) {
    for (const literal of member.literals.get(field) ?? []) {
      values[values.length] = literal;
    }
  }
  return unique(values);
}

/** The members whose discriminator field admits `value`. */
export function narrowTagged(
  table: TypeTable,
  members: readonly TaggedMember[],
  field: TaggedFieldName,
  value: LiteralValue,
): TaggedMember[] {
  return members.filter((m) => {
    const node = table.node(m.type);
    const discriminator = node.kind === "record"
      ? node.fields.find((f) => f.name === field)
      : undefined;
    return discriminator !== undefined &&
      literalMayEqual(table, discriminator.type, value, undefined);
  });
}

/** Runtime equality sees the erased base of a type with identity and may inspect unknown data. */
function literalMayEqual(
  table: TypeTable,
  type: TypeRef,
  value: LiteralValue,
  seen: ReadonlySet<TypeRef> | undefined,
): boolean {
  const resolvedSeen = seen ?? emptySet<TypeRef>();
  // Keep a possible member when an invalid cycle or depth prevents a proof.
  if (resolvedSeen.has(type) || resolvedSeen.size >= MAX_DEPTH) return true;
  const next = setFrom(resolvedSeen).add(type);
  const node = table.node(type);
  if (node.kind === "named") {
    if (isErrorId(node.id)) return false;
    const base = table.aliasOf(node.id) ?? table.identityBaseOf(node.id);
    return base !== undefined && literalMayEqual(table, base, value, next);
  }
  if (node.kind === "union") {
    return node.members.some((m) => literalMayEqual(table, m, value, next));
  }
  if (node.kind === "primitive" && node.name === "unknown") return true;
  return table.isAssignable(table.literal(value), type);
}

export function describeLiteral(value: LiteralValue): LiteralDescription {
  return JSON.stringify(value);
}
