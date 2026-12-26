// Each application passes `effektive test --paths`, and the generated inputs
// reach its behavior: each exported effectful function succeeds at least once,
// and each service failure occurs. `EXCEPTIONS` lists each export or failure
// that the run does not reach.
//
// The seed and the sample count are recorded values: 4 is the smallest count
// that a search found, and seed 187 reaches each case with it. A change to an
// application or to the input generator can need a new search.

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { runProcess } from "../scripts/lib.ts";
import { parseReplayReport } from "../src/core/mod.ts";

const SEED = 187;
const SAMPLES = 4;

const MAIN = fromFileUrl(new URL("../src/cli/main.ts", import.meta.url));
const APPLICATIONS = fromFileUrl(
  new URL("../fixtures/applications/", import.meta.url),
);

/** Each gap that stays, and the reason. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  "portable-publisher grants#grantPublishOne: skipped":
    "Its `publish` parameter is a function, so the harness skips the export.",
  "scheduled-worker worker#retryPolicy: skipped":
    "Its result is a retry schedule, not data, so the harness skips the export.",
};

async function gapsOf(application: string): Promise<string[]> {
  const run = await runProcess(Deno.execPath(), [
    "run",
    "--allow-read",
    "--allow-write",
    "--allow-run=deno",
    MAIN,
    "test",
    `${APPLICATIONS}${application}`,
    "--paths",
    "--json",
    "--seed",
    `${SEED}`,
    "--samples",
    `${SAMPLES}`,
  ]);
  assertEquals(run.code, 0, run.stdout + run.stderr);
  // The parser reads one line, and the command indents the report.
  const report = parseReplayReport(run.stdout.replaceAll("\n", ""));
  assert(report.ok, run.stdout);
  const gaps: string[] = [];
  for (const item of report.value.results) {
    const name = `${application} ${item.module}#${item.name}`;
    if (item.status === "skip") {
      gaps.push(`${name}: skipped`);
      continue;
    }
    if (item.execution === "pure") continue;
    const succeeded = item.passed > item.expectedFailures ||
      (item.paths?.decoded?.successes ?? 0) > 0;
    if (!succeeded) gaps.push(`${name}: no success`);
    for (const path of item.paths?.failures ?? []) {
      if (!path.generated || path.samples === 0) {
        gaps.push(`${name}: no ${path.method} failure ${path.error}`);
      }
    }
  }
  return gaps;
}

Deno.test("each application reaches its successes and service failures", async () => {
  const applications = [...Deno.readDirSync(APPLICATIONS)]
    .filter((entry) => entry.isDirectory)
    .map((entry) => entry.name)
    .sort();
  const gaps: string[] = [];
  for (const application of applications) {
    gaps.push(...await gapsOf(application));
  }
  assertEquals(gaps, Object.keys(EXCEPTIONS));
});
