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

import denoJson from "../../deno.json" with { type: "json" };
import {
  applySourceEdits,
  compareText,
  diffHostInterfaces,
  diffProjectInterfaces,
  errorMessage,
  formatArchitectureMatrix,
  formatContractDiff,
  parseProjectInterface,
  projectContractActions,
  type ProjectInterface,
  repairActionsAt,
  reviseWithEdits,
  type Revision,
  serializeProjectInterface,
  type SourceEdit,
} from "../core/mod.ts";
import {
  type DiffCommand,
  parseArgs,
  type ProjectCommand,
  USAGE,
} from "./args.ts";
import type { BuildOptions, BuildOutcome } from "./build.ts";
import { auditHostProject, formatHostAudit } from "./host_audit.ts";
import { denoIo } from "../host/deno_io.ts";
import { containedProjectPath } from "../host/workspace.ts";
import type { HostIo } from "../host/io.ts";
import { Session, type SyncResult } from "./session.ts";
import { runReplayTest } from "./test_runner.ts";

const EXIT_OK = 0;
const EXIT_DIAGNOSTICS = 1;
const EXIT_USAGE = 2;
const EXIT_INTERNAL = 3;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The repair locations and written files of a `check --fix` run. */
interface FixSummary {
  readonly locations: number;
  readonly unit: "function" | "location";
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
  const fixes = fixed === undefined || fixed.locations === 0
    ? ""
    : `, fixed ${plural(fixed.locations, fixed.unit)} in ${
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
        io.stderr(`error: ${synced.message}\n`);
        return;
      case "config-error":
        lastReadError = undefined;
        io.stderr(`error: ${synced.message}\n`);
        return;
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
  return execute(args, io).catch((error: unknown) => {
    const message = errorMessage(error);
    io.stderr(`effektive: internal error: ${message}\n`);
    return EXIT_INTERNAL;
  });
}

async function execute(
  args: readonly string[],
  io: HostIo,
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
  if (command.kind === "version") {
    io.stdout(`effektive ${denoJson.version}\n`);
    return EXIT_OK;
  }
  if (command.kind === "diff") {
    return await runDiff(io, command);
  }
  const root = command.root;
  const rootKind = io.fs.kind(root);
  if (rootKind !== "directory") {
    return usageFailure(
      io,
      rootKind === "file"
        ? `the root ${root} is a file; pass the project directory that holds effektive.json`
        : `the root directory ${root} does not exist`,
    );
  }
  return await runProject(io, command);
}

type LoadedInterface =
  | { readonly ok: true; readonly value: ProjectInterface }
  | { readonly ok: false; readonly code: number };

async function loadInterfaceSource(
  io: HostIo,
  target: string,
): Promise<LoadedInterface> {
  const kind = io.fs.kind(target);
  if (kind === "missing") {
    return {
      ok: false,
      code: usageFailure(io, `the path ${target} does not exist`),
    };
  }
  if (kind === "file") {
    const text = io.fs.readText(target);
    if (!text.ok) {
      const reason = text.error.tag === "not-found"
        ? "file not found"
        : text.error.message;
      return {
        ok: false,
        code: usageFailure(io, `cannot read ${target}: ${reason}`),
      };
    }
    const parsed = parseProjectInterface(text.value);
    if (!parsed.ok) {
      return {
        ok: false,
        code: usageFailure(io, `${target}: ${parsed.error}`),
      };
    }
    return { ok: true, value: parsed.value };
  }
  const session = new Session(io, target);
  const synced = session.sync();
  if (isSyncFailure(synced)) {
    return { ok: false, code: usageFailure(io, synced.message) };
  }
  if (synced.tag === "unchanged") {
    return { ok: false, code: usageFailure(io, `cannot load ${target}`) };
  }
  const outcome = await session.build(
    synced.revision,
    { write: false, tsc: false },
    [],
  );
  if (outcome.failed) {
    printOutcome(io, outcome, synced.revision.moduleNames().length);
    return { ok: false, code: EXIT_DIAGNOSTICS };
  }
  return { ok: true, value: synced.revision.projectInterface() };
}

async function runDiff(io: HostIo, command: DiffCommand): Promise<number> {
  const before = await loadInterfaceSource(io, command.before);
  if (!before.ok) return before.code;
  const after = await loadInterfaceSource(io, command.after);
  if (!after.ok) return after.code;
  const compare = command.host ? diffHostInterfaces : diffProjectInterfaces;
  const diff = compare(before.value, after.value);
  io.stdout(formatContractDiff(diff));
  return command.failOnMajor && diff.bump === "major"
    ? EXIT_DIAGNOSTICS
    : EXIT_OK;
}

/** Prints a project that cannot start, and returns its exit code. */
function usageFailure(io: HostIo, message: string): number {
  io.stderr(`effektive: ${message}\n`);
  return EXIT_USAGE;
}

async function runProject(
  io: HostIo,
  command: ProjectCommand,
): Promise<number> {
  const root = command.root;
  const session = new Session(io, root);
  let options: BuildOptions;
  if (command.kind === "interface" || command.kind === "test") {
    options = { write: false, tsc: false };
  } else if (command.kind === "check") {
    options = {
      write: false,
      tsc: false,
      pretty: command.pretty,
      json: command.json,
    };
  } else {
    options = { write: true, tsc: command.tsc, pretty: command.pretty };
  }
  // A project that cannot start is a configuration error. A later break in watch mode only prints.
  const synced = session.sync();
  if (isSyncFailure(synced)) {
    return usageFailure(io, synced.message);
  }
  if (command.kind === "watch") {
    await watchLoop(io, session, synced, io.watch(root), options);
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
    return usageFailure(io, again.message);
  }
  const revision = "revision" in again ? again.revision : synced.revision;
  const outcome = await session.build(revision, options, []);
  if (command.kind === "interface") {
    if (outcome.failed) {
      printOutcome(io, outcome, revision.moduleNames().length);
      return EXIT_DIAGNOSTICS;
    }
    io.stdout(serializeProjectInterface(revision.projectInterface()));
    return EXIT_OK;
  }
  if (command.kind === "test") {
    if (outcome.failed) {
      printOutcome(io, outcome, revision.moduleNames().length);
      return EXIT_DIAGNOSTICS;
    }
    return await runReplayTest(io, root, revision, {
      seed: command.seed,
      samples: command.samples,
      emit: command.emit,
      json: command.json,
      paths: command.paths,
      caseFile: command.caseFile,
    });
  }
  if (
    command.kind === "check" && command.matrix &&
    outcome.diagnosticCount === 0
  ) {
    io.stdout(formatArchitectureMatrix(revision.architectureMatrix()));
  }
  printOutcome(io, outcome, revision.moduleNames().length, fixed?.summary);
  let hostAuditFailed = false;
  if (command.kind === "check" && command.auditHost) {
    const generatedTs = new Set<string>();
    for (const path of revision.inputs().keys()) {
      if (path.endsWith(".eff")) {
        generatedTs.add(`${path.slice(0, -4)}.ts`);
      }
    }
    const audit = auditHostProject(io, root, generatedTs);
    for (const line of formatHostAudit(audit, command.pretty)) {
      io.stdout(`${line}\n`);
    }
    io.stderr(
      `host audit: ${plural(audit.files.length, "file")} scanned, ${
        plural(audit.findings.length, "finding")
      }\n`,
    );
    hostAuditFailed = audit.findings.length > 0;
  }
  return outcome.failed || fixed?.failed === true || hostAuditFailed
    ? EXIT_DIAGNOSTICS
    : EXIT_OK;
}

interface FixOutcome {
  /** The new text of each `.eff` file that changed, by root-relative path. */
  readonly texts: ReadonlyMap<string, string>;
  /** The number of distinct repair locations over all rounds. */
  readonly locations: number;
  readonly unit: FixSummary["unit"];
}

/**
 * Repairs source diagnostics and adds missing entries to the written `fails`
 * and `with` clauses of functions. An omitted `fails` clause is inferred, so it never misses an
 * entry. An exported function with no `with` clause misses its services. A round applies the actions of all modules and checks
 * the edited inputs again.
 * The loop ends after a round that changes no text. A fix in one module can
 * make a closed caller in another module miss an entry, and the next round
 * fixes that caller.
 */
function fixContracts(first: Revision): FixOutcome {
  const original = first.inputs();
  const locations = new Set<string>();
  let unit: FixSummary["unit"] = "function";
  let revision = first;
  while (true) {
    const inputs = revision.inputs();
    const edits: SourceEdit[] = [];
    const touched: string[] = [];
    let repairsLocations = false;
    const contracts = projectContractActions(revision);
    const sorted = [...inputs].sort(([a], [b]) => compareText(a, b));
    for (const [path, text] of sorted) {
      // An arrow edit comes first: an insertion at the arrow start must land before the new arrow.
      const repairs = repairActionsAt(revision, path, 0, text.length);
      const actions = [
        ...repairs,
        ...contracts.filter((a) => a.edits[0].span.source === path),
      ];
      const own = actions.flatMap((a) => a.edits);
      if (applySourceEdits(text, own) === text) continue;
      edits.push(...own);
      for (const action of actions) touched.push(action.function);
      repairsLocations ||= repairs.some((a) =>
        a.diagnostic.code.startsWith("syntax/") ||
        a.diagnostic.code === "requirement-contract/005" ||
        a.diagnostic.code === "type-mismatch/016"
      );
    }
    if (touched.length === 0) break;
    const updated = reviseWithEdits(revision, edits);
    if (!updated.ok) break;
    for (const id of touched) locations.add(id);
    if (repairsLocations) unit = "location";
    revision = updated.value;
  }
  const texts = new Map<string, string>();
  for (const [path, text] of revision.inputs()) {
    if (original.get(path) !== text) texts.set(path, text);
  }
  return { texts, locations: locations.size, unit };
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
    summary: { locations: fixed.locations, unit: fixed.unit, files },
    failed: files < fixed.texts.size,
  };
}

if (import.meta.main) {
  Deno.exit(await main(Deno.args, denoIo()));
}
