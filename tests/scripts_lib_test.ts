import { assert, assertEquals } from "@std/assert";
import { fastSuiteArgs, makeRandom, prettyJson } from "../scripts/lib.ts";
import { parseRegister, type RegisterRow } from "../scripts/mutate.ts";

const config: { tasks: Record<string, string> } = JSON.parse(
  Deno.readTextFileSync(new URL("../deno.json", import.meta.url)),
);

Deno.test("the test task of deno.json runs the shared fast suite arguments", () => {
  assertEquals(
    config.tasks.test.replaceAll("'", ""),
    "deno test --allow-read --parallel --ignore=**/*_slow_test.ts tests/",
  );
  assertEquals(
    fastSuiteArgs(),
    ["--allow-read", "--parallel", "--ignore=**/*_slow_test.ts", "tests/"],
  );
});

Deno.test("fastSuiteArgs puts the flags of a caller before the selection", () => {
  assertEquals(fastSuiteArgs(["--fail-fast"]), [
    "--allow-read",
    "--parallel",
    "--fail-fast",
    "--ignore=**/*_slow_test.ts",
    "tests/",
  ]);
});

Deno.test("prettyJson writes a two-space indent and a final newline", () => {
  assertEquals(prettyJson({ a: [1] }), '{\n  "a": [\n    1\n  ]\n}\n');
});

Deno.test("makeRandom gives the same numbers in [0, 1) for the same seed", () => {
  const random = makeRandom(0x1ec5);
  assertEquals(
    [random(), random(), random()],
    [0.12442471110261977, 0.48457478848285973, 0.3912345527205616],
  );
});

Deno.test("parseRegister rejects duplicate register rows with the same site key", () => {
  const row: RegisterRow = {
    file: "src/a.ts",
    declaration: "fn",
    offset: 12,
    text: "x === 1",
    operator: "comparison",
    class: "equivalent",
    reason: "Equivalent comparison.",
  };
  const dup = parseRegister(
    JSON.stringify([row, { ...row, reason: "Again." }]),
  );
  assertEquals(dup.ok, false);
  if (!dup.ok) {
    assert(dup.error.includes("row 1"));
    assert(dup.error.includes("duplicate"));
  }

  // Different operator or expression text at the same offset remain distinct sites.
  const distinct = parseRegister(
    JSON.stringify([
      row,
      { ...row, operator: "negate-if" },
      { ...row, text: "x === 1 && y === 2", operator: "logical" },
    ]),
  );
  assertEquals(distinct.ok, true);

  // The real survivor register has no duplicate rows.
  const live = parseRegister(
    Deno.readTextFileSync(
      new URL("../fixtures/mutation/survivors.json", import.meta.url),
    ),
  );
  assertEquals(live.ok, true);
});
