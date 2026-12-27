// @light-fp adapter
// Projects and the open-document overlay. A project is a directory with
// `effektive.json`. The set keeps one `Program` per project. A project lives
// until it loses its `effektive.json` and its last open document. The text that
// the program sees is the disk text of each file with the open documents laid
// over it. A flush gives the program the difference and then publishes
// diagnostics.
//
// Nothing here throws on purpose. The server wraps each handler, and that
// wrapper is the only exception boundary.

import { TypeScriptOutputs } from "../core/typescript.ts";
import type { HostFs } from "../host/io.ts";
import { DiskProgram } from "../host/disk_program.ts";
import { ownedByRoot, runSaveRound } from "../host/save_round.ts";
import { isWorkspaceInput, readWorkspace } from "../host/workspace.ts";
import {
  compareText,
  CONFIG_FILE,
  type ConfigError,
  describeConfigError,
  type Diagnostic as CoreDiagnostic,
  diffFiles,
  joinPath,
  Program,
  type Result,
  type Revision,
  type RevisionDelta,
  revisionDelta,
} from "../core/mod.ts";
import {
  applyContentChanges,
  DEFAULT_PATH_PLATFORM,
  type PathOps,
  pathOpsFor,
  type PathPlatform,
  pathToUri,
  rangeConverter,
  uriToPath,
} from "./positions.ts";
import {
  type Diagnostic,
  type DidChangeParams,
  type DidOpenParams,
  FileChangeType,
  type FileEvent,
  type LogMessageParams,
  type PublishDiagnosticsParams,
} from "./protocol.ts";

/** The `type` of a `window/logMessage`. */
export type LogType = LogMessageParams["type"];

/** Canonical key for a URI: the canonical `file:` URI for file paths, else the URI itself. */
export function canonicalUri(
  uri: string,
  platform: PathPlatform = DEFAULT_PATH_PLATFORM,
): string {
  const path = uriToPath(uri, platform);
  return (path === undefined ? undefined : pathToUri(path, platform)) ?? uri;
}

/** True when `absolute` equals `root` or lies inside `root`. */
export function isUnderRoot(
  root: string,
  absolute: string,
  platform: PathPlatform = DEFAULT_PATH_PLATFORM,
): boolean {
  const ops = pathOpsFor(platform);
  const rel = ops.relative(root, absolute);
  return !ops.isAbsolute(rel) && rel !== ".." &&
    !rel.startsWith(`..${ops.separator}`);
}

/** One open document of a project. */
interface OpenDocument {
  readonly uri: string;
  version: number;
  text: string;
}

/** One non-empty diagnostic list published for a file, with the URI it went out under. */
interface PublishedDiagnostics {
  readonly uri: string;
  readonly json: string;
}

interface CompletedProject {
  readonly revision: Revision;
  readonly delta: RevisionDelta;
}

type ProjectPhase =
  | { readonly kind: "new" }
  | { readonly kind: "ready"; readonly last: CompletedProject }
  | {
    readonly kind: "failed";
    readonly error: ConfigError;
    readonly last: CompletedProject | undefined;
  };

/** The disk state of one project. It sees disk texts only. `saveRound` owns it. */
interface DiskSession {
  readonly disk: DiskProgram;
  readonly outputs: TypeScriptOutputs;
  /** The result for the last disk texts, including a configuration error. */
  last: Result<Revision, ConfigError> | undefined;
  /** The module names of the last successful round, plus names whose removal failed. */
  modules: readonly string[];
  /** The reason last logged for each held module, so that a repeat stays silent. */
  readonly heldReasons: Map<string, string>;
}

/** The state of one project. The set owns it. Other code reads it. */
export class ProjectState {
  /** The disk texts, by root-relative path. */
  disk: ReadonlyMap<string, string> = new Map();
  /** The open documents, by root-relative path. */
  readonly open = new Map<string, OpenDocument>();
  /** The texts that the program has now, by root-relative path. */
  current: ReadonlyMap<string, string> = new Map();
  /** True when the wanted texts may differ from `current`. */
  dirty = false;
  private phase: ProjectPhase = { kind: "new" };
  /** The non-empty serialized list and URI last published per path. A missing path counts as `[]`. */
  readonly published = new Map<string, PublishedDiagnostics>();
  /** The version of each open document at its last publish. */
  readonly publishedVersions = new Map<string, number>();

  readonly program: Program;
  readonly outputs = new TypeScriptOutputs();

  /** The disk state of the save round. Created on the first round, and only when `writeOnSave` is true. */
  diskSession: DiskSession | undefined;

  constructor(
    readonly root: string,
    readonly platform: PathPlatform = DEFAULT_PATH_PLATFORM,
  ) {
    this.program = Program(root);
  }

  private get last(): CompletedProject | undefined {
    return this.phase.kind === "new" ? undefined : this.phase.last;
  }

  /** True after the first `Program.update`, including a failed update. */
  get started(): boolean {
    return this.phase.kind !== "new";
  }

  get lastGood(): Revision | undefined {
    return this.last?.revision;
  }

  get lastDelta(): RevisionDelta | undefined {
    return this.last?.delta;
  }

  get configError(): ConfigError | undefined {
    return this.phase.kind === "failed" ? this.phase.error : undefined;
  }

  /** Publishes a complete update state, retaining the last good pair on failure. */
  recordUpdate(updated: Result<Revision, ConfigError>): void {
    const previous = this.last;
    this.phase = updated.ok
      ? {
        kind: "ready",
        last: {
          revision: updated.value,
          delta: revisionDelta(previous?.revision, updated.value),
        },
      }
      : { kind: "failed", error: updated.error, last: previous };
  }

  /** The disk texts with the open documents laid over them. */
  wanted(): Map<string, string> {
    const texts = new Map(this.disk);
    for (const [path, document] of this.open) texts.set(path, document.text);
    return texts;
  }

  /** The client's URI for an open document, else the canonical `file:` URI for `path`. */
  uriFor(path: string): string | undefined {
    return this.open.get(path)?.uri ??
      pathToUri(joinPath(this.root, path), this.platform);
  }
}

/** A document that belongs to a project. */
export interface DocumentRef {
  readonly project: ProjectState;
  /** The root-relative path. */
  readonly path: string;
}

/** The ports of the set. */
interface ProjectSetPorts {
  readonly fs: HostFs;
  readonly platform?: PathPlatform;
  /** Sends `textDocument/publishDiagnostics`. */
  publish(params: PublishDiagnosticsParams): void;
  /** Sends `window/logMessage`. */
  log(type: LogType, message: string): void;
  /** Writes a line to stderr. The set adds the line end. */
  stderr(text: string): void;
  /** The `writeOnSave` option of the client. It does not change after `initialize`. */
  writeOnSave(): boolean;
  /** Called after each flush whose `Program.update` gave a revision, after the diagnostics went out. */
  flushed(project: ProjectState, revision: Revision): void;
  /** Called after a dead project is removed from the set. */
  removed(root: string): void;
}

/** The root-relative path of the source file `absolute` under `root`, or undefined. */
function sourcePathUnder(
  root: string,
  absolute: string,
  ops: PathOps,
): string | undefined {
  const path = ops.relative(root, absolute);
  if (ops.isAbsolute(path)) return undefined;
  const corePath = ops.separator === "\\" ? path.replaceAll("\\", "/") : path;
  return isWorkspaceInput(corePath) ? corePath : undefined;
}

/**
 * Converts the diagnostics of a revision, grouped by root-relative path. Each
 * text is the one that the revision used, else the wanted text.
 */
function groupDiagnostics(
  diagnostics: readonly CoreDiagnostic[],
  uriOf: (path: string) => string | undefined,
  textOf: (path: string) => string,
): Map<string, Diagnostic[]> {
  const rangeOf = rangeConverter(textOf);
  const groups = new Map<string, Diagnostic[]>();
  for (const d of diagnostics) {
    const related = (d.related ?? []).flatMap((item) => {
      const uri = uriOf(item.span.source);
      return uri === undefined ? [] : [{
        location: { uri, range: rangeOf(item.span) },
        message: item.message,
      }];
    });
    const message = d.hint === undefined
      ? d.message
      : `${d.message}\nHint: ${d.hint}`;
    const converted: Diagnostic = {
      range: rangeOf(d.span),
      severity: 1,
      code: d.code,
      source: "effektive",
      message,
      ...(related.length > 0 ? { relatedInformation: related } : {}),
    };
    const list = groups.get(d.span.source);
    if (list === undefined) groups.set(d.span.source, [converted]);
    else list.push(converted);
  }
  return groups;
}

export class ProjectSet {
  readonly #projects = new Map<string, ProjectState>();
  /** Open documents with a project, by URI. */
  readonly #documents = new Map<string, DocumentRef>();
  /** Open documents without a project, by URI, with their unsaved text. */
  readonly #orphans = new Map<string, OpenDocument>();
  /** URIs whose missing project the set already logged. */
  readonly #logged = new Set<string>();
  readonly #platform: PathPlatform;
  readonly #path: PathOps;

  constructor(private readonly ports: ProjectSetPorts) {
    const platform = ports.platform ?? DEFAULT_PATH_PLATFORM;
    this.#platform = platform;
    this.#path = pathOpsFor(platform);
  }

  /** The projects in the order they opened. */
  projects(): readonly ProjectState[] {
    return [...this.#projects.values()];
  }

  /** The projects that wait for a flush. */
  dirtyProjects(): readonly ProjectState[] {
    return this.projects().filter((p) => p.dirty);
  }

  /** The open overlay for a project-relative path, even under a nested root. */
  openDocumentAt(
    project: ProjectState,
    path: string,
  ): Readonly<OpenDocument> | undefined {
    const local = project.open.get(path);
    if (local !== undefined) return local;
    const uri = pathToUri(joinPath(project.root, path), project.platform);
    if (uri === undefined) return undefined;
    const found = this.#documents.get(uri);
    return found?.project.open.get(found.path);
  }

  /**
   * The project and path of a document, without a flush. An open document is
   * found by URI. Any other `file:` URI is found by the roots of the known
   * projects (the longest root wins).
   */
  lookup(uri: string): DocumentRef | undefined {
    const open = this.#documents.get(canonicalUri(uri, this.#platform));
    if (open !== undefined) return open;
    const absolute = uriToPath(uri, this.#platform);
    if (absolute === undefined) return undefined;
    let best: DocumentRef | undefined;
    for (const project of this.#projects.values()) {
      const path = sourcePathUnder(project.root, absolute, this.#path);
      if (path === undefined) continue;
      if (
        best === undefined || project.root.length > best.project.root.length
      ) {
        best = { project, path };
      }
    }
    return best;
  }

  /**
   * The helper for every request handler: finds the document's project and
   * flushes it first when it is dirty, so that the request never reads an old
   * revision. Returns undefined when the document has no project.
   */
  forRequest(uri: string): DocumentRef | undefined {
    const found = this.lookup(uri);
    if (found !== undefined) this.flush(found.project);
    return found;
  }

  /** Flushes every dirty project, in the order they opened. */
  flushDirty(): void {
    for (const project of this.dirtyProjects()) this.flush(project);
  }

  // ---- Notifications ------------------------------------------------------

  didOpen(params: DidOpenParams): void {
    const { uri, version, text } = params.textDocument;
    const key = canonicalUri(uri, this.#platform);
    const previous = this.#documents.get(key);
    if (previous !== undefined) {
      // A repeated open replaces the document.
      previous.project.open.delete(previous.path);
      previous.project.publishedVersions.delete(previous.path);
      this.#documents.delete(key);
    }
    this.#orphans.delete(key);
    const found = this.#discover(uri);
    if (found === undefined) {
      this.#orphans.set(key, { uri, version, text });
      if (!this.#logged.has(key)) {
        this.#logged.add(key);
        this.ports.log(
          3,
          `${uri} is not in an Effektive project; it gets no diagnostics`,
        );
      }
      return;
    }
    this.#attach(found, uri, version, text);
  }

  didChange(params: DidChangeParams): void {
    const { uri } = params.textDocument;
    const key = canonicalUri(uri, this.#platform);
    const found = this.#documents.get(key);
    if (found === undefined) {
      const orphan = this.#orphans.get(key);
      if (orphan === undefined) {
        this.ports.stderr(`didChange for a document that is not open: ${uri}`);
      } else {
        this.#applyChange(orphan, params);
      }
      return;
    }
    const document = found.project.open.get(found.path);
    if (document === undefined) return;
    if (this.#applyChange(document, params)) found.project.dirty = true;
  }

  /** Opens a document in its project and marks the project dirty. */
  #attach(
    found: DocumentRef,
    uri: string,
    version: number,
    text: string,
  ): void {
    const { project, path } = found;
    const key = canonicalUri(uri, this.#platform);
    project.open.set(path, { uri, version, text });
    project.publishedVersions.delete(path);
    project.dirty = true;
    this.#documents.set(key, found);
    this.#logged.delete(key);
  }

  /**
   * Closes a document in its project and marks the project dirty. The watcher
   * ignores an open document, so a save while it was open never reached `disk`.
   * Read the file again.
   */
  #detach({ project, path }: DocumentRef): void {
    project.open.delete(path);
    project.publishedVersions.delete(path);
    const disk = new Map(project.disk);
    this.#reread(project.root, path, disk);
    project.disk = disk;
    project.dirty = true;
  }

  /** Applies a change to an open document. Returns false for a stale version. */
  #applyChange(document: OpenDocument, params: DidChangeParams): boolean {
    const { uri, version } = params.textDocument;
    if (version <= document.version) {
      this.ports.stderr(`ignored stale document version ${version} for ${uri}`);
      return false;
    }
    document.text = applyContentChanges(
      document.text,
      params.contentChanges,
    );
    document.version = version;
    return true;
  }

  didClose(uri: string): void {
    const key = canonicalUri(uri, this.#platform);
    const found = this.#documents.get(key);
    if (found === undefined) {
      if (!this.#orphans.delete(key)) {
        this.ports.stderr(`didClose for a document that is not open: ${uri}`);
      }
      return;
    }
    this.#documents.delete(key);
    this.#detach(found);
    // A project without `effektive.json` dies with its last open document.
    this.#forgetCleared(this.#removeDeadProjects());
  }

  /** Updates one disk entry. A missing file removes the entry. */
  #reread(root: string, path: string, disk: Map<string, string>): void {
    const absolute = joinPath(root, path);
    const read = this.ports.fs.readText(absolute);
    if (read.ok) disk.set(path, read.value);
    else if (read.error.tag === "not-found") disk.delete(path);
    else this.ports.stderr(`cannot read ${absolute}: ${read.error.message}`);
  }

  /**
   * Watched-file events. An event counts when its path lies under a known
   * project root, passes `isWorkspaceInput`, and is not an open document. An event
   * for any `effektive.json` also binds the open documents to their projects
   * again, including the documents that had no project. It then removes dead
   * projects and clears the lists for files that a project no longer owns.
   */
  didChangeWatchedFiles(events: readonly FileEvent[]): void {
    const configEvents = new Map<string, number>();
    // Copy each disk snapshot once. A save session can still hold the old map.
    const disks = new Map<ProjectState, Map<string, string>>();
    for (const event of events) {
      const absolute = uriToPath(event.uri, this.#platform);
      if (absolute === undefined) continue;
      if (this.#path.basename(absolute) === CONFIG_FILE) {
        configEvents.set(absolute, event.type);
      }
      for (const project of this.#projects.values()) {
        const path = sourcePathUnder(project.root, absolute, this.#path);
        if (path === undefined) continue;
        if (project.open.has(path)) continue;
        let disk = disks.get(project);
        if (disk === undefined) {
          disk = new Map(project.disk);
          disks.set(project, disk);
        }
        if (event.type === FileChangeType.Deleted) {
          disk.delete(path);
        } else {
          this.#reread(project.root, path, disk);
        }
      }
    }
    for (const [project, disk] of disks) {
      project.disk = disk;
      project.dirty = true;
    }
    if (configEvents.size > 0) {
      this.#rebind();
      this.#forgetCleared([
        ...this.#removeDeadProjects(),
        ...this.#releaseUnowned(),
      ]);
    }
    // The client sends no `didSave` for `effektive.json`, so each project
    // whose own `effektive.json` changed gets a save round. A deleted config
    // gets no round.
    for (const project of [...this.#projects.values()]) {
      const changed = [...configEvents].some(([absolute, type]) =>
        type !== FileChangeType.Deleted &&
        sourcePathUnder(project.root, absolute, this.#path) === CONFIG_FILE
      );
      if (
        changed &&
        this.ports.fs.kind(this.#path.join(project.root, CONFIG_FILE)) ===
          "file"
      ) {
        this.saveRound(project);
      }
    }
  }

  /**
   * Finds the project of each open document again, and moves a document whose
   * project changed. A document without a project joins the project that it
   * now finds, with its unsaved text.
   */
  #rebind(): void {
    for (const old of [...this.#documents.values()]) {
      const document = old.project.open.get(old.path);
      if (document === undefined) continue;
      const found = this.#discover(document.uri);
      if (found === undefined || found.project === old.project) continue;
      this.#detach(old);
      this.#attach(found, document.uri, document.version, document.text);
    }
    for (const [key, { uri, version, text }] of [...this.#orphans]) {
      const found = this.#discover(uri);
      if (found === undefined) continue;
      this.#attach(found, uri, version, text);
      this.#orphans.delete(key);
    }
  }

  /**
   * Removes each project that has no `effektive.json` and no open document.
   * The set clears the lists that the project published, and returns the
   * cleared URIs.
   */
  #removeDeadProjects(): string[] {
    const hasDocument = new Set<ProjectState>();
    for (const { project } of this.#documents.values()) {
      hasDocument.add(project);
    }
    const cleared: string[] = [];
    for (const [root, project] of [...this.#projects]) {
      if (hasDocument.has(project)) continue;
      const config = this.#path.join(root, CONFIG_FILE);
      if (this.ports.fs.kind(config) === "file") continue;
      this.#projects.delete(root);
      for (const key of [...this.#logged]) {
        const absolute = uriToPath(key, this.#platform);
        if (
          absolute !== undefined && isUnderRoot(root, absolute, this.#platform)
        ) {
          this.#logged.delete(key);
        }
      }
      for (const entry of project.published.values()) {
        this.ports.publish({ uri: entry.uri, diagnostics: [] });
        cleared.push(entry.uri);
      }
      this.ports.removed(root);
    }
    return cleared;
  }

  /**
   * Clears each non-empty list that a project published for a file that it no
   * longer owns, and returns the cleared URIs. A nested `effektive.json` that
   * appears takes the ownership of its files from the outer project.
   */
  #releaseUnowned(): string[] {
    const cleared: string[] = [];
    for (const project of this.#projects.values()) {
      for (const [path, entry] of [...project.published]) {
        if (ownedByRoot(this.ports.fs, project.root, path)) continue;
        project.published.delete(path);
        this.ports.publish({ uri: entry.uri, diagnostics: [] });
        cleared.push(entry.uri);
      }
    }
    return cleared;
  }

  /**
   * Makes each project that covers a cleared URI forget its list for the file
   * and become dirty, also when it has no list. The next flush then publishes
   * the list of the project that owns the file.
   */
  #forgetCleared(uris: readonly string[]): void {
    for (const uri of uris) {
      const absolute = uriToPath(uri, this.#platform);
      if (absolute === undefined) continue;
      for (const project of this.#projects.values()) {
        const path = sourcePathUnder(project.root, absolute, this.#path);
        if (path === undefined) continue;
        project.published.delete(path);
        project.dirty = true;
      }
    }
  }

  /**
   * One save round: reads the workspace from disk,
   * brings the disk program up to date, removes the outputs of deleted
   * modules, and writes the outputs of every writable module that the project
   * owns. Does nothing when `writeOnSave` is false.
   */
  saveRound(project: ProjectState): void {
    if (!this.ports.writeOnSave()) return;
    const { fs, log } = this.ports;
    const session = project.diskSession ??= {
      disk: new DiskProgram(project.root),
      outputs: new TypeScriptOutputs(),
      last: undefined,
      modules: [],
      heldReasons: new Map(),
    };
    const { disk, outputs } = session;
    const read = disk.read(fs);
    if (!read.ok) {
      log(1, `cannot read the project ${project.root}: ${read.error}`);
      return;
    }
    const workspace = read.value.files;
    const sameTexts = project.disk.size === workspace.size &&
      [...project.disk].every(([path, text]) => workspace.get(path) === text);
    if (!sameTexts) {
      // The overlay program must see the new disk text at the next flush.
      project.disk = workspace;
      project.dirty = true;
    }
    if (
      session.last === undefined || read.value.set.size > 0 ||
      read.value.remove.length > 0
    ) {
      // A thrown update must leave the next save eligible to retry.
      session.last = undefined;
      session.last = disk.update(read.value);
    }
    const updated = session.last;
    if (!updated.ok) {
      log(1, describeConfigError(updated.error));
      return;
    }
    const revision = updated.value;
    const owns = (name: string): boolean => ownedByRoot(fs, project.root, name);

    const round = runSaveRound({
      fs,
      root: project.root,
      revision,
      outputs,
      previous: session.modules,
      removal: "retry",
      owns,
    });
    for (const { removed, notes } of round.removals) {
      for (const path of removed) log(4, `removed ${path}`);
      for (const note of notes) log(1, note);
    }
    session.modules = round.modules;

    for (const path of round.outputs.written) log(4, `wrote ${path}`);
    for (const note of round.outputs.notes) log(1, note);

    const held = new Set<string>();
    for (const [name, why] of round.held) {
      if (!owns(name)) continue;
      held.add(name);
      let reason: string;
      switch (why.tag) {
        case "diagnostics":
          reason = `${name} is not written: it has ${why.count} diagnostics`;
          break;
        case "import":
          reason =
            `${name} is not written: it imports ${why.target}, which is not written`;
          break;
        case "lowering":
          reason = `${name} is not written: it cannot be lowered`;
          break;
      }
      if (session.heldReasons.get(name) === reason) continue;
      session.heldReasons.set(name, reason);
      log(3, reason);
    }
    for (const name of [...session.heldReasons.keys()]) {
      if (!held.has(name)) session.heldReasons.delete(name);
    }
  }

  /** Finds or opens the project of a document. */
  #discover(uri: string): DocumentRef | undefined {
    const absolute = uriToPath(uri, this.#platform);
    if (absolute === undefined) return undefined;
    const fs = this.ports.fs;
    let dir = this.#path.dirname(absolute);
    for (;;) {
      if (fs.kind(this.#path.join(dir, CONFIG_FILE)) === "file") break;
      const parent = this.#path.dirname(dir);
      if (parent === dir) return undefined;
      dir = parent;
    }
    const path = sourcePathUnder(dir, absolute, this.#path);
    if (path === undefined) return undefined;
    let project = this.#projects.get(dir);
    if (project === undefined) {
      project = new ProjectState(dir, this.#platform);
      const read = readWorkspace(fs, dir);
      if (read.ok) project.disk = read.value;
      else {
        this.ports.log(1, `cannot read the project ${dir}: ${read.error}`);
      }
      this.#projects.set(dir, project);
    }
    return { project, path };
  }

  // ---- Flush and publish --------------------------------------------------

  /**
   * Gives the program the difference between the wanted texts and its current
   * texts, then publishes. A flush with no text difference starts no revision.
   * It still publishes an open document that was opened or changed in version.
   */
  flush(project: ProjectState): void {
    if (!project.dirty) return;
    project.dirty = false;
    const wanted = project.wanted();
    const { set, remove } = diffFiles(project.current, wanted);
    if (project.started && set.size === 0 && remove.length === 0) {
      this.#publish(project, wanted);
      return;
    }
    const updated = project.program.update({ set, remove });
    project.current = wanted;
    project.recordUpdate(updated);
    this.#publish(project, wanted);
    if (updated.ok) this.ports.flushed(project, updated.value);
  }

  /**
   * Publishes the lists of one project. A closed file is published only when
   * the project owns it: a nested project publishes its own files.
   */
  #publish(project: ProjectState, wanted: ReadonlyMap<string, string>): void {
    const error = project.configError;
    if (error !== undefined) {
      // Other files keep the diagnostics that they have.
      const origin = { line: 0, character: 0 };
      const openConfig = project.open.get(CONFIG_FILE);
      const list: readonly Diagnostic[] = [{
        range: { start: origin, end: origin },
        severity: 1,
        code: "config",
        source: "effektive",
        message: describeConfigError(error),
      }];
      if (openConfig === undefined) {
        this.#publishList(project, CONFIG_FILE, list);
      } else {
        this.#publishList(project, CONFIG_FILE, list, {
          uri: openConfig.uri,
          version: openConfig.version,
          force: project.publishedVersions.get(CONFIG_FILE) !==
            openConfig.version,
        });
      }
      return;
    }
    const revision = project.lastGood;
    if (revision === undefined) return;
    const used = revision.sourceTexts();
    const groups = groupDiagnostics(
      revision.diagnostics,
      (path) => project.uriFor(path),
      (path) => used.get(path) ?? wanted.get(path) ?? "",
    );
    const listOf = (path: string): Diagnostic[] => groups.get(path) ?? [];
    const openDocuments = [...project.open].sort(([a], [b]) =>
      compareText(a, b)
    );
    for (const [path, document] of openDocuments) {
      const newVersion = project.publishedVersions.get(path) !==
        document.version;
      this.#publishList(
        project,
        path,
        listOf(path),
        { uri: document.uri, version: document.version, force: newVersion },
      );
    }
    const closed = new Set([...groups.keys(), ...project.published.keys()]);
    for (const path of [...closed].sort(compareText)) {
      if (project.open.has(path)) continue;
      if (!ownedByRoot(this.ports.fs, project.root, path)) continue;
      this.#publishList(project, path, listOf(path));
    }
  }

  /**
   * Publishes one list when `open.force` is set or when it differs from the list
   * last published for the path. An open document passes its own URI, version,
   * and `force`. A closed file gets a URI from its previous publish or path and
   * no version. An empty list removes its entry from `published` after sending.
   */
  #publishList(
    project: ProjectState,
    path: string,
    list: readonly Diagnostic[],
    open?: {
      readonly uri: string;
      readonly version: number;
      readonly force: boolean;
    },
  ): void {
    const json = JSON.stringify(list);
    const previous = project.published.get(path);
    if (open?.force !== true && json === (previous?.json ?? "[]")) return;
    const uri = open?.uri ?? previous?.uri ??
      pathToUri(joinPath(project.root, path), this.#platform);
    if (uri === undefined) return;
    if (list.length === 0) project.published.delete(path);
    else project.published.set(path, { uri, json });
    if (open === undefined) {
      this.ports.publish({ uri, diagnostics: list });
      return;
    }
    project.publishedVersions.set(path, open.version);
    this.ports.publish({ uri, version: open.version, diagnostics: list });
  }
}
