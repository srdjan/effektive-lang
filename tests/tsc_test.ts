// Tests for the parser of `deno check` output and the mapping of a
// TypeScript diagnostic back to the Effektive source. The captured output
// texts below show the format of `deno check` 2.9.8.

import { assert, assertEquals } from "@std/assert";
import {
  buildSpanTable,
  mapTscDiagnostic,
  parseDenoCheck,
  type SpanTable,
  type TscDiagnostic,
} from "../src/core/typescript.ts";
import { lineStarts, positionOf } from "../src/core/frontend.ts";
import {
  emitFilesWithProject,
  EXAMPLE_ENTRIES,
  exampleFiles,
  spanText,
} from "./helpers.ts";

const ROOT = "/work/project";

const ONE_ERROR = [
  "Check main.ts",
  "TS2375 [ERROR]: Type 'Layer<WrongUsers, never, never>' is not assignable to type 'Layer<Users, never, never>' with 'exactOptionalPropertyTypes: true'. Consider adding 'undefined' to the types of the target's properties.",
  "  Type 'Users' is not assignable to type 'WrongUsers'.",
  "    The types of 'Service.find' are incompatible between these types.",
  "const UsersLive: Layer.Layer<Users> = WrongLive;",
  "      ~~~~~~~~~",
  "    at file:///work/project/main.ts:8:7",
  "",
  "error: Type checking failed.",
  "",
].join("\n");

const TWO_ERRORS = [
  ONE_ERROR.split("\nerror: Type checking failed.")[0],
  "TS2322 [ERROR]: Type 'string' is not assignable to type 'number'.",
  'export const broken: number = "text";',
  "             ~~~~~~",
  "    at file:///work/project/users-live.ts:21:14",
  "",
  "Found 2 errors.",
  "",
  "error: Type checking failed.",
  "",
].join("\n");

const examples = emitFilesWithProject(exampleFiles(), EXAMPLE_ENTRIES);
const sources = exampleFiles();

function tables(): ReadonlyMap<string, SpanTable> {
  const result = new Map<string, SpanTable>();
  for (const module of examples.emitted.values()) {
    result.set(module.path, buildSpanTable(module));
  }
  return result;
}

function diagnosticAt(
  file: string,
  line: number,
  column: number,
): TscDiagnostic {
  return { file, line, column, code: 2322, message: "message", detail: "" };
}

// ------------------------------------------------------------------ parsing

Deno.test("parseDenoCheck reads the diagnostic of a deno check run", () => {
  const output = parseDenoCheck(ONE_ERROR, ROOT);
  assertEquals(output.other, []);
  assertEquals(output.diagnostics.length, 1);
  const found = output.diagnostics[0];
  assertEquals(found.file, "main.ts");
  assertEquals(found.line, 8);
  assertEquals(found.column, 7);
  assertEquals(found.code, 2375);
  assert(
    found.message.startsWith(
      "Type 'Layer<WrongUsers, never, never>' is not assignable to type 'Layer<Users, never, never>'",
    ),
    found.message,
  );
  // The detail holds the rest of the message, the source line, and its underline.
  assert(found.detail.includes("The types of 'Service.find' are incompatible"));
  assert(found.detail.includes("const UsersLive: Layer.Layer<Users>"));
  assert(found.detail.includes("~~~~~~~~~"));
});

Deno.test("parseDenoCheck reads several diagnostics and drops the summary lines", () => {
  const output = parseDenoCheck(TWO_ERRORS, ROOT);
  assertEquals(output.other, []);
  assertEquals(
    output.diagnostics.map((d) => [d.file, d.line, d.column, d.code]),
    [["main.ts", 8, 7, 2375], ["users-live.ts", 21, 14, 2322]],
  );
  assertEquals(
    output.diagnostics[1].message,
    "Type 'string' is not assignable to type 'number'.",
  );
});

Deno.test("parseDenoCheck keeps the absolute path of a file outside the root", () => {
  const output = parseDenoCheck(
    "TS2304 [ERROR]: Cannot find name 'x'.\nx\n~\n    at file:///elsewhere/a%20b.ts:3:5\n",
    ROOT,
  );
  assertEquals(output.diagnostics.map((d) => [d.file, d.line, d.column]), [
    ["/elsewhere/a b.ts", 3, 5],
  ]);
});

Deno.test("parseDenoCheck drops the note after the first location of a diagnostic", () => {
  const text = [
    "Check main.ts",
    "TS2322 [ERROR]: Type 'a' is not assignable to type 'b'.",
    "const x: b = a;",
    "      ~",
    "    at file:///work/project/main.ts:2:7",
    "",
    "  'x' is declared here.",
    "    const x: b = a;",
    "          ~",
    "    at file:///work/project/main.ts:2:7",
    "",
    "Found 1 error.",
    "",
    "error: Type checking failed.",
    "",
  ].join("\n");
  const output = parseDenoCheck(text, ROOT);
  assertEquals(output.other, []);
  assertEquals(output.diagnostics.length, 1);
  assertEquals(output.diagnostics[0].file, "main.ts");
});

Deno.test("parseDenoCheck returns the lines it cannot read as other lines", () => {
  const output = parseDenoCheck(
    'Check main.ts\nerror: Module not found "file:///work/project/x.ts".\n    at file:///work/project/main.ts:1:8\n',
    ROOT,
  );
  assertEquals(output.diagnostics, []);
  assertEquals(output.other, [
    'error: Module not found "file:///work/project/x.ts".',
    "    at file:///work/project/main.ts:1:8",
  ]);
  assertEquals(parseDenoCheck("", ROOT), { diagnostics: [], other: [] });
});

Deno.test("F14: parseDenoCheck reads no location from a file URL with an empty path", () => {
  assertEquals(parseDenoCheck("TS1 [ERROR]: m\n    at file://:3:7\n", ROOT), {
    diagnostics: [],
    other: ["TS1: m"],
  });
});

Deno.test("parseDenoCheck reads no location from a file URL with a space", () => {
  assertEquals(
    parseDenoCheck("TS1 [ERROR]: m\n    at file:///a b.ts:3:7\n", ROOT),
    {
      diagnostics: [],
      other: ["TS1: m"],
    },
  );
});

Deno.test("parseDenoCheck reads no location from a line number that is not digits", () => {
  assertEquals(
    parseDenoCheck("TS1 [ERROR]: m\n    at file:///a.ts:x:7\n", ROOT),
    {
      diagnostics: [],
      other: ["TS1: m"],
    },
  );
});

// ------------------------------------------------------------------ mapping

const ADVICE =
  " Consider adding 'undefined' to the types of the target's properties.";

function messageOf(header: string): string {
  const output = parseDenoCheck(
    `${header}\n  Type 'A' is not assignable to type 'B'.\n~~~~\n    at file://${ROOT}/main.ts:7:7\n\nerror: Type checking failed.\n`,
    ROOT,
  );
  assertEquals(output.diagnostics.length, 1);
  return output.diagnostics[0].message;
}

Deno.test("parseDenoCheck removes the undefined advice from a TS2375 message", () => {
  assertEquals(
    messageOf(
      "TS2375 [ERROR]: Type 'Layer<WrongUsers, never, never>' is not assignable to type 'Layer<Users, never, never>' with 'exactOptionalPropertyTypes: true'." +
        ADVICE,
    ),
    "Type 'Layer<WrongUsers, never, never>' is not assignable to type 'Layer<Users, never, never>' with 'exactOptionalPropertyTypes: true'.",
  );
});

Deno.test("parseDenoCheck removes the undefined advice from a TS2322 message", () => {
  assertEquals(
    messageOf(
      "TS2322 [ERROR]: Type 'undefined' is not assignable to type 'string' with 'exactOptionalPropertyTypes: true'." +
        ADVICE,
    ),
    "Type 'undefined' is not assignable to type 'string' with 'exactOptionalPropertyTypes: true'.",
  );
});

Deno.test("parseDenoCheck keeps a second sentence that is not the undefined advice", () => {
  assertEquals(
    messageOf(
      "TS2322 [ERROR]: Type 'User' is not assignable to type 'User'. Two different types with this name exist, but they are unrelated.",
    ),
    "Type 'User' is not assignable to type 'User'. Two different types with this name exist, but they are unrelated.",
  );
});

Deno.test("parseDenoCheck removes the undefined advice from a TS2379 message", () => {
  assertEquals(
    messageOf(
      "TS2379 [ERROR]: Argument of type '{ a: undefined; }' is not assignable to parameter of type '{ a?: string; }' with 'exactOptionalPropertyTypes: true'." +
        ADVICE,
    ),
    "Argument of type '{ a: undefined; }' is not assignable to parameter of type '{ a?: string; }' with 'exactOptionalPropertyTypes: true'.",
  );
});

Deno.test("a diagnostic inside a printed node maps to its source span", () => {
  const text = examples.emitted.get("users")?.text ?? "";
  const offset = text.indexOf("new UserMissing");
  const position = positionOf(lineStarts(text), text, offset);
  const mapped = mapTscDiagnostic(
    diagnosticAt("users.ts", position.line, position.column),
    tables(),
  );
  assert(mapped.tag === "source", JSON.stringify(mapped));
  assertEquals(mapped.tsCode, 2322);
  assertEquals(
    spanText(sources["users.eff"], mapped.span),
    "UserMissing({ id: id })",
  );
});

Deno.test("a diagnostic outside every record or in an unknown file keeps its generated position", () => {
  // Line 3 of main.ts is an import of the generated file.
  const inImports = mapTscDiagnostic(
    diagnosticAt("main.ts", 3, 2),
    tables(),
  );
  assertEquals(inImports, {
    tag: "generated",
    file: "main.ts",
    line: 3,
    column: 2,
    tsCode: 2322,
    message: "message",
  });
  const pastEnd = mapTscDiagnostic(
    diagnosticAt("main.ts", 999, 1),
    tables(),
  );
  assertEquals(pastEnd.tag, "generated");
});

Deno.test("H6: parseDenoCheck strips the leading slash on Windows drive file URLs", () => {
  const stderr = [
    "TS2322 [ERROR]: Type 'a' is not assignable to type 'b'.",
    "const x: b = a;",
    "      ~",
    "    at file:///C:/proj/main.ts:4:9",
    "",
    "TS2304 [ERROR]: Cannot find name 'y'.",
    "    at file:///D:/other/a%20b.ts:2:3",
    "",
    "error: Type checking failed.",
  ].join("\n");

  const forward = parseDenoCheck(stderr, "C:/proj");
  assertEquals(forward.other, []);
  assertEquals(
    forward.diagnostics.map((d) => [d.file, d.line, d.column, d.code]),
    [
      ["main.ts", 4, 9, 2322],
      ["D:/other/a b.ts", 2, 3, 2304],
    ],
  );

  const backslash = parseDenoCheck(stderr, "C:\\proj");
  assertEquals(backslash.other, []);
  assertEquals(backslash.diagnostics[0].file, "main.ts");

  const lower = parseDenoCheck(
    "TS2322 [ERROR]: Bad.\n    at file:///c:/proj/sub/a%20b.ts:1:2\n",
    "c:\\proj\\",
  );
  assertEquals(lower.diagnostics[0].file, "sub/a b.ts");

  const posixLiteralBackslash = parseDenoCheck(
    "TS2322 [ERROR]: Bad.\n    at file:///project%5Cliteral/main.ts:1:1\n",
    "/project\\literal",
  );
  assertEquals(posixLiteralBackslash.diagnostics[0].file, "main.ts");
});

Deno.test("H6: parseDenoCheck accepts U+2028 and U+2029 inside TypeScript diagnostic messages", () => {
  const message =
    "Type '\"\\u2028\"' (\u2028) is not assignable to type '\"\\u2029\"' (\u2029).";
  const stderr = [
    `TS2322 [ERROR]: ${message}`,
    "    at file:///work/project/main.ts:3:7",
    "",
    "error: Type checking failed.",
  ].join("\n");
  const parsed = parseDenoCheck(stderr, "/work/project");
  assertEquals(parsed.other, []);
  assertEquals(parsed.diagnostics.length, 1);
  assertEquals(parsed.diagnostics[0].message, message);
  assertEquals(parsed.diagnostics[0].file, "main.ts");
});
