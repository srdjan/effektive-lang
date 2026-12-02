// The emitted fixture projects as a fixed point of `deno fmt`, as design record
// D12 requires. The census covers each fixture project outside fixtures/errors
// and fixtures/e2e, and one project of the single-file modules in fixtures/emit.
// A scenario of fixtures/e2e can hold an invalid project, as fixtures/errors does.

import { assertEquals } from "@std/assert";
import { dirname } from "@std/path";
import { emitFiles, listFixtures, projectFiles } from "./helpers.ts";
import { deno } from "./process_helpers.ts";
import { withTemporary } from "./emit_slow_helpers.ts";

function fixtureProjects(): ReadonlyMap<string, Record<string, string>> {
  const projects = new Map<string, Record<string, string>>();
  for (const config of listFixtures(".", /^effektive\.json$/)) {
    const root = dirname(config.path.slice("./".length));
    if (!root.startsWith("errors/") && !root.startsWith("e2e/")) {
      projects.set(root, projectFiles(root));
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
    assertEquals(emitted.size, 88);
    assertEquals(changed, []);
  });
});
