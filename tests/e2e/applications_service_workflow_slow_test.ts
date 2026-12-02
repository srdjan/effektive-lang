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

Deno.test("service workflow stores one order after a write fails before it reaches SQLite", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "service-workflow-write-fails-before-effect",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"faults":[{"phase":"write","n":1,"position":"before"}]}',
        BOOK,
      ]);
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.resultLine, BOOK_SAVED);
      // One failed write that never reached SQLite, one rollback, then one write and one commit.
      assertEquals(run.twins.store, [
        { call: 1, phase: "begin", result: "ok" },
        { call: 2, phase: "write", result: "fault-before" },
        { call: 3, phase: "rollback", result: "ok" },
        { call: 4, phase: "begin", result: "ok" },
        { call: 5, phase: "write", result: "ok" },
        { call: 6, phase: "commit", result: "ok" },
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("service workflow stops with a permanent failure when a commit fails after it took effect", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "service-workflow-commit-fails-after-effect",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"faults":[{"phase":"commit","n":1,"position":"after"}]}',
        BOOK,
      ]);
      // Observed on 2026-12-02 (decision ETD5 is open): the real COMMIT ran, the
      // adapter reports a permanent failure, and the order stays stored.
      assertEquals(run.exit, 1, run.stderr);
      assertEquals(run.twins.store, [
        { call: 1, phase: "begin", result: "ok" },
        { call: 2, phase: "write", result: "ok" },
        { call: 3, phase: "commit", result: "fault-after" },
      ]);
      assertEquals(
        run.resultLine,
        '{"result":{"outcome":"failure","error":{"_tag":"contracts#StoreFailure","kind":"Permanent","stage":"write"},"rows":[{"sku":"book","quantity":2,"total":24}]}}',
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("service workflow fails with the last store failure and stores nothing when every attempt fails", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "service-workflow-retry-exhausted",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        '{"faults":[{"phase":"write","n":1,"position":"before"},{"phase":"write","n":2,"position":"before"},{"phase":"write","n":3,"position":"before"},{"phase":"write","n":4,"position":"before"}]}',
        BOOK,
      ]);
      assertEquals(run.exit, 1, run.stderr);
      assertEquals(
        run.resultLine,
        '{"result":{"outcome":"failure","error":{"_tag":"contracts#StoreFailure","kind":"Transient","stage":"write"},"rows":[]}}',
      );
      assertEquals(run.twins.store, [
        { call: 1, phase: "begin", result: "ok" },
        { call: 2, phase: "write", result: "fault-before" },
        { call: 3, phase: "rollback", result: "ok" },
        { call: 4, phase: "begin", result: "ok" },
        { call: 5, phase: "write", result: "fault-before" },
        { call: 6, phase: "rollback", result: "ok" },
        { call: 7, phase: "begin", result: "ok" },
        { call: 8, phase: "write", result: "fault-before" },
        { call: 9, phase: "rollback", result: "ok" },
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

Deno.test("service workflow runs the same statements on the in-memory store and on SQLite behind one catalog", async () => {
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
      // Both stores reduce to the same canonical statement list.
      assertEquals(memory.twins.phases, ["begin", "write", "commit"]);
      assertEquals(sqlite.twins.phases, ["begin", "write", "commit"]);
      // Both stores quote through the same catalog twin with the same request.
      assertEquals(memory.twins.catalog, [
        { call: 1, request: "GET /price?sku=book", status: 200 },
      ]);
      assertEquals(sqlite.twins.catalog, [
        { call: 1, request: "GET /price?sku=book", status: 200 },
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("service workflow quotes a price without any effect on the store, also when the catalog fails", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "service-workflow-catalog-price-is-readonly",
      source: SOURCE,
    },
    async (project) => {
      await buildApplication(project);
      const quoted = await runApplication(
        project,
        "twin_main.ts",
        ['{"op":"price"}', '{"sku":"book"}'],
        { twinPrefix: "quoted-" },
      );
      const rejected = await runApplication(
        project,
        "twin_main.ts",
        [
          '{"op":"price","catalog":[{"call":1,"status":503}]}',
          '{"sku":"book"}',
        ],
        { twinPrefix: "rejected-" },
      );
      assertEquals(quoted.exit, 0, quoted.stderr);
      assertEquals(
        quoted.resultLine,
        '{"result":{"outcome":"success","price":12,"rows":[]}}',
      );
      assertEquals(quoted.twins.store, []);
      assertEquals(rejected.exit, 1, rejected.stderr);
      assertEquals(
        rejected.resultLine,
        '{"result":{"outcome":"failure","error":{"_tag":"contracts#CatalogFailure","sku":"book"},"rows":[]}}',
      );
      assertEquals(rejected.twins.store, []);
    },
  );
  assertReceipt(receipt);
});
