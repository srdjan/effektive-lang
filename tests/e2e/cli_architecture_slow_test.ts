// End-to-end scenarios of the `architecture` rules of `effektive.json`. Each
// test runs the real CLI on a copy of a project and compares the receipt with
// the committed receipt.json in fixtures/e2e/cli/<name>/. `deno task
// e2e:update` rewrites the receipts.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";

/** The error lines of a `check` report, without the notes. */
function errorLines(stdout: string): string[] {
  return stdout.split("\n").filter((line) => line.includes(": error "));
}

Deno.test("cli check keeps the service methods of a query module readonly", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "readonly-services" },
    async (project) => {
      const rejected = (module: string, line: number): string =>
        `queries/${module}.eff:${line}:14: error requirement-contract/004: \`query\` requires \`Store.save\`, which is not \`readonly\`; the \`architecture\` rule for \`queries/${module}\` allows only \`readonly\` service methods`;
      const expected = [
        rejected("direct", 3),
        rejected("helper", 5),
        rejected("imported", 4),
      ];
      const check = await project.cli(["check", "."]);
      assertEquals(check.exit, 1, check.stdout + check.stderr);
      assertEquals(errorLines(check.stdout), expected);
      const fixed = await project.cli(["check", ".", "--fix"]);
      assertEquals(fixed.exit, 1, fixed.stdout + fixed.stderr);
      assertEquals(errorLines(fixed.stdout), expected);
      await project.edit(
        "effektive.json",
        '{ "architecture": [{ "from": "queries/*", "readonlyServices": "yes" }] }\n',
      );
      const invalid = await project.cli(["check", "."]);
      assertEquals(invalid.exit, 2, invalid.stdout + invalid.stderr);
      assertEquals(
        invalid.stderr,
        "effektive: effektive.json is not a valid project file: architecture entry 1 `readonlyServices` must be boolean\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check lets a clock-free module choose which failure to retry", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "clock-free-retry" },
    async (project) => {
      const immediate = await project.cli(["check", "."]);
      assertEquals(
        immediate.stdout + immediate.stderr,
        "1 module, 0 diagnostics\n",
      );
      assertEquals(immediate.exit, 0);
      const source = await Deno.readTextFile(`${project.root}/desk.eff`);
      await project.edit(
        "desk.eff",
        source.replace("times: 3", "schedule: backoff") +
          "\nconst backoff: RetrySchedule<LedgerRefused> =\n" +
          "  retrySchedule((_error, attempt) => if (attempt <= 3) { Some(5ms) } else { None })\n",
      );
      const delayed = await project.cli(["check", "."]);
      assertEquals(delayed.exit, 1, delayed.stdout + delayed.stderr);
      assertEquals(errorLines(delayed.stdout), [
        "desk.eff:8:14: error requirement-contract/004: `purchase` uses runtime `Clock`, which the `architecture` rule for `desk` forbids",
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check requires a proof of safe integer arithmetic", async () => {
  const receipt = await runScenario(
    {
      surface: "cli",
      name: "safe-int-arithmetic",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      await project.edit(
        "bounded.eff",
        "export type Int = int\n" +
          "export type Share = int where (n) => n >= 0 && n <= 100\n\n" +
          "export const boundedSum = (a: Int, b: Int): Int =>\n" +
          "  if (a >= 0 && a <= 100 && b >= 0 && b <= 100) { a + b } else { 0 }\n\n" +
          "export const scaled = (a: Share, b: Share): Int => Int(a * b)\n\n" +
          "export const negated = (a: Int): Int => -a\n\n" +
          "export const rawSum = (a: Int, b: Int): Int => a + b\n",
      );
      const built = await project.cli(["build", "."]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      await project.edit(
        "effektive.json",
        '{ "architecture": [{ "from": "*", "requireSafeIntArithmetic": true }] }\n',
      );
      const unproved = (at: string, operator: string): string =>
        `${at}: error refinement/002: cannot prove safe integer arithmetic for \`${operator}\`; without a proof the generated code checks the result at run time`;
      const check = await project.cli(["check", "."]);
      assertEquals(check.exit, 1, check.stdout + check.stderr);
      assertEquals(errorLines(check.stdout), [
        unproved("bounded.eff:11:48", "+"),
        unproved("orders.eff:64:23", "*"),
        unproved("orders.eff:65:25", "*"),
        unproved("orders.eff:67:47", "+"),
        unproved("orders.eff:71:3", "+"),
      ]);

      await project.edit(
        "effektive.json",
        '{ "architecture": [{ "from": "*", "requireSafeIntArithmetic": 1 }] }\n',
      );
      const invalid = await project.cli(["check", "."]);
      assertEquals(invalid.exit, 2, invalid.stdout + invalid.stderr);
      assertEquals(
        invalid.stderr,
        "effektive: effektive.json is not a valid project file: architecture entry 1 `requireSafeIntArithmetic` must be boolean\n",
      );
    },
  );
  assertReceipt(receipt);
});
