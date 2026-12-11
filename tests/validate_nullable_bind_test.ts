// The independent validator rejects forged removed `null` / `bind` IR nodes
// and forged `schemaNullable` / `schemaNullToMissingKey` calls.

import { assert, assertEquals } from "@std/assert";
import { allExprs, forgedModule } from "./helpers.ts";

const OPTION_MATCH = `type Int = int
export const f = (x: Option<Int>): Int =>
  match x {
    None => 0,
    Some(n) => n + 1
  }
`;

const SCHEMA_NULLABLE = `type Text = string
const text: Schema<Text> = schema()
export const nullable: Schema<Option<Text>, unknown> = schemaNullable(text)
`;

Deno.test("a forged bind pattern in IR is rejected by the validator", () => {
  const found = forgedModule(OPTION_MATCH, (ir) => {
    const match = allExprs(ir, "match")[0];
    Object.assign(match.arms[1].pattern, { kind: "bind" });
  });
  assert(
    found.some((m) => m.startsWith("validation/002 ")),
    JSON.stringify(found),
  );
});

Deno.test("a forged null expression in IR is rejected by the validator", () => {
  const found = forgedModule(OPTION_MATCH, (ir) => {
    const match = allExprs(ir, "match")[0];
    Object.assign(match.arms[0].body, { kind: "null" });
  });
  assert(
    found.some((m) => m.startsWith("validation/008 ")),
    JSON.stringify(found),
  );
});

Deno.test("schemaNullable validates its arity, argument shape, and result type", () => {
  assertEquals(
    forgedModule(SCHEMA_NULLABLE, (ir) => {
      const call = allExprs(ir, "schema").find((e) => e.op === "nullable");
      assert(call !== undefined);
      Object.assign(call, { arguments: [] });
    }),
    [
      "validation/002 declarations[2].value: schemaNullable needs one ordinary Schema with a non-nullable encoded type",
    ],
  );

  assertEquals(
    forgedModule(SCHEMA_NULLABLE, (ir) => {
      const call = allExprs(ir, "schema").find((e) => e.op === "nullable");
      assert(call !== undefined);
      assert(call.type.kind === "schema");
      Object.assign(call.type, {
        encoded: { kind: "named", id: "type:m#Text" },
      });
    }),
    [
      "validation/002 declarations[2].value.type: expected Schema<Option<type:m#Text>, unknown, never, never>, recorded Schema<Option<type:m#Text>, type:m#Text, never, never>",
    ],
  );
});
