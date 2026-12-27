import { assert } from "@std/assert";
import { rises } from "../scripts/release.ts";

const ROOT = new URL("../", import.meta.url);
// Ignored at any depth (`.git`, `node_modules` including
// `editors/vscode/node_modules`, build output, and local agent/browser folders).
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".claude",
  ".playwright-mcp",
]);
// Root-only local harness directories anchored in `.gitignore`.
const SKIP_ROOT_DIRS = new Set([
  "demos",
  "hubs",
  "run",
  "sessions",
  "worktrees",
  "logs",
  "cache",
  "drafts",
  "library",
]);

/** Repository-relative Markdown paths under `dir`. */
async function markdownFiles(
  dir: string,
): Promise<string[]> {
  const found: string[] = [];
  const base = new URL(dir === "" ? "./" : `${dir}/`, ROOT);
  for await (const entry of Deno.readDir(base)) {
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory) {
      if (SKIP_DIRS.has(entry.name) || SKIP_ROOT_DIRS.has(path)) {
        continue;
      }
      found.push(...await markdownFiles(path));
    } else if (entry.isFile && path.endsWith(".md")) {
      found.push(path);
    }
  }
  return found;
}

Deno.test("every relative link in a live Markdown file resolves", async () => {
  const files = await markdownFiles("");
  assert(files.length > 0);
  const link = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const root = new URL("./", ROOT).pathname;
  const broken: string[] = [];
  for (const file of files) {
    const text = await Deno.readTextFile(new URL(file, ROOT));
    for (const match of text.matchAll(link)) {
      const target = match[1]!.split("#")[0]!;
      if (target === "" || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const resolved = new URL(decodeURI(target), new URL(file, ROOT));
      if (!resolved.pathname.startsWith(root)) continue;
      try {
        await Deno.stat(resolved);
      } catch {
        broken.push(`${file} -> ${target}`);
      }
    }
  }
  assert(broken.length === 0, `Broken links:\n${broken.join("\n")}`);
});

Deno.test("CHANGELOG.md covers the version in deno.json", async () => {
  const changelog = await Deno.readTextFile(new URL("CHANGELOG.md", ROOT));
  const config: unknown = JSON.parse(
    await Deno.readTextFile(new URL("deno.json", ROOT)),
  );
  const version = typeof config === "object" && config !== null &&
      "version" in config && typeof config.version === "string"
    ? config.version
    : undefined;
  assert(version !== undefined, "deno.json has no string version");
  const [, first, second] = changelog.split(/^## /m);
  const entries = /^Unreleased\n([^]*)$/.exec(first ?? "")?.[1]?.trim();
  assert(entries !== undefined, "CHANGELOG.md does not start with Unreleased");
  const newest = /^(\d+\.\d+\.\d+) - /.exec(second ?? "")?.[1];
  assert(newest !== undefined, "CHANGELOG.md has no versioned heading");
  // A version commit made by hand can leave its entries under "Unreleased".
  assert(
    version === newest || (rises(version, newest) && entries !== ""),
    `deno.json has ${version}, but CHANGELOG.md has ${newest} and ${
      entries === "" ? "no" : "some"
    } entries under Unreleased`,
  );
});
