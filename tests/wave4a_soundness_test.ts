// Wave 4A soundness tests:
// - E1: cancellation-safe `race` and atomic `Ref` checks in concurrent `all`/`map`
// - E2a: relational `len` refinement propagation (`len`, `map`, `sort`, `filter`, spreads)
// - E2b: static `retrySchedule` non-negative delay proofs, `thenCondition`, refined closed units
// - E3a: ambient `Clock`/`Random` in `ContractPayload` and `effektive diff`

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  type CapabilityId,
  type Expr,
  type ModuleIR,
  type RefinementProof,
  SCOPE_CAPABILITY,
} from "../src/core/ir.ts";
import {
  buildProjectInterface,
  checkProject,
  diffProjectInterfaces,
  emitModule,
  memoryHost,
  parseProjectInterface,
  serializeProjectInterface,
} from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { assertValidProject } from "./helpers.ts";

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };

function checkSingle(source: string) {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  return checked.value;
}

function checkAndValidate(source: string): ModuleIR {
  const project = checkSingle(source);
  assertEquals(project.diagnostics, [], JSON.stringify(project.diagnostics));
  const lowered = assertValidProject(project);
  const ir = lowered.get("main");
  assert(ir !== undefined && ir.ok);
  assertEquals(
    validateModule(ir.value, new Map([["main.eff", source]])),
    [],
  );
  return ir.value;
}

function lowerSource(
  source: string,
): { ir: Mutable<ModuleIR>; sources: Map<string, string> } {
  const ir = checkAndValidate(source);
  return {
    ir: structuredClone(ir) as Mutable<ModuleIR>,
    sources: new Map([["main.eff", source]]),
  };
}

function codesOf(source: string): readonly string[] {
  return checkSingle(source).diagnostics.map((d) => d.code);
}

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

function fnBody(ir: ModuleIR, name: string): Mutable<Expr> {
  const decl = ir.declarations.find((d) =>
    d.kind === "function" && d.name === name
  );
  assert(decl?.kind === "function", name);
  return decl.body as Mutable<Expr>;
}

function stripProofs(expr: Mutable<Expr>): void {
  delete expr.proofs;
}

function corruptProof(expr: Mutable<Expr>): void {
  assert(expr.proofs !== undefined && expr.proofs.length > 0);
  expr.proofs = [{
    target: expr.proofs[0].target,
    certificate: { claim: "proved", proof: { kind: "false" } },
  }] as Mutable<RefinementProof[]>;
}

// ========================================================================= E1

Deno.test("E1: race allows readonly methods, scoped Scope, and local Ref writes", () => {
  checkAndValidate(`type Int = int
service ReadSvc { readonly get(): Int }

export const safeMethods = (): Int with ReadSvc.get ~>
  race([ReadSvc.get(), 1])

export const safeScoped = (): Int ~>
  race([scoped({ forkScoped(1); 1 }), 2])

export const safeLocalRef = (): Int ~>
  race([
    {
      const r = makeRef(0)
      setRef(r, 1)
      updateRef(r, (n) => n + 1)
      getRef(r)
    },
    2,
  ])
`);
});

Deno.test("E1: race rejects unannotated and idempotent service methods, unscoped Scope, and outer Ref writes", () => {
  const nonReplayableInline = `type Int = int
service Writer { write(): Int }
export const bad = (): Int with Writer.write ~> race([Writer.write(), 2])
`;
  const nonReplayableDiag = checkSingle(nonReplayableInline).diagnostics;
  assertEquals(
    nonReplayableDiag.map((d) => d.code),
    ["requirement-contract/003"],
  );
  assert(nonReplayableDiag[0].message.includes("race"));

  const idempotentPair = `type Int = int
service Left { idempotent put(n: Int): Int }
service Right { idempotent put(n: Int): Int }
export const bad = (): Int with Left.put | Right.put ~> race([Left.put(1), Right.put(1)])
`;
  assertEquals(codesOf(idempotentPair), ["requirement-contract/003"]);

  const nonReplayableThree = `type Int = int
service Writer { write(): Int }
export const bad = (): Int with Writer.write ~> race([1, Writer.write(), 3])
`;
  assertEquals(codesOf(nonReplayableThree), ["requirement-contract/003"]);

  const nonReplayableDynamic = `type Int = int
service Writer { write(): Int }
export const bad = (jobs: Effect<Int, never, Writer.write>[]): Int with Writer.write ~>
  if (len(jobs) > 0) { race(jobs) } else { 0 }
`;
  assertEquals(codesOf(nonReplayableDynamic), ["requirement-contract/003"]);

  const unscopedScope = `type Int = int
export const bad = (): Int with Scope ~>
  race([{ forkScoped(1); 1 }, 2])
`;
  assertEquals(codesOf(unscopedScope), ["requirement-contract/003"]);

  const outerSetRef = `type Int = int
export const bad = (r: Ref<Int>): Int ~>
  race([
    { setRef(r, 1); 1 },
    2,
  ])
`;
  assertEquals(codesOf(outerSetRef), ["requirement-contract/003"]);

  const outerUpdateRef = `type Int = int
export const bad = (r: Ref<Int>): Int ~>
  race([
    defer({ updateRef(r, (n) => n + 1); 1 }),
    defer(2),
  ])
`;
  assertEquals(codesOf(outerUpdateRef), ["requirement-contract/003"]);
});

Deno.test("E1: concurrent all and map reject outer setRef but allow updateRef, local Ref, and concurrency 1", () => {
  checkAndValidate(`type Int = int
export const allAtomic = (r: Ref<Int>): [Int, Int] ~>
  all(
    [
      { updateRef(r, (n) => n + 1); 1 },
      { updateRef(r, (n) => n + 2); 2 },
    ],
    { concurrency: 2 },
  )

export const allSeqSet = (r: Ref<Int>): { a: Int, b: Int } ~>
  all({ a: { setRef(r, 1); 1 }, b: 2 }, { concurrency: 1 })

export const allLocalRef = (): [Int, Int] ~>
  all(
    [
      { const local = makeRef(0); setRef(local, 1); getRef(local) },
      2,
    ],
    { concurrency: "unbounded" },
  )

export const mapAtomic = (xs: Int[], r: Ref<Int>): Int[] ~>
  map(xs, (x) ~> { updateRef(r, (n) => n + x); x }, { concurrency: 2 })

export const mapSeqSet = (xs: Int[], r: Ref<Int>): Int[] ~>
  map(xs, (x) ~> { setRef(r, x); x }, { concurrency: 1 })

export const streamAtomic = (
  s: Stream<Int, never, never>,
  r: Ref<Int>,
): Stream<Int, never, never> =>
  map(s, (x) ~> { updateRef(r, (n) => n + x); x }, { concurrency: "unbounded" })

export const streamSeqSet = (
  s: Stream<Int, never, never>,
  r: Ref<Int>,
): Stream<Int, never, never> =>
  map(s, (x) ~> { setRef(r, x); x }, { concurrency: 1 })
`);

  const rejected = [
    `type Int = int
export const bad = (r: Ref<Int>): [Int, Int] ~>
  all([{ setRef(r, 1); 1 }, 2], { concurrency: 2 })
`,
    `type Int = int
export const bad = (r: Ref<Int>): { a: Int, b: Int } ~>
  all({ a: { setRef(r, 1); 1 }, b: 2 }, { concurrency: "unbounded" })
`,
    `type Int = int
export const bad = (r: Ref<Int>): Int[] ~>
  all([defer({ setRef(r, 1); 1 }), defer(2)], { concurrency: 2 })
`,
    `type Int = int
export const bad = (xs: Int[], r: Ref<Int>): Int[] ~>
  map(xs, (x) ~> { setRef(r, x); x }, { concurrency: 2 })
`,
    `type Int = int
export const bad = (xs: Int[], r: Ref<Int>): Int[] ~>
  map(xs, (x) ~> { setRef(r, x); x }, { concurrency: "unbounded" })
`,
    `type Int = int
export const bad = (
  s: Stream<Int, never, never>,
  r: Ref<Int>,
): Stream<Int, never, never> =>
  map(s, (x) ~> { setRef(r, x); x }, { concurrency: 2 })
`,
    `type Int = int
export const bad = (
  s: Stream<Int, never, never>,
  r: Ref<Int>,
): Stream<Int, never, never> =>
  map(s, (x) ~> { setRef(r, x); x }, { concurrency: "unbounded" })
`,
  ];

  for (const src of rejected) {
    assertEquals(codesOf(src), ["requirement-contract/003"], src);
  }
});

Deno.test("E1 validator: rejects forged race (unscoped Scope, non-replayable method, outer Ref write)", () => {
  // 1. Unscoped Scope in race-all
  {
    const { ir, sources } = lowerSource(`type Int = int
export const f = (): Int with Scope ~> {
  forkScoped(1)
  race([1, 2])
}
`);
    const body = fnBody(ir, "f");
    assert(body.kind === "block");
    const forkStep = body.steps[0];
    assert(forkStep.kind === "evaluate");
    const raceExpr = unwrap(body.result);
    assert(raceExpr.kind === "race-all");
    assert(raceExpr.jobs.kind === "array");
    const first = raceExpr.jobs.elements[0];
    assert(first.kind === "defer");
    assert(first.job.kind === "closure");
    const scopeEffects = {
      failures: [],
      requirements: [SCOPE_CAPABILITY] as CapabilityId[],
    };
    first.job.body = {
      kind: "block",
      steps: [{ kind: "evaluate", value: forkStep.value }],
      result: first.job.body,
      type: first.job.body.type,
      execution: "effect",
      effects: scopeEffects,
      span: first.job.body.span,
    };
    first.job.execution = "pure";
    if (first.job.type.kind === "function") {
      first.job.type.execution = "effect";
      first.job.type.effects = scopeEffects;
    }
    if (first.type.kind === "effect") {
      first.type.effects = scopeEffects;
    }
    if (
      raceExpr.jobs.type.kind === "array" &&
      raceExpr.jobs.type.element.kind === "effect"
    ) {
      raceExpr.jobs.type.element.effects = scopeEffects;
    }
    if (raceExpr.type.kind === "effect") {
      raceExpr.type.effects = scopeEffects;
    }
    const reports = validateModule(ir, sources);
    assert(
      reports.some((r) => r.message.includes("race cannot run unscoped Scope")),
      JSON.stringify(reports),
    );
  }

  // 2. Service method that is not readonly in race-all (change the method decl)
  for (const replayability of [undefined, "idempotent"] as const) {
    const { ir, sources } = lowerSource(`type Int = int
service S { readonly get(): Int }
export const f = (): Int with S.get ~> race([S.get(), 2])
`);
    const svc = ir.declarations.find((d) => d.kind === "service");
    assert(svc?.kind === "service");
    const method = svc.methods[0] as Mutable<typeof svc.methods[0]>;
    if (replayability === undefined) delete method.replayability;
    else method.replayability = replayability;
    const reports = validateModule(ir, sources);
    assert(
      reports.some((r) =>
        r.message.includes("race cannot cancel") &&
        r.message.endsWith("is not declared readonly")
      ),
      JSON.stringify(reports),
    );
  }

  // 3. Outer Ref write in race-all (mutate setRef on local Ref to target outer param)
  {
    const { ir, sources } = lowerSource(`type Int = int
export const f = (outer: Ref<Int>): Int ~>
  race([
    {
      const local = makeRef(0)
      setRef(local, 1)
      1
    },
    2,
  ])
`);
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "f"
    );
    assert(fn?.kind === "function");
    const outerId = fn.parameters[0].id;
    const raceExpr = unwrap(fn.body as Mutable<Expr>);
    assert(raceExpr.kind === "race-all");
    assert(raceExpr.jobs.kind === "array");
    const first = raceExpr.jobs.elements[0];
    assert(first.kind === "defer");
    assert(first.job.kind === "closure");
    const branchBlock = first.job.body;
    assert(branchBlock.kind === "block");
    const setStep = branchBlock.steps[1];
    assert(setStep.kind === "evaluate");
    assert(setStep.value.kind === "set-ref");
    assert(setStep.value.ref.kind === "reference");
    setStep.value.ref.target = outerId;
    const reports = validateModule(ir, sources);
    assert(
      reports.some((r) => r.message.includes("race cannot write an outer Ref")),
      JSON.stringify(reports),
    );
  }
});

Deno.test("E1 validator: rejects forged concurrent map (array & stream) and concurrent all using outer setRef", () => {
  // 1. Array traverse with concurrency 2 writing outer Ref via setRef
  {
    const { ir, sources } = lowerSource(`type Int = int
export const f = (xs: Int[], r: Ref<Int>): Int[] ~>
  map(xs, (x) ~> { setRef(r, x); x }, { concurrency: 1 })
`);
    const call = unwrap(fnBody(ir, "f"));
    assert(call.kind === "call");
    const opts = call.arguments[2];
    assert(opts.kind === "record");
    const conc = opts.fields[0].value;
    assert(conc.kind === "literal");
    conc.value = 2;
    const reports = validateModule(ir, sources);
    assert(
      reports.some((r) =>
        r.message.includes("concurrent map cannot use setRef on an outer Ref")
      ),
      JSON.stringify(reports),
    );
  }

  // 2. Concurrent all (array & record) with concurrency 2 writing outer Ref via setRef
  for (
    const src of [
      `type Int = int
export const f = (r: Ref<Int>): [Int, Int] ~>
  all([{ setRef(r, 1); 1 }, 2], { concurrency: 1 })
`,
      `type Int = int
export const f = (r: Ref<Int>): { a: Int, b: Int } ~>
  all({ a: { setRef(r, 1); 1 }, b: 2 }, { concurrency: 1 })
`,
    ]
  ) {
    const { ir, sources } = lowerSource(src);
    const call = unwrap(fnBody(ir, "f"));
    assert(call.kind === "call");
    const opts = call.arguments[1];
    assert(opts.kind === "record");
    const conc = opts.fields[0].value;
    assert(conc.kind === "literal");
    conc.value = 2;
    const reports = validateModule(ir, sources);
    assert(
      reports.some((r) =>
        r.message.includes("concurrent all cannot use setRef on an outer Ref")
      ),
      JSON.stringify(reports),
    );
  }

  // 3. Stream map-effect with concurrency 2 writing outer Ref via setRef
  {
    const { ir, sources } = lowerSource(`type Int = int
export const f = (
  s: Stream<Int, never, never>,
  r: Ref<Int>,
): Stream<Int, never, never> =>
  map(s, (x) ~> { setRef(r, x); x }, { concurrency: 1 })
`);
    const mapEff = unwrap(fnBody(ir, "f"));
    assert(mapEff.kind === "map-effect");
    mapEff.concurrency = 2;
    const reports = validateModule(ir, sources);
    assert(
      reports.some((r) =>
        r.message.includes("concurrent map cannot use setRef on an outer Ref")
      ),
      JSON.stringify(reports),
    );
  }
});

// ======================================================================== E2a

Deno.test("E2a: relational len propagates through len, map, sort, filter, and list spreads", () => {
  checkAndValidate(`type Int = int
type NonNeg = int where (n) => n >= 0
type NonEmpty = Int[] where (xs) => len(xs) >= 1
type Max5 = Int[] where (xs) => len(xs) <= 5
type Max4 = Int[] where (xs) => len(xs) <= 4

const getItems = (): Int[] => [1, 2]

export const lenDirect = (xs: Int[]): NonNeg => len(xs)
export const lenCall = (): NonNeg => len(getItems())
export const mapPreserves = (xs: NonEmpty): NonEmpty => map(xs, (x) => x + 1)
export const sortPreserves = (xs: NonEmpty): NonEmpty => sort(xs)
export const raceMapped = (xs: NonEmpty): Int ~> race(map(xs, (x) => defer(x)))
export const filterUpper = (xs: Max5): Max5 => filter(xs, (x) => x > 0)
export const spreadNonEmpty = (xs: Int[]): NonEmpty => [1, ...xs]
export const spreadExactUpper = (xs: Max4): Max5 => [1, ...xs]
export const multiSpreadNonEmpty = (xs: Int[]): NonEmpty => [1, ...getItems(), ...xs]
export const filterLenNonNeg = (xs: Int[]): NonNeg => len(filter(xs, (x) => x > 0))
`);

  const rejected = [
    `type Int = int
type NonEmpty = Int[] where (xs) => len(xs) >= 1
export const bad = (xs: NonEmpty): NonEmpty => filter(xs, (x) => x > 0)
`,
    `type Int = int
type NonEmpty = Int[] where (xs) => len(xs) >= 1
const getItems = (): Int[] => []
export const bad = (): NonEmpty => [...getItems()]
`,
    `type Int = int
type Max5 = Int[] where (xs) => len(xs) <= 5
export const bad = (xs: Max5): Max5 => [1, ...xs]
`,
  ];
  for (const src of rejected) {
    assertEquals(codesOf(src), ["type-mismatch/013"], src);
  }
});

Deno.test("E2a validator: rejects stripped or corrupted proofs on map/filter/spread length refinements", () => {
  const { ir, sources } = lowerSource(`type Int = int
type NonEmpty = Int[] where (xs) => len(xs) >= 1
type Max5 = Int[] where (xs) => len(xs) <= 5
const getItems = (): Int[] => [1]

export const raceMapped = (xs: NonEmpty): Int ~> race(map(xs, (x) => defer(x)))
export const filterUpper = (xs: Max5): Max5 => filter(xs, (x) => x > 0)
export const multiSpread = (xs: Int[]): NonEmpty => [1, ...getItems(), ...xs]
`);

  // Strip proof from race(map(...))
  {
    const clone: Mutable<ModuleIR> = structuredClone(ir);
    const raceAll = unwrap(fnBody(clone, "raceMapped"));
    assert(raceAll.kind === "race-all");
    stripProofs(raceAll.jobs);
    const reports = validateModule(clone, sources);
    assert(reports.length > 0, "expected missing race proof rejection");
  }

  // Corrupt proof on filterUpper
  {
    const clone: Mutable<ModuleIR> = structuredClone(ir);
    corruptProof(fnBody(clone, "filterUpper"));
    const reports = validateModule(clone, sources);
    assert(reports.length > 0, "expected invalid filterUpper proof rejection");
  }

  // Strip proof on multiSpread
  {
    const clone: Mutable<ModuleIR> = structuredClone(ir);
    stripProofs(fnBody(clone, "multiSpread"));
    const reports = validateModule(clone, sources);
    assert(reports.length > 0, "expected missing multiSpread proof rejection");
  }
});

// ======================================================================== E2b

Deno.test("E2b: retrySchedule proves non-negative delays statically and emits no RangeError", () => {
  const source = `type Int = int
type Delay = Duration where (d) => d >= 0ms
error E = { kind: "A" | "B" }

const optDelay = (): Option<Delay> => Some(Delay(25ms))
const stepFn = (e: E, attempt: Int): Option<Delay> =>
  if (attempt <= 3) { Some(25ms) } else { None }

export const linearBackoff = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => Some(attempt * 5ms))

export const quadraticBackoff = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => Some(attempt * attempt * 5ms))

export const affineBackoff = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => Some(100ms + attempt * 50ms))

export const zeroFactor = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => Some(0ms * attempt))

export const blockAndIf = (d: Duration): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => {
    const wait = attempt * 5ms
    if (e.kind === "A" && attempt <= 3 && d >= 0ms) {
      Some(d)
    } else if (attempt <= 5) {
      Some(wait)
    } else {
      None
    }
  })

export const matchArms = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) =>
    match attempt {
      1 => Some(10ms),
      2 => optDelay(),
      _ => None,
    }
  )

export const viaFnValue = (): RetrySchedule<E> => retrySchedule(stepFn)
`;
  const ir = checkAndValidate(source);
  const emitted = emitModule(ir);
  assert(emitted.ok, JSON.stringify(emitted));
  const schedStart = emitted.value.text.indexOf("const $schedule =");
  assert(schedStart >= 0, emitted.value.text);
  const schedEnd = emitted.value.text.indexOf(";\n\n", schedStart);
  const schedBody = emitted.value.text.slice(schedStart, schedEnd);
  assert(!schedBody.includes("RangeError"), schedBody);
  assert(
    !emitted.value.text.includes("negative retry delay"),
    emitted.value.text,
  );
});

Deno.test("E2b: retrySchedule rejects negative or unguarded delays", () => {
  const rejected = [
    `type Int = int
error E = {}
export const bad = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => Some(0ms - 1ms))
`,
    `type Int = int
error E = {}
export const bad = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => Some((-1) * 5ms))
`,
    `type Int = int
error E = {}
export const bad = (d: Duration): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => Some(d))
`,
    `type Int = int
error E = {}
const rawStep = (e: E, attempt: Int): Option<Duration> => None
export const bad = (): RetrySchedule<E> => retrySchedule(rawStep)
`,
  ];
  for (const src of rejected) {
    assertEquals(codesOf(src), ["type-mismatch/013"], src);
  }
});

Deno.test("E2b: thenCondition extracts && conjuncts soundly without polluting else/||", () => {
  checkAndValidate(`type Int = int
type Bool = boolean
type Pos = int where (n) => n > 0

export const divAfterAnd = (flag: Bool, a: Int, b: Int): Int =>
  if (flag && b !== 0) { div(a, b) } else { 0 }

export const shortCircuitAnd = (flag: Bool, a: Int, b: Int): Bool =>
  flag && b !== 0 && div(a, b) > 0

export const orOfConjunctions = (flag: Bool, x: Int): Pos =>
  if ((flag && x > 0) || x > 1) { Pos(x) } else { Pos(1) }
`);

  // Soundness: !(flag && x > 0) MUST NOT conclude x <= 0 in else branch!
  const unsoundElse = `type Int = int
type Bool = boolean
type NonPos = int where (n) => n <= 0
export const bad = (flag: Bool, x: Int): NonPos =>
  if (flag && x > 0) { NonPos(0) } else { NonPos(x) }
`;
  assertEquals(codesOf(unsoundElse), ["type-mismatch/013"]);

  // Soundness: (flag && x > 0) || ... RHS of || MUST NOT assume x <= 0!
  const unsoundOr = `type Int = int
type Bool = boolean
type NonPos = int where (n) => n <= 0
const needNonPos = (n: NonPos): Bool => true
export const bad = (flag: Bool, x: Int): Bool =>
  (flag && x > 0) || needNonPos(NonPos(x))
`;
  assertEquals(codesOf(unsoundOr), ["type-mismatch/013"]);
});

Deno.test("E2b: refined closed units work with full closed-unit safety", () => {
  checkAndValidate(`type Int = int
type Bool = boolean
type Delay = Duration where (d) => d >= 0ms
type AfterEpoch = Instant where (t) => t >= 0

export const adopt = (): Delay => 5ms
export const construct = (): Delay => Delay(10ms)
export const sleepDelay = (d: Delay): void ~> sleep(d)
export const timeoutDelay = (d: Delay): Int fails TimeoutError ~> timeout(1, d)
export const compareDelay = (d: Delay): Bool => d >= 0ms && d === 5ms
export const addDelay = (d: Delay): Duration => d + 1ms
export const scaleDelay = (d: Delay): Duration => d * 2
export const shiftInstant = (t: AfterEpoch, d: Delay): Instant => t + d
export const matchDelay = (d: Delay): Int =>
  match d {
    0ms => 0,
    _ => 1,
  }
`);

  // Closed-unit isolation preserved:
  const badCases: readonly [string, string][] = [
    [
      `type Delay = Duration where (d) => d >= 0ms
export const bad = (): Delay => 5
`,
      "type-mismatch/003",
    ],
    [
      `type Pos = int where (n) => n > 0
export const bad = (): Pos => 5ms
`,
      "type-mismatch/003",
    ],
    [
      `type Bool = boolean
type Delay = Duration where (d) => d >= 0ms
export const bad = (d: Delay): Bool => d >= 0
`,
      "type-mismatch/007",
    ],
    [
      `type Delay = Duration where (d) => d >= 0ms
export const bad = (d: Delay): Duration => d + 1
`,
      "type-mismatch/007",
    ],
    [
      `type Int = int
type Delay = Duration where (d) => d >= 0ms
export const bad = (d: Delay): Int => div(d, 2)
`,
      "type-mismatch/003",
    ],
    [
      `type DelayA = Duration where (d) => d >= 0ms
type DelayB = Duration where (d) => d >= 0ms
export const bad = (d: DelayA): DelayB => d
`,
      "type-mismatch/003",
    ],
  ];
  for (const [src, code] of badCases) {
    assertEquals(codesOf(src), [code], src);
  }
});

Deno.test("E2b validator: rejects missing or corrupted retrySchedule delay proofs across forms", () => {
  const { ir, sources } = lowerSource(`type Int = int
type Delay = Duration where (d) => d >= 0ms
error E = {}
const stepFn = (e: E, attempt: Int): Option<Delay> => None
const optDelay = (): Option<Delay> => None

export const inlineMul = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => Some(attempt * 5ms))

export const inlineFallback = (): RetrySchedule<E> =>
  retrySchedule((e: E, attempt: Int) => optDelay())

export const fnValue = (): RetrySchedule<E> => retrySchedule(stepFn)
`);

  // 1. Missing proof on inline Some(attempt * 5ms)
  {
    const clone: Mutable<ModuleIR> = structuredClone(ir);
    const sched = unwrap(fnBody(clone, "inlineMul"));
    assert(sched.kind === "retry-schedule");
    assert(sched.step.kind === "closure");
    assert(sched.step.body.kind === "some");
    stripProofs(sched.step.body.value);
    assert(validateModule(clone, sources).length > 0);
  }

  // 2. Corrupted proof on inline fallback Option<Delay>
  {
    const clone: Mutable<ModuleIR> = structuredClone(ir);
    const sched = unwrap(fnBody(clone, "inlineFallback"));
    assert(sched.kind === "retry-schedule");
    assert(sched.step.kind === "closure");
    corruptProof(sched.step.body);
    assert(validateModule(clone, sources).length > 0);
  }

  // 3. Missing proof on non-inline fnValue
  {
    const clone: Mutable<ModuleIR> = structuredClone(ir);
    const sched = unwrap(fnBody(clone, "fnValue"));
    assert(sched.kind === "retry-schedule");
    stripProofs(sched.step);
    assert(validateModule(clone, sources).length > 0);
  }
});

// ======================================================================== E3a

function snapshotOf(files: Record<string, string>) {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    Object.keys(files).filter((f) => f.endsWith(".eff")).sort(),
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(
    checked.value.diagnostics,
    [],
    JSON.stringify(checked.value.diagnostics),
  );
  return buildProjectInterface(checked.value);
}

Deno.test("E3a: ambient Clock/Random enter ContractPayload, change hashes, and diff as MAJOR/MINOR", () => {
  const pureBase = snapshotOf({
    "main.eff": `type Int = int
service Ping { readonly ping(): Int }
export const work = (): Int with Ping.ping ~> Ping.ping()
`,
  });
  const withClock = snapshotOf({
    "main.eff": `type Int = int
service Ping { readonly ping(): Int }
export const work = (): Int with Ping.ping ~> {
  const _t = now()
  Ping.ping()
}
`,
  });
  const withBoth = snapshotOf({
    "main.eff": `type Int = int
service Ping { readonly ping(): Int }
export const work = (): Int with Ping.ping ~> {
  const _t = now()
  const _n = randomInt(0, 10)
  Ping.ping()
}
`,
  });

  // Body-only addition of `now()` changes module contract hash!
  assertNotEquals(pureBase.modules.main.hash, withClock.modules.main.hash);
  assertEquals(pureBase.modules.main.payload.values[0].ambient, undefined);
  assertEquals(withClock.modules.main.payload.values[0].ambient, {
    clock: true,
  });
  assertEquals(withBoth.modules.main.payload.values[0].ambient, {
    clock: true,
    random: true,
  });

  // Adding Clock is major; removing Clock is minor
  const addedClock = diffProjectInterfaces(pureBase, withClock);
  assertEquals(addedClock.bump, "major");
  assertEquals(addedClock.changes.length, 1);
  assertEquals(addedClock.changes[0].summary, "added ambient Clock dependency");

  const removedClock = diffProjectInterfaces(withClock, pureBase);
  assertEquals(removedClock.bump, "minor");
  assertEquals(
    removedClock.changes[0].summary,
    "removed ambient Clock dependency",
  );

  // Adding Random is major; removing Random is minor
  const addedRandom = diffProjectInterfaces(withClock, withBoth);
  assertEquals(addedRandom.bump, "major");
  assertEquals(
    addedRandom.changes[0].summary,
    "added ambient Random dependency",
  );

  const removedRandom = diffProjectInterfaces(withBoth, withClock);
  assertEquals(removedRandom.bump, "minor");
  assertEquals(
    removedRandom.changes[0].summary,
    "removed ambient Random dependency",
  );

  // Unchanged ambient is patch with zero changes
  const unchanged = diffProjectInterfaces(withBoth, withBoth);
  assertEquals(unchanged.bump, "patch");
  assertEquals(unchanged.changes, []);

  // Transitive across modules
  const transitiveBefore = snapshotOf({
    "helper.eff": `export type Int = int
export const tick = (): Int ~> { const r = makeRef(1); getRef(r) }
`,
    "main.eff": `import { Int, tick } from "./helper.eff"
export const entry = (): Int ~> tick()
`,
  });
  const transitiveAfter = snapshotOf({
    "helper.eff": `export type Int = int
export const tick = (): Int ~> { const _t = now(); randomInt(0, 5) }
`,
    "main.eff": `import { Int, tick } from "./helper.eff"
export const entry = (): Int ~> tick()
`,
  });
  const transitiveDiff = diffProjectInterfaces(
    transitiveBefore,
    transitiveAfter,
  );
  assertEquals(transitiveDiff.bump, "major");
  assert(
    transitiveDiff.changes.some((c) =>
      c.module === "main" && c.name === "entry" &&
      c.summary === "added ambient Clock dependency"
    ),
    JSON.stringify(transitiveDiff.changes),
  );
  assert(
    transitiveDiff.changes.some((c) =>
      c.module === "main" && c.name === "entry" &&
      c.summary === "added ambient Random dependency"
    ),
    JSON.stringify(transitiveDiff.changes),
  );
});

Deno.test("E3a: parseProjectInterface round-trips valid ambient flags and rejects malformed ones", () => {
  const snap = snapshotOf({
    "main.eff": `type Int = int
export const pick = (): Int ~> randomInt(0, 10)
`,
  });
  const text = serializeProjectInterface(snap);
  const parsed = parseProjectInterface(text);
  assert(parsed.ok);
  assertEquals(parsed.value, snap);

  for (
    const badAmbient of [
      "clock",
      { clock: false },
      { random: 1 },
      { unknownFlag: true },
    ]
  ) {
    const raw = JSON.parse(text);
    raw.modules.main.payload.values[0].ambient = badAmbient;
    const res = parseProjectInterface(JSON.stringify(raw));
    assertEquals(res.ok, false, JSON.stringify(badAmbient));
  }
});
