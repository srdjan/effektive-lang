// Runs the axiomatic-hexagonal tutorial commands on a copy of
// `fixtures/axiomatic-hexagonal/`: build with target checking, validate the
// lowered IR independently, type-check the host driver, and verify all runtime
// invariants and printed output match the tutorial.

import { assertEquals } from "@std/assert";
import { tscLock } from "../src/cli/tsc.ts";
import { copyDirectory, FIXTURES } from "./helpers.ts";
import { withTempDir } from "../scripts/lib.ts";
import { validationProblems } from "./validate_helpers.ts";

async function run(args: string[], cwd: string | URL): Promise<string> {
  const result = await new Deno.Command(Deno.execPath(), {
    args,
    cwd,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  const stdout = decoder.decode(result.stdout);
  assertEquals(result.code, 0, decoder.decode(result.stderr) + stdout);
  return stdout;
}

Deno.test("the axiomatic-hexagonal project builds, type-checks, and verifies runtime axioms", async () => {
  await withTempDir("effektive-axiomatic-hexagonal-", async (dir) => {
    copyDirectory(new URL("axiomatic-hexagonal/", FIXTURES), dir);
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    const root = new URL("../", import.meta.url);
    await run(["task", "effektive", "build", dir, "--tsc"], root);
    assertEquals(validationProblems(dir), []);

    const entry = [
      "--config",
      `${dir}/deno.json`,
      `--lock=${dir}/deno.lock`,
      `${dir}/main.ts`,
    ];
    await run(["check", ...entry], root);
    const output = await run(["run", ...entry], root);
    const report = JSON.parse(output);
    assertEquals(report, {
      quoted: { quoteId: "quote-1", total: 2500 },
      poolEvents: [
        "acquire#1",
        "fail#1",
        "close#1",
        "acquire#2",
        "insert#2:2500",
        "close#2",
      ],
      auditLog: ["audit:quote-1"],
      outOfStock: "out-of-stock:sku-missing",
      interrupted: ["sku-slow"],
      invalidInput: "rejected:SchemaError",
      inMemoryQuote: { quoteId: "mem-1", total: 1500 },
    });

    const tutorial = Deno.readTextFileSync(
      new URL("../docs/axiomatic-hexagonal-tutorial.md", import.meta.url),
    );
    assertEquals(tutorial.includes(`\`\`\`text\n${output}\`\`\``), true);
  });
});
