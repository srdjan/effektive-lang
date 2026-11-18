// @light-fp adapter
// The HostFs write-side contract against the real Deno file system: writeText
// creates a file and its directories, and remove deletes it. The in-memory
// fake's write side is covered by the fast host_io_test.ts.

import { assert } from "@std/assert";
import { denoFs } from "../../src/host/deno_io.ts";

Deno.test("denoFs: writeText writes and remove removes", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const path = `${dir}/nested/file.eff`;
    const written = denoFs.writeText(path, "hello");
    assert(written.ok, "writeText should succeed");
    assertEqualsText(denoFs.readText(path), "hello");

    const removed = denoFs.remove(path);
    assert(removed.ok, "remove should succeed");
    const gone = denoFs.readText(path);
    assert(!gone.ok, "the file should be gone");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("denoFs: removing a missing file counts as removed", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const removed = denoFs.remove(`${dir}/never-there`);
    assert(removed.ok, "removing a missing file counts as removed");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

function assertEqualsText(
  result: ReturnType<typeof denoFs.readText>,
  expected: string,
): void {
  assert(result.ok, "the file should read back");
  if (result.ok) {
    if (result.value !== expected) {
      throw new Error(`expected ${expected}, got ${result.value}`);
    }
  }
}
