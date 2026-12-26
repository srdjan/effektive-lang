// End-to-end scenario of `effektive test --case`: one export runs with the JSON
// arguments of a case file in `fixtures/e2e/cli/replay-case/`.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path";
import {
  assertReceipt,
  type Project,
  runProcess,
  runScenario,
} from "../support/e2e.ts";

const HEADER = "Deterministic replay (seed 1, one case):\n";
const PASSED = "\nSummary: 1 passed, 0 failed, 0 skipped (seed 1)\n";
const MAIN = fromFileUrl(new URL("../../src/cli/main.ts", import.meta.url));
const CONFIG = fromFileUrl(new URL("../../deno.json", import.meta.url));

/** Runs one `test` command, and records the error line without the usage text. */
async function refusal(
  project: Project,
  argv: readonly string[],
): Promise<string> {
  const result = await runProcess(
    {
      args: [
        "run",
        "--quiet",
        "--config",
        CONFIG,
        "--allow-read",
        "--allow-write",
        "--allow-run=deno",
        MAIN,
        ...argv,
      ],
      cwd: project.root,
    },
    120_000,
    argv.join(" "),
  );
  assertEquals(result.exit, 2, result.stdout + result.stderr);
  assertEquals(result.stdout, "");
  const error = result.stderr.split("\n")[0];
  project.record({ kind: "refusal", argv, exit: result.exit, error });
  return error;
}

Deno.test("cli test --case runs one export with the arguments of a file", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-case" },
    async (project) => {
      const run = async (file: string, exit: number) => {
        const step = await project.cli(["test", "--case", file]);
        assertEquals(step.exit, exit, step.stdout + step.stderr);
        return step.stdout;
      };

      assertEquals(
        await run("ok.json", 0),
        HEADER + "  PASS  m#run (effect) — succeeded, replay OK\n" + PASSED,
      );
      assertEquals(
        await run("invalid.json", 0),
        HEADER +
          "  PASS  m#run (effect) — failed with SchemaError, replay OK\n" +
          PASSED,
      );

      const overflow = await run("overflow.json", 1);
      assertStringIncludes(
        overflow,
        "  FAIL  m#run (effect) — defect: RangeError: int overflow\n",
      );
      assertStringIncludes(
        overflow,
        '        input: [{"n":9007199254740991}]\n',
      );
      assert(!overflow.includes("reproduce"), overflow);

      assertStringIncludes(
        await run("mismatch.json", 1),
        "  FAIL  m#next (pure) — argument `n` does not match its type\n" +
          '        input: ["a",null,"1"]\n',
      );

      // Each argument reaches the export as the file states it.
      assertStringIncludes(
        await run("text.json", 1),
        '        input: ["</script> \\" \\\\ \u2028",' +
          '{"__proto__":1,"list":[1.5,null]},9007199254740991]\n',
      );

      const json = await project.cli([
        "test",
        "--case",
        "ok.json",
        "--json",
        "--seed",
        "5",
      ]);
      assertEquals(json.exit, 0, json.stdout + json.stderr);
      assertStringIncludes(json.stdout, '"seed": 5,');
      assertStringIncludes(json.stdout, '"case": {}');

      const unusable = [
        ["none.json", "the file does not exist"],
        ["m.eff", "it is not valid JSON"],
        [
          "shape.json",
          'it must hold only {"export": "<module>#<name>", "arguments": [...]}',
        ],
        ["unknown.json", "`m#walk` is not an exported function"],
        [
          "skipped.json",
          "`m#call` cannot run: parameter `step` has non-data type",
        ],
        ["count.json", "`m#run` takes 1 argument, but the case has 0"],
      ];
      for (const [file, reason] of unusable) {
        assertEquals(
          await refusal(project, ["test", "--case", file]),
          `effektive: cannot use case ${file}: ${reason}`,
        );
      }
      for (const flags of [["--paths"], ["--samples", "3"], ["--emit", "-"]]) {
        assertEquals(
          await refusal(project, ["test", "--case", "ok.json", ...flags]),
          `effektive: \`--case\` cannot be combined with \`${flags[0]}\``,
        );
      }
    },
  );
  assertReceipt(receipt);
});
