import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { runApplication } from "../support/e2e_applications.ts";

Deno.test("cli build --tsc validates the inferred input of an exported function at entry: closed records, no coercion, parameter order", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "inferred-entry-validation" },
    async (project) => {
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "main.mts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        valid: { ok: 5 },
        missing: {
          failure: "SchemaError",
          message: 'Missing key\n  at ["amount"]',
        },
        extra: {
          failure: "SchemaError",
          message: 'Expected no excess property\n  at ["tip"]',
        },
        text: {
          failure: "SchemaError",
          message: 'Expected number\n  at ["amount"]',
        },
        zero: {
          failure: "SchemaError",
          message: 'expected Positive\n  at ["amount"]',
        },
        bothInvalid: {
          failure: "SchemaError",
          message: 'expected Positive\n  at ["amount"]',
        },
        secondInvalid: {
          failure: "SchemaError",
          message: 'expected Positive\n  at ["limit"]',
        },
        bothValid: { ok: 1 },
      }]);
    },
  );
  assertReceipt(receipt);
});
