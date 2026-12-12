// The `Duration` type (unit ES1b): a closed untagged identity over `int` whose
// values are numbers of milliseconds. Checking runs through checkProject, and
// forged IR runs through validateModule. Runtime behavior is in
// duration_type_slow_test.ts.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import {
  DURATION_ID,
  type Expr,
  INSTANT_ID,
  type ModuleIR,
} from "../src/core/ir.ts";
import { validateModule } from "../src/core/validate/index.ts";
import {
  allExprs,
  assertValidProject,
  diagnosticsOf,
  emitFiles,
  loweredModule,
} from "./helpers.ts";

const TYPES = `type Int = int
type Num = number
type Flag = boolean
`;

function body(expression: string, result = "Duration"): string[] {
  return diagnosticsOf(
    `${TYPES}export const f = (n: Int, d: Duration, x: Num): ${result} => ${expression}\n`,
  );
}

// ------------------------------------------------------------------ type rule

Deno.test("a bare int never fits Duration, but a Duration widens to int", () => {
  assertEquals(body("5"), [
    "type-mismatch/003 the function body has type int, but Duration is expected",
  ]);
  assertEquals(body("n"), [
    "type-mismatch/003 the function body has type Int, but Duration is expected",
  ]);
  assertEquals(body("5s"), []);
});

Deno.test("timeout and sleep reject an int", () => {
  assertEquals(
    diagnosticsOf(
      `${TYPES}export const a = (): Int fails TimeoutError ~> timeout(1, 5)\n`,
    ),
    ["type-mismatch/003 the timeout duration has type int, but Duration is expected"],
  );
});

Deno.test("a module cannot declare a type named Duration", () => {
  assertEquals(diagnosticsOf("type Duration = int\n"), [
    "declaration/002 `Duration` is a reserved prelude or builtin name and cannot be declared",
  ]);
});

// ------------------------------------------------------------------ operators

Deno.test("Duration plus and minus need two Durations", () => {
  assertEquals(body("1s + 500ms"), []);
  assertEquals(body("d - 500ms"), []);
  assertEquals(
    body("5s + 3"),
    [
      "type-mismatch/007 the operator `+` does not accept operands of type Duration and int",
    ],
  );
  assertEquals(
    body("5s + 2.5", "Num"),
    [
      "type-mismatch/007 the operator `+` does not accept operands of type Duration and number",
    ],
  );
  assertEquals(
    body("d - n"),
    [
      "type-mismatch/007 the operator `-` does not accept operands of type Duration and Int",
    ],
  );
  assertEquals(
    body("3 + d"),
    [
      "type-mismatch/007 the operator `+` does not accept operands of type int and Duration",
    ],
  );
});

Deno.test("Duration times an int is a Duration in either order", () => {
  assertEquals(body("n * 1s"), []);
  assertEquals(body("1s * n"), []);
  assertEquals(body("d * 2"), []);
  assertEquals(body("2 * d"), []);
});

Deno.test("Duration divided by an int is a Duration, and by a Duration is a number", () => {
  assertEquals(body("10s / 3"), []);
  assertEquals(body("if (n !== 0) { d / n } else { 0ms }"), []);
  assertEquals(body("d / n"), [
    "type-mismatch/013 the divisor does not prove the required refinement NonZeroInt",
  ]);
  assertEquals(body("10s / 0"), [
    "type-mismatch/013 the divisor does not satisfy the required refinement NonZeroInt",
  ]);
  assertEquals(body("Num(10s / 5s)", "Num"), []);
  assertEquals(body("10s / 5s", "Num"), [
    "type-mismatch/003 the function body has type number (after erasing a type identity), which cannot implicitly adopt Num; construct `Num(...)` explicitly",
  ]);
  assertEquals(body("10s / 5s"), [
    "type-mismatch/003 the function body has type number, but Duration is expected",
  ]);
  // An int divided by a Duration erases identity to number.
  assertEquals(body("Num(10 / 5s)", "Num"), []);
});

Deno.test("a Duration times a number does not fit Duration", () => {
  assertEquals(body("Num(5s * 2.5)", "Num"), []);
  assertEquals(body("5s * 2.5"), [
    "type-mismatch/003 the function body has type number, but Duration is expected",
  ]);
});

Deno.test("comparisons of two Durations are boolean", () => {
  assertEquals(body("d < 3s", "Flag"), []);
  assertEquals(body("d >= d", "Flag"), []);
  assertEquals(body("d === 5s", "Flag"), []);
});

// ------------------------------------------------------------------ builtins

Deno.test("retrySchedule callbacks return Option<Duration>", () => {
  const source = (result: string, value: string) =>
    `${TYPES}error Stop = {}
const p: RetrySchedule<Stop> = retrySchedule((e: Stop, attempt: Int): ${result} => Some(${value}))\n`;
  assertEquals(diagnosticsOf(source("Option<Duration>", "attempt * 5ms")), []);
  assertEquals(diagnosticsOf(source("Option<Duration>", "attempt")), [
    "type-mismatch/003 the value of Some has type Int, but Duration is expected",
  ]);
  assertEquals(diagnosticsOf(source("Option<Int>", "attempt")), [
    "type-mismatch/003 the retry delay has type Option<Int>, but Option<Duration> is expected",
  ]);
});

// ------------------------------------------------------------------ patterns

Deno.test("a duration literal pattern on a Duration subject emits the number of milliseconds", () => {
  const source = `${TYPES}export const f = (d: Duration): Int =>
  match (d) { 5s => 1, _ => 2 }\n`;
  assertEquals(diagnosticsOf(source), []);
  const text = emitFiles({ "effektive.json": "{}", "m.eff": source }, ["m.eff"])
    .get("m")?.text;
  assert(text !== undefined);
  assertStringIncludes(text, "=== 5000");
});

Deno.test("a duration literal pattern needs a Duration subject", () => {
  assertEquals(
    diagnosticsOf(
      `${TYPES}export const f = (n: Int): Int =>\n  match (n) { 5s => 1, _ => 2 }\n`,
    ),
    ["pattern/003 5s does not belong to the subject (a int)"],
  );
  assertEquals(
    diagnosticsOf(
      `${TYPES}type Text = string\nexport const f = (t: Text): Int =>\n  match (t) { 5s => 1, _ => 2 }\n`,
    ),
    ["pattern/003 5s does not belong to the subject (a string)"],
  );
});

Deno.test("a plain number pattern does not fit a Duration subject", () => {
  assertEquals(
    diagnosticsOf(
      `${TYPES}export const f = (d: Duration): Int =>\n  match (d) { 5000 => 1, _ => 2 }\n`,
    ),
    ["pattern/003 5000 does not belong to the subject (a Duration)"],
  );
});

Deno.test("two duration patterns of the same value make the second unreachable", () => {
  const codes = diagnosticsOf(
    `${TYPES}export const f = (d: Duration): Int =>\n  match (d) { 5s => 1, 5000ms => 2, _ => 3 }\n`,
  ).map((d) => d.split(" ")[0]);
  assertEquals(codes, ["pattern/002"]);
});

Deno.test("a duration pattern works inside an Option<Duration> match", () => {
  assertEquals(
    diagnosticsOf(
      `${TYPES}export const f = (o: Option<Duration>): Int =>
  match (o) { Some(d) => match (d) { 5s => 1, _ => 2 }, None => 0 }\n`,
    ),
    [],
  );
});

// ------------------------------------------------------------------ emission

function emitted(source: string): string {
  const text = emitFiles({ "effektive.json": "{}", "m.eff": source }, [
    "m.eff",
  ]).get("m")?.text;
  assert(text !== undefined);
  return text;
}

Deno.test("Duration emits as number, erases its literal, and keeps the int guard", () => {
  const text = emitted(
    `${TYPES}export const f = (n: Int, d: Duration): Duration =>
  n * 1s + d / 3
`,
  );
  assertStringIncludes(text, "(n: Int, d: number): number");
  assertStringIncludes(text, "$int(n * 1000)");
  assertStringIncludes(text, "$div(d, 3)");
  assert(!text.includes("Duration.make"), text);
});

Deno.test("a ratio of two Durations is a plain division", () => {
  const text = emitted(
    `${TYPES}export const f = (a: Duration): Num => Num(a / 5s)
`,
  );
  assertStringIncludes(text, "a / 5000");
  assert(!text.includes("Math.trunc"), text);
});

Deno.test("Duration uses the int schema at a schema position", () => {
  const text = emitted(`${TYPES}export type Policy = { wait: Duration }
const policySchema: Schema<Policy> = schema()
export const decoded = (input: unknown): Policy fails SchemaError ~>
  schemaDecode(policySchema, input)
`);
  assertStringIncludes(text, "wait: $Int");
});

// ------------------------------------------------------------------ validator

function validate(
  ir: ModuleIR,
  source: string,
): readonly { code: string; path: string; message: string }[] {
  // A validation message has the form "<path>: <message>".
  return validateModule(ir, new Map([["m.eff", source]])).map((d) => {
    const colon = d.message.indexOf(": ");
    return {
      code: d.code,
      path: d.message.slice(0, colon),
      message: d.message.slice(colon + 2),
    };
  });
}

const NOMINAL_SOURCE = `${TYPES}type Pos = int where (n) => n > 0
type PosDur = Duration where (d) => d > 0ms
export const lit = (): Duration => 5s
export const nap = (): void ~> sleep(5s)
export const sum = (a: Duration, b: Duration): Duration => a + b
export const diff = (a: Duration, b: Duration): Duration => a - b
export const scaled = (a: Duration, n: Int): Duration => a * n
export const halved = (a: Duration, n: Pos): Duration => a / n
export const ratio = (a: Duration, b: PosDur): Num => Num(a / b)
export const before = (a: Duration, b: Duration): Flag => a < b
`;

function declarationOf(ir: ModuleIR, name: string) {
  const found = ir.declarations.find((d) => d.name === name);
  assert(found?.kind === "function", name);
  return found;
}

function binaryOf(ir: ModuleIR, name: string) {
  const d = declarationOf(ir, name);
  const found = allExprs({ ...ir, declarations: [d] }, "binary")[0];
  assert(found !== undefined, name);
  return found;
}

function durationLiterals(ir: ModuleIR) {
  return allExprs(ir, "nominal").filter((e) => e.nominal === DURATION_ID);
}

function pathOf(ir: ModuleIR, name: string): string {
  return `declarations[${ir.declarations.findIndex((d) => d.name === name)}]`;
}

const INT_LITERAL = (ir: ModuleIR): Expr => {
  const literal = allExprs(ir, "literal")[0];
  assert(literal !== undefined);
  return structuredClone(literal);
};

Deno.test("a duration literal lowers to a nominal Duration over an int literal", () => {
  const ir = loweredModule(NOMINAL_SOURCE);
  const [first] = durationLiterals(ir);
  assertEquals(first.nominal, DURATION_ID);
  assert(first.value.kind === "literal");
  assertEquals(first.value.value, 5000);
  assertEquals(first.value.type, { kind: "primitive", name: "int" });
  assertEquals(first.type, { kind: "named", id: DURATION_ID });
});

Deno.test("the validator rejects a forged duration literal whose value is not an int", () => {
  const ir = loweredModule(NOMINAL_SOURCE);
  const [first] = durationLiterals(ir);
  (first.value as { value: unknown }).value = "x";
  const at = `${pathOf(ir, "lit")}.body.value`;
  assertEquals(validate(ir, NOMINAL_SOURCE), [
    {
      code: "validation/002",
      path: `${at}.type`,
      message: 'the recomputed type "x" does not fit the recorded type int',
    },
    {
      code: "validation/002",
      path: at,
      message: 'the value has type "x", which does not fit the base int',
    },
  ]);
});

Deno.test("the validator rejects an unnamed int where a Duration is needed", () => {
  const ir = loweredModule(NOMINAL_SOURCE);
  const sleep = allExprs(ir, "sleep")[0];
  (sleep as { durationMs: Expr }).durationMs = INT_LITERAL(ir);
  assertEquals(validate(ir, NOMINAL_SOURCE), [{
    code: "validation/002",
    path: `${pathOf(ir, "nap")}.body.durationMs`,
    message: "sleep needs a Duration, found int",
  }]);
});

Deno.test("the validator rejects an unnamed int as the body of a Duration function", () => {
  const ir = loweredModule(NOMINAL_SOURCE);
  const lit = declarationOf(ir, "lit");
  (lit as { body: Expr }).body = INT_LITERAL(ir);
  assertEquals(validate(ir, NOMINAL_SOURCE), [{
    code: "validation/002",
    path: `${pathOf(ir, "lit")}.body`,
    message: "the body type int does not fit the declared result Duration",
  }]);
});

Deno.test("the validator rejects Duration plus int and Duration minus int", () => {
  for (const [name, operator] of [["sum", "+"], ["diff", "-"]] as const) {
    const ir = loweredModule(NOMINAL_SOURCE);
    (binaryOf(ir, name) as { right: Expr }).right = INT_LITERAL(ir);
    assertEquals(validate(ir, NOMINAL_SOURCE), [{
      code: "validation/002",
      path: `${pathOf(ir, name)}.body`,
      message:
        `the operator ${operator} does not accept operands of type Duration and int`,
    }], name);
  }
});

const RECORDED: readonly [
  name: string,
  recorded: "int" | "number" | "Duration" | "boolean",
  message: string,
][] = [
  ["scaled", "int", "expected Duration, recorded int"],
  ["halved", "number", "expected Duration, recorded number"],
  ["ratio", "Duration", "expected number, recorded Duration"],
  ["before", "int", "expected boolean, recorded int"],
];

for (const [name, recorded, message] of RECORDED) {
  Deno.test(`the validator recomputes the Duration rule of ${name}`, () => {
    const ir = loweredModule(NOMINAL_SOURCE);
    (binaryOf(ir, name) as { type: unknown }).type = recorded === "Duration"
      ? { kind: "named", id: DURATION_ID }
      : { kind: "primitive", name: recorded };
    assertEquals(validate(ir, NOMINAL_SOURCE), [{
      code: "validation/002",
      path: name === "ratio"
        ? `${pathOf(ir, name)}.body.value.type`
        : `${pathOf(ir, name)}.body.type`,
      message,
    }]);
  });
}

const PATTERN_SOURCE = `${TYPES}export const dur = (d: Duration): Int =>
  match (d) { 5s => 1, _ => 2 }
export const num = (n: Int): Int =>
  match (n) { 5000 => 1, _ => 2 }
`;

function firstPattern(ir: ModuleIR, name: string) {
  const found =
    allExprs({ ...ir, declarations: [declarationOf(ir, name)] }, "match")[0];
  assert(found !== undefined, name);
  return found.arms[0];
}

Deno.test("the validator rejects a forged duration pattern on an int subject", () => {
  const ir = loweredModule(PATTERN_SOURCE);
  const arm = firstPattern(ir, "num");
  (arm as { pattern: unknown }).pattern = {
    kind: "duration",
    millis: 5000,
    span: arm.pattern.span,
  };
  assertEquals(validate(ir, PATTERN_SOURCE), [{
    code: "validation/002",
    path: `${pathOf(ir, "num")}.body.arms[0].pattern`,
    message:
      "the duration 5000ms does not belong to the subject of type type:m#Int",
  }]);
});

Deno.test("the validator rejects a forged literal pattern on a Duration subject", () => {
  const ir = loweredModule(PATTERN_SOURCE);
  const arm = firstPattern(ir, "dur");
  (arm as { pattern: unknown }).pattern = {
    kind: "literal",
    value: 5000,
    span: arm.pattern.span,
  };
  assertEquals(validate(ir, PATTERN_SOURCE), [{
    code: "validation/002",
    path: `${pathOf(ir, "dur")}.body.arms[0].pattern`,
    message: "the literal 5000 does not belong to the subject of type Duration",
  }]);
});

Deno.test("the validator rejects a forged duration pattern with a fractional value", () => {
  const ir = loweredModule(PATTERN_SOURCE);
  const arm = firstPattern(ir, "dur");
  (arm.pattern as { millis: number }).millis = 1.5;
  assertEquals(validate(ir, PATTERN_SOURCE), [{
    code: "validation/002",
    path: `${pathOf(ir, "dur")}.body.arms[0].pattern.millis`,
    message:
      "a duration pattern needs a safe integer of milliseconds, found 1.5",
  }]);
});

function checkAndValidateDuration(source: string): ModuleIR {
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
  checkAndValidateDuration(`type Int = int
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
    const forged: ModuleIR = JSON.parse(JSON.stringify(base));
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
    const msgs = validateModule(forged, new Map([["m.eff", source]])).map(
      (d) => `${d.code} ${d.message}`,
    );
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

Deno.test("B12.2: checked entry Duration parameter rejects bare int and nested raw int", () => {
  const bare = diagnosticsOf(`
export const wait = (d): Duration ~> d + 1ms
export const bad = (): Duration fails SchemaError ~> wait(5)
`);
  assert(
    bare.some((d) =>
      d.startsWith("type-mismatch/003") && d.includes("Duration is expected")
    ),
    JSON.stringify(bare),
  );

  const nested = diagnosticsOf(`
export const waitRec = (c): Duration ~> c.d + 1ms
export const bad = (): Duration fails SchemaError ~> waitRec({ d: 5 })
`);
  assert(
    nested.some((d) =>
      d.startsWith("type-mismatch/003") && d.includes("Duration is expected")
    ),
    JSON.stringify(nested),
  );

  // Duration and unknown still fit a checked Duration entry.
  checkAndValidateDuration(`
export const wait = (d): Duration ~> d + 1ms
export const okDur = (): Duration fails SchemaError ~> wait(5s)
export const okUnknown = (raw: unknown): Duration fails SchemaError ~> wait(raw)
export const waitRec = (c): Duration ~> c.d + 1ms
export const okRecUnknown = (raw: unknown): Duration fails SchemaError ~> waitRec({ d: raw })
`);
});

Deno.test("B12.2 validator: forged IR calling checked Duration entry with bare int is rejected", () => {
  const source = `export const wait = (d): Duration ~> d + 1ms
export const caller = (raw: unknown): Duration fails SchemaError ~> wait(raw)
`;
  const forged: ModuleIR = JSON.parse(JSON.stringify(loweredModule(source)));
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
  const msgs = validateModule(forged, new Map([["m.eff", source]])).map(
    (d) => `${d.code} ${d.message}`,
  );
  assert(
    msgs.some((m) =>
      m.startsWith("validation/002") && m.includes("does not fit the parameter")
    ),
    JSON.stringify(msgs),
  );
});
