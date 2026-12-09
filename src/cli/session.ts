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
import type { HostIo } from "../host/io.ts";

export type SyncResult =
  /** No file changed since the last sync. */
  | { readonly tag: "unchanged" }
  /** A file could not be read. */
  | { readonly tag: "read-error"; readonly message: string }
  /** The project file is missing or invalid. */
  | { readonly tag: "config-error"; readonly message: string }
  | { readonly tag: "revision"; readonly revision: Revision };

export class Session {
  private readonly disk: DiskProgram;
  private readonly outputs = new TypeScriptOutputs();
  private started = false;

  constructor(
    private readonly io: HostIo,
    readonly root: string,
  ) {
    this.disk = new DiskProgram(root);
  }

  /** The text of a file of the last sync, by its root-relative path. */
  readonly textOf = (path: string): string | undefined =>
    this.disk.known.get(path);

  /** Reads the directory. The first sync always starts a revision. */
  sync(): SyncResult {
    const read = this.disk.read(this.io.fs);
    if (!read.ok) return { tag: "read-error", message: read.error };
    const { set, remove } = read.value;
    if (this.started && set.size === 0 && remove.length === 0) {
      return { tag: "unchanged" };
    }
    this.started = true;
    const updated = this.disk.update(read.value);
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
