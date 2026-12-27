// The emitted fixture projects as a fixed point of `deno fmt`, as design record
// D12 requires. The census covers each fixture project outside fixtures/errors,
// and one project of the single-file modules in fixtures/emit. It skips the
// invalid scenario projects of fixtures/e2e, listed below. It never counts a
// receipt.json as a project file. A scenario that names a `source` project has
// no project of its own in fixtures/e2e.

import { assertEquals } from "@std/assert";
import { dirname } from "@std/path";
import { emitFiles, listFixtures, projectFiles } from "./helpers.ts";
import { deno } from "./process_helpers.ts";
import { withTemporary } from "./emit_slow_helpers.ts";

const INVALID_SCENARIOS = new Set([
  "e2e/cli/arrow-mode-diagnostics",
  "e2e/cli/duplicate-field-record",
  "e2e/cli/check-sorted-diagnostics",
  "e2e/cli/check-fix-keeps-harmful-repair",
  "e2e/cli/check-fix-writes-arrows",
  "e2e/cli/check-fix-writes-contracts",
  "e2e/cli/check-fix-with-architecture-rule",
  "e2e/cli/checker-edge-cases",
  "e2e/cli/contract-origins-and-retry-notes",
  "e2e/cli/written-contracts-scope",
  "e2e/cli/config-error-exit-2",
  "e2e/cli/architecture-service-pattern",
  "e2e/cli/readonly-services",
  "e2e/cli/inferred-input-diagnostics",
  "e2e/cli/inferred-contract-selection",
  "e2e/cli/pure-callback-rejects-effect",
  "e2e/cli/parenthesized-arrow-parameters/legacy",
  "e2e/cli/explicit-record-fields/legacy",
  "e2e/cli/explicit-record-tags",
  "e2e/cli/payment-defects",
  "e2e/cli/replay-rules-through-names",
  "e2e/cli/idempotent-layer-method",
  "e2e/cli/retry-outer-ref-write",
  "e2e/cli/retry-repeated-success",
  "e2e/cli/return-hint",
  "e2e/cli/check-json/broken",
  "e2e/cli/check-json/fixable",
  "e2e/cli/pretty-diagnostics-and-hints",
  "e2e/cli/using-refuses-forked-child",
  "e2e/lsp/arrow-quick-fix",
]);

function fixtureProjects(): ReadonlyMap<string, Record<string, string>> {
  const projects = new Map<string, Record<string, string>>();
  for (const config of listFixtures(".", /^effektive\.json$/)) {
    const root = dirname(config.path.slice("./".length));
    if (!root.startsWith("errors/") && !INVALID_SCENARIOS.has(root)) {
      const files = projectFiles(root);
      delete files["receipt.json"];
      projects.set(root, files);
    }
  }
  const singles: Record<string, string> = { "effektive.json": "{}" };
  for (const file of listFixtures("emit", /\.eff$/)) {
    const name = file.path.slice("emit/".length);
    if (!name.includes("/")) singles[name] = file.text;
  }
  projects.set("emit", singles);
  return projects;
}

Deno.test("deno fmt keeps the emitted fixture modules", async () => {
  await withTemporary(async (dir) => {
    const emitted = new Map<string, string>();
    for (const [root, files] of fixtureProjects()) {
      const entries = Object.keys(files).filter((f) => f.endsWith(".eff"));
      for (const [name, module] of emitFiles(files, entries)) {
        emitted.set(`${root}/${name}.ts`, module.text);
      }
    }
    for (const [path, text] of emitted) {
      Deno.mkdirSync(dirname(`${dir}/${path}`), { recursive: true });
      Deno.writeTextFileSync(`${dir}/${path}`, text);
    }
    const run = await deno(dir, ["fmt", "--quiet", "."]);
    assertEquals(run.code, 0, `deno fmt failed:\n${run.stderr}`);
    const changed = [...emitted]
      .filter(([path, text]) =>
        Deno.readTextFileSync(`${dir}/${path}`) !== text
      )
      .map(([path]) => path)
      .sort();
    assertEquals(emitted.size, 148);
    assertEquals(changed, []);
  });
});
