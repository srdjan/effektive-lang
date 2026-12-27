// The arrow check. The checker infers the execution mode of every arrow
// expression. This pass compares the written arrow with that mode after the
// modes of the module settle: `=>` marks a pure function and `~>` an effect
// function. An arrow with another diagnostic inside gets no arrow diagnostic,
// except a missing contract entry, which leaves the inferred mode correct.

import type { ConstantBody, FunctionBody } from "./check_project.ts";
import { type ContractEntry, originNotes } from "./contract_origins.ts";
import {
  type Diagnostic,
  makeDiagnosticWithRelated,
  type RelatedSpan,
} from "./diagnostics.ts";
import type { Execution } from "./ir.ts";
import { indices } from "./runtime.ts";
import {
  kindOf,
  type NodeId,
  nodeSpan,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import { arrowBody, arrowTokenOf, initOf, kidsOf } from "./syntax_queries.ts";
import type { BodyTable } from "./tables.ts";
import type { TypeTable } from "./types.ts";

/** The codes of a written `fails` or `with` clause that lacks an entry. */
export const CONTRACT_CODES: readonly string[] = [
  "failure-contract/001",
  "requirement-contract/001",
];

/** One arrow expression with the mode that the checker inferred for it. */
type Arrow = {
  readonly node: NodeId;
  readonly mode: Execution;
  /** The table that holds the checked body of the arrow, when it has one. */
  readonly table: BodyTable | undefined;
};

export type ArrowCheck = {
  readonly tree: SyntaxTree;
  readonly types: TypeTable;
  readonly functions: Iterable<FunctionBody>;
  readonly constants: Iterable<ConstantBody>;
  /** The diagnostics of the module before this pass. */
  readonly existing: readonly Diagnostic[];
  readonly broken: (name: string) => boolean;
};

/**
 * The arrow expressions that a body checked as values, with their modes. Only
 * `arrow` records an info entry with a function type for an `ArrowExpr` node.
 */
function nestedArrows(check: ArrowCheck, table: BodyTable): Arrow[] {
  return [...table.info].flatMap((entry): Arrow[] => {
    if (kindOf(check.tree, entry[0]) !== SyntaxKind.ArrowExpr) return [];
    const shape = check.types.node(entry[1].type);
    return shape.kind === "function"
      ? [{ node: entry[0], mode: shape.execution, table: table }]
      : [];
  });
}

/** The arrow of each function, each nested arrow, and each refinement predicate. */
function collectArrows(check: ArrowCheck): Arrow[] {
  const tree = check.tree;
  const functions = [...check.functions].filter((fn) =>
    !check.broken(fn.signature.name) &&
    !fn.signature.parameters.some((parameter) =>
      parameter.type.ref === check.types.error
    )
  );
  const modules = functions.flatMap((fn): Arrow[] => {
    const node = initOf(tree, fn.signature.node, fn.signature.nameNode);
    return node !== undefined
      ? [{ node: node, mode: fn.mode, table: fn.table }]
      : [];
  });
  const constants = [...check.constants].filter((constant) =>
    !check.broken(constant.signature.name)
  );
  const predicates = [...indices(tree.count)].filter((node) =>
    kindOf(tree, node) === SyntaxKind.RefinementClause
  ).flatMap((clause) =>
    kidsOf(tree, clause).filter((kid) =>
      kindOf(tree, kid) === SyntaxKind.ArrowExpr
    ).map((kid): Arrow => ({ node: kid, mode: "pure", table: undefined }))
  );
  return [
    ...modules,
    ...functions.flatMap((fn) => nestedArrows(check, fn.table)),
    ...constants.flatMap((constant) => nestedArrows(check, constant.table)),
    ...predicates,
  ].sort((a, b) => a.node - b.node);
}

/**
 * True when a node of the arrow body has the error type. An unresolved name
 * or import hides the effects of its use, so a pure mode is not reliable.
 */
function unreliable(check: ArrowCheck, arrow: Arrow): boolean {
  const span = nodeSpan(check.tree, arrow.node);
  return [...(arrow.table?.info ?? [])].some((entry) =>
    entry[1].type === check.types.error &&
    check.tree.starts[entry[0]] >= span.start &&
    check.tree.ends[entry[0]] <= span.end
  );
}

/** The nodes of the arrow body that introduce a failure, a requirement, or the effect mode. */
function effectOrigins(
  tree: SyntaxTree,
  arrow: Arrow,
): readonly RelatedSpan[] | undefined {
  const root = arrowBody(tree, arrow.node);
  const info = root === undefined ? undefined : arrow.table?.info.get(root);
  if (root === undefined || info === undefined || arrow.table === undefined) {
    return undefined;
  }
  const entries: ContractEntry[] = [
    ...info.failures.map((error): ContractEntry => ({
      kind: "failure",
      error: error,
    })),
    ...info.requirements.map((capability): ContractEntry => ({
      kind: "requirement",
      capability: capability,
    })),
    { kind: "mode" },
  ];
  return originNotes(tree, arrow.table, root, entries);
}

/**
 * The arrow diagnostics of one module, in source order. A recursive group that
 * did not settle (`execution-mode/004`) has no final modes, so a module with
 * that diagnostic gets none.
 */
export function arrowDiagnostics(check: ArrowCheck): Diagnostic[] {
  const tree = check.tree;
  if (check.existing.some((d) => d.code === "execution-mode/004")) return [];
  return collectArrows(check).flatMap((arrow): Diagnostic[] => {
    const token = arrowTokenOf(tree, arrow.node);
    if (token === undefined) return [];
    const effect = arrow.mode === "effect";
    if ((nodeText(tree, token) === "~>") === effect) return [];
    const span = nodeSpan(tree, arrow.node);
    const disturbed = check.existing.some((diagnostic) =>
      !CONTRACT_CODES.includes(diagnostic.code) &&
      diagnostic.span.source === span.source &&
      diagnostic.span.start >= span.start && diagnostic.span.end <= span.end
    );
    if (disturbed) return [];
    if (!effect && unreliable(check, arrow)) return [];
    if (effect) {
      return [makeDiagnosticWithRelated(
        "execution-mode/006",
        "the function runs effects, so its arrow must be `~>`",
        nodeSpan(tree, token),
        effectOrigins(tree, arrow),
      )];
    }
    return [makeDiagnosticWithRelated(
      "execution-mode/007",
      "the function runs no effect, so its arrow must be `=>`",
      nodeSpan(tree, token),
      undefined,
    )];
  });
}
