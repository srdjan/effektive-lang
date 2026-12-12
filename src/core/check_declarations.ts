// The declaration level of the checker. It builds the declarations of a module:
// types, errors, services, and the signatures of module-level consts.
// It reports the declaration diagnostics and does not look at expression bodies.
// The signature model is in signatures.ts, and the type lowering is in
// type_lower.ts. check_expr.ts checks the bodies, and check_project.ts drives the
// whole project.
import { emptyMap, emptySet, mapFrom, setFrom } from "./runtime.ts";
import type { ModuleResolution } from "./resolve.ts";
import { type Diagnostic, normalizeDiagnostics } from "./diagnostics.ts";
import type { DeclEntry } from "./declaration_index.ts";
import {
  type CapabilityId,
  type DeclarationId,
  type ErrorDecl,
  type ErrorId,
  type FunctionType,
  isClosedUnitId,
  type LifecycleDecl,
  type LifecycleId,
  type LifecycleTransition,
  type MethodDecl,
  type ServiceDecl,
  type ServiceId,
  type Type,
  type TypeDecl,
  type TypeId,
  type ValueId,
  type WrittenParts,
} from "./ir.ts";
import {
  isLifecycleStateUnsatisfiable,
  isRefinedTypeUnsatisfiable,
  lifecycleStatesOf,
  reachableLifecycleStates,
  trapLifecycleStates,
} from "./lifecycle.ts";
import { isCycle, stronglyConnectedComponents } from "./graph.ts";
import { flattenIdentityMembers } from "./patterns.ts";
import { predicateFromSource } from "./predicate_source.ts";
import type { Predicate } from "./predicates.ts";
import type { ModuleInfo } from "./project.ts";
import type { Span } from "./source.ts";
import { TokenKind } from "./lex.ts";
import {
  childrenOf,
  decodeString,
  kindOf,
  type NodeId,
  nodeSpan,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
  walk,
} from "./syntax.ts";
import {
  containsDeferredType,
  dataOnly,
  TypeDepthMemo,
  type TypeNode,
  type TypeRef,
  type TypeTable,
} from "./types.ts";
import {
  guardedRecord,
  literalTagOf,
  recursionIsGuarded,
} from "./recursion_guard.ts";
import { referencedIds } from "./referenced_ids.ts";
import { loadGraph, typeToIr } from "./type_ir.ts";
import { showType } from "./type_show.ts";
import {
  capabilityId,
  declarationId,
  type DeclarationPrefix,
  isErrorId,
  isTypeId,
  type ModuleName,
  shortName,
} from "./ids.ts";
import {
  arrowTokenOf,
  functionParts,
  initOf,
  isTypeKind,
  kidsOf,
  kidsOfKind,
  tokenKindOf,
} from "./syntax_queries.ts";
import { compareText } from "./util.ts";
import {
  checkedInputFlags,
  type FunctionSignature,
  type Lowered,
  loweredFunction,
  type ModuleDeclarations,
  type ParameterSignature,
  type SignatureBase,
  type TypeEnv,
  type TypeGraph,
  type ValueSignature,
} from "./signatures.ts";
import {
  checkDeferredSchema,
  type DeferredSchema,
  deferredTypeLowerer,
  isValuePrimitiveName,
  type LoweredField,
  toIrField,
  TypeLowerer,
} from "./type_lower.ts";
type FunctionNode = Extract<TypeNode, {
  readonly kind: "function";
}>;
type TypeNodeInfo =
  & {
    readonly name: string;
    readonly nameSpan: Span;
    readonly start: number;
    readonly refs: ReadonlySet<string>;
  }
  & ({
    readonly kind: "alias" | "tagged";
    readonly id: TypeId;
  } | {
    readonly kind: "error";
    readonly id: ErrorId;
  });
/** A record declaration before tags and recursive definitions are checked. */
type RecordIdentity = {
  readonly entry: DeclEntry;
  readonly id: TypeId;
  readonly index: number;
  readonly literal: readonly LoweredField[] | undefined;
  readonly span: Span;
};
/** The most levels that a type declaration may have, counting its aliases. */
const MAX_TYPE_DEPTH = 128;
type ModuleChecker = {
  readonly run: () => ModuleDeclarations;
};
function createModuleChecker(
  info: ModuleInfo,
  env: TypeEnv,
  servicesById: Map<ServiceId, ServiceDecl>,
  lifecyclesByState: Map<TypeId, LifecycleDecl>,
  checkedExports: boolean,
): ModuleChecker {
  let checker: ModuleChecker;
  let serviceIndex = servicesById;
  let lifecycleIndex = lifecyclesByState;
  const sink: Diagnostic[] = [];
  const deferredSchemas: DeferredSchema[] = [];
  let lowerer = deferredTypeLowerer(env, sink, deferredSchemas);
  const tree: SyntaxTree = env.tree;
  let table: TypeTable = env.table;
  let types: TypeDecl[] = [];
  const errors: ErrorDecl[] = [];
  const nominalFields: {
    readonly subject: string;
    readonly ref: TypeRef;
    readonly span: Span;
  }[] = [];
  const errorFields: {
    readonly subject: string;
    readonly ref: TypeRef;
    readonly span: Span;
  }[] = [];
  const secretTypes: {
    readonly name: string;
    readonly nameSpan: Span;
    readonly ref: TypeRef;
  }[] = [];
  let refinementSpans = emptyMap<TypeId, Span>();
  const recordIdentities: RecordIdentity[] = [];
  const services: ServiceDecl[] = [];
  const lifecycles: LifecycleDecl[] = [];
  let methodTypes = emptyMap<CapabilityId, TypeRef>();
  let values = emptyMap<ValueId, ValueSignature>();
  let exports: DeclarationId[] = [];
  function declarationIdOf<P extends DeclarationPrefix>(
    prefix: P,
    name: string,
  ): `${P}:${string}` {
    return declarationId(prefix, env.module, name);
  }

  /** Returns the first declaration for each name. The resolver reports later declarations as duplicates. */
  function declarationEntries(): DeclEntry[] {
    const index = info.index;
    return index.decls.filter((d) => index.byName.get(d.name) === d);
  }
  /** Orders type declarations so local base types are checked before types that refine them. */
  function orderedTypeEntries(entries: readonly DeclEntry[]): DeclEntry[] {
    const typeEntries = entries.filter((e) => e.kind === "type");
    const byName = mapFrom(typeEntries.map((e) => [e.name, e] as const));
    let state = emptyMap<string, "active" | "done">();
    const ordered: DeclEntry[] = [];
    function visit(entry: DeclEntry): Map<string, "active" | "done"> {
      if (state.has(entry.name)) return state;
      state = state.set(entry.name, "active");
      const deps: DeclEntry[] = [];
      const _walked = walk(tree, entry.node, (node) => {
        if (kindOf(tree, node) !== SyntaxKind.NamedType) return;
        const nameNode = kidsOfKind(tree, node, SyntaxKind.Name)[0];
        if (nameNode === undefined) return;
        const target = env.targets.get(nameNode);
        if (target?.kind !== "type") return;
        const dep = byName.get(shortName(target.id));
        if (
          dep !== undefined &&
          declarationIdOf("type", dep.name) === target.id &&
          dep.name !== entry.name
        ) {
          deps[deps.length] = dep;
        }
      });
      if (_walked !== undefined) {
        return state;
      }
      for (const dep of deps) {
        state = visit(dep);
      }
      state = state.set(entry.name, "done");
      ordered[ordered.length] = entry;
      return state;
    }
    for (const entry of typeEntries) {
      state = visit(entry);
    }
    return ordered;
  }
  function run(): ModuleDeclarations {
    const entries = declarationEntries();
    let infos: TypeNodeInfo[] = [];
    for (const entry of orderedTypeEntries(entries)) {
      infos[infos.length] = checkType(entry);
    }
    for (const entry of entries) {
      if (entry.kind === "error") {
        infos[infos.length] = checkError(entry);
      }
    }
    for (const record of recordIdentities) {
      if (record.entry.taggedSpan !== undefined) checker = tagRecord(record);
    }
    types = types.sort((a, b) => a.span.start - b.span.start);
    infos = infos.sort((a, b) => a.start - b.start);
    checker = reportMissingTags(infos);
    const guarded = checkCycles(infos);
    checker = checkDepths(infos, guarded);
    checker = checkDeferredFields();
    checker = checkSecretTypes();
    lowerer = TypeLowerer(env, sink);
    for (const schema of deferredSchemas) {
      lowerer = checkDeferredSchema(lowerer, schema);
    }
    checker = checkPrimitivePositions();
    for (const entry of entries) {
      if (entry.kind === "service") {
        checker = checkService(entry);
      }
    }
    const localTagged = setFrom<TypeId>(
      types
        .filter((t) =>
          t.definition.kind === "nominal" && Boolean(t.definition.tagged)
        )
        .map((t) => t.id),
    );
    for (const entry of entries) {
      if (entry.kind === "lifecycle") {
        checker = checkLifecycle(entry, localTagged);
      }
    }
    for (const t of types) {
      if (t.predicate === undefined || lifecycleIndex.has(t.id)) continue;
      if (isRefinedTypeUnsatisfiable(table, t.id)) {
        lowerer = lowerer.report(
          "declaration/023",
          `the refinement predicate of \`${t.name}\` is unsatisfiable; no value can inhabit this type`,
          refinementSpans.get(t.id) ?? t.span,
          undefined,
        );
      }
    }
    for (const entry of entries) {
      if (entry.kind === "const") {
        checker = checkConst(entry);
      }
    }
    for (const entry of entries) {
      if (!entry.exported) {
        continue;
      }
      const prefix = entry.kind === "const" ? "value" : entry.kind;
      exports[exports.length] = declarationIdOf(prefix, entry.name);
    }
    exports = exports.sort(compareText);
    return {
      module: env.module,
      env: env,
      types: types,
      errors: errors,
      services: services,
      lifecycles: lifecycles,
      methodTypes: methodTypes,
      values: values,
      exports: exports,
      diagnostics: normalizeDiagnostics(sink),
    };
  }
  /** Checks that primitive type nodes occur only inside type or error declarations. */
  function checkPrimitivePositions(): ModuleChecker {
    return walk(tree, tree.root, (node) => {
      const kind = kindOf(tree, node);
      if (
        kind === SyntaxKind.TypeDecl || kind === SyntaxKind.ErrorDecl ||
        kind === SyntaxKind.Error
      ) {
        return false;
      }
      if (
        kind === SyntaxKind.LiteralType || isPrimitiveName(node)
      ) {
        lowerer = lowerer.report(
          "declaration/013",
          `the primitive type \`${
            nodeText(tree, node)
          }\` can occur only inside a type or error declaration`,
          nodeSpan(tree, node),
          undefined,
        );
      }
    }) ?? checker;
  }

  /** Returns true when a named type resolves to a value primitive. */
  function isPrimitiveName(node: NodeId): boolean {
    if (kindOf(tree, node) !== SyntaxKind.NamedType) {
      return false;
    }
    const nameNode = kidsOfKind(tree, node, SyntaxKind.Name)[0];
    if (nameNode === undefined) {
      return false;
    }
    const target = env.targets.get(nameNode);
    if (target?.kind !== "builtin-type") {
      return false;
    }
    return isValuePrimitiveName(target.name);
  }

  function checkType(entry: DeclEntry): TypeNodeInfo {
    const id = declarationIdOf("type", entry.name);
    const body = kidsOf(tree, entry.node).find((k) =>
      k !== entry.nameNode && kindOf(tree, k) !== SyntaxKind.Error
    );
    let definition: TypeDecl["definition"];
    let record = false;
    let predicate: TypeDecl["predicate"];
    let predicateMessage: string | undefined;
    const refinement =
      kidsOfKind(tree, entry.node, SyntaxKind.RefinementClause)[0];
    // A literal record keeps its field spans, for the tag checks.
    const literal = body !== undefined &&
        kindOf(tree, body) === SyntaxKind.RecordType
      ? lowerer.fields(body, false)
      : undefined;
    let lowered: Lowered;
    if (body === undefined) {
      lowered = lowerer.errorLowered();
    } else if (literal !== undefined) {
      lowered = lowerer.recordOf(literal);
    } else {
      lowered = lowerer.lower(body);
    }
    const refinedNamedBase = refinement !== undefined &&
      isRefinableNamedBody(lowered.ref);
    if (body !== undefined && (hasIdentity(lowered.ref) || refinedNamedBase)) {
      if (refinement !== undefined) {
        const compiled = predicateFromSource(
          tree,
          refinement,
          table,
          lowered.ref,
        );
        if (compiled.ok) {
          predicate = compiled.value;
          const messageToken = [...childrenOf(tree, refinement)].find((child) =>
            tokenKindOf(tree, child) === TokenKind.String
          );
          if (messageToken !== undefined) {
            const decoded = decodeString(nodeText(tree, messageToken));
            if (decoded !== undefined && decoded.length === 0) {
              lowerer = lowerer.report(
                "declaration/018",
                "a refinement failure message cannot be empty",
                nodeSpan(tree, messageToken),
                undefined,
              );
            } else if (decoded !== undefined) {
              predicateMessage = decoded;
            }
          }
        } else {
          lowerer = lowerer.report(
            "declaration/018",
            compiled.error.message,
            compiled.error.span,
            undefined,
          );
        }
      }
      if (entry.secret && entry.taggedSpan !== undefined) {
        lowerer = lowerer.report(
          "declaration/017",
          "`secret` cannot be combined with `tagged type`",
          entry.taggedSpan,
          undefined,
        );
      }
      if (entry.secret) {
        table = table.defineSecret(
          id,
          lowered.ref,
          entry.sealed,
          predicate,
        );
        secretTypes[secretTypes.length] = {
          name: entry.name,
          nameSpan: entry.nameSpan,
          ref: lowered.ref,
        };
      } else {
        table = table.defineIdentity(
          id,
          lowered.ref,
          entry.sealed,
          false,
          predicate,
        );
      }
      record = lowered.ir.kind === "record";
      let nominalFlags: {
        readonly sealed?: true;
        readonly secret?: true;
      } = {};
      if (entry.sealed) nominalFlags = { ...nominalFlags, sealed: true };
      if (entry.secret) nominalFlags = { ...nominalFlags, secret: true };
      definition = {
        ...nominalFlags,
        kind: "nominal",
        base: lowered.ir,
      };
    } else {
      table = table.defineAlias(
        id,
        lowered.ref,
        false,
      );
      if (refinement !== undefined) {
        lowerer = lowerer.report(
          "declaration/018",
          `the transparent alias \`${entry.name}\` cannot have a refinement`,
          nodeSpan(tree, refinement),
          undefined,
        );
      }
      if (
        entry.secret && body !== undefined &&
        entry.taggedSpan === undefined &&
        table.node(lowered.ref).kind !== "error"
      ) {
        lowerer = lowerer.report(
          "declaration/017",
          `\`secret\` needs a type with identity, and the body of \`${entry.name}\` is a union with a non-literal member or a bare name`,
          entry.nameSpan,
          undefined,
        );
      } else if (
        entry.sealed && body !== undefined &&
        entry.taggedSpan === undefined &&
        table.node(lowered.ref).kind !== "error"
      ) {
        lowerer = lowerer.report(
          "declaration/017",
          `\`sealed\` needs a type with identity, and the body of \`${entry.name}\` is a union with a non-literal member or a bare name`,
          entry.nameSpan,
          undefined,
        );
      }
      if (entry.secret && entry.taggedSpan !== undefined) {
        lowerer = lowerer.report(
          "declaration/017",
          "`secret` cannot be combined with `tagged type`",
          entry.taggedSpan,
          undefined,
        );
      }
      definition = { kind: "alias", type: lowered.ir };
    }
    let declarationOptions: {
      readonly predicate?: Predicate;
      readonly predicateMessage?: string;
    } = {};
    if (predicate !== undefined) {
      declarationOptions = predicateMessage === undefined
        ? { predicate: predicate }
        : { predicate: predicate, predicateMessage: predicateMessage };
      if (refinement !== undefined) {
        refinementSpans = refinementSpans.set(id, nodeSpan(tree, refinement));
      }
    }
    types[types.length] = {
      ...declarationOptions,
      kind: "type",
      id: id,
      name: entry.name,
      definition: definition,
      span: entry.span,
    };
    let refs = emptySet<string>();
    refs = referencedIds(
      definition.kind === "alias" ? definition.type : definition.base,
      refs,
    );
    if (record && !entry.secret) {
      recordIdentities[recordIdentities.length] = {
        entry: entry,
        id: id,
        index: types.length - 1,
        literal: literal,
        span: nodeSpan(tree, body ?? entry.node),
      };
    } else if (
      !entry.secret &&
      entry.taggedSpan !== undefined && !entry.broken &&
      table.node(lowered.ref).kind !== "error"
    ) {
      lowerer = lowerer.report(
        "declaration/021",
        "`tagged type` requires a record identity",
        entry.taggedSpan,
        undefined,
      );
    }
    return {
      id: id,
      name: entry.name,
      nameSpan: entry.nameSpan,
      start: entry.span.start,
      kind: record && !entry.secret && entry.taggedSpan !== undefined
        ? "tagged"
        : "alias",
      refs: refs,
    };
  }

  /** Returns true when the type body gives the declaration an identity. */
  function hasIdentity(body: TypeRef): boolean {
    const node = table.node(body);
    if (node.kind === "named" || node.kind === "error") {
      return false;
    }
    if (node.kind === "union") {
      return node.members.every((m) => table.node(m).kind === "literal");
    }
    return true;
  }

  /** Returns true when the type body is a non-secret nominal identity (or closed unit) that can carry a stacked refinement. */
  function isRefinableNamedBody(body: TypeRef): boolean {
    const unfolded = table.unfoldTransparent(body);
    const node = table.node(unfolded);
    if (node.kind !== "named" || !isTypeId(node.id)) return false;
    if (table.isSecret(node.id)) return false;
    return isClosedUnitId(node.id) ||
      table.nominalBodyOf(node.id) !== undefined;
  }

  /** Report unmarked records where the old union rule would have given them tags. */
  function reportMissingTags(infos: readonly TypeNodeInfo[]): ModuleChecker {
    const unmarked = recordIdentities.filter((record) =>
      record.entry.taggedSpan === undefined
    );
    if (unmarked.length === 0) return checker;
    const local = setFrom(recordIdentities.map((r) => r.id));
    for (const info of infos) {
      if (info.kind !== "alias" || table.isIdentity(info.id)) {
        continue;
      }
      const body = table.aliasOf(info.id);
      if (
        body === undefined || table.node(body).kind !== "union"
      ) {
        continue;
      }
      const members = flattenIdentityMembers(table, body).map((
        m,
      ) => table.node(m));
      const ok = members.every((n) =>
        n.kind === "named" &&
        (isErrorId(n.id) ||
          (isTypeId(n.id) &&
            (local.has(n.id) ||
              table.taggedRecordOf(n.id) !== undefined)))
      );
      if (!ok) {
        continue;
      }
      const required = unmarked.filter((record) =>
        members.some((member) =>
          member.kind === "named" && member.id === record.id
        )
      );
      if (required.length > 0) {
        lowerer = lowerer.report(
          "declaration/022",
          `write \`tagged type\` on ${
            required.map((record) => `\`${record.entry.name}\``).join(", ")
          }`,
          info.nameSpan,
          undefined,
        );
      }
    }
    return checker;
  }

  /** Marks one record identity as tagged and checks its fields. */
  function tagRecord(record: RecordIdentity): ModuleChecker {
    const entry = record.entry;
    const id = record.id;
    const literal = record.literal;
    const span = record.span;
    const declaration = types[record.index];
    const definition = declaration.definition;
    if (definition.kind !== "nominal") {
      return checker;
    }
    const aliased = table.aliasOf(id);
    if (aliased === undefined) {
      return checker;
    }
    const node = table.node(aliased);
    let body = aliased;
    let base = definition.base;
    if (node.kind === "record" && node.fields.some((f) => f.name === "_tag")) {
      lowerer = lowerer.report(
        "declaration/009",
        "the field name `_tag` is reserved for generated tags",
        literal?.find((f) => f.name === "_tag")?.span ?? span,
        undefined,
      );
      // The record loses the reserved field, so its uses report nothing more.
      body = table.record(
        node.fields.filter((f) => f.name !== "_tag"),
      );
      if (base.kind === "record") {
        base = {
          kind: "record",
          fields: base.fields.filter((f) => f.name !== "_tag"),
        };
      }
    }
    table = table.defineTagged(
      id,
      body,
      entry.sealed,
      table.predicateOf(id),
    );
    if (literal !== undefined) {
      for (const field of literal) {
        if (field.name === "_tag") {
          continue;
        }
        nominalFields[nominalFields.length] = {
          subject: `the field \`${field.name}\``,
          ref: field.type.ref,
          span: field.typeSpan,
        };
      }
    } else {
      nominalFields[nominalFields.length] = {
        subject: `the body of \`${entry.name}\``,
        ref: table.aliasOf(id) ?? table.error,
        span: span,
      };
    }
    types[record.index] = {
      ...declaration,
      definition: {
        ...(entry.sealed ? { sealed: true as const } : {}),
        kind: "nominal",
        base: base,
        tagged: true,
      },
    };
    return checker;
  }
  function checkError(entry: DeclEntry): TypeNodeInfo {
    const id = declarationIdOf("error", entry.name);
    const record = kidsOfKind(tree, entry.node, SyntaxKind.RecordType)[0];
    const fields = record === undefined ? [] : lowerer.fields(record, true);
    for (const field of fields) {
      const entryField = {
        subject: `the field \`${field.name}\``,
        ref: field.type.ref,
        span: field.typeSpan,
      };
      nominalFields[nominalFields.length] = entryField;
      errorFields[errorFields.length] = entryField;
    }
    table = table.defineError(
      id,
      record === undefined ? table.error : lowerer.recordOf(fields).ref,
    );
    errors[errors.length] = {
      kind: "error",
      id: id,
      name: entry.name,
      fields: fields.map(toIrField),
      span: entry.span,
    };
    let refs = emptySet<string>();
    for (const field of fields) {
      refs = referencedIds(field.type.ir, refs);
    }
    return {
      id: id,
      name: entry.name,
      nameSpan: entry.nameSpan,
      start: entry.span.start,
      kind: "error",
      refs: refs,
    };
  }

  /** Reports unguarded recursive definitions. Returns aliases that remain guarded records. */
  function checkCycles(
    typeInfos: readonly TypeNodeInfo[],
  ): ReadonlySet<TypeId> {
    let guardedAliases = emptySet<TypeId>();
    // The search starts from the declarations in source order, and follows the
    // references of each one in text order.
    const nodes = typeInfos;
    let indexOfId = emptyMap<string, number>();
    for (const indexedNode of nodes.entries()) {
      const n = indexedNode[0];
      const node = indexedNode[1];
      indexOfId = indexOfId.set(node.id, n);
    }
    const edges = nodes.map((node) =>
      [...node.refs].sort(compareText).flatMap((ref) => {
        const target = indexOfId.get(ref);
        return target === undefined ? [] : [target];
      })
    );
    const components: TypeNodeInfo[][] = [];
    for (const members of stronglyConnectedComponents(nodes.length, edges)) {
      const component = members.map((n) => nodes[n]);
      if (isCycle(members, edges)) {
        components[components.length] = component;
      }
    }
    for (let component of components) {
      component = component.sort((a, b) => a.start - b.start);
      const first = component[0];
      if (guardedDataGroup(component)) {
        continue;
      }
      if (component.length === 1 && first.kind === "alias") {
        const declaration = types.find((d) => d.id === first.id);
        const aliased = table.aliasOf(first.id);
        const definition = declaration?.definition;
        // An untagged record identity is a guarded alias like a record alias.
        let body: Type | undefined;
        if (definition?.kind === "alias") {
          body = definition.type;
        } else if (definition?.kind === "nominal") {
          body = definition.base;
        }
        if (
          body !== undefined &&
          !(definition?.kind === "nominal" &&
            definition.secret !== undefined) &&
          guardedRecord(
            body,
            first.id,
            (type) => literalTag(type),
          ) &&
          aliased !== undefined &&
          dataOnly(table, aliased, "schema", false)
        ) {
          guardedAliases = guardedAliases.add(first.id);
          if (definition?.kind === "nominal") {
            table = table.defineIdentity(
              first.id,
              aliased,
              typeof definition.sealed === "boolean" && definition.sealed,
              true,
              table.predicateOf(first.id),
            );
          } else {
            table = table.defineAlias(
              first.id,
              aliased,
              true,
            );
          }
          continue;
        }
      }
      const names = component.map((m) => m.name);
      lowerer = lowerer.report(
        "declaration/007",
        component.length === 1
          ? `the type \`${first.name}\` is defined in terms of itself`
          : `recursive type definition: ${names.join(" -> ")} -> ${names[0]}`,
        first.nameSpan,
        component.slice(1).map((m) => ({
          span: m.nameSpan,
          message: "also part of the cycle",
        })),
      );
      for (const member of component) {
        if (member.kind === "alias") {
          table = table.defineAlias(
            member.id,
            table.error,
            false,
          );
        }
      }
    }
    return guardedAliases;
  }

  /** Returns true when every cycle in a tagged data group passes through a recursion guard. */
  function guardedDataGroup(
    component: readonly TypeNodeInfo[],
  ): boolean {
    if (!component.some((m) => m.kind === "tagged")) {
      return false;
    }
    if (
      !component.every((m) => {
        if (m.kind !== "tagged" && m.kind !== "alias") return false;
        const ref = table.taggedRecordOf(m.id) ?? table.aliasOf(m.id);
        return ref !== undefined && dataOnly(table, ref, "schema", false);
      })
    ) {
      return false;
    }
    const roots = component.map((m): Type[] => {
      const declaration = types.find((d) => d.id === m.id);
      const definition = declaration?.definition;
      // The record keeps the optional flag of each field.
      if (definition?.kind === "nominal") {
        return [definition.base];
      }
      return definition?.kind === "alias" ? [definition.type] : [];
    });
    return recursionIsGuarded(
      component.map((m) => ({ id: m.id, tagged: m.kind === "tagged" })),
      roots,
    );
  }

  /** Returns the string value of a literal tag after transparent alias expansion. */
  function literalTag(type: Type): string | undefined {
    return literalTagOf(type, (id): Type | undefined => {
      if (!isTypeId(id)) {
        return undefined;
      }
      const target = table.aliasOf(id);
      const node = target === undefined ? undefined : table.node(target);
      return node?.kind === "literal" || node?.kind === "named"
        ? node
        : undefined;
    });
  }

  /** Reports aliases that exceed the maximum depth and replaces each alias with the error type. */
  function checkDepths(
    typeInfos: readonly TypeNodeInfo[],
    guardedAliases: ReadonlySet<TypeId>,
  ): ModuleChecker {
    const memo = TypeDepthMemo();
    for (const info of typeInfos) {
      if (info.kind !== "alias" && info.kind !== "tagged") {
        continue;
      }
      if (guardedAliases.has(info.id)) {
        continue;
      }
      const body = table.aliasOf(info.id);
      if (body === undefined) {
        continue;
      }
      if (!table.exceedsDepth(body, MAX_TYPE_DEPTH, memo)) {
        continue;
      }
      lowerer = lowerer.report(
        "declaration/012",
        `the type \`${info.name}\` is nested deeper than ${MAX_TYPE_DEPTH} levels, counting the levels inside its aliases`,
        info.nameSpan,
        undefined,
      );
      table = table.defineAlias(
        info.id,
        table.error,
        false,
      );
    }
    return checker;
  }

  /** Rejects function and deferred types in tagged records and errors, and secrets in errors. */
  function checkDeferredFields(): ModuleChecker {
    for (const field of nominalFields) {
      if (containsDeferredType(table, field.ref)) {
        lowerer = lowerer.report(
          "declaration/015",
          `${field.subject} has a function or deferred type, which a tagged record or error declaration cannot hold`,
          field.span,
          undefined,
        );
      }
    }
    for (const field of errorFields) {
      const secret = table.secretOf(field.ref);
      if (secret !== undefined) {
        lowerer = lowerer.report(
          "secret/001",
          `${field.subject} holds secret type \`${
            shortName(secret)
          }\`, which cannot appear in an error declaration; use \`declassify\` only at an authorized boundary`,
          field.span,
          undefined,
        );
      }
    }
    return checker;
  }

  /** Rejects secret types whose base is not schema-compatible data. */
  function checkSecretTypes(): ModuleChecker {
    for (const item of secretTypes) {
      if (!dataOnly(table, item.ref, "schema", true)) {
        lowerer = lowerer.report(
          "declaration/017",
          `the secret type \`${item.name}\` must wrap data-only values, not ${
            showType(table, item.ref)
          }`,
          item.nameSpan,
          undefined,
        );
      }
    }
    return checker;
  }

  function checkService(entry: DeclEntry): ModuleChecker {
    const id = declarationIdOf("service", entry.name);
    const methods: MethodDecl[] = [];
    for (const method of entry.methodList) {
      if (entry.methods.get(method.name) !== method) {
        continue;
      }
      const parts = kidsOf(tree, method.node);
      const writtenParts = functionParts(tree, method.node);
      const paramList = writtenParts.paramList;
      const fails = writtenParts.fails;
      const parameters = paramList === undefined
        ? []
        : lowerer.parameters(paramList);
      const resultNode = parts.find((k) =>
        k !== method.nameNode && k !== paramList && k !== fails
      );
      const result = resultNode === undefined
        ? lowerer.errorLowered()
        : lowerer.lower(resultNode);
      const failures = lowerer.failures(fails);
      const type = loweredFunction(
        table,
        { mode: "effect", failures: failures, requirements: [] },
        parameters.map((p) => p.type),
        result,
        undefined,
      );
      const capability: CapabilityId = capabilityId(
        env.module,
        entry.name,
        method.name,
      );
      methodTypes = methodTypes.set(
        capability,
        type.ref,
      );
      const methodDecl: MethodDecl = {
        id: capability,
        name: method.name,
        type: type.ir,
        span: method.span,
      };
      methods[methods.length] = method.replayability === undefined
        ? methodDecl
        : { ...methodDecl, replayability: method.replayability };
    }
    const declaration: ServiceDecl = {
      kind: "service",
      id: id,
      name: entry.name,
      methods: methods,
      span: entry.span,
    };
    services[services.length] = declaration;
    serviceIndex = serviceIndex.set(id, declaration);
    return checker;
  }
  function checkLifecycle(
    entry: DeclEntry,
    localTagged: ReadonlySet<TypeId>,
  ): ModuleChecker {
    const id: LifecycleId = declarationIdOf("lifecycle", entry.name);
    let initialSet = emptySet<TypeId>();
    let terminalSet = emptySet<TypeId>();
    let edges = emptyMap<TypeId, Set<TypeId>>();
    let stateSpans = emptyMap<TypeId, Span>();
    let outgoingSpans = emptyMap<TypeId, Span>();
    let sawInitialClause = false;

    function recordStateSpan(stateId: TypeId, span: Span): Map<TypeId, Span> {
      if (!stateSpans.has(stateId)) {
        stateSpans = stateSpans.set(stateId, span);
      }
      return stateSpans;
    }

    function resolveState(nameNode: NodeId): TypeId | undefined {
      const target = env.targets.get(nameNode);
      if (target === undefined || target.kind === "unresolved") {
        return undefined;
      }
      const span = nodeSpan(tree, nameNode);
      if (target.kind !== "type" || !localTagged.has(target.id)) {
        const name = nodeText(tree, nameNode);
        lowerer = lowerer.report(
          "lifecycle/001",
          `lifecycle state \`${name}\` must be a local \`tagged type\` declared in this module`,
          span,
          undefined,
        );
        return undefined;
      }
      const existingOwner = lifecycleIndex.get(target.id);
      if (existingOwner !== undefined && existingOwner.id !== id) {
        lowerer = lowerer.report(
          "lifecycle/001",
          `state \`${
            shortName(target.id)
          }\` already belongs to lifecycle \`${existingOwner.name}\``,
          span,
          undefined,
        );
        return undefined;
      }
      stateSpans = recordStateSpan(target.id, span);
      return target.id;
    }

    for (const clause of kidsOf(tree, entry.node)) {
      const ck = kindOf(tree, clause);
      if (ck === SyntaxKind.LifecycleInitial) {
        sawInitialClause = true;
        for (const nameNode of kidsOfKind(tree, clause, SyntaxKind.Name)) {
          const stateId = resolveState(nameNode);
          if (stateId === undefined) continue;
          if (initialSet.has(stateId)) {
            lowerer = lowerer.report(
              "lifecycle/001",
              `duplicate initial state \`${
                shortName(stateId)
              }\` in lifecycle \`${entry.name}\``,
              nodeSpan(tree, nameNode),
              undefined,
            );
          } else {
            initialSet = initialSet.add(stateId);
          }
        }
      } else if (ck === SyntaxKind.LifecycleTerminal) {
        for (const nameNode of kidsOfKind(tree, clause, SyntaxKind.Name)) {
          const stateId = resolveState(nameNode);
          if (stateId === undefined) continue;
          if (terminalSet.has(stateId)) {
            lowerer = lowerer.report(
              "lifecycle/001",
              `duplicate terminal state \`${
                shortName(stateId)
              }\` in lifecycle \`${entry.name}\``,
              nodeSpan(tree, nameNode),
              undefined,
            );
          } else {
            terminalSet = terminalSet.add(stateId);
          }
        }
      } else if (ck === SyntaxKind.LifecycleTransition) {
        const names = kidsOfKind(tree, clause, SyntaxKind.Name);
        if (names.length < 2) continue;
        const fromNode = names[0];
        const fromId = resolveState(fromNode);
        if (fromId !== undefined && !outgoingSpans.has(fromId)) {
          outgoingSpans = outgoingSpans.set(fromId, nodeSpan(tree, clause));
        }
        for (const toNode of names.slice(1)) {
          const toId = resolveState(toNode);
          if (fromId === undefined || toId === undefined) continue;
          const existing = edges.get(fromId) ?? emptySet<TypeId>();
          if (existing.has(toId)) {
            lowerer = lowerer.report(
              "lifecycle/001",
              `duplicate transition \`${shortName(fromId)} -> ${
                shortName(toId)
              }\` in lifecycle \`${entry.name}\``,
              nodeSpan(tree, toNode),
              undefined,
            );
          } else {
            edges = edges.set(fromId, existing.add(toId));
          }
        }
      }
    }

    if (initialSet.size === 0 && !sawInitialClause) {
      lowerer = lowerer.report(
        "lifecycle/001",
        `lifecycle \`${entry.name}\` must declare at least one \`initial\` state`,
        entry.nameSpan,
        undefined,
      );
    }

    for (const termId of [...terminalSet].sort(compareText)) {
      if (edges.has(termId)) {
        lowerer = lowerer.report(
          "lifecycle/001",
          `terminal state \`${
            shortName(termId)
          }\` in lifecycle \`${entry.name}\` cannot have outgoing transitions`,
          outgoingSpans.get(termId) ?? stateSpans.get(termId) ?? entry.nameSpan,
          undefined,
        );
      }
    }

    const transitions: LifecycleTransition[] = [...edges.entries()]
      .sort((a, b) => compareText(a[0], b[0]))
      .map((item) => ({
        from: item[0],
        to: [...item[1]].sort(compareText),
      }));

    const declaration: LifecycleDecl = {
      kind: "lifecycle",
      id: id,
      name: entry.name,
      initial: [...initialSet].sort(compareText),
      transitions: transitions,
      terminal: [...terminalSet].sort(compareText),
      span: entry.span,
    };

    const allStates = lifecycleStatesOf(declaration);
    if (declaration.initial.length > 0) {
      const reachable = reachableLifecycleStates(declaration);
      for (const stateId of allStates) {
        if (!reachable.has(stateId)) {
          lowerer = lowerer.report(
            "lifecycle/002",
            `state \`${
              shortName(stateId)
            }\` in lifecycle \`${entry.name}\` is unreachable from any initial state`,
            stateSpans.get(stateId) ?? entry.nameSpan,
            undefined,
          );
        }
      }
    }

    for (const trapId of trapLifecycleStates(declaration)) {
      const msg = declaration.terminal.length > 0
        ? `non-terminal state \`${
          shortName(trapId)
        }\` in lifecycle \`${entry.name}\` cannot reach any terminal state`
        : `state \`${
          shortName(trapId)
        }\` in lifecycle \`${entry.name}\` has no outgoing transitions and is not declared \`terminal\``;
      lowerer = lowerer.report(
        "lifecycle/003",
        msg,
        stateSpans.get(trapId) ?? entry.nameSpan,
        undefined,
      );
    }

    for (const stateId of allStates) {
      if (isLifecycleStateUnsatisfiable(table, stateId)) {
        lowerer = lowerer.report(
          "lifecycle/004",
          `state \`${
            shortName(stateId)
          }\` in lifecycle \`${entry.name}\` has an unsatisfiable \`where\` invariant`,
          stateSpans.get(stateId) ?? entry.nameSpan,
          undefined,
        );
      }
    }

    lifecycles[lifecycles.length] = declaration;
    for (const stateId of allStates) {
      if (!lifecycleIndex.has(stateId)) {
        lifecycleIndex = lifecycleIndex.set(stateId, declaration);
      }
    }
    return checker;
  }
  function base(entry: DeclEntry): SignatureBase {
    return {
      name: entry.name,
      exported: entry.exported,
      node: entry.node,
      nameNode: entry.nameNode,
      span: entry.span,
      nameSpan: entry.nameSpan,
    };
  }
  function checkConst(entry: DeclEntry): ModuleChecker {
    const id = declarationIdOf("value", entry.name);
    const rest = kidsOf(tree, entry.node).filter((k) => k !== entry.nameNode);
    const bindingNode = rest.find((k) => isTypeKind(kindOf(tree, k)));
    const init = initOf(tree, entry.node, entry.nameNode);
    const binding = bindingNode === undefined
      ? undefined
      : lowerer.lower(bindingNode);
    if (
      init !== undefined &&
      kindOf(tree, init) === SyntaxKind.ArrowExpr
    ) {
      values = values.set(
        id,
        functionSignature(entry, id, init, binding),
      );
      return checker;
    }
    if (entry.exported && bindingNode === undefined && !entry.broken) {
      lowerer = lowerer.report(
        "declaration/006",
        `the exported constant \`${entry.name}\` needs a type annotation`,
        entry.nameSpan,
        undefined,
      );
    }
    values = values.set(id, {
      ...base(entry),
      kind: "constant",
      id: id,
      type: binding,
    });
    return checker;
  }
  function functionSignature(
    entry: DeclEntry,
    id: ValueId,
    arrow: NodeId,
    binding: Lowered | undefined,
  ): FunctionSignature {
    const writtenParts = functionParts(tree, arrow);
    const paramList = writtenParts.paramList;
    const resultNode = writtenParts.result;
    const failsNode = writtenParts.fails;
    const usesNode = writtenParts.uses;
    const written = paramList === undefined
      ? []
      : lowerer.parameters(paramList);
    // A binding type annotation that is a function type of the same arity supplies
    // the types that the arrow does not write.
    const bindingFunction = binding === undefined
      ? undefined
      : functionOfBinding(binding);
    const bindingFn = bindingFunction?.node.parameters.length === written.length
      ? bindingFunction
      : undefined;
    const arrowToken = arrowTokenOf(tree, arrow);
    const enforceCheckedExport = checkedExports && entry.exported &&
      arrowToken !== undefined &&
      tokenKindOf(tree, arrowToken) === TokenKind.EffectArrow &&
      bindingFn?.ir.execution !== "pure";
    const parameters: ParameterSignature[] = written.map((p, i) => {
      if (p.annotated) {
        if (
          entry.exported && p.inferred &&
          (bindingFn === undefined ||
            bindingFn.node.parameters[i] === table.unknown)
        ) {
          return {
            ...p,
            omittableUnknown: {
              ...p.span,
              start: p.span.start + p.name.length,
            },
          };
        }
        if (
          enforceCheckedExport && !p.inferred &&
          p.type.ref !== table.unknown &&
          dataOnly(table, p.type.ref, "entry", false) &&
          table.foreignSealedOf(env.module, p.type.ref) === undefined
        ) {
          return { ...p, checkedEntry: true };
        }
        return p;
      }
      if (bindingFn === undefined) return p;
      return {
        ...p,
        type: {
          ref: bindingFn.node.parameters[i],
          ir: bindingFn.ir.parameters[i],
        },
      };
    });
    let result: Lowered | undefined;
    let failures: ErrorId[] = [];
    let requirements: CapabilityId[] = [];
    let annotation: FunctionSignature["annotation"] = "none";
    // A binding type is a type, so it closes every part. An exported function
    // closes its omitted `with` set.
    // It leaves an omitted `fails` clause open, as a local function does.
    let closedParts: WrittenParts = {
      result: false,
      fails: false,
      uses: false,
    };
    if (resultNode !== undefined) {
      result = lowerer.lower(resultNode);
      annotation = "arrow";
      closedParts = { result: true, fails: false, uses: false };
    } else if (bindingFn !== undefined) {
      result = { ref: bindingFn.node.result, ir: bindingFn.ir.result };
      failures = [...bindingFn.ir.effects.failures];
      requirements = [...bindingFn.ir.effects.requirements];
      annotation = "binding";
      closedParts = { result: true, fails: true, uses: true };
    }
    if (annotation !== "binding") {
      const bound = bindingFn !== undefined;
      closedParts = {
        ...closedParts,
        fails: failsNode !== undefined || bound,
        uses: usesNode !== undefined || bound ||
          entry.exported,
      };
      if (closedParts.fails) {
        if (failsNode !== undefined) {
          failures = lowerer.failures(failsNode);
        } else if (bindingFn !== undefined) {
          failures = [...bindingFn.ir.effects.failures];
        } else {
          failures = [];
        }
      }
      if (closedParts.uses) {
        if (usesNode !== undefined) {
          requirements = lowerer.requirements(usesNode);
        } else if (bindingFn !== undefined) {
          requirements = [...bindingFn.ir.effects.requirements];
        } else {
          requirements = [];
        }
      }
    }
    if (!entry.broken && binding !== undefined) {
      checker = checkBindingFits(
        arrow,
        binding,
        bindingFunction,
        parameters,
        result,
        { failures: failures, requirements: requirements },
        entry.exported,
      );
    }
    if (!entry.broken && entry.exported && annotation === "none") {
      lowerer = lowerer.report(
        "declaration/005",
        `the exported function \`${entry.name}\` needs a result annotation`,
        entry.nameSpan,
        undefined,
      );
    }
    const signatureBase = bindingFn?.ir.execution === "pure"
      ? { ...base(entry), expectedExecution: "pure" as const }
      : base(entry);
    return {
      ...signatureBase,
      kind: "function",
      id: id,
      written: closedParts,
      annotation: annotation,
      parameters: parameters,
      result: result,
      failures: failures,
      requirements: requirements,
    };
  }

  /** Returns the function type of a binding annotation after alias expansion. */
  function functionOfBinding(binding: Lowered): {
    node: FunctionNode;
    ir: FunctionType;
  } | undefined {
    const ref = table.unfold(binding.ref);
    const node = table.node(ref);
    if (node.kind !== "function") {
      return undefined;
    }
    const ir = binding.ir.kind === "function"
      ? binding.ir
      : typeToIr(table, ref);
    return ir.kind === "function" ? { node: node, ir: ir } : undefined;
  }

  /** Checks that an annotated arrow fits its binding type. */
  function checkBindingFits(
    arrow: NodeId,
    binding: Lowered,
    fn: {
      node: FunctionNode;
      ir: FunctionType;
    } | undefined,
    parameters: readonly ParameterSignature[],
    result: Lowered | undefined,
    effects: {
      failures: readonly ErrorId[];
      requirements: readonly CapabilityId[];
    },
    exported: boolean,
  ): ModuleChecker {
    const expected = showType(table, binding.ref);
    if (fn === undefined) {
      lowerer = lowerer.report(
        "type-mismatch/003",
        `the value is a function, but ${expected} is expected`,
        nodeSpan(tree, arrow),
        undefined,
      );
      return checker;
    }
    if (result === undefined) {
      // The body infers the result. Only the arity can disagree here.
      if (parameters.length !== fn.ir.parameters.length) {
        lowerer = lowerer.report(
          "type-mismatch/003",
          `the function takes ${parameters.length} parameters, but ${expected} is expected`,
          nodeSpan(tree, arrow),
          undefined,
        );
      }
      return checker;
    }
    const found = table.function({
      execution: fn.ir.execution,
      parameters: parameters.map((p) => p.type.ref),
      checked: checkedInputFlags(
        { exported: exported, parameters: parameters },
        table,
      ),
      result: result.ref,
      failures: effects.failures,
      requirements: effects.requirements,
    });
    if (
      !table.isAssignableIn(
        env.module,
        found,
        binding.ref,
      )
    ) {
      lowerer = lowerer.report(
        "type-mismatch/003",
        `the function has type ${
          showType(table, found)
        }, but ${expected} is expected`,
        nodeSpan(tree, arrow),
        undefined,
      );
    }
    return checker;
  }
  checker = { run: run };
  return checker;
}
/**
 * Checks the declarations of one module. `imported` holds the type graphs of the
 * modules that this module reaches through its imports. The table registers their
 * definitions before it lowers any local type.
 */
export function checkModuleDeclarations(
  info: ModuleInfo,
  resolution: ModuleResolution,
  module: ModuleName,
  table: TypeTable,
  imported: ReadonlyMap<string, TypeGraph>,
): ModuleDeclarations {
  return checkModuleDeclarationsWithOptions(
    info,
    resolution,
    module,
    table,
    imported,
    false,
  );
}

export function checkModuleDeclarationsWithOptions(
  info: ModuleInfo,
  resolution: ModuleResolution,
  module: ModuleName,
  table: TypeTable,
  imported: ReadonlyMap<string, TypeGraph>,
  checkedExports: boolean,
): ModuleDeclarations {
  let services = emptyMap<ServiceId, ServiceDecl>();
  let lifecycles = emptyMap<TypeId, LifecycleDecl>();
  for (const graph of imported.values()) {
    table = loadGraph(table, graph);
    for (const service of graph.services) {
      services = services.set(service.id, service);
    }
    for (const lc of graph.lifecycles ?? []) {
      for (const stateId of lifecycleStatesOf(lc)) {
        if (!lifecycles.has(stateId)) {
          lifecycles = lifecycles.set(stateId, lc);
        }
      }
    }
  }
  const env: TypeEnv = {
    module: module,
    tree: info.tree,
    targets: resolution.targets,
    defectArms: resolution.defectArms,
    table: table,
    services: services,
    lifecycles: lifecycles,
  };
  return createModuleChecker(
    info,
    env,
    services,
    lifecycles,
    checkedExports,
  ).run();
}
