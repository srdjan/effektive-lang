// End-to-end scenarios of the order lifecycle application. Each test builds the
// application with the real CLI, runs its entry module as a separate process,
// and compares the receipt with fixtures/e2e/applications/<name>/receipt.json.
// The application has no external party, so there is no twin.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import {
  buildApplication,
  runApplication,
} from "../support/e2e_applications.ts";

Deno.test("an order input is paid, shipped, encoded, and decoded again", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "order-lifecycle-round-trip",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "e2e_main.ts", [
        '{"id":"o1","total":1000}',
      ]);
      assertEquals(run.step.exit, 0, run.stderr);
      assertEquals(run.lines, [
        {
          states: ["pending", "paid", "shipped"],
          encoded: {
            _tag: "contracts#Shipped",
            id: "o1",
            receipt: { number: "R1" },
            tracking: { code: "T1" },
          },
          restored: "T1",
          cancelShipped: "Failure",
        },
        { result: "shipped", id: "o1" },
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("an order input of the wrong shape is rejected with a schema error", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "order-lifecycle-invalid-input",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "e2e_main.ts", [
        '{"id":1,"total":"x"}',
      ]);
      assertEquals(run.step.exit, 1, run.stderr);
      assertEquals(run.lines, [{ result: "rejected", error: "SchemaError" }]);
    },
  );
  assertReceipt(receipt);
});
