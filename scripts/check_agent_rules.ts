const ROOT = new URL("../", import.meta.url);

export const REQUIRED_DENO_VERSION = "2.9.8";

const TEST_FILE = /(?:^|[_.])test\.(?:[cm]?[jt]s|[jt]sx)$/;

/** Find scenario files that would run in the fast test suite. */
function misplacedTests(directory: URL): string[] {
  return [...Deno.readDirSync(directory)].flatMap((entry) => {
    if (entry.isDirectory) {
      const child = new URL(`${encodeURIComponent(entry.name)}/`, directory);
      return misplacedTests(child).map((name) => `${entry.name}/${name}`);
    }
    return entry.isFile && TEST_FILE.test(entry.name) &&
        !entry.name.endsWith("_slow_test.ts")
      ? [entry.name]
      : [];
  });
}

if (import.meta.main) {
  if (Deno.version.deno !== REQUIRED_DENO_VERSION) {
    console.error(
      `Deno ${REQUIRED_DENO_VERSION} is required; found ${Deno.version.deno}`,
    );
    Deno.exit(1);
  }
  const misplaced = misplacedTests(new URL("tests/e2e/", ROOT))
    .filter((name) => name !== "receipts_census_test.ts").sort();
  if (misplaced.length > 0) {
    for (const name of misplaced) {
      console.error(`tests/e2e/${name} must end in _slow_test.ts`);
    }
    Deno.exit(1);
  }
}
