// End-to-end scenario of the command-line tool. It pins how the compiler picks
// one inferred input contract from several demands on one input. The receipt
// is fixtures/e2e/cli/inferred-contract-selection/receipt.json.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";

Deno.test("cli check selects the one inferred input contract that widens to every demand and reports a conflict when none does", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "inferred-contract-selection" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "m.eff:15:40: error type-mismatch/003: argument 1 has type int, but Alias is expected\n" +
          "m.eff:18:40: error type-mismatch/003: argument 1 has type string, but never is expected\n" +
          "m.eff:22:40: error type-mismatch/003: argument 1 has type int, but A | B is expected\n" +
          "m.eff:26:42: error type-mismatch/003: argument 1 has type int, but Stream<A | B, never, never> is expected\n" +
          "m.eff:30:38: error type-mismatch/003: argument 1 has type int, but Sink<A | B | C, Int, never, never> is expected\n" +
          "m.eff:34:36: error type-mismatch/003: argument 1 has type int, but Ref<Base> is expected\n" +
          "m.eff:36:30: error type-mismatch/001: RetrySchedule needs a declared error type\n" +
          "m.eff:38:40: error type-mismatch/003: argument 1 has type int, but RetrySchedule<AliasBoom> is expected\n" +
          "m.eff:42:42: error type-mismatch/003: argument 1 has type int, but Schema<Base, Base, never, never> is expected\n" +
          "m.eff:43:23: error unknown-name/001: unknown type `Nope`\n" +
          "m.eff:46:36: error type-mismatch/003: argument 1 has type int, but Stream<<error>, never, never> is expected\n" +
          "m.eff:49:39: error type-mismatch/014: the inferred input `input` has conflicting requirements at `input`: A and B\n" +
          "m.eff:49:50: error type-mismatch/003: argument 1 has type A, but B is expected\n" +
          "m.eff:49:50: error type-mismatch/014: the inferred input `input` has conflicting requirements at `input`: A and B\n" +
          "m.eff:53:42: error type-mismatch/003: argument 1 has type int, but { run: Fn, value: Int } is expected\n" +
          "m.eff:53:53: error type-mismatch/003: argument 1 has type int, but Fn is expected\n" +
          "m.eff:53:67: error type-mismatch/003: argument 1 has type int, but Fn is expected\n" +
          "m.eff:58:40: error type-mismatch/003: argument 1 has type int, but Pt[] is expected\n",
      );
    },
  );
  assertReceipt(receipt);
});
