// Signature help for ordinary calls. The query reads checked callee types from
// body tables and keeps LSP wire types outside the core.
import { cleanErrors, type EditorOffset } from "./editor.ts";
import { emptyMap, emptySet, indices, stackValues } from "./runtime.ts";
import { isSourcePath, type PathText } from "./paths.ts";
import type { Revision } from "./db.ts";
import { bodyTablesOf } from "./editor_index.ts";
import { methodOfCapability, moduleOfId, serviceOfCapability } from "./ids.ts";
import type { LocalId } from "./ir.ts";
import { TokenKind } from "./lex.ts";
import {
  childrenOf,
  kindOf,
  type NodeId,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import { initOf, kidsOf, tokenKindOf, unparen } from "./syntax_queries.ts";
import { effectText, showType } from "./type_show.ts";
import type { TypeNode, TypeRef } from "./types.ts";
type FunctionNode = Extract<TypeNode, {
  readonly kind: "function";
}>;
type SignatureParameter = {
  readonly label: string;
  readonly documentation?: string;
};
type SignatureHelp = {
  readonly label: string;
  readonly parameters: readonly SignatureParameter[];
  readonly activeParameter: number;
};
function aliasTargetNode(
  revision: Revision,
  module: string,
  tree: SyntaxTree,
  node: NodeId,
): NodeId | undefined {
  const current = unparen(tree, node);
  if (kindOf(tree, current) === SyntaxKind.ParenExpr) {
    return undefined;
  }
  return revision.resolution(module)?.targets.has(current)
    ? current
    : undefined;
}
function parameterNames(
  revision: Revision,
  module: string,
  tree: SyntaxTree,
  callee: NodeId,
): readonly string[] {
  let currentModule = module;
  let currentTree = tree;
  const first = aliasTargetNode(revision, currentModule, currentTree, callee);
  const pending: NodeId[] = first === undefined ? [] : [first];
  let seen = emptySet<string>();
  let localDeclarations = emptyMap<string, Map<LocalId, NodeId>>();
  for (const currentNode of stackValues(pending)) {
    const resolution = revision.resolution(currentModule);
    if (resolution === undefined) {
      break;
    }
    const target = resolution.targets.get(currentNode);
    if (target?.kind === "cap") {
      const serviceId = serviceOfCapability(target.id);
      if (serviceId === undefined) break;
      const methodName = methodOfCapability(target.id);
      if (methodName === undefined) break;
      const owner = moduleOfId(serviceId);
      const ownerTree = owner === undefined
        ? undefined
        : revision.checkedModule(owner)?.tree;
      if (ownerTree === undefined) break;
      const methodNode = revision.declEntry(serviceId)?.methods.get(
        methodName,
      )?.node;
      if (methodNode === undefined) break;
      const paramList = kidsOf(ownerTree, methodNode).find((child) =>
        kindOf(ownerTree, child) === SyntaxKind.ParamList
      );
      if (paramList === undefined) {
        break;
      }
      const names: string[] = [];
      for (const param of kidsOf(ownerTree, paramList)) {
        if (kindOf(ownerTree, param) !== SyntaxKind.Param) continue;
        const nameNode = kidsOf(ownerTree, param).find((child) =>
          kindOf(ownerTree, child) === SyntaxKind.Name
        );
        if (nameNode !== undefined) {
          names[names.length] = nodeText(ownerTree, nameNode);
        }
      }
      return names;
    }
    if (
      target === undefined ||
      target.kind !== "local" && target.kind !== "value" ||
      seen.has(target.id)
    ) {
      break;
    }
    seen = seen.add(target.id);
    if (target.kind === "local") {
      let declarations = localDeclarations.get(currentModule);
      if (declarations === undefined) {
        declarations = emptyMap();
        for (const entry of resolution.targets) {
          const node = entry[0];
          const candidate = entry[1];
          if (candidate.kind !== "local") {
            continue;
          }
          const span = resolution.locals.get(candidate.id);
          if (
            span !== undefined && currentTree.starts[node] === span.start &&
            currentTree.ends[node] === span.end
          ) {
            declarations = declarations.set(candidate.id, node);
          }
        }
        localDeclarations = localDeclarations.set(currentModule, declarations);
      }
      const declaration = declarations.get(target.id);
      const binding = declaration === undefined
        ? undefined
        : currentTree.parents[declaration];
      const init = binding === undefined || binding < 0 ||
          kindOf(currentTree, binding) !== SyntaxKind.ConstDecl
        ? undefined
        : initOf(currentTree, binding, declaration);
      const next = init === undefined
        ? undefined
        : aliasTargetNode(revision, currentModule, currentTree, init);
      if (next !== undefined) pending[pending.length] = next;
      continue;
    }
    const owner = moduleOfId(target.id);
    const checked = owner === undefined
      ? undefined
      : revision.checkedModule(owner);
    const fn = checked?.functions.get(target.id);
    if (fn !== undefined) {
      return fn.signature.parameters.map((p) => p.name);
    }
    const constant = checked?.constants.get(target.id);
    if (
      owner === undefined || checked === undefined ||
      constant?.initNode === undefined
    ) {
      break;
    }
    currentModule = owner;
    currentTree = checked.tree;
    const next = aliasTargetNode(
      revision,
      currentModule,
      currentTree,
      constant.initNode,
    );
    if (next !== undefined) pending[pending.length] = next;
  }
  return [];
}
function containsCursor(
  tree: SyntaxTree,
  args: NodeId,
  offset: number,
): boolean {
  if (offset <= tree.starts[args]) {
    return false;
  }
  if (offset < tree.ends[args]) {
    return true;
  }
  if (offset !== tree.ends[args]) {
    return false;
  }
  return ![...childrenOf(tree, args)].some((child) =>
    tokenKindOf(tree, child) === TokenKind.RParen
  );
}
function activeParameter(
  tree: SyntaxTree,
  args: NodeId,
  offset: number,
  count: number,
): number {
  let active = 0;
  for (const child of childrenOf(tree, args)) {
    if (
      tokenKindOf(tree, child) === TokenKind.Comma &&
      tree.ends[child] <= offset
    ) {
      active = active + 1;
    }
  }
  return count === 0 ? 0 : Math.min(active, count - 1);
}
/** Returns signature help for the innermost ordinary call at `offset`. */
export function signatureHelpAt(
  revision: Revision,
  path: PathText,
  offset: EditorOffset,
): SignatureHelp | undefined {
  const module = revision.checkedModuleAt(path);
  if (module === undefined || !isSourcePath(path)) {
    return undefined;
  }
  const tree = module.tree;
  const tables = bodyTablesOf(module);
  let best: {
    readonly callee: NodeId;
    readonly args: NodeId;
    readonly fn: FunctionNode;
    readonly width: number;
  } | undefined;
  for (const node of indices(tree.count)) {
    if (kindOf(tree, node) !== SyntaxKind.CallExpr) {
      continue;
    }
    const children = kidsOf(tree, node);
    const callee = children[0];
    const args = children.find((child) =>
      kindOf(tree, child) === SyntaxKind.ArgList
    );
    if (
      callee === undefined || args === undefined ||
      !containsCursor(tree, args, offset)
    ) {
      continue;
    }
    let type: TypeRef | undefined;
    for (const table of tables) {
      type = table.info.get(callee)?.type;
      if (type !== undefined) {
        break;
      }
    }
    if (type === undefined) {
      const target = revision.resolution(module.module)?.targets.get(
        unparen(tree, callee),
      );
      if (target?.kind === "cap") {
        const serviceId = serviceOfCapability(target.id);
        const owner = serviceId === undefined
          ? undefined
          : moduleOfId(serviceId);
        const ownerModule = owner === undefined
          ? undefined
          : revision.checkedModule(owner);
        type = module.declarations.methodTypes.get(target.id) ??
          ownerModule?.declarations.methodTypes.get(target.id);
      }
    }
    if (type === undefined) {
      continue;
    }
    const fn = revision.types.node(revision.types.unfold(type));
    if (fn.kind !== "function") {
      continue;
    }
    const width = tree.ends[node] - tree.starts[node];
    if (best === undefined || width < best.width) {
      best = { callee: callee, args: args, fn: fn, width: width };
    }
  }
  if (best === undefined) {
    return undefined;
  }
  const names = parameterNames(revision, module.module, tree, best.callee);
  const parameters = best.fn.parameters.map((type, index) => {
    const contract = cleanErrors(showType(revision.types, type));
    const flags = best.fn.checked;
    const flag = flags === undefined ? undefined : flags[index];
    const checked = typeof flag === "boolean" && flag;
    return {
      ...(checked
        ? {
          documentation:
            `This entry accepts unknown input and validates it as ${contract}.`,
        }
        : {}),
      label: `${names[index] ?? `arg${index + 1}`}: ${
        checked ? `unknown -> ${contract}` : contract
      }`,
    };
  });
  const calleeTarget = revision.resolution(module.module)?.targets.get(
    unparen(tree, best.callee),
  );
  const capabilityId = calleeTarget?.kind === "cap"
    ? calleeTarget.id
    : undefined;
  const serviceId = capabilityId === undefined
    ? undefined
    : serviceOfCapability(capabilityId);
  const method = serviceId === undefined
    ? undefined
    : module.declarations.env.services.get(serviceId)?.methods.find((
      candidate,
    ) => candidate.id === capabilityId);
  const prefix = method?.replayability === undefined
    ? ""
    : `${method.replayability} `;
  return {
    label: `${prefix}${nodeText(tree, best.callee)}(${
      parameters.map((parameter) => parameter.label).join(", ")
    }): ${cleanErrors(showType(revision.types, best.fn.result))}${
      effectText(best.fn.failures, best.fn.requirements)
    }`,
    parameters: parameters,
    activeParameter: activeParameter(
      tree,
      best.args,
      offset,
      parameters.length,
    ),
  };
}
