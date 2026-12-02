// End-to-end scenarios of the portable publisher application. Each test builds
// the application with the real CLI and runs its entry module as a separate
// process. The key-value store runs as a digital twin or as real SQLite, and
// the clock runs as a twin. The receipt of each scenario is compared with
// fixtures/e2e/applications/<name>/receipt.json.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import {
  buildApplication,
  runApplication,
} from "../support/e2e_applications.ts";

const publishedResult = {
  result: "published",
  receipt: { id: "welcome", revision: 1, outcome: "published" },
  committed: {
    kind: "published",
    id: "welcome",
    revision: 1,
    title: "Portable publishing",
    body: "One source workflow",
    publishedAt: 1700000000000,
  },
};

Deno.test("a stored draft is published once against the key-value twin", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "portable-publisher-publish",
      source: "applications/portable-publisher",
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        "publish",
        "twin",
        "{}",
      ]);
      assertEquals(run.step.exit, 0, run.stderr);
      assertEquals(run.result, publishedResult);
      assertEquals(run.twins.platform, [
        { op: "seed", key: "articles/welcome" },
        { op: "acquire" },
        { call: 1, op: "get", key: "articles/welcome", outcome: "found:1" },
        { call: 2, op: "set", key: "articles/welcome", outcome: "wrote:2" },
        { op: "release" },
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("a storage fault on the write reaches the caller as a typed failure and keeps the draft", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "portable-publisher-storage-fault",
      source: "applications/portable-publisher",
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        "publish",
        "twin",
        '{"failCall":2}',
      ]);
      assertEquals(run.step.exit, 1, run.stderr);
      assertEquals(run.result, {
        result: "failed",
        error: "StorageUnavailable",
        cause: "twin fault",
        committed: {
          kind: "draft",
          id: "welcome",
          revision: 0,
          title: "Portable publishing",
          body: "One source workflow",
        },
      });
      assertEquals(run.twins.platform, [
        { op: "seed", key: "articles/welcome" },
        { op: "acquire" },
        { call: 1, op: "get", key: "articles/welcome", outcome: "found:1" },
        {
          call: 2,
          op: "set",
          key: "articles/welcome",
          outcome: "fault:PlatformUnavailable",
        },
        { op: "release" },
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("a stored draft is published once against real SQLite", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "portable-publisher-sqlite",
      source: "applications/portable-publisher",
    },
    async (project) => {
      await buildApplication(project);
      const run = await runApplication(project, "twin_main.ts", [
        "publish",
        "sqlite",
        "{}",
      ]);
      assertEquals(run.step.exit, 0, run.stderr);
      assertEquals(run.result, publishedResult);
      assertEquals(run.step.files, { "publisher.sqlite": "sqlite" });
    },
  );
  assertReceipt(receipt);
});

Deno.test("the key-value twin and real SQLite give the same observable results", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "portable-publisher-kv-conformance",
      source: "applications/portable-publisher",
    },
    async (project) => {
      await buildApplication(project);
      const twin = await runApplication(project, "twin_main.ts", [
        "contract",
        "twin",
        "{}",
      ]);
      const sqlite = await runApplication(project, "twin_main.ts", [
        "contract",
        "sqlite",
        "{}",
      ]);
      assertEquals(twin.step.exit, 0, twin.stderr);
      assertEquals(sqlite.step.exit, 0, sqlite.stderr);
      assertEquals(twin.result, sqlite.result);
      assertEquals(twin.result, {
        result: "contract",
        store: "key-value",
        observed: [
          "get absent: absent",
          "create: v1",
          "create again: CompareConflict",
          "update: v2",
          "update with stale version: CompareConflict",
          "get: two@v2",
          "empty key: InvalidKey",
          "malformed payload: InvalidPayload",
        ],
        calls: [
          "set articles/welcome: wrote@v1",
          "get absent: absent",
          "set articles/welcome: CompareConflict",
          "set articles/welcome: wrote@v2",
          "set articles/welcome: CompareConflict",
          "get articles/welcome: found@v2",
          "set : InvalidKey",
          "set other: InvalidPayload",
        ],
      });
    },
  );
  assertReceipt(receipt);
});
