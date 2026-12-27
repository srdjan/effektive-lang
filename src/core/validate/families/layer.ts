// Validation of the Layer builtins: layer and mergeLayers.

import { AREA, type ValidationPath } from "../report.ts";
import { setFrom } from "../../runtime.ts";
import {
  type CapabilityId,
  type Expr,
  type Replayability,
  SCOPE_CAPABILITY,
  type ServiceId,
} from "../../ir.ts";
import { combine, sortedUnique, unionEffects } from "../sets.ts";
import { asFunction, fits, unfold } from "../typing.ts";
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
      const replay = c.ctx.world.replay;
      const code = replay.methodOf(e.acquire, method.name);
      if (
        method.replayability === "readonly" && code !== undefined &&
        replay.writesOuterRef(code, false)
      ) {
        c = flagCore(
          c,
          AREA.contracts,
          `${path}.acquire.${method.name}`,
          `layer method ${method.name} is readonly and cannot write an outer Ref`,
          e.acquire.span,
        );
      }
      if (
        method.replayability === "idempotent" && code !== undefined &&
        replay.repeated(code).length > 0
      ) {
        c = flagCore(
          c,
          AREA.contracts,
          `${path}.acquire.${method.name}`,
          `layer method ${method.name} is idempotent and cannot fail after an idempotent call succeeds`,
          e.acquire.span,
        );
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
    kind: "layer",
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
  if (a.kind !== "layer" || b.kind !== "layer") {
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
    kind: "layer",
    provides: sortedUnique([...a.provides, ...b.provides]),
    acquisition: {
      execution: "effect",
      effects: unionEffects([a.acquisition.effects, b.acquisition.effects]),
    },
  }, combine([left, right]));
}
