// The ports of the host: the command-line tool and the language server share
// them. The core never touches the file system. Both reach the file system,
// the subprocess runner, and the file watcher only through `HostIo`, so that
// tests run them with in-memory doubles.

import type { ReadError, Result } from "../core/mod.ts";
import type { FileFailure } from "./ports.ts";

export type DirectoryEntry = {
  readonly name: string;
  readonly isDirectory: boolean;
};

export type EntryKind = "symlink" | "other" | "missing";

export interface HostFs {
  readText(path: string): Result<string, ReadError>;
  /** Writes the file and creates its directories. */
  writeText(path: string, text: string): Result<undefined, FileFailure>;
  /** Removes a file. A file that is already missing counts as removed. */
  remove(path: string): Result<undefined, FileFailure>;
  /** Inspects one directory entry without following a symbolic link. */
  entryKind(path: string): Result<EntryKind, FileFailure>;
  kind(path: string): "file" | "directory" | "missing";
  list(path: string): Result<readonly DirectoryEntry[], FileFailure>;
  /** The absolute form of an existing path, with links resolved, as `deno check` prints it. */
  absolute(path: string): string;
}

/** One run of `deno check`. */
export type DenoCheckRequest = {
  /** The absolute project directory. The command runs there. */
  readonly cwd: string;
  /** The text of the configuration file. The runner writes it where it likes and removes it. */
  readonly config: string;
  /** The text of the lockfile that seeds the check. */
  readonly lock: string;
  /** Root-relative paths of the files to check. */
  readonly files: readonly string[];
};

export type DenoCheckRun = {
  readonly code: number;
  /** What `deno check` printed on stderr, without color codes. */
  readonly stderr: string;
};

/** One isolated run of a generated TypeScript harness via `deno run`. */
export type DenoRunRequest = {
  /** Root-relative files to write inside an isolated temporary directory. */
  readonly files: Readonly<Record<string, string>>;
  /** Entry point file (relative to the temporary directory) to execute. */
  readonly entry: string;
  /** The text of the configuration file (`deno.json`). */
  readonly config: string;
  /** The text of the lockfile that pins offline dependencies (`deno.lock`). */
  readonly lock: string;
};

export type DenoRunResult = {
  readonly code: number;
  /** Standard output without color codes. */
  readonly stdout: string;
  /** Standard error without color codes. */
  readonly stderr: string;
};

export type HostIo = {
  /** Writes text as given. The caller adds the line ends. */
  stdout(text: string): undefined;
  stderr(text: string): undefined;
  readonly fs: HostFs;
  denoCheck(
    request: DenoCheckRequest,
  ): Promise<Result<DenoCheckRun, FileFailure>>;
  denoRun?(
    request: DenoRunRequest,
  ): Promise<Result<DenoRunResult, FileFailure>>;
  /**
   * Batches of root-relative paths that changed, already debounced. The
   * sequence ends when the watcher stops.
   */
  watch(root: string): AsyncIterable<readonly string[]>;
};
