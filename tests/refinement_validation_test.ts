import { assert, assertEquals } from "@std/assert";
import type { Expr, ModuleIR, TypeDecl } from "../src/core/ir.ts";
import { checkProject, lowerProject, memoryHost } from "../src/core/mod.ts";
import {
  and,
  entails,
  type Predicate,
  type Term,
} from "../src/core/predicates.ts";
import { exprChildren } from "../src/core/validate/expr_walk.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { checkModule } from "./helpers.ts";
function lower(text: string): {
  readonly ir: ModuleIR;
  readonly sources: ReadonlyMap<string, string>;
} {
  const checked = checkModule(text);
  assertEquals(checked.diagnostics, []);
  const result = lowerProject(checked).get("m");
  assert(result?.ok, JSON.stringify(result));
  return { ir: result.value, sources: new Map([["m.eff", text]]) };
}
function expressions(expression: Expr): readonly Expr[] {
  return [expression, ...exprChildren(expression).flatMap(expressions)];
}
function proofExpression(ir: ModuleIR): Expr {
  for (const declaration of ir.declarations) {
    if (declaration.kind !== "function" && declaration.kind !== "constant") {
      continue;
    }
    const root = declaration.kind === "function"
      ? declaration.body
      : declaration.value;
    const found = expressions(root).find((expression) =>
      (expression.proofs?.length ?? 0) > 0
    );
    if (found !== undefined) {
      return found;
    }
  }
  throw new Error("no proof expression");
}
function messages(
  ir: ModuleIR,
  sources: ReadonlyMap<string, string>,
): readonly string[] {
  return validateModule(ir, sources).map((diagnostic) => diagnostic.message);
}
Deno.test("independent validation reconstructs refinement proofs from public IR", () => {
  const lowered = lower(`
type Positive = int where (n) => n > 0
type PositiveAlias = Positive
type Window = { low: int, high: int } where (w) => w.high - w.low >= 1
type Text = string
type ValidLength = string where (s) => len(s) >= 0 && len(s) <= 9007199254740991
type Box = { amount: Positive }
type Bool = boolean
const take = (p: Positive): Bool => true
const bump = (p: Positive): Positive => p + 1
const throughAlias = (): PositiveAlias => 1
const parenthesized = (): Positive => Positive((1))
const alias = (p: Positive): Positive => { const q = p + 1; q - 1 }
const guarded = (p: Positive): Positive => if (p > 1) { p - 1 } else { 1 }
const short = (p: Positive): Bool => (p > 1) && take(Positive(p - 1))
const matched = (p: Positive): Positive => match (p) { 2 => p - 1, _ => 1 }
const made = (): Window => ({ low: 1, high: 2 })
const moved = (w: Window): Window => ({ ...w, high: w.high + 1 })
const nested = (box: Box): Positive => box.amount + 1
const length = (text: Text): ValidLength => ValidLength(text)
`);
  assertEquals(
    validateModule(JSON.parse(JSON.stringify(lowered.ir)), lowered.sources),
    [],
  );
});
Deno.test("pipeline captures establish refinements before their stages", () => {
  const lowered = lower(`
type Positive = int where (n) => n > 0
const take = (value: Positive): Positive => value
const constructed = (): Positive => 1 |> Positive
const passed = (): Positive => 1 |> take
const same = (value: Positive): Positive => Positive(value)
type Int = int
type Valid = int where (n) => true
const pass = (value: Int) => 1
const takeValid = (value: Valid): Valid => value
const chained = (): Valid => 1 |> pass |> takeValid
const result = (): Valid => 1 |> pass
const choose = (first: Positive, second: Positive): Positive => second
const argumentProof = (value: Positive): Positive => value |> choose(Positive(value + 1))
type Box = { value: Positive }
const destructured = (box: Box): Positive => { const { value } = box; value + 1 }
const sourceName = (): Positive => { const $p0: Positive = 1; $p0 + 1 }
`);
  assertEquals(
    validateModule(JSON.parse(JSON.stringify(lowered.ir)), lowered.sources),
    [],
  );
});
Deno.test("implicit tagged records carry their construction proof", () => {
  const lowered = lower(`
type Row = { value: int } where (row) => row.value > 0
error Stop = {}
type Domain = Row | Stop
const made = (): Row => ({ value: 1 })
`);
  assertEquals(
    validateModule(JSON.parse(JSON.stringify(lowered.ir)), lowered.sources),
    [],
  );
});
Deno.test("raw record variables cannot bypass a refined tag constructor", () => {
  const checked = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "m.eff": `
type Row = { value: int } where (row) => row.value > 0
error Stop = {}
type Domain = Row | Stop
const bad = (): Row => { const raw = { value: 1 }; raw }
`,
    }),
    "",
    ["m.eff"],
  );
  assert(checked.ok);
  assertEquals(checked.value.diagnostics.map((d) => d.code), [
    "type-mismatch/003",
  ]);
});
Deno.test("independent validation rejects missing, forged, and mutated certificates", () => {
  const lowered = lower(`
type Positive = int where (n) => n > 0
const value = (): Positive => Positive(1)
`);
  const missing = structuredClone(lowered.ir);
  Object.assign(proofExpression(missing), { proofs: [] });
  assert(
    messages(missing, lowered.sources).some((message) =>
      message.includes("needs one proof")
    ),
    JSON.stringify(messages(missing, lowered.sources)),
  );
  const shared = structuredClone(lowered.ir);
  const sharedDeclaration = shared.declarations.find((d) =>
    d.kind === "function"
  );
  assert(sharedDeclaration?.kind === "function");
  Object.assign(sharedDeclaration.body, {
    proofs: proofExpression(shared).proofs,
  });
  assert(
    messages(shared, lowered.sources).some((message) =>
      message.includes("no supported obligation")
    ),
  );
  const mutated = structuredClone(lowered.ir);
  const changed = proofExpression(mutated).proofs?.[0];
  assert(changed !== undefined);
  Object.assign(changed.certificate, { claim: "disproved" });
  assert(
    messages(mutated, lowered.sources).some((message) =>
      message.includes("does not prove its claim")
    ),
    JSON.stringify(messages(mutated, lowered.sources)),
  );
  const forged = structuredClone(lowered.ir);
  const expression = proofExpression(forged);
  const proof = expression.proofs?.[0];
  assert(proof !== undefined);
  Object.assign(expression, {
    proofs: [
      ...(expression.proofs ?? []),
      { ...proof, target: "type:m#Missing" },
    ],
  });
  assert(
    messages(forged, lowered.sources).some((message) =>
      message.includes("no supported obligation")
    ),
  );
  const changedGoal = structuredClone(lowered.ir);
  const changedExpression = proofExpression(changedGoal);
  assert(changedExpression.kind === "literal");
  Object.assign(changedExpression, {
    value: 0,
    type: { kind: "literal", value: 0 },
  });
  assert(
    messages(changedGoal, lowered.sources).some((message) =>
      message.includes("certificate is invalid")
    ),
    JSON.stringify(messages(changedGoal, lowered.sources)),
  );
  const arithmetic = lower(`
type Positive = int where (n) => n > 0
const bump = (p: Positive): Positive => p + 1
`);
  const unsupported = structuredClone(arithmetic.ir);
  const unsupportedExpression = proofExpression(unsupported);
  assert(unsupportedExpression.kind === "binary");
  Object.assign(unsupportedExpression, { operator: "*" });
  assert(
    messages(unsupported, arithmetic.sources).some((message) =>
      message.includes("unsupported expression")
    ),
    JSON.stringify(messages(unsupported, arithmetic.sources)),
  );
});
Deno.test("a refined binding cannot justify its own initializer", () => {
  const lowered = lower(`
type Positive = int where (n) => n > 0
const value = (): Positive => { const local: Positive = 1; local }
`);
  const declaration = lowered.ir.declarations.find((d) =>
    d.kind === "function"
  );
  assert(declaration?.kind === "function" && declaration.body.kind === "block");
  const step = declaration.body.steps[0];
  assert(step?.kind === "bind" && step.value.kind === "literal");
  const local: Term = { kind: "field", path: [step.binding.id] };
  const zero: Term = { kind: "zero" };
  const constraint = (left: Term, right: Term, maximum: string): Predicate => ({
    kind: "difference",
    left,
    right,
    maximum,
  });
  const forged = entails(
    and([
      constraint(zero, local, "-1"),
      constraint(local, zero, "0"),
      constraint(zero, local, "0"),
    ]),
    constraint(zero, zero, "-1"),
    { maxSteps: 8192 },
  );
  assert(forged.ok && forged.value.status === "proved");
  Object.assign(step.value, {
    value: 0,
    type: { kind: "literal", value: 0 },
    proofs: [{
      target: "type:m#Positive",
      certificate: forged.value.certificate,
    }],
  });
  assert(
    messages(lowered.ir, lowered.sources).some((message) =>
      message.includes("certificate is invalid")
    ),
  );
});
Deno.test("independent validation rejects malformed predicate declarations", () => {
  const lowered = lower(`
type Positive = int where (n) => n > 0
const value = (): Positive => Positive(1)
`);
  const ir = structuredClone(lowered.ir);
  const declaration = ir.declarations.find((item): item is TypeDecl =>
    item.kind === "type"
  );
  assert(declaration !== undefined);
  Object.assign(declaration, {
    predicate: {
      kind: "difference",
      left: { kind: "field", path: ["missing"] },
      right: { kind: "zero" },
      maximum: "0",
    },
  });
  assert(
    messages(ir, lowered.sources).some((message) =>
      message.includes("predicate path")
    ),
    JSON.stringify(messages(ir, lowered.sources)),
  );
  const transparent = structuredClone(lowered.ir);
  const transparentDeclaration = transparent.declarations.find((
    item,
  ): item is TypeDecl => item.kind === "type");
  assert(transparentDeclaration !== undefined);
  Object.assign(transparentDeclaration, {
    definition: {
      kind: "alias",
      type: { kind: "primitive", name: "int" },
    },
  });
  assert(
    messages(transparent, lowered.sources).some((message) =>
      message.includes("non-opaque type with identity")
    ),
  );
  const opaque = structuredClone(lowered.ir);
  const opaqueDeclaration = opaque.declarations.find((item): item is TypeDecl =>
    item.kind === "type"
  );
  assert(opaqueDeclaration !== undefined);
  Object.assign(opaqueDeclaration, { opaque: true });
  assert(
    messages(opaque, lowered.sources).some((message) =>
      message.includes("non-opaque type with identity")
    ),
  );
});
// A trusted source contract is necessary because coordinated erasure leaves valid plain IR.
Deno.test("independent validation cannot detect consistent refinement contract erasure", () => {
  const lowered = lower(`
type Positive = int where (n) => n > 0
const value = (): Positive => Positive(1)
`);
  const ir = structuredClone(lowered.ir);
  const declaration = ir.declarations.find((item): item is TypeDecl =>
    item.kind === "type"
  );
  assert(declaration !== undefined);
  Object.assign(declaration, { predicate: undefined });
  Object.assign(proofExpression(ir), { proofs: [] });
  assertEquals(validateModule(ir, lowered.sources), []);
});
Deno.test("independent validation rejects refined host declarations", () => {
  const lowered = lower("type Positive = int where (n) => n > 0");
  const ir = structuredClone(lowered.ir);
  const declaration = ir.declarations.find((item) => item.kind === "type");
  assert(declaration !== undefined && declaration.kind === "type");
  Object.assign(declaration, {
    span: { ...declaration.span, source: "host.effi" },
  });
  const sources = new Map([...lowered.sources, [
    "host.effi",
    "type Positive = int where (n) => n > 0",
  ]]);
  assert(
    messages(ir, sources).some((message) =>
      message.includes("host interfaces must expose unrefined data")
    ),
  );
});
// RBF12: the checker and the validator both keep an `or` fact in canonical
// form, so a fact with commuted operands survives a branch join.
Deno.test("a commuted or-fact survives a join in the checker and the validator", () => {
  const program = (first: string, second: string) => `
type Int = int
type Bool = boolean
type Either = { a: Int, b: Int } where (r) => r.a > 0 || r.b > 0
error Stop = {}
const make = (a: Int, b: Int, p: Bool): Either ~> {
  if (p) { if (${first}) { 1 } else { fail(Stop({})) } } else { if (${second}) { 1 } else { fail(Stop({})) } }
  ({ a: a, b: b })
}
`;
  for (const second of ["a > 0 || b > 0", "b > 0 || a > 0"]) {
    const lowered = lower(program("a > 0 || b > 0", second));
    assertEquals(messages(lowered.ir, lowered.sources), [], second);
  }
  // A different second condition must fail, so the validator proof is not vacuous.
  const weaker = structuredClone(
    lower(program("a > 0 || b > 0", "a > 0 || b > 0")),
  );
  const make = weaker.ir.declarations.find((d) => d.kind === "function");
  assert(make?.kind === "function");
  const [, other] = expressions(make.body).filter((e) =>
    e.kind === "binary" && e.operator === "||"
  );
  assert(other?.kind === "binary" && other.right.kind === "binary");
  Object.assign(other.right, { operator: "<" });
  assertEquals(messages(weaker.ir, weaker.sources), [
    "declarations[4].body.result.proofs: the proof certificate is invalid: invalid-certificate",
  ]);
});
Deno.test("a nested or-fact with three operands survives a join", () => {
  const program = (second: string) => `
type Int = int
type Bool = boolean
type Any3 = { a: Int, b: Int, c: Int } where (r) => r.a > 0 || r.b > 0 || r.c > 0
error Stop = {}
const make = (a: Int, b: Int, c: Int, p: Bool): Any3 ~> {
  if (p) { if (a > 0 || b > 0 || c > 0) { 1 } else { fail(Stop({})) } } else { if (${second}) { 1 } else { fail(Stop({})) } }
  ({ a: a, b: b, c: c })
}
`;
  for (
    const second of ["c > 0 || b > 0 || a > 0", "a > 0 || (b > 0 || c > 0)"]
  ) {
    const lowered = lower(program(second));
    assertEquals(messages(lowered.ir, lowered.sources), [], second);
  }
});
// RBF20: a record literal that adopts a refined member of an expected union
// needs the proof of that member, as it does without the union.
Deno.test("a record literal that adopts a refined union member needs its proof", () => {
  const prelude = `
type Int = int
type Bool = boolean
type Either = { a: Int, b: Int } where (r) => r.a > 0 || r.b > 0
error Stop = {}
type Box = { e: Either | Stop }
`;
  const unproved = [
    "export const direct = (a: Int): Either | Stop => ({ a: a, b: a })",
    "export const opt = (a: Int): Option<Either | Stop> => Some({ a: a, b: a })",
    "export const field = (a: Int): Box => ({ e: { a: a, b: a } })",
    "export const branch = (a: Int, p: Bool): Either | Stop => if (p) { { a: a, b: a } } else { Stop({}) }",
  ];
  for (const line of unproved) {
    const checked = checkModule(prelude + line + "\n");
    assertEquals(checked.diagnostics.map((d) => d.code), [
      "type-mismatch/013",
    ], line);
  }
  const proved = lower(
    prelude +
      "export const direct = (a: Int): Either | Stop => if (a > 0) { { a: a, b: a } } else { Stop({}) }\n",
  );
  assertEquals(messages(proved.ir, proved.sources), []);
  // A plain member that also fits needs no proof, whatever the member names are.
  for (const name of ["Plain", "APlain"]) {
    const plain = lower(
      prelude +
        `type ${name} = { a: Int, b: Int, c?: Int }\n` +
        `export const either = (a: Int): Either | ${name} => ({ a: a, b: a })\n`,
    );
    assertEquals(messages(plain.ir, plain.sources), [], name);
  }
});
/** Gives each integer literal of `root` the value 0, which fails a positive proof. */
function zeroLiterals(root: Expr): void {
  for (const literal of expressions(root)) {
    if (literal.kind !== "literal") {
      continue;
    }
    Object.assign(literal, { value: 0, type: { kind: "literal", value: 0 } });
  }
}
Deno.test("independent validation accepts a refinement proved from a locally bound error record field", () => {
  const lowered = lower(`
type Int = int
type Pos = int where (n) => n > 0
error Boom = { code: Int }
export const f = (): Pos => {
  const b = Boom({ code: 1 })
  Pos(b.code)
}
`);
  assertEquals(messages(lowered.ir, lowered.sources), []);
});

Deno.test("independent validation stops after the aggregate proof step limit", () => {
  const lowered = lower(`
type Positive = int where (n) => n > 0
const many = (): Positive[] => [Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1), Positive(1)]
`);
  const forged = structuredClone(lowered.ir);
  const many = forged.declarations.find((d) => d.kind === "function");
  assert(many?.kind === "function");
  zeroLiterals(many.body);
  assertEquals(messages(forged, lowered.sources), [
    "declarations[1].body.elements[0].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[1].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[2].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[3].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[4].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[5].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[6].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[7].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[8].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[9].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[10].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[11].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[12].value.proofs: the proof certificate is invalid: invalid-certificate",
    "declarations[1].body.elements[13].value.proofs: the aggregate proof validation limit is exhausted",
  ]);
});
