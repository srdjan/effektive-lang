// Property tests of path containment in the host, the language server, and the
// playground build. Four laws, each tested on seeds and not proved. Each law
// compares the code with a segment-wise model: a path is a platform, a prefix
// (a drive or a share on Windows), and a list of segments, and one path lies
// inside another when the prefix is equal and the segment list starts with the
// segment list of the other.
//
// L1: `containedProjectPath` accepts a link target exactly when every resolved
//     component lies inside the resolved root, and a relative path with a
//     backslash, an empty, `.`, or `..` segment gives its own error. A
//     `ProjectSet` finds the project of a document URI, by its roots and by the
//     nearest `effektive.json`, exactly as the model says. `isUnderRoot` equals
//     the model, and `canonicalUri` gives one key for each spelling of a file
//     URI. `unsafeLocation` is true exactly when the output directory contains
//     the root or lies inside the root outside `playground/dist`.
// L3: `relativeWatchPaths` returns the root-relative `/` paths of the input
//     paths that lie strictly under the root and that name a workspace input
//     or a target file, in input order, for `\` and `/` separators.
// L4: `isTargetPath` and `isWorkspaceInput` agree with a table of leaf names,
//     and are never both true.
//
// L2 (symbolic links in a temporary directory) is in
// `tests/containment_property_slow_test.ts`.
//
// A POSIX path keeps a backslash as a part of a segment. A Windows path splits
// on `\`. The model and the generators use lower case names only, because the
// Windows path functions compare case-insensitively and the host code does not.

import { assert, assertEquals } from "@std/assert";
import * as posixPath from "@std/path/posix";
import * as windowsPath from "@std/path/windows";
import { makeRandom } from "../scripts/lib.ts";
import { unsafeLocation } from "../playground/build.ts";
import type { Result } from "../src/core/frontend.ts";
import type { FileFailure } from "../src/host/ports.ts";
import { relativeWatchPaths } from "../src/host/deno_io.ts";
import {
  containedProjectPath,
  isTargetPath,
  isWorkspaceInput,
} from "../src/host/workspace.ts";
import { pathToUri, uriToPath } from "../src/lsp/positions.ts";
import type { PathPlatform } from "../src/lsp/positions.ts";
import { canonicalUri, isUnderRoot, ProjectSet } from "../src/lsp/projects.ts";
import { memoryIo } from "./cli_helpers.ts";
import { randomSegment } from "./support/file_trees.ts";
import {
  type Random,
  randomBelow,
  randomBetween,
  randomChance,
  randomPick,
} from "./support/random_values.ts";

const SEEDS = [11, 12, 13, 14, 15, 16, 17, 18] as const;

interface NativePath {
  readonly platform: PathPlatform;
  /** A drive or a share on Windows, else empty. */
  readonly prefix: string;
  readonly segments: readonly string[];
}

const SEPARATOR: Readonly<Record<PathPlatform, string>> = {
  posix: "/",
  windows: "\\",
};

const WINDOWS_PREFIXES = ["C:", "D:", "\\\\srv\\sh", "\\\\srv\\sh2"] as const;
const ROOT_NAMES = ["app", "app-x", "app2", "w", "sub", "a"] as const;

function render(path: NativePath): string {
  const separator = SEPARATOR[path.platform];
  return path.prefix + separator + path.segments.join(separator);
}

function startsWith(
  list: readonly string[],
  start: readonly string[],
): boolean {
  return start.length <= list.length &&
    start.every((item, index) => item === list[index]);
}

/** True when `path` equals `root` or lies inside it. */
function contains(root: NativePath, path: NativePath): boolean {
  return root.platform === path.platform && root.prefix === path.prefix &&
    startsWith(path.segments, root.segments);
}

function randomPlatform(random: Random): PathPlatform {
  return randomChance(random, 0.5) ? "windows" : "posix";
}

function randomRoot(random: Random, platform: PathPlatform): NativePath {
  const prefix = platform === "windows"
    ? randomPick(random, WINDOWS_PREFIXES)
    : "";
  const depth = randomChance(random, 0.1) ? 0 : randomBetween(random, 1, 3);
  const segments = Array.from(
    { length: depth },
    () => randomPick(random, ROOT_NAMES),
  );
  return { platform, prefix, segments };
}

function randomTail(random: Random, platform: PathPlatform): string[] {
  const count = randomBetween(random, 1, 3);
  return Array.from({ length: count }, () => {
    if (randomChance(random, 0.1)) {
      return randomPick(random, [".h", "node_modules"]);
    }
    if (platform === "posix" && randomChance(random, 0.1)) return "x\\y";
    return randomSegment(random);
  });
}

type Relation =
  | "equal"
  | "inside"
  | "sibling-dash"
  | "sibling-digit"
  | "sibling-backslash"
  | "parent"
  | "other-prefix"
  | "unrelated";

const RELATIONS: readonly Relation[] = [
  "equal",
  "inside",
  "inside",
  "sibling-dash",
  "sibling-digit",
  "sibling-backslash",
  "parent",
  "other-prefix",
  "unrelated",
];

/** A path with a drawn relation to `root`. The model decides the real relation. */
function randomRelated(random: Random, root: NativePath): NativePath {
  const { platform, prefix, segments } = root;
  const last = segments.length - 1;
  const relation = randomPick(random, RELATIONS);
  const renamed = (suffix: string): NativePath => ({
    platform,
    prefix,
    segments: segments.map((s, i) => i === last ? s + suffix : s),
  });
  switch (relation) {
    case "equal":
      return root;
    case "inside":
      return {
        platform,
        prefix,
        segments: [...segments, ...randomTail(random, platform)],
      };
    case "sibling-dash":
      return last < 0 ? root : renamed("-x");
    case "sibling-digit":
      return last < 0 ? root : renamed("2");
    case "sibling-backslash":
      return last < 0 || platform === "windows" ? root : renamed("\\q");
    case "parent":
      return {
        platform,
        prefix,
        segments: segments.slice(0, randomBelow(random, segments.length + 1)),
      };
    case "other-prefix":
      return {
        platform,
        prefix: platform === "windows"
          ? randomPick(random, WINDOWS_PREFIXES)
          : prefix,
        segments: platform === "windows"
          ? segments
          : randomTail(random, platform),
      };
    case "unrelated":
      return { platform, prefix, segments: randomTail(random, platform) };
  }
}

type LeafKind = "workspace" | "target" | "none" | "config";

/** Leaf names and their kind, as literals. `effektive.json` depends on its place. */
const LEAVES: readonly (readonly [string, LeafKind])[] = [
  ["m.eff", "workspace"],
  ["p.effi", "workspace"],
  ["a.ts", "target"],
  ["b.mjs", "target"],
  ["c.tsx", "target"],
  ["d.json", "target"],
  ["e.jsonc", "target"],
  ["f.cjs", "target"],
  ["g.mts", "target"],
  ["h.jsx", "target"],
  ["deno.lock", "target"],
  ["notes.txt", "none"],
  ["x.eff.bak", "none"],
  ["t.json5", "none"],
  ["deno.lockb", "none"],
  ["effektive.json", "config"],
];

const LEAF_KIND = new Map(LEAVES);

/** The kind of a root-relative path, from the table of leaf names. */
function kindOfSegments(segments: readonly string[]): LeafKind {
  const directories = segments.slice(0, -1);
  const hidden = directories.some((d) =>
    d.startsWith(".") || d === "node_modules"
  );
  const leaf = LEAF_KIND.get(segments[segments.length - 1]);
  if (hidden || leaf === undefined) return "none";
  if (leaf !== "config") return leaf;
  return directories.length === 0 ? "workspace" : "target";
}

function randomLeaf(random: Random): string {
  return randomChance(random, 0.3) ? "m.eff" : randomPick(random, LEAVES)[0];
}

function tally(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function tallyOf(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].sort(([a], [b]) => a < b ? -1 : 1));
}

// ---- L1: containment ------------------------------------------------------

Deno.test("BP2-37.L1: containedProjectPath accepts a resolved component exactly when it lies inside the resolved root", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 24; step++) {
      const root = randomRoot(random, randomPlatform(random));
      const middle = randomRelated(random, root);
      const final = randomRelated(random, root);
      const resolved = new Map([
        ["/p", render(root)],
        ["/p/a", render(middle)],
        ["/p/a/m.eff", render(final)],
      ]);
      const base = memoryIo({ "/p/a/m.eff": "x" }).io.fs;
      const fs = { ...base, absolute: (path: string) => resolved.get(path)! };
      const inside = contains(root, middle) && contains(root, final);
      const expected: Result<string, FileFailure> = inside
        ? { ok: true, value: "/p/a/m.eff" }
        : {
          ok: false,
          error: { message: "path resolves outside the project root" },
        };
      assertEquals(
        containedProjectPath(fs, "/p", "a/m.eff"),
        expected,
        `seed ${seed} step ${step}: root ${render(root)} middle ${
          render(middle)
        } final ${render(final)}`,
      );
      tally(counts, `${root.platform} ${inside ? "inside" : "outside"}`);
    }
  }
  assertEquals(tallyOf(counts), {
    "posix inside": 21,
    "posix outside": 73,
    "windows inside": 40,
    "windows outside": 58,
  });
});

Deno.test("BP2-37.L1: containedProjectPath rejects a relative path with a backslash or an empty, dot, or dotdot segment", () => {
  const fs = memoryIo({ "/p/a/m.eff": "x" }).io.fs;
  const message = "path is not relative to the project root";
  for (
    const relative of [
      "",
      ".",
      "..",
      "a\\m.eff",
      "a//m.eff",
      "./a/m.eff",
      "../a/m.eff",
      "a/../a/m.eff",
      "/a/m.eff",
      "a/m.eff/",
    ]
  ) {
    assertEquals(
      containedProjectPath(fs, "/p", relative),
      { ok: false, error: { message } },
      JSON.stringify(relative),
    );
  }
  assertEquals(containedProjectPath(fs, "/p", "a/m.eff"), {
    ok: true,
    value: "/p/a/m.eff",
  });
});

/** A `ProjectSet` over a memory file system with an `effektive.json` in each root. */
function projectSetWithConfigs(
  platform: PathPlatform,
  roots: readonly NativePath[],
): ProjectSet {
  const ops = platform === "windows" ? windowsPath : posixPath;
  const files: Record<string, string> = {};
  for (const root of roots) {
    files[ops.join(render(root), "effektive.json")] = "{}";
  }
  return new ProjectSet({
    fs: memoryIo(files).io.fs,
    platform,
    publish: () => {},
    log: () => {},
    stderr: () => {},
    writeOnSave: () => false,
    flushed: () => {},
    removed: () => {},
  });
}

function openDocument(set: ProjectSet, uri: string): void {
  set.didOpen({
    textDocument: {
      uri,
      languageId: "effektive",
      version: 1,
      text: "export const a = 1\n",
    },
  });
}

function uriOfPath(path: NativePath): string {
  const uri = pathToUri(render(path), path.platform);
  assert(uri !== undefined, render(path));
  return uri;
}

Deno.test("BP2-37.L1: a project finds the document URIs that lie under its root", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 8; step++) {
      const platform = randomPlatform(random);
      const root = randomRoot(random, platform);
      const set = projectSetWithConfigs(platform, [root]);
      openDocument(
        set,
        uriOfPath({ ...root, segments: [...root.segments, "m.eff"] }),
      );
      assertEquals(set.projects().length, 1, `seed ${seed} step ${step}`);
      for (let probe = 0; probe < 4; probe++) {
        const directory = randomRelated(random, root);
        const leaf = randomLeaf(random);
        const segments = [...directory.segments, leaf];
        const found = set.lookup(uriOfPath({ ...directory, segments }));
        const rest = segments.slice(root.segments.length);
        const owned = contains(root, directory) &&
          kindOfSegments(rest) === "workspace";
        const label = `seed ${seed} step ${step}: root ${render(root)} file ${
          render({ ...directory, segments })
        }`;
        assertEquals(
          found === undefined
            ? undefined
            : { root: found.project.root, path: found.path },
          owned ? { root: render(root), path: rest.join("/") } : undefined,
          label,
        );
        tally(counts, `${platform} ${owned ? "found" : "not found"}`);
      }
    }
  }
  assertEquals(tallyOf(counts), {
    "posix found": 14,
    "posix not found": 86,
    "windows found": 28,
    "windows not found": 128,
  });
});

const DISCOVERY_DIRECTORIES = ["a", "b", ".h", "node_modules", "dd"] as const;

Deno.test("BP2-37.L1: discovery picks the nearest ancestor with a config and stops at the root", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 24; step++) {
      const platform = randomPlatform(random);
      const base = randomRoot(random, platform);
      const directory: NativePath = {
        ...base,
        segments: [
          ...base.segments.slice(0, 1),
          ...Array.from(
            { length: randomBetween(random, 0, 3) },
            () => randomPick(random, DISCOVERY_DIRECTORIES),
          ),
        ],
      };
      const leaf = randomLeaf(random);
      const ancestors = Array.from(
        { length: directory.segments.length + 1 },
        (_, count): NativePath => ({
          ...directory,
          segments: directory.segments.slice(0, count),
        }),
      );
      const configured = ancestors.filter(() => randomChance(random, 0.3));
      const set = projectSetWithConfigs(platform, configured);
      const file: NativePath = {
        ...directory,
        segments: [...directory.segments, leaf],
      };
      openDocument(set, uriOfPath(file));
      const found = set.lookup(uriOfPath(file));
      const nearest = configured[configured.length - 1];
      const rest = nearest === undefined
        ? []
        : file.segments.slice(nearest.segments.length);
      const kind = nearest === undefined ? "none" : kindOfSegments(rest);
      const expected = kind === "workspace"
        ? { root: render(nearest), path: rest.join("/") }
        : undefined;
      assertEquals(
        found === undefined
          ? undefined
          : { root: found.project.root, path: found.path },
        expected,
        `seed ${seed} step ${step}: file ${render(file)} configs ${
          JSON.stringify(configured.map(render))
        }`,
      );
      tally(
        counts,
        nearest === undefined
          ? "no config"
          : expected === undefined
          ? "not a source"
          : "found",
      );
    }
  }
  assertEquals(tallyOf(counts), {
    found: 47,
    "no config": 58,
    "not a source": 87,
  });
});

Deno.test("BP2-37.L1: isUnderRoot equals the segment-wise model", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 40; step++) {
      const platform = randomPlatform(random);
      const root = randomRoot(random, platform);
      const other = randomRelated(random, root);
      const expected = contains(root, other);
      assertEquals(
        isUnderRoot(render(root), render(other), platform),
        expected,
        `seed ${seed} step ${step}: root ${render(root)} path ${render(other)}`,
      );
      tally(counts, `${platform} ${expected}`);
    }
  }
  assertEquals(tallyOf(counts), {
    "posix false": 90,
    "posix true": 70,
    "windows false": 76,
    "windows true": 84,
  });
});

const SPECIAL_SEGMENTS = ["a b", "é", "x%y", "h#t", "q?r", "plain", "ü ö"];

/** A spelling of the file URI of `path` that percent-encodes every segment byte. */
function spelledUri(
  path: NativePath,
  random: Random,
  upper: boolean,
): string {
  const encoder = new TextEncoder();
  const encode = (segment: string): string =>
    [...encoder.encode(segment)].map((byte) => {
      const hex = byte.toString(16).padStart(2, "0");
      return `%${upper ? hex.toUpperCase() : hex}`;
    }).join("");
  const segments = path.segments.map((s) =>
    randomChance(random, 0.5) ? encode(s) : encodeURIComponent(s)
  );
  const location = path.platform === "posix"
    ? `///${segments.join("/")}`
    : path.prefix.startsWith("\\\\")
    ? `//${path.prefix.slice(2).replaceAll("\\", "/")}/${segments.join("/")}`
    : `///${path.prefix}/${segments.join("/")}`;
  return `file:${location}`;
}

Deno.test("BP2-37.L1: canonicalUri gives one key for each spelling of a file URI", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 24; step++) {
      const platform = randomPlatform(random);
      const root = randomRoot(random, platform);
      const path: NativePath = {
        ...root,
        segments: [
          ...root.segments,
          ...Array.from(
            { length: randomBetween(random, 1, 3) },
            () => randomPick(random, SPECIAL_SEGMENTS),
          ),
        ],
      };
      const upper = randomChance(random, 0.5);
      const spelled = spelledUri(path, random, upper);
      const canonical = pathToUri(render(path), platform);
      assert(canonical !== undefined);
      const label = `seed ${seed} step ${step}: ${spelled}`;
      assertEquals(uriToPath(spelled, platform), render(path), label);
      assertEquals(canonicalUri(spelled, platform), canonical, label);
      assertEquals(canonicalUri(canonical, platform), canonical, label);
      tally(counts, `${platform} ${upper ? "upper" : "lower"}`);
    }
  }
  assertEquals(tallyOf(counts), {
    "posix lower": 45,
    "posix upper": 49,
    "windows lower": 51,
    "windows upper": 47,
  });
  for (
    const uri of [
      "untitled:Untitled-1",
      "https://example.com/a%20b",
    ]
  ) {
    assertEquals(canonicalUri(uri, "posix"), uri);
  }
});

const LOCATION_TAILS: readonly (readonly string[])[] = [
  [],
  ["src"],
  ["src", "core"],
  ["playground"],
  ["playground", "dist"],
  ["playground", "dist", "a"],
  ["playground", "dist-o"],
  ["playground", "distx", "dist"],
  ["a-b"],
];

interface WinOrPosix {
  readonly relative: (from: string, to: string) => string;
  readonly isAbsolute: (path: string) => boolean;
  readonly join: (...paths: string[]) => string;
  readonly SEPARATOR: string;
}

const PATH_OPS: Readonly<Record<PathPlatform, WinOrPosix>> = {
  posix: posixPath,
  windows: windowsPath,
};

/** True when removing `out` can delete repository files, by the segment model. */
function unsafeModel(out: NativePath, root: NativePath): boolean {
  if (out.platform !== root.platform || out.prefix !== root.prefix) {
    return false;
  }
  if (startsWith(root.segments, out.segments)) return true;
  if (!startsWith(out.segments, root.segments)) return false;
  const rest = out.segments.slice(root.segments.length);
  return !(rest[0] === "playground" && rest[1] === "dist");
}

Deno.test("BP2-37.L1: unsafeLocation is true exactly when the output contains the root or lies inside it outside playground/dist", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 40; step++) {
      const platform = randomPlatform(random);
      const root = randomRoot(random, platform);
      const related = randomRelated(random, root);
      const out: NativePath = randomChance(random, 0.7)
        ? {
          ...related,
          segments: [
            ...related.segments,
            ...randomPick(random, LOCATION_TAILS),
          ],
        }
        : {
          ...root,
          segments: [...root.segments, ...randomPick(random, LOCATION_TAILS)],
        };
      const ops = PATH_OPS[platform];
      const expected = unsafeModel(out, root);
      assertEquals(
        unsafeLocation(render(out), render(root), {
          relative: ops.relative,
          isAbsolute: ops.isAbsolute,
          join: ops.join,
          separator: ops.SEPARATOR,
        }),
        expected,
        `seed ${seed} step ${step}: out ${render(out)} root ${render(root)}`,
      );
      tally(counts, `${platform} ${expected ? "unsafe" : "safe"}`);
    }
  }
  assertEquals(tallyOf(counts), {
    "posix safe": 77,
    "posix unsafe": 76,
    "windows safe": 73,
    "windows unsafe": 94,
  });
});

// ---- L3: watch paths ------------------------------------------------------

type Style = "native" | "forward" | "mixed";

const STYLES: readonly Style[] = ["native", "forward", "mixed"];

/** The segments of a path text, with `\\` and `/` both as separators. */
function splitAny(text: string): string[] {
  return text.split(/[\\/]/);
}

function lastNonEmpty(parts: readonly string[]): number {
  return parts.findLastIndex((part) => part !== "");
}

function restyled(random: Random, text: string, style: Style): string {
  if (style === "native") return text;
  return [...text].map((c) =>
    (c === "\\" || c === "/") &&
      (style === "forward" || randomChance(random, 0.5))
      ? "/"
      : c
  ).join("");
}

const WATCH_DIRECTORIES = ["sub", "a", ".h", "node_modules", "host"] as const;

Deno.test("BP2-37.L3: relativeWatchPaths returns the root-relative paths of the inputs under the root", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 24; step++) {
      const platform = randomPlatform(random);
      const root = randomRoot(random, platform);
      const rootStyle = randomPick(random, STYLES);
      const rootText = restyled(random, render(root), rootStyle) +
        (randomChance(random, 0.3) && root.segments.length > 0
          ? SEPARATOR[platform]
          : "");
      const paths: string[] = [];
      const expected: string[] = [];
      const rootAll = splitAny(rootText);
      const rootParts = rootAll.slice(
        0,
        Math.max(1, lastNonEmpty(rootAll) + 1),
      );
      const count = randomBetween(random, 1, 6);
      for (let i = 0; i < count; i++) {
        const relation = randomRelated(random, root);
        const target: NativePath = randomChance(random, 0.5)
          ? {
            ...root,
            segments: [
              ...root.segments,
              ...Array.from(
                { length: randomBetween(random, 0, 2) },
                () => randomPick(random, WATCH_DIRECTORIES),
              ),
              randomLeaf(random),
            ],
          }
          : randomChance(random, 0.15)
          ? relation
          : {
            ...relation,
            segments: [...relation.segments, randomLeaf(random)],
          };
        const text = restyled(
          random,
          render(target),
          randomPick(random, STYLES),
        );
        paths.push(text);
        const parts = splitAny(text);
        const under = parts.length > rootParts.length &&
          startsWith(parts, rootParts);
        const rest = parts.slice(rootParts.length);
        const kind = under ? kindOfSegments(rest) : "none";
        if (kind === "workspace" || kind === "target") {
          expected.push(rest.join("/"));
          tally(counts, "kept");
        } else tally(counts, under ? "not an input" : "outside");
      }
      assertEquals(
        relativeWatchPaths(rootText, paths),
        expected,
        `seed ${seed} step ${step}: root ${rootText} paths ${
          JSON.stringify(paths)
        }`,
      );
    }
  }
  assertEquals(tallyOf(counts), {
    kept: 311,
    "not an input": 191,
    outside: 140,
  });
});

// ---- L4: target paths and workspace inputs --------------------------------

Deno.test("BP2-37.L4: isTargetPath and isWorkspaceInput are never both true and match the leaf table", () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 60; step++) {
      const segments = [
        ...Array.from(
          { length: randomBetween(random, 0, 3) },
          () => randomPick(random, WATCH_DIRECTORIES),
        ),
        randomLeaf(random),
      ];
      const path = segments.join("/");
      const kind = kindOfSegments(segments);
      const workspace = isWorkspaceInput(path);
      const target = isTargetPath(path);
      assert(!(workspace && target), `seed ${seed} step ${step}: ${path}`);
      assertEquals(
        { workspace, target },
        {
          workspace: kind === "workspace",
          target: kind === "target",
        },
        `seed ${seed} step ${step}: ${path}`,
      );
      tally(counts, kind);
    }
  }
  assertEquals(tallyOf(counts), {
    none: 264,
    target: 104,
    workspace: 112,
  });
});
