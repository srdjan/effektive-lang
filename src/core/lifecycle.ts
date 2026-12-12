// Static verification of `lifecycle` state-machine declarations and transitions.
//
// Proves four zero-runtime-cost theorems on each lifecycle:
// 1. Reachability (`lifecycle/002`): every declared state is reachable from an `initial` state.
// 2. Liveness (`lifecycle/003`): every non-terminal state can reach a `terminal` state
//    (or has at least one outgoing transition when no `terminal` states are declared).
// 3. Guard satisfiability (`lifecycle/004`): no state's `where` invariant (conjoined with its
//    required field refinements and `len >= 0` facts) is provably unsatisfiable.
// 4. Transition authority (`lifecycle/005`): constructing or updating a non-initial state
//    requires a declared predecessor witness in lexical scope (or a self-edge for record update).

import { isTypeId, shortName } from "./ids.ts";
import type { LifecycleDecl, TypeId } from "./ir.ts";
import {
  and,
  constant,
  entails,
  equalsLiteral,
  or,
  type Predicate,
  type Term,
  termKey,
} from "./predicates.ts";
import { finiteDiscreteDomainOf } from "./patterns.ts";
import {
  emptyMap,
  emptySet,
  indices,
  setFrom,
  stackValues,
} from "./runtime.ts";
import type { TypeRef, TypeTable } from "./types.ts";
import { compareText, sortedUnique } from "./util.ts";

const GUARD_SOLVER_LIMITS = { maxSteps: 8192 } as const;
const MAX_FIELD_DEPTH = 16;

/** All state TypeIds mentioned anywhere in `lifecycle`. */
export function lifecycleStatesOf(
  lifecycle: LifecycleDecl,
): readonly TypeId[] {
  const states: TypeId[] = [
    ...lifecycle.initial,
    ...lifecycle.terminal,
  ];
  for (const edge of lifecycle.transitions) {
    states[states.length] = edge.from;
    for (const target of edge.to) {
      states[states.length] = target;
    }
  }
  return sortedUnique(states);
}

/** Sorted unique predecessor states with an edge to `target`. */
export function predecessorsOf(
  lifecycle: LifecycleDecl,
  target: TypeId,
): readonly TypeId[] {
  const preds: TypeId[] = [];
  for (const edge of lifecycle.transitions) {
    if (edge.to.includes(target)) {
      preds[preds.length] = edge.from;
    }
  }
  return sortedUnique(preds);
}

/** True when `state` is declared `initial` in `lifecycle`. */
export function isInitialState(
  lifecycle: LifecycleDecl,
  state: TypeId,
): boolean {
  return lifecycle.initial.includes(state);
}

/** True when `lifecycle` declares the self-transition `state -> state`. */
export function hasSelfTransition(
  lifecycle: LifecycleDecl,
  state: TypeId,
): boolean {
  return lifecycle.transitions.some((edge) =>
    edge.from === state && edge.to.includes(state)
  );
}

/** States reachable by directed edges starting from `lifecycle.initial`. */
export function reachableLifecycleStates(
  lifecycle: LifecycleDecl,
): ReadonlySet<TypeId> {
  let outgoing = emptyMap<TypeId, readonly TypeId[]>();
  for (const edge of lifecycle.transitions) {
    outgoing = outgoing.set(edge.from, edge.to);
  }
  let visited = setFrom<TypeId>(lifecycle.initial);
  const stack: TypeId[] = [...lifecycle.initial];
  for (const current of stackValues(stack)) {
    const nexts = outgoing.get(current);
    if (nexts === undefined) continue;
    for (const next of nexts) {
      if (!visited.has(next)) {
        visited = visited.add(next);
        stack[stack.length] = next;
      }
    }
  }
  return visited;
}

/**
 * Non-terminal states that cannot reach any `terminal` state (when terminals
 * exist), or states with no outgoing edges (when no terminals are declared).
 */
export function trapLifecycleStates(
  lifecycle: LifecycleDecl,
): readonly TypeId[] {
  const allStates = lifecycleStatesOf(lifecycle);
  if (lifecycle.terminal.length === 0) {
    const hasOutgoing = setFrom<TypeId>(
      lifecycle.transitions
        .filter((edge) => edge.to.length > 0)
        .map((edge) => edge.from),
    );
    return allStates.filter((state) => !hasOutgoing.has(state));
  }
  let reverse = emptyMap<TypeId, TypeId[]>();
  for (const edge of lifecycle.transitions) {
    for (const target of edge.to) {
      const list = reverse.get(target) ?? [];
      list[list.length] = edge.from;
      reverse = reverse.set(target, list);
    }
  }
  let live = setFrom<TypeId>(lifecycle.terminal);
  const stack: TypeId[] = [...lifecycle.terminal];
  for (const current of stackValues(stack)) {
    const preds = reverse.get(current);
    if (preds === undefined) continue;
    for (const pred of preds) {
      if (!live.has(pred)) {
        live = live.add(pred);
        stack[stack.length] = pred;
      }
    }
  }
  return allStates.filter((state) => !live.has(state));
}

function prefixTerm(term: Term, prefix: readonly string[]): Term {
  if (term.kind === "zero") return term;
  if (term.kind === "input") return { kind: "field", path: prefix };
  if (term.kind === "field") {
    return { kind: "field", path: [...prefix, ...term.path] };
  }
  return {
    kind: "length",
    path: [...prefix, ...term.path],
    unit: term.unit,
  };
}

function prefixPredicate(
  predicate: Predicate,
  prefix: readonly string[],
): Predicate {
  if (predicate.kind === "constant") return predicate;
  if (predicate.kind === "not") {
    return {
      kind: "not",
      operand: prefixPredicate(predicate.operand, prefix),
    };
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    return {
      kind: predicate.kind,
      operands: predicate.operands.map((op) => prefixPredicate(op, prefix)),
    };
  }
  if (predicate.kind === "equals-literal") {
    return {
      kind: "equals-literal",
      path: [...prefix, ...predicate.path],
      value: predicate.value,
    };
  }
  if (predicate.kind === "real-difference") {
    return {
      kind: "real-difference",
      left: prefixTerm(predicate.left, prefix),
      right: prefixTerm(predicate.right, prefix),
      maximum: predicate.maximum,
      strict: predicate.strict,
    };
  }
  return {
    kind: "difference",
    left: prefixTerm(predicate.left, prefix),
    right: prefixTerm(predicate.right, prefix),
    maximum: predicate.maximum,
  };
}

function collectLengthTerms(
  predicate: Predicate,
  out: Map<string, Extract<Term, { readonly kind: "length" }>>,
): Map<string, Extract<Term, { readonly kind: "length" }>> {
  let result = out;
  if (
    predicate.kind === "difference" || predicate.kind === "real-difference"
  ) {
    if (predicate.left.kind === "length") {
      result = result.set(termKey(predicate.left), predicate.left);
    }
    if (predicate.right.kind === "length") {
      result = result.set(termKey(predicate.right), predicate.right);
    }
    return result;
  }
  if (predicate.kind === "not") {
    return collectLengthTerms(predicate.operand, result);
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    for (const op of predicate.operands) {
      result = collectLengthTerms(op, result);
    }
  }
  return result;
}

function collectDiscretePaths(
  predicate: Predicate,
  out: Map<string, readonly string[]>,
): Map<string, readonly string[]> {
  let result = out;
  if (predicate.kind === "equals-literal") {
    return result.set(JSON.stringify(predicate.path), predicate.path);
  }
  if (predicate.kind === "not") {
    return collectDiscretePaths(predicate.operand, result);
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    for (const op of predicate.operands) {
      result = collectDiscretePaths(op, result);
    }
  }
  return result;
}

function typeAtFieldPath(
  table: TypeTable,
  root: TypeRef,
  path: readonly string[],
): TypeRef | undefined {
  let current = root;
  for (const name of path) {
    let recordRef = current;
    let seen = emptySet<TypeRef>();
    for (const _step of indices(table.size() + 1)) {
      const unfolded = table.unfoldTransparent(recordRef);
      if (seen.has(unfolded)) return undefined;
      seen = seen.add(unfolded);
      const node = table.node(unfolded);
      if (node.kind === "record") {
        recordRef = unfolded;
        break;
      }
      if (node.kind === "named" && isTypeId(node.id)) {
        if (table.isSecret(node.id)) return undefined;
        const base = table.taggedRecordOf(node.id) ??
          table.identityBaseOf(node.id);
        if (base === undefined) return undefined;
        recordRef = base;
        continue;
      }
      return undefined;
    }
    const record = table.node(recordRef);
    if (record.kind !== "record") return undefined;
    const field = record.fields.find((candidate) => candidate.name === name);
    if (field === undefined || field.optional) return undefined;
    current = field.type;
  }
  return current;
}

function collectFieldPredicates(
  table: TypeTable,
  ref: TypeRef,
  prefix: readonly string[],
  seen: ReadonlySet<TypeRef>,
  depth: number,
  out: Predicate[],
): Predicate[] {
  if (depth > MAX_FIELD_DEPTH || seen.has(ref)) return out;
  const nextSeen = setFrom([...seen, ref]);
  const unfolded = table.unfoldTransparent(ref);
  const node = table.node(unfolded);
  if (node.kind === "named" && isTypeId(node.id)) {
    const pred = table.predicateOf(node.id);
    if (pred !== undefined) {
      out[out.length] = prefix.length === 0
        ? pred
        : prefixPredicate(pred, prefix);
    }
    const base = table.taggedRecordOf(node.id) ?? table.identityBaseOf(node.id);
    if (base === undefined) return out;
    return collectFieldPredicates(
      table,
      base,
      prefix,
      nextSeen,
      depth + 1,
      out,
    );
  }
  if (node.kind === "record") {
    let result = out;
    for (const field of node.fields) {
      if (field.optional) continue;
      result = collectFieldPredicates(
        table,
        field.type,
        [...prefix, field.name],
        nextSeen,
        depth + 1,
        result,
      );
    }
    return result;
  }
  return out;
}

/**
 * True when the conjunction of a type's `where` invariant, its stacked base
 * refinements, required field refinements, and `len >= 0` facts is provably
 * unsatisfiable.
 */
export function isRefinedTypeUnsatisfiable(
  table: TypeTable,
  typeId: TypeId,
): boolean {
  const clauses = collectFieldPredicates(
    table,
    table.named(typeId),
    [],
    emptySet<TypeRef>(),
    0,
    [],
  );
  if (clauses.length === 0) return false;
  let lengths = emptyMap<string, Extract<Term, { readonly kind: "length" }>>();
  for (const clause of clauses) {
    lengths = collectLengthTerms(clause, lengths);
  }
  for (const lenTerm of lengths.values()) {
    clauses[clauses.length] = {
      kind: "difference",
      left: { kind: "zero" },
      right: lenTerm,
      maximum: "0",
    };
  }
  let discretePaths = emptyMap<string, readonly string[]>();
  for (const clause of clauses) {
    discretePaths = collectDiscretePaths(clause, discretePaths);
  }
  const rootRef = table.named(typeId);
  for (const path of discretePaths.values()) {
    const fieldType = typeAtFieldPath(table, rootRef, path);
    if (fieldType === undefined) continue;
    const domain = finiteDiscreteDomainOf(table, fieldType);
    if (domain !== undefined) {
      clauses[clauses.length] = or(
        domain.map((val) => equalsLiteral(path, val)),
      );
    }
  }
  const combined = and(clauses);
  const checked = entails(combined, constant(false), GUARD_SOLVER_LIMITS);
  return checked.ok && checked.value.status === "proved";
}

/**
 * True when the conjunction of a lifecycle state's `where` invariant, its
 * required field refinements, and `len >= 0` facts is provably unsatisfiable.
 */
export function isLifecycleStateUnsatisfiable(
  table: TypeTable,
  stateId: TypeId,
): boolean {
  return isRefinedTypeUnsatisfiable(table, stateId);
}

function witnessesPredecessor(
  table: TypeTable,
  module: string,
  ref: TypeRef,
  allowed: ReadonlySet<TypeId>,
  seen: ReadonlySet<TypeRef>,
): boolean {
  if (seen.has(ref)) return false;
  const nextSeen = setFrom([...seen, ref]);
  const unfolded = table.unfoldTransparent(ref);
  const node = table.node(unfolded);
  if (node.kind === "named" && isTypeId(node.id)) {
    if (allowed.has(node.id)) return true;
    if (
      table.isSecret(node.id) ||
      !table.ownsSealed(module, node.id) ||
      table.taggedRecordOf(node.id) !== undefined
    ) {
      return false;
    }
    const base = table.identityBaseOf(node.id);
    if (base === undefined) return false;
    return witnessesPredecessor(table, module, base, allowed, nextSeen);
  }
  if (node.kind === "union") {
    return node.members.length > 0 &&
      node.members.every((member) =>
        witnessesPredecessor(table, module, member, allowed, nextSeen)
      );
  }
  if (node.kind === "record") {
    return node.fields.some((field) =>
      !field.optional &&
      witnessesPredecessor(table, module, field.type, allowed, nextSeen)
    );
  }
  if (node.kind === "tuple") {
    return node.elements.some((element) =>
      witnessesPredecessor(table, module, element, allowed, nextSeen)
    );
  }
  return false;
}

function collectStatesInType(
  table: TypeTable,
  ref: TypeRef,
  lifecycleStates: ReadonlySet<TypeId>,
  seen: ReadonlySet<TypeRef>,
  exact: Set<TypeId>,
  inUnion: Set<TypeId>,
): { readonly exact: Set<TypeId>; readonly inUnion: Set<TypeId> } {
  if (seen.has(ref)) return { exact: exact, inUnion: inUnion };
  const nextSeen = setFrom([...seen, ref]);
  const unfolded = table.unfoldTransparent(ref);
  const node = table.node(unfolded);
  if (node.kind === "named" && isTypeId(node.id)) {
    if (lifecycleStates.has(node.id)) {
      return { exact: exact.add(node.id), inUnion: inUnion };
    }
    if (table.isSecret(node.id)) {
      return { exact: exact, inUnion: inUnion };
    }
    const base = table.taggedRecordOf(node.id) ?? table.identityBaseOf(node.id);
    if (base === undefined) return { exact: exact, inUnion: inUnion };
    return collectStatesInType(
      table,
      base,
      lifecycleStates,
      nextSeen,
      exact,
      inUnion,
    );
  }
  if (node.kind === "union") {
    let curInUnion = inUnion;
    for (const member of node.members) {
      const m = table.node(table.unfoldTransparent(member));
      if (m.kind === "named" && isTypeId(m.id) && lifecycleStates.has(m.id)) {
        curInUnion = curInUnion.add(m.id);
      }
    }
    return { exact: exact, inUnion: curInUnion };
  }
  return { exact: exact, inUnion: inUnion };
}

function formatStateList(ids: readonly TypeId[]): string {
  return ids.map((id) => `\`${shortName(id)}\``).join(" or ");
}

/**
 * Checks whether constructing `target` of `lifecycle` is authorized by the
 * lexically active locals. Returns `undefined` when valid, or an error message
 * for `lifecycle/005`.
 */
export function transitionViolationMessage(
  table: TypeTable,
  module: string,
  lifecycle: LifecycleDecl,
  target: TypeId,
  activeLocals: Iterable<TypeRef>,
): string | undefined {
  if (isInitialState(lifecycle, target)) return undefined;
  const preds = predecessorsOf(lifecycle, target);
  const allowed = setFrom<TypeId>(preds);
  const localTypes: TypeRef[] = [];
  for (const localType of activeLocals) {
    localTypes[localTypes.length] = localType;
    if (
      witnessesPredecessor(
        table,
        module,
        localType,
        allowed,
        emptySet<TypeRef>(),
      )
    ) {
      return undefined;
    }
  }
  const targetName = shortName(target);
  if (preds.length === 0) {
    return `cannot construct lifecycle state \`${targetName}\` of \`${lifecycle.name}\`: it is not an initial state and has no incoming transitions`;
  }
  const predText = formatStateList(preds);
  const allStates = setFrom<TypeId>(lifecycleStatesOf(lifecycle));
  let exact = emptySet<TypeId>();
  let inUnion = emptySet<TypeId>();
  for (const localType of localTypes) {
    const found = collectStatesInType(
      table,
      localType,
      allStates,
      emptySet<TypeRef>(),
      exact,
      inUnion,
    );
    exact = found.exact;
    inUnion = found.inUnion;
  }
  if (exact.size > 0) {
    const foundStates = [...exact].sort(compareText);
    return `illegal lifecycle transition in \`${lifecycle.name}\`: ${
      formatStateList(foundStates)
    } cannot transition to \`${targetName}\` (allowed predecessors: ${predText})`;
  }
  if (inUnion.size > 0) {
    return `cannot construct lifecycle state \`${targetName}\` of \`${lifecycle.name}\` without narrowing to a predecessor state (${predText})`;
  }
  return `cannot construct lifecycle state \`${targetName}\` of \`${lifecycle.name}\` directly; it is not an initial state and requires a predecessor state (${predText}) in scope`;
}

/**
 * Checks whether a record update `{ ...state, ... }` on a lifecycle state is
 * authorized. Allowed only when `state` is `initial` or declares `state -> state`.
 */
export function updateViolationMessage(
  lifecycle: LifecycleDecl,
  state: TypeId,
): string | undefined {
  if (isInitialState(lifecycle, state) || hasSelfTransition(lifecycle, state)) {
    return undefined;
  }
  const stateName = shortName(state);
  return `cannot update lifecycle state \`${stateName}\` of \`${lifecycle.name}\` in place without a \`${stateName} -> ${stateName}\` transition`;
}

function collectLifecycleStates(
  table: TypeTable,
  lifecycles: ReadonlyMap<TypeId, LifecycleDecl>,
  ref: TypeRef,
  seen: ReadonlySet<TypeRef>,
  out: Set<TypeId>,
): Set<TypeId> {
  if (seen.has(ref)) return out;
  const nextSeen = setFrom([...seen, ref]);
  const unfolded = table.unfoldTransparent(ref);
  const node = table.node(unfolded);
  let result = out;
  if (node.kind === "named" && isTypeId(node.id)) {
    if (lifecycles.has(node.id)) {
      result = result.add(node.id);
    }
    const base = table.taggedRecordOf(node.id) ?? table.identityBaseOf(node.id);
    if (base === undefined) return result;
    return collectLifecycleStates(
      table,
      lifecycles,
      base,
      nextSeen,
      result,
    );
  }
  if (node.kind === "record") {
    for (const field of node.fields) {
      result = collectLifecycleStates(
        table,
        lifecycles,
        field.type,
        nextSeen,
        result,
      );
    }
    return result;
  }
  if (node.kind === "array" || node.kind === "option" || node.kind === "ref") {
    return collectLifecycleStates(
      table,
      lifecycles,
      node.element,
      nextSeen,
      result,
    );
  }
  if (node.kind === "tuple") {
    for (const element of node.elements) {
      result = collectLifecycleStates(
        table,
        lifecycles,
        element,
        nextSeen,
        result,
      );
    }
    return result;
  }
  if (node.kind === "union") {
    for (const member of node.members) {
      result = collectLifecycleStates(
        table,
        lifecycles,
        member,
        nextSeen,
        result,
      );
    }
    return result;
  }
  return result;
}

/** Collects all governed lifecycle state TypeIds reachable anywhere inside `ref`. */
export function lifecycleStatesInType(
  table: TypeTable,
  lifecycles: ReadonlyMap<TypeId, LifecycleDecl>,
  ref: TypeRef,
): Set<TypeId> {
  if (lifecycles.size === 0) return emptySet<TypeId>();
  return collectLifecycleStates(
    table,
    lifecycles,
    ref,
    emptySet<TypeRef>(),
    emptySet<TypeId>(),
  );
}
