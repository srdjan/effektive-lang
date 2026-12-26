// @light-fp adapter
// Output lines. A diagnostic prints as `path:line:column: error code: message`.
// Each related location of a diagnostic prints on the next line as
// `path:line:column: note: message`. The path is root-relative. The line and
// the column are one-based, and the column counts UTF-16 code units.

import {
  compareText,
  type Diagnostic,
  type DiagnosticCode,
  lineStarts,
  positionOf,
  repairCode,
  type Span,
  type TscMapping,
} from "../core/mod.ts";

/** The text of a file by its root-relative path, or undefined. */
export type TextOf = (path: string) => string | undefined;

/** One line: the message of a diagnostic may have several lines, so join them. */
function oneLine(message: string): string {
  return message.split(/\r\n|\n|\r/).map((line) => line.trim()).filter((line) =>
    line !== ""
  ).join(" ");
}

class Positions {
  private readonly starts = new Map<string, Uint32Array>();

  constructor(private readonly textOf: TextOf) {}

  of(path: string, offset: number): { line: number; column: number } {
    const text = this.textOf(path);
    if (text === undefined) return { line: 1, column: 1 };
    let starts = this.starts.get(path);
    if (starts === undefined) {
      starts = lineStarts(text);
      this.starts.set(path, starts);
    }
    return positionOf(starts, text, offset);
  }
}

interface Located {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly code: string;
  readonly message: string;
  /** The note lines that follow the diagnostic line, in the order given. */
  readonly notes?: readonly Note[];
}

interface Note {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

function compareLocated(a: Located, b: Located): number {
  return compareText(a.path, b.path) || a.line - b.line ||
    a.column - b.column || compareText(a.code, b.code) ||
    compareText(a.message, b.message) ||
    compareText(lines(a).join("\n"), lines(b).join("\n"));
}

function locate(
  positions: Positions,
  span: Span,
  code: string,
  message: string,
  related: NonNullable<Diagnostic["related"]> = [],
): Located {
  const at = positions.of(span.source, span.start);
  const notes = related.map((r): Note => {
    const noteAt = positions.of(r.span.source, r.span.start);
    return {
      path: r.span.source,
      line: noteAt.line,
      column: noteAt.column,
      message: r.message,
    };
  });
  return {
    path: span.source,
    line: at.line,
    column: at.column,
    code,
    message,
    notes,
  };
}

function lines(located: Located): string[] {
  const head =
    `${located.path}:${located.line}:${located.column}: error ${located.code}: ${
      oneLine(located.message)
    }`;
  const notes = (located.notes ?? []).map((n) =>
    `${n.path}:${n.line}:${n.column}: note: ${oneLine(n.message)}`
  );
  return [head, ...notes];
}

/** The output lines of the diagnostics, sorted by path, position, and code. */
export function formatDiagnostics(
  diagnostics: readonly Diagnostic[],
  textOf: TextOf,
): string[] {
  const positions = new Positions(textOf);
  return diagnostics.map((d) =>
    locate(positions, d.span, d.code, d.message, d.related)
  ).sort(compareLocated).flatMap(lines);
}

const PRETTY_WIDTH = 78;

function prettyHeader(
  code: DiagnosticCode,
  path: string,
  line: number,
  column: number,
): string {
  const left = `-- ERROR [${code}] `;
  const right = ` ${path}:${line}:${column}`;
  const fill = Math.max(2, PRETTY_WIDTH - left.length - right.length);
  return `${left}${"-".repeat(fill)}${right}`;
}

function sourceLines(text: string): string[] {
  return text.split(/\r\n|\n|\r/);
}

function spanSnippet(
  positions: Positions,
  textOf: TextOf,
  span: Span,
  contextBefore: boolean,
): string[] {
  const text = textOf(span.source);
  if (text === undefined) return [];
  const all = sourceLines(text);
  const startAt = positions.of(span.source, span.start);
  const endAt = positions.of(span.source, span.end);
  const target = all[startAt.line - 1];
  if (target === undefined) return [];
  const gutterWidth = String(startAt.line).length;
  const pad = (label: string): string => label.padStart(gutterWidth, " ");
  const out: string[] = [];
  if (contextBefore && startAt.line > 1) {
    const previous = all[startAt.line - 2];
    if (previous !== undefined) {
      out.push(`${pad(String(startAt.line - 1))} | ${previous}`);
    }
  }
  out.push(`${pad(String(startAt.line))} | ${target}`);
  const col = Math.max(0, startAt.column - 1);
  const rawWidth = endAt.line === startAt.line
    ? endAt.column - startAt.column
    : target.length - col;
  const width = Math.max(1, rawWidth);
  out.push(`${pad("")} | ${" ".repeat(col)}${"^".repeat(width)}`);
  return out;
}

/** The diagnostics with their positions, in the order of the output. */
function inOrder(
  positions: Positions,
  diagnostics: readonly Diagnostic[],
): { readonly diagnostic: Diagnostic; readonly located: Located }[] {
  return diagnostics.map((d) => ({
    diagnostic: d,
    located: locate(positions, d.span, d.code, d.message, d.related),
  })).sort((a, b) => compareLocated(a.located, b.located));
}

/** The repair hint that a diagnostic shows. */
function hintOf(diagnostic: Diagnostic): string {
  return oneLine(diagnostic.hint ?? repairCode(diagnostic.code));
}

/** A span as the file and the one-based positions of its start and its end. */
function rangeOf(positions: Positions, span: Span) {
  const start = positions.of(span.source, span.start);
  const end = positions.of(span.source, span.end);
  return {
    path: span.source,
    line: start.line,
    column: start.column,
    endLine: end.line,
    endColumn: end.column,
  };
}

/** Formats the diagnostics as one JSON object, in the order of the text output. */
export function formatDiagnosticsJson(
  diagnostics: readonly Diagnostic[],
  textOf: TextOf,
): string {
  const positions = new Positions(textOf);
  const entries = inOrder(positions, diagnostics).map(({ diagnostic: d }) => ({
    code: d.code,
    message: oneLine(d.message),
    ...rangeOf(positions, d.span),
    hint: hintOf(d),
    related: (d.related ?? []).map((rel) => ({
      ...rangeOf(positions, rel.span),
      message: oneLine(rel.message),
    })),
  }));
  return JSON.stringify({ diagnostics: entries }, null, 2);
}

/**
 * Formats diagnostics in an Elm-style multi-line layout with source excerpts,
 * carets, inline related locations, and specific or code-level repair hints.
 */
export function formatDiagnosticsPretty(
  diagnostics: readonly Diagnostic[],
  textOf: TextOf,
): string[] {
  const positions = new Positions(textOf);
  const ordered = inOrder(positions, diagnostics);
  const out: string[] = [];
  for (const [index, entry] of ordered.entries()) {
    if (index > 0) out.push("");
    const d = entry.diagnostic;
    const loc = entry.located;
    out.push(prettyHeader(d.code, loc.path, loc.line, loc.column));
    out.push("");
    out.push(oneLine(d.message));
    const snippet = spanSnippet(positions, textOf, d.span, true);
    if (snippet.length > 0) {
      out.push("");
      for (const line of snippet) out.push(line);
    }
    for (const rel of d.related ?? []) {
      const at = positions.of(rel.span.source, rel.span.start);
      out.push("");
      out.push(
        `Note: ${
          oneLine(rel.message)
        } (${rel.span.source}:${at.line}:${at.column})`,
      );
      for (const line of spanSnippet(positions, textOf, rel.span, false)) {
        out.push(line);
      }
    }
    out.push("");
    out.push(`Hint: ${hintOf(d)}`);
  }
  return out;
}

/**
 * The output lines of the mapped `deno check` diagnostics. A source or a
 * generated diagnostic prints with the code `TS<number>`.
 */
export function formatTscMappings(
  mappings: readonly TscMapping[],
  textOf: TextOf,
): string[] {
  const positions = new Positions(textOf);
  const located: Located[] = mappings.map((mapping): Located => {
    switch (mapping.tag) {
      case "source":
        return locate(
          positions,
          mapping.span,
          `TS${mapping.tsCode}`,
          mapping.message,
        );
      case "generated":
        return {
          path: mapping.file,
          line: mapping.line,
          column: mapping.column,
          code: `TS${mapping.tsCode}`,
          message: mapping.message,
        };
    }
  });
  return located.sort(compareLocated).flatMap(lines);
}
