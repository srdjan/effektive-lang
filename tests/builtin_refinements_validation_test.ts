// Independent IR validator tests for builtin refinement preconditions:
// `div`, integer `%`, `Duration / int`, `sleep`, `timeout`, `randomInt`,
// and `race`. Proves that valid lowered programs validate cleanly and that
// forged IR with missing, duplicate, non-proved, invalid, or unsupported
// proof certificates is rejected by `src/core/validate/`.

import { assert, assertEquals } from "@std/assert";
import type { Expr, ModuleIR, RefinementProof } from "../src/core/ir.ts";
import { checkProject, lowerProject, memoryHost } from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { assertValidProject, forgedModule, loweredModule } from "./helpers.ts";

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };

const VALID_SOURCE = `type Int = int
type PosInt = int where (n) => n > 0
type Wait = { ms: Duration } where (w) => w.ms >= 0ms

const getPos = (): PosInt => PosInt(2)

export const divDirect = (a: Int): Int => div(a, getPos())
export const divGuarded = (a: Int, b: Int): Int =>
  if (b !== 0) { div(a, b) } else { 0 }
export const remGuarded = (a: Int, b: Int): Int =>
  if (b !== 0) { Int(a % b) } else { 0 }
export const durDivGuarded = (d: Duration, n: Int): Duration =>
  if (n !== 0) { d / n } else { 0ms }
export const sleepGuarded = (d: Duration): void ~>
  if (d >= 0ms) { sleep(d) }
export const timeoutWait = (w: Wait): Int fails TimeoutError ~>
  timeout(7, w.ms)
export const randomGuarded = (lo: Int, hi: Int): Int ~>
  if (lo < hi) { randomInt(lo, hi) } else { lo }
export const raceLiteral = (): Int ~> race([1, 2])
export const raceGuarded = (jobs: Effect<Int, never, never>[]): Int ~>
  if (len(jobs) > 0) { race(jobs) } else { 0 }
`;

function unwrap(expr: Mutable<Expr>): Mutable<Expr> {
  let current = expr;
  while (
    (current.kind === "block" && current.steps.length === 0) ||
    current.kind === "nominal" ||
    current.kind === "run"
  ) {
    current = current.kind === "block"
      ? current.result as Mutable<Expr>
      : current.value as Mutable<Expr>;
  }
  return current;
}

function functionBody(ir: ModuleIR, name: string): Mutable<Expr> {
  const decl = ir.declarations.find((d) =>
    d.kind === "function" && d.name === name
  );
  assert(decl?.kind === "function", name);
  return unwrap(decl.body as Mutable<Expr>);
}

function thenBranch(ir: ModuleIR, name: string): Mutable<Expr> {
  const body = functionBody(ir, name);
  assert(body.kind === "if", name);
  return unwrap(body.then as Mutable<Expr>);
}

function stripProofs(expr: Mutable<Expr>): void {
  delete expr.proofs;
}

function duplicateFirstProof(expr: Mutable<Expr>): void {
  assert(expr.proofs !== undefined && expr.proofs.length > 0);
  expr.proofs = [expr.proofs[0], expr.proofs[0]] as Mutable<RefinementProof[]>;
}

function forgeInvalidCertificate(expr: Mutable<Expr>): void {
  assert(expr.proofs !== undefined && expr.proofs.length > 0);
  expr.proofs = [{
    target: expr.proofs[0].target,
    certificate: {
      claim: "proved",
      proof: { kind: "false" },
    },
  }] as Mutable<RefinementProof[]>;
}

Deno.test("all builtin refinement forms pass checker and independent validator", () => {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": VALID_SOURCE }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = assertValidProject(checked.value);
  const ir = lowered.get("main");
  assert(ir !== undefined && ir.ok);
  assertEquals(
    validateModule(ir.value, new Map([["main.eff", VALID_SOURCE]])),
    [],
  );
});

Deno.test("checker rejects unproved direct calls and non-linear comparison operands", () => {
  const checked = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "main.eff": [
        "type Int = int",
        "const getInt = (): Int => 2",
        "export const badDiv = (a: Int): Int => div(a, getInt())",
        "export const badRange = (): Int ~> randomInt(getInt(), 10)",
        "",
      ].join("\n"),
    }),
    "",
    ["main.eff"],
  );
  assert(checked.ok);
  assertEquals(
    checked.value.diagnostics.map((d) => d.code),
    ["type-mismatch/013", "type-mismatch/013"],
  );
});

Deno.test("validator rejects missing, duplicate, and invalid proofs on div", () => {
  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = functionBody(ir, "divDirect");
      assert(body.kind === "call");
      stripProofs(body.arguments[1] as Mutable<Expr>);
    }),
    [
      "validation/002 declarations[4].body.arguments[1].proofs: a value adopted as type:effect/NonZeroInt needs one proof",
    ],
  );

  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = thenBranch(ir, "divGuarded");
      assert(body.kind === "call");
      duplicateFirstProof(body.arguments[1] as Mutable<Expr>);
    }),
    [
      "validation/002 declarations[5].body.then.result.arguments[1].proofs: a value adopted as type:effect/NonZeroInt has duplicate proofs",
    ],
  );

  const invalidCert = forgedModule(VALID_SOURCE, (ir) => {
    const body = thenBranch(ir, "divGuarded");
    assert(body.kind === "call");
    forgeInvalidCertificate(body.arguments[1] as Mutable<Expr>);
  });
  assertEquals(invalidCert.length, 1);
  assert(
    invalidCert[0].includes("the proof certificate is invalid:"),
    invalidCert[0],
  );
});

Deno.test("validator rejects missing proofs on integer % and Duration / int", () => {
  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = thenBranch(ir, "remGuarded");
      assert(body.kind === "binary");
      stripProofs(body.right as Mutable<Expr>);
    }),
    [
      "validation/002 declarations[6].body.then.result.value.right.proofs: a value adopted as type:effect/NonZeroInt needs one proof",
    ],
  );

  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = thenBranch(ir, "durDivGuarded");
      assert(body.kind === "binary");
      stripProofs(body.right as Mutable<Expr>);
    }),
    [
      "validation/002 declarations[7].body.then.result.right.proofs: a value adopted as type:effect/NonZeroInt needs one proof",
    ],
  );
});

Deno.test("validator rejects missing proofs on sleep, timeout, randomInt, and race", () => {
  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = thenBranch(ir, "sleepGuarded");
      assert(body.kind === "sleep");
      stripProofs(body.durationMs as Mutable<Expr>);
    }),
    [
      "validation/002 declarations[8].body.then.result.durationMs.proofs: a value adopted as type:effect/NonNegDuration needs one proof",
    ],
  );

  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = functionBody(ir, "timeoutWait");
      assert(body.kind === "timeout");
      stripProofs(body.durationMs as Mutable<Expr>);
    }),
    [
      "validation/002 declarations[9].body.durationMs.proofs: a value adopted as type:effect/NonNegDuration needs one proof",
    ],
  );

  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = thenBranch(ir, "randomGuarded");
      assert(body.kind === "random-int");
      stripProofs(body);
    }),
    [
      "validation/002 declarations[10].body.then.result.proofs: a value adopted as type:effect/OrderedBounds needs one proof",
    ],
  );

  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = functionBody(ir, "raceLiteral");
      assert(body.kind === "race-all");
      stripProofs(body.jobs as Mutable<Expr>);
    }),
    [
      "validation/002 declarations[11].body.value.jobs.proofs: a value adopted as type:effect/NonEmptyJobs needs one proof",
    ],
  );

  assertEquals(
    forgedModule(VALID_SOURCE, (ir) => {
      const body = thenBranch(ir, "raceGuarded");
      assert(body.kind === "race-all");
      stripProofs(body.jobs as Mutable<Expr>);
    }),
    [
      "validation/002 declarations[12].body.then.result.value.jobs.proofs: a value adopted as type:effect/NonEmptyJobs needs one proof",
    ],
  );
});

Deno.test("validator rejects forged unrefined call in builtinPredicate and unprovable comparison", () => {
  const directSource = `type Int = int
type PosInt = int where (n) => n > 0
const getPos = (): PosInt => PosInt(2)
export const divDirect = (a: Int): Int => div(a, getPos())
`;
  const ir = loweredModule(directSource);
  const unrefined = structuredClone(ir) as Mutable<ModuleIR>;
  const body = functionBody(unrefined, "divDirect");
  assert(body.kind === "call");
  const arg = body.arguments[1] as Mutable<Expr>;
  arg.type = { kind: "named", id: "type:m#Int" };
  const problems = validateModule(
    unrefined,
    new Map([["m.eff", directSource]]),
  );
  assert(
    problems.some((p) =>
      p.message.includes("the proof claim uses an unsupported expression")
    ),
    JSON.stringify(problems),
  );

  // Forged direct call in randomInt without linear representation.
  const rangeSource = `type Int = int
const getInt = (): Int => 2
export const ok = (lo: Int, hi: Int): Int ~> if (lo < hi) { randomInt(lo, hi) } else { getInt() }
`;
  const rangeChecked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": rangeSource }),
    "",
    ["main.eff"],
  );
  assert(rangeChecked.ok);
  const rangeLowered = lowerProject(rangeChecked.value).get("main");
  assert(rangeLowered !== undefined && rangeLowered.ok);
  const forgedRange = structuredClone(rangeLowered.value) as Mutable<ModuleIR>;
  const okBody = functionBody(forgedRange, "ok");
  assert(okBody.kind === "if");
  const thenExpr = unwrap(okBody.then as Mutable<Expr>);
  const elseExpr = unwrap(okBody.else as Mutable<Expr>);
  assert(thenExpr.kind === "random-int");
  assert(elseExpr.kind === "call");
  (thenExpr as Mutable<Extract<Expr, { kind: "random-int" }>>).min =
    structuredClone(elseExpr);
  const rangeProblems = validateModule(
    forgedRange,
    new Map([["main.eff", rangeSource]]),
  );
  assert(
    rangeProblems.some((p) =>
      p.message.includes("the proof claim uses an unsupported expression")
    ),
    JSON.stringify(rangeProblems),
  );
});
