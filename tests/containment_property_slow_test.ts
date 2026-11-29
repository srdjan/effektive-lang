// A property test of the playground output guard against symbolic links, in a
// disposable world directory under the system temporary directory. Each seed
// builds a world with a repository (a copy of `playground/build.ts` at
// `repository/playground/build.ts`, so the copy takes the repository as its
// root, and a sentinel file in `src/core`, `docs`, and `playground/dist`), a
// tree from `randomFileTree` with its own links, and five links in the world
// root. Each link points at the repository, a directory of the repository, the
// world (the parent of the repository), the tree, a missing path, or an earlier
// link.
//
// L2: for each link and each suffix, the guard `isUnsafe` of the copy is true
//     exactly when the segment model says that the resolved output contains the
//     repository or lies inside it outside `playground/dist`, and a dangling
//     link fails closed. For each output that the guard refuses, `build` of the
//     copy returns `unsafe-out-dir`, and every sentinel keeps its text. Every
//     path that this test removes or writes lies in its own world directory,
//     and the cleanup checks that the world lies outside the main repository.
//
// The test never calls `build` on the real repository.

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, toFileUrl } from "@std/path";
import { makeRandom } from "../scripts/lib.ts";
import type { build, isUnsafe } from "../playground/build.ts";
import { denoFs } from "../src/host/deno_io.ts";
import { materializeTree, randomFileTree } from "./support/file_trees.ts";
import {
  type Random,
  randomBetween,
  randomPick,
} from "./support/random_values.ts";

const SEEDS = [21, 22, 23, 24, 25, 26] as const;
const LINKS_PER_WORLD = 5;

/** Where a link points, as a path below the world, or a special target. */
const TARGETS = [
  "repository",
  "repository/src",
  "repository/src/core",
  "repository/playground",
  "repository/playground/dist",
  "repository/docs",
  "",
  "tree",
  "missing",
  "chain",
] as const;

const SUFFIXES = [
  "",
  "x",
  "x/y",
  "playground/dist",
  "playground/dist/z",
  "src",
  "core/n",
] as const;

type Resolved =
  | { readonly tag: "path"; readonly segments: readonly string[] }
  | { readonly tag: "dangling" };

function segmentsOf(path: string): string[] {
  return path.split("/").filter((part) => part !== "");
}

function startsWith(
  list: readonly string[],
  start: readonly string[],
): boolean {
  return start.length <= list.length &&
    start.every((item, index) => item === list[index]);
}

/** True when removing `out` can delete repository files, by the segment model. */
function unsafeModel(
  out: readonly string[],
  repository: readonly string[],
): boolean {
  if (startsWith(repository, out)) return true;
  if (!startsWith(out, repository)) return false;
  const rest = out.slice(repository.length);
  return !(rest[0] === "playground" && rest[1] === "dist");
}

interface Layout {
  /** The target of each link `r<k>`, with `chain` resolved to an earlier link. */
  readonly targets: readonly string[];
  readonly chained: readonly number[];
}

function randomLayout(random: Random): Layout {
  const targets: string[] = [];
  const chained: number[] = [];
  for (let k = 0; k < LINKS_PER_WORLD; k++) {
    const target = randomPick(random, TARGETS);
    if (target === "chain" && k > 0) {
      chained.push(randomBetween(random, 0, k - 1));
      targets.push("chain");
    } else {
      chained.push(-1);
      targets.push(target === "chain" ? "repository" : target);
    }
  }
  return { targets, chained };
}

function resolveLink(layout: Layout, k: number): Resolved {
  const target = layout.targets[k];
  if (target === "chain") return resolveLink(layout, layout.chained[k]);
  if (target === "missing") return { tag: "dangling" };
  return { tag: "path", segments: segmentsOf(target) };
}

function withWorld(body: (world: string) => Promise<void>): Promise<void> {
  const world = Deno.realPathSync(Deno.makeTempDirSync({
    prefix: "effektive-containment-",
  }));
  const mainRepository = Deno.realPathSync(
    fromFileUrl(new URL("../", import.meta.url)),
  );
  assert(!`${world}/`.startsWith(`${mainRepository}/`), world);
  return body(world).finally(() => {
    assert(!`${world}/`.startsWith(`${mainRepository}/`), world);
    try {
      Deno.removeSync(world, { recursive: true });
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  });
}

function tally(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

Deno.test("BP2-37.L2: the output guard follows links and never lets a build delete the repository", async () => {
  const counts = new Map<string, number>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const layout = randomLayout(random);
    const tree = randomFileTree(random);
    await withWorld(async (world) => {
      const repository = `${world}/repository`;
      const sentinels = [
        `${repository}/src/core/keep.txt`,
        `${repository}/docs/keep.txt`,
        `${repository}/playground/dist/keep.txt`,
      ];
      for (const directory of ["src/core", "docs", "playground/dist"]) {
        Deno.mkdirSync(`${repository}/${directory}`, { recursive: true });
      }
      sentinels.forEach((path) => Deno.writeTextFileSync(path, "keep"));
      Deno.copyFileSync(
        fromFileUrl(new URL("../playground/build.ts", import.meta.url)),
        `${repository}/playground/build.ts`,
      );
      Deno.mkdirSync(`${world}/tree`);
      materializeTree(denoFs, tree, `${world}/tree`);
      layout.targets.forEach((target, k) => {
        const destination = target === "chain"
          ? `${world}/r${layout.chained[k]}`
          : target === "missing"
          ? `${world}/missing${k}`
          : target === ""
          ? world
          : `${world}/${target}`;
        Deno.symlinkSync(destination, `${world}/r${k}`);
      });
      const copied: { isUnsafe: typeof isUnsafe; build: typeof build } =
        await import(toFileUrl(`${repository}/playground/build.ts`).href);
      const repositorySegments = segmentsOf(repository);

      const outputs: { out: string; expected: boolean; kind: string }[] = [];
      layout.targets.forEach((_, k) => {
        const resolved = resolveLink(layout, k);
        for (const suffix of SUFFIXES) {
          const out = suffix === ""
            ? `${world}/r${k}`
            : `${world}/r${k}/${suffix}`;
          const expected = resolved.tag === "dangling" ||
            unsafeModel(
              [
                ...segmentsOf(world),
                ...resolved.segments,
                ...segmentsOf(suffix),
              ],
              repositorySegments,
            );
          outputs.push({ out, expected, kind: "link" });
        }
      });
      for (
        const path of [
          "",
          "new/output",
          ...tree.files.keys(),
          ...tree.directories,
          ...tree.links.keys(),
        ]
      ) {
        outputs.push({
          out: `${world}/tree/${path}`,
          expected: false,
          kind: "tree",
        });
      }
      outputs.push(
        { out: repository, expected: true, kind: "lexical" },
        { out: `${repository}/src`, expected: true, kind: "lexical" },
        {
          out: `${repository}/playground/dist`,
          expected: false,
          kind: "lexical",
        },
        { out: world, expected: true, kind: "lexical" },
      );

      for (const { out, expected, kind } of outputs) {
        const label = `seed ${seed}: ${out}`;
        assertEquals(copied.isUnsafe(out), expected, label);
        if (expected) {
          assertEquals(await copied.build(out), {
            ok: false,
            error: { tag: "unsafe-out-dir", outDir: out },
          }, label);
          sentinels.forEach((path) =>
            assertEquals(
              Deno.readTextFileSync(path),
              "keep",
              `${label}: ${path}`,
            )
          );
        }
        tally(counts, `${kind} ${expected ? "refused" : "allowed"}`);
      }
    });
  }
  assertEquals(
    Object.fromEntries([...counts].sort(([a], [b]) => a < b ? -1 : 1)),
    {
      "lexical allowed": 6,
      "lexical refused": 18,
      "link allowed": 55,
      "link refused": 155,
      "tree allowed": 45,
    },
  );
});
