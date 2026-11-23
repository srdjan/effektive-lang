// @light-fp adapter
// The request handlers of the language features:
// hover, definition, document symbols, generated TypeScript, save, and stats,
// and the editor queries: references, rename, completion, signature help,
// semantic tokens, code actions, and inlay hints. Rename, code actions, and
// the other editor queries check that the revision matches the current text.
// Each handler calls `ctx.projects.forRequest`, which flushes a dirty project
// first, so that no answer comes from an old revision.
//
// This file imports only types from `handler.ts`. The server imports the values
// of this file.

import { BACKEND_UNAVAILABLE_TEXT } from "../core/typescript.ts";
import {
  completionsAt,
  CONFIG_FILE,
  contractActionsAt,
  definitionAt,
  documentSymbols,
  type EditorSymbol,
  type EditorSymbolKind,
  failsClauseActionsAt,
  hoverAt,
  inlayHintsAt,
  isModulePath,
  joinPath,
  lineStarts,
  prepareRenameAt,
  referencesAt,
  renameAt,
  type Result,
  type Revision,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  semanticClassifications,
  signatureHelpAt,
  type SourceEdit,
  type Span,
} from "../core/mod.ts";
import {
  offsetToPosition,
  positionToOffset,
  rangeConverter,
  spanToRange,
} from "./positions.ts";
import { ErrorCodes } from "./jsonrpc.ts";
import type {
  CodeActionParams,
  DocumentSymbol,
  EditorPositionParams,
  Hover,
  InlayHintParams,
  Location,
  PositionParams,
  Range,
  ReferencesParams,
  RenameParams,
  StatsResult,
  TextDocumentParams,
} from "./protocol.ts";
import { SymbolKind } from "./protocol.ts";
import type { ProjectState } from "./projects.ts";
import type { RequestFailure, ServerContext } from "./handler.ts";

type Answer = Result<unknown, RequestFailure>;

function answer(value: unknown): Answer {
  return { ok: true, value };
}

const stale = (): Answer => ({
  ok: false,
  error: {
    code: ErrorCodes.contentModified,
    message:
      "The document changed; request this edit again using the current text.",
  },
});

/**
 * Converts spans to ranges against the texts that the revision used, with one
 * line table for each file. A span of a file that the revision lacks has no range.
 */
function spanRanges(revision: Revision): (span: Span) => Range | undefined {
  const texts = revision.sourceTexts();
  const convert = rangeConverter((path) => texts.get(path) ?? "");
  return (span) => texts.has(span.source) ? convert(span) : undefined;
}

/** The place of a request: the project, its newest good revision, the file, and the offset. */
interface Cursor {
  readonly project: ProjectState;
  readonly revision: Revision;
  readonly path: string;
  readonly offset: number;
  readonly text: string;
}

/** The cursor of a position request, or undefined when there is no good revision or text. */
function cursorOf(
  params: EditorPositionParams,
  ctx: ServerContext,
): Cursor | undefined {
  const found = ctx.projects.forRequest(params.textDocument.uri);
  if (found === undefined) return undefined;
  const { project, path } = found;
  const revision = project.lastGood;
  if (revision === undefined) return undefined;
  const text = revision.sourceTexts().get(path);
  if (text === undefined) return undefined;
  const offset = positionToOffset(text, lineStarts(text), params.position);
  return { project, revision, path, offset, text };
}

/**
 * The cursor of a position request on a current revision. The project must have
 * no configuration error, and the revision text must equal the open or disk text
 * and the requested document version. Hover and definition do not ask for this
 * check.
 */
function currentCursorOf(
  params: EditorPositionParams,
  ctx: ServerContext,
): Cursor | undefined {
  const cursor = cursorOf(params, ctx);
  if (cursor === undefined) return undefined;
  const { project, path, text } = cursor;
  if (project.configError !== undefined) return undefined;
  const open = project.open.get(path);
  if (
    (open?.text ?? project.disk.get(path)) !== text ||
    params.documentVersion !== undefined &&
      open?.version !== params.documentVersion
  ) return undefined;
  return cursor;
}

/** The location of a span, or undefined when the text or the URI is not known. */
function locationOf(
  cursor: Cursor,
  rangeOf: (span: Span) => Range | undefined,
  span: Span,
): Location | undefined {
  const range = rangeOf(span);
  const uri = cursor.project.uriFor(span.source);
  return range === undefined || uri === undefined ? undefined : { uri, range };
}

// ---- Hover ------------------------------------------------------------------

function fenced(language: string, body: string): string {
  return "```" + language + "\n" + body + "\n```";
}

/** `textDocument/hover`. */
export function hoverRequest(
  params: PositionParams,
  ctx: ServerContext,
): Answer {
  const cursor = cursorOf(params, ctx);
  if (cursor === undefined) return answer(null);
  const { revision } = cursor;
  const hit = hoverAt(
    revision,
    cursor.path,
    cursor.offset,
    cursor.project.outputs,
  );
  if (hit === undefined) return answer(null);
  const range = spanRanges(revision)(hit.span);
  if (range === undefined) return answer(null);
  let value = fenced("effektive", hit.contract);
  if (hit.backend?.tag === "type") {
    value += "\n\n" + fenced("typescript", hit.backend.text);
  } else if (hit.backend?.tag === "unavailable") {
    value += "\n\n" + BACKEND_UNAVAILABLE_TEXT;
  }
  const result: Hover = { contents: { kind: "markdown", value }, range };
  return answer(result);
}

/** `textDocument/definition`. */
export function definitionRequest(
  params: PositionParams,
  ctx: ServerContext,
): Answer {
  const cursor = cursorOf(params, ctx);
  if (cursor === undefined) return answer(null);
  const { revision } = cursor;
  const span = definitionAt(revision, cursor.path, cursor.offset);
  if (span === undefined) return answer(null);
  return answer(locationOf(cursor, spanRanges(revision), span) ?? null);
}

// ---- Document symbols -------------------------------------------------------

const SYMBOL_KINDS: Readonly<Record<EditorSymbolKind, number>> = {
  function: SymbolKind.Function,
  constant: SymbolKind.Constant,
  type: SymbolKind.Struct,
  error: SymbolKind.Class,
  service: SymbolKind.Interface,
  method: SymbolKind.Method,
  provider: SymbolKind.Variable,
};

function convertSymbol(
  symbol: EditorSymbol,
  text: string,
  starts: Uint32Array,
): DocumentSymbol {
  const base = {
    name: symbol.name,
    kind: SYMBOL_KINDS[symbol.kind],
    range: spanToRange(text, starts, symbol.span),
    selectionRange: spanToRange(text, starts, symbol.nameSpan),
  };
  return symbol.children.length === 0 ? base : {
    ...base,
    children: symbol.children.map((child) =>
      convertSymbol(child, text, starts)
    ),
  };
}

/**
 * `textDocument/documentSymbol`. The text is the open document, else
 * the disk text, else the text of the revision. Without a revision, the file is
 * parsed on its own.
 */
export function documentSymbolRequest(
  params: TextDocumentParams,
  ctx: ServerContext,
): Answer {
  const found = ctx.projects.forRequest(params.textDocument.uri);
  if (found === undefined) return answer(null);
  const { project, path } = found;
  const text = project.open.get(path)?.text ?? project.disk.get(path) ??
    project.lastGood?.sourceTexts().get(path);
  if (text === undefined) return answer(null);
  const starts = lineStarts(text);
  const symbols = documentSymbols(project.lastGood, path, text);
  return answer(symbols.map((symbol) => convertSymbol(symbol, text, starts)));
}

/** `effektive/generatedTypeScript`. */
export function generatedTypeScriptRequest(
  params: TextDocumentParams,
  ctx: ServerContext,
): Answer {
  const uri = params.textDocument.uri;
  return answer(ctx.generated.request(uri, ctx.projects.forRequest(uri)));
}

/**
 * `textDocument/didSave`. A save of a `.eff` or `.effi`
 * document of a known project starts a save round, which brings every output
 * of the project up to date from the disk texts. The round does nothing when
 * `writeOnSave` is false.
 */
export function didSave(params: TextDocumentParams, ctx: ServerContext): void {
  const found = ctx.projects.lookup(params.textDocument.uri);
  if (found === undefined) return;
  if (!isModulePath(found.path)) return;
  ctx.projects.saveRound(found.project);
}

/** `effektive/stats`. */
export function statsRequest(
  params: TextDocumentParams,
  ctx: ServerContext,
): Answer {
  const found = ctx.projects.forRequest(params.textDocument.uri);
  if (found === undefined) return answer(null);
  const { project } = found;
  const revision = project.lastGood;
  const { parses, checks, lowerings } = project.program.counts();
  const { emits } = project.outputs.counts;
  const result: StatsResult = {
    revision: revision?.number ?? 0,
    rechecked: revision === undefined ? [] : [...revision.rechecked],
    counts: { parses, checks, lowerings, emits },
    delta: {
      interfaceChanged: [...(project.lastDelta?.interfaceChanged ?? [])],
      modeChanged: [...(project.lastDelta?.modeChanged ?? [])],
    },
    typeTableSize: revision?.types.size() ?? 0,
    memory: ctx.memory(),
  };
  return answer(result);
}

// ---- Editor queries ---------------------------------------------------------

function freshProject(cursor: Cursor, ctx: ServerContext): boolean {
  const { project, revision } = cursor;
  const config = project.open.get(CONFIG_FILE)?.text;
  const diskConfig = config === undefined
    ? ctx.fs.readText(joinPath(project.root, CONFIG_FILE))
    : undefined;
  const currentConfig = config ??
    (diskConfig?.ok ? diskConfig.value : undefined);
  if (
    currentConfig === undefined ||
    currentConfig !== project.current.get(CONFIG_FILE)
  ) return false;
  for (const [path, text] of revision.sourceTexts()) {
    const open = project.open.get(path);
    if (open !== undefined) { if (open.text !== text) return false; }
    else {
      const disk = ctx.fs.readText(joinPath(project.root, path));
      if (!disk.ok || disk.value !== text) return false;
    }
  }
  return true;
}

function workspaceEdit(
  cursor: Cursor,
  edits: readonly SourceEdit[],
): unknown {
  const grouped = new Map<string, SourceEdit[]>();
  for (const edit of edits) {
    const group = grouped.get(edit.span.source) ?? [];
    group.push(edit);
    grouped.set(edit.span.source, group);
  }
  return {
    documentChanges: [...grouped].map(([path, changes]) => {
      const text = cursor.revision.sourceTexts().get(path) ?? "";
      const starts = lineStarts(text);
      return {
        textDocument: {
          uri: cursor.project.uriFor(path),
          version: cursor.project.open.get(path)?.version ?? null,
        },
        edits: changes.map((change) => ({
          range: spanToRange(text, starts, change.span),
          newText: change.text,
        })),
      };
    }),
  };
}

export function referencesRequest(
  params: ReferencesParams,
  ctx: ServerContext,
): Answer {
  const cursor = currentCursorOf(params, ctx);
  if (cursor === undefined) return answer([]);
  const rangeOf = spanRanges(cursor.revision);
  return answer(
    referencesAt(
      cursor.revision,
      cursor.path,
      cursor.offset,
      params.includeDeclaration,
    ).map((span) => locationOf(cursor, rangeOf, span)).filter((loc) =>
      loc !== undefined
    ),
  );
}

export function prepareRenameRequest(
  params: EditorPositionParams,
  ctx: ServerContext,
): Answer {
  const cursor = currentCursorOf(params, ctx);
  if (cursor === undefined || !freshProject(cursor, ctx)) return stale();
  const prepared = prepareRenameAt(
    cursor.revision,
    cursor.path,
    cursor.offset,
  );
  return answer(
    prepared === undefined ? null : {
      range: spanToRange(
        cursor.text,
        lineStarts(cursor.text),
        prepared.span,
      ),
      placeholder: prepared.name,
    },
  );
}

export function renameRequest(
  params: RenameParams,
  ctx: ServerContext,
): Answer {
  const cursor = currentCursorOf(params, ctx);
  if (cursor === undefined || !freshProject(cursor, ctx)) return stale();
  const result = renameAt(
    cursor.revision,
    cursor.path,
    cursor.offset,
    params.newName,
  );
  return result.ok ? answer(workspaceEdit(cursor, result.value)) : {
    ok: false,
    error: { code: ErrorCodes.invalidParams, message: result.error },
  };
}

const completionKinds = {
  variable: 6,
  function: 3,
  type: 7,
  class: 7,
  interface: 8,
  method: 2,
  property: 10,
  keyword: 14,
} as const;
export function completionRequest(
  params: EditorPositionParams,
  ctx: ServerContext,
): Answer {
  const cursor = currentCursorOf(params, ctx);
  if (cursor === undefined) return answer({ isIncomplete: false, items: [] });
  const starts = lineStarts(cursor.text);
  return answer({
    isIncomplete: false,
    items: completionsAt(cursor.revision, cursor.path, cursor.offset).map(
      (item) => ({
        label: item.label,
        kind: completionKinds[item.kind],
        textEdit: {
          range: spanToRange(cursor.text, starts, item.span),
          newText: item.label,
        },
      }),
    ),
  });
}

export function signatureHelpRequest(
  params: EditorPositionParams,
  ctx: ServerContext,
): Answer {
  const cursor = currentCursorOf(params, ctx);
  if (cursor === undefined) return answer(null);
  const found = signatureHelpAt(
    cursor.revision,
    cursor.path,
    cursor.offset,
  );
  return answer(
    found === undefined ? null : {
      signatures: [{
        label: found.label,
        parameters: found.parameters,
      }],
      activeSignature: 0,
      activeParameter: found.activeParameter,
    },
  );
}

export function semanticTokensRequest(
  params: TextDocumentParams,
  ctx: ServerContext,
): Answer {
  const found = ctx.projects.forRequest(params.textDocument.uri);
  if (found === undefined) return answer({ data: [] });
  const { project, path } = found;
  const text = project.open.get(path)?.text ?? project.disk.get(path);
  if (text === undefined) return answer({ data: [] });
  const starts = lineStarts(text);
  const tokens = semanticClassifications(
    project.configError === undefined ? project.lastGood : undefined,
    path,
    text,
  );
  const data: number[] = [];
  let previousLine = 0, previousCharacter = 0;
  for (const token of tokens) {
    let at = token.span.start;
    while (at < token.span.end) {
      const lf = text.indexOf("\n", at);
      const cr = text.indexOf("\r", at);
      const lineBreak = lf < 0
        ? (cr < 0 ? text.length : cr)
        : (cr < 0 ? lf : Math.min(lf, cr));
      const end = Math.min(token.span.end, lineBreak);
      if (end > at) {
        const position = offsetToPosition(text, starts, at);
        data.push(
          position.line - previousLine,
          position.line === previousLine
            ? position.character - previousCharacter
            : position.character,
          end - at,
          SEMANTIC_TOKEN_TYPES.indexOf(token.type),
          token.modifiers.reduce(
            (bits, modifier) =>
              bits | 1 << SEMANTIC_TOKEN_MODIFIERS.indexOf(modifier),
            0,
          ),
        );
        previousLine = position.line;
        previousCharacter = position.character;
      }
      at = text[end] === "\r" && text[end + 1] === "\n" ? end + 2 : end + 1;
    }
  }
  return answer({ data });
}

export function codeActionRequest(
  params: CodeActionParams,
  ctx: ServerContext,
): Answer {
  const cursor = currentCursorOf(
    { ...params, position: params.range.start },
    ctx,
  );
  if (cursor === undefined || !freshProject(cursor, ctx)) return answer([]);
  const end = positionToOffset(
    cursor.text,
    lineStarts(cursor.text),
    params.range.end,
  );
  const only = params.context?.only;
  const wanted = (kind: string): boolean =>
    only === undefined ||
    only.some((entry) => kind === entry || kind.startsWith(`${entry}.`));
  const asActions = (
    actions: readonly {
      readonly title: string;
      readonly edits: readonly SourceEdit[];
    }[],
    kind: string,
  ) =>
    actions.map((action) => ({
      title: action.title,
      kind,
      edit: workspaceEdit(cursor, action.edits),
    }));
  // Each kind checks an edited project, so a kind that `only` removes is skipped.
  const fixes = asActions(
    wanted("quickfix")
      ? contractActionsAt(
        cursor.revision,
        cursor.path,
        cursor.offset,
        end,
        undefined,
      )
      : [],
    "quickfix",
  );
  const rewrites = asActions(
    wanted("refactor.rewrite")
      ? failsClauseActionsAt(cursor.revision, cursor.path, cursor.offset)
      : [],
    "refactor.rewrite",
  );
  return answer([...fixes, ...rewrites]);
}

/** Kind 1 (Type): the label states an inferred contract. */
export function inlayHintRequest(
  params: InlayHintParams,
  ctx: ServerContext,
): Answer {
  const cursor = currentCursorOf(
    { ...params, position: params.range.start },
    ctx,
  );
  if (cursor === undefined) return answer([]);
  const { text } = cursor;
  const starts = lineStarts(text);
  return answer(
    inlayHintsAt(cursor.revision, cursor.path, {
      start: cursor.offset,
      end: positionToOffset(text, starts, params.range.end),
    }).map((hint) => ({
      position: offsetToPosition(text, starts, hint.position),
      label: hint.label,
      kind: 1,
      paddingLeft: false,
    })),
  );
}
