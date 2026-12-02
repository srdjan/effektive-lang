// Receipt census: each scenario directory of fixtures/e2e has a committed
// receipt.json, and a file tests/e2e/<surface>_*.ts names the scenario. This test
// only reads files, so it is a fast test.

import { assert } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

const E2E_FIXTURES = fromFileUrl(
  new URL("../../fixtures/e2e/", import.meta.url),
);
const E2E_TESTS = fromFileUrl(new URL("./", import.meta.url));

function directories(path: string): string[] {
  return [...Deno.readDirSync(path)]
    .filter((entry) => entry.isDirectory)
    .map((entry) => entry.name)
    .sort();
}

Deno.test("each end-to-end scenario has a receipt and a test that names it", () => {
  const surfaces = directories(E2E_FIXTURES);
  assert(surfaces.length > 0, "no scenario surface in fixtures/e2e");
  for (const surface of surfaces) {
    const tests = [...Deno.readDirSync(E2E_TESTS)]
      .filter((entry) =>
        entry.isFile && entry.name.startsWith(`${surface}_`) &&
        entry.name.endsWith(".ts")
      )
      .map((entry) => Deno.readTextFileSync(join(E2E_TESTS, entry.name)));
    assert(tests.length > 0, `no tests/e2e/${surface}_*.ts file`);
    for (const name of directories(join(E2E_FIXTURES, surface))) {
      const receipt = join(E2E_FIXTURES, surface, name, "receipt.json");
      assert(
        Deno.statSync(receipt).isFile,
        `${surface}/${name} has no receipt.json`,
      );
      assert(
        tests.some((test) => test.includes(`"${name}"`)),
        `no tests/e2e/${surface}_*.ts file names the scenario "${name}"`,
      );
    }
  }
});
