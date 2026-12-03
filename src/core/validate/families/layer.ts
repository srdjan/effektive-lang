// Validation of the Layer builtins: layer, mergeLayers, provide, and provideLayer.

import { AREA, type ValidationPath } from "../report.ts";
import { setFrom } from "../../runtime.ts";
import {
  type CapabilityId,
  type Expr,
  type Replayability,
  SCOPE_CAPABILITY,
  type ServiceId,
} from "../../ir.ts";
import {
  type Active,
  combine,
  EFFECT_ONLY,
  effectOf,
  minus,
  sortedUnique,
  unionEffects,
} from "../sets.ts";
import { asFunction, fits, show, unfold } from "../typing.ts";
import { flagCore, type ValidatorCore } from "./context.ts";
import { type Comp, derivedResult } from "../results.ts";

function capabilityService(id: CapabilityId): ServiceId | undefined {
  const dot = id.lastIndexOf(".");
  if (!id.startsWith("cap:") || dot === -1) return undefined;
  return `service:${id.slice(4, dot)}`;
}

function replayabilityCompatible(
  expected: Replayability,
  actual: Replayability | undefined,
): boolean {
  if (expected === "readonly") return actual === "readonly";
  return actual === "readonly" || actual === "idempotent";
}

export function layer(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "layer" }>,
  path: ValidationPath,
): Comp {
  const acquire = c.check(e.acquire, `${path}.acquire`);
  const service = c.ctx.world.services.get(e.service);
  const fn = asFunction(c.env, acquire.type);
  if (
    service === undefined || fn === undefined || fn.parameters.length !== 0 ||
    e.acquire.kind !== "closure"
  ) {
    c = flagCore(
      c,
      AREA.control,
      path,
      "layer needs a declared service and inline zero-argument callback",
      e.span,
    );
    return c.poison();
  }
  if (service.methods.some((m) => m.borrows?.some((b) => b))) {
    c = flagCore(
      c,
      AREA.types,
      path,
      `layer cannot implement ${service.name} with borrow parameters`,
      e.span,
    );
  }
  const implementation = unfold(c.env, fn.result);
  if (
    implementation.kind !== "record" ||
    implementation.fields.length !== service.methods.length
  ) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.acquire`,
      "layer must return exactly the service methods",
      e.acquire.span,
    );
    return c.poison();
  }
  const provides = sortedUnique(service.methods.map((m) => m.id));
  const methodRequirements: CapabilityId[] = [];
  for (const method of service.methods) {
    const field = implementation.fields.find((f) => f.name === method.name);
    const fieldFn = field === undefined
      ? undefined
      : asFunction(c.env, field.type);
    const relaxedField = fieldFn === undefined ? field?.type : {
      ...fieldFn,
      effects: {
        failures: fieldFn.effects.failures,
        requirements: [],
      },
    };
    if (
      field === undefined || field.optional || relaxedField === undefined ||
      !fits(c.env, relaxedField, method.type)
    ) {
      c = flagCore(
        c,
        AREA.types,
        `${path}.acquire`,
        `layer method ${method.name} does not fit its service contract`,
        e.acquire.span,
      );
    }
    if (fieldFn !== undefined) {
      if (fieldFn.effects.requirements.includes(SCOPE_CAPABILITY)) {
        c = flagCore(
          c,
          AREA.control,
          `${path}.acquire.${method.name}`,
          `layer method ${method.name} cannot require Scope`,
          e.acquire.span,
        );
      }
      if (fieldFn.effects.requirements.some((r) => provides.includes(r))) {
        c = flagCore(
          c,
          AREA.control,
          `${path}.acquire.${method.name}`,
          `layer method ${method.name} cannot require a method it provides`,
          e.acquire.span,
        );
      }
      if (method.replayability !== undefined) {
        for (const cap of fieldFn.effects.requirements) {
          if (cap === SCOPE_CAPABILITY || provides.includes(cap)) continue;
          const depServiceId = capabilityService(cap);
          const depService = depServiceId === undefined
            ? undefined
            : c.ctx.world.services.get(depServiceId);
          const depMethod = depService?.methods.find((m) => m.id === cap);
          if (
            depMethod === undefined ||
            !replayabilityCompatible(
              method.replayability,
              depMethod.replayability,
            )
          ) {
            c = flagCore(
              c,
              AREA.contracts,
              `${path}.acquire.${method.name}`,
              `layer method ${method.name} cannot call non-replayable capability ${cap}`,
              e.acquire.span,
            );
          }
        }
      }
      for (const req of fieldFn.effects.requirements) {
        if (req !== SCOPE_CAPABILITY && !provides.includes(req)) {
          methodRequirements[methodRequirements.length] = req;
        }
      }
    }
  }
  if (fn.effects.requirements.some((r) => provides.includes(r))) {
    c = flagCore(
      c,
      AREA.control,
      path,
      "layer acquisition requires a method it provides",
      e.span,
    );
  }
  return derivedResult({
    kind: "provider",
    provides: provides,
    acquisition: {
      execution: "effect",
      effects: {
        failures: fn.effects.failures,
        requirements: sortedUnique([
          ...fn.effects.requirements.filter((r) => r !== SCOPE_CAPABILITY),
          ...methodRequirements,
        ]),
      },
    },
  }, combine([acquire]));
}

export function mergeLayers(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "merge-layers" }>,
  path: ValidationPath,
): Comp {
  const left = c.check(e.left, `${path}.left`);
  const right = c.check(e.right, `${path}.right`);
  const a = unfold(c.env, left.type);
  const b = unfold(c.env, right.type);
  if (a.kind !== "provider" || b.kind !== "provider") {
    c = flagCore(
      c,
      AREA.types,
      path,
      "mergeLayers needs two Layer values",
      e.span,
    );
    return c.poison();
  }
  const services = setFrom(
    a.provides.map((id) => id.slice(0, id.lastIndexOf("."))),
  );
  if (
    b.provides.some((id) => services.has(id.slice(0, id.lastIndexOf("."))))
  ) {
    c = flagCore(
      c,
      AREA.control,
      path,
      "mergeLayers cannot provide one service twice",
      e.span,
    );
  }
  return derivedResult({
    kind: "provider",
    provides: sortedUnique([...a.provides, ...b.provides]),
    acquisition: {
      execution: "effect",
      effects: unionEffects([a.acquisition.effects, b.acquisition.effects]),
    },
  }, combine([left, right]));
}

export function provide(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "provide" }>,
  path: ValidationPath,
): Comp {
  const provider = c.check(e.provider, `${path}.provider`);
  const job = c.check(e.job, `${path}.job`);
  const providerType = unfold(c.env, provider.type);
  if (providerType.kind !== "provider") {
    c = flagCore(
      c,
      AREA.control,
      `${path}.provider`,
      `provide needs a provider, but the expression has type ${
        show(provider.type)
      }`,
      e.provider.span,
    );
  }
  const fn = c.jobFunction(job, `${path}.job`, e.job.span, "provide");
  if (fn === undefined || providerType.kind !== "provider") {
    return c.poison();
  }
  const invocation: Active = {
    failures: fn.effects.failures,
    requirements: minus(fn.effects.requirements, providerType.provides),
    execution: fn.execution,
  };
  const acquisition: Active = effectOf(
    providerType.acquisition.effects.failures,
    providerType.acquisition.effects.requirements,
  );
  return derivedResult(
    fn.result,
    combine([provider, job, invocation, acquisition, EFFECT_ONLY]),
  );
}

export function provideLayer(
  c: ValidatorCore,
  e: Extract<Expr, { kind: "provide-layer" }>,
  path: ValidationPath,
): Comp {
  const provider = c.check(e.provider, `${path}.provider`);
  const target = c.check(e.target, `${path}.target`);
  const providerType = unfold(c.env, provider.type);
  const targetType = unfold(c.env, target.type);
  if (providerType.kind !== "provider" || targetType.kind !== "provider") {
    c = flagCore(
      c,
      AREA.types,
      path,
      "provide-layer needs two Layer values",
      e.span,
    );
    return c.poison();
  }
  const remainingTarget = {
    failures: targetType.acquisition.effects.failures,
    requirements: minus(
      targetType.acquisition.effects.requirements,
      providerType.provides,
    ),
  };
  return derivedResult({
    kind: "provider",
    provides: targetType.provides,
    acquisition: {
      execution: "effect",
      effects: unionEffects([
        providerType.acquisition.effects,
        remainingTarget,
      ]),
    },
  }, combine([provider, target]));
}
