import type { EditorOffset, EditorPath } from "./editor.ts";
import {
  emptyMap,
  emptySet,
  indices,
  reverseIndices,
  setFrom,
} from "./runtime.ts";
import { isIdentPart, isWord, TokenKind, TriviaKind } from "./lex.ts";
import type { Revision } from "./db.ts";
import { SCOPE_NAME } from "./ids.ts";
import {
  bodyTablesOf,
  declarationKind,
  declarationOf,
  isArrowDeclaration,
  occurrenceAt,
} from "./editor_index.ts";
import { isTypeKind, kidsOf, nameTextOf } from "./syntax_queries.ts";
import {
  BUILTIN_TYPE_NAMES,
  EFFECT_ERROR_IDS,
  PRELUDE_NAMES,
} from "./resolve.ts";
import type { Span } from "./source.ts";
import {
  kindOf,
  type NodeId,
  SyntaxKind,
  type SyntaxTree,
  typeWords,
} from "./syntax.ts";
import type { TypeRef } from "./types.ts";
import { compareText } from "./util.ts";
type Completion = {
  readonly label: string;
  readonly kind:
    | "variable"
    | "function"
    | "type"
    | "class"
    | "interface"
    | "method"
    | "property"
    | "keyword";
  readonly span: Span;
};
function containingNode(
  tree: SyntaxTree,
  offset: number,
  includeEnd: boolean,
): NodeId {
  let best = tree.root;
  for (const n of indices(tree.count)) {
    if (
      tree.starts[n] <= offset &&
      (offset < tree.ends[n] || includeEnd && offset === tree.ends[n]) &&
      tree.ends[n] - tree.starts[n] <= tree.ends[best] - tree.starts[best]
    ) {
      best = n;
    }
  }
  return best;
}
function recordFields(
  revision: Revision,
  ref: TypeRef,
  seen: ReadonlySet<TypeRef> | undefined,
): readonly string[] {
  const visited = seen ?? emptySet<TypeRef>();
  if (visited.has(ref)) {
    return [];
  }
  const table = revision.types;
  const node = table.node(ref);
  if (node.kind === "record") {
    return node.fields.map((f) => f.name);
  }
  if (node.kind === "named") {
    const target = table.declaredBodyOf(node.id);
    return target === undefined
      ? []
      : recordFields(revision, target, setFrom([...visited, ref]));
  }
  if (node.kind === "union") {
    const fields = node.members.map((t) =>
      recordFields(revision, t, setFrom([...visited, ref]))
    );
    return (fields[0] ?? []).filter((name) =>
      fields.every((f) => f.includes(name))
    );
  }
  return [];
}
type Site = {
  readonly revision: Revision;
  readonly path: string;
  readonly offset: number;
  readonly module: string;
  readonly tree: SyntaxTree;
  readonly start: number;
  readonly end: number;
  readonly make: (label: string, kind: Completion["kind"]) => Completion;
  /** Keeps the labels that start with the typed prefix, sorted. */
  readonly filter: (values: readonly Completion[]) => Completion[];
};
function isClosedString(text: string, start: number, end: number): boolean {
  if (end - start < 2 || text.charCodeAt(end - 1) !== 0x22) return false;
  let backslashes = 0;
  for (const step of indices(end - start - 2)) {
    if (text.charCodeAt(end - 2 - step) !== 0x5c) break;
    backslashes = backslashes + 1;
  }
  return backslashes % 2 === 0;
}
function insideCommentOrString(tree: SyntaxTree, offset: number): boolean {
  const lexed = tree.lexed;
  return [...lexed.trivia.starts].some((start, i) => {
    const kind = lexed.trivia.kinds[i];
    if (kind === TriviaKind.Whitespace) return false;
    // A line comment and an unclosed block comment hold their end offset.
    const end = lexed.trivia.ends[i];
    const closed = kind === TriviaKind.BlockComment && end - start >= 4 &&
      lexed.text.endsWith("*/", end);
    return start < offset && (closed ? offset < end : offset <= end);
  }) ||
    [...lexed.starts].some((start, i) => {
      if (lexed.kinds[i] !== TokenKind.String) return false;
      const end = lexed.ends[i];
      return start < offset && (
        isClosedString(lexed.text, start, end) ? offset < end : offset <= end
      );
    });
}
/** The word under the cursor, with the span that a completion replaces. */
function siteAt(
  revision: Revision,
  path: string,
  offset: number,
  module: string,
  tree: SyntaxTree,
): Site {
  const text = tree.text;
  let start = offset;
  for (const index of reverseIndices(offset)) {
    if (!isIdentPart(text.charCodeAt(index))) break;
    start = index;
  }
  const prefix = text.slice(start, offset);
  let end = offset;
  for (const _step of indices(text.length - end)) {
    if (!isIdentPart(text.charCodeAt(end))) break;
    end = end + 1;
  }
  const span = { source: path, start: start, end: end };
  return {
    revision: revision,
    path: path,
    offset: offset,
    module: module,
    tree: tree,
    start: start,
    end: end,
    make: (label, kind) => ({ label: label, kind: kind, span: span }),
    filter: (values) =>
      values.filter((v) => v.label.startsWith(prefix)).sort((a, b) =>
        compareText(a.label, b.label)
      ),
  };
}
/** The fields of the bound record that the pattern does not name yet. */
function recordBindingCompletions(
  site: Site,
  bindingNode: NodeId,
): readonly Completion[] {
  const revision = site.revision;
  const tree = site.tree;
  const start = site.start;
  const make = site.make;
  const filter = site.filter;
  const declaration = tree.parents[bindingNode];
  const selected = setFrom(
    kidsOf(tree, bindingNode).flatMap((field) => {
      const label = kidsOf(tree, field)[0];
      return label === undefined || tree.starts[label] === start
        ? []
        : [nameTextOf(tree, label)];
    }),
  );
  for (const table of bodyTablesOf(revision.checkedModule(site.module))) {
    const fact = table.facts.get(declaration);
    if (fact?.kind !== "record-binding") {
      continue;
    }
    return filter(
      recordFields(revision, fact.captured.type, undefined).filter((name) =>
        !selected.has(name)
      ).map((name) => make(name, "property")),
    );
  }
  return [];
}
/** The last token that ends at or before the word, skipping newlines. */
function previousTokenOf(tree: SyntaxTree, start: number): number {
  const lexed = tree.lexed;
  let previousToken = -1;
  for (const i of indices(lexed.count)) {
    if (
      lexed.ends[i] <= start && lexed.kinds[i] !== TokenKind.Newline &&
      lexed.kinds[i] !== TokenKind.Eof
    ) {
      previousToken = i;
    }
  }
  return previousToken;
}
/** The methods of a service, or the fields of the value before the dot. */
function memberCompletions(
  site: Site,
  previousToken: number,
): readonly Completion[] {
  const revision = site.revision;
  const path = site.path;
  const tree = site.tree;
  const make = site.make;
  const filter = site.filter;
  const lexed = tree.lexed;
  const text = tree.text;
  let baseToken = previousToken - 1;
  for (const index of reverseIndices(previousToken)) {
    if (lexed.kinds[index] !== TokenKind.Newline) break;
    baseToken = index - 1;
  }
  const baseEnd = baseToken >= 0
    ? lexed.ends[baseToken]
    : lexed.starts[previousToken];
  const beforeBase = baseToken >= 0
    ? previousTokenOf(tree, lexed.starts[baseToken])
    : -1;
  if (beforeBase >= 0 && lexed.kinds[beforeBase] === TokenKind.PipeGt) {
    return [];
  }
  const baseOccurrence = occurrenceAt(revision, path, baseEnd);
  if (baseOccurrence?.target.kind === "service") {
    // The resolver's namespace contains imported service declarations too.
    const binding = revision.resolution(site.module)?.namespace.get(
      text.slice(baseOccurrence.span.start, baseOccurrence.span.end),
    );
    const methods = binding?.service?.entry.methodList ?? [];
    return filter(methods.map((m) => make(m.name, "method")));
  }
  let fields = emptySet<string>();
  for (const table of bodyTablesOf(revision.checkedModule(site.module))) {
    for (const entry of table.info) {
      const node = entry[0];
      const nodeInfo = entry[1];
      if (
        tree.ends[node] !== baseEnd || kindOf(tree, node) === SyntaxKind.Token
      ) {
        continue;
      }
      for (const name of recordFields(revision, nodeInfo.type, undefined)) {
        fields = fields.add(name);
      }
    }
  }
  return filter([...fields].map((name) => make(name, "property")));
}
/** True when the word is the first on its line, or follows only `export`. */
function startsDeclaration(tree: SyntaxTree, start: number): boolean {
  const lexed = tree.lexed;
  const text = tree.text;
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const beforeOnLine: number[] = [];
  for (const i of indices(lexed.count)) {
    if (
      lexed.starts[i] >= lineStart && lexed.ends[i] <= start &&
      lexed.kinds[i] !== TokenKind.Newline &&
      lexed.kinds[i] !== TokenKind.Eof
    ) {
      beforeOnLine[beforeOnLine.length] = i;
    }
  }
  return beforeOnLine.length === 0 ||
    (beforeOnLine.length === 1 &&
      lexed.kinds[beforeOnLine[0]] === TokenKind.KwExport);
}
type NameContext = "value" | "type" | "fails" | "with" | "service";
/** The syntax context of the word, and whether a declaration encloses it. */
function nameContextAt(
  tree: SyntaxTree,
  start: number,
  includeEnd: boolean,
): {
  readonly context: NameContext;
  readonly insideDeclaration: boolean;
} {
  let node = containingNode(tree, start, includeEnd);
  let context: NameContext = "value";
  let insideDeclaration = false;
  for (const _step of indices(tree.count)) {
    if (node < 0) break;
    const kind = kindOf(tree, node);
    if (
      kind === SyntaxKind.ConstDecl || kind === SyntaxKind.ImportDecl ||
      kind === SyntaxKind.TypeDecl || kind === SyntaxKind.ErrorDecl ||
      kind === SyntaxKind.ServiceDecl || kind === SyntaxKind.LifecycleDecl
    ) {
      insideDeclaration = true;
    }
    if (
      kind === SyntaxKind.LifecycleInitial ||
      kind === SyntaxKind.LifecycleTerminal ||
      kind === SyntaxKind.LifecycleTransition
    ) {
      context = "type";
      break;
    }
    if (kind === SyntaxKind.FailsClause) {
      context = "fails";
      break;
    }
    if (kind === SyntaxKind.WithClause || kind === SyntaxKind.ProvidesClause) {
      context = kind === SyntaxKind.WithClause ? "with" : "service";
      break;
    }
    if (isTypeKind(kind)) {
      context = "type";
      break;
    }
    node = tree.parents[node];
  }
  return { context: context, insideDeclaration: insideDeclaration };
}
function namespaceCompletions(
  site: Site,
  context: NameContext,
): Map<string, Completion> {
  const revision = site.revision;
  const make = site.make;
  let values = emptyMap<string, Completion>();
  const namespace = revision.resolution(site.module)?.namespace;
  for (const entry of namespace ?? []) {
    const name = entry[0];
    const binding = entry[1];
    const kind = binding.target.kind;
    if (context === "type" && kind !== "type" && kind !== "error") {
      continue;
    }
    if (context === "fails" && kind !== "error") {
      continue;
    }
    if ((context === "with" || context === "service") && kind !== "service") {
      continue;
    }
    if (context === "with") {
      for (const method of binding.service?.entry.methodList ?? []) {
        const qualified = `${name}.${method.name}`;
        values = values.set(qualified, make(qualified, "method"));
      }
      continue;
    }
    if (context === "value" && (kind === "service" || kind === "lifecycle")) {
      continue;
    }
    const origin = declarationOf(revision, site.module, binding.target);
    values = values.set(
      name,
      make(
        name,
        declarationKind(kind) ??
          (isArrowDeclaration(revision, origin) ? "function" : "variable"),
      ),
    );
  }
  return values;
}
function addContextNames(
  site: Site,
  values: Map<string, Completion>,
  context: NameContext,
  declarationStart: boolean,
): Map<string, Completion> {
  const revision = site.revision;
  const path = site.path;
  const offset = site.offset;
  const start = site.start;
  const make = site.make;
  if (context === "value") {
    const locals = (revision.symbolIndex().locals.get(path) ?? []).filter((l) =>
      l.scope.start <= offset && offset <= l.scope.end &&
      (l.parameter || l.declaration.end <= start)
    ).sort((a, b) =>
      (b.scope.end - b.scope.start) - (a.scope.end - a.scope.start)
    );
    for (const local of locals) {
      values = values.set(local.name, make(local.name, "variable"));
    }
    for (const name of PRELUDE_NAMES) {
      if (!values.has(name)) {
        values = values.set(name, make(name, "function"));
      }
    }
    if (declarationStart && !values.has("sealed")) {
      values = values.set("sealed", make("sealed", "keyword"));
    }
    if (declarationStart && !values.has("secret")) {
      values = values.set("secret", make("secret", "keyword"));
    }
    if (declarationStart) {
      values = values.set("tagged", make("tagged", "keyword"));
    }
  } else if (context === "type") {
    for (
      const name of [
        ...BUILTIN_TYPE_NAMES,
        ...typeWords(),
        ...EFFECT_ERROR_IDS.keys(),
      ]
    ) {
      if (!values.has(name)) {
        values = values.set(name, make(name, "type"));
      }
    }
  } else if (context === "fails") {
    for (const name of EFFECT_ERROR_IDS.keys()) {
      values = values.set(name, make(name, "class"));
    }
  } else if (context === "with") {
    values = values.set(SCOPE_NAME, make(SCOPE_NAME, "interface"));
  }
  return values;
}
/** Visible names, filtered by context and prefix. No automatic import edits. */
export function completionsAt(
  revision: Revision,
  path: EditorPath,
  offset: EditorOffset,
): readonly Completion[] {
  const info = revision.moduleInfoAt(path);
  if (info === undefined || offset < 0 || offset > info.tree.text.length) {
    return [];
  }
  const tree = info.tree;
  if (insideCommentOrString(tree, offset)) {
    return [];
  }
  const site = siteAt(revision, path, offset, info.name, tree);
  const previousToken = previousTokenOf(tree, site.start);
  const previousKind = previousToken >= 0
    ? tree.lexed.kinds[previousToken]
    : undefined;
  if (previousKind === TokenKind.PipeGt) return [];
  let bindingNode = containingNode(tree, offset, true);
  for (const _step of indices(tree.count)) {
    if (
      bindingNode < 0 || kindOf(tree, bindingNode) === SyntaxKind.RecordBinding
    ) break;
    bindingNode = tree.parents[bindingNode];
  }
  if (bindingNode >= 0) {
    return previousKind === TokenKind.Colon
      ? []
      : recordBindingCompletions(site, bindingNode);
  }
  if (previousKind === TokenKind.Dot) {
    return memberCompletions(site, previousToken);
  }
  const slotContextAt = (at: number, includeEnd: boolean) => {
    const found = nameContextAt(tree, at, includeEnd);
    return found.context === "with" || found.context === "service"
      ? found
      : undefined;
  };
  // After a separator, prefer the requirement or provision slot to its opener:
  // the word at the cursor, or else the empty entry at the separator end.
  const afterSeparator = previousKind === TokenKind.Lt ||
    previousKind === TokenKind.Comma || previousKind === TokenKind.Pipe;
  const nameContext = (afterSeparator
    ? slotContextAt(site.start, false) ??
      slotContextAt(tree.lexed.ends[previousToken], true)
    : undefined) ?? nameContextAt(tree, site.start, true);
  const syntaxContext = previousKind === TokenKind.KwWith
    ? "with"
    : nameContext.context;
  const afterWord = syntaxContext === "with"
    ? tree.lexed.starts.findIndex((start) => start >= site.end)
    : -1;
  // Replacing a qualifier leaves its existing method suffix in place.
  const context =
    afterWord >= 0 && tree.lexed.kinds[afterWord] === TokenKind.Dot
      ? "service"
      : syntaxContext;
  const declarationStart = startsDeclaration(tree, site.start) &&
    !nameContext.insideDeclaration;
  let values = addContextNames(
    site,
    namespaceCompletions(site, context),
    context,
    declarationStart,
  );
  const lexed = tree.lexed;
  const next = previousToken + 1;
  if (
    context === "value" && previousToken >= 0 &&
    !nameContext.insideDeclaration &&
    !(lexed.kinds[next] === TokenKind.Newline &&
      lexed.ends[next] <= site.start)
  ) {
    const previousStart = lexed.starts[previousToken];
    const beforePrevious = previousToken - 1;
    if (
      isWord(lexed, previousToken, "sealed") &&
      (startsDeclaration(tree, previousStart) ||
        isWord(lexed, beforePrevious, "secret") &&
          startsDeclaration(tree, lexed.starts[beforePrevious]))
    ) {
      if (startsDeclaration(tree, previousStart)) {
        values = values.set("secret", site.make("secret", "keyword"));
        values = values.set("tagged", site.make("tagged", "keyword"));
      }
      values = values.set("type", site.make("type", "keyword"));
    }
    if (
      isWord(lexed, previousToken, "secret") &&
      (startsDeclaration(tree, previousStart) ||
        isWord(lexed, beforePrevious, "sealed") &&
          startsDeclaration(tree, lexed.starts[beforePrevious]))
    ) {
      if (startsDeclaration(tree, previousStart)) {
        values = values.set("sealed", site.make("sealed", "keyword"));
      }
      values = values.set("type", site.make("type", "keyword"));
    }
    if (
      isWord(lexed, previousToken, "tagged") &&
      (startsDeclaration(tree, previousStart) ||
        isWord(lexed, beforePrevious, "sealed") &&
          startsDeclaration(tree, lexed.starts[beforePrevious]))
    ) {
      values = values.set("type", site.make("type", "keyword"));
    }
  }
  return site.filter([...values.values()]);
}
