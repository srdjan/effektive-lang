import { isErrorId } from "./ids.ts";
import { emptyMap, emptySet } from "./runtime.ts";
import type { LocalId } from "./ir.ts";
import type { NodeId } from "./syntax.ts";
import { childTypes } from "./type_kinds.ts";
import {
  flattenUnion,
  MAX_DEPTH,
  type TypeNode,
  type TypeRef,
  type TypeTable,
} from "./types.ts";
/** How the no-adoption check compares a child pair, as in the identity assignability rule. */
type Variance = "covariant" | "contravariant" | "invariant";
type VariantChild = { readonly type: TypeRef; readonly variance: Variance };
type StructuralNode = Exclude<
  TypeNode,
  {
    readonly kind:
      | "error"
      | "union"
      | "named"
      | "primitive"
      | "literal"
      | "provider";
  }
>;
function covariant(type: TypeRef): VariantChild {
  return { type: type, variance: "covariant" };
}
function contravariant(type: TypeRef): VariantChild {
  return { type: type, variance: "contravariant" };
}
function invariant(type: TypeRef): VariantChild {
  return { type: type, variance: "invariant" };
}
/** The children of a structural node, in the order the no-adoption check compares them. */
function variantChildren(node: StructuralNode): readonly VariantChild[] {
  switch (node.kind) {
    case "record":
    case "array":
    case "tuple":
    case "option":
      return childTypes(node).map(covariant);
    case "function":
      return [covariant(node.result), ...node.parameters.map(contravariant)];
    case "effect":
      return [covariant(node.result)];
    case "stream":
      return [covariant(node.element)];
    case "sink":
      return [
        contravariant(node.input),
        covariant(node.result),
        covariant(node.leftover),
      ];
    case "ref":
      return [invariant(node.element)];
    case "retry-schedule":
      return [invariant(node.error)];
    case "schema":
      return [
        invariant(node.decoded),
        invariant(node.encoded),
        invariant(node.makeInput ?? node.decoded),
      ];
    default: {
      const unreachable: never = node;
      return unreachable;
    }
  }
}
type Root = {
  readonly id: LocalId;
  readonly name: string;
};
export type Origin = {
  readonly root: Root;
  readonly path: readonly string[];
};
type Demand = {
  readonly path: readonly string[];
  readonly type: TypeRef;
  readonly node: NodeId;
};
type DeferredCall = {
  readonly origin: Origin;
  readonly callee: NodeId;
  readonly applyContract: (evidence: CallableEvidence) => boolean;
};
/** What inference knows about a type: nothing, an unknown or error type, or a concrete type. */
export type Evidence =
  | { readonly kind: "none" }
  | { readonly kind: "unknown"; readonly type: TypeRef }
  | { readonly kind: "known"; readonly type: TypeRef };
export const NO_EVIDENCE: Evidence = { kind: "none" };
/** Classifies a type as unknown or error, or as concrete. */
export function typeEvidence(
  table: TypeTable,
  type: TypeRef | undefined,
): Evidence {
  if (type === undefined) {
    return NO_EVIDENCE;
  }
  return type === table.unknown || table.node(type).kind === "error"
    ? { kind: "unknown", type: type }
    : { kind: "known", type: type };
}
export type CallableEvidence = {
  readonly kind: "callable";
  readonly parameters: readonly Evidence[];
  readonly result: Evidence;
  readonly checked: readonly boolean[] | undefined;
};
type ContractIssue = {
  readonly kind: "unresolved-call";
  readonly rootName: string;
  readonly node: NodeId;
} | {
  readonly kind: "conflicting-requirements";
  readonly rootName: string;
  readonly path: readonly string[];
  readonly candidates: readonly TypeRef[];
  readonly node: NodeId;
};
type Resolution = {
  readonly types: readonly TypeRef[];
  readonly issues: readonly ContractIssue[];
};
type RecordFieldShape = {
  readonly name: string;
  readonly type: TypeRef;
  readonly optional: boolean;
};
export type InputContractResolver = {
  readonly origin: (id: LocalId) => Origin | undefined;
  readonly setOrigin: (id: LocalId, origin: Origin) => InputContractResolver;
  readonly callableEvidence: (
    evidence: Evidence,
  ) => CallableEvidence | undefined;
  readonly fieldType: (evidence: Evidence, name: string) => Evidence;
  readonly recordFields: (
    evidence: Evidence,
  ) => readonly RecordFieldShape[] | undefined;
  readonly knownType: (origin: Origin) => Evidence;
  readonly demand: (
    origin: Origin | undefined,
    evidence: Evidence,
    node: NodeId,
  ) => InputContractResolver;
  readonly defer: (
    origin: Origin,
    callee: NodeId,
    applyContract: (evidence: CallableEvidence) => boolean,
  ) => InputContractResolver;
  readonly finish: (
    parameters: readonly {
      readonly id: LocalId | undefined;
      readonly type: TypeRef;
      readonly inferred: boolean;
    }[],
  ) => Resolution;
};
export function InputContractResolver(
  table: TypeTable,
  module: string,
  roots: readonly Root[],
): InputContractResolver {
  const inputContractResolverTable = table;
  const inputContractResolverModule = module;
  let inputContractResolverOrigins = emptyMap<LocalId, Origin>();
  let inputContractResolverDemands = emptyMap<LocalId, Demand[]>();
  let inputContractResolverDeferredCalls = emptyMap<LocalId, DeferredCall[]>();
  let inputContractResolverDeferredCallsByCallee = emptyMap<
    NodeId,
    DeferredCall
  >();
  const inputContractResolverPendingCalls: DeferredCall[] = [];
  let inputContractResolverQueuedCalls = emptySet<DeferredCall>();
  let inputContractResolverProcessed = emptyMap<
    DeferredCall,
    Set<TypeRef>
  >();
  for (const root of roots) {
    inputContractResolverOrigins = inputContractResolverOrigins.set(root.id, {
      root: root,
      path: [],
    });
  }
  function inputContractResolverOrigin(id: LocalId): Origin | undefined {
    return inputContractResolverOrigins.get(id);
  }
  function inputContractResolverSetOrigin(
    id: LocalId,
    origin: Origin,
  ): InputContractResolver {
    inputContractResolverOrigins = inputContractResolverOrigins.set(id, origin);
    return inputContractResolverSelf;
  }
  function inputContractResolverEvidence(
    type: TypeRef | undefined,
  ): Evidence {
    return typeEvidence(inputContractResolverTable, type);
  }
  function inputContractResolverCallableEvidence(
    evidence: Evidence,
  ): CallableEvidence | undefined {
    return evidence.kind === "none"
      ? undefined
      : inputContractResolverCallableOf(evidence.type);
  }
  function inputContractResolverCallableOf(
    type: TypeRef,
  ): CallableEvidence | undefined {
    const node = inputContractResolverTable.node(
      inputContractResolverTable.unfold(type),
    );
    return node.kind === "function"
      ? {
        kind: "callable",
        parameters: node.parameters.map(inputContractResolverEvidence),
        result: inputContractResolverEvidence(node.result),
        checked: node.checked,
      }
      : undefined;
  }
  function inputContractResolverFieldType(
    evidence: Evidence,
    name: string,
  ): Evidence {
    return evidence.kind === "known"
      ? inputContractResolverEvidence(
        inputContractResolverFieldTypeOf(evidence.type, name),
      )
      : NO_EVIDENCE;
  }
  function inputContractResolverFieldTypeOf(
    type: TypeRef | undefined,
    name: string,
  ): TypeRef | undefined {
    const evidence = inputContractResolverEvidence(type);
    if (evidence.kind !== "known") {
      return undefined;
    }
    const members = flattenUnion(
      inputContractResolverTable,
      evidence.type,
      (ref) => inputContractResolverTable.unfold(ref),
    );
    const types: TypeRef[] = [];
    let optional = false;
    for (const member of members) {
      const fields = inputContractResolverRecordFields(member);
      const field = fields?.find((candidate) => candidate.name === name);
      if (field === undefined) {
        return undefined;
      }
      if (field.optional) {
        optional = true;
      }
      types[types.length] = field.type;
    }
    if (types.length === 0) {
      return undefined;
    }
    const joined = inputContractResolverTable.union(types);
    return optional ? inputContractResolverTable.option(joined) : joined;
  }
  function inputContractResolverRecordFieldsOf(
    evidence: Evidence,
  ): readonly RecordFieldShape[] | undefined {
    if (evidence.kind !== "known") {
      return undefined;
    }
    return inputContractResolverRecordFields(evidence.type);
  }
  function inputContractResolverKnownType(origin: Origin): Evidence {
    const contracts = inputContractResolverContractsFor(origin).filter(
      (candidate) => inputContractResolverEvidence(candidate).kind === "known",
    );
    return contracts.length === 0
      ? NO_EVIDENCE
      : inputContractResolverEvidence(inputContractResolverSelect(contracts));
  }
  function inputContractResolverDemand(
    origin: Origin | undefined,
    evidence: Evidence,
    node: NodeId,
  ): InputContractResolver {
    if (
      origin === undefined ||
      (evidence.kind !== "known" && origin.path.length === 0)
    ) {
      return inputContractResolverSelf;
    }
    const list = inputContractResolverDemands.get(origin.root.id) ?? [];
    const demand = {
      path: origin.path,
      type: evidence.kind === "known"
        ? evidence.type
        : inputContractResolverTable.unknown,
      node: node,
    };
    if (
      list.some((candidate) =>
        candidate.type === demand.type && candidate.node === demand.node &&
        candidate.path.length === demand.path.length &&
        candidate.path.every((field, index) => field === demand.path[index])
      )
    ) {
      return inputContractResolverSelf;
    }
    list[list.length] = demand;
    inputContractResolverDemands = inputContractResolverDemands.set(
      origin.root.id,
      list,
    );
    for (
      const call of inputContractResolverDeferredCalls.get(origin.root.id) ?? []
    ) {
      inputContractResolverQueuedCalls = inputContractResolverEnqueue(call);
    }
    return inputContractResolverSelf;
  }
  function inputContractResolverDefer(
    origin: Origin,
    callee: NodeId,
    applyContract: (evidence: CallableEvidence) => boolean,
  ): InputContractResolver {
    const existing = inputContractResolverDeferredCallsByCallee.get(callee);
    if (existing !== undefined) {
      inputContractResolverQueuedCalls = inputContractResolverEnqueue(existing);
      return inputContractResolverSelf;
    }
    const call: DeferredCall = {
      origin: origin,
      callee: callee,
      applyContract: applyContract,
    };
    const calls = inputContractResolverDeferredCalls.get(origin.root.id) ?? [];
    calls[calls.length] = call;
    inputContractResolverDeferredCalls = inputContractResolverDeferredCalls.set(
      origin.root.id,
      calls,
    );
    inputContractResolverDeferredCallsByCallee =
      inputContractResolverDeferredCallsByCallee.set(callee, call);
    inputContractResolverQueuedCalls = inputContractResolverEnqueue(call);
    return inputContractResolverSelf;
  }
  function inputContractResolverFinish(
    parameters: readonly {
      readonly id: LocalId | undefined;
      readonly type: TypeRef;
      readonly inferred: boolean;
    }[],
  ): Resolution {
    const resolved = inputContractResolverPropagateDeferredCalls();
    const issues: ContractIssue[] = [];
    const types = parameters.map((parameter) => {
      if (!parameter.inferred || parameter.id === undefined) {
        return parameter.type;
      }
      const root = inputContractResolverOrigins.get(parameter.id)?.root;
      const bodyDemands = inputContractResolverDemands.get(parameter.id) ?? [];
      const demands = parameter.type !== inputContractResolverTable.unknown &&
          bodyDemands.length > 0
        ? [
          { path: [], type: parameter.type, node: bodyDemands[0].node },
          ...bodyDemands,
        ]
        : bodyDemands;
      for (
        const call
          of (inputContractResolverDeferredCalls.get(parameter.id) ?? [])
            .filter((candidate) => !resolved.has(candidate))
      ) {
        issues[issues.length] = {
          kind: "unresolved-call",
          rootName: root?.name ?? "input",
          node: call.callee,
        };
      }
      if (root === undefined || demands.length === 0) {
        return parameter.type;
      }
      return inputContractResolverResolve(root, demands, [], issues);
    });
    return { types: types, issues: issues };
  }
  function inputContractResolverEnqueue(call: DeferredCall): Set<DeferredCall> {
    if (inputContractResolverQueuedCalls.has(call)) {
      return inputContractResolverQueuedCalls;
    }
    inputContractResolverPendingCalls[
      inputContractResolverPendingCalls.length
    ] = call;
    return inputContractResolverQueuedCalls.add(call);
  }
  function inputContractResolverPropagateDeferredCalls(): Set<DeferredCall> {
    let resolved = emptySet<DeferredCall>();
    for (const call of inputContractResolverPendingCalls) {
      if (!inputContractResolverQueuedCalls.delete(call)) {
        continue;
      }
      for (const contract of inputContractResolverContractsFor(call.origin)) {
        let processed = inputContractResolverProcessed.get(call) ?? emptySet();
        if (processed.has(contract)) {
          continue;
        }
        processed = processed.add(contract);
        inputContractResolverProcessed = inputContractResolverProcessed.set(
          call,
          processed,
        );
        const evidence = inputContractResolverCallableOf(contract);
        if (evidence === undefined) {
          continue;
        }
        if (call.applyContract(evidence)) {
          resolved = resolved.add(call);
        }
      }
    }
    return resolved;
  }
  function inputContractResolverContractsFor(origin: Origin): TypeRef[] {
    let contracts = emptySet<TypeRef>();
    for (
      const demand of inputContractResolverDemands.get(origin.root.id) ?? []
    ) {
      if (
        demand.path.length > origin.path.length ||
        !demand.path.every((field, index) => field === origin.path[index])
      ) {
        continue;
      }
      let contract: TypeRef | undefined = demand.type;
      for (const field of origin.path.slice(demand.path.length)) {
        contract = inputContractResolverFieldTypeOf(contract, field);
        if (contract === undefined) {
          break;
        }
      }
      if (contract !== undefined) {
        contracts = contracts.add(contract);
      }
    }
    return [...contracts];
  }
  function inputContractResolverResolve(
    root: Root,
    demands: readonly Demand[],
    path: readonly string[],
    issues: ContractIssue[],
  ): TypeRef {
    let fieldsAtPath = emptyMap<string, Demand[]>();
    const direct = demands.filter((demand) =>
      demand.path.length === path.length
    );
    for (const demand of demands) {
      const name = demand.path[path.length];
      if (name === undefined) {
        continue;
      }
      const fieldDemands = fieldsAtPath.get(name) ?? [];
      fieldDemands[fieldDemands.length] = demand;
      fieldsAtPath = fieldsAtPath.set(name, fieldDemands);
    }
    let fields: TypeRef | undefined;
    if (fieldsAtPath.size > 0) {
      fields = inputContractResolverTable.record(
        [...fieldsAtPath].map((entry) => {
          const name = entry[0];
          const child = entry[1];
          return ({
            name: name,
            type: inputContractResolverResolve(
              root,
              child,
              [...path, name],
              issues,
            ),
            optional: false,
          });
        }),
      );
    }
    let candidates = direct.map((demand) => demand.type);
    if (
      fields !== undefined ||
      candidates.some((candidate) =>
        candidate !== inputContractResolverTable.unknown
      )
    ) {
      candidates = candidates.filter((candidate) =>
        candidate !== inputContractResolverTable.unknown
      );
    }
    let selected = candidates.length > 0
      ? inputContractResolverSelect(candidates)
      : undefined;
    if (fields !== undefined) {
      if (candidates.length === 0) {
        candidates[candidates.length] = fields;
        selected = fields;
      } else if (
        !inputContractResolverSatisfiesFields(
          selected ?? candidates[0],
          fieldsAtPath,
          path.length,
        )
      ) {
        candidates[candidates.length] = fields;
        selected = inputContractResolverSelect(candidates);
      }
    }
    if (candidates.length === 0) {
      return inputContractResolverTable.unknown;
    }
    if (selected !== undefined) {
      return selected;
    }
    for (const use of demands) {
      issues[issues.length] = {
        kind: "conflicting-requirements",
        rootName: root.name,
        path: path,
        candidates: candidates,
        node: use.node,
      };
    }
    return candidates[0];
  }
  function inputContractResolverSelect(
    candidates: readonly TypeRef[],
  ): TypeRef | undefined {
    return candidates.find((candidate) =>
      candidates.every((other) =>
        inputContractResolverWidensTo(candidate, other, 0)
      )
    );
  }
  function inputContractResolverWidensTo(
    source: TypeRef,
    target: TypeRef,
    depth: number,
  ): boolean {
    if (depth > MAX_DEPTH) {
      return false;
    }
    return inputContractResolverTable.isAssignableIn(
      inputContractResolverModule,
      source,
      target,
    ) && inputContractResolverNoAdoption(source, target, depth);
  }
  function inputContractResolverNoAdoption(
    source: TypeRef,
    target: TypeRef,
    depth: number,
  ): boolean {
    if (depth > MAX_DEPTH) {
      return false;
    }
    if (source === target) {
      return true;
    }
    const su = inputContractResolverTable.unfoldTransparent(source);
    const tu = inputContractResolverTable.unfoldTransparent(target);
    if (su === tu) {
      return true;
    }
    const sn = inputContractResolverTable.node(su);
    const tn = inputContractResolverTable.node(tu);
    if (
      sn.kind === "error" || tn.kind === "error" ||
      (sn.kind === "primitive" && sn.name === "never")
    ) {
      return true;
    }
    if (sn.kind === "union") {
      return sn.members.every((member) =>
        inputContractResolverWidensTo(member, tu, depth + 1)
      );
    }
    if (tn.kind === "union") {
      return tn.members.some((member) =>
        inputContractResolverWidensTo(su, member, depth + 1)
      );
    }
    if (sn.kind === "named") {
      const body =
        !isErrorId(sn.id) && inputContractResolverTable.isOpaque(sn.id)
          ? undefined
          : inputContractResolverTable.nominalBodyOf(sn.id);
      return body !== undefined &&
        inputContractResolverWidensTo(body, tu, depth + 1);
    }
    if (tn.kind === "named") {
      return false;
    }
    if (
      tn.kind === "primitive" || tn.kind === "literal" ||
      tn.kind === "provider"
    ) {
      return true;
    }
    if (
      sn.kind === "primitive" || sn.kind === "literal" ||
      sn.kind === "provider" || sn.kind !== tn.kind
    ) {
      return false;
    }
    const sourceChildren = variantChildren(sn);
    return variantChildren(tn).every((child, index) =>
      inputContractResolverChildNoAdoption(
        sourceChildren[index],
        child,
        depth + 1,
      )
    );
  }
  function inputContractResolverChildNoAdoption(
    source: VariantChild,
    target: VariantChild,
    depth: number,
  ): boolean {
    const forward = target.variance === "contravariant" ||
      inputContractResolverNoAdoption(source.type, target.type, depth);
    return forward &&
      (target.variance === "covariant" ||
        inputContractResolverNoAdoption(target.type, source.type, depth));
  }
  function inputContractResolverSatisfiesFields(
    type: TypeRef,
    requirements: ReadonlyMap<string, readonly Demand[]>,
    depth: number,
  ): boolean {
    for (const entry of requirements) {
      const name = entry[0];
      const requirement = entry[1];
      const fieldType = inputContractResolverFieldTypeOf(type, name);
      if (fieldType === undefined) {
        return false;
      }
      const direct = requirement
        .filter((demand) => demand.path.length === depth + 1)
        .map((demand) => demand.type)
        .filter((candidate) =>
          candidate !== inputContractResolverTable.unknown
        );
      if (
        direct.some((candidate) =>
          !inputContractResolverTable.isAssignableIn(
            inputContractResolverModule,
            fieldType,
            candidate,
          )
        )
      ) {
        return false;
      }
      if (
        requirement.some((demand) => demand.path.length > depth + 1) &&
        !inputContractResolverSatisfiesFields(
          fieldType,
          inputContractResolverNestedRequirements(requirement, depth),
          depth + 1,
        )
      ) {
        return false;
      }
    }
    return true;
  }
  function inputContractResolverNestedRequirements(
    demands: readonly Demand[],
    depth: number,
  ): ReadonlyMap<string, readonly Demand[]> {
    let nested = emptyMap<string, Demand[]>();
    for (const demand of demands) {
      const name = demand.path[depth + 1];
      if (name === undefined) {
        continue;
      }
      const fieldDemands = nested.get(name) ?? [];
      fieldDemands[fieldDemands.length] = demand;
      nested = nested.set(name, fieldDemands);
    }
    return nested;
  }
  function inputContractResolverRecordFields(
    type: TypeRef,
  ): readonly RecordFieldShape[] | undefined {
    let node = inputContractResolverTable.node(
      inputContractResolverTable.unfold(type),
    );
    if (node.kind === "named") {
      const record = inputContractResolverTable.nominalBodyOf(node.id);
      if (record === undefined) {
        return undefined;
      }
      node = inputContractResolverTable.node(
        inputContractResolverTable.unfold(record),
      );
    }
    return node.kind === "record" ? node.fields : undefined;
  }
  const inputContractResolverSelf: InputContractResolver = {
    origin: inputContractResolverOrigin,
    setOrigin: inputContractResolverSetOrigin,
    callableEvidence: inputContractResolverCallableEvidence,
    fieldType: inputContractResolverFieldType,
    recordFields: inputContractResolverRecordFieldsOf,
    knownType: inputContractResolverKnownType,
    demand: inputContractResolverDemand,
    defer: inputContractResolverDefer,
    finish: inputContractResolverFinish,
  };
  return inputContractResolverSelf;
}
