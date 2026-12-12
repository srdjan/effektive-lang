// The validator-owned context of the builtin families. The families use this
// context and never import `expr.ts`.

import type { Expr, Span, Type, TypeId } from "../../ir.ts";
import type { Predicate } from "../../predicates.ts";
import type {
  AreaCode,
  Report,
  ValidationMessage,
  ValidationPath,
} from "../report.ts";
import type { Comp, Out } from "../results.ts";
import type { asFunction, TypeEnv } from "../typing.ts";
import type { Ctx } from "../world_table.ts";

/**
 * The operations that the builtin families use from the body validator. The
 * validator owns the checks of the child nodes and the report.
 */
export type ValidatorCore = {
  readonly env: TypeEnv;
  readonly ctx: Ctx;
  activeLocals(): Iterable<Type>;
  add(area: AreaCode, path: string, what: string, span: Span): Report;
  accepts(expression: Expr, source: Type, target: Type, path: string): boolean;
  proveBuiltinPredicate(
    expression: Expr,
    target: TypeId,
    predicate: Predicate,
    path: string,
  ): Report;
  proveBuiltinComparison(
    expression: Expr,
    left: Expr,
    operator: "<" | "<=" | "===" | "!==" | ">=" | ">",
    right: Expr,
    target: TypeId,
    path: string,
  ): Report;
  proveRetryScheduleDelay(
    step: Expr,
    fnResult: Type,
    path: string,
  ): Report;
  check(e: Expr, path: string): Out;
  isolateRefinements<T>(run: () => T): T;
  poison(): Comp;
  checkConcurrency(
    e: {
      readonly concurrency: number | "unbounded" | undefined;
      readonly span: Span;
    },
    path: string,
    name: string,
  ): Report;
  jobFunction(
    job: Out,
    path: string,
    span: Span,
    what: string,
  ): ReturnType<typeof asFunction>;
};

/** `c` with one more finding in its report. */
export function flagCore(
  c: ValidatorCore,
  area: AreaCode,
  path: ValidationPath,
  what: ValidationMessage,
  span: Span,
): ValidatorCore {
  return { ...c, ctx: { ...c.ctx, report: c.add(area, path, what, span) } };
}
