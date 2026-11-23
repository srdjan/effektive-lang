// @light-fp adapter
// The SourceHost contract: the one way the core reads a file. The same suite
// runs against the in-memory fake and the real Deno file system, so the fake
// and the real port are pinned to one behavior.

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { memoryHost, type SourceHost } from "../../src/core/frontend.ts";
import { denoFs } from "../../src/host/deno_io.ts";

const root = fromFileUrl(new URL("../..", import.meta.url));

function readTextSuite(
  name: string,
  host: SourceHost,
  existing: string,
  missing: string,
): void {
  Deno.test(`${name}: readText of an existing file`, () => {
    const result = host.readText(existing);
    assert(result.ok, `${name}: existing file should read`);
    assert(
      result.value.length > 0,
      `${name}: existing file should be non-empty`,
    );
  });

  Deno.test(`${name}: readText of a missing file is not-found`, () => {
    const result = host.readText(missing);
    assert(!result.ok, `${name}: missing file should fail`);
    if (!result.ok) {
      assertEquals(result.error.tag, "not-found");
    }
  });
}

readTextSuite(
  "memoryHost",
  memoryHost({ "a.eff": "one" }),
  "a.eff",
  "b.eff",
);

readTextSuite(
  "denoFs",
  denoFs,
  `${root}/deno.json`,
  `${root}/definitely-not-a-file.eff`,
);
