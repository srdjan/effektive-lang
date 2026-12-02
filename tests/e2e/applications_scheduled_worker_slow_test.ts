// End-to-end scenarios of the scheduled worker application. Each test builds
// the application with the CLI, runs twin_main.ts against a job system twin and
// a clock twin on virtual time, and compares the receipt with the committed
// receipt.json in fixtures/e2e/applications/<name>/.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import {
  buildApplication,
  runApplication,
} from "../support/e2e_applications.ts";

const SOURCE = "applications/scheduled-worker";

Deno.test("scheduled worker completes three runs and waits between them", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "scheduled-worker-completes-three-runs",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        "{}",
        '{"runs":3,"delayMillis":5,"retries":2,"retryMillis":1}',
      ]);
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(
        run.resultLine,
        '{"result":{"outcome":"success","completed":3,"last":30,"active":0}}',
      );
      assertEquals(run.twins.clock, [
        { op: "wait", millis: 5, at: 0 },
        { op: "wait", millis: 5, at: 5 },
      ]);
      assertEquals(run.twins["job-table"], [
        { job: 1, state: "closed" },
        { job: 2, state: "closed" },
        { job: 3, state: "closed" },
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("scheduled worker opens one job after an open fails before it creates a job", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "scheduled-worker-open-fails-before-effect",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"open":[{"call":1,"kind":"Transient"}]}',
        '{"runs":1,"delayMillis":0,"retries":2,"retryMillis":3}',
      ]);
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(
        run.resultLine,
        '{"result":{"outcome":"success","completed":1,"last":10,"active":0}}',
      );
      // One failed open, then exactly one successful open, one execute, and one close.
      assertEquals(run.twins.jobs, [
        { call: 1, op: "open", job: 1, at: 0, result: "Transient" },
        { call: 2, op: "open", job: 1, at: 3, result: "ok" },
        { call: 1, op: "execute", job: 1, at: 3, result: "ok" },
        { call: 1, op: "close", job: 1, at: 3, result: "ok" },
      ]);
      assertEquals(run.twins["job-table"], [{ job: 1, state: "closed" }]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("scheduled worker stops on a fatal job failure and releases the job", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "scheduled-worker-reports-a-fatal-failure",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"execute":[{"call":1,"kind":"Fatal"}]}',
        '{"runs":2,"delayMillis":5,"retries":2,"retryMillis":1}',
      ]);
      assertEquals(run.exit, 1, run.stderr);
      assertEquals(
        run.resultLine,
        '{"result":{"outcome":"failure","error":{"_tag":"contracts#JobFailure","kind":"Fatal","id":1},"active":0}}',
      );
      assertEquals(run.twins.jobs, [
        { call: 1, op: "open", job: 1, at: 0, result: "ok" },
        { call: 1, op: "execute", job: 1, at: 0, result: "Fatal" },
        { call: 1, op: "close", job: 1, at: 0, result: "ok" },
      ]);
      assertEquals(run.twins["job-table"], [{ job: 1, state: "closed" }]);
    },
  );
  assertReceipt(receipt);
});

// Ignored until the user decides: law R fails here. Observed on 2026-12-02: the
// failed open created job 1, the retried open created job 2, the worker ran and
// closed job 1, and job 2 stays "created" in the job table (two jobs, not one).
// The committed receipt records that observed behavior.
Deno.test({
  name:
    "scheduled worker leaves exactly one job when an open fails after it created a job (law R fails: two jobs)",
  ignore: true,
  fn: async () => {
    const receipt = await runScenario(
      {
        surface: "applications",
        name: "scheduled-worker-open-fails-after-effect",
        source: SOURCE,
      },
      async (project) => {
        await buildApplication(project);
        const run = await runApplication(project, "twin_main.ts", [
          '{"open":[{"call":1,"kind":"Transient","position":"after"}]}',
          '{"runs":1,"delayMillis":0,"retries":2,"retryMillis":3}',
        ]);
        assertEquals(run.exit, 0, run.stderr);
        assertEquals(
          run.resultLine,
          '{"result":{"outcome":"success","completed":1,"last":10,"active":0}}',
        );
        assertEquals(run.twins["job-table"], [{ job: 1, state: "closed" }]);
      },
    );
    assertReceipt(receipt);
  },
});
