// @light-fp adapter
// A long-lived `effektive watch` process for the end-to-end scenarios. The
// harness `project.cli` runs a command until it exits, and `watch` does not
// exit. This module starts the process with the same command form and
// environment as `runCli`, reads its output line by line, and stops it with a
// signal. Each wait has a deadline. On a deadline or an error the process is
// stopped and reaped, so that no process outlives a test.

import { fromFileUrl } from "@std/path";
import { type FileHashes, type Project, startProcess } from "./e2e.ts";

const REPOSITORY = fromFileUrl(new URL("../../", import.meta.url));
// A hang guard, not a performance claim.
const DEFAULT_DEADLINE_MS = 60_000;
const POLL_MS = 10;

/** A summary line of a watch build and the files that the build wrote. */
export interface WatchBuild {
  readonly line: string;
  readonly files: FileHashes;
  /** The names in `files`, in sorted order. */
  readonly written: readonly string[];
}

/** How a watch process ended after the stop signal. */
export interface WatchExit {
  readonly code: number;
  readonly signal: string | null;
}

/** One `effektive watch` process that a scenario reads and then stops. */
export interface Watch {
  /**
   * Waits for the first line after the last matched line that matches
   * `pattern`. Returns the scrubbed line, and fails when the deadline passes.
   */
  waitFor(pattern: RegExp): Promise<string>;
  /**
   * Waits like `waitFor`, then takes the files that the process wrote since
   * the previous step, and records both as a step of their own.
   */
  build(pattern: RegExp): Promise<WatchBuild>;
  /**
   * Stops the process with SIGTERM, reaps it, records the observed step, and
   * returns how the process ended.
   */
  finish(): Promise<WatchExit>;
  /** Stops the process without recording a step. */
  abort(): Promise<void>;
}

/**
 * Starts `effektive <argv>` in the project. The recorded step holds only the
 * lines up to the last matched line, because later lines depend on timing.
 */
export function startWatch(
  project: Project,
  argv: readonly string[],
  deadlineMs: number = DEFAULT_DEADLINE_MS,
): Watch {
  let errText = "";
  let outText = "";
  const running = startProcess({
    args: [
      "run",
      "--quiet",
      "--config",
      `${REPOSITORY}deno.json`,
      "--allow-read",
      "--allow-write",
      "--allow-run=deno",
      `${REPOSITORY}src/cli/main.ts`,
      ...argv,
    ],
    cwd: project.root,
  }, (text) => {
    outText += text;
  }, (text) => {
    errText += text;
  });
  // The complete lines read so far, and how many the scenario consumed.
  const completeLines = (): string[] => errText.split("\n").slice(0, -1);
  let consumed = 0;

  const stop = running.stop;
  return {
    async waitFor(pattern) {
      const limit = Date.now() + deadlineMs;
      while (true) {
        const lines = completeLines();
        const at = lines.findIndex((line, index) =>
          index >= consumed && pattern.test(project.scrub(line))
        );
        if (at >= 0) {
          consumed = at + 1;
          return project.scrub(lines[at]!);
        }
        if (Date.now() > limit) {
          await stop();
          throw new Error(
            `no line matching ${pattern} within ${deadlineMs} ms in:\n${errText}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    },
    async build(pattern) {
      const line = await this.waitFor(pattern);
      const files = await project.changes();
      project.record({ kind: "watch-build", line, files });
      return { line, files, written: Object.keys(files).sort() };
    },
    async finish() {
      await stop();
      const status = await running.child.status;
      const exit: WatchExit = { code: status.code, signal: status.signal };
      project.record({
        kind: "watch",
        argv,
        events: completeLines().slice(0, consumed).map(project.scrub),
        stdout: project.scrub(outText),
        exit,
      });
      return exit;
    },
    abort: stop,
  };
}

/**
 * Runs `body` against a watch process, stops the process with SIGTERM when
 * `body` returns, and returns how the process ended. The process is stopped
 * and reaped when `body` throws too.
 */
export async function withWatch(
  project: Project,
  argv: readonly string[],
  body: (watch: Watch) => Promise<void>,
): Promise<WatchExit> {
  const watch = startWatch(project, argv);
  try {
    await body(watch);
    return await watch.finish();
  } finally {
    await watch.abort();
  }
}
