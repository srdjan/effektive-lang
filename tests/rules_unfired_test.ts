// Tests for the pure parts of scripts/rules_unfired.ts: the lcov parser, the
// selection of the lines that start a rejection, and the formatted list.

import { assertEquals } from "@std/assert";
import {
  formatUnfired,
  parseLcovUncovered,
  rejectionLines,
  unfiredExitCode,
} from "../scripts/rules_unfired.ts";

Deno.test("parseLcovUncovered returns the zero-count lines of each file", () => {
  const lcov = [
    "TN:",
    "SF:/repo/src/core/validate/expr.ts",
    "FNF:0",
    "DA:10,3",
    "DA:11,0",
    "DA:30,0",
    "LF:3",
    "LH:1",
    "end_of_record",
    "SF:/repo/src/core/validate/report.ts",
    "DA:5,1",
    "end_of_record",
    "SF:/repo/src/core/validate/world.ts",
    "DA:9,0",
    "DA:2,0",
    "end_of_record",
  ].join("\n");
  assertEquals(parseLcovUncovered(lcov), {
    "/repo/src/core/validate/expr.ts": [11, 30],
    "/repo/src/core/validate/report.ts": [],
    "/repo/src/core/validate/world.ts": [2, 9],
  });
});

Deno.test("parseLcovUncovered returns an empty record for empty text", () => {
  assertEquals(parseLcovUncovered(""), {});
});

Deno.test("rejectionLines selects the lines that start a report call", () => {
  const source = [
    "const seen = new Set<string>();", // 1
    "seen.add(name);", // 2
    "this.declared.add(p.id);", // 3
    "if (bad) c.add(AREA.types, path, 'x', span);", // 4
    "this.add(", // 5
    "  AREA.types,", // 6
    ");", // 7
    "this.ctx.report.add(AREA.types, path, 'y', span);", // 8
    "ctx.report.addDepth(at, 3, span);", // 9
    "report.add(", // 10
    "// c.add(AREA.types) in a comment", // 11
    " * this.add(AREA.types) in a doc comment", // 12
    "this.checkedRaw.add(expression);", // 13
  ].join("\n");
  assertEquals(rejectionLines(source), [4, 5, 8, 9, 10]);
});

Deno.test("rejectionLines recognizes a report call on a renamed receiver", () => {
  const source = [
    "context.report.add(AREA.types, path, 'x', span);", // 1
    "reporter.addDepth(at, 3, span);", // 2
    "checker.add(", // 3
    "  AREA.types,", // 4
    ");", // 5
    "sink.add(area, path, 'y', span);", // 6
    "visited.add(name);", // 7
  ].join("\n");
  assertEquals(rejectionLines(source), [1, 2, 3, 6]);
});

Deno.test("rejectionLines detects flag, reject, wrong, foreign, and fail helpers without false positives", () => {
  const source = [
    "export function flagCore(c: C) {", // 1 (decl skipped)
    "function fail(e: Expr, path: string) {", // 2 (decl skipped)
    "if (e.kind === 'fail') return fail(e, path);", // 3 (expr fail skipped)
    "c = flagCore(c, AREA.control, path, 'msg', span);", // 4
    "ctx = flag(ctx, AREA.types, path, 'msg', span);", // 5
    "state = reject(state, AREA.types, at, 'bad');", // 6
    "report = wrong(report, 'bad shape');", // 7
    "ctx = foreign('None');", // 8
    "return fail('bad format');", // 9
    "next = fail(next, at, 'bad type');", // 10
    "  report = flag(", // 11
  ].join("\n");
  assertEquals(rejectionLines(source), [4, 5, 6, 7, 8, 9, 10, 11]);
});

Deno.test("formatUnfired lists path:line: text sorted, then the count", () => {
  const sources = {
    "src/core/validate/b.ts": "x\n  c.add(AREA.types, p, 'm', s);\nz",
    "src/core/validate/a.ts": "report.add(\n  AREA.types,\n);\nthis.add(",
  };
  const uncovered = {
    "src/core/validate/b.ts": [1, 2],
    "src/core/validate/a.ts": [4, 1, 2],
  };
  assertEquals(formatUnfired(uncovered, sources), [
    "src/core/validate/a.ts:1: report.add(",
    "src/core/validate/a.ts:4: this.add(",
    "src/core/validate/b.ts:2: c.add(AREA.types, p, 'm', s);",
    "3 unfired rejection sites",
  ]);
});

Deno.test("unfiredExitCode is 1 for a forged uncovered site", () => {
  const formatted = formatUnfired(
    { "src/core/validate/a.ts": [1] },
    { "src/core/validate/a.ts": "report.add(\n);" },
  );
  assertEquals(formatted, [
    "src/core/validate/a.ts:1: report.add(",
    "1 unfired rejection sites",
  ]);
  assertEquals(unfiredExitCode(formatted), 1);
});

Deno.test("unfiredExitCode is 0 when no site is uncovered", () => {
  const formatted = formatUnfired(
    { "src/core/validate/a.ts": [2] },
    { "src/core/validate/a.ts": "report.add(\nconst x = 1;" },
  );
  assertEquals(formatted, ["0 unfired rejection sites"]);
  assertEquals(unfiredExitCode(formatted), 0);
});

Deno.test("rules_unfired handles CRLF LCOV, backslash paths, and CRLF sources", () => {
  const lcov = [
    "TN:",
    "SF:C:\\repo\\src\\core\\validate\\expr.ts",
    "DA:10,0",
    "DA:2,1",
    "DA:4,0",
    "end_of_record",
    "",
  ].join("\r\n");
  assertEquals(parseLcovUncovered(lcov), {
    "C:/repo/src/core/validate/expr.ts": [4, 10],
  });

  const source = [
    "const x = 1;",
    "report.add(",
    "  AREA.types,",
    ");",
  ].join("\r\n");
  assertEquals(rejectionLines(source), [2]);
  assertEquals(
    formatUnfired(
      { "src/core/validate/expr.ts": [2] },
      { "src/core/validate/expr.ts": source },
    ),
    [
      "src/core/validate/expr.ts:2: report.add(",
      "1 unfired rejection sites",
    ],
  );
});
