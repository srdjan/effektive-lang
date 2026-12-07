// The origins of a missing contract entry: the nodes of one function body that
// introduce a failure or a requirement which a written clause omits.

import type { RelatedSpan } from "./diagnostics.ts";
import { shortName } from "./ids.ts";
import type { CapabilityId, ErrorId } from "./ir.ts";
import type { Span } from "./source.ts";
import {
  kindOf,
  type NodeId,
  nodeSpan,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import { kidsOf } from "./syntax_queries.ts";
import type { EffectSet } from "./effect_set.ts";
import type { BodyTable } from "./tables.ts";

export type ContractEntry =
  | { readonly kind: "failure"; readonly error: ErrorId }
  | { readonly kind: "requirement"; readonly capability: CapabilityId }
  | { readonly kind: "mode" };

/**
 * The spans of the smallest nodes in the body at `root` that introduce `entry`,
 * without duplicates, in source order.
 */
export function contractOrigins(
  tree: SyntaxTree,
  body: BodyTable,
  root: NodeId,
  entry: ContractEntry,
): Span[] {
  function ownSet(node: NodeId): EffectSet | undefined {
    return body.stageSets.get(node) ?? body.info.get(node);
  }
  function carries(node: NodeId): boolean {
    const set = ownSet(node);
    if (set === undefined) return false;
    if (entry.kind === "mode") return set.mode === "effect";
    return entry.kind === "failure"
      ? set.failures.includes(entry.error)
      : set.requirements.includes(entry.capability);
  }
  function handlesEntry(handler: NodeId): boolean {
    const fact = body.facts.get(handler);
    return entry.kind === "failure" && fact?.kind === "handler" &&
      fact.error === entry.error;
  }
  function arrowReplacement(node: NodeId): NodeId | undefined {
    if (body.facts.get(node)?.kind !== "arrow") return undefined;
    return kidsOf(tree, node).pop();
  }
  function unwrapsArrows(node: NodeId): boolean {
    if (kindOf(tree, node) === SyntaxKind.UsingExpr) return true;
    const fact = body.facts.get(node);
    return fact?.kind === "builtin" || fact?.kind === "update-ref";
  }
  function skippedChild(node: NodeId): NodeId | undefined {
    if (namesHandler(node)) {
      return kidsOf(tree, node).find((k) =>
        kindOf(tree, k) === SyntaxKind.Block
      );
    }
    const fact = body.facts.get(node);
    if (
      entry.kind === "requirement" && fact?.kind === "provide" &&
      fact.supplied?.includes(entry.capability)
    ) {
      return fact.job;
    }
    return undefined;
  }
  // The syntax children that stand in for the children of `node`.
  function stand(
    node: NodeId,
    skipped: NodeId | undefined,
    unwrapArrows: boolean,
  ): NodeId[] {
    const result: NodeId[] = [];
    for (const child of kidsOf(tree, node)) {
      if (child === skipped) continue;
      const replacement = unwrapArrows ? arrowReplacement(child) : undefined;
      if (replacement !== undefined) {
        result[result.length] = replacement;
      } else if (ownSet(child) === undefined) {
        for (const descendant of stand(child, skipped, unwrapArrows)) {
          result[result.length] = descendant;
        }
      } else {
        result[result.length] = child;
      }
    }
    return result;
  }
  function namesHandler(node: NodeId): boolean {
    return kindOf(tree, node) === SyntaxKind.TryExpr &&
      kidsOf(tree, node).some((k) =>
        kindOf(tree, k) === SyntaxKind.CatchClause &&
        kidsOf(tree, k).some((h) =>
          kindOf(tree, h) === SyntaxKind.Handler && handlesEntry(h)
        )
      );
  }
  function visit(node: NodeId): readonly Span[] {
    const selected = stand(node, skippedChild(node), unwrapsArrows(node))
      .filter(carries);
    if (selected.length === 0) {
      return [nodeSpan(tree, node)];
    }
    return selected.flatMap(visit);
  }
  if (!carries(root)) return [];
  return visit(root).filter((span, index, spans) =>
    spans.findIndex((candidate) =>
      candidate.start === span.start && candidate.end === span.end
    ) === index
  ).toSorted((a, b) => a.start - b.start);
}

/**
 * The related locations of the entries of the body at `root`, in source order.
 * A failure or a requirement gets a note of its own. The nodes with effect
 * mode that no entry names, such as `sleep`, get the note "runs an effect here".
 */
export function originNotes(
  tree: SyntaxTree,
  body: BodyTable,
  root: NodeId,
  entries: readonly ContractEntry[],
): RelatedSpan[] {
  const notes: RelatedSpan[] = [];
  for (const entry of entries) {
    const message = originMessage(entry);
    for (const span of contractOrigins(tree, body, root, entry)) {
      const named = entry.kind === "mode" &&
        notes.some((note) =>
          note.span.start === span.start && note.span.end === span.end
        );
      if (!named) notes[notes.length] = { span: span, message: message };
    }
  }
  return notes.sort((a, b) => a.span.start - b.span.start);
}

function originMessage(entry: ContractEntry): string {
  if (entry.kind === "failure") {
    return `can fail with \`${shortName(entry.error)}\` here`;
  }
  if (entry.kind === "requirement") {
    return `requires \`${shortName(entry.capability)}\` here`;
  }
  return "runs an effect here";
}
