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
  pure(e: Expr, expected: Type | undefined): Emitted;
  effectCallback(arg: Expr): Emitted;
  arrow(parameters: Doc, body: Emitted, bodyGroup: GroupId | undefined): Doc;
  arrowOf(items: readonly Doc[], tail: ChainTail): Emitted;
  conditional(test: Emitted, consequent: Emitted, alternate: Emitted): Emitted;
  called(callee: Emitted, args: Doc): Doc;
  adaptedInput(
    input: Emitted,
    type: Type,
    direction: "decoded" | "encoded" | "make",
  ): Emitted;
  suspended(job: Expr, hoisted: Emitted | undefined): Emitted;
  closure(
    e: Extract<Expr, {
      kind: "closure";
    }>,
    annotate: boolean,
    forceEffect: boolean,
  ): Emitted;
  objectLiteral(fields: readonly Doc[], spreads: readonly Doc[]): Emitted;
  functionTypeOf(type: Type): FunctionType | undefined;
};
