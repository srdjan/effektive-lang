// @light-fp adapter
// A session ties one project directory to one program. Each `sync` reads the
// files of the directory, gives the program the difference, and returns the new
// revision. The session keeps the file texts so that the output can show
// one-based lines and columns.

import { TypeScriptOutputs } from "../core/typescript.ts";
import { describeConfigError, type Revision } from "../core/mod.ts";
import {
  type BuildOptions,
  type BuildOutcome,
  buildRevision,
} from "./build.ts";
import { DiskProgram } from "../host/disk_program.ts";
import { ownedByRoot } from "../host/save_round.ts";
import type { HostIo } from "../host/io.ts";

export type SyncResult =
  /** No file and no owner of a file changed since the last sync. */
  | { readonly tag: "unchanged" }
  /** A file could not be read. */
  | { readonly tag: "read-error"; readonly message: string }
  /** The project file is missing or invalid. */
  | { readonly tag: "config-error"; readonly message: string }
  | { readonly tag: "revision"; readonly revision: Revision };

export class Session {
  private readonly disk: DiskProgram;
  private readonly outputs = new TypeScriptOutputs();
  /**
   * The files that a nested project owned at the last revision, one per line.
   * Undefined before the first revision.
   */
  private nested: string | undefined;

  constructor(
    private readonly io: HostIo,
    readonly root: string,
  ) {
    this.disk = new DiskProgram(root);
  }

  /** The text of a file of the last sync, by its root-relative path. */
  readonly textOf = (path: string): string | undefined =>
    this.disk.known.get(path);

  /**
   * Reads the directory. The first sync always starts a revision. A nested
   * `effektive.json` is not an input, but it decides which files a build writes,
   * so a change of the files that nested projects own also starts a revision.
   */
  sync(): SyncResult {
    const { disk, io: { fs }, root } = this;
    const read = disk.read(fs);
    if (!read.ok) return { tag: "read-error", message: read.error };
    const { files, set, remove } = read.value;
    const nested = [...files.keys()].filter((path) =>
      !ownedByRoot(fs, root, path)
    ).join("\n");
    if (set.size === 0 && remove.length === 0 && nested === this.nested) {
      return { tag: "unchanged" };
    }
    this.nested = nested;
    const updated = disk.update(read.value);
    if (!updated.ok) {
      return {
        tag: "config-error",
        message: describeConfigError(updated.error),
      };
    }
    return { tag: "revision", revision: updated.value };
  }

  /** Builds one revision. `previous` holds the modules of the last build. */
  build(
    revision: Revision,
    options: BuildOptions,
    previous: readonly string[],
  ): Promise<BuildOutcome> {
    return buildRevision(
      {
        io: this.io,
        root: this.root,
        textOf: this.textOf,
        outputCache: this.outputs,
      },
      revision,
      options,
      previous,
    );
  }
}
