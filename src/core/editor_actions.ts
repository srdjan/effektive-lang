// Contract edits come from checked effects and resolved names.
import type { EditorOffset, EditorPath } from "./editor.ts";
import {
  hasProblem,
  kindOf,
  type NodeId,
  nodeText,
  SyntaxKind,
  type SyntaxTree,
} from "./syntax.ts";
import { emptySet, setFrom } from "./runtime.ts";
import { TriviaKind } from "./lex.ts";
import { isSourcePath } from "./paths.ts";
import type { FunctionBody } from "./check_project.ts";
import type { Revision } from "./db.ts";
import { diagnosticDelta } from "./diagnostic_delta.ts";
import type { Diagnostic } from "./diagnostics.ts";
import type { SourceEdit, Span } from "./source.ts";
import type { ModuleResolution } from "./resolve.ts";
import { reviseWithEdits } from "./editor_rename.ts";
import { clauseText, effectName } from "./contract_names.ts";
import {
  arrowHeaderOf,
  diagnosticInside,
  RELIABLE_CODES,
  resultEndOf,
} from "./editor_hints.ts";
import { functionParts, kidsOfKind } from "./syntax_queries.ts";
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
const CONTRACT_CODES: readonly string[] = [
  "failure-contract/001",
  "requirement-contract/001",
];
/** The arrow that repairs a diagnostic, or undefined when the code is not an arrow code. */
function arrowFixFor(code: string): "~>" | "=>" | undefined {
  if (code === "execution-mode/006") return "~>";
  return code === "execution-mode/007" ? "=>" : undefined;
}
const IGNORED_BODY_CODES: readonly string[] = [
  ...CONTRACT_CODES,
  ...RELIABLE_CODES,
];
/**
 * The unchecked actions of the functions that touch the range. Missing
 * fails/with only, for written clauses of inline contracts with reliable bodies.
 */
function contractCandidates(
  revision: Revision,
  path: EditorPath,
  start: EditorOffset,
  endInput: EditorOffset | undefined,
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
      diagnosticInside(
        revision,
        module.path,
        signature.span,
        IGNORED_BODY_CODES,
      )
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
      effectName(revision.resolution(module.module), id)
    );
    const useNames = missingUses.map((id) =>
      effectName(revision.resolution(module.module), id)
    );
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
 * True when `edits` remove a diagnostic and add no harmful one. An edit can
 * uncover an independent spelling diagnostic. With `allowCallerGaps`, it may
 * expose a missing entry in a closed caller's contract.
 */
function areSafeEdits(
  revision: Revision,
  edits: readonly SourceEdit[],
  allowCallerGaps: CallerGapsAllowed | undefined,
): boolean {
  const checked = reviseWithEdits(revision, edits);
  if (!checked.ok) {
    return false;
  }
  const delta = diagnosticDelta(
    revision.diagnostics,
    checked.value.diagnostics,
    edits,
  );
  // A contract error hides spelling checks. Their own actions repair those findings.
  const added = delta.added.filter((d) =>
    arrowFixFor(d.code) === undefined && d.code !== "type-mismatch/016"
  );
  const harmful = allowCallerGaps
    ? added.some((d) => !CONTRACT_CODES.includes(d.code))
    : added.length > 0;
  return !harmful && delta.removed.length > 0;
}
/** The safe actions that add missing contract entries in the range. */
export function contractActionsAt(
  revision: Revision,
  path: EditorPath,
  start: EditorOffset,
  endInput: EditorOffset | undefined,
  allowCallerGaps: CallerGapsAllowed | undefined,
): readonly ContractAction[] {
  return contractCandidates(revision, path, start, endInput).filter((action) =>
    areSafeEdits(revision, action.edits, allowCallerGaps)
  );
}
/**
 * The safe contract actions of all source files for `check --fix`, with caller
 * gaps allowed. One check covers all actions when their edits are safe
 * together. Else each action is checked alone, at one check for each action.
 */
export function projectContractActions(
  revision: Revision,
): readonly ContractAction[] {
  const actions = [...revision.inputs()].flatMap(([path, text]) =>
    contractCandidates(revision, path, 0, text.length)
  );
  // No action needs no check: a clean project stays at one check.
  if (actions.length === 0) return actions;
  if (areSafeEdits(revision, actions.flatMap((a) => a.edits), true)) {
    return actions;
  }
  return actions.filter((action) => areSafeEdits(revision, action.edits, true));
}
type DiagnosticAction = ContractAction & { readonly diagnostic: Diagnostic };
/**
 * The actions that repair an arrow diagnostic that touches the range. An edit
 * replaces a wrong arrow token or adds parentheses around a bare parameter.
 */
export function arrowActionsAt(
  revision: Revision,
  path: EditorPath,
  start: EditorOffset,
  endInput: EditorOffset | undefined,
): readonly DiagnosticAction[] {
  return repairActionsAt(revision, path, start, endInput).filter((action) =>
    action.diagnostic.code === "syntax/017" ||
    arrowFixFor(action.diagnostic.code) !== undefined
  );
}

function hasCommentIn(tree: SyntaxTree, range: Span): boolean {
  const trivia = tree.lexed.trivia;
  return trivia.starts.some((start, i) =>
    range.start <= start && start < range.end &&
    trivia.kinds[i] !== TriviaKind.Whitespace
  );
}

/** Expand a complete requirement list without replacing comments. */
function explicitRequirementEdit(
  tree: SyntaxTree,
  resolution: ModuleResolution,
  span: Span,
): SourceEdit | undefined {
  const name = [...resolution.targets.keys()].find((node) =>
    kindOf(tree, node) === SyntaxKind.QualifiedName &&
    tree.starts[node] === span.start && tree.ends[node] === span.end
  );
  if (name === undefined) return undefined;
  const clause = tree.parents[name];
  if (
    kindOf(tree, clause) !== SyntaxKind.WithClause || hasProblem(tree, clause)
  ) {
    return undefined;
  }
  const entries = kidsOfKind(tree, clause, SyntaxKind.QualifiedName);
  const range = {
    source: span.source,
    start: tree.starts[entries[0]],
    end: tree.ends[entries[entries.length - 1]],
  };
  if (hasCommentIn(tree, range)) return undefined;

  const methods: string[] = [];
  for (const entry of entries) {
    const text = nodeText(tree, entry);
    if (text === "never") continue;
    const target = resolution.targets.get(entry);
    if (target?.kind === "cap") {
      methods[methods.length] = text;
    } else if (target?.kind === "service") {
      const service = resolution.namespace.get(text)?.service;
      if (service === undefined) return undefined;
      for (const method of service.entry.methodList) {
        methods[methods.length] = `${text}.${method.name}`;
      }
    } else {
      return undefined;
    }
  }
  return {
    span: range,
    text: methods.length === 0 ? "never" : [...setFrom(methods)].join(" | "),
  };
}

/** The safe source edits for structural diagnostics. */
export function repairActionsAt(
  revision: Revision,
  path: EditorPath,
  start: EditorOffset,
  endInput: EditorOffset | undefined,
): readonly DiagnosticAction[] {
  const end = endInput === undefined ? start : endInput;
  const module = revision.checkedModuleAt(path);
  if (module === undefined || !isSourcePath(path)) {
    return [];
  }
  const tree = module.tree;
  const resolution = revision.resolution(module.module);
  let repairedLists = emptySet<number>();
  const diagnostics = [
    ...module.diagnostics,
    ...(resolution?.diagnostics ?? []),
    ...(revision.moduleInfoAt(path)?.parseDiagnostics ?? []),
  ];
  return diagnostics.flatMap((diagnostic): DiagnosticAction[] => {
    const span = diagnostic.span;
    if (span.source !== path || span.end < start || end < span.start) {
      return [];
    }
    if (diagnostic.code === "type-mismatch/016" && !hasCommentIn(tree, span)) {
      return [{
        title: "Omit the `unknown` annotation",
        function: `${path}:${span.start}`,
        edits: [{ span: span, text: "" }],
        diagnostic: diagnostic,
      }];
    }
    if (
      diagnostic.code === "requirement-contract/005" && resolution !== undefined
    ) {
      const edit = explicitRequirementEdit(tree, resolution, span);
      if (edit === undefined || repairedLists.has(edit.span.start)) return [];
      repairedLists = repairedLists.add(edit.span.start);
      return [{
        title: "Write explicit service methods",
        function: `${path}:${edit.span.start}`,
        edits: [edit],
        diagnostic: diagnostic,
      }];
    }
    if (diagnostic.code === "syntax/017" || diagnostic.code === "syntax/018") {
      const name = tree.text.slice(span.start, span.end);
      const replacement = diagnostic.code === "syntax/017"
        ? `(${name})`
        : `${name}: ${name}`;
      return [{
        title: `Write \`${replacement}\``,
        function: `${path}:${span.start}`,
        edits: [{ span: span, text: replacement }],
        diagnostic: diagnostic,
      }];
    }
    if (diagnostic.code === "syntax/021") {
      const name = tree.text.slice(span.start + "imports".length, span.end)
        .trim();
      if (name === "") return [];
      const replacement = `import { ${name} }`;
      return [{
        title: `Write \`${replacement}\``,
        function: `${path}:${span.start}`,
        edits: [{ span: span, text: replacement }],
        diagnostic: diagnostic,
      }];
    }
    const arrow = arrowFixFor(diagnostic.code);
    if (arrow === undefined) return [];
    // A nested arrow has no function signature, so its key is its position.
    const owner = [...module.functions.values()].find((fn) => {
      const token = arrowHeaderOf(tree, fn.signature.node)?.token;
      return token !== undefined && tree.starts[token] === span.start;
    });
    return [{
      title: `Write \`${arrow}\``,
      function: owner?.signature.id ?? `${path}:${span.start}`,
      edits: [{ span: span, text: arrow }],
      diagnostic: diagnostic,
    }];
  });
}
/**
 * The action that writes the omitted `fails` clause of the module-level function
 * whose header holds `start`. The header runs from the
 * start of the declaration to the end of its `=>` token, so `end` is not used.
 * An action needs a visible name for every entry. Architecture diagnostics do
 * not stop an action, because they come from complete inferred sets.
 */
export function clauseActionsAt(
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
      signature.annotation !== "arrow" || entry?.broken ||
      diagnosticInside(
        revision,
        module.path,
        signature.span,
        RELIABLE_CODES,
      )
    ) {
      return [];
    }
    const at = resultEndOf(tree, signature.node);
    if (at === -1) {
      return [];
    }
    const resolution = revision.resolution(module.module);
    const write = (
      names: readonly (string | undefined)[],
    ): readonly ContractAction[] => {
      const known = names.filter((n) => n !== undefined);
      if (known.length !== names.length) return [];
      const clause = clauseText("fails", known);
      const edit = {
        span: { source: path, start: at, end: at },
        text: ` ${clause}`,
      };
      return [{
        title: `Write ${clause}`,
        function: signature.id,
        edits: [edit],
      }];
    };
    return signature.written.fails
      ? []
      : write(fn.failures.map((id) => effectName(resolution, id)));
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
