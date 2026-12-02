// End-to-end scenarios of the stream processor application. Each test builds the
// application with the real CLI, runs its entry module as a separate process
// against the digital twin of the input, the transform, and the output, and
// compares the receipt with fixtures/e2e/applications/<name>/receipt.json.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { runApplication } from "../support/e2e_applications.ts";

Deno.test("a full stream of five items is written in ordered batches and both sessions close", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "stream-processor-full-stream",
      source: "applications/stream-processor",
    },
    async (project) => {
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "twin_main.ts", ["{}"]);
      project.twin("stream", run.twins.stream ?? []);
      assertEquals(run.step.exit, 0, run.stderr);
      assertEquals(run.result, {
        result: "completed",
        batches: [[10, 20], [30, 40], [50]],
        active: 0,
      });
      assertEquals(run.twins.stream?.slice(-4), [
        "close:output",
        "closed:output",
        "close:input",
        "closed:input",
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("an input fault at the fourth pull fails the stream after a full and a partial batch and both sessions close", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "stream-processor-input-fault",
      source: "applications/stream-processor",
    },
    async (project) => {
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "twin_main.ts", [
        '{"failPull":3}',
      ]);
      project.twin("stream", run.twins.stream ?? []);
      assertEquals(run.step.exit, 1, run.stderr);
      assertEquals(run.result, {
        result: "failed",
        error: "InputFailure",
        stage: "pull",
        batches: [[10, 20], [30]],
        active: 0,
      });
      assertEquals(run.twins.stream?.slice(-4), [
        "close:output",
        "closed:output",
        "close:input",
        "closed:input",
      ]);
    },
  );
  assertReceipt(receipt);
});
