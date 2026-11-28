// @light-fp adapter
// Generators for paths, module names, import graphs, and file trees, and a
// link-aware memory file system. The memory file system follows the `HostFs`
// contract of the real file system: it has directory links, empty directories,
// and the failures that a real file system gives for a file where a directory
// must be. `tests/paths_property_slow_test.ts` compares it with `denoFs` in a
// temporary directory. A test that needs a failing write, as `memoryFs` offers,
// passes an `unwritable` set.

import type { DirectoryEntry, HostFs } from "../../src/host/io.ts";
import type { FileFailure } from "../../src/host/ports.ts";
import { memoryFs } from "../../src/host/memory_io.ts";
import { relativeSpecifier } from "../../src/core/paths.ts";
import type { ReadError, Result } from "../../src/core/mod.ts";
import {
  type Digraph,
  type Random,
  randomBelow,
  randomBetween,
  randomChance,
  randomDigraph,
  randomPick,
} from "./random_values.ts";

/** A project as a map from a root-relative path to its text. */
export type ProjectFiles = Map<string, string>;

const PLAIN_SEGMENTS: readonly string[] = ["a", "b", "c", "dd", "x1", "m_n"];
const DOTTED_SEGMENTS: readonly string[] = [".", "..", ""];

/** One plain path segment, as a directory name. */
export function randomSegment(random: Random): string {
  return randomPick(random, PLAIN_SEGMENTS);
}

/**
 * A path string that mixes `.`, `..`, empty, and plain segments. It joins the
 * segments with `/` and now and then with `\`, and it can start with `/`.
 */
export function randomDottedPath(random: Random): string {
  const count = randomBetween(random, 1, 6);
  const segments = Array.from(
    { length: count },
    () =>
      randomChance(random, 0.35)
        ? randomPick(random, DOTTED_SEGMENTS)
        : randomSegment(random),
  );
  const separator = randomChance(random, 0.05) ? "\\" : "/";
  const lead = randomChance(random, 0.05) ? "/" : "";
  return lead + segments.join(separator);
}

const NAME_CHARACTERS: readonly string[] = [
  "a",
  "b",
  "Z",
  "7",
  "_",
  "-",
  ".",
  " ",
  "é",
];

/** A module name: 1 to 3 segments of 1 to 4 characters, without an empty segment. */
export function randomModuleName(random: Random): string {
  const depth = randomBetween(random, 1, 3);
  return Array.from({ length: depth }, () => {
    const length = randomBetween(random, 1, 4);
    return Array.from(
      { length },
      () => randomPick(random, NAME_CHARACTERS),
    ).join("");
  }).join("/");
}

export type ImportGraphKind = "chain" | "cycle" | "dag" | "random";

export const IMPORT_GRAPH_KINDS: readonly ImportGraphKind[] = [
  "chain",
  "cycle",
  "dag",
  "random",
];

/** An import graph as adjacency lists, in the shape of one kind. */
export function randomImportGraph(
  random: Random,
  kind: ImportGraphKind,
  maxNodes: number,
): Digraph {
  const size = randomBetween(random, 1, maxNodes);
  const nodes = Array.from({ length: size }, (_, node) => node);
  switch (kind) {
    case "chain":
      return nodes.map((node) => node + 1 < size ? [node + 1] : []);
    case "cycle":
      return nodes.map((node) => [(node + 1) % size]);
    case "dag":
      return nodes.map((node) =>
        nodes.filter((other) => other > node && randomChance(random, 0.4))
      );
    case "random":
      return randomDigraph(random, maxNodes);
  }
}

/** A distinct root-relative `.eff` path for each node, in random directories. */
export function randomNodePaths(random: Random, count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const depth = randomBelow(random, 4);
    const directories = Array.from(
      { length: depth },
      () => randomPick(random, ["a", "b", "c"]),
    );
    return [...directories, `m${index}.eff`].join("/");
  });
}

/** The name that a node exports. */
export function nodeExport(node: number): string {
  return `v${node}`;
}

/**
 * The project file map of an import graph: `effektive.json`, and for each node
 * one file that exports `v<node>` and imports each target by its relative
 * specifier.
 */
export function importGraphFiles(
  graph: Digraph,
  paths: readonly string[],
): ProjectFiles {
  const files: ProjectFiles = new Map([["effektive.json", "{}"]]);
  graph.forEach((targets, node) => {
    const imports = targets.map((target) =>
      `import { ${nodeExport(target)} } from ${
        JSON.stringify(relativeSpecifier(paths[node], paths[target]))
      }\n`
    );
    files.set(
      paths[node],
      `${imports.join("")}export const ${nodeExport(node)} = ${node}\n`,
    );
  });
  return files;
}

/** Files, empty directories, and links to directories, all root-relative. */
export type FileTree = {
  readonly files: ReadonlyMap<string, string>;
  readonly directories: ReadonlySet<string>;
  /** A link path and the directory path that it points to. */
  readonly links: ReadonlyMap<string, string>;
};

const TREE_SEGMENTS: readonly string[] = ["d0", "d1", "d2", "f0.eff", "f1.eff"];
const LINK_NAMES: readonly string[] = ["l0", "l1"];
const OPERATION_SEGMENTS: readonly string[] = [
  ...TREE_SEGMENTS,
  ...LINK_NAMES,
];

function ancestorsOf(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

/** A tree of up to six files, up to two empty directories, and up to two links. */
export function randomFileTree(random: Random): FileTree {
  const files = new Map<string, string>();
  const directories = new Set<string>();
  const blocked = (path: string): boolean =>
    files.has(path) || directories.has(path) ||
    ancestorsOf(path).some((a) => files.has(a)) ||
    [...files.keys(), ...directories].some((p) => p.startsWith(`${path}/`));
  const addPath = (path: string, isFile: boolean): void => {
    if (blocked(path)) return;
    ancestorsOf(path).forEach((a) => directories.add(a));
    if (isFile) files.set(path, `text ${files.size}`);
    else directories.add(path);
  };
  const fileCount = randomBelow(random, 7);
  for (let i = 0; i < fileCount; i++) {
    addPath(randomOperationPath(random, TREE_SEGMENTS, 3), true);
  }
  const emptyCount = randomBelow(random, 3);
  for (let i = 0; i < emptyCount; i++) {
    addPath(randomOperationPath(random, TREE_SEGMENTS, 3), false);
  }
  const links = new Map<string, string>();
  const targets = [...directories];
  LINK_NAMES.forEach((name) => {
    if (targets.length === 0 || !randomChance(random, 0.7)) return;
    const parents = ["", ...directories];
    const parent = randomPick(random, parents);
    const path = parent === "" ? name : `${parent}/${name}`;
    if (files.has(path) || directories.has(path) || links.has(path)) return;
    links.set(path, randomPick(random, targets));
  });
  return { files, directories, links };
}

function randomOperationPath(
  random: Random,
  segments: readonly string[],
  maxDepth: number,
): string {
  const depth = randomBetween(random, 1, maxDepth);
  return Array.from({ length: depth }, () => randomPick(random, segments))
    .join("/");
}

/** One call of the `HostFs` contract. */
export type FsOperation =
  | { readonly tag: "readText"; readonly path: string }
  | {
    readonly tag: "writeText";
    readonly path: string;
    readonly text: string;
  }
  | { readonly tag: "remove"; readonly path: string }
  | { readonly tag: "entryKind"; readonly path: string }
  | { readonly tag: "kind"; readonly path: string }
  | { readonly tag: "list"; readonly path: string }
  | { readonly tag: "absolute"; readonly path: string };

const OPERATION_TAGS: readonly FsOperation["tag"][] = [
  "readText",
  "writeText",
  "remove",
  "entryKind",
  "kind",
  "list",
  "absolute",
];

/** The paths of a tree, and the paths of its entries through each link. */
function treePaths(tree: FileTree): string[] {
  const own = [...tree.files.keys(), ...tree.directories, ...tree.links.keys()];
  const through = [...tree.links].flatMap(([link, target]) =>
    own.filter((path) => path.startsWith(`${target}/`)).map((path) =>
      `${link}${path.slice(target.length)}`
    )
  );
  return [...own, ...through, ...tree.links.keys()];
}

/**
 * A sequence of operations. Most paths come from the tree, through links as
 * well, and some get one more segment. The rest are random paths of 1 to 3
 * segments, with the link names.
 */
export function randomFsOperations(
  random: Random,
  count: number,
  tree: FileTree,
): FsOperation[] {
  const known = treePaths(tree);
  return Array.from({ length: count }, (_, index): FsOperation => {
    const tag = randomPick(random, OPERATION_TAGS);
    const path = known.length > 0 && randomChance(random, 0.7)
      ? randomChance(random, 0.2)
        ? `${randomPick(random, known)}/${randomPick(random, TREE_SEGMENTS)}`
        : randomPick(random, known)
      : randomOperationPath(random, OPERATION_SEGMENTS, 3);
    return tag === "writeText"
      ? { tag, path, text: `written ${index}` }
      : { tag, path };
  });
}

type Located =
  | { readonly tag: "at"; readonly path: string }
  | { readonly tag: "missing" }
  | { readonly tag: "not-directory" };

const LINK_DEPTH_LIMIT = 40;

/**
 * A memory file system with the behavior of the real one. It resolves links in
 * each directory part of a path, and in the last part of the operations that
 * follow links. A directory outlives the removal of its last file. A write
 * into a path with a file as parent fails. `tree` seeds the contents.
 */
export function linkedMemoryFs(
  tree: FileTree,
  unwritable: ReadonlySet<string> = new Set(),
): HostFs {
  const files = new Map(tree.files);
  const directories = new Set(tree.directories);
  const links = new Map(tree.links);
  const store = memoryFs(files, unwritable);
  const isDirectory = (path: string): boolean =>
    path === "" || directories.has(path);

  const locate = (
    path: string,
    followLast: boolean,
    depth: number,
    create = false,
  ): Located => {
    if (depth > LINK_DEPTH_LIMIT) return { tag: "missing" };
    const parts = path.split("/");
    let current = "";
    for (let index = 0; index < parts.length; index++) {
      const isLast = index === parts.length - 1;
      current = current === "" ? parts[index] : `${current}/${parts[index]}`;
      const target = links.get(current);
      if (target !== undefined && (!isLast || followLast)) {
        const followed = locate(target, true, depth + 1);
        if (followed.tag !== "at") return followed;
        current = followed.path;
      }
      if (isLast) return { tag: "at", path: current };
      if (files.has(current)) return { tag: "not-directory" };
      if (!isDirectory(current)) {
        if (!create) return { tag: "missing" };
        if (target !== undefined) return { tag: "not-directory" };
        return {
          tag: "at",
          path: [current, ...parts.slice(index + 1)].join("/"),
        };
      }
    }
    return { tag: "at", path: current };
  };

  const children = (directory: string): string[] => {
    const prefix = directory === "" ? "" : `${directory}/`;
    const paths = [...files.keys(), ...directories, ...links.keys()];
    return paths.filter((p) =>
      p.startsWith(prefix) && p.length > prefix.length &&
      !p.slice(prefix.length).includes("/")
    );
  };

  const kind = (path: string): "file" | "directory" | "missing" => {
    const found = locate(path, true, 0);
    if (found.tag !== "at") return "missing";
    if (files.has(found.path)) return "file";
    return isDirectory(found.path) ? "directory" : "missing";
  };

  const failure = (message: string): Result<never, FileFailure> => ({
    ok: false,
    error: { message },
  });

  return {
    readText(path): Result<string, ReadError> {
      const found = locate(path, true, 0);
      if (found.tag === "at" && isDirectory(found.path)) {
        return {
          ok: false,
          error: { tag: "unreadable", path, message: "is a directory" },
        };
      }
      if (found.tag === "not-directory") {
        return {
          ok: false,
          error: { tag: "unreadable", path, message: "not a directory" },
        };
      }
      if (found.tag === "missing") {
        return { ok: false, error: { tag: "not-found", path } };
      }
      return store.readText(found.path);
    },
    writeText(path, text): Result<undefined, FileFailure> {
      const found = locate(path, false, 0, true);
      if (found.tag !== "at") return failure("no parent directory");
      let target = found.path;
      if (links.has(target)) {
        const followed = locate(target, true, 0);
        if (followed.tag === "at" && isDirectory(followed.path)) {
          return failure("is a directory");
        }
        if (followed.tag === "at" && files.has(followed.path)) {
          target = followed.path;
        } else links.delete(target);
      }
      if (isDirectory(target)) return failure("is a directory");
      const written = store.writeText(target, text);
      if (written.ok) {
        ancestorsOf(target).forEach((a) => directories.add(a));
      }
      return written;
    },
    remove(path): Result<undefined, FileFailure> {
      const found = locate(path, false, 0);
      if (found.tag === "not-directory") return failure("not a directory");
      if (found.tag === "missing") return { ok: true, value: undefined };
      if (links.delete(found.path)) return { ok: true, value: undefined };
      if (files.has(found.path)) return store.remove(found.path);
      if (isDirectory(found.path)) {
        if (children(found.path).length > 0) {
          return failure("directory not empty");
        }
        directories.delete(found.path);
      }
      return { ok: true, value: undefined };
    },
    entryKind(path) {
      const found = locate(path, false, 0);
      if (found.tag === "not-directory") return failure("not a directory");
      if (found.tag === "missing") return { ok: true, value: "missing" };
      if (links.has(found.path)) return { ok: true, value: "symlink" };
      const exists = files.has(found.path) || isDirectory(found.path);
      return { ok: true, value: exists ? "other" : "missing" };
    },
    kind,
    list(path): Result<readonly DirectoryEntry[], FileFailure> {
      const found = locate(path, true, 0);
      if (found.tag !== "at" || !isDirectory(found.path)) {
        return failure("cannot list");
      }
      return {
        ok: true,
        value: children(found.path).map((child) => ({
          name: child.slice(child.lastIndexOf("/") + 1),
          isDirectory: links.has(child)
            ? kind(child) === "directory"
            : directories.has(child),
        })),
      };
    },
    absolute(path): string {
      const found = locate(path, true, 0);
      const exists = found.tag === "at" &&
        (files.has(found.path) || isDirectory(found.path));
      if (found.tag !== "at" || !exists) throw new Error("not found");
      return `/mem${found.path === "" ? "" : `/${found.path}`}`;
    },
  };
}

/** Writes a tree into an existing real directory, with the links as symbolic links. */
export function materializeTree(
  fs: HostFs,
  tree: FileTree,
  root: string,
): void {
  [...tree.directories].forEach((d) =>
    Deno.mkdirSync(`${root}/${d}`, { recursive: true })
  );
  tree.files.forEach((text, path) => fs.writeText(`${root}/${path}`, text));
  tree.links.forEach((target, path) =>
    Deno.symlinkSync(`${root}/${target}`, `${root}/${path}`)
  );
}

/** What a file system returns for an operation, as plain data. */
export type FsOutcome =
  | { readonly tag: "ok"; readonly value: unknown }
  | { readonly tag: "failed"; readonly detail: string };

/**
 * Runs one operation. `base` is the prefix of each path in `fs`, and `strip` is
 * what `absolute` prints before the root-relative part. A failure keeps its
 * tag only, because a message names the real path.
 */
export function applyFsOperation(
  fs: HostFs,
  operation: FsOperation,
  base: string,
  strip: string,
): FsOutcome {
  const path = base === "" ? operation.path : `${base}/${operation.path}`;
  const ok = (value: unknown): FsOutcome => ({ tag: "ok", value });
  const failed = (detail: string): FsOutcome => ({ tag: "failed", detail });
  switch (operation.tag) {
    case "readText": {
      const read = fs.readText(path);
      return read.ok ? ok(read.value) : failed(read.error.tag);
    }
    case "writeText": {
      const written = fs.writeText(path, operation.text);
      return written.ok ? ok(undefined) : failed("write");
    }
    case "remove": {
      const removed = fs.remove(path);
      return removed.ok ? ok(undefined) : failed("remove");
    }
    case "entryKind": {
      const entry = fs.entryKind(path);
      return entry.ok ? ok(entry.value) : failed("entryKind");
    }
    case "kind":
      return ok(fs.kind(path));
    case "list": {
      const listed = fs.list(path);
      if (!listed.ok) return failed("list");
      return ok(
        listed.value.map((e) => `${e.name}${e.isDirectory ? "/" : ""}`).sort(),
      );
    }
    case "absolute":
      try {
        return ok(fs.absolute(path).slice(strip.length));
      } catch {
        return failed("absolute");
      }
  }
}
