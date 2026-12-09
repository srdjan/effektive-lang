// The visible names of failures and requirements, as a contract clause writes them.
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
/** One contract clause as source writes it: `fails never`, or `with A | B`. */
export function clauseText(
  keyword: "fails" | "with",
  names: readonly string[],
): string {
  return `${keyword} ${names.length === 0 ? "never" : names.join(" | ")}`;
}
