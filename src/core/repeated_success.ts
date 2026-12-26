// The rule against a `retry` that can repeat a successful write: a node that can
// fail must not run after an `idempotent` call in the same attempt. The walk
// reads one `retry` body in evaluation order.

import type { RelatedSpan } from "./diagnostics.ts";
import { without } from "./effect_set.ts";
import {
  type CapabilityId,
  type ErrorId,
  type MethodDecl,
  TIMEOUT_ERROR_ID,
} from "./ir.ts";
import { emptySet, setFrom } from "./runtime.ts";
import {
  kindOf,
  type NodeId,
  nodeSpan,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import {
  argNodes,
  kidsOf,
  kidsOfKind,
  literalOf,
  recordFieldParts,
  unparen,
} from "./syntax_queries.ts";
import type { BodyTable } from "./tables.ts";
import type { TypeNode, TypeRef, TypeTable } from "./types.ts";

export type RepeatedSuccess = {
  /** The `idempotent` methods of the call that the retry can repeat. */
  readonly methods: readonly CapabilityId[];
  readonly related: readonly RelatedSpan[];
};

type Effects = {
  readonly failures: readonly ErrorId[];
  readonly requirements: readonly CapabilityId[];
};

type State = {
  /** The first `idempotent` call that may have succeeded. */
  readonly wrote: {
    readonly node: NodeId;
    readonly methods: readonly CapabilityId[];
  } | undefined;
  readonly found: RepeatedSuccess | undefined;
};

type Handled = ReadonlySet<ErrorId>;

const NO_EFFECTS: Effects = { failures: [], requirements: [] };

/** The builtins that run their callback one time for each item. */
const LOOP_BUILTINS: readonly string[] = [
  "map",
  "traverse",
  "filter",
  "filterMap",
  "fold",
  "reduce1",
];

/** The first repeated success in the `retry` body at `root`, if there is one. */
export function repeatedSuccess(
  tree: SyntaxTree,
  body: BodyTable,
  types: Pick<TypeTable, "node" | "unfold">,
  methodOf: (capability: CapabilityId) => MethodDecl | undefined,
  root: NodeId,
): RepeatedSuccess | undefined {
  function shapeOf(ref: TypeRef): TypeNode {
    return types.node(types.unfold(ref));
  }
  /** The effects that a value of this node's type has when it runs. */
  function typeEffects(node: NodeId): Effects {
    const info = body.info.get(node);
    if (info === undefined) return NO_EFFECTS;
    const shape = shapeOf(info.type);
    return shape.kind === "function" || shape.kind === "effect" ||
        shape.kind === "stream" || shape.kind === "sink"
      ? shape
      : NO_EFFECTS;
  }
  /** The nearest descendants that have effect sets. */
  function informed(node: NodeId): NodeId[] {
    return kidsOf(tree, node).flatMap((kid) =>
      body.info.has(kid) ? [kid] : informed(kid)
    );
  }
  /** The effects of a node without the effects of its evaluated children. */
  function ownEffects(node: NodeId): Effects {
    const total = body.info.get(node);
    if (total === undefined) return NO_EFFECTS;
    const kids = informed(node).map((kid) => body.info.get(kid) ?? NO_EFFECTS);
    return {
      failures: without(total.failures, kids.flatMap((k) => k.failures)),
      requirements: without(
        total.requirements,
        kids.flatMap((k) => k.requirements),
      ),
    };
  }
  function idempotentOf(effects: Effects): readonly CapabilityId[] {
    return effects.requirements.filter((capability) =>
      methodOf(capability)?.replayability === "idempotent"
    );
  }
  function canFail(effects: Effects, handled: Handled): boolean {
    return effects.failures.some((error) => !handled.has(error));
  }
  function fails(
    node: NodeId,
    effects: Effects,
    handled: Handled,
    state: State,
  ): State {
    if (
      state.found !== undefined || state.wrote === undefined ||
      !canFail(effects, handled)
    ) return state;
    return {
      wrote: state.wrote,
      found: {
        methods: state.wrote.methods,
        related: [
          {
            span: nodeSpan(tree, state.wrote.node),
            message: "can succeed here",
          },
          {
            span: nodeSpan(tree, node),
            message: "can fail after that here",
          },
        ],
      },
    };
  }
  /** One node that runs once: first its failure, then its success. */
  function leaf(
    node: NodeId,
    effects: Effects,
    handled: Handled,
    state: State,
  ): State {
    const checked = fails(node, effects, handled, state);
    const methods = idempotentOf(effects);
    return checked.wrote !== undefined || methods.length === 0
      ? checked
      : { wrote: { node: node, methods: methods }, found: checked.found };
  }
  /** One node that runs its effects one time for each item. */
  function loop(
    node: NodeId,
    effects: Effects,
    handled: Handled,
    state: State,
  ): State {
    const methods = idempotentOf(effects);
    if (
      state.found !== undefined || methods.length === 0 ||
      !canFail(effects, handled)
    ) return leaf(node, effects, handled, state);
    return {
      wrote: state.wrote,
      found: {
        methods: methods,
        related: [{
          span: nodeSpan(tree, node),
          message:
            "can succeed for one item and then fail for a later item here",
        }],
      },
    };
  }
  /** The state after one of several branches that start from `before`. */
  function joined(before: State, branches: readonly State[]): State {
    return branches.find((branch) => branch.found !== undefined) ??
      branches.find((branch) => branch.wrote !== undefined) ?? before;
  }
  function visitAll(
    nodes: readonly NodeId[],
    handled: Handled,
    state: State,
  ): State {
    return nodes.reduce(
      (current, node) => visit(node, handled, current),
      state,
    );
  }
  /** A value that its parent runs: a `defer` job, or an Effect value. */
  function run(node: NodeId, handled: Handled, state: State): State {
    const inner = unparen(tree, node);
    if (body.facts.get(inner)?.kind === "defer") {
      const job = argNodes(tree, inner)[0];
      return job === undefined ? state : visit(job, handled, state);
    }
    const evaluated = visit(node, handled, state);
    const info = body.info.get(node);
    return info !== undefined && shapeOf(info.type).kind === "effect"
      ? leaf(node, typeEffects(node), handled, evaluated)
      : evaluated;
  }
  /** The members of an inline `all` argument, which `all` runs one by one. */
  function inlineMembers(container: NodeId): NodeId[] | undefined {
    const kind = kindOf(tree, container);
    const kids = kidsOf(tree, container);
    if (
      (kind !== SyntaxKind.ListExpr && kind !== SyntaxKind.RecordExpr) ||
      kids.some((kid) =>
        kindOf(tree, kid) === SyntaxKind.SpreadElement ||
        kindOf(tree, kid) === SyntaxKind.SpreadField
      )
    ) return undefined;
    return kind === SyntaxKind.ListExpr
      ? kids
      : kids.map((field) => recordFieldParts(tree, field)?.value ?? field);
  }
  /** True when the options of `all` permit two members to run together. */
  function concurrent(options: NodeId | undefined): boolean {
    return options !== undefined &&
      !kidsOf(tree, unparen(tree, options)).some((field) => {
        const value = recordFieldParts(tree, field)?.value;
        return value !== undefined &&
          literalOf(tree, unparen(tree, value)) === 1;
      });
  }
  function all(
    node: NodeId,
    effects: Effects,
    handled: Handled,
    state: State,
  ): State {
    const args = argNodes(tree, node);
    const members = args[0] === undefined ? undefined : inlineMembers(args[0]);
    if (members === undefined) {
      return loop(node, effects, handled, visitAll(args, handled, state));
    }
    const start = visitAll(args.slice(1), handled, state);
    function inOrder(order: readonly NodeId[]): State {
      return order.reduce(
        (current, member) => run(member, handled, current),
        start,
      );
    }
    const written = inOrder(members);
    if (written.found !== undefined || !concurrent(args[1])) return written;
    // A later member can succeed before an earlier one fails.
    return {
      wrote: written.wrote,
      found: inOrder(members.toReversed()).found,
    };
  }
  function call(node: NodeId, handled: Handled, state: State): State {
    const fact = body.facts.get(node);
    const args = argNodes(tree, node);
    if (
      fact?.kind === "defer" || fact?.kind === "layer" ||
      fact?.kind === "retry-schedule"
    ) return state;
    if (
      fact?.kind === "run" || fact?.kind === "scoped" ||
      fact?.kind === "fork-scoped"
    ) {
      return args[0] === undefined ? state : run(args[0], handled, state);
    }
    if (fact?.kind === "timeout") {
      const after = visitAll(args, handled, state);
      // A timeout around one write stays legal.
      const expired = fails(
        node,
        { failures: [TIMEOUT_ERROR_ID], requirements: [] },
        handled,
        { wrote: state.wrote, found: after.found },
      );
      return expired.found === undefined ? after : expired;
    }
    if (fact?.kind === "repeat" && args[0] !== undefined) {
      const options = visitAll(args.slice(1), handled, state);
      const job = body.info.get(args[0]) ?? NO_EFFECTS;
      return loop(node, job, handled, options);
    }
    if (fact?.kind === "builtin" && fact.name === "all") {
      return all(node, fact.ir.effects, handled, state);
    }
    const after = visitAll(kidsOf(tree, node), handled, state);
    if (fact?.kind === "perform") {
      const signature = methodOf(fact.capability)?.type.effects ?? NO_EFFECTS;
      return leaf(
        node,
        {
          failures: signature.failures,
          requirements: [fact.capability, ...signature.requirements],
        },
        handled,
        after,
      );
    }
    if (fact?.kind === "call") {
      const callee = kidsOf(tree, node)[0];
      return callee === undefined
        ? after
        : leaf(node, typeEffects(callee), handled, after);
    }
    if (fact?.kind === "run-stream") {
      const parts = args.map(typeEffects);
      return loop(
        node,
        {
          failures: parts.flatMap((part) => part.failures),
          requirements: parts.flatMap((part) => part.requirements),
        },
        handled,
        after,
      );
    }
    if (fact?.kind === "builtin" && LOOP_BUILTINS.includes(fact.name)) {
      return loop(node, fact.ir.effects, handled, after);
    }
    return leaf(node, ownEffects(node), handled, after);
  }
  function tryExpr(node: NodeId, handled: Handled, state: State): State {
    const block = kidsOfKind(tree, node, SyntaxKind.Block)[0];
    const handlers = kidsOfKind(tree, node, SyntaxKind.CatchClause).flatMap(
      (clause) => kidsOfKind(tree, clause, SyntaxKind.Handler),
    );
    const caught = setFrom([
      ...handled,
      ...handlers.flatMap((handler) => {
        const fact = body.facts.get(handler);
        return fact?.kind === "handler" && fact.error !== undefined
          ? [fact.error]
          : [];
      }),
    ]);
    const attempted = block === undefined ? state : visit(block, caught, state);
    const recovered = joined(
      attempted,
      handlers.map((handler) => {
        const handlerBody = kidsOf(tree, handler).filter((kid) =>
          kindOf(tree, kid) !== SyntaxKind.Name
        ).pop();
        return handlerBody === undefined
          ? attempted
          : visit(handlerBody, handled, attempted);
      }),
    );
    const finalizers = kidsOfKind(tree, node, SyntaxKind.FinallyClause)
      .flatMap((clause) => kidsOfKind(tree, clause, SyntaxKind.Block));
    return visitAll(finalizers, handled, recovered);
  }
  function usingExpr(node: NodeId, handled: Handled, state: State): State {
    function part(kind: SyntaxKind, from: State): State {
      const clause = kidsOfKind(tree, node, kind)[0];
      const clauseBody = clause === undefined
        ? undefined
        : kidsOf(tree, clause).pop();
      return clauseBody === undefined ? from : visit(clauseBody, handled, from);
    }
    // The release returns the resource, so a new acquisition repeats nothing.
    const acquired = part(SyntaxKind.ResourceAcquire, state);
    const used = part(SyntaxKind.ResourceUse, {
      wrote: state.wrote,
      found: acquired.found,
    });
    return part(SyntaxKind.ResourceRelease, used);
  }
  function visit(node: NodeId, handled: Handled, state: State): State {
    if (state.found !== undefined) return state;
    const kind = kindOf(tree, node);
    // An arrow that is only a value does not run.
    if (kind === SyntaxKind.ArrowExpr) return state;
    if (kind === SyntaxKind.CallExpr) return call(node, handled, state);
    if (kind === SyntaxKind.TryExpr) return tryExpr(node, handled, state);
    if (kind === SyntaxKind.UsingExpr) return usingExpr(node, handled, state);
    if (kind === SyntaxKind.IfExpr || kind === SyntaxKind.MatchExpr) {
      const parts = kidsOf(tree, node);
      const subject = parts[0];
      if (subject === undefined) return state;
      const before = visit(subject, handled, state);
      return joined(
        before,
        parts.slice(1).map((branch) => {
          const taken = kindOf(tree, branch) === SyntaxKind.MatchArm
            ? kidsOf(tree, branch).pop() ?? branch
            : branch;
          return visit(taken, handled, before);
        }),
      );
    }
    return visitAll(kidsOf(tree, node), handled, state);
  }

  return visit(root, emptySet<ErrorId>(), {
    wrote: undefined,
    found: undefined,
  }).found;
}
