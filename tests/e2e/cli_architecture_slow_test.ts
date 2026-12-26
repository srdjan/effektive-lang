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
