// Syntax highlighting from the core lexer. The page and the compiler
// then agree on every token. The function merges the token table and the trivia
// table into one sorted list of ranges. Words and spaces that need no color give
// no range.
//
// The lexer reads `type`, `error`, `service`, `fails`,
// `provides`, and `from` as names. This file gives them the keyword kind by
// position, from the token stream.

import {
  BUILTIN_TYPE_NAMES,
  contextualWordsOf,
  emptySet,
  indices,
  isFromKeyword,
  isKeywordKind,
  lex,
  OPERATOR_KINDS,
  PRELUDE_NAMES,
  TokenKind,
  tokenKind,
  TriviaKind,
} from "../../src/core/frontend.ts";

export type HighlightKind =
  | "keyword"
  | "builtin"
  | "type"
  | "string"
  | "number"
  | "comment"
  | "operator"
  | "effect-arrow";

/** A range of the text. `to` is exclusive. Ranges do not overlap. */
type HighlightRange = {
  readonly from: number;
  readonly to: number;
  readonly kind: HighlightKind;
};

type HighlightText = string;

function isCapitalized(word: string): boolean {
  const first = word.charCodeAt(0);
  return first >= 0x41 && first <= 0x5a;
}

// Declaration words and clause words have different positions.
// deno-lint-ignore light-fp/pure-module -- A pure factory builds this fixed lookup table.
const DECLARATION_WORDS = contextualWordsOf(["declaration"]);
// deno-lint-ignore light-fp/pure-module -- A pure factory builds this fixed lookup table.
const CLAUSE_WORDS = contextualWordsOf(["clause"]);

function afterNewlines(kinds: ArrayLike<number>, index: number): number {
  for (const offset of indices(kinds.length - index)) {
    const current = index + offset;
    if (kinds[current] !== TokenKind.Newline) return current;
  }
  return kinds.length;
}

function isWhereFunctionSuffix(
  kinds: ArrayLike<number>,
  start: number,
): boolean {
  let end = start;
  if (kinds[start] === TokenKind.LParen) {
    const parameter = afterNewlines(kinds, start + 1);
    if (kinds[parameter] !== TokenKind.Ident) return false;
    end = afterNewlines(kinds, parameter + 1);
    if (kinds[end] !== TokenKind.RParen) return false;
  } else if (kinds[start] !== TokenKind.Ident) return false;
  // The parser permits a newline before the arrow, and comments are trivia.
  const arrow = kinds[afterNewlines(kinds, end + 1)];
  return arrow === TokenKind.Arrow || arrow === TokenKind.EffectArrow;
}

function startsDeclarationAfter(kind: TokenKind | undefined): boolean {
  return kind === undefined || kind === TokenKind.Newline ||
    kind === TokenKind.Semicolon || kind === TokenKind.KwExport;
}

/** Token indexes of `readonly` / `idempotent` modifiers at the start of service methods. */
function methodModifierOpeners(
  text: string,
  kinds: ArrayLike<number>,
  starts: ArrayLike<number>,
  ends: ArrayLike<number>,
  count: number,
): ReadonlySet<number> {
  let openers = emptySet<number>();
  let inService = false;
  let inLifecycle = false;
  let braceDepth = 0;
  let parenDepth = 0;
  let methodStart = false;
  for (const i of indices(count)) {
    const kind = tokenKind(kinds[i]);
    if (kind === TokenKind.Eof) break;
    if (kind === TokenKind.Newline || kind === TokenKind.Semicolon) {
      methodStart = true;
      continue;
    }
    if (kind === TokenKind.LBrace) {
      const headerWord = i >= 2 ? text.slice(starts[i - 2], ends[i - 2]) : "";
      if (
        braceDepth === 0 &&
        tokenKind(kinds[i - 1]) === TokenKind.Ident &&
        (headerWord === "service" || headerWord === "lifecycle") &&
        startsDeclarationAfter(tokenKind(kinds[i - 3]))
      ) {
        inService = headerWord === "service";
        inLifecycle = headerWord === "lifecycle";
        methodStart = true;
      } else {
        methodStart = false;
      }
      braceDepth = braceDepth + 1;
      continue;
    }
    if (kind === TokenKind.RBrace) {
      braceDepth = Math.max(0, braceDepth - 1);
      if (braceDepth === 0) {
        inService = false;
        inLifecycle = false;
      }
      methodStart = false;
      continue;
    }
    if (kind === TokenKind.LParen) parenDepth = parenDepth + 1;
    else if (kind === TokenKind.RParen) {
      parenDepth = Math.max(0, parenDepth - 1);
    }
    if (inService && braceDepth === 1 && parenDepth === 0 && methodStart) {
      if (
        kind === TokenKind.Ident &&
        tokenKind(kinds[i + 1]) === TokenKind.Ident &&
        (text.slice(starts[i], ends[i]) === "readonly" ||
          text.slice(starts[i], ends[i]) === "idempotent")
      ) {
        openers = openers.add(i);
      }
      methodStart = false;
    } else if (
      inLifecycle && braceDepth === 1 && parenDepth === 0 && methodStart
    ) {
      if (
        kind === TokenKind.Ident &&
        tokenKind(kinds[i + 1]) === TokenKind.Ident &&
        (text.slice(starts[i], ends[i]) === "initial" ||
          text.slice(starts[i], ends[i]) === "terminal")
      ) {
        openers = openers.add(i);
      }
      methodStart = false;
    }
  }
  return openers;
}

/** The ranges of `text`, sorted by `from`. */
export function highlightTokens(text: HighlightText): HighlightRange[] {
  const lexed = lex("", text);
  const methodModifiers = methodModifierOpeners(
    text,
    lexed.kinds,
    lexed.starts,
    lexed.ends,
    lexed.count,
  );
  const ranges: HighlightRange[] = [];

  for (const i of indices(lexed.trivia.kinds.length)) {
    const kind = lexed.trivia.kinds[i];
    if (kind === TriviaKind.LineComment || kind === TriviaKind.BlockComment) {
      ranges[ranges.length] = {
        from: lexed.trivia.starts[i],
        to: lexed.trivia.ends[i],
        kind: "comment",
      };
    }
  }

  for (const i of indices(lexed.count)) {
    const kind = tokenKind(lexed.kinds[i]);
    const from = lexed.starts[i];
    const to = lexed.ends[i];
    let result: HighlightKind | undefined;
    if (isKeywordKind(kind)) {
      result = "keyword";
    } else if (kind === TokenKind.String) {
      result = "string";
    } else if (kind === TokenKind.Number) {
      result = "number";
    } else if (kind === TokenKind.EffectArrow) {
      result = "effect-arrow";
    } else if (kind !== undefined && OPERATOR_KINDS.has(kind)) {
      result = "operator";
    } else if (kind === TokenKind.Ident) {
      const word = text.slice(from, to);
      const previous = i === 0 ? undefined : tokenKind(lexed.kinds[i - 1]);
      const startsDeclaration = startsDeclarationAfter(previous);
      const previousWord = i === 0
        ? ""
        : text.slice(lexed.starts[i - 1], lexed.ends[i - 1]);
      const beforePrevious = i < 2 ? undefined : tokenKind(lexed.kinds[i - 2]);
      const beforePreviousWord = i < 2
        ? ""
        : text.slice(lexed.starts[i - 2], lexed.ends[i - 2]);
      const beforeBeforePrevious = i < 3
        ? undefined
        : tokenKind(lexed.kinds[i - 3]);
      const afterTypeModifier =
        (previousWord === "sealed" || previousWord === "secret") &&
        (startsDeclarationAfter(beforePrevious) ||
          (beforePreviousWord === "sealed" ||
              beforePreviousWord === "secret") &&
            beforePreviousWord !== previousWord &&
            startsDeclarationAfter(beforeBeforePrevious));
      const afterTaggedModifier = previousWord === "tagged" &&
        (startsDeclarationAfter(beforePrevious) ||
          beforePreviousWord === "sealed" &&
            startsDeclarationAfter(beforeBeforePrevious));
      const nextWord = text.slice(lexed.starts[i + 1], lexed.ends[i + 1]);
      const nextNextWord = text.slice(lexed.starts[i + 2], lexed.ends[i + 2]);
      if (methodModifiers.has(i)) result = "keyword";
      else if (
        word === "using" && lexed.kinds[i + 1] === TokenKind.LParen &&
        lexed.kinds[i + 2] === TokenKind.Ident &&
        lexed.kinds[i + 3] === TokenKind.Eq
      ) result = "keyword";
      else if (
        isFromKeyword(word, tokenKind(lexed.kinds[i + 1]))
      ) result = "keyword";
      else if (CLAUSE_WORDS.has(word)) result = "keyword";
      else if (
        word === "sealed" &&
        ((startsDeclaration &&
          (nextWord === "type" ||
            (nextWord === "tagged" || nextWord === "secret") &&
              nextNextWord === "type")) ||
          previousWord === "secret" && startsDeclarationAfter(beforePrevious) &&
            nextWord === "type")
      ) result = "keyword";
      else if (
        word === "secret" &&
        ((startsDeclaration &&
          (nextWord === "type" ||
            nextWord === "sealed" && nextNextWord === "type")) ||
          previousWord === "sealed" && startsDeclarationAfter(beforePrevious) &&
            nextWord === "type")
      ) result = "keyword";
      else if (
        word === "tagged" &&
        (startsDeclaration ||
          previousWord === "sealed" &&
            startsDeclarationAfter(beforePrevious)) &&
        nextWord === "type"
      ) result = "keyword";
      else if (
        word === "where" &&
        isWhereFunctionSuffix(lexed.kinds, i + 1)
      ) result = "keyword";
      else if (
        DECLARATION_WORDS.has(word) &&
        (startsDeclaration ||
          word === "type" && (afterTypeModifier || afterTaggedModifier))
      ) {
        result = "keyword";
      } else if (PRELUDE_NAMES.has(word) && !methodModifiers.has(i - 1)) {
        result = "builtin";
      } else if (BUILTIN_TYPE_NAMES.has(word) || isCapitalized(word)) {
        result = "type";
      }
    }
    if (result !== undefined) {
      ranges[ranges.length] = { from: from, to: to, kind: result };
    }
  }

  return ranges.sort((a, b) => a.from - b.from);
}
