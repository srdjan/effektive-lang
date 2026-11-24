// @light-fp adapter
// Runs emitted TypeScript against the strict target configuration.

import { assert, assertEquals } from "@std/assert";
import {
  TARGET_COMPILER_OPTIONS,
  TARGET_IMPORTS,
  tscLock,
} from "../src/cli/tsc.ts";
import {
  checkProject,
  emitProject,
  type EmitProjectError,
  type EmittedModule,
  memoryHost,
  type Result,
} from "../src/core/mod.ts";
import { assertValidProject } from "./helpers.ts";
import { withTempDir } from "../scripts/lib.ts";

/**
 * Checks the source project `files` with the entries `entries`, lowers it,
 * and validates it, then runs `runStrictTarget` on the result. The project must
 * have no diagnostic. Returns the standard output of the run.
 */
export function compileStrictTarget(
  files: Readonly<Record<string, string>>,
  entries: readonly string[],
  run: string,
  prefix: string,
  extraFiles: Readonly<Record<string, string>> = {},
): Promise<string> {
  const project = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    entries,
  );
  assert(project.ok, JSON.stringify(project));
  const lowered = assertValidProject(project.value);
  return runStrictTarget(
    emitProject(lowered, { config: project.value.analysis.project.config }),
    run,
    prefix,
    extraFiles,
  );
}

/**
 * Compiles `source` as the one entry `main.eff`, runs `run` against the emitted
 * project with `compileStrictTarget`, and returns the parsed JSON output.
 */
export async function compileAndRun(
  source: string,
  run: string,
): Promise<unknown> {
  return JSON.parse(
    await compileStrictTarget(
      { "main.eff": source },
      ["main.eff"],
      run,
      "effektive-target-",
    ),
  );
}

/**
 * Writes the emitted modules and `run` as `run.ts` into a temporary directory
 * with the strict target configuration, then runs `deno run --check` on
 * `run.ts`. `extraFiles` are written beside them, such as a host module.
 * The command must exit with code 0. Returns its standard output. Callers parse
 * it. The directory is removed on return and on failure.
 */
export async function runStrictTarget(
  emitted: ReadonlyMap<string, Result<EmittedModule, EmitProjectError>>,
  run: string,
  prefix: string,
  extraFiles: Readonly<Record<string, string>> = {},
): Promise<string> {
  return await withTempDir(prefix, async (dir) => {
    Deno.writeTextFileSync(
      `${dir}/deno.json`,
      JSON.stringify({
        imports: TARGET_IMPORTS,
        compilerOptions: TARGET_COMPILER_OPTIONS,
      }),
    );
    for (const result of emitted.values()) {
      assert(result.ok, JSON.stringify(result));
      Deno.writeTextFileSync(`${dir}/${result.value.path}`, result.value.text);
    }
    for (const [path, text] of Object.entries(extraFiles)) {
      Deno.writeTextFileSync(`${dir}/${path}`, text);
    }
    Deno.writeTextFileSync(`${dir}/run.ts`, run);
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    const decoder = new TextDecoder();
    const result = await new Deno.Command(Deno.execPath(), {
      args: ["run", "--check", "--lock=deno.lock", "run.ts"],
      cwd: dir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      result.code,
      0,
      decoder.decode(result.stderr) + decoder.decode(result.stdout),
    );
    return decoder.decode(result.stdout);
  });
}
