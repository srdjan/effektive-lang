// Collection checking. Prelude dispatch retains arity and lowering-fact policy.
import { kindOf, type NodeId, SyntaxKind } from "../syntax.ts";
import { arrowBody, recordFieldParts, unparen } from "../syntax_queries.ts";
import type { DiagnosticCode, RelatedSpan } from "../diagnostics.ts";
import type { CapabilityId, ErrorId } from "../ir.ts";
import { isOrderable } from "../check_binary.ts";
import {
  combine,
  EFFECT_ONLY,
  type EffectSet,
  PURE_EFFECTS,
} from "../effect_set.ts";
import type { NodeFact, NodeInfo } from "../tables.ts";
import type { TypeRef } from "../types.ts";
import { functionTypeToIr } from "../type_ir.ts";
import { showType } from "../type_show.ts";
import { emptySet } from "../runtime.ts";
import {
  type Arg,
  type BuiltinContext,
  concurrencyBound,
  concurrencyParameter,
  isEffectfulFunction,
  type LiteralRecordView,
  type SyntaxView,
} from "./context.ts";
import {
  direct,
  optionalLast,
  piped,
  type PreludeCallName,
  type Rows,
} from "./rows.ts";

export type CollectionContext =
  & Pick<
    BuiltinContext,
    | "table"
    | "argInfo"
    | "assignable"
    | "callback"
    | "finish"
    | "functionOf"
    | "isError"
    | "widen"
  >
  & Pick<SyntaxView, "tree" | "kids">
  & LiteralRecordView
  & {
    checkFit(
      node: NodeId,
      found: TypeRef,
      expected: TypeRef | undefined,
      what: string,
    ): CollectionContext;
    report(
      code: DiagnosticCode,
      message: string,
      node: NodeId,
    ): CollectionContext;
    reportRelated(
      code: DiagnosticCode,
      message: string,
      node: NodeId,
      related: readonly RelatedSpan[],
    ): CollectionContext;
    outerRefSets(root: NodeId): readonly RelatedSpan[];
    requireNonEmptyArray(
      node: NodeId,
      exprType: TypeRef,
      what: string,
    ): CollectionContext;
    fact(node: NodeId, fact: NodeFact): CollectionContext;
    inlineStreamCallback(name: string, arg: Arg): CollectionContext;
    suspendNonEffect(
      node: NodeId,
      expected: TypeRef | undefined,
    ): NodeInfo;
  };

/** The collection builtins that take an array first. */
type CollectionName =
  | "map"
  | "filter"
  | "filterMap"
  | "fold"
  | "reduce1"
  | "traverse";

/** True when a concurrency bound runs more than one fiber at a time. */
function isParallelConcurrency(
  bound: number | "unbounded" | undefined,
): boolean {
  return bound === "unbounded" || (bound !== undefined && bound > 1);
}

function checkConcurrentAllRefSets(
  c: CollectionContext,
  node: NodeId,
  arg: Arg,
): CollectionContext {
  if (arg.pre !== undefined) return c;
  const inner = unparen(c.tree, arg.node);
  const argKind = kindOf(c.tree, inner);
  let branches: NodeId[] = [];
  if (argKind === SyntaxKind.RecordExpr) {
    const fields = c.kids(inner);
    if (fields.some((f) => kindOf(c.tree, f) === SyntaxKind.SpreadField)) {
      return c;
    }
    for (const field of fields) {
      const parts = recordFieldParts(c.tree, field);
      if (parts?.value !== undefined) {
        branches[branches.length] = parts.value;
      }
    }
  } else if (argKind === SyntaxKind.ListExpr) {
    const elements = c.kids(inner);
    if (
      elements.some((el) => kindOf(c.tree, el) === SyntaxKind.SpreadElement)
    ) {
      return c;
    }
    branches = [...elements];
  }
  const sets = branches.flatMap((branch) => c.outerRefSets(branch));
  if (sets.length > 0) {
    c = c.reportRelated(
      "requirement-contract/003",
      "concurrent `all` cannot use `setRef` on an outer `Ref`; use atomic `updateRef` or create the `Ref` inside the branch",
      node,
      sets,
    );
  }
  return c;
}

function checkConcurrentMapRefSets(
  c: CollectionContext,
  node: NodeId,
  callbackArg: Arg,
  name: "map" | "filterMap",
): CollectionContext {
  if (callbackArg.pre !== undefined) return c;
  const inner = unparen(c.tree, callbackArg.node);
  if (kindOf(c.tree, inner) !== SyntaxKind.ArrowExpr) return c;
  const body = arrowBody(c.tree, inner);
  if (body === undefined) return c;
  const sets = c.outerRefSets(body);
  if (sets.length > 0) {
    c = c.reportRelated(
      "requirement-contract/003",
      `concurrent \`${name}\` cannot use \`setRef\` on an outer \`Ref\`; use atomic \`updateRef\` or create the \`Ref\` inside the callback`,
      node,
      sets,
    );
  }
  return c;
}

function allContainerInput(
  c: CollectionContext,
  arg: Arg,
  expected: TypeRef | undefined,
): NodeInfo {
  const table = c.table;
  if (arg.pre !== undefined) {
    return c.argInfo(arg, undefined);
  }
  const expectedNode = expected === undefined
    ? undefined
    : table.node(table.unfold(expected));
  const argKind = kindOf(c.tree, arg.node);
  if (argKind === SyntaxKind.RecordExpr) {
    const fields = c.kids(arg.node);
    if (fields.some((f) => kindOf(c.tree, f) === SyntaxKind.SpreadField)) {
      return c.argInfo(arg, undefined);
    }
    let seen = emptySet<string>();
    const eagerInfos: EffectSet[] = [];
    const liftedFields: {
      readonly name: string;
      readonly type: TypeRef;
      readonly optional: boolean;
    }[] = [];
    for (const field of fields) {
      const parts = recordFieldParts(c.tree, field);
      if (parts === undefined) {
        return c.argInfo(arg, undefined);
      }
      const duplicate = seen.has(parts.label);
      if (duplicate) {
        c = c.report(
          "type-mismatch/005",
          `the field \`${parts.label}\` appears twice`,
          parts.labelNode,
        );
      }
      seen = seen.add(parts.label);
      const valueNode = parts.value ?? field;
      const expectedField = expectedNode?.kind === "record"
        ? expectedNode.fields.find((f) => f.name === parts.label)?.type
        : undefined;
      const checked = c.suspendNonEffect(valueNode, expectedField);
      const unfolded = table.node(table.unfold(checked.type));
      if (unfolded.kind === "effect") {
        eagerInfos[eagerInfos.length] = checked;
        if (!duplicate) {
          liftedFields[liftedFields.length] = {
            name: parts.label,
            type: checked.type,
            optional: false,
          };
        }
      } else {
        eagerInfos[eagerInfos.length] = PURE_EFFECTS;
        const resultType = expectedField !== undefined
          ? checked.type
          : c.widen(checked.type);
        if (!duplicate) {
          liftedFields[liftedFields.length] = {
            name: parts.label,
            type: table.effect(
              resultType,
              checked.failures,
              checked.requirements,
            ),
            optional: false,
          };
        }
      }
    }
    return c.finish(
      arg.node,
      table.record(liftedFields),
      combine(eagerInfos),
    );
  }
  if (argKind === SyntaxKind.ListExpr) {
    const elements = c.kids(arg.node);
    if (
      elements.some((el) => kindOf(c.tree, el) === SyntaxKind.SpreadElement)
    ) {
      return c.argInfo(arg, undefined);
    }
    const isExpectedTuple = expectedNode?.kind === "tuple" &&
      expectedNode.elements.length === elements.length;
    const isExpectedArray = expectedNode?.kind === "array";
    const eagerInfos: EffectSet[] = [];
    const perElement: {
      readonly type: TypeRef;
      readonly result: TypeRef;
      readonly failures: readonly ErrorId[];
      readonly requirements: readonly CapabilityId[];
    }[] = [];
    for (const entry of elements.entries()) {
      const index = entry[0];
      const element = entry[1];
      let elementHint: TypeRef | undefined;
      if (isExpectedTuple) {
        elementHint = expectedNode.elements[index];
      } else if (isExpectedArray) {
        elementHint = expectedNode.element;
      }
      const checked = c.suspendNonEffect(element, elementHint);
      const unfolded = table.node(table.unfold(checked.type));
      if (unfolded.kind === "effect") {
        eagerInfos[eagerInfos.length] = checked;
        perElement[perElement.length] = {
          type: checked.type,
          result: unfolded.result,
          failures: unfolded.failures,
          requirements: unfolded.requirements,
        };
      } else {
        eagerInfos[eagerInfos.length] = PURE_EFFECTS;
        const resultType = elementHint !== undefined
          ? checked.type
          : c.widen(checked.type);
        perElement[perElement.length] = {
          type: table.effect(
            resultType,
            checked.failures,
            checked.requirements,
          ),
          result: resultType,
          failures: checked.failures,
          requirements: checked.requirements,
        };
      }
    }
    let common: TypeRef | undefined;
    let compatible = true;
    for (const item of perElement) {
      if (c.isError(item.result)) {
        common = table.error;
        break;
      }
      if (common === undefined) {
        common = item.result;
      } else if (c.assignable(item.result, common)) {
        // current common already covers this element
      } else if (c.assignable(common, item.result)) {
        common = item.result;
      } else {
        compatible = false;
        break;
      }
    }
    if (isExpectedTuple || (!isExpectedArray && !compatible)) {
      c = c.fact(arg.node, { kind: "list", shape: "tuple" });
      return c.finish(
        arg.node,
        table.tuple(perElement.map((item) => item.type)),
        combine(eagerInfos),
      );
    }
    c = c.fact(arg.node, { kind: "list", shape: "array" });
    const elementEffect = table.effect(
      common ?? table.never,
      perElement.flatMap((item) => item.failures),
      perElement.flatMap((item) => item.requirements),
    );
    return c.finish(
      arg.node,
      table.array(elementEffect),
      combine(eagerInfos),
    );
  }
  return c.argInfo(arg, undefined);
}

function allCall(
  c: CollectionContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const input = allContainerInput(c, args[0], expected);
  const table = c.table;
  const shape = table.node(table.unfold(input.type));
  let effectTypes: readonly TypeRef[] | undefined;
  if (shape.kind === "tuple") effectTypes = shape.elements;
  if (shape.kind === "record") {
    effectTypes = shape.fields.map((field) => field.type);
  }
  if (shape.kind === "array") effectTypes = [shape.element];
  const option = args[1] === undefined
    ? undefined
    : c.argInfo(args[1], undefined);
  const concurrencyResult = concurrencyBound(c, args[1], "all");
  c = concurrencyResult.state;
  const concurrency = concurrencyResult.bound;
  if (isParallelConcurrency(concurrency)) {
    c = checkConcurrentAllRefSets(c, node, args[0]);
  }
  if (effectTypes === undefined) {
    if (!c.isError(input.type)) {
      c = c.report(
        "type-mismatch/010",
        "`all` needs a tuple, record, or array of Effect values",
        args[0].node,
      );
    }
    return c.finish(
      node,
      table.error,
      combine([input, ...(option === undefined ? [] : [option])]),
    );
  }
  if (shape.kind === "record" && shape.fields.some((field) => field.optional)) {
    c = c.report(
      "type-mismatch/010",
      "`all` requires every record field to be present",
      args[0].node,
    );
  }
  const effects = effectTypes.map((type) => {
    const member = table.node(table.unfold(type));
    if (member.kind !== "effect") {
      if (!c.isError(type)) {
        c = c.report(
          "type-mismatch/010",
          "`all` requires an Effect value at every position",
          args[0].node,
        );
      }
      return { result: table.error, failures: [], requirements: [] };
    }
    return member;
  });
  const invocation = combine([
    ...effects.map((effect) => ({
      failures: effect.failures,
      requirements: effect.requirements,
      mode: "effect" as const,
    })),
    EFFECT_ONLY,
  ]);
  const results = effects.map((effect) => effect.result);
  let result: TypeRef;
  if (shape.kind === "tuple") {
    result = table.tuple(results);
  } else if (shape.kind === "record") {
    result = table.record(shape.fields.map((field, index) => ({
      name: field.name,
      type: results[index],
      optional: false,
    })));
  } else {
    result = table.array(results[0]);
  }
  const specialized = table.function({
    execution: "effect",
    parameters: args.length === 2
      ? [
        input.type,
        concurrencyParameter(table, concurrency),
      ]
      : [input.type],
    result: result,
    failures: invocation.failures,
    requirements: invocation.requirements,
  });
  c = c.fact(node, {
    kind: "builtin",
    name: "all",
    ir: functionTypeToIr(table, specialized),
  });
  return c.finish(
    node,
    result,
    combine([input, ...(option === undefined ? [] : [option]), invocation]),
  );
}

/** Checks the array that every collection builtin takes first. */
function collectionInput(
  c: CollectionContext,
  name: CollectionName,
  args: readonly Arg[],
): { readonly xs: NodeInfo; readonly element: TypeRef } {
  const xs = c.argInfo(args[0], undefined);
  return { xs: xs, element: arrayElement(c, name, args[0], xs) };
}

/** Records the builtin fact of a collection call and gives the call its result. */
function finishCollection(
  c: CollectionContext,
  node: NodeId,
  name: CollectionName,
  infos: readonly NodeInfo[],
  result: TypeRef,
  specialized: TypeRef,
): NodeInfo {
  c = c.fact(node, {
    kind: "builtin",
    name: name,
    ir: functionTypeToIr(c.table, specialized),
  });
  const invocation = c.table.node(specialized);
  return c.finish(
    node,
    result,
    invocation.kind === "function" && invocation.execution === "effect"
      ? combine([...infos, {
        failures: invocation.failures,
        requirements: invocation.requirements,
        mode: invocation.execution,
      }])
      : combine(infos),
  );
}

function mapStreamCall(
  c: CollectionContext,
  node: NodeId,
  xs: NodeInfo,
  source: Extract<ReturnType<CollectionContext["table"]["node"]>, {
    readonly kind: "stream";
  }>,
  args: readonly Arg[],
): NodeInfo {
  const concurrencyResult = concurrencyBound(c, args[2], "map");
  c = concurrencyResult.state;
  const concurrency = concurrencyResult.bound;
  if (isParallelConcurrency(concurrency)) {
    c = checkConcurrentMapRefSets(c, node, args[1], "map");
  }
  c = c.inlineStreamCallback("map", args[1]);
  const transform = c.callback(
    "map",
    args[1],
    [source.element],
    undefined,
    true,
  );
  if (isParallelConcurrency(concurrency)) {
    c = checkConcurrentMapRefSets(c, node, args[1], "map");
  }
  const fn = c.functionOf(transform.info.type);
  // Only a pure callback without options compiles to the pure operation.
  c = c.fact(
    node,
    args[2] === undefined && fn !== undefined && fn.execution === "pure" &&
      fn.failures.length === 0 && fn.requirements.length === 0
      ? { kind: "map-stream" }
      : { kind: "map-effect", concurrency: concurrency },
  );
  const type = c.table.stream(transform.result, [
    ...source.failures,
    ...(fn?.failures ?? []),
  ], [
    ...source.requirements,
    ...(fn?.requirements ?? []),
  ]);
  return c.finish(
    node,
    type,
    combine([
      xs,
      transform.info,
      ...(args[2] === undefined ? [] : [c.argInfo(args[2], undefined)]),
    ]),
  );
}

function mapCall(
  c: CollectionContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const xs = c.argInfo(args[0], undefined);
  const table = c.table;
  const unfolded = table.unfold(xs.type);
  const shape = table.node(unfolded);
  if (shape.kind === "stream" && c.assignable(xs.type, unfolded)) {
    return mapStreamCall(c, node, xs, shape, args);
  }
  let element: TypeRef;
  if (shape.kind === "array" && c.assignable(xs.type, unfolded)) {
    element = shape.element;
  } else {
    if (!c.isError(xs.type)) {
      c = c.report(
        "type-mismatch/010",
        `\`map\` needs an array or Stream as its first argument, but the value has type ${
          showType(table, xs.type)
        }`,
        args[0].node,
      );
    }
    element = table.error;
  }
  const cb = c.callback("map", args[1], [element], undefined, true);
  const result = table.array(cb.result);
  if (args[2] === undefined) {
    const specialized = callbackFunction(
      c,
      cb.info,
      [element],
      cb.result,
      (cbType) => [
        table.array(element),
        cbType,
      ],
      result,
    );
    return finishCollection(c, node, "map", [xs, cb.info], result, specialized);
  }
  const concurrencyResult = concurrencyBound(c, args[2], "map");
  c = concurrencyResult.state;
  const concurrency = concurrencyResult.bound;
  if (isParallelConcurrency(concurrency)) {
    c = checkConcurrentMapRefSets(c, node, args[1], "map");
  }
  const opt = c.argInfo(args[2], undefined);
  const fn = c.functionOf(cb.info.type);
  const failures = fn?.failures ?? [];
  const requirements = fn?.requirements ?? [];
  const callbackType = table.function({
    execution: "effect",
    parameters: [element],
    result: cb.result,
    failures: failures,
    requirements: requirements,
  });
  const specialized = table.function({
    execution: "effect",
    parameters: [
      table.array(element),
      callbackType,
      concurrencyParameter(table, concurrency),
    ],
    result: result,
    failures: failures,
    requirements: requirements,
  });
  return finishCollection(
    c,
    node,
    "traverse",
    [xs, cb.info, opt],
    result,
    specialized,
  );
}

function filterCall(
  c: CollectionContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const input = collectionInput(c, "filter", args);
  const xs = input.xs;
  const element = input.element;
  const table = c.table;
  const cb = c.callback("filter", args[1], [element], table.boolean, true);
  c = c.checkFit(
    args[1].node,
    cb.result,
    table.boolean,
    "the predicate result",
  );
  const result = table.array(element);
  const specialized = callbackFunction(
    c,
    cb.info,
    [element],
    table.boolean,
    (cbType) => [result, cbType],
    result,
  );
  return finishCollection(
    c,
    node,
    "filter",
    [xs, cb.info],
    result,
    specialized,
  );
}

function foldCall(
  c: CollectionContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const input = collectionInput(c, "fold", args);
  const xs = input.xs;
  const element = input.element;
  const table = c.table;
  const initial = c.argInfo(args[1], expected);
  const accumulator = expected ?? c.widen(initial.type);
  c = c.checkFit(args[1].node, initial.type, accumulator, "the initial value");
  const cb = c.callback(
    "fold",
    args[2],
    [accumulator, element],
    accumulator,
    true,
  );
  c = c.checkFit(args[2].node, cb.result, accumulator, "the callback result");
  const specialized = callbackFunction(
    c,
    cb.info,
    [accumulator, element],
    accumulator,
    (cbType) => [table.array(element), accumulator, cbType],
    accumulator,
  );
  return finishCollection(
    c,
    node,
    "fold",
    [xs, initial, cb.info],
    accumulator,
    specialized,
  );
}

/**
 * `sort` takes an array and an optional pure key function. The element, or the
 * key without a key function, must be orderable. The instance keeps the unfolded
 * array type, so the result fits an array of an identity.
 */
function sortCall(
  c: CollectionContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const table = c.table;
  const xs = c.argInfo(args[0], undefined);
  const unfolded = table.unfold(xs.type);
  const shape = table.node(unfolded);
  const array = shape.kind === "array" && c.assignable(xs.type, unfolded)
    ? shape
    : undefined;
  if (array === undefined && !c.isError(xs.type)) {
    c = c.report(
      "type-mismatch/003",
      `the argument has type ${
        showType(table, xs.type)
      }, but an array is expected`,
      args[0].node,
    );
  }
  const element = array?.element ?? table.error;
  const parameters: TypeRef[] = [unfolded];
  const infos: NodeInfo[] = [xs];
  if (args[1] === undefined) {
    if (array !== undefined && !isOrderable(table, element)) {
      c = c.report(
        "type-mismatch/003",
        `the argument has type ${
          showType(table, xs.type)
        }, but an array of an orderable type is expected`,
        args[0].node,
      );
    }
  } else {
    const key = c.callback("sort", args[1], [element], undefined, false);
    if (!c.isError(key.result) && !isOrderable(table, key.result)) {
      c = c.report(
        "type-mismatch/003",
        `the key has type ${
          showType(table, key.result)
        }, but an orderable type is expected`,
        args[1].node,
      );
    }
    parameters[parameters.length] = table.function({
      execution: "pure",
      parameters: [element],
      result: key.result,
      failures: [],
      requirements: [],
    });
    infos[infos.length] = key.info;
  }
  c = c.fact(node, {
    kind: "builtin",
    name: "sort",
    ir: functionTypeToIr(
      table,
      table.function({
        execution: "pure",
        parameters: parameters,
        result: unfolded,
        failures: [],
        requirements: [],
      }),
    ),
  });
  return c.finish(node, unfolded, combine(infos));
}

function arrayElement(
  c: CollectionContext,
  name: string,
  arg: Arg,
  info: NodeInfo,
): TypeRef {
  const unfolded = c.table.unfold(info.type);
  const node = c.table.node(unfolded);
  if (node.kind === "array" && c.assignable(info.type, unfolded)) {
    return node.element;
  }
  if (!c.isError(info.type)) {
    c = c.report(
      "type-mismatch/010",
      `\`${name}\` needs an array as its first argument, but the value has type ${
        showType(c.table, info.type)
      }`,
      arg.node,
    );
  }
  return c.table.error;
}

/**
 * The specialized type of map, filter or fold. A pure callback gives a pure
 * type. An effectful callback makes the call run as an effect with the
 * callback failures and requirements.
 */
function callbackFunction(
  c: CollectionContext,
  callback: NodeInfo,
  parameters: readonly TypeRef[],
  callbackResult: TypeRef,
  outer: (callback: TypeRef) => readonly TypeRef[],
  result: TypeRef,
): TypeRef {
  const fn = c.functionOf(callback.type);
  const failures = fn?.failures ?? [];
  const requirements = fn?.requirements ?? [];
  const effectful = fn !== undefined && isEffectfulFunction(fn);
  const execution = effectful ? "effect" : "pure";
  return c.table.function({
    execution: execution,
    parameters: outer(c.table.function({
      execution: execution,
      parameters: parameters,
      result: callbackResult,
      failures: failures,
      requirements: requirements,
    })),
    result: result,
    failures: failures,
    requirements: requirements,
  });
}

function filterMapCall(
  c: CollectionContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const input = collectionInput(c, "filterMap", args);
  const xs = input.xs;
  const element = input.element;
  const table = c.table;
  const expectedShape = expected === undefined
    ? undefined
    : table.node(table.unfold(expected));
  const expectedElement = expectedShape?.kind === "array"
    ? expectedShape.element
    : undefined;
  const expectedCallbackResult = expectedElement === undefined
    ? undefined
    : table.option(expectedElement);
  const cb = c.callback(
    "filterMap",
    args[1],
    [element],
    expectedCallbackResult,
    true,
  );
  const optionElement = table.optionElementOf(cb.result);
  let outElement: TypeRef;
  if (optionElement !== undefined) {
    outElement = optionElement;
  } else {
    if (!c.isError(cb.result)) {
      c = c.report(
        "type-mismatch/003",
        `the callback result has type ${
          showType(table, cb.result)
        }, but an Option is expected`,
        args[1].node,
      );
    }
    outElement = table.error;
  }
  const result = table.array(outElement);
  const callbackResult = table.option(outElement);
  if (args[2] === undefined) {
    const specialized = callbackFunction(
      c,
      cb.info,
      [element],
      callbackResult,
      (cbType) => [table.array(element), cbType],
      result,
    );
    return finishCollection(
      c,
      node,
      "filterMap",
      [xs, cb.info],
      result,
      specialized,
    );
  }
  const concurrencyResult = concurrencyBound(c, args[2], "filterMap");
  c = concurrencyResult.state;
  const concurrency = concurrencyResult.bound;
  if (isParallelConcurrency(concurrency)) {
    c = checkConcurrentMapRefSets(c, node, args[1], "filterMap");
  }
  const opt = c.argInfo(args[2], undefined);
  const fn = c.functionOf(cb.info.type);
  const failures = fn?.failures ?? [];
  const requirements = fn?.requirements ?? [];
  const callbackType = table.function({
    execution: "effect",
    parameters: [element],
    result: callbackResult,
    failures: failures,
    requirements: requirements,
  });
  const specialized = table.function({
    execution: "effect",
    parameters: [
      table.array(element),
      callbackType,
      concurrencyParameter(table, concurrency),
    ],
    result: result,
    failures: failures,
    requirements: requirements,
  });
  return finishCollection(
    c,
    node,
    "filterMap",
    [xs, cb.info, opt],
    result,
    specialized,
  );
}

function reduce1Call(
  c: CollectionContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const input = collectionInput(c, "reduce1", args);
  const xs = input.xs;
  const element = input.element;
  const table = c.table;
  const unfolded = table.unfold(xs.type);
  const isValidArray = table.node(unfolded).kind === "array" &&
    c.assignable(xs.type, unfolded);
  if (isValidArray && args[0].pre === undefined) {
    c = c.requireNonEmptyArray(
      args[0].node,
      xs.type,
      "the argument of `reduce1`",
    );
  }
  const cb = c.callback(
    "reduce1",
    args[1],
    [element, element],
    element,
    true,
  );
  c = c.checkFit(args[1].node, cb.result, element, "the callback result");
  const specialized = callbackFunction(
    c,
    cb.info,
    [element, element],
    element,
    (cbType) => [table.array(element), cbType],
    element,
  );
  return finishCollection(
    c,
    node,
    "reduce1",
    [xs, cb.info],
    element,
    specialized,
  );
}

export function collectionRows(): Pick<
  Rows<PreludeCallName, CollectionContext>,
  "all" | "map" | "sort" | "filter" | "filterMap" | "fold" | "reduce1"
> {
  return {
    all: {
      prologue: optionalLast(
        1,
        "`all` takes an Effect collection and an optional concurrency record",
      ),
      handle: (c, node, _name, args, expected) =>
        allCall(c, node, args, expected),
    },
    map: {
      prologue: optionalLast(
        2,
        "`map` takes a collection, a callback, and an optional concurrency record",
      ),
      handle: (c, node, _name, args) => mapCall(c, node, args),
    },
    sort: {
      prologue: optionalLast(
        1,
        "`sort` takes an array and an optional key function",
      ),
      handle: (c, node, _name, args) => sortCall(c, node, args),
    },
    filter: {
      prologue: piped(2, "pure", {}),
      handle: (c, node, _name, args) => filterCall(c, node, args),
    },
    filterMap: {
      prologue: {
        ...optionalLast(
          2,
          "`filterMap` takes an array, a callback, and an optional concurrency record",
        ),
        pipeline: "direct",
      },
      handle: (c, node, _name, args, expected) =>
        filterMapCall(c, node, args, expected),
    },
    fold: {
      prologue: piped(3, "pure", {}),
      handle: (c, node, _name, args, expected) =>
        foldCall(c, node, args, expected),
    },
    reduce1: {
      prologue: direct(2, "pure", {}),
      handle: (c, node, _name, args) => reduce1Call(c, node, args),
    },
  };
}
