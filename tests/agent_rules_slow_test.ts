import { assertEquals } from "@std/assert";
import { runProcess, withTempDir } from "../scripts/lib.ts";

Deno.test("check:agent-rules rejects a fast test file in tests/e2e and accepts the slow and census files", async () => {
  await withTempDir("effektive-agent-rules-", async (root) => {
    Deno.mkdirSync(`${root}/scripts`);
    Deno.mkdirSync(`${root}/tests/e2e`, { recursive: true });
    Deno.copyFileSync(
      new URL("../scripts/check_agent_rules.ts", import.meta.url),
      `${root}/scripts/check_agent_rules.ts`,
    );
    Deno.writeTextFileSync(`${root}/tests/e2e/ok_slow_test.ts`, "");
    Deno.writeTextFileSync(`${root}/tests/e2e/receipts_census_test.ts`, "");
    Deno.writeTextFileSync(`${root}/tests/e2e/playground_browser.ts`, "");
    const run = () =>
      runProcess(Deno.execPath(), [
        "run",
        "--allow-read",
        `${root}/scripts/check_agent_rules.ts`,
      ]);
    const accepted = await run();
    assertEquals(accepted.code, 0);
    Deno.writeTextFileSync(`${root}/tests/e2e/late_test.ts`, "");
    const rejected = await run();
    assertEquals(rejected.code, 1);
    assertEquals(
      rejected.stderr,
      "tests/e2e/late_test.ts must end in _slow_test.ts\n",
    );
  });
});
