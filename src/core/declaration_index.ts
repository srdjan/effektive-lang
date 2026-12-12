// The declaration index of one file. It lists each top-level declaration by name
// with its kind, export flag, spans, and methods.
import { emptyMap } from "./runtime.ts";
import type { Replayability } from "./ir.ts";
import { TokenKind } from "./lex.ts";
import type { Span } from "./source.ts";
import {
  hasModifier,
  kidsOf,
  nameTextOf,
  tokenKindOf,
} from "./syntax_queries.ts";
import {
  childrenOf,
  decodeString,
  hasProblem,
  kindOf,
  type NodeId,
  nodeSpan,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
type DeclKind = "type" | "error" | "service" | "lifecycle" | "const";
export type MethodEntry = {
  readonly name: string;
  readonly replayability: Replayability | undefined;
  readonly modifierSpan: Span | undefined;
  /** The ServiceMethod node. */
  readonly node: NodeId;
  readonly nameNode: NodeId;
  readonly nameSpan: Span;
  readonly span: Span;
};
export type DeclEntry = {
  readonly name: string;
  readonly kind: DeclKind;
  readonly exported: boolean;
  /** True when a type declaration writes `sealed`. */
  readonly sealed: boolean;
  /** True when a type declaration writes `secret`. */
  readonly secret: boolean;
  readonly taggedSpan?: Span;
  readonly node: NodeId;
  readonly nameNode: NodeId;
  readonly nameSpan: Span;
  readonly span: Span;
  /** Methods by name. The first method wins when a name repeats. Empty unless a service. */
  readonly methods: ReadonlyMap<string, MethodEntry>;
  /** Every method in source order, including repeated names. */
  readonly methodList: readonly MethodEntry[];
  /** True for a const whose value is an arrow expression. */
  readonly isArrow: boolean;
  /** True when the declaration contains an Error or Missing node. */
  readonly broken: boolean;
};
type ImportName = {
  readonly name: string;
  readonly node: NodeId;
  readonly span: Span;
};
export type ImportEntry = {
  readonly node: NodeId;
  readonly span: Span;
  /** The decoded specifier string, or undefined when the string is absent or broken. */
  readonly specifier: string | undefined;
  readonly specifierSpan: Span | undefined;
  readonly names: readonly ImportName[];
};
export type FileIndex = {
  /** Every declaration whose name parsed, in source order. */
  readonly decls: readonly DeclEntry[];
  /** The first declaration for each name. Later declarations of the name are duplicates. */
  readonly byName: ReadonlyMap<string, DeclEntry>;
  readonly imports: readonly ImportEntry[];
};
function firstChildOfKind(
  tree: SyntaxTree,
  node: NodeId,
  kind: SyntaxKind,
): NodeId | undefined {
  for (const child of childrenOf(tree, node)) {
    if (kindOf(tree, child) === kind) {
      return child;
    }
  }
  return undefined;
}
/**
 * True for a const whose first value node after `=` is an arrow expression. A
 * const with no `=` or no value is not an arrow. A broken arrow still counts.
 */
function isArrowConst(tree: SyntaxTree, decl: NodeId): boolean {
  const children = childrenOf(tree, decl);
  const eq = children.findIndex((c) => tokenKindOf(tree, c) === TokenKind.Eq);
  if (eq === -1) {
    return false;
  }
  const value = children.slice(eq + 1).find((c) => {
    const kind = kindOf(tree, c);
    return kind !== SyntaxKind.Token && kind !== SyntaxKind.Missing;
  });
  return value !== undefined && kindOf(tree, value) === SyntaxKind.ArrowExpr;
}
function declarationKind(kind: SyntaxKind): DeclKind | undefined {
  if (kind === SyntaxKind.TypeDecl) return "type";
  if (kind === SyntaxKind.ErrorDecl) return "error";
  if (kind === SyntaxKind.ServiceDecl) return "service";
  if (kind === SyntaxKind.LifecycleDecl) return "lifecycle";
  if (kind === SyntaxKind.ConstDecl) return "const";
  return undefined;
}
function indexMethods(tree: SyntaxTree, service: NodeId): MethodEntry[] {
  const methods: MethodEntry[] = [];
  for (const child of childrenOf(tree, service)) {
    if (kindOf(tree, child) !== SyntaxKind.ServiceMethod) {
      continue;
    }
    const nameNode = firstChildOfKind(tree, child, SyntaxKind.Name);
    if (nameNode === undefined) {
      continue;
    }
    const name = nameTextOf(tree, nameNode);
    if (name === undefined) {
      continue;
    }
    let replayability: Replayability | undefined;
    if (hasModifier(tree, child, "readonly")) replayability = "readonly";
    else if (hasModifier(tree, child, "idempotent")) {
      replayability = "idempotent";
    }
    const modifierSpan = replayability === undefined
      ? undefined
      : nodeSpan(tree, childrenOf(tree, child)[0]);
    methods[methods.length] = {
      name: name,
      replayability: replayability,
      modifierSpan: modifierSpan,
      node: child,
      nameNode: nameNode,
      nameSpan: nodeSpan(tree, nameNode),
      span: nodeSpan(tree, child),
    };
  }
  return methods;
}
function findTypeModifier(
  tree: SyntaxTree,
  children: Uint32Array,
  word: string,
): NodeId | undefined {
  for (const child of children) {
    const kind = tokenKindOf(tree, child);
    if (kind === TokenKind.KwExport) continue;
    if (kind !== TokenKind.Ident) break;
    const text = nodeText(tree, child);
    if (text === "type") break;
    if (text === word) return child;
  }
  return undefined;
}
function indexDecl(
  tree: SyntaxTree,
  decl: NodeId,
  kind: DeclKind,
): DeclEntry | undefined {
  const nameNode = firstChildOfKind(tree, decl, SyntaxKind.Name);
  if (nameNode === undefined) {
    return undefined;
  }
  const name = nameTextOf(tree, nameNode);
  if (name === undefined) {
    return undefined;
  }
  const children = childrenOf(tree, decl);
  const exported = tokenKindOf(tree, children[0]) === TokenKind.KwExport;
  const sealed = kind === "type" &&
    findTypeModifier(tree, children, "sealed") !== undefined;
  const secret = kind === "type" &&
    findTypeModifier(tree, children, "secret") !== undefined;
  const tagged = kind === "type"
    ? findTypeModifier(tree, children, "tagged")
    : undefined;
  const span = nodeSpan(tree, decl);
  const methodList = kind === "service" ? indexMethods(tree, decl) : [];
  let methods = emptyMap<string, MethodEntry>();
  for (const method of methodList) {
    if (!methods.has(method.name)) {
      methods = methods.set(method.name, method);
    }
  }
  return {
    ...(tagged === undefined ? {} : { taggedSpan: nodeSpan(tree, tagged) }),
    name: name,
    kind: kind,
    exported: exported,
    sealed: sealed,
    secret: secret,
    node: decl,
    nameNode: nameNode,
    nameSpan: nodeSpan(tree, nameNode),
    span: span,
    methods: methods,
    methodList: methodList,
    isArrow: kind === "const" && isArrowConst(tree, decl),
    broken: hasProblem(tree, decl),
  };
}
function indexImport(tree: SyntaxTree, node: NodeId): ImportEntry {
  const children = childrenOf(tree, node);
  const names: ImportName[] = [];
  let specifier: string | undefined;
  let specifierSpan: Span | undefined;
  for (const child of children) {
    const kind = kindOf(tree, child);
    if (kind === SyntaxKind.Name) {
      const name = nameTextOf(tree, child);
      if (name !== undefined) {
        names[names.length] = {
          name: name,
          node: child,
          span: nodeSpan(tree, child),
        };
      }
    } else if (tokenKindOf(tree, child) === TokenKind.String) {
      specifierSpan = nodeSpan(tree, child);
      specifier = decodeString(nodeText(tree, child));
    }
  }
  return {
    node: node,
    span: nodeSpan(tree, node),
    specifier: specifier,
    specifierSpan: specifierSpan,
    names: names,
  };
}
export function buildIndex(tree: SyntaxTree): FileIndex {
  const decls: DeclEntry[] = [];
  let byName = emptyMap<string, DeclEntry>();
  const imports: ImportEntry[] = [];
  for (const child of kidsOf(tree, tree.root)) {
    const kind = kindOf(tree, child);
    if (kind === SyntaxKind.ImportDecl) {
      imports[imports.length] = indexImport(tree, child);
      continue;
    }
    const declKind = declarationKind(kind);
    if (declKind === undefined) {
      continue;
    }
    const entry = indexDecl(tree, child, declKind);
    if (entry === undefined) {
      continue;
    }
    decls[decls.length] = entry;
    if (!byName.has(entry.name)) {
      byName = byName.set(entry.name, entry);
    }
  }
  return { decls: decls, byName: byName, imports: imports };
}
