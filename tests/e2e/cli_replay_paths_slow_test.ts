// End-to-end scenario of `effektive test --paths`: service failures and decoded
// inputs. Each sub-project of `fixtures/e2e/cli/replay-paths/` carries one claim.

import { assert, assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";

const HEADER = "Deterministic replay (seed 1, 12 samples/export):\n";
const PASSED = "\nSummary: 1 passed, 0 failed, 0 skipped (seed 1)\n";

Deno.test("cli test --paths runs service failures and decoded inputs", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-paths" },
    async (project) => {
      // A failure that no sample reaches, among many methods of one service.
      const plain = await project.cli(["test", "dilute"]);
      assertEquals(plain.exit, 0, plain.stdout + plain.stderr);
      const dilute = await project.cli(["test", "dilute", "--paths"]);
      assertEquals(dilute.exit, 1, dilute.stdout + dilute.stderr);
      const failure =
        "  FAIL  m#run (effect) — defect: RangeError: int overflow, while Store.save fails Down\n";
      assert(dilute.stdout.includes(failure), dilute.stdout);

      // The printed flags reproduce the failure.
      const printed = /reproduce with: (.*) {2}input: /.exec(dilute.stdout);
      assert(printed !== null, dilute.stdout);
      assert(printed[1].startsWith("--paths "), printed[1]);
      const again = await project.cli([
        "test",
        "dilute",
        ...printed[1].split(" "),
      ]);
      assertEquals(again.exit, 1, again.stdout + again.stderr);
      assert(again.stdout.includes(failure), again.stdout);

      // The flag keeps each failure that the samples find.
      for (const root of ["one", "rej"]) {
        const run = await project.cli(["test", root, "--paths"]);
        assertEquals(run.exit, 1, run.stdout + run.stderr);
      }

      // An endless retry ends, because the service recovers.
      const endless = [
        { root: "while", ambient: "effect" },
        { root: "forever", ambient: "effect, Clock" },
      ];
      for (const { root, ambient } of endless) {
        const run = await project.cli(["test", root, "--paths"]);
        assertEquals(run.exit, 0, run.stdout + run.stderr);
        assertEquals(
          run.stdout,
          HEADER +
            `  PASS  m#run (${ambient}) — 12 samples, replay OK\n` +
            "        Store.save fails Down: occurred in 12 samples, called more than 1000 times\n" +
            PASSED,
        );
      }

      // An export that decodes its input.
      const undecoded = await project.cli(["test", "decode"]);
      assertEquals(undecoded.exit, 0, undecoded.stdout + undecoded.stderr);
      assert(
        undecoded.stdout.includes(
          "12 samples, 12 expected fails, no sample succeeded, replay OK\n",
        ),
        undecoded.stdout,
      );
      const decoded = await project.cli(["test", "decode", "--paths"]);
      assertEquals(decoded.exit, 0, decoded.stdout + decoded.stderr);
      assert(
        decoded.stdout.includes(
          "        decoded input: 12 samples, 7 succeeded\n" +
            "        Store.save fails Down: occurred in 7 samples\n",
        ),
        decoded.stdout,
      );

      // A failure behind a guard that no input passes.
      const guard = await project.cli(["test", "guard", "--paths"]);
      assertEquals(guard.exit, 0, guard.stdout + guard.stderr);
      assertEquals(
        guard.stdout,
        HEADER +
          "  PASS  m#run (effect) — 12 samples, replay OK\n" +
          "        Store.find fails TimeoutError: not generated\n" +
          "        Store.find fails Missing: did not occur\n" +
          PASSED,
      );
    },
  );
  assertReceipt(receipt);
});
