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
        "arithmetic.eff:2:32: error type-mismatch/007: the operator `+` does not accept operands of type unknown and Duration\n" +
          "arithmetic.eff:3:32: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:4:32: error type-mismatch/007: the operator `+` does not accept operands of type Duration and unknown\n" +
          "arithmetic.eff:5:35: error type-mismatch/003: argument 2 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:6:19: error type-mismatch/007: the operator `+` does not accept operands of type unknown and Duration\n" +
          "arithmetic.eff:7:21: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:8:32: error type-mismatch/007: the operator `+` does not accept operands of type unknown and Duration\n" +
          "arithmetic.eff:9:32: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:10:32: error type-mismatch/007: the operator `-` does not accept operands of type unknown and Duration\n" +
          "arithmetic.eff:11:32: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:12:19: error type-mismatch/007: the operator `-` does not accept operands of type unknown and Duration\n" +
          "arithmetic.eff:13:21: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:14:22: error type-mismatch/007: the operator `-` does not accept operands of type unknown and unknown\n" +
          "arithmetic.eff:15:21: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:15:27: error type-mismatch/003: argument 2 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:17:31: error type-mismatch/003: argument 1 has type boolean, but Instant is expected\n" +
          "arithmetic.eff:18:27: error type-mismatch/007: the operator `-` does not accept operands of type unknown and Int\n" +
          "arithmetic.eff:19:27: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:20:42: error type-mismatch/003: the function body has type Instant, but Duration is expected\n" +
          "arithmetic.eff:21:33: error type-mismatch/003: argument 1 has type boolean, but Duration is expected\n" +
          "arithmetic.eff:22:38: error type-mismatch/007: the operator `+` does not accept operands of type Duration and Int\n" +
          "arithmetic.eff:23:29: error type-mismatch/003: argument 1 has type boolean, but Duration is expected\n" +
          "arithmetic.eff:24:41: error type-mismatch/003: the function body has type Duration, but Instant is expected\n" +
          "arithmetic.eff:25:33: error type-mismatch/003: argument 1 has type boolean, but Instant is expected\n" +
          "arithmetic.eff:26:42: error type-mismatch/003: the function body has type Duration, but Instant is expected\n" +
          "arithmetic.eff:27:37: error type-mismatch/003: argument 2 has type boolean, but Duration is expected\n" +
          "arithmetic.eff:28:38: error type-mismatch/003: the function body has type number, but Duration is expected\n" +
          "arithmetic.eff:29:32: error type-mismatch/003: argument 2 has type boolean, but int is expected\n" +
          "arithmetic.eff:30:43: error type-mismatch/003: the function body has type number, but Duration is expected\n" +
          "arithmetic.eff:31:34: error type-mismatch/003: argument 1 has type boolean, but Duration is expected\n" +
          "arithmetic.eff:34:36: error type-mismatch/003: argument 1 has type boolean, but Duration is expected\n" +
          "arithmetic.eff:35:25: error type-mismatch/004: the function takes 1 argument, but 2 are given\n" +
          "arithmetic.eff:36:23: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:37:33: error type-mismatch/008: a value of type unknown is not a function\n" +
          "arithmetic.eff:37:33: error type-mismatch/011: the parameter `b` needs a type annotation because its callback type cannot be inferred\n" +
          "arithmetic.eff:38:23: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:38:29: error type-mismatch/003: argument 2 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:39:39: error type-mismatch/008: a value of type unknown is not a function\n" +
          "arithmetic.eff:39:39: error type-mismatch/011: the parameter `b` needs a type annotation because its callback type cannot be inferred\n" +
          "arithmetic.eff:40:23: error type-mismatch/003: argument 1 has type boolean, but unknown is expected\n" +
          "arithmetic.eff:40:29: error type-mismatch/003: argument 2 has type boolean, but unknown is expected\n" +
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
