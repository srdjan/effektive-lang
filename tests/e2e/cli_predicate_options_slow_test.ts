import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { runApplication } from "../support/e2e_applications.ts";

Deno.test("retry and repeat require while and preserve predicate order", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "predicate-options" },
    async (project) => {
      await project.edit("legacy/effektive.json", "{}\n");
      await project.edit(
        "legacy/legacy.eff",
        `type Count = int
error Stop = { count: Count }
type Row = { count: Count }
service LegacyJobs {
  readonly attempt(): Count fails Stop
  next(): Row
}
const again = () ~> retry(LegacyJobs.attempt(), { until: (error) => error.count > 2 })
const repeatJob = () ~> repeat(LegacyJobs.next(), { until: (row) => row.count > 2 })
`,
      );
      const rejected = await project.cli(["build", "legacy"]);
      assertEquals(rejected.exit, 1, rejected.stdout + rejected.stderr);
      assertEquals(rejected.files, {});
      assertEquals(rejected.stderr, "1 module, 2 diagnostics\n");
      assertEquals(
        rejected.stdout,
        "legacy.eff:8:51: error type-mismatch/010: replace the `until` option of `retry` with `while` using `!stop(value)`. With both predicates, use `keep(value) && !stop(value)`\n" +
          "legacy.eff:9:53: error type-mismatch/010: replace the `until` option of `repeat` with `while` using `!stop(value)`. With both predicates, use `keep(value) && !stop(value)`\n",
      );
      await project.remove("legacy/legacy.eff");
      await project.remove("legacy/effektive.json");
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "main.mts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        retry: {
          outcome: { failure: { _tag: "main#JobFailed", attempt: 4 } },
          events: [
            "build:stop",
            "build:schedule",
            "build:keep",
            "job:1@0",
            "schedule:1",
            "keep:1",
            "stop:1",
            "job:2@10",
            "schedule:2",
            "keep:2",
            "stop:2",
            "job:3@20",
            "schedule:3",
            "keep:3",
            "stop:3",
            "job:4@30",
            "schedule:4",
            "keep:4",
            "stop:4",
          ],
        },
        setup: {
          outcome: { failure: { _tag: "main#SetupFailed", label: "stop" } },
          events: ["build:stop"],
        },
        predicate: {
          outcome: {
            failure: { _tag: "main#PredicateFailed", label: "keep", value: 2 },
          },
          events: [
            "build:stop",
            "build:schedule",
            "build:keep",
            "job:1@0",
            "schedule:1",
            "keep:1",
            "stop:1",
            "job:2@10",
            "schedule:2",
            "keep:2",
          ],
        },
        repeat: {
          outcome: { ok: 2 },
          events: [
            "build:repeat-stop",
            "build:repeat-keep",
            "next:1",
            "keep:1",
            "stop:1",
            "next:2",
            "keep:2",
          ],
        },
        until: 7,
      }]);
    },
  );
  assertReceipt(receipt);
});
