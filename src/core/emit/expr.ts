// The expression scheme: `pure`, `inGen`, and `asEffect`, the leaf and hoist
// rules, the control forms, and the parentheses around `yield*`.

import { emptySet, indices, setFrom } from "../runtime.ts";
import {
  fieldKey,
  needsFieldAdapter,
  prototypeField,
  sensitiveField,
  serviceErrorCheck,
  serviceResultCheck,
  taggedFields,
} from "./fields.ts";
import type {
  Arm,
  DeclarationId,
  DefectHandler,
  Expr,
  Field,
  FunctionType,
  Handler,
  LocalId,
  Pattern,
  Step,
  Type,
  ValueId,
} from "../ir.ts";
import {
  isClosedUnitId,
  SAFE_INT_ID,
  SCHEMA_ERROR_ID,
  SCHEMA_ISSUE_ID,
  TIMEOUT_ERROR_ID,
} from "../ir.ts";
import { defectMessage } from "./helper_declarations.ts";
import {
  alt,
  arrowBody,
  assignment,
  braces,
  bracketed,
  type Doc,
  group,
  type GroupId,
  hangingFill,
  hard,
  hasHardLine,
  ifBreak,
  ifBroke,
  ifFits,
  ifFitsFlat,
  ifFitsPastBodies,
  indent,
  join,
  line,
  member,
  property,
  replaced,
  soft,
  spanEnds,
  spanned,
  spansLines,
  through,
} from "./doc.ts";
import { effectLeaf, effectStructural } from "./families/effect.ts";
import { layerStructural } from "./families/layer.ts";
import { schemaLeaf, schemaStructural } from "./families/schema.ts";
import { scopeLeaf } from "./families/scope.ts";
import { streamStructural } from "./families/stream.ts";
import {
  arrowParts,
  assigned,
  at,
  callArguments,
  type Chain,
  type ChainHead,
  type ChainTail,
  type CondChain,
  type Emitted,
  emitted,
  flush,
  free,
  headOf,
  huggedArrow,
  type Kid,
  type Mode,
  openedHead,
  plainEmitted,
  PREC,
  type Run,
} from "./emitted.ts";
import { internal } from "./failure.ts";
import type { ExprScope, FieldHelperKey } from "./module_state.ts";
import { resolvedAs } from "./type_query.ts";
import { methodOfCapability, serviceOfCapability } from "./identity.ts";
import {
  bracketsBreak,
  callTypeArgument,
  channelTypeArguments,
  hasSchemaMetadata,
  parameterDoc,
  schemaLabelDoc,
  typeArguments,
  typeDoc,
} from "./types.ts";
import {
  type Callee,
  LEAF_CALLS,
  OPERAND_CALLS,
  type OperandCallKind,
  type Treatment,
  UPDATE_REF_EFFECT,
} from "./calls.ts";
import {
  evaluatedChildren,
  type ExprOf,
  isLeafExpr,
  isStableValue,
} from "./shape.ts";
import { patternBinding } from "./walk.ts";
import {
  asBuiltinInstanceName,
  builtinInstanceName,
  isLocalId,
  knownBuiltinInstanceName,
  shortName,
  tokenOfId,
} from "../ids.ts";
type PrimitiveLiteral =
  & Extract<Expr, {
    readonly kind: "literal";
  }>
  & {
    readonly value: string | number | boolean;
  };
/** A boolean, number, or string literal; a unit literal is excluded. */
function isPrimitiveLiteral(e: Expr): e is PrimitiveLiteral {
  return e.kind === "literal" && e.value !== null;
}
function binaryPrecedence(operator: string): number {
  if (operator === "||") return PREC.or;
  if (operator === "&&") return PREC.and;
  if (operator === "===" || operator === "!==") return PREC.equality;
  if (["<", "<=", ">", ">="].includes(operator)) return PREC.relational;
  if (operator === "+" || operator === "-") return PREC.additive;
  return PREC.multiplicative;
}
// ------------------------------------------------------------------ conditionals
/** The test of a conditional. `tail` is the depth of the lines after the first, if the test breaks. */
function testDoc(test: Emitted, tail: number): Doc {
  return test.run === undefined
    ? indented(at(test, PREC.or), tail - 1)
    : runDoc(test.run, tail);
}
/** A test after the first test of a conditional chain. */
type LaterTest = {
  /** The whole test, with the span ends that belong to it. */
  readonly doc: Doc;
  /**
   * Present when the test is `left operator right`. `head` is the text up to
   * and including the operator. `right` is the last operand. The test is
   * `head`, a space, and `right` when it is on one line.
   */
  readonly split: {
    readonly head: Doc;
    readonly right: Doc;
  } | undefined;
  /**
   * Present when the test can join the first line. It is the text that the
   * joined line must hold: `split.head`, or the first operand of another run
   * with its operator.
   */
  readonly lead: Doc | undefined;
};
/**
 * A pair prints at least `x ? y : `, 8 columns. So a joined line of 10 pairs
 * does not fit in 80 columns, and the printer tries no later test.
 */
const MAX_JOINED_PAIRS = 10;
/** `(() => { statements })()`: an arrow with a block, called at once. */
function calledBlock(statements: readonly Doc[]): Doc {
  return ["(() => ", braces(statements), ")()"];
}
/**
 * An arrow alternate: the line up to the first break of its body, the body,
 * and `trail`, the text after the body on its line when the body is below the
 * arrow. After a parenthesized arrow, `trail` is `);`. A call with one
 * argument puts its `)` on the next line, so `trail` is empty. With more
 * arguments, a call prints the arrow in place only when the arrow has a hard
 * line, and then `conditionalPair` does not read `trail`.
 */
type ArrowAlternate = {
  readonly head: Doc;
  readonly body: Doc;
  readonly trail: Doc;
};
/**
 * The parts of `e` when it is an arrow whose body can move below `=>`, as
 * `(($t0: Int) => Effect.succeed(` and the body. A call that prints such an
 * arrow in place, as `Option.some(($t0: Int) => Effect.succeed(`, has the
 * parts of the arrow. The head of a call in parentheses starts with the
 * parenthesis, as `(yield* g(`. Undefined for another expression, or for a
 * body without a head.
 */
function arrowAlternate(e: Emitted): ArrowAlternate | undefined {
  const parts = e.chain === undefined ? huggedArrow(e.doc) : arrowParts(e);
  const open = e.chain === undefined ? headOf(at(e, PREC.conditional)) : "(";
  const head = parts === undefined ? undefined : headOf(parts.body);
  return parts === undefined || open === undefined || head === undefined
    ? undefined
    : {
      head: [open, parts.arrow, " => ", head],
      body: parts.body,
      trail: e.chain === undefined ? "" : ");",
    };
}
/**
 * The conditional chain `first ? arms[0] : tests[0] ? arms[1] : ... : last`.
 * `deno fmt` prints every `?` and `:` of the chain at one indentation level.
 * When a test does not fit on its `: test` line, `deno fmt` joins the pairs
 * before the test and the left side of the test on the line of `first`, if
 * that line fits. Then the right side of the test sits two levels deeper than
 * the chain. It joins at most one test, and not after a pair with a hard line.
 * A test that is another run joins when its first operand and operator fit on
 * that line. The other operands follow on the lines below.
 */
function conditionalChain(
  first: Doc,
  tests: readonly LaterTest[],
  arms: readonly Doc[],
  last: Doc,
  alternate: ArrowAlternate | undefined,
): Doc {
  const broken: Doc = [
    first,
    indent([
      line,
      "? ",
      arms[0],
      ...tests.flatMap((test, i) => [
        line,
        ": ",
        test.doc,
        line,
        "? ",
        arms[i + 1],
      ]),
      line,
      ": ",
      last,
    ]),
  ];
  const reach = Math.min(tests.length, MAX_JOINED_PAIRS);
  if (reach === 0) {
    return conditionalPair(first, arms[0], last, broken, alternate);
  }
  // `options[k - 1]` is the layout where `tests[k - 1]` joins the first line.
  // The joined line holds the pairs before it, so it is `prefix` and the left
  // side. A hard line in `prefix` blocks the join.
  let prefix: Doc = [first, " ? ", arms[0], " : "];
  let blocked = hasHardLine(first) || hasHardLine(arms[0]);
  const options: Doc[] = [];
  for (const optionIndex of tests.slice(0, reach).keys()) {
    const k = optionIndex + 1;
    const test = tests[k - 1];
    const split = test.split;
    const lead = test.lead;
    if (lead === undefined || blocked) {
      options[options.length] = broken;
    } else {
      const rest: Doc[] = ["? ", arms[k]];
      for (const j of tests.keys()) {
        if (j < k) continue;
        for (
          const part of [
            hard,
            ": ",
            tests[j].doc,
            hard,
            "? ",
            arms[j + 1],
          ]
        ) rest[rest.length] = part;
      }
      for (const part of [hard, ": ", last]) rest[rest.length] = part;
      const after = group(indent([hard, ...rest]), undefined, undefined);
      options[options.length] = split === undefined
        ? alt([ifFits([prefix, lead], [prefix, test.doc, after], broken)])
        : alt([
          [prefix, lead, indent(indent([hard, split.right])), after],
          broken,
        ]);
    }
    blocked = blocked || hasHardLine(test.doc) || hasHardLine(arms[k]);
    prefix = [prefix, test.doc, " ? ", arms[k], " : "];
  }
  let decision: Doc = broken;
  for (const reverseIndex of options.keys()) {
    const k = reach - reverseIndex;
    // Check A: the line `: test` of the broken layout is wider than the page.
    const probe: Doc = indent([through, ": ", tests[k - 1].doc]);
    decision = ifFits(probe, decision, options[k - 1]);
  }
  return group(ifBreak(decision, broken), undefined, undefined);
}
/**
 * The conditional `first ? arm : last`. `deno fmt` keeps it on one line when
 * it fits. Else, when `: last` fits on a line of its own, it puts `?` and `:` on
 * lines of their own. A `last` that spans lines in each layout, such as a
 * called block, never fits there. Else, when the line up to the opening bracket of the
 * last part of `last` fits, it keeps `first ? arm : ` on one line and breaks
 * inside the bracket. Else it puts `?` and `:` on lines of their own and `last`
 * breaks. A test with a hard line, an arm that spans lines in each layout,
 * such as a hugged arrow with a block, and a `last` without such a head, always
 * take the lines of their own. For an arrow `alternate`, the test of the lines
 * of their own measures its body below the arrow, and the head ends at the
 * first bracket of the body.
 */
function conditionalPair(
  first: Doc,
  arm: Doc,
  last: Doc,
  apart: Doc,
  alternate: ArrowAlternate | undefined,
): Doc {
  // The group sees no hard line inside an `alt`, so an arm that spans lines
  // in each layout forces it to break.
  const spans = spansLines(arm);
  // `deno fmt` keeps the line up to the body of an arrow alternate together
  // only when the body does not fit below the arrow of the separate lines.
  const head = alternate?.head ?? headOf(last);
  if (
    head === undefined || hasHardLine(first) || spans || hasHardLine(head)
  ) {
    return group(apart, spans, undefined);
  }
  const together: Doc = [first, " ? ", arm, " : ", last];
  const joined = ifFits([first, " ? ", arm, " : ", head], together, apart);
  const below = alternate === undefined
    ? indent([through, ": ", last, ";"])
    : indent(indent([through, alternate.body, alternate.trail]));
  // A fit test passes at the first hard line, so it cannot tell that a
  // part that spans lines does not fit on a line of its own. That part never
  // fits on one line, so the group breaks and asks the line through the head.
  const multiline = spansLines(alternate?.body ?? last);
  // When the arrow body does not fit below the arrow, `deno fmt` keeps the
  // head on the line of the test and breaks the first bracket of the body.
  // The `alt` keeps that forced bracket from breaking the group. The head of
  // an arrow alternate gets two more columns for each arrow body below its
  // arrow (F66).
  const headFits = alternate === undefined ? ifFits : ifFitsPastBodies;
  const opened = alternate === undefined ? last : replaced(
    last,
    alternate.body,
    openedHead(alternate.body),
  );
  const beside = headFits(
    [first, " ? ", arm, " : ", head],
    alt([[first, " ? ", arm, " : ", opened]]),
    apart,
  );
  const decision = multiline ? joined : ifFits(below, apart, beside);
  return group(ifBreak(decision, together), multiline, undefined);
}
function isComparisonOperator(operator: string): boolean {
  return operator === "===" || operator === "!==" || operator === "<" ||
    operator === "<=" || operator === ">" || operator === ">=";
}
/** Expressions whose TypeScript result is Boolean even with host operands. */
function producesBoolean(expr: Expr): boolean {
  if (expr.kind === "literal") return typeof expr.value === "boolean";
  if (expr.kind !== "binary") return false;
  return isComparisonOperator(expr.operator) ||
    ((expr.operator === "&&" || expr.operator === "||") &&
      producesBoolean(expr.left) && producesBoolean(expr.right));
}
/** True when the run is one comparison of two operands, such as `a === b`. */
function isComparison(run: Run | undefined): run is Run {
  return run !== undefined && run.operands.length === 2 &&
    isComparisonOperator(run.operators[0]);
}
/** True when `e` is a run that binds tighter than `min` and needs no parentheses. */
function isNestedRun(e: Emitted, min: number): boolean {
  return e.run !== undefined && e.prec >= min;
}
/** The first operand and its operator, for a run that is no comparison. */
function leadOf(run: Run | undefined): Doc | undefined {
  return run === undefined
    ? undefined
    : [run.operands[0], ` ${run.operators[0]}`];
}
/** A test of a conditional after the first. A comparison of two operands can split. */
function laterTest(test: Emitted, open: Doc): LaterTest {
  const doc: Doc = [open, testDoc(test, 2)];
  const run = test.run;
  if (!isComparison(run)) {
    return { doc: doc, split: undefined, lead: leadOf(test.run) };
  }
  const operator = run.operators[0];
  const ends = run.top === undefined ? undefined : spanEnds(run.top);
  const head: Doc = [open, ends?.open ?? "", run.operands[0], ` ${operator}`];
  return {
    doc: doc,
    split: { head: head, right: [run.operands[1], ends?.close ?? ""] },
    lead: head,
  };
}
function condDoc(
  chain: CondChain,
  tail: number,
  alternate: ArrowAlternate | undefined,
): Doc {
  const ends = chain.nested.map(spanEnds);
  const tests = chain.tests.slice(1).map((test, i) =>
    laterTest(test, ends[i].open)
  );
  const closes = ends.map((e) => e.close).reverse();
  return conditionalChain(
    testDoc(chain.tests[0], tail),
    tests,
    chain.arms,
    [chain.last, ...closes],
    alternate,
  );
}
// ------------------------------------------------------------------ binary runs
/** `d` with `levels` more indentation levels for its lines after the first. */
function indented(d: Doc, levels: number): Doc {
  return levels <= 0 ? d : indent(indented(d, levels - 1));
}
/**
 * The doc of a run. `tail` is the indentation depth of the lines after the first.
 * A nested first operand has its second line one level deeper than those lines.
 */
function runDoc(run: Run, tail: number): Doc {
  const ends = run.inner.map(spanEnds);
  const last = run.operands.length - 1;
  const parts: Doc[] = [];
  for (const operandEntry of run.operands.entries()) {
    const k = operandEntry[0];
    const operand = operandEntry[1];
    if (k > 0) {
      parts[parts.length] = line;
    }
    const chunk: Doc[] = [];
    if (k === 0) {
      for (const end of [...ends].reverse()) {
        chunk[chunk.length] = end.open;
      }
    }
    chunk[chunk.length] = k === 0 && run.firstNested
      ? indented(operand, tail)
      : operand;
    if (k >= 1 && k - 1 < ends.length) {
      chunk[chunk.length] = ends[k - 1].close;
    }
    if (k < last) {
      chunk[chunk.length] = ` ${run.operators[k]}`;
    }
    parts[parts.length] = chunk;
  }
  const filled = hangingFill(parts, tail);
  return run.top === undefined ? filled : spanned(run.top, filled);
}
/**
 * The arrows `heads[i..]` followed by `last` after the final `=>`. Each arrow
 * carries its span. `separator` comes after each `=>` that is not the last.
 */
function nestHeads(
  heads: readonly ChainHead[],
  last: Doc,
  separator: Doc,
): Doc {
  return heads.reduceRight<Doc>((inner, head, i) => {
    const doc: Doc = i === heads.length - 1
      ? [head.doc, " =>", last]
      : [head.doc, " =>", separator, inner];
    return head.span === undefined ? doc : spanned(head.span, doc);
  }, last);
}
/**
 * The layouts of an arrow chain. `deno fmt` keeps a chain on one line when it
 * fits. Otherwise it keeps all heads on the first line and moves the body
 * down. When the heads do not fit after `const name =`, it moves the whole
 * chain below the `=`. When the heads do not fit on one line, each head gets
 * a line of its own at the indentation of the chain, after the first. A head
 * whose parameter list does not fit on its line breaks the list.
 */
type ChainOptions =
  & {
    readonly oneLine: Doc;
    /** The layout when a head is too wide for a line of its own. */
    readonly wide: Doc;
    /** One head for each line, the body after the last head. */
    readonly split: (separator: Doc) => Doc;
    /** One head for each line, the body on the last line when it fits, else below it. */
    readonly splitAdaptive: (separator: Doc) => Doc;
  }
  & ({
    /** Heads on the first line and the body below. */
    readonly bodyDown: Doc;
    /** One head for each line, the body below the last head. */
    readonly splitDown: (separator: Doc) => Doc;
    readonly broken: undefined;
    readonly lastWide: undefined;
  } | {
    /** A block, object, or array body has no body-down layout. */
    readonly bodyDown: undefined;
    readonly splitDown: undefined;
    /** `split` with the object body of a brace body broken. Absent for a block. */
    readonly broken: ((separator: Doc) => Doc) | undefined;
    /**
     * The layouts for heads that fit on a line when the `{` of the body does
     * not. `deno fmt` then breaks the parameter list of the last head, or the
     * line before a last head that has no broken form.
     */
    readonly lastWide: LastWide;
  });
type LastWide = {
  /** The heads on one line, without the body. */
  readonly heads: Doc;
  /** `wide` with the last head wide. */
  readonly wide: Doc;
  /** One head for each line, the last head broken. */
  readonly split: Doc;
};
/** `id` names the group of an expression body that moves below the last head. */
function chainOptions(chain: Chain, id: GroupId | undefined): ChainOptions {
  const heads = chain.heads;
  const tail = chain.tail;
  const after = chain.after ?? "";
  if (tail.kind === "block" || tail.body.brace || tail.body.bracket) {
    // An object body hugs `=> ({`, and an array body hugs `=> [`.
    const wrap = (body: Doc): Doc =>
      tail.kind === "expr" && tail.body.brace
        ? [" (", body, ")", after]
        : [" ", body, after];
    const last: Doc = wrap(
      tail.kind === "block" ? braces(tail.statements) : tail.body.doc,
    );
    const open: Doc = tail.kind === "block"
      ? last
      : wrap(group(tail.body.doc, true, undefined));
    const split = (each: readonly ChainHead[]): Doc =>
      nestHeads(each, last, hard);
    const end = heads.length - 1;
    // A last head without a broken form, such as `()`, moves to a line of its
    // own, and the heads before it stay on one line.
    const fill = nestHeads(
      heads.slice(0, end),
      [hard, nestHeads(heads.slice(end), last, hard)],
      " ",
    );
    const lastWide: LastWide = heads[end].broken === heads[end].doc
      ? {
        heads: nestHeads(heads, "", " "),
        wide: indent([through, fill]),
        split: fill,
      }
      : {
        heads: nestHeads(heads, "", " "),
        wide: wideChain(heads, open, split, end),
        split: split(
          heads.map((head, i) =>
            i === end ? { ...head, doc: head.broken } : head
          ),
        ),
      };
    return {
      oneLine: nestHeads(heads, last, " "),
      wide: wideChain(heads, open, split, undefined),
      bodyDown: undefined,
      split: (separator) => nestHeads(heads, last, separator),
      splitDown: undefined,
      splitAdaptive: (separator) => nestHeads(heads, last, separator),
      broken: tail.kind === "block"
        ? undefined
        : (separator) => nestHeads(heads, open, separator),
      lastWide: lastWide,
    };
  }
  const body = tail.body;
  const down: Doc = [group(indent([hard, flush(body)]), true, id), after];
  const adaptive = (each: readonly ChainHead[], separator: Doc): Doc =>
    nestHeads(
      each,
      [group(indent([line, flush(body)]), undefined, id), after],
      separator,
    );
  return {
    oneLine: nestHeads(heads, [" ", body.doc, after], " "),
    wide: wideChain(heads, "", (each) => adaptive(each, hard), undefined),
    bodyDown: nestHeads(heads, down, " "),
    split: (separator) => nestHeads(heads, [" ", body.doc, after], separator),
    splitDown: (separator) => nestHeads(heads, down, separator),
    splitAdaptive: (separator) => adaptive(heads, separator),
    broken: undefined,
    lastWide: undefined,
  };
}
/**
 * The layout of a chain declaration in which a head is too wide for a line of
 * its own. A head is wide when it does not fit one level below the
 * declaration. Each head gets a line of its own, and a wide head breaks its
 * parameter list. `deno fmt` keeps the first head beside the `=` when the
 * heads before the first wide head, and the `(` of that head, fit on that
 * line. Otherwise it moves the chain below the `=`. `open` is the text
 * that stays on the line of the last head. `split` puts each head on a line
 * of its own. The head at `wideAt` is wide whatever its width.
 */
function wideChain(
  all: readonly ChainHead[],
  open: Doc,
  split: (each: readonly ChainHead[]) => Doc,
  wideAt: number | undefined,
): Doc {
  const heads = all.map((head, i) =>
    i === wideAt ? { ...head, doc: head.broken } : head
  );
  const lines = heads.map((head, i): Doc =>
    indent([through, head.doc, " =>", i === heads.length - 1 ? open : ""])
  );
  // Beside the `=`, a wide head can fit on its line. It breaks all the same.
  const beside: Doc = [
    " ",
    split(heads.map((head, i) => ({
      ...head,
      doc: ifFits(lines[i], head.doc, head.broken),
    }))),
  ];
  const below: Doc = indent([hard, split(heads)]);
  const pick = (lead: Doc): Doc => ifFits([lead, " ("], beside, below);
  return heads.reduceRight<(lead: Doc) => Doc>(
    (later, head, i) => (lead) =>
      i === wideAt
        ? pick(lead)
        : ifFits(lines[i], later([lead, " ", head.doc, " =>"]), pick(lead)),
    () => below,
  )("");
}
/** A chain of arrows that is not a declaration: on a line, body down, or one head for each line. */
/**
 * `callee(args)`. When the body of an arrow callee moves below the arrow,
 * `deno fmt` indents the arguments one level deeper, from the line of the body.
 */
function calledDoc(callee: Emitted, args: Doc): Doc {
  const group = callee.bodyGroup;
  if (group !== undefined) {
    return [at(callee, PREC.member), ifBroke(group, indent(args), args)];
  }
  const chain = callee.chain;
  if (chain === undefined || chain.heads.length === 1) {
    return [at(callee, PREC.member), args];
  }
  const body: GroupId = {};
  return ["(", chainDocOf(chain, body), ")", ifBroke(body, indent(args), args)];
}
function chainDocOf(chain: Chain, id: GroupId | undefined): Doc {
  const options = chainOptions(chain, id);
  const split = options.splitAdaptive(hard);
  if (options.bodyDown === undefined) {
    // An object or array body breaks inside its brackets, so the heads stay on
    // one line when only the body is too long. The printer measures a middle option
    // flat, so this option holds the object broken.
    const broken = options.broken;
    const lastWide = options.lastWide;
    const last = ifFits(lastWide.heads, lastWide.split, split);
    if (broken === undefined) {
      return alt([options.oneLine, last]);
    }
    return alt([options.oneLine, broken(" "), last]);
  }
  return alt([options.oneLine, options.bodyDown, split]);
}
/**
 * `const name = <chain>`. A chain that does not fit moves below the `=`. When
 * some head does not fit there, each head gets a line of its own. When the
 * prefix fits on its line, each layout holds it, so a type annotation in the
 * prefix is measured with the layout. A longer prefix breaks first.
 */
function chainDeclaration(prefix: Doc, chain: Chain): Doc {
  const options = chainOptions(chain, undefined);
  return ifFits(
    [prefix, " ="],
    chainLayouts(options, (layout) => [prefix, " =", layout]),
    [
      prefix,
      " =",
      chainLayouts(options, (layout) => layout),
    ],
  );
}
/** The layouts of `chainDeclaration`, each wrapped by `declare`. */
function chainLayouts(
  options: ChainOptions,
  declare: (layout: Doc) => Doc,
): Doc {
  if (options.bodyDown === undefined) {
    // A block, an object, or an array body. The body breaks inside its brackets
    // when the line is too long, so a flat measure of the whole chain would reject a
    // layout that `deno fmt` keeps. Each layout is tried with the body on
    // the line, then broken.
    const broken = options.broken;
    const lastWide = options.lastWide;
    // Each layout is a probe and the doc to print when the probe fits.
    const same = (layout: Doc): readonly Doc[] => [layout, layout];
    const ifBroken = (layout: (b: (separator: Doc) => Doc) => Doc) =>
      broken === undefined ? [] : [same(layout(broken))];
    const layouts: readonly (readonly Doc[])[] = [
      same([" ", options.oneLine]),
      ...ifBroken((b) => [" ", b(" ")]),
      same(indent([through, options.oneLine])),
      ...ifBroken((b) => indent([through, b(" ")])),
      [indent([through, lastWide.heads]), lastWide.wide],
      same(indent([through, options.split(through)])),
      ...ifBroken((b) => indent([through, b(through)])),
    ];
    return layouts.reduceRight<Doc>(
      (otherwise, layout) =>
        ifFits(declare(layout[0]), declare(layout[1]), otherwise),
      declare(options.wide),
    );
  }
  const choices: Doc[] = [
    [" ", options.oneLine],
    [" ", options.bodyDown],
    indent([through, options.oneLine]),
    indent([through, options.bodyDown]),
    indent([through, options.split(through)]),
    indent([through, options.splitDown(through)]),
    options.wide,
  ];
  return alt(choices.map(declare));
}
/** True when the doc that `at(e, min)` prints starts with `{`. */
function leadingBrace(e: Emitted, min: number): boolean {
  return e.prec >= min && e.brace;
}
/** `left === right`. When it does not fit, `right` moves down two levels, as `deno fmt` prints it. */
function equality(left: string, right: Doc): Doc {
  return group(
    [left, " ===", indent(indent([line, right]))],
    undefined,
    undefined,
  );
}
/** The test of a match arm, including a comparison's optional split. */
type ArmTest = LaterTest & { readonly first: Doc | undefined };
function armEquality(left: string, right: Doc): ArmTest {
  const head: Doc = [left, " ==="];
  return {
    doc: equality(left, right),
    split: { head: head, right: right },
    lead: head,
    first: undefined,
  };
}
function guardedArmEquality(
  guard: string,
  left: string,
  right: Doc,
  tail: number,
): Doc {
  let rest: Doc = [
    hard,
    group([left, " ===", indent([line, right])], undefined, undefined),
  ];
  for (const _level of [1, 2].slice(0, tail)) rest = indent(rest);
  return alt([[guard, " ", equality(left, right)], [guard, rest]]);
}
/** The `_tag` value of an error: the Effect SchemaError class has a fixed tag. */
function errorTag(id: string): string {
  if (id === SCHEMA_ERROR_ID || id === TIMEOUT_ERROR_ID) {
    return shortName(id);
  }
  return tokenOfId(id);
}
function isIntType(type: Type): boolean {
  return type.kind === "primitive" && type.name === "int";
}
type LiftPlan = {
  readonly from: FunctionType;
  readonly liftOuter: boolean;
  readonly liftResult: FunctionType | undefined;
};
export type ExprEmitter = {
  readonly scope: ExprScope;
  readonly pure: (e: Expr, expected: Type | undefined) => Emitted;
  readonly asEffect: (e: Expr, expected: Type | undefined) => Emitted;
  readonly blockStatements: (
    block: Extract<Expr, {
      kind: "block";
    }>,
    gen: boolean,
    expected: Type | undefined,
  ) => Doc[];
  readonly arrow: (
    parameters: Doc,
    body: Emitted,
    bodyGroup: GroupId | undefined,
  ) => Doc;
  readonly arrowBlock: (parameters: Doc, statements: readonly Doc[]) => Doc;
  readonly arrowOf: (items: readonly Doc[], tail: ChainTail) => Emitted;
  readonly conditional: (
    test: Emitted,
    consequent: Emitted,
    alternate: Emitted,
  ) => Emitted;
  readonly called: (callee: Emitted, args: Doc) => Doc;
  readonly arrowDeclaration: (
    prefix: Doc,
    parameters: Doc,
    body: Emitted,
  ) => Doc;
  readonly binding: (declared: Doc, type: Type, value: Emitted) => Doc;
  readonly functionTypeOf: (type: Type) => FunctionType | undefined;
  readonly fit: (e: Expr, expected: Type | undefined, mode: Mode) => Emitted;
  readonly adaptedInput: (
    input: Emitted,
    type: Type,
    direction: "decoded" | "encoded" | "make",
  ) => Emitted;
  readonly objectLiteral: (
    fields: readonly Doc[],
    spreads: readonly Doc[],
  ) => Emitted;
  readonly closure: (
    e: Extract<Expr, {
      kind: "closure";
    }>,
    annotate: boolean,
    forceEffect: boolean,
  ) => Emitted;
  readonly effectCallback: (arg: Expr) => Emitted;
  readonly suspended: (job: Expr, hoisted: Emitted | undefined) => Emitted;
};
/** True for an expression whose emitted value has no brand of its own. */
function isLiteralForm(e: Expr): boolean {
  return e.kind === "literal" || e.kind === "record" || e.kind === "array" ||
    e.kind === "tuple" || e.kind === "some" || e.kind === "none" ||
    e.kind === "closure" || e.kind === "update" || e.kind === "binary";
}
/** The value types of a Schema type, in one order. */
function schemaParts(type: Extract<Type, { readonly kind: "schema" }>): Type[] {
  return [type.decoded, type.encoded, type.makeInput ?? type.decoded];
}
export function ExprEmitter(scope: ExprScope): ExprEmitter {
  const exprEmitterScope = scope;
  function exprEmitterIsEffectfulFunction(type: Type): boolean {
    const resolved = exprEmitterScope.resolve(type);
    return resolved.kind === "function" && resolved.execution === "effect";
  }
  function exprEmitterLocalSealedId(
    type: Type | undefined,
  ): DeclarationId | undefined {
    let current = type;
    let seen = emptySet<DeclarationId>();
    for (const _step of indices(64)) {
      if (current === undefined || current.kind !== "named") {
        return undefined;
      }
      if (exprEmitterScope.isBrandedNominal(current.id)) {
        return current.id;
      }
      if (seen.has(current.id)) {
        return undefined;
      }
      seen = seen.add(current.id);
      const decl = exprEmitterScope.typeLevelDeclaration(current.id);
      if (decl?.kind === "type" && decl.definition.kind === "alias") {
        current = decl.definition.type;
      } else {
        return undefined;
      }
    }
    return undefined;
  }
  function exprEmitterUnfoldNonSealed(type: Type): Type {
    let current = type;
    let seen = emptySet<DeclarationId>();
    for (const _step of indices(64)) {
      if (
        current.kind !== "named" ||
        exprEmitterScope.isBrandedNominal(current.id) ||
        exprEmitterScope.isSecret(current.id) ||
        seen.has(current.id)
      ) {
        return current;
      }
      seen = seen.add(current.id);
      const decl = exprEmitterScope.typeLevelDeclaration(current.id);
      if (decl?.kind === "type" && decl.definition.kind === "alias") {
        current = decl.definition.type;
      } else {
        return current;
      }
    }
    return current;
  }
  function exprEmitterContainsBranded(
    type: Type,
    seen: ReadonlySet<DeclarationId>,
    depth: number,
  ): boolean {
    if (depth > 32) return false;
    if (type.kind === "named") {
      if (exprEmitterScope.isBrandedNominal(type.id)) return true;
      if (seen.has(type.id)) return false;
      const decl = exprEmitterScope.typeLevelDeclaration(type.id);
      const nextSeen = setFrom(seen).add(type.id);
      if (decl?.kind === "type" && decl.definition.kind === "alias") {
        return exprEmitterContainsBranded(
          decl.definition.type,
          nextSeen,
          depth + 1,
        );
      }
      if (decl?.kind === "type" && decl.definition.kind === "nominal") {
        return exprEmitterContainsBranded(
          decl.definition.base,
          nextSeen,
          depth + 1,
        );
      }
      return false;
    }
    if (
      type.kind === "array" || type.kind === "option" ||
      type.kind === "ref" || type.kind === "stream"
    ) {
      return exprEmitterContainsBranded(type.element, seen, depth + 1);
    }
    if (type.kind === "effect") {
      return exprEmitterContainsBranded(type.result, seen, depth + 1);
    }
    if (type.kind === "function") {
      return [...type.parameters, type.result].some((part) =>
        exprEmitterContainsBranded(part, seen, depth + 1)
      );
    }
    if (type.kind === "schema") {
      return schemaParts(type).some((part) =>
        exprEmitterContainsBranded(part, seen, depth + 1)
      );
    }
    if (type.kind === "tuple") {
      return type.elements.some((el) =>
        exprEmitterContainsBranded(el, seen, depth + 1)
      );
    }
    if (type.kind === "record") {
      return type.fields.some((f) =>
        exprEmitterContainsBranded(f.type, seen, depth + 1)
      );
    }
    if (type.kind === "union") {
      return type.members.some((m) =>
        exprEmitterContainsBranded(m, seen, depth + 1)
      );
    }
    return false;
  }
  /** True when TypeScript accepts a `source` at a `target` without a cast for a brand. */
  function exprEmitterBrandsFit(
    source: Type,
    target: Type,
    depth: number,
  ): boolean {
    if (depth > 32) return true;
    // The two uses of a recursive type have one name, so the walk ends here.
    if (
      source.kind === "named" && target.kind === "named" &&
      source.id === target.id
    ) {
      return true;
    }
    const fit = (from: Type, to: Type): boolean =>
      exprEmitterBrandsFit(from, to, depth + 1);
    const own = exprEmitterUnfoldNonSealed(source);
    const to = exprEmitterUnfoldNonSealed(target);
    if (to.kind === "named") {
      return own.kind === "named" && exprEmitterIsBrandedSubtype(own.id, to.id);
    }
    const from = own.kind === "named" ? exprEmitterScope.resolve(own) : own;
    if (from.kind === "union") {
      return from.members.every((member) => fit(member, to));
    }
    if (to.kind === "union") {
      const tag = exprEmitterRuntimeTagOf(from);
      return to.members.some((member) =>
        exprEmitterRuntimeTagOf(member) === tag && fit(from, member)
      );
    }
    if (from.kind === "tuple" && to.kind === "tuple") {
      return from.elements.every((element, i) => fit(element, to.elements[i]));
    }
    if (from.kind === "record" && to.kind === "record") {
      return from.fields.every((field) => {
        const wanted = to.fields.find((f) => f.name === field.name);
        return wanted === undefined || fit(field.type, wanted.type);
      });
    }
    if (from.kind === "function" && to.kind === "function") {
      return exprEmitterParametersFit(from, to, depth + 1) &&
        fit(from.result, to.result);
    }
    if (from.kind === "schema" && to.kind === "schema") {
      const wanted = schemaParts(to);
      return schemaParts(from).every((part, i) =>
        fit(part, wanted[i]) && fit(wanted[i], part)
      );
    }
    if (from.kind === "effect" && to.kind === "effect") {
      return fit(from.result, to.result);
    }
    return !("element" in from) || !("element" in to) ||
      fit(from.element, to.element);
  }
  function exprEmitterParametersFit(
    source: FunctionType,
    target: FunctionType,
    depth: number,
  ): boolean {
    return source.parameters.every((parameter, i) =>
      i >= target.parameters.length ||
      exprEmitterBrandsFit(target.parameters[i], parameter, depth)
    );
  }
  function exprEmitterRuntimeTagOf(type: Type): string | undefined {
    const resolved = exprEmitterScope.resolve(type);
    if (resolved.kind === "primitive") {
      return resolved.name === "int" ? "number" : resolved.name;
    }
    if (resolved.kind === "literal") {
      return typeof resolved.value;
    }
    if (resolved.kind === "named") {
      if (isClosedUnitId(resolved.id)) return "number";
      return `named:${resolved.id}`;
    }
    return resolved.kind;
  }
  function exprEmitterIsBrandedSubtype(
    sub: DeclarationId,
    sup: DeclarationId,
  ): boolean {
    if (sub === sup) return true;
    let current: DeclarationId = sub;
    let seen = emptySet<DeclarationId>();
    for (const _step of indices(64)) {
      if (seen.has(current)) return false;
      seen = seen.add(current);
      const decl = exprEmitterScope.typeLevelDeclaration(current);
      if (decl?.kind !== "type" || decl.definition.kind !== "alias") {
        return false;
      }
      const next = decl.definition.type;
      if (next.kind !== "named") return false;
      if (next.id === sup) return true;
      current = next.id;
    }
    return false;
  }
  function exprEmitterHoldsBranded(type: Type): boolean {
    return exprEmitterContainsBranded(type, emptySet<DeclarationId>(), 0);
  }
  /**
   * True when the emitted value of `e` needs a cast for a brand of `expected`.
   * A literal passes `expected` to its parts, so the parts get the casts, but
   * the parameters of a closure keep their own types.
   */
  function exprEmitterBrandsDiffer(e: Expr, expected: Type): boolean {
    if (
      !exprEmitterHoldsBranded(expected) && !exprEmitterHoldsBranded(e.type)
    ) {
      return false;
    }
    if (!isLiteralForm(e)) return !exprEmitterBrandsFit(e.type, expected, 0);
    const own = exprEmitterFunctionTypeOf(e.type);
    const wanted = exprEmitterFunctionTypeOf(expected);
    return own !== undefined && wanted !== undefined &&
      !exprEmitterParametersFit(own, wanted, 0);
  }
  /**
   * True when TypeScript refuses `value as Target` for a value without a brand:
   * a part has a more specific brand than the target gives it, or the value is
   * a new list, which has a mutable type.
   */
  function exprEmitterPartsNeedUnknown(e: Expr, target: Type): boolean {
    if (e.kind === "record" || e.kind === "update") {
      return e.fields.some((field) => {
        const wanted = exprEmitterFieldType(target, field.name);
        return wanted !== undefined &&
          exprEmitterHoldsBranded(field.value.type) &&
          !exprEmitterBrandsFit(wanted, field.value.type, 0);
      });
    }
    if (e.kind === "some" || e.kind === "closure") return true;
    const { kind } = exprEmitterScope.resolve(e.type);
    return (kind === "array" || kind === "tuple") &&
      e.kind !== "reference" && e.kind !== "get";
  }
  function exprEmitterSealedCastDoc(
    e: Expr,
    expected: Type | undefined,
  ):
    | { readonly doc: Doc; readonly viaUnknown: boolean }
    | { readonly type: Type }
    | undefined {
    if (
      e.kind === "block" || e.kind === "if" || e.kind === "match" ||
      e.kind === "declassify" || e.kind === "parse" || e.kind === "fail"
    ) {
      return undefined;
    }
    const constructsUnbranded = isLiteralForm(e);
    const expectedSealed = exprEmitterLocalSealedId(expected);
    const selfSealed = exprEmitterLocalSealedId(e.type);
    if (expected !== undefined && expectedSealed !== undefined) {
      if (
        !constructsUnbranded && selfSealed !== undefined &&
        exprEmitterIsBrandedSubtype(selfSealed, expectedSealed)
      ) {
        return undefined;
      }
      if (constructsUnbranded || selfSealed !== expectedSealed) {
        return {
          doc: exprEmitterScope.nameOf(expectedSealed),
          viaUnknown: constructsUnbranded || selfSealed === undefined
            ? exprEmitterPartsNeedUnknown(e, expected)
            : !exprEmitterIsBrandedSubtype(expectedSealed, selfSealed),
        };
      }
      return undefined;
    }
    if (selfSealed !== undefined && constructsUnbranded) {
      return {
        doc: exprEmitterScope.nameOf(selfSealed),
        viaUnknown: exprEmitterPartsNeedUnknown(e, e.type),
      };
    }
    if (expected !== undefined && selfSealed === undefined) {
      const target = exprEmitterUnfoldNonSealed(expected);
      if (target.kind === "union") {
        const sourceTag = exprEmitterRuntimeTagOf(e.type);
        const matchesPlain = target.members.some((m) =>
          exprEmitterLocalSealedId(m) === undefined &&
          exprEmitterRuntimeTagOf(m) === sourceTag
        );
        if (!matchesPlain && sourceTag !== undefined) {
          const sealedMatch = target.members.find((m) =>
            exprEmitterLocalSealedId(m) !== undefined &&
            exprEmitterRuntimeTagOf(m) === sourceTag
          );
          const matchedId = exprEmitterLocalSealedId(sealedMatch);
          if (sealedMatch !== undefined && matchedId !== undefined) {
            return {
              doc: exprEmitterScope.nameOf(matchedId),
              viaUnknown: exprEmitterPartsNeedUnknown(e, sealedMatch),
            };
          }
        }
      } else if (
        exprEmitterIsExact(expected) && exprEmitterBrandsDiffer(e, expected)
      ) {
        return { type: expected };
      }
    }
    return undefined;
  }
  function exprEmitterAsSealed(
    value: Emitted,
    target: Doc,
    viaUnknown: boolean,
  ): Emitted {
    return emitted(
      viaUnknown
        ? [at(value, PREC.relational), " as unknown as ", target]
        : [at(value, PREC.relational), " as ", target],
      PREC.relational,
      { brace: value.brace },
    );
  }
  function exprEmitterWrapSealed(
    e: Expr,
    expected: Type | undefined,
    value: Emitted,
  ): Emitted {
    const cast = exprEmitterSealedCastDoc(e, expected);
    if (cast === undefined) return value;
    return "type" in cast
      ? exprEmitterAsType(value, cast.type)
      : exprEmitterAsSealed(value, cast.doc, cast.viaUnknown);
  }
  /**
   * `value as unknown as Type`. `deno fmt` breaks the type before the value
   * when the line is too wide.
   */
  function exprEmitterAsType(value: Emitted, type: Type): Emitted {
    const doc = at(value, PREC.relational);
    if (type.kind === "schema" && hasSchemaMetadata(type)) {
      const cast = schemaLabelDoc(
        exprEmitterScope,
        " as unknown as",
        type,
        (prefix) => prefix,
      );
      return emitted([doc, cast], PREC.relational, { brace: value.brace });
    }
    const target = typeDoc(exprEmitterScope, type, ";");
    const kept = type.kind === "array"
      ? ifFitsFlat([doc, " as unknown as ReadonlyArray<"], doc, doc)
      : doc;
    return emitted([kept, " as unknown as ", target], PREC.relational, {
      brace: value.brace,
    });
  }
  function exprEmitterPure(e: Expr, expected: Type | undefined): Emitted {
    if (e.execution !== "pure") {
      return internal(`pure() received an effect-mode ${e.kind} node`);
    }
    return exprEmitterTag(
      e,
      exprEmitterWrapSealed(
        e,
        expected,
        exprEmitterStructural(e, "pure", expected),
      ),
    );
  }
  function exprEmitterInGen(e: Expr, expected: Type | undefined): Emitted {
    if (e.execution === "pure") {
      return exprEmitterPure(e, expected);
    }
    return exprEmitterTag(
      e,
      exprEmitterWrapSealed(
        e,
        expected,
        exprEmitterIsLeaf(e)
          ? exprEmitterLeafEffect(e, true, expected)
          : exprEmitterStructural(e, "gen", expected),
      ),
    );
  }
  function exprEmitterAsEffect(e: Expr, expected: Type | undefined): Emitted {
    return exprEmitterTag(e, exprEmitterEffectNode(e, expected));
  }
  function exprEmitterProtectedEffect(
    e: Expr,
    expected: Type | undefined,
  ): Emitted {
    if (e.execution !== "pure") return exprEmitterAsEffect(e, expected);
    const effect = exprEmitterScope.effect("Effect");
    const thunk = exprEmitterArrowOf([], {
      kind: "expr",
      body: exprEmitterFit(e, expected, "pure"),
    });
    return exprEmitterTag(
      e,
      plainEmitted([`${effect}.sync`, callArguments([thunk])]),
    );
  }
  function exprEmitterBlockStatements(
    block: Extract<Expr, {
      kind: "block";
    }>,
    gen: boolean,
    expected: Type | undefined,
  ): Doc[] {
    const mode: Mode = gen ? "gen" : "pure";
    const statements: Doc[] = [];
    for (const step of block.steps) {
      statements[statements.length] = exprEmitterStep(step, mode);
    }
    statements[statements.length] = exprEmitterReturnStatement(
      block.result,
      exprEmitterSlotOf(expected, block.type),
      mode,
    );
    return statements;
  }
  function exprEmitterReturnStatement(
    result: Expr,
    expected: Type | undefined,
    mode: Mode,
  ): Doc {
    return ["return ", free(exprEmitterFit(result, expected, mode)), ";"];
  }
  function exprEmitterGenCall(statements: readonly Doc[]): Emitted {
    const effect = exprEmitterScope.effect("Effect");
    return plainEmitted([
      `${effect}.gen(function* () `,
      braces(statements),
      ")",
    ]);
  }
  function exprEmitterArrow(
    parameters: Doc,
    body: Emitted,
    bodyGroup: GroupId | undefined,
  ): Doc {
    if (body.chain !== undefined) {
      return chainDocOf(
        exprEmitterChainOf(parameters, { kind: "expr", body: body }),
        undefined,
      );
    }
    // An object literal body stays on the line of the arrow: `=> ({`.
    if (body.brace) {
      return [parameters, " => (", body.doc, ")"];
    }
    // So does an array or tuple literal body: `=> [`.
    if (body.bracket) {
      return [parameters, " => ", body.doc];
    }
    // `deno fmt` moves a body that spans lines below the arrow, also when its
    // first line fits beside the arrow (F48).
    const doc = flush(body);
    const kind = body.condChain === undefined ? "other" : "conditional";
    return [
      parameters,
      " =>",
      group(arrowBody([line, doc], kind), spansLines(doc), bodyGroup),
    ];
  }
  function exprEmitterArrowBlock(
    parameters: Doc,
    statements: readonly Doc[],
  ): Doc {
    return [parameters, " => ", braces(statements)];
  }
  function exprEmitterChainOf(parameters: Doc, tail: ChainTail): Chain {
    const head: ChainHead = {
      doc: parameters,
      broken: parameters,
      span: undefined,
    };
    if (tail.kind === "expr" && tail.body.chain !== undefined) {
      return {
        heads: [head, ...tail.body.chain.heads],
        tail: tail.body.chain.tail,
      };
    }
    return { heads: [head], tail: tail };
  }
  /**
   * An arrow of the parameters `items`. The first head of its chain breaks its
   * parameter list one parameter per line, as `deno fmt` does.
   */
  function exprEmitterArrowOf(
    items: readonly Doc[],
    tail: ChainTail,
  ): Emitted {
    const parameters = bracketed("(", ")", items, false);
    const result = exprEmitterArrowEmitted(parameters, tail);
    const chain = result.chain;
    if (chain === undefined || items.length === 0) return result;
    const broken = group(
      ["(", indent([soft, join([",", line], items)]), ",", soft, ")"],
      true,
      undefined,
    );
    const heads = [
      { ...chain.heads[0], broken: broken },
      ...chain.heads.slice(1),
    ];
    return { ...result, chain: { heads: heads, tail: chain.tail } };
  }
  function exprEmitterArrowEmitted(parameters: Doc, tail: ChainTail): Emitted {
    const chain = exprEmitterChainOf(parameters, tail);
    const bodyGroup: GroupId = {};
    const single = chain.heads.length === 1 && tail.kind === "expr" &&
      !tail.body.brace;
    let doc: Doc;
    if (chain.heads.length > 1) {
      doc = chainDocOf(chain, undefined);
    } else if (tail.kind === "block") {
      doc = exprEmitterArrowBlock(parameters, tail.statements);
    } else {
      doc = exprEmitterArrow(parameters, tail.body, bodyGroup);
    }
    const options = single
      ? { huggable: true, chain: chain, bodyGroup: bodyGroup }
      : { huggable: true, chain: chain };
    return emitted(doc, PREC.yield, options);
  }
  function exprEmitterArrowDeclaration(
    prefix: Doc,
    parameters: Doc,
    body: Emitted,
  ): Doc {
    if (body.chain === undefined) {
      return assignment(
        prefix,
        exprEmitterArrow(parameters, body, undefined),
        undefined,
      );
    }
    return chainDeclaration(
      prefix,
      exprEmitterChainOf(parameters, { kind: "expr", body: body }),
    );
  }
  function exprEmitterTag(e: Expr, result: Emitted): Emitted {
    if (result.run !== undefined) {
      const run: Run = { ...result.run, top: e.span };
      const tagged: Emitted = { ...result, run: run, doc: runDoc(run, 1) };
      // On a line of its own, `deno fmt` keeps the later lines of a broken
      // arithmetic or logical run at the indentation of the run. It indents
      // them for a comparison.
      return isComparisonOperator(run.operators[0])
        ? tagged
        : { ...tagged, flush: runDoc(run, 0) };
    }
    const spannedDoc: Emitted = { ...result, doc: spanned(e.span, result.doc) };
    const spannedFlush: Emitted = result.flush === undefined
      ? spannedDoc
      : { ...spannedDoc, flush: spanned(e.span, result.flush) };
    const tagged: Emitted = result.assigned === undefined
      ? spannedFlush
      : { ...spannedFlush, assigned: spanned(e.span, result.assigned) };
    if (result.condChain !== undefined) {
      const condChain: CondChain = { ...result.condChain, self: e.span };
      return { ...tagged, condChain: condChain };
    }
    if (result.chain === undefined) {
      return tagged;
    }
    const first = result.chain.heads[0];
    const rest = result.chain.heads.slice(1);
    const chain: Chain = {
      heads: [{ ...first, span: e.span }, ...rest],
      tail: result.chain.tail,
    };
    return { ...tagged, chain: chain };
  }
  function exprEmitterKid(mode: Mode): Kid {
    return (e, expected) => exprEmitterFit(e, expected, mode);
  }
  function exprEmitterFunctionTypeOf(type: Type): FunctionType | undefined {
    const resolved = exprEmitterScope.resolve(type);
    return resolved.kind === "function" ? resolved : undefined;
  }
  /** True when a value must meet the exact TypeScript type: a function or a branded type. */
  function exprEmitterIsExact(type: Type): boolean {
    return exprEmitterFunctionTypeOf(type) !== undefined ||
      exprEmitterHoldsBranded(type);
  }
  function exprEmitterSlotOf(expected: Type | undefined, own: Type): Type {
    return expected !== undefined && exprEmitterIsExact(expected)
      ? expected
      : own;
  }
  function exprEmitterLiftPlan(
    e: Expr,
    expected: Type | undefined,
  ): LiftPlan | undefined {
    if (expected === undefined) {
      return undefined;
    }
    const from = exprEmitterFunctionTypeOf(e.type);
    const to = exprEmitterFunctionTypeOf(expected);
    if (from === undefined || to === undefined) {
      return undefined;
    }
    const liftOuter = from.execution === "pure" && to.execution === "effect";
    const fromResult = exprEmitterFunctionTypeOf(from.result);
    const toResult = exprEmitterFunctionTypeOf(to.result);
    const liftResult = fromResult !== undefined && toResult !== undefined &&
        fromResult.execution === "pure" && toResult.execution === "effect"
      ? fromResult
      : undefined;
    if (!liftOuter && liftResult === undefined) {
      return undefined;
    }
    return { from: from, liftOuter: liftOuter, liftResult: liftResult };
  }
  function exprEmitterFit(
    e: Expr,
    expected: Type | undefined,
    mode: Mode,
  ): Emitted {
    const plan = exprEmitterLiftPlan(e, expected);
    if (plan === undefined || expected === undefined) {
      return mode === "gen"
        ? exprEmitterInGen(e, expected)
        : exprEmitterPure(e, expected);
    }
    if (
      e.execution !== "pure" &&
      (e.kind === "block" || e.kind === "if" || e.kind === "match")
    ) {
      return mode === "gen"
        ? exprEmitterInGen(e, expected)
        : exprEmitterPure(e, undefined);
    }
    const lifted = exprEmitterLifted(e, plan, expected, mode);
    return exprEmitterBrandsDiffer(e, expected)
      ? exprEmitterAsType(lifted, expected)
      : lifted;
  }
  function exprEmitterLifted(
    e: Expr,
    plan: LiftPlan,
    expected: Type,
    mode: Mode,
  ): Emitted {
    if (e.kind === "closure" && e.execution === "pure") {
      return exprEmitterTag(
        e,
        exprEmitterClosure(e, true, plan.liftOuter, expected),
      );
    }
    const plain = mode === "gen"
      ? exprEmitterInGen(e, undefined)
      : exprEmitterPure(e, undefined);
    return e.execution === "pure" && isStableValue(e)
      ? exprEmitterLiftPlanCall(plan, plain)
      : exprEmitterBindLifted(plan, plain);
  }
  function exprEmitterBindLifted(plan: LiftPlan, plain: Emitted): Emitted {
    const bound = exprEmitterScope.temp();
    const lifted = exprEmitterLiftPlanCall(plan, plainEmitted(bound));
    const call = callArguments([plain]);
    const chain = exprEmitterChainOf(`(${bound})`, {
      kind: "expr",
      body: lifted,
    });
    const first = chain.heads[0];
    const called: Chain = {
      heads: [
        { ...first, doc: ["(", first.doc], broken: ["(", first.broken] },
        ...chain.heads.slice(1),
      ],
      tail: chain.tail,
      after: [")", call],
    };
    return emitted(
      ["(", chainDocOf(chain, undefined), ")", call],
      PREC.member,
      { called: called },
    );
  }
  function exprEmitterLift(from: FunctionType, callee: Emitted): Emitted {
    return exprEmitterLiftPlanCall(
      { from: from, liftOuter: true, liftResult: undefined },
      callee,
    );
  }
  function exprEmitterLiftPlanCall(plan: LiftPlan, callee: Emitted): Emitted {
    const from = plan.from;
    const names = from.parameters.map(() => exprEmitterScope.temp());
    const items = names.map((n, i) =>
      parameterDoc(exprEmitterScope, n, from.parameters[i])
    );
    const effect = exprEmitterScope.effect("Effect");
    const call = plainEmitted(
      calledDoc(callee, callArguments(names.map((n) => plainEmitted(n)))),
    );
    if (plan.liftResult === undefined) {
      const body = plainEmitted([`${effect}.succeed`, callArguments([call])]);
      return exprEmitterArrowOf(items, { kind: "expr", body: body });
    }
    const resultPlan: LiftPlan = {
      from: plan.liftResult,
      liftOuter: true,
      liftResult: undefined,
    };
    const bound = exprEmitterScope.temp();
    const liftedResult = exprEmitterLiftPlanCall(
      resultPlan,
      plainEmitted(bound),
    );
    if (from.execution === "effect") {
      const mapped = exprEmitterArrowEmitted(`(${bound})`, {
        kind: "expr",
        body: liftedResult,
      });
      const mappedCall = plainEmitted([
        `${effect}.map`,
        callArguments([call, mapped]),
      ]);
      return exprEmitterArrowOf(items, {
        kind: "block",
        statements: [["return ", free(mappedCall), ";"]],
      });
    }
    const returned = plan.liftOuter
      ? plainEmitted([`${effect}.succeed`, callArguments([liftedResult])])
      : liftedResult;
    return exprEmitterArrowOf(items, {
      kind: "block",
      statements: [
        [assignment(`const ${bound}`, free(call), undefined), ";"],
        ["return ", free(returned), ";"],
      ],
    });
  }
  function exprEmitterStructural(
    e: Expr,
    mode: Mode,
    expected: Type | undefined,
  ): Emitted {
    if (isLeafExpr(e)) {
      return internal(`${e.kind} node in a structural position`);
    }
    const kid = exprEmitterKid(mode);
    if (e.kind === "literal") {
      // TypeScript widens a literal that a generated function returns, such
      // as a match arm or an `Effect.gen` body, unless it is `as const`.
      return expected !== undefined && e.value !== null &&
          exprEmitterAdmitsLiteral(expected)
        ? emitted(
          [exprEmitterLiteral(e.value), " as const"],
          PREC.relational,
          undefined,
        )
        : plainEmitted(exprEmitterLiteral(e.value));
    }
    if (e.kind === "reference") {
      return plainEmitted(exprEmitterReference(e.target));
    }
    if (e.kind === "record") {
      const shape = expected ?? e.type;
      const object = exprEmitterObjectLiteral(
        e.fields.map((f) =>
          exprEmitterField(
            f.name,
            f.value,
            kid,
            exprEmitterFieldType(expected ?? e.type, f.name),
          )
        ),
        [],
      );
      return exprEmitterSafeRecord(object, shape);
    }
    if (e.kind === "array" || e.kind === "tuple") {
      return emitted(
        bracketed(
          "[",
          "]",
          e.elements.map((x, i) =>
            flush(kid(x, exprEmitterElementType(expected ?? e.type, i)))
          ),
          false,
        ),
        PREC.member,
        { huggable: true, bracket: true },
      );
    }
    if (e.kind === "get") {
      return exprEmitterGetField(e, kid);
    }
    if (e.kind === "update") {
      const base = kid(e.record, undefined);
      const spread: Doc = ["...", at(base, PREC.member)];
      return exprEmitterSafeRecord(
        exprEmitterObjectLiteral(
          e.fields.map((f) =>
            exprEmitterField(
              f.name,
              f.value,
              kid,
              exprEmitterFieldType(e.type, f.name),
            )
          ),
          [spread],
        ),
        expected ?? e.type,
      );
    }
    if (e.kind === "nominal") {
      // A `Duration` or an `Instant` erases to its millisecond value.
      if (isClosedUnitId(e.nominal)) {
        return kid(e.value, undefined);
      }
      const declaration = exprEmitterScope.typeLevelDeclaration(e.nominal);
      // An untagged non-record nominal type is erased: its value is the base value,
      // except a local sealed type which carries a phantom unique-symbol brand.
      if (
        declaration?.kind === "type" &&
        declaration.definition.kind === "alias"
      ) {
        if (exprEmitterScope.isSecret(e.nominal)) {
          const redacted = exprEmitterScope.effect("Redacted");
          const inner = kid(e.value, declaration.definition.type);
          const tail: Doc = [
            callTypeArgument(exprEmitterScope, declaration.definition.type),
            callArguments([inner]),
          ];
          const made: Emitted = {
            ...plainEmitted([`${redacted}.make`, tail]),
            assigned: member(redacted, "make", tail),
          };
          return exprEmitterScope.isBrandedNominal(e.nominal)
            ? exprEmitterAsSealed(
              made,
              exprEmitterScope.nameOf(e.nominal),
              false,
            )
            : made;
        }
        const inner = kid(e.value, undefined);
        const target: Type = { kind: "named", id: e.nominal };
        const sealedTarget = exprEmitterLocalSealedId(target);
        if (sealedTarget !== undefined) {
          const sourceSealed = exprEmitterLocalSealedId(e.value.type);
          return exprEmitterAsSealed(
            inner,
            exprEmitterScope.nameOf(sealedTarget),
            sourceSealed === undefined
              ? exprEmitterPartsNeedUnknown(e.value, target)
              : !exprEmitterIsBrandedSubtype(sourceSealed, sealedTarget) &&
                !exprEmitterIsBrandedSubtype(sealedTarget, sourceSealed),
          );
        }
        return inner;
      }
      const fields = declaration?.kind === "type"
        ? taggedFields(declaration)
        : undefined;
      const record: Type | undefined = fields === undefined
        ? undefined
        : { kind: "record", fields: fields };
      // A widened record value keeps its `_tag`, which `make` rejects. A
      // record literal has none. Every other argument gets the copy.
      const argument = record !== undefined && e.value.kind !== "record"
        ? plainEmitted([
          exprEmitterScope.fieldHelper("untagged"),
          "<",
          typeDoc(exprEmitterScope, record, undefined),
          ">",
          callArguments([kid(e.value, undefined)]),
        ])
        : kid(e.value, undefined);
      // `make` reads a missing optional field through the prototype chain,
      // so a nested data value with such a field needs a copy without one.
      const value = fields?.some((f) =>
          needsFieldAdapter(exprEmitterScope, f.type)
        )
        ? exprEmitterAdaptedInput(argument, {
          kind: "record",
          fields: fields,
        }, "make")
        : argument;
      if (exprEmitterScope.isLocalSealed(e.nominal)) {
        return exprEmitterAsSealed(
          plainEmitted(member(
            exprEmitterScope.sealedSchema(e.nominal),
            "make",
            callArguments([value]),
          )),
          exprEmitterScope.nameOf(e.nominal),
          false,
        );
      }
      return plainEmitted(member(
        exprEmitterScope.nameOf(e.nominal),
        "make",
        callArguments([value]),
      ));
    }
    if (e.kind === "declassify") {
      const redacted = exprEmitterScope.effect("Redacted");
      const inner = kid(e.value, undefined);
      return plainEmitted(member(redacted, "value", callArguments([inner])));
    }
    if (e.kind === "parse") {
      const parseHelper = exprEmitterScope.parse();
      const targetName = exprEmitterScope.nameOf(e.target);
      const declaration = exprEmitterScope.typeLevelDeclaration(e.target);
      let candidate: Emitted;
      if (exprEmitterScope.isSecret(e.target)) {
        const redacted = exprEmitterScope.effect("Redacted");
        const inner = kid(e.value, undefined);
        candidate = plainEmitted(
          member(redacted, "make", callArguments([inner])),
        );
      } else {
        const fields = declaration?.kind === "type"
          ? taggedFields(declaration)
          : undefined;
        if (fields !== undefined) {
          const raw = e.value.kind !== "record"
            ? plainEmitted([
              exprEmitterScope.fieldHelper("untagged"),
              "<",
              typeDoc(exprEmitterScope, e.value.type, undefined),
              ">",
              callArguments([kid(e.value, undefined)]),
            ])
            : kid(e.value, undefined);
          const adapted = fields.some((f) =>
              needsFieldAdapter(exprEmitterScope, f.type)
            )
            ? exprEmitterAdaptedInput(raw, e.value.type, "make")
            : raw;
          const tagEntry: Doc = [
            "_tag: ",
            JSON.stringify(tokenOfId(e.target)),
          ];
          if (
            fields.some((f) =>
              sensitiveField(f.name) ||
              needsFieldAdapter(exprEmitterScope, f.type)
            )
          ) {
            candidate = plainEmitted([
              "globalThis.Object.assign(",
              "globalThis.Object.create(null), ",
              free(adapted),
              ", { ",
              tagEntry,
              " })",
            ]);
          } else {
            candidate = exprEmitterObjectLiteral(
              [tagEntry],
              [["...", free(adapted)]],
            );
          }
        } else {
          const raw = kid(e.value, undefined);
          candidate = needsFieldAdapter(exprEmitterScope, e.value.type)
            ? exprEmitterAdaptedInput(raw, e.value.type, "make")
            : raw;
        }
      }
      return plainEmitted([
        parseHelper,
        callArguments([plainEmitted(targetName), candidate]),
      ]);
    }
    if (e.kind === "some") {
      const option = exprEmitterScope.effect("Option");
      const resolved = resolvedAs(
        exprEmitterScope,
        e.type,
        "option",
        "a Some expression has a non-option type",
      );
      // Keep the checked context through generic wrappers and lifted callbacks.
      // Inferring `some` can widen tuple payloads and record discriminants.
      const tail: Doc = [
        callTypeArgument(exprEmitterScope, resolved.element),
        callArguments([kid(e.value, resolved.element)]),
      ];
      // `deno fmt` breaks before the dot only in a binding (F67).
      return {
        ...plainEmitted([`${option}.some`, tail]),
        assigned: member(option, "some", tail),
      };
    }
    if (e.kind === "none") {
      const option = exprEmitterScope.effect("Option");
      return plainEmitted(member(option, "none", "()"));
    }
    if (e.kind === "error") {
      const declaration = exprEmitterScope.typeLevelDeclaration(e.error);
      const shape: Type | undefined = declaration?.kind === "error"
        ? { kind: "record", fields: declaration.fields }
        : undefined;
      const object = exprEmitterObjectLiteral(
        e.fields.map((f) =>
          exprEmitterField(
            f.name,
            f.value,
            kid,
            declaration?.kind === "error"
              ? declaration.fields.find((g) => g.name === f.name)?.type
              : undefined,
          )
        ),
        [],
      );
      return plainEmitted([
        "new ",
        exprEmitterScope.nameOf(e.error),
        callArguments([
          shape === undefined ? object : exprEmitterSafeRecord(object, shape),
        ]),
      ]);
    }
    if (e.kind === "closure") {
      return exprEmitterClosure(e, true, false, expected);
    }
    if (
      e.kind === "defer" || e.kind === "retry-schedule" || e.kind === "race-all"
    ) {
      return effectStructural(exprEmitterSelf, e, kid);
    }
    if (
      e.kind === "unfold" || e.kind === "map-effect" ||
      e.kind === "take-sink" || e.kind === "transduce-stream" ||
      e.kind === "buffer-stream"
    ) {
      return streamStructural(exprEmitterSelf, e, kid);
    }
    if (e.kind === "layer") {
      return layerStructural(exprEmitterSelf, e);
    }
    if (e.kind === "schema") {
      return schemaStructural(exprEmitterSelf, e, kid);
    }
    if (e.kind === "call") {
      return exprEmitterNonLeafCall(e, mode, kid);
    }
    if (e.kind === "block") {
      return exprEmitterNestedBlock(e, mode, expected);
    }
    if (e.kind === "if") {
      return exprEmitterConditional(e, kid, expected);
    }
    if (e.kind === "match") {
      return exprEmitterMatch(e, expected);
    }
    if (e.kind === "binary") {
      return exprEmitterBinary(e, kid);
    }
    // The remaining kinds print as a simple call. A kind that has neither
    // a case above nor a row in OPERAND_CALLS fails to compile here.
    return exprEmitterOperandCall(e.kind, e, kid);
  }
  function exprEmitterOperandCall<K extends OperandCallKind>(
    kind: K,
    e: ExprOf<K>,
    kid: Kid,
  ): Emitted {
    const row = OPERAND_CALLS[kind];
    const operands = row.operands(e).map((operand) =>
      exprEmitterOperand(operand[0], operand[1], kid)
    );
    return plainEmitted(
      exprEmitterModuleCall(row.callee, callArguments(operands)),
    );
  }
  function exprEmitterOperand(
    e: Expr,
    treatment: Treatment,
    kid: Kid,
  ): Emitted {
    if (treatment === "value") return kid(e, undefined);
    if (treatment === "callback") return exprEmitterCallback(e, kid, undefined);
    return exprEmitterEffectCallback(e);
  }
  /** `Module.method(args)`, which `deno fmt` can break before the dot. */
  function exprEmitterModuleCall(callee: Callee, args: Doc): Doc {
    return member(
      exprEmitterScope.effect(callee.module),
      callee.method,
      args,
    );
  }
  function exprEmitterAdmitsLiteral(type: Type): boolean {
    const resolved = exprEmitterScope.resolve(type);
    return resolved.kind === "literal" ||
      (resolved.kind === "union" &&
        resolved.members.some((m) => exprEmitterAdmitsLiteral(m)));
  }
  function exprEmitterNarrowsOnDeclaration(type: Type): boolean {
    const resolved = exprEmitterScope.resolve(type);
    return resolved.kind === "union" ||
      (resolved.kind === "primitive" && resolved.name === "boolean");
  }
  function exprEmitterLiteral(value: string | number | boolean | null): Doc {
    if (value === null) {
      return "undefined";
    }
    if (typeof value === "string") {
      return JSON.stringify(value);
    }
    return String(value);
  }
  function exprEmitterReference(target: LocalId | ValueId): Doc {
    if (isLocalId(target)) {
      const name = exprEmitterScope.locals.get(target);
      if (name === undefined) {
        return internal(`unbound local ${target}`);
      }
      return name;
    }
    if (builtinInstanceName(target) !== undefined) {
      return internal(`the builtin ${target} is not in callee position`);
    }
    return exprEmitterScope.nameOf(target);
  }
  function exprEmitterField(
    name: string,
    value: Expr,
    kid: Kid,
    expected: Type | undefined,
  ): Doc {
    if (
      value.kind === "reference" && isLocalId(value.target) &&
      exprEmitterScope.locals.get(value.target) === name &&
      exprEmitterLiftPlan(value, expected) === undefined
    ) {
      return name === "__proto__" ? property(fieldKey(name), name) : name;
    }
    return property(fieldKey(name), free(kid(value, expected)));
  }
  function exprEmitterElementType(type: Type, index: number): Type | undefined {
    const resolved = exprEmitterScope.resolve(type);
    if (resolved.kind === "array") {
      return resolved.element;
    }
    return resolved.kind === "tuple" ? resolved.elements[index] : undefined;
  }
  function exprEmitterFieldType(type: Type, name: string): Type | undefined {
    return exprEmitterRecordFieldsOf(type)?.find((f) => f.name === name)?.type;
  }
  function exprEmitterRecordFieldsOf(type: Type): readonly Field[] | undefined {
    const resolved = exprEmitterScope.resolve(type);
    if (resolved.kind === "record") {
      return resolved.fields;
    }
    if (resolved.kind !== "named") {
      return undefined;
    }
    const declaration = exprEmitterScope.typeLevelDeclaration(resolved.id);
    return declaration?.kind === "type" ? taggedFields(declaration) : undefined;
  }
  function exprEmitterSafeRecord(object: Emitted, type: Type): Emitted {
    if (!exprEmitterRecordFieldsOf(type)?.some((f) => prototypeField(f.name))) {
      return object;
    }
    return exprEmitterHelperCall("record", type, [object]);
  }
  function exprEmitterHelperCall(
    key: FieldHelperKey,
    type: Type,
    args: readonly Emitted[],
  ): Emitted {
    return plainEmitted([
      exprEmitterScope.fieldHelper(key),
      "<",
      typeDoc(exprEmitterScope, type, undefined),
      ">",
      callArguments(args),
    ]);
  }
  function exprEmitterAdaptedInput(
    input: Emitted,
    type: Type,
    direction: "decoded" | "encoded" | "make",
  ): Emitted {
    if (!needsFieldAdapter(exprEmitterScope, type)) {
      return input;
    }
    const adapter = exprEmitterScope.fieldAdapter(type);
    return direction === "encoded"
      ? plainEmitted([adapter, callArguments([input])])
      : exprEmitterHelperCall("record", type, [
        input,
        plainEmitted(adapter),
      ]);
  }
  function exprEmitterObjectLiteral(
    fields: readonly Doc[],
    spreads: readonly Doc[],
  ): Emitted {
    const items = [...spreads, ...fields];
    if (items.length === 0) {
      return emitted("{}", PREC.member, { brace: true, huggable: true });
    }
    return emitted(bracketed("{", "}", items, true), PREC.member, {
      brace: true,
      huggable: true,
    });
  }
  function exprEmitterGetField(
    e: Extract<Expr, {
      kind: "get";
    }>,
    kid: Kid,
  ): Emitted {
    const record = kid(e.record, undefined);
    const access = member(at(record, PREC.member), e.field, undefined);
    if (exprEmitterIsOptionalField(e.record.type, e.field)) {
      const option = exprEmitterScope.effect("Option");
      if (!sensitiveField(e.field)) {
        return plainEmitted([
          `${option}.fromUndefinedOr`,
          callArguments([plainEmitted(access)]),
        ]);
      }
      const resultType = resolvedAs(
        exprEmitterScope,
        e.type,
        "option",
        "optional read has a non-option type",
      );
      return exprEmitterHelperCall("optionalField", resultType.element, [
        record,
        plainEmitted(JSON.stringify(e.field)),
      ]);
    }
    return emitted(access, PREC.member, {
      brace: leadingBrace(record, PREC.member),
    });
  }
  function exprEmitterIsOptionalField(
    type: Type,
    field: string,
  ): boolean {
    const resolved = exprEmitterScope.resolve(type);
    if (resolved.kind === "union") {
      return resolved.members.some((member) =>
        exprEmitterIsOptionalField(member, field)
      );
    }
    if (resolved.kind === "named") {
      const declaration = exprEmitterScope.typeLevelDeclaration(resolved.id);
      if (declaration?.kind === "error") {
        return declaration.fields.some((f) => f.name === field && f.optional);
      }
    }
    return exprEmitterRecordFieldsOf(resolved)?.some((f) =>
      f.name === field && f.optional
    ) ?? false;
  }
  function exprEmitterIsPrimitiveEquality(
    type: Type,
    seen: readonly DeclarationId[],
  ): boolean {
    const resolved = exprEmitterScope.resolve(type);
    if (resolved.kind === "primitive") {
      return resolved.name === "string" || resolved.name === "boolean" ||
        resolved.name === "int" || resolved.name === "number" ||
        resolved.name === "never";
    }
    if (resolved.kind === "literal") return true;
    if (resolved.kind === "union") {
      return resolved.members.every((member) =>
        exprEmitterIsPrimitiveEquality(member, seen)
      );
    }
    if (resolved.kind === "named") {
      if (isClosedUnitId(resolved.id)) return true;
      if (seen.includes(resolved.id)) return false;
      const declaration = exprEmitterScope.typeLevelDeclaration(resolved.id);
      if (
        declaration?.kind === "type" &&
        declaration.definition.kind === "nominal" &&
        !declaration.definition.tagged
      ) {
        return exprEmitterIsPrimitiveEquality(
          declaration.definition.base,
          [...seen, resolved.id],
        );
      }
      return false;
    }
    return false;
  }
  function exprEmitterBinary(
    e: Extract<Expr, {
      kind: "binary";
    }>,
    kid: Kid,
  ): Emitted {
    const isInt = isIntType(exprEmitterScope.resolve(e.type));
    // An `int` remainder never joins a run of `*`: the helper call is an operand.
    if (e.operator === "%" && isInt) {
      return plainEmitted([
        exprEmitterScope.remainder(),
        callArguments([kid(e.left, undefined), kid(e.right, undefined)]),
      ]);
    }
    // Only `Duration / int` divides to an `int`: it truncates toward zero.
    if (e.operator === "/" && isInt) {
      return plainEmitted([
        exprEmitterScope.divide(),
        callArguments([kid(e.left, undefined), kid(e.right, undefined)]),
      ]);
    }
    if (
      (e.operator === "===" || e.operator === "!==") &&
      !(exprEmitterIsPrimitiveEquality(e.left.type, []) &&
        exprEmitterIsPrimitiveEquality(e.right.type, []))
    ) {
      const equal = exprEmitterScope.effect("Equal");
      const args = callArguments([
        kid(e.left, undefined),
        kid(e.right, undefined),
      ]);
      return e.operator === "==="
        ? plainEmitted([equal, ".equals", args])
        : emitted(
          ["!", equal, ".equals", args],
          PREC.multiplicative + 1,
          undefined,
        );
    }
    const prec = binaryPrecedence(e.operator);
    // TypeScript rejects a comparison of two literals with no overlap (TS2367),
    // so the left literal widens to its primitive type.
    const widen = (e.operator === "===" || e.operator === "!==") &&
      isPrimitiveLiteral(e.right);
    const left = widen && isPrimitiveLiteral(e.left)
      ? plainEmitted([
        "(",
        exprEmitterLiteral(e.left.value),
        " as ",
        typeof e.left.value,
        ")",
      ])
      : kid(e.left, undefined);
    const right = at(kid(e.right, undefined), prec + 1);
    // A left operand of the same level joins the run; `at` adds no parentheses.
    const run: Run = left.run !== undefined && left.prec === prec &&
        left.run.top !== undefined
      ? {
        operands: [...left.run.operands, right],
        operators: [...left.run.operators, e.operator],
        inner: [...left.run.inner, left.run.top],
        top: undefined,
        firstNested: left.run.firstNested,
      }
      : {
        // After `x as T`, TypeScript reads `<` as the start of type arguments.
        operands: [
          at(left, prec === PREC.relational ? prec + 1 : prec),
          right,
        ],
        operators: [e.operator],
        inner: [],
        top: undefined,
        firstNested: isNestedRun(left, prec + 1),
      };
    const arithmetic = e.operator === "+" || e.operator === "-" ||
      e.operator === "*";
    const provedSafeInt =
      e.proofs?.some((proof) => proof.target === SAFE_INT_ID) ?? false;
    if (arithmetic && isInt && !provedSafeInt) {
      return exprEmitterIntCall(emitted(runDoc(run, 1), prec, undefined));
    }
    return emitted(runDoc(run, 1), prec, {
      brace: leadingBrace(left, prec),
      run: run,
    });
  }
  function exprEmitterIntCall(body: Emitted): Emitted {
    return plainEmitted([
      exprEmitterScope.intFunction(),
      callArguments([body]),
    ]);
  }
  function exprEmitterConditional(
    e: Extract<Expr, {
      kind: "if";
    }>,
    kid: Kid,
    expected: Type | undefined,
  ): Emitted {
    const slot = exprEmitterSlotOf(expected, e.type);
    const condition = kid(e.condition, undefined);
    return exprEmitterConditionalOf(
      producesBoolean(e.condition) ? condition : plainEmitted([
        exprEmitterScope.booleanCondition(),
        callArguments([condition]),
      ]),
      kid(e.then, slot),
      kid(e.else, slot),
    );
  }
  /** `condition ? consequent : otherwise`, a link of a chain of conditionals. */
  function exprEmitterConditionalOf(
    condition: Emitted,
    consequent: Emitted,
    otherwise: Emitted,
  ): Emitted {
    const then = at(consequent, PREC.conditional);
    const rest = otherwise.condChain;
    // A test that breaks keeps its lines one level deeper than the `?` line.
    // After a `return` or `=` that is two levels, as the body of an arrow one.
    // A comparison of two operands keeps two levels in a flush body too.
    const chain: CondChain = rest === undefined
      ? {
        tests: [condition],
        arms: [then],
        last: at(otherwise, PREC.conditional),
        nested: [],
        self: undefined,
      }
      : {
        tests: [condition, ...rest.tests],
        arms: [then, ...rest.arms],
        last: rest.last,
        nested: rest.self === undefined
          ? rest.nested
          : [rest.self, ...rest.nested],
        self: undefined,
      };
    const alternate = arrowAlternate(otherwise);
    const brace = { brace: leadingBrace(condition, PREC.or), condChain: chain };
    if (condition.run === undefined) {
      return emitted(condDoc(chain, 2, alternate), PREC.conditional, {
        ...brace,
        flush: condDoc(chain, 1, alternate),
      });
    }
    return emitted(condDoc(chain, 2, alternate), PREC.conditional, {
      ...brace,
      flush: condDoc(chain, isComparison(condition.run) ? 2 : 1, alternate),
    });
  }
  function exprEmitterClosure(
    e: Extract<Expr, {
      kind: "closure";
    }>,
    annotate: boolean,
    forceEffect: boolean,
    expected: Type | undefined,
  ): Emitted {
    const items = e.parameters.map((p) =>
      annotate ? parameterDoc(exprEmitterScope, p.name, p.type) : p.name
    );
    const arrow = (tail: ChainTail): Emitted => exprEmitterArrowOf(items, tail);
    const type = e.type;
    if (type.kind !== "function") {
      return internal("a closure node has a type that is not a function type");
    }
    const expectedResult = expected === undefined
      ? undefined
      : exprEmitterFunctionTypeOf(expected)?.result;
    const result = exprEmitterSlotOf(expectedResult, type.result);
    if (type.execution === "effect" || forceEffect) {
      return arrow({
        kind: "expr",
        body: exprEmitterAsEffect(e.body, result),
      });
    }
    if (e.body.kind === "block" && e.body.steps.length > 0) {
      return arrow({
        kind: "block",
        statements: exprEmitterBlockStatements(e.body, false, result),
      });
    }
    return arrow({
      kind: "expr",
      body: exprEmitterFit(e.body, result, "pure"),
    });
  }
  function exprEmitterCallParameterTypes(type: Type): readonly Type[] {
    const fn = exprEmitterFunctionTypeOf(type);
    if (fn === undefined) return [];
    return fn.parameters.map((parameter, index) => {
      const checked = fn.checked;
      const isChecked = checked === undefined ? false : checked[index];
      return isChecked ? { kind: "primitive", name: "unknown" } : parameter;
    });
  }
  function exprEmitterNonLeafCall(
    e: Extract<Expr, {
      kind: "call";
    }>,
    mode: Mode,
    kid: Kid,
  ): Emitted {
    if (e.callee.kind === "reference") {
      const builtin = builtinInstanceName(e.callee.target);
      if (builtin !== undefined) {
        return exprEmitterBuiltinCall(e, builtin, mode, kid);
      }
    }
    if (exprEmitterIsEffectfulFunction(e.callee.type)) {
      return internal("a leaf call reached the structural emitter");
    }
    const parameters = exprEmitterCallParameterTypes(e.callee.type);
    const callee = kid(e.callee, undefined);
    return emitted(
      [
        at(callee, PREC.member),
        callArguments(e.arguments.map((a, i) => kid(a, parameters[i]))),
      ],
      PREC.member,
      { brace: leadingBrace(callee, PREC.member) },
    );
  }
  function exprEmitterCallback(
    arg: Expr,
    kid: Kid,
    expected: Type | undefined,
  ): Emitted {
    return arg.kind === "closure"
      ? exprEmitterTag(arg, exprEmitterClosure(arg, false, false, expected))
      : kid(arg, expected);
  }
  function exprEmitterEffectCallback(arg: Expr): Emitted {
    const from = exprEmitterFunctionTypeOf(arg.type);
    if (from === undefined) {
      return internal("a stream callback is not a function");
    }
    return exprEmitterFit(arg, { ...from, execution: "effect" }, "pure");
  }
  function exprEmitterTempBind(
    name: string,
    type: Type,
    value: Emitted,
  ): Doc {
    const typed = typeDoc(exprEmitterScope, type, " =");
    const chain = value.chain ?? value.called;
    const declare = (prefix: Doc): Doc =>
      chain !== undefined && chain.heads.length > 1
        ? chainDeclaration(prefix, chain)
        : assignment(prefix, assigned(value), bracketsBreak(type));
    if (type.kind === "schema" && hasSchemaMetadata(type)) {
      return [
        schemaLabelDoc(exprEmitterScope, ["const ", name, ":"], type, declare),
        ";",
      ];
    }
    return exprEmitterTyped(
      ["const ", name],
      typed,
      (prefix) => declare(prefix(typed)),
    );
  }
  /**
   * `<declared>: <type><rest>;`, where `declared` ends with the name. `deno
   * fmt` moves a type below a head that is too wide for its first line, and
   * indents the `=` and the value with it.
   */
  function exprEmitterTyped(
    declared: Doc,
    typed: Doc,
    declare: (prefix: (type: Doc) => Doc) => Doc,
  ): Doc {
    const head: Doc = [declared, ":"];
    return [
      ifFits(
        [head, " ", group(typed, true, undefined), " ="],
        declare((type) => [head, " ", type]),
        [head, indent([hard, declare((type) => type)])],
      ),
      ";",
    ];
  }
  /**
   * A constant of a module. Its value prints in break mode, so each statement
   * of a value that spans lines is measured on its own line. When the opening
   * of the value does not fit beside `=`, a type that can break breaks, and
   * the value moves below `=` only after a type that cannot break. After a
   * type that breaks, the value moves below `=` when its opening does not fit
   * beside the last line of the type.
   */
  function exprEmitterBinding(
    declared: Doc,
    type: Type,
    value: Emitted,
  ): Doc {
    const typed = typeDoc(exprEmitterScope, type, " =");
    const doc = assigned(value);
    if (type.kind === "schema" && hasSchemaMetadata(type)) {
      return [
        schemaLabelDoc(
          exprEmitterScope,
          [declared, ":"],
          type,
          (prefix) => [prefix, " = ", doc],
        ),
        ";",
      ];
    }
    // The empty group breaks only when the printer reaches it, so the type is
    // measured with the value beside `=`, and the value is placed after the
    // type is printed.
    const typePrinted: GroupId = {};
    const beside: Doc = [
      group("", true, typePrinted),
      ifBroke(
        typePrinted,
        ifFits(
          [" ", group(doc, true, undefined), ";"],
          [" ", doc],
          indent([hard, doc]),
        ),
        [" ", doc],
      ),
    ];
    return exprEmitterTyped(declared, typed, (prefix) =>
      ifFits(
        [
          prefix(group(typed, true, undefined)),
          " = ",
          group(doc, true, undefined),
          ";",
        ],
        [prefix(typed), " =", beside],
        [prefix(typed), " =", indent([hard, doc])],
      ));
  }
  /**
   * The list type that the callback of a builtin reads, when it has a brand.
   * `map([1], f)` needs `[1 as Cents]` when `f` takes a `Cents`.
   */
  function exprEmitterItemsType(e: ExprOf<"call">): Type | undefined {
    const isStep = (type: FunctionType | undefined): type is FunctionType =>
      type !== undefined && type.parameters.length > 0;
    const callback = e.arguments
      .slice(1)
      .map((argument) => exprEmitterFunctionTypeOf(argument.type))
      .find(isStep);
    const item = callback?.parameters[callback.parameters.length - 1];
    return item !== undefined && exprEmitterHoldsBranded(item)
      ? { kind: "array", element: item }
      : undefined;
  }
  function exprEmitterBuiltinCall(
    e: Extract<Expr, {
      kind: "call";
    }>,
    builtinName: string,
    mode: Mode,
    kid: Kid,
  ): Emitted {
    const args = e.arguments;
    const name = asBuiltinInstanceName(builtinName);
    if (name === undefined) {
      return internal(`the builtin ${builtinName} has no emission form`);
    }
    const items = exprEmitterItemsType(e);
    if (name === "map" || name === "filter") {
      if (args.length !== 2) {
        return internal(`${name} needs two arguments`);
      }
      return plainEmitted([
        at(kid(args[0], items), PREC.member),
        `.${name}`,
        callArguments([exprEmitterCallback(args[1], kid, undefined)]),
      ]);
    }
    if (name === "filterMap") {
      if (args.length !== 2) {
        return internal("filterMap needs two arguments");
      }
      return plainEmitted([
        exprEmitterScope.filterMap(),
        callArguments([
          kid(args[0], items),
          exprEmitterCallback(args[1], kid, undefined),
        ]),
      ]);
    }
    if (name === "reduce1") {
      if (args.length !== 2) {
        return internal("reduce1 needs two arguments");
      }
      const parameters = exprEmitterFunctionTypeOf(e.callee.type)?.parameters;
      const stepType = parameters === undefined ? undefined : parameters[1];
      return plainEmitted([
        at(kid(args[0], items), PREC.member),
        ".reduce",
        callArguments([exprEmitterCallback(args[1], kid, stepType)]),
      ]);
    }
    if (name === "fold") {
      if (args.length !== 3) {
        return internal("fold needs three arguments");
      }
      const parameters = exprEmitterFunctionTypeOf(e.callee.type)?.parameters;
      const initType = parameters === undefined ? e.type : parameters[1];
      const stepType = parameters === undefined ? undefined : parameters[2];
      const initExpected = exprEmitterIsExact(initType) ? initType : undefined;
      const generic = e.type.kind === "primitive"
        ? ""
        : typeArguments([typeDoc(exprEmitterScope, e.type, undefined)]);
      if (!exprEmitterIsTrivial(args[1]) && !exprEmitterIsTrivial(args[2])) {
        const statements: Doc[] = [];
        let list: Emitted;
        if (args[0].execution === "effect" || !exprEmitterIsTrivial(args[0])) {
          const listName = exprEmitterScope.temp();
          const listValue = kid(args[0], items);
          statements[statements.length] = exprEmitterTempBind(
            listName,
            args[0].type,
            listValue,
          );
          list = plainEmitted(listName);
        } else {
          list = kid(args[0], items);
        }
        const initName = exprEmitterScope.temp();
        const initValue = kid(args[1], initExpected);
        statements[statements.length] = exprEmitterTempBind(
          initName,
          initType,
          initValue,
        );
        const stepName = exprEmitterScope.temp();
        const stepValue = exprEmitterCallback(args[2], kid, stepType);
        statements[statements.length] = exprEmitterTempBind(
          stepName,
          stepType ?? args[2].type,
          stepValue,
        );
        statements[statements.length] = [
          "return ",
          at(list, PREC.member),
          ".reduce",
          generic,
          callArguments([plainEmitted(stepName), plainEmitted(initName)]),
          ";",
        ];
        if (mode === "gen") {
          return exprEmitterYieldOf(exprEmitterGenCall(statements));
        }
        return plainEmitted(calledBlock(statements));
      }
      return plainEmitted([
        at(kid(args[0], items), PREC.member),
        ".reduce",
        generic,
        callArguments([
          exprEmitterCallback(args[2], kid, stepType),
          kid(args[1], initExpected),
        ]),
      ]);
    }
    if (name === "div") {
      if (args.length !== 2) {
        return internal("div needs two arguments");
      }
      return plainEmitted([
        exprEmitterScope.divide(),
        callArguments([kid(args[0], undefined), kid(args[1], undefined)]),
      ]);
    }
    if (name === "round") {
      if (args.length !== 1) {
        return internal("round needs one argument");
      }
      const provedSafeInt = e.proofs?.some((proof) =>
        proof.target === SAFE_INT_ID
      ) ?? false;
      const rounded = plainEmitted([
        exprEmitterScope.round(),
        callArguments([kid(args[0], undefined)]),
      ]);
      return provedSafeInt ? rounded : exprEmitterIntCall(rounded);
    }
    if (name === "trunc" || name === "floor" || name === "ceil") {
      if (args.length !== 1) {
        return internal(`${name} needs one argument`);
      }
      const provedSafeInt = e.proofs?.some((proof) =>
        proof.target === SAFE_INT_ID
      ) ?? false;
      // `+ 0` turns the `-0` of `Math.ceil(-0.5)` into `0`.
      const rounded = emitted(
        [
          `Math.${name}`,
          callArguments([kid(args[0], undefined)]),
          " + 0",
        ],
        PREC.additive,
        undefined,
      );
      return provedSafeInt ? rounded : exprEmitterIntCall(rounded);
    }
    if (name === "text") {
      if (args.length !== 1) {
        return internal("text needs one argument");
      }
      return plainEmitted([
        "String",
        callArguments([kid(args[0], undefined)]),
      ]);
    }
    if (name === "at") {
      if (args.length !== 2) {
        return internal("at needs two arguments");
      }
      return plainEmitted([
        exprEmitterScope.at(),
        callArguments([kid(args[0], undefined), kid(args[1], undefined)]),
      ]);
    }
    if (name === "get") {
      if (args.length !== 2) {
        return internal("get needs two arguments");
      }
      return plainEmitted([
        at(kid(args[0], undefined), PREC.member),
        "[",
        flush(kid(args[1], undefined)),
        "]!",
      ]);
    }
    if (name === "first") {
      if (args.length !== 1) {
        return internal("first needs one argument");
      }
      return plainEmitted([
        at(kid(args[0], undefined), PREC.member),
        "[0]!",
      ]);
    }
    if (name === "last") {
      if (args.length !== 1) {
        return internal("last needs one argument");
      }
      return plainEmitted([
        exprEmitterScope.last(),
        callArguments([kid(args[0], undefined)]),
      ]);
    }
    if (name === "tryInt") {
      if (args.length !== 1) {
        return internal("tryInt needs one argument");
      }
      return plainEmitted([
        exprEmitterScope.tryInt(),
        callArguments([kid(args[0], undefined)]),
      ]);
    }
    if (name === "concat") {
      // A list literal with a spread prints as one array literal.
      if (args.length === 0) {
        return internal("concat needs an argument");
      }
      const parts = args.flatMap((arg): Doc[] =>
        arg.kind === "array"
          ? arg.elements.map((x) =>
            flush(kid(x, exprEmitterElementType(arg.type, 0)))
          )
          : [["...", at(kid(arg, undefined), PREC.member)]]
      );
      return emitted(bracketed("[", "]", parts, false), PREC.member, {
        huggable: true,
        bracket: true,
      });
    }
    if (name === "len") {
      if (args.length !== 1) {
        return internal("len needs one argument");
      }
      return plainEmitted([
        at(kid(args[0], undefined), PREC.member),
        ".length",
      ]);
    }
    if (name === "sort") {
      if (args.length !== 1 && args.length !== 2) {
        return internal("sort needs one or two arguments");
      }
      return plainEmitted([
        exprEmitterScope.sort(),
        callArguments([
          kid(args[0], items),
          ...(args.length === 2
            ? [exprEmitterCallback(args[1], kid, undefined)]
            : []),
        ]),
      ]);
    }
    return internal(`the builtin ${name} has no emission form`);
  }
  function exprEmitterStep(step: Step, mode: Mode): Doc {
    const value = exprEmitterKid(mode);
    if (step.kind === "bind") {
      const bound = isPrimitiveLiteral(step.value) &&
          exprEmitterNarrowsOnDeclaration(step.binding.type)
        ? plainEmitted([
          exprEmitterLiteral(step.value.value),
          " as ",
          typeDoc(exprEmitterScope, step.binding.type, ";"),
        ])
        : value(step.value, step.binding.type);
      // A curried closure lays out like a declaration of the module.
      return exprEmitterTempBind(step.binding.name, step.binding.type, bound);
    }
    // A statement that starts with `{` would parse as a block, so it gets parentheses.
    const statement = value(step.value, undefined);
    return [
      statement.brace ? ["(", statement.doc, ")"] : statement.doc,
      ";",
    ];
  }
  function exprEmitterNestedBlock(
    e: Extract<Expr, {
      kind: "block";
    }>,
    mode: Mode,
    expected: Type | undefined,
  ): Emitted {
    const slot = exprEmitterSlotOf(expected, e.type);
    if (e.steps.length === 0) {
      return exprEmitterKid(mode)(e.result, slot);
    }
    if (mode === "gen") {
      return exprEmitterYieldOf(
        exprEmitterGenCall(exprEmitterBlockStatements(e, true, slot)),
      );
    }
    return plainEmitted(
      calledBlock(exprEmitterBlockStatements(e, false, slot)),
    );
  }
  function exprEmitterYieldOf(effect: Emitted): Emitted {
    return emitted(
      ["yield* ", at(effect, PREC.conditional)],
      PREC.yield,
      undefined,
    );
  }
  function exprEmitterMatch(
    e: Extract<Expr, {
      kind: "match";
    }>,
    expected: Type | undefined,
  ): Emitted {
    const effectful = e.execution === "effect";
    const slot = exprEmitterSlotOf(expected, e.type);
    const subject = effectful
      ? exprEmitterInGen(e.subject, undefined)
      : exprEmitterPure(e.subject, undefined);
    function body(arm: Arm): Emitted {
      return effectful
        ? exprEmitterAsEffect(arm.body, slot)
        : exprEmitterFit(arm.body, slot, "pure");
    }
    const optionLike =
      e.arms.every((a) =>
        a.pattern.kind === "some" || a.pattern.kind === "none" ||
        a.pattern.kind === "wildcard"
      ) && e.arms.some((a) =>
        a.pattern.kind === "some" || a.pattern.kind === "none"
      );
    const result = optionLike
      ? exprEmitterOptionMatch(e.arms, subject, body)
      : exprEmitterSelectorMatch(e.arms, subject, e.subject.type, body);
    return effectful ? exprEmitterYieldOf(result) : result;
  }
  function exprEmitterOptionMatch(
    arms: readonly Arm[],
    subject: Emitted,
    body: (arm: Arm) => Emitted,
  ): Emitted {
    const option = exprEmitterScope.effect("Option");
    const none = arms.find((a) => a.pattern.kind === "none") ??
      arms.find((a) => a.pattern.kind === "wildcard");
    const some = arms.find((a) => a.pattern.kind === "some") ??
      arms.find((a) => a.pattern.kind === "wildcard");
    if (none === undefined || some === undefined) {
      return internal("an option match lacks an arm");
    }
    const someBinding = some.pattern.kind === "some"
      ? some.pattern.binding.name
      : "_";
    const handlers = bracketed("{", "}", [
      ["onNone: ", exprEmitterArrow("()", body(none), undefined)],
      [
        "onSome: ",
        exprEmitterArrow(`(${someBinding})`, body(some), undefined),
      ],
    ], true);
    return plainEmitted([
      `${option}.match`,
      callArguments([
        subject,
        emitted(handlers, PREC.member, { huggable: true }),
      ]),
    ]);
  }
  function exprEmitterSelectorMatch(
    arms: readonly Arm[],
    subject: Emitted,
    subjectType: Type,
    body: (arm: Arm) => Emitted,
  ): Emitted {
    const selector = exprEmitterScope.temp();
    function armDoc(arm: Arm): Doc {
      if (arm.pattern.kind === "some") {
        return internal(
          "a Some pattern in a match that is not an option match",
        );
      }
      const binding = patternBinding(arm.pattern);
      const inner = body(arm);
      if (binding === null) {
        return at(inner, PREC.conditional);
      }
      return [
        "(",
        exprEmitterArrow(`(${binding.name})`, inner, undefined),
        ")(",
        selector,
        ")",
      ];
    }
    // The chain is `test ? arm : test ? arm : last`. `deno fmt` prints the
    // nested conditionals of the else branch at the indentation of the first.
    // A last arm other than `_` has a test too, and the else branch throws, so
    // a value outside the type (from unsound host code) takes no arm.
    const final = arms.length - 1;
    if (final < 0) {
      return internal("a match has no arm");
    }
    // The last arm builds its body before its test, as the other arms do not.
    const finalDoc = armDoc(arms[final]);
    const finalWildcard = arms[final].pattern.kind === "wildcard";
    let last: Doc = finalWildcard
      ? finalDoc
      : [exprEmitterScope.unmatched(), "(", selector, ")"];
    let pairs: {
      readonly test: ArmTest;
      readonly arm: Doc;
    }[] = [];
    const firstIndex = finalWildcard ? final - 1 : final;
    const reversedArms = [...arms.slice(0, firstIndex + 1).entries()].reverse();
    for (const armEntry of reversedArms) {
      const i = armEntry[0];
      const arm = arms[i];
      const test = exprEmitterArmTest(arm.pattern, selector, subjectType);
      if (test === undefined) {
        // A wildcard before the last arm makes the later arms unreachable.
        last = armDoc(arm);
        pairs = [];
        continue;
      }
      pairs[pairs.length] = {
        test: test,
        arm: i === final ? finalDoc : armDoc(arm),
      };
    }
    pairs = pairs.reverse();
    const chain: Doc = pairs.length === 0 ? last : conditionalChain(
      pairs[0].test.first ?? pairs[0].test.doc,
      pairs.slice(1).map((pair) => pair.test),
      pairs.map((pair) => pair.arm),
      last,
      undefined,
    );
    // When the body of the selector moves down, `deno fmt` also indents the
    // arguments of the call by one more level.
    const bodyGroup: GroupId = {};
    // A binding arm or a union match reads the narrowed selector, so the
    // parameter has the type of the subject: a narrowed block constant would
    // make non-matching branches or bindings `never`.
    const parameter: Doc =
      exprEmitterScope.resolve(subjectType).kind === "union"
        ? bracketed("(", ")", [
          property(selector, typeDoc(exprEmitterScope, subjectType, undefined)),
        ], false)
        : `(${selector})`;
    const callee = exprEmitterArrow(
      parameter,
      emitted(chain, PREC.conditional, undefined),
      bodyGroup,
    );
    const args = callArguments([subject]);
    return plainEmitted([
      "(",
      callee,
      ")",
      ifBroke(bodyGroup, indent(args), args),
    ]);
  }
  function exprEmitterArmTest(
    pattern: Pattern,
    selector: string,
    subject: Type,
  ): ArmTest | undefined {
    if (pattern.kind === "wildcard") {
      return undefined;
    }
    if (pattern.kind === "literal") {
      return armEquality(selector, exprEmitterLiteral(pattern.value));
    }
    if (pattern.kind === "duration") {
      return armEquality(selector, exprEmitterLiteral(pattern.millis));
    }
    if (pattern.kind === "error") {
      if (pattern.error === SCHEMA_ISSUE_ID) {
        return armEquality(
          `${exprEmitterScope.effect("SchemaIssue")}.isIssue(${selector})`,
          "true",
        );
      }
      return armEquality(
        `${selector}._tag`,
        JSON.stringify(errorTag(pattern.error)),
      );
    }
    if (pattern.kind === "nominal") {
      return armEquality(
        `${selector}._tag`,
        JSON.stringify(tokenOfId(pattern.nominal)),
      );
    }
    if (pattern.kind === "tag") {
      const left = `${selector}.${pattern.field}`;
      const right = JSON.stringify(pattern.value);
      if (exprEmitterRecordMemberLacksField(subject, pattern.field)) {
        const guard = `${JSON.stringify(pattern.field)} in ${selector} &&`;
        return {
          doc: guardedArmEquality(guard, left, right, 2),
          first: guardedArmEquality(guard, left, right, 1),
          split: undefined,
          lead: undefined,
        };
      }
      return armEquality(left, right);
    }
    if (pattern.kind === "none" || pattern.kind === "some") {
      return internal(
        "an option pattern in a match that is not an option match",
      );
    }
  }
  function exprEmitterRecordMemberLacksField(
    type: Type,
    field: string,
  ): boolean {
    const resolved = exprEmitterScope.resolve(type);
    if (resolved.kind === "union") {
      return resolved.members.some((m) =>
        exprEmitterRecordMemberLacksField(m, field)
      );
    }
    return resolved.kind === "record" &&
      !resolved.fields.some((f) => f.name === field);
  }
  function exprEmitterEffectNode(e: Expr, expected: Type | undefined): Emitted {
    if (e.execution === "pure") {
      const effect = exprEmitterScope.effect("Effect");
      return plainEmitted([
        `${effect}.succeed`,
        callArguments([exprEmitterFit(e, expected, "pure")]),
      ]);
    }
    if (
      exprEmitterIsLeaf(e) && exprEmitterLiftPlan(e, expected) === undefined &&
      exprEmitterSealedCastDoc(e, expected) === undefined
    ) {
      return exprEmitterLeafEffect(e, false, expected);
    }
    if (e.kind === "block" && e.steps.length > 0) {
      return exprEmitterGenCall(exprEmitterBlockStatements(e, true, expected));
    }
    return exprEmitterGenCall([exprEmitterReturnStatement(e, expected, "gen")]);
  }
  function exprEmitterIsLeaf(e: Expr): boolean {
    if (e.kind === "call") {
      return exprEmitterIsEffectfulFunction(e.callee.type);
    }
    return isLeafExpr(e);
  }
  function exprEmitterEvaluatedChildren(e: Expr): Expr[] {
    return e.kind === "call" && e.callee.kind === "reference" &&
        knownBuiltinInstanceName(e.callee.target) !== undefined
      ? [...e.arguments]
      : evaluatedChildren(e);
  }
  function exprEmitterExpectedChildren(
    e: Expr,
    outerExpected: Type | undefined,
  ): (Type | undefined)[] {
    if (e.kind === "call") {
      return e.callee.kind === "reference" &&
          knownBuiltinInstanceName(e.callee.target) !== undefined
        ? (exprEmitterFunctionTypeOf(e.callee.type)?.parameters ?? [])
          .map((type, i) => i === 0 ? exprEmitterItemsType(e) ?? type : type)
        : [
          undefined,
          ...exprEmitterCallParameterTypes(e.callee.type),
        ];
    }
    if (e.kind === "perform") {
      const service = exprEmitterScope.typeLevelDeclaration(
        serviceOfCapability(e.capability),
      );
      if (service?.kind !== "service") {
        return [];
      }
      const method = service.methods.find((m) => m.id === e.capability);
      return method === undefined ? [] : [...method.type.parameters];
    }
    if (e.kind === "make-ref") {
      const ref = exprEmitterScope.resolve(outerExpected ?? e.type);
      return ref.kind === "ref" ? [ref.element] : [];
    }
    if (e.kind === "set-ref") {
      const ref = exprEmitterScope.resolve(e.ref.type);
      return ref.kind === "ref" ? [undefined, ref.element] : [];
    }
    if (e.kind === "update-ref") {
      const ref = exprEmitterScope.resolve(e.ref.type);
      if (ref.kind !== "ref") {
        return [];
      }
      const transform = exprEmitterFunctionTypeOf(e.transform.type);
      if (transform === undefined) {
        return [];
      }
      return [undefined, { ...transform, result: ref.element }];
    }
    if (e.kind === "schema-make") {
      const schemaType = exprEmitterScope.resolve(e.schema.type);
      return schemaType.kind === "schema"
        ? [undefined, schemaType.makeInput ?? schemaType.decoded]
        : [];
    }
    if (e.kind === "schema-encode") {
      const schemaType = exprEmitterScope.resolve(e.schema.type);
      return schemaType.kind === "schema"
        ? [undefined, schemaType.decoded]
        : [];
    }
    return [];
  }
  function exprEmitterIsTrivial(e: Expr): boolean {
    if (
      e.kind === "literal" || e.kind === "reference" ||
      e.kind === "none" || e.kind === "closure"
    ) {
      return true;
    }
    if (e.kind === "record" || e.kind === "error") {
      return e.fields.every((f) => exprEmitterIsTrivial(f.value));
    }
    if (e.kind === "update") {
      return exprEmitterIsTrivial(e.record) &&
        e.fields.every((f) => exprEmitterIsTrivial(f.value));
    }
    if (e.kind === "array" || e.kind === "tuple") {
      return e.elements.every((x) => exprEmitterIsTrivial(x));
    }
    if (e.kind === "get") {
      return exprEmitterIsTrivial(e.record);
    }
    if (
      e.kind === "nominal" || e.kind === "declassify" || e.kind === "some"
    ) {
      return exprEmitterIsTrivial(e.value);
    }
    return false;
  }
  function exprEmitterLeafEffect(
    e: Expr,
    yielded: boolean,
    outerExpected: Type | undefined,
  ): Emitted {
    const children = exprEmitterEvaluatedChildren(e);
    let last = -1;
    for (const childEntry of children.entries()) {
      const i = childEntry[0];
      const c = childEntry[1];
      if (c.execution === "effect") {
        last = i;
      }
    }
    if (e.kind === "call" && e.callee.kind === "reference") {
      const builtin = knownBuiltinInstanceName(e.callee.target);
      if (
        builtin === "filter" && children.length === 2 &&
        !exprEmitterIsTrivial(children[0]) && !exprEmitterIsTrivial(children[1])
      ) {
        last = Math.max(last, 0);
      } else if (
        builtin === "fold" && children.length === 3 &&
        !exprEmitterIsTrivial(children[1]) && !exprEmitterIsTrivial(children[2])
      ) {
        last = Math.max(last, 1);
      }
    }
    const expected = exprEmitterExpectedChildren(e, outerExpected);
    if (last < 0) {
      const leaf = exprEmitterLeaf(
        e,
        children.map((c, i) => exprEmitterFit(c, expected[i], "pure")),
        outerExpected,
      );
      return yielded ? exprEmitterYieldOf(leaf) : leaf;
    }
    const statements: Doc[] = [];
    const emittedChildren: Emitted[] = children.map((child, i) => {
      if (
        i > last || (child.execution === "pure" && exprEmitterIsTrivial(child))
      ) {
        return exprEmitterFit(child, expected[i], "pure");
      }
      const name = exprEmitterScope.temp();
      const want = expected[i];
      statements[statements.length] = exprEmitterTempBind(
        name,
        want ?? child.type,
        exprEmitterFit(child, want, "gen"),
      );
      return plainEmitted(name);
    });
    statements[statements.length] = [
      "return ",
      free(
        exprEmitterYieldOf(exprEmitterLeaf(e, emittedChildren, outerExpected)),
      ),
      ";",
    ];
    const gen = exprEmitterGenCall(statements);
    return yielded ? exprEmitterYieldOf(gen) : gen;
  }
  function exprEmitterLeaf(
    e: Expr,
    children: readonly Emitted[],
    expected: Type | undefined,
  ): Emitted {
    const effect = exprEmitterScope.effect("Effect");
    if (e.kind !== "call" && !isLeafExpr(e)) {
      return internal(`${e.kind} is not a leaf`);
    }
    if (e.kind === "call") {
      if (e.callee.kind === "reference") {
        const builtin = knownBuiltinInstanceName(e.callee.target);
        if (builtin !== undefined) {
          if (
            builtin === "div" || builtin === "trunc" || builtin === "floor" ||
            builtin === "round" || builtin === "ceil" || builtin === "text" ||
            builtin === "len" || builtin === "at" || builtin === "get" ||
            builtin === "first" || builtin === "last" ||
            builtin === "tryInt" || builtin === "sort" ||
            builtin === "concat"
          ) {
            // A pure builtin is not a leaf: `builtinCall` prints it.
            return internal(`the builtin ${builtin} is not an effect leaf`);
          }
          const counts: Record<typeof builtin, readonly number[]> = {
            all: [1, 2],
            traverse: [2, 3],
            map: [2],
            filter: [2],
            filterMap: [2, 3],
            fold: [3],
            reduce1: [2],
          };
          if (!counts[builtin].includes(children.length)) {
            return internal(`${builtin} has an invalid argument count`);
          }
          const first = children[0];
          const second = children[1];
          const third = children[2];
          if (builtin === "filterMap") {
            return plainEmitted([
              exprEmitterScope.filterMapEffect(),
              callArguments(
                third === undefined ? [first, second] : [first, second, third],
              ),
            ]);
          }
          if (builtin === "reduce1") {
            return plainEmitted([
              exprEmitterScope.reduce1Effect(),
              callArguments([first, second]),
            ]);
          }
          if (builtin === "filter") {
            // Effect 4 has only the curried form for an effectful
            // predicate. Its element type is not inferable, so name it.
            const fn = exprEmitterFunctionTypeOf(e.callee.type);
            const items = fn && exprEmitterScope.resolve(fn.parameters[0]);
            if (fn === undefined || items?.kind !== "array") {
              return internal("filter has no array parameter");
            }
            return plainEmitted(
              member(effect, "filter", [
                typeArguments([
                  typeDoc(exprEmitterScope, items.element, undefined),
                  ...channelTypeArguments(exprEmitterScope, fn.effects),
                ]),
                callArguments([second]),
                callArguments([first]),
              ]),
            );
          }
          if (builtin === "fold") {
            // The source evaluates the initial value at the call, which
            // runs at once. Effectful children are already bound to
            // temporaries, so the thunk only wraps a pure expression.
            const initial = emitted(
              exprEmitterArrow("()", second, undefined),
              PREC.yield,
              { huggable: true },
            );
            return plainEmitted(
              member(effect, "reduce", callArguments([first, initial, third])),
            );
          }
          if (builtin === "all") {
            return plainEmitted([
              `${effect}.all(`,
              free(first),
              ...(second === undefined ? [] : [", ", free(second)]),
              ")",
            ]);
          }
          if (builtin === "map" || builtin === "traverse") {
            if (third === undefined) {
              return plainEmitted(
                member(effect, "forEach", callArguments([first, second])),
              );
            }
            const head = [
              `${effect}.forEach(`,
              free(first),
              ", ",
              free(second),
            ];
            // The checker allows only a record literal for the options. `deno
            // fmt` keeps it beside the arrow when the line through `{` fits.
            // Else it puts each argument on a line of its own.
            return plainEmitted(
              ifFits(
                [...head, ", {"],
                [...head, ", ", free(third), ")"],
                member(
                  effect,
                  "forEach",
                  callArguments([first, second, third]),
                ),
              ),
            );
          }
        }
      }
      return plainEmitted([
        at(children[0], PREC.member),
        callArguments(children.slice(1)),
      ]);
    }
    if (e.kind === "perform") {
      const service = exprEmitterScope.nameOf(
        serviceOfCapability(e.capability),
      );
      const parameter = exprEmitterScope.serviceParameter();
      const call = plainEmitted([
        parameter,
        ".",
        methodOfCapability(e.capability),
        callArguments(children),
      ]);
      const bodyGroup: GroupId = {};
      const arrow = emitted(
        exprEmitterArrow(`(${parameter})`, call, bodyGroup),
        PREC.yield,
        { huggable: true, bodyGroup: bodyGroup },
      );
      const use = plainEmitted(member(service, "use", callArguments([arrow])));
      const declaration = exprEmitterScope.typeLevelDeclaration(
        serviceOfCapability(e.capability),
      );
      const declared = declaration?.kind === "service"
        ? declaration.methods.find((m) => m.id === e.capability)
        : undefined;
      const checked = declared === undefined
        ? undefined
        : serviceResultCheck(exprEmitterScope, declared.type.result);
      const errorChecked = declared === undefined
        ? undefined
        : serviceErrorCheck(
          exprEmitterScope,
          declared.type.effects.failures,
        );
      const result = declared === undefined
        ? undefined
        : exprEmitterScope.resolve(declared.type.result);
      // A result stream has its own failure channel.
      const streamErrorChecked = result?.kind === "stream"
        ? serviceErrorCheck(exprEmitterScope, result.effects.failures)
        : undefined;
      if (
        checked === undefined && errorChecked === undefined &&
        streamErrorChecked === undefined
      ) {
        return use;
      }
      const effect = exprEmitterScope.effect("Effect");
      let wrapped = use;
      if (checked !== undefined) {
        const check = exprEmitterScope.serviceCheck(e.capability, checked.type);
        if (!checked.stream) {
          wrapped = plainEmitted(
            member(
              effect,
              "map",
              callArguments([wrapped, plainEmitted(check)]),
            ),
          );
        } else {
          // The data-last `Stream.map(check)` checks each element of the result stream.
          const mapper = plainEmitted(
            member(
              exprEmitterScope.effect("Stream"),
              "map",
              callArguments([plainEmitted(check)]),
            ),
          );
          wrapped = plainEmitted(
            member(effect, "map", callArguments([wrapped, mapper])),
          );
        }
      }
      if (streamErrorChecked !== undefined) {
        const streamErrorCheck = exprEmitterScope.serviceErrorCheck(
          e.capability,
          streamErrorChecked,
          "stream-error",
        );
        const mapper = plainEmitted(
          member(
            exprEmitterScope.effect("Stream"),
            "mapError",
            callArguments([plainEmitted(streamErrorCheck)]),
          ),
        );
        wrapped = plainEmitted(
          member(effect, "map", callArguments([wrapped, mapper])),
        );
      }
      if (errorChecked !== undefined) {
        const errorCheck = exprEmitterScope.serviceErrorCheck(
          e.capability,
          errorChecked,
          "error",
        );
        wrapped = plainEmitted(
          member(
            effect,
            "mapError",
            callArguments([wrapped, plainEmitted(errorCheck)]),
          ),
        );
      }
      return wrapped;
    }
    if (
      e.kind === "schema-make" || e.kind === "schema-decode" ||
      e.kind === "schema-encode"
    ) {
      return schemaLeaf(exprEmitterSelf, e, children);
    }
    if (
      e.kind === "retry" || e.kind === "retry-with-schedule" ||
      e.kind === "timeout" || e.kind === "repeat" || e.kind === "sleep" ||
      e.kind === "now" || e.kind === "log" || e.kind === "random" ||
      e.kind === "random-int" || e.kind === "uninterruptible" ||
      e.kind === "run"
    ) {
      return effectLeaf(exprEmitterSelf, e, children);
    }
    if (e.kind === "fork-scoped" || e.kind === "with-resource") {
      return scopeLeaf(exprEmitterSelf, e, children);
    }
    if (e.kind === "catch") {
      return exprEmitterCatchEffect(e, expected);
    }
    if (e.kind === "ensure") {
      return exprEmitterEnsureEffect(e, expected);
    }
    if (e.kind === "update-ref") {
      return plainEmitted(
        exprEmitterModuleCall(
          exprEmitterIsEffectfulFunction(e.transform.type)
            ? UPDATE_REF_EFFECT
            : LEAF_CALLS["update-ref"],
          callArguments(children),
        ),
      );
    }
    // The remaining leaf kinds call a function on their children. A kind
    // that has neither a case above nor a row in LEAF_CALLS fails to
    // compile here.
    return plainEmitted(
      exprEmitterModuleCall(LEAF_CALLS[e.kind], callArguments(children)),
    );
  }
  function exprEmitterSuspended(
    job: Expr,
    hoisted: Emitted | undefined,
  ): Emitted {
    const effect = exprEmitterScope.effect("Effect");
    const from = exprEmitterFunctionTypeOf(job.type);
    const pureJob = from !== undefined && from.execution === "pure";
    let value: Emitted;
    if (hoisted !== undefined) {
      value = pureJob ? exprEmitterLift(from, hoisted) : hoisted;
    } else if (pureJob) {
      value = exprEmitterFit(job, { ...from, execution: "effect" }, "pure");
    } else {
      value = exprEmitterPure(job, undefined);
    }
    return plainEmitted([`${effect}.suspend`, callArguments([value])]);
  }
  function exprEmitterHandlerEntry(
    key: string,
    parameters: string,
    body: Emitted,
  ): Doc {
    const arrow = exprEmitterArrow(parameters, body, undefined);
    if (body.chain !== undefined || body.brace) {
      return [key, ": ", arrow];
    }
    return alt([
      [key, ": ", arrow],
      [key, ": ", parameters, " =>", indent([hard, flush(body)])],
      [key, ":", indent([hard, arrow])],
    ]);
  }
  function exprEmitterEnsureEffect(
    e: Extract<Expr, {
      kind: "ensure";
    }>,
    expected: Type | undefined,
  ): Emitted {
    const effect = exprEmitterScope.effect("Effect");
    const body = exprEmitterProtectedEffect(e.body, expected ?? e.type);
    if (e.finalizer.parameters.length === 0) {
      return plainEmitted([
        `${effect}.ensuring`,
        callArguments([
          body,
          exprEmitterProtectedEffect(e.finalizer.body, undefined),
        ]),
      ]);
    }
    const exit = exprEmitterScope.temp();
    const call = plainEmitted([
      at(exprEmitterClosure(e.finalizer, true, true, undefined), PREC.member),
      callArguments([
        plainEmitted(`${exprEmitterScope.outcome().make}(${exit})`),
      ]),
    ]);
    return plainEmitted([
      `${effect}.onExit`,
      callArguments([
        body,
        exprEmitterArrowEmitted(`(${exit})`, {
          kind: "expr",
          body: call,
        }),
      ]),
    ]);
  }
  function exprEmitterCatchEffect(
    e: Extract<Expr, {
      kind: "catch";
    }>,
    expected: Type | undefined,
  ): Emitted {
    const slot = expected ?? e.type;
    const effect = exprEmitterScope.effect("Effect");
    const defect = e.defect === undefined
      ? []
      : [exprEmitterDefectRecovery(e.defect, slot)];
    if (e.handlers.length === 0 && e.defect !== undefined) {
      return plainEmitted([
        at(exprEmitterProtectedEffect(e.body, slot), PREC.member),
        ".pipe",
        callArguments(defect),
      ]);
    }
    const issueHandler = e.handlers.find((h) => h.error === SCHEMA_ISSUE_ID);
    const tagged = e.handlers.filter((h) => h.error !== SCHEMA_ISSUE_ID);
    const handlers = tagged.map((h: Handler) =>
      exprEmitterHandlerEntry(
        JSON.stringify(errorTag(h.error)),
        `(${h.binding.name})`,
        exprEmitterAsEffect(h.body, slot),
      )
    );
    const table = emitted(bracketed("{", "}", handlers, true), PREC.member, {
      huggable: true,
    });
    const catchTags = plainEmitted([
      `${effect}.catchTags`,
      callArguments([table]),
    ]);
    const rest = issueHandler === undefined || tagged.length === 0
      ? ""
      : exprEmitterScope.temp();
    const predicate = issueHandler === undefined ? "" : exprEmitterScope.temp();
    const recovery = issueHandler === undefined ? catchTags : plainEmitted([
      `${effect}.catchIf`,
      callArguments([
        plainEmitted(
          `(${predicate}): ${predicate} is typeof ${predicate} & ${
            exprEmitterScope.effect("SchemaIssue")
          }.Issue => ${
            exprEmitterScope.effect("SchemaIssue")
          }.isIssue(${predicate})`,
        ),
        exprEmitterArrowEmitted(`(${issueHandler.binding.name})`, {
          kind: "expr",
          body: exprEmitterAsEffect(issueHandler.body, slot),
        }),
        ...(tagged.length === 0 ? [] : [
          exprEmitterArrowEmitted(`(${rest})`, {
            kind: "expr",
            body: plainEmitted([
              `${effect}.fail(${rest}).pipe`,
              callArguments([catchTags]),
            ]),
          }),
        ]),
      ]),
    ]);
    return plainEmitted([
      at(exprEmitterProtectedEffect(e.body, slot), PREC.member),
      ".pipe",
      callArguments([recovery, ...defect]),
    ]);
  }
  function exprEmitterDefectRecovery(
    h: DefectHandler,
    expected: Type | undefined,
  ): Emitted {
    const d = exprEmitterScope.temp();
    return plainEmitted([
      `${exprEmitterScope.effect("Effect")}.catchDefect`,
      callArguments([
        exprEmitterArrowEmitted(`(${d})`, {
          kind: "block",
          statements: [
            `const ${h.binding.name} = { message: ${defectMessage(d)} };`,
            ["return ", flush(exprEmitterAsEffect(h.body, expected)), ";"],
          ],
        }),
      ]),
    ]);
  }
  const exprEmitterSelf: ExprEmitter = {
    scope: exprEmitterScope,
    pure: exprEmitterPure,
    asEffect: exprEmitterAsEffect,
    blockStatements: exprEmitterBlockStatements,
    arrow: exprEmitterArrow,
    arrowBlock: exprEmitterArrowBlock,
    arrowOf: exprEmitterArrowOf,
    conditional: exprEmitterConditionalOf,
    called: calledDoc,
    arrowDeclaration: exprEmitterArrowDeclaration,
    binding: exprEmitterBinding,
    functionTypeOf: exprEmitterFunctionTypeOf,
    fit: exprEmitterFit,
    adaptedInput: exprEmitterAdaptedInput,
    objectLiteral: exprEmitterObjectLiteral,
    closure: (e, annotate, forceEffect) =>
      exprEmitterClosure(e, annotate, forceEffect, undefined),
    effectCallback: exprEmitterEffectCallback,
    suspended: exprEmitterSuspended,
  };
  return exprEmitterSelf;
}
