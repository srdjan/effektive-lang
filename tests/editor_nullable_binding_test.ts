// Hover on the binding of `Some(x)` shows the inner element type.

import { assert, assertEquals } from "@std/assert";
import { hoverAt, Program } from "../src/core/mod.ts";
import { TypeScriptOutputs } from "../src/core/typescript.ts";
import { offsetOf } from "./helpers.ts";

const outputs = new TypeScriptOutputs();

function hoverText(text: string, needle: string, delta: number): string {
  const result = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(result.ok, JSON.stringify(result));
  const hover = hoverAt(
    result.value,
    "m.eff",
    offsetOf(text, needle, delta),
    outputs,
  );
  assert(hover !== undefined, "no hover");
  return hover.contract;
}

const SOME = `type Int = int
type Cents = int
export const f = (o: Option<Int>): Int =>
  match o {
    None => 0,
    Some(x) => x + 1
  }
export const g = (o: Option<Cents>): Cents =>
  match o {
    None => 0,
    Some(c) => c + 1
  }
`;

Deno.test("hover on the use of a Some binding shows its element type", () => {
  assertEquals(hoverText(SOME, "x + 1", 0), "Int");
  assertEquals(hoverText(SOME, "c + 1", 0), "Cents");
});
