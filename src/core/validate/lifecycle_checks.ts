// Independent validation of `lifecycle` declarations and transitions.
// Shares no code with the checker, resolver, or lowering.

import type { LifecycleDecl, Type, TypeId } from "../ir.ts";
import type { Predicate, Term } from "../predicates.ts";
import {
  bigInteger,
  emptyMap,
  emptySet,
  float64Bits,
  indices,
  setFrom,
  stackValues,
} from "../runtime.ts";
import { isTrue } from "./guards.ts";
import { AREA, type ValidationPath } from "./report.ts";
import {
  fieldsOf,
  members,
  ownsSealed,
  type TypeEnv,
  unfold,
} from "./typing.ts";
import { type Ctx, flag } from "./world_table.ts";

const MAX_FIELD_DEPTH = 16;
const MAX_UNSAT_BRANCHES = 64;

function isSortedUnique(items: readonly string[]): boolean {
  let prev: string | undefined;
  for (const item of items) {
    if (prev !== undefined && prev >= item) return false;
    prev = item;
  }
  return true;
}

function lifecycleOwner(id: string): string | undefined {
  if (!id.startsWith("lifecycle:")) return undefined;
  const hash = id.indexOf("#", "lifecycle:".length);
  return hash <= "lifecycle:".length
    ? undefined
    : id.slice("lifecycle:".length, hash);
}

/** All state TypeIds mentioned in `d`. */
export function statesOfLifecycle(d: LifecycleDecl): readonly TypeId[] {
  let seen = emptySet<TypeId>();
  const out: TypeId[] = [];
  function add(id: TypeId): Set<TypeId> {
    if (!seen.has(id)) {
      seen = seen.add(id);
      out[out.length] = id;
    }
    return seen;
  }
  for (const s of d.initial) seen = add(s);
  for (const s of d.terminal) seen = add(s);
  for (const edge of d.transitions) {
    seen = add(edge.from);
    for (const target of edge.to) seen = add(target);
  }
  return out;
}

function keyOfTerm(term: Term): string {
  if (term.kind === "zero") return "0";
  if (term.kind === "input") return "input";
  if (term.kind === "field") return `f:${term.path.join(".")}`;
  return `l:${term.path.join(".")}`;
}

function prefixTerm(term: Term, prefix: readonly string[]): Term {
  if (term.kind === "zero") return term;
  if (term.kind === "input") return { kind: "field", path: prefix };
  if (term.kind === "field") {
    return { kind: "field", path: [...prefix, ...term.path] };
  }
  return { kind: "length", path: [...prefix, ...term.path], unit: term.unit };
}

function prefixPredicate(p: Predicate, prefix: readonly string[]): Predicate {
  if (p.kind === "constant") return p;
  if (p.kind === "not") {
    return { kind: "not", operand: prefixPredicate(p.operand, prefix) };
  }
  if (p.kind === "and" || p.kind === "or") {
    return {
      kind: p.kind,
      operands: p.operands.map((op) => prefixPredicate(op, prefix)),
    };
  }
  if (p.kind === "equals-literal") {
    return {
      kind: "equals-literal",
      path: [...prefix, ...p.path],
      value: p.value,
    };
  }
  if (p.kind === "real-difference") {
    return {
      kind: "real-difference",
      left: prefixTerm(p.left, prefix),
      right: prefixTerm(p.right, prefix),
      maximum: p.maximum,
      strict: p.strict,
    };
  }
  return {
    kind: "difference",
    left: prefixTerm(p.left, prefix),
    right: prefixTerm(p.right, prefix),
    maximum: p.maximum,
  };
}

function collectLengths(
  p: Predicate,
  out: Map<string, Extract<Term, { readonly kind: "length" }>>,
): Map<string, Extract<Term, { readonly kind: "length" }>> {
  let result = out;
  if (p.kind === "difference" || p.kind === "real-difference") {
    if (p.left.kind === "length") {
      result = result.set(keyOfTerm(p.left), p.left);
    }
    if (p.right.kind === "length") {
      result = result.set(keyOfTerm(p.right), p.right);
    }
    return result;
  }
  if (p.kind === "not") return collectLengths(p.operand, result);
  if (p.kind === "and" || p.kind === "or") {
    for (const op of p.operands) result = collectLengths(op, result);
  }
  return result;
}

function collectDiscretePaths(
  p: Predicate,
  out: Map<string, readonly string[]>,
): Map<string, readonly string[]> {
  let result = out;
  if (p.kind === "equals-literal") {
    return result.set(JSON.stringify(p.path), p.path);
  }
  if (p.kind === "not") return collectDiscretePaths(p.operand, result);
  if (p.kind === "and" || p.kind === "or") {
    for (const op of p.operands) result = collectDiscretePaths(op, result);
  }
  return result;
}

const FLOAT_SCALE_SHIFT = 1074n;
const FLOAT_SIGNIFICAND_IMPLICIT = 0x10000000000000n;
const FLOAT_FRACTION_MASK = 0xfffffffffffffn;

function floatToScaled(value: number): bigint {
  if (value === 0) return 0n;
  const bits = float64Bits(value);
  const sign = (bits >> 63n) !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & FLOAT_FRACTION_MASK;
  const scaled = expBits === 0
    ? frac
    : (FLOAT_SIGNIFICAND_IMPLICIT | frac) << bigInteger(expBits - 1);
  return sign ? -scaled : scaled;
}

type DiffEdge = {
  readonly left: string;
  readonly right: string;
  readonly max: bigint;
};

type RealEdge = {
  readonly left: string;
  readonly right: string;
  readonly scaled: bigint;
  readonly strict: boolean;
};

type LiteralItem = {
  readonly pathKey: string;
  readonly value: string | boolean;
  readonly negated: boolean;
};

type SignedItem = {
  readonly predicate: Predicate;
  readonly negated: boolean;
};

type BranchTask = {
  readonly pending: readonly SignedItem[];
  readonly edges: readonly DiffEdge[];
  readonly realEdges: readonly RealEdge[];
  readonly literals: readonly LiteralItem[];
};

function hasLiteralConflict(literals: readonly LiteralItem[]): boolean {
  let byPath = emptyMap<string, LiteralItem[]>();
  for (const item of literals) {
    const prev = byPath.get(item.pathKey);
    if (prev !== undefined) {
      for (const other of prev) {
        if (other.negated !== item.negated && other.value === item.value) {
          return true;
        }
        if (!other.negated && !item.negated && other.value !== item.value) {
          return true;
        }
        if (
          other.negated && item.negated &&
          typeof other.value === "boolean" && typeof item.value === "boolean" &&
          other.value !== item.value
        ) {
          return true;
        }
      }
      prev[prev.length] = item;
    } else {
      byPath = byPath.set(item.pathKey, [item]);
    }
  }
  return false;
}

function hasRealNegativeCycle(edges: readonly RealEdge[]): boolean {
  let nodes = emptySet<string>();
  for (const e of edges) {
    nodes = nodes.add(e.left).add(e.right);
  }
  let dist = emptyMap<
    string,
    { readonly scaled: bigint; readonly strict: number }
  >();
  const zero = { scaled: 0n, strict: 0 };
  for (const n of nodes) dist = dist.set(n, zero);
  const count = nodes.size;
  for (const step of indices(count)) {
    let changed = false;
    for (const e of edges) {
      const fromDist = dist.get(e.right) ?? zero;
      const toDist = dist.get(e.left) ?? zero;
      const candScaled = fromDist.scaled + e.scaled;
      const candStrict = fromDist.strict + (e.strict ? 1 : 0);
      const smaller = candScaled < toDist.scaled ||
        (candScaled === toDist.scaled && candStrict > toDist.strict);
      if (smaller) {
        if (step === count - 1) return true;
        dist = dist.set(e.left, { scaled: candScaled, strict: candStrict });
        changed = true;
      }
    }
    if (!changed) return false;
  }
  return false;
}

function hasNegativeCycle(edges: readonly DiffEdge[]): boolean {
  let nodes = emptySet<string>();
  for (const e of edges) {
    nodes = nodes.add(e.left).add(e.right);
  }
  let dist = emptyMap<string, bigint>();
  for (const n of nodes) dist = dist.set(n, 0n);
  const count = nodes.size;
  for (const step of indices(count)) {
    let changed = false;
    for (const e of edges) {
      const fromDist = dist.get(e.right) ?? 0n;
      const toDist = dist.get(e.left) ?? 0n;
      const candidate = fromDist + e.max;
      if (candidate < toDist) {
        if (step === count - 1) return true;
        dist = dist.set(e.left, candidate);
        changed = true;
      }
    }
    if (!changed) return false;
  }
  return false;
}

function conjunctionUnsat(clauses: readonly Predicate[]): boolean {
  const stack: BranchTask[] = [{
    pending: clauses.map((p) => ({ predicate: p, negated: false })),
    edges: [],
    realEdges: [],
    literals: [],
  }];
  let explored = 0;
  for (const task of stackValues(stack)) {
    explored = explored + 1;
    if (explored > MAX_UNSAT_BRANCHES * 16) return false;
    const item = task.pending[0];
    if (item === undefined) {
      const closed = hasLiteralConflict(task.literals) ||
        hasNegativeCycle(task.edges) ||
        (task.realEdges.length > task.edges.length &&
          hasRealNegativeCycle(task.realEdges));
      if (!closed) return false;
      continue;
    }
    const rest = task.pending.slice(1);
    const p = item.predicate;
    const neg = item.negated;
    if (p.kind === "constant") {
      if (p.value !== neg) {
        stack[stack.length] = {
          pending: rest,
          edges: task.edges,
          realEdges: task.realEdges,
          literals: task.literals,
        };
      }
      continue;
    }
    if (p.kind === "not") {
      stack[stack.length] = {
        pending: [{ predicate: p.operand, negated: !neg }, ...rest],
        edges: task.edges,
        realEdges: task.realEdges,
        literals: task.literals,
      };
      continue;
    }
    if ((p.kind === "and" && !neg) || (p.kind === "or" && neg)) {
      const extra = p.operands.map((op) => ({ predicate: op, negated: neg }));
      stack[stack.length] = {
        pending: [...extra, ...rest],
        edges: task.edges,
        realEdges: task.realEdges,
        literals: task.literals,
      };
      continue;
    }
    if ((p.kind === "or" && !neg) || (p.kind === "and" && neg)) {
      if (stack.length + p.operands.length > MAX_UNSAT_BRANCHES) return false;
      for (const op of p.operands) {
        stack[stack.length] = {
          pending: [{ predicate: op, negated: neg }, ...rest],
          edges: task.edges,
          realEdges: task.realEdges,
          literals: task.literals,
        };
      }
      continue;
    }
    if (p.kind === "equals-literal") {
      const lit: LiteralItem = {
        pathKey: JSON.stringify(p.path),
        value: p.value,
        negated: neg,
      };
      stack[stack.length] = {
        pending: rest,
        edges: task.edges,
        realEdges: task.realEdges,
        literals: [...task.literals, lit],
      };
      continue;
    }
    if (p.kind === "real-difference") {
      const scaled = floatToScaled(Number(p.maximum));
      const realEdge: RealEdge = neg
        ? {
          left: keyOfTerm(p.right),
          right: keyOfTerm(p.left),
          scaled: -scaled,
          strict: !p.strict,
        }
        : {
          left: keyOfTerm(p.left),
          right: keyOfTerm(p.right),
          scaled: scaled,
          strict: p.strict,
        };
      stack[stack.length] = {
        pending: rest,
        edges: task.edges,
        realEdges: [...task.realEdges, realEdge],
        literals: task.literals,
      };
      continue;
    }
    if (p.kind !== "difference") continue;
    const max = bigInteger(p.maximum);
    const edge: DiffEdge = neg
      ? { left: keyOfTerm(p.right), right: keyOfTerm(p.left), max: -max - 1n }
      : { left: keyOfTerm(p.left), right: keyOfTerm(p.right), max: max };
    const lifted: RealEdge = {
      left: edge.left,
      right: edge.right,
      scaled: edge.max << FLOAT_SCALE_SHIFT,
      strict: false,
    };
    stack[stack.length] = {
      pending: rest,
      edges: [...task.edges, edge],
      realEdges: [...task.realEdges, lifted],
      literals: task.literals,
    };
  }
  return true;
}

function typeAtStatePath(
  env: TypeEnv,
  root: Type,
  path: readonly string[],
): Type | undefined {
  let current = root;
  for (const name of path) {
    let record: Type = current;
    let seen = emptySet<string>();
    for (const _step of indices(MAX_FIELD_DEPTH)) {
      if (record.kind === "record") break;
      if (record.kind === "named") {
        if (seen.has(record.id) || env.secret.has(record.id)) return undefined;
        seen = seen.add(record.id);
        const base = env.taggedRecords.get(record.id) ??
          env.aliases.get(record.id);
        if (base === undefined) return undefined;
        record = base;
        continue;
      }
      return undefined;
    }
    const fields = fieldsOf(env, record);
    if (fields === undefined) return undefined;
    const field = fields.find((f) => f.name === name);
    if (field === undefined || field.optional) return undefined;
    current = field.type;
  }
  return current;
}

function finiteDiscreteValues(
  env: TypeEnv,
  type: Type,
): readonly (string | boolean)[] | undefined {
  const list = members(env, type);
  if (list.length === 0) return undefined;
  let strings = emptySet<string>();
  let booleans = emptySet<boolean>();
  for (const member of list) {
    const node = unfold(env, member);
    if (node.kind === "literal" && typeof node.value === "string") {
      strings = strings.add(node.value);
    } else if (node.kind === "literal" && typeof node.value === "boolean") {
      booleans = booleans.add(node.value);
    } else if (node.kind === "primitive" && node.name === "boolean") {
      booleans = booleans.add(false).add(true);
    } else {
      return undefined;
    }
  }
  if (strings.size > 0 && booleans.size > 0) return undefined;
  if (strings.size > 0) {
    return strings.size <= 16 ? [...strings].sort() : undefined;
  }
  if (booleans.size === 0) return undefined;
  const out: boolean[] = [];
  if (booleans.has(false)) out[out.length] = false;
  if (booleans.has(true)) out[out.length] = true;
  return out;
}

function collectStateClauses(
  env: TypeEnv,
  type: Type,
  prefix: readonly string[],
  seen: ReadonlySet<string>,
  depth: number,
  out: Predicate[],
): Predicate[] {
  if (depth > MAX_FIELD_DEPTH) return out;
  if (type.kind === "named") {
    if (seen.has(type.id)) return out;
    const nextSeen = setFrom([...seen, type.id]);
    const pred = env.predicates?.get(type.id);
    if (pred !== undefined) {
      out[out.length] = prefix.length === 0
        ? pred
        : prefixPredicate(pred, prefix);
    }
    const base = env.taggedRecords.get(type.id) ?? env.aliases.get(type.id);
    if (base === undefined) return out;
    return collectStateClauses(env, base, prefix, nextSeen, depth + 1, out);
  }
  if (type.kind === "record") {
    let result = out;
    for (const field of type.fields) {
      if (field.optional) continue;
      result = collectStateClauses(
        env,
        field.type,
        [...prefix, field.name],
        seen,
        depth + 1,
        result,
      );
    }
    return result;
  }
  return out;
}

function stateUnsatisfiable(env: TypeEnv, stateId: TypeId): boolean {
  const clauses = collectStateClauses(
    env,
    { kind: "named", id: stateId },
    [],
    emptySet<string>(),
    0,
    [],
  );
  if (clauses.length === 0) return false;
  let lengths = emptyMap<string, Extract<Term, { readonly kind: "length" }>>();
  for (const clause of clauses) lengths = collectLengths(clause, lengths);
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
  const root: Type = { kind: "named", id: stateId };
  for (const path of discretePaths.values()) {
    const fieldType = typeAtStatePath(env, root, path);
    if (fieldType === undefined) continue;
    const domain = finiteDiscreteValues(env, fieldType);
    if (domain !== undefined) {
      clauses[clauses.length] = {
        kind: "or",
        operands: domain.map((val) => ({
          kind: "equals-literal",
          path: path,
          value: val,
        })),
      };
    }
  }
  return conjunctionUnsat(clauses);
}

/** True when a refined type's own predicate, stacked bases, required field predicates, and `len >= 0` facts are unsatisfiable. */
export function isRefinedTypeUnsatisfiable(
  env: TypeEnv,
  typeId: TypeId,
): boolean {
  return stateUnsatisfiable(env, typeId);
}

/** Validates one `LifecycleDecl` header, graph theorems, and guard satisfiability. */
export function checkLifecycleDecl(
  ctx: Ctx,
  d: LifecycleDecl,
  path: ValidationPath,
  seenStates: Set<string>,
): { readonly ctx: Ctx; readonly seenStates: Set<string> } {
  let current = ctx;
  let owned = seenStates;
  const owner = lifecycleOwner(d.id);
  const allStates = statesOfLifecycle(d);

  if (d.initial.length === 0) {
    current = flag(
      current,
      AREA.types,
      `${path}.initial`,
      "a lifecycle must declare at least one initial state",
      d.span,
    );
  }

  const orderedTransitions = isSortedUnique(d.transitions.map((e) => e.from)) &&
    d.transitions.every((e) => e.to.length > 0 && isSortedUnique(e.to));
  if (
    !isSortedUnique(d.initial) || !isSortedUnique(d.terminal) ||
    !orderedTransitions
  ) {
    current = flag(
      current,
      AREA.types,
      path,
      "lifecycle initial, terminal, and transition lists must be sorted and unique",
      d.span,
    );
  }

  for (const state of allStates) {
    const decl = current.world.types.get(state);
    const isLocalTagged = decl !== undefined &&
      decl.definition.kind === "nominal" &&
      isTrue(decl.definition.tagged) &&
      owner !== undefined &&
      state.startsWith(`type:${owner}#`);
    if (!isLocalTagged) {
      current = flag(
        current,
        AREA.types,
        path,
        `lifecycle state ${state} must be a local tagged type of ${
          owner ?? d.id
        }`,
        d.span,
      );
    }
    if (owned.has(state)) {
      current = flag(
        current,
        AREA.types,
        path,
        `lifecycle state ${state} already belongs to another lifecycle`,
        d.span,
      );
    }
    owned = owned.add(state);
  }

  const terminals = setFrom<string>(d.terminal);
  for (const edge of d.transitions) {
    if (terminals.has(edge.from)) {
      current = flag(
        current,
        AREA.types,
        path,
        `terminal lifecycle state ${edge.from} cannot have outgoing transitions`,
        d.span,
      );
    }
  }

  // Reachability from initial states.
  if (d.initial.length > 0) {
    let outgoing = emptyMap<string, readonly string[]>();
    for (const edge of d.transitions) {
      outgoing = outgoing.set(edge.from, edge.to);
    }
    let visited = setFrom<string>(d.initial);
    const stack: string[] = [...d.initial];
    for (const node of stackValues(stack)) {
      const nexts = outgoing.get(node);
      if (nexts === undefined) continue;
      for (const next of nexts) {
        if (!visited.has(next)) {
          visited = visited.add(next);
          stack[stack.length] = next;
        }
      }
    }
    for (const state of allStates) {
      if (!visited.has(state)) {
        current = flag(
          current,
          AREA.types,
          path,
          `lifecycle state ${state} is unreachable from initial states`,
          d.span,
        );
      }
    }
  }

  // Liveness: path to terminal (or at least one outgoing edge if no terminals).
  if (d.terminal.length === 0) {
    const hasOut = setFrom<string>(
      d.transitions.filter((e) => e.to.length > 0).map((e) => e.from),
    );
    for (const state of allStates) {
      if (!hasOut.has(state)) {
        current = flag(
          current,
          AREA.types,
          path,
          `lifecycle state ${state} has no outgoing transitions and is not terminal`,
          d.span,
        );
      }
    }
  } else {
    let reverse = emptyMap<string, string[]>();
    for (const edge of d.transitions) {
      for (const target of edge.to) {
        const list = reverse.get(target) ?? [];
        list[list.length] = edge.from;
        reverse = reverse.set(target, list);
      }
    }
    let live = setFrom<string>(d.terminal);
    const stack: string[] = [...d.terminal];
    for (const node of stackValues(stack)) {
      const preds = reverse.get(node);
      if (preds === undefined) continue;
      for (const pred of preds) {
        if (!live.has(pred)) {
          live = live.add(pred);
          stack[stack.length] = pred;
        }
      }
    }
    for (const state of allStates) {
      if (!live.has(state)) {
        current = flag(
          current,
          AREA.types,
          path,
          `non-terminal lifecycle state ${state} cannot reach any terminal state`,
          d.span,
        );
      }
    }
  }

  // Guard satisfiability.
  for (const state of allStates) {
    if (stateUnsatisfiable(current.world.env, state)) {
      current = flag(
        current,
        AREA.types,
        path,
        `lifecycle state ${state} has an unsatisfiable invariant`,
        d.span,
      );
    }
  }

  return { ctx: current, seenStates: owned };
}

function witnessesState(
  env: TypeEnv,
  type: Type,
  allowed: ReadonlySet<string>,
  seen: ReadonlySet<string>,
): boolean {
  if (type.kind === "named") {
    if (allowed.has(type.id)) return true;
    if (seen.has(type.id)) return false;
    const isTransparent = env.aliases.has(type.id) &&
      !env.identities.has(type.id);
    if (
      !isTransparent &&
      (env.secret.has(type.id) ||
        !ownsSealed(env, type.id) ||
        env.taggedRecords.has(type.id))
    ) {
      return false;
    }
    const base = env.aliases.get(type.id);
    if (base === undefined) return false;
    return witnessesState(env, base, allowed, setFrom([...seen, type.id]));
  }
  if (type.kind === "union") {
    return type.members.length > 0 &&
      type.members.every((m) => witnessesState(env, m, allowed, seen));
  }
  if (type.kind === "record") {
    return type.fields.some((f) =>
      !f.optional && witnessesState(env, f.type, allowed, seen)
    );
  }
  if (type.kind === "tuple") {
    return type.elements.some((el) => witnessesState(env, el, allowed, seen));
  }
  return false;
}

/** True when constructing `target` of `lc` is authorized by `activeLocals`. */
export function hasLifecycleWitness(
  env: TypeEnv,
  lc: LifecycleDecl,
  target: string,
  activeLocals: Iterable<Type>,
): boolean {
  if (lc.initial.some((s) => s === target)) return true;
  let allowed = emptySet<string>();
  for (const edge of lc.transitions) {
    if (edge.to.some((s) => s === target)) allowed = allowed.add(edge.from);
  }
  if (allowed.size === 0) return false;
  for (const local of activeLocals) {
    if (witnessesState(env, local, allowed, emptySet<string>())) return true;
  }
  return false;
}

/** True when updating `state` in place is authorized (initial or self-transition). */
export function allowsLifecycleUpdate(
  lc: LifecycleDecl,
  state: string,
): boolean {
  if (lc.initial.some((s) => s === state)) return true;
  return lc.transitions.some((e) =>
    e.from === state && e.to.some((t) => t === state)
  );
}

function collectGovernedStates(
  env: TypeEnv,
  byState: ReadonlyMap<string, LifecycleDecl>,
  type: Type,
  seen: ReadonlySet<string>,
  out: Set<string>,
): Set<string> {
  let result = out;
  if (type.kind === "named") {
    if (byState.has(type.id)) {
      result = result.add(type.id);
    }
    if (seen.has(type.id)) return result;
    const base = env.taggedRecords.get(type.id) ?? env.aliases.get(type.id);
    if (base === undefined) return result;
    return collectGovernedStates(
      env,
      byState,
      base,
      setFrom([...seen, type.id]),
      result,
    );
  }
  if (type.kind === "record") {
    for (const f of type.fields) {
      result = collectGovernedStates(env, byState, f.type, seen, result);
    }
    return result;
  }
  if (
    type.kind === "array" || type.kind === "option" ||
    type.kind === "ref"
  ) {
    return collectGovernedStates(env, byState, type.element, seen, result);
  }
  if (type.kind === "tuple") {
    for (const el of type.elements) {
      result = collectGovernedStates(env, byState, el, seen, result);
    }
    return result;
  }
  if (type.kind === "union") {
    for (const m of type.members) {
      result = collectGovernedStates(env, byState, m, seen, result);
    }
    return result;
  }
  return result;
}

/** Collects all governed lifecycle state ids reachable anywhere inside `type`. */
export function governedLifecycleStatesIn(
  env: TypeEnv,
  byState: ReadonlyMap<string, LifecycleDecl>,
  type: Type,
): Set<string> {
  if (byState.size === 0) return emptySet<string>();
  return collectGovernedStates(
    env,
    byState,
    type,
    emptySet<string>(),
    emptySet<string>(),
  );
}
