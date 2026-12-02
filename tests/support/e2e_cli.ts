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

/** One `effektive watch` process that a scenario reads and then stops. */
export interface Watch {
  /**
   * Waits for the first line after the last matched line that matches
   * `pattern`. Returns the scrubbed line, and fails when the deadline passes.
   */
  waitFor(pattern: RegExp): Promise<string>;
  /** Stops the process, reaps it, and records the observed step. */
  finish(): Promise<void>;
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
    async finish() {
      await stop();
      const files: FileHashes = await project.changes();
      project.record({
        kind: "watch",
        argv,
        events: completeLines().slice(0, consumed).map(project.scrub),
        stdout: project.scrub(outText),
        files,
      });
    },
    abort: stop,
  };
}
