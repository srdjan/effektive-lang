import { assertEquals, assertStringIncludes } from "@std/assert";

function runScenario(...args: readonly string[]): Promise<Deno.CommandOutput> {
  return new Deno.Command(Deno.execPath(), {
    args: [
      "test",
      "--allow-all",
      "--deny-write=fixtures/e2e/cli/matrix-scope-uncoupled/receipt.json",
      "--filter",
      "cli check --matrix keeps the Scope",
      "tests/e2e/cli_slow_test.ts",
      ...args,
    ],
    cwd: new URL("../", import.meta.url),
    stdout: "piped",
    stderr: "piped",
  }).output();
}

Deno.test("a scenario checks its receipt with write access denied", async () => {
  const result = await runScenario();
  assertEquals(result.code, 0, new TextDecoder().decode(result.stdout));
});

Deno.test("a direct test command cannot update an end-to-end receipt", async () => {
  const result = await runScenario("--", "--update");
  assertEquals(result.code, 1);
  assertStringIncludes(
    new TextDecoder().decode(result.stdout),
    "receipts update only through deno task e2e:update",
  );
});
