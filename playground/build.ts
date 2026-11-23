// @light-fp adapter
// The build of the playground. `build(outDir)` bundles the
// page script with `deno bundle`, copies the static files, and writes
// `examples.json`. Expected failures come back as `BuildError` values.
//
// Run `deno task playground:build [outDir]`. The default output directory is
// `playground/dist` in the repository root.

import {
  basename,
  dirname,
  fromFileUrl,
  isAbsolute,
  join,
  relative,
  resolve,
  SEPARATOR,
} from "@std/path";
import type { Result } from "../src/core/frontend.ts";

/** The repository root, found from this file and not from the process cwd. */
export const REPOSITORY_ROOT: string = resolve(
  dirname(fromFileUrl(import.meta.url)),
  "..",
);

/** The files of `fixtures/examples` that the page edits. */
export const EXAMPLE_FILES: readonly string[] = [
  "effektive.json",
  "collections.eff",
  "log.eff",
  "main.eff",
  "pay.eff",
  "users-service.eff",
  "users.eff",
  "host/providers.effi",
];

export interface BuildReport {
  /** Every file that the build wrote, as an absolute path. */
  readonly written: readonly string[];
  /** The size of `app.js` in bytes. */
  readonly appBytes: number;
  /** The size of `app.js` after gzip, in bytes. */
  readonly appGzipBytes: number;
}

export type BuildError =
  | { readonly tag: "unsafe-out-dir"; readonly outDir: string }
  | {
    readonly tag: "bundle-failed";
    readonly code: number;
    readonly stderr: string;
  }
  | { readonly tag: "io"; readonly message: string };

/** The size of `bytes` after gzip, from `CompressionStream`. */
async function gzipSize(bytes: Uint8Array<ArrayBuffer>): Promise<number> {
  const stream = new Blob([bytes]).stream().pipeThrough(
    new CompressionStream("gzip"),
  );
  return (await new Response(stream).arrayBuffer()).byteLength;
}

function copyDirectory(from: string, to: string): string[] {
  Deno.mkdirSync(to, { recursive: true });
  const written: string[] = [];
  for (const entry of Deno.readDirSync(from)) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory) written.push(...copyDirectory(source, target));
    else {
      Deno.copyFileSync(source, target);
      written.push(target);
    }
  }
  return written;
}

interface PathOps {
  readonly relative: (from: string, to: string) => string;
  readonly isAbsolute: (path: string) => boolean;
  readonly join: (...paths: string[]) => string;
  readonly separator: string;
}

const DEFAULT_PATH_OPS: PathOps = {
  relative,
  isAbsolute,
  join,
  separator: SEPARATOR,
};

/**
 * True when removing `outDir` can delete repository files: the root, one of its
 * parents, or a directory inside the repository other than `playground/dist`.
 */
export function unsafeLocation(
  outDir: string,
  root: string,
  ops: PathOps = DEFAULT_PATH_OPS,
): boolean {
  const fromOutDir = ops.relative(outDir, root);
  if (
    fromOutDir !== ".." && !fromOutDir.startsWith(".." + ops.separator) &&
    !ops.isAbsolute(fromOutDir)
  ) return true;
  const fromRoot = ops.relative(root, outDir);
  if (
    fromRoot === ".." || fromRoot.startsWith(".." + ops.separator) ||
    ops.isAbsolute(fromRoot)
  ) return false;
  const dist = ops.join("playground", "dist");
  return fromRoot !== dist && !fromRoot.startsWith(dist + ops.separator);
}

/** Resolves existing parents without treating a dangling link as a missing directory. */
function physicalPath(path: string): Result<string, BuildError> {
  const suffix: string[] = [];
  let current = path;
  const failure = (error: unknown): Result<string, BuildError> => ({
    ok: false,
    error: { tag: "io", message: String(error) },
  });
  for (;;) {
    try {
      Deno.lstatSync(current);
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) return failure(error);
      const parent = dirname(current);
      if (parent === current) return failure(error);
      suffix.unshift(basename(current));
      current = parent;
      continue;
    }
    try {
      return { ok: true, value: join(Deno.realPathSync(current), ...suffix) };
    } catch (error) {
      return failure(error);
    }
  }
}

/** Refuses protected lexical paths, resolved paths, and paths that cannot be resolved. */
export function isUnsafe(outDir: string): boolean {
  const out = resolve(outDir);
  if (unsafeLocation(out, REPOSITORY_ROOT)) return true;
  const root = physicalPath(REPOSITORY_ROOT);
  const target = physicalPath(out);
  return !root.ok || !target.ok || unsafeLocation(target.value, root.value);
}

/**
 * Builds the playground into `outDir`. The directory is removed first. A
 * relative `outDir` is resolved against the process cwd.
 */
export async function build(
  outDir: string,
): Promise<Result<BuildReport, BuildError>> {
  const out = resolve(outDir);
  if (isUnsafe(out)) {
    return { ok: false, error: { tag: "unsafe-out-dir", outDir: out } };
  }
  try {
    Deno.removeSync(out, { recursive: true });
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) {
      return { ok: false, error: { tag: "io", message: String(error) } };
    }
  }
  try {
    Deno.mkdirSync(out, { recursive: true });
    const appPath = join(out, "app.js");
    const bundle = await new Deno.Command("deno", {
      args: [
        "bundle",
        "--platform",
        "browser",
        "--format",
        "esm",
        "--minify",
        "-o",
        appPath,
        "playground/src/app.ts",
      ],
      cwd: REPOSITORY_ROOT,
      env: { NO_COLOR: "1" },
      stdout: "piped",
      stderr: "piped",
    }).output();
    if (bundle.code !== 0) {
      return {
        ok: false,
        error: {
          tag: "bundle-failed",
          code: bundle.code,
          stderr: new TextDecoder().decode(bundle.stderr),
        },
      };
    }
    const written: string[] = [appPath];
    const source = join(REPOSITORY_ROOT, "playground");
    for (const name of ["index.html", "app.css"]) {
      const target = join(out, name);
      Deno.copyFileSync(join(source, name), target);
      written.push(target);
    }
    written.push(...copyDirectory(join(source, "fonts"), join(out, "fonts")));
    const examples: Record<string, string> = {};
    for (const path of EXAMPLE_FILES) {
      examples[path] = Deno.readTextFileSync(
        join(REPOSITORY_ROOT, "fixtures", "examples", path),
      );
    }
    const examplesPath = join(out, "examples.json");
    Deno.writeTextFileSync(examplesPath, JSON.stringify(examples));
    written.push(examplesPath);
    const app = Deno.readFileSync(appPath);
    return {
      ok: true,
      value: {
        written,
        appBytes: app.byteLength,
        appGzipBytes: await gzipSize(app),
      },
    };
  } catch (error) {
    return { ok: false, error: { tag: "io", message: String(error) } };
  }
}

export function describeBuildError(error: BuildError): string {
  switch (error.tag) {
    case "unsafe-out-dir":
      return `refusing to remove ${error.outDir}: it holds repository files`;
    case "bundle-failed":
      return `deno bundle failed with exit code ${error.code}:\n${error.stderr}`;
    case "io":
      return `build failed: ${error.message}`;
  }
}

if (import.meta.main) {
  const outDir = Deno.args[0] ?? join(REPOSITORY_ROOT, "playground", "dist");
  const result = await build(outDir);
  if (!result.ok) {
    console.error(describeBuildError(result.error));
    Deno.exit(1);
  }
  const { appBytes, appGzipBytes, written } = result.value;
  console.log(`wrote ${written.length} files to ${resolve(outDir)}`);
  console.log(`app.js: ${appBytes} bytes, ${appGzipBytes} bytes after gzip`);
}
