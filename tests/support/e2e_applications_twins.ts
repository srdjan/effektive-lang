// @light-fp adapter
// Drivers for the application twin scenarios. A scenario builds an application
// with the CLI, runs its `twin_main.ts` entry module as a subprocess, records
// the run as an `app` step, and records each twin event log that the entry
// module printed as a `{"twin","events"}` JSON line.

import { assertEquals } from "@std/assert";
import { terminateProcess } from "./lsp_client.ts";
import { type CliStep, type Project, subprocessEnvironment } from "./e2e.ts";

// A hang guard, not a performance claim.
const DEFAULT_DEADLINE_MS = 120_000;

export interface ApplicationRun {
  readonly exit: number;
  readonly stdout: string;
  /** The scrubbed standard error, for a failure message. */
  readonly stderr: string;
  /** The `result` line of the entry module, parsed. */
  readonly result: unknown;
  /** The event log of each twin, by twin name, without the prefix. */
  readonly twins: Readonly<Record<string, readonly unknown[]>>;
  /** The result line as text, exactly as printed. */
  readonly resultLine: string;
}

/** Builds the application in the project with the CLI and requires exit 0. */
export async function buildApplication(project: Project): Promise<CliStep> {
  const step = await project.cli(["build", ".", "--tsc"]);
  assertEquals(step.exit, 0, step.stdout + step.stderr);
  return step;
}

async function drain(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  await stream.pipeTo(
    new WritableStream({
      write(chunk) {
        text += decoder.decode(chunk, { stream: true });
      },
    }),
    { signal },
  ).catch(() => undefined);
  return text + decoder.decode();
}

/**
 * Runs `<entry> <args...>` of the built application with the application's own
 * `deno.json`, records an `app` step, and records the twin logs. `twinPrefix`
 * names the twins of this run, so that one scenario can run an entry twice.
 */
export async function runApplication(
  project: Project,
  entry: string,
  args: readonly string[],
  options: { readonly twinPrefix?: string; readonly deadlineMs?: number } = {},
): Promise<ApplicationRun> {
  const argv = [
    "run",
    "--quiet",
    "--config",
    "deno.json",
    "--no-lock",
    "--allow-read",
    "--allow-write",
    "--allow-net=127.0.0.1",
    entry,
    ...args,
  ];
  const child = new Deno.Command(Deno.execPath(), {
    args: argv,
    cwd: project.root,
    env: subprocessEnvironment(),
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const abort = new AbortController();
  const stdoutText = drain(child.stdout, abort.signal);
  const stderrText = drain(child.stderr, abort.signal);
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), deadlineMs);
  });
  try {
    const outcome = await Promise.race([child.status, limit]);
    if (outcome === "deadline") {
      await terminateProcess(child);
      abort.abort();
      await Promise.all([stdoutText, stderrText]);
      throw new Error(
        `application ${entry} passed its deadline of ${deadlineMs} ms`,
      );
    }
    const [out, err] = await Promise.all([stdoutText, stderrText]);
    const stdout = project.scrub(out);
    // The step shows the argument list of the entry module, not the deno flags.
    project.record({
      kind: "app",
      argv: [entry, ...args],
      exit: outcome.code,
      stdout,
      files: await project.changes(),
    });
    const lines = stdout.split("\n").filter((line) => line !== "");
    const parsed = lines.map((line): unknown => JSON.parse(line));
    const twins = Object.fromEntries(
      parsed.flatMap((line) =>
        typeof line === "object" && line !== null && "twin" in line &&
          "events" in line && Array.isArray(line.events)
          ? [[String(line.twin), line.events as readonly unknown[]] as const]
          : []
      ),
    );
    for (const [name, events] of Object.entries(twins)) {
      project.twin(`${options.twinPrefix ?? ""}${name}`, events);
    }
    const resultIndex = parsed.findLastIndex((line) =>
      typeof line === "object" && line !== null && "result" in line
    );
    const resultLine = lines[resultIndex] ?? "";
    const last = parsed[resultIndex];
    return {
      exit: outcome.code,
      stdout,
      stderr: project.scrub(err),
      result: typeof last === "object" && last !== null && "result" in last
        ? last.result
        : undefined,
      twins,
      resultLine,
    };
  } finally {
    clearTimeout(timer);
  }
}
