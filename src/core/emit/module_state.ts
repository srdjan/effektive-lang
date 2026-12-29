import { emptyMap, emptySet, indices } from "../runtime.ts";
// The naming state of one emitted module: the names
// that the module owns, the names that the emitter generates, the imports that
// the module must print, and the host registry.
import type {
  CapabilityId,
  Declaration,
  DeclarationId,
  ErrorDecl,
  LocalId,
  ModuleIR,
  ServiceDecl,
  Type,
  TypeDecl,
} from "../ir.ts";
import {
  isClosedUnitId,
  SCHEMA_ERROR_ID,
  SCHEMA_ISSUE_ID,
  TIMEOUT_ERROR_ID,
} from "../ir.ts";
import { childTypes, isDeferredKind } from "../type_kinds.ts";
import {
  generatedPathOf,
  isPreludeModule,
  relativeSpecifier,
} from "../paths.ts";
import { isLifecycleId } from "../ids.ts";
import { compareText } from "../util.ts";
import { internal } from "./failure.ts";
import {
  methodOfCapability,
  moduleOfId,
  nameOfId,
  serviceOfCapability,
} from "./identity.ts";
import type { EffectModule } from "./type_query.ts";
import { binderNames } from "./walk.ts";
const INT_TYPE: Type = { kind: "primitive", name: "int" };
/** The order of `deno fmt` for named imports: case-insensitive, then by code unit. */
function compareImportNames(a: string, b: string): number {
  return compareText(a.toLowerCase(), b.toLowerCase()) || compareText(a, b);
}
// ------------------------------------------------------------------ the scope
type ImportedName = {
  readonly local: string;
  readonly typeOnly: boolean;
};
export type ImportGroup = {
  readonly specifier: string;
  readonly names: readonly {
    readonly exported: string;
    readonly local: string;
    readonly typeOnly: boolean;
  }[];
};
type OutcomeNames = {
  readonly type: string;
  readonly make: string;
};
export type HelperKey =
  | "intSchema"
  | "intFunction"
  | "remainder"
  | "divide"
  | "round"
  | "tryInt"
  | "parse"
  | "at"
  | "last"
  | "filterMap"
  | "filterMapEffect"
  | "reduce1Effect"
  | "sort"
  | "schedule"
  | "unmatched"
  | "booleanCondition"
  | "sealed"
  | "nominal"
  | "freeze"
  | "hostCheck"
  | "checkedError"
  | "outcome";
type NamedHelperKey = Exclude<HelperKey, "outcome">;
const HELPER_NAMES: Readonly<Record<NamedHelperKey, string>> = {
  intSchema: "$Int",
  intFunction: "$int",
  remainder: "$rem",
  divide: "$div",
  round: "$round",
  tryInt: "$tryInt",
  parse: "$parse",
  at: "$at",
  last: "$last",
  filterMap: "$filterMap",
  filterMapEffect: "$filterMapEffect",
  reduce1Effect: "$reduce1",
  sort: "$sort",
  schedule: "$schedule",
  unmatched: "$unmatched",
  booleanCondition: "$boolean",
  sealed: "$sealed",
  nominal: "$nominal",
  freeze: "$freeze",
  hostCheck: "$hostCheck",
  checkedError: "$checkedError",
};
/** The key of a module-level field helper. The key names the helper in the emitted text. */
export type FieldHelperKey =
  | "record"
  | "optionalField"
  | "suppliedFields"
  | "untagged";
type FieldAdapter = {
  readonly name: string;
  readonly type: Type;
};
/** The failure channel of a check: the effect of the call, or its result stream. */
export type ErrorCheckKind = "error" | "stream-error";
/** A service method whose result or error each call checks against the declared type. */
export type ServiceCheck = {
  readonly capability: CapabilityId;
  readonly kind: "result" | ErrorCheckKind;
  readonly name: string;
  readonly type: Type;
};
/** Names for the emitted module. Each member records the name on first use. */
export interface EmitNames {
  readonly effect: (module: EffectModule) => string;
  readonly nameOf: (id: DeclarationId) => string;
  readonly encodedMirrorName: (id: DeclarationId) => string;
  readonly intSchemaName: () => string;
  readonly intFunction: () => string;
  readonly remainder: () => string;
  readonly divide: () => string;
  readonly round: () => string;
  readonly tryInt: () => string;
  readonly parse: () => string;
  readonly at: () => string;
  readonly last: () => string;
  readonly filterMap: () => string;
  readonly filterMapEffect: () => string;
  readonly reduce1Effect: () => string;
  readonly sort: () => string;
  readonly schedule: () => string;
  readonly unmatched: () => string;
  readonly booleanCondition: () => string;
  readonly sealed: () => string;
  readonly nominal: () => string;
  readonly freeze: () => string;
  readonly outcome: () => OutcomeNames;
  readonly hostCheck: () => string;
  readonly checkedError: () => string;
  readonly serviceParameter: () => string;
  readonly fieldHelper: (key: FieldHelperKey) => string;
  readonly fieldAdapter: (type: Type) => string;
  readonly isLocalSealed: (id: DeclarationId) => boolean;
  readonly isLocalNominalBranded: (id: DeclarationId) => boolean;
  readonly isBrandedNominal: (id: DeclarationId) => boolean;
  readonly isSecret: (id: DeclarationId) => boolean;
  readonly containsSecret: (type: Type) => boolean;
  readonly sealedBrand: (id: DeclarationId) => string;
  readonly sealedSchema: (id: DeclarationId) => string;
  /** The constant that checks the result of one service method: `type` is the result, or the element of a result stream. */
  readonly serviceCheck: (
    capability: CapabilityId,
    type: Type,
  ) => string;
  /** The constant that checks the declared errors of one failure channel of one service method. */
  readonly serviceErrorCheck: (
    capability: CapabilityId,
    type: Type,
    kind: ErrorCheckKind,
  ) => string;
}
interface Temporaries {
  readonly fresh: (base: string) => string;
  readonly temp: () => string;
}
/** Reads of the module IR and the config. No member records anything. */
export interface TypeLookup {
  readonly resolve: (type: Type) => Type;
  readonly typeLevelDeclaration: (
    id: DeclarationId,
  ) => TypeDecl | ErrorDecl | ServiceDecl | undefined;
}
/**
 * What the expression emitter, the type printers, and the field adapters read.
 * It has no import ledger and no `resetTemporaries`.
 */
export type ExprScope =
  & EmitNames
  & Temporaries
  & TypeLookup
  & Pick<
    ModuleState,
    "locals" | "fieldAdapters" | "fieldHelpers"
  >;
export type ModuleState =
  & EmitNames
  & Temporaries
  & TypeLookup
  & {
    readonly source: string;
    readonly path: string;
    readonly locals: ReadonlyMap<`local:${string}`, string>;
    readonly fieldHelpers: ReadonlyMap<FieldHelperKey, string>;
    readonly fieldAdapters: () => Iterable<FieldAdapter>;
    readonly serviceChecks: () => Iterable<ServiceCheck>;
    readonly ir: ModuleIR;
    readonly resetTemporaries: () => ModuleState;
    readonly usesHelper: (key: HelperKey) => boolean;
    readonly isTypeOnly: (id: DeclarationId) => boolean;
    readonly finish: () => ImportGroup[];
  };
export function ModuleState(
  ir: ModuleIR,
  localSealed: ReadonlySet<DeclarationId>,
  secretIds: ReadonlySet<DeclarationId>,
): ModuleState {
  return ModuleStateWithBrands(
    ir,
    localSealed,
    secretIds,
    emptySet<DeclarationId>(),
    emptySet<DeclarationId>(),
  );
}
export function ModuleStateWithBrands(
  ir: ModuleIR,
  localSealed: ReadonlySet<DeclarationId>,
  secretIds: ReadonlySet<DeclarationId>,
  localNominalBranded: ReadonlySet<DeclarationId>,
  allNominalBranded: ReadonlySet<DeclarationId>,
): ModuleState {
  const moduleStateIr = ir;
  const moduleStateLocalSealed = localSealed;
  const moduleStateSecretIds = secretIds;
  const moduleStateLocalNominalBranded = localNominalBranded;
  const moduleStateAllNominalBranded = allNominalBranded;
  const moduleStateSource = ir.sources[0] ?? `${ir.module}.eff`;
  const moduleStatePath = generatedPathOf(moduleStateSource);
  let moduleStateTaken = emptySet<string>();
  let moduleStateLocals = emptyMap<LocalId, string>();
  let moduleStateLocalDecls = emptyMap<DeclarationId, Declaration>();
  let moduleStateForeignDecls = emptyMap<
    DeclarationId,
    TypeDecl | ErrorDecl | ServiceDecl
  >();
  let moduleStateBound = emptyMap<DeclarationId, string>();
  let moduleStateAllocated = emptyMap<DeclarationId, string>();
  let moduleStateForeignImports = emptyMap<
    string,
    Map<string, ImportedName>
  >();
  let moduleStateEffectAliases = emptyMap<EffectModule, string>();
  let moduleStateFieldHelpers = emptyMap<FieldHelperKey, string>();
  let moduleStateFieldAdaptersByKey = emptyMap<string, FieldAdapter>();
  let moduleStateServiceChecks = emptyMap<string, ServiceCheck>();
  let moduleStateHelperNames = emptyMap<HelperKey, string>();
  let moduleStateSealedBrands = emptyMap<DeclarationId, string>();
  let moduleStateSealedSchemas = emptyMap<DeclarationId, string>();
  let moduleStateOutcomeHelper: OutcomeNames | undefined;
  let moduleStateServiceName: string | undefined;
  let moduleStateFinished = false;
  let moduleStateTemporaries = 0;
  let moduleStateDeclarationTemporaries: string[] = [];
  let moduleStateTypeOnlyMemo = emptyMap<DeclarationId, boolean>();
  let moduleStateEncodedMirrors = emptyMap<DeclarationId, string>();
  for (const declaration of ir.declarations) {
    moduleStateLocalDecls = moduleStateLocalDecls.set(
      declaration.id,
      declaration,
    );
    moduleStateTaken = moduleStateTaken.add(declaration.name);
    for (const binder of binderNames(declaration)) {
      const id = binder[0];
      const name = binder[1];
      moduleStateLocals = moduleStateLocals.set(id, name);
      moduleStateTaken = moduleStateTaken.add(name);
    }
  }
  for (const imported of ir.imports) {
    for (const t of imported.types) {
      moduleStateForeignDecls = moduleStateForeignDecls.set(t.id, t);
    }
    for (const e of imported.errors) {
      moduleStateForeignDecls = moduleStateForeignDecls.set(e.id, e);
    }
    for (const s of imported.services) {
      moduleStateForeignDecls = moduleStateForeignDecls.set(s.id, s);
    }
  }
  for (const imported of ir.imports) {
    if (isPreludeModule(imported.module)) {
      continue;
    }
    for (const binding of imported.bindings) {
      moduleStateTaken = moduleStateTaken.add(binding.name);
    }
  }
  for (const imported of ir.imports) {
    if (isPreludeModule(imported.module)) {
      continue;
    }
    for (const binding of imported.bindings) {
      if (isLifecycleId(binding.target)) continue;
      moduleStateBound = moduleStateBound.set(binding.target, binding.name);
      moduleStateForeignImports = moduleStateAddImport(
        binding.target,
        binding.name,
      );
    }
  }
  function moduleStateFieldAdapters(): Iterable<FieldAdapter> {
    return moduleStateFieldAdaptersByKey.values();
  }
  function moduleStateFieldAdapter(type: Type): string {
    const key = JSON.stringify(type);
    const existing = moduleStateFieldAdaptersByKey.get(key);
    if (existing !== undefined) {
      return existing.name;
    }
    const name = moduleStateFresh("$fields");
    moduleStateFieldAdaptersByKey = moduleStateFieldAdaptersByKey.set(key, {
      name: name,
      type: type,
    });
    return name;
  }
  function moduleStateServiceCheckList(): Iterable<ServiceCheck> {
    return moduleStateServiceChecks.values();
  }
  function moduleStateServiceCheck(
    capability: CapabilityId,
    type: Type,
  ): string {
    const key = `${capability}:result`;
    const existing = moduleStateServiceChecks.get(key);
    if (existing !== undefined) {
      return existing.name;
    }
    const service = moduleStateNameOf(serviceOfCapability(capability));
    const name = moduleStateFresh(
      `${service}$${methodOfCapability(capability)}`,
    );
    moduleStateServiceChecks = moduleStateServiceChecks.set(key, {
      capability: capability,
      kind: "result",
      name: name,
      type: type,
    });
    return name;
  }
  function moduleStateServiceErrorCheck(
    capability: CapabilityId,
    type: Type,
    kind: ErrorCheckKind,
  ): string {
    const key = `${capability}:${kind}`;
    const existing = moduleStateServiceChecks.get(key);
    if (existing !== undefined) {
      return existing.name;
    }
    const service = moduleStateNameOf(serviceOfCapability(capability));
    const name = moduleStateFresh(
      `${service}$${methodOfCapability(capability)}$error`,
    );
    moduleStateServiceChecks = moduleStateServiceChecks.set(key, {
      capability: capability,
      kind: kind,
      name: name,
      type: type,
    });
    return name;
  }
  function moduleStateIsLocalSealed(id: DeclarationId): boolean {
    return moduleStateLocalSealed.has(id);
  }
  function moduleStateIsSecret(id: DeclarationId): boolean {
    return moduleStateSecretIds.has(id);
  }
  function moduleStateContainsSecret(type: Type): boolean {
    let seen = emptySet<DeclarationId>();
    function visit(current: Type): boolean {
      if (current.kind === "named") {
        if (moduleStateSecretIds.has(current.id)) return true;
        if (seen.has(current.id)) return false;
        seen = seen.add(current.id);
        const decl = moduleStateTypeLevelDeclaration(current.id);
        if (decl === undefined) return false;
        if (decl.kind === "error") {
          return decl.fields.some((f) => visit(f.type));
        }
        if (decl.kind === "type") {
          return decl.definition.kind === "alias"
            ? visit(decl.definition.type)
            : visit(decl.definition.base);
        }
        return false;
      }
      if (
        current.kind === "primitive" || current.kind === "literal" ||
        isDeferredKind(current)
      ) {
        return false;
      }
      return childTypes(current).some(visit);
    }
    return visit(type);
  }
  function moduleStateSealedBrand(id: DeclarationId): string {
    let name = moduleStateSealedBrands.get(id);
    if (name === undefined) {
      name = moduleStateFresh(`$${nameOfId(id)}Brand`);
      moduleStateSealedBrands = moduleStateSealedBrands.set(id, name);
    }
    return name;
  }
  function moduleStateSealedSchema(id: DeclarationId): string {
    let name = moduleStateSealedSchemas.get(id);
    if (name === undefined) {
      name = moduleStateFresh(`$${nameOfId(id)}Schema`);
      moduleStateSealedSchemas = moduleStateSealedSchemas.set(id, name);
    }
    return name;
  }
  function moduleStateFieldHelper(key: FieldHelperKey): string {
    let name = moduleStateFieldHelpers.get(key);
    if (name === undefined) {
      name = moduleStateFresh(`$${key}`);
      moduleStateFieldHelpers = moduleStateFieldHelpers.set(key, name);
    }
    return name;
  }
  function moduleStateIsOpen(): boolean {
    return !moduleStateFinished;
  }
  function moduleStateFresh(base: string): string {
    if (!moduleStateIsOpen()) {
      return internal(
        `the name ${base} is allocated after the imports are final`,
      );
    }
    for (const n of indices(Number.MAX_SAFE_INTEGER)) {
      const candidate = n === 0 ? base : `${base}$${n}`;
      if (!moduleStateTaken.has(candidate)) {
        moduleStateTaken = moduleStateTaken.add(candidate);
        return candidate;
      }
    }
    return internal(`no generated name is available for ${base}`);
  }
  function moduleStateTemp(): string {
    if (!moduleStateIsOpen()) {
      return internal("a temporary is allocated after the imports are final");
    }
    for (const _attempt of indices(Number.MAX_SAFE_INTEGER)) {
      const candidate = `$t${moduleStateTemporaries}`;
      moduleStateTemporaries = moduleStateTemporaries + 1;
      if (!moduleStateTaken.has(candidate)) {
        moduleStateTaken = moduleStateTaken.add(candidate);
        moduleStateDeclarationTemporaries[
          moduleStateDeclarationTemporaries.length
        ] = candidate;
        return candidate;
      }
    }
    return internal("no temporary name is available");
  }
  function moduleStateResetTemporaries(): ModuleState {
    if (moduleStateDeclarationTemporaries.length === 0) {
      return moduleStateSelf;
    }
    for (const name of moduleStateDeclarationTemporaries) {
      const _deleted = moduleStateTaken.delete(name);
    }
    moduleStateDeclarationTemporaries = [];
    moduleStateTemporaries = 0;
    return moduleStateSelf;
  }
  function moduleStateEffect(module: EffectModule): string {
    let alias = moduleStateEffectAliases.get(module);
    if (alias === undefined) {
      alias = moduleStateFresh(module);
      moduleStateEffectAliases = moduleStateEffectAliases.set(module, alias);
    }
    return alias;
  }
  function moduleStateEncodedMirrorName(id: DeclarationId): string {
    let name = moduleStateEncodedMirrors.get(id);
    if (name === undefined) {
      name = moduleStateFresh(`${moduleStateNameOf(id)}Encoded`);
      moduleStateEncodedMirrors = moduleStateEncodedMirrors.set(id, name);
    }
    return name;
  }
  function moduleStateUsesHelper(key: HelperKey): boolean {
    return key === "outcome"
      ? moduleStateOutcomeHelper !== undefined
      : moduleStateHelperNames.has(key);
  }
  function moduleStateHelper(key: NamedHelperKey): string {
    let name = moduleStateHelperNames.get(key);
    if (name === undefined) {
      name = moduleStateFresh(HELPER_NAMES[key]);
      moduleStateHelperNames = moduleStateHelperNames.set(key, name);
    }
    return name;
  }
  function moduleStateOutcome(): OutcomeNames {
    if (moduleStateOutcomeHelper === undefined) {
      moduleStateOutcomeHelper = {
        type: moduleStateFresh("$Outcome"),
        make: moduleStateFresh("$outcome"),
      };
    }
    return moduleStateOutcomeHelper;
  }
  function moduleStateServiceParameter(): string {
    if (moduleStateServiceName === undefined) {
      moduleStateServiceName = moduleStateFresh("$s");
    }
    return moduleStateServiceName;
  }
  function moduleStateTypeLevelDeclaration(
    id: DeclarationId,
  ): TypeDecl | ErrorDecl | ServiceDecl | undefined {
    const local = moduleStateLocalDecls.get(id);
    if (local !== undefined) {
      return local.kind === "type" || local.kind === "error" ||
          local.kind === "service"
        ? local
        : undefined;
    }
    return moduleStateForeignDecls.get(id);
  }
  function moduleStateIsTypeOnly(id: DeclarationId): boolean {
    const known = moduleStateTypeOnlyMemo.get(id);
    if (known !== undefined) {
      return known;
    }
    moduleStateTypeOnlyMemo = moduleStateTypeOnlyMemo.set(id, false);
    const declaration = moduleStateTypeLevelDeclaration(id);
    let result = false;
    if (
      declaration?.kind === "type" && declaration.definition.kind === "alias"
    ) {
      result = moduleStateContainsFunction(declaration.definition.type);
    }
    moduleStateTypeOnlyMemo = moduleStateTypeOnlyMemo.set(id, result);
    return result;
  }
  function moduleStateResolve(type: Type): Type {
    let current = type;
    let seen = emptySet<DeclarationId>();
    for (const _depth of indices(Number.MAX_SAFE_INTEGER)) {
      if (
        current.kind !== "named" || seen.has(current.id) ||
        moduleStateSecretIds.has(current.id)
      ) return current;
      // `Duration` and `Instant` are identities over `int`: they keep the `int` guard.
      if (isClosedUnitId(current.id)) {
        return INT_TYPE;
      }
      seen = seen.add(current.id);
      const declaration = moduleStateTypeLevelDeclaration(current.id);
      if (
        declaration?.kind !== "type" || declaration.definition.kind !== "alias"
      ) {
        return current;
      }
      current = declaration.definition.type;
    }
    return internal("a named type chain exceeded the native index range");
  }
  function moduleStateContainsFunction(type: Type): boolean {
    if (isDeferredKind(type)) {
      return true;
    }
    if (type.kind === "primitive" || type.kind === "literal") return false;
    if (type.kind === "named") return moduleStateIsTypeOnly(type.id);
    return childTypes(type).some((t) => moduleStateContainsFunction(t));
  }
  function moduleStateNameOf(id: DeclarationId): string {
    // `Duration` and `Instant` are numbers of milliseconds at run time.
    if (isClosedUnitId(id)) {
      return "number";
    }
    if (id === SCHEMA_ERROR_ID) {
      return `${moduleStateEffect("Schema")}.SchemaError`;
    }
    if (id === TIMEOUT_ERROR_ID) {
      return `${moduleStateEffect("Cause")}.TimeoutError`;
    }
    if (id === SCHEMA_ISSUE_ID) {
      return `${moduleStateEffect("SchemaIssue")}.Issue`;
    }
    const local = moduleStateLocalDecls.get(id);
    if (local !== undefined) {
      return local.name;
    }
    const bound = moduleStateBound.get(id);
    if (bound !== undefined) {
      return bound;
    }
    const allocated = moduleStateAllocated.get(id);
    if (allocated !== undefined) {
      return allocated;
    }
    const exported = nameOfId(id);
    const name = moduleStateFresh(exported);
    moduleStateAllocated = moduleStateAllocated.set(id, name);
    moduleStateForeignImports = moduleStateAddImport(id, name);
    return name;
  }
  function moduleStateAddImport(
    id: DeclarationId,
    local: string,
  ): Map<string, Map<string, ImportedName>> {
    const module = moduleOfId(id);
    const exported = nameOfId(id);
    if (!moduleStateIsOpen()) {
      return internal(`${exported} is imported after the imports are final`);
    }
    const names = moduleStateForeignImports.get(module) ??
      emptyMap<string, ImportedName>();
    return moduleStateForeignImports.set(
      module,
      names.set(exported, {
        local: local,
        typeOnly: moduleStateIsTypeOnly(id),
      }),
    );
  }
  function moduleStateFinish(): ImportGroup[] {
    moduleStateFinished = true;
    return [
      ...moduleStateEffectImports(),
      ...moduleStateModuleImports(),
    ];
  }
  function moduleStateModuleImports(): ImportGroup[] {
    const groups: ImportGroup[] = [];
    for (const moduleEntry of moduleStateForeignImports) {
      const module = moduleEntry[0];
      const names = moduleEntry[1];
      groups[groups.length] = {
        specifier: relativeSpecifier(moduleStatePath, `${module}.ts`),
        names: [...names].map((nameEntry) => {
          const exported = nameEntry[0];
          const imported = nameEntry[1];
          return {
            exported: exported,
            local: imported.local,
            typeOnly: imported.typeOnly,
          };
        }).sort((a, b) => compareImportNames(a.exported, b.exported)),
      };
    }
    return groups.sort((a, b) => compareText(a.specifier, b.specifier));
  }
  function moduleStateEffectImports(): ImportGroup[] {
    const names = [...moduleStateEffectAliases]
      .map((effectEntry) => ({
        exported: effectEntry[0],
        local: effectEntry[1],
        typeOnly: false,
      }))
      .sort((a, b) => compareImportNames(a.exported, b.exported));
    return names.length === 0 ? [] : [{ specifier: "effect", names: names }];
  }
  const moduleStateSelf: ModuleState = {
    source: moduleStateSource,
    path: moduleStatePath,
    locals: moduleStateLocals,
    fieldHelpers: moduleStateFieldHelpers,
    fieldAdapters: moduleStateFieldAdapters,
    fieldAdapter: moduleStateFieldAdapter,
    serviceCheck: moduleStateServiceCheck,
    serviceErrorCheck: moduleStateServiceErrorCheck,
    serviceChecks: moduleStateServiceCheckList,
    isLocalSealed: moduleStateIsLocalSealed,
    isLocalNominalBranded: (id: DeclarationId) =>
      moduleStateLocalNominalBranded.has(id),
    isBrandedNominal: (id: DeclarationId) =>
      moduleStateLocalSealed.has(id) || moduleStateAllNominalBranded.has(id),
    isSecret: moduleStateIsSecret,
    containsSecret: moduleStateContainsSecret,
    sealedBrand: moduleStateSealedBrand,
    sealedSchema: moduleStateSealedSchema,
    fieldHelper: moduleStateFieldHelper,
    ir: moduleStateIr,
    fresh: moduleStateFresh,
    temp: moduleStateTemp,
    resetTemporaries: moduleStateResetTemporaries,
    effect: moduleStateEffect,
    encodedMirrorName: moduleStateEncodedMirrorName,
    usesHelper: moduleStateUsesHelper,
    intFunction: () => moduleStateHelper("intFunction"),
    remainder: () => moduleStateHelper("remainder"),
    divide: () => moduleStateHelper("divide"),
    at: () => moduleStateHelper("at"),
    last: () => moduleStateHelper("last"),
    filterMap: () => moduleStateHelper("filterMap"),
    filterMapEffect: () => moduleStateHelper("filterMapEffect"),
    reduce1Effect: () => moduleStateHelper("reduce1Effect"),
    sort: () => moduleStateHelper("sort"),
    schedule: () => moduleStateHelper("schedule"),
    round: () => moduleStateHelper("round"),
    tryInt: () => moduleStateHelper("tryInt"),
    parse: () => moduleStateHelper("parse"),
    unmatched: () => moduleStateHelper("unmatched"),
    booleanCondition: () => moduleStateHelper("booleanCondition"),
    sealed: () => moduleStateHelper("sealed"),
    nominal: () => moduleStateHelper("nominal"),
    freeze: () => moduleStateHelper("freeze"),
    outcome: moduleStateOutcome,
    hostCheck: () => {
      const _freeze = moduleStateHelper("freeze");
      return moduleStateHelper("hostCheck");
    },
    checkedError: () => moduleStateHelper("checkedError"),
    intSchemaName: () => moduleStateHelper("intSchema"),
    serviceParameter: moduleStateServiceParameter,
    typeLevelDeclaration: moduleStateTypeLevelDeclaration,
    isTypeOnly: moduleStateIsTypeOnly,
    resolve: moduleStateResolve,
    nameOf: moduleStateNameOf,
    finish: moduleStateFinish,
  };
  return moduleStateSelf;
}
