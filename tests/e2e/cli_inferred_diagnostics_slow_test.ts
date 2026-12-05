import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";

Deno.test("cli check reports the exact diagnostics of inferred input contracts", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "inferred-input-diagnostics" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "callback.eff:2:33: error type-mismatch/008: a value of type unknown is not a function\n" +
          "callback.eff:2:33: error type-mismatch/011: the parameter `callback` needs a type annotation because its callback type cannot be inferred\n" +
          "conflict.eff:5:43: error type-mismatch/014: the inferred input `input` has conflicting requirements at `input`: Right and Left\n" +
          "conflict.eff:5:56: error type-mismatch/003: argument 1 has type Right, but Left is expected\n" +
          "conflict.eff:5:56: error type-mismatch/014: the inferred input `input` has conflicting requirements at `input`: Right and Left\n" +
          "deferred.eff:4:23: error type-mismatch/010: the inferred input `job` has no compiler-derived schema; use a concrete annotation or a source-owned decoder\n" +
          "fails.eff:4:1: error failure-contract/001: an exported function with an inferred input contract must list SchemaError in its `fails` clause\n" +
          "fails.eff:4:23: note: this input is checked, so the function can fail with `SchemaError`\n" +
          "host.effi:3:26: error declaration/018: host interfaces must expose unrefined data; use a checked source entry\n" +
          "opaque.eff:2:22: error type-mismatch/010: the inferred input `input` has no compiler-derived schema; use a concrete annotation or a source-owned decoder\n" +
          "recursive.eff:2:7: error execution-mode/003: `loop` is recursive, so it needs explicit parameter and result annotations\n" +
          "sealed.eff:2:24: error type-mismatch/010: the inferred input `input` has no compiler-derived schema; use a concrete annotation or a source-owned decoder\n" +
          "svc.eff:6:71: error type-mismatch/003: argument 1 has type int, but unknown is expected\n" +
          "svc.eff:7:76: error type-mismatch/003: argument 1 has type int, but unknown is expected\n",
      );
    },
  );
  assertReceipt(receipt);
});
