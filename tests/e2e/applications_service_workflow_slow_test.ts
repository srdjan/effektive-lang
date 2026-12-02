// End-to-end scenarios of the service workflow application. Each test builds
// the application with the CLI, runs twin_main.ts against a loopback catalog
// twin and a real SQLite file, and compares the receipt with the committed
// receipt.json in fixtures/e2e/applications/<name>/.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import {
  buildApplication,
  runNetApplication as runApplication,
} from "../support/e2e_applications.ts";

const SOURCE = "applications/service-workflow";
const BOOK = '{"sku":"book","quantity":2}';
const BOOK_SAVED =
  '{"result":{"outcome":"success","receipt":{"sku":"book","quantity":2,"total":24},"rows":[{"sku":"book","quantity":2,"total":24}]}}';

Deno.test("service workflow saves one order and returns its receipt", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "service-workflow-saves-an-order",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", ["{}", BOOK]);
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.resultLine, BOOK_SAVED);
    },
  );
  assertReceipt(receipt);
});

Deno.test("service workflow stores one order after a retried save fails once", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "service-workflow-retries-a-failed-save",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"writes":[1]}',
        BOOK,
      ]);
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.resultLine, BOOK_SAVED);
      // One failed write, one rollback, then exactly one write and one commit.
      assertEquals(run.twins.store, [
        { call: 1, phase: "begin", result: "ok" },
        { call: 2, phase: "write", result: "fault" },
        { call: 3, phase: "rollback", result: "ok" },
        { call: 4, phase: "begin", result: "ok" },
        { call: 5, phase: "write", result: "ok" },
        { call: 6, phase: "commit", result: "ok" },
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("service workflow reports an unavailable catalog and stores nothing", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "service-workflow-reports-a-catalog-failure",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"catalog":[{"call":1,"status":503}]}',
        BOOK,
      ]);
      assertEquals(run.exit, 1, run.stderr);
      assertEquals(
        run.resultLine,
        '{"result":{"outcome":"failure","error":{"_tag":"contracts#CatalogFailure","sku":"book"},"rows":[]}}',
      );
      assertEquals(run.twins.catalog, [
        { call: 1, request: "GET /price?sku=book", status: 503 },
      ]);
      assertEquals(run.twins.store, []);
    },
  );
  assertReceipt(receipt);
});

Deno.test("service workflow gives the same result on the in-memory store and on SQLite", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "service-workflow-store-conformance",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const memory = await runApplication(
        project,
        "twin_main.ts",
        ['{"store":"memory"}', BOOK],
        { twinPrefix: "memory-" },
      );
      const sqlite = await runApplication(
        project,
        "twin_main.ts",
        ['{"store":"sqlite"}', BOOK],
        { twinPrefix: "sqlite-" },
      );
      assertEquals(memory.resultLine, BOOK_SAVED);
      assertEquals(sqlite.resultLine, BOOK_SAVED);
    },
  );
  assertReceipt(receipt);
});
