import { assertEquals, assertStringIncludes } from "@std/assert";
import { ROOT, runProcess, type RunResult } from "../scripts/lib.ts";

function runScenario(...args: readonly string[]): Promise<RunResult> {
  return runProcess(Deno.execPath(), [
    "test",
    "--allow-all",
    "--deny-write=fixtures/e2e/cli/matrix-scope-uncoupled/receipt.json",
    "--filter",
    "cli check --matrix keeps the Scope",
    "tests/e2e/cli_slow_test.ts",
    ...args,
  ], { cwd: ROOT });
}

Deno.test("a scenario checks its receipt with write access denied", async () => {
  const result = await runScenario();
  assertEquals(result.code, 0, result.stdout);
  assertStringIncludes(result.stdout, "1 passed | 0 failed");
});

Deno.test("a direct test command cannot update an end-to-end receipt", async () => {
  const result = await runScenario("--", "--update");
  assertEquals(result.code, 1);
  assertStringIncludes(
    result.stdout,
    "receipts update only through deno task e2e:update",
  );
});
