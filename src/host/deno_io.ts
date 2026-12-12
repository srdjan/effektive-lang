// @light-fp adapter
// The real ports: the Deno file system, `deno check` as a subprocess, and
// `Deno.watchFs`. In the CLI, only this file and the wiring at the end of
// `main.ts` call Deno APIs.

import { basename, dirname, join } from "@std/path";
import {
  caught,
  errorMessage,
  type ReadError,
  type Result,
} from "../core/mod.ts";
import type {
  DenoCheckRequest,
  DenoCheckRun,
  DenoRunRequest,
  DenoRunResult,
  DirectoryEntry,
  EntryKind,
  HostFs,
  HostIo,
} from "./io.ts";
import type { FileFailure } from "./ports.ts";
import { isWorkspaceInput } from "./workspace.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** Rejects invalid UTF-8 and keeps a leading BOM, as the text read did before. */
const strictDecoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});

/** The real file system. The language server uses the same object. */
export const denoFs: HostFs = {
  readText(path: string): Result<string, ReadError> {
    const read = caught(() => strictDecoder.decode(Deno.readFileSync(path)));
    if (read.ok) return read;
    return {
      ok: false,
      error: read.error instanceof Deno.errors.NotFound
        ? { tag: "not-found", path }
        : { tag: "unreadable", path, message: errorMessage(read.error) },
    };
  },
  writeText(path: string, text: string): Result<undefined, FileFailure> {
    const lstat = caught(() => Deno.lstatSync(path));
    let target = path;
    if (lstat.ok && lstat.value.isSymlink) {
      const resolved = caught(() => Deno.realPathSync(path));
      if (resolved.ok) target = resolved.value;
    }
    const dir = dirname(target);
    if (dir !== "" && dir !== ".") {
      const made = attempt(() => Deno.mkdirSync(dir, { recursive: true }));
      if (!made.ok) return made;
    }
    const tmp = join(dir, `.${basename(target)}.${crypto.randomUUID()}.tmp`);
    const written = attempt(() => {
      Deno.writeTextFileSync(tmp, text);
      Deno.renameSync(tmp, target);
      return undefined;
    });
    if (!written.ok) caught(() => Deno.removeSync(tmp));
    return written;
  },
  remove(path: string): Result<undefined, FileFailure> {
    const removed = caught(() => Deno.removeSync(path));
    if (removed.ok || removed.error instanceof Deno.errors.NotFound) {
      return { ok: true, value: undefined };
    }
    return { ok: false, error: { message: errorMessage(removed.error) } };
  },
  entryKind(path: string): Result<EntryKind, FileFailure> {
    const stat = caught(() => Deno.lstatSync(path));
    if (stat.ok) {
      return { ok: true, value: stat.value.isSymlink ? "symlink" : "other" };
    }
    if (stat.error instanceof Deno.errors.NotFound) {
      return { ok: true, value: "missing" };
    }
    return { ok: false, error: { message: errorMessage(stat.error) } };
  },
  kind(path: string): "file" | "directory" | "missing" {
    const stat = caught(() => Deno.statSync(path));
    if (!stat.ok) return "missing";
    return stat.value.isDirectory ? "directory" : "file";
  },
  list(path: string): Result<readonly DirectoryEntry[], FileFailure> {
    const listed = caught(() => [...Deno.readDirSync(path)]);
    if (!listed.ok) {
      return {
        ok: false,
        error: { message: `${path}: ${errorMessage(listed.error)}` },
      };
    }
    const entries: DirectoryEntry[] = [];
    for (const entry of listed.value) {
      // A link to a directory is a directory for the walk. A link whose
      // target is missing, loops, or denies OS stat access is not.
      let isDirectory = entry.isDirectory;
      if (entry.isSymlink) {
        const target = join(path, entry.name);
        const stat = caught(() => Deno.statSync(target));
        if (stat.ok) {
          isDirectory = stat.value.isDirectory;
        } else if (
          !(stat.error instanceof Deno.errors.NotFound) &&
          !(stat.error instanceof Deno.errors.FilesystemLoop) &&
          !(stat.error instanceof Deno.errors.PermissionDenied)
        ) {
          return {
            ok: false,
            error: { message: `${target}: ${errorMessage(stat.error)}` },
          };
        }
      }
      entries.push({ name: entry.name, isDirectory });
    }
    return { ok: true, value: entries };
  },
  absolute(path: string): string {
    return Deno.realPathSync(path);
  },
};

function attempt<T>(run: () => T): Result<T, FileFailure> {
  const done = caught(run);
  return done.ok
    ? done
    : { ok: false, error: { message: errorMessage(done.error) } };
}

/**
 * Runs `deno check` in the project directory. The generated configuration goes
 * to a temporary directory that the call removes, so the project directory
 * gets no new file. The seeded lockfile goes to the same directory, so
 * `deno check` writes any new lock entry there and not in the project.
 */
async function denoCheck(
  request: DenoCheckRequest,
): Promise<Result<DenoCheckRun, FileFailure>> {
  const made = attempt(() =>
    Deno.makeTempDirSync({ prefix: "effektive-tsc-" })
  );
  if (!made.ok) return made;
  const config = `${made.value}/deno.json`;
  const lock = `${made.value}/deno.lock`;
  // `Deno.Command` throws at once when it cannot start the process, and its
  // `output` promise rejects on a later failure.
  const started = attempt(() => {
    Deno.writeTextFileSync(config, request.config);
    Deno.writeTextFileSync(lock, request.lock);
    return new Deno.Command("deno", {
      // A file name that starts with a hyphen gets `./`, so `deno check` does
      // not read it as an option. A `--` separator would not work: after it,
      // `deno check` ignores the names and checks every file.
      args: [
        "check",
        `--lock=${lock}`,
        "--config",
        config,
        ...request.files.map((file) =>
          file.startsWith("-") ? `./${file}` : file
        ),
      ],
      cwd: request.cwd,
      env: { NO_COLOR: "1" },
      stdout: "piped",
      stderr: "piped",
    }).output();
  });
  const run = started.ok
    ? await started.value.then(
      (output): Result<DenoCheckRun, FileFailure> => ({
        ok: true,
        value: { code: output.code, stderr: decoder.decode(output.stderr) },
      }),
      (e: unknown): Result<DenoCheckRun, FileFailure> => ({
        ok: false,
        error: { message: errorMessage(e) },
      }),
    )
    : started;
  // When the removal fails, the system removes the temporary directory later.
  attempt(() => Deno.removeSync(made.value, { recursive: true }));
  return run;
}

/**
 * Runs a generated TypeScript entry file in an isolated temporary directory
 * with no OS permissions (`--no-prompt`) and a pinned offline lockfile.
 */
async function denoRun(
  request: DenoRunRequest,
): Promise<Result<DenoRunResult, FileFailure>> {
  const made = attempt(() =>
    Deno.makeTempDirSync({ prefix: "effektive-test-" })
  );
  if (!made.ok) return made;
  const dir = made.value;
  const config = join(dir, "deno.json");
  const lock = join(dir, "deno.lock");
  const entry = join(dir, request.entry);
  const started = attempt(() => {
    Deno.writeTextFileSync(config, request.config);
    Deno.writeTextFileSync(lock, request.lock);
    for (const [relPath, text] of Object.entries(request.files)) {
      const target = join(dir, relPath);
      const parent = dirname(target);
      if (parent !== dir) {
        Deno.mkdirSync(parent, { recursive: true });
      }
      Deno.writeTextFileSync(target, text);
    }
    return new Deno.Command("deno", {
      args: [
        "run",
        "--no-prompt",
        `--lock=${lock}`,
        "--config",
        config,
        entry,
      ],
      cwd: dir,
      env: { NO_COLOR: "1" },
      stdout: "piped",
      stderr: "piped",
    }).output();
  });
  const run = started.ok
    ? await started.value.then(
      (output): Result<DenoRunResult, FileFailure> => ({
        ok: true,
        value: {
          code: output.code,
          stdout: decoder.decode(output.stdout),
          stderr: decoder.decode(output.stderr),
        },
      }),
      (e: unknown): Result<DenoRunResult, FileFailure> => ({
        ok: false,
        error: { message: errorMessage(e) },
      }),
    )
    : started;
  attempt(() => Deno.removeSync(dir, { recursive: true }));
  return run;
}

/** The quiet time after the last file event before a rebuild starts. */
const WATCH_DEBOUNCE_MS = 100;
/** A fallback rescan when the platform does not deliver file system events. */
const WATCH_POLL_MS = 1_000;

/** Runs `callback` after `ms` milliseconds and returns a function that cancels it. */
export type Schedule = (callback: () => void, ms: number) => () => void;

/** The schedule of the real clock. */
const realSchedule: Schedule = (callback, ms) => {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
};

/** Waits for `pending`, or gives `timeout` after `ms` milliseconds. */
async function raceTimeout<T, Timeout extends string>(
  pending: Promise<T>,
  ms: number,
  timeout: Timeout,
  schedule: Schedule = realSchedule,
): Promise<T | Timeout> {
  const timer = Promise.withResolvers<Timeout>();
  const cancel = schedule(() => timer.resolve(timeout), ms);
  try {
    return await Promise.race([pending, timer.promise]);
  } finally {
    cancel();
  }
}

/**
 * Debouncing of file system events. An editor save often gives several events
 * in a row. This joins the events that arrive within `delayMs` of the previous
 * one into one batch of sorted, unique paths. `schedule` measures the quiet time.
 */
export async function* debounceBatches(
  source: AsyncIterable<readonly string[]>,
  delayMs: number,
  schedule: Schedule = realSchedule,
): AsyncGenerator<readonly string[]> {
  const iterator = source[Symbol.asyncIterator]();
  let pending: Promise<IteratorResult<readonly string[]>> | undefined;
  let finished = false;
  try {
    while (true) {
      pending ??= iterator.next();
      const first = await pending;
      pending = undefined;
      if (first.done) {
        finished = true;
        return;
      }
      const batch = new Set<string>(first.value);
      let ended = false;
      while (true) {
        pending = iterator.next();
        const raced = await raceTimeout(pending, delayMs, "quiet", schedule);
        if (raced === "quiet") break;
        pending = undefined;
        if (raced.done) {
          finished = true;
          ended = true;
          break;
        }
        for (const path of raced.value) batch.add(path);
      }
      yield [...batch].sort();
      if (ended) return;
    }
  } finally {
    pending?.catch(() => {});
    if (!finished) {
      await iterator.return?.();
    }
  }
}

/** Writes every byte. `writeSync` can return a short count on a pipe. */
export function writeAll(
  stream: { writeSync(bytes: Uint8Array): number },
  bytes: Uint8Array,
): void {
  let written = 0;
  while (written < bytes.length) {
    written += stream.writeSync(bytes.subarray(written));
  }
}

/** Root-relative watched input paths, normalized to `/` across platforms. */
export function relativeWatchPaths(
  absoluteRoot: string,
  paths: readonly string[],
): string[] {
  const normalized = absoluteRoot.replaceAll("\\", "/");
  const prefix = normalized.endsWith("/") ? normalized : `${normalized}/`;
  return paths
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length))
    .filter(isWorkspaceInput);
}

async function* sourceEvents(root: string): AsyncGenerator<readonly string[]> {
  const absolute = denoFs.absolute(root);
  const watcher = Deno.watchFs(absolute, { recursive: true });
  const iterator = watcher[Symbol.asyncIterator]();
  let pending: Promise<IteratorResult<Deno.FsEvent>> | undefined;
  try {
    pending = iterator.next();
    while (true) {
      const result = await raceTimeout(pending, WATCH_POLL_MS, "poll");
      if (result === "poll") {
        // The watch loop rescans, but an unchanged project prints nothing.
        yield [];
        continue;
      }
      pending = undefined;
      if (result.done) return;
      pending = iterator.next();
      const relative = relativeWatchPaths(absolute, result.value.paths);
      if (relative.length > 0) yield relative;
    }
  } finally {
    pending?.catch(() => {});
    caught(() => watcher.close());
  }
}

export function denoIo(): HostIo {
  return {
    stdout: (text) => {
      writeAll(Deno.stdout, encoder.encode(text));
    },
    stderr: (text) => {
      writeAll(Deno.stderr, encoder.encode(text));
    },
    fs: denoFs,
    denoCheck,
    denoRun,
    watch: (root) => debounceBatches(sourceEvents(root), WATCH_DEBOUNCE_MS),
  };
}
