// The replay analysis of the validator: which idempotent calls a repeated run
// can succeed again, and which outer `Ref` values a run writes. It reads the IR
// alone. It follows a local, a function, and a constant of the module to the
// code that it holds. An imported value has only the effects of its type.

import {
  type Declaration,
  type Effects,
  type Expr,
  type ModuleIR,
  type Parameter,
  TIMEOUT_ERROR_ID,
  type Type,
} from "../ir.ts";
import { emptyMap, emptySet, mapFrom, setFrom } from "../runtime.ts";
import { exprChildren } from "./expr_walk.ts";
import type { World } from "./world_table.ts";
import { unfold } from "./typing.ts";

/** A time limit can interrupt the run here. */
const INTERRUPT = "interrupt";

type Methods = readonly string[];

/** A `make-ref` node, a local without a known value, or "outer". */
type Origin = Expr | string;

type RefWrite = { readonly set: boolean; readonly origins: readonly Origin[] };

/** What one run can do. */
type Trace = {
  /** The methods of the first idempotent call that can succeed. */
  readonly wrote: Methods;
  /** Each way to end early, with the methods that can succeed before it. */
  readonly ends: ReadonlyMap<string, Methods>;
  readonly refs: readonly RefWrite[];
};

/** The local of each finalizer outcome, with its fixed `_tag`. */
type Tags = ReadonlyMap<string, string>;

// deno-lint-ignore light-fp/pure-module -- A pure factory builds this immutable empty value.
const SILENT: Trace = { wrote: [], ends: emptyMap(), refs: [] };
const NO_EFFECTS: Effects = { failures: [], requirements: [] };
// deno-lint-ignore light-fp/pure-module -- A pure factory builds this immutable empty value.
const NO_TAGS: Tags = emptyMap();

function join(traces: readonly Trace[]): Trace {
  let ends = emptyMap<string, Methods>();
  for (const [end, methods] of traces.flatMap((trace) => [...trace.ends])) {
    const known = ends.get(end) ?? [];
    ends = ends.set(end, known.length > 0 ? known : methods);
  }
  return {
    wrote: traces.find((trace) => trace.wrote.length > 0)?.wrote ?? [],
    ends: ends,
    refs: [...setFrom(traces.flatMap((trace) => trace.refs))],
  };
}

/** `after`, when the methods of `wrote` can succeed before it. */
function following(wrote: Methods, after: Trace): Trace {
  return wrote.length === 0 ? after : {
    ...after,
    ends: mapFrom([...after.ends.keys()].map((end) => [end, wrote])),
  };
}

function chain(traces: readonly Trace[]): Trace {
  return traces.reduce(
    (before, next) => join([before, following(before.wrote, next)]),
    SILENT,
  );
}

function interleave(traces: readonly Trace[]): Trace {
  return traces.reduce(
    (before, next) => join([chain([before, next]), chain([next, before])]),
    SILENT,
  );
}

function everyExpr(root: Expr): readonly Expr[] {
  return [root, ...exprChildren(root).flatMap(everyExpr)];
}

/** The fields of a literal record. A literal `update` has no known fields. */
function fieldOf(record: Expr, name: string): Expr | undefined {
  return record.kind === "record"
    ? record.fields.find((field) => field.name === name)?.value
    : undefined;
}

export type Replay = {
  /** The methods that can succeed in the job `code` before the job fails. */
  readonly repeated: (code: Expr) => Methods;
  /** True when the code writes a `Ref` that it did not make. */
  readonly writesOuterRef: (code: Expr, setOnly: boolean) => boolean;
  /** The same for one job of a list or a record of Effect values. */
  readonly jobWritesOuterRef: (jobs: Expr, setOnly: boolean) => boolean;
  /** The same for the method `name` of a `layer` acquisition closure. */
  readonly methodWritesOuterRef: (acquire: Expr, name: string) => boolean;
};

export function createReplay(
  ir: ModuleIR,
  world: Pick<World, "env" | "methods" | "builtinInfo">,
): Replay {
  let locals: ReadonlyMap<string, Expr> | undefined;
  let finished = emptyMap<Expr, Trace>();
  let active = emptySet<Expr>();
  let cut = false;

  /** The value of each `bind` step of the module. */
  function values(): ReadonlyMap<string, Expr> {
    if (locals !== undefined) return locals;
    const roots = ir.declarations.flatMap((d) => {
      if (d.kind === "function") return [d.body];
      return d.kind === "constant" ? [d.value] : [];
    });
    const found = mapFrom(
      roots.flatMap(everyExpr).flatMap((expr) =>
        expr.kind !== "block" ? [] : expr.steps.flatMap((
          step,
        ): [string, Expr][] =>
          step.kind === "bind" ? [[step.binding.id, step.value]] : []
        )
      ),
    );
    locals = found;
    return found;
  }
  /** The expression that gives the value of `expr`. */
  function resolve(expr: Expr): Expr {
    if (expr.kind === "block") return resolve(expr.result);
    if (expr.kind === "reference") {
      const value = values().get(expr.target);
      return value === undefined ? expr : resolve(value);
    }
    if (expr.kind === "get") {
      const value = fieldOf(resolve(expr.record), expr.field);
      return value === undefined ? expr : resolve(value);
    }
    return expr;
  }
  function alternatives(expr: Expr): readonly Expr[] {
    if (expr.kind === "if") return [expr.then, expr.else];
    return expr.kind === "match" ? expr.arms.map((arm) => arm.body) : [];
  }
  function originsOf(ref: Expr): readonly Origin[] {
    const value = resolve(ref);
    if (value.kind === "make-ref") return [value];
    const options = alternatives(value);
    if (options.length > 0) return options.flatMap(originsOf);
    return [value.kind === "reference" ? value.target : "outer"];
  }

  function single(effects: Effects, waits: boolean): Trace {
    const ends = waits || effects.requirements.length > 0
      ? [...effects.failures, INTERRUPT]
      : effects.failures;
    return {
      wrote: effects.requirements.filter((capability) =>
        world.methods.get(capability)?.replayability === "idempotent"
      ),
      ends: mapFrom(ends.map((end): [string, Methods] => [end, []])),
      refs: [],
    };
  }
  function repeat(item: Trace): Trace {
    return join([item, { ...following(item.wrote, item), refs: [] }]);
  }
  function byType(type: Type, waits: boolean): Trace {
    const shape = unfold(world.env, type);
    if (shape.kind === "function") {
      return single(shape.effects, waits && shape.execution === "effect");
    }
    return shape.kind === "effect" || shape.kind === "stream" ||
        shape.kind === "sink"
      ? single(shape.effects, waits)
      : SILENT;
  }

  /** The run of a body, without the writes of the `Ref` values that it makes. */
  function enter(body: Expr, type: Type): Trace {
    const known = finished.get(body);
    if (known !== undefined) return known;
    if (active.has(body)) {
      cut = true;
      return byType(type, true);
    }
    active = active.add(body);
    const trace = visit(body, NO_TAGS);
    active = setFrom([...active].filter((other) => other !== body));
    const made = setFrom<Origin>(
      trace.refs.length === 0
        ? []
        : everyExpr(body).filter((expr) => expr.kind === "make-ref"),
    );
    const outside = {
      ...trace,
      refs: trace.refs.filter((ref) =>
        ref.origins.some((origin) => !made.has(origin))
      ),
    };
    finished = finished.set(body, outside);
    return outside;
  }
  function declared(target: string): Declaration | undefined {
    return ir.declarations.find((d) => d.id === target);
  }
  /** The run of the function, Effect, Stream, or Sink that `expr` gives. */
  function held(expr: Expr): Trace {
    const value = resolve(expr);
    const options = alternatives(value);
    if (options.length > 0) return join(options.map(held));
    switch (value.kind) {
      case "closure":
        return enter(value.body, value.type);
      case "defer":
        return held(value.job);
      case "unfold":
        return held(value.next);
      case "sink-for-each":
        return held(value.consume);
      case "buffer-stream":
        return held(value.stream);
      case "map-stream":
      case "map-effect":
        return chain([held(value.stream), held(value.transform)]);
      case "transduce-stream":
        return chain([held(value.stream), held(value.sink)]);
      case "race":
        return interleave([held(value.left), held(value.right)]);
      case "race-all":
        return interleave(jobs(value.jobs));
      case "reference": {
        const target = declared(value.target);
        if (target?.kind === "function") {
          return enter(target.body, target.type);
        }
        if (target?.kind === "constant") return held(target.value);
        // Only an importer of a waiting function knows that it can wait.
        return byType(value.type, value.target.startsWith("local:"));
      }
      default:
        return byType(value.type, true);
    }
  }
  function elements(expr: Expr): readonly Expr[] | undefined {
    const container = resolve(expr);
    if (container.kind === "array" || container.kind === "tuple") {
      return container.elements;
    }
    if (container.kind === "record") {
      return container.fields.map((field) => field.value);
    }
    // A list literal with a spread is a call of the builtin `concat`.
    return container.kind === "call" && builtinOf(container) === "concat"
      ? container.arguments.flatMap((part) => elements(part) ?? [part])
      : undefined;
  }
  function jobs(container: Expr): readonly Trace[] {
    return (elements(container) ?? [container]).map((job) => {
      const shape = unfold(world.env, job.type);
      if (shape.kind === "array") return repeat(byType(shape.element, true));
      if (shape.kind === "tuple") {
        return chain(shape.elements.map((type) => byType(type, true)));
      }
      return shape.kind === "record"
        ? chain(shape.fields.map((field) => byType(field.type, true)))
        : held(job);
    });
  }
  function builtinOf(
    expr: Extract<Expr, { readonly kind: "call" }>,
  ): string | undefined {
    return expr.callee.kind === "reference"
      ? world.builtinInfo.get(expr.callee.target)?.identity?.name
      : undefined;
  }
  function call(
    expr: Extract<Expr, { readonly kind: "call" }>,
    tags: Tags,
  ): Trace {
    const args = visitAll(expr.arguments, tags);
    const builtin = builtinOf(expr);
    if (builtin === "all") {
      const members = jobs(expr.arguments[0]);
      const options = expr.arguments[1];
      const bound = options === undefined
        ? undefined
        : fieldOf(options, "concurrency");
      const alone = bound === undefined ||
        (bound.kind === "literal" && bound.value === 1);
      return chain([args, alone ? chain(members) : interleave(members)]);
    }
    if (builtin !== undefined) {
      const callbacks = expr.arguments.filter((arg) =>
        unfold(world.env, arg.type).kind === "function"
      );
      return chain([args, repeat(chain(callbacks.map(held)))]);
    }
    const parameters = parametersOf(resolve(expr.callee));
    const run = held(expr.callee);
    return chain([visit(expr.callee, tags), args, {
      ...run,
      refs: run.refs.map((ref) => ({
        ...ref,
        origins: ref.origins.flatMap((origin) => {
          const index = parameters.findIndex((p) => p.id === origin);
          const value = expr.arguments[index];
          return value === undefined ? [origin] : originsOf(value);
        }),
      })),
    }]);
  }
  function parametersOf(callee: Expr): readonly Parameter[] {
    if (callee.kind === "closure") return callee.parameters;
    const declaration = callee.kind === "reference"
      ? declared(callee.target)
      : undefined;
    return declaration?.kind === "function" ? declaration.parameters : [];
  }
  function visitAll(exprs: readonly Expr[], tags: Tags): Trace {
    return chain(exprs.map((expr) => visit(expr, tags)));
  }

  function tagOf(expr: Expr, tags: Tags): string | undefined {
    const base = expr.kind === "get" && expr.field === "_tag"
      ? expr.record
      : expr;
    return base.kind === "reference" ? tags.get(base.target) : undefined;
  }
  /** The branches of an `if` that a fixed outcome tag permits. */
  function chosen(
    expr: Extract<Expr, { readonly kind: "if" }>,
    tags: Tags,
  ): readonly Expr[] {
    const test = expr.condition;
    if (
      test.kind !== "binary" ||
      (test.operator !== "===" && test.operator !== "!==")
    ) return [expr.then, expr.else];
    const tag = tagOf(test.left, tags) ?? tagOf(test.right, tags);
    const literal = [test.left, test.right].find((side) =>
      side.kind === "literal"
    );
    if (tag === undefined || literal?.kind !== "literal") {
      return [expr.then, expr.else];
    }
    return [
      (literal.value === tag) === (test.operator === "===")
        ? expr.then
        : expr.else,
    ];
  }
  function finalized(
    expr: Extract<Expr, { readonly kind: "ensure" }>,
    tags: Tags,
  ): Trace {
    const body = visit(expr.body, tags);
    const outcome = expr.finalizer.parameters[0]?.id;
    function after(tag: string): Trace {
      return visit(
        expr.finalizer.body,
        outcome === undefined ? tags : mapFrom([...tags, [outcome, tag]]),
      );
    }
    const failure = after("Failure");
    const interruption = after("Interrupted");
    const ends = [...body.ends].map(([end, before]): [string, Methods] => {
      const wrote = (end === INTERRUPT ? interruption : failure).wrote;
      return [end, wrote.length > 0 ? wrote : before];
    });
    return join([
      chain([body, after("Success")]),
      { ...SILENT, ends: mapFrom(ends) },
      { ...failure, wrote: [] },
      { ...interruption, wrote: [] },
    ]);
  }
  /** One evaluation of an expression. */
  function visit(expr: Expr, tags: Tags): Trace {
    switch (expr.kind) {
      case "closure":
      case "defer":
      case "layer":
      case "retry-schedule":
        return SILENT;
      case "call":
        return call(expr, tags);
      case "run":
      case "scoped":
        return chain([visit(expr.value, tags), held(expr.value)]);
      case "fork-scoped":
        return chain([visit(expr.job, tags), held(expr.job)]);
      case "uninterruptible":
        return held(expr.job);
      case "retry":
        return held(expr.job);
      case "retry-with-schedule": {
        const again = fieldOf(expr.options, "while") ??
          fieldOf(expr.options, "until");
        const job = held(expr.job);
        return chain([
          visit(expr.options, tags),
          again === undefined ? job : join([job, chain([held(again), job])]),
        ]);
      }
      case "repeat": {
        if (expr.options === null) return repeat(held(expr.job));
        const again = fieldOf(expr.options, "while") ??
          fieldOf(expr.options, "until");
        return chain([
          visit(expr.options, tags),
          repeat(chain([
            held(expr.job),
            again === undefined ? SILENT : held(again),
          ])),
        ]);
      }
      case "timeout": {
        const job = held(expr.job);
        const expired = mapFrom([[
          TIMEOUT_ERROR_ID,
          job.ends.get(INTERRUPT) ?? [],
        ]]);
        return chain([
          visit(expr.durationMs, tags),
          join([job, { ...SILENT, ends: expired }]),
        ]);
      }
      case "sleep":
        return chain([visit(expr.durationMs, tags), single(NO_EFFECTS, true)]);
      case "perform": {
        const own = world.methods.get(expr.capability)?.type.effects ??
          NO_EFFECTS;
        return chain([
          visitAll(expr.arguments, tags),
          single({
            failures: own.failures,
            requirements: [expr.capability, ...own.requirements],
          }, true),
        ]);
      }
      case "run-stream":
        return chain([
          visit(expr.stream, tags),
          visit(expr.sink, tags),
          repeat(chain([held(expr.stream), held(expr.sink)])),
        ]);
      case "set-ref":
      case "update-ref": {
        const operand = expr.kind === "set-ref" ? expr.value : expr.transform;
        return chain([
          visit(expr.ref, tags),
          visit(operand, tags),
          {
            ...SILENT,
            refs: [{
              set: expr.kind === "set-ref",
              origins: originsOf(expr.ref),
            }],
          },
          expr.kind === "set-ref" ? SILENT : held(operand),
        ]);
      }
      case "block":
        return visitAll(
          [...expr.steps.map((step) => step.value), expr.result],
          tags,
        );
      case "if":
        return chain([
          visit(expr.condition, tags),
          join(chosen(expr, tags).map((branch) => visit(branch, tags))),
        ]);
      case "match": {
        const tag = tagOf(expr.subject, tags);
        const reached = tag === undefined ? expr.arms : expr.arms.filter((
          arm,
          index,
        ) =>
          "value" in arm.pattern
            ? arm.pattern.value === tag
            : !expr.arms.slice(0, index).some((earlier) =>
              "value" in earlier.pattern && earlier.pattern.value === tag
            )
        );
        return chain([
          visit(expr.subject, tags),
          join(reached.map((arm) => visit(arm.body, tags))),
        ]);
      }
      case "catch": {
        const body = visit(expr.body, tags);
        const handled = setFrom<string>(expr.handlers.map((h) => h.error));
        return join([
          {
            ...body,
            ends: mapFrom([...body.ends].filter(([end]) => !handled.has(end))),
          },
          ...expr.handlers.map((handler) =>
            following(
              body.ends.get(handler.error) ?? [],
              visit(handler.body, tags),
            )
          ),
          ...(expr.defect === undefined
            ? []
            : [following(body.wrote, visit(expr.defect.body, tags))]),
        ]);
      }
      case "ensure":
        return finalized(expr, tags);
      case "with-resource":
        // The release returns the resource, so a new acquisition repeats nothing.
        return chain([
          { ...visit(expr.acquire.body, tags), wrote: [] },
          visit(expr.use.body, tags),
          { ...visit(expr.release.body, tags), wrote: [] },
        ]);
      default: {
        const children = exprChildren(expr);
        const own = {
          failures: expr.effects.failures.filter((error) =>
            !children.some((child) => child.effects.failures.includes(error))
          ),
          requirements: expr.effects.requirements.filter((capability) =>
            !children.some((child) =>
              child.effects.requirements.includes(capability)
            )
          ),
        };
        return chain([visitAll(children, tags), single(own, false)]);
      }
    }
  }

  function query<Answer>(run: () => Answer): Answer {
    const answer = run();
    // A recursive call had only its type, so no other query can use the result.
    if (cut) finished = emptyMap();
    cut = false;
    return answer;
  }
  function writes(traces: readonly Trace[], setOnly: boolean): boolean {
    return traces.some((trace) =>
      trace.refs.some((ref) => ref.set || !setOnly)
    );
  }
  return {
    repeated: (code) =>
      query(() =>
        [...held(code).ends].flatMap(([end, methods]) =>
          end === INTERRUPT || methods.length === 0 ? [] : [methods]
        )[0] ?? []
      ),
    writesOuterRef: (code, setOnly) =>
      query(() => writes([held(code)], setOnly)),
    jobWritesOuterRef: (container, setOnly) =>
      query(() => writes(jobs(container), setOnly)),
    methodWritesOuterRef: (acquire, name) =>
      query(() => {
        const method = acquire.kind === "closure"
          ? fieldOf(resolve(acquire.body), name)
          : undefined;
        return method !== undefined && writes([held(method)], false);
      }),
  };
}
