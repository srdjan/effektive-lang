import type { Result } from "../source.ts";
import type {
  Predicate,
  ProofCertificate,
  SolverLimits,
  UnsatProof,
} from "../predicates.ts";
import {
  bigInteger,
  float64Bits,
  indices,
  reverseIndices,
} from "../runtime.ts";
import { isRecord } from "./guards.ts";

type CertificateError =
  | { readonly tag: "invalid-certificate"; readonly message: string }
  | { readonly tag: "invalid-predicate"; readonly message: string }
  | { readonly tag: "invalid-limit"; readonly message: string }
  | { readonly tag: "limit" };

type SignedPredicate = {
  readonly predicate: Predicate;
  readonly negated: boolean;
};

const FLOAT_SCALE_SHIFT = 1074n;
const FLOAT_SIGNIFICAND_IMPLICIT = 0x10000000000000n;
const FLOAT_FRACTION_MASK = 0xfffffffffffffn;

type CheckedConstraint = {
  readonly left: string;
  readonly right: string;
  readonly maximum: bigint;
};

type CheckedRealConstraint = {
  readonly left: string;
  readonly right: string;
  readonly scaled: bigint;
  readonly strict: boolean;
};

type CheckedLiteral = {
  readonly pathKey: string;
  readonly value: string | boolean;
  readonly negated: boolean;
};

type CheckTask = {
  readonly pending: readonly SignedPredicate[];
  readonly constraints: readonly CheckedConstraint[];
  readonly realConstraints: readonly CheckedRealConstraint[];
  readonly literals: readonly CheckedLiteral[];
  readonly proof: UnsatProof;
};

type Spend = (count: number) => boolean;

type CertificateVerification = {
  readonly stepsUsed: number;
};

/** Checks a proof without calling or sharing implementation with the solver. */
export function verifyCertificate(
  assumptions: Predicate,
  predicate: Predicate,
  certificate: ProofCertificate,
  limits: SolverLimits,
): Result<CertificateVerification, CertificateError> {
  if (!Number.isSafeInteger(limits.maxSteps) || limits.maxSteps < 0) {
    return failure(
      "invalid-limit",
      "maxSteps must be a nonnegative safe integer",
    );
  }
  if (
    !isRecord(certificate) ||
    (certificate.claim !== "proved" && certificate.claim !== "disproved") ||
    !isUnsatProof(certificate.proof)
  ) {
    return failure("invalid-certificate", "the certificate shape is invalid");
  }
  let remaining = limits.maxSteps;
  function spend(count: number): boolean {
    if (count > remaining) {
      remaining = 0;
      return false;
    }
    remaining = remaining - count;
    return true;
  }
  const tasks: CheckTask[] = [{
    pending: [
      { predicate: assumptions, negated: false },
      { predicate: predicate, negated: certificate.claim === "proved" },
    ],
    constraints: [],
    realConstraints: [],
    literals: [],
    proof: certificate.proof,
  }];
  for (const _index of indices(limits.maxSteps + 1)) {
    const task = tasks.pop();
    if (task === undefined) break;
    const checked = checkBranch(task, tasks, spend, limits.maxSteps + 1);
    if (!checked.ok) return checked;
  }
  return {
    ok: true,
    value: { stepsUsed: limits.maxSteps - remaining },
  };
}

function checkBranch(
  task: CheckTask,
  tasks: CheckTask[],
  spend: Spend,
  iterationLimit: number,
): Result<true, CertificateError> {
  const pending = [...task.pending];
  const constraints = [...task.constraints];
  const realConstraints = [...task.realConstraints];
  const literals = [...task.literals];
  for (const _index of indices(iterationLimit)) {
    const signed = pending.pop();
    if (signed === undefined) break;
    if (!spend(1)) return { ok: false, error: { tag: "limit" } };
    const node = signed.predicate;
    if (!isRecord(node) || typeof node.kind !== "string") {
      return failure("invalid-predicate", "a predicate is not an object");
    }
    if (node.kind === "constant") {
      if (typeof node.value !== "boolean") {
        return failure(
          "invalid-predicate",
          "a constant does not contain a boolean",
        );
      }
      const value = signed.negated ? !node.value : node.value;
      if (!value) return expectFalse(task.proof);
      continue;
    }
    if (node.kind === "not") {
      if (!isRecord(node.operand)) {
        return failure(
          "invalid-predicate",
          "a not node has no predicate operand",
        );
      }
      pending[pending.length] = {
        predicate: node.operand,
        negated: !signed.negated,
      };
      continue;
    }
    if (node.kind === "and" || node.kind === "or") {
      if (!Array.isArray(node.operands)) {
        return failure(
          "invalid-predicate",
          "a Boolean node has no operand list",
        );
      }
      const isConjunction = (node.kind === "and") !== signed.negated;
      if (isConjunction) {
        if (!spend(node.operands.length)) {
          return { ok: false, error: { tag: "limit" } };
        }
        for (const index of reverseIndices(node.operands.length)) {
          pending[pending.length] = {
            predicate: node.operands[index],
            negated: signed.negated,
          };
        }
        continue;
      }
      if (node.operands.length === 0) return expectFalse(task.proof);
      if (
        task.proof.kind !== "split" ||
        !Array.isArray(task.proof.cases) ||
        task.proof.cases.length !== node.operands.length
      ) {
        return failure(
          "invalid-certificate",
          "a Boolean split does not match the predicate",
        );
      }
      if (!spend(node.operands.length)) {
        return { ok: false, error: { tag: "limit" } };
      }
      for (const index of reverseIndices(node.operands.length)) {
        const proof = task.proof.cases[index];
        if (!isUnsatProof(proof)) {
          return failure(
            "invalid-certificate",
            "a Boolean split case is invalid",
          );
        }
        tasks[tasks.length] = {
          pending: [
            ...pending,
            { predicate: node.operands[index], negated: signed.negated },
          ],
          constraints: [...constraints],
          realConstraints: [...realConstraints],
          literals: [...literals],
          proof: proof,
        };
      }
      return { ok: true, value: true };
    }
    if (node.kind === "difference") {
      const constraint = decodeConstraint(node, signed.negated);
      if (!constraint.ok) return constraint;
      constraints[constraints.length] = constraint.value;
      realConstraints[realConstraints.length] = {
        left: constraint.value.left,
        right: constraint.value.right,
        scaled: constraint.value.maximum << FLOAT_SCALE_SHIFT,
        strict: false,
      };
      continue;
    }
    if (node.kind === "real-difference") {
      const constraint = decodeRealConstraint(node, signed.negated);
      if (!constraint.ok) return constraint;
      realConstraints[realConstraints.length] = constraint.value;
      continue;
    }
    if (node.kind === "equals-literal") {
      const literal = decodeLiteral(node, signed.negated);
      if (!literal.ok) return literal;
      literals[literals.length] = literal.value;
      continue;
    }
    return failure("invalid-predicate", "a predicate has an unknown kind");
  }
  if (task.proof.kind === "literal-conflict") {
    return checkLiteralConflict(task.proof, literals, spend);
  }
  if (task.proof.kind === "real-negative-cycle") {
    return checkRealCycle(task.proof, realConstraints, spend);
  }
  return checkCycle(task.proof, constraints, spend);
}

function expectFalse(proof: UnsatProof): Result<true, CertificateError> {
  return proof.kind === "false" ? { ok: true, value: true } : failure(
    "invalid-certificate",
    "a false branch has no false witness",
  );
}

function checkCycle(
  proof: UnsatProof,
  constraints: readonly CheckedConstraint[],
  spend: Spend,
): Result<true, CertificateError> {
  if (proof.kind !== "negative-cycle" || !Array.isArray(proof.constraints)) {
    return failure(
      "invalid-certificate",
      "a constraint branch has no negative cycle",
    );
  }
  if (proof.constraints.length === 0) {
    return failure("invalid-certificate", "a negative cycle is empty");
  }
  if (!spend(proof.constraints.length)) {
    return { ok: false, error: { tag: "limit" } };
  }
  const cycle: CheckedConstraint[] = [];
  for (const index of proof.constraints) {
    if (
      !Number.isSafeInteger(index) || index < 0 || index >= constraints.length
    ) {
      return failure(
        "invalid-certificate",
        "a negative cycle constraint index is invalid",
      );
    }
    cycle[cycle.length] = constraints[index];
  }
  let total = 0n;
  for (const index of indices(cycle.length)) {
    const edge = cycle[index];
    const next = cycle[(index + 1) % cycle.length];
    if (edge.right !== next.left) {
      return failure(
        "invalid-certificate",
        "the listed constraints do not form a cycle",
      );
    }
    total = total + edge.maximum;
  }
  return total < 0n
    ? { ok: true, value: true }
    : failure("invalid-certificate", "the listed cycle is not negative");
}

function checkRealCycle(
  proof: Extract<UnsatProof, { readonly kind: "real-negative-cycle" }>,
  constraints: readonly CheckedRealConstraint[],
  spend: Spend,
): Result<true, CertificateError> {
  if (!Array.isArray(proof.constraints) || proof.constraints.length === 0) {
    return failure("invalid-certificate", "a real negative cycle is empty");
  }
  if (!spend(proof.constraints.length)) {
    return { ok: false, error: { tag: "limit" } };
  }
  const cycle: CheckedRealConstraint[] = [];
  for (const index of proof.constraints) {
    if (
      !Number.isSafeInteger(index) || index < 0 || index >= constraints.length
    ) {
      return failure(
        "invalid-certificate",
        "a real negative cycle constraint index is invalid",
      );
    }
    cycle[cycle.length] = constraints[index];
  }
  let totalScaled = 0n;
  let totalStrict = 0;
  for (const index of indices(cycle.length)) {
    const edge = cycle[index];
    const next = cycle[(index + 1) % cycle.length];
    if (edge.right !== next.left) {
      return failure(
        "invalid-certificate",
        "the listed real constraints do not form a cycle",
      );
    }
    totalScaled = totalScaled + edge.scaled;
    if (edge.strict) totalStrict = totalStrict + 1;
  }
  return totalScaled < 0n || (totalScaled === 0n && totalStrict > 0)
    ? { ok: true, value: true }
    : failure("invalid-certificate", "the listed real cycle is not negative");
}

function checkLiteralConflict(
  proof: Extract<UnsatProof, { readonly kind: "literal-conflict" }>,
  literals: readonly CheckedLiteral[],
  spend: Spend,
): Result<true, CertificateError> {
  if (!spend(1)) {
    return { ok: false, error: { tag: "limit" } };
  }
  if (
    !Number.isSafeInteger(proof.left) ||
    !Number.isSafeInteger(proof.right) ||
    proof.left < 0 ||
    proof.right < 0 ||
    proof.left >= literals.length ||
    proof.right >= literals.length
  ) {
    return failure(
      "invalid-certificate",
      "a literal conflict index is invalid",
    );
  }
  const a = literals[proof.left];
  const b = literals[proof.right];
  if (a.pathKey !== b.pathKey) {
    return failure(
      "invalid-certificate",
      "the listed literal facts do not share a path",
    );
  }
  let conflicts = false;
  if (a.negated !== b.negated) {
    conflicts = a.value === b.value;
  } else if (!a.negated) {
    conflicts = a.value !== b.value;
  } else if (typeof a.value === "boolean" && typeof b.value === "boolean") {
    conflicts = a.value !== b.value;
  }
  return conflicts ? { ok: true, value: true } : failure(
    "invalid-certificate",
    "the listed literal facts do not conflict",
  );
}

function finiteFloatToScaled(value: number): bigint {
  if (value === 0) return 0n;
  const bits = float64Bits(value);
  const sign = (bits >> 63n) !== 0n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & FLOAT_FRACTION_MASK;
  const scaled = expBits === 0
    ? frac
    : (FLOAT_SIGNIFICAND_IMPLICIT | frac) << bigInteger(expBits - 1);
  return sign ? -scaled : scaled;
}

/** True when `text` is a canonical finite JavaScript number string (`-0` forbidden). */
export function isNormalizedFiniteNumber(text: string): NormalForm {
  if (text.length === 0 || text.trim() !== text) return false;
  const value = Number(text);
  if (!Number.isFinite(value)) return false;
  return (Object.is(value, -0) ? "0" : String(value)) === text;
}

function decodeRealConstraint(
  node: Readonly<Record<string, unknown>>,
  negated: boolean,
): Result<CheckedRealConstraint, CertificateError> {
  const left = decodeTerm(node.left);
  if (!left.ok) return left;
  const right = decodeTerm(node.right);
  if (!right.ok) return right;
  if (typeof node.strict !== "boolean") {
    return failure(
      "invalid-predicate",
      "a real difference strict flag is not a boolean",
    );
  }
  if (
    typeof node.maximum !== "string" ||
    !isNormalizedFiniteNumber(node.maximum)
  ) {
    return failure(
      "invalid-predicate",
      "a real difference maximum is not a normalized finite number",
    );
  }
  if (left.value !== "zero" && right.value !== "zero" && node.maximum !== "0") {
    return failure(
      "invalid-predicate",
      "a real difference between two terms must have zero maximum",
    );
  }
  const scaled = finiteFloatToScaled(Number(node.maximum));
  return negated
    ? {
      ok: true,
      value: {
        left: right.value,
        right: left.value,
        scaled: -scaled,
        strict: !node.strict,
      },
    }
    : {
      ok: true,
      value: {
        left: left.value,
        right: right.value,
        scaled: scaled,
        strict: node.strict,
      },
    };
}

function decodeLiteral(
  node: Readonly<Record<string, unknown>>,
  negated: boolean,
): Result<CheckedLiteral, CertificateError> {
  if (
    !Array.isArray(node.path) ||
    !node.path.every((part) => typeof part === "string")
  ) {
    return failure(
      "invalid-predicate",
      "an equals-literal path is not a string list",
    );
  }
  if (typeof node.value !== "string" && typeof node.value !== "boolean") {
    return failure(
      "invalid-predicate",
      "an equals-literal value must be a string or boolean",
    );
  }
  return {
    ok: true,
    value: {
      pathKey: JSON.stringify(node.path),
      value: node.value,
      negated: negated,
    },
  };
}

function decodeConstraint(
  node: Readonly<Record<string, unknown>>,
  negated: boolean,
): Result<CheckedConstraint, CertificateError> {
  const left = decodeTerm(node.left);
  if (!left.ok) return left;
  const right = decodeTerm(node.right);
  if (!right.ok) return right;
  if (
    typeof node.maximum !== "string" ||
    !isNormalizedInteger(node.maximum)
  ) {
    return failure(
      "invalid-predicate",
      "a difference maximum is not a normalized integer",
    );
  }
  const maximum = bigInteger(node.maximum);
  return negated
    ? {
      ok: true,
      value: {
        left: right.value,
        right: left.value,
        maximum: -maximum - 1n,
      },
    }
    : {
      ok: true,
      value: { left: left.value, right: right.value, maximum: maximum },
    };
}

type IntegerText = string;
type NormalForm = boolean;

/** True when `text` is a normalized decimal integer with no leading zero and no `-0`. */
export function isNormalizedInteger(text: IntegerText): NormalForm {
  if (text === "0") return true;
  const digits = text.startsWith("-") ? text.slice(1) : text;
  if (digits.length === 0 || digits.startsWith("0")) return false;
  for (const digit of digits) {
    if (digit < "0" || digit > "9") return false;
  }
  return true;
}

function decodeTerm(term: unknown): Result<string, CertificateError> {
  if (!isRecord(term) || typeof term.kind !== "string") {
    return failure("invalid-predicate", "a term is not an object");
  }
  if (term.kind === "zero") return { ok: true, value: "zero" };
  if (term.kind === "input") return { ok: true, value: "input" };
  if (term.kind !== "field" && term.kind !== "length") {
    return failure("invalid-predicate", "a term has an unknown kind");
  }
  if (
    !Array.isArray(term.path) ||
    !term.path.every((part) => typeof part === "string")
  ) {
    return failure("invalid-predicate", "a term path is not a string list");
  }
  if (term.kind === "field" && term.path.length === 0) {
    return failure("invalid-predicate", "a field term has an empty path");
  }
  if (term.kind === "length" && term.unit !== "utf16") {
    return failure(
      "invalid-predicate",
      "a length term does not use UTF-16 units",
    );
  }
  return {
    ok: true,
    value: `${term.kind}:${JSON.stringify(term.path)}`,
  };
}

function isUnsatProof(value: unknown): value is UnsatProof {
  return isRecord(value) &&
    (value.kind === "false" || value.kind === "split" ||
      value.kind === "negative-cycle" ||
      value.kind === "real-negative-cycle" ||
      value.kind === "literal-conflict");
}

function failure(
  tag: "invalid-certificate" | "invalid-predicate" | "invalid-limit",
  message: string,
): Result<never, CertificateError> {
  return { ok: false, error: { tag: tag, message: message } };
}
