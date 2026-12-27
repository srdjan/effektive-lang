// Tests for the check of a scoped operation record (`using` over a record) in
// src/core/check_expr.ts. Each row gives a program and the number of reports
// of the check's message. Every test runs through the public entry
// `checkProject`.

import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/frontend.ts";

const RECORD =
  "a scoped operation record may only be used as the direct receiver of an operation call";
const NESTED =
  "a scoped operation cannot be called inside a function, a nested `using`, or a suspended job such as `retry`, `timeout`, or `all`; call it directly in this block";

interface Row {
  readonly name: string;
  readonly body: string;
  /** The reports of the record used as a value, or of a nested call. */
  readonly message?: string;
  readonly reports: number;
}

function reportsOf(
  files: Record<string, string>,
  entry: string,
  message: string,
): number {
  const result = checkProject(memoryHost(files), "", [entry]);
  assert(result.ok, JSON.stringify(result));
  return result.value.diagnostics.filter((d) => d.message === message).length;
}

function single(text: string): Record<string, string> {
  return { "effektive.json": "{}", "m.eff": text };
}

// ------------------------------------------------------------------ scoped record

const RECORD_ROWS: readonly Row[] = [
  { name: "call an operation", body: "file.read()", reports: 0 },
  {
    name: "call two operations",
    body: "file.read(); file.read()",
    reports: 0,
  },
  { name: "return the record", body: "file", reports: 1 },
  { name: "read a field without a call", body: "file.read", reports: 1 },
  {
    name: "copy the record",
    body: "const copy = file; copy.read()",
    reports: 1,
  },
  {
    name: "call inside an arrow",
    body: "const later = () ~> file.read(); later()",
    message: NESTED,
    reports: 1,
  },
  {
    name: "call inside each suspended job",
    body:
      "retry(file.read(), { times: 1 }); timeout(file.read(), 1s); all([file.read(), file.read()]); file.read()",
    message: NESTED,
    reports: 4,
  },
  {
    name: "field of a field",
    body: "const saved = { saved: file }; saved",
    reports: 1,
  },
  {
    name: "shorthand field",
    body: "const saved = { file: file }; saved",
    reports: 1,
  },
  {
    name: "one good use and one bad use",
    body: "file.read(); file",
    reports: 1,
  },
];

for (const row of RECORD_ROWS) {
  Deno.test(`scoped operation record: ${row.name}`, () => {
    const text = `
type Text = string
service Files { open(): { read: () ~> Text, close: () ~> void } }
const probe = () ~> using (file = Files.open()) { ${row.body} } finally { file.close() }
`;
    assertEquals(
      reportsOf(single(text), "m.eff", row.message ?? RECORD),
      row.reports,
    );
  });
}
