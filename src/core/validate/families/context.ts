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
  readonly activeLocals: () => Iterable<Type>;
  readonly add: (
    area: AreaCode,
    path: string,
    what: string,
    span: Span,
  ) => Report;
  readonly accepts: (
    expression: Expr,
    source: Type,
    target: Type,
    path: string,
  ) => boolean;
  readonly proveBuiltinPredicate: (
    expression: Expr,
    target: TypeId,
    predicate: Predicate,
    path: string,
  ) => Report;
  readonly proveBuiltinComparison: (
    expression: Expr,
    left: Expr,
    operator: "<" | "<=" | "===" | "!==" | ">=" | ">",
    right: Expr,
    target: TypeId,
    path: string,
  ) => Report;
  readonly proveRetryScheduleDelay: (
    step: Expr,
    fnResult: Type,
    path: string,
  ) => Report;
  readonly check: (e: Expr, path: string) => Out;
  readonly isolateRefinements: <T>(run: () => T) => T;
  readonly poison: () => Comp;
  readonly checkConcurrency: (
    e: {
      readonly concurrency: number | "unbounded" | undefined;
      readonly span: Span;
    },
    path: string,
    name: string,
  ) => Report;
  readonly jobFunction: (
    job: Out,
    path: string,
    span: Span,
    what: string,
  ) => ReturnType<typeof asFunction>;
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
