import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost, Program } from "../src/core/frontend.ts";
import { emitModule } from "../src/core/typescript.ts";
import { assertValidProject, checkModule } from "./helpers.ts";

function check(text: string) {
  return checkModule(text);
}

function checkWithConfig(
  config: Record<string, unknown>,
  files: Record<string, string>,
  entries: readonly string[],
) {
  const result = checkProject(
    memoryHost({
      "effektive.json": JSON.stringify(config),
      ...files,
    }),
    "",
    entries,
  );
  assert(result.ok, JSON.stringify(result));
  return result.value;
}

// ------------------------------------------------------------------ P2: Stacked nominal refinements

Deno.test("P2: stacked int, string, tagged, and closed-unit refinements check, validate, and emit", () => {
  const checked = check(`
export type SmallPositive = PositiveCents where (c) => c <= 100
export type PositiveCents = Cents where (c) => c > 0
export type Cents = int
export type AliasCents = Cents
export type BigCents = AliasCents where (c) => c >= 1000

export type NonEmptyName = string where (s) => len(s) >= 1
export type ShortName = NonEmptyName where (s) => len(s) <= 40

export type NonNegDelay = Duration where (d) => d >= 0ms
export type ShortDelay = NonNegDelay where (d) => d <= 5000ms

export tagged type Order = { total: int }
export type LargeOrder = Order where (o) => o.total > 100

export sealed type SealedCents = int
export type PositiveSealedCents = SealedCents where (c) => c > 0

export const widenChain = (s: SmallPositive): Cents => s
export const adoptFromBase = (c: Cents): PositiveCents =>
  if (c > 0) { c } else { PositiveCents(1) }
export const adoptStacked = (p: PositiveCents): SmallPositive =>
  if (p <= 100) { p } else { SmallPositive(PositiveCents(100)) }
export const constructLiteral = (): SmallPositive => SmallPositive(42)
export const nameStaysNonEmpty = (n: ShortName): NonEmptyName => n
export const delayStaysNonNeg = (d: ShortDelay): NonNegDelay => d
export const makeShortDelay = (): ShortDelay => ShortDelay(150ms)
export const pauseShort = (): void ~> sleep(makeShortDelay())
export const pauseCombined = (a: ShortDelay, b: ShortDelay): void ~> sleep(a + b)
export const widenOrder = (o: LargeOrder): Order => o
export const makeLargeOrder = (o: Order): LargeOrder =>
  if (o.total > 100) { LargeOrder(o) } else { LargeOrder(Order({ total: 200 })) }
export const makePositiveSealed = (): PositiveSealedCents => PositiveSealedCents(10)
export const makeBig = (): BigCents => BigCents(1000)
`);
  const irs = assertValidProject(checked);
  const lowered = irs.get("m")!;
  assert(lowered.ok, JSON.stringify(lowered));
  const emitted = emitModule(lowered.value);
  assert(emitted.ok, JSON.stringify(emitted));
  assert(emitted.value.text.includes("PositiveCents.check("));
  assert(emitted.value.text.includes("10 as SealedCents"));
});

Deno.test("P2: stacked refinements preserve nominal isolation, sealed authority, and closed-unit isolation", () => {
  const isolation = check(`
type Cents = int
type UserId = int
type PositiveCents = Cents where (c) => c > 0
type SmallPositive = PositiveCents where (c) => c <= 100
type NonNegDelay = Duration where (d) => d >= 0ms
type ShortDelay = NonNegDelay where (d) => d <= 5000ms
secret type SecretPin = int
type BadSecretSub = SecretPin where (p) => p > 0

const badCross = (u: UserId): PositiveCents => PositiveCents(u)
const badSkip = (c: Cents): SmallPositive => if (c > 0 && c <= 100) { c } else { SmallPositive(1) }
const badUnitMath = (d: ShortDelay): Duration => d + 1
const badUnitDiv = (d: ShortDelay): Cents => div(d, 2)
`);
  const codes = isolation.diagnostics.map((d) => d.code);
  assert(
    codes.includes("declaration/018"),
    JSON.stringify(isolation.diagnostics),
  );
  assert(
    codes.includes("type-mismatch/003"),
    JSON.stringify(isolation.diagnostics),
  );
  assert(
    codes.includes("type-mismatch/007"),
    JSON.stringify(isolation.diagnostics),
  );

  // Cross-module foreign sealed base cannot be forged, updated, or decoded via stacked subtype.
  const cross = checkWithConfig(
    {},
    {
      "a.eff": `
export sealed type Account = { balance: int }
export const open = (): Account => Account({ balance: 10 })
`,
      "b.eff": `
import { Account } from "./a.eff"
export type Solvent = Account where (a) => a.balance >= 0
export const narrow = (a: Account): Option<Solvent> =>
  if (a.balance >= 0) { Some(Solvent(a)) } else { None }
export const badForge = (): Solvent => Solvent({ balance: 5 })
export const badUpdate = (s: Solvent): Solvent => ({ ...s, balance: 1 })
const sc: Schema<Solvent> = schema()
export const badDecode = (raw: unknown): Solvent ~> schemaDecode(sc, raw)
`,
    },
    ["a.eff", "b.eff"],
  );
  const crossCodes = cross.diagnostics.map((d) => d.code);
  assert(crossCodes.includes("sealed/001"), JSON.stringify(cross.diagnostics));
  assert(crossCodes.includes("sealed/002"), JSON.stringify(cross.diagnostics));
  assert(crossCodes.includes("sealed/004"), JSON.stringify(cross.diagnostics));
});

// ------------------------------------------------------------------ P3a: Uninhabited refinement rejection

Deno.test("P3a: declaration/023 rejects direct, length, field, and stacked unsatisfiable refinements", () => {
  const checked = check(`
type Positive = int where (n) => n > 0
type Direct = int where (n) => n > 10 && n < 5
type BadLen = string where (s) => len(s) < 0
type BadRecord = { lo: int, hi: int } where (r) => r.lo < r.hi && r.hi < r.lo
type FieldConflict = { p: Positive } where (r) => r.p <= 0
type StackedConflict = Positive where (n) => n <= 0
type Good = Positive where (n) => n <= 10
`);
  assertEquals(
    checked.diagnostics.map((d) => d.code),
    [
      "declaration/023",
      "declaration/023",
      "declaration/023",
      "declaration/023",
      "declaration/023",
    ],
    JSON.stringify(checked.diagnostics),
  );
});

// ------------------------------------------------------------------ P3b: Redundant-guard diagnostics

Deno.test("P3b: forbidRedundantGuards rejects redundant and impossible guards without affecting default mode", () => {
  const source = `
export type Num = int
export type Positive = int where (n) => n > 0
export type NonEmpty = int[] where (xs) => len(xs) >= 1
export type Flag = boolean

export const redundantIfElse = (p: Positive): Positive =>
  if (p > 0) { p } else { Positive(1) }

export const redundantNoElse = (p: Positive): void => {
  if (p > 0) {}
}

export const impossibleGuard = (p: Positive): Positive =>
  if (p <= 0) { Positive(1) } else { p }

export const impossibleLen = (xs: NonEmpty): Positive =>
  if (len(xs) === 0) { Positive(1) } else { Positive(2) }

export const nestedRedundant = (n: Num): Num =>
  if (n > 0) {
    if (n >= 1) { n } else { Num(0) }
  } else {
    Num(0)
  }

export const validGuard = (p: Positive, f: Flag): Positive =>
  if (p > 10) { p } else { if (f) { p } else { Positive(1) } }
`;

  // Default mode (without forbidRedundantGuards) accepts everything cleanly.
  const withoutRule = checkWithConfig({}, { "domain.eff": source }, [
    "domain.eff",
  ]);
  assertValidProject(withoutRule);

  // With forbidRedundantGuards: true, all 5 redundant/impossible guards report refinement/001.
  const withRule = checkWithConfig(
    { architecture: [{ from: "domain", forbidRedundantGuards: true }] },
    { "domain.eff": source },
    ["domain.eff"],
  );
  assertEquals(
    withRule.diagnostics.map((d) => d.code),
    [
      "refinement/001",
      "refinement/001",
      "refinement/001",
      "refinement/001",
      "refinement/001",
    ],
    JSON.stringify(withRule.diagnostics),
  );
  assert(
    withRule.diagnostics[0].message.includes("else branch is unreachable"),
    withRule.diagnostics[0].message,
  );
  assert(
    withRule.diagnostics[2].message.includes("then branch is unreachable"),
    withRule.diagnostics[2].message,
  );

  // Config validation rejects non-boolean forbidRedundantGuards.
  const badConfig = checkProject(
    memoryHost({
      "effektive.json": JSON.stringify({
        architecture: [{ from: "domain", forbidRedundantGuards: "yes" }],
      }),
      "domain.eff": "export type N = int\n",
    }),
    "",
    ["domain.eff"],
  );
  assert(!badConfig.ok, JSON.stringify(badConfig));
  assert(
    badConfig.error.tag === "invalid-shape" &&
      badConfig.error.message.includes("forbidRedundantGuards"),
    JSON.stringify(badConfig.error),
  );

  // Incremental Program invalidates cache when forbidRedundantGuards toggles.
  const program = Program(undefined);
  const r1 = program.update({
    set: {
      "effektive.json": JSON.stringify({ architecture: [] }),
      "domain.eff": `
export type Positive = int where (n) => n > 0
export const f = (p: Positive): Positive => if (p > 0) { p } else { Positive(1) }
`,
    },
  });
  assert(r1.ok, JSON.stringify(r1));
  assertEquals(r1.value.diagnostics, []);
  const r2 = program.update({
    set: {
      "effektive.json": JSON.stringify({
        architecture: [{ from: "domain", forbidRedundantGuards: true }],
      }),
    },
  });
  assert(r2.ok, JSON.stringify(r2));
  assertEquals(
    r2.value.diagnostics.map((d) => d.code),
    ["refinement/001"],
  );
});

// ------------------------------------------------------------------ P7a: Generalized monotone arithmetic proofs

Deno.test("P7a: monotone arithmetic proves +, -, * bounds and non-zero divisors with validator parity", () => {
  const checked = check(`
export type Num = int
export type NonNeg = Num where (n) => n >= 0
export type Positive = NonNeg where (n) => n > 0
export type FlatPos = int where (n) => n > 0
export type FlatNonNeg = int where (n) => n >= 0
export type FlatNeg = int where (n) => n < 0
export type FlatNonPos = int where (n) => n <= 0
export type FlatNonZero = int where (n) => n !== 0
export type FlatZero = int where (n) => n === 0
export type AtLeast3 = int where (n) => n >= 3
export type AtMostNeg3 = int where (n) => n <= -3
export type AtLeast5 = int where (n) => n >= 5
export type AtLeast10 = int where (n) => n >= 10
export type Percent = int where (n) => n >= 1 && n <= 100
export type PosBox = { total: int } where (b) => b.total > 0
export type PosDelay = Duration where (d) => d > 0ms

export const addPos = (a: Positive, b: Positive): Positive => a + b
export const addPosNonNeg = (a: Positive, b: NonNeg): Positive =>
  Positive(NonNeg(Num(a + b)))
export const addNonNegPos = (a: NonNeg, b: Positive): Positive =>
  Positive(NonNeg(Num(a + b)))
export const addNonNeg = (a: NonNeg, b: NonNeg): NonNeg => a + b
export const addHalfPercent = (a: Percent, b: Percent): Percent =>
  if (a <= 50 && b <= 50) { a + b } else { Percent(100) }
export const addFives = (a: AtLeast5, b: AtLeast5): AtLeast10 => AtLeast10(a + b)
export const addNeg = (a: FlatNeg, b: FlatNeg): FlatNeg => a + b
export const subMonotone = (a: Positive, b: NonNeg, c: Num): Positive =>
  if (c <= 0) { Positive(NonNeg(Num((a + b) - c))) } else { a }
export const scalePosRight = (a: Positive): Positive => a * 2
export const scalePosLeft = (a: Positive): Positive => 2 * a
export const scaleNeg = (a: Num): FlatNeg =>
  if (a > 0) { FlatNeg(a * (-1)) } else { FlatNeg(-1) }
export const scaleZero = (a: Num): FlatZero => FlatZero(a * 0)
export const mulPos = (a: FlatPos, b: FlatPos): FlatPos => FlatPos(a * b)
export const mulNeg = (a: FlatNeg, b: FlatNeg): FlatPos => FlatPos(a * b)
export const mulNonNeg = (a: FlatNonNeg, b: FlatNonNeg): FlatNonNeg =>
  FlatNonNeg(a * b)
export const mulMixed = (a: Num, b: Num): FlatNeg =>
  if (a > 0 && b < 0) { FlatNeg(a * b) } else { FlatNeg(-1) }
export const mulAtLeast3 = (a: Num, b: Num): AtLeast3 =>
  if (a >= 3 && b >= 1) { AtLeast3(a * b) } else { AtLeast3(3) }
export const mulAtMostNeg3 = (a: Num, b: Num): AtMostNeg3 =>
  if (a >= 3 && b <= -1) { AtMostNeg3(a * b) } else { AtMostNeg3(-3) }
export const divSum = (x: Num, a: Positive, b: NonNeg): Num => Num(div(x, a + b))
export const divProd = (x: Num, a: FlatNonZero, b: FlatNonZero): Num =>
  Num(div(x, a * b))
export const delaySum = (a: PosDelay, b: PosDelay): PosDelay => PosDelay(a + b)
export const boxSum = (a: Positive, b: Positive): PosBox => ({ total: a + b })
`);
  assertValidProject(checked);
});

Deno.test("P7a: unprovable monotone sums and stacked base violations fail soundly", () => {
  const checked = check(`
type Positive = int where (n) => n > 0
type SmallPositive = Positive where (n) => n <= 10
type Percent = int where (n) => n >= 1 && n <= 100
type Num = int

const badPercentSum = (a: Percent, b: Percent): Percent => a + b
const soundUnknown = (a: Num, b: Num): Positive =>
  if (a === 2 && b === -1) { Positive(a + b) } else { Positive(1) }
const badStackedSub = (a: SmallPositive, b: SmallPositive): SmallPositive => a - b
const badStackedShift = (s: SmallPositive): SmallPositive => s - 20
`);
  assertEquals(
    checked.diagnostics.map((d) => d.code),
    [
      "type-mismatch/013",
      "type-mismatch/013",
      "type-mismatch/013",
      "type-mismatch/013",
    ],
    JSON.stringify(checked.diagnostics),
  );
  // Sufficient condition failing on a=2, b=-1 must report "does not prove" (unknown), not "does not satisfy" (disproved).
  assert(
    checked.diagnostics[1].message.includes("does not prove"),
    checked.diagnostics[1].message,
  );
});

// ------------------------------------------------------------------ P7b: Multi-spread list refinements

Deno.test("P7b: multi-spread list concatenations prove non-empty and lower-bound refinements", () => {
  const checked = check(`
export type Num = int
export type Items = int[]
export type NonEmpty = int[] where (xs) => len(xs) >= 1
export type AtLeast2 = int[] where (xs) => len(xs) >= 2
export type Job = Effect<int, never, never>
export type Jobs = Job[]
export type NonEmptyJobs = Job[] where (js) => len(js) >= 1

export const prependSpread = (rest: Items): NonEmpty => [1, ...rest]
export const concatFirstNonEmpty = (a: NonEmpty, b: Items): NonEmpty => [...a, ...b]
export const concatSecondNonEmpty = (a: Items, b: NonEmpty): NonEmpty => [...a, ...b]
export const concatWithElement = (a: NonEmpty, b: Items): AtLeast2 => [1, ...a, ...b]
export const headOfConcat = (a: NonEmpty, b: Items): Num => Num(get([...a, ...b], 0))
export const raceConcat = (a: NonEmptyJobs, b: Jobs): Num ~> Num(race([...a, ...b]))
`);
  assertValidProject(checked);

  const rejected = check(`
type Items = int[]
type NonEmpty = int[] where (xs) => len(xs) >= 1
const bad = (a: Items, b: Items): NonEmpty => [...a, ...b]
`);
  assertEquals(rejected.diagnostics.map((d) => d.code), ["type-mismatch/013"]);
});
