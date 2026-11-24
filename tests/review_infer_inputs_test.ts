import { assert, assertEquals } from "@std/assert";
import {
  type CheckedProject,
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import type { ValueId } from "../src/core/ir.ts";
import { showType } from "../src/core/type_show.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { assertValidProject } from "./helpers.ts";

function checkFiles(
  files: Readonly<Record<string, string>>,
  entries: readonly string[],
): CheckedProject {
  const project = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    entries,
  );
  assert(project.ok, JSON.stringify(project));
  return project.value;
}

function checkText(text: string): CheckedProject {
  return checkFiles({ "m.eff": text }, ["m.eff"]);
}

function assertCleanAndValid(text: string): CheckedProject {
  const project = checkText(text);
  assertEquals(project.diagnostics, []);
  assertValidProject(project);
  const lowered = lowerProject(project).get("m");
  assert(lowered?.ok, JSON.stringify(lowered));
  assertEquals(
    validateModule(lowered.value, new Map([["m.eff", text]])),
    [],
  );
  return project;
}

function parameterTypes(
  project: CheckedProject,
  module: string,
  name: string,
): string[] {
  const body = project.modules.get(module)?.functions.get(
    `value:${module}#${name}` as ValueId,
  );
  assert(body !== undefined, name);
  return body.signature.parameters.map((parameter) =>
    showType(project.table, parameter.type.ref)
  );
}

function codes(project: CheckedProject): string[] {
  return project.diagnostics.map((diagnostic) => diagnostic.code);
}

Deno.test("optional field read on aliased record infers cleanly without false conflict", () => {
  const project = assertCleanAndValid(`
type Text = string
type User = { nick?: Text }
type OptUnion = { nick?: Text } | { nick: Text }
export const readOpt = (x): Option<Text> => {
  const u: User = x
  u.nick
}
export const readOptFallback = (x, fallback): Text => {
  const u: User = x
  u.nick ?? fallback
}
const readOptUnannotated = (x, fallback) => {
  const u: User = x
  u.nick ?? fallback
}
export const readNestedOpt = (x): Option<Text> => {
  const u: User = x.inner
  u.nick
}
export const readUnionOpt = (x): Option<Text> => {
  const u: OptUnion = x
  u.nick
}
`);
  assertEquals(parameterTypes(project, "m", "readOpt"), ["User"]);
  assertEquals(parameterTypes(project, "m", "readOptFallback"), [
    "User",
    "Text",
  ]);
  assertEquals(parameterTypes(project, "m", "readOptUnannotated"), [
    "User",
    "Text",
  ]);
  assertEquals(parameterTypes(project, "m", "readNestedOpt"), [
    "{ inner: User }",
  ]);
  assertEquals(parameterTypes(project, "m", "readUnionOpt"), ["OptUnion"]);
});

Deno.test("optional field read rejects unwrapping as required or nested field access", () => {
  const unwrapped = checkText(`
type Text = string
type User = { nick?: Text }
const useText = (value: Text): Text => value
const bad = (x): Text => {
  const u: User = x
  useText(u.nick)
}
`);
  assert(codes(unwrapped).includes("type-mismatch/014"));

  const nested = checkText(`
type Text = string
type User = { nick?: { sub: Text } }
const bad = (x): Text => {
  const u: User = x
  u.nick.sub
}
`);
  assert(codes(nested).includes("type-mismatch/014"));
  assert(codes(nested).includes("type-mismatch/006"));
});

Deno.test("record destructuring infers shorthand, renamed, chained, annotated, and callable fields", () => {
  const project = assertCleanAndValid(`
type Int = int
type Text = string
type User = { nick?: Text }
type Runner = { run: (value: Int) => Int }
const useInt = (value: Int): Int => value
export const shorthand = (x): Int => {
  const { a } = x
  useInt(a)
}
export const renamed = (x): Int => {
  const { a: localA } = x
  useInt(localA)
}
export const multi = (x): Int => {
  const { a, b: c } = x
  a + c
}
export const chained = (x): Int => {
  const { inner } = x
  const { a } = inner
  useInt(a)
}
export const fieldPath = (x): Int => {
  const { a } = x.inner
  useInt(a)
}
const unusedField = (x): Int => {
  const { a } = x
  1
}
export const annotatedOpt = (x): Option<Text> => {
  const { nick }: User = x
  nick
}
const localCallable = (x): Int => {
  const { run } = { run: (n: Int): Int => n }
  run(x)
}
const deferredCallable = (x, y): Int => {
  const { run } = x
  const box: Runner = x
  run(y)
}
`);
  assertEquals(parameterTypes(project, "m", "shorthand"), ["{ a: Int }"]);
  assertEquals(parameterTypes(project, "m", "renamed"), ["{ a: Int }"]);
  assertEquals(parameterTypes(project, "m", "multi"), [
    "{ a: Int, b: Int }",
  ]);
  assertEquals(parameterTypes(project, "m", "chained"), [
    "{ inner: { a: Int } }",
  ]);
  assertEquals(parameterTypes(project, "m", "fieldPath"), [
    "{ inner: { a: Int } }",
  ]);
  assertEquals(parameterTypes(project, "m", "unusedField"), [
    "{ a: unknown }",
  ]);
  assertEquals(parameterTypes(project, "m", "annotatedOpt"), ["User"]);
  assertEquals(parameterTypes(project, "m", "localCallable"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "deferredCallable"), [
    "Runner",
    "Int",
  ]);
});

Deno.test("list and record spreads propagate expected contracts", () => {
  const project = assertCleanAndValid(`
type Int = int
type Text = string
type Ints = Int[]
type User = { a: Int, b: Text }
type OptUser = { a: Int, nick?: Text }
type Range = { lo: Int, hi: Int } where r => r.lo <= r.hi
export const spreadList = (xs): Int[] => [...xs, 1]
export const spreadListMulti = (xs, y, ys): Int[] => [...xs, y, ...ys]
export const spreadNamedList = (xs): Ints => [...xs, 1]
export const spreadRecord = (r): { a: Int, b: Text } => ({ ...r, a: 1 })
export const spreadRecordValue = (r, x): { a: Int, b: Text } => ({ ...r, a: x })
export const spreadNamedRecord = (r, x): User => ({ ...r, a: x })
const spreadTypedBase = (r: User, x) => ({ ...r, a: x })
export const spreadOptField = (r, x): OptUser => ({ ...r, nick: x })
export const spreadRefined = (r): Range => ({ ...r, hi: r.hi + 1 })
const spreadCallable = (x): Int => {
  const base = { fn: (n: Int): Int => n, a: 1 }
  const updated = { ...base, a: 2 }
  updated.fn(x)
}
const spreadOverrideEvidence = (x): Int => {
  const base = { fn: (n: Int): Int => n, a: 1 }
  const updated = { ...base, a: 2, fn: (n: Int): Int => n + 1 }
  updated.fn(x)
}
`);
  assertEquals(parameterTypes(project, "m", "spreadList"), ["Int[]"]);
  assertEquals(parameterTypes(project, "m", "spreadListMulti"), [
    "Int[]",
    "Int",
    "Int[]",
  ]);
  assertEquals(parameterTypes(project, "m", "spreadNamedList"), ["Ints"]);
  assertEquals(parameterTypes(project, "m", "spreadRecord"), [
    "{ a: Int, b: Text }",
  ]);
  assertEquals(parameterTypes(project, "m", "spreadRecordValue"), [
    "{ a: Int, b: Text }",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "spreadNamedRecord"), [
    "User",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "spreadTypedBase"), [
    "User",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "spreadOptField"), [
    "OptUser",
    "Text",
  ]);
  assertEquals(parameterTypes(project, "m", "spreadRefined"), ["Range"]);
  assertEquals(parameterTypes(project, "m", "spreadCallable"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "spreadOverrideEvidence"), ["Int"]);

  const refinedList = checkText(`
type NonEmpty = int[] where a => len(a) > 0
const spreadRefinedList = (xs): NonEmpty => [...xs, 1]
`);
  assertEquals(parameterTypes(refinedList, "m", "spreadRefinedList"), [
    "int[]",
  ]);
  assert(codes(refinedList).includes("type-mismatch/013"));

  const tupleSpread = checkText(`
type Int = int
const badTuple = (xs): [Int, Int] => [...xs]
`);
  assertEquals(parameterTypes(tupleSpread, "m", "badTuple"), ["unknown"]);
  assert(codes(tupleSpread).includes("type-mismatch/012"));
});

Deno.test("option fallback, try/catch/finally, and using expressions propagate context", () => {
  const project = assertCleanAndValid(`
type Int = int
type Text = string
type Flag = boolean
type MaybeInt = Int | null
error Boom = { delay: Duration }
service Db {
  open(): { query: (sql: Text) => Int }
  close(): void
  log(text: Text): void
}
const risky = (value: Int): Int fails Boom => value
const riskyDur = (value: Int): Duration fails Boom => 5s
const useText = (value: Text): Text => value
const isReady = (value: Int): Flag => value > 0
export const optAnnotated = (o: Option<Int>, d): Int => o ?? d
const optUnannotated = (o: Option<Int>, d) => o ?? d
export const nullAnnotated = (o: MaybeInt, d): Int => o ?? d
const nullUnannotated = (o: MaybeInt, d) => o ?? d
export const tryCatch = (a, b): Int =>
  try { risky(a) } catch { Boom(e) => b }
export const tryCatchBinding = (a, n): Duration =>
  try { riskyDur(a) } catch { Boom(e) => e.delay * n }
export const tryDefect = (a, b, c): Int =>
  try { risky(a) } catch {
    Boom(e) => b,
    Defect(d) => { useText(d.message); c }
  }
export const tryFinally = (x, y): Int with Db.log =>
  try { x } finally { Db.log(y) }
export const usingOp = (sql): Int with Db.open | Db.close =>
  using (db = Db.open()) {
    db.query(sql)
  } finally {
    Db.close()
  }
export const usingResult = (x, y): Int with Db.open | Db.close | Db.log =>
  using (db = Db.open()) {
    x
  } finally {
    Db.log(y)
    Db.close()
  }
const usingInline = (x): Int =>
  using (h = ({ run: (n: Int): Int => n })) {
    h.run(x)
  } finally (out) {
    Db.close()
  }
export const notInnerCall = (x): Flag => !isReady(x)
`);
  assertEquals(parameterTypes(project, "m", "optAnnotated"), [
    "Option<Int>",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "optUnannotated"), [
    "Option<Int>",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "nullAnnotated"), [
    "MaybeInt",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "nullUnannotated"), [
    "MaybeInt",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "tryCatch"), ["Int", "Int"]);
  assertEquals(parameterTypes(project, "m", "tryCatchBinding"), [
    "Int",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "tryDefect"), [
    "Int",
    "Int",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "tryFinally"), ["Int", "Text"]);
  assertEquals(parameterTypes(project, "m", "usingOp"), ["Text"]);
  assertEquals(parameterTypes(project, "m", "usingResult"), ["Int", "Text"]);
  assertEquals(parameterTypes(project, "m", "usingInline"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "notInnerCall"), ["Int"]);

  const ambiguousLeft = checkText(`
type Int = int
const badLeft = (o, d: Int): Int => o ?? d
`);
  assertEquals(parameterTypes(ambiguousLeft, "m", "badLeft"), [
    "unknown",
    "Int",
  ]);
  assert(codes(ambiguousLeft).includes("type-mismatch/010"));
});

Deno.test("sound unit and refined arithmetic context propagation", () => {
  const project = assertCleanAndValid(`
type Int = int
type Pos = int where n => n > 0
service Clock { now(): Instant }
const useDur = (value: Duration): Duration => value
const toDur = (value: Int): Duration => 5s
export const scaleRight = (d: Duration, n): Duration => d * n
export const scaleLeft = (n, d: Duration): Duration => n * d
export const divByScalar = (d: Duration, n): Duration => d / n
const divBoth = (d, n): Duration => d / n
export const scaleLitLeft = (n): Duration => 5s * n
export const scaleLitRight = (n): Duration => n * 5s
const durFromLit = (d): Duration => d * 2
const durFromLitLeft = (d): Duration => 2 * d
const durViaLocal = (d: Duration, n): Duration => {
  const total = d + 1s
  total * n
}
const durViaScaledLocal = (d: Duration, n): Duration => {
  const doubled = d * 2
  const halved = doubled / 2
  halved * n
}
const durViaDemand = (d, n): Duration => {
  useDur(d)
  d * n
}
const durViaCall = (x, n): Duration => toDur(x) * n
const durViaPipe = (x, n): Duration => (x |> toDur) * n
const durViaBinary = (n): Duration => (1s + 2s) * n
const durViaInstantDiff = (t1: Instant, t2: Instant, n): Duration =>
  (t1 - t2) * n
const addDur = (t: Instant, d): Instant => t + d
const addDurLeft = (d, t: Instant): Instant => d + t
const addDurClock = (d): Instant with Clock.now => Clock.now() + d
const addDurNested = (t: Instant, d): Instant => (t + 5s) + d
const subDur = (t, d): Instant => t - d
const diffRight = (t1: Instant, t2): Duration => t1 - t2
const diffLeft = (t1, t2: Instant): Duration => t1 - t2
const shiftLit = (t): Instant => t + 5s
export const refinedNeg = (x): Pos => if (x < 0) { -x } else { Pos(1) }
export const refinedAdd = (x): Pos => if (x >= 0) { x + 1 } else { Pos(1) }
export const refinedSub = (a, b): Pos => if (a > b) { a - b } else { Pos(1) }
`);
  assertEquals(parameterTypes(project, "m", "scaleRight"), [
    "Duration",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "scaleLeft"), [
    "int",
    "Duration",
  ]);
  assertEquals(parameterTypes(project, "m", "divByScalar"), [
    "Duration",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "divBoth"), ["Duration", "int"]);
  assertEquals(parameterTypes(project, "m", "scaleLitLeft"), ["int"]);
  assertEquals(parameterTypes(project, "m", "scaleLitRight"), ["int"]);
  assertEquals(parameterTypes(project, "m", "durFromLit"), ["Duration"]);
  assertEquals(parameterTypes(project, "m", "durFromLitLeft"), ["Duration"]);
  assertEquals(parameterTypes(project, "m", "durViaLocal"), [
    "Duration",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "durViaScaledLocal"), [
    "Duration",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "durViaDemand"), [
    "Duration",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "durViaCall"), ["Int", "int"]);
  assertEquals(parameterTypes(project, "m", "durViaPipe"), ["Int", "int"]);
  assertEquals(parameterTypes(project, "m", "durViaBinary"), ["int"]);
  assertEquals(parameterTypes(project, "m", "durViaInstantDiff"), [
    "Instant",
    "Instant",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "addDur"), [
    "Instant",
    "Duration",
  ]);
  assertEquals(parameterTypes(project, "m", "addDurLeft"), [
    "Duration",
    "Instant",
  ]);
  assertEquals(parameterTypes(project, "m", "addDurClock"), ["Duration"]);
  assertEquals(parameterTypes(project, "m", "addDurNested"), [
    "Instant",
    "Duration",
  ]);
  assertEquals(parameterTypes(project, "m", "subDur"), [
    "Instant",
    "Duration",
  ]);
  assertEquals(parameterTypes(project, "m", "diffRight"), [
    "Instant",
    "Instant",
  ]);
  assertEquals(parameterTypes(project, "m", "diffLeft"), [
    "Instant",
    "Instant",
  ]);
  assertEquals(parameterTypes(project, "m", "shiftLit"), ["Instant"]);
  assertEquals(parameterTypes(project, "m", "refinedNeg"), ["int"]);
  assertEquals(parameterTypes(project, "m", "refinedAdd"), ["int"]);
  assertEquals(parameterTypes(project, "m", "refinedSub"), ["int", "int"]);

  const unprovedNeg = checkText(`
type Pos = int where n => n > 0
const badNeg = (x): Pos => -x
const badMul = (a, b): Duration => a * b
const badDurNeg = (d): Duration => -d
`);
  assertEquals(parameterTypes(unprovedNeg, "m", "badNeg"), ["int"]);
  assertEquals(parameterTypes(unprovedNeg, "m", "badMul"), [
    "unknown",
    "unknown",
  ]);
  assertEquals(parameterTypes(unprovedNeg, "m", "badDurNeg"), ["unknown"]);
  assert(codes(unprovedNeg).includes("type-mismatch/013"));
  assert(codes(unprovedNeg).includes("type-mismatch/007"));
});

Deno.test("compatible subtype demands pick the most specific type without dropping identity", () => {
  const project = assertCleanAndValid(`
type Int = int
type UserId = string
type MaybeUserId = UserId | null
type Pos = int where n => n > 0
type NumBox = { a: number }
type StrBox = { s: string }
const usePos = (value: Pos): Pos => value
const useUserId = (value: UserId): UserId => value
const useMaybeUserId = (value: MaybeUserId): MaybeUserId => value
const useIntId = (value: Int): Int => value
const usePureFn = (fn: pure (value: Int) => Int): Int => fn(1)
const useEffFn = (fn: (value: Int) => Int): Int => fn(1)
const useIds = (items: UserId[]): UserId[] => items
const useOptId = (value: Option<UserId>): Option<UserId> => value
const useEffId = (job: Effect<UserId>): Effect<UserId> => job
export const intThenNum = (x): NumBox => {
  const d: Duration = 5s * x
  ({ a: x })
}
export const numThenInt = (x): Duration => {
  const box: NumBox = { a: x }
  5s * x
}
export const posThenInt = (x): Duration => {
  usePos(x)
  5s * x
}
export const intThenPos = (x): Pos => {
  const d: Duration = 5s * x
  usePos(x)
}
export const idThenStr = (x): StrBox => {
  useUserId(x)
  ({ s: x })
}
export const strThenId = (x): UserId => {
  const box: StrBox = { s: x }
  useUserId(x)
}
export const idThenNullable = (x): MaybeUserId => { useUserId(x); x }
export const nullableThenId = (x): UserId => { useMaybeUserId(x); x }
export const intIdThenNum = (x): NumBox => {
  useIntId(x)
  ({ a: x })
}
export const recordNarrow = (x): { a: MaybeUserId } => { useUserId(x.a); x }
const pureThenEff = (fn): Int => { usePureFn(fn); useEffFn(fn) }
const effThenPure = (fn): Int => { useEffFn(fn); usePureFn(fn) }
export const arrayNarrow = (xs): MaybeUserId[] => { useIds(xs); xs }
export const optionNarrow = (o): Option<MaybeUserId> => { useOptId(o); o }
const effectNarrow = (job): Effect<MaybeUserId> => { useEffId(job); job }
`);
  assertEquals(parameterTypes(project, "m", "intThenNum"), ["int"]);
  assertEquals(parameterTypes(project, "m", "numThenInt"), ["int"]);
  assertEquals(parameterTypes(project, "m", "posThenInt"), ["Pos"]);
  assertEquals(parameterTypes(project, "m", "intThenPos"), ["Pos"]);
  assertEquals(parameterTypes(project, "m", "idThenStr"), ["UserId"]);
  assertEquals(parameterTypes(project, "m", "strThenId"), ["UserId"]);
  assertEquals(parameterTypes(project, "m", "idThenNullable"), ["UserId"]);
  assertEquals(parameterTypes(project, "m", "nullableThenId"), ["UserId"]);
  assertEquals(parameterTypes(project, "m", "intIdThenNum"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "recordNarrow"), [
    "{ a: UserId }",
  ]);
  assertEquals(parameterTypes(project, "m", "pureThenEff"), [
    "pure (Int) => Int",
  ]);
  assertEquals(parameterTypes(project, "m", "effThenPure"), [
    "pure (Int) => Int",
  ]);
  assertEquals(parameterTypes(project, "m", "arrayNarrow"), ["UserId[]"]);
  assertEquals(parameterTypes(project, "m", "optionNarrow"), [
    "Option<UserId>",
  ]);
  assertEquals(parameterTypes(project, "m", "effectNarrow"), [
    "Effect<UserId, never, never>",
  ]);
});

Deno.test("distinct identities and foreign sealed identities still conflict with type-mismatch/014", () => {
  const distinct = checkText(`
type UserId = string
type Email = string
type Text = string
type Int = int
type Count = int
type Pos = int where n => n > 0
const useUserId = (value: UserId): UserId => value
const useEmail = (value: Email): Email => value
const useText = (value: Text): Text => value
const useInt = (value: Int): Int => value
const useCount = (value: Count): Count => value
const usePos = (value: Pos): Pos => value
const idVsEmail = (x): Email => { useUserId(x); useEmail(x) }
const idVsText = (x): Text => { useUserId(x); useText(x) }
const intVsCount = (x): Count => { useInt(x); useCount(x) }
const posVsInt = (x): Int => { usePos(x); useInt(x) }
`);
  const conflicts = codes(distinct).filter((code) =>
    code === "type-mismatch/014"
  );
  assertEquals(conflicts.length, 8);

  const foreignSealed = checkFiles({
    "dep.eff": `export sealed type Secret = string
export const takeSecret = (value: Secret): Secret => value
`,
    "main.eff": `import { Secret, takeSecret } from "./dep.eff"
type StrBox = { s: string }
const conflict = (x): StrBox => { takeSecret(x); ({ s: x }) }
`,
  }, ["main.eff"]);
  assertEquals(
    codes(foreignSealed).filter((code) => code === "type-mismatch/014"),
    ["type-mismatch/014", "type-mismatch/014"],
  );
});

Deno.test("tuple, option, unit arithmetic, and control-flow inference branches", () => {
  const project = assertCleanAndValid(`
type Int = int
type Num = number
type Text = string
type Flag = boolean
type Pos = int where n => n > 0
type MaybeInt = Int | null
error Boom = { code: Int }
service Db {
  open(): { query: (sql: Text) => Int }
  close(): void
  log(text: Text): void
}
const risky = (value: Int): Int fails Boom => value
const useDur = (value: Duration): Duration => value
export const makeTuple = (a, b): [Int, Text] => [a, b]
export const wrapSome = (x): Option<Int> => Some(x)
const wrapSomeUnannotated = (x: Int) => Some(x)
export const maybeNull = (flag: Flag, x): MaybeInt => if (flag) { x } else { null }
export const floatLit = (x): Num => x + 1.5
export const addFromDur = (d: Duration, t): Instant => d + t
export const subDurBoth = (a: Duration, b): Duration => a - b
export const mulPosCall = (x, d: Duration): Duration => d * Pos(x)
export const mulPosPipe = (x, d: Duration): Duration => d * (x |> Pos)
export const fieldKnownDur = (box: { d: Duration }, n): Duration => box.d * n
export const fieldOriginDur = (box, n): Duration => {
  useDur(box.d)
  box.d * n
}
export const callKnownDur = (box: { get: () => Duration }, n): Duration =>
  box.get() * n
export const ifKnownDur = (flag: Flag, n): Duration =>
  (if (flag) { 1s } else { 2s }) * n
export const matchBranch = (o: Option<Int>, fallback): Int =>
  match (o) {
    Some(v) => v,
    None => fallback,
  }
const matchUnannotated = (o: Option<Int>, fallback: Int, x) => {
  const k: Int = x
  match (o) {
    Some(v) => v + k,
    None => fallback,
  }
}
const instantArithUnannotated = (t: Instant, d: Duration, n: Int, x) => {
  const a = d + t
  const b = t - 5s
  const c = n * d
  const k: Int = x
  if (a > b) { c * k } else { c }
}
const ifUnannotated = (flag, x: Int) => if (flag) { x } else { 1 }
const tryFinallyNamed = (a) =>
  try { risky(a) } catch { Boom(e) => e.code } finally (out) { Db.log("ok") }
const usingUnannotated = (sql) =>
  using (db = Db.open()) { db.query(sql) } finally { Db.close() }
const listUnannotated = (x) => {
  const n: Int = x
  [n, 1]
}
`);
  assertEquals(parameterTypes(project, "m", "makeTuple"), ["Int", "Text"]);
  assertEquals(parameterTypes(project, "m", "wrapSome"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "maybeNull"), [
    "Flag",
    "MaybeInt",
  ]);
  assertEquals(parameterTypes(project, "m", "floatLit"), ["Num"]);
  assertEquals(parameterTypes(project, "m", "addFromDur"), [
    "Duration",
    "Instant",
  ]);
  assertEquals(parameterTypes(project, "m", "subDurBoth"), [
    "Duration",
    "Duration",
  ]);
  assertEquals(parameterTypes(project, "m", "mulPosCall"), ["Pos", "Duration"]);
  assertEquals(parameterTypes(project, "m", "mulPosPipe"), ["Pos", "Duration"]);
  assertEquals(parameterTypes(project, "m", "fieldKnownDur"), [
    "{ d: Duration }",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "fieldOriginDur"), [
    "{ d: Duration }",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "matchBranch"), [
    "Option<Int>",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "matchUnannotated"), [
    "Option<Int>",
    "Int",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "callKnownDur"), [
    "{ get: () => Duration }",
    "int",
  ]);
  assertEquals(parameterTypes(project, "m", "ifKnownDur"), ["Flag", "int"]);
  assertEquals(parameterTypes(project, "m", "ifUnannotated"), [
    "boolean",
    "Int",
  ]);
  assertEquals(parameterTypes(project, "m", "tryFinallyNamed"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "usingUnannotated"), ["Text"]);
  assertEquals(parameterTypes(project, "m", "listUnannotated"), ["Int"]);
  assertEquals(
    parameterTypes(project, "m", "instantArithUnannotated")[3],
    "Int",
  );
  assertEquals(parameterTypes(project, "m", "wrapSomeUnannotated"), ["Int"]);

  // Edge/error paths: ambiguous unit arithmetic, invalid unit ops, foreign
  // sealed array spread, extra constructor args, extra record fields, and
  // syntax recovery inside inferred bodies.
  const edge = checkFiles({
    "dep.eff": "export sealed type SecretList = int[]\n",
    "main.eff": `import { SecretList } from "./dep.eff"
type Int = int
type Pos = int where n => n > 0
error Boom = { code: Int }
const ambInstantAdd = (a, b): Instant => a + b
const ambInstantSub = (t: Instant, x) => t - x
const badInstantMul = (t: Instant, x) => t * x
const ambDurSub = (a, b): Duration => a - b
const unannDurSub = (a: Duration, b) => a - b
const badDurMod = (a: Duration, b): Duration => a % b
const badDurMul = (d: Duration, x) => { const z = d * d; x }
const badInstantRes = (t: Instant, x) => { const z = t * 2; x }
const badNonArithOperand = (a, b): Int => (a === b) + 1
const badForeignSpread = (xs): SecretList => [...xs, 1]
const badCtorArgs = (x, y) => Pos(x, y)
const badErrorArgs = (x, y) => Boom({ code: x }, y)
const badFallback = (a: Int, b) => a ?? b
const badRecordExtra = (x): { a: Int } => ({ a: 1, extra: x })
const brokenBinary = (x): Int => x +
const brokenRecovery = (x): Int => { ; x }
`,
  }, ["main.eff"]);
  assert(codes(edge).length > 0);
  assertEquals(parameterTypes(edge, "main", "badForeignSpread"), ["int[]"]);
  assertEquals(parameterTypes(edge, "main", "badCtorArgs"), [
    "Pos",
    "unknown",
  ]);
  assertEquals(parameterTypes(edge, "main", "badErrorArgs"), [
    "Int",
    "unknown",
  ]);
});
