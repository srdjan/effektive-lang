// Checks of the declaration headers: identities, kinds, exports, services,
// type declarations, and error declarations.

import {
  AREA,
  moduleSpan,
  type Report,
  type ValidationPath,
} from "./report.ts";
import { isTrue } from "./guards.ts";
import { emptySet, hasProperty, setFrom } from "../runtime.ts";
import {
  type ErrorDecl,
  type Field,
  isClosedUnitId,
  type ModuleIR,
  type ServiceDecl,
  type Span,
  type Type,
  type TypeDecl,
} from "../ir.ts";
import { checkRefinementDeclaration } from "./refinements.ts";
import { checkLifecycleDecl } from "./lifecycle_checks.ts";
import { containsSecret, dataOnly, unfoldTransparent } from "./typing.ts";
import { type Ctx, flag } from "./world_table.ts";
import {
  checkDeclaredType,
  checkDeferredFields,
  checkFieldNames,
} from "./type_checks.ts";

const KIND_PREFIX = {
  type: "type:",
  error: "error:",
  service: "service:",
  lifecycle: "lifecycle:",
  function: "value:",
  constant: "value:",
} as const;

export function checkServiceDecl(
  ctx: Ctx,
  service: ServiceDecl,
  path: ValidationPath,
  seenMethods: Set<string>,
): Ctx {
  const base = service.id.startsWith("service:")
    ? service.id.slice("service:".length)
    : service.id;
  for (const entry of service.methods.entries()) {
    const m = entry[1];
    const j = entry[0];
    const at = `${path}.methods[${j}]`;
    if (m.id !== `cap:${base}.${m.name}`) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${at}.id`,
        `expected the capability identity cap:${base}.${m.name}, recorded ${m.id}`,
        m.span,
      );
    }
    if (seenMethods.has(m.id)) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${at}.id`,
        `the capability ${m.id} is declared twice`,
        m.span,
      );
    }
    seenMethods = seenMethods.add(m.id);
    ctx = checkDeclaredType(ctx, m.type, `${at}.type`, m.span);
    if (m.type.checked?.some(Boolean)) {
      ctx = flag(
        ctx,
        AREA.contracts,
        `${at}.type.checked`,
        "a service method cannot claim checked entry validation",
        m.span,
      );
    }
    if (
      hasProperty(m, "replayability") &&
      m.replayability !== "readonly" &&
      m.replayability !== "idempotent"
    ) {
      ctx = flag(
        ctx,
        AREA.contracts,
        `${at}.replayability`,
        `replayability must be "readonly" or "idempotent", recorded ${
          String(m.replayability)
        }`,
        m.span,
      );
    }
  }
  return ctx;
}

/** True when a named base type is a non-secret nominal identity, tagged record, or closed unit. */
function isRefinableNamedBase(ctx: Ctx, base: Type): boolean {
  const unfolded = unfoldTransparent(ctx.world.env, base);
  if (unfolded.kind !== "named" || !unfolded.id.startsWith("type:")) {
    return false;
  }
  if (ctx.world.env.secret.has(unfolded.id)) return false;
  return isClosedUnitId(unfolded.id) ||
    ctx.world.env.identities.has(unfolded.id) ||
    ctx.world.env.taggedRecords.has(unfolded.id);
}

/** True when a type body carries its own nominal identity (everything except bare names and non-literal unions). */
function hasIdentity(body: Type): boolean {
  if (body.kind === "named") return false;
  if (body.kind === "union") {
    return body.members.length > 0 &&
      body.members.every((member) => member.kind === "literal");
  }
  return true;
}

export function checkTypeDecl(
  ctx: Ctx,
  d: TypeDecl,
  path: ValidationPath,
): Ctx {
  ctx = checkRefinementDeclaration(ctx, d, path);
  const hasSealed = hasProperty(d.definition, "sealed");
  const sealed = d.definition.kind === "nominal"
    ? d.definition.sealed
    : undefined;
  if (
    hasSealed &&
    (d.definition.kind !== "nominal" || !isTrue(sealed))
  ) {
    ctx = flag(
      ctx,
      AREA.types,
      `${path}.definition.sealed`,
      "sealed must be true and belongs only to a type with identity",
      d.span,
    );
  }
  if (
    hasProperty(d.definition, "tagged") &&
    (d.definition.kind !== "nominal" || !isTrue(d.definition.tagged) ||
      d.definition.base.kind !== "record")
  ) {
    ctx = flag(
      ctx,
      AREA.types,
      `${path}.definition.tagged`,
      "tagged must be true and belongs only to a nominal definition over a record",
      d.span,
    );
  }
  const hasSecret = hasProperty(d.definition, "secret");
  const secret = d.definition.kind === "nominal"
    ? d.definition.secret
    : undefined;
  if (
    hasSecret &&
    (d.definition.kind !== "nominal" || !isTrue(secret) ||
      isTrue(d.definition.tagged))
  ) {
    ctx = flag(
      ctx,
      AREA.types,
      `${path}.definition.secret`,
      "secret must be true and belongs only to a non-tagged type with identity",
      d.span,
    );
  }
  if (
    d.definition.kind === "alias" &&
    hasIdentity(d.definition.type)
  ) {
    ctx = flag(
      ctx,
      AREA.types,
      `${path}.definition`,
      "a transparent alias cannot wrap a body with identity",
      d.span,
    );
  }
  if (
    d.definition.kind === "nominal" &&
    (isTrue(sealed) || isTrue(secret) || d.predicate !== undefined) &&
    !hasIdentity(d.definition.base) &&
    !(d.predicate !== undefined && isRefinableNamedBase(ctx, d.definition.base))
  ) {
    ctx = flag(
      ctx,
      AREA.types,
      `${path}.definition`,
      "a sealed, secret, or refined nominal definition needs a body with identity",
      d.span,
    );
  }
  if (
    d.definition.kind === "nominal" && isTrue(secret) &&
    !dataOnly(ctx.world.env, d.definition.base, "schema")
  ) {
    ctx = flag(
      ctx,
      AREA.types,
      `${path}.definition.base`,
      "a secret type must wrap schema-compatible data",
      d.span,
    );
  }
  if (
    d.definition.kind === "nominal" && isTrue(d.definition.tagged) &&
    d.definition.base.kind === "record"
  ) {
    return checkDeclarationFields(
      ctx,
      d.definition.base.fields,
      `${path}.definition.base.fields`,
      d.span,
    );
  }
  const type = d.definition.kind === "alias"
    ? d.definition.type
    : d.definition.base;
  const at = d.definition.kind === "alias"
    ? `${path}.definition.type`
    : `${path}.definition.base`;
  return checkDeclaredType(ctx, type, at, d.span);
}

/** Checks the fields of a tagged record or an error: the reserved name _tag, the names, and the types. */
function checkDeclarationFields(
  ctx: Ctx,
  fields: readonly Field[],
  at: string,
  span: Span,
): Ctx {
  for (const entry of fields.entries()) {
    const f = entry[1];
    const i = entry[0];
    if (f.name === "_tag") {
      ctx = flag(
        ctx,
        AREA.types,
        `${at}[${i}]`,
        "the field name _tag is reserved for generated tags",
        span,
      );
    }
  }
  ctx = checkFieldNames(ctx, fields, at, span);
  ctx = checkDeferredFields(ctx, fields, at, span);
  for (const entry of fields.entries()) {
    const f = entry[1];
    const i = entry[0];
    ctx = checkDeclaredType(ctx, f.type, `${at}[${i}].type`, span);
  }
  return ctx;
}

export function checkErrorDecl(
  ctx: Ctx,
  d: ErrorDecl,
  path: ValidationPath,
): Ctx {
  ctx = checkDeclarationFields(ctx, d.fields, `${path}.fields`, d.span);
  for (const entry of d.fields.entries()) {
    const f = entry[1];
    const i = entry[0];
    if (containsSecret(ctx.world.env, f.type)) {
      ctx = flag(
        ctx,
        AREA.types,
        `${path}.fields[${i}].type`,
        `error field ${f.name} cannot hold a secret type`,
        d.span,
      );
    }
  }
  return ctx;
}

export function checkDeclarationHeaders(ctx: Ctx, ir: ModuleIR): Report {
  let seen = emptySet<string>();
  const seenMethods = emptySet<string>();
  let seenLifecycleStates = emptySet<string>();
  for (const entry of ir.declarations.entries()) {
    const d = entry[1];
    const i = entry[0];
    const path = `declarations[${i}]`;
    const expected = `${KIND_PREFIX[d.kind]}${ir.module}#${d.name}`;
    if (d.id !== expected) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.id`,
        `expected the identity ${expected}, recorded ${d.id}`,
        d.span,
      );
    }
    if (seen.has(d.id)) {
      ctx = flag(
        ctx,
        AREA.identity,
        `${path}.id`,
        `the identity ${d.id} is declared twice`,
        d.span,
      );
    }
    seen = seen.add(d.id);
    if (d.kind === "type") ctx = checkTypeDecl(ctx, d, path);
    else if (d.kind === "error") ctx = checkErrorDecl(ctx, d, path);
    else if (d.kind === "service") {
      ctx = checkServiceDecl(ctx, d, path, seenMethods);
    } else if (d.kind === "lifecycle") {
      const checked = checkLifecycleDecl(ctx, d, path, seenLifecycleStates);
      ctx = checked.ctx;
      seenLifecycleStates = checked.seenStates;
    } else {
      ctx = checkDeclaredType(ctx, d.type, `${path}.type`, d.span);
    }
  }
  const declared = setFrom(ir.declarations.map((d) => d.id));
  let exported = emptySet<string>();
  for (const entry of ir.exports.entries()) {
    const id = entry[1];
    const i = entry[0];
    const span = moduleSpan(ir);
    if (!declared.has(id)) {
      ctx = flag(
        ctx,
        AREA.identity,
        `exports[${i}]`,
        `the export ${id} is not declared in this module`,
        span,
      );
    }
    if (exported.has(id)) {
      ctx = flag(
        ctx,
        AREA.identity,
        `exports[${i}]`,
        `the export ${id} appears twice`,
        span,
      );
    }
    exported = exported.add(id);
  }
  return ctx.report;
}
