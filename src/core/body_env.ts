import type { CapabilityId, ValueId } from "./ir.ts";
import type { TypeEnv } from "./signatures.ts";
import type { TypeRef } from "./types.ts";

export type BodyEnv = {
  readonly env: TypeEnv;
  /** The type of a module-level value, local or imported. The error type when unknown. */
  readonly values: (id: ValueId) => TypeRef;
  /** The function type of a service method. The error type when unknown. */
  readonly methodType: (capability: CapabilityId) => TypeRef;
  readonly proofBudget: ProofBudget;
  /** When true, reject `if` guards already guaranteed or contradicted by facts in scope. */
  readonly forbidRedundantGuards?: true;
  /** When true, reject integer arithmetic without a safety proof. */
  readonly requireSafeIntArithmetic?: true;
};

export type ProofBudget = {
  readonly remaining: () => number;
  readonly spend: (steps: number) => ProofBudget;
};
