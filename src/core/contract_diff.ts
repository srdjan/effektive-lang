// Contract diffing and SemVer classification over canonical module interfaces.
// Compares exported values, types, refinements, errors, services, and method
// replayability without I/O so both the CLI and library consumers can detect
// contract drift and breaking changes.

import type { AmbientUsage } from "./ambient_effects.ts";
import type { CheckedProject } from "./check_project.ts";
import { canonicalJson, canonicalJsonIndented } from "./content_id.ts";
import { moduleOfId, shortName } from "./ids.ts";
import { fnv1a64, type InterfacePayload } from "./interface.ts";
import type {
  CapabilityId,
  DeclarationId,
  Effects,
  ErrorDecl,
  ErrorId,
  Field,
  FunctionType,
  LifecycleDecl,
  MethodDecl,
  Replayability,
  ServiceDecl,
  Type,
  TypeDecl,
  TypeId,
  ValueId,
} from "./ir.ts";
import { constant, entails, type Predicate } from "./predicates.ts";
import { emptySet, indices, mapFrom, setFrom } from "./runtime.ts";
import { parseJson, type Result } from "./source.ts";
import { childTypes, isContainerKind, isDeferredKind } from "./type_kinds.ts";
import { compareText, isRecord } from "./util.ts";

const INTERFACE_SNAPSHOT_VERSION = 1;

const DIFF_SOLVER_LIMITS = { maxSteps: 8192 } as const;

export type ContractTypeDecl = Omit<TypeDecl, "span">;
export type ContractErrorDecl = Omit<ErrorDecl, "span">;
export type ContractMethodDecl = Omit<MethodDecl, "span">;
export type ContractServiceDecl = Omit<ServiceDecl, "span" | "methods"> & {
  readonly methods: readonly ContractMethodDecl[];
};
export type ContractLifecycleDecl = Omit<LifecycleDecl, "span">;
export type ContractAmbient = {
  readonly clock?: true;
  readonly random?: true;
  readonly declassify?: true;
};
export type ContractValueDecl = {
  readonly id: ValueId;
  readonly name: string;
  readonly type: Type;
  readonly ambient?: ContractAmbient;
};
export type ContractPayload = {
  readonly exports: readonly DeclarationId[];
  readonly values: readonly ContractValueDecl[];
  readonly types: readonly ContractTypeDecl[];
  readonly errors: readonly ContractErrorDecl[];
  readonly services: readonly ContractServiceDecl[];
  readonly lifecycles?: readonly ContractLifecycleDecl[];
};
export type ModuleContract = {
  readonly hash: string;
  readonly payload: ContractPayload;
};
export type ProjectInterface = {
  readonly version: 1;
  readonly modules: Readonly<Record<string, ModuleContract>>;
  /** Present when the project sets `nominalBrands`, which changes the generated types. */
  readonly nominalBrands?: true;
};

export type SemVerBump = "patch" | "minor" | "major";
export type ChangeLevel = "minor" | "major";
export type ChangeKind =
  | "module"
  | "value"
  | "type"
  | "error"
  | "service"
  | "lifecycle";

export type ContractChange = {
  readonly module: string;
  readonly level: ChangeLevel;
  readonly kind: ChangeKind;
  readonly name: string;
  readonly summary: string;
};

export type ContractDiff = {
  readonly bump: SemVerBump;
  readonly changes: readonly ContractChange[];
};

function stripTypeDecl(d: TypeDecl): ContractTypeDecl {
  return d.predicate === undefined
    ? { kind: "type", id: d.id, name: d.name, definition: d.definition }
    : {
      kind: "type",
      id: d.id,
      name: d.name,
      definition: d.definition,
      predicate: d.predicate,
    };
}

function stripErrorDecl(d: ErrorDecl): ContractErrorDecl {
  return { kind: "error", id: d.id, name: d.name, fields: d.fields };
}

function stripMethodDecl(m: MethodDecl): ContractMethodDecl {
  return m.replayability === undefined
    ? { id: m.id, name: m.name, type: m.type }
    : {
      id: m.id,
      name: m.name,
      type: m.type,
      replayability: m.replayability,
    };
}

function stripServiceDecl(d: ServiceDecl): ContractServiceDecl {
  return {
    kind: "service",
    id: d.id,
    name: d.name,
    methods: d.methods.map(stripMethodDecl),
  };
}

function stripLifecycleDecl(d: LifecycleDecl): ContractLifecycleDecl {
  return {
    kind: "lifecycle",
    id: d.id,
    name: d.name,
    initial: d.initial,
    transitions: d.transitions,
    terminal: d.terminal,
  };
}

function ambientOf(
  usage: AmbientUsage | undefined,
): ContractAmbient | undefined {
  const clock = usage !== undefined && usage.clock.length > 0;
  const random = usage !== undefined && usage.random.length > 0;
  const declassify = usage !== undefined && usage.declassify.length > 0;
  if (!clock && !random && !declassify) return undefined;
  let result: ContractAmbient = {};
  if (clock) result = { ...result, clock: true };
  if (random) result = { ...result, random: true };
  if (declassify) result = { ...result, declassify: true };
  return result;
}

function stripInterfacePayload(
  payload: InterfacePayload,
  ambient: ReadonlyMap<ValueId, AmbientUsage>,
): ContractPayload {
  const lifecycles = payload.lifecycles.map(stripLifecycleDecl);
  const base: ContractPayload = {
    exports: payload.exports,
    values: payload.values.map((v): ContractValueDecl => {
      const flags = ambientOf(ambient.get(v.id));
      return flags === undefined ? v : { ...v, ambient: flags };
    }),
    types: payload.types.map(stripTypeDecl),
    errors: payload.errors.map(stripErrorDecl),
    services: payload.services.map(stripServiceDecl),
  };
  return lifecycles.length === 0 ? base : { ...base, lifecycles: lifecycles };
}

/** Builds a span-free, canonical interface snapshot from a checked project. */
export function buildProjectInterface(
  checked: CheckedProject,
): ProjectInterface {
  const modules: Record<string, ModuleContract> = {};
  const names = [...checked.modules.keys()].sort(compareText);
  for (const name of names) {
    const mod = checked.modules.get(name);
    if (mod === undefined || !mod.interface.ok) continue;
    const payload = stripInterfacePayload(
      mod.interface.value.payload,
      mod.ambient,
    );
    modules[name] = {
      hash: fnv1a64(canonicalJson(payload)),
      payload: payload,
    };
  }
  return { version: INTERFACE_SNAPSHOT_VERSION, modules: modules };
}

/** Serializes a project interface snapshot as canonical indented JSON. */
export function serializeProjectInterface(snapshot: ProjectInterface): string {
  return `${canonicalJsonIndented(snapshot)}\n`;
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) &&
    value.every((item) => typeof item === "string");
}

function isContractAmbient(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (
      (key !== "clock" && key !== "random" && key !== "declassify") ||
      typeof entry !== "boolean" || !entry
    ) {
      return false;
    }
  }
  return true;
}

function isContractModule(value: unknown): value is ModuleContract {
  if (!isRecord(value) || typeof value.hash !== "string") return false;
  const payload = value.payload;
  if (!isRecord(payload)) return false;
  return isStringArray(payload.exports) &&
    Array.isArray(payload.values) &&
    payload.values.every((entry) =>
      isRecord(entry) && isContractAmbient(entry.ambient)
    ) &&
    Array.isArray(payload.types) &&
    Array.isArray(payload.errors) &&
    Array.isArray(payload.services) &&
    (payload.lifecycles === undefined || Array.isArray(payload.lifecycles));
}

function isProjectInterface(value: unknown): value is ProjectInterface {
  if (!isRecord(value) || value.version !== INTERFACE_SNAPSHOT_VERSION) {
    return false;
  }
  const brands = value.nominalBrands;
  if (brands !== undefined && (typeof brands !== "boolean" || !brands)) {
    return false;
  }
  if (!isRecord(value.modules)) return false;
  for (const key of Object.keys(value.modules)) {
    if (!isContractModule(value.modules[key])) return false;
  }
  return true;
}

/** Parses and validates a serialized project interface snapshot. */
export function parseProjectInterface(
  text: string,
): Result<ProjectInterface, string> {
  const parsed = parseJson(text);
  if (!parsed.ok) {
    return { ok: false, error: "interface snapshot is not valid JSON" };
  }
  if (!isProjectInterface(parsed.value)) {
    return {
      ok: false,
      error:
        `interface snapshot must be a version ${INTERFACE_SNAPSHOT_VERSION} project interface`,
    };
  }
  return { ok: true, value: parsed.value };
}

// ---- Structural type compatibility -----------------------------------------

function sameType(a: Type, b: Type): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function sameFields(a: readonly Field[], b: readonly Field[]): boolean {
  if (a.length !== b.length) return false;
  const mapB = mapFrom(b.map((f): readonly [string, Field] => [f.name, f]));
  return a.every((fa) => {
    const fb = mapB.get(fa.name);
    return fb !== undefined && fa.optional === fb.optional &&
      sameType(fa.type, fb.type);
  });
}

function isSubsetIds(
  sub: readonly string[],
  sup: readonly string[],
): boolean {
  const allowed = setFrom(sup);
  return sub.every((id) => allowed.has(id));
}

function effectsFit(sub: Effects, sup: Effects): boolean {
  return isSubsetIds(sub.failures, sup.failures) &&
    isSubsetIds(sub.requirements, sup.requirements);
}

type TypeMap = ReadonlyMap<string, ContractTypeDecl>;

function typeMapOf(contract: ModuleContract): TypeMap {
  return mapFrom(
    contract.payload.types.map((t): readonly [string, ContractTypeDecl] => [
      t.id,
      t,
    ]),
  );
}

function unfoldAlias(type: Type, types: TypeMap): Type {
  let current = type;
  let seen = emptySet<string>();
  for (const _step of indices(types.size + 1)) {
    if (current.kind !== "named" || seen.has(current.id)) break;
    const decl = types.get(current.id);
    if (decl === undefined || decl.definition.kind !== "alias") break;
    seen = setFrom(seen).add(current.id);
    current = decl.definition.type;
  }
  return current;
}

/** True when a value of type `sub` fits everywhere a value of type `sup` is expected. */
function fitsType(
  rawSub: Type,
  rawSup: Type,
  subTypes: TypeMap,
  supTypes: TypeMap,
): boolean {
  if (sameType(rawSub, rawSup)) return true;
  const sub = unfoldAlias(rawSub, subTypes);
  const sup = unfoldAlias(rawSup, supTypes);
  if (sameType(sub, sup)) return true;
  if (sub.kind === "primitive" && sub.name === "never") return true;
  if (sub.kind === "union") {
    return sub.members.every((member) =>
      fitsType(member, sup, subTypes, supTypes)
    );
  }
  if (sup.kind === "union") {
    return sup.members.some((member) =>
      fitsType(sub, member, subTypes, supTypes)
    );
  }
  if (sub.kind === "option" && sup.kind === "option") {
    return fitsType(sub.element, sup.element, subTypes, supTypes);
  }
  if (sub.kind === "array" && sup.kind === "array") {
    return fitsType(sub.element, sup.element, subTypes, supTypes);
  }
  if (sub.kind === "tuple" && sup.kind === "tuple") {
    return sub.elements.length === sup.elements.length &&
      sub.elements.every((el, i) =>
        fitsType(el, sup.elements[i], subTypes, supTypes)
      );
  }
  if (sub.kind === "effect" && sup.kind === "effect") {
    return fitsType(sub.result, sup.result, subTypes, supTypes) &&
      effectsFit(sub.effects, sup.effects);
  }
  if (sub.kind === "function" && sup.kind === "function") {
    if (sub.parameters.length !== sup.parameters.length) return false;
    if (sub.execution === "effect" && sup.execution === "pure") return false;
    return sub.parameters.every((p, i) =>
      fitsType(sup.parameters[i], p, supTypes, subTypes)
    ) &&
      fitsType(sub.result, sup.result, subTypes, supTypes) &&
      effectsFit(sub.effects, sup.effects);
  }
  return false;
}

// ---- Declaration and module diffing ----------------------------------------

function replayabilityRank(r: Replayability | undefined): number {
  if (r === "readonly") return 2;
  if (r === "idempotent") return 1;
  return 0;
}

function replayabilityLabel(r: Replayability | undefined): string {
  return r ?? "non-idempotent write";
}

function compareEffectLists<Id extends ErrorId | CapabilityId>(
  before: readonly Id[],
  after: readonly Id[],
): { readonly added: readonly Id[]; readonly removed: readonly Id[] } {
  const beforeSet = setFrom<string>(before);
  const afterSet = setFrom<string>(after);
  const added = after.filter((id) => !beforeSet.has(id)).sort(compareText);
  const removed = before.filter((id) => !afterSet.has(id)).sort(compareText);
  return { added: added, removed: removed };
}

function isFlag(value: true | undefined): boolean {
  return value !== undefined;
}

function isCheckedAt(
  flags: readonly boolean[] | undefined,
  index: number,
): boolean {
  return flags !== undefined && (flags[index] ?? false);
}

function makeChange(
  module: string,
  level: ChangeLevel,
  kind: ChangeKind,
  name: string,
  summary: string,
): ContractChange {
  return {
    module: module,
    level: level,
    kind: kind,
    name: name,
    summary: summary,
  };
}

function diffFunctionValue(
  module: string,
  name: string,
  before: FunctionType,
  after: FunctionType,
  beforeTypes: TypeMap,
  afterTypes: TypeMap,
  host: boolean,
): ContractChange[] {
  const changes: ContractChange[] = [];
  if (before.execution !== after.execution) {
    changes[changes.length] = after.execution === "effect"
      ? makeChange(
        module,
        "major",
        "value",
        name,
        "changed from pure (`=>`) to effect (`~>`)",
      )
      : makeChange(
        module,
        host ? "major" : "minor",
        "value",
        name,
        "changed from effect (`~>`) to pure (`=>`); a TypeScript caller that runs the result as an Effect stops compiling",
      );
  }
  const failDiff = compareEffectLists(
    before.effects.failures,
    after.effects.failures,
  );
  for (const err of failDiff.added) {
    changes[changes.length] = makeChange(
      module,
      "major",
      "value",
      name,
      `added failure \`${shortName(err)}\``,
    );
  }
  const lostTag = host
    ? "; a TypeScript caller that handles this tag stops compiling"
    : "";
  for (const err of failDiff.removed) {
    changes[changes.length] = makeChange(
      module,
      host ? "major" : "minor",
      "value",
      name,
      `removed failure \`${shortName(err)}\`${lostTag}`,
    );
  }
  const reqDiff = compareEffectLists(
    before.effects.requirements,
    after.effects.requirements,
  );
  for (const cap of reqDiff.added) {
    changes[changes.length] = makeChange(
      module,
      "major",
      "value",
      name,
      `added requirement \`${shortName(cap)}\``,
    );
  }
  for (const cap of reqDiff.removed) {
    changes[changes.length] = makeChange(
      module,
      "minor",
      "value",
      name,
      `removed requirement \`${shortName(cap)}\``,
    );
  }
  if (before.parameters.length !== after.parameters.length) {
    changes[changes.length] = makeChange(
      module,
      "major",
      "value",
      name,
      `changed parameter count from ${before.parameters.length} to ${after.parameters.length}`,
    );
  } else {
    for (const [index, beforeParam] of before.parameters.entries()) {
      const afterParam = after.parameters[index];
      const beforeChecked = isCheckedAt(before.checked, index);
      const afterChecked = isCheckedAt(after.checked, index);
      if (beforeChecked && !afterChecked) {
        changes[changes.length] = makeChange(
          module,
          "major",
          "value",
          name,
          `stopped validating raw input at parameter ${index + 1}`,
        );
      } else if (!beforeChecked && afterChecked) {
        changes[changes.length] = makeChange(
          module,
          "minor",
          "value",
          name,
          `added entry input validation at parameter ${index + 1}`,
        );
      }
      if (!sameType(beforeParam, afterParam)) {
        changes[changes.length] = fitsType(
            beforeParam,
            afterParam,
            beforeTypes,
            afterTypes,
          )
          ? makeChange(
            module,
            "minor",
            "value",
            name,
            `widened parameter ${index + 1} type`,
          )
          : makeChange(
            module,
            "major",
            "value",
            name,
            `changed parameter ${index + 1} type incompatibly`,
          );
      }
    }
  }
  if (!sameType(before.result, after.result)) {
    changes[changes.length] = fitsType(
        after.result,
        before.result,
        afterTypes,
        beforeTypes,
      )
      ? makeChange(module, "minor", "value", name, "narrowed result type")
      : makeChange(
        module,
        "major",
        "value",
        name,
        "changed result type incompatibly",
      );
  }
  return changes;
}

function isProvedEntailment(assumption: Predicate, goal: Predicate): boolean {
  const checked = entails(assumption, goal, DIFF_SOLVER_LIMITS);
  return checked.ok && checked.value.status === "proved";
}

function diffPredicate(
  before: Predicate | undefined,
  after: Predicate | undefined,
  sealedBoth: boolean,
): { readonly level: ChangeLevel; readonly summary: string } | undefined {
  if (before === undefined && after === undefined) return undefined;
  const beforePred = before ?? constant(true);
  const afterPred = after ?? constant(true);
  const beforeImpliesAfter = isProvedEntailment(beforePred, afterPred);
  const afterImpliesBefore = isProvedEntailment(afterPred, beforePred);
  if (beforeImpliesAfter && afterImpliesBefore) return undefined;
  if (afterImpliesBefore) {
    return sealedBoth
      ? { level: "minor", summary: "strengthened refinement on sealed type" }
      : { level: "major", summary: "strengthened refinement on open type" };
  }
  if (beforeImpliesAfter) {
    return { level: "major", summary: "weakened refinement predicate" };
  }
  return { level: "major", summary: "changed refinement predicate" };
}

function diffTypeDecl(
  module: string,
  before: ContractTypeDecl,
  after: ContractTypeDecl,
): ContractChange[] {
  const changes: ContractChange[] = [];
  if (before.definition.kind !== after.definition.kind) {
    changes[changes.length] = makeChange(
      module,
      "major",
      "type",
      after.name,
      "changed type identity kind",
    );
    return changes;
  }
  let sealedBoth = false;
  if (before.definition.kind === "alias" && after.definition.kind === "alias") {
    if (!sameType(before.definition.type, after.definition.type)) {
      changes[changes.length] = makeChange(
        module,
        "major",
        "type",
        after.name,
        "changed alias definition",
      );
    }
  } else if (
    before.definition.kind === "nominal" && after.definition.kind === "nominal"
  ) {
    const beforeTagged = isFlag(before.definition.tagged);
    const afterTagged = isFlag(after.definition.tagged);
    if (beforeTagged !== afterTagged) {
      changes[changes.length] = makeChange(
        module,
        "major",
        "type",
        after.name,
        "changed tagged record representation",
      );
    }
    const beforeSealed = isFlag(before.definition.sealed);
    const afterSealed = isFlag(after.definition.sealed);
    sealedBoth = beforeSealed && afterSealed;
    if (!beforeSealed && afterSealed) {
      changes[changes.length] = makeChange(
        module,
        "major",
        "type",
        after.name,
        "sealed previously open type",
      );
    } else if (beforeSealed && !afterSealed) {
      changes[changes.length] = makeChange(
        module,
        "minor",
        "type",
        after.name,
        "unsealed previously sealed type",
      );
    }
    const beforeSecret = isFlag(before.definition.secret);
    const afterSecret = isFlag(after.definition.secret);
    if (!beforeSecret && afterSecret) {
      changes[changes.length] = makeChange(
        module,
        "major",
        "type",
        after.name,
        "marked previously public type as secret",
      );
    } else if (beforeSecret && !afterSecret) {
      changes[changes.length] = makeChange(
        module,
        "major",
        "type",
        after.name,
        "removed secret modifier from type",
      );
    }
    if (!sameType(before.definition.base, after.definition.base)) {
      changes[changes.length] = makeChange(
        module,
        "major",
        "type",
        after.name,
        "changed base type",
      );
    }
  }
  const predChange = diffPredicate(
    before.predicate,
    after.predicate,
    sealedBoth,
  );
  if (predChange !== undefined) {
    changes[changes.length] = makeChange(
      module,
      predChange.level,
      "type",
      after.name,
      predChange.summary,
    );
  }
  return changes;
}

function diffServiceDecl(
  module: string,
  before: ContractServiceDecl,
  after: ContractServiceDecl,
): ContractChange[] {
  const changes: ContractChange[] = [];
  const beforeMethods = mapFrom(
    before.methods.map((m): readonly [string, ContractMethodDecl] => [
      m.name,
      m,
    ]),
  );
  const afterMethods = mapFrom(
    after.methods.map((m): readonly [string, ContractMethodDecl] => [
      m.name,
      m,
    ]),
  );
  const names = [
    ...setFrom([...beforeMethods.keys(), ...afterMethods.keys()]),
  ].sort(compareText);
  for (const methodName of names) {
    const bm = beforeMethods.get(methodName);
    const am = afterMethods.get(methodName);
    if (bm !== undefined && am === undefined) {
      changes[changes.length] = makeChange(
        module,
        "major",
        "service",
        after.name,
        `removed method \`${methodName}\``,
      );
      continue;
    }
    if (bm === undefined && am !== undefined) {
      changes[changes.length] = makeChange(
        module,
        "major",
        "service",
        after.name,
        `added method \`${methodName}\` (breaks Layer adapters)`,
      );
      continue;
    }
    if (bm !== undefined && am !== undefined) {
      if (!sameType(bm.type, am.type)) {
        changes[changes.length] = makeChange(
          module,
          "major",
          "service",
          after.name,
          `changed signature of method \`${methodName}\``,
        );
      }
      const br = replayabilityRank(bm.replayability);
      const ar = replayabilityRank(am.replayability);
      if (ar < br) {
        changes[changes.length] = makeChange(
          module,
          "major",
          "service",
          after.name,
          `weakened replayability of method \`${methodName}\` from ${
            replayabilityLabel(bm.replayability)
          } to ${replayabilityLabel(am.replayability)}`,
        );
      } else if (ar > br) {
        changes[changes.length] = makeChange(
          module,
          "minor",
          "service",
          after.name,
          `strengthened replayability of method \`${methodName}\` from ${
            replayabilityLabel(bm.replayability)
          } to ${
            replayabilityLabel(am.replayability)
          }; each host Layer must now obey the \`${
            replayabilityLabel(am.replayability)
          }\` rule`,
        );
      }
    }
  }
  return changes;
}

function diffErrorDecl(
  module: string,
  before: ContractErrorDecl,
  after: ContractErrorDecl,
): ContractChange[] {
  return sameFields(before.fields, after.fields) ? [] : [
    makeChange(module, "major", "error", after.name, "changed error fields"),
  ];
}

/** The changes of the declarations that `compares` selects and that both sides hold. */
function diffReached<Decl extends { readonly id: DeclarationId }>(
  before: readonly Decl[],
  after: readonly Decl[],
  compares: (id: DeclarationId) => boolean,
  diff: (before: Decl, after: Decl) => readonly ContractChange[],
): readonly ContractChange[] {
  const old = mapFrom(before.map((d): readonly [string, Decl] => [d.id, d]));
  return after.flatMap((d) => {
    const previous = old.get(d.id);
    return previous === undefined || !compares(d.id) ? [] : diff(previous, d);
  });
}

function lifecycleStates(lifecycle: ContractLifecycleDecl): readonly TypeId[] {
  return [
    ...lifecycle.initial,
    ...lifecycle.terminal,
    ...lifecycle.transitions.flatMap((e) => [e.from, ...e.to]),
  ];
}

/** `shared` holds the names of the modules that both snapshots have. */
function diffModule(
  module: string,
  before: ModuleContract,
  after: ModuleContract,
  shared: ReadonlySet<string>,
  host: boolean,
): ContractChange[] {
  if (before.hash === after.hash) return [];
  const changes: ContractChange[] = [];
  const beforeExportSet = setFrom<string>(before.payload.exports);
  const afterExportSet = setFrom<string>(after.payload.exports);
  const beforeTypeMap = typeMapOf(before);
  const afterTypeMap = typeMapOf(after);

  // Exported values
  const beforeValues = mapFrom(
    before.payload.values.map((v): readonly [string, ContractValueDecl] => [
      v.name,
      v,
    ]),
  );
  const afterValues = mapFrom(
    after.payload.values.map((v): readonly [string, ContractValueDecl] => [
      v.name,
      v,
    ]),
  );
  const valueNames = [
    ...setFrom([...beforeValues.keys(), ...afterValues.keys()]),
  ].sort(compareText);
  for (const name of valueNames) {
    const bv = beforeValues.get(name);
    const av = afterValues.get(name);
    if (bv !== undefined && av === undefined) {
      changes[changes.length] = {
        module: module,
        level: "major",
        kind: "value",
        name: name,
        summary: "removed export",
      };
    } else if (bv === undefined && av !== undefined) {
      changes[changes.length] = {
        module: module,
        level: "minor",
        kind: "value",
        name: name,
        summary: "added export",
      };
    } else if (bv !== undefined && av !== undefined) {
      if (bv.type.kind === "function" && av.type.kind === "function") {
        for (
          const item of diffFunctionValue(
            module,
            name,
            bv.type,
            av.type,
            beforeTypeMap,
            afterTypeMap,
            host,
          )
        ) {
          changes[changes.length] = item;
        }
      } else if (!sameType(bv.type, av.type)) {
        const narrowed = fitsType(
          av.type,
          bv.type,
          afterTypeMap,
          beforeTypeMap,
        );
        changes[changes.length] = {
          module: module,
          level: narrowed ? "minor" : "major",
          kind: "value",
          name: name,
          summary: narrowed
            ? "narrowed constant type"
            : "changed type incompatibly",
        };
      }
      const beforeClock = Boolean(bv.ambient?.clock);
      const afterClock = Boolean(av.ambient?.clock);
      if (!beforeClock && afterClock) {
        changes[changes.length] = {
          module: module,
          level: "major",
          kind: "value",
          name: name,
          summary: "added ambient Clock dependency",
        };
      } else if (beforeClock && !afterClock) {
        changes[changes.length] = {
          module: module,
          level: "minor",
          kind: "value",
          name: name,
          summary: "removed ambient Clock dependency",
        };
      }
      const beforeRandom = Boolean(bv.ambient?.random);
      const afterRandom = Boolean(av.ambient?.random);
      if (!beforeRandom && afterRandom) {
        changes[changes.length] = {
          module: module,
          level: "major",
          kind: "value",
          name: name,
          summary: "added ambient Random dependency",
        };
      } else if (beforeRandom && !afterRandom) {
        changes[changes.length] = {
          module: module,
          level: "minor",
          kind: "value",
          name: name,
          summary: "removed ambient Random dependency",
        };
      }
      const beforeDeclassify = Boolean(bv.ambient?.declassify);
      const afterDeclassify = Boolean(av.ambient?.declassify);
      if (!beforeDeclassify && afterDeclassify) {
        changes[changes.length] = {
          module: module,
          level: "major",
          kind: "value",
          name: name,
          summary: "added secret declassification",
        };
      } else if (beforeDeclassify && !afterDeclassify) {
        changes[changes.length] = {
          module: module,
          level: "minor",
          kind: "value",
          name: name,
          summary: "removed secret declassification",
        };
      }
    }
  }

  // Exported types
  const beforeTypes = mapFrom(
    before.payload.types.filter((t) => beforeExportSet.has(t.id)).map((
      t,
    ): readonly [string, ContractTypeDecl] => [t.name, t]),
  );
  const afterTypes = mapFrom(
    after.payload.types.filter((t) => afterExportSet.has(t.id)).map((
      t,
    ): readonly [string, ContractTypeDecl] => [t.name, t]),
  );
  const typeNames = [
    ...setFrom([...beforeTypes.keys(), ...afterTypes.keys()]),
  ].sort(compareText);
  for (const name of typeNames) {
    const bt = beforeTypes.get(name);
    const at = afterTypes.get(name);
    if (bt !== undefined && at === undefined) {
      changes[changes.length] = {
        module: module,
        level: "major",
        kind: "type",
        name: name,
        summary: "removed exported type",
      };
    } else if (bt === undefined && at !== undefined) {
      changes[changes.length] = {
        module: module,
        level: "minor",
        kind: "type",
        name: name,
        summary: "added exported type",
      };
    } else if (bt !== undefined && at !== undefined) {
      for (const item of diffTypeDecl(module, bt, at)) {
        changes[changes.length] = item;
      }
    }
  }

  // Exported errors
  const beforeErrors = mapFrom(
    before.payload.errors.filter((e) => beforeExportSet.has(e.id)).map((
      e,
    ): readonly [string, ContractErrorDecl] => [e.name, e]),
  );
  const afterErrors = mapFrom(
    after.payload.errors.filter((e) => afterExportSet.has(e.id)).map((
      e,
    ): readonly [string, ContractErrorDecl] => [e.name, e]),
  );
  const errorNames = [
    ...setFrom([...beforeErrors.keys(), ...afterErrors.keys()]),
  ].sort(compareText);
  for (const name of errorNames) {
    const be = beforeErrors.get(name);
    const ae = afterErrors.get(name);
    if (be !== undefined && ae === undefined) {
      changes[changes.length] = {
        module: module,
        level: "major",
        kind: "error",
        name: name,
        summary: "removed exported error",
      };
    } else if (be === undefined && ae !== undefined) {
      changes[changes.length] = {
        module: module,
        level: "minor",
        kind: "error",
        name: name,
        summary: "added exported error",
      };
    } else if (be !== undefined && ae !== undefined) {
      for (const item of diffErrorDecl(module, be, ae)) {
        changes[changes.length] = item;
      }
    }
  }

  // Exported services
  const beforeServices = mapFrom(
    before.payload.services.filter((s) => beforeExportSet.has(s.id)).map((
      s,
    ): readonly [string, ContractServiceDecl] => [s.name, s]),
  );
  const afterServices = mapFrom(
    after.payload.services.filter((s) => afterExportSet.has(s.id)).map((
      s,
    ): readonly [string, ContractServiceDecl] => [s.name, s]),
  );
  const serviceNames = [
    ...setFrom([...beforeServices.keys(), ...afterServices.keys()]),
  ].sort(compareText);
  for (const name of serviceNames) {
    const bs = beforeServices.get(name);
    const as = afterServices.get(name);
    if (bs !== undefined && as === undefined) {
      changes[changes.length] = {
        module: module,
        level: "major",
        kind: "service",
        name: name,
        summary: "removed exported service",
      };
    } else if (bs === undefined && as !== undefined) {
      changes[changes.length] = {
        module: module,
        level: "minor",
        kind: "service",
        name: name,
        summary: "added exported service",
      };
    } else if (bs !== undefined && as !== undefined) {
      for (const item of diffServiceDecl(module, bs, as)) {
        changes[changes.length] = item;
      }
    }
  }

  // A caller also depends on a declaration that an export reaches. The loops
  // above compare the ones that both sides export. This compares the others, in
  // the module that declares them, or here when a snapshot lacks that module.
  const unlisted = (id: DeclarationId): boolean => {
    const owner = moduleOfId(id) ?? module;
    return !(beforeExportSet.has(id) && afterExportSet.has(id)) &&
      (owner === module || !shared.has(owner));
  };
  for (
    const item of [
      ...diffReached(
        before.payload.types,
        after.payload.types,
        unlisted,
        (b, a) => diffTypeDecl(module, b, a),
      ),
      ...diffReached(
        before.payload.errors,
        after.payload.errors,
        unlisted,
        (b, a) => diffErrorDecl(module, b, a),
      ),
      ...diffReached(
        before.payload.services,
        after.payload.services,
        unlisted,
        (b, a) => diffServiceDecl(module, b, a),
      ),
    ]
  ) {
    changes[changes.length] = item;
  }

  // Lifecycles (exported or governing exported states)
  const beforeLifecycles = mapFrom(
    (before.payload.lifecycles ?? []).map((
      lc,
    ): readonly [string, ContractLifecycleDecl] => [lc.name, lc]),
  );
  const afterLifecycles = mapFrom(
    (after.payload.lifecycles ?? []).map((
      lc,
    ): readonly [string, ContractLifecycleDecl] => [lc.name, lc]),
  );
  const beforeTypeIds = setFrom<string>(before.payload.types.map((t) => t.id));
  const existed = (state: TypeId): boolean => beforeTypeIds.has(state);
  const lifecycleNames = [
    ...setFrom([...beforeLifecycles.keys(), ...afterLifecycles.keys()]),
  ].sort(compareText);
  for (const name of lifecycleNames) {
    const bl = beforeLifecycles.get(name);
    const al = afterLifecycles.get(name);
    if (bl !== undefined && al === undefined) {
      changes[changes.length] = {
        module: module,
        level: "major",
        kind: "lifecycle",
        name: name,
        summary: "removed lifecycle",
      };
    } else if (bl === undefined && al !== undefined) {
      const constrainsExisting = lifecycleStates(al).some(existed);
      changes[changes.length] = {
        module: module,
        level: constrainsExisting ? "major" : "minor",
        kind: "lifecycle",
        name: name,
        summary: constrainsExisting
          ? "added lifecycle constraining existing state(s)"
          : "added lifecycle",
      };
    } else if (bl !== undefined && al !== undefined) {
      const governed = setFrom<string>(lifecycleStates(bl));
      if (lifecycleStates(al).some((s) => !governed.has(s) && existed(s))) {
        changes[changes.length] = {
          module: module,
          level: "major",
          kind: "lifecycle",
          name: name,
          summary: "added existing state(s) to lifecycle",
        };
      }
      if (canonicalJson(bl.initial) !== canonicalJson(al.initial)) {
        changes[changes.length] = {
          module: module,
          level: "major",
          kind: "lifecycle",
          name: name,
          summary: "changed initial states",
        };
      }
      if (canonicalJson(bl.terminal) !== canonicalJson(al.terminal)) {
        changes[changes.length] = {
          module: module,
          level: "major",
          kind: "lifecycle",
          name: name,
          summary: "changed terminal states",
        };
      }
      const edgeKey = (from: TypeId, to: TypeId): string => `${from}->${to}`;
      const beforeEdges = setFrom(
        bl.transitions.flatMap((e) => e.to.map((t) => edgeKey(e.from, t))),
      );
      const afterEdges = setFrom(
        al.transitions.flatMap((e) => e.to.map((t) => edgeKey(e.from, t))),
      );
      for (const e of bl.transitions) {
        for (const t of e.to) {
          if (!afterEdges.has(edgeKey(e.from, t))) {
            changes[changes.length] = {
              module: module,
              level: "major",
              kind: "lifecycle",
              name: name,
              summary: `removed transition \`${shortName(e.from)} -> ${
                shortName(t)
              }\``,
            };
          }
        }
      }
      for (const e of al.transitions) {
        for (const t of e.to) {
          if (!beforeEdges.has(edgeKey(e.from, t))) {
            changes[changes.length] = {
              module: module,
              level: "minor",
              kind: "lifecycle",
              name: name,
              summary: `added transition \`${shortName(e.from)} -> ${
                shortName(t)
              }\``,
            };
          }
        }
      }
    }
  }

  return changes;
}

function compareChanges(a: ContractChange, b: ContractChange): number {
  const levelRank = (l: ChangeLevel): number => (l === "major" ? 0 : 1);
  return compareText(a.module, b.module) ||
    levelRank(a.level) - levelRank(b.level) ||
    compareText(a.kind, b.kind) ||
    compareText(a.name, b.name) ||
    compareText(a.summary, b.summary);
}

/** The types directly inside a data type: the parts of a container, or the definition of a named type. */
function dataParts(type: Type, types: TypeMap): readonly Type[] {
  if (isContainerKind(type)) return childTypes(type);
  const target = type.kind === "named" ? types.get(type.id) : undefined;
  if (target === undefined) return [];
  return [
    target.definition.kind === "alias"
      ? target.definition.type
      : target.definition.base,
  ];
}

/**
 * True for a type that `nominalBrands` brands: a declared type that is not
 * sealed and not tagged. The generated files hold a type without a brand when
 * it holds a function, an `Effect`, or a similar kind, or when it refers to itself.
 */
function isBrandable(decl: ContractTypeDecl, types: TypeMap): boolean {
  const definition = decl.definition;
  if (
    definition.kind !== "nominal" || isFlag(definition.sealed) ||
    isFlag(definition.tagged)
  ) return false;
  let seen = emptySet<string>();
  let level: readonly Type[] = [definition.base];
  for (const _depth of indices(Number.MAX_SAFE_INTEGER)) {
    if (level.length === 0) break;
    const next: Type[] = [];
    for (const type of level) {
      if (isDeferredKind(type)) return false;
      if (type.kind === "named") {
        if (type.id === decl.id) return false;
        if (seen.has(type.id)) continue;
        seen = setFrom(seen).add(type.id);
      }
      for (const part of dataParts(type, types)) next[next.length] = part;
    }
    level = next;
  }
  return true;
}

/** The types of `module` that a caller could pass a plain value to before `nominalBrands`. */
function diffBrands(
  module: string,
  before: ModuleContract,
  after: ModuleContract,
): ContractChange[] {
  const beforeTypes = typeMapOf(before);
  const afterTypes = typeMapOf(after);
  return after.payload.types.filter((t) => {
    const old = beforeTypes.get(t.id);
    return moduleOfId(t.id) === module && old !== undefined &&
      isBrandable(old, beforeTypes) && isBrandable(t, afterTypes);
  }).map((t) =>
    makeChange(
      module,
      "major",
      "type",
      t.name,
      "branded by `nominalBrands`; a TypeScript caller that passes a plain value stops compiling",
    )
  );
}

function diffInterfaces(
  before: ProjectInterface,
  after: ProjectInterface,
  host: boolean,
): ContractDiff {
  const brandsTurnedOn = host && before.nominalBrands === undefined &&
    after.nominalBrands !== undefined;
  const moduleNames = [
    ...setFrom([
      ...Object.keys(before.modules),
      ...Object.keys(after.modules),
    ]),
  ].sort(compareText);
  const shared = setFrom(
    moduleNames.filter((mod) =>
      before.modules[mod] !== undefined && after.modules[mod] !== undefined
    ),
  );
  const changes: ContractChange[] = [];
  for (const mod of moduleNames) {
    const bm = before.modules[mod];
    const am = after.modules[mod];
    if (bm !== undefined && am === undefined) {
      if (bm.payload.exports.length > 0) {
        changes[changes.length] = {
          module: mod,
          level: "major",
          kind: "module",
          name: mod,
          summary: "removed exported module",
        };
      }
    } else if (bm === undefined && am !== undefined) {
      if (am.payload.exports.length > 0) {
        changes[changes.length] = {
          module: mod,
          level: "minor",
          kind: "module",
          name: mod,
          summary: "added exported module",
        };
      }
    } else if (bm !== undefined && am !== undefined) {
      for (const item of diffModule(mod, bm, am, shared, host)) {
        changes[changes.length] = item;
      }
      if (brandsTurnedOn) {
        for (const item of diffBrands(mod, bm, am)) {
          changes[changes.length] = item;
        }
      }
    }
  }
  const sorted = [...changes].sort(compareChanges);
  let bump: SemVerBump = "patch";
  if (sorted.some((c) => c.level === "major")) {
    bump = "major";
  } else if (sorted.length > 0) {
    bump = "minor";
  }
  return { bump: bump, changes: sorted };
}

/** Computes the semantic contract diff and required SemVer bump between two project interfaces. */
export function diffProjectInterfaces(
  before: ProjectInterface,
  after: ProjectInterface,
): ContractDiff {
  return diffInterfaces(before, after, false);
}

/** As `diffProjectInterfaces`, but a change that stops a TypeScript caller of the generated files is also major. */
export function diffHostInterfaces(
  before: ProjectInterface,
  after: ProjectInterface,
): ContractDiff {
  return diffInterfaces(before, after, true);
}

/** Formats a contract diff in Elm-style SemVer report form. */
export function formatContractDiff(diff: ContractDiff): string {
  if (diff.changes.length === 0) {
    return "Contract diff: PATCH (no public contract changes)\n";
  }
  const majorCount = diff.changes.filter((c) => c.level === "major").length;
  const minorCount = diff.changes.length - majorCount;
  const lines: string[] = [
    `Contract diff: ${diff.bump.toUpperCase()} (${majorCount} breaking, ${minorCount} compatible)`,
  ];
  let currentModule = "";
  let seen = emptySet<string>();
  for (const change of diff.changes) {
    if (change.module !== currentModule) {
      currentModule = change.module;
      lines[lines.length] = "";
      lines[lines.length] = `module ${currentModule}:`;
      seen = emptySet<string>();
    }
    const label = change.level === "major" ? "MAJOR" : "MINOR";
    const subject = change.kind === "module"
      ? change.summary
      : `${change.kind} ${change.name}: ${change.summary}`;
    const line = `  ${label}  ${subject}`;
    if (!seen.has(line)) {
      seen = setFrom(seen).add(line);
      lines[lines.length] = line;
    }
  }
  return `${lines.join("\n")}\n`;
}
