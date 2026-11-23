// The validator-owned context of the builtin families. The families use this
// context and never import `expr.ts`.

import type { Expr, Span, Type } from "../../ir.ts";
import type {
  AreaCode,
  Report,
  ValidationMessage,
  ValidationPath,
} from "../report.ts";
import type { Comp, Out } from "../results.ts";
import {
  type asFunction,
  BOOLEAN,
  INT,
  NUMBER,
  STRING,
  type TypeEnv,
} from "../typing.ts";
import type { Ctx } from "../world_table.ts";

/**
 * The operations that the builtin families use from the body validator. The
 * validator owns the checks of the child nodes and the report.
 */
export type ValidatorCore = {
  readonly env: TypeEnv;
  readonly ctx: Ctx;
  add(area: AreaCode, path: string, what: string, span: Span): Report;
  accepts(expression: Expr, source: Type, target: Type, path: string): boolean;
  check(e: Expr, path: string): Out;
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

/** The type that a mutable state keeps for a stored value: fresh literals widen, declared types stay. */
export function streamState(type: Type): Type {
  if (type.kind === "literal") {
    if (type.value === null) return type;
    if (typeof type.value === "string") return STRING;
    if (typeof type.value === "boolean") return BOOLEAN;
    return Number.isSafeInteger(type.value) ? INT : NUMBER;
  }
  if (
    type.kind === "union" &&
    type.members.some((member) => member.kind === "literal")
  ) {
    const widened: Type[] = [];
    for (const member of type.members) {
      const next = streamState(member);
      const parts = next.kind === "union" ? next.members : [next];
      for (const part of parts) {
        if (
          !widened.some((existing) =>
            JSON.stringify(existing) === JSON.stringify(part)
          )
        ) {
          widened[widened.length] = part;
        }
      }
    }
    return widened.length === 1 ? widened[0] : {
      kind: "union",
      members: widened,
    };
  }
  return type;
}
