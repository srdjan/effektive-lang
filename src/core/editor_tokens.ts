import type { EditorPath, EditorText } from "./editor.ts";
import { SCOPE_CAPABILITY } from "./ir.ts";
import type { Revision } from "./db.ts";
import type { FileIndex } from "./declaration_index.ts";
import type { Diagnostic } from "./diagnostics.ts";
import {
  bodyTablesOf,
  declarationKind,
  isArrowDeclaration,
  type SymbolOccurrence,
} from "./editor_index.ts";
import { moduleOfId } from "./ids.ts";
import {
  contextualWordsOf,
  isFromKeyword,
  isKeywordKind,
  lex,
  OPERATOR_KINDS,
  TokenKind,
  tokenKind,
  TriviaKind,
} from "./lex.ts";
import { parseFileFresh } from "./project.ts";
import type { TypeRef } from "./types.ts";
import { emptyMap, emptySet, indices, mapFrom, setFrom } from "./runtime.ts";
import type { Span } from "./source.ts";

export const SEMANTIC_TOKEN_TYPES = [
  "type",
  "class",
  "interface",
  "parameter",
  "variable",
  "property",
  "function",
  "method",
  "keyword",
  "string",
  "number",
  "comment",
  "operator",
] as const;
export const SEMANTIC_TOKEN_MODIFIERS = [
  "declaration",
  "readonly",
  "effect",
] as const;
type SemanticClassification = {
  readonly span: Span;
  readonly type: (typeof SEMANTIC_TOKEN_TYPES)[number];
  readonly modifiers: readonly (typeof SEMANTIC_TOKEN_MODIFIERS)[number][];
};

/** Starts of service headers before the first ordinary import or declaration. */
function serviceImportKeywordStarts(
  index: FileIndex,
  diagnostics: readonly Diagnostic[],
): ReadonlySet<number> {
  const ordinaryStarts = index.decls.map((entry) => entry.span.start).concat(
    index.imports.filter((entry) => entry.role === "ordinary").map((entry) =>
      entry.span.start
    ),
  );
  const firstOrdinary = ordinaryStarts.reduce(
    (first, start) => Math.min(first, start),
    Infinity,
  );
  return setFrom(
    index.imports.filter((entry) =>
      entry.role === "service" && entry.span.start < firstOrdinary &&
      !diagnostics.some((diagnostic) =>
        diagnostic.code === "syntax/008" &&
        diagnostic.span.start === entry.span.start
      )
    ).map((entry) => entry.span.start),
  );
}

/** Starts of `readonly`/`idempotent` modifiers on service methods. */
function methodModifierStarts(index: FileIndex): ReadonlySet<number> {
  const starts: number[] = [];
  for (const entry of index.decls) {
    for (const method of entry.methodList) {
      if (method.modifierSpan !== undefined) {
        starts[starts.length] = method.modifierSpan.start;
      }
    }
  }
  return setFrom(starts);
}

function resolvedKind(
  revision: Revision,
  occurrence: SymbolOccurrence,
): SemanticClassification["type"] {
  const target = occurrence.target;
  if (target.kind === "type") {
    return revision.types.taggedRecordOf(target.id) === undefined
      ? "type"
      : "class";
  }
  if (target.kind === "builtin-type") return "type";
  if (target.kind === "error") return "class";
  if (target.kind === "service") return "interface";
  if (target.kind === "cap") {
    return target.id === SCOPE_CAPABILITY ? "interface" : "method";
  }
  if (target.kind === "field") return "property";
  if (target.kind === "builtin") return "function";
  if (target.kind === "local") {
    return revision.symbolIndex().locals.get(
        occurrence.declaration?.source ?? "",
      )?.find((local) => local.identity === occurrence.identity)?.parameter
      ? "parameter"
      : "variable";
  }
  if (target.kind === "value") {
    return isArrowDeclaration(revision, occurrence.declaration)
      ? "function"
      : "variable";
  }
  return "variable";
}

/**
 * True when the occurrence names a function with effect mode. A module-level
 * function uses its solved mode. A local uses the function type of its node.
 */
function isEffectOccurrence(
  revision: Revision,
  occurrence: SymbolOccurrence,
  localTypes: ReadonlyMap<number, TypeRef>,
): boolean {
  const target = occurrence.target;
  if (target.kind === "value") {
    const owner = moduleOfId(target.id);
    return owner !== undefined &&
      revision.checkedModule(owner)?.solved.get(target.id)?.mode === "effect";
  }
  const type = target.kind === "local"
    ? localTypes.get(occurrence.node)
    : undefined;
  if (type === undefined) return false;
  const node = revision.types.node(type);
  return node.kind === "function" && node.execution === "effect";
}

/** Resolver classifications where available and lexical fallback everywhere else. */
export function semanticClassifications(
  revision: Revision | undefined,
  path: EditorPath,
  text: EditorText,
): readonly SemanticClassification[] {
  const matching = revision?.sourceTexts().get(path) === text
    ? revision
    : undefined;
  const parsed = matching === undefined
    ? parseFileFresh(path, text)
    : undefined;
  const moduleInfo = matching?.moduleInfoAt(path);
  const fileIndex = moduleInfo?.index ?? parsed?.index;
  const serviceImports = fileIndex === undefined
    ? emptySet<number>()
    : serviceImportKeywordStarts(
      fileIndex,
      moduleInfo?.parseDiagnostics ?? parsed?.parsed.diagnostics ?? [],
    );
  const methodModifiers = fileIndex === undefined
    ? emptySet<number>()
    : methodModifierStarts(fileIndex);
  const occurrences = matching === undefined
    ? []
    : matching.symbolIndex().byPath.get(path) ?? [];
  const checked = matching?.checkedModuleAt(path);
  const localTypes = mapFrom(
    bodyTablesOf(checked).flatMap((table) =>
      [...table.info].map((entry) => [entry[0], entry[1].type] as const)
    ),
  );
  const byStart = mapFrom(
    occurrences.map((occurrence) =>
      [occurrence.span.start, occurrence] as const
    ),
  );
  const lexed = moduleInfo?.tree.lexed ?? parsed?.parsed.tree.lexed ??
    lex(path, text);
  const contextualKeywords = contextualWordsOf([
    "declaration",
    "modifier",
    "clause",
    "positional",
  ]);
  /** The classification of a token from its kind and text, or undefined for none. */
  function lexicalType(
    i: number,
    kind: TokenKind | undefined,
    span: Span,
  ): SemanticClassification["type"] | undefined {
    const word = text.slice(span.start, span.end);
    if (kind === TokenKind.String) return "string";
    if (kind === TokenKind.Number) return "number";
    if (
      kind === TokenKind.Ident &&
      ((serviceImports.has(span.start) && word === "imports") ||
        methodModifiers.has(span.start) ||
        isFromKeyword(word, tokenKind(lexed.kinds[i + 1])))
    ) return "keyword";
    if (
      isKeywordKind(kind) ||
      kind === TokenKind.Ident && contextualKeywords.has(word)
    ) return "keyword";
    if (kind === TokenKind.Ident) return "variable";
    if (kind !== undefined && OPERATOR_KINDS.has(kind)) return "operator";
    return undefined;
  }
  const output: SemanticClassification[] = [];
  for (const i of indices(lexed.count)) {
    const kind = tokenKind(lexed.kinds[i]);
    const span = { source: path, start: lexed.starts[i], end: lexed.ends[i] };
    if (span.start === span.end || kind === TokenKind.Newline) continue;
    const occurrence = byStart.get(span.start);
    if (
      occurrence !== undefined && occurrence.span.end === span.end &&
      matching !== undefined
    ) {
      output[output.length] = {
        span: span,
        type: resolvedKind(matching, occurrence),
        modifiers: [
          ...(occurrence.isDeclaration ? ["declaration" as const] : []),
          ...(occurrence.declaration !== undefined ||
              occurrence.target.kind === "builtin"
            ? ["readonly" as const]
            : []),
          ...(matching !== undefined &&
              isEffectOccurrence(matching, occurrence, localTypes)
            ? ["effect" as const]
            : []),
        ],
      };
    } else {
      const type = lexicalType(i, kind, span);
      if (type !== undefined) {
        output[output.length] = { span: span, type: type, modifiers: [] };
      }
    }
  }
  for (const i of indices(lexed.trivia.kinds.length)) {
    if (
      lexed.trivia.kinds[i] === TriviaKind.LineComment ||
      lexed.trivia.kinds[i] === TriviaKind.BlockComment
    ) {
      output[output.length] = {
        span: {
          source: path,
          start: lexed.trivia.starts[i],
          end: lexed.trivia.ends[i],
        },
        type: "comment",
        modifiers: [],
      };
    }
  }
  // Declarations recovered from otherwise broken regions can still be marked.
  if (matching === undefined && fileIndex !== undefined) {
    let types = emptyMap<number, SemanticClassification["type"]>();
    for (const d of fileIndex.decls) {
      if (!types.has(d.nameSpan.start)) {
        types = types.set(
          d.nameSpan.start,
          declarationKind(d.kind) ??
            (d.isArrow ? "function" : "variable"),
        );
      }
      for (const m of d.methodList) {
        if (!types.has(m.nameSpan.start)) {
          types = types.set(m.nameSpan.start, "method");
        }
      }
    }
    for (const i of indices(output.length)) {
      const type = types.get(output[i].span.start);
      if (type !== undefined) {
        output[i] = {
          ...output[i],
          type: type,
          modifiers: ["declaration", "readonly"],
        };
      }
    }
  }
  return output.sort((a, b) => a.span.start - b.span.start);
}
