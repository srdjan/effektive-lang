// The command-line tool `effektive`: `check`, `build`, and `watch`. The watch
// loop takes its event source as a parameter, so that a test drives it with a fake.
//
// `main(args, io)` returns the exit code and does everything else through `io`,
// so that tests run it in process with in-memory doubles. The real entry at the
// end of this file wires the Deno APIs.
//
// Exit codes: 0 when there is no diagnostic, 1 when there is at least one, 2
// for a usage or configuration error, and 3 for an internal error. An internal
// error is an unexpected throw. It gets its own code so that it never reads as
// a diagnostic.

import {
  applySourceEdits,
  compareText,
  contractActionsAt,
  errorMessage,
  reviseWithEdits,
  type Revision,
  type SourceEdit,
} from "../core/mod.ts";
import { parseArgs, type ProjectCommand, USAGE } from "./args.ts";
import type { BuildOptions, BuildOutcome } from "./build.ts";
import { denoIo } from "../host/deno_io.ts";
import { containedProjectPath } from "../host/workspace.ts";
import type { HostIo } from "../host/io.ts";
import { noLog } from "../host/log.ts";
import { emit } from "../host/log_schema.ts";
import type { EventLog } from "../host/ports.ts";
import { Session, type SyncResult } from "./session.ts";

const EXIT_OK = 0;
const EXIT_DIAGNOSTICS = 1;
const EXIT_USAGE = 2;
const EXIT_INTERNAL = 3;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The contract fixes of a `check --fix` run: distinct functions and written files. */
interface FixSummary {
  readonly functions: number;
  readonly files: number;
}

/** Writes the diagnostics to stdout, then the notes and a summary line to stderr. */
function printOutcome(
  io: HostIo,
  outcome: BuildOutcome,
  moduleCount: number,
  fixed?: FixSummary,
): void {
  for (const line of outcome.lines) io.stdout(`${line}\n`);
  for (const note of outcome.notes) io.stderr(`${note}\n`);
  const wrote = outcome.written.length === 0
    ? ""
    : `, wrote ${plural(outcome.written.length, "file")}`;
  const fixes = fixed === undefined || fixed.functions === 0
    ? ""
    : `, fixed ${plural(fixed.functions, "function")} in ${
      plural(fixed.files, "file")
    }`;
  io.stderr(
    `${plural(moduleCount, "module")}, ${
      plural(outcome.diagnosticCount, "diagnostic")
    }${wrote}${fixes}\n`,
  );
}

/**
 * Builds the `first` sync result, then builds once for each batch of `events`.
 * Each build prints the modules that it checked again and its diagnostics.
 * When a module leaves the project, the loop removes its generated files.
 * Returns when the event source ends. A broken project file prints an error,
 * and the loop goes on.
 */
async function watchLoop(
  io: HostIo,
  session: Session,
  first: SyncResult,
  events: AsyncIterable<readonly string[]>,
  options: BuildOptions,
  log: EventLog,
): Promise<void> {
  // The modules of the last revision that loaded. A round with a configuration
  // error keeps it, so that the next revision still finds the modules that left.
  let previous: readonly string[] = [];
  let lastReadError: string | undefined;
  const round = async (synced: SyncResult): Promise<void> => {
    switch (synced.tag) {
      case "unchanged":
        lastReadError = undefined;
        return;
      case "read-error":
        if (synced.message === lastReadError) return;
        lastReadError = synced.message;
        emit(log, "cli.error", { message: synced.message });
        io.stderr(`error: ${synced.message}\n`);
        return;
      case "config-error":
        lastReadError = undefined;
        emit(log, "cli.error", { message: synced.message });
        io.stderr(`error: ${synced.message}\n`);
        return;
      case "host-change": {
        lastReadError = undefined;
        const outcome = await session.build(synced.revision, options, []);
        io.stderr("host inputs changed; rechecked: (none)\n");
        printOutcome(io, outcome, synced.revision.moduleNames().length);
        return;
      }
      case "revision": {
        lastReadError = undefined;
        const outcome: BuildOutcome = await session.build(
          synced.revision,
          options,
          previous,
        );
        // The CLI prints all removed paths of a round first, then all notes.
        const removals = outcome.removals;
        for (const path of removals.flatMap((r) => r.removed)) {
          io.stderr(`removed: ${path}\n`);
        }
        for (const note of removals.flatMap((r) => r.notes)) {
          io.stderr(`${note}\n`);
        }
        previous = outcome.modules;
        const names = synced.revision.rechecked;
        io.stderr(
          `rechecked: ${names.length === 0 ? "none" : names.join(", ")}\n`,
        );
        printOutcome(io, outcome, synced.revision.moduleNames().length);
      }
    }
  };
  await round(first);
  const iterator = events[Symbol.asyncIterator]();
  let done = false;
  try {
    let next = iterator.next();
    io.stderr(`watching ${session.root}\n`);
    while (true) {
      const event = await next;
      if (event.done) {
        done = true;
        return;
      }
      if (event.value.length > 0) {
        emit(log, "cli.change", { paths: event.value });
      }
      await round(session.sync());
      next = iterator.next();
    }
  } finally {
    if (!done) await iterator.return?.();
  }
}

type SyncFailure = Extract<
  SyncResult,
  { readonly tag: "read-error" | "config-error" }
>;

/** True when the project cannot start: a file is unreadable or the project file is bad. */
function isSyncFailure(synced: SyncResult): synced is SyncFailure {
  return synced.tag === "read-error" || synced.tag === "config-error";
}

export function main(
  args: readonly string[],
  io: HostIo,
): Promise<number> {
  const opened: { log?: EventLog } = {};
  return execute(args, io, opened).catch((error: unknown) => {
    const message = errorMessage(error);
    io.stderr(`effektive: internal error: ${message}\n`);
    if (opened.log !== undefined) emit(opened.log, "cli.error", { message });
    return EXIT_INTERNAL;
  });
}

async function execute(
  args: readonly string[],
  io: HostIo,
  opened: { log?: EventLog },
): Promise<number> {
  const parsed = parseArgs(args);
  if (!parsed.ok) {
    io.stderr(`effektive: ${parsed.error}\n${USAGE}`);
    return EXIT_USAGE;
  }
  const command = parsed.value;
  if (command.kind === "help") {
    io.stdout(USAGE);
    return EXIT_OK;
  }
  const root = command.root;
  if (io.fs.kind(root) !== "directory") {
    io.stderr(`effektive: the root directory ${root} does not exist\n`);
    return EXIT_USAGE;
  }
  const started = performance.now();
  const log = command.log ? io.openLog(root, "cli") : noLog;
  opened.log = log;
  emit(log, "cli.start", {
    args,
    command: command.kind,
    root: io.fs.absolute(root),
  });
  const code = await runProject(io, command, log);
  emit(log, "cli.end", { code, ms: performance.now() - started });
  return code;
}

/** Logs and prints a project that cannot start, and returns its exit code. */
function usageFailure(io: HostIo, log: EventLog, message: string): number {
  emit(log, "cli.error", { message });
  io.stderr(`effektive: ${message}\n`);
  return EXIT_USAGE;
}

async function runProject(
  io: HostIo,
  command: ProjectCommand,
  log: EventLog,
): Promise<number> {
  const root = command.root;
  const session = new Session(
    io,
    root,
    command.kind === "watch" && command.tsc,
    log,
  );
  const options: BuildOptions = command.kind === "check"
    ? { write: false, tsc: false }
    : { write: true, tsc: command.tsc };
  // A project that cannot start is a configuration error. A later break in watch mode only prints.
  const synced = session.sync();
  if (isSyncFailure(synced)) {
    return usageFailure(io, log, synced.message);
  }
  if (command.kind === "watch") {
    await watchLoop(io, session, synced, io.watch(root), options, log);
    return EXIT_OK;
  }
  if (synced.tag === "unchanged") return EXIT_OK;
  const fixed = command.kind === "check" && command.fix
    ? writeFixes(io, root, fixContracts(synced.revision))
    : undefined;
  // After a write-back, the second sync reads the files again, so that the
  // diagnostics print the lines and columns of the fixed text.
  const again = fixed === undefined || fixed.summary.files === 0
    ? synced
    : session.sync();
  if (isSyncFailure(again)) {
    return usageFailure(io, log, again.message);
  }
  const revision = "revision" in again ? again.revision : synced.revision;
  const outcome = await session.build(revision, options, []);
  printOutcome(io, outcome, revision.moduleNames().length, fixed?.summary);
  return outcome.failed || fixed?.failed === true ? EXIT_DIAGNOSTICS : EXIT_OK;
}

interface FixOutcome {
  /** The new text of each `.eff` file that changed, by root-relative path. */
  readonly texts: ReadonlyMap<string, string>;
  /** The number of distinct functions that received an edit, over all rounds. */
  readonly functions: number;
}

/**
 * Adds the missing entries to the written `fails` and `with` clauses of
 * functions. An omitted `fails` clause is inferred, so it never misses an
 * entry. In a module without service headers, an exported function with no
 * `with` clause misses its services; a module with service headers infers an
 * omitted `with` clause. A round applies the actions of all modules and checks
 * the edited inputs again.
 * The loop ends after a round that changes no text. A fix in one module can
 * make a closed caller in another module miss an entry, and the next round
 * fixes that caller.
 */
function fixContracts(first: Revision): FixOutcome {
  const original = first.inputs();
  const functions = new Set<string>();
  let revision = first;
  while (true) {
    const inputs = revision.inputs();
    const edits: SourceEdit[] = [];
    const touched: string[] = [];
    const sorted = [...inputs].sort(([a], [b]) => compareText(a, b));
    for (const [path, text] of sorted) {
      const actions = contractActionsAt(revision, path, 0, text.length, true);
      const own = actions.flatMap((a) => a.edits);
      if (applySourceEdits(text, own) === text) continue;
      edits.push(...own);
      for (const action of actions) touched.push(action.function);
    }
    if (touched.length === 0) break;
    const updated = reviseWithEdits(revision, edits);
    if (!updated.ok) break;
    for (const id of touched) functions.add(id);
    revision = updated.value;
  }
  const texts = new Map<string, string>();
  for (const [path, text] of revision.inputs()) {
    if (original.get(path) !== text) texts.set(path, text);
  }
  return { texts, functions: functions.size };
}

/** Writes each fixed file once. A failed write prints a message and counts as a failure. */
function writeFixes(
  io: HostIo,
  root: string,
  fixed: FixOutcome,
): { readonly summary: FixSummary; readonly failed: boolean } {
  let files = 0;
  for (const [path, text] of fixed.texts) {
    const target = containedProjectPath(io.fs, root, path);
    if (!target.ok) {
      io.stderr(`effektive: cannot write ${path}: ${target.error.message}\n`);
      continue;
    }
    const written = io.fs.writeText(target.value, text);
    if (!written.ok) {
      io.stderr(`effektive: cannot write ${path}: ${written.error.message}\n`);
      continue;
    }
    files += 1;
  }
  return {
    summary: { functions: fixed.functions, files },
    failed: files < fixed.texts.size,
  };
}

if (import.meta.main) {
  Deno.exit(await main(Deno.args, denoIo()));
}
