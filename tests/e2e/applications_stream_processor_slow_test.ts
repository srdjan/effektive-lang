// End-to-end scenarios of the stream processor application. Each test builds the
// application with the real CLI, runs its entry module as a separate process
// against the digital twin of the input, the transform, and the output, and
// compares the receipt with fixtures/e2e/applications/<name>/receipt.json.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import {
  buildApplication,
  runApplication,
} from "../support/e2e_applications.ts";

Deno.test("a full stream of five items is written in ordered batches and both sessions close", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "stream-processor-full-stream",
      source: "applications/stream-processor",
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", ["{}"]);
      assertEquals(run.step.exit, 0, run.stderr);
      assertEquals(run.result, {
        result: "completed",
        batches: [[10, 20], [30, 40], [50]],
        active: 0,
      });
      assertEquals(run.twins.stream, [
        "open:input",
        "opened:input:1",
        "open:output",
        "opened:output:2",
        "pull:0",
        "done:pull:0",
        "pull:1",
        "done:pull:1",
        "pull:2",
        "done:pull:2",
        "pull:3",
        "done:pull:3",
        "pull:4",
        "done:pull:4",
        "transform:1",
        "transformed:1",
        "transform:2",
        "transformed:2",
        "write:1,2",
        "done:write:1,2",
        "pull:5",
        "done:pull:5",
        "transform:3",
        "transformed:3",
        "transform:4",
        "transformed:4",
        "write:3,4",
        "done:write:3,4",
        "transform:5",
        "transformed:5",
        "write:5",
        "done:write:5",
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
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"failPull":3}',
      ]);
      assertEquals(run.step.exit, 1, run.stderr);
      assertEquals(run.result, {
        result: "failed",
        error: "InputFailure",
        stage: "pull",
        batches: [[10, 20], [30]],
        active: 0,
      });
      assertEquals(run.twins.stream, [
        "open:input",
        "opened:input:1",
        "open:output",
        "opened:output:2",
        "pull:0",
        "done:pull:0",
        "pull:1",
        "done:pull:1",
        "pull:2",
        "done:pull:2",
        "pull:3",
        "transform:1",
        "transformed:1",
        "transform:2",
        "transformed:2",
        "write:1,2",
        "done:pull:3",
        "done:write:1,2",
        "transform:3",
        "transformed:3",
        "write:3",
        "done:write:3",
        "close:output",
        "closed:output",
        "close:input",
        "closed:input",
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("an input fault at the first pull fails the stream at once with nothing written and both sessions close", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "stream-processor-input-fails-at-once",
      source: "applications/stream-processor",
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"failPull":0}',
      ]);
      assertEquals(run.step.exit, 1, run.stderr);
      assertEquals(run.result, {
        result: "failed",
        error: "InputFailure",
        stage: "pull",
        batches: [],
        active: 0,
      });
      assertEquals(run.twins.stream, [
        "open:input",
        "opened:input:1",
        "open:output",
        "opened:output:2",
        "pull:0",
        "done:pull:0",
        "close:output",
        "closed:output",
        "close:input",
        "closed:input",
      ]);
    },
  );
  assertReceipt(receipt);
});
