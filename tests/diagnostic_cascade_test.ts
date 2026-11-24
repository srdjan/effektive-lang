// A type that already has a reported error must not produce a second report
// at a Schema derivation site. Other data-only checks keep rejecting it.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  describeCode,
  memoryHost,
} from "../src/core/frontend.ts";
import { assertDiagnostics, type Expected } from "./schema_diagnostics.ts";
import { checkModule, diagnosticsOf as formattedDiagsOf } from "./helpers.ts";

function diagnosticsOf(source: string) {
  const result = checkModule(source, "main.eff");
  return result.diagnostics;
}

function assertChecks(
  source: string,
  expected: readonly Expected[],
  label: string,
): void {
  assertDiagnostics(source, diagnosticsOf(source), expected, label);
}

const CALLBACK = `(self: Schema<T>): Schema<T> =>
  schemaUnion([schemaStruct({ tag: lit_a, next: self }), schemaStruct({ tag: lit_a })])`;

const GUARD =
  "recursive schema self must occur beneath an array, optional key, or tagged union with a terminal branch";

Deno.test("a poisoned recursive alias gives only its own causes", () => {
  const source = `export type Int = int
export type T = { tag: "a", next: T } | { tag: "a" }
const lit_a: Schema<"a"> = schema()
export const t: Schema<T> = schemaRecursive((self: Schema<T>): Schema<T> =>
  schemaUnion([schemaStruct({ tag: lit_a, next: self }), schemaStruct({ tag: lit_a })]))
`;
  assertChecks(source, [
    ["declaration/007", "defined in terms of itself", "T"],
    [
      "declaration/013",
      "can occur only inside a type or error declaration",
      '"a"',
    ],
    ["type-mismatch/010", GUARD, CALLBACK],
  ], "poisoned recursive alias");
});

Deno.test("a Schema annotation over a data type has no diagnostic", () => {
  assertChecks(
    `export type Int = int
export const ok: Schema<Int> = schema()
export const list: Schema<Int[]> = schema()
`,
    [],
    "data Schema annotation",
  );
});

Deno.test("a Schema annotation over a function type still reports data only", () => {
  assertChecks(
    `export type Int = int
export const s: Schema<() => Int> = schema()
`,
    [
      [
        "type-mismatch/010",
        "Schema decoded and encoded types must be data only",
        "Schema<() => Int>",
      ],
      ["type-mismatch/010", "Schema data must be compiler-derived", "schema()"],
    ],
    "function Schema annotation",
  );
});

Deno.test("a Schema over an unknown type reports only the unknown name", () => {
  assertChecks(
    `export const s: Schema<Missing> = schema()
`,
    [["unknown-name/001", "unknown type `Missing`", "Missing"]],
    "unknown Schema payload",
  );
});

Deno.test("a poisoned resource use result keeps its data-only report", () => {
  assertChecks(
    `export type Int = int
service Jobs { open(): { read: () => Int, close: () => void } }
export const f = (): Int with Jobs.open => using (job = Jobs.open()) { Missing } finally { job.close() }
`,
    [
      [
        "type-mismatch/010",
        "the use result must be data only",
        "{ Missing }",
      ],
      ["unknown-name/001", "unknown name `Missing`", "Missing"],
    ],
    "resource use result",
  );
});

Deno.test("a guarded recursive alias with an unknown field keeps declaration/007", () => {
  assertChecks(
    `export type R = { tag: "a", next: R, extra: Missing } | { tag: "a" }
`,
    [
      ["declaration/007", "defined in terms of itself", "R"],
      ["unknown-name/001", "unknown type `Missing`", "Missing"],
    ],
    "guarded alias with unknown field",
  );
});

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
    const diags = formattedDiagsOf(source);
    assertEquals(
      diags.map((d) => d.split(" ")[0]),
      ["unknown-name/001"],
      `${label}: ${JSON.stringify(diags)}`,
    );
  }

  const projectDiagnostics = (
    files: Readonly<Record<string, string>>,
    entries: readonly string[],
  ): string[] => {
    const result = checkProject(
      memoryHost({ "effektive.json": "{}", ...files }),
      "",
      entries,
    );
    assert(result.ok, JSON.stringify(result));
    return result.value.diagnostics.map((d) => `${d.code} ${d.message}`);
  };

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

Deno.test("PRU3-11: failure-contract/001 description matches inferred export failures and error cascades are suppressed", () => {
  const description = describeCode("failure-contract/001");
  assert(
    !description.includes("An exported function and a function"),
    description,
  );
  assert(description.includes("inferred"), description);

  // bufferStream error recovery returns table.error so downstream runStream does not cascade.
  const bufferDiags = formattedDiagsOf(`
type Int = int
const f = () => runStream(bufferStream(1, { capacity: 4 }), sinkForEach((_x: Int) => {}))
`);
  assertEquals(bufferDiags.map((d) => d.split(" ")[0]), ["type-mismatch/010"]);

  // at(missing, 0) returns table.error instead of Option<int>.
  const atDiags = formattedDiagsOf(`
type Text = string
const f = (): Option<Text> => at(missing, 0)
`);
  assertEquals(atDiags.map((d) => d.split(" ")[0]), ["unknown-name/001"]);

  // retry({ times: ... }) includes option expression effects in retryCall.
  const retryDiags = formattedDiagsOf(`
type Int = int
error E = {}
const f = (): Int fails never => retry(() => 1, { times: fail(E({})) })
`);
  assert(
    retryDiags.some((d) => d.startsWith("failure-contract/001")),
    `expected failure-contract/001 from retry option, got ${
      JSON.stringify(retryDiags)
    }`,
  );
});
