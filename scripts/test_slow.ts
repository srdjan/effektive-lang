// Runs the slow tests with a fresh DENO_DIR, and removes that DENO_DIR after.
// The slow tests run `deno` in random temporary directories. Deno keeps one
// cache entry for each such path, so a shared DENO_DIR grows on each run.
// Run it with `deno task test:slow`. Extra arguments go to `deno test`.
//
// A warm package cache cuts the suite from 49.6 s to 34.6 s (measured on
// 2026-11-29). So the run moves the package directories of the last run from a
// store beside the fresh DENO_DIR into it, and moves them back after. The
// per-path entries never persist. A store of another user is not used.
//
// Several slow tests run `deno bundle`. When two of them start at the same
// time on the empty DENO_DIR, they race to install esbuild, and one fails with
// "failed to copy esbuild binary". So one bundle of a stub installs esbuild
// first. A failed warm-up prints its error, and the tests then run as before.

import { dirname } from "@std/path";
import { runProcess, withTempDir } from "./lib.ts";

if (Deno.args.includes("--update")) {
  console.error("receipts update only through deno task e2e:update");
  Deno.exit(2);
}

const PACKAGE_DIRS = ["npm", "remote", "dl", "gen/https"];

/** A directory that is missing or does not move is skipped: the cache is optional. */
async function movePackages(from: string, to: string): Promise<void> {
  await Deno.mkdir(`${to}/gen`, { recursive: true });
  await Promise.all(
    PACKAGE_DIRS.map((dir) =>
      Deno.rename(`${from}/${dir}`, `${to}/${dir}`).catch(() => undefined)
    ),
  );
}

const code = await withTempDir("effektive-slow-deno-dir-", async (denoDir) => {
  const store = `${dirname(denoDir)}/effektive-slow-deno-packages`;
  const owner = (await Deno.lstat(denoDir)).uid;
  const found = await Deno.lstat(store).catch(() => undefined);
  if (found?.isDirectory === true && found.uid === owner) {
    await movePackages(store, denoDir);
  }
  const stub = `${denoDir}/warm-up.ts`;
  Deno.writeTextFileSync(stub, "export {};\n");
  const warmUp = await runProcess(
    Deno.execPath(),
    ["bundle", "--no-config", "--quiet", "-o", `${denoDir}/warm-up.js`, stub],
    { env: { DENO_DIR: denoDir }, stdout: "null" },
  );
  if (!warmUp.success) {
    console.error(`warm-up deno bundle failed:\n${warmUp.stderr}`);
  }
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "test",
      "--allow-all",
      "--permit-no-files",
      "--parallel",
      "tests/**/*_slow_test.ts",
      ...Deno.args,
    ],
    // The gate compares receipts: a stray update variable cannot rewrite one.
    env: { DENO_DIR: denoDir, EFFEKTIVE_E2E_UPDATE: "" },
  }).spawn();
  const status = await child.status;
  await Deno.remove(store, { recursive: true }).catch(() => undefined);
  const made = await Deno.mkdir(store, { mode: 0o700 }).then(
    () => true,
    () => false,
  );
  if (made) {
    await movePackages(denoDir, store);
  }
  return status.code;
});
Deno.exit(code);
