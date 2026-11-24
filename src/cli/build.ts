// @light-fp adapter
// One build of a revision: print the diagnostics, and for `build` and `watch`
// also write the generated files and run `deno check`.

import type { TypeScriptOutputs } from "../core/typescript.ts";
import type { Revision, SpanTable } from "../core/mod.ts";
import { formatDiagnostics, loggedDiagnostics } from "./format.ts";
import type { LoggedDiagnostic } from "../host/log_schema.ts";
import {
  type ModuleRemoval,
  ownedByRoot,
  runSaveRound,
} from "../host/save_round.ts";
import { runTsc, type TscContext } from "./tsc.ts";

export interface BuildOptions {
  /** Write the generated file and its map for each module without an error whose imported modules are also written. */
  readonly write: boolean;
  /** Run `deno check` over the written files and the host modules. */
  readonly tsc: boolean;
}

export interface BuildContext extends TscContext {
  /** The output cache that the build reads and fills. */
  readonly outputCache: TypeScriptOutputs;
}

export interface BuildOutcome {
  /** One line per diagnostic, for stdout. */
  readonly lines: readonly string[];
  /** Other messages, for stderr. */
  readonly notes: readonly string[];
  /** The number of diagnostics: Effektive and `deno check`. */
  readonly diagnosticCount: number;
  /** True when anything went wrong: a diagnostic, or a failure to emit or to write. */
  readonly failed: boolean;
  /** The root-relative paths of the files that changed on disk. */
  readonly written: readonly string[];
  /** The written text of each path in `written`, in write order. */
  readonly writtenTexts: ReadonlyMap<string, string>;
  /** The modules of the revision. Pass them as `previous` to the next build. */
  readonly modules: readonly string[];
  /** The removed outputs of each module that left, for the caller to print. They are not in `notes`. */
  readonly removals: readonly ModuleRemoval[];
  /** The diagnostics in structured form, for the session log. */
  readonly items: readonly LoggedDiagnostic[];
}

/**
 * Prints nothing itself. Returns the lines and notes for the caller. With
 * `write` false, only the diagnostics of the revision count. `previous` holds
 * the modules of the last build. With `write` true, the outputs of each module
 * that left are removed first, and a failed removal is not tried again.
 */
export async function buildRevision(
  context: BuildContext,
  revision: Revision,
  options: BuildOptions,
  previous: readonly string[],
): Promise<BuildOutcome> {
  const { io, root, textOf, outputCache } = context;
  const notes: string[] = [];
  const diagnostics = revision.diagnostics;
  let failed = false;
  const written: string[] = [];
  let writtenTexts: ReadonlyMap<string, string> = new Map();
  const lines: string[] = [];
  let removals: readonly ModuleRemoval[] = [];

  const names = revision.moduleNames();
  const items: LoggedDiagnostic[] = loggedDiagnostics(
    revision.diagnostics,
    textOf,
  );

  let generated: string[] = [];
  let tables = new Map<string, SpanTable>();
  if (options.write) {
    const round = runSaveRound({
      fs: io.fs,
      root,
      revision,
      outputs: outputCache,
      previous,
      removal: "forget",
      owns: (name) => ownedByRoot(io.fs, root, name),
    });
    const outputs = round.outputs;
    removals = round.removals;
    written.push(...outputs.written);
    writtenTexts = outputs.writtenTexts;
    notes.push(...outputs.notes);
    if (outputs.failed) failed = true;
    generated = outputs.generated;
    tables = outputs.tables;
  }

  // A loop, because a spread of a very large array overflows the call stack.
  for (const line of formatDiagnostics(diagnostics, textOf)) lines.push(line);
  let count = diagnostics.length;
  if (diagnostics.length > 0) failed = true;

  if (options.tsc) {
    if (failed) {
      notes.push("deno check skipped: the build has errors");
    } else {
      const outcome = await runTsc(
        context,
        revision.config,
        generated,
        tables,
      );
      for (const message of outcome.lines) {
        lines.push(message);
        items.push({ source: "tsc", message });
      }
      notes.push(...outcome.notes);
      count += outcome.lines.length;
      if (outcome.failed) failed = true;
    }
  }
  return {
    lines,
    notes,
    diagnosticCount: count,
    failed,
    written,
    writtenTexts,
    modules: names,
    removals,
    items,
  };
}
