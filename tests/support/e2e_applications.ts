// @light-fp adapter
// Support for the application scenarios. A scenario builds a fixture
// application with the real command-line tool, then runs the entry module of
// the application as a separate `deno` process and records what the process
// prints. The entry module owns the digital twins: it prints one JSON line for
// each result and for each twin event log.

import { assertEquals } from "@std/assert";
import {
  type CliStep,
  type FileHashes,
  type ObservedStep,
  type Project,
  runProcess,
} from "./e2e.ts";

/** The observed step of one application run. */
export interface AppStep extends ObservedStep {
  readonly kind: "app";
  readonly argv: readonly string[];
  readonly exit: number;
  readonly stdout: string;
  readonly files: FileHashes;
}

/** An application run: the recorded step and what the process printed. */
export interface AppRun {
  readonly step: AppStep;
  readonly exit: number;
  readonly stdout: string;
  /** The scrubbed standard error, for a failure message. */
  readonly stderr: string;
  /** The output lines, parsed. */
  readonly lines: readonly Readonly<Record<string, unknown>>[];
  /** The last output line: the final result of the application. */
  readonly result: Readonly<Record<string, unknown>> | undefined;
  /** The last output line that has a `result` key, as text, exactly as printed. */
  readonly resultLine: string;
  /** The event log of each twin, by twin name without the prefix. */
  readonly twins: Readonly<Record<string, readonly unknown[]>>;
}

export interface AppOptions {
  /** Names the twins of this run, so that one scenario can run an entry twice. */
  readonly twinPrefix?: string;
  readonly deadlineMs?: number;
  /** Adds `--allow-net=127.0.0.1`, for an application that serves or calls loopback. */
  readonly net?: boolean;
}

// A hang guard, not a performance claim: no healthy application run takes this long.
const DEFAULT_DEADLINE_MS = 120_000;
/** The recorded stand-in for the hash of a SQLite file: its bytes depend on the bundled SQLite version. */
const SQLITE_MARKER = "sqlite";

/** Builds the application in the project with the CLI and requires exit 0. */
export async function buildApplication(project: Project): Promise<CliStep> {
  const step = await project.cli(["build", ".", "--tsc"]);
  assertEquals(step.exit, 0, step.stdout + step.stderr);
  return step;
}

function recordSqlite(files: FileHashes): FileHashes {
  return Object.fromEntries(
    Object.entries(files).map(([path, hash]) => [
      path,
      path.endsWith(".sqlite") && hash !== "deleted" ? SQLITE_MARKER : hash,
    ]),
  );
}

function parseObject(line: string): Record<string, unknown> {
  return JSON.parse(line) as Record<string, unknown>;
}

/**
 * Runs `entry` of the built application in the project with the `deno.json` of
 * the application. The process reads and writes only the project directory and
 * has no network, unless `options.net` is set. A deadline stops and reaps the
 * process. The recorded `argv` holds the entry name and its arguments, never an
 * absolute path. Each `{"twin": name, "events": [...]}` output line registers
 * the twin with the project.
 */
export async function runApplication(
  project: Project,
  entry: string,
  args: readonly string[] = [],
  options: AppOptions = {},
): Promise<AppRun> {
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const outcome = await runProcess(
    {
      args: [
        "run",
        "--quiet",
        "--no-lock",
        "--no-prompt",
        "--config",
        "deno.json",
        "--allow-read=.",
        "--allow-write=.",
        ...(options.net === true ? ["--allow-net=127.0.0.1"] : []),
        entry,
        ...args,
      ],
      cwd: project.root,
    },
    deadlineMs,
    `application ${entry}`,
  );
  const text = project.scrub(outcome.stdout);
  const step: AppStep = {
    kind: "app",
    argv: [entry, ...args],
    exit: outcome.exit,
    stdout: text,
    files: recordSqlite(await project.changes()),
  };
  project.record(step);
  const rawLines = text.split("\n").filter((line) => line !== "");
  const lines = rawLines.map(parseObject);
  const twins = Object.fromEntries(
    lines.flatMap((line) =>
      typeof line.twin === "string" && Array.isArray(line.events)
        ? [[line.twin, line.events as unknown[]] as const]
        : []
    ),
  );
  for (const [name, events] of Object.entries(twins)) {
    project.twin(`${options.twinPrefix ?? ""}${name}`, events);
  }
  return {
    step,
    exit: outcome.exit,
    stdout: text,
    stderr: project.scrub(outcome.stderr),
    lines,
    result: lines.at(-1),
    resultLine: rawLines[lines.findLastIndex((line) => "result" in line)] ?? "",
    twins,
  };
}

/** `runApplication` with `net` set, for an application that serves or calls loopback. */
export function runNetApplication(
  project: Project,
  entry: string,
  args: readonly string[] = [],
  options: AppOptions = {},
): Promise<AppRun> {
  return runApplication(project, entry, args, { ...options, net: true });
}
