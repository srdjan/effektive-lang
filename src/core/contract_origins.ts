// The origins of a missing contract entry: the nodes of one function body that
// introduce a failure or a requirement which a written clause omits.

import type { RelatedSpan } from "./diagnostics.ts";
import { shortName } from "./ids.ts";
import type { CapabilityId, ErrorId, LocalId } from "./ir.ts";
import type { Target } from "./resolve.ts";
import { emptySet, setFrom } from "./runtime.ts";
import type { Span } from "./source.ts";
import {
  kindOf,
  type NodeId,
  nodeSpan,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import {
  argNodes,
  arrowBody,
  initOf,
  kidsOf,
  recordFieldParts,
  unparen,
} from "./syntax_queries.ts";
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

/**
 * The related spans of `setRef` (and, when `setOnly` is false, `updateRef`)
 * calls evaluated inside a protected body whose target `Ref` is not created by
 * `makeRef` inside that same body.
 */
function collectOuterRefNotes(
  tree: SyntaxTree,
  body: BodyTable,
  targets: ReadonlyMap<NodeId, Target>,
  root: NodeId,
  setOnly: boolean,
  unwrapTopDefer: boolean,
): RelatedSpan[] {
  function isLocalRef(node: NodeId, localRefs: ReadonlySet<LocalId>): boolean {
    const inner = unparen(tree, node);
    if (body.facts.get(inner)?.kind === "make-ref") return true;
    const kind = kindOf(tree, inner);
    if (kind === SyntaxKind.NameExpr) {
      const target = targets.get(inner);
      return target?.kind === "local" && localRefs.has(target.id);
    }
    if (kind === SyntaxKind.Block) {
      const items = kidsOf(tree, inner);
      return items.length === 1 && isLocalRef(items[0], localRefs);
    }
    if (kind === SyntaxKind.IfExpr) {
      const parts = kidsOf(tree, inner);
      return parts.length >= 3 && isLocalRef(parts[1], localRefs) &&
        isLocalRef(parts[2], localRefs);
    }
    return false;
  }

  function visitCallback(
    node: NodeId,
    localRefs: ReadonlySet<LocalId>,
    out: RelatedSpan[],
  ): RelatedSpan[] {
    const inner = unparen(tree, node);
    const exprBody = kindOf(tree, inner) === SyntaxKind.ArrowExpr
      ? arrowBody(tree, inner)
      : inner;
    return exprBody === undefined ? out : visit(exprBody, localRefs, out);
  }

  function visitDeferred(
    node: NodeId,
    localRefs: ReadonlySet<LocalId>,
    out: RelatedSpan[],
  ): RelatedSpan[] {
    const inner = unparen(tree, node);
    if (body.facts.get(inner)?.kind === "defer") {
      const innerArg = argNodes(tree, inner)[0];
      return innerArg === undefined ? out : visit(innerArg, localRefs, out);
    }
    return visit(inner, localRefs, out);
  }

  function visitCall(
    node: NodeId,
    localRefs: ReadonlySet<LocalId>,
    out: RelatedSpan[],
  ): RelatedSpan[] {
    const fact = body.facts.get(node);
    const args = argNodes(tree, node);
    if (
      fact?.kind === "defer" || fact?.kind === "layer" ||
      fact?.kind === "retry-schedule"
    ) {
      return out;
    }
    if (fact?.kind === "set-ref" || fact?.kind === "update-ref") {
      let current = args[0] === undefined
        ? out
        : visit(args[0], localRefs, out);
      if (
        args[0] !== undefined && !isLocalRef(args[0], localRefs) &&
        (!setOnly || fact.kind === "set-ref")
      ) {
        current[current.length] = {
          span: nodeSpan(tree, node),
          message: setOnly
            ? "uses `setRef` on an outer `Ref` here; use atomic `updateRef` instead"
            : "writes an outer `Ref` here",
        };
      }
      if (args[1] !== undefined) {
        current = fact.kind === "update-ref"
          ? visitCallback(args[1], localRefs, current)
          : visit(args[1], localRefs, current);
      }
      return current;
    }
    if (
      fact?.kind === "run" || fact?.kind === "scoped" ||
      fact?.kind === "fork-scoped"
    ) {
      return args[0] === undefined
        ? out
        : visitDeferred(args[0], localRefs, out);
    }
    if (fact?.kind === "retry-with-schedule" || fact?.kind === "repeat") {
      let current = args[0] === undefined
        ? out
        : visit(args[0], localRefs, out);
      const optNode = args[1] === undefined
        ? undefined
        : unparen(tree, args[1]);
      if (
        optNode !== undefined && kindOf(tree, optNode) === SyntaxKind.RecordExpr
      ) {
        for (const field of kidsOf(tree, optNode)) {
          const parts = recordFieldParts(tree, field);
          if (parts?.value === undefined) continue;
          current = parts.label === "while" || parts.label === "until"
            ? visitCallback(parts.value, localRefs, current)
            : visit(parts.value, localRefs, current);
        }
      }
      return current;
    }
    if (
      fact?.kind === "builtin" &&
      (fact.name === "map" || fact.name === "traverse" ||
        fact.name === "filter" || fact.name === "filterMap" ||
        fact.name === "fold" || fact.name === "reduce1")
    ) {
      const callbackIndex = fact.name === "fold" ? 2 : 1;
      let current = out;
      for (const [index, arg] of args.entries()) {
        current = index === callbackIndex
          ? visitCallback(arg, localRefs, current)
          : visit(arg, localRefs, current);
      }
      return current;
    }
    if (
      args[0] !== undefined &&
      (fact?.kind === "race-all" ||
        (fact?.kind === "builtin" && fact.name === "all"))
    ) {
      const inner = unparen(tree, args[0]);
      const kind = kindOf(tree, inner);
      if (kind === SyntaxKind.ListExpr || kind === SyntaxKind.RecordExpr) {
        let current = out;
        for (const member of kidsOf(tree, inner)) {
          const branch = recordFieldParts(tree, member)?.value ?? member;
          current = visitDeferred(branch, localRefs, current);
        }
        return current;
      }
    }
    let current = out;
    for (const child of kidsOf(tree, node)) {
      current = visit(child, localRefs, current);
    }
    return current;
  }

  function visit(
    node: NodeId,
    localRefs: ReadonlySet<LocalId>,
    out: RelatedSpan[],
  ): RelatedSpan[] {
    const kind = kindOf(tree, node);
    if (kind === SyntaxKind.ArrowExpr) return out;
    if (kind === SyntaxKind.CallExpr) return visitCall(node, localRefs, out);
    if (kind === SyntaxKind.Block) {
      let current = localRefs;
      let notes = out;
      for (const item of kidsOf(tree, node)) {
        if (kindOf(tree, item) === SyntaxKind.ConstDecl) {
          const binding = body.facts.get(item);
          const nameNode = kidsOf(tree, item).find((k) =>
            kindOf(tree, k) === SyntaxKind.Name
          );
          const init = initOf(tree, item, nameNode);
          if (init !== undefined) {
            notes = visit(init, current, notes);
            if (
              binding?.kind === "binding" && binding.id !== undefined &&
              isLocalRef(init, current)
            ) {
              current = setFrom(current).add(binding.id);
            }
          }
          continue;
        }
        notes = visit(item, current, notes);
      }
      return notes;
    }
    let notes = out;
    for (const child of kidsOf(tree, node)) {
      notes = visit(child, localRefs, notes);
    }
    return notes;
  }

  const start = unwrapTopDefer
    ? visitDeferred(root, emptySet<LocalId>(), [])
    : visit(root, emptySet<LocalId>(), []);
  return start.sort((a, b) => a.span.start - b.span.start);
}

/**
 * The related spans of `setRef` and `updateRef` calls evaluated inside a
 * `retry` body (or `while` callback) whose target `Ref` is not created by
 * `makeRef` inside that same `retry` attempt.
 */
export function outerRefWriteNotes(
  tree: SyntaxTree,
  body: BodyTable,
  targets: ReadonlyMap<NodeId, Target>,
  root: NodeId,
): RelatedSpan[] {
  return collectOuterRefNotes(tree, body, targets, root, false, false);
}

/**
 * The related spans of `setRef` and `updateRef` calls evaluated inside a
 * `race` branch (unwrapping an explicit `defer(...)` if present) whose target
 * `Ref` is not created inside that branch.
 */
export function outerRefDeferredWriteNotes(
  tree: SyntaxTree,
  body: BodyTable,
  targets: ReadonlyMap<NodeId, Target>,
  root: NodeId,
): RelatedSpan[] {
  return collectOuterRefNotes(tree, body, targets, root, false, true);
}

/**
 * The related spans of `setRef` calls evaluated inside a concurrent `all`
 * branch or concurrent `map` callback whose target `Ref` is not created inside
 * that branch/callback.
 */
export function outerRefSetNotes(
  tree: SyntaxTree,
  body: BodyTable,
  targets: ReadonlyMap<NodeId, Target>,
  root: NodeId,
): RelatedSpan[] {
  return collectOuterRefNotes(tree, body, targets, root, true, true);
}
