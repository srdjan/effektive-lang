// The service-bound and architectural-rule policies. A module with service
// headers bounds the external service methods that its functions and constants
// may require (`requirement-contract/002`). Architectural rules in
// `effektive.json` additionally constrain exported purity, allowed/forbidden
// services, and `Scope` escape across matching modules (`requirement-contract/004`).

import {
  type Diagnostic,
  makeDiagnostic,
  makeDiagnosticWithRelated,
  type RelatedSpan,
} from "./diagnostics.ts";
import { effectName, requirementNames } from "./contract_names.ts";
import { contractOrigins } from "./contract_origins.ts";
import {
  isTypeId,
  type ModuleName,
  serviceOfCapability,
  shortName,
} from "./ids.ts";
import {
  type CapabilityId,
  type ErrorId,
  type LocalId,
  SCOPE_CAPABILITY,
  type ServiceId,
} from "./ir.ts";
import type { SolvedLookup } from "./signatures.ts";
import type { ModuleInfo } from "./project.ts";
import {
  type ArchitectureRuleConfig,
  servicePatternMatches,
} from "./project_config.ts";
import {
  producedRequirements,
  transferredRequirements,
} from "./requirement_provenance.ts";
import type { ModuleResolution } from "./resolve.ts";
import type { ConstantSignature, FunctionSignature } from "./signatures.ts";
import type { NodeId } from "./syntax.ts";
import type { BodyTable } from "./tables.ts";
import { childTypes } from "./type_kinds.ts";
import type { TypeReader, TypeRef } from "./types.ts";
import { emptySet, setFrom } from "./runtime.ts";

/** A checked function, as far as the policies read it. */
type BoundedFunction = {
  readonly signature: Pick<
    FunctionSignature,
    "id" | "name" | "nameSpan" | "parameters" | "exported" | "written"
  >;
  /** The failures of the function: the written clause, else the inferred set. */
  readonly failures: readonly ErrorId[];
  readonly requirements: readonly CapabilityId[];
  readonly result: TypeRef;
  readonly table: BodyTable;
  /** The body expression of the arrow, or undefined when the source is broken. */
  readonly bodyNode: NodeId | undefined;
};

/** A checked constant, as far as the policies read it. */
type BoundedConstant = {
  readonly signature: Pick<
    ConstantSignature,
    "id" | "name" | "nameSpan" | "exported"
  >;
  readonly type: TypeRef;
  readonly table: BodyTable;
};

type PolicyBaseInput = {
  readonly info: Pick<ModuleInfo, "tree" | "index">;
  readonly resolution: ModuleResolution;
  /** The type table of the current revision. */
  readonly table: TypeReader;
  readonly functions: Iterable<BoundedFunction>;
  readonly constants: Iterable<BoundedConstant>;
};

type ServiceBoundInput = PolicyBaseInput & {
  /** The services that the module declares. */
  readonly declaredServices: readonly { readonly id: ServiceId }[];
};

type ArchitectureRuleInput = PolicyBaseInput & {
  readonly module: ModuleName;
  readonly rules: readonly ArchitectureRuleConfig[];
  readonly solved: SolvedLookup;
};

function effectiveRequirements(
  table: TypeReader,
  info: Pick<ModuleInfo, "tree">,
  resolution: ModuleResolution,
  initial: Iterable<CapabilityId>,
  produced: TypeRef,
  body: BodyTable,
  parameters: readonly (LocalId | undefined)[],
): CapabilityId[] {
  let requirements = setFrom<CapabilityId>(initial);
  requirements = producedRequirements(
    table,
    produced,
    requirements,
    undefined,
  );
  requirements = transferredRequirements(
    {
      table: table,
      tree: info.tree,
      resolution: resolution,
      body: body,
      parameters: parameters,
    },
    requirements,
  );
  return [...requirements].sort();
}

function requirementRelatedSpans(
  info: Pick<ModuleInfo, "tree">,
  fn: BoundedFunction | undefined,
  capabilities: readonly CapabilityId[],
): RelatedSpan[] {
  if (fn?.bodyNode === undefined) return [];
  const bodyNode = fn.bodyNode;
  return capabilities.flatMap((capability) =>
    contractOrigins(info.tree, fn.table, bodyNode, {
      kind: "requirement",
      capability: capability,
    }).map((span) => ({
      span: span,
      message: capability === SCOPE_CAPABILITY
        ? "requires `Scope` here"
        : `requires \`${shortName(capability)}\` here`,
    }))
  );
}

/** The services that the module may require, or undefined when it has no service header. */
function allowedServiceIds(
  input: ServiceBoundInput,
): Set<ServiceId> | undefined {
  const headers = input.info.index.imports.filter((entry) =>
    entry.role === "service"
  );
  if (headers.length === 0) return undefined;
  let allowed = setFrom<ServiceId>(
    input.declaredServices.map((service) => service.id),
  );
  for (const header of headers) {
    for (const name of header.names) {
      const target = input.resolution.namespace.get(name.name)?.target;
      if (target?.kind === "service") allowed = allowed.add(target.id);
    }
  }
  return allowed;
}

/** One `requirement-contract/002` diagnostic for each function and constant that exceeds the bound. */
export function serviceBoundDiagnostics(
  input: ServiceBoundInput,
): Diagnostic[] {
  const info = input.info;
  const resolution = input.resolution;
  const table = input.table;
  const bound = allowedServiceIds(input);
  if (bound === undefined) return [];
  const allowed: ReadonlySet<ServiceId> = bound;
  const diagnostics: Diagnostic[] = [];
  function undeclared(
    initial: Iterable<CapabilityId>,
    produced: TypeRef,
    body: BodyTable,
    parameters: readonly (LocalId | undefined)[],
  ): CapabilityId[] {
    const all = effectiveRequirements(
      table,
      info,
      resolution,
      initial,
      produced,
      body,
      parameters,
    );
    return all.filter((capability) => {
      const service = serviceOfCapability(capability);
      return service !== undefined && !allowed.has(service);
    });
  }
  for (const fn of input.functions) {
    const extra = undeclared(
      fn.requirements,
      fn.result,
      fn.table,
      fn.signature.parameters.map((parameter) => parameter.id),
    );
    if (extra.length === 0) continue;
    const related = requirementRelatedSpans(info, fn, extra);
    diagnostics[diagnostics.length] = makeDiagnosticWithRelated(
      "requirement-contract/002",
      `\`${fn.signature.name}\` requires undeclared service methods ${
        extra.map(shortName).join(", ")
      }`,
      fn.signature.nameSpan,
      related,
    );
  }
  for (const constant of input.constants) {
    const extra = undeclared([], constant.type, constant.table, []);
    if (extra.length === 0) continue;
    diagnostics[diagnostics.length] = makeDiagnostic(
      "requirement-contract/002",
      `\`${constant.signature.name}\` produces a value with undeclared service methods ${
        extra.map(shortName).join(", ")
      }`,
      constant.signature.nameSpan,
    );
  }
  return diagnostics;
}

function containsEffectOrFailure(
  table: TypeReader,
  ref: TypeRef,
  seen: Set<TypeRef> | undefined,
): boolean {
  let visited = seen ?? emptySet<TypeRef>();
  if (visited.has(ref)) return false;
  visited = visited.add(ref);
  const node = table.node(ref);
  switch (node.kind) {
    case "named": {
      const target = isTypeId(node.id) ? table.aliasOf(node.id) : undefined;
      return target !== undefined &&
        containsEffectOrFailure(table, target, visited);
    }
    case "array":
    case "tuple":
    case "record":
    case "union":
    case "option":
      return childTypes(node).some((child) =>
        containsEffectOrFailure(table, child, visited)
      );
    case "ref":
      return containsEffectOrFailure(table, node.element, visited);
    case "schema":
      return node.decodeRequirements.length > 0 ||
        node.encodeRequirements.length > 0 ||
        containsEffectOrFailure(table, node.decoded, visited) ||
        containsEffectOrFailure(table, node.encoded, visited);
    case "effect":
    case "stream":
    case "sink":
    case "provider":
      return true;
    case "function":
      return node.execution !== "pure" ||
        node.failures.length > 0 ||
        node.requirements.length > 0 ||
        containsEffectOrFailure(table, node.result, visited);
    case "primitive":
    case "literal":
    case "retry-schedule":
    case "error":
      return false;
  }
}

/** Evaluates `effektive.json` `architecture` rules against exported declarations. */
export function architectureRuleDiagnostics(
  input: ArchitectureRuleInput,
): Diagnostic[] {
  if (input.rules.length === 0) return [];
  const diagnostics: Diagnostic[] = [];

  function collectRequirementViolations(
    name: string,
    nameSpan: FunctionSignature["nameSpan"],
    requirements: readonly CapabilityId[],
    fn: BoundedFunction | undefined,
    valueType: TypeRef | undefined,
  ): readonly Diagnostic[] {
    const found: Diagnostic[] = [];
    const serviceCaps = requirements.filter((cap) =>
      cap !== SCOPE_CAPABILITY && serviceOfCapability(cap) !== undefined
    );
    for (const rule of input.rules) {
      if (
        rule.pure !== undefined && fn === undefined &&
        (requirements.length > 0 ||
          valueType !== undefined &&
            containsEffectOrFailure(input.table, valueType, undefined))
      ) {
        found[found.length] = makeDiagnostic(
          "requirement-contract/004",
          `\`${name}\` violates the \`architecture\` pure rule for \`${input.module}\`: pure modules cannot perform effects, fail, or require services`,
          nameSpan,
        );
      }
      if (rule.allowServices !== undefined) {
        const allow = rule.allowServices;
        const disallowed = serviceCaps.filter((cap) => {
          const svc = serviceOfCapability(cap);
          return svc !== undefined &&
            !allow.some((pattern) => servicePatternMatches(pattern, svc));
        });
        if (disallowed.length > 0) {
          found[found.length] = makeDiagnosticWithRelated(
            "requirement-contract/004",
            `\`${name}\` requires ${
              disallowed.map((cap) => `\`${shortName(cap)}\``).join(", ")
            }, which the \`architecture\` rule for \`${input.module}\` does not allow`,
            nameSpan,
            requirementRelatedSpans(input.info, fn, disallowed),
          );
        }
      }
      if (rule.forbidServices !== undefined) {
        const forbid = rule.forbidServices;
        const forbidden = serviceCaps.filter((cap) => {
          const svc = serviceOfCapability(cap);
          return svc !== undefined &&
            forbid.some((pattern) => servicePatternMatches(pattern, svc));
        });
        if (forbidden.length > 0) {
          found[found.length] = makeDiagnosticWithRelated(
            "requirement-contract/004",
            `\`${name}\` requires ${
              forbidden.map((cap) => `\`${shortName(cap)}\``).join(", ")
            }, which the \`architecture\` rule for \`${input.module}\` forbids`,
            nameSpan,
            requirementRelatedSpans(input.info, fn, forbidden),
          );
        }
      }
      if (
        rule.forbidScope !== undefined &&
        requirements.includes(SCOPE_CAPABILITY)
      ) {
        found[found.length] = makeDiagnosticWithRelated(
          "requirement-contract/004",
          `\`${name}\` requires \`Scope\`, which the \`architecture\` rule for \`${input.module}\` forbids`,
          nameSpan,
          requirementRelatedSpans(input.info, fn, [SCOPE_CAPABILITY]),
        );
      }
    }
    return found;
  }

  const requiresWrittenContracts = input.rules.some((rule) =>
    rule.writtenContracts !== undefined
  );
  for (const fn of input.functions) {
    if (!fn.signature.exported) continue;
    const solved = input.solved.get(fn.signature.id);
    const reqs = effectiveRequirements(
      input.table,
      input.info,
      input.resolution,
      fn.requirements,
      fn.result,
      fn.table,
      fn.signature.parameters.map((parameter) => parameter.id),
    );
    for (const rule of input.rules) {
      if (
        rule.pure !== undefined &&
        ((solved !== undefined &&
          (solved.mode !== "pure" || solved.failures.length > 0)) ||
          reqs.length > 0 ||
          containsEffectOrFailure(input.table, fn.result, undefined))
      ) {
        const related = fn.bodyNode === undefined ? [] : [
          ...requirementRelatedSpans(input.info, fn, reqs),
          ...(solved?.failures ?? []).flatMap((error) =>
            fn.bodyNode === undefined
              ? []
              : contractOrigins(input.info.tree, fn.table, fn.bodyNode, {
                kind: "failure",
                error: error,
              }).map((span) => ({
                span: span,
                message: `fails with \`${shortName(error)}\` here`,
              }))
          ),
        ];
        diagnostics[diagnostics.length] = makeDiagnosticWithRelated(
          "requirement-contract/004",
          `\`${fn.signature.name}\` violates the \`architecture\` pure rule for \`${input.module}\`: pure modules cannot perform effects, fail, or require services`,
          fn.signature.nameSpan,
          related,
        );
      }
    }
    if (requiresWrittenContracts) {
      const written = fn.signature.written;
      const requirementClause = requirementNames(
        input.resolution,
        fn.requirements,
      );
      const missing = [
        {
          clause: "fails",
          written: written.fails,
          names: fn.failures.map((id) =>
            effectName(input.resolution, id) ?? shortName(id)
          ),
        },
        {
          clause: "with",
          written: written.uses,
          names: requirementClause.every((name) => name !== undefined)
            ? requirementClause
            : fn.requirements.map(shortName),
        },
      ].filter((part) => !part.written);
      for (const part of missing) {
        diagnostics[diagnostics.length] = makeDiagnostic(
          "requirement-contract/004",
          `\`${fn.signature.name}\` has no \`${part.clause}\` clause, which the \`architecture\` rule for \`${input.module}\` requires: write \`${part.clause} ${
            part.names.length === 0 ? "never" : part.names.join(" | ")
          }\``,
          fn.signature.nameSpan,
        );
      }
    }
    for (
      const issue of collectRequirementViolations(
        fn.signature.name,
        fn.signature.nameSpan,
        reqs,
        fn,
        undefined,
      )
    ) {
      diagnostics[diagnostics.length] = issue;
    }
  }

  for (const constant of input.constants) {
    if (!constant.signature.exported) continue;
    const reqs = effectiveRequirements(
      input.table,
      input.info,
      input.resolution,
      [],
      constant.type,
      constant.table,
      [],
    );
    for (
      const issue of collectRequirementViolations(
        constant.signature.name,
        constant.signature.nameSpan,
        reqs,
        undefined,
        constant.type,
      )
    ) {
      diagnostics[diagnostics.length] = issue;
    }
  }

  return diagnostics;
}
