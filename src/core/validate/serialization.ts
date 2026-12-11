// The Serialization area (spec, "Equations and validation"): sets are sorted
// and unique, literals are finite, and source spans refer to supplied text.
// The walk reads the whole module as plain data, so it finds every set, number,
// and span, whichever node holds it.
//
// A span in an import payload belongs to the imported module. Its source is
// not one of `ir.sources`. The walk checks such a span against the text only
// when the caller supplies that text.

import { setFrom } from "../runtime.ts";
import type { ModuleIR, Span } from "../ir.ts";
import { isRecord } from "./guards.ts";
import { AREA, moduleSpan, type Report } from "./report.ts";

/**
 * The nesting bound for the serialization walk. Above the 1536-level type depth
 * bound (plus declaration/field wrappers), deep forged IR gets a serialization
 * finding instead of overflowing the JavaScript call stack.
 */
const MAX_WALK_DEPTH = 2048;

function isSortedUnique(items: readonly unknown[]): boolean {
  let previous: string | undefined;
  for (const item of items) {
    if (typeof item !== "string") return false;
    if (previous !== undefined && previous >= item) return false;
    previous = item;
  }
  return true;
}

function asSpan(value: unknown): Span | undefined {
  if (
    isRecord(value) && typeof value.source === "string" &&
    typeof value.start === "number" && typeof value.end === "number"
  ) {
    return { source: value.source, start: value.start, end: value.end };
  }
  return undefined;
}

export function checkSerialization(
  ir: ModuleIR,
  sources: ReadonlyMap<string, string>,
  report: Report,
): Report {
  const fallback: Span = moduleSpan(ir);
  const own = setFrom<string>(ir.sources);
  if (ir.format !== "light-functional-ir" || ir.version !== 15) {
    report = report.add(
      AREA.serialization,
      "format",
      `expected the format light-functional-ir version 15, recorded ${
        String(ir.format)
      } version ${String(ir.version)}`,
      fallback,
    );
  }
  if (!isSortedUnique(ir.sources)) {
    report = report.add(
      AREA.serialization,
      "sources",
      `sources must be sorted and unique, recorded [${ir.sources.join(", ")}]`,
      fallback,
    );
  }
  for (const entry of ir.sources.entries()) {
    const source = entry[1];
    const i = entry[0];
    if (!sources.has(source)) {
      report = report.add(
        AREA.serialization,
        `sources[${i}]`,
        `the source ${source} is not among the supplied source texts`,
        fallback,
      );
    }
  }

  function checkSpan(
    current: Report,
    span: Span,
    path: string,
    payload: boolean,
  ): Report {
    function fail(what: string): Report {
      return current.add(
        AREA.serialization,
        path,
        what,
        span,
      );
    }
    if (!Number.isInteger(span.start) || !Number.isInteger(span.end)) {
      return fail("a span has integer offsets");
    }
    if (span.start < 0 || span.end < span.start) {
      return fail(
        `a span needs 0 <= start <= end, recorded ${span.start}..${span.end}`,
      );
    }
    const text = sources.get(span.source);
    if (!payload) {
      if (!own.has(span.source)) {
        return fail(
          `the source ${span.source} is not listed in the sources of the module`,
        );
      }
      if (text === undefined) {
        return fail(
          `the source ${span.source} is not among the supplied source texts`,
        );
      }
    }
    if (text !== undefined && span.end > text.length) {
      return fail(
        `the span ${span.start}..${span.end} ends after the end of ${span.source}, which has ${text.length} code units`,
      );
    }
    return current;
  }

  function walk(
    currentReport: Report,
    value: unknown,
    path: string,
    payload: boolean,
    current: Span,
    depth: number,
  ): Report {
    if (depth > MAX_WALK_DEPTH) {
      return currentReport.add(
        AREA.serialization,
        path,
        `IR nesting exceeds ${MAX_WALK_DEPTH} levels`,
        current,
      );
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return currentReport.add(
          AREA.serialization,
          path,
          `a number must be finite, recorded ${value}`,
          current,
        );
      }
      return currentReport;
    }
    if (Array.isArray(value)) {
      for (const entry of value.entries()) {
        const item = entry[1];
        const i = entry[0];
        currentReport = walk(
          currentReport,
          item,
          `${path}[${i}]`,
          payload,
          current,
          depth + 1,
        );
      }
      return currentReport;
    }
    if (!isRecord(value)) return currentReport;
    const nodeSpan = asSpan(value.span);
    const here = nodeSpan ?? current;
    for (const key of Object.keys(value)) {
      const child = value[key];
      const at = path === "" ? key : `${path}.${key}`;
      if (
        (key === "failures" || key === "requirements" ||
          key === "decodeRequirements" || key === "encodeRequirements" ||
          key === "provides") &&
        Array.isArray(child) &&
        !isSortedUnique(child)
      ) {
        currentReport = currentReport.add(
          AREA.serialization,
          at,
          `an effect set is sorted and unique, recorded [${child.join(", ")}]`,
          here,
        );
      }
      if (key === "span") {
        if (nodeSpan === undefined) {
          currentReport = currentReport.add(
            AREA.serialization,
            at,
            "a span has a source and two offsets",
            here,
          );
        } else {
          currentReport = checkSpan(currentReport, nodeSpan, at, payload);
        }
        continue;
      }
      currentReport = walk(
        currentReport,
        child,
        at,
        payload || (path === "" && key === "imports"),
        here,
        depth + 1,
      );
    }
    return currentReport;
  }
  return walk(report, ir, "", false, fallback, 0);
}
