// The printed-expression values that `expr.ts` and the builtin families share:
// the precedence levels, `Emitted` with its chain types, and the helpers that
// build and combine them.
import type { Expr, Span, Type } from "../ir.ts";
import {
  alt,
  type Doc,
  group,
  type GroupId,
  hard,
  hasHardLine,
  type Hug,
  ifBreak,
  ifBroke,
  ifFits,
  indent,
  join,
  line,
  soft,
  spansLines,
} from "./doc.ts";
/** Precedence levels of the printed expressions. A larger number binds tighter. */
export const PREC = {
  yield: 0,
  conditional: 1,
  or: 2,
  and: 3,
  equality: 4,
  relational: 5,
  additive: 6,
  multiplicative: 7,
  member: 10,
} as const;
/** The parameter list of one arrow of a chain, with the source span of that arrow. */
export type ChainHead = {
  readonly doc: Doc;
  /** The head with one parameter for each line. A head without that layout holds `doc`. */
  readonly broken: Doc;
  readonly span: Span | undefined;
};
/** The body at the end of an arrow chain. */
export type ChainTail = {
  readonly kind: "expr";
  readonly body: Emitted;
} | {
  readonly kind: "block";
  readonly statements: readonly Doc[];
};
/**
 * An arrow function, seen as a chain of arrows: `(a) => (b) => body` has two
 * heads. `deno fmt` lays out a chain as a unit, so the printer needs the parts.
 */
export type Chain = {
  readonly heads: readonly ChainHead[];
  readonly tail: ChainTail;
  /** The text after the tail, such as the arguments of a chain that is called at once. */
  readonly after?: Doc;
};
/** A printed expression with the facts that its parent needs. */
export type Emitted = {
  readonly doc: Doc;
  readonly prec: number;
  /** The text starts with `{`, so a statement or an arrow body needs parentheses. */
  readonly brace: boolean;
  /** An array or tuple literal: an arrow body stays on the line of the arrow. */
  readonly bracket?: true;
  /** A function or object literal that a call can print after the other arguments. */
  readonly huggable: boolean;
  /** Present when the expression is an arrow function. */
  readonly chain?: Chain;
  /**
   * Present when the expression calls an arrow chain at once, as
   * `((a) => (b) => body)(x)`. The first head holds the `(`, and `after` holds
   * the call. A declaration lays it out as a chain.
   */
  readonly called?: Chain;
  /** Present when the expression is a binary operation. A larger run can take its operands. */
  readonly run?: Run;
  /** Present when the expression is an arrow with an expression body. Names the group of the body. */
  readonly bodyGroup?: GroupId;
  /** Present when the expression is a conditional. A conditional in its else branch joins it. */
  readonly condChain?: CondChain;
  /**
   * The doc for a position that starts on a line of its own at the indentation
   * of the expression, as the body of an arrow or an array element. Present
   * only when it differs from `doc`.
   */
  readonly flush?: Doc;
  /**
   * The doc for the value of a binding, which can break before its dot, as
   * `= Option\n  .some<T>([x]);`. Present only when it differs from `doc`.
   */
  readonly assigned?: Doc;
};
export type Precedence = number;
export type EmittedFlags = {
  readonly brace?: boolean;
  readonly bracket?: true;
  readonly huggable?: boolean;
  readonly chain?: Chain;
  readonly called?: Chain;
  readonly run?: Run;
  readonly flush?: Doc;
  readonly bodyGroup?: GroupId;
  readonly condChain?: CondChain;
};
export function emitted(
  doc: Doc,
  requestedPrecedence: Precedence | undefined,
  requestedFlags: EmittedFlags | undefined,
): Emitted {
  const prec = requestedPrecedence ?? PREC.member;
  const flags = requestedFlags ?? {};
  return {
    ...flags,
    doc: doc,
    prec: prec,
    brace: flags.brace ?? false,
    huggable: flags.huggable ?? false,
  };
}
/** A printed expression with the default precedence and no flags. */
export function plainEmitted(doc: Doc): Emitted {
  return emitted(doc, undefined, undefined);
}
/** The doc of `e` as the value of a binding. */
export function assigned(e: Emitted): Doc {
  return e.assigned ?? e.doc;
}
/** The doc of `e` for a position that starts on a line of its own. */
export function flush(e: Emitted): Doc {
  return e.flush ?? e.doc;
}
/**
 * A chain `t0 ? a0 : t1 ? a1 : last`. `deno fmt` prints every `?` and `:` of
 * the chain at one indentation level.
 */
export type CondChain = {
  readonly tests: readonly Emitted[];
  readonly arms: readonly Doc[];
  readonly last: Doc;
  /** The span of the conditional that starts at `tests[j + 1]`, for each `j`. */
  readonly nested: readonly Span[];
  /** The span of the whole chain. Set when the conditional is tagged. */
  readonly self: Span | undefined;
};
/**
 * A chain of binary operations of one precedence level, such as
 * `a && b && c`. `deno fmt` flattens it and puts the operator at the end of
 * the line. It breaks after an operator only where the next operand does not
 * fit. A break indents the lines after the first by one level, except for an
 * arrow body and an array element.
 */
export type Run = {
  readonly operands: readonly Doc[];
  /** `operators[i]` stands between `operands[i]` and `operands[i + 1]`. */
  readonly operators: readonly string[];
  /**
   * The spans of the operations inside the chain: `inner[j]` covers the
   * operands `0` to `j + 1`. The span of the whole chain is `top`.
   */
  readonly inner: readonly Span[];
  readonly top: Span | undefined;
  /**
   * True when the first operand is a run of a higher precedence that has no
   * parentheses. `deno fmt` indents its second line one level deeper than the
   * lines after the first of this run.
   */
  readonly firstNested: boolean;
};
/** The doc of `e`, in parentheses when `e` binds weaker than `min`. */
export function at(e: Emitted, min: Precedence): Doc {
  return e.prec < min ? ["(", e.doc, ")"] : e.doc;
}
/** The doc in a position that needs no parentheses. It adds none, and braces get no special case. */
export function free(e: Emitted): Doc {
  return e.doc;
}
/**
 * The head of `d`: the text up to the opening bracket of its last part, as
 * `Option.some<Pair>(` or `[`. Undefined when `d` has no such bracket. A
 * parenthesized expression has the head of the expression inside it, as
 * `(yield* g(`. A call whose last argument ends with a block has the head up
 * to the `{`, as `(() => {`. An arrow, a call of a parenthesized arrow, and a
 * member access that can break before its dot, have no head.
 */
export function headOf(d: Doc): Doc | undefined {
  if (typeof d === "string") return undefined;
  if (Array.isArray(d)) {
    if (d[0] === "(") {
      // `(e)` from `at`, or `(arrow)(arguments)` from a lifted binding.
      const inner = d.length === 3 ? headOf(d[1]) : undefined;
      return inner === undefined ? undefined : ["(", inner];
    }
    const last = d.findLastIndex((part) => part !== "");
    if (last < 0) return undefined;
    const before = d.slice(0, last);
    // A call whose last argument ends with a block, as `(() => {` or
    // `Effect.gen(function* () {`, has the head up to the `{`.
    const block = before.at(-1);
    if (Array.isArray(block) && block[0] === "{") {
      return [...before.slice(0, -1), "{"];
    }
    const head = headOf(d[last]);
    return head === undefined ? undefined : [...before, head];
  }
  if (!("k" in d)) return undefined;
  if (d.k === "span" || d.k === "mark") return headOf(d.d);
  if (d.k !== "group" && d.k !== "alt") return undefined;
  const text = firstText(d) ?? "";
  const open = text.slice(0, 1);
  return open === "(" || open === "[" || open === "{" ? open : undefined;
}
/**
 * `d` with the group of the bracket where `headOf` ends forced to break, as
 * `Effect.succeed(` with its argument on the next line. `d` itself when that
 * bracket is not a group, or when `d` is in parentheses. No arrow body in the
 * tests or the fixtures is in parentheses.
 */
export function openedHead(d: Doc): Doc {
  if (typeof d === "string") return d;
  if (Array.isArray(d)) {
    const last = d.findLastIndex((part) => part !== "");
    return d.map((part, i) => i === last ? openedHead(part) : part);
  }
  if (!("k" in d)) return d;
  if (d.k === "span" || d.k === "mark") return { ...d, d: openedHead(d.d) };
  return d.k === "group" ? { ...d, brk: true } : d;
}
/** The first text of `d`. */
function firstText(d: Doc): string | undefined {
  if (typeof d === "string") return d === "" ? undefined : d;
  if (Array.isArray(d)) {
    for (const part of d) {
      const text = firstText(part);
      if (text !== undefined) return text;
    }
    return undefined;
  }
  if (!("k" in d)) return undefined;
  if (d.k === "span" || d.k === "mark" || d.k === "group") {
    return firstText(d.d);
  }
  return d.k === "alt" ? firstText(d.options[0]) : undefined;
}
/**
 * The parameter list and the body of `e` when it is an arrow whose body can
 * move below `=>`. Undefined for another expression and for an array body.
 */
export function arrowParts(e: Emitted): Hug | undefined {
  const tail = e.chain?.tail;
  return e.chain === undefined || e.bodyGroup === undefined ||
      tail?.kind !== "expr" || tail.body.bracket
    ? undefined
    : { arrow: e.chain.heads[0].doc, body: flush(tail.body) };
}
/**
 * The arrow that the call `d` prints in place as its last argument, as
 * `(x) => body` in `g((x) => body)`. A called lifted arrow, as
 * `(arrow)(arguments)`, prints no arrow in place.
 */
export function huggedArrow(d: Doc): Hug | undefined {
  if (typeof d === "string") return undefined;
  if (Array.isArray(d)) {
    if (d[0] === "(") return undefined;
    const last = d.findLast((part) => part !== "");
    return last === undefined ? undefined : huggedArrow(last);
  }
  if (!("k" in d)) return undefined;
  if (d.k === "span" || d.k === "mark") return huggedArrow(d.d);
  return d.k === "alt" ? d.hug : undefined;
}
/** Call arguments: one line, or the last function or object printed in place, or one for each line. */
export function callArguments(args: readonly Emitted[]): Doc {
  if (args.length === 0) {
    return "()";
  }
  const docs = args.map(free);
  function expanded(brk: boolean): Doc {
    return group(
      [
        "(",
        indent([soft, join([",", line], docs)]),
        ifBreak(",", undefined),
        soft,
        ")",
      ],
      brk,
      undefined,
    );
  }
  const last = args[args.length - 1];
  const others = args.slice(0, -1);
  // An argument that spans lines puts each argument on a line of its own,
  // unless it is the last argument and the call prints it in place.
  if (
    !last.huggable || others.some((o) => o.huggable || spansLines(o.doc))
  ) {
    return expanded(spansLines(docs));
  }
  const head = others.flatMap((o) => [free(o), ", "]);
  const lastDoc = free(last);
  // A chain stays on the line of the call only when its heads fit there. Else
  // the arguments break, and each head gets a line of its own.
  if (last.chain !== undefined && last.chain.heads.length > 1) {
    return alt([["(", ...head, lastDoc, ")"], expanded(true)]);
  }
  // With two or more arguments, an expression body without a hard line does not
  // move below the arrow: each argument gets a line of its own. `deno fmt`
  // keeps that layout, and it also keeps some bodies beside the call.
  if (
    others.length > 0 && last.chain !== undefined &&
    last.chain.tail.kind === "expr" && !hasHardLine(lastDoc)
  ) {
    return alt([["(", ...head, lastDoc, ")"], expanded(true)]);
  }
  // When the body of the last arrow moves down, `)` moves down with it. With
  // two or more arguments, `deno fmt` keeps `)` after the body.
  const close: Doc = last.bodyGroup === undefined || others.length > 0
    ? ")"
    : [ifBroke(last.bodyGroup, hard, undefined), ")"];
  const hugged: Doc = {
    k: "alt",
    options: [
      ["(", ...head, lastDoc, close],
      ["(", ...head, group(lastDoc, true, undefined), close],
      expanded(true),
    ],
    hug: arrowParts(last),
  };
  // With two or more arguments, `deno fmt` keeps the last arrow on the line of
  // the call only when the line through the head of its body fits there.
  const tail = last.chain?.tail;
  const bodyHead = others.length > 0 && last.bodyGroup !== undefined &&
      tail?.kind === "expr"
    ? headOf(flush(tail.body))
    : undefined;
  return last.chain === undefined || bodyHead === undefined ? hugged : ifFits(
    ["(", ...head, last.chain.heads[0].doc, " => ", bodyHead],
    hugged,
    expanded(true),
  );
}
/** The options argument `{ concurrency: n }`, or no argument when the program sets no limit. */
export function concurrencyArguments(
  limit: Concurrency | undefined,
): Emitted[] {
  return limit === undefined ? [] : [
    emitted(
      `{ concurrency: ${limit === "unbounded" ? '"unbounded"' : limit} }`,
      undefined,
      undefined,
    ),
  ];
}
export type Concurrency = number | "unbounded";
export type Mode = "pure" | "gen";
export type Kid = (e: Expr, expected: Type | undefined) => Emitted;
