import { assert, assertEquals } from "@std/assert";
import {
  newProofBudget,
  RefinementChecker,
} from "../src/core/check_refinements.ts";
import type { Expr, ModuleIR, TypeId } from "../src/core/ir.ts";
import { checkProject, lowerProject, memoryHost } from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { parse } from "../src/core/parse.ts";
import type { Predicate } from "../src/core/predicates.ts";
import {
  childrenOf,
  kindOf,
  type NodeId,
  SyntaxKind,
} from "../src/core/syntax.ts";
import { TypeTable } from "../src/core/types.ts";
import {
  assertValidProject,
  checkModule,
  diagnosticsOf,
  loweredModule,
} from "./helpers.ts";

Deno.test("inference keeps a shared field requirement on an explicit union", () => {
  const checked = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "m.eff": `
type Int = int
type Flag = boolean
tagged type Left = { value: Int, left: Flag }
tagged type Right = { value: Int, right: Flag }
type Input = Left | Right
const requireInput = (value: Input): Int => value.value
const read = (input): Int => { const ignored = requireInput(input); input.value }
`,
    }),
    "",
    ["m.eff"],
  );
  assert(checked.ok);
  assertValidProject(checked.value);
});

Deno.test("successful branch joins and later match arms retain established facts", () => {
  const checked = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "m.eff": `
type Int = int
type Positive = int where (n) => n > 0
type Flag = boolean
error Invalid = {}
const guarded = (n: Int): Positive fails Invalid ~> {
  if (n > 0) {} else { fail(Invalid({})) }
  Positive(n)
}
const common = (n: Int, flag: Flag): Positive fails Invalid ~> {
  if (flag) { if (n > 0) {} else { fail(Invalid({})) } }
  else { if (n > 0) {} else { fail(Invalid({})) } }
  Positive(n)
}
const matched = (n: Positive): Positive => match (n) { 1 => 1, _ => n - 1 }
`,
    }),
    "",
    ["m.eff"],
  );
  assert(checked.ok);
  assertValidProject(checked.value);
});

function literalNode(text: string) {
  const parsed = parse("m.eff", text);
  assertEquals(parsed.diagnostics, []);
  const tree = parsed.tree;
  function find(node: NodeId): NodeId | undefined {
    if (kindOf(tree, node) === SyntaxKind.LiteralExpr) return node;
    for (const child of childrenOf(tree, node)) {
      const found = find(child);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const node = find(tree.root);
  assert(node !== undefined);
  return { tree, node };
}

const FALSE_PREDICATE: Predicate = { kind: "constant", value: false };

Deno.test("a constant fact stays after a scope that holds no local", () => {
  const { tree } = literalNode("const x = 0\n");
  const checker = RefinementChecker(
    tree,
    TypeTable(),
    "m",
    new Map(),
    newProofBudget(),
  );
  const scope = checker.snapshot();
  checker.addBranch(FALSE_PREDICATE);
  checker.leaveScope(scope);
  assertEquals(checker.snapshot().branches, [FALSE_PREDICATE]);
});

Deno.test("a not predicate of a refinement substitutes its operand", () => {
  const { tree, node } = literalNode("const x = 0\n");
  const id = "type:m#NotPositive" as TypeId;
  const positive: Predicate = {
    kind: "difference",
    left: { kind: "zero" },
    right: { kind: "field", path: [] },
    maximum: "-1",
  };
  const table = TypeTable().defineIdentity(
    id,
    TypeTable().int,
    false,
    false,
    { kind: "not", operand: positive },
  );
  const checker = RefinementChecker(
    tree,
    table,
    "m",
    new Map(),
    newProofBudget(),
  );
  assertEquals(checker.proveIdentity(node, id).status, "proved");
});

Deno.test("a not-equal condition proves a refinement that excludes the value", () => {
  const project = checkModule(`type Int = int
type NonZero = int where (n) => n !== 0
const guarded = (n: Int): NonZero => if (n !== 0) { NonZero(n) } else { NonZero(1) }
`);
  assertEquals(project.diagnostics, []);
});

Deno.test("B1: refined if and match block arms ending in const or empty report type-mismatch/003", () => {
  const head = `type Int = int
type Pos = int where (n) => n > 0
`;
  const ifConst = diagnosticsOf(
    `${head}export const f = (): Pos => if (true) { const a: Int = 1 } else { Pos(2) }\n`,
  );
  assertEquals(ifConst.map((d) => d.split(" ")[0]), ["type-mismatch/003"]);

  const ifEmpty = diagnosticsOf(
    `${head}export const f = (): Pos => if (true) {} else { Pos(2) }\n`,
  );
  assertEquals(ifEmpty.map((d) => d.split(" ")[0]), ["type-mismatch/003"]);

  const matchEmptyAndConst = diagnosticsOf(
    `${head}export const f = (n: Int): Pos =>
  match (n) {
    0 => {},
    1 => { const a: Int = 1 },
    _ => { Pos(2) }
  }\n`,
  );
  assertEquals(matchEmptyAndConst.map((d) => d.split(" ")[0]), [
    "type-mismatch/003",
    "type-mismatch/003",
  ]);
});

Deno.test("B1: valid and unproved refined block arms do not double-report", () => {
  const head = `type Int = int
type Bool = boolean
type Pos = int where (n) => n > 0
`;
  loweredModule(
    `${head}export const f = (b: Bool): Pos => if (b) { const a = 1\n Pos(a) } else { Pos(2) }\n`,
  );
  const unproved = diagnosticsOf(
    `${head}export const f = (): Pos => if (true) { 0 } else { Pos(2) }\n`,
  );
  assertEquals(unproved.length, 1);
  assertEquals(unproved[0].split(" ")[0], "type-mismatch/013");
});

Deno.test("B18: tryExpr catch bindings register in RefinementChecker and pass validation", () => {
  const source = `type Text = string
type EqLen = { a: Text, b: Text } where (r) => len(r.a) === len(r.b)
error MyErr = { msg: Text }
const risky = (): EqLen fails MyErr ~> fail(MyErr({ msg: "hi" }))
export const recover = (): EqLen ~>
  try {
    risky()
  } catch {
    MyErr(e) => EqLen({ a: e.msg, b: e.msg })
  }
`;
  loweredModule(source);

  const defectAndError = `type Text = string
type EqLen = { a: Text, b: Text } where (r) => len(r.a) === len(r.b)
error MyErr = { msg: Text }
const risky = (): EqLen fails MyErr ~> fail(MyErr({ msg: "hi" }))
export const recover = (): EqLen ~>
  try {
    risky()
  } catch {
    MyErr(e) => EqLen({ a: e.msg, b: e.msg }),
    Defect(d) => EqLen({ a: d.message, b: d.message })
  }
`;
  loweredModule(defectAndError);
});

function checkAndValidateRefinement(source: string): ModuleIR {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(
    checked.value.diagnostics.map((d) => `${d.code} ${d.message}`),
    [],
  );
  assertValidProject(checked.value);
  const lowered = lowerProject(checked.value).get("main");
  assert(lowered !== undefined && lowered.ok, JSON.stringify(lowered));
  const roundTripped: ModuleIR = JSON.parse(JSON.stringify(lowered.value));
  assertEquals(
    validateModule(roundTripped, new Map([["main.eff", source]])),
    [],
  );
  return roundTripped;
}

function cloneRefinementIr<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function refinementFnBody(ir: ModuleIR, name: string): Expr {
  const decl = ir.declarations.find(
    (d) => d.kind === "function" && d.name === name,
  );
  assert(decl !== undefined && decl.kind === "function", `missing fn ${name}`);
  return decl.body;
}

function refinementValidateMessages(ir: ModuleIR, source: string): string[] {
  return validateModule(ir, new Map([["m.eff", source]])).map(
    (d) => `${d.code} ${d.message}`,
  );
}

Deno.test("PRU3-1 checker: try body refinements do not leak into catch handlers", () => {
  const diags = diagnosticsOf(`
type Int = int
type Pos = int where (n) => n > 0
error E = {}
export const bad = (n: Int): Pos ~> try {
  if (n > 0) {} else { fail(E({})) }
  Pos(n)
} catch {
  E(_e) => Pos(n)
}
`);
  assertEquals(diags.map((d) => d.split(" ")[0]), ["type-mismatch/013"]);
});

Deno.test("PRU3-1 checker: sibling catch handler refinements do not leak into later handlers or Defect", () => {
  const diags = diagnosticsOf(`
type Int = int
type Pos = int where (n) => n > 0
error E = {}
error F = {}
error G = {}
const work = (n: Int): Int fails E | F ~> if (n === 0) { fail(E({})) } else { fail(F({})) }
export const badSibling = (n: Int): Pos fails G ~> try {
  work(n)
  Pos(1)
} catch {
  E(_e) => {
    if (n > 0) {} else { fail(G({})) }
    Pos(n)
  },
  F(_f) => Pos(n),
  Defect(_d) => Pos(n)
}
`);
  assertEquals(diags.map((d) => d.split(" ")[0]), [
    "type-mismatch/013",
    "type-mismatch/013",
  ]);
});

Deno.test("PRU3-1 checker: try body refinements do not leak into finally or past try", () => {
  const finallyLeak = diagnosticsOf(`
type Int = int
type Pos = int where (n) => n > 0
error E = {}
export const badFinally = (n: Int): Pos fails E ~> try {
  if (n > 0) {} else { fail(E({})) }
  Pos(n)
} finally {
  const _p = Pos(n)
}
`);
  assertEquals(finallyLeak.map((d) => d.split(" ")[0]), ["type-mismatch/013"]);

  const postTryLeak = diagnosticsOf(`
type Int = int
type Pos = int where (n) => n > 0
error E = {}
export const badAfter = (n: Int): Pos ~> {
  const _ignored = try {
    if (n > 0) {} else { fail(E({})) }
    Pos(n)
  } catch {
    E(_e) => Pos(1)
  }
  Pos(n)
}
`);
  assertEquals(postTryLeak.map((d) => d.split(" ")[0]), ["type-mismatch/013"]);
});

Deno.test("PRU3-1 checker & validator: non-block catch handler proves refined expected type from binding", () => {
  checkAndValidateRefinement(`
type Int = int
type Pos = int where (n) => n > 0
type Box = { a: int } where (b) => b.a > 0
error E = { r: Box }
export const f = (n: Int): Pos ~> try {
  if (n > 0) { Pos(n) } else { fail(E({ r: { a: 1 } })) }
} catch {
  E(e) => e.r.a
}
`);
});

Deno.test("PRU3-1 validator: rejects forged proofs leaking try body, sibling handler, and ensure body facts", () => {
  const catchSource = `
type Int = int
type Pos = int where (n) => n > 0
error E = {}
export const f = (n: Int): Pos ~> try {
  if (n > 0) {} else { fail(E({})) }
  Pos(n)
} catch {
  E(_e) => Pos(1)
}
`;
  const catchIr = cloneRefinementIr(loweredModule(catchSource));
  const catchBody = refinementFnBody(catchIr, "f");
  assert(catchBody.kind === "catch" && catchBody.body.kind === "block");
  Object.assign(catchBody.handlers[0], {
    body: cloneRefinementIr(catchBody.body.result),
  });
  const catchFindings = validateModule(
    catchIr,
    new Map([["m.eff", catchSource]]),
  );
  assert(
    catchFindings.length > 0,
    "validator must reject forged proof leaked from try body into catch handler",
  );

  const siblingSource = `
type Int = int
type Pos = int where (n) => n > 0
error E = {}
error F = {}
error G = {}
const work = (n: Int): Int fails E | F ~> if (n === 0) { fail(E({})) } else { fail(F({})) }
export const f = (n: Int): Pos fails G ~> try {
  work(n)
  Pos(1)
} catch {
  E(_e) => {
    if (n > 0) {} else { fail(G({})) }
    Pos(n)
  },
  F(_f) => Pos(1),
  Defect(_d) => Pos(1)
}
`;
  const siblingIr = cloneRefinementIr(loweredModule(siblingSource));
  const siblingCatch = refinementFnBody(siblingIr, "f");
  assert(
    siblingCatch.kind === "catch" &&
      siblingCatch.handlers[0].body.kind === "block",
  );
  const proved = cloneRefinementIr(siblingCatch.handlers[0].body.result);
  Object.assign(siblingCatch.handlers[1], { body: cloneRefinementIr(proved) });
  assert(siblingCatch.defect !== undefined);
  Object.assign(siblingCatch.defect, { body: cloneRefinementIr(proved) });
  const siblingFindings = validateModule(
    siblingIr,
    new Map([["m.eff", siblingSource]]),
  );
  assert(
    siblingFindings.length >= 2,
    `expected validator rejections for sibling handler and defect arm, got ${
      JSON.stringify(siblingFindings)
    }`,
  );

  const ensureSource = `
type Int = int
type Pos = int where (n) => n > 0
error E = {}
export const f = (n: Int): Pos fails E ~> try {
  if (n > 0) {} else { fail(E({})) }
  Pos(n)
} finally {
  const _p: Pos = Pos(1)
}
`;
  const ensureIr = cloneRefinementIr(loweredModule(ensureSource));
  const ensureExpr = refinementFnBody(ensureIr, "f");
  assert(
    ensureExpr.kind === "ensure" &&
      ensureExpr.body.kind === "block" &&
      ensureExpr.finalizer.kind === "closure" &&
      ensureExpr.finalizer.body.kind === "block",
  );
  Object.assign(ensureExpr.finalizer.body.steps[0], {
    value: cloneRefinementIr(ensureExpr.body.result),
  });
  const ensureFindings = validateModule(
    ensureIr,
    new Map([["m.eff", ensureSource]]),
  );
  assert(
    ensureFindings.length > 0,
    "validator must reject forged proof leaked from ensure body into finalizer",
  );
});

Deno.test("B17: explicit record fields prove field refinements and pass validation", () => {
  checkAndValidateRefinement(`type Pos = int where (n) => n > 0
type NonEmpty = string where (s) => len(s) > 0
type Box = { x: Pos }
type LabelBox = { s: NonEmpty }

export const makeBox = (): Box => {
  const x = 1
  ({ x: x })
}
export const makeLabel = (): LabelBox => {
  const s = "ok"
  ({ s: s })
}
export const updateBox = (b: Box): Box => {
  const x = 2
  ({ ...b, x: x })
}
`);

  const bad = diagnosticsOf(`type Pos = int where (n) => n > 0
type Box = { x: Pos }
export const bad = (): Box => {
  const x = 0
  ({ x: x })
}
`);
  assert(
    bad.some((d) => d.startsWith("type-mismatch/013")),
    JSON.stringify(bad),
  );
});

Deno.test("V1: non-decimal integer literals in refinement conditions agree in checker and validator", () => {
  checkAndValidateRefinement(`type Int = int
type Pos = int where (n) => n > 0
type Small = int where (n) => n < 10
type Hundred = int where (n) => n < 100

export const decFloat = (n: Int): Pos =>
  if (n < 10.0) { if (n > 0) { Pos(n) } else { Pos(1) } } else { Pos(1) }

export const sciInt = (n: Int): Pos =>
  if (n < 1e2) { if (n > 0) { Pos(n) } else { Pos(1) } } else { Pos(1) }

export const proveFromFloat = (n: Int): Small =>
  if (n < 10.0) { Small(n) } else { Small(1) }

export const proveFromSci = (n: Int): Hundred =>
  if (n < 1e2) { Hundred(n) } else { Hundred(1) }

export const nonIntFloat = (n: Int): Pos =>
  if (n < 10.5) { if (n > 0) { Pos(n) } else { Pos(1) } } else { Pos(1) }
`);

  // Non-integer float 10.5 cannot establish Small (n < 10).
  const bad = diagnosticsOf(`type Int = int
type Small = int where (n) => n < 10
export const f = (n: Int): Small => if (n < 10.5) { Small(n) } else { Small(1) }
`);
  assert(
    bad.some((d) => d.startsWith("type-mismatch/013")),
    JSON.stringify(bad),
  );
});

Deno.test("V1 validator: forged number-typed literal cannot establish an integer proof fact", () => {
  const source = `type Int = int
type Small = int where (n) => n < 10
export const f = (n: Int): Small => if (n < 10) { Small(n) } else { Small(1) }
`;
  const forged = cloneRefinementIr(loweredModule(source));
  const body = refinementFnBody(forged, "f");
  assert(body.kind === "if");
  assert(body.condition.kind === "binary");
  assert(body.condition.right.kind === "literal");
  Object.assign(body.condition.right, {
    type: { kind: "primitive", name: "number" },
  });
  const msgs = refinementValidateMessages(forged, source);
  assert(
    msgs.some((m) => m.includes("proof") || m.includes("certificate")),
    JSON.stringify(msgs),
  );
});

Deno.test("V2: error fields work in integerPath, typeAssumptionsAt, and aliasing in both checker and validator", () => {
  checkAndValidateRefinement(`type Int = int
type Pos = int where (n) => n > 0
error PlainErr = { n: Int }
error PosErr = { n: Pos }

const failPlain = (n: Int): Int fails PlainErr ~> fail(PlainErr({ n: n }))
const failPos = (n: Pos): Int fails PosErr ~> fail(PosErr({ n: n }))

export const guardErrField = (n: Int): Pos ~>
  try {
    failPlain(n)
    Pos(1)
  } catch {
    PlainErr(e) => if (e.n < 10) { if (e.n > 0) { Pos(e.n) } else { Pos(1) } } else { Pos(1) }
  }

export const refinedErrField = (n: Pos): Pos ~>
  try {
    failPos(n)
    Pos(1)
  } catch {
    PosErr(e) => Pos(e.n + 1)
  }

export const aliasErrField = (n: Int): Pos ~>
  try {
    failPlain(n)
    Pos(1)
  } catch {
    PlainErr(e) => {
      const copy = e
      if (e.n > 0) { Pos(copy.n) } else { Pos(1) }
    }
  }
`);
});

Deno.test("V3: tagged record aliasing and nominal constructors agree in checker and validator", () => {
  checkAndValidateRefinement(`type Int = int
type Num = number
type Pos = int where (n) => n > 0
type Gt5 = int where (n) => n > 5
tagged type Row = { value: int } where (row) => row.value > 0
error Stop = {}
type Domain = Row | Stop

export const aliasCopy = (r: Row): Pos => {
  const copy = r
  Pos(copy.value)
}

export const aliasUseEquation = (r: Row): Gt5 => {
  const copy = r
  if (r.value > 5) { Gt5(copy.value) } else { Gt5(6) }
}

export const implicitTagged = (): Gt5 => {
  const r: Row = ({ value: 7 })
  Gt5(r.value)
}

export const explicitTagged = (): Gt5 => {
  const r = Row({ value: 7 })
  Gt5(r.value)
}

export const explicitIdentity = (): Gt5 => {
  const p = Pos(7)
  Gt5(p)
}

type RawBox = { n: int }

export const closedUnitAndNum = (b: RawBox): Pos => {
  const d = 10ms
  if (b.n < Num(10)) { if (b.n > 0) { Pos(b.n) } else { Pos(1) } } else { Pos(1) }
}
`);
});

Deno.test("V4: setRef, schemaEncode, and schemaMake accept refined proofs in validator", () => {
  checkAndValidateRefinement(`type RawBox = { n: int }
type Pos = int where (n) => n > 0

const posSchema: Schema<Pos> = schema()

export const writeRef = (b: RawBox): void ~> {
  const r = makeRef(Pos(1))
  setRef(r, 2)
  if (b.n > 0) { setRef(r, b.n) }
}

export const encodePos = (): Pos fails SchemaError ~>
  schemaEncode(posSchema, 1)

export const makePos = (): Pos fails SchemaIssue ~>
  schemaMake(posSchema, 1)
`);
});

Deno.test("V5: exhaustive matches attach refinement proofs to arm bodies, not subjects", () => {
  checkAndValidateRefinement(`type OptInt = Option<int>
type MaybeInt = int | null
type OptStr = Option<string>
type MaybeStr = string | null
type AnyInt = int where (n) => 0 <= 1
type ValidLen = string where (s) => len(s) >= 0

service Source {
  readOpt(): OptInt
}

export const optAny = (x: OptInt): AnyInt => match x { Some(value) => value, None => 1 }
export const nullAny = (x: MaybeInt): AnyInt => match x { null => 1, present => present }
export const optLen = (x: OptStr): ValidLen => match x { Some(value) => value, None => "a" }
export const nullLen = (x: MaybeStr): ValidLen => match x { null => "a", present => present }
export const effOptAny = (): AnyInt with Source.readOpt ~>
  match Source.readOpt() { Some(value) => value, None => 1 }
`);

  const bad = diagnosticsOf(`type OptInt = Option<int>
type Pos = int where (n) => n > 0
export const bad = (x: OptInt): Pos => match x { Some(value) => value, None => 1 }
`);
  assert(
    bad.some((d) => d.startsWith("type-mismatch/013")),
    JSON.stringify(bad),
  );
});

Deno.test("V6: clearDerivedFacts in blocks matches between checker and validator", () => {
  checkAndValidateRefinement(`type Int = int
type Flag = boolean
type Pos = int where (n) => n > 0
type Rec = { a: Int }
error Stop = {}

service Clock {
  tick(): void
  getRec(): Rec
}

export const constIf = (n: Int, flag: Flag): Pos with Clock.tick ~>
  if (n > 0) {
    const _u = if (flag) { Clock.tick() } else { Clock.tick() }
    Pos(n)
  } else {
    Pos(1)
  }

export const parenIf = (n: Int, flag: Flag): Pos with Clock.tick ~>
  if (n > 0) {
    (if (flag) { Clock.tick() } else { Clock.tick() })
    Pos(n)
  } else {
    Pos(1)
  }

export const fallbackStep = (n: Int, opt: Option<void>): Pos with Clock.tick ~>
  if (n > 0) {
    match opt { Some(value) => value, None => Clock.tick() }
    Pos(n)
  } else {
    Pos(1)
  }

export const innerFinalEffect = (n: Int, flag: Flag): Pos fails Stop with Clock.tick ~>
  if (n > 0) {
    if (flag) { Clock.tick() } else { fail(Stop({})) }
    Pos(n)
  } else {
    Pos(1)
  }

export const recordBindEffect = (n: Int, flag: Flag): Pos with Clock.getRec ~> {
  const record = Clock.getRec()
  const a = record.a
  const ok = if (a > 0) { Pos(a) } else { Pos(1) }
  if (n > 0) {
    const next = if (flag) { Clock.getRec() } else { Clock.getRec() }
    const b = next.a
    Pos(n)
  } else {
    ok
  }
}

export const clearedEffectConst = (n: Int): Pos with Clock.tick ~>
  if (n > 0) {
    const _u = Clock.tick()
    if (n > 1) { Pos(n) } else { Pos(1) }
  } else {
    Pos(1)
  }
`);
});
