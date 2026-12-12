// Proves that the validator rejects each forged binary operator that breaks
// exactly one guard condition, and that it accepts the refinement flow of `||`.
// Each test lowers a valid module, forges one operand type or one operator in
// the IR, and requires the exact diagnostics. These tests kill the mutants of
// `binary`, `instantArithmetic`, and `durationArithmetic` in
// `src/core/validate/expr.ts`.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  type Diagnostic,
  lowerProject,
  memoryHost,
} from "../src/core/mod.ts";
import type { Expr, ModuleIR, Type } from "../src/core/ir.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { checkModule, forgedModule, isRecord } from "./helpers.ts";

type BinaryOperator = Extract<Expr, { kind: "binary" }>["operator"];

const SOURCE = `type Int = int
type Num = number
type Text = string
type Flag = boolean
type Positive = int where (n) => n > 0
const take = (p: Positive): Flag => true
export const either = (p: Positive): Flag => (p <= 1) || take(Positive(p - 1))
export const both = (a: Flag, b: Flag): Flag => a && b
export const equal = (a: Text, b: Text): Flag => a === b
export const join = (a: Text, b: Text): Text => a + b
export const instantMinus = (i: Instant, d: Duration): Instant => i - d
export const durationPlus = (d: Duration, e: Duration): Duration => d + e
export const durationTimes = (d: Duration, n: Int): Duration => d * n
export const durationOver = (d: Duration, n: Positive): Duration => d / n
const remainder = (a: Positive, b: Positive) => a % b
const numberRemainder = (a: Num, b: Num) => a % b
export const textRemainder = (a: Text, b: Text): Text => a + b
`;

const FLAG: Type = { kind: "named", id: "type:m#Flag" };
const INT: Type = { kind: "named", id: "type:m#Int" };
const NUM: Type = { kind: "named", id: "type:m#Num" };
const DURATION: Type = { kind: "named", id: "type:effect/Duration" };
const INSTANT: Type = { kind: "named", id: "type:effect/Instant" };
const TEXT_OR_INT: Type = {
  kind: "union",
  members: [
    { kind: "primitive", name: "string" },
    { kind: "primitive", name: "int" },
  ],
};
const LITERAL_BOOL: Type = { kind: "literal", value: true };
const PRIMITIVE_NUMBER: Type = { kind: "primitive", name: "number" };

function functionOf(ir: ModuleIR, name: string) {
  const found = ir.declarations.find((d) =>
    d.kind === "function" && d.name === name
  );
  assert(found?.kind === "function", name);
  return found;
}

/** The binary expression that is the body of the named function. */
function bodyOf(ir: ModuleIR, name: string) {
  const { body } = functionOf(ir, name);
  assert(body.kind === "binary", name);
  return body;
}

/** Change the declared type of one parameter, in the parameter and in the function type. */
function forgeParameter(
  ir: ModuleIR,
  name: string,
  index: number,
  type: Type,
): void {
  const declaration = functionOf(ir, name);
  Object.assign(declaration.parameters[index], { type });
  assert(declaration.type.kind === "function", name);
  Object.assign(declaration.type.parameters, { [index]: type });
}

function forgeOperator(
  ir: ModuleIR,
  name: string,
  operator: BinaryOperator,
): void {
  Object.assign(bodyOf(ir, name), { operator });
}

Deno.test("a || operand refines its right operand with the negated left condition", () => {
  assertEquals(forgedModule(SOURCE, () => {}), []);
});

function forged(change: (ir: ModuleIR) => void): string[] {
  return forgedModule(SOURCE, change);
}

Deno.test("&& rejects a non-boolean right operand", () => {
  assertEquals(forged((ir) => forgeParameter(ir, "both", 1, INT)), [
    "validation/002 declarations[7].body: the operator && does not accept operands of type type:m#Flag and type:m#Int",
    "validation/002 declarations[7].body.right.type: expected type:m#Int, recorded type:m#Flag",
  ]);
});

Deno.test("&& rejects a non-boolean left operand", () => {
  assertEquals(forged((ir) => forgeParameter(ir, "both", 0, INT)), [
    "validation/002 declarations[7].body.left.type: expected type:m#Int, recorded type:m#Flag",
    "validation/002 declarations[7].body: the operator && does not accept operands of type type:m#Int and type:m#Flag",
  ]);
});

Deno.test("=== rejects an incompatible literal operand against a mixed union", () => {
  assertEquals(
    forged((ir) => {
      forgeParameter(ir, "equal", 0, TEXT_OR_INT);
      forgeParameter(ir, "equal", 1, LITERAL_BOOL);
    }),
    [
      "validation/002 declarations[8].body.left.type: expected string | int, recorded type:m#Text",
      "validation/002 declarations[8].body: the operator === does not accept operands of type string | int and true",
      "validation/002 declarations[8].body.right.type: expected true, recorded type:m#Text",
    ],
  );
});

Deno.test("- on two strings is a mismatch", () => {
  assertEquals(forged((ir) => forgeOperator(ir, "join", "-")), [
    "validation/002 declarations[9].body: the operator - does not accept operands of type type:m#Text and type:m#Text",
  ]);
});

Deno.test("Instant * Duration is a mismatch", () => {
  assertEquals(forged((ir) => forgeOperator(ir, "instantMinus", "*")), [
    "validation/002 declarations[10].body: the operator * does not accept operands of type Instant and Duration",
  ]);
});

Deno.test("Duration - Instant is a mismatch", () => {
  assertEquals(
    forged((ir) => {
      forgeParameter(ir, "instantMinus", 0, DURATION);
      forgeParameter(ir, "instantMinus", 1, INSTANT);
    }),
    [
      "validation/002 declarations[10].body.left.type: expected Duration, recorded Instant",
      "validation/002 declarations[10].body: the operator - does not accept operands of type Duration and Instant",
      "validation/002 declarations[10].body.right.type: expected Instant, recorded Duration",
    ],
  );
});

Deno.test("Duration * Duration has the type int, not Duration", () => {
  assertEquals(forged((ir) => forgeOperator(ir, "durationPlus", "*")), [
    "validation/002 declarations[11].body.type: expected int, recorded Duration",
    "validation/002 declarations[11].body: the body type int does not fit the declared result Duration",
  ]);
});

Deno.test("Duration + number is a mismatch even when the number is not an integer", () => {
  assertEquals(
    forged((ir) => {
      forgeOperator(ir, "durationTimes", "+");
      forgeParameter(ir, "durationTimes", 1, PRIMITIVE_NUMBER);
    }),
    [
      "validation/002 declarations[12].body: the operator + does not accept operands of type Duration and number",
      "validation/002 declarations[12].body.right.type: expected number, recorded type:m#Int",
    ],
  );
});

Deno.test("Duration / number is a mismatch", () => {
  assertEquals(
    forged((ir) => {
      forgeParameter(ir, "durationOver", 1, NUM);
      delete (bodyOf(ir, "durationOver").right as { proofs?: unknown }).proofs;
    }),
    [
      "validation/002 declarations[13].body: the operator / does not accept operands of type Duration and type:m#Num",
      "validation/002 declarations[13].body.right.type: expected type:m#Num, recorded type:m#Positive",
    ],
  );
});

Deno.test("integer / Duration is a mismatch", () => {
  assertEquals(
    forged((ir) => {
      forgeParameter(ir, "durationOver", 0, INT);
      forgeParameter(ir, "durationOver", 1, DURATION);
      delete (bodyOf(ir, "durationOver").right as { proofs?: unknown }).proofs;
    }),
    [
      "validation/002 declarations[13].body.left.type: expected type:m#Int, recorded Duration",
      "validation/002 declarations[13].body: the operator / does not accept operands of type type:m#Int and Duration",
      "validation/002 declarations[13].body.right.type: expected Duration, recorded type:m#Positive",
    ],
  );
});

Deno.test("% of two different identities is a mismatch", () => {
  assertEquals(forged((ir) => forgeParameter(ir, "numberRemainder", 1, INT)), [
    "validation/002 declarations[15].body: the operator % does not accept operands of type type:m#Num and type:m#Int",
    "validation/002 declarations[15].body.right.type: expected type:m#Int, recorded type:m#Num",
  ]);
});

Deno.test("% on two strings is a mismatch", () => {
  assertEquals(forged((ir) => forgeOperator(ir, "textRemainder", "%")), [
    "validation/002 declarations[16].body: the operator % does not accept operands of type type:m#Text and type:m#Text",
  ]);
});

Deno.test("% on a boolean operand is a mismatch", () => {
  assertEquals(
    forged((ir) => {
      forgeParameter(ir, "remainder", 1, FLAG);
      delete (bodyOf(ir, "remainder").right as { proofs?: unknown }).proofs;
    }),
    [
      "validation/002 declarations[14].body: the operator % does not accept operands of type type:m#Positive and type:m#Flag",
      "validation/002 declarations[14].body.right.type: expected type:m#Flag, recorded type:m#Positive",
    ],
  );
});

Deno.test("Duration % Duration is a mismatch, not a Duration", () => {
  assertEquals(forged((ir) => forgeOperator(ir, "durationPlus", "%")), [
    "validation/002 declarations[11].body: the operator % does not accept operands of type Duration and Duration",
  ]);
});

Deno.test("Duration % int is a mismatch", () => {
  assertEquals(forged((ir) => forgeOperator(ir, "durationTimes", "%")), [
    "validation/002 declarations[12].body: the operator % does not accept operands of type Duration and type:m#Int",
  ]);
});

Deno.test("int % Duration is a mismatch", () => {
  assertEquals(
    forged((ir) => {
      forgeParameter(ir, "remainder", 1, DURATION);
      delete (bodyOf(ir, "remainder").right as { proofs?: unknown }).proofs;
    }),
    [
      "validation/002 declarations[14].body: the operator % does not accept operands of type type:m#Positive and Duration",
      "validation/002 declarations[14].body.right.type: expected Duration, recorded type:m#Positive",
    ],
  );
});

Deno.test("Instant % Duration is a mismatch", () => {
  assertEquals(
    forged((ir) => {
      forgeOperator(ir, "instantMinus", "%");
    }),
    [
      "validation/002 declarations[10].body: the operator % does not accept operands of type Instant and Duration",
    ],
  );
});

Deno.test("a % of two int values with a recorded number type is rejected", () => {
  assertEquals(
    forged((ir) => Object.assign(bodyOf(ir, "remainder"), { type: NUM })),
    [
      "validation/002 declarations[14].body.type: expected int, recorded type:m#Num",
    ],
  );
});

const SEALED_LIBRARY = `export sealed type Positive = int
`;

const SEALED_CONSUMER = `import { Positive } from "./lib.eff"
type Int = int
type Num = number
type Pos = int where (n) => n > 0
export const keep = (p: Positive): Positive => p
export const plus = (a: Int, b: Int): Int => a + b
export const minus = (a: Int, b: Int): Int => a - b
const times = (a: Int, b: Int) => a * b
const over = (a: Pos, b: Pos) => a / b
const rest = (a: Pos, b: Pos) => a % b
`;

const POSITIVE: Type = { kind: "named", id: "type:lib#Positive" };

Deno.test("arithmetic rejects a foreign sealed operand in each operator", () => {
  const checked = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "lib.eff": SEALED_LIBRARY,
      "main.eff": SEALED_CONSUMER,
    }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const main = lowerProject(checked.value).get("main");
  assert(main?.ok, JSON.stringify(main));
  const ir = structuredClone(main.value);
  forgeParameter(ir, "plus", 1, POSITIVE);
  forgeParameter(ir, "minus", 0, POSITIVE);
  forgeParameter(ir, "times", 0, POSITIVE);
  forgeParameter(ir, "over", 1, POSITIVE);
  delete (bodyOf(ir, "over").right as { proofs?: unknown }).proofs;
  forgeParameter(ir, "rest", 0, POSITIVE);
  delete (bodyOf(ir, "rest").right as { proofs?: unknown }).proofs;
  const sources = new Map([["main.eff", SEALED_CONSUMER]]);
  assertEquals(
    validateModule(ir, sources).map((d) => `${d.code} ${d.message}`),
    [
      "validation/002 declarations[4].body: arithmetic cannot use a foreign sealed type",
      "validation/002 declarations[4].body: the operator + does not accept operands of type type:main#Int and type:lib#Positive",
      "validation/002 declarations[4].body.right.type: expected type:lib#Positive, recorded type:main#Int",
      "validation/002 declarations[5].body.left.type: expected type:lib#Positive, recorded type:main#Int",
      "validation/002 declarations[5].body: arithmetic cannot use a foreign sealed type",
      "validation/002 declarations[5].body: the operator - does not accept operands of type type:lib#Positive and type:main#Int",
      "validation/002 declarations[6].body.left.type: expected type:lib#Positive, recorded type:main#Int",
      "validation/002 declarations[6].body: arithmetic cannot use a foreign sealed type",
      "validation/002 declarations[6].body: the operator * does not accept operands of type type:lib#Positive and type:main#Int",
      "validation/002 declarations[7].body: arithmetic cannot use a foreign sealed type",
      "validation/002 declarations[7].body: the operator / does not accept operands of type type:main#Pos and type:lib#Positive",
      "validation/002 declarations[7].body.right.type: expected type:lib#Positive, recorded type:main#Pos",
      "validation/002 declarations[8].body.left.type: expected type:lib#Positive, recorded type:main#Pos",
      "validation/002 declarations[8].body: arithmetic cannot use a foreign sealed type",
      "validation/002 declarations[8].body: the operator % does not accept operands of type type:lib#Positive and type:main#Pos",
    ],
  );
});

function mutSegments(path: string): (string | number)[] {
  const out: (string | number)[] = [];
  for (const m of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    out.push(m[1] !== undefined ? m[1] : Number(m[2]));
  }
  return out;
}

function mutChild(parent: unknown, key: string | number): unknown {
  if (typeof key === "number") {
    assert(Array.isArray(parent), `not an array at [${key}]`);
    return parent[key];
  }
  assert(isRecord(parent), `not an object at ${key}`);
  return parent[key];
}

function mutAt(root: unknown, path: string): unknown {
  let current = root;
  for (const key of mutSegments(path)) current = mutChild(current, key);
  return current;
}

function mutSetAt(root: unknown, path: string, value: unknown): void {
  const parts = mutSegments(path);
  const last = parts.pop();
  assert(last !== undefined, "empty path");
  const parent = parts.reduce(mutChild, root);
  if (typeof last === "number") {
    assert(Array.isArray(parent), `not an array before [${last}]`);
    parent[last] = value;
  } else {
    assert(isRecord(parent), `not an object before ${last}`);
    parent[last] = value;
  }
}

const MUT_NONE = { failures: [], requirements: [] };

interface LoweredModule {
  readonly ir: ModuleIR;
  readonly sources: ReadonlyMap<string, string>;
}

function lowerSourceText(text: string): LoweredModule {
  const checked = checkModule(text);
  assertEquals(checked.diagnostics.map((d) => d.code), []);
  const result = lowerProject(checked).get("m");
  assert(result?.ok === true, JSON.stringify(result));
  return { ir: result.value, sources: new Map([["m.eff", text]]) };
}

interface ExpectedMutationDiag {
  readonly code: string;
  readonly path: string;
  readonly fragment: string;
}

interface IrMutation {
  readonly label: string;
  readonly declaration: string;
  readonly edits: readonly (readonly [
    path: string,
    value: (declaration: unknown) => unknown,
  ])[];
  readonly expected: readonly ExpectedMutationDiag[];
}

function showMutationDiags(diagnostics: readonly Diagnostic[]): string {
  return JSON.stringify(diagnostics.map((d) => [d.code, d.message]), null, 1);
}

function runIrMutations(
  lowered: LoweredModule,
  mutations: readonly IrMutation[],
): void {
  assertEquals(
    validateModule(lowered.ir, lowered.sources),
    [],
    "the unchanged IR validates",
  );
  for (const mutation of mutations) {
    const ir = structuredClone(lowered.ir);
    const index = ir.declarations.findIndex((d) =>
      d.name === mutation.declaration
    );
    assert(index >= 0, `no declaration named ${mutation.declaration}`);
    const declaration = ir.declarations[index];
    for (const [path, value] of mutation.edits) {
      mutSetAt(declaration, path, value(declaration));
    }
    const found = validateModule(ir, lowered.sources);
    for (const expected of mutation.expected) {
      const prefix = `declarations[${index}]${
        expected.path === ""
          ? ""
          : expected.path.startsWith("[")
          ? expected.path
          : `.${expected.path}`
      }:`;
      assert(
        found.some((d) =>
          d.code === expected.code && d.message.startsWith(`${prefix} `) &&
          d.message.includes(expected.fragment)
        ),
        `${mutation.label}: expected ${expected.code} at ${prefix} with ${
          JSON.stringify(expected.fragment)
        }, got ${showMutationDiags(found)}`,
      );
    }
  }
}

Deno.test("channel erasure: mapEffect loses one failure or requirement and keeps the callback evidence", () => {
  const lowered = lowerSourceText(`
type Int = int
error Stop = {}
error Other = {}
service Work { run(): void fails Other; value(key: Int): Int fails Stop }
const used = (source: Stream<Int, Stop, Work.value>): Stream<Int, Stop | Other, Work.value | Work.run> =>
 map(source, (n) ~> { Work.run(); Work.value(n) })
`);
  runIrMutations(lowered, [
    {
      label: "mapEffect loses Other",
      declaration: "used",
      edits: [["body.type.effects.failures", () => ["error:m#Stop"]]],
      expected: [{
        code: "validation/002",
        path: "body.type",
        fragment: "expected Stream<",
      }],
    },
    {
      label: "mapEffect loses Work.run",
      declaration: "used",
      edits: [[
        "body.type.effects.requirements",
        () => ["cap:m#Work.value"],
      ]],
      expected: [{
        code: "validation/002",
        path: "body.type",
        fragment: "expected Stream<",
      }],
    },
  ]);
});

Deno.test("structural equality validator rejects mismatched composites, non-data types, and identity-erased adoption", () => {
  const lowered = lowerSourceText(`
type Int = int
type Text = string
type UserId = string
type Cents = int
type Bool = boolean
tagged type Circle = { radius: Int }
tagged type Square = { side: Int }
export const sameCircle = (a: Circle, b: Circle): Bool => a === b
export const sameOpt = (a: Option<Duration>, b: Option<Duration>): Bool => a === b
export const keepId = (u: UserId): UserId => u + ""
export const prod = (a: Cents, b: Cents): Cents => Cents(a * b)
export const localProd = (a: Cents, b: Cents): Cents => {
  const p = a * b
  Cents(p)
}
`);
  const square = { kind: "named", id: "type:m#Square" };
  const plainCircle = {
    kind: "record",
    fields: [{
      name: "radius",
      type: { kind: "named", id: "type:m#Int" },
      optional: false,
    }],
  };
  const optInt = {
    kind: "option",
    element: { kind: "named", id: "type:m#Int" },
  };
  const unknownT = { kind: "primitive", name: "unknown" };
  const fnT = {
    kind: "function",
    parameters: [],
    result: { kind: "named", id: "type:m#Int" },
    execution: "pure",
    effects: MUT_NONE,
  };
  const rule = "does not accept operands of type";
  runIrMutations(lowered, [
    {
      label: "Circle === Square rejected",
      declaration: "sameCircle",
      edits: [
        ["parameters[1].type", () => square],
        ["type.parameters[1]", () => square],
        ["body.right.type", () => square],
      ],
      expected: [{ code: "validation/002", path: "body", fragment: rule }],
    },
    {
      label: "Circle === { radius: Int } rejected",
      declaration: "sameCircle",
      edits: [
        ["parameters[1].type", () => plainCircle],
        ["type.parameters[1]", () => plainCircle],
        ["body.right.type", () => plainCircle],
      ],
      expected: [{ code: "validation/002", path: "body", fragment: rule }],
    },
    {
      label: "Option<Duration> === Option<Int> rejected",
      declaration: "sameOpt",
      edits: [
        ["parameters[1].type", () => optInt],
        ["type.parameters[1]", () => optInt],
        ["body.right.type", () => optInt],
      ],
      expected: [{ code: "validation/002", path: "body", fragment: rule }],
    },
    {
      label: "unknown === unknown rejected",
      declaration: "sameCircle",
      edits: [
        ["parameters[0].type", () => unknownT],
        ["parameters[1].type", () => unknownT],
        ["type.parameters[0]", () => unknownT],
        ["type.parameters[1]", () => unknownT],
        ["body.left.type", () => unknownT],
        ["body.right.type", () => unknownT],
      ],
      expected: [{ code: "validation/002", path: "body", fragment: rule }],
    },
    {
      label: "function === function rejected",
      declaration: "sameCircle",
      edits: [
        ["parameters[0].type", () => fnT],
        ["parameters[1].type", () => fnT],
        ["type.parameters[0]", () => fnT],
        ["type.parameters[1]", () => fnT],
        ["body.left.type", () => fnT],
        ["body.right.type", () => fnT],
      ],
      expected: [{ code: "validation/002", path: "body", fragment: rule }],
    },
    {
      label:
        "UserId + literal string keeps UserId rather than widening to string",
      declaration: "keepId",
      edits: [
        ["body.type", () => ({ kind: "primitive", name: "string" })],
      ],
      expected: [{
        code: "validation/002",
        path: "body.type",
        fragment: "expected type:m#UserId, recorded string",
      }],
    },
    {
      label: "Cents * Cents cannot adopt Cents without nominal constructor",
      declaration: "prod",
      edits: [
        ["body", (d) => mutChild(mutAt(d, "body"), "value")],
      ],
      expected: [{
        code: "validation/002",
        path: "body",
        fragment: "does not fit the declared result type:m#Cents",
      }],
    },
    {
      label:
        "erased local from Cents * Cents cannot adopt Cents without nominal constructor",
      declaration: "localProd",
      edits: [
        ["body.result", (d) => mutChild(mutAt(d, "body.result"), "value")],
        ["body.type", () => ({ kind: "primitive", name: "int" })],
      ],
      expected: [{
        code: "validation/002",
        path: "body",
        fragment: "does not fit the declared result type:m#Cents",
      }],
    },
  ]);
});
