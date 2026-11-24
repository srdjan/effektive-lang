// @light-fp adapter
// The emit-and-write step of a build, shared by `build`, `watch`, and the
// language server: emit each named module, build its source map, and write the
// generated file and the map when their text changed.

import {
  generatedPathOf,
  generatedSourceOf,
  joinPath,
  type LowerError,
  modulePathsOf,
  type Result,
  type Revision,
  serializeSourceMap,
  sourceMapPathOf,
  type SpanTable,
} from "../core/mod.ts";
import type { HostFs } from "./io.ts";
import type { GeneratedSource } from "./generation.ts";
import { containedProjectPath, realPath } from "./workspace.ts";

export interface GeneratedOutputs {
  /** The root-relative paths of the files that changed on disk. */
  readonly written: string[];
  /** The written text of each path in `written`, in write order. */
  readonly writtenTexts: ReadonlyMap<string, string>;
  /** The root-relative paths of the generated modules, in the order of `names`. */
  readonly generated: string[];
  /** The span table of each generated path. */
  readonly tables: Map<string, SpanTable>;
  /** Messages for stderr. */
  readonly notes: string[];
  /** True when a module failed to lower, emit, map, or write. */
  readonly failed: boolean;
}

function describeLowerError(error: LowerError): string {
  switch (error.tag) {
    case "diagnostics":
      return `${error.module} has ${error.count} diagnostics`;
    case "unknown-module":
      return `${error.module}: ${error.tag}`;
    case "no-interface":
      return `${error.module} imports ${error.imported}, which has no interface`;
    case "internal":
      return `${error.module}: ${error.message}`;
  }
}

/** Why a module is not written. A caller words it for its own output. */
export type HeldReason =
  /** The module has diagnostics of its own. */
  | { readonly tag: "diagnostics"; readonly count: number }
  /** The module imports `target`, which is not written. */
  | { readonly tag: "import"; readonly target: string }
  /** The module cannot be lowered. */
  | { readonly tag: "lowering" };

interface WritePlan {
  /**
   * The modules that a build writes, in the order of `revision.moduleNames()`.
   * A module that imports a module that is not written is not written either,
   * because its generated import would not load. A module whose own lowering
   * failed stays in the list, and `writeGenerated` skips it.
   */
  readonly writable: readonly string[];
  /** The reason for each module that is not written, in the order of `moduleNames()`. */
  readonly held: ReadonlyMap<string, HeldReason>;
}

export function planWrites(revision: Revision): WritePlan {
  const names = revision.moduleNames();
  const passed = new Set(names);
  const writable = (name: string): boolean => {
    const lowered = revision.lowered(name);
    return lowered !== undefined && lowered.ok && passed.has(name);
  };
  // A fixpoint, because one forward pass is wrong inside an import cycle.
  // The graph also holds host interface targets: their companion modules count.
  for (let changed = true; changed;) {
    changed = false;
    for (const name of [...passed]) {
      if (revision.imports(name).some((target) => !writable(target))) {
        passed.delete(name);
        changed = true;
      }
    }
  }
  const held = new Map<string, HeldReason>();
  for (const name of names) {
    if (writable(name)) continue;
    held.set(name, heldReasonOf(revision, name, writable));
  }
  return { writable: [...passed], held };
}

function heldReasonOf(
  revision: Revision,
  name: string,
  writable: (name: string) => boolean,
): HeldReason {
  const lowered = revision.lowered(name);
  if (lowered !== undefined && !lowered.ok) {
    if (lowered.error.tag === "diagnostics") {
      return { tag: "diagnostics", count: lowered.error.count };
    }
  }
  const blocker = revision.imports(name).find((target) => !writable(target));
  if (blocker !== undefined) return { tag: "import", target: blocker };
  return { tag: "lowering" };
}

/**
 * True when `header`, the source path in the first line of an existing output,
 * names `source` under `root`. Another project root can have written the
 * header, so the test is a suffix of the absolute source path.
 */
function namesSource(
  fs: HostFs,
  root: string,
  source: string,
  header: string | undefined,
): boolean {
  if (header === undefined) return false;
  const resolved = realPath(fs, root);
  return resolved !== undefined &&
    joinPath(resolved.replaceAll("\\", "/"), source).endsWith(`/${header}`);
}

/** Resolves each root-relative path under `root`, or names the first path that fails. */
function containedPaths(
  fs: HostFs,
  root: string,
  paths: readonly string[],
): Result<string[], { readonly path: string; readonly message: string }> {
  const full: string[] = [];
  for (const path of paths) {
    const target = containedProjectPath(fs, root, path);
    if (!target.ok) {
      return { ok: false, error: { path, message: target.error.message } };
    }
    full.push(target.value);
  }
  return { ok: true, value: full };
}

/**
 * Emits the named modules of the revision. It writes the generated file and its
 * map under `root` for each module whose text changed:
 * `<module>.ts` for `.eff`, `<module>.effi.ts` for `.effi`. A module with
 * diagnostics is skipped without a note: the caller reports it. The caller also leaves out the modules that failed validation.
 */
export function writeGenerated(
  fs: HostFs,
  root: string,
  source: GeneratedSource,
  names: readonly string[],
): GeneratedOutputs {
  const written: string[] = [];
  const writtenTexts = new Map<string, string>();
  const generated: string[] = [];
  const tables = new Map<string, SpanTable>();
  const notes: string[] = [];
  for (const name of names) {
    const output = source.generated(name);
    switch (output.kind) {
      case "skip":
        continue;
      case "lower":
        notes.push(
          `error: cannot lower ${describeLowerError(output.error)}`,
        );
        continue;
      case "emit": {
        const why = output.error.tag === "lowering"
          ? describeLowerError(output.error.error)
          : output.error.message;
        notes.push(`error: cannot emit ${name}: ${why}`);
        continue;
      }
      case "map":
        notes.push(
          `error: cannot build the source map of ${name}: source ${output.error.source} is missing`,
        );
        continue;
      case "ready":
        break;
      default: {
        const unreachable: never = output;
        return unreachable;
      }
    }
    const { emitted, table, map } = output;
    const outputs: [string, string][] = [
      [emitted.path, emitted.text],
      [sourceMapPathOf(emitted.path), serializeSourceMap(map)],
    ];
    const contained = containedPaths(fs, root, outputs.map(([path]) => path));
    if (!contained.ok) {
      const { path, message } = contained.error;
      notes.push(`error: cannot write ${path}: ${message}`);
      continue;
    }
    const targets = outputs.map(([path, text], i): [string, string, string] => [
      path,
      text,
      contained.value[i],
    ]);
    // The `.ts` file decides for the pair. A file that this source did not
    // generate stays, with its map unwritten and the module left out. The
    // header can name the source from another project root.
    const owner = generatedSourceOf(emitted.text);
    const existing = fs.readText(targets[0][2]);
    if (!existing.ok && existing.error.tag === "unreadable") {
      notes.push(
        `error: cannot read ${emitted.path}: ${existing.error.message}`,
      );
      continue;
    }
    if (
      existing.ok && existing.value !== emitted.text &&
      (owner === undefined ||
        !namesSource(fs, root, owner, generatedSourceOf(existing.value)))
    ) {
      notes.push(
        `error: cannot write ${emitted.path}: the file exists and is not generated from ${
          owner ?? name
        }. Move or delete it.`,
      );
      continue;
    }
    for (const [path, text, full] of targets) {
      const old = path === emitted.path ? existing : fs.readText(full);
      if (old.ok && old.value === text) continue;
      const result = fs.writeText(full, text);
      if (result.ok) {
        written.push(path);
        writtenTexts.set(path, text);
      } else {
        notes.push(`error: cannot write ${path}: ${result.error.message}`);
      }
    }
    generated.push(emitted.path);
    tables.set(emitted.path, table);
  }
  return {
    written,
    writtenTexts,
    generated,
    tables,
    notes,
    failed: notes.length > 0,
  };
}

/**
 * Removes stale outputs of `module`. When `activeSources` is omitted, `module`
 * left the project, so it tries `<module>.ts` for `<module>.eff` and
 * `<module>.effi.ts` for `<module>.effi`, each with its `.map`. When
 * `activeSources` is provided, active source extensions are kept and only
 * inactive extensions are removed. A `.ts` file goes only when its first line
 * is the emitter header of that source, so a hand-written file at the same path
 * stays. The header can name the source from another project root. The map goes
 * only together with its `.ts` file, and before it. Returns the root-relative
 * paths that it removed, and messages for stderr.
 */
export function removeStaleOutputs(
  fs: HostFs,
  root: string,
  module: string,
  activeSources?: ReadonlySet<string>,
): { readonly removed: string[]; readonly notes: string[] } {
  const removed: string[] = [];
  const notes: string[] = [];
  for (const source of modulePathsOf(module)) {
    if (activeSources?.has(source)) continue;
    const path = generatedPathOf(source);
    const output = containedProjectPath(fs, root, path);
    if (!output.ok) {
      notes.push(`error: cannot remove ${path}: ${output.error.message}`);
      continue;
    }
    const read = fs.readText(output.value);
    if (!read.ok) {
      if (read.error.tag === "unreadable") {
        notes.push(`error: cannot read ${path}: ${read.error.message}`);
      }
      continue;
    }
    if (!namesSource(fs, root, source, generatedSourceOf(read.value))) {
      continue;
    }
    // The map goes first. When it fails, the `.ts` file keeps the header that
    // proves ownership, so a later call can retry. A missing file counts as removed.
    const mapPath = sourceMapPathOf(path);
    const map = containedProjectPath(fs, root, mapPath);
    if (!map.ok) {
      notes.push(`error: cannot remove ${mapPath}: ${map.error.message}`);
      continue;
    }
    for (
      const [target, full] of [[mapPath, map.value], [path, output.value]]
    ) {
      const existed = fs.kind(full) !== "missing";
      const result = fs.remove(full);
      if (result.ok) {
        if (existed) removed.push(target);
      } else {
        notes.push(`error: cannot remove ${target}: ${result.error.message}`);
        break;
      }
    }
  }
  return { removed, notes };
}
