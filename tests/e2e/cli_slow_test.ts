// End-to-end scenarios of the command-line tool. Each test runs the real CLI on
// a copy of a project and compares the receipt with the committed receipt.json
// in fixtures/e2e/cli/<name>/. `deno task e2e:update` rewrites the receipts.

import { assert, assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";

Deno.test("cli check reports a repeated field in a host interface type", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "duplicate-field-host" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assert(
        step.stdout.split("\n").includes(
          "host.effi:1:29: error declaration/010: the record type already has a field named `a`",
        ),
        step.stdout,
      );
    },
  );
  assertReceipt(receipt);
});
