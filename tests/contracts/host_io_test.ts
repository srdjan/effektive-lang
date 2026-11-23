// @light-fp adapter
// The HostFs read-side contract: readText, kind, entryKind, list, and absolute.
// The same suite runs against the shared in-memory fake and the real Deno file
// system. The write side (writeText and remove) is a slow test, because it
// needs real file access.

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import type { HostFs } from "../../src/host/io.ts";
import { memoryFs } from "../../src/host/memory_io.ts";
import { denoFs } from "../../src/host/deno_io.ts";

const root = fromFileUrl(new URL("../..", import.meta.url));

function readSideSuite(
  name: string,
  fs: HostFs,
  file: string,
  dir: string,
  missing: string,
): void {
  Deno.test(`${name}: readText of an existing file`, () => {
    const result = fs.readText(file);
    assert(result.ok, `${name}: existing file should read`);
    assert(result.value.length > 0);
  });

  Deno.test(`${name}: readText of a missing file is not-found`, () => {
    const result = fs.readText(missing);
    assert(!result.ok, `${name}: missing file should fail`);
    if (!result.ok) assertEquals(result.error.tag, "not-found");
  });

  Deno.test(`${name}: kind distinguishes file, directory, and missing`, () => {
    assertEquals(fs.kind(file), "file");
    assertEquals(fs.kind(dir), "directory");
    assertEquals(fs.kind(missing), "missing");
  });

  Deno.test(`${name}: entryKind reports other for a file and missing for absent`, () => {
    const present = fs.entryKind(file);
    assert(present.ok);
    if (present.ok) assertEquals(present.value, "other");

    const absent = fs.entryKind(missing);
    assert(absent.ok);
    if (absent.ok) assertEquals(absent.value, "missing");
  });

  Deno.test(`${name}: list names the entries of a directory`, () => {
    const result = fs.list(dir);
    assert(result.ok, `${name}: directory should list`);
    if (result.ok) {
      assert(result.value.length > 0, `${name}: directory should not be empty`);
      for (const entry of result.value) {
        assert(entry.name.length > 0);
        assertEquals(typeof entry.isDirectory, "boolean");
      }
    }
  });

  Deno.test(`${name}: absolute returns a path`, () => {
    const abs = fs.absolute(file);
    assert(abs.length > 0, `${name}: absolute path should be non-empty`);
  });
}

readSideSuite(
  "memoryFs",
  memoryFs(
    new Map([
      ["/mem/a.eff", "one"],
      ["/mem/dir/b.eff", "two"],
    ]),
  ),
  "/mem/a.eff",
  "/mem/dir",
  "/mem/absent.eff",
);

readSideSuite(
  "denoFs",
  denoFs,
  `${root}/deno.json`,
  `${root}/src`,
  `${root}/definitely-not-a-file.eff`,
);
