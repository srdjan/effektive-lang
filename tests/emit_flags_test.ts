import { assert, assertEquals } from "@std/assert";
import type { ModuleIR } from "../src/core/ir.ts";
import { emitModule } from "../src/core/typescript.ts";
import { loweredModule } from "./helpers.ts";

function emittedText(ir: ModuleIR): string {
  const result = emitModule(ir);
  assert(result.ok, JSON.stringify(result));
  return result.value.text;
}

Deno.test("the emitter ignores forged nonboolean Schema flags", () => {
  const ir = loweredModule(
    "type Int = int\nexport const value: Schema<Int> = schema()\n",
  );
  const value = ir.declarations.find((declaration) =>
    declaration.name === "value"
  );
  assert(value?.kind === "constant" && value.type.kind === "schema");
  assert(Reflect.set(value.type, "constructorDefault", "forged"));
  assert(Reflect.set(value.type, "optionalKey", "forged"));
  assert(Reflect.set(value.type, "encodedOptionalKey", "forged"));
  assert(Reflect.set(value.type, "decodedOptionalKey", "forged"));

  assertEquals(
    emittedText(ir),
    `// Generated from m.eff by the Effektive compiler. Do not edit.

import { Schema } from "effect";

const $Int = Schema.Finite.check(
  Schema.makeFilter(
    (value) => Number.isSafeInteger(value) || "expected a safe integer",
  ),
);

export const Int = $Int;
export type Int = typeof Int.Type;

export const value: Schema.Codec<Int, Int, never, never> = Schema.toType(Int);
//# sourceMappingURL=m.ts.map
`,
  );
});
