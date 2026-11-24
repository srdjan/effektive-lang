// Contract edits come from checked body effect sets, never diagnostic prose.
import type { EditorOffset, EditorPath } from "./editor.ts";
import type { NodeId, SyntaxTree } from "./syntax.ts";
import { emptyMap, emptySet, setFrom } from "./runtime.ts";
import { isSourcePath } from "./paths.ts";
import type { FunctionBody } from "./check_project.ts";
import type { Revision } from "./db.ts";
import { diagnosticDelta } from "./diagnostic_delta.ts";
import type { SourceEdit } from "./source.ts";
import { reviseWithEdits } from "./editor_rename.ts";
import { capabilityOfService } from "./ids.ts";
import { EFFECT_ERROR_IDS } from "./resolve.ts";
import {
  arrowHeaderOf,
  diagnosticInside,
  resultEndOf,
} from "./editor_hints.ts";
import { functionParts } from "./syntax_queries.ts";
type CallerGapsAllowed = boolean;
type ContractAction = {
  readonly title: string;
  readonly function: string;
  readonly edits: readonly SourceEdit[];
};
/** The failures and requirements that the body needs and the written clauses lack. */
function missingEntries(
  fn: FunctionBody,
  body: NonNullable<FunctionBody["body"]>,
): {
  readonly failures: readonly string[];
  readonly uses: readonly string[];
} {
  const signature = fn.signature;
  return {
    // An open set has no clause to extend, so it never misses an entry.
    failures: signature.written.fails
      ? [...setFrom([...body.failures, ...fn.failures])].filter((id) =>
        !signature.failures.includes(id)
      )
      : [],
    uses: signature.written.uses
      ? body.requirements.filter((id) => !signature.requirements.includes(id))
      : [],
  };
}
function effectName(
  revision: Revision,
  module: string,
  id: string,
): string | undefined {
  for (const entry of EFFECT_ERROR_IDS) {
    const name = entry[0];
    const effectId = entry[1];
    if (id === effectId) {
      return name;
    }
  }
  const namespace = revision.resolution(module)?.namespace;
  for (const entry of namespace ?? []) {
    const name = entry[0];
    const binding = entry[1];
    const target = binding.target;
    if (
      target.kind !== "builtin" && target.kind !== "builtin-type" &&
      target.kind !== "field" && target.kind !== "unresolved" &&
      target.id === id
    ) {
      return name;
    }
    if (target.kind === "service") {
      for (const method of binding.service?.entry.methodList ?? []) {
        if (capabilityOfService(target.id, method.name) === id) {
          return `${name}.${method.name}`;
        }
      }
    }
  }
  return undefined;
}
/**
 * Names for missing requirements. A service name replaces its methods when
 * every method is missing. It takes the place of the first of those methods.
 */
function requirementNames(
  revision: Revision,
  module: string,
  ids: readonly string[],
): (string | undefined)[] {
  const missing = setFrom(ids);
  let whole = emptyMap<string, string>();
  let covered = emptySet<string>();
  for (const entry of revision.resolution(module)?.namespace ?? []) {
    const name = entry[0];
    const binding = entry[1];
    if (binding.target.kind !== "service") {
      continue;
    }
    const prefix = capabilityOfService(binding.target.id, "");
    const methods = (binding.service?.entry.methodList ?? []).map((m) =>
      prefix + m.name
    );
    if (
      methods.length === 0 || !methods.every((m) => missing.has(m)) ||
      methods.some((m) => covered.has(m))
    ) {
      continue;
    }
    whole = whole.set(ids.find((id) => methods.includes(id)) ?? "", name);
    for (const m of methods) {
      covered = covered.add(m);
    }
  }
  return ids.flatMap((id) => {
    const service = whole.get(id);
    if (service !== undefined) {
      return [service];
    }
    return covered.has(id) ? [] : [effectName(revision, module, id)];
  });
}
const CONTRACT_CODES: readonly string[] = [
  "failure-contract/001",
  "requirement-contract/001",
];
/**
 * Missing fails/with only, for written clauses of inline contracts with reliable bodies.
 * An action adds no diagnostic. With `allowCallerGaps`, it may add contract diagnostics:
 * a closed caller can miss the entries that the action gives to its callee.
 */
export function contractActionsAt(
  revision: Revision,
  path: EditorPath,
  start: EditorOffset,
  endInput: EditorOffset | undefined,
  allowCallerGaps: CallerGapsAllowed | undefined,
): readonly ContractAction[] {
  const end = endInput === undefined ? start : endInput;
  const module = revision.checkedModuleAt(path);
  if (module === undefined || !isSourcePath(path)) {
    return [];
  }
  const output: ContractAction[] = [];
  for (const fn of module.functions.values()) {
    const signature = fn.signature;
    const body = fn.body;
    if (signature.span.end < start || end < signature.span.start) {
      continue;
    }
    if (signature.annotation !== "arrow") {
      continue;
    }
    if (body === undefined) {
      continue;
    }
    const entry = revision.moduleInfo(module.module)?.index.byName.get(
      signature.name,
    );
    if (entry?.broken) {
      continue;
    }
    // Other body errors can make the inferred effect set incomplete.
    if (
      diagnosticInside(revision, module.path, signature.span, CONTRACT_CODES)
    ) {
      continue;
    }
    const missing = missingEntries(fn, body);
    const missingFailures = missing.failures;
    const missingUses = missing.uses;
    if (missingFailures.length === 0 && missingUses.length === 0) {
      continue;
    }
    const failureNames = missingFailures.map((id) =>
      effectName(revision, module.module, id)
    );
    const useNames = requirementNames(revision, module.module, missingUses);
    if ([...failureNames, ...useNames].some((n) => n === undefined)) {
      continue;
    }
    const tree = module.tree;
    const header = arrowHeaderOf(tree, signature.node);
    if (header?.token === undefined) {
      continue;
    }
    const token = header.token;
    const parts = functionParts(tree, header.arrow);
    const fails = parts.fails;
    const uses = parts.uses;
    const edits: SourceEdit[] = [];

    if (failureNames.length > 0) {
      // Without a written `fails` clause, only a binding type closes failures,
      // and adding a clause on the arrow cannot satisfy the binding type.
      if (fails === undefined) {
        continue;
      }
      edits[edits.length] = extendClause(
        tree,
        path,
        fails,
        "fails",
        failureNames,
      );
    }
    if (useNames.length > 0) {
      edits[edits.length] = uses === undefined
        ? insertWithClause(tree, path, token, useNames)
        : extendClause(tree, path, uses, "with", useNames);
    }
    // Merge insertions at a shared offset (e.g. `fails Other=>`) in clause order.
    const merged: readonly SourceEdit[] =
      edits.length === 2 && edits[0].span.start === edits[1].span.start
        ? [{ span: edits[0].span, text: edits[0].text + edits[1].text }]
        : edits;
    const checked = reviseWithEdits(revision, merged);
    if (!checked.ok) {
      continue;
    }
    const delta = diagnosticDelta(
      revision.diagnostics,
      checked.value.diagnostics,
      merged,
    );
    const harmful = allowCallerGaps
      ? delta.added.some((d) => !CONTRACT_CODES.includes(d.code))
      : delta.added.length > 0;
    if (harmful || delta.removed.length === 0) {
      continue;
    }
    output[output.length] = {
      title: `Add missing ${
        missingClauseName(missingFailures, missingUses)
      } entries`,
      function: signature.id,
      edits: merged,
    };
  }
  return output;
}
/**
 * One action that writes the inferred failure set of the module-level function
 * whose header holds `start` as a `fails` clause. The header runs from the start
 * of the declaration to the end of its `=>` token, so `end` is not used. The
 * action needs a visible name for every error.
 */
export function failsClauseActionsAt(
  revision: Revision,
  path: EditorPath,
  start: EditorOffset,
): readonly ContractAction[] {
  const module = revision.checkedModuleAt(path);
  if (module === undefined || !isSourcePath(path)) {
    return [];
  }
  const tree = module.tree;
  for (const fn of module.functions.values()) {
    const signature = fn.signature;
    const token = arrowHeaderOf(tree, signature.node)?.token;
    if (
      token === undefined || start < signature.span.start ||
      start > tree.ends[token]
    ) {
      continue;
    }
    // The headers of two functions never overlap: this is the only candidate.
    const entry = revision.moduleInfo(module.module)?.index.byName.get(
      signature.name,
    );
    if (
      signature.annotation !== "arrow" || signature.written.fails ||
      entry?.broken ||
      diagnosticInside(revision, module.path, signature.span, undefined)
    ) {
      return [];
    }
    const names = fn.failures.map((id) =>
      effectName(revision, module.module, id)
    );
    if (names.some((n) => n === undefined)) {
      return [];
    }
    const at = resultEndOf(tree, signature.node);
    if (at === -1) {
      return [];
    }
    const clause = ` fails ${names.length === 0 ? "never" : names.join(" | ")}`;
    const edits: SourceEdit[] = [{
      span: { source: path, start: at, end: at },
      text: clause,
    }];
    return [{ title: `Write${clause}`, function: signature.id, edits: edits }];
  }
  return [];
}

function extendClause(
  tree: SyntaxTree,
  path: string,
  clause: NodeId,
  keyword: "fails" | "with",
  names: readonly (string | undefined)[],
): SourceEdit {
  const list = names.join(" | ");
  // A clause that holds only `never` has no entry to extend: replace it.
  const end = tree.ends[clause];
  if (
    tree.text.slice(tree.starts[clause] + keyword.length, end).trim() ===
      "never"
  ) {
    return {
      span: { source: path, start: end - "never".length, end: end },
      text: list,
    };
  }
  return { span: { source: path, start: end, end: end }, text: ` | ${list}` };
}

function insertWithClause(
  tree: SyntaxTree,
  path: string,
  token: NodeId,
  names: readonly (string | undefined)[],
): SourceEdit {
  const fallback = tree.starts[token];
  const lead = tree.text.slice(fallback - 1, fallback).trim() === "" ? "" : " ";
  return {
    span: { source: path, start: fallback, end: fallback },
    text: `${lead}with ${names.join(" | ")} `,
  };
}
function missingClauseName(
  failures: readonly string[],
  uses: readonly string[],
): string {
  if (failures.length === 0) return "with";
  return uses.length > 0 ? "fails and with" : "fails";
}
