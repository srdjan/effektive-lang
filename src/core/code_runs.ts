// What one run of a piece of code can do, as far as a repeat or a cancel needs
// it: the write that can succeed, the ways to stop early, and the `Ref` writes.
// `replay_rules.ts` reads the result for `retry`, `race`, `all`, `map`, and
// `layer`. The analysis follows a name to the arrow, the job, or the function
// that it holds. A value from a parameter, a call result, or a data structure
// has only the effects of its type.

import type { RelatedSpan } from "./diagnostics.ts";
import { type EffectSet, PURE_EFFECTS, without } from "./effect_set.ts";
import {
  type CapabilityId,
  type ErrorId,
  type LocalId,
  type MethodDecl,
  TIMEOUT_ERROR_ID,
  type ValueId,
} from "./ir.ts";
import type { Target } from "./resolve.ts";
import { emptyMap, emptySet, indices, mapFrom, setFrom } from "./runtime.ts";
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
  kidsOfKind,
  literalOf,
  type LiteralValue,
  memberAccessParts,
  nameTextOf,
  operatorOf,
  recordFieldParts,
  unparen,
} from "./syntax_queries.ts";
import type { BodyTable, NodeFact } from "./tables.ts";
import type { TypeNode, TypeRef, TypeTable } from "./types.ts";
import { compareText, sortedUnique } from "./util.ts";

/** A `timeout` or a lost `race` can stop the run while it waits. */
export const CANCEL = "cancel";

/** A way in which a run ends without a success. */
type Stop = ErrorId | typeof CANCEL;

/** A call that can succeed, with its `idempotent` methods. */
type Write = {
  readonly span: Span;
  readonly methods: readonly CapabilityId[];
};

/** Where a run can stop, and the write that can succeed before the stop. */
type StopPlace = {
  readonly at: RelatedSpan;
  readonly write: Write | undefined;
  /** The related locations of the write and the stop. Empty without a write. */
  readonly notes: readonly RelatedSpan[];
};

/**
 * Where a `Ref` can come from: a `makeRef` node of the same body, a parameter
 * or a pattern binding, or a place that the analysis does not see.
 */
type RefOrigin = NodeId | LocalId | "outer";

export type RefWrite = {
  readonly op: "set" | "update";
  readonly origins: readonly RefOrigin[];
  readonly span: Span;
};

/** What one run can do, with the first place of each part in evaluation order. */
type Run = {
  readonly write: Write | undefined;
  readonly stops: ReadonlyMap<Stop, StopPlace>;
  readonly refs: readonly RefWrite[];
};

/** One job of an `all` or a `race`, with the node that bounds its own `Ref` values. */
type Job = { readonly root: NodeId; readonly run: Run };

/** What a caller must know about a function or a stored job beyond its type. */
export type CodeSummary = {
  readonly parameters: readonly LocalId[];
  readonly waits: boolean;
  /** The stops that can follow a successful write. */
  readonly late: readonly {
    readonly stop: Stop;
    readonly methods: readonly CapabilityId[];
  }[];
  readonly refs: readonly {
    readonly op: RefWrite["op"];
    readonly origins: readonly (LocalId | "outer")[];
  }[];
};

type CodeDeclaration = {
  readonly id: ValueId;
  /** Undefined for a constant, whose `root` is the initializer. */
  readonly parameters: readonly LocalId[] | undefined;
  readonly root: NodeId | undefined;
  readonly table: BodyTable;
};

export type CodeInput = {
  readonly tree: SyntaxTree;
  readonly targets: ReadonlyMap<NodeId, Target>;
  readonly types: Pick<TypeTable, "node" | "unfold">;
  readonly methodOf: (capability: CapabilityId) => MethodDecl | undefined;
  readonly declarations: readonly CodeDeclaration[];
  readonly imported: ReadonlyMap<ValueId, CodeSummary>;
};

type Effects = Pick<EffectSet, "failures" | "requirements">;

/** The outcome tag of each `finally` binding that the evaluation fixes. */
type Outcomes = ReadonlyMap<LocalId, string>;

const QUIET: CodeSummary = {
  parameters: [],
  waits: false,
  late: [],
  refs: [],
};

const NOTHING: Run = {
  write: undefined,
  // deno-lint-ignore light-fp/pure-module -- A pure factory builds this immutable empty value.
  stops: emptyMap<Stop, StopPlace>(),
  refs: [],
};

/** The first place of each stop. A place after a write comes before the others. */
function merged(maps: readonly Run["stops"][]): Run["stops"] {
  const filled = maps.filter((map) => map.size > 0);
  if (filled.length < 2) return filled[0] ?? NOTHING.stops;
  let stops = emptyMap<Stop, StopPlace>();
  for (const [stop, place] of filled.flatMap((map) => [...map])) {
    const known = stops.get(stop);
    if (
      known === undefined ||
      known.write === undefined && place.write !== undefined
    ) stops = stops.set(stop, place);
  }
  return stops;
}

/** Runs that exclude each other, or that leave their order open. */
function either(runs: readonly Run[]): Run {
  return {
    write: runs.find((run) => run.write !== undefined)?.write,
    stops: merged(runs.map((run) => run.stops)),
    // One write can be in several of the runs, such as in both orders of a pair.
    refs: [...setFrom(runs.flatMap((run) => run.refs))],
  };
}

function succeeded(write: Write): RelatedSpan {
  return { span: write.span, message: "can succeed here" };
}

/** The same stops, each one after `write` succeeded. */
function stopsAfter(
  write: Write | undefined,
  stops: Run["stops"],
  notesOf: (write: Write, at: RelatedSpan) => readonly RelatedSpan[],
): Run["stops"] {
  return write === undefined ? NOTHING.stops : mapFrom(
    [...stops].map(([stop, place]): [Stop, StopPlace] => [
      stop,
      { at: place.at, write: write, notes: notesOf(write, place.at) },
    ]),
  );
}

/** `first`, and then `second` when `first` ends with a success. */
function then(first: Run, second: Run): Run {
  const later = stopsAfter(
    first.write,
    second.stops,
    (write, at) => [succeeded(write), at],
  );
  return {
    ...either([first, second]),
    stops: merged([first.stops, later, second.stops]),
  };
}

function inOrder(runs: readonly Run[]): Run {
  return runs.reduce(then, NOTHING);
}

/** Runs of which each one can end before another one ends. */
function atOnce(runs: readonly Run[]): Run {
  return runs.reduce(
    (all, run) => either([then(all, run), then(run, all)]),
    NOTHING,
  );
}

/** True when `span` is a part of `whole`. */
function within(span: Span, whole: Span): boolean {
  return span.start >= whole.start && span.end <= whole.end;
}

/** The `Ref` writes that stay visible after a run of the code at `root`. */
export function outerRefs(
  tree: SyntaxTree,
  root: NodeId,
  refs: readonly RefWrite[],
): readonly RefWrite[] {
  const whole = nodeSpan(tree, root);
  return refs.filter((ref) =>
    ref.origins.some((origin) =>
      typeof origin !== "number" || !within(nodeSpan(tree, origin), whole)
    )
  );
}

/** The value of the field `label` in a literal record. */
function fieldValue(
  tree: SyntaxTree,
  record: NodeId,
  label: string,
): NodeId | undefined {
  return kindOf(tree, record) !== SyntaxKind.RecordExpr
    ? undefined
    : kidsOf(tree, record).map((field) => recordFieldParts(tree, field)).find(
      (parts) => parts?.label === label,
    )?.value;
}

/** The value of an option of a builtin call, such as `while` in `{ while: f }`. */
export function optionValue(
  tree: SyntaxTree,
  options: NodeId | undefined,
  name: string,
): NodeId | undefined {
  return options === undefined
    ? undefined
    : fieldValue(tree, unparen(tree, options), name);
}

/** True when the options of `all` or `map` permit two jobs to run together. */
export function runsTogether(
  tree: SyntaxTree,
  options: NodeId | undefined,
): boolean {
  const bound = optionValue(tree, options, "concurrency");
  return bound !== undefined && literalOf(tree, unparen(tree, bound)) !== 1;
}

/** The runs of the expressions in one checked body. */
export type BodyRuns = {
  /** The run of an expression. */
  readonly evaluate: (node: NodeId) => Run;
  /** The run of the arrow, job, stream, or sink that an expression gives. */
  readonly held: (node: NodeId) => Run;
  /** The jobs in the argument of `all` or `race`. */
  readonly jobs: (node: NodeId) => readonly Job[];
  /** The node that gives the value of an expression. */
  readonly valueNode: (node: NodeId) => NodeId;
};

export function bodyRuns(
  input: Pick<CodeInput, "tree" | "targets" | "types" | "methodOf">,
  table: BodyTable,
  summaryOf: (id: ValueId) => CodeSummary | undefined,
): BodyRuns {
  const tree = input.tree;
  const targets = input.targets;
  const types = input.types;
  let initializers = emptyMap<LocalId, NodeId>();
  for (const [node, fact] of table.facts) {
    if (fact.kind !== "binding" || fact.id === undefined) continue;
    const name = kidsOfKind(tree, node, SyntaxKind.Name)[0];
    const init = initOf(tree, node, name);
    if (init !== undefined) initializers = initializers.set(fact.id, init);
  }
  let bodies = emptyMap<NodeId, Run | undefined>();

  function shapeOf(node: NodeId): TypeNode | undefined {
    const info = table.info.get(node);
    return info === undefined ? undefined : unfolded(info.type);
  }
  function unfolded(ref: TypeRef): TypeNode {
    return types.node(types.unfold(ref));
  }
  /** One call. First it can stop, and then its write can succeed. */
  function leaf(node: NodeId, effects: Effects, waits: boolean): Run {
    const span = nodeSpan(tree, node);
    const place: StopPlace = {
      at: { span: span, message: "can fail after that here" },
      write: undefined,
      notes: [],
    };
    const methods = effects.requirements.filter((capability) =>
      input.methodOf(capability)?.replayability === "idempotent"
    );
    const stops: readonly Stop[] = waits || effects.requirements.length > 0
      ? [...effects.failures, CANCEL]
      : effects.failures;
    return {
      write: methods.length === 0
        ? undefined
        : { span: span, methods: methods },
      stops: mapFrom(stops.map((stop): [Stop, StopPlace] => [stop, place])),
      refs: [],
    };
  }
  /** The effects of a value that has this type, when the value runs. */
  function effectsOf(shape: TypeNode | undefined): Effects {
    return shape?.kind === "function" || shape?.kind === "effect" ||
        shape?.kind === "stream" || shape?.kind === "sink"
      ? shape
      : PURE_EFFECTS;
  }
  /** The run of a value whose code the analysis does not see. It can wait. */
  function typeRun(shape: TypeNode | undefined, node: NodeId): Run {
    const effects = effectsOf(shape);
    return shape === undefined || effects === PURE_EFFECTS ||
        shape.kind === "function" && shape.execution === "pure"
      ? NOTHING
      : leaf(node, effects, true);
  }
  /** One run for each item. An item can fail after an earlier item succeeded. */
  function loop(node: NodeId, item: Run): Run {
    const note = {
      span: nodeSpan(tree, node),
      message: "can succeed for one item and then fail for a later item here",
    };
    const later = stopsAfter(item.write, item.stops, () => [note]);
    return { ...item, stops: merged([item.stops, later]) };
  }

  function localOf(node: NodeId): LocalId | undefined {
    const target = targets.get(node);
    return target?.kind === "local" ? target.id : undefined;
  }
  /** One step from an expression to the expression that gives its value. */
  function source(node: NodeId): NodeId | undefined {
    const kind = kindOf(tree, node);
    if (kind === SyntaxKind.ParenExpr) return kidsOf(tree, node)[0];
    if (kind === SyntaxKind.Block) {
      const last = kidsOf(tree, node).at(-1);
      return last === undefined || kindOf(tree, last) === SyntaxKind.ConstDecl
        ? undefined
        : last;
    }
    if (kind === SyntaxKind.FieldExpr) {
      const { base, member } = memberAccessParts(tree, node);
      const label = member === undefined ? undefined : nameTextOf(tree, member);
      return base === undefined || label === undefined
        ? undefined
        : fieldValue(tree, valueNode(base), label);
    }
    const local = localOf(node);
    return local === undefined ? undefined : initializers.get(local);
  }
  function valueNode(node: NodeId): NodeId {
    let current = node;
    for (const _step of indices(tree.count)) {
      const next = source(current);
      if (next === undefined) return current;
      current = next;
    }
    return current;
  }
  /** The expressions of which one gives the value of an `if` or a `match`. */
  function branches(node: NodeId): readonly NodeId[] {
    const kind = kindOf(tree, node);
    if (kind === SyntaxKind.IfExpr) return kidsOf(tree, node).slice(1);
    return kind === SyntaxKind.MatchExpr
      ? kidsOf(tree, node).slice(1).map((arm) =>
        kidsOf(tree, arm).at(-1) ?? arm
      )
      : [];
  }
  function originsOf(node: NodeId): readonly RefOrigin[] {
    const value = valueNode(node);
    if (table.facts.get(value)?.kind === "make-ref") return [value];
    const choices = branches(value);
    if (choices.length > 0) return choices.flatMap(originsOf);
    return [localOf(value) ?? "outer"];
  }

  /**
   * The run of the body of an arrow or a `defer`, without the writes of its own
   * `Ref` values. A body that enters itself has only the effects of its type.
   */
  function entered(owner: NodeId, root: NodeId | undefined, at: NodeId): Run {
    if (root === undefined) return NOTHING;
    if (bodies.has(root)) {
      return bodies.get(root) ?? typeRun(shapeOf(owner), at);
    }
    bodies = bodies.set(root, undefined);
    const run = evaluate(root, emptyMap());
    const outside = { ...run, refs: outerRefs(tree, root, run.refs) };
    bodies = bodies.set(root, outside);
    return outside;
  }
  function summaryRun(summary: CodeSummary, type: Run, node: NodeId): Run {
    const span = nodeSpan(tree, node);
    const note = {
      span: span,
      message: "can succeed and then fail in this call",
    };
    const waits = leaf(node, PURE_EFFECTS, summary.waits);
    const late = summary.late.map((late): [Stop, StopPlace] => [late.stop, {
      at: note,
      write: { span: span, methods: late.methods },
      notes: [note],
    }]);
    return {
      write: type.write,
      stops: merged([type.stops, waits.stops, mapFrom(late)]),
      refs: summary.refs.map((ref) => ({ ...ref, span: span })),
    };
  }
  function heldAt(node: NodeId, at: NodeId): Run {
    const value = valueNode(node);
    if (kindOf(tree, value) === SyntaxKind.ArrowExpr) {
      return entered(value, arrowBody(tree, value), at);
    }
    const choices = branches(value);
    if (choices.length > 0) {
      return either(choices.map((choice) => heldAt(choice, at)));
    }
    const target = targets.get(value);
    if (target?.kind === "value") {
      const known = leaf(at, effectsOf(shapeOf(node)), false);
      return summaryRun(summaryOf(target.id) ?? QUIET, known, at);
    }
    const args = argNodes(tree, value);
    function argument(index: number): Run {
      return args[index] === undefined ? NOTHING : heldAt(args[index], at);
    }
    switch (table.facts.get(value)?.kind) {
      case "defer":
        return entered(value, args[0], at);
      case "unfold":
        return argument(1);
      case "sink-for-each":
      case "buffer-stream":
        return argument(0);
      case "map-stream":
      case "map-effect":
      case "transduce-stream":
        return then(argument(0), argument(1));
      default:
        return typeRun(shapeOf(node) ?? shapeOf(value), at);
    }
  }
  function held(node: NodeId): Run {
    return heldAt(node, node);
  }
  /** The expression of a job, and then the Effect value that it gives. */
  function job(node: NodeId, outcomes: Outcomes): Run {
    const evaluated = evaluate(node, outcomes);
    return shapeOf(node)?.kind === "effect"
      ? then(evaluated, held(node))
      : evaluated;
  }
  function jobsAt(
    node: NodeId,
    outcomes: Outcomes,
    written: boolean,
  ): readonly Job[] {
    const direct = unparen(tree, node);
    const container = valueNode(node);
    const kind = kindOf(tree, container);
    if (kind === SyntaxKind.ListExpr || kind === SyntaxKind.RecordExpr) {
      const inline = written && container === direct;
      return kidsOf(tree, container).flatMap((member) => {
        const memberKind = kindOf(tree, member);
        if (
          memberKind === SyntaxKind.SpreadElement ||
          memberKind === SyntaxKind.SpreadField
        ) {
          const spread = kidsOf(tree, member)[0];
          return spread === undefined ? [] : jobsAt(spread, outcomes, inline);
        }
        const value = recordFieldParts(tree, member)?.value ?? member;
        return [{
          root: value,
          run: inline ? job(value, outcomes) : held(value),
        }];
      });
    }
    const shape = shapeOf(node);
    let elements: readonly TypeRef[] = [];
    if (shape?.kind === "array") elements = [shape.element];
    if (shape?.kind === "tuple") elements = shape.elements;
    if (shape?.kind === "record") {
      elements = shape.fields.map((item) => item.type);
    }
    return [{
      root: node,
      run: loop(
        node,
        either(elements.map((element) => typeRun(unfolded(element), node))),
      ),
    }];
  }

  function jobRuns(node: NodeId, outcomes: Outcomes): readonly Run[] {
    return jobsAt(node, outcomes, true).map((item) => item.run);
  }

  /** The run of a call whose arguments give the values of the parameters. */
  function invoked(node: NodeId, args: readonly NodeId[]): Run {
    const callee = kidsOf(tree, node)[0];
    if (callee === undefined) return NOTHING;
    const run = heldAt(callee, node);
    if (run.refs.length === 0) return run;
    const value = valueNode(callee);
    const target = targets.get(value);
    const fact = table.facts.get(value);
    let parameters: readonly (LocalId | undefined)[] = [];
    if (fact?.kind === "arrow") {
      parameters = fact.parameters.map((parameter) => parameter.id);
    } else if (target?.kind === "value") {
      parameters = summaryOf(target.id)?.parameters ?? [];
    }
    return {
      ...run,
      refs: run.refs.map((ref) => ({
        ...ref,
        origins: ref.origins.flatMap((origin) => {
          const index = parameters.findIndex((parameter) =>
            parameter === origin
          );
          return args[index] === undefined ? [origin] : originsOf(args[index]);
        }),
      })),
    };
  }
  function sequence(nodes: readonly NodeId[], outcomes: Outcomes): Run {
    return inOrder(nodes.map((node) => evaluate(node, outcomes)));
  }
  /** The effects of a node without the effects of its evaluated children. */
  function ownEffects(node: NodeId): Effects {
    const total = table.info.get(node);
    if (total === undefined) return PURE_EFFECTS;
    const kids = argNodes(tree, node).map((kid) =>
      table.info.get(kid) ?? PURE_EFFECTS
    );
    return {
      failures: without(total.failures, kids.flatMap((kid) => kid.failures)),
      requirements: without(
        total.requirements,
        kids.flatMap((kid) => kid.requirements),
      ),
    };
  }
  function call(node: NodeId, outcomes: Outcomes): Run {
    const fact: NodeFact | undefined = table.facts.get(node);
    const args = argNodes(tree, node);
    const operand = args.slice(0, 1);
    const rest = sequence(args.slice(1), outcomes);
    const again = optionValue(tree, args[1], "while");
    switch (fact?.kind) {
      case "defer":
      case "layer":
        return NOTHING;
      case "run":
      case "scoped":
      case "fork-scoped":
        return inOrder(operand.map((arg) => job(arg, outcomes)));
      case "timeout":
        return then(rest, limited(node, sequence(operand, outcomes)));
      case "retry":
      case "retry-with-schedule": {
        const attempt = sequence(operand, outcomes);
        return then(
          rest,
          again === undefined
            ? attempt
            : either([attempt, then(held(again), attempt)]),
        );
      }
      case "repeat": {
        const attempt = sequence(operand, outcomes);
        return then(
          rest,
          loop(
            node,
            again === undefined ? attempt : then(attempt, held(again)),
          ),
        );
      }
      case "race-all":
        return atOnce(operand.flatMap((arg) => jobRuns(arg, outcomes)));
      case "run-stream":
        return inOrder([
          sequence(operand, outcomes),
          rest,
          loop(node, inOrder(args.map((arg) => heldAt(arg, node)))),
        ]);
      case "set-ref":
      case "update-ref":
        return inOrder([
          sequence(operand, outcomes),
          rest,
          {
            ...NOTHING,
            refs: [{
              op: fact.kind === "set-ref" ? "set" : "update",
              origins: operand.flatMap(originsOf),
              span: nodeSpan(tree, node),
            }],
          },
          ...(fact.kind === "set-ref" ? [] : args.slice(1).map(held)),
        ]);
      case "perform":
        return inOrder([
          sequence(args, outcomes),
          performed(node, fact.capability),
        ]);
      case "call":
        return inOrder([
          sequence(kidsOf(tree, node).slice(0, 1), outcomes),
          sequence(args, outcomes),
          invoked(node, args),
        ]);
      case "sleep":
        return then(
          sequence(args, outcomes),
          leaf(node, PURE_EFFECTS, true),
        );
      case "builtin": {
        if (fact.name === "all") {
          const runs = operand.flatMap((arg) => jobRuns(arg, outcomes));
          return then(
            rest,
            runsTogether(tree, args[1]) ? atOnce(runs) : inOrder(runs),
          );
        }
        const callbacks = args.filter((arg) =>
          shapeOf(arg)?.kind === "function"
        );
        return then(
          sequence(args, outcomes),
          loop(node, inOrder(callbacks.map((arg) => heldAt(arg, node)))),
        );
      }
      default:
        return then(
          sequence(args, outcomes),
          leaf(node, ownEffects(node), false),
        );
    }
  }
  function performed(node: NodeId, capability: CapabilityId): Run {
    const own = input.methodOf(capability)?.type.effects ?? PURE_EFFECTS;
    return leaf(node, {
      failures: own.failures,
      requirements: [capability, ...own.requirements],
    }, true);
  }
  /** A job inside a `timeout`, which turns a cancel into a `TimeoutError`. */
  function limited(node: NodeId, run: Run): Run {
    const at = {
      span: nodeSpan(tree, node),
      message: "can end with `TimeoutError` after that here",
    };
    const write = run.stops.get(CANCEL)?.write;
    const expired: StopPlace = {
      at: at,
      write: write,
      notes: write === undefined ? [] : [succeeded(write), at],
    };
    return {
      ...run,
      stops: merged([run.stops, mapFrom([[TIMEOUT_ERROR_ID, expired]])]),
    };
  }
  function tryExpr(node: NodeId, outcomes: Outcomes): Run {
    const attempt = sequence(
      kidsOfKind(tree, node, SyntaxKind.Block).slice(0, 1),
      outcomes,
    );
    const handlers = kidsOfKind(tree, node, SyntaxKind.CatchClause).flatMap(
      (clause) => kidsOfKind(tree, clause, SyntaxKind.Handler),
    );
    let caught = emptySet<Stop>();
    const recovered = handlers.map((handler) => {
      const fact = table.facts.get(handler);
      const error = fact?.kind === "handler" ? fact.error : undefined;
      if (error !== undefined) caught = caught.add(error);
      const start = error === undefined
        ? attempt.write
        : attempt.stops.get(error)?.write;
      const body = kidsOf(tree, handler).filter((kid) =>
        kindOf(tree, kid) !== SyntaxKind.Name
      ).slice(-1);
      return then({ ...NOTHING, write: start }, sequence(body, outcomes));
    });
    const protectedRun = either([
      {
        ...attempt,
        stops: mapFrom(
          [...attempt.stops].filter(([stop]) => !caught.has(stop)),
        ),
      },
      ...recovered,
    ]);
    const clause = kidsOfKind(tree, node, SyntaxKind.FinallyClause)[0];
    return clause === undefined
      ? protectedRun
      : finalized(protectedRun, clause, outcomes);
  }
  /** The finalizer runs after a success, a failure, and a cancel. */
  function finalized(run: Run, clause: NodeId, outcomes: Outcomes): Run {
    const fact = table.facts.get(clause);
    const binding = fact?.kind === "finalizer" ? fact.binding?.id : undefined;
    const block = kidsOfKind(tree, clause, SyntaxKind.Block);
    function after(tag: string): Run {
      return sequence(
        block,
        binding === undefined ? outcomes : mapFrom(outcomes).set(binding, tag),
      );
    }
    const failed = after("Failure");
    const cancelled = after("Interrupted");
    const stops = [...run.stops].map(([stop, place]): [Stop, StopPlace] => {
      const write = (stop === CANCEL ? cancelled : failed).write;
      return write === undefined ? [stop, place] : [stop, {
        at: place.at,
        write: write,
        notes: [
          { span: place.at.span, message: "can fail here" },
          { span: write.span, message: "can succeed after that here" },
        ],
      }];
    });
    return either([
      then(run, after("Success")),
      { ...NOTHING, stops: mapFrom(stops) },
      { ...failed, write: undefined },
      { ...cancelled, write: undefined },
    ]);
  }
  function usingExpr(node: NodeId, outcomes: Outcomes): Run {
    function part(kind: SyntaxKind): Run {
      return sequence(
        kidsOfKind(tree, node, kind).flatMap((clause) =>
          kidsOf(tree, clause).slice(-1)
        ),
        outcomes,
      );
    }
    // The release returns the resource, so a new acquisition repeats nothing.
    return inOrder([
      { ...part(SyntaxKind.ResourceAcquire), write: undefined },
      part(SyntaxKind.ResourceUse),
      { ...part(SyntaxKind.ResourceRelease), write: undefined },
    ]);
  }

  /** The tag that `outcomes` fixes for `outcome` or `outcome._tag`. */
  function tagOf(node: NodeId, outcomes: Outcomes): string | undefined {
    const inner = unparen(tree, node);
    const parts = kindOf(tree, inner) === SyntaxKind.FieldExpr
      ? memberAccessParts(tree, inner)
      : { base: inner, member: undefined };
    if (
      parts.base === undefined || (parts.member !== undefined &&
        nameTextOf(tree, parts.member) !== "_tag")
    ) return undefined;
    const local = localOf(unparen(tree, parts.base));
    return local === undefined ? undefined : outcomes.get(local);
  }
  /** The value of a comparison of an outcome tag, when `outcomes` fixes it. */
  function decided(
    condition: NodeId,
    outcomes: Outcomes,
  ): boolean | undefined {
    const inner = unparen(tree, condition);
    if (kindOf(tree, inner) !== SyntaxKind.BinaryExpr) return undefined;
    const operator = operatorOf(tree, inner);
    if (operator !== "===" && operator !== "!==") return undefined;
    const sides = kidsOf(tree, inner);
    const tag = sides.map((side) => tagOf(side, outcomes)).find((found) =>
      found !== undefined
    );
    const text = sides.map((side) => literalOf(tree, unparen(tree, side))).find(
      (found) => found !== undefined,
    );
    return tag === undefined || text === undefined
      ? undefined
      : (tag === text) === (operator === "===");
  }
  /** The arms that an outcome tag can reach, or every arm. */
  function reachedArms(
    arms: readonly NodeId[],
    tag: string | undefined,
  ): readonly NodeId[] {
    if (tag === undefined) return arms;
    function valueAt(arm: NodeId): LiteralValue {
      const fact = table.facts.get(kidsOf(tree, arm)[0]);
      return fact?.kind === "pattern" &&
          (fact.pattern.kind === "tag" || fact.pattern.kind === "literal")
        ? fact.pattern.value
        : undefined;
    }
    const exact = arms.filter((arm) => valueAt(arm) === tag);
    return exact.length > 0
      ? exact
      : arms.filter((arm) => valueAt(arm) === undefined);
  }
  function evaluate(node: NodeId, outcomes: Outcomes): Run {
    switch (kindOf(tree, node)) {
      // An arrow that is only a value does not run.
      case SyntaxKind.ArrowExpr:
      case SyntaxKind.LiteralExpr:
      case SyntaxKind.NameExpr:
        return NOTHING;
      case SyntaxKind.CallExpr:
        return call(node, outcomes);
      case SyntaxKind.TryExpr:
        return tryExpr(node, outcomes);
      case SyntaxKind.UsingExpr:
        return usingExpr(node, outcomes);
      case SyntaxKind.IfExpr: {
        const parts = kidsOf(tree, node);
        const taken = parts[0] === undefined
          ? undefined
          : decided(parts[0], outcomes);
        const chosen = parts.slice(1).filter((_part, index) =>
          taken === undefined || taken === (index === 0)
        );
        return then(
          sequence(parts.slice(0, 1), outcomes),
          either(chosen.map((part) => evaluate(part, outcomes))),
        );
      }
      case SyntaxKind.MatchExpr: {
        const parts = kidsOf(tree, node);
        const tag = parts[0] === undefined
          ? undefined
          : tagOf(parts[0], outcomes);
        return then(
          sequence(parts.slice(0, 1), outcomes),
          either(
            reachedArms(parts.slice(1), tag).map((arm) =>
              sequence(kidsOf(tree, arm).slice(-1), outcomes)
            ),
          ),
        );
      }
      default:
        return sequence(kidsOf(tree, node), outcomes);
    }
  }
  return {
    evaluate: (node) => evaluate(node, emptyMap()),
    held: held,
    jobs: (node) => jobsAt(node, emptyMap(), true),
    valueNode: valueNode,
  };
}

function summarize(
  input: CodeInput,
  declaration: CodeDeclaration,
  summaryOf: (id: ValueId) => CodeSummary,
): CodeSummary {
  const root = declaration.root;
  if (root === undefined) return QUIET;
  const runs = bodyRuns(input, declaration.table, summaryOf);
  const parameters = declaration.parameters;
  const run = parameters === undefined ? runs.held(root) : runs.evaluate(root);
  const own = setFrom<RefOrigin>(parameters ?? []);
  let refs = emptyMap<string, CodeSummary["refs"][number]>();
  for (const ref of outerRefs(input.tree, root, run.refs)) {
    const origins = ref.origins.flatMap((origin) => {
      if (typeof origin === "number") return [];
      return [own.has(origin) ? origin : "outer" as const];
    });
    const sorted = sortedUnique(origins);
    refs = refs.set([ref.op, ...sorted].join(" "), {
      op: ref.op,
      origins: sorted,
    });
  }
  return {
    parameters: refs.size === 0 ? [] : parameters ?? [],
    waits: run.stops.has(CANCEL),
    late: [...run.stops].flatMap(([stop, place]) =>
      place.write === undefined
        ? []
        : [{ stop: stop, methods: place.write.methods }]
    ).sort((a, b) => compareText(a.stop, b.stop)),
    refs: [...refs].sort((a, b) => compareText(a[0], b[0])).map((entry) =>
      entry[1]
    ),
  };
}

/** One round. A recursive call reads the summary of the round before. */
function summaryRound(
  input: CodeInput,
  declarations: ReadonlyMap<ValueId, CodeDeclaration>,
  previous: ReadonlyMap<ValueId, CodeSummary>,
): {
  readonly settled: ReadonlyMap<ValueId, CodeSummary>;
  readonly recursive: boolean;
} {
  let active = emptySet<ValueId>();
  let recursive = false;
  let settled = emptyMap<ValueId, CodeSummary>();
  function summaryOf(id: ValueId): CodeSummary {
    const declaration = declarations.get(id);
    if (declaration === undefined) return input.imported.get(id) ?? QUIET;
    const known = settled.get(id);
    if (known !== undefined) return known;
    if (active.has(id)) {
      recursive = true;
      return previous.get(id) ?? QUIET;
    }
    active = active.add(id);
    const summary = summarize(input, declaration, summaryOf);
    settled = settled.set(id, summary);
    return summary;
  }
  for (const id of declarations.keys()) {
    const _summary = summaryOf(id);
  }
  return { settled: settled, recursive: recursive };
}

/** The summary of each function and constant of one module. */
export function summarizeCode(
  input: CodeInput,
): ReadonlyMap<ValueId, CodeSummary> {
  const declarations = mapFrom(
    input.declarations.map((
      declaration,
    ): [ValueId, CodeDeclaration] => [declaration.id, declaration]),
  );
  let settled: ReadonlyMap<ValueId, CodeSummary> = emptyMap();
  for (const _round of indices(declarations.size + 1)) {
    const round = summaryRound(input, declarations, settled);
    const stable = codeKeyOf(settled) === codeKeyOf(round.settled);
    settled = round.settled;
    if (!round.recursive || stable) break;
  }
  return settled;
}

/** Deterministic cache key of the summaries that an importer can read. */
export function codeKeyOf(
  summaries: ReadonlyMap<ValueId, CodeSummary>,
): string {
  return JSON.stringify(
    [...summaries].sort((a, b) => compareText(a[0], b[0])),
  );
}
