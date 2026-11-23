// Layer construction, composition and provision checking.
import type { TypeEnv } from "../signatures.ts";
import type { DiagnosticCode } from "../diagnostics.ts";
import { serviceOfCapability } from "../ids.ts";
import type { ServiceId, ValueId } from "../ir.ts";
import { kindOf, type NodeId, SyntaxKind } from "../syntax.ts";
import {
  combine,
  EFFECT_ONLY,
  type EffectSet,
  PURE_EFFECTS,
  without,
} from "../effect_set.ts";
import type { NodeFact, NodeInfo } from "../tables.ts";
import type {
  Arg,
  BuiltinContext,
  FunctionNode,
  ResolveView,
  SyntaxView,
} from "./context.ts";
import { direct, piped, type PreludeCallName, type Rows } from "./rows.ts";
import { typeFromIr } from "../type_ir.ts";
import { setFrom } from "../runtime.ts";
export type LayerContext =
  & Pick<
    BuiltinContext,
    "table" | "assignable" | "argInfo" | "finish" | "isError"
  >
  & Pick<SyntaxView, "tree">
  & ResolveView
  & {
    report(code: DiagnosticCode, message: string, node: NodeId): LayerContext;
    fact(node: NodeId, fact: NodeFact): LayerContext;
    readonly services: Pick<TypeEnv["services"], "get">;
    jobFunction(
      name: string,
      arg: Arg,
      info: NodeInfo,
    ): FunctionNode | undefined;
  };

function provideCall(
  c: LayerContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const providerInfo = c.argInfo(args[0], undefined);
  const job = c.argInfo(args[1], undefined);
  const providerNode = kindOf(c.tree, args[0].node) === SyntaxKind.NameExpr
    ? args[0].node
    : undefined;
  const target = providerNode === undefined
    ? undefined
    : c.targets.get(providerNode);
  const providerType = c.table.node(c.table.unfold(providerInfo.type));
  let provider: ValueId | undefined;
  if (target?.kind === "provider" && providerType.kind === "provider") {
    provider = target.id;
  } else if (
    providerType.kind !== "provider" && !c.isError(providerInfo.type)
  ) {
    c = c.report(
      "type-mismatch/010",
      "`provide` needs a Layer value",
      args[0].node,
    );
  }
  c = c.fact(node, { kind: "provide", provider: provider });
  const fn = c.jobFunction("provide", args[1], job);
  const construction = combine([providerInfo, job]);
  const supplied = providerType.kind === "provider"
    ? providerType.provides
    : [];
  const acquisition: EffectSet = providerType.kind === "provider"
    ? {
      failures: providerType.failures,
      requirements: providerType.requirements,
      mode: "effect",
    }
    : PURE_EFFECTS;
  const invocation: EffectSet = fn === undefined ? PURE_EFFECTS : {
    failures: fn.failures,
    requirements: without(fn.requirements, supplied),
    mode: fn.execution,
  };
  return c.finish(
    node,
    fn?.result ?? c.table.error,
    combine([construction, invocation, acquisition, EFFECT_ONLY]),
  );
}

function layerCall(
  c: LayerContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const target = kindOf(c.tree, args[0].node) === SyntaxKind.NameExpr
    ? c.targets.get(args[0].node)
    : undefined;
  const service: ServiceId | undefined = target?.kind === "service"
    ? target.id
    : undefined;
  c = c.fact(node, { kind: "layer", service: service });
  if (service === undefined) {
    c = c.report(
      "type-mismatch/010",
      "`layer` needs a declared service name",
      args[0].node,
    );
  }
  if (kindOf(c.tree, args[1].node) !== SyntaxKind.ArrowExpr) {
    c = c.report(
      "type-mismatch/010",
      "`layer` needs an inline acquisition callback",
      args[1].node,
    );
  }
  const declaration = service === undefined
    ? undefined
    : c.services.get(service);
  // The method shapes of the service give the final record its field types.
  const acquire = c.argInfo(
    args[1],
    declaration === undefined ? undefined : c.table.function({
      execution: "effect",
      parameters: [],
      result: c.table.record(declaration.methods.map((m) => ({
        name: m.name,
        type: typeFromIr(c.table, m.type),
        optional: false,
      }))),
      failures: [],
      requirements: [],
    }),
  );
  const fn = c.jobFunction("layer", args[1], acquire);
  const implementation = fn === undefined
    ? undefined
    : c.table.node(c.table.unfold(fn.result));
  if (declaration !== undefined && implementation?.kind === "record") {
    if (implementation.fields.length !== declaration.methods.length) {
      c = c.report(
        "type-mismatch/010",
        "`layer` must implement exactly the service methods",
        args[1].node,
      );
    }
    for (const method of declaration.methods) {
      const field = implementation.fields.find((f) => f.name === method.name);
      if (
        field === undefined || field.optional ||
        !c.assignable(field.type, typeFromIr(c.table, method.type))
      ) {
        c = c.report(
          "type-mismatch/010",
          `\`layer\` method ${method.name} does not fit its service contract`,
          args[1].node,
        );
      }
    }
  } else if (fn !== undefined) {
    c = c.report(
      "type-mismatch/010",
      "`layer` acquisition must return a service method record",
      args[1].node,
    );
  }
  const provides = declaration?.methods.map((m) => m.id) ?? [];
  if (fn?.requirements.some((r) => provides.includes(r))) {
    c = c.report(
      "type-mismatch/010",
      "`layer` acquisition cannot require a method it provides",
      args[1].node,
    );
  }
  const type = c.table.provider({
    provides: provides,
    execution: "effect",
    failures: fn?.failures ?? [],
    requirements: fn?.requirements ?? [],
  });
  return c.finish(node, type, acquire);
}

function mergeLayersCall(
  c: LayerContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const left = c.argInfo(args[0], undefined);
  const right = c.argInfo(args[1], undefined);
  const a = c.table.node(c.table.unfold(left.type));
  const b = c.table.node(c.table.unfold(right.type));
  if (a.kind !== "provider" || b.kind !== "provider") {
    if (!c.isError(left.type) && !c.isError(right.type)) {
      c = c.report(
        "type-mismatch/010",
        "`mergeLayers` needs two Layer values",
        node,
      );
    }
    return c.finish(node, c.table.error, combine([left, right]));
  }
  const services = setFrom(a.provides.map(serviceOfCapability));
  if (b.provides.some((id) => services.has(serviceOfCapability(id)))) {
    c = c.report(
      "type-mismatch/010",
      "`mergeLayers` cannot provide one service twice",
      node,
    );
  }
  const type = c.table.provider({
    provides: [...a.provides, ...b.provides],
    execution: "effect",
    failures: [...a.failures, ...b.failures],
    requirements: [...a.requirements, ...b.requirements],
  });
  return c.finish(node, type, combine([left, right]));
}

export function layerRows(): Pick<
  Rows<PreludeCallName, LayerContext>,
  "provide" | "layer" | "mergeLayers"
> {
  return {
    provide: {
      prologue: piped(2, "effect", {
        bailFact: { kind: "provide", provider: undefined },
      }),
      handle: (c, node, _name, args) => provideCall(c, node, args),
    },
    layer: {
      prologue: direct(2, "pure", {
        bailFact: { kind: "layer", service: undefined },
      }),
      handle: (c, node, _name, args) => layerCall(c, node, args),
    },
    mergeLayers: {
      prologue: direct(2, "pure", { fact: { kind: "merge-layers" } }),
      handle: (c, node, _name, args) => mergeLayersCall(c, node, args),
    },
  };
}
