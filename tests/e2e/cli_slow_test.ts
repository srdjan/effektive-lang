// End-to-end scenarios of the command-line tool. Each test runs the real CLI on
// a copy of a project and compares the receipt with the committed receipt.json
// in fixtures/e2e/cli/<name>/. `deno task e2e:update` rewrites the receipts.

import { assert, assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { withWatch } from "../support/e2e_cli.ts";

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

Deno.test("cli check accepts the order lifecycle application", async () => {
  const receipt = await runScenario(
    {
      surface: "cli",
      name: "check-clean-application",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 0);
      assertEquals(step.stdout, "");
      assertEquals(step.stderr, "2 modules, 0 diagnostics\n");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check lists the diagnostics of every module in path and line order", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "check-sorted-diagnostics" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "a.eff:3:26: error type-mismatch/004: the function takes 1 argument, but 2 are given\n" +
          "a.eff:5:28: error type-mismatch/004: the function takes 1 argument, but 0 are given\n" +
          "b.eff:3:24: error type-mismatch/004: the function takes 1 argument, but 2 are given\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check --fix writes the missing contract and a second check accepts it", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "check-fix-writes-contracts" },
    async (project) => {
      const fix = await project.cli(["check", "--fix", "."]);
      assertEquals(fix.exit, 0);
      assert(
        Deno.readTextFileSync(`${project.root}/a.eff`).split("\n").includes(
          "export const load = (id: Id): Id with Store => Store.find(id)",
        ),
      );
      const again = await project.cli(["check", "."]);
      assertEquals(again.exit, 0);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli build --tsc writes a TypeScript file for each module of the application", async () => {
  const receipt = await runScenario(
    {
      surface: "cli",
      name: "build-tsc-application",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      const step = await project.cli(["build", ".", "--tsc"]);
      assertEquals(step.exit, 0);
      assertEquals(Object.keys(step.files).includes("orders.ts"), true);
      assertEquals(Object.keys(step.files).includes("contracts.ts"), true);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli build --tsc rejects a host module that does not satisfy its interface", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "build-tsc-rejects-host" },
    async (project) => {
      const step = await project.cli(["build", ".", "--tsc"]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "main.eff:3:10: error host-boundary/001: The host module \"providers\" does not match its declaration file for UsersLive: TS2375 Type 'Layer<WrongUsers, never, never>' is not assignable to type 'Layer<Users, never, never>' with 'exactOptionalPropertyTypes: true'.\n",
      );
      assertEquals(step.stderr, "4 modules, 1 diagnostic, wrote 8 files\n");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check exits 2 and names an effektive.json that is not an object", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "config-error-exit-2" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 2);
      assertEquals(
        step.stderr,
        "effektive: effektive.json is not a valid project file: the top level must be an object\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli watch rebuilds the application after a source edit and ends on SIGTERM", async () => {
  const receipt = await runScenario(
    {
      surface: "cli",
      name: "watch-rebuilds-after-edit",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      const exit = await withWatch(project, ["watch", "."], async (watch) => {
        const first = await watch.build(/^\d+ modules?, /);
        assertEquals(
          first.line,
          "2 modules, 0 diagnostics, wrote 4 files",
        );
        assertEquals(first.written, [
          "contracts.ts",
          "contracts.ts.map",
          "orders.ts",
          "orders.ts.map",
        ]);
        await watch.waitFor(/^watching /);
        await project.edit(
          "orders.eff",
          Deno.readTextFileSync(`${project.root}/orders.eff`) +
            "\nexport const stateAgain = (order: Order): StateName =>\n  stateOf(order)\n",
        );
        const second = await watch.build(/^\d+ modules?, /);
        assertEquals(
          second.line,
          "2 modules, 0 diagnostics, wrote 2 files",
        );
        assertEquals(second.written, ["orders.ts", "orders.ts.map"]);
      });
      assertEquals(exit, { code: 143, signal: "SIGTERM" });
    },
  );
  assertReceipt(receipt);
});
