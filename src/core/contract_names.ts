// The visible names of failures and requirements, as a contract clause writes them.
import { emptyMap, emptySet, setFrom } from "./runtime.ts";
import { capabilityOfService, SCOPE_NAME } from "./ids.ts";
import { SCOPE_CAPABILITY } from "./ir.ts";
import { EFFECT_ERROR_IDS, type ModuleResolution } from "./resolve.ts";
/** The name that the module uses for an error or capability, or undefined when it has none. */
export function effectName(
  resolution: ModuleResolution | undefined,
  id: string,
): string | undefined {
  if (id === SCOPE_CAPABILITY) {
    return SCOPE_NAME;
  }
  for (const entry of EFFECT_ERROR_IDS) {
    const name = entry[0];
    const effectId = entry[1];
    if (id === effectId) {
      return name;
    }
  }
  for (const entry of resolution?.namespace ?? []) {
    const name = entry[0];
    const binding = entry[1];
    const target = binding.target;
    if (
      target.kind !== "builtin" && target.kind !== "builtin-type" &&
      target.kind !== "field" && target.kind !== "unresolved" &&
      target.id === id
    ) {
      return name;
    }
    if (target.kind === "service") {
      for (const method of binding.service?.entry.methodList ?? []) {
        if (capabilityOfService(target.id, method.name) === id) {
          return `${name}.${method.name}`;
        }
      }
    }
  }
  return undefined;
}
/**
 * Names for missing requirements. A service name replaces its methods when
 * every method is missing. It takes the place of the first of those methods.
 */
export function requirementNames(
  resolution: ModuleResolution | undefined,
  ids: readonly string[],
): (string | undefined)[] {
  const missing = setFrom(ids);
  let whole = emptyMap<string, string>();
  let covered = emptySet<string>();
  for (const entry of resolution?.namespace ?? []) {
    const name = entry[0];
    const binding = entry[1];
    if (binding.target.kind !== "service") {
      continue;
    }
    const prefix = capabilityOfService(binding.target.id, "");
    const methods = (binding.service?.entry.methodList ?? []).map((m) =>
      prefix + m.name
    );
    if (
      methods.length === 0 || !methods.every((m) => missing.has(m)) ||
      methods.some((m) => covered.has(m))
    ) {
      continue;
    }
    whole = whole.set(ids.find((id) => methods.includes(id)) ?? "", name);
    for (const m of methods) {
      covered = covered.add(m);
    }
  }
  return ids.flatMap((id) => {
    const service = whole.get(id);
    if (service !== undefined) {
      return [service];
    }
    return covered.has(id) ? [] : [effectName(resolution, id)];
  });
}
/** One contract clause as source writes it: `fails never`, or `with A | B`. */
export function clauseText(
  keyword: "fails" | "with",
  names: readonly string[],
): string {
  return `${keyword} ${names.length === 0 ? "never" : names.join(" | ")}`;
}
