// Layer construction, composition and provision checking.
import type { TypeEnv } from "../signatures.ts";
import type { DiagnosticCode, RelatedSpan } from "../diagnostics.ts";
import { serviceOfCapability, shortName } from "../ids.ts";
import type { CapabilityId, Replayability, ServiceId } from "../ir.ts";
import { SCOPE_CAPABILITY } from "../ir.ts";
import type { ContractEntry } from "../contract_origins.ts";
import { kindOf, type NodeId, SyntaxKind } from "../syntax.ts";
import { arrowBody, recordFieldParts, unparen } from "../syntax_queries.ts";
import {
  combine,
  EFFECT_ONLY,
  type EffectSet,
  PURE_EFFECTS,
  without,
} from "../effect_set.ts";
import type { NodeFact, NodeInfo } from "../tables.ts";
import type { TypeRef } from "../types.ts";
import { typeFromIr } from "../type_ir.ts";
import { emptySet, setFrom } from "../runtime.ts";
import type {
  Arg,
  BuiltinContext,
  ResolveView,
  SyntaxView,
} from "./context.ts";
import { direct, piped, type PreludeCallName, type Rows } from "./rows.ts";

export type LayerContext =
  & Pick<
    BuiltinContext,
    "table" | "assignable" | "argInfo" | "finish" | "isError"
  >
  & Pick<SyntaxView, "tree" | "kids">
  & ResolveView
  & {
    fact(node: NodeId, fact: NodeFact): LayerContext;
    report(code: DiagnosticCode, message: string, node: NodeId): LayerContext;
    reportRelated(
      code: DiagnosticCode,
      message: string,
      node: NodeId,
      related: readonly RelatedSpan[],
    ): LayerContext;
    originsOf(
      root: NodeId,
      entries: readonly ContractEntry[],
    ): readonly RelatedSpan[];
    layerAcquireInfo(
      arg: Arg,
      expected: TypeRef | undefined,
      recordType: TypeRef,
    ): NodeInfo;
    readonly services: Pick<TypeEnv["services"], "get">;
    suspendNonProvider(
      node: NodeId,
      expected: TypeRef | undefined,
    ): NodeInfo;
  };

function provideCall(
  c: LayerContext,
  node: NodeId,
  args: readonly Arg[],
  expected: TypeRef | undefined,
): NodeInfo {
  const providerInfo = c.argInfo(args[0], undefined);
  const job = c.suspendNonProvider(args[1].node, expected);
  const providerType = c.table.node(c.table.unfold(providerInfo.type));
  const targetType = c.table.node(c.table.unfold(job.type));
  if (providerType.kind !== "provider" && !c.isError(providerInfo.type)) {
    c = c.report(
      "type-mismatch/010",
      "`provide` needs a Layer value",
      args[0].node,
    );
  }
  if (targetType.kind === "provider") {
    c = c.fact(node, { kind: "provide-layer" });
    if (providerType.kind !== "provider") {
      return c.finish(node, c.table.error, combine([providerInfo, job]));
    }
    const type = c.table.provider({
      provides: targetType.provides,
      execution: "effect",
      failures: [...providerType.failures, ...targetType.failures],
      requirements: [
        ...providerType.requirements,
        ...without(targetType.requirements, providerType.provides),
      ],
    });
    return c.finish(node, type, combine([providerInfo, job]));
  }
  const supplied = providerType.kind === "provider"
    ? providerType.provides
    : [];
  if (supplied.length > 0) {
    c = c.fact(node, {
      kind: "provide",
      supplied: supplied,
      job: args[1].node,
    });
  }
  const acquisition: EffectSet = providerType.kind === "provider"
    ? {
      failures: providerType.failures,
      requirements: providerType.requirements,
      mode: "effect",
    }
    : PURE_EFFECTS;
  const invocation: EffectSet = {
    failures: job.failures,
    requirements: without(job.requirements, supplied),
    mode: job.mode,
  };
  return c.finish(
    node,
    job.type,
    combine([providerInfo, invocation, acquisition, EFFECT_ONLY]),
  );
}

/** Finds the field value node for `methodName` in an inline layer acquisition body, if present. */
function methodBodyNode(
  c: LayerContext,
  acquireNode: NodeId,
  methodName: string,
): NodeId | undefined {
  let result: NodeId | undefined = unparen(c.tree, acquireNode);
  if (kindOf(c.tree, result) === SyntaxKind.Block) {
    result = c.kids(result).at(-1);
    if (result !== undefined) result = unparen(c.tree, result);
  }
  if (
    result === undefined || kindOf(c.tree, result) !== SyntaxKind.RecordExpr
  ) {
    return undefined;
  }
  for (const field of c.kids(result)) {
    const parts = recordFieldParts(c.tree, field);
    if (parts?.label === methodName) return parts.value ?? field;
  }
  return undefined;
}

function replayabilityCompatible(
  expected: Replayability | undefined,
  actual: Replayability | undefined,
): boolean {
  if (expected === undefined) return true;
  if (expected === "readonly") return actual === "readonly";
  return actual === "readonly" || actual === "idempotent";
}

function methodReplayabilityError(
  c: LayerContext,
  serviceName: string,
  methodName: string,
  expected: Replayability,
  bodyRoot: NodeId,
  incompatible: readonly CapabilityId[],
): LayerContext {
  const unwrapped = unparen(c.tree, bodyRoot);
  const originRoot = kindOf(c.tree, unwrapped) === SyntaxKind.ArrowExpr
    ? arrowBody(c.tree, unwrapped)
    : bodyRoot;
  const related = originRoot === undefined ? [] : c.originsOf(
    originRoot,
    incompatible.map((cap) => ({
      kind: "requirement" as const,
      capability: cap,
    })),
  );
  const names = incompatible.map(shortName).join(", ");
  if (expected === "readonly") {
    const verb = incompatible.length === 1 ? "is" : "are";
    return c.reportRelated(
      "requirement-contract/003",
      `\`layer\` method ${serviceName}.${methodName} is declared \`readonly\` and cannot call ${names}, which ${verb} not declared \`readonly\``,
      bodyRoot,
      related,
    );
  }
  const verb = incompatible.length === 1 ? "is" : "are";
  return c.reportRelated(
    "requirement-contract/003",
    `\`layer\` method ${serviceName}.${methodName} is declared \`idempotent\` and cannot call ${names}, which ${verb} not declared \`readonly\` or \`idempotent\``,
    bodyRoot,
    related,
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
  const declaration = service === undefined
    ? undefined
    : c.services.get(service);
  if (
    declaration !== undefined &&
    declaration.methods.some((m) => m.borrows?.some((b) => b))
  ) {
    c = c.report(
      "type-mismatch/010",
      `\`layer\` cannot implement ${declaration.name}: service methods with \`borrow\` parameters are host-interface only`,
      args[0].node,
    );
  }
  const methodRecordType = declaration === undefined
    ? undefined
    : c.table.record(declaration.methods.map((m) => ({
      name: m.name,
      type: typeFromIr(c.table, m.type),
      optional: false,
    })));
  // The method shapes of the service give the final record its field types,
  // while allowing individual methods to capture external service requirements.
  const acquire = methodRecordType === undefined
    ? c.argInfo(args[1], undefined)
    : c.layerAcquireInfo(args[1], methodRecordType, methodRecordType);
  const implementation = c.isError(acquire.type)
    ? undefined
    : c.table.node(c.table.unfold(acquire.type));
  const provides = declaration?.methods.map((m) => m.id) ?? [];
  const capturedRequirements: CapabilityId[] = [];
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
      const fieldNode = field === undefined
        ? undefined
        : c.table.node(c.table.unfold(field.type));
      const expectedMethodType = typeFromIr(c.table, method.type);
      let fitExpected = expectedMethodType;
      if (fieldNode?.kind === "function") {
        const spec = {
          execution: method.type.execution,
          parameters: method.type.parameters.map((p) => typeFromIr(c.table, p)),
          result: typeFromIr(c.table, method.type.result),
          failures: method.type.effects.failures,
          requirements: fieldNode.requirements,
        };
        fitExpected = c.table.function(
          method.type.borrows === undefined
            ? spec
            : { ...spec, borrows: method.type.borrows },
        );
      }
      if (
        field === undefined || field.optional ||
        !c.assignable(field.type, fitExpected)
      ) {
        c = c.report(
          "type-mismatch/010",
          `\`layer\` method ${method.name} does not fit its service contract`,
          args[1].node,
        );
      }
      if (fieldNode?.kind === "function") {
        const bodyAt = methodBodyNode(c, args[1].node, method.name) ??
          args[1].node;
        if (fieldNode.requirements.includes(SCOPE_CAPABILITY)) {
          c = c.report(
            "type-mismatch/010",
            `\`layer\` method ${method.name} cannot require \`Scope\``,
            bodyAt,
          );
        }
        if (fieldNode.requirements.some((r) => provides.includes(r))) {
          c = c.report(
            "type-mismatch/010",
            `\`layer\` method ${method.name} cannot require a method it provides`,
            bodyAt,
          );
        }
        if (method.replayability !== undefined) {
          const incompatible = fieldNode.requirements.filter((cap) => {
            if (cap === SCOPE_CAPABILITY || provides.includes(cap)) {
              return false;
            }
            const svcId = serviceOfCapability(cap);
            const svc = svcId === undefined ? undefined : c.services.get(svcId);
            const targetMethod = svc?.methods.find((m) => m.id === cap);
            return targetMethod === undefined ||
              !replayabilityCompatible(
                method.replayability,
                targetMethod.replayability,
              );
          });
          if (incompatible.length > 0) {
            c = methodReplayabilityError(
              c,
              declaration.name,
              method.name,
              method.replayability,
              bodyAt,
              incompatible,
            );
          }
        }
        for (const req of fieldNode.requirements) {
          if (req !== SCOPE_CAPABILITY && !provides.includes(req)) {
            capturedRequirements[capturedRequirements.length] = req;
          }
        }
      }
    }
  } else if (implementation !== undefined) {
    c = c.report(
      "type-mismatch/010",
      "`layer` acquisition must return a service method record",
      args[1].node,
    );
  }
  if (acquire.requirements.some((r) => provides.includes(r))) {
    c = c.report(
      "type-mismatch/010",
      "`layer` acquisition cannot require a method it provides",
      args[1].node,
    );
  }
  const type = c.table.provider({
    provides: provides,
    execution: "effect",
    failures: acquire.failures,
    requirements: [
      ...without(acquire.requirements, [SCOPE_CAPABILITY]),
      ...capturedRequirements,
    ],
  });
  return c.finish(node, type, PURE_EFFECTS);
}

function mergeLayersCall(
  c: LayerContext,
  node: NodeId,
  args: readonly Arg[],
): NodeInfo {
  const infos = args.map((arg) => c.argInfo(arg, undefined));
  const providers = infos.map((info) =>
    c.table.node(c.table.unfold(info.type))
  );
  const layerTypes = providers.filter((p) => p.kind === "provider");
  if (layerTypes.length !== providers.length) {
    if (!infos.some((info) => c.isError(info.type))) {
      c = c.report(
        "type-mismatch/010",
        "`mergeLayers` needs Layer values",
        node,
      );
    }
    return c.finish(node, c.table.error, combine(infos));
  }
  let seen = emptySet<ServiceId | undefined>();
  let duplicate = false;
  for (const layerType of layerTypes) {
    const own = setFrom(layerType.provides.map(serviceOfCapability));
    if ([...own].some((svc) => seen.has(svc))) {
      duplicate = true;
      break;
    }
    seen = setFrom([...seen, ...own]);
  }
  if (duplicate) {
    c = c.report(
      "type-mismatch/010",
      "`mergeLayers` cannot provide one service twice",
      node,
    );
  }
  const type = c.table.provider({
    provides: layerTypes.flatMap((p) => p.provides),
    execution: "effect",
    failures: layerTypes.flatMap((p) => p.failures),
    requirements: layerTypes.flatMap((p) => p.requirements),
  });
  return c.finish(node, type, combine(infos));
}

export function layerRows(): Pick<
  Rows<PreludeCallName, LayerContext>,
  "provide" | "layer" | "mergeLayers"
> {
  return {
    provide: {
      prologue: piped(2, "effect", {
        fact: { kind: "provide" },
      }),
      handle: (c, node, _name, args, expected) =>
        provideCall(c, node, args, expected),
    },
    layer: {
      prologue: direct(2, "pure", {
        bailFact: { kind: "layer", service: undefined },
      }),
      handle: (c, node, _name, args) => layerCall(c, node, args),
    },
    mergeLayers: {
      prologue: {
        arity: (_name, args) => Math.max(2, args.length),
        bail: "pure",
        pipeline: "direct",
        fact: { kind: "merge-layers" },
      },
      handle: (c, node, _name, args) => mergeLayersCall(c, node, args),
    },
  };
}
