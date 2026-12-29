// The emitter-owned context of the builtin families. The families use this
// context and never import `expr.ts`.
import type { Expr, FunctionType, Type } from "../../ir.ts";
import type { Doc, GroupId } from "../doc.ts";
import type { ChainTail, Emitted } from "../emitted.ts";
import type { ExprScope } from "../module_state.ts";
/**
 * The operations that the builtin families use from the expression emitter.
 * The emitter owns the printing of child nodes and the naming state.
 */
export type ExprCore = {
  readonly scope: ExprScope;
  readonly pure: (e: Expr, expected: Type | undefined) => Emitted;
  readonly effectCallback: (arg: Expr) => Emitted;
  readonly arrow: (
    parameters: Doc,
    body: Emitted,
    bodyGroup: GroupId | undefined,
  ) => Doc;
  readonly arrowOf: (items: readonly Doc[], tail: ChainTail) => Emitted;
  readonly conditional: (
    test: Emitted,
    consequent: Emitted,
    alternate: Emitted,
  ) => Emitted;
  readonly called: (callee: Emitted, args: Doc) => Doc;
  readonly adaptedInput: (
    input: Emitted,
    type: Type,
    direction: "decoded" | "encoded" | "make",
  ) => Emitted;
  readonly suspended: (job: Expr, hoisted: Emitted | undefined) => Emitted;
  readonly closure: (
    e: Extract<Expr, {
      kind: "closure";
    }>,
    annotate: boolean,
    forceEffect: boolean,
  ) => Emitted;
  readonly objectLiteral: (
    fields: readonly Doc[],
    spreads: readonly Doc[],
  ) => Emitted;
  readonly functionTypeOf: (type: Type) => FunctionType | undefined;
};
