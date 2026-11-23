// Regression tests for Wave 1 unit CRU6: closed-unit boundaries (B12.1-B12.3),
// shorthand record field refinement proofs (B17), checker-validator parity
// (V1-V10), and unannotated `fold` pure-to-effect lifting parity (B6.4).

import { assert, assertEquals } from "@std/assert";
import { checkProject, lowerProject, memoryHost } from "../src/core/mod.ts";
import {
  DURATION_ID,
  type Expr,
  INSTANT_ID,
  type ModuleIR,
} from "../src/core/ir.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { assertValidProject, diagnosticsOf, loweredModule } from "./helpers.ts";

function checkAndValidate(source: string): ModuleIR {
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

function checkAndValidateFiles(
  files: Readonly<Record<string, string>>,
  entries: readonly string[],
): void {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    entries,
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(
    checked.value.diagnostics.map((d) => `${d.code} ${d.message}`),
    [],
  );
  assertValidProject(checked.value);
}

function cloneIr(ir: ModuleIR): ModuleIR {
  return JSON.parse(JSON.stringify(ir));
}

function validateMessages(ir: ModuleIR, source: string): string[] {
  return validateModule(ir, new Map([["m.eff", source]])).map(
    (d) => `${d.code} ${d.message}`,
  );
}

function functionBody(ir: ModuleIR, name: string): Expr {
  const decl = ir.declarations.find(
    (d) => d.kind === "function" && d.name === name,
  );
  assert(decl !== undefined && decl.kind === "function", `missing fn ${name}`);
  return decl.body;
}

// ------------------------------------------------------------------ B12.1

Deno.test("B12.1: data builtins reject unions containing Duration or Instant", () => {
  const head = `type Int = int
type Text = string
type DurOrInt = Duration | Int
type InstOrInt = Instant | Int
type DurAlias = Duration
type NestedDur = DurAlias | Int
`;
  const rejected = [
    `${head}export const f = (d: DurOrInt): Int => div(d, 2)\n`,
    `${head}export const f = (d: DurOrInt): Int => div(2, d)\n`,
    `${head}export const f = (d: DurOrInt): Int => trunc(d)\n`,
    `${head}export const f = (d: DurOrInt): Int => floor(d)\n`,
    `${head}export const f = (d: DurOrInt): Int => round(d)\n`,
    `${head}export const f = (d: DurOrInt): Int => ceil(d)\n`,
    `${head}export const f = (d: DurOrInt): Text => text(d)\n`,
    `${head}export const f = (xs: Int[], d: DurOrInt): Option<Int> => at(xs, d)\n`,
    `${head}export const f = (t: InstOrInt): Int => div(t, 2)\n`,
    `${head}export const f = (t: InstOrInt): Text => text(t)\n`,
    `${head}export const f = (xs: Int[], t: InstOrInt): Option<Int> => at(xs, t)\n`,
    `${head}export const f = (d: NestedDur): Int => div(d, 2)\n`,
  ];
  for (const source of rejected) {
    const diags = diagnosticsOf(source);
    assert(
      diags.length > 0 && diags.every((d) => d.startsWith("type-mismatch/003")),
      `expected type-mismatch/003 for:\n${source}\ngot: ${
        JSON.stringify(diags)
      }`,
    );
  }

  // An array of Durations with a plain int index remains valid.
  checkAndValidate(`type Int = int
export const firstDur = (xs: Duration[]): Option<Duration> => at(xs, 0)
`);
});

Deno.test("B12.1 validator: forged IR passing a closed-unit union to div, text, or at is rejected", () => {
  const source = `type Int = int
type Text = string
export const f = (x: Int): Int => div(x, 2)
export const g = (x: Int): Text => text(x)
export const h = (xs: Int[], x: Int): Option<Int> => at(xs, x)
`;
  const base = loweredModule(source);

  for (const unitId of [DURATION_ID, INSTANT_ID]) {
    const unionType = {
      kind: "union" as const,
      members: [
        { kind: "named" as const, id: unitId },
        { kind: "primitive" as const, name: "int" as const },
      ],
    };
    const forged = cloneIr(base);
    for (const decl of forged.declarations) {
      if (decl.kind !== "function") continue;
      const lastIndex = decl.parameters.length - 1;
      const param = decl.parameters[lastIndex];
      const newParams = decl.parameters.map((p, i) =>
        i === lastIndex ? { ...p, type: unionType } : p
      );
      const newTypeParams = decl.type.parameters.map((t, i) =>
        i === lastIndex ? unionType : t
      );
      const call = decl.body;
      assert(call.kind === "call");
      const newArgs = call.arguments.map((arg) =>
        arg.kind === "reference" && arg.target === param.id
          ? { ...arg, type: unionType }
          : arg
      );
      Object.assign(decl, {
        parameters: newParams,
        type: { ...decl.type, parameters: newTypeParams },
        body: { ...call, arguments: newArgs },
      });
    }
    const msgs = validateMessages(forged, source);
    assert(
      msgs.some((m) => m.includes("div does not take a closed unit argument")),
      JSON.stringify(msgs),
    );
    assert(
      msgs.some((m) => m.includes("text does not take a closed unit argument")),
      JSON.stringify(msgs),
    );
    assert(
      msgs.some((m) => m.includes("at does not take a closed unit argument")),
      JSON.stringify(msgs),
    );
  }
});

// ------------------------------------------------------------------ B12.2

Deno.test("B12.2: checked entry Duration parameter rejects bare int and nested raw int", () => {
  const bare = diagnosticsOf(`
export const wait = (d): Duration => d + 1ms
export const bad = (): Duration fails SchemaError => wait(5)
`);
  assert(
    bare.some((d) =>
      d.startsWith("type-mismatch/003") && d.includes("Duration is expected")
    ),
    JSON.stringify(bare),
  );

  const nested = diagnosticsOf(`
export const waitRec = (c): Duration => c.d + 1ms
export const bad = (): Duration fails SchemaError => waitRec({ d: 5 })
`);
  assert(
    nested.some((d) =>
      d.startsWith("type-mismatch/003") && d.includes("Duration is expected")
    ),
    JSON.stringify(nested),
  );

  // Duration and unknown still fit a checked Duration entry.
  checkAndValidate(`
export const wait = (d): Duration => d + 1ms
export const okDur = (): Duration fails SchemaError => wait(5s)
export const okUnknown = (raw: unknown): Duration fails SchemaError => wait(raw)
export const waitRec = (c): Duration => c.d + 1ms
export const okRecUnknown = (raw: unknown): Duration fails SchemaError => waitRec({ d: raw })
`);
});

Deno.test("B12.2 validator: forged IR calling checked Duration entry with bare int is rejected", () => {
  const source = `export const wait = (d): Duration => d + 1ms
export const caller = (raw: unknown): Duration fails SchemaError => wait(raw)
`;
  const forged = cloneIr(loweredModule(source));
  const caller = forged.declarations.find(
    (d) => d.kind === "function" && d.name === "caller",
  );
  assert(caller !== undefined && caller.kind === "function");
  assert(caller.body.kind === "call");
  const argSpan = caller.body.arguments[0].span;
  Object.assign(caller.body, {
    arguments: [
      {
        kind: "literal",
        value: 5,
        type: { kind: "primitive", name: "int" },
        execution: "pure",
        effects: { failures: [], requirements: [] },
        span: argSpan,
      },
    ],
  });
  const msgs = validateMessages(forged, source);
  assert(
    msgs.some((m) =>
      m.startsWith("validation/002") && m.includes("does not fit the parameter")
    ),
    JSON.stringify(msgs),
  );
});

// ------------------------------------------------------------------ B12.3

Deno.test("B12.3: Instant match rejects bare int and duration literal patterns, allows wildcard", () => {
  const intPat = diagnosticsOf(`type Int = int
export const f = (t: Instant): Int => match t { 0 => 1, _ => 2 }
`);
  assertEquals(intPat, [
    "pattern/003 0 does not belong to the subject (an Instant)",
  ]);

  const durPat = diagnosticsOf(`type Int = int
export const f = (t: Instant): Int => match t { 1s => 1, _ => 2 }
`);
  assertEquals(durPat, [
    "pattern/003 1s does not belong to the subject (an Instant)",
  ]);

  checkAndValidate(`type Int = int
export const f = (t: Instant): Int => match t { _ => 2 }
`);
});

Deno.test("B12.3 validator: forged IR matching Instant with bare int literal is rejected", () => {
  const source = `type Int = int
export const f = (t: Instant): Int => match t { _ => 2 }
`;
  const forged = cloneIr(loweredModule(source));
  const body = functionBody(forged, "f");
  assert(body.kind === "match");
  const wildArm = body.arms[0];
  Object.assign(body, {
    arms: [
      {
        pattern: { kind: "literal", value: 0, span: wildArm.pattern.span },
        body: wildArm.body,
      },
      wildArm,
    ],
  });
  const msgs = validateMessages(forged, source);
  assert(
    msgs.some((m) =>
      m.startsWith("validation/002") &&
      m.includes("the literal 0 does not belong to the subject")
    ),
    JSON.stringify(msgs),
  );
});

// ------------------------------------------------------------------ B17

Deno.test("B17: shorthand record fields prove field refinements and pass validation", () => {
  checkAndValidate(`type Pos = int where n => n > 0
type NonEmpty = string where s => len(s) > 0
type Box = { x: Pos }
type LabelBox = { s: NonEmpty }

export const makeBox = (): Box => {
  const x = 1
  ({ x })
}
export const makeLabel = (): LabelBox => {
  const s = "ok"
  ({ s })
}
export const updateBox = (b: Box): Box => {
  const x = 2
  ({ ...b, x })
}
`);

  const bad = diagnosticsOf(`type Pos = int where n => n > 0
type Box = { x: Pos }
export const bad = (): Box => {
  const x = 0
  ({ x })
}
`);
  assert(
    bad.some((d) => d.startsWith("type-mismatch/013")),
    JSON.stringify(bad),
  );
});

// ------------------------------------------------------------------ V1

Deno.test("V1: non-decimal integer literals in refinement conditions agree in checker and validator", () => {
  checkAndValidate(`type Int = int
type Pos = int where n => n > 0
type Small = int where n => n < 10
type Hundred = int where n => n < 100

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
type Small = int where n => n < 10
export const f = (n: Int): Small => if (n < 10.5) { Small(n) } else { Small(1) }
`);
  assert(
    bad.some((d) => d.startsWith("type-mismatch/013")),
    JSON.stringify(bad),
  );
});

Deno.test("V1 validator: forged number-typed literal cannot establish an integer proof fact", () => {
  const source = `type Int = int
type Small = int where n => n < 10
export const f = (n: Int): Small => if (n < 10) { Small(n) } else { Small(1) }
`;
  const forged = cloneIr(loweredModule(source));
  const body = functionBody(forged, "f");
  assert(body.kind === "if");
  assert(body.condition.kind === "binary");
  assert(body.condition.right.kind === "literal");
  Object.assign(body.condition.right, {
    type: { kind: "primitive", name: "number" },
  });
  const msgs = validateMessages(forged, source);
  assert(
    msgs.some((m) => m.includes("proof") || m.includes("certificate")),
    JSON.stringify(msgs),
  );
});

// ------------------------------------------------------------------ V2

Deno.test("V2: error fields work in integerPath, typeAssumptionsAt, and aliasing in both checker and validator", () => {
  checkAndValidate(`type Int = int
type Pos = int where n => n > 0
error PlainErr = { n: Int }
error PosErr = { n: Pos }

const failPlain = (n: Int): Int fails PlainErr => fail(PlainErr({ n: n }))
const failPos = (n: Pos): Int fails PosErr => fail(PosErr({ n: n }))

export const guardErrField = (n: Int): Pos =>
  try {
    failPlain(n)
    Pos(1)
  } catch {
    PlainErr(e) => if (e.n < 10) { if (e.n > 0) { Pos(e.n) } else { Pos(1) } } else { Pos(1) }
  }

export const refinedErrField = (n: Pos): Pos =>
  try {
    failPos(n)
    Pos(1)
  } catch {
    PosErr(e) => Pos(e.n + 1)
  }

export const aliasErrField = (n: Int): Pos =>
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

// ------------------------------------------------------------------ V3

Deno.test("V3: tagged record aliasing and nominal constructors agree in checker and validator", () => {
  checkAndValidate(`type Int = int
type Num = number
type Pos = int where n => n > 0
type Gt5 = int where n => n > 5
type Row = { value: int } where row => row.value > 0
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

// ------------------------------------------------------------------ V4

Deno.test("V4: setRef, schemaEncode, and schemaMake accept refined proofs in validator", () => {
  checkAndValidate(`type RawBox = { n: int }
type Pos = int where n => n > 0

const posSchema: Schema<Pos> = schema()

export const writeRef = (b: RawBox): void => {
  const r = makeRef(Pos(1))
  setRef(r, 2)
  if (b.n > 0) { setRef(r, b.n) } else {}
}

export const encodePos = (): Pos fails SchemaError =>
  schemaEncode(posSchema, 1)

export const makePos = (): Pos fails SchemaIssue =>
  schemaMake(posSchema, 1)
`);
});

// ------------------------------------------------------------------ V5

Deno.test("V5: optionFallback attaches taken-arm refinement proofs to taken body, not subject", () => {
  checkAndValidate(`type OptInt = Option<int>
type MaybeInt = int | null
type OptStr = Option<string>
type MaybeStr = string | null
type AnyInt = int where n => 0 <= 1
type ValidLen = string where s => len(s) >= 0

service Source {
  readOpt(): OptInt
}

export const optAny = (x: OptInt): AnyInt => x ?? 1
export const nullAny = (x: MaybeInt): AnyInt => x ?? 1
export const optLen = (x: OptStr): ValidLen => x ?? "a"
export const nullLen = (x: MaybeStr): ValidLen => x ?? "a"
export const effOptAny = (): AnyInt with Source.readOpt => Source.readOpt() ?? 1
`);

  const bad = diagnosticsOf(`type OptInt = Option<int>
type Pos = int where n => n > 0
export const bad = (x: OptInt): Pos => x ?? 1
`);
  assert(
    bad.some((d) => d.startsWith("type-mismatch/013")),
    JSON.stringify(bad),
  );
});

// ------------------------------------------------------------------ V6

Deno.test("V6: clearDerivedFacts in blocks matches between checker and validator", () => {
  checkAndValidate(`type Int = int
type Flag = boolean
type Pos = int where n => n > 0
type Rec = { a: Int }
error Stop = {}

service Clock {
  tick(): void
  getRec(): Rec
}

export const constIf = (n: Int, flag: Flag): Pos with Clock.tick =>
  if (n > 0) {
    const _u = if (flag) { Clock.tick() } else { Clock.tick() }
    Pos(n)
  } else {
    Pos(1)
  }

export const parenIf = (n: Int, flag: Flag): Pos with Clock.tick =>
  if (n > 0) {
    (if (flag) { Clock.tick() } else { Clock.tick() })
    Pos(n)
  } else {
    Pos(1)
  }

export const fallbackStep = (n: Int, opt: Option<void>): Pos with Clock.tick =>
  if (n > 0) {
    opt ?? Clock.tick()
    Pos(n)
  } else {
    Pos(1)
  }

export const innerFinalEffect = (n: Int, flag: Flag): Pos fails Stop with Clock.tick =>
  if (n > 0) {
    if (flag) { Clock.tick() } else { fail(Stop({})) }
    Pos(n)
  } else {
    Pos(1)
  }

export const recordBindEffect = (n: Int, flag: Flag): Pos with Clock.getRec => {
  const { a } = Clock.getRec()
  const ok = if (a > 0) { Pos(a) } else { Pos(1) }
  if (n > 0) {
    const { a: b } = if (flag) { Clock.getRec() } else { Clock.getRec() }
    Pos(n)
  } else {
    ok
  }
}

export const clearedEffectConst = (n: Int): Pos with Clock.tick =>
  if (n > 0) {
    const _u = Clock.tick()
    if (n > 1) { Pos(n) } else { Pos(1) }
  } else {
    Pos(1)
  }
`);
});

// ------------------------------------------------------------------ V7 & V8

Deno.test("V7 & V8: makeRef and unfold match checker widening on inline literal unions and literal identities", () => {
  checkAndValidate(`type Text = string
type OptText = string | null
type Box = { mode: "a" | "b" }
type OptBox = { mode: "a" | "b" | null }
type Tag = "a"
type Mode = "a" | "b"

export const refInlineUnion = (b: Box): Ref<Text> => makeRef(b.mode)
export const refNullableUnion = (b: OptBox): Ref<OptText> => makeRef(b.mode)
export const refIdentityLit = (t: Tag): Ref<Tag> => makeRef(t)
export const refAliasUnion = (m: Mode): Ref<Mode> => makeRef(m)

export const unfoldInlineUnion = (b: Box): Stream<Text> =>
  unfold(b.mode, (s): Option<[Text, Text]> =>
    if (s === "a") { Some([s, "b"]) } else { None }
  )

export const unfoldIdentityLit = (t: Tag): Stream<Tag> =>
  unfold(t, (s: Tag): Option<[Tag, Tag]> =>
    if (s === "a") { None } else { Some([s, s]) }
  )

export const unfoldAliasUnion = (m: Mode): Stream<Mode> =>
  unfold(m, (s: Mode): Option<[Mode, Mode]> =>
    if (s === "a") { None } else { Some([s, s]) }
  )
`);
});

// ------------------------------------------------------------------ V9

Deno.test("V9: borrowedReferences unfolds transparent function aliases", () => {
  checkAndValidateFiles(
    {
      "effektive.json": JSON.stringify({
        host: { files: { interface: "./host.effi", module: "./host.ts" } },
      }),
      "host.effi": `export opaque type Handle
export type Text = string
export service Files {
  open(): Handle
  read(borrow handle: Handle): Text
  close(borrow handle: Handle): void
}
`,
      "main.eff": `import { Handle, Files, Text } from "host:files"

type BorrowFn = (borrow handle: Handle) => Text with Files.read

const impl = (borrow handle: Handle): Text with Files.read =>
  Files.read(handle)

const callBorrow: BorrowFn = impl

export const run = (): Text with Files.open | Files.read | Files.close =>
  using (h = Files.open()) { callBorrow(h) } finally { Files.close(h) }
`,
    },
    ["main.eff"],
  );
});

// ------------------------------------------------------------------ V10

Deno.test("V10: schemaRecursive rejects if/match/pipe around self in checker and accepts parens", () => {
  const head = `type Int = int
type Node = { value: Int, next?: Node }
const intSchema: Schema<Int> = schema()
`;
  const withIf = diagnosticsOf(`${head}
export const badIf: Schema<Node> = schemaRecursive((self: Schema<Node>): Schema<Node> =>
  schemaStruct({
    value: intSchema,
    next: schemaOptionalKey(if (true) { self } else { self }),
  })
)
`);
  assert(
    withIf.some((d) =>
      d.startsWith("type-mismatch/010") &&
      d.includes("recursive schema self")
    ),
    JSON.stringify(withIf),
  );

  const withMatch = diagnosticsOf(`${head}
export const badMatch: Schema<Node> = schemaRecursive((self: Schema<Node>): Schema<Node> =>
  schemaStruct({
    value: intSchema,
    next: schemaOptionalKey(match true { true => self, false => self }),
  })
)
`);
  assert(
    withMatch.some((d) =>
      d.startsWith("type-mismatch/010") &&
      d.includes("recursive schema self")
    ),
    JSON.stringify(withMatch),
  );

  const withPipe = diagnosticsOf(`${head}
export const badPipe: Schema<Node> = schemaRecursive((self: Schema<Node>): Schema<Node> =>
  schemaStruct({
    value: intSchema,
    next: self |> schemaOptionalKey,
  })
)
`);
  assert(
    withPipe.some((d) =>
      d.startsWith("type-mismatch/010") &&
      d.includes("recursive schema self")
    ),
    JSON.stringify(withPipe),
  );

  // Parentheses around self or around the body remain accepted in both checker and validator.
  checkAndValidate(`${head}
export const okParens: Schema<Node> = schemaRecursive((self: Schema<Node>): Schema<Node> =>
  (schemaStruct({
    value: intSchema,
    next: schemaOptionalKey((self)),
  }))
)
`);
});

// ------------------------------------------------------------------ B6.4

Deno.test("B6.4: unannotated and named fold callbacks lifting PureFn to EffFn pass validation", () => {
  checkAndValidate(`type Int = int
service Clock {
  tick(n: Int): Int
}

type EffFn = () => Int with Clock.tick

const pureFn = (): Int => 1
const effFn = (): Int with Clock.tick => Clock.tick(0)
const stepFn = (_acc: EffFn, _x: EffFn): pure () => Int => pureFn

export const foldUnann = (): EffFn =>
  fold([effFn], effFn, (acc, _) => pureFn)

export const foldEffUnann = (): EffFn with Clock.tick =>
  fold([effFn], effFn, (acc, _) => { Clock.tick(1); pureFn })

export const foldNamed = (): EffFn =>
  fold([effFn], effFn, stepFn)
`);
});

Deno.test("B6.4 validator: forged fold callback with incompatible return type is still rejected", () => {
  const source = `type Int = int
type PureFn = pure () => Int
type EffFn = () => Int
const pureFn: PureFn = () => 1
const effFn: EffFn = () => 1
export const f = (): EffFn => fold([effFn], effFn, (acc, _) => pureFn)
`;
  const forged = cloneIr(loweredModule(source));
  const body = functionBody(forged, "f");
  assert(body.kind === "call");
  const cb = body.arguments[2];
  assert(cb.kind === "closure");
  assert(cb.type.kind === "function");
  Object.assign(cb, {
    body: {
      kind: "literal",
      value: 42,
      type: { kind: "primitive", name: "int" },
      execution: "pure",
      effects: { failures: [], requirements: [] },
      span: cb.body.span,
    },
    type: {
      ...cb.type,
      result: { kind: "primitive", name: "int" },
    },
  });
  const msgs = validateMessages(forged, source);
  assert(
    msgs.some((m) =>
      m.startsWith("validation/002") && m.includes("does not fit the parameter")
    ),
    JSON.stringify(msgs),
  );
});
