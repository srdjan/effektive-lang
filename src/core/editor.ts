// The editor queries over a revision (LSP plan, sections 5.6 and 5.7): hover
// text, definition, and document symbols. Each function does no I/O. It reads the
// checked modules, the resolution tables, and the lazy IR of a `Revision`, which
// computes and counts the IR on first use, and it
// returns core data, not LSP types. `path` is the root-relative path that spans
// use as their `source`.

import type { CheckedModule, FunctionBody } from "./check_project.ts";
import type { Revision } from "./db.ts";
import {
  moduleOfId,
  SCOPE_NAME,
  serviceOfCapability,
  shortName,
} from "./ids.ts";
import { SCOPE_CAPABILITY } from "./ir.ts";
import type { DeclEntry, FileIndex } from "./declaration_index.ts";
import {
  bodyTablesOf,
  declarationOf,
  type SymbolOccurrence,
} from "./editor_index.ts";
import { parseFileFresh } from "./project.ts";
import type { Span } from "./source.ts";
import {
  kindOf,
  type NodeId,
  nodeSpan,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import { effectText, showType } from "./type_show.ts";

type Range = {
  readonly start: number;
  readonly end: number;
};

export type EditorPath = string;
export type EditorOffset = number;
export type EditorText = string;

/**
 * The position rule of hover and definition. The first pass accepts a range with
 * `start <= offset < end`. The second pass accepts a range that ends at the
 * offset, which is a cursor just after a name.
 */
function covers(range: Range, offset: number, afterEnd: boolean): boolean {
  return afterEnd
    ? range.start < range.end && range.end === offset
    : range.start <= offset && offset < range.end;
}

const PASSES: readonly boolean[] = [false, true];

type SourceHover = {
  readonly span: Span;
  readonly contract: string;
  /** Only on a module-level function or constant name. */
  readonly declaration: string | undefined;
};

export function cleanErrors(text: EditorText): EditorText {
  return text.replaceAll("<error>", "unknown (error)");
}

function functionContract(
  revision: Revision,
  fn: FunctionBody,
): string {
  const table = revision.types;
  const signature = fn.signature;
  const parameters = signature.parameters.map((p) =>
    `${p.name}: ${showType(table, p.type.ref)}`
  ).join(", ");
  const arrow = fn.mode === "pure" ? "=>" : "~>";
  return cleanErrors(
    `${signature.name}(${parameters}) ${arrow} ${showType(table, fn.result)}${
      effectText(fn.failures, fn.requirements)
    }`,
  );
}

/**
 * The candidate whose node covers the offset with the least width. Equal widths
 * go to the node with the lower id. The first of two equal nodes wins.
 */
function innermostNode<T>(
  tree: SyntaxTree,
  candidates: Iterable<T>,
  nodeOf: (candidate: T) => NodeId,
  offset: number,
  afterEnd: boolean,
): T | undefined {
  let best: T | undefined;
  let bestNode = 0;
  let bestWidth = 0;
  for (const candidate of candidates) {
    const node = nodeOf(candidate);
    const range = { start: tree.starts[node], end: tree.ends[node] };
    if (!covers(range, offset, afterEnd)) continue;
    const width = range.end - range.start;
    if (
      best === undefined || width < bestWidth ||
      (width === bestWidth && node < bestNode)
    ) {
      best = candidate;
      bestNode = node;
      bestWidth = width;
    }
  }
  return best;
}

function methodHover(
  revision: Revision,
  module: CheckedModule,
  occurrence: SymbolOccurrence,
): SourceHover | undefined {
  if (occurrence.target.kind !== "cap") return undefined;
  const capabilityId = occurrence.target.id;
  if (capabilityId === SCOPE_CAPABILITY) {
    return {
      span: occurrence.span,
      contract: SCOPE_NAME,
      declaration: undefined,
    };
  }
  const serviceId = serviceOfCapability(capabilityId);
  if (serviceId === undefined) return undefined;
  const service = module.declarations.env.services.get(serviceId);
  const method = service?.methods.find((candidate) =>
    candidate.id === capabilityId
  );
  if (method === undefined) return undefined;
  const owner = moduleOfId(serviceId);
  const ownerModule = owner === undefined
    ? undefined
    : revision.checkedModule(owner);
  const methodRef = module.declarations.methodTypes.get(capabilityId) ??
    ownerModule?.declarations.methodTypes.get(capabilityId);
  if (methodRef === undefined) return undefined;
  const prefix = method.replayability === undefined
    ? ""
    : `${method.replayability} `;
  return {
    span: occurrence.span,
    contract: cleanErrors(
      `${prefix}${shortName(method.id)}: ${
        showType(revision.types, methodRef)
      }`,
    ),
    declaration: undefined,
  };
}

function hoverPass(
  revision: Revision,
  module: CheckedModule,
  offset: number,
  afterEnd: boolean,
): SourceHover | undefined {
  const table = revision.types;
  for (const fn of module.functions.values()) {
    const span = fn.signature.nameSpan;
    if (!covers(span, offset, afterEnd)) continue;
    return {
      span: span,
      contract: functionContract(revision, fn),
      declaration: fn.signature.id,
    };
  }
  for (const constant of module.constants.values()) {
    const span = constant.signature.nameSpan;
    if (!covers(span, offset, afterEnd)) continue;
    return {
      span: span,
      contract: cleanErrors(
        `${constant.signature.name}: ${showType(table, constant.type)}`,
      ),
      declaration: constant.signature.id,
    };
  }
  const occurrences = revision.symbolIndex().byPath.get(module.path) ?? [];
  for (const occurrence of occurrences) {
    if (
      occurrence.target.kind !== "service" ||
      !covers(occurrence.span, offset, afterEnd)
    ) continue;
    const name = revision.declEntry(occurrence.target.id)?.name ??
      shortName(occurrence.target.id);
    return {
      span: occurrence.span,
      contract: `service ${name}`,
      declaration: undefined,
    };
  }
  for (const occurrence of occurrences) {
    if (
      occurrence.target.kind !== "lifecycle" ||
      !covers(occurrence.span, offset, afterEnd)
    ) continue;
    const targetId = occurrence.target.id;
    const lc = module.declarations.lifecycles.find((d) => d.id === targetId);
    const name = revision.declEntry(targetId)?.name ??
      shortName(targetId);
    const parts: string[] = [];
    if (lc !== undefined && lc.initial.length > 0) {
      parts[parts.length] = `initial ${lc.initial.map(shortName).join(", ")}`;
    }
    if (lc !== undefined && lc.terminal.length > 0) {
      parts[parts.length] = `terminal ${lc.terminal.map(shortName).join(", ")}`;
    }
    const detail = parts.length > 0 ? ` (${parts.join("; ")})` : "";
    return {
      span: occurrence.span,
      contract: `lifecycle ${name}${detail}`,
      declaration: undefined,
    };
  }
  for (const occurrence of occurrences) {
    if (
      occurrence.target.kind !== "cap" ||
      !covers(occurrence.span, offset, afterEnd)
    ) continue;
    const hover = methodHover(revision, module, occurrence);
    if (hover !== undefined) return hover;
  }
  for (const occurrence of occurrences) {
    if (
      occurrence.target.kind !== "type" ||
      !covers(occurrence.span, offset, afterEnd)
    ) continue;
    const isSealed = table.isSealed(occurrence.target.id);
    const isSecret = table.isSecret(occurrence.target.id);
    if (!isSealed && !isSecret) continue;
    let prefix = "sealed type";
    if (isSealed && isSecret) prefix = "sealed secret type";
    else if (isSecret) prefix = "secret type";
    return {
      span: occurrence.span,
      contract: `${prefix} ${shortName(occurrence.target.id)}`,
      declaration: undefined,
    };
  }
  const found = innermostNode(
    module.tree,
    bodyTablesOf(module).flatMap((table) =>
      [...table.info].map((entry) => ({
        node: entry[0],
        info: entry[1],
      }))
    ),
    (candidate) => candidate.node,
    offset,
    afterEnd,
  );
  if (found === undefined) return undefined;
  const node = found.node;
  const kind = kindOf(module.tree, node);
  if (kind === SyntaxKind.PipeExpr || kind === SyntaxKind.PipeStage) {
    return undefined;
  }
  const info = found.info;
  return {
    span: nodeSpan(module.tree, node),
    contract: cleanErrors(
      `${showType(table, info.type)}${
        effectText(info.failures, info.requirements)
      }`,
    ),
    declaration: undefined,
  };
}

/**
 * The contract text at an offset of the file `path`, and the backend type on the
 * name of a module-level function or constant. Returns undefined when no checked
 * node covers the offset.
 */
export function sourceHoverAt(
  revision: Revision,
  path: EditorPath,
  offset: EditorOffset,
): SourceHover | undefined {
  const module = revision.checkedModuleAt(path);
  if (module === undefined) return undefined;
  for (const afterEnd of PASSES) {
    const found = hoverPass(revision, module, offset, afterEnd);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The declaration name span that the innermost resolved name at the offset
 * refers to. Returns undefined for a builtin, a field, an unresolved name, or an
 * offset with no resolved name.
 */
export function definitionAt(
  revision: Revision,
  path: EditorPath,
  offset: EditorOffset,
): Span | undefined {
  const module = revision.checkedModuleAt(path);
  if (module === undefined) return undefined;
  const resolution = revision.resolution(module.module);
  if (resolution === undefined) return undefined;
  const tree = module.tree;
  for (const afterEnd of PASSES) {
    const best = innermostNode(
      tree,
      resolution.targets,
      (entry) => entry[0],
      offset,
      afterEnd,
    );
    if (best === undefined) continue;
    return declarationOf(revision, module.module, best[1]);
  }
  return undefined;
}

export type EditorSymbolKind =
  | "function"
  | "constant"
  | "type"
  | "error"
  | "service"
  | "lifecycle"
  | "method";

export type EditorSymbol = {
  readonly name: string;
  readonly kind: EditorSymbolKind;
  readonly span: Span;
  readonly nameSpan: Span;
  /** The methods of a service. Empty for every other kind. */
  readonly children: readonly EditorSymbol[];
};

function symbolOf(entry: DeclEntry): EditorSymbol {
  let kind: EditorSymbolKind;
  if (entry.kind === "const") {
    kind = entry.isArrow ? "function" : "constant";
  } else {
    kind = entry.kind;
  }
  return {
    name: entry.name,
    kind: kind,
    span: entry.span,
    nameSpan: entry.nameSpan,
    children: entry.methodList.map((method) => ({
      name: method.name,
      kind: "method",
      span: method.span,
      nameSpan: method.nameSpan,
      children: [],
    })),
  };
}

function indexOfFile(
  revision: Revision | undefined,
  path: EditorPath,
  text: EditorText,
): FileIndex {
  if (revision !== undefined) {
    const info = revision.moduleInfoAt(path);
    if (info !== undefined && info.tree.text === text) return info.index;
  }
  return parseFileFresh(path, text).index;
}

/**
 * The declarations of the file in source order, with the methods of a service as
 * children. A declaration whose name parsed appears even when it has a syntax
 * error. The revision may be undefined, or may lack the file: the text is then
 * parsed on its own, as for a file that no module imports.
 */
export function documentSymbols(
  revision: Revision | undefined,
  path: EditorPath,
  text: EditorText,
): EditorSymbol[] {
  return indexOfFile(revision, path, text).decls.map(symbolOf);
}
