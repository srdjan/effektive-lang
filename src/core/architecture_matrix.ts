// Axiomatic Design matrix analysis over checked project contracts.
// Computes Functional Requirement (FR) x Design Parameter (DP) coupling across
// exported functions using solved execution modes, required capabilities, and
// service-method replayability (`readonly` / `idempotent` / write / `Scope`).

import type { CheckedProject } from "./check_project.ts";
import { SCOPE_NAME, serviceOfCapability, shortName } from "./ids.ts";
import {
  type CapabilityId,
  type ErrorId,
  type Execution,
  type Replayability,
  SCOPE_CAPABILITY,
  type ValueId,
} from "./ir.ts";
import type { Target } from "./resolve.ts";
import { emptyMap, emptySet, indices, setFrom } from "./runtime.ts";
import { type NodeId, type SyntaxTree, walk } from "./syntax.ts";
import { compareText } from "./util.ts";

export type CapabilityAccess = "R" | "I" | "W" | "S" | "C" | "N" | "D";

/** True when the access can change shared state: write or idempotent mutation. */
function isMutating(access: CapabilityAccess): boolean {
  return access === "W" || access === "I";
}

export type MatrixRow = {
  readonly module: string;
  readonly name: string;
  readonly execution: Execution;
  readonly failures: readonly ErrorId[];
  readonly deps: ReadonlyMap<string, CapabilityAccess>;
};

export type CoupledPair = {
  readonly left: string;
  readonly right: string;
  readonly shared: readonly string[];
};

export type MatrixClassification = "uncoupled" | "decoupled" | "coupled";

export type ArchitectureMatrix = {
  readonly classification: MatrixClassification;
  readonly columns: readonly string[];
  readonly rows: readonly MatrixRow[];
  readonly coupled: readonly CoupledPair[];
};

function accessSeverity(access: CapabilityAccess): number {
  if (access === "W") return 2;
  if (access === "I") return 1;
  return 0;
}

function mergeAccess(
  current: CapabilityAccess | undefined,
  next: CapabilityAccess,
): CapabilityAccess {
  if (current === undefined) return next;
  return accessSeverity(next) > accessSeverity(current) ? next : current;
}

function accessOfReplayability(
  replayability: Replayability | undefined,
): CapabilityAccess {
  if (replayability === "readonly") return "R";
  if (replayability === "idempotent") return "I";
  return "W";
}

function serviceLabel(serviceId: string): string {
  return serviceId.startsWith("service:")
    ? serviceId.slice("service:".length)
    : serviceId;
}

function columnLabel(capability: CapabilityId): string {
  if (capability === SCOPE_CAPABILITY) return SCOPE_NAME;
  const serviceId = serviceOfCapability(capability);
  return serviceId === undefined
    ? shortName(capability)
    : serviceLabel(serviceId);
}

function rowLabel(row: Pick<MatrixRow, "module" | "name">): string {
  return `${row.module}#${row.name}`;
}

function isStrictAccessSubset(
  sub: ReadonlyMap<string, CapabilityAccess>,
  sup: ReadonlyMap<string, CapabilityAccess>,
): boolean {
  let strictlyWeaker = sub.size < sup.size;
  for (const [key, subAccess] of sub) {
    const supAccess = sup.get(key);
    if (supAccess === undefined) return false;
    const subSev = accessSeverity(subAccess);
    const supSev = accessSeverity(supAccess);
    if (subSev > supSev) return false;
    if (subSev < supSev) strictlyWeaker = true;
  }
  return strictlyWeaker;
}

function collectValueCalls(
  tree: SyntaxTree,
  targets: ReadonlyMap<NodeId, Target>,
  root: NodeId | undefined,
): ReadonlySet<ValueId> {
  let calls = emptySet<ValueId>();
  if (root === undefined) return calls;
  const _walked = walk(tree, root, (node) => {
    const target = targets.get(node);
    if (target?.kind === "value") {
      calls = calls.add(target.id);
    }
    return undefined;
  });
  return calls;
}

function transitiveCalls(
  directCalls: ReadonlyMap<ValueId, ReadonlySet<ValueId>>,
  start: ValueId,
): ReadonlySet<ValueId> {
  const initial = directCalls.get(start);
  if (initial === undefined || initial.size === 0) return emptySet<ValueId>();
  let visited = setFrom(initial);
  const stack: ValueId[] = [...initial];
  for (const _step of indices(directCalls.size + initial.size + 1)) {
    const next = stack.pop();
    if (next === undefined) break;
    const children = directCalls.get(next);
    if (children !== undefined) {
      for (const child of children) {
        if (!visited.has(child)) {
          visited = visited.add(child);
          stack[stack.length] = child;
        }
      }
    }
  }
  return visited;
}

/**
 * Computes and classifies the Axiomatic Design FR x DP matrix of `checked`.
 * Each exported function in `.eff` modules becomes one FR row, ordered for
 * triangular readability; required services and `Scope` form the DP columns.
 */
export function analyzeArchitectureMatrix(
  checked: CheckedProject,
): ArchitectureMatrix {
  let replayability = emptyMap<CapabilityId, Replayability | undefined>();
  let directCalls = emptyMap<ValueId, ReadonlySet<ValueId>>();
  for (const mod of checked.modules.values()) {
    for (const service of mod.declarations.services) {
      for (const method of service.methods) {
        replayability = replayability.set(method.id, method.replayability);
      }
    }
    const resolution = checked.analysis?.resolutions.get(mod.module);
    if (resolution !== undefined) {
      for (const [fnId, fnBody] of mod.functions) {
        directCalls = directCalls.set(
          fnId,
          collectValueCalls(mod.tree, resolution.targets, fnBody.bodyNode),
        );
      }
      for (const [constId, constBody] of mod.constants) {
        directCalls = directCalls.set(
          constId,
          collectValueCalls(mod.tree, resolution.targets, constBody.initNode),
        );
      }
    }
  }

  const rawRows: (MatrixRow & { readonly id: ValueId })[] = [];
  for (const mod of checked.modules.values()) {
    for (const entry of mod.declarations.values.values()) {
      if (entry.kind !== "function" || !entry.exported) continue;
      const solved = mod.solved.get(entry.id);
      const execution: Execution = solved?.mode ?? "pure";
      const failures = solved?.failures ?? [];
      const requirements = solved?.requirements ?? [];
      let deps = emptyMap<string, CapabilityAccess>();
      for (const capability of requirements) {
        const col = columnLabel(capability);
        const access: CapabilityAccess = capability === SCOPE_CAPABILITY
          ? "S"
          : accessOfReplayability(replayability.get(capability));
        deps = deps.set(col, mergeAccess(deps.get(col), access));
      }
      const ambient = mod.ambient.get(entry.id);
      if (ambient !== undefined && ambient.clock.length > 0) {
        deps = deps.set("Clock", "C");
      }
      if (ambient !== undefined && ambient.random.length > 0) {
        deps = deps.set("Random", "N");
      }
      if (ambient !== undefined && ambient.declassify.length > 0) {
        deps = deps.set("Declassify", "D");
      }
      rawRows[rawRows.length] = {
        id: entry.id,
        module: mod.module,
        name: entry.name,
        execution: execution,
        failures: failures,
        deps: deps,
      };
    }
  }

  const rowsWithId = [...rawRows].sort((a, b) =>
    (a.deps.size - b.deps.size) || compareText(rowLabel(a), rowLabel(b))
  );
  const rows: MatrixRow[] = rowsWithId.map((row) => ({
    module: row.module,
    name: row.name,
    execution: row.execution,
    failures: row.failures,
    deps: row.deps,
  }));
  let callsById = emptyMap<ValueId, ReadonlySet<ValueId>>();
  for (const row of rowsWithId) {
    callsById = callsById.set(row.id, transitiveCalls(directCalls, row.id));
  }

  const columns: string[] = [];
  let seenColumns = emptySet<string>();
  for (const row of rows) {
    const newCols = [...row.deps.keys()].filter((col) => !seenColumns.has(col))
      .sort(compareText);
    for (const col of newCols) {
      seenColumns = seenColumns.add(col);
      columns[columns.length] = col;
    }
  }

  const coupled: CoupledPair[] = [];
  for (const i of rowsWithId.keys()) {
    const a = rowsWithId[i];
    for (const j of rowsWithId.keys()) {
      if (j <= i) continue;
      const b = rowsWithId[j];
      const delegates = Boolean(
        callsById.get(a.id)?.has(b.id) || callsById.get(b.id)?.has(a.id),
      );
      if (delegates) continue;
      const sharedMutable: string[] = [];
      for (const col of a.deps.keys()) {
        const accA = a.deps.get(col);
        const accB = b.deps.get(col);
        if (accA === undefined || accB === undefined) continue;
        if (!isMutating(accA) && !isMutating(accB)) continue;
        sharedMutable[sharedMutable.length] = col;
      }
      if (
        sharedMutable.length > 0 &&
        !isStrictAccessSubset(a.deps, b.deps) &&
        !isStrictAccessSubset(b.deps, a.deps)
      ) {
        const sortedShared = [...setFrom(sharedMutable)].sort(compareText);
        coupled[coupled.length] = {
          left: rowLabel(a),
          right: rowLabel(b),
          shared: sortedShared,
        };
      }
    }
  }

  let hasSharedMutable = false;
  for (const col of columns) {
    let totalCount = 0;
    let nonReadonlyCount = 0;
    for (const row of rows) {
      const access = row.deps.get(col);
      if (access === undefined) continue;
      totalCount = totalCount + 1;
      if (isMutating(access)) {
        nonReadonlyCount = nonReadonlyCount + 1;
      }
    }
    if (totalCount > 1 && nonReadonlyCount > 0) {
      hasSharedMutable = true;
      break;
    }
  }

  let classification: MatrixClassification = "uncoupled";
  if (coupled.length > 0) classification = "coupled";
  else if (hasSharedMutable) classification = "decoupled";

  return {
    classification: classification,
    columns: columns,
    rows: rows,
    coupled: coupled,
  };
}

function padRight(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - text.length));
}

function joinColumns(
  cells: readonly string[],
  widths: readonly number[],
): string {
  return cells.map((cell, i) =>
    i === cells.length - 1 ? cell : padRight(cell, widths[i])
  ).join("  ");
}

/** Formats an `ArchitectureMatrix` as a plain, deterministic ASCII table. */
export function formatArchitectureMatrix(matrix: ArchitectureMatrix): string {
  const lines: string[] = [
    `Axiomatic Design Matrix (${matrix.classification}): ${matrix.rows.length} export${
      matrix.rows.length === 1 ? "" : "s"
    }, ${matrix.columns.length} dependenc${
      matrix.columns.length === 1 ? "y" : "ies"
    }`,
  ];
  if (matrix.rows.length > 0) {
    const headers = ["FR", "Mode", ...matrix.columns];
    const tableRows = matrix.rows.map((row) => [
      rowLabel(row),
      row.execution,
      ...matrix.columns.map((col) => row.deps.get(col) ?? "."),
    ]);
    const widths = headers.map((header, colIndex) => {
      let width = header.length;
      for (const cells of tableRows) {
        const cellLength = cells[colIndex]?.length ?? 0;
        if (cellLength > width) width = cellLength;
      }
      return width;
    });
    lines[lines.length] = joinColumns(headers, widths);
    for (const row of tableRows) {
      lines[lines.length] = joinColumns(row, widths);
    }
  }
  lines[lines.length] =
    "legend: R=readonly  I=idempotent  W=write  S=Scope  C=Clock  N=Random  D=Declassify  .=none";
  if (matrix.coupled.length > 0) {
    lines[lines.length] = "coupled pairs:";
    for (const pair of matrix.coupled) {
      lines[lines.length] = `  ${pair.left} <-> ${pair.right} on ${
        pair.shared.join(", ")
      }`;
    }
  }
  return `${lines.join("\n")}\n`;
}
