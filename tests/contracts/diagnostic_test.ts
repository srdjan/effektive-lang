// @light-fp adapter
// The diagnostic model contract: the one shape every stage publishes. This pins
// makeDiagnostic, the code registry, and the normalize step (sort + dedupe).

import { assert, assertEquals } from "@std/assert";
import {
  categoryOf,
  describeCode,
  makeDiagnostic,
  normalizeDiagnostics,
  registeredCodes,
} from "../../src/core/mod.ts";

Deno.test("makeDiagnostic carries code, category, severity, message, and span", () => {
  const diagnostic = makeDiagnostic("syntax/001", "bad token", {
    source: "a.eff",
    start: 0,
    end: 1,
  });
  assertEquals(diagnostic.code, "syntax/001");
  assertEquals(diagnostic.category, "syntax");
  assertEquals(diagnostic.severity, "error");
  assertEquals(diagnostic.message, "bad token");
  assertEquals(diagnostic.span, { source: "a.eff", start: 0, end: 1 });
});

Deno.test("normalizeDiagnostics sorts and dedupes", () => {
  const later = makeDiagnostic("syntax/001", "m", {
    source: "f",
    start: 2,
    end: 2,
  });
  const earlier = makeDiagnostic("syntax/001", "m", {
    source: "f",
    start: 0,
    end: 1,
  });
  const duplicate = makeDiagnostic("syntax/001", "m", {
    source: "f",
    start: 0,
    end: 1,
  });
  const normalized = normalizeDiagnostics([later, earlier, duplicate]);
  assertEquals(normalized.length, 2);
  assertEquals(normalized[0]!.span.start, 0);
});

Deno.test("every registered code has a category and a description", () => {
  const codes = registeredCodes();
  assert(codes.length > 0, "the code registry should not be empty");
  for (const code of codes) {
    assertEquals(categoryOf(code), code.slice(0, code.indexOf("/")));
    assert(describeCode(code).length > 0, `${code} should have a description`);
  }
});
