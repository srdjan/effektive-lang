// Ambient runtime effect analysis (`Clock`, `Random`, and `Declassify`).
// Tracks direct and transitive uses of wall-clock operations (`now`, `sleep`,
// `timeout`, `retry` with a `schedule`), nondeterministic randomness (`random`,
// `randomInt`), and secret declassification (`declassify`) across module-level
// functions and constants without reserving user service names such as
// `service Clock`.

import type { ValueId } from "./ir.ts";
import type { ModuleResolution } from "./resolve.ts";
import { emptyMap, indices } from "./runtime.ts";
import type { Span } from "./source.ts";
import { type NodeId, nodeSpan, type SyntaxTree, walk } from "./syntax.ts";
import type { BodyTable } from "./tables.ts";
import { compareText } from "./util.ts";

export type AmbientUsage = {
  readonly clock: readonly Span[];
  readonly random: readonly Span[];
  readonly declassify: readonly Span[];
  readonly schemaDecode: readonly Span[];
};

export type AmbientSummary = {
  readonly clock: boolean;
  readonly random: boolean;
  readonly declassify: boolean;
  readonly schemaDecode: boolean;
};

export type AmbientDeclaration = {
  readonly id: ValueId;
  readonly exported: boolean;
  readonly root: NodeId | undefined;
  readonly table: BodyTable;
};

type DirectAmbient = {
  readonly id: ValueId;
  readonly clock: readonly Span[];
  readonly random: readonly Span[];
  readonly declassify: readonly Span[];
  readonly schemaDecode: readonly Span[];
  readonly refs: readonly { readonly target: ValueId; readonly span: Span }[];
};

function compareSpan(a: Span, b: Span): number {
  return compareText(a.source, b.source) || a.start - b.start || a.end - b.end;
}

function uniqueSortedSpans(spans: readonly Span[]): readonly Span[] {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort(compareSpan);
  const out: Span[] = [sorted[0]];
  for (const span of sorted.slice(1)) {
    const prev = out[out.length - 1];
    if (
      span.source !== prev.source || span.start !== prev.start ||
      span.end !== prev.end
    ) {
      out[out.length] = span;
    }
  }
  return out;
}

function collectDirect(
  tree: SyntaxTree,
  resolution: ModuleResolution,
  decl: AmbientDeclaration,
): DirectAmbient {
  const clock: Span[] = [];
  const random: Span[] = [];
  const declassify: Span[] = [];
  const schemaDecode: Span[] = [];
  const refs: { readonly target: ValueId; readonly span: Span }[] = [];
  for (const entry of decl.table.facts) {
    const node = entry[0];
    const fact = entry[1];
    if (
      fact.kind === "now" || fact.kind === "sleep" ||
      fact.kind === "timeout" ||
      (fact.kind === "retry-with-schedule" && fact.schedule)
    ) {
      clock[clock.length] = nodeSpan(tree, node);
    } else if (fact.kind === "random" || fact.kind === "random-int") {
      random[random.length] = nodeSpan(tree, node);
    } else if (fact.kind === "declassify") {
      declassify[declassify.length] = nodeSpan(tree, node);
    } else if (fact.kind === "schema" && fact.op === "decode") {
      schemaDecode[schemaDecode.length] = nodeSpan(tree, node);
    }
  }
  if (decl.root !== undefined) {
    const _walked = walk(tree, decl.root, (node) => {
      const target = resolution.targets.get(node);
      if (target?.kind === "value") {
        refs[refs.length] = {
          target: target.id,
          span: nodeSpan(tree, node),
        };
      }
      return undefined;
    });
  }
  return {
    id: decl.id,
    clock: clock,
    random: random,
    declassify: declassify,
    schemaDecode: schemaDecode,
    refs: refs,
  };
}

/**
 * Computes direct and transitive `Clock` / `Random` / `Declassify` usage for
 * every function and constant in one module, combining local calls with
 * `imported` summaries.
 */
export function analyzeModuleAmbient(input: {
  readonly tree: SyntaxTree;
  readonly resolution: ModuleResolution;
  readonly declarations: readonly AmbientDeclaration[];
  readonly imported: ReadonlyMap<ValueId, AmbientSummary>;
}): ReadonlyMap<ValueId, AmbientUsage> {
  const direct = input.declarations.map((decl) =>
    collectDirect(input.tree, input.resolution, decl)
  );
  let flags = emptyMap<ValueId, AmbientSummary>();
  for (const item of direct) {
    flags = flags.set(item.id, {
      clock: item.clock.length > 0,
      random: item.random.length > 0,
      declassify: item.declassify.length > 0,
      schemaDecode: item.schemaDecode.length > 0,
    });
  }
  function summaryOf(id: ValueId): AmbientSummary | undefined {
    return flags.get(id) ?? input.imported.get(id);
  }
  for (const _round of indices(direct.length + 1)) {
    let changed = false;
    for (const item of direct) {
      const current = flags.get(item.id) ?? {
        clock: false,
        random: false,
        declassify: false,
        schemaDecode: false,
      };
      let clock = current.clock;
      let random = current.random;
      let declassify = current.declassify;
      let schemaDecode = current.schemaDecode;
      for (const ref of item.refs) {
        const target = summaryOf(ref.target);
        if (target?.clock) clock = true;
        if (target?.random) random = true;
        if (target?.declassify) declassify = true;
        if (target?.schemaDecode) schemaDecode = true;
      }
      if (
        clock !== current.clock || random !== current.random ||
        declassify !== current.declassify ||
        schemaDecode !== current.schemaDecode
      ) {
        flags = flags.set(item.id, {
          clock: clock,
          random: random,
          declassify: declassify,
          schemaDecode: schemaDecode,
        });
        changed = true;
      }
    }
    if (!changed) break;
  }
  let result = emptyMap<ValueId, AmbientUsage>();
  for (const item of direct) {
    const clock: Span[] = [...item.clock];
    const random: Span[] = [...item.random];
    const declassify: Span[] = [...item.declassify];
    const schemaDecode: Span[] = [...item.schemaDecode];
    for (const ref of item.refs) {
      const target = summaryOf(ref.target);
      if (target?.clock) clock[clock.length] = ref.span;
      if (target?.random) random[random.length] = ref.span;
      if (target?.declassify) declassify[declassify.length] = ref.span;
      if (target?.schemaDecode) schemaDecode[schemaDecode.length] = ref.span;
    }
    if (
      clock.length > 0 || random.length > 0 || declassify.length > 0 ||
      schemaDecode.length > 0
    ) {
      result = result.set(item.id, {
        clock: uniqueSortedSpans(clock),
        random: uniqueSortedSpans(random),
        declassify: uniqueSortedSpans(declassify),
        schemaDecode: uniqueSortedSpans(schemaDecode),
      });
    }
  }
  return result;
}

/** Projects a module's exported values to their boolean ambient summary. */
export function ambientSummaryOf(
  usage: ReadonlyMap<ValueId, AmbientUsage>,
  exported: ReadonlySet<ValueId>,
): ReadonlyMap<ValueId, AmbientSummary> {
  let summary = emptyMap<ValueId, AmbientSummary>();
  for (const id of exported) {
    const entry = usage.get(id);
    if (entry !== undefined) {
      summary = summary.set(id, {
        clock: entry.clock.length > 0,
        random: entry.random.length > 0,
        declassify: entry.declassify.length > 0,
        schemaDecode: entry.schemaDecode.length > 0,
      });
    }
  }
  return summary;
}

/** Deterministic cache key for a module's exported ambient runtime usage. */
export function ambientKeyOf(
  summary: ReadonlyMap<ValueId, AmbientSummary>,
): string {
  if (summary.size === 0) return "";
  const entries = [...summary.entries()]
    .sort((a, b) => compareText(a[0], b[0]))
    .map((entry) => [
      entry[0],
      entry[1].clock,
      entry[1].random,
      entry[1].declassify,
      entry[1].schemaDecode,
    ]);
  return JSON.stringify(entries);
}
