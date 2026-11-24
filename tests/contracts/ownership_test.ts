// @light-fp adapter
// The single-owner manifest: every source file under src/ belongs to exactly
// one unit. The wave-0 split is recorded here as the one place that names the
// owner of each file. The rules are ordered — the first match wins — so a file
// that could match several rules still lands in one unit.

import { assertEquals } from "@std/assert";

const units = [
  "foundation",
  "checker",
  "emission",
  "validator",
  "editor",
  "program",
  "host",
  "cli",
  "lsp",
] as const;

type Unit = typeof units[number];

/** Ordered rules: specific first, catch-all last. A trailing `/` or `_` is a prefix. */
const rules: [string, Unit][] = [
  ["src/core/ir.ts", "foundation"],
  ["src/core/runtime.ts", "foundation"],
  ["src/core/source.ts", "foundation"],
  ["src/core/diagnostics.ts", "foundation"],
  ["src/core/ids.ts", "foundation"],
  ["src/core/util.ts", "foundation"],
  ["src/core/sha256.ts", "foundation"],
  ["src/core/predicates.ts", "foundation"],
  ["src/core/emit/", "emission"],
  ["src/core/typescript.ts", "emission"],
  ["src/core/validate/", "validator"],
  ["src/core/validate_project.ts", "validator"],
  ["src/core/editor.ts", "editor"],
  ["src/core/editor_actions.ts", "editor"],
  ["src/core/editor_completion.ts", "editor"],
  ["src/core/editor_hints.ts", "editor"],
  ["src/core/editor_index.ts", "editor"],
  ["src/core/editor_rename.ts", "editor"],
  ["src/core/editor_signature.ts", "editor"],
  ["src/core/editor_tokens.ts", "editor"],
  ["src/core/diagnostic_delta.ts", "editor"],
  ["src/core/db.ts", "program"],
  ["src/core/frontend.ts", "program"],
  ["src/core/mod.ts", "program"],
  ["src/core/", "checker"],
  ["src/host/", "host"],
  ["src/cli/", "cli"],
  ["src/lsp/", "lsp"],
];

function ownerOf(path: string): Unit {
  const rule = rules.find(([pattern]) =>
    pattern.endsWith("/") || pattern.endsWith("_")
      ? path.startsWith(pattern)
      : path === pattern
  );
  if (!rule) throw new Error(`no owner for ${path}`);
  return rule[1];
}

async function sourceFiles(): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    for await (const entry of Deno.readDir(dir)) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory) await walk(path);
      else if (entry.name.endsWith(".ts")) out.push(path);
    }
  }
  await walk("src");
  return out;
}

Deno.test("every source file has exactly one owner", async () => {
  const files = await sourceFiles();
  assertEquals(files.length, 154, "unexpected source file count");

  const owners = new Map<string, Unit>();
  for (const file of files) {
    const owner = ownerOf(file);
    // A file that is already owned would mean two rules claimed it.
    if (owners.has(file)) {
      throw new Error(
        `${file} is owned twice (${owners.get(file)} and ${owner})`,
      );
    }
    owners.set(file, owner);
  }
  assertEquals(owners.size, files.length, "every file must have one owner");
});

Deno.test("the unit sizes match the recorded partition", async () => {
  const files = await sourceFiles();
  const counts = new Map<Unit, number>();
  for (const file of files) {
    const owner = ownerOf(file);
    counts.set(owner, (counts.get(owner) ?? 0) + 1);
  }
  assertEquals(counts.get("foundation"), 8);
  assertEquals(counts.get("checker"), 53);
  assertEquals(counts.get("emission"), 26);
  assertEquals(counts.get("validator"), 27);
  assertEquals(counts.get("editor"), 9);
  assertEquals(counts.get("program"), 3);
  assertEquals(counts.get("host"), 12);
  assertEquals(counts.get("cli"), 6);
  assertEquals(counts.get("lsp"), 10);
});
