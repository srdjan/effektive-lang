import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/mod.ts";
import { assertValidProject } from "./helpers.ts";

// Each gate fixture lists the sources that declare its service methods.
const fixtures = [
  {
    directory: "service-workflow",
    sources: ["effektive.json", "contracts.eff", "host.effi", "workflow.eff"],
    entry: "workflow.eff",
    methods: {
      "Catalog.price": "readonly",
      "Store.save": "idempotent",
    },
  },
  {
    directory: "scheduled-worker",
    sources: ["effektive.json", "contracts.eff", "worker.eff"],
    entry: "worker.eff",
    methods: {
      "Jobs.open": "idempotent",
      "Jobs.execute": "idempotent",
      "Jobs.close": "idempotent",
    },
  },
] as const;

function markers(directory: string, sources: readonly string[], entry: string) {
  const base = new URL(
    `../fixtures/applications/${directory}/`,
    import.meta.url,
  );
  const files = Object.fromEntries(
    sources.map((name) => [name, Deno.readTextFileSync(new URL(name, base))]),
  );
  const checked = checkProject(memoryHost(files), "", [entry]);
  assert(checked.ok, JSON.stringify(checked));
  const found: Record<string, string> = {};
  for (const result of assertValidProject(checked.value).values()) {
    assert(result.ok, JSON.stringify(result));
    for (const declaration of result.value.declarations) {
      if (declaration.kind !== "service") continue;
      for (const method of declaration.methods) {
        if (method.replayability === undefined) continue;
        found[`${declaration.name}.${method.name}`] = method.replayability;
      }
    }
  }
  return {
    found,
    runtimeTest: Deno.readTextFileSync(new URL("runtime_test.ts", base)),
  };
}

for (const fixture of fixtures) {
  Deno.test(`replayability census: ${fixture.directory} marks match the table and each has a law case`, () => {
    const { found, runtimeTest } = markers(
      fixture.directory,
      fixture.sources,
      fixture.entry,
    );
    assertEquals(found, fixture.methods);
    for (const method of Object.keys(fixture.methods)) {
      const name = method.replace(".", "\\.");
      assert(
        new RegExp(`Deno\\.test\\(\\s*"replayability: ${name} `).test(
          runtimeTest,
        ),
        `${fixture.directory}/runtime_test.ts has no "replayability: ${method} " test`,
      );
    }
  });
}
