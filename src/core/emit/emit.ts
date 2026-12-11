import { fieldHelperDeclarations } from "./fields.ts";
// The Effect-TS emitter. `emitModule` turns one
// `ModuleIR` into the text of one TypeScript module. It reads only the IR and
// the project configuration. It is synchronous and pure: the caller writes files.
import type { Declaration, DeclarationId, ModuleIR, TypeDecl } from "../ir.ts";
import { emptySet } from "../runtime.ts";
import { trueFlag } from "../util.ts";
import { caught, isInvariantFailure, type Result, rethrow } from "../source.ts";
import { fileNameOf, generatedHeader, sourceMapPathOf } from "../paths.ts";
import { bracketed, type Doc, hard, join, render, spanned } from "./doc.ts";
import {
  constantTypeDoc,
  DeclarationEmitter,
  functionHeaderDoc,
  orderConstants,
  orderTypeLevel,
} from "./decls.ts";
import type { EmittedModule } from "./emitted_module.ts";
import {
  type HelperKey,
  type ImportGroup,
  ModuleState,
} from "./module_state.ts";
import {
  atDeclaration,
  booleanConditionDeclaration,
  divideDeclaration,
  freezeDeclaration,
  hostCheckDeclaration,
  intFunctionDeclaration,
  intSchemaDeclaration,
  outcomeDeclaration,
  remainderDeclaration,
  roundDeclaration,
  scheduleDeclaration,
  sealedDeclaration,
  sortDeclaration,
  tryIntDeclaration,
  unmatchedDeclaration,
} from "./helper_declarations.ts";
export type EmitError = {
  readonly tag: "internal";
  readonly module: string;
  readonly message: string;
};
function importLine(group: ImportGroup): Doc {
  const names = group.names.map((n) => {
    const base = n.exported === n.local
      ? n.exported
      : `${n.exported} as ${n.local}`;
    return n.typeOnly ? `type ${base}` : base;
  });
  return [
    "import ",
    bracketed("{", "}", names, true),
    ` from ${JSON.stringify(group.specifier)};`,
  ];
}
function blankSeparated(sections: readonly (readonly Doc[])[]): Doc {
  return join(
    [hard, hard],
    sections.filter((s) => s.length > 0).map((s) => join(hard, s)),
  );
}
/**
 * A `nominal` type with an untagged body has its identity in the
 * checker only. The emitter reads it as an alias of its base.
 */
function erased<D extends Declaration | TypeDecl>(d: D): D {
  return d.kind === "type" && d.definition.kind === "nominal" &&
      !trueFlag(d.definition.tagged)
    ? { ...d, definition: { kind: "alias", type: d.definition.base } }
    : d;
}
function localSealedIds(source: ModuleIR): ReadonlySet<DeclarationId> {
  let ids = emptySet<DeclarationId>();
  for (const d of source.declarations) {
    if (
      d.kind === "type" && d.definition.kind === "nominal" &&
      trueFlag(d.definition.sealed)
    ) {
      ids = ids.add(d.id);
    }
  }
  return ids;
}
function secretIds(source: ModuleIR): ReadonlySet<DeclarationId> {
  let ids = emptySet<DeclarationId>();
  for (const d of source.declarations) {
    if (
      d.kind === "type" && d.definition.kind === "nominal" &&
      trueFlag(d.definition.secret)
    ) {
      ids = ids.add(d.id);
    }
  }
  for (const imp of source.imports) {
    for (const t of imp.types) {
      if (t.definition.kind === "nominal" && trueFlag(t.definition.secret)) {
        ids = ids.add(t.id);
      }
    }
  }
  return ids;
}
function build(source: ModuleIR): EmittedModule {
  const sealed = localSealedIds(source);
  const secret = secretIds(source);
  const ir: ModuleIR = {
    ...source,
    imports: source.imports.map((i) => ({ ...i, types: i.types.map(erased) })),
    declarations: source.declarations.map(erased),
  };
  const scope = ModuleState(ir, sealed, secret);
  const emitter = DeclarationEmitter(scope);
  const typeLevel = orderTypeLevel(ir);
  const functions = ir.declarations.filter((d) => d.kind === "function");
  const constants = orderConstants(ir);
  function printed(
    declarations: readonly (typeof ir.declarations)[number][],
  ): Doc[] {
    return declarations.map((d) => spanned(d.span, emitter.declaration(d)));
  }
  // Declarations first: they decide which imports and helpers the module needs.
  const typeDocs = printed(typeLevel);
  const functionDocs = printed(functions);
  const constantDocs = printed(constants);
  // The service checks come first: their schemas register `$Int` and `$hostCheck`.
  // A call in a function or a constant has already named its check.
  const serviceChecks = emitter.serviceChecks();
  const helperDeclarations: readonly (readonly [
    HelperKey,
    () => Doc,
  ])[] = [
    ["intSchema", () => intSchemaDeclaration(scope)],
    ["intFunction", () => intFunctionDeclaration(scope)],
    ["remainder", () => remainderDeclaration(scope)],
    ["divide", () => divideDeclaration(scope)],
    ["round", () => roundDeclaration(scope)],
    ["tryInt", () => tryIntDeclaration(scope)],
    ["at", () => atDeclaration(scope)],
    ["sort", () => sortDeclaration(scope)],
    ["schedule", () => scheduleDeclaration(scope)],
    ["unmatched", () => unmatchedDeclaration(scope)],
    ["booleanCondition", () => booleanConditionDeclaration(scope)],
    ["sealed", () => sealedDeclaration(scope)],
    ["freeze", () => freezeDeclaration(scope)],
    ["hostCheck", () => hostCheckDeclaration(scope)],
    ["outcome", () => outcomeDeclaration(scope)],
  ];
  const helpers: Doc[][] = [];
  for (const entry of helperDeclarations) {
    const key = entry[0];
    const declaration = entry[1];
    if (scope.usesHelper(key)) {
      helpers[helpers.length] = [declaration()];
    }
  }
  helpers[helpers.length] = fieldHelperDeclarations(scope);
  // Every name and import is allocated by now: the import lists are final.
  const imports: Doc[] = scope.finish().map(importLine);
  const header: Doc = generatedHeader(scope.source);
  const declarationDocs = [
    ...typeDocs,
    ...serviceChecks,
    ...functionDocs,
    ...constantDocs,
  ];
  const doc = blankSeparated([
    [header],
    imports,
    ...helpers,
    ...declarationDocs.map((d) => [d]),
  ]);
  const mapName = fileNameOf(sourceMapPathOf(scope.path));
  const rendered = render(
    [doc, hard, `//# sourceMappingURL=${mapName}`, hard],
    undefined,
  );
  return {
    module: ir.module,
    path: scope.path,
    text: rendered.text,
    spans: rendered.spans,
  };
}
export function emitModule(
  ir: ModuleIR,
): Result<EmittedModule, EmitError> {
  return emitFailureAsResult(
    ir.module,
    () => ({ ok: true, value: build(ir) }),
  );
}
/** Returns an emitter invariant failure as an `EmitError` and rethrows other failures. */
function emitFailureAsResult<T, E>(
  module: string,
  run: () => Result<T, E>,
): Result<T, E | EmitError> {
  const done = caught(run);
  if (done.ok) {
    return done.value;
  }
  if (!isInvariantFailure(done.error, "emit")) {
    return rethrow(done.error);
  }
  return {
    ok: false,
    error: { tag: "internal", module: module, message: done.error.message },
  };
}
/** No backend type text exists: the declaration is missing, or it is neither a function nor a constant. */
type NoDeclarationType = {
  readonly tag: "unavailable";
};
/** One line, as the emitter prints the declaration header, without the width limit. */
const FLAT_WIDTH = 1000000;
/**
 * The backend type text of one declaration of the IR on one line: the header
 * of a function or the type of a constant. Unlike `emitModule`, it does not
 * erase an untagged nominal type.
 */
export function declarationTypeText(
  ir: ModuleIR,
  id: DeclarationLookupId,
): Result<DeclarationTypeText, EmitError | NoDeclarationType> {
  const declaration = ir.declarations.find((d) => d.id === id);
  if (declaration === undefined) {
    return { ok: false, error: { tag: "unavailable" } };
  }
  return emitFailureAsResult(ir.module, () => {
    const scope = ModuleState(ir, emptySet<DeclarationId>(), secretIds(ir));
    if (declaration.kind === "function") {
      const doc = functionHeaderDoc(scope, declaration, "always");
      return { ok: true, value: render(doc, FLAT_WIDTH).text };
    }
    if (declaration.kind === "constant") {
      return {
        ok: true,
        value: render(constantTypeDoc(scope, declaration), FLAT_WIDTH).text,
      };
    }
    return { ok: false, error: { tag: "unavailable" } };
  });
}
export type DeclarationTypeText = string;
export type DeclarationLookupId = string;
