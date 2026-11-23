// Regression tests for Wave 0 soundness, diagnostic-origin, and error-cascade
// fixes (B1, B2, B3, B10, B18, B19, B22).

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  lineStarts,
  memoryHost,
  positionOf,
} from "../src/core/frontend.ts";
import { assertValidProject, diagnosticsOf, loweredModule } from "./helpers.ts";

function projectDiagnostics(
  files: Readonly<Record<string, string>>,
  entries: readonly string[],
): string[] {
  const result = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    entries,
  );
  assert(result.ok, JSON.stringify(result));
  return result.value.diagnostics.map((d) => `${d.code} ${d.message}`);
}

function projectCodes(
  files: Readonly<Record<string, string>>,
  entries: readonly string[],
): string[] {
  const result = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    entries,
  );
  assert(result.ok, JSON.stringify(result));
  return result.value.diagnostics.map((d) => d.code);
}

// ------------------------------------------------------------------ B1

Deno.test("B1: refined if and match block arms ending in const or empty report type-mismatch/003", () => {
  const head = `type Int = int
type Pos = int where n => n > 0
`;
  const ifConst = diagnosticsOf(
    `${head}export const f = (): Pos => if (true) { const a: Int = 1 } else { Pos(2) }\n`,
  );
  assertEquals(ifConst.map((d) => d.split(" ")[0]), ["type-mismatch/003"]);

  const ifEmpty = diagnosticsOf(
    `${head}export const f = (): Pos => if (true) {} else { Pos(2) }\n`,
  );
  assertEquals(ifEmpty.map((d) => d.split(" ")[0]), ["type-mismatch/003"]);

  const matchEmptyAndConst = diagnosticsOf(
    `${head}export const f = (n: Int): Pos =>
  match (n) {
    0 => {},
    1 => { const a: Int = 1 },
    _ => { Pos(2) }
  }\n`,
  );
  assertEquals(matchEmptyAndConst.map((d) => d.split(" ")[0]), [
    "type-mismatch/003",
    "type-mismatch/003",
  ]);
});

Deno.test("B1: valid and unproved refined block arms do not double-report", () => {
  const head = `type Int = int
type Bool = boolean
type Pos = int where n => n > 0
`;
  loweredModule(
    `${head}export const f = (b: Bool): Pos => if (b) { const a = 1\n Pos(a) } else { Pos(2) }\n`,
  );
  const unproved = diagnosticsOf(
    `${head}export const f = (): Pos => if (true) { 0 } else { Pos(2) }\n`,
  );
  assertEquals(unproved.length, 1);
  assertEquals(unproved[0].split(" ")[0], "type-mismatch/013");
});

// ------------------------------------------------------------------ B2

Deno.test("B2: foreign sealed record literal via union expected type reports sealed/001", () => {
  const lib = `export type Int = int
export sealed type SecretRec = { a: Int }
export type MaybeSecret = SecretRec | null
export const owned = (): MaybeSecret => ({ a: 1 })
`;
  const ownerChecked = checkProject(
    memoryHost({ "effektive.json": "{}", "lib.eff": lib }),
    "",
    ["lib.eff"],
  );
  assert(ownerChecked.ok, JSON.stringify(ownerChecked));
  assertValidProject(ownerChecked.value);

  const foreignUnion = projectCodes({
    "lib.eff": lib,
    "main.eff": `import { MaybeSecret } from "./lib.eff"
export const bad = (): MaybeSecret => ({ a: 1 })
`,
  }, ["main.eff"]);
  assertEquals(foreignUnion, ["sealed/001"]);

  const foreignDirect = projectCodes({
    "lib.eff": lib,
    "main.eff": `import { SecretRec } from "./lib.eff"
export const bad = (): SecretRec => ({ a: 1 })
`,
  }, ["main.eff"]);
  assertEquals(foreignDirect, ["sealed/001"]);
});

// ------------------------------------------------------------------ B3

Deno.test("B3: foreign sealed array is rejected by map, filter, fold, and traverse", () => {
  const lib = `export type Int = int
export sealed type SecretList = Int[]
export const ownedMap = (xs: SecretList): Int[] => map(xs, (x) => x + 1)
export const ownedFilter = (xs: SecretList): Int[] => filter(xs, (x) => x > 0)
export const ownedFold = (xs: SecretList): Int => fold(xs, 0, (acc, x) => acc + x)
export const ownedTraverse = (xs: SecretList): Int[] => traverse(xs, (x) => x + 1)
`;
  const ownerChecked = checkProject(
    memoryHost({ "effektive.json": "{}", "lib.eff": lib }),
    "",
    ["lib.eff"],
  );
  assert(ownerChecked.ok, JSON.stringify(ownerChecked));
  assertValidProject(ownerChecked.value);

  for (
    const expr of [
      "map(xs, (x) => x)",
      "filter(xs, (x) => true)",
      "fold(xs, 0, (acc, x) => acc)",
      "traverse(xs, (x) => x)",
    ]
  ) {
    const codes = projectCodes({
      "lib.eff": lib,
      "main.eff": `import { Int, SecretList } from "./lib.eff"
const bad = (xs: SecretList) => ${expr}
`,
    }, ["main.eff"]);
    assertEquals(codes, ["type-mismatch/010"], expr);
  }
});

// ------------------------------------------------------------------ B10

Deno.test("B10: retrySchedule checks the attempt parameter contravariantly", () => {
  const head = `type Int = int
type Num = number
type Pos = int where n => n > 0
error E = {}
`;
  const narrowed = diagnosticsOf(
    `${head}const s = retrySchedule((e: E, attempt: Pos) => None)\n`,
  );
  assertEquals(narrowed.map((d) => d.split(" ")[0]), ["type-mismatch/003"]);

  const narrowedHinted = diagnosticsOf(
    `${head}const s: RetrySchedule<E> = retrySchedule((e: E, attempt: Pos) => None)\n`,
  );
  assertEquals(
    narrowedHinted.map((d) => d.split(" ")[0]),
    ["type-mismatch/003"],
  );

  loweredModule(
    `${head}const s = retrySchedule((e: E, attempt: Num): Option<Duration> => None)
export const get = (): RetrySchedule<E> => s\n`,
  );
  loweredModule(
    `${head}export const s: RetrySchedule<E> = retrySchedule((e: E, attempt: Num) => None)\n`,
  );

  const missingParamType = diagnosticsOf(
    `${head}const s = retrySchedule((e: E, attempt: MissingType): Option<Duration> => None)\n`,
  );
  assertEquals(
    missingParamType.every((d) => !d.startsWith("type-mismatch/")),
    true,
    JSON.stringify(missingParamType),
  );
});

// ------------------------------------------------------------------ B18

Deno.test("B18: tryExpr catch bindings register in RefinementChecker and pass validation", () => {
  const source = `type Text = string
type EqLen = { a: Text, b: Text } where r => len(r.a) === len(r.b)
error MyErr = { msg: Text }
const risky = (): EqLen fails MyErr => fail(MyErr({ msg: "hi" }))
export const recover = (): EqLen =>
  try {
    risky()
  } catch {
    MyErr(e) => EqLen({ a: e.msg, b: e.msg })
  }
`;
  loweredModule(source);

  const defectAndError = `type Text = string
type EqLen = { a: Text, b: Text } where r => len(r.a) === len(r.b)
error MyErr = { msg: Text }
const risky = (): EqLen fails MyErr => fail(MyErr({ msg: "hi" }))
export const recover = (): EqLen =>
  try {
    risky()
  } catch {
    MyErr(e) => EqLen({ a: e.msg, b: e.msg }),
    Defect(d) => EqLen({ a: d.message, b: d.message })
  }
`;
  loweredModule(defectAndError);
});

// ------------------------------------------------------------------ B19

Deno.test("B19: contractOrigins blames the call rather than an uninvoked callback closure", () => {
  const source = `type Int = int
error E = {}
const f = (cb: () => Int fails E): Int fails E => fail(E({}))
export const g = (): Int fails never => f(() => fail(E({})))
`;
  const result = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": source }),
    "",
    ["m.eff"],
  );
  assert(result.ok, JSON.stringify(result));
  const diags = result.value.diagnostics;
  assertEquals(diags.length, 1);
  assertEquals(diags[0].code, "failure-contract/001");
  const related = diags[0].related ?? [];
  assertEquals(related.length, 1);
  const at = positionOf(lineStarts(source), source, related[0].span.start);
  assertEquals(at, { line: 4, column: 41 });
  assertEquals(
    source.slice(related[0].span.start, related[0].span.end),
    "f(() => fail(E({})))",
  );
});

// ------------------------------------------------------------------ B22

Deno.test("B22: unresolved arguments do not cascade type-mismatch diagnostics in builtins", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["all top-level", `const f = () => all(missing)\n`],
    ["all record member", `const f = () => all({ a: missing })\n`],
    ["all array member", `const f = () => all([missing])\n`],
    ["at array", `const f = () => at(missing, 0)\n`],
    ["race left", `const f = () => race(missing, defer(() => 1))\n`],
    ["race right", `const f = () => race(defer(() => 1), missing)\n`],
    [
      "mergeLayers left",
      `type Int = int
service S { get(): Int }
const l = layer(S, () => ({ get: () => 1 }))
const f = () => mergeLayers(missing, l)
`,
    ],
    [
      "mergeLayers right",
      `type Int = int
service S { get(): Int }
const l = layer(S, () => ({ get: () => 1 }))
const f = () => mergeLayers(l, missing)
`,
    ],
    [
      "transduceStream left",
      `type Int = int
const s = sinkForEach((x: Int) => {})
const f = () => transduceStream(missing, s)
`,
    ],
    [
      "transduceStream right",
      `type Int = int
type Step = Option<[Int, Int]>
const st = unfold(0, (n: Int): Step => if (n > 0) { Some([n, n - 1]) } else { None })
const f = () => transduceStream(st, missing)
`,
    ],
  ];

  for (const [label, source] of cases) {
    const diags = diagnosticsOf(source);
    assertEquals(
      diags.map((d) => d.split(" ")[0]),
      ["unknown-name/001"],
      `${label}: ${JSON.stringify(diags)}`,
    );
  }

  // Borrowed parameter with unresolved result or unresolved parameter type.
  const hostFiles = {
    "effektive.json": JSON.stringify({
      host: {
        files: { interface: "./host/files.effi", module: "./files.ts" },
      },
    }),
    "host/files.effi": `export opaque type Handle
export type Text = string
export service Files { read(borrow h: Handle): Text }
`,
  };
  const borrowResult = projectDiagnostics({
    ...hostFiles,
    "main.eff": `import { Handle } from "host:files"
const f = (borrow h: Handle) => missing
`,
  }, ["main.eff"]);
  assertEquals(
    borrowResult.map((d) => d.split(" ")[0]),
    ["unknown-name/001"],
    JSON.stringify(borrowResult),
  );

  const borrowParam = projectDiagnostics({
    ...hostFiles,
    "main.eff": `import { Text } from "host:files"
const f = (borrow h: MissingHandle): Text => "ok"
`,
  }, ["main.eff"]);
  assertEquals(
    borrowParam.every((d) => !d.startsWith("type-mismatch/")),
    true,
    JSON.stringify(borrowParam),
  );
});
