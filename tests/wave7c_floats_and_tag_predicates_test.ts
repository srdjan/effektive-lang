import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  checkProject,
  emitModule,
  generateReplayHarness,
  lowerModule,
  memoryHost,
  type ModuleIR,
} from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";
import {
  entails,
  equalsLiteral,
  finiteFloatToScaled,
  negateFiniteNumber,
  normalizeFiniteNumber,
  not,
  or,
  type Predicate,
  realComparison,
  showPredicate,
} from "../src/core/predicates.ts";
import { verifyCertificate } from "../src/core/validate/predicates.ts";

function checkFiles(
  files: Readonly<Record<string, string>>,
  entries?: readonly string[],
) {
  const withConfig = "effektive.json" in files
    ? files
    : { "effektive.json": "{}", ...files };
  const entryList = entries ??
    Object.keys(withConfig).filter((k) => k.endsWith(".eff")).sort();
  const checked = checkProject(memoryHost(withConfig), "", entryList);
  assert(checked.ok, JSON.stringify(checked));
  return checked.value;
}

function lowerAndEmit(
  files: Readonly<Record<string, string>>,
  moduleName = "m",
) {
  const checked = checkFiles(files);
  assertEquals(checked.diagnostics, [], JSON.stringify(checked.diagnostics));
  const lowered = lowerModule(checked, moduleName);
  assert(lowered.ok, JSON.stringify(lowered));
  const sources = new Map<string, string>(
    Object.entries(files).filter(([k]) => k.endsWith(".eff")),
  );
  const validation = validateModule(lowered.value, sources);
  assertEquals(validation, [], JSON.stringify(validation));
  const emitted = emitModule(lowered.value);
  assert(emitted.ok, JSON.stringify(emitted));
  return { checked, ir: lowered.value, ts: emitted.value.text, sources };
}

// ------------------------------------------------------------------ P4a & P4b: Finite floats & real-difference refinements

Deno.test("P4a/b: Schema.Finite, float where refinements, stacked float nominals, and exact IEEE-754 order", () => {
  const { ir, ts } = lowerAndEmit({
    "m.eff": `export type Int = int
export type Rate = number
export type NonZeroRate = Rate where (x) => x !== 0 "rate must be non-zero"
export type PositiveRate = NonZeroRate where (x) => x > 0
export type UnitInterval = number where (p) => p >= 0 && p <= 1
export type DiscountFactor = number where (x) => x > 0 && x <= 1
export type Celsius = number where (t) => t >= -273.15
export type FloatBand = { lo: number, hi: number } where (r) => r.lo <= r.hi && r.lo >= 0 && r.hi <= 1
export type MixedCap = { count: int, cap: number } where (r) => r.count <= r.cap
export type HalfExact = number where (x) => x >= 0.5 && x <= 1.5

export const unitFromDiscount = (d: DiscountFactor): UnitInterval => UnitInterval(d)
export const nonZeroFromDiscount = (d: DiscountFactor): NonZeroRate => NonZeroRate(Rate(d))
export const positiveLit = (): PositiveRate => PositiveRate(NonZeroRate(Rate(0.25)))
export const boiling = (): Celsius => Celsius(100)
export const absoluteZero = (): Celsius => Celsius(-273.15)
export const validBand = (): FloatBand => FloatBand({ lo: 0.25, hi: 0.75 })
export const validMixed = (): MixedCap => MixedCap({ count: 3, cap: 3.5 })
export const aliasBand = (b: FloatBand): UnitInterval => {
  const lo = b.lo
  UnitInterval(lo)
}
export const matchHalf = (x: Rate): HalfExact => match x {
  0.5 => HalfExact(x),
  1.25 => HalfExact(x),
  _ => HalfExact(1),
}
export const fromGuarded = (x: Rate): DiscountFactor =>
  if (x > 0 && x <= 1) { DiscountFactor(x) } else { DiscountFactor(1) }
`,
  });
  assertEquals(ir.version, 17);
  assertStringIncludes(ts, "export const Rate = Schema.Finite;");
  assertStringIncludes(ts, "Number.isFinite($t0)");
  assertStringIncludes(ts, '"rate must be non-zero"');
  assertStringIncludes(ts, 'Number.isFinite($t0["hi"])');
  assertStringIncludes(ts, 'Number.isFinite($t0["lo"])');
});

Deno.test("P4b: strict vs non-strict float bounds and exact binary64 semantics prevent unsound proofs", () => {
  const checked = checkFiles({
    "m.eff": `export type UnitInterval = number where (p) => p >= 0 && p <= 1
export type DiscountFactor = number where (x) => x > 0 && x <= 1
export type AlmostPointOne = number where (x) => x >= 0.100000000000000005
export type AbovePointOne = number where (x) => x > 0.1
export type ClearlyAbovePointOne = number where (x) => x >= 0.10000000000000002

// 0 satisfies UnitInterval, so UnitInterval must NOT prove DiscountFactor (x > 0).
export const badStrict = (p: UnitInterval): DiscountFactor => DiscountFactor(p)
// 0.100000000000000005 rounds to the EXACT same IEEE-754 float as 0.1!
export const badIeeeSame = (x: AlmostPointOne): AbovePointOne => AbovePointOne(x)
// 0.10000000000000002 is strictly greater than 0.1 in IEEE-754 binary64!
export const goodIeeeNext = (x: ClearlyAbovePointOne): AbovePointOne => AbovePointOne(x)
// Literal 0 fails x > 0.
export const badZero = (): DiscountFactor => DiscountFactor(0)
// Literal 1.001 fails x <= 1.
export const badOver = (): DiscountFactor => DiscountFactor(1.001)
`,
  });
  assertEquals(
    checked.diagnostics.map((d) => [d.code, d.message]),
    [
      [
        "type-mismatch/013",
        "the value of DiscountFactor does not prove the required refinement DiscountFactor",
      ],
      [
        "type-mismatch/013",
        "the value of AbovePointOne does not prove the required refinement AbovePointOne",
      ],
      [
        "type-mismatch/013",
        "the value of DiscountFactor does not satisfy the required refinement DiscountFactor",
      ],
      [
        "type-mismatch/013",
        "the value of DiscountFactor does not satisfy the required refinement DiscountFactor",
      ],
    ],
  );
});

Deno.test("P4b: uninhabited float refinements (declaration/023) and unsupported float syntax (declaration/018)", () => {
  const unsat = checkFiles({
    "m.eff": `export type Bad1 = number where (x) => x > 1 && x < 1
export type Bad2 = number where (x) => x > 1 && x <= 1
export type Bad3 = number where (x) => x >= 0.5 && x < 0.5
export type Bad4 = { a: number, b: number } where (r) => r.a < r.b && r.b <= r.a
export type Bad5 = number where (x) => x === 1 && x === 2
`,
  });
  assertEquals(
    unsat.diagnostics.map((d) => d.code),
    [
      "declaration/023",
      "declaration/023",
      "declaration/023",
      "declaration/023",
      "declaration/023",
    ],
  );

  const syntax = checkFiles({
    "m.eff": `export type BadArith = number where (x) => x + 1 > 0
export type BadNegVar = number where (x) => -x > 0
export type BadInf = number where (x) => x > 1e400
export type BadDur = number where (x) => x > 5ms
export type BadStr = number where (x) => x === "a"
export type BadBool = number where (x) => x === true
export type BadNonNum = { x: number, s: string } where (r) => r.x <= r.s
`,
  });
  assertEquals(
    syntax.diagnostics.map((d) => [d.code, d.message]),
    [
      [
        "declaration/018",
        "a floating-point refinement supports only direct value and constant comparisons",
      ],
      [
        "declaration/018",
        "a floating-point refinement supports only direct value and constant comparisons",
      ],
      ["declaration/018", "a refinement needs finite numeric literals"],
      ["syntax/005", "number literal is not a finite value"],
      [
        "declaration/018",
        "a floating-point refinement cannot compare duration literals",
      ],
      ["declaration/018", "a string comparison requires a `string` value"],
      ["declaration/018", "a boolean comparison requires a `boolean` value"],
      [
        "declaration/018",
        "a compared value must have type `int` or `number`",
      ],
    ],
  );
});

// ------------------------------------------------------------------ P4c: Non-zero float `/` precondition

Deno.test("P4c: float division requires compile-time non-zero proof for number, int, and Duration / Duration", () => {
  const { ts } = lowerAndEmit({
    "m.eff": `export type Int = int
export type Rate = number
export type NonZeroRate = Rate where (x) => x !== 0
export type NonZeroInt = Int where (n) => n !== 0
export type PosDuration = Duration where (d) => d > 0ms

export const reciprocal = (x: NonZeroRate): Rate => Rate(1 / x)
export const guardedRate = (x: Rate): Rate => if (x !== 0) { Rate(1 / x) } else { Rate(0) }
export const fromInt = (n: NonZeroInt): Rate => Rate(1 / n)
export const byLit = (x: Rate): Rate => Rate(x / 0.5)
export const durRatio = (a: Duration, b: PosDuration): Rate => Rate(a / b)
export const durGuarded = (a: Duration, b: Duration): Rate =>
  if (b !== 0ms) { Rate(a / b) } else { Rate(0) }
`,
  });
  assertStringIncludes(
    ts,
    "export const reciprocal = (x: NonZeroRate): Rate => 1 / x;",
  );

  const bad = checkFiles({
    "m.eff": `export type Int = int
export type Rate = number
export const divZero = (): Rate => Rate(1 / 0)
export const nanZero = (): Rate => Rate(0 / 0)
export const floatZero = (): Rate => Rate(1 / 0.0)
export const unguardedRate = (x: Rate): Rate => Rate(1 / x)
export const unguardedInt = (a: Int, b: Int): Rate => Rate(a / b)
export const unguardedDur = (a: Duration, b: Duration): Rate => Rate(a / b)
`,
  });
  assertEquals(bad.diagnostics.length, 6);
  for (const d of bad.diagnostics) {
    assertEquals(d.code, "type-mismatch/013");
    assertStringIncludes(d.message, "the divisor");
  }
});

// ------------------------------------------------------------------ P4d: Zero-RangeError bounded rounding

Deno.test("P4d: bounded round/floor/ceil/trunc attach SAFE_INT_ID and elide $int(...)", () => {
  const { ts } = lowerAndEmit({
    "m.eff": `export type Int = int
export type Rate = number
export type Probability = Rate where (p) => p >= 0 && p <= 1
export type Scale = Rate where (s) => s >= 1 && s <= 1000
export type BoundedCents = int where (c) => c >= 0 && c <= 1000000000
export type Percent = int where (p) => p >= 0 && p <= 100

export const pctPoints = (p: Probability): Int => round(Rate(p) * 100)
export const scaledFloor = (p: Probability): Int => floor(Rate(p) * 1000)
export const negCeil = (p: Probability): Int => ceil(-Rate(p) * 50)
export const sumTrunc = (a: Probability, b: Probability): Int => trunc(Rate(a) + Rate(b))
export const diffTrunc = (a: Probability, b: Probability): Int => trunc(Rate(a) - Rate(b))
export const mulPair = (a: Probability, b: Scale): Int => round(Rate(a) * Rate(b))
export const divScale = (p: Probability, s: Scale): Int => round(Rate(p) / Rate(s))
export const divSmall = (p: Probability): Int => round(Rate(p) / 0.5)
export const zeroMul = (p: Probability): Int => round(0 * Rate(p))
export const discountCents = (base: BoundedCents, pct: Percent): Int =>
  round(base * BoundedCents(pct) / 100)
export const fromInt = (n: Int): Int => round(n)
export const nested = (x: Rate): Int => floor(ceil(x) / 2)
export const guardedRound = (x: Rate): Int =>
  if (x >= -1000 && x <= 1000) { round(x) } else { 0 }
export const unboundedRound = (x: Rate): Int => round(x)
`,
  });
  assertStringIncludes(
    ts,
    "export const pctPoints = (p: Probability): Int => $round(p * 100);",
  );
  assertStringIncludes(
    ts,
    "export const scaledFloor = (p: Probability): Int => Math.floor(p * 1000) + 0;",
  );
  assertStringIncludes(
    ts,
    "export const negCeil = (p: Probability): Int => Math.ceil((0 - p) * 50) + 0;",
  );
  assertStringIncludes(
    ts,
    "export const sumTrunc = (a: Probability, b: Probability): Int =>\n  Math.trunc(a + b) + 0;",
  );
  assertStringIncludes(
    ts,
    "export const diffTrunc = (a: Probability, b: Probability): Int =>\n  Math.trunc(a - b) + 0;",
  );
  assertStringIncludes(
    ts,
    "export const mulPair = (a: Probability, b: Scale): Int => $round(a * b);",
  );
  assertStringIncludes(
    ts,
    "export const divScale = (p: Probability, s: Scale): Int => $round(p / s);",
  );
  assertStringIncludes(
    ts,
    "export const divSmall = (p: Probability): Int => $round(p / 0.5);",
  );
  assertStringIncludes(
    ts,
    "export const zeroMul = (p: Probability): Int => $round(0 * p);",
  );
  assertStringIncludes(
    ts,
    "export const fromInt = (n: Int): Int => $round(n);",
  );
  assertStringIncludes(
    ts,
    "export const nested = (x: Rate): Int =>\n  Math.floor($int(Math.ceil(x) + 0) / 2) + 0;",
  );
  assertStringIncludes(
    ts,
    "export const guardedRound = (x: Rate): Int =>\n  x >= 0 - 1000 && x <= 1000 ? $round(x) : 0;",
  );
  assertStringIncludes(
    ts,
    "export const unboundedRound = (x: Rate): Int => $int($round(x));",
  );
});

// ------------------------------------------------------------------ P8: Tag- and boolean-coupled where predicates

Deno.test("P8: tag- and boolean-coupled where predicates prove invariants on literals, branches, matches, and updates", () => {
  const { ts } = lowerAndEmit({
    "m.eff": `export type Int = int
export type Percent = int where (n) => n >= 1 && n <= 100
export type Positive = int where (n) => n >= 1
export type DiscountRaw = { kind: "percent" | "fixed", amount: int }
export sealed type Discount = { kind: "percent" | "fixed", amount: int } where (d) => d.amount > 0 && (d.kind !== "percent" || d.amount <= 100) "percent discounts must be 1..100"
export type FixedDiscount = { kind: "percent" | "fixed", amount: int } where (d) => d.kind === "fixed"
export type RetryConfig = { active: boolean, retries: int } where (r) => r.retries >= 0 && (r.active === false || r.retries >= 1)
export type ActiveOnly = { active: boolean, retries: int } where (r) => r.active && r.retries >= 1
export type TrueFlag = boolean where (b) => b === true

export const mkPercent = (): Discount => Discount({ kind: "percent", amount: 25 })
export const mkFixed = (): Discount => Discount({ kind: "fixed", amount: 5000 })
export const mkLocalAlias = (): Discount => {
  const raw: DiscountRaw = { kind: "percent", amount: 50 }
  Discount(raw)
}
export const mkUpdated = (d: Discount): Discount =>
  if (d.kind === "fixed") { Discount({ ...d, amount: 999 }) } else { d }
export const extractPercentIf = (d: Discount): Percent =>
  if (d.kind === "percent") { Percent(d.amount) } else { Percent(1) }
export const extractPercentMatch = (d: Discount): Percent =>
  match d.kind {
    "percent" => Percent(d.amount),
    "fixed" => Percent(1),
  }
export const proveClosedComplement = (d: Discount): FixedDiscount =>
  if (d.kind !== "percent") { FixedDiscount(d) } else { FixedDiscount({ kind: "fixed", amount: 1 }) }
export const mkRetryOn = (): RetryConfig => RetryConfig({ active: true, retries: 3 })
export const mkRetryOff = (): RetryConfig => RetryConfig({ active: false, retries: 0 })
export const retriesWhenActive = (r: RetryConfig): Positive =>
  if (r.active) { Positive(r.retries) } else { Positive(1) }
export const retriesWhenNotOff = (r: RetryConfig): Positive =>
  if (r.active !== false) { Positive(r.retries) } else { Positive(1) }
export const activeFlag = (a: ActiveOnly): TrueFlag =>
  if (!a.active) { TrueFlag(true) } else { TrueFlag(a.active) }
`,
  });
  assertStringIncludes(ts, '"percent discounts must be 1..100"');
  assertStringIncludes(ts, '$t0["kind"] === "percent"');
  assertStringIncludes(ts, '$t0["active"] === false');
});

Deno.test("P8: rejects violated literals, uninhabited tag/boolean predicates, lifecycle unsat, and redundant guards", () => {
  const violated = checkFiles({
    "m.eff":
      `export type Discount = { kind: "percent" | "fixed", amount: int } where (d) => d.amount > 0 && (d.kind !== "percent" || d.amount <= 100)
export type RetryConfig = { active: boolean, retries: int } where (r) => r.retries >= 0 && (r.active === false || r.retries >= 1)
export const badPct = (): Discount => Discount({ kind: "percent", amount: 150 })
export const badRetry = (): RetryConfig => RetryConfig({ active: true, retries: 0 })
`,
  });
  assertEquals(
    violated.diagnostics.map((d) => d.code),
    ["type-mismatch/013", "type-mismatch/013"],
  );

  const unsat = checkFiles({
    "m.eff":
      `export type Bad1 = { kind: "percent" | "fixed", amount: int } where (d) => d.kind === "percent" && d.kind === "fixed"
export type Bad2 = { kind: "percent" | "fixed", amount: int } where (d) => d.kind !== "percent" && d.kind !== "fixed"
export type Bad3 = { kind: "percent" | "fixed", amount: int } where (d) => d.kind === "other"
export type Bad4 = { active: boolean } where (r) => r.active === true && r.active === false
export type Bad5 = { active: boolean } where (r) => r.active !== true && r.active !== false
`,
  });
  assertEquals(
    unsat.diagnostics.map((d) => d.code),
    [
      "declaration/023",
      "declaration/023",
      "declaration/023",
      "declaration/023",
      "declaration/023",
    ],
  );

  const lcUnsat = checkFiles({
    "m.eff":
      `export tagged type Impossible = { kind: "a" | "b", n: int } where (s) => s.kind === "a" && s.kind === "b"
export lifecycle Flow {
  initial Impossible
  terminal Impossible
}
`,
  });
  assertEquals(lcUnsat.diagnostics.map((d) => d.code), ["lifecycle/004"]);

  const redundant = checkFiles({
    "effektive.json": JSON.stringify({
      architecture: [{ from: "m", forbidRedundantGuards: true }],
    }),
    "m.eff": `export type Int = int
export type ActiveOnly = { active: boolean, n: int } where (r) => r.active && r.n > 0
export const f = (a: ActiveOnly): Int =>
  if (a.active) { Int(a.n) } else { 0 }
`,
  });
  assertEquals(redundant.diagnostics.map((d) => d.code), ["refinement/001"]);
});

// ------------------------------------------------------------------ Solver & certificate direct unit tests

Deno.test("P4/P8 solver primitives: normalizeFiniteNumber, negateFiniteNumber, finiteFloatToScaled, realComparison, showPredicate, verifyCertificate", () => {
  assertEquals(normalizeFiniteNumber(-0), { ok: true, value: "0" });
  assertEquals(normalizeFiniteNumber(0.5), { ok: true, value: "0.5" });
  assertEquals(normalizeFiniteNumber(Number.NaN).ok, false);
  assertEquals(normalizeFiniteNumber(Number.POSITIVE_INFINITY).ok, false);
  assertEquals(negateFiniteNumber("0"), "0");
  assertEquals(negateFiniteNumber("-0.5"), "0.5");
  assertEquals(negateFiniteNumber("1.5"), "-1.5");

  // Subnormals, normals, negative values, and exact 2^1074 scaling.
  assertEquals(finiteFloatToScaled(0), 0n);
  assertEquals(finiteFloatToScaled(-0), 0n);
  assertEquals(finiteFloatToScaled(Number.MIN_VALUE), 1n);
  assertEquals(finiteFloatToScaled(1), 1n << 1074n);
  assertEquals(finiteFloatToScaled(0.5), 1n << 1073n);
  assertEquals(finiteFloatToScaled(-1), -(1n << 1074n));

  // showPredicate formatting for real-difference & equals-literal.
  const lt = realComparison(
    { kind: "term", term: { kind: "input" } },
    "<",
    { kind: "const", value: 1 },
  );
  assert(lt.ok);
  assertEquals(showPredicate(lt.value), "value < 1");
  const ge = realComparison(
    { kind: "term", term: { kind: "field", path: ["x"] } },
    ">=",
    { kind: "const", value: 0.5 },
  );
  assert(ge.ok);
  assertEquals(showPredicate(ge.value), "x >= 0.5");
  const pair = realComparison(
    { kind: "term", term: { kind: "field", path: ["lo"] } },
    "<=",
    { kind: "term", term: { kind: "field", path: ["hi"] } },
  );
  assert(pair.ok);
  assertEquals(showPredicate(pair.value), "lo <= hi");
  assertEquals(showPredicate(equalsLiteral([], true)), "value === true");
  assertEquals(showPredicate(not(equalsLiteral([], true))), "value !== true");
  assertEquals(
    showPredicate(equalsLiteral(["kind"], "percent")),
    'kind === "percent"',
  );
  assertEquals(
    showPredicate(not(equalsLiteral(["kind"], "percent"))),
    'kind !== "percent"',
  );

  // Direct entails + independent verifyCertificate round-trip for real-negative-cycle and literal-conflict.
  const assump = or([
    equalsLiteral(["kind"], "percent"),
    equalsLiteral(["kind"], "fixed"),
  ]);
  const goal = not(equalsLiteral(["kind"], "other"));
  const res = entails(assump, goal, { maxSteps: 1024 });
  assert(res.ok && res.value.status === "proved");
  const verified = verifyCertificate(assump, goal, res.value.certificate, {
    maxSteps: 1024,
  });
  assert(verified.ok);

  // Boolean exhaustion conflict (`b !== true && b !== false` -> unsat).
  const boolUnsat = entails(
    {
      kind: "and",
      operands: [
        not(equalsLiteral(["b"], true)),
        not(equalsLiteral(["b"], false)),
      ],
    },
    { kind: "constant", value: false },
    { maxSteps: 1024 },
  );
  assert(boolUnsat.ok && boolUnsat.value.status === "proved");
  assert(
    verifyCertificate(
      {
        kind: "and",
        operands: [
          not(equalsLiteral(["b"], true)),
          not(equalsLiteral(["b"], false)),
        ],
      },
      { kind: "constant", value: false },
      boolUnsat.value.certificate,
      { maxSteps: 1024 },
    ).ok,
  );
});

// ------------------------------------------------------------------ Independent validator forged-IR rejections

Deno.test("P4d validator rejects old rounding certificates at floating-point bounds", () => {
  const source = Deno.readTextFileSync(
    new URL("../fixtures/e2e/cli/rounding-overflow/math.eff", import.meta.url),
  );
  const { ir, sources } = lowerAndEmit({ "math.eff": source }, "math");
  const forged: ModuleIR = {
    ...ir,
    declarations: ir.declarations.map((declaration) => {
      if (declaration.kind !== "function") return declaration;
      const constraints = declaration.name === "roundedPair"
        ? [[0, 1], [0, 2], [0, 3], [0, 4]]
        : declaration.name === "roundedProduct" ||
            declaration.name === "roundedQuotient"
        ? [[1, 0], [2, 0]]
        : [];
      return {
        ...declaration,
        body: {
          ...declaration.body,
          proofs: [{
            target: "type:effect/SafeInt",
            certificate: {
              claim: "proved",
              proof: constraints.length > 0
                ? {
                  kind: "split",
                  cases: constraints.map((cycle) => ({
                    kind: "real-negative-cycle",
                    constraints: cycle,
                  })),
                }
                : { kind: "false" },
            },
          }],
        },
      };
    }),
  };
  const errors = validateModule(forged, sources);
  assertEquals(errors.length, 7);
  for (const error of errors) {
    assertStringIncludes(error.message, ".body.proofs: the proof");
  }
});

Deno.test("P4/P8 validator rejects forged IR for float /, round SAFE_INT, real-difference, equals-literal, and certificates", () => {
  // 1. Forged missing NON_ZERO_NUMBER_ID proof on float `/` and `Duration / Duration`.
  {
    const { ir, sources } = lowerAndEmit({
      "m.eff": `export type Rate = number
export type NonZeroRate = Rate where (x) => x !== 0
export type PosDur = Duration where (d) => d > 0ms
export const inv = (x: NonZeroRate): Rate => Rate(1 / x)
export const ratio = (a: Duration, b: PosDur): Rate => Rate(a / b)
`,
    });
    const forged = structuredClone(ir) as unknown as {
      declarations: {
        kind: string;
        name: string;
        body?: { value?: { right?: { proofs?: unknown } } };
      }[];
    };
    for (const d of forged.declarations) {
      if (d.kind === "function" && (d.name === "inv" || d.name === "ratio")) {
        delete d.body?.value?.right?.proofs;
      }
    }
    const errs = validateModule(forged as unknown as ModuleIR, sources);
    assertEquals(errs.length, 2);
    assertStringIncludes(errs[0].message, "type:effect/NonZeroNumber");
    assertStringIncludes(errs[1].message, "type:effect/NonZeroNumber");
  }

  // 2. Forged SAFE_INT_ID proof on unbounded round(x).
  {
    const { ir, sources } = lowerAndEmit({
      "m.eff": `export type Int = int
export type Rate = number
export type Probability = Rate where (p) => p >= 0 && p <= 1
export const safe = (p: Probability): Int => round(Rate(p) * 100)
export const unsafe = (x: Rate): Int => round(x)
`,
    });
    const forged = structuredClone(ir) as unknown as {
      declarations: {
        kind: string;
        name: string;
        body?: { proofs?: unknown };
      }[];
    };
    const safeDecl = forged.declarations.find((d) => d.name === "safe");
    const unsafeDecl = forged.declarations.find((d) => d.name === "unsafe");
    assert(safeDecl?.body?.proofs !== undefined);
    unsafeDecl!.body!.proofs = structuredClone(safeDecl!.body!.proofs);
    const errs = validateModule(forged as unknown as ModuleIR, sources);
    assert(
      errs.length >= 1,
      "expected forged SAFE_INT on unbounded round to fail",
    );
    assertStringIncludes(errs[0].message, "proof certificate is invalid");
  }

  // 3. Forged malformed real-difference and equals-literal predicates on TypeDecl.
  const baseSource =
    `export type R = { x: number, k: string, b: boolean, n: int } where (r) => r.x > 0\n`;
  const { ir: baseIr, sources: baseSources } = lowerAndEmit({
    "m.eff": baseSource,
  });
  const badPredicates: readonly (readonly [unknown, string])[] = [
    [
      {
        kind: "real-difference",
        left: { kind: "field", path: ["x"] },
        right: { kind: "zero" },
        maximum: "0",
        strict: "yes",
      },
      "strict flag must be a boolean",
    ],
    [
      {
        kind: "real-difference",
        left: { kind: "field", path: ["x"] },
        right: { kind: "zero" },
        maximum: "-0",
        strict: false,
      },
      "normalized finite number",
    ],
    [
      {
        kind: "real-difference",
        left: { kind: "field", path: ["x"] },
        right: { kind: "field", path: ["n"] },
        maximum: "1",
        strict: false,
      },
      "must have zero maximum",
    ],
    [
      {
        kind: "real-difference",
        left: { kind: "field", path: ["k"] },
        right: { kind: "zero" },
        maximum: "1",
        strict: false,
      },
      "must have type int or number",
    ],
    [
      { kind: "equals-literal", path: [123], value: "a" },
      "must be a string list",
    ],
    [
      { kind: "equals-literal", path: ["k"], value: 42 },
      "must be a string or boolean",
    ],
    [
      { kind: "equals-literal", path: ["n"], value: "a" },
      "requires a string value",
    ],
    [
      { kind: "equals-literal", path: ["k"], value: true },
      "requires a boolean value",
    ],
    [
      {
        kind: "and",
        operands: [
          { kind: "equals-literal", path: ["k"], value: "a" },
          { kind: "equals-literal", path: ["k"], value: "b" },
        ],
      },
      "unsatisfiable",
    ],
  ];
  for (const [pred, expected] of badPredicates) {
    const forged = structuredClone(baseIr) as unknown as {
      declarations: { predicate?: unknown }[];
    };
    forged.declarations[0].predicate = pred;
    const errs = validateModule(forged as unknown as ModuleIR, baseSources);
    assert(errs.length >= 1, `expected rejection for ${expected}`);
    assertStringIncludes(errs[0].message, expected);
  }

  // 4. Forged invalid real-negative-cycle and literal-conflict certificates in verifyCertificate.
  const realAssump: Predicate = {
    kind: "real-difference",
    left: { kind: "input" },
    right: { kind: "zero" },
    maximum: "1",
    strict: false,
  };
  const realGoal: Predicate = {
    kind: "real-difference",
    left: { kind: "input" },
    right: { kind: "zero" },
    maximum: "2",
    strict: false,
  };
  for (
    const badProof of [
      { kind: "real-negative-cycle", constraints: [] },
      { kind: "real-negative-cycle", constraints: [99] },
      { kind: "real-negative-cycle", constraints: [0] },
      { kind: "real-negative-cycle", constraints: [0, 0] },
      { kind: "literal-conflict", left: 0, right: 1 },
    ] as const
  ) {
    const v = verifyCertificate(
      realAssump,
      realGoal,
      { claim: "proved", proof: badProof as never },
      { maxSteps: 100 },
    );
    assertEquals(
      v.ok,
      false,
      `expected invalid proof: ${JSON.stringify(badProof)}`,
    );
  }

  // Mismatched path and non-conflicting literal-conflict certificates.
  const litAssump: Predicate = {
    kind: "and",
    operands: [
      equalsLiteral(["a"], "x"),
      equalsLiteral(["b"], "y"),
      equalsLiteral(["a"], "x"),
    ],
  };
  assertEquals(
    verifyCertificate(
      litAssump,
      { kind: "constant", value: false },
      {
        claim: "proved",
        proof: { kind: "literal-conflict", left: 0, right: 1 },
      },
      { maxSteps: 100 },
    ).ok,
    false,
  );
  assertEquals(
    verifyCertificate(
      litAssump,
      { kind: "constant", value: false },
      {
        claim: "proved",
        proof: { kind: "literal-conflict", left: 0, right: 2 },
      },
      { maxSteps: 100 },
    ).ok,
    false,
  );
});

// ------------------------------------------------------------------ Replay harness generation for P4 & P8

Deno.test("P4/P8 replay harness emits float bounds, Number.isFinite filter, equals-literal filter, and tightened record fields", () => {
  const { checked, ir } = lowerAndEmit({
    "m.eff": `export type Rate = number
export type NonZeroRate = Rate where (x) => x !== 0
export type DiscountFactor = Rate where (x) => x > 0 && x <= 1
export type Discount = { kind: "percent" | "fixed", amount: int } where (d) => d.amount > 0 && (d.kind !== "percent" || d.amount <= 100)

export const reciprocal = (x: NonZeroRate): Rate => Rate(1 / x)
export const applyFactor = (x: DiscountFactor): Rate => Rate(x) * 100
export const applyDiscount = (d: Discount): Discount => d
`,
  });
  const harness = generateReplayHarness(
    checked,
    new Map([["m", ir]]),
    { seed: 1, samples: 8 },
  );
  assertEquals(harness.runnableCount, 3);
  assertStringIncludes(harness.code, "Schema.isGreaterThan(0)");
  assertStringIncludes(harness.code, "Schema.isLessThanOrEqualTo(1)");
  assertStringIncludes(harness.code, "Number.isFinite($v)");
  assertStringIncludes(harness.code, '$v["kind"] === "percent"');
  assertStringIncludes(
    harness.code,
    "Schema.isBetween({ minimum: 1, maximum: 249 })",
  );
});

Deno.test("P4/P8 edge cases: solver errors, malformed predicates, lifecycle field prefixing, record updates, and float replay hints", () => {
  // 1. realComparison error paths, const-vs-const folding (all 6 ops), and self-term folding.
  assertEquals(
    realComparison({ kind: "const", value: Number.NaN }, "<", {
      kind: "const",
      value: 1,
    }).ok,
    false,
  );
  assertEquals(
    realComparison({ kind: "const", value: 1 }, "<", {
      kind: "const",
      value: Number.POSITIVE_INFINITY,
    }).ok,
    false,
  );
  assertEquals(
    realComparison(
      { kind: "term", term: { kind: "field", path: [] } },
      "<",
      { kind: "const", value: 1 },
    ).ok,
    false,
  );
  assertEquals(
    realComparison(
      { kind: "const", value: 1 },
      "<",
      { kind: "term", term: { kind: "field", path: [] } },
    ).ok,
    false,
  );
  for (
    const [op, expected] of [
      ["<", true],
      ["<=", true],
      [">", false],
      [">=", false],
      ["===", false],
      ["!==", true],
    ] as const
  ) {
    const r = realComparison(
      { kind: "const", value: 0.5 },
      op,
      { kind: "const", value: 1.5 },
    );
    assertEquals(r, { ok: true, value: { kind: "constant", value: expected } });
  }
  const selfLt = realComparison(
    { kind: "term", term: { kind: "input" } },
    "<",
    { kind: "term", term: { kind: "input" } },
  );
  assertEquals(selfLt, { ok: true, value: { kind: "constant", value: false } });
  const selfLe = realComparison(
    { kind: "term", term: { kind: "input" } },
    "<=",
    { kind: "term", term: { kind: "input" } },
  );
  assertEquals(selfLe, { ok: true, value: { kind: "constant", value: true } });

  // 2. entails & verifyCertificate reject malformed real-difference & equals-literal predicates.
  const malformedPreds: readonly unknown[] = [
    {
      kind: "real-difference",
      left: { kind: "field", path: [] },
      right: { kind: "zero" },
      maximum: "0",
      strict: false,
    },
    {
      kind: "real-difference",
      left: { kind: "input" },
      right: { kind: "field", path: [] },
      maximum: "0",
      strict: false,
    },
    {
      kind: "real-difference",
      left: { kind: "input" },
      right: { kind: "zero" },
      maximum: "0",
      strict: "no",
    },
    {
      kind: "real-difference",
      left: { kind: "input" },
      right: { kind: "zero" },
      maximum: " 1 ",
      strict: false,
    },
    {
      kind: "real-difference",
      left: { kind: "input" },
      right: { kind: "zero" },
      maximum: "NaN",
      strict: false,
    },
    {
      kind: "real-difference",
      left: { kind: "input" },
      right: { kind: "zero" },
      maximum: "-0",
      strict: false,
    },
    {
      kind: "real-difference",
      left: { kind: "input" },
      right: { kind: "field", path: ["a"] },
      maximum: "1",
      strict: false,
    },
    {
      kind: "equals-literal",
      path: [1],
      value: "a",
    },
    {
      kind: "equals-literal",
      path: ["k"],
      value: 123,
    },
  ];
  for (const bad of malformedPreds) {
    assertEquals(
      entails(bad as Predicate, { kind: "constant", value: false }, {
        maxSteps: 64,
      }).ok,
      false,
    );
    assertEquals(
      verifyCertificate(
        bad as Predicate,
        { kind: "constant", value: false },
        { claim: "proved", proof: { kind: "false" } },
        { maxSteps: 64 },
      ).ok,
      false,
    );
  }

  // 3. predicate_source edge cases: const discrete ops, len() in real comparison, unary ! on float.
  const { ir, checked } = lowerAndEmit({
    "m.eff": `export type Int = int
export type Rate = number
export type NonEmptyCap = { label: string, cap: number } where (r) => len(r.label) <= r.cap && r.cap >= 0 && r.cap <= 100
export type TagFlag = { tag: "ok" | "err", flag: boolean } where (r) => "a" !== "b" && (r.tag === "ok" || r.flag === false)
export type FloatBand = { lo: number, hi: number, count: int } where (r) => r.lo >= 0 && r.lo >= 0.25 && r.hi <= 10 && r.hi <= 5 && r.lo <= r.hi && r.count >= 0 && r.count <= 20 && r.count <= 10

export const mkCap = (): NonEmptyCap => NonEmptyCap({ label: "hi", cap: 5.5 })
export const mkTag = (): TagFlag => TagFlag({ tag: "ok", flag: true })
export const updateBand = (b: FloatBand): FloatBand =>
  FloatBand({ ...b, count: 5 })
export const constFloatBranch = (x: Rate): Rate =>
  if (0.5 < 1.5 && 0.5 <= 1.5 && 2.5 > 1.5 && 2.5 >= 1.5 && 1.5 === 1.5 && 1.5 !== 2.5) {
    x
  } else {
    Rate(0)
  }
export const checkBand = (b: FloatBand): FloatBand => b
`,
  });
  const harness = generateReplayHarness(
    checked,
    new Map([["m", ir]]),
    { seed: 3, samples: 4 },
  );
  assertEquals(harness.runnableCount, 5);
  assertStringIncludes(harness.code, 'Number.isFinite($v["lo"])');
  assertStringIncludes(harness.code, 'Number.isFinite($v["hi"])');

  const sourceErrs = checkFiles({
    "m.eff": `export type Bad1 = number where (x) => !x > 0
export type Bad2 = { a: number } where (r) => r.a <= r.missing
export type Bad3 = { a: number } where (r) => r.a <= len(r.a)
`,
  });
  assert(sourceErrs.diagnostics.length >= 3);

  // 4. Lifecycle carrying nested refined real-difference & equals-literal fields (prefixPredicate + validator parity).
  const lcOk = lowerAndEmit({
    "m.eff":
      `export type ActiveTag = { kind: "a" | "b", flag: boolean } where (t) => t.kind === "a" && t.flag
export type BoundedRate = number where (x) => x >= 0.5 && x <= 1
export tagged type Pending = { tag: ActiveTag, rate: BoundedRate, note: string } where (p) => p.rate >= 0.5
export tagged type Done = { rate: BoundedRate }

export lifecycle Job {
  initial Pending
  terminal Done
  Pending -> Done
}

export const finishJob = (p: Pending): Done => Done({ rate: p.rate })
`,
  });
  assertEquals(lcOk.checked.diagnostics, []);

  // Lifecycle states with nested field refinements contradicting outer where clauses (prefixPredicate in lifecycle + validate).
  const lcBad = checkFiles({
    "m.eff":
      `export type OnlyA = { kind: "a" | "b" } where (t) => t.kind === "a"
export type HighRate = number where (x) => x >= 0.75
export tagged type BrokenFloat = { tag: OnlyA, rate: HighRate } where (p) => p.rate <= 0.5
export tagged type BrokenTag = { tag: OnlyA, rate: HighRate } where (p) => p.tag.kind === "b"
export lifecycle BrokenFlow {
  initial BrokenFloat
  terminal BrokenTag
  BrokenFloat -> BrokenTag
}
`,
  });
  assertEquals(lcBad.diagnostics.map((d) => d.code), [
    "lifecycle/004",
    "lifecycle/004",
  ]);
});
