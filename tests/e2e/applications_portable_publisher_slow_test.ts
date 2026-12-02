// End-to-end scenarios of the portable publisher application. Each test builds
// the application with the real CLI and runs its entry module as a separate
// process. The key-value store runs as a digital twin or as real SQLite, and
// the clock runs as a twin. The receipt of each scenario is compared with
// fixtures/e2e/applications/<name>/receipt.json.

import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { runApplication } from "../support/e2e_applications.ts";

Deno.test("a stored draft is published once against the key-value twin", async () => {
  const receipt = await runScenario(
    {
      surface: "applications",
      name: "portable-publisher-publish",
      source: "applications/portable-publisher",
    },
    async (project) => {
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "twin_main.ts", [
        "publish",
        "twin",
        "{}",
      ]);
      project.twin("platform", run.twins.platform ?? []);
      project.twin("clock", run.twins.clock ?? []);
      assertEquals(run.step.exit, 0, run.stderr);
      assertEquals(run.result?.receipt, {
        id: "welcome",
        revision: 1,
        outcome: "published",
      });
      assertEquals(run.twins.platform?.at(-2), {
        call: 2,
        op: "set",
        key: "articles/welcome",
        outcome: "wrote:2",
      });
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
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "twin_main.ts", [
        "publish",
        "twin",
        '{"failCall":2}',
      ]);
      project.twin("platform", run.twins.platform ?? []);
      project.twin("clock", run.twins.clock ?? []);
      assertEquals(run.step.exit, 1, run.stderr);
      assertEquals(run.result?.error, "StorageUnavailable");
      assertEquals(run.result?.cause, "twin fault");
      assertEquals(run.twins.platform?.at(-2), {
        call: 2,
        op: "set",
        key: "articles/welcome",
        outcome: "fault:PlatformUnavailable",
      });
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
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "twin_main.ts", [
        "publish",
        "sqlite",
        "{}",
      ]);
      project.twin("clock", run.twins.clock ?? []);
      assertEquals(run.step.exit, 0, run.stderr);
      assertEquals(run.result?.receipt, {
        id: "welcome",
        revision: 1,
        outcome: "published",
      });
      assertEquals(Object.keys(run.step.files), ["publisher.sqlite"]);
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
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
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
      project.twin("platform", twin.twins.platform ?? []);
      assertEquals(twin.step.exit, 0, twin.stderr);
      assertEquals(sqlite.step.exit, 0, sqlite.stderr);
      assertEquals(twin.result, sqlite.result);
      assertEquals(twin.result?.observed, [
        "get absent: absent",
        "create: v1",
        "create again: CompareConflict",
        "update: v2",
        "update with stale version: CompareConflict",
        "get: two@v2",
        "empty key: InvalidKey",
        "malformed payload: InvalidPayload",
      ]);
    },
  );
  assertReceipt(receipt);
});
