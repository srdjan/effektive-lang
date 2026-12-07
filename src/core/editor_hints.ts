// Inlay hints for inferred parameter and effect contracts. Inline arrows get
// no hint: shortcut, callback hints would add noise at every call site.
import type { EditorOffset, EditorPath } from "./editor.ts";
import { isSourcePath } from "./paths.ts";
import type { Revision } from "./db.ts";
import {
  childrenOf,
  kindOf,
  type NodeId,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import type { Span } from "./source.ts";
import { isTypeKind } from "./syntax_queries.ts";
import { effectText, showType } from "./type_show.ts";

type InlayHint = {
  readonly position: number;
  /** Holds only the inferred contract part. */
  readonly label: string;
};

type IgnoredCodes = readonly string[];

/** Architecture diagnostics come from complete inferred sets, so they keep the editor features. */
export const ARCHITECTURE_CODES: IgnoredCodes = ["requirement-contract/004"];
type DiagnosticFound = boolean;

/**
 * The offset where an effect clause starts in the arrow header of the function
 * node: the end of the result type, or of the last parameter list or `fails`
 * clause. It is -1 when the header has none of these.
 */
export function resultEndOf(
  tree: SyntaxTree,
  functionNode: NodeId,
): EditorOffset {
  const arrow = arrowHeaderOf(tree, functionNode)?.arrow;
  let position = -1;
  for (const part of arrow === undefined ? [] : childrenOf(tree, arrow)) {
    const kind = kindOf(tree, part);
    if (
      kind === SyntaxKind.ParamList || kind === SyntaxKind.FailsClause ||
      isTypeKind(kind)
    ) position = Math.max(position, tree.ends[part]);
  }
  return position;
}

/**
 * The arrow expression of a function node and its `=>` token, or undefined
 * when the node has no arrow. The token is undefined when the source is broken.
 */
export function arrowHeaderOf(
  tree: SyntaxTree,
  functionNode: NodeId,
): { readonly arrow: NodeId; readonly token: NodeId | undefined } | undefined {
  let arrow: NodeId | undefined;
  for (const child of childrenOf(tree, functionNode)) {
    if (kindOf(tree, child) === SyntaxKind.ArrowExpr) arrow = child;
  }
  if (arrow === undefined) return undefined;
  const token = [...childrenOf(tree, arrow)].find((n) => {
    const text = nodeText(tree, n);
    return text === "=>" || text === "~>";
  });
  return { arrow: arrow, token: token };
}

/**
 * True when a diagnostic of the file `path` lies inside `span`, except the
 * codes in `ignored`. The project list holds the resolver diagnostics, such as
 * unknown names, which the list of the checked module does not hold.
 */
export function diagnosticInside(
  revision: Revision,
  path: EditorPath,
  span: Span,
  ignored: IgnoredCodes | undefined,
): DiagnosticFound {
  const resolvedIgnored = ignored ?? [];
  return revision.diagnostics.some((d) =>
    d.span.source === path && d.span.start >= span.start &&
    d.span.end <= span.end && !resolvedIgnored.includes(d.code)
  );
}

/**
 * The hints whose position is inside `range` (inclusive) in the file `path`.
 * A function with a diagnostic inside its span gets no hint, because the
 * inferred sets of a broken body are unreliable. An architecture diagnostic
 * does not count, because it comes from complete inferred sets.
 */
export function inlayHintsAt(
  revision: Revision,
  path: EditorPath,
  range: { readonly start: number; readonly end: number },
): readonly InlayHint[] {
  const module = revision.checkedModuleAt(path);
  if (module === undefined || !isSourcePath(path)) return [];
  const tree = module.tree;
  const index = revision.moduleInfo(module.module)?.index;
  const hints: InlayHint[] = [];
  for (const fn of module.functions.values()) {
    const signature = fn.signature;
    const written = signature.written;
    const indexed = index?.byName.get(signature.name);
    if (indexed === undefined || indexed.broken) continue;
    if (
      diagnosticInside(
        revision,
        module.path,
        signature.span,
        ARCHITECTURE_CODES,
      )
    ) {
      continue;
    }
    for (const parameter of signature.parameters) {
      const type = revision.types.node(parameter.type.ref);
      if (
        !parameter.inferred || type.kind === "error" ||
        type.kind === "primitive" && type.name === "unknown" ||
        parameter.span.end < range.start || parameter.span.end > range.end
      ) continue;
      hints[hints.length] = {
        position: parameter.span.end,
        label: parameter.annotated
          ? ` validated: ${showType(revision.types, parameter.type.ref)}`
          : `: ${showType(revision.types, parameter.type.ref)}`,
      };
    }
    if (written.fails && written.uses) continue;
    const label = effectText(
      written.fails ? [] : fn.failures,
      written.uses ? [] : fn.requirements,
    );
    if (label === "") continue;
    const position = resultEndOf(tree, signature.node);
    if (position < range.start || position > range.end) continue;
    hints[hints.length] = { position: position, label: label };
  }
  return hints;
}
