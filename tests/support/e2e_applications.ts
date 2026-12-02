// @light-fp adapter
// Support for the application scenarios. A scenario builds a fixture
// application with the real command-line tool, then runs the entry module of
// the application as a separate `deno` process and records what the process
// prints. The entry module owns the digital twins: it prints one JSON line for
// each result and for each twin event log.

import {
  type FileHashes,
  type ObservedStep,
  type Project,
  subprocessEnvironment,
} from "./e2e.ts";
import { terminateProcess } from "./lsp_client.ts";

/** The observed step of one application run. */
export interface AppStep extends ObservedStep {
  readonly kind: "app";
  readonly argv: readonly string[];
  readonly exit: number;
  readonly stdout: string;
  readonly files: FileHashes;
}

/** An application run: the recorded step, the parsed output lines, and stderr. */
export interface AppRun {
  readonly step: AppStep;
  readonly lines: readonly Readonly<Record<string, unknown>>[];
  /** The last output line: the final result of the application. */
  readonly result: Readonly<Record<string, unknown>> | undefined;
  /** The event log of each twin, from the output lines `{"twin": name, "events": [...]}`. */
  readonly twins: Readonly<Record<string, readonly unknown[]>>;
  readonly stderr: string;
}

// A hang guard, not a performance claim: no healthy application run takes this long.
const DEFAULT_DEADLINE_MS = 120_000;

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  return await new Response(stream).text();
}

/**
 * Runs `entry` of the built application in the project with the `deno.json` of
 * the application. The process reads and writes only the project directory and
 * has no network. A deadline stops and reaps the process. The recorded
 * `argv` holds the entry name and its arguments, never an absolute path.
 */
export async function runApplication(
  project: Project,
  entry: string,
  args: readonly string[] = [],
  deadlineMs: number = DEFAULT_DEADLINE_MS,
): Promise<AppRun> {
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--quiet",
      "--no-lock",
      "--no-prompt",
      "--config",
      "deno.json",
      "--allow-read=.",
      "--allow-write=.",
      entry,
      ...args,
    ],
    cwd: project.root,
    env: subprocessEnvironment(),
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const stdout = drain(child.stdout);
  const stderr = drain(child.stderr);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), deadlineMs);
  });
  try {
    const outcome = await Promise.race([child.status, limit]);
    if (outcome === "deadline") {
      await terminateProcess(child);
      await Promise.allSettled([stdout, stderr]);
      throw new Error(
        `application ${entry} passed its deadline of ${deadlineMs} ms`,
      );
    }
    const [out, err] = await Promise.all([stdout, stderr]);
    const text = project.scrub(out);
    const step: AppStep = {
      kind: "app",
      argv: [entry, ...args],
      exit: outcome.code,
      stdout: text,
      files: await project.changes(),
    };
    project.record(step);
    const lines = text.split("\n").filter((line) => line !== "").map((line) =>
      JSON.parse(line) as Record<string, unknown>
    );
    return {
      step,
      lines,
      result: lines.at(-1),
      twins: Object.fromEntries(
        lines.flatMap((line) =>
          typeof line.twin === "string" && Array.isArray(line.events)
            ? [[line.twin, line.events as unknown[]] as const]
            : []
        ),
      ),
      stderr: project.scrub(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
