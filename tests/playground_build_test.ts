// The output directory guard of the playground build. The build removes its
// output directory first, so the guard must refuse every repository directory
// except playground/dist.

import { assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import * as winPath from "@std/path/windows";
import { isUnsafe, unsafeLocation } from "../playground/build.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url));

Deno.test("the build refuses to remove a repository directory", () => {
  for (
    const dir of [
      "",
      "..",
      "playground",
      "src",
      "src/core",
      "docs",
      "..scratch",
      "..scratch/nested",
      "...",
      "src/../..scratch",
      "playground/dist-other",
    ]
  ) {
    assertEquals(isUnsafe(join(ROOT, dir)), true, dir);
  }
});

Deno.test("the build may remove playground/dist and a directory outside the repository", () => {
  assertEquals(isUnsafe(join(ROOT, "playground", "dist")), false);
  assertEquals(isUnsafe(join(ROOT, "playground", "dist", "nested")), false);
  assertEquals(isUnsafe(join(ROOT, "..", "elsewhere-out")), false);
  assertEquals(isUnsafe(join(ROOT, "..", "..sibling-out")), false);
  assertEquals(isUnsafe("/tmp/playground-out"), false);
});

Deno.test("PRU5: unsafeLocation allows cross-drive Windows outDir and still rejects same-drive repo paths", () => {
  const winOps = {
    relative: winPath.relative,
    isAbsolute: winPath.isAbsolute,
    join: winPath.join,
    separator: winPath.SEPARATOR,
  };
  const root = "C:\\work\\effektive-lang";
  assertEquals(unsafeLocation("D:\\build\\playground", root, winOps), false);
  assertEquals(
    unsafeLocation("C:\\work\\effektive-lang\\playground\\dist", root, winOps),
    false,
  );
  assertEquals(unsafeLocation("C:\\work\\effektive-lang", root, winOps), true);
  assertEquals(unsafeLocation("C:\\work", root, winOps), true);
  assertEquals(
    unsafeLocation("C:\\work\\effektive-lang\\src", root, winOps),
    true,
  );
  assertEquals(
    unsafeLocation(
      "C:\\work\\effektive-lang\\playground\\dist-other",
      root,
      winOps,
    ),
    true,
  );
  assertEquals(isUnsafe("/tmp/effektive-playground-check"), false);
});
