// Wave 4B soundness tests:
// - E2c: proof-carrying total array indexing `get(xs, i): E`
// - E2d-2: total `tryInt(x: number): Option<int>`
// - E2d-1: proved `$int` overflow elision (`SAFE_INT_ID`)
// - E6: CLI `--audit-host` FFI escape checker

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  type Expr,
  type FunctionType,
  type ModuleIR,
  type RefinementProof,
  SAFE_INT_ID,
} from "../src/core/ir.ts";
import { checkProject, emitModule, memoryHost } from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { IN_BOUNDS_INDEX_ID } from "../src/core/validate/refinements.ts";
import {
  auditHostProject,
  auditHostSource,
  formatHostAudit,
} from "../src/cli/host_audit.ts";
import { main } from "../src/cli/main.ts";
import type { HostIo } from "../src/host/io.ts";
import { assertValidProject } from "./helpers.ts";
import { memoryIo, under } from "./cli_helpers.ts";

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };

const PRELUDE = "type Int = int\ntype Num = number\ntype Text = string\n";

function checkSingle(source: string) {
  const full = `${PRELUDE}${source}`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": full }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  return checked.value;
}

function checkAndValidate(source: string): ModuleIR {
  const full = `${PRELUDE}${source}`;
  const project = checkSingle(source);
  assertEquals(project.diagnostics, [], JSON.stringify(project.diagnostics));
  const lowered = assertValidProject(project);
  const ir = lowered.get("main");
  assert(ir !== undefined && ir.ok);
  assertEquals(
    validateModule(ir.value, new Map([["main.eff", full]])),
    [],
  );
  return ir.value;
}

function emitValid(source: string): string {
  const ir = checkAndValidate(source);
  const emitted = emitModule(ir);
  assert(emitted.ok, JSON.stringify(emitted));
  return emitted.value.text;
}

function lowerSource(
  source: string,
): { ir: Mutable<ModuleIR>; sources: Map<string, string> } {
  const full = `${PRELUDE}${source}`;
  const ir = checkAndValidate(source);
  return {
    ir: structuredClone(ir) as Mutable<ModuleIR>,
    sources: new Map([["main.eff", full]]),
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

function findImportedCallee(
  ir: Mutable<ModuleIR>,
  call: Mutable<Expr>,
): Mutable<FunctionType> {
  assert(call.kind === "call" && call.callee.kind === "reference");
  const target = call.callee.target;
  const imp = ir.imports.flatMap((m) => m.values).find((v) => v.id === target);
  assert(imp !== undefined && imp.type.kind === "function", target);
  return imp.type as Mutable<FunctionType>;
}

function borrowedSafeIntProof(): Mutable<RefinementProof> {
  const { ir } = lowerSource(`export const f = (): Int => 1 + 1`);
  const expr = unwrap(fnBody(ir, "f"));
  const proof = expr.proofs?.find((p) => p.target === SAFE_INT_ID);
  assert(proof !== undefined, "expected 1 + 1 to carry a SAFE_INT_ID proof");
  return structuredClone(proof);
}

// ---------------------------------------------------------------------------
// E2c: Proof-carrying total array indexing `get(xs, i): E`
// ---------------------------------------------------------------------------

Deno.test("E2c: get accepts statically in-bounds indices and emits guardless xs[i]!", () => {
  const source = `
    type NonEmpty = int[] where (xs) => len(xs) > 0
    type Pair = int[] where (xs) => len(xs) > 1
    export service Store {
      readonly items(): Int[]
      readonly pair(): Pair
    }
    export const lit = (): Int => get([10, 20, 30], 2)
    export const first = (xs: NonEmpty): Int => get(xs, 0)
    export const fromPairCall = (): Int with Store.pair ~> get(Store.pair(), 1)
    export const guarded = (xs: Int[], i: Int): Int =>
      if (i >= 0 && i < len(xs)) { get(xs, i) } else { 0 }
    export const afterMap = (xs: NonEmpty): Int =>
      get(map(xs, (n) => n + 1), 0)
    export const afterSort = (xs: NonEmpty): Int => get(sort(xs), 0)
    export const spreadZero = (xs: Int[]): Int => get([1, ...xs], 0)
    export const spreadLast = (xs: Int[]): Int => get([1, ...xs], len(xs))
    export const spreadOpaque = (xs: Int[]): Int with Store.items ~>
      get([1, ...Store.items(), ...xs], 0)
    export const nested = (matrix: NonEmpty[], i: Int): Int =>
      if (i >= 0 && i < len(matrix)) { get(get(matrix, i), 0) } else { 0 }
  `;
  const js = emitValid(source);
  assertStringIncludes(js, "[2]!");
  assertStringIncludes(js, "xs[0]!");
  assertStringIncludes(js, "xs[i]!");
  assert(!js.includes("$at("), "get must not emit $at runtime wrapper");
});

Deno.test("E2c: get is shadowable by a user binding", () => {
  const source = `
    const get = (a: Int, b: Int): Int => a + b
    export const main = (): Int => get(2, 3)
  `;
  checkAndValidate(source);
});

Deno.test("E2c: get rejects unproved indices, out-of-bounds indices, closed units, non-arrays, and pipelines", () => {
  const unguarded = checkSingle(
    `export const f = (xs: Int[], i: Int): Int => get(xs, i)`,
  );
  assertEquals(
    unguarded.diagnostics.map((d) => d.code),
    ["type-mismatch/013"],
  );
  assertStringIncludes(
    unguarded.diagnostics[0]!.hint ?? "",
    "0 <= index && index < len(array)",
  );

  assertEquals(
    codesOf(
      `export const f = (): Int => { const xs: Int[] = []\n get(xs, 0) }`,
    ),
    ["type-mismatch/013"],
  );
  assertEquals(
    codesOf(`export const f = (xs: Int[]): Int => get(xs, len(xs))`),
    ["type-mismatch/013"],
  );
  assertEquals(
    codesOf(`export const f = (xs: Int[]): Int => get(xs, -1)`),
    ["type-mismatch/013"],
  );
  assertEquals(
    codesOf(`export const f = (xs: Int[], i: Int): Int => get(xs, i * i)`),
    ["type-mismatch/013"],
  );
  assertEquals(
    codesOf(`
      export service Store { readonly items(): Int[] }
      export const f = (): Int with Store.items ~> get(Store.items(), 0)
    `),
    ["type-mismatch/013"],
  );
  assertEquals(
    codesOf(`export const f = (xs: Int[]): Int => get(xs, 1ms)`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`export const f = (): Int => get(123, 0)`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`export const f = (xs: Int[]): Int => xs |> get(0)`),
    ["type-mismatch/010"],
  );
});

Deno.test("E2c validator: forged get IR rejects missing/corrupt proofs, bad shapes, and closed-unit indices", () => {
  // 1. Missing InBoundsIndex proof on direct xsLen path
  {
    const { ir, sources } = lowerSource(`
      type NonEmpty = int[] where (xs) => len(xs) > 0
      export const f = (xs: NonEmpty): Int => get(xs, 0)
    `);
    const call = unwrap(fnBody(ir, "f"));
    assert(call.kind === "call");
    delete call.proofs;
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected missing InBoundsIndex proof error");
  }

  // 2. Corrupt InBoundsIndex proof on exprBounds spread path
  {
    const { ir, sources } = lowerSource(`
      export service Store { readonly items(): Int[] }
      export const f = (): Int with Store.items ~> get([1, ...Store.items()], 0)
    `);
    const body = fnBody(ir, "f");
    const calls: Mutable<Expr>[] = [];
    const visit = (e: Mutable<Expr>): void => {
      if (e.kind === "call") {
        if (e.proofs?.some((p) => p.target === IN_BOUNDS_INDEX_ID)) {
          calls.push(e);
        }
        visit(e.callee as Mutable<Expr>);
        for (const arg of e.arguments) visit(arg as Mutable<Expr>);
      } else if (e.kind === "block") {
        for (const step of e.steps) {
          if (step.kind === "bind") visit(step.value as Mutable<Expr>);
          else if (step.kind === "evaluate") visit(step.value as Mutable<Expr>);
        }
        visit(e.result as Mutable<Expr>);
      } else if (e.kind === "run") {
        visit(e.value as Mutable<Expr>);
      }
    };
    visit(body);
    assertEquals(calls.length, 1);
    delete calls[0]!.proofs;
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected missing spread InBoundsIndex proof");
  }

  // 3. Forged get call with non-linear index (idx === undefined)
  {
    const { ir, sources } = lowerSource(`
      type NonEmpty = int[] where (xs) => len(xs) > 0
      export const f = (xs: NonEmpty, i: Int): Int => {
        const sq = i * i
        get(xs, 0)
      }
    `);
    const body = fnBody(ir, "f");
    assert(body.kind === "block");
    const bindStep = body.steps[0]!;
    assert(bindStep.kind === "bind");
    const mulExpr = structuredClone(bindStep.value) as Mutable<Expr>;
    const call = unwrap(body.result as Mutable<Expr>);
    assert(call.kind === "call");
    call.arguments[1] = mulExpr;
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected non-linear index rejection");
  }

  // 4. Forged get call with unbounded array call (lenFacts.length === 0)
  {
    const { ir, sources } = lowerSource(`
      export service Store { readonly items(): Int[] }
      export const f = (): Int with Store.items ~> {
        const raw = Store.items()
        get([1, ...raw], 0)
      }
    `);
    const body = fnBody(ir, "f");
    assert(body.kind === "block");
    const bindStep = body.steps[0]!;
    assert(bindStep.kind === "bind");
    const inlineStoreCall = structuredClone(bindStep.value) as Mutable<Expr>;
    const call = unwrap(body.result as Mutable<Expr>);
    assert(call.kind === "call");
    call.arguments[0] = inlineStoreCall;
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected unbounded array call rejection");
  }

  // 5. Forged checkGetShape: wrong parameter types, wrong return type, impure
  const getMutations: readonly ((fnType: Mutable<FunctionType>) => void)[] = [
    (fnType) => {
      fnType.parameters = [{ kind: "primitive", name: "int" }];
    },
    (fnType) => {
      fnType.result = { kind: "primitive", name: "string" };
    },
    (fnType) => {
      fnType.execution = "effect";
    },
  ];
  for (const mutate of getMutations) {
    const { ir, sources } = lowerSource(
      `export const f = (): Int => get([1], 0)`,
    );
    const fnType = findImportedCallee(ir, unwrap(fnBody(ir, "f")));
    mutate(fnType);
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected checkGetShape rejection");
  }

  // 6. Forged UNITLESS_BUILTINS violation on `get` with Duration index
  {
    const { ir, sources } = lowerSource(
      `export const f = (): Int => get([1, 2], 0)`,
    );
    const durIr = lowerSource(`export const d = (): Duration => 1ms`).ir;
    const durExpr = structuredClone(fnBody(durIr, "d"));
    const call = unwrap(fnBody(ir, "f"));
    assert(call.kind === "call");
    call.arguments[1] = durExpr;
    const errors = validateModule(ir, sources);
    assert(
      errors.some((e) => e.message.includes("does not take a closed unit")),
      JSON.stringify(errors),
    );
  }
});

// ---------------------------------------------------------------------------
// E2d-2: Total `tryInt(x: number): Option<int>`
// ---------------------------------------------------------------------------

Deno.test("E2d-2: tryInt accepts number, int, and numeric identities, emits $tryInt, and is shadowable", () => {
  const source = `
    type Score = number
    export const fromNum = (x: Num): Option<Int> => tryInt(x)
    export const fromInt = (n: Int): Option<Int> => tryInt(n)
    export const fromScore = (s: Score): Option<Int> => tryInt(s)
  `;
  const js = emitValid(source);
  assertStringIncludes(js, "const $tryInt = (value: number)");
  assertStringIncludes(js, "$tryInt(x)");
  assertStringIncludes(js, "$tryInt(n)");
  assertStringIncludes(js, "$tryInt(s)");
  assert(!js.includes("RangeError"), "tryInt must never emit RangeError");

  checkAndValidate(`
    const tryInt = (s: Text): Text => s
    export const main = (): Text => tryInt("ok")
  `);
});

Deno.test("E2d-2: tryInt rejects closed units, non-numbers, and pipelines", () => {
  assertEquals(
    codesOf(`export const f = (): Option<Int> => tryInt(5ms)`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`export const f = (): Option<Int> ~> tryInt(now())`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`export const f = (): Option<Int> => tryInt("42")`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`export const f = (x: Num): Option<Int> => x |> tryInt`),
    ["type-mismatch/010"],
  );
});

Deno.test("E2d-2 validator: forged tryInt IR rejects bad shapes and closed-unit arguments", () => {
  const tryIntMutations: readonly ((fnType: Mutable<FunctionType>) => void)[] =
    [
      (fnType) => {
        fnType.parameters = [{ kind: "primitive", name: "string" }];
      },
      (fnType) => {
        fnType.result = { kind: "primitive", name: "int" };
      },
      (fnType) => {
        fnType.execution = "effect";
      },
    ];
  for (const mutate of tryIntMutations) {
    const { ir, sources } = lowerSource(
      `export const f = (x: Num): Option<Int> => tryInt(x)`,
    );
    const fnType = findImportedCallee(ir, unwrap(fnBody(ir, "f")));
    mutate(fnType);
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected checkTryIntShape rejection");
  }

  // UNITLESS_BUILTINS violation on `tryInt` with Duration argument
  {
    const { ir, sources } = lowerSource(
      `export const f = (): Option<Int> => tryInt(1)`,
    );
    const durIr = lowerSource(`export const d = (): Duration => 1ms`).ir;
    const durExpr = structuredClone(fnBody(durIr, "d"));
    const call = unwrap(fnBody(ir, "f"));
    assert(call.kind === "call");
    call.arguments[0] = durExpr;
    const errors = validateModule(ir, sources);
    assert(
      errors.some((e) => e.message.includes("does not take a closed unit")),
      JSON.stringify(errors),
    );
  }
});

// ---------------------------------------------------------------------------
// E2d-1: Proved `$int` overflow elision (`SAFE_INT_ID`)
// ---------------------------------------------------------------------------

Deno.test("E2d-1: elides $int on statically bounded +, -, *, and unary -", () => {
  const source = `
    type Percent = int where (n) => n >= 0 && n <= 100
    export const sumBounded = (a: Int, b: Int): Int =>
      if (a >= 0 && a <= 100 && b >= 0 && b <= 100) { a + b } else { 0 }
    export const diffBounded = (a: Int, b: Int): Int =>
      if (a >= 0 && a <= 100 && b >= 0 && b <= 100) { a - b } else { 0 }
    export const prodPct = (a: Percent, b: Percent): Int => Int(a * b)
    export const leftConstMul = (a: Int): Int =>
      if (a >= 0 && a <= 100) { 100 * a } else { 0 }
    export const rightConstMul = (a: Int): Int =>
      if (a >= 0 && a <= 100) { a * 100 } else { 0 }
    export const zeroMul = (a: Int): Int =>
      if (a >= 0 && a <= 100) { 0 * a } else { 0 }
    export const mulZero = (a: Int): Int =>
      if (a >= 0 && a <= 100) { a * 0 } else { 0 }
    export const negBounded = (a: Int): Int =>
      if (a >= 0 && a <= 100) { -a } else { 0 }
    export const bumpPct = (a: Percent): Percent =>
      if (a <= 50) { a + 10 } else { a }
    export const lenDiff = (xs: Int[], ys: Int[]): Int => len(xs) - len(ys)
    export const nextIdx = (xs: Int[], i: Int): Int =>
      if (i >= 0 && i < len(xs)) { i + 1 } else { 0 }
    export const durAdd = (): Duration => 10ms + 20ms
    export const constSub = (): Int => 0 - 1
    export const constMul = (): Int => 2 * 3
    export const constNegMul = (): Int => (-2) * (-3)
    export const constSignedMul = (): Int => (-2) * 3
  `;
  const js = emitValid(source);
  assert(
    !js.includes("$int"),
    `expected $int to be completely elided, got:\n${js}`,
  );
});

Deno.test("E2d-1: retains $int on unproved, overflow-risk, or -0-risk integer arithmetic", () => {
  const cases: readonly [string, string][] = [
    ["unconstrained add", `export const f = (a: Int, b: Int): Int => a + b`],
    ["unconstrained sub", `export const f = (a: Int, b: Int): Int => a - b`],
    [
      "unconstrained mul",
      `export const f = (a: Int, b: Int): Int => Int(a * b)`,
    ],
    ["unconstrained neg", `export const f = (a: Int): Int => -a`],
    [
      "negative const times non-negative (risk of -0)",
      `export const f = (p: Int): Int =>
         if (p >= 0 && p <= 100) { (-1) * p } else { 0 }`,
    ],
    [
      "zero times negative constant (produces -0)",
      `export const f = (): Int => 0 * (-1)`,
    ],
    [
      "constant safe-int overflow",
      `export const f = (): Int => 9007199254740991 + 1`,
    ],
    [
      "product exceeds SQRT_SAFE_INT bound",
      `type Big = int where (n) => n >= 0 && n <= 100000000
       export const f = (a: Big, b: Big): Int => Int(a * b)`,
    ],
  ];
  for (const [label, source] of cases) {
    const js = emitValid(source);
    assertStringIncludes(js, "$int(", `${label} must retain $int`);
  }
});

Deno.test("E2d-1 validator: rejects forged SAFE_INT_ID proofs on unproved, -0-risk, non-linear, and float ops", () => {
  const forged = borrowedSafeIntProof();

  // 1. Unproved a + b with forged SAFE_INT_ID proof
  {
    const { ir, sources } = lowerSource(
      `export const f = (a: Int, b: Int): Int => a + b`,
    );
    const expr = unwrap(fnBody(ir, "f"));
    assert(expr.kind === "binary");
    expr.proofs = [structuredClone(forged)];
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected unproved a + b SAFE_INT rejection");
  }

  // 2. Negative-factor multiplication (-1) * p (safeIntGoal === undefined)
  {
    const { ir, sources } = lowerSource(`
      export const f = (p: Int): Int =>
        if (p >= 0 && p <= 100) { (-1) * p } else { 0 }
    `);
    const branch = unwrap(fnBody(ir, "f"));
    assert(branch.kind === "if");
    const expr = unwrap(branch.then as Mutable<Expr>);
    assert(expr.kind === "binary");
    expr.proofs = [structuredClone(forged)];
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected (-1) * p SAFE_INT rejection");
  }

  // 3. Non-linear (a * b) + c with forged SAFE_INT_ID proof (l === undefined)
  {
    const { ir, sources } = lowerSource(
      `export const f = (a: Int, b: Int, c: Int): Int => (a * b) + c`,
    );
    const expr = unwrap(fnBody(ir, "f"));
    assert(expr.kind === "binary");
    expr.proofs = [structuredClone(forged)];
    const errors = validateModule(ir, sources);
    assert(errors.length > 0, "expected non-linear SAFE_INT rejection");
  }

  // 4. Float addition number + number with forged SAFE_INT_ID proof -> unused proof audit
  {
    const { ir, sources } = lowerSource(
      `export const f = (a: Num, b: Num): Num => a + b`,
    );
    const expr = unwrap(fnBody(ir, "f"));
    assert(expr.kind === "binary");
    expr.proofs = [structuredClone(forged)];
    const errors = validateModule(ir, sources);
    assert(
      errors.some((e) => e.message.includes("no supported obligation")),
      JSON.stringify(errors),
    );
  }

  // 5. Unary - on unconstrained int (lowers to `0 - a`) with forged SAFE_INT_ID proof
  {
    const { ir, sources } = lowerSource(
      `export const f = (a: Int): Int => -a`,
    );
    const expr = unwrap(fnBody(ir, "f"));
    assert(expr.kind === "binary");
    expr.proofs = [structuredClone(forged)];
    const errors = validateModule(ir, sources);
    assert(
      errors.length > 0,
      "expected unconstrained unary - SAFE_INT rejection",
    );
  }
});

// ---------------------------------------------------------------------------
// E6: CLI `--audit-host` FFI escape checker
// ---------------------------------------------------------------------------

Deno.test("E6: auditHostSource allows clean host TypeScript and avoids false positives", () => {
  const cleanTs = `
    import { foo as any, bar as never } from "./mod.ts";
    import type { A as any } from "./types.ts";
    import def, * as ns from "./ns.ts";
    import def2, { x as any } from "./named.ts";
    export { x as any, y as never } from "./named.ts";
    export * as allNs from "./ns.ts";
    export type { A as never } from "./types.ts";

    const parsed: unknown = JSON.parse('{"a": "as any"}') as unknown;
    const dyn = import("./dynamic.ts");
    const prop = { as: 1 };
    const v1 = prop.as;
    const v2 = prop?.as;
    const s1 = "as any as never as unknown as Foo @ts-ignore";
    const s2 = 'escaped \\' as any @ts-expect-error';
    const t1 = \`head \${v1 + 1} as any \${{ nested: 1 }.nested} @ts-nocheck \\\`\`;
    const r1 = /as any\\/[a/b] as never/gi;
    const div = 100 / 2 / 5;
    const ops = (a: number, b: number) => a && b || a ?? b;
    const generic: Array<any> = [];
    const mapped: Record<string, never> = {};
    function id<T>(x: T): T { return x; }
    const called = id<any>(1.5);
    const cmp = 1 < 2;
    /* normal comment without directive */
    // normal line comment
  `;
  assertEquals(auditHostSource("host.ts", cleanTs), []);

  // JSX `<any>` in `.tsx` is allowed, and unclosed literals/comments don't crash
  assertEquals(
    auditHostSource("ui.tsx", "export const C = () => <any />;"),
    [],
  );
  assertEquals(auditHostSource("eof.ts", "const s = `unclosed"), []);
  assertEquals(auditHostSource("eof2.ts", "/* unclosed comment"), []);
  assertEquals(auditHostSource("eof3.ts", 'const s = "unclosed'), []);
});

Deno.test("E6: auditHostSource flags unsafe assertions and TS suppression directives", () => {
  const dirty = [
    "// @ts-ignore bypass",
    "/* multi-line",
    " * @ts-expect-error hidden",
    " * @ts-nocheck also",
    " */",
    "const a = (1) as any;",
    "const b = a as never;",
    "const c = b as unknown as string;",
    "const d = (c as unknown) as number;",
    "const e = d as unknown as any;",
    "const f = <any>e;",
    "const g = (<never>f);",
  ].join("\n");

  const findings = auditHostSource("adapter.ts", dirty);
  assertEquals(
    findings.map((f) => f.code),
    [
      "host-audit/002", // ts-ignore
      "host-audit/002", // ts-expect-error
      "host-audit/002", // ts-nocheck
      "host-audit/001", // as any
      "host-audit/001", // as never
      "host-audit/001", // as unknown as string
      "host-audit/001", // (c as unknown) as number
      "host-audit/001", // as unknown as any (reported once!)
      "host-audit/001", // <any>
      "host-audit/001", // <never>
    ],
  );

  // Verify standard and pretty formatters
  const report = {
    files: ["adapter.ts"],
    findings,
    texts: new Map([["adapter.ts", dirty]]),
  };
  const plain = formatHostAudit(report, false);
  assertEquals(plain.length, 10);
  assertStringIncludes(plain[0]!, "adapter.ts:1:4: error host-audit/002:");
  assertStringIncludes(plain[3]!, "error host-audit/001: unsafe `as any`");

  const pretty = formatHostAudit(report, true).join("\n");
  assertStringIncludes(pretty, "-- ERROR [host-audit/002]");
  assertStringIncludes(pretty, "-- ERROR [host-audit/001]");
  assertStringIncludes(pretty, "Hint:");

  // Multi-line span and missing source fallback in formatHostAudit
  const multiLine = formatHostAudit(
    {
      files: ["m.ts"],
      findings: [
        {
          code: "host-audit/001",
          message: "multi",
          hint: "fix",
          span: { source: "m.ts", start: 0, end: 12 },
        },
        {
          code: "host-audit/001",
          message: "missing",
          hint: "fix",
          span: { source: "missing.ts", start: 0, end: 1 },
        },
      ],
      texts: new Map([["m.ts", "x as\nany + 1"]]),
    },
    true,
  ).join("\n");
  assertStringIncludes(multiLine, "1 | x as");
  assertStringIncludes(multiLine, "missing.ts:1:1");
});

Deno.test("E6: auditHostProject skips generated modules, decl files, ignored dirs, and symlinks", () => {
  const ROOT = "/proj";
  const m = memoryIo(under(ROOT, {
    "effektive.json": "{}",
    "app.eff": "type Int = int\nexport const x = (): Int => 1\n",
    "app.ts": "export const x = () => (1 as any);\n", // paired with app.eff -> skipped
    "stale.ts":
      "// Generated from old.eff by the Effektive compiler. Do not edit.\nexport const y = 1 as any;\n", // header -> skipped
    "types.d.ts": "export type X = any; const y = 1 as any;\n", // .d.ts -> skipped
    "types.d.mts": "const y = 1 as any;\n",
    "types.d.cts": "const y = 1 as any;\n",
    "node_modules/pkg/index.ts": "export const x = 1 as any;\n",
    "dist/bundle.ts": "export const x = 1 as any;\n",
    ".git/hook.ts": "export const x = 1 as any;\n",
    ".effektive/cache.ts": "export const x = 1 as any;\n",
    "notes.md": "as any\n",
    "sub/clean.mts":
      "export const ok = (x: string) => JSON.parse(x) as unknown;\n",
    "sub/bad.cts": "export const bad = (x: unknown) => x as any;\n",
    "linked.ts": "export const bad = 1 as any;\n",
  }));

  const wrappedIo: HostIo = {
    ...m.io,
    fs: {
      ...m.io.fs,
      entryKind: (path: string) =>
        path.endsWith("linked.ts")
          ? { ok: true, value: "symlink" }
          : m.io.fs.entryKind(path),
    },
  };

  const report = auditHostProject(wrappedIo, ROOT, new Set(["app.ts"]));
  assertEquals(report.files, [
    "dist/bundle.ts",
    "sub/bad.cts",
    "sub/clean.mts",
  ]);
  assertEquals(
    report.findings.map((f) => [f.span.source, f.code]),
    [["dist/bundle.ts", "host-audit/001"], ["sub/bad.cts", "host-audit/001"]],
  );
});

Deno.test("E6 CLI: `effektive check --audit-host` exits 0 on clean host and 1 on FFI escapes", async () => {
  const ROOT = "/proj";
  // Clean project
  const clean = memoryIo(under(ROOT, {
    "effektive.json": "{}",
    "app.eff": "type Int = int\nexport const ok = (x: Int): Int => x\n",
    "main.ts":
      "export const parse = (raw: string): unknown => JSON.parse(raw) as unknown;\n",
  }));
  const cleanCode = await main(["check", ROOT, "--audit-host"], clean.io);
  assertEquals(cleanCode, 0);
  assertStringIncludes(
    clean.err.join(""),
    "host audit: 1 file scanned, 0 findings",
  );

  // Dirty project with --pretty
  const dirty = memoryIo(under(ROOT, {
    "effektive.json": "{}",
    "app.eff": "type Int = int\nexport const ok = (x: Int): Int => x\n",
    "main.ts": "// @ts-ignore\nexport const bad = (x: unknown) => x as any;\n",
  }));
  const dirtyCode = await main(
    ["check", ROOT, "--audit-host", "--pretty"],
    dirty.io,
  );
  assertEquals(dirtyCode, 1);
  assertStringIncludes(dirty.out.join(""), "-- ERROR [host-audit/002]");
  assertStringIncludes(dirty.out.join(""), "-- ERROR [host-audit/001]");
  assertStringIncludes(
    dirty.err.join(""),
    "host audit: 1 file scanned, 2 findings",
  );
});
