// @light-fp adapter
// LSP positions and file URIs. A position is a zero-based line and a zero-based
// UTF-16 character, the same unit as a JavaScript string index, so no encoding
// conversion is needed. Line ends follow `lineStarts`: `\n`, `\r\n`, or a lone
// `\r`. A position inside a surrogate pair is not corrected.

import * as posix from "@std/path/posix";
import * as windows from "@std/path/windows";
import { caught, lineIndexOf, lineStarts, type Span } from "../core/mod.ts";
import type { Position, Range, TextChange } from "./protocol.ts";

export type PathPlatform = "posix" | "windows";

export const DEFAULT_PATH_PLATFORM: PathPlatform = Deno.build.os === "windows"
  ? "windows"
  : "posix";

export interface PathOps {
  readonly platform: PathPlatform;
  readonly separator: "/" | "\\";
  readonly basename: (path: string) => string;
  readonly dirname: (path: string) => string;
  readonly isAbsolute: (path: string) => boolean;
  readonly join: (...paths: string[]) => string;
  readonly relative: (from: string, to: string) => string;
  readonly fromFileUrl: (url: URL | string) => string;
  readonly toFileUrl: (path: string) => URL;
}

const POSIX_PATH_OPS: PathOps = {
  platform: "posix",
  separator: "/",
  basename: posix.basename,
  dirname: posix.dirname,
  isAbsolute: posix.isAbsolute,
  join: posix.join,
  relative: posix.relative,
  fromFileUrl: posix.fromFileUrl,
  toFileUrl: posix.toFileUrl,
};

const WINDOWS_PATH_OPS: PathOps = {
  platform: "windows",
  separator: "\\",
  basename: windows.basename,
  dirname: windows.dirname,
  isAbsolute: windows.isAbsolute,
  join: windows.join,
  relative: windows.relative,
  fromFileUrl: windows.fromFileUrl,
  toFileUrl: windows.toFileUrl,
};

export function pathOpsFor(
  platform: PathPlatform = DEFAULT_PATH_PLATFORM,
): PathOps {
  return platform === "windows" ? WINDOWS_PATH_OPS : POSIX_PATH_OPS;
}

/** Offset of the end of line `line`, before its terminator. */
export function lineEnd(
  text: string,
  starts: Uint32Array,
  line: number,
): number {
  if (line + 1 >= starts.length) return text.length;
  let end = starts[line + 1];
  if (text.charCodeAt(end - 1) === 0x0a) end--;
  if (end > starts[line] && text.charCodeAt(end - 1) === 0x0d) end--;
  return end;
}

/**
 * Position to string offset. A character past the end of its line gives the
 * line end. A line past the last line gives the text end. A negative value
 * counts as 0.
 */
export function positionToOffset(
  text: string,
  starts: Uint32Array,
  position: Position,
): number {
  if (position.line >= starts.length) return text.length;
  const line = Math.max(0, position.line);
  const start = starts[line];
  return Math.min(
    start + Math.max(0, position.character),
    lineEnd(text, starts, line),
  );
}

/** String offset to position. An offset outside the text clamps; one inside a terminator gives the line end. */
export function offsetToPosition(
  text: string,
  starts: Uint32Array,
  offset: number,
): Position {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const line = lineIndexOf(starts, clamped);
  const end = lineEnd(text, starts, line);
  return { line, character: Math.min(clamped, end) - starts[line] };
}

export function spanToRange(
  text: string,
  starts: Uint32Array,
  span: Span,
): Range {
  return {
    start: offsetToPosition(text, starts, span.start),
    end: offsetToPosition(text, starts, span.end),
  };
}

/** Converts spans to ranges, with one line-start table for each path. */
export function rangeConverter(
  textOf: (path: string) => string,
): (span: Span) => Range {
  const tables = new Map<string, Uint32Array>();
  return (span) => {
    const text = textOf(span.source);
    let table = tables.get(span.source);
    if (table === undefined) {
      table = lineStarts(text);
      tables.set(span.source, table);
    }
    return spanToRange(text, table, span);
  };
}

/**
 * Applies change events in order. A change with a range replaces that range. A
 * change without a range replaces the whole text. A range whose end lies before
 * its start counts as empty at the start.
 */
export function applyContentChanges(
  text: string,
  changes: readonly TextChange[],
): string {
  let current = text;
  for (const change of changes) {
    if (change.range === undefined) {
      current = change.text;
      continue;
    }
    const starts = lineStarts(current);
    const from = positionToOffset(current, starts, change.range.start);
    const to = Math.max(
      from,
      positionToOffset(current, starts, change.range.end),
    );
    current = current.slice(0, from) + change.text + current.slice(to);
  }
  return current;
}

/** The file path of a `file:` URI, or undefined for any other URI or a malformed one. */
export function uriToPath(
  uri: string,
  platform: PathPlatform = DEFAULT_PATH_PLATFORM,
): string | undefined {
  const ops = pathOpsFor(platform);
  const path = caught(() => {
    const url = new URL(uri);
    return url.protocol === "file:" ? ops.fromFileUrl(url) : undefined;
  });
  return path.ok ? path.value : undefined;
}

/** The `file:` URI of an absolute path, or undefined for a relative path. */
export function pathToUri(
  path: string,
  platform: PathPlatform = DEFAULT_PATH_PLATFORM,
): string | undefined {
  const ops = pathOpsFor(platform);
  return ops.isAbsolute(path) ? ops.toFileUrl(path).href : undefined;
}
