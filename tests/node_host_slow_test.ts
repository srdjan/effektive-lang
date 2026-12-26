// Compiles the tutorial project for Node.js with the pinned TypeScript and the
// `tsconfig.json` that `docs/installation.md` shows, and runs the result. It
// uses `node` from `PATH`, as packaging does through `npm`.

import { assertEquals, assertNotEquals } from "@std/assert";
import ts from "typescript";
import { TARGET_IMPORTS, tscLock } from "../src/cli/tsc.ts";
import { copyDirectory, FIXTURES } from "./helpers.ts";
import { withTempDir } from "../scripts/lib.ts";

const ROOT = new URL("../", import.meta.url);

function repositoryText(path: string): string {
  return Deno.readTextFileSync(new URL(path, ROOT));
}

function documentedTsconfig(): string {
  const [, section = ""] = repositoryText("docs/installation.md").split(
    "## Use the generated files on Node.js",
  );
  const [, block = ""] = section.split("```json\n");
  return block.split("```")[0] ?? "";
}

async function run(command: string, args: string[], cwd: string | URL) {
  const result = await new Deno.Command(command, {
    args,
    cwd,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  return {
    code: result.code,
    stdout: decoder.decode(result.stdout),
    stderr: decoder.decode(result.stderr),
  };
}

async function succeed(command: string, args: string[], cwd: string | URL) {
  const result = await run(command, args, cwd);
  assertEquals(result.code, 0, result.stderr + result.stdout);
  return result.stdout;
}

Deno.test("the tutorial project compiles under NodeNext and runs on Node.js with the documented tsconfig.json", async () => {
  await withTempDir("effektive-node-host-", async (dir) => {
    copyDirectory(new URL("tutorial/", FIXTURES), dir);
    await succeed(Deno.execPath(), ["task", "effektive", "build", dir], ROOT);
    // `deno install` makes `node_modules` from the Deno cache.
    Deno.writeTextFileSync(
      `${dir}/deno.json`,
      JSON.stringify({
        nodeModulesDir: "auto",
        imports: {
          effect: TARGET_IMPORTS.effect,
          // The version that the repository pins.
          typescript: `npm:typescript@${ts.version}`,
        },
      }),
    );
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    Deno.writeTextFileSync(`${dir}/package.json`, '{ "type": "module" }\n');
    await succeed(Deno.execPath(), ["install"], dir);

    const tsc = ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"];
    const documented = documentedTsconfig();
    const withoutRewrite = documented.replace(
      /\n *"rewriteRelativeImportExtensions": true,/,
      "",
    );
    assertNotEquals(withoutRewrite, documented);
    Deno.writeTextFileSync(`${dir}/tsconfig.json`, withoutRewrite);
    const rejected = await run("node", tsc, dir);
    assertEquals(rejected.code, 2, rejected.stderr + rejected.stdout);
    assertEquals(
      [...new Set(rejected.stdout.match(/TS\d+/g))],
      ["TS5097"],
      rejected.stdout,
    );

    Deno.writeTextFileSync(`${dir}/tsconfig.json`, documented);
    await succeed("node", tsc, dir);
    const output = await succeed("node", ["out/main.js"], dir);
    assertEquals(
      output,
      '{"dune":1,"emma":"no copies of b2","lines":["lent Dune","closed"]}\n',
    );
    assertEquals(
      repositoryText("docs/tutorial.md").includes(
        `\`\`\`text\n${output}\`\`\``,
      ),
      true,
    );
  });
});
