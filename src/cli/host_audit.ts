// @light-fp adapter
// Static FFI trust-boundary audit for hand-written TypeScript host files
// (`effektive check --audit-host`). Scans only non-generated `.ts`/`.tsx`/
// `.mts`/`.cts` files under the project root using a zero-dependency lexical
// scanner so the packaged CLI bundle stays self-contained and offline-runnable.

import { compareText, lineStarts, positionOf, type Span } from "../core/mod.ts";
import type { HostIo } from "../host/io.ts";

export type HostAuditCode = "host-audit/001" | "host-audit/002";

export interface HostAuditFinding {
  readonly code: HostAuditCode;
  readonly message: string;
  readonly hint: string;
  readonly span: Span;
}

export interface HostAuditReport {
  readonly files: readonly string[];
  readonly findings: readonly HostAuditFinding[];
  readonly texts: ReadonlyMap<string, string>;
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".effektive",
]);

const HOST_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;
const DECL_EXTENSIONS = [".d.ts", ".d.mts", ".d.cts"] as const;
const GENERATED_PREFIX = "// Generated from ";

function isHostTsPath(name: string): boolean {
  if (DECL_EXTENSIONS.some((ext) => name.endsWith(ext))) return false;
  return HOST_EXTENSIONS.some((ext) => name.endsWith(ext));
}

function joinRel(prefix: string, name: string): string {
  return prefix === "" ? name : `${prefix}/${name}`;
}

function joinFs(root: string, rel: string): string {
  if (rel === "") return root;
  return root.endsWith("/") ? `${root}${rel}` : `${root}/${rel}`;
}

type TokenKind = "ident" | "punct" | "other";

interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

interface DirectiveMatch {
  readonly directive: "ts-ignore" | "ts-expect-error" | "ts-nocheck";
  readonly start: number;
  readonly end: number;
}

const REGEX_PRECEDERS = new Set([
  "(",
  ",",
  "=",
  ":",
  "[",
  "!",
  "&",
  "|",
  "?",
  "{",
  "}",
  ";",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
  "~",
  "^",
  "=>",
  "&&",
  "||",
  "??",
  "return",
  "throw",
  "case",
  "yield",
  "await",
  "typeof",
  "void",
  "in",
  "of",
  "new",
]);

const ANGLE_CAST_PRECEDERS = new Set([
  "=",
  "(",
  "[",
  ",",
  ":",
  "?",
  "!",
  ";",
  "{",
  "=>",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&&",
  "||",
  "??",
  "return",
  "throw",
  "yield",
  "await",
]);

const DIRECTIVE_RE = /(?:^|[\s/*])@(ts-ignore|ts-expect-error|ts-nocheck)\b/g;

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) ||
    ch === "_" || ch === "$";
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function scanCommentDirectives(
  commentText: string,
  baseOffset: number,
  out: DirectiveMatch[],
): void {
  DIRECTIVE_RE.lastIndex = 0;
  let match = DIRECTIVE_RE.exec(commentText);
  while (match !== null) {
    const directive = match[1] as DirectiveMatch["directive"];
    const atIndex = commentText.indexOf("@", match.index);
    const start = baseOffset + atIndex;
    out.push({
      directive,
      start,
      end: start + directive.length + 1,
    });
    match = DIRECTIVE_RE.exec(commentText);
  }
}

function tokenizeTypeScript(
  text: string,
): {
  readonly tokens: readonly Token[];
  readonly directives: readonly DirectiveMatch[];
} {
  const tokens: Token[] = [];
  const directives: DirectiveMatch[] = [];
  const templateBraceDepths: number[] = [];
  let braceDepth = 0;
  let i = 0;

  const canStartRegex = (): boolean => {
    const last = tokens[tokens.length - 1];
    return last === undefined || REGEX_PRECEDERS.has(last.text);
  };

  const scanTemplateChunk = (startAt: number): void => {
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        i += 1;
        tokens.push({ kind: "other", text: "`", start: startAt, end: i });
        return;
      }
      if (ch === "$" && text[i + 1] === "{") {
        i += 2;
        tokens.push({ kind: "punct", text: "${", start: i - 2, end: i });
        templateBraceDepths.push(braceDepth);
        braceDepth += 1;
        return;
      }
      i += 1;
    }
    tokens.push({ kind: "other", text: "`", start: startAt, end: i });
  };

  while (i < text.length) {
    const ch = text[i]!;
    const next = text[i + 1];

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      const start = i;
      i += 2;
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i += 1;
      scanCommentDirectives(text.slice(start, i), start, directives);
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      const start = i;
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? text.length : close + 2;
      scanCommentDirectives(text.slice(start, i), start, directives);
      continue;
    }

    // String literal
    if (ch === "'" || ch === '"') {
      const start = i;
      const quote = ch;
      i += 1;
      while (i < text.length && text[i] !== quote && text[i] !== "\n") {
        if (text[i] === "\\") i += 2;
        else i += 1;
      }
      if (i < text.length && text[i] === quote) i += 1;
      tokens.push({ kind: "other", text: quote, start, end: i });
      continue;
    }

    // Template literal
    if (ch === "`") {
      const start = i;
      i += 1;
      scanTemplateChunk(start);
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex()) {
      const start = i;
      i += 1;
      let inClass = false;
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") {
        const rc = text[i]!;
        if (rc === "\\") {
          i += 2;
          continue;
        }
        if (rc === "[") inClass = true;
        else if (rc === "]") inClass = false;
        else if (rc === "/" && !inClass) {
          i += 1;
          while (i < text.length && isIdentStart(text[i]!)) i += 1;
          break;
        }
        i += 1;
      }
      tokens.push({ kind: "other", text: "/", start, end: i });
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < text.length && isIdentPart(text[i]!)) i += 1;
      tokens.push({ kind: "ident", text: text.slice(start, i), start, end: i });
      continue;
    }

    // Number literal
    if (ch >= "0" && ch <= "9") {
      const start = i;
      i += 1;
      while (
        i < text.length &&
        (isIdentPart(text[i]!) || text[i] === ".")
      ) {
        i += 1;
      }
      tokens.push({ kind: "other", text: "0", start, end: i });
      continue;
    }

    // Closing brace may resume a template literal
    if (ch === "}") {
      const start = i;
      i += 1;
      braceDepth = Math.max(0, braceDepth - 1);
      if (
        templateBraceDepths.length > 0 &&
        templateBraceDepths[templateBraceDepths.length - 1] === braceDepth
      ) {
        templateBraceDepths.pop();
        tokens.push({ kind: "punct", text: "}", start, end: i });
        scanTemplateChunk(i);
      } else {
        tokens.push({ kind: "punct", text: "}", start, end: i });
      }
      continue;
    }

    if (ch === "{") {
      braceDepth += 1;
      tokens.push({ kind: "punct", text: "{", start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // Two-character operators used for regex/cast lookbehind
    const two = next === undefined ? "" : `${ch}${next}`;
    if (two === "=>" || two === "&&" || two === "||" || two === "??") {
      tokens.push({ kind: "punct", text: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }

    tokens.push({ kind: "punct", text: ch, start: i, end: i + 1 });
    i += 1;
  }

  return { tokens, directives };
}

/**
 * Audits one hand-written TypeScript host file for FFI boundary escapes:
 * - `host-audit/001`: `as any`, `as never`, `as unknown as ...`, and non-`.tsx`
 *   `<any>`/`<never>` assertions (safe widening `expr as unknown` stays allowed)
 * - `host-audit/002`: `@ts-ignore`, `@ts-expect-error`, and `@ts-nocheck`
 */
export function auditHostSource(
  path: string,
  text: string,
): readonly HostAuditFinding[] {
  const { tokens, directives } = tokenizeTypeScript(text);
  const findings: HostAuditFinding[] = [];
  const isTsx = path.endsWith(".tsx");

  for (const d of directives) {
    findings.push({
      code: "host-audit/002",
      message:
        `\`@${d.directive}\` suppresses TypeScript checks at the host boundary`,
      hint:
        "remove the directive and fix the type mismatch or validate untrusted data through an Effektive checked entry or Schema",
      span: { source: path, start: d.start, end: d.end },
    });
  }

  // Track `import`/`export` `{ ... }` and `* as` specifier clauses so
  // `import { x as any }` or `export * as ns` are never flagged as casts.
  let inSpecifierBraces = 0;
  let expectSpecifierStart = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    const prev = i > 0 ? tokens[i - 1] : undefined;

    if (inSpecifierBraces > 0) {
      if (tok.text === "{") inSpecifierBraces += 1;
      else if (tok.text === "}") inSpecifierBraces -= 1;
      continue;
    }

    if (expectSpecifierStart) {
      if (tok.text === "{") {
        inSpecifierBraces = 1;
        expectSpecifierStart = false;
        continue;
      }
      if (tok.text === "*") {
        // `import * as ns` / `export * as ns`: skip `* as <name>`
        if (tokens[i + 1]?.text === "as" && tokens[i + 2]?.kind === "ident") {
          i += 2;
        }
        expectSpecifierStart = false;
        continue;
      }
      if (
        tok.text === "type" || tok.kind === "ident" || tok.text === ","
      ) {
        // Handle `import type { ... }`, `import def, { ... }`, `import def, * as ns`.
        if (tok.text === "from" || tok.text === "=") {
          expectSpecifierStart = false;
        }
        continue;
      }
      expectSpecifierStart = false;
    }

    if (
      (tok.text === "import" || tok.text === "export") &&
      (prev === undefined || prev.text === ";" || prev.text === "{" ||
        prev.text === "}")
    ) {
      const next = tokens[i + 1];
      const next2 = tokens[i + 2];
      const isExportSpecifier = tok.text === "export" && (
        next?.text === "{" || next?.text === "*" ||
        (next?.text === "type" &&
          (next2?.text === "{" || next2?.text === "*"))
      );
      const isImportSpecifier = tok.text === "import" &&
        next !== undefined && next.text !== "(" && next.text !== ".";
      if (isExportSpecifier || isImportSpecifier) {
        expectSpecifierStart = true;
        continue;
      }
    }

    // `as any`, `as never`, and `as unknown as <T>` (including `(x as unknown) as <T>`)
    if (
      tok.kind === "ident" && tok.text === "as" &&
      prev?.text !== "." && prev?.text !== "?"
    ) {
      const target = tokens[i + 1];
      if (target?.kind === "ident" && target.text === "any") {
        findings.push({
          code: "host-audit/001",
          message:
            "unsafe `as any` assertion bypasses host-boundary type checks",
          hint:
            "avoid `as any`; pass `unknown` into a checked Effektive entry or decode with an exported Schema",
          span: { source: path, start: tok.start, end: target.end },
        });
        continue;
      }
      if (target?.kind === "ident" && target.text === "never") {
        findings.push({
          code: "host-audit/001",
          message:
            "unsafe `as never` assertion bypasses host-boundary type checks",
          hint:
            "avoid `as never`; narrow exhaustively or handle the failing case explicitly",
          span: { source: path, start: tok.start, end: target.end },
        });
        continue;
      }
      if (target?.kind === "ident" && target.text === "unknown") {
        // Look past optional closing `)` to catch both `x as unknown as T`
        // and `(x as unknown) as T`.
        let j = i + 2;
        while (j < tokens.length && tokens[j]!.text === ")") j += 1;
        const secondAs = tokens[j];
        if (secondAs?.kind === "ident" && secondAs.text === "as") {
          const finalTarget = tokens[j + 1];
          const end = finalTarget === undefined
            ? secondAs.end
            : finalTarget.end;
          findings.push({
            code: "host-audit/001",
            message:
              "unsafe `as unknown as` double assertion bypasses host-boundary type checks",
            hint:
              "keep `as unknown` and validate the value through a checked Effektive entry or exported Schema instead of force-casting",
            span: { source: path, start: tok.start, end },
          });
          // Skip past the second `as` so `as unknown as any` reports once.
          i = j + 1;
          continue;
        }
      }
    }

    // Angle-bracket casts `<any>expr` / `<never>expr` in non-.tsx files
    if (
      !isTsx && tok.text === "<" &&
      (prev === undefined || ANGLE_CAST_PRECEDERS.has(prev.text))
    ) {
      const inner = tokens[i + 1];
      const close = tokens[i + 2];
      if (
        inner?.kind === "ident" &&
        (inner.text === "any" || inner.text === "never") &&
        close?.text === ">"
      ) {
        findings.push({
          code: "host-audit/001",
          message:
            `unsafe \`<${inner.text}>\` assertion bypasses host-boundary type checks`,
          hint:
            `avoid \`<${inner.text}>\`; pass \`unknown\` into a checked Effektive entry or decode with an exported Schema`,
          span: { source: path, start: tok.start, end: close.end },
        });
      }
    }
  }

  return findings.sort((a, b) =>
    compareText(a.span.source, b.span.source) ||
    a.span.start - b.span.start ||
    compareText(a.code, b.code)
  );
}

/**
 * Walks the project directory under `root`, skips generated `.ts` modules
 * paired with `.eff` sources, and audits every hand-written host TypeScript
 * file for FFI boundary escapes.
 */
export function auditHostProject(
  io: HostIo,
  root: string,
  generatedTsPaths: ReadonlySet<string>,
): HostAuditReport {
  const files: string[] = [];
  const findings: HostAuditFinding[] = [];
  const texts = new Map<string, string>();

  const walk = (relDir: string): void => {
    const absDir = joinFs(root, relDir);
    const listed = io.fs.list(absDir);
    if (!listed.ok) return;
    const entries = [...listed.value].sort((a, b) =>
      compareText(a.name, b.name)
    );
    for (const entry of entries) {
      if (entry.isDirectory && IGNORED_DIRS.has(entry.name)) continue;
      const rel = joinRel(relDir, entry.name);
      const abs = joinFs(root, rel);
      const kind = io.fs.entryKind(abs);
      if (!kind.ok || kind.value === "symlink") continue;
      if (entry.isDirectory) {
        walk(rel);
        continue;
      }
      if (!isHostTsPath(entry.name)) continue;
      if (generatedTsPaths.has(rel)) continue;
      const text = io.fs.readText(abs);
      if (!text.ok) continue;
      if (text.value.startsWith(GENERATED_PREFIX)) continue;
      files.push(rel);
      texts.set(rel, text.value);
      for (const finding of auditHostSource(rel, text.value)) {
        findings.push(finding);
      }
    }
  };

  walk("");
  return { files, findings, texts };
}

const PRETTY_WIDTH = 78;

/** Formats host-audit findings in standard or Elm-style `--pretty` output. */
export function formatHostAudit(
  report: HostAuditReport,
  pretty: boolean,
): readonly string[] {
  const startsCache = new Map<string, Uint32Array>();
  const locOf = (path: string, offset: number) => {
    const text = report.texts.get(path) ?? "";
    let starts = startsCache.get(path);
    if (starts === undefined) {
      starts = lineStarts(text);
      startsCache.set(path, starts);
    }
    return positionOf(starts, text, offset);
  };

  if (!pretty) {
    return report.findings.map((f) => {
      const at = locOf(f.span.source, f.span.start);
      return `${f.span.source}:${at.line}:${at.column}: error ${f.code}: ${f.message}`;
    });
  }

  const out: string[] = [];
  for (const [index, f] of report.findings.entries()) {
    if (index > 0) out.push("");
    const startAt = locOf(f.span.source, f.span.start);
    const endAt = locOf(f.span.source, f.span.end);
    const left = `-- ERROR [${f.code}] `;
    const right = ` ${f.span.source}:${startAt.line}:${startAt.column}`;
    const fill = Math.max(2, PRETTY_WIDTH - left.length - right.length);
    out.push(`${left}${"-".repeat(fill)}${right}`);
    out.push("");
    out.push(f.message);
    const text = report.texts.get(f.span.source);
    if (text !== undefined) {
      const allLines = text.split(/\r\n|\n|\r/);
      const target = allLines[startAt.line - 1];
      if (target !== undefined) {
        const gutterWidth = String(startAt.line).length;
        const pad = (label: string): string => label.padStart(gutterWidth, " ");
        out.push("");
        out.push(`${pad(String(startAt.line))} | ${target}`);
        const col = Math.max(0, startAt.column - 1);
        const rawWidth = endAt.line === startAt.line
          ? endAt.column - startAt.column
          : target.length - col;
        out.push(
          `${pad("")} | ${" ".repeat(col)}${"^".repeat(Math.max(1, rawWidth))}`,
        );
      }
    }
    out.push("");
    out.push(`Hint: ${f.hint}`);
  }
  return out;
}
