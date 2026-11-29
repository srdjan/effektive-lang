// The emitted fixture projects as a fixed point of `deno fmt`, as design record
// D12 requires. The census covers each fixture project outside fixtures/errors
// and one project of the single-file modules in fixtures/emit.

import { assertEquals } from "@std/assert";
import { dirname } from "@std/path";
import { emitFiles, listFixtures, projectFiles } from "./helpers.ts";
import { deno } from "./process_helpers.ts";
import { withTemporary } from "./emit_slow_helpers.ts";

function fixtureProjects(): ReadonlyMap<string, Record<string, string>> {
  const projects = new Map<string, Record<string, string>>();
  for (const config of listFixtures(".", /^effektive\.json$/)) {
    const root = dirname(config.path.slice("./".length));
    if (!root.startsWith("errors/")) projects.set(root, projectFiles(root));
  }
  const singles: Record<string, string> = { "effektive.json": "{}" };
  for (const file of listFixtures("emit", /\.eff$/)) {
    const name = file.path.slice("emit/".length);
    if (!name.includes("/")) singles[name] = file.text;
  }
  projects.set("emit", singles);
  return projects;
}

Deno.test("deno fmt keeps the emitted fixture modules, except the open findings F34 to F44", async () => {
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
    assertEquals(emitted.size, 88);
    // Each fix of a finding in F34 to F44 removes its modules from this list.
    assertEquals(changed, [
      "applications/order-lifecycle/contracts.ts",
      "applications/portable-publisher/feature.ts",
      "applications/portable-publisher/grants.ts",
      "applications/portable-publisher/platform.ts",
      "applications/portable-publisher/publisher.ts",
      "applications/stream-processor/processor.ts",
      "axiomatic-hexagonal/quote.ts",
      "emit/contextual-options.ts",
      "emit/lift-containers/main.ts",
      "emit/schema-composition.ts",
      "emit/schema-constructor-fields.ts",
      "emit/schema-constructor-metadata.ts",
      "emit/schema-constructor-optional.ts",
      "emit/schema-constructor-order.ts",
      "emit/schema-constructor-recursive.ts",
      "emit/schema-constructor.ts",
      "emit/schema-default-encoding.ts",
      "emit/schema-effectful-optional.ts",
      "emit/schema-encoded-default.ts",
      "emit/schema-general-union.ts",
      "emit/schema-null-default.ts",
      "emit/schema-nullable-optional.ts",
      "emit/schema-optional-transform.ts",
      "emit/schema-optional-union.ts",
      "emit/schema-recursive-adapters.ts",
      "emit/schema-recursive-wire.ts",
      "emit/schema-required-optional.ts",
      "emit/unmatched/main.ts",
    ]);
  });
});
