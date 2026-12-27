// The rules for code that `retry` repeats, that `race` cancels, that `all` and
// `map` run at one time, and that a marked method of a `layer` runs. Each rule
// reads the run of that code from `code_runs.ts`.

import {
  type BodyRuns,
  bodyRuns,
  CANCEL,
  type CodeInput,
  type CodeSummary,
  optionValue,
  outerRefs,
  type RefWrite,
  runsTogether,
} from "./code_runs.ts";
import {
  type Diagnostic,
  makeDiagnosticWithRelated,
  type RelatedSpan,
} from "./diagnostics.ts";
import { shortName } from "./ids.ts";
import type { ServiceDecl, ServiceId, ValueId } from "./ir.ts";
import { SCOPE_CAPABILITY } from "./ir.ts";
import { kindOf, type NodeId, nodeSpan, SyntaxKind } from "./syntax.ts";
import { argNodes, kidsOf, recordFieldParts } from "./syntax_queries.ts";
import type { BodyTable, NodeFact } from "./tables.ts";

export type ReplayInput = CodeInput & {
  readonly summaries: ReadonlyMap<ValueId, CodeSummary>;
  readonly services: ReadonlyMap<ServiceId, ServiceDecl>;
};

const WRITES_OUTER_REF = "writes an outer `Ref` here";
const SETS_OUTER_REF =
  "uses `setRef` on an outer `Ref` here; use atomic `updateRef` instead";

/** One note for each written place, in source order. */
function refNotes(
  refs: readonly RefWrite[],
  message: string,
): readonly RelatedSpan[] {
  return refs.map((ref) => ({ span: ref.span, message: message })).filter((
    note,
    index,
    notes,
  ) =>
    notes.findIndex((other) =>
      other.span.start === note.span.start && other.span.end === note.span.end
    ) === index
  ).toSorted((a, b) => a.span.start - b.span.start);
}

function sets(refs: readonly RefWrite[]): readonly RefWrite[] {
  return refs.filter((ref) => ref.op === "set");
}

/** The first failure that can follow a successful write, and the written methods. */
function lateFailure(
  run: ReturnType<BodyRuns["held"]>,
):
  | { readonly methods: string; readonly notes: readonly RelatedSpan[] }
  | undefined {
  return [...run.stops].flatMap(([stop, place]) =>
    stop === CANCEL || place.write === undefined ? [] : [{
      methods: place.write.methods.map(shortName).join(", "),
      notes: place.notes,
    }]
  )[0];
}

/** The source name of a call that runs one callback for each item, if it can run them at one time. */
function mapName(fact: NodeFact): "map" | "filterMap" | undefined {
  if (fact.kind === "map-effect") return "map";
  if (fact.kind !== "builtin") return undefined;
  if (fact.name === "filterMap") return "filterMap";
  return fact.name === "map" || fact.name === "traverse" ? "map" : undefined;
}

export function replayDiagnostics(input: ReplayInput): readonly Diagnostic[] {
  const tree = input.tree;
  function report(
    node: NodeId,
    message: string,
    related: readonly RelatedSpan[],
  ): readonly Diagnostic[] {
    return related.length === 0 ? [] : [makeDiagnosticWithRelated(
      "requirement-contract/003",
      message,
      nodeSpan(tree, node),
      related,
    )];
  }
  /** An unmarked method has its own report. The retry cannot run it again at all. */
  function requiresUnmarked(table: BodyTable, job: NodeId): boolean {
    return table.info.get(job)?.requirements.some((capability) =>
      capability !== SCOPE_CAPABILITY &&
      input.methodOf(capability)?.replayability === undefined
    ) ?? false;
  }
  function retry(
    table: BodyTable,
    runs: BodyRuns,
    node: NodeId,
    args: readonly NodeId[],
  ): readonly Diagnostic[] {
    const again = optionValue(tree, args[1], "while");
    const run = runs.evaluate(args[0]);
    const refs = [
      ...outerRefs(tree, args[0], run.refs),
      ...(again === undefined ? [] : runs.held(again).refs),
    ];
    const repeated = requiresUnmarked(table, args[0])
      ? undefined
      : lateFailure(run);
    return [
      ...report(
        node,
        "`retry` cannot write an outer `Ref`; create the `Ref` inside `retry` or move the write outside `retry`",
        refNotes(refs, WRITES_OUTER_REF),
      ),
      ...(repeated === undefined ? [] : report(
        node,
        `\`retry\` can repeat ${repeated.methods} after it succeeds, because the attempt can still fail; give each call its own \`retry\``,
        repeated.notes,
      )),
    ];
  }
  function outerJobRefs(runs: BodyRuns, jobs: NodeId): readonly RefWrite[] {
    return runs.jobs(jobs).flatMap((job) =>
      outerRefs(tree, job.root, job.run.refs)
    );
  }
  function markedMethods(
    runs: BodyRuns,
    service: ServiceId | undefined,
    acquire: NodeId,
  ): readonly Diagnostic[] {
    const declaration = service === undefined
      ? undefined
      : input.services.get(service);
    const record = runs.valueNode(acquire);
    if (
      declaration === undefined ||
      kindOf(tree, record) !== SyntaxKind.RecordExpr
    ) return [];
    return kidsOf(tree, record).flatMap((field) => {
      const parts = recordFieldParts(tree, field);
      const method = declaration.methods.find((item) =>
        item.name === parts?.label
      );
      if (method?.replayability === undefined) return [];
      const value = parts?.value ?? field;
      const run = runs.held(value);
      const declared =
        `\`layer\` method ${declaration.name}.${method.name} is declared \`${method.replayability}\``;
      if (method.replayability === "readonly") {
        return report(
          value,
          `${declared} and cannot write an outer \`Ref\``,
          refNotes(run.refs, WRITES_OUTER_REF),
        );
      }
      const late = lateFailure(run);
      return late === undefined ? [] : report(
        value,
        `${declared} and cannot fail after ${late.methods} succeeds; do the work that can fail before that call, or handle its failure`,
        late.notes,
      );
    });
  }
  function rule(
    table: BodyTable,
    runs: () => BodyRuns,
    node: NodeId,
    fact: NodeFact,
  ): readonly Diagnostic[] {
    const args = argNodes(tree, node);
    if (args[0] === undefined) return [];
    if (fact.kind === "retry" || fact.kind === "retry-with-schedule") {
      return retry(table, runs(), node, args);
    }
    if (fact.kind === "race-all") {
      return report(
        node,
        "`race` cannot write an outer `Ref`; create the `Ref` inside the raced branch or move the write outside `race`",
        refNotes(outerJobRefs(runs(), args[0]), WRITES_OUTER_REF),
      );
    }
    if (fact.kind === "layer") {
      return args[1] === undefined
        ? []
        : markedMethods(runs(), fact.service, args[1]);
    }
    if (fact.kind === "builtin" && fact.name === "all") {
      return !runsTogether(tree, args[1]) ? [] : report(
        node,
        "concurrent `all` cannot use `setRef` on an outer `Ref`; use atomic `updateRef` or create the `Ref` inside the branch",
        refNotes(sets(outerJobRefs(runs(), args[0])), SETS_OUTER_REF),
      );
    }
    const mapped = mapName(fact);
    if (
      mapped === undefined || args[1] === undefined ||
      !runsTogether(tree, args[2])
    ) return [];
    return report(
      node,
      `concurrent \`${mapped}\` cannot use \`setRef\` on an outer \`Ref\`; use atomic \`updateRef\` or create the \`Ref\` inside the callback`,
      refNotes(sets(runs().held(args[1]).refs), SETS_OUTER_REF),
    );
  }
  return input.declarations.flatMap((declaration) => {
    const table = declaration.table;
    let made: BodyRuns | undefined;
    function runs(): BodyRuns {
      made = made ?? bodyRuns(
        input,
        table,
        (id) => input.summaries.get(id) ?? input.imported.get(id),
      );
      return made;
    }
    return [...table.facts].flatMap(([node, fact]) =>
      rule(table, runs, node, fact)
    );
  });
}
