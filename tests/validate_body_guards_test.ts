// Proves guard conditions of the body validator in src/core/validate/expr.ts.
// A valid program kills a mutant that rejects valid code. A forged IR kills a
// mutant that accepts invalid code. Each test covers one guard: tagMayEqual,
// the sealed update, refinement adoption, the checked entry and borrow
// parameters, the field read, the reserved errors, and the builtin callbacks.

import { assert, assertEquals } from "@std/assert";
import {
  type ErrorId,
  type FunctionDecl,
  type ModuleIR,
  SCHEMA_ERROR_ID,
  SCHEMA_ISSUE_ID,
  type Type,
  type TypeDecl,
} from "../src/core/ir.ts";
import { checkProject, lowerProject, memoryHost } from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { assertValidation } from "./schema_diagnostics.ts";
import { allExprs, checkModule, forgedModule } from "./helpers.ts";

function accepted(source: string): string[] {
  return forgedModule(source, () => {});
}

Deno.test("an owner module updates its own sealed record", () => {
  assertEquals(
    accepted(`export sealed type Box = { n: int }
export const make = (): Box => Box({ n: 1 })
export const bump = (b: Box): Box => ({ ...b, n: 2 })
`),
    [],
  );
});

Deno.test("a pure value adopts a refined type from the branch fact", () => {
  assertEquals(
    accepted(`type Positive = int where (n) => n > 0
type Pair = { n: int }
const f = (p: Pair): Positive => if (p.n > 1) { p.n - 1 } else { 1 }
`),
    [],
  );
});

Deno.test("an effectful match step keeps the branch facts", () => {
  assertEquals(
    accepted(`type Positive = int where (n) => n > 0
type Pair = { n: int }
type Int = int
service Log { write(n: Int): Int }
const f = (p: Pair): Positive with Log.write ~> if (p.n > 1) { match (p.n) { 2 => Log.write(1), _ => Log.write(2) }; p.n - 1 } else { 1 }
`),
    [],
  );
});

const ALIASES = `type Int = int
type Text = string
type A = Int
type B = Text
const f = (x: A): Text => match x { 1 => "a", _ => "b" }
`;

function typeOf(ir: ModuleIR, name: string): TypeDecl {
  const found = ir.declarations.find((d) =>
    d.kind === "type" && d.name === name
  );
  assert(found?.kind === "type", name);
  return found;
}

function literalPattern(ir: ModuleIR): { value: unknown } {
  const [match] = allExprs(ir, "match");
  const pattern = match.arms[0].pattern;
  assert(pattern.kind === "literal");
  return pattern;
}

const named = (name: string): Type => ({ kind: "named", id: `type:m#${name}` });

Deno.test("tagMayEqual accepts a literal when the alias chain cycles", () => {
  assertEquals(
    forgedModule(ALIASES, (ir) => {
      Object.assign(typeOf(ir, "A"), {
        definition: {
          kind: "alias",
          type: { kind: "union", members: [named("B"), named("Int")] },
        },
      });
      Object.assign(typeOf(ir, "B"), {
        definition: {
          kind: "alias",
          type: { kind: "union", members: [named("A"), named("Text")] },
        },
      });
      Object.assign(literalPattern(ir), { value: true });
    }),
    [
      "validation/002 declarations[2]: the type type:m#A refers to itself; version 0 has no recursive types",
    ],
  );
});

Deno.test("a literal pattern of the wrong primitive does not match the subject", () => {
  assertEquals(
    forgedModule(ALIASES, (ir) => {
      Object.assign(literalPattern(ir), { value: "a" });
    }),
    [
      `validation/002 declarations[4].body.arms[0].pattern: the literal "a" does not belong to the subject of type type:m#A`,
    ],
  );
});

Deno.test("a literal pattern does not match a named type without a base", () => {
  assertEquals(
    forgedModule(ALIASES, (ir) => {
      const [match] = allExprs(ir, "match");
      Object.assign(match.subject, { type: named("Missing") });
    }),
    [
      "validation/001 declarations[4].body.subject.type: the type type:m#Missing is not declared",
      "validation/002 declarations[4].body.arms[0].pattern: the literal 1 does not belong to the subject of type type:m#Missing",
    ],
  );
});

/** Make `A` the head of a chain of `length` aliases `N0`, `N1`, ... that ends in `last`. */
function forgeAliasChain(ir: ModuleIR, length: number, last: Type): void {
  const template = typeOf(ir, "B");
  const links = Array.from({ length }, (_, index): TypeDecl => ({
    ...structuredClone(template),
    id: `type:m#N${index}`,
    name: `N${index}`,
    definition: index === length - 1 && last.kind === "primitive"
      ? { kind: "nominal", base: last }
      : {
        kind: "alias",
        type: index === length - 1 ? last : named(`N${index + 1}`),
      },
  }));
  Object.assign(typeOf(ir, "A"), {
    definition: { kind: "alias", type: named("N0") },
  });
  Object.assign(ir, { declarations: [...ir.declarations, ...links] });
}

const INT: Type = { kind: "primitive", name: "int" };
const STRING: Type = { kind: "primitive", name: "string" };

Deno.test("a literal pattern reads an alias chain at the last level inside the depth bound", () => {
  assertEquals(
    forgedModule(ALIASES, (ir) => forgeAliasChain(ir, 1534, INT)),
    [],
  );
});

Deno.test("a literal pattern fails on an alias chain past the depth bound", () => {
  assertEquals(forgedModule(ALIASES, (ir) => forgeAliasChain(ir, 1535, INT)), [
    "validation/002 declarations[4].body.arms[0].pattern: the literal 1 does not belong to the subject of type type:m#A",
  ]);
});

Deno.test("a wrong literal pattern fails on an alias chain past the depth bound", () => {
  assertEquals(
    forgedModule(ALIASES, (ir) => forgeAliasChain(ir, 1535, STRING)),
    [
      "validation/002 declarations[4].body.arms[0].pattern: the literal 1 does not belong to the subject of type type:m#A",
    ],
  );
});

const PAIR = `type Pair = { n: int }
type Int = int
const f = (p: Pair): Int => p.n
`;

Deno.test("a field read of a missing field names the record type", () => {
  assertEquals(
    forgedModule(PAIR, (ir) => {
      const [read] = allExprs(ir, "get");
      Object.assign(read, { field: "m" });
    }),
    [
      "validation/002 declarations[2].body.field: the type { n: int } has no field m",
    ],
  );
});

Deno.test("a field read of a value without fields says so", () => {
  assertEquals(
    forgedModule(PAIR, (ir) => {
      const [read] = allExprs(ir, "get");
      const declaration = ir.declarations.find((d) => d.kind === "function");
      assert(declaration?.kind === "function");
      Object.assign(declaration.parameters[0], { type: named("Int") });
      Object.assign(declaration.type.parameters, [named("Int")]);
      Object.assign(read.record, { type: named("Int") });
    }),
    [
      "validation/002 declarations[2].body.field: a value of type type:m#Int has no fields",
    ],
  );
});

const CONSTRUCTED = `error Stop = {}
const f = (): Stop => Stop({})
`;

function forgeConstructedError(id: ErrorId): string[] {
  return forgedModule(CONSTRUCTED, (ir) => {
    const construction = allExprs(ir, "error").find((e) => "error" in e);
    assert(construction !== undefined);
    Object.assign(construction, { error: id });
  });
}

Deno.test("source code cannot construct the reserved SchemaError", () => {
  assertEquals(forgeConstructedError(SCHEMA_ERROR_ID), [
    "validation/002 declarations[1].body: reserved target errors cannot be constructed as source errors",
  ]);
});

Deno.test("source code cannot construct the reserved SchemaIssue", () => {
  assertEquals(forgeConstructedError(SCHEMA_ISSUE_ID), [
    "validation/002 declarations[1].body: reserved target errors cannot be constructed as source errors",
  ]);
});

const HOST_FILES = {
  "effektive.json": JSON.stringify({
    host: { files: { interface: "./host.effi", module: "./host.ts" } },
  }),
  "host.effi": `export opaque type Handle
export service Files { open(): Handle }
`,
  "m.eff": `import { Handle } from "host:files"
type Int = int
error Boom = {}
export const peek = (borrow handle: Handle): Int => 1
`,
};

/** Lower the host program, apply `change` to the IR, and return the validator output. */
function forgedHostModule(change: (ir: ModuleIR) => void): string[] {
  const checked = checkProject(memoryHost(HOST_FILES), "", ["m.eff"]);
  assert(checked.ok);
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value).get("m");
  assert(lowered?.ok);
  const ir = structuredClone(lowered.value);
  change(ir);
  return validateModule(ir, new Map(Object.entries(HOST_FILES))).map((d) =>
    `${d.code} ${d.message}`
  );
}

function peekOf(ir: ModuleIR): FunctionDecl {
  const found = ir.declarations.find((d) =>
    d.kind === "function" && d.name === "peek"
  );
  assert(found?.kind === "function");
  return found;
}

Deno.test("a borrow parameter of a named type that is not opaque is rejected", () => {
  assertEquals(forgedHostModule(() => {}), []);
  assertEquals(
    forgedHostModule((ir) => {
      const peek = peekOf(ir);
      const boom: Type = { kind: "named", id: "error:m#Boom" };
      Object.assign(peek.parameters[0], { type: boom });
      Object.assign(peek.type.parameters, [boom]);
    }),
    [
      "validation/002 declarations[2].parameters[0]: a borrow parameter needs an opaque type",
    ],
  );
});

const CHECKED_ENTRY = `type Text = string
const consume = (value: Text): Text => value
export const entry = (input): Text fails SchemaError ~> consume(input.name)
`;

Deno.test("a checked entry parameter must have a schema-derivable type", () => {
  assertEquals(
    forgedModule(CHECKED_ENTRY, (ir) => {
      const entry = ir.declarations.find((d) =>
        d.kind === "function" && d.name === "entry"
      );
      assert(entry?.kind === "function");
      const deferred: Type = {
        kind: "effect",
        result: { kind: "primitive", name: "string" },
        effects: { failures: [], requirements: [] },
      };
      Object.assign(entry.parameters[0], { type: deferred });
      Object.assign(entry.type, { parameters: [deferred] });
    }),
    [
      "validation/003 declarations[2].type.checked: a checked function parameter needs a schema-derivable contract",
      "validation/002 declarations[2].parameters[0].type: a checked entry parameter needs a schema-derivable closed data type",
      "validation/002 declarations[2].body.arguments[0].record.type: expected Effect<string, never, never>, recorded { name: type:m#Text }",
      "validation/002 declarations[2].body.arguments[0].field: a value of type Effect<string, never, never> has no fields",
    ],
  );
});

const BUILTINS = `error Stop = {}
type Int = int
type Ints = Int[]
const total = (xs: Ints): Int => fold(xs, 0, (a: Int, b: Int): Int => a + b)
const doubled = (xs: Ints): Ints => map(xs, (a: Int): Int => a + 1)
const probe = (): Int => ((a: Int, b: Int): Int => a + b)(1, 2)
`;

/** The prelude import of the builtin `name`. */
function builtinImport(ir: ModuleIR, name: string) {
  const found = ir.imports.flatMap((i) => i.values).find((v) =>
    v.name.startsWith(`$builtin/${name}/`)
  );
  assert(found !== undefined, name);
  return found;
}

Deno.test("a call with three arguments to an unknown builtin has no callback", () => {
  assertEquals(
    forgedModule(BUILTINS, (ir) => {
      const renamed = JSON.parse(
        JSON.stringify(ir).replaceAll("$builtin/fold/", "$builtin/zip/"),
      );
      Object.assign(ir, renamed);
    }),
    [
      "validation/001 imports[0].values[0].id: a builtin identity has the form value:m#$builtin/<name>/<hash>, recorded value:m#$builtin/zip/5d579b68b56f",
    ],
  );
});

Deno.test("only a reference callee names a builtin", () => {
  assertEquals(
    forgedModule(BUILTINS, (ir) => {
      const map = builtinImport(ir, "map");
      const probe = allExprs(ir, "call").find((c) =>
        c.callee.kind !== "reference" && c.arguments.length === 2
      );
      assert(probe !== undefined);
      Object.assign(probe.callee, { target: map.id });
    }),
    [],
  );
});

Deno.test("a builtin callback keeps the failures of the builtin", () => {
  assertEquals(
    forgedModule(BUILTINS, (ir) => {
      const map = builtinImport(ir, "map");
      assert(map.type.kind === "function");
      Object.assign(map.type.effects, { failures: ["error:m#Stop"] });
    }),
    [
      "validation/002 imports[0].values[1].type: a pure function type must have empty failure and requirement rows",
      "validation/003 imports[0].values[1].type: map invokes its callback and carries its failures and requirements",
      "validation/003 declarations[4].type.effects.failures: an inferred contract equals the body: expected [error:m#Stop], recorded []",
      "validation/004 declarations[4].type.execution: expected effect, recorded pure",
      "validation/002 declarations[4].body.callee.type: a pure function type must have empty failure and requirement rows",
      "validation/003 declarations[4].body.effects.failures: expected [error:m#Stop], recorded []",
      "validation/003 declarations[4].body: map must invoke the callback with its declared failures and requirements",
      "validation/004 declarations[4].body.execution: expected effect, recorded pure",
    ],
  );
});

Deno.test("a builtin callback must be a function", () => {
  assertEquals(
    forgedModule(BUILTINS, (ir) => {
      const doubled = allExprs(ir, "call").find((c) =>
        c.callee.kind === "reference" && c.arguments.length === 2 &&
        c.arguments[1].kind === "closure"
      );
      assert(doubled !== undefined);
      Object.assign(doubled.arguments, [
        doubled.arguments[0],
        doubled.arguments[0],
      ]);
    }),
    [
      "validation/003 declarations[4].body: map must invoke the callback with its declared failures and requirements",
      "validation/002 declarations[4].body.arguments[1]: the argument has type type:m#Ints, which does not fit the parameter (type:m#Int) => type:m#Int [pure]",
    ],
  );
});

type FamilyObj = Record<string, unknown>;

function isFamilyObj(value: unknown): value is FamilyObj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STREAM_FAMILY_SOURCE = `type Int = int
type Bool = boolean
error Stop = {}
service Source { next(n: Int): Option<[Int, Int]> fails Stop }
service Accum { add(total: Int, n: Int): Int fails Stop }
service Consumer { accept(n: Int): void fails Stop }

const source = unfold(0, (n) ~> Source.next(n))

const pull = (n: Int): Option<[Int, Int]> fails Stop with Source.next ~> Source.next(n)
const plusOne = (n: Int): Int => n + 1
const bump = (n: Int): Int fails Stop with Accum.add ~> Accum.add(n, 1)
const accept = (value: Int): void fails Stop with Consumer.accept ~> Consumer.accept(value)

const mapped: Stream<Int, Stop, Source.next> = map(source, (n) => n + 1)
const mappedEffect: Stream<Int, Stop, Source.next | Accum.add> = map(source, (n) ~> Accum.add(n, 1))
const buffered = bufferStream(source, { capacity: 2 })
const consumer = sinkForEach((value: Int) ~> Consumer.accept(value))

type Pairs = Sink<Int, Int[], never, never, Int>
const pairs: Pairs = takeSink(2)
const batches: Stream<Int[], Stop, Source.next> = transduceStream(source, pairs)

const ran = (): void fails Stop with Source.next | Consumer.accept ~> runStream(source, consumer)
`;

const SCHEMA_FAMILY_SOURCE = `type Text = string
type Int = int
type Nil = null
type Nullable = Text | Nil
type Short = { name: Text }
type Long = { name: Text, score: Int }
type Shape = Short | Long
type Tree = { score: Int, children: Tree[] }
type TreeInput = { score?: Int, children?: TreeInput[] }
error Other = {}

const text: Schema<Text> = schema()
const integer: Schema<Int> = schema()
const short: Schema<Short> = schema()
const long: Schema<Long> = schema()
const exact: SchemaOptional<Text> = schemaOptionalKey(text)
const exactInt: SchemaOptional<Int> = schemaOptionalKey(integer)

const listed: Schema<Int[]> = schemaArray(integer)
const nulls: SchemaOptional<Text, Nullable> = schemaNullToMissingKey(text)
const optionFrom: SchemaEncodedOptional<Option<Text>, Text> = schemaOptionFromOptionalKey(text)
const defaulted: SchemaEncodedOptional<Text> = schemaDefaultKey(text, (): Text => "x")
const defaultedNull: SchemaEncodedOptional<Text, Nullable> = schemaDefaultKey(text, (): Text => "x", { on: "null" })
const defaultedEncoded: SchemaEncodedOptional<Text> = schemaDefaultKey(text, (): Text => "x", { on: "encoded" })
const withDefault: SchemaConstructorDefault<Int> = schemaConstructorDefault(integer, (): Int => 4)
const structured: Schema<{ name: Text }> = schemaStruct({ name: text })
const unioned: Schema<Shape> = schemaUnion([short, long])
const transformed: Schema<Int, Text> = schemaTransform(
  text,
  integer,
  (value: Text): Option<Int> => if (value === "one") { Some(1) } else { None },
  (value: Int): Option<Text> => if (value === 1) { Some("one") } else { None }
)
const optionalTransform: SchemaOptional<Int> = schemaOptionalTransform(
  exactInt,
  exactInt,
  (value: Option<Int>): Option<Int> => value,
  (value: Option<Int>): Option<Int> => value
)
const required: SchemaDecodedOptional<Text> = schemaOptionalFromRequired(
  text,
  exact,
  (value: Text): Option<Text> => if (value === "") { None } else { Some(value) },
  (value: Option<Text>): Text => match value { Some(name) => name, None => "" }
)
const recursive: Schema<Tree, Tree, never, never, TreeInput> = schemaRecursive(
  (self: Schema<Tree, Tree, never, never, TreeInput>): Schema<Tree, Tree, never, never, TreeInput> =>
    schemaStruct({
      score: schemaConstructorDefault(integer, (): Int => 4),
      children: schemaConstructorDefault(schemaArray(self), (): TreeInput[] => [])
    })
)
`;

interface FamilyProgram {
  readonly sources: ReadonlyMap<string, string>;
  forge(): ModuleIR;
}

function lowerFamilyProgram(text: string): FamilyProgram {
  const checked = checkModule(text, "main.eff");
  assertEquals(checked.diagnostics, []);
  const lowered = [...lowerProject(checked).values()][0];
  assert(lowered?.ok, JSON.stringify(lowered));
  const valid = lowered.value;
  return {
    sources: new Map([["main.eff", text]]),
    forge: () => structuredClone(valid),
  };
}

const STREAM_PROGRAM = lowerFamilyProgram(STREAM_FAMILY_SOURCE);
const SCHEMA_PROGRAM = lowerFamilyProgram(SCHEMA_FAMILY_SOURCE);

function pathSegments(path: string): (string | number)[] {
  const out: (string | number)[] = [];
  for (const m of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    out.push(m[1] !== undefined ? m[1] : Number(m[2]));
  }
  return out;
}

function valueAt(root: unknown, path: string): unknown {
  let current = root;
  for (const key of pathSegments(path)) {
    if (typeof key === "number") {
      assert(Array.isArray(current), `${path}: not an array at ${key}`);
      current = current[key];
    } else {
      assert(isFamilyObj(current), `${path}: not an object at ${key}`);
      current = current[key];
    }
  }
  return current;
}

function objectAt(root: unknown, path: string): FamilyObj {
  const found = valueAt(root, path);
  assert(isFamilyObj(found), `${path}: not an object`);
  return found;
}

function formatPath(parts: readonly (string | number)[]): string {
  return parts.map((p) => typeof p === "number" ? `[${p}]` : `.${p}`).join("")
    .replace(/^\./, "");
}

function setValueAt(root: unknown, path: string, value: unknown): void {
  const parts = pathSegments(path);
  const last = parts.pop();
  assert(last !== undefined, "empty path");
  const parent = parts.length === 0 ? root : valueAt(root, formatPath(parts));
  if (typeof last === "number") {
    assert(Array.isArray(parent), `${path}: parent is not an array`);
    parent[last] = value;
  } else {
    assert(isFamilyObj(parent), `${path}: parent is not an object`);
    parent[last] = value;
  }
}

interface FamilyRoot {
  readonly path: string;
  readonly node: FamilyObj;
}

function rootOf(ir: ModuleIR, name: string): FamilyRoot {
  const index = ir.declarations.findIndex((d) => d.name === name);
  assert(index >= 0, `no declaration named ${name}`);
  const declaration = ir.declarations[index];
  assert(
    declaration.kind === "constant" || declaration.kind === "function",
    name,
  );
  const field = declaration.kind === "constant" ? "value" : "body";
  const node = valueAt(declaration, field);
  assert(isFamilyObj(node), name);
  return { path: `declarations[${index}].${field}`, node };
}

const FAMILY_NO_EFFECTS = { failures: [], requirements: [] };
const FAMILY_INT = { kind: "primitive", name: "int" };
const FAMILY_STRING = { kind: "primitive", name: "string" };

function familyLiteral(
  value: string | number,
  type: unknown,
  span: unknown,
): FamilyObj {
  return {
    kind: "literal",
    value,
    type,
    execution: "pure",
    effects: FAMILY_NO_EFFECTS,
    span,
  };
}

function wrongFamilyValue(kind: "int" | "string", span: unknown): FamilyObj {
  return kind === "int"
    ? familyLiteral(1, FAMILY_INT, span)
    : familyLiteral("x", FAMILY_STRING, span);
}

function referenceToFn(ir: ModuleIR, helper: string, span: unknown): FamilyObj {
  const declaration = ir.declarations.find((d) => d.name === helper);
  assert(declaration?.kind === "function", `no function ${helper}`);
  return {
    kind: "reference",
    target: declaration.id,
    type: declaration.type,
    execution: "pure",
    effects: FAMILY_NO_EFFECTS,
    span,
  };
}

type FamilyCase = readonly [declaration: string, kind: string];
type ClosureRow = readonly [
  ...FamilyCase,
  field: string,
  helper: string,
  fragment: string,
];
const CLOSURE_ROWS: readonly ClosureRow[] = [
  ["source", "unfold", "next", "pull", "unfold requires an inline closure"],
  [
    "mapped",
    "map-stream",
    "transform",
    "plusOne",
    "mapStream requires an inline closure",
  ],
  [
    "mappedEffect",
    "map-effect",
    "transform",
    "bump",
    "mapEffect requires an inline closure",
  ],
  [
    "consumer",
    "sink-for-each",
    "consume",
    "accept",
    "sinkForEach requires an inline closure",
  ],
];

Deno.test("the valid stream and Schema programs validate without diagnostics", () => {
  assertEquals(
    validateModule(STREAM_PROGRAM.forge(), STREAM_PROGRAM.sources),
    [],
  );
  assertEquals(
    validateModule(SCHEMA_PROGRAM.forge(), SCHEMA_PROGRAM.sources),
    [],
  );
});

Deno.test("a stream callback that is a reference instead of an inline closure is rejected", () => {
  for (const [declaration, kind, field, helper, fragment] of CLOSURE_ROWS) {
    const ir = STREAM_PROGRAM.forge();
    const root = rootOf(ir, declaration);
    assertEquals(root.node.kind, kind, declaration);
    const closure = objectAt(root.node, field);
    assertEquals(closure.kind, "closure", `${declaration}.${field}`);
    root.node[field] = referenceToFn(ir, helper, closure.span);
    assertValidation(
      validateModule(ir, STREAM_PROGRAM.sources),
      "validation/006",
      `${root.path}.${field}`,
      fragment,
      `${declaration}.${field}`,
    );
  }
});

type WrongOperand = "int" | "string" | "type";
type OperandRow = readonly [
  ...FamilyCase,
  field: string,
  wrong: WrongOperand,
  fragment: string,
];
const OPERAND_ROWS: readonly OperandRow[] = [
  [
    "source",
    "unfold",
    "next",
    "int",
    "unfold needs a callback accepting the state",
  ],
  [
    "mapped",
    "map-stream",
    "stream",
    "int",
    "mapStream needs a Stream and a pure element callback",
  ],
  [
    "mappedEffect",
    "map-effect",
    "stream",
    "int",
    "mapEffect needs a Stream and an element callback",
  ],
  [
    "consumer",
    "sink-for-each",
    "consume",
    "int",
    "sinkForEach needs a one-argument void callback",
  ],
  ["pairs", "take-sink", "type", "type", "takeSink needs a Sink annotation"],
  [
    "buffered",
    "buffer-stream",
    "stream",
    "int",
    "bufferStream needs a Stream value",
  ],
  [
    "batches",
    "transduce-stream",
    "stream",
    "int",
    "transduceStream needs compatible input and replayable Sink leftovers",
  ],
  [
    "batches",
    "transduce-stream",
    "sink",
    "int",
    "transduceStream needs compatible input and replayable Sink leftovers",
  ],
  [
    "ran",
    "run-stream",
    "stream",
    "int",
    "runStream needs compatible Stream and Sink values",
  ],
  [
    "ran",
    "run-stream",
    "sink",
    "int",
    "runStream needs compatible Stream and Sink values",
  ],
];

Deno.test("a stream operator with a non-stream operand is rejected", () => {
  for (const [declaration, kind, field, wrong, fragment] of OPERAND_ROWS) {
    const ir = STREAM_PROGRAM.forge();
    const root = rootOf(ir, declaration);
    assertEquals(root.node.kind, kind, declaration);
    const operand = valueAt(root.node, field);
    const path = kind === "unfold" ? `${root.path}.${field}` : root.path;
    if (wrong === "type") {
      root.node.type = FAMILY_INT;
    } else {
      assert(isFamilyObj(operand), `${declaration}.${field}`);
      root.node[field] = wrongFamilyValue(wrong, operand.span);
    }
    assertValidation(
      validateModule(ir, STREAM_PROGRAM.sources),
      "validation/002",
      path,
      fragment,
      `${declaration}.${field}`,
    );
  }
});

Deno.test("an unfold callback that does not return an Option pair is rejected", () => {
  const ir = STREAM_PROGRAM.forge();
  const root = rootOf(ir, "source");
  assertEquals(root.node.kind, "unfold");
  setValueAt(root.node, "next.type.result", FAMILY_INT);
  assertValidation(
    validateModule(ir, STREAM_PROGRAM.sources),
    "validation/002",
    `${root.path}.next`,
    "unfold callback must return Option<[Element, State]>",
    "unfold result",
  );
});

type EffectfulRow = readonly [...FamilyCase, field: string, fragment: string];
const EFFECTFUL_ROWS: readonly EffectfulRow[] = [
  [
    "mapped",
    "map-stream",
    "transform",
    "mapStream needs a Stream and a pure element callback",
  ],
];

Deno.test("a pure stream callback that runs an effect is rejected", () => {
  for (const [declaration, kind, field, fragment] of EFFECTFUL_ROWS) {
    const ir = STREAM_PROGRAM.forge();
    const root = rootOf(ir, declaration);
    assertEquals(root.node.kind, kind, declaration);
    const closure = objectAt(root.node, field);
    assertEquals(closure.kind, "closure", `${declaration}.${field}`);
    objectAt(closure, "type").execution = "effect";
    assertValidation(
      validateModule(ir, STREAM_PROGRAM.sources),
      "validation/002",
      root.path,
      fragment,
      `${declaration}.${field}`,
    );
  }
});

type SchemaArgRow = readonly [
  declaration: string,
  op: string,
  path: string,
  wrong: "int" | "string",
  fragment: string,
  retype?: string,
];
const SCHEMA_ARGUMENT_ROWS: readonly SchemaArgRow[] = [
  ["listed", "array", "arguments[0]", "int", "schemaArray needs one Schema"],
  [
    "exact",
    "optional-key",
    "arguments[0]",
    "int",
    "schemaOptionalKey needs one ordinary Schema",
  ],
  [
    "nulls",
    "null-to-missing-key",
    "arguments[0]",
    "int",
    "schemaNullToMissingKey needs one ordinary Schema",
  ],
  [
    "optionFrom",
    "option-from-optional-key",
    "arguments[0]",
    "int",
    "schemaOptionFromOptionalKey needs one ordinary Schema",
  ],
  [
    "defaulted",
    "default-key",
    "arguments[0]",
    "int",
    "schemaDefaultKey needs a callback",
  ],
  [
    "defaultedNull",
    "default-null-key",
    "arguments[0]",
    "int",
    "schemaDefaultNullKey needs a callback",
  ],
  [
    "defaultedEncoded",
    "default-encoded-key",
    "arguments[0]",
    "int",
    "schemaDefaultEncodedKey needs a callback",
  ],
  [
    "withDefault",
    "constructor-default",
    "arguments[0]",
    "int",
    "schemaConstructorDefault needs an inline make-input callback",
  ],
  [
    "structured",
    "struct",
    "arguments[0]",
    "int",
    "schemaStruct needs required Schema fields",
  ],
  [
    "structured",
    "struct",
    "arguments[0].fields[0].value",
    "int",
    "schemaStruct field is not a Schema or optional descriptor",
    "arguments[0].type.fields[0].type",
  ],
  [
    "unioned",
    "union",
    "arguments[0]",
    "int",
    "schemaUnion needs an inline tuple of branches",
  ],
  [
    "unioned",
    "union",
    "arguments[0].elements[0]",
    "int",
    "schemaUnion branches must be ordinary Schema values",
    "arguments[0].type.elements[0]",
  ],
  [
    "transformed",
    "transform",
    "arguments[0]",
    "int",
    "schemaTransform callback types or failure channels do not match",
  ],
  [
    "transformed",
    "transform",
    "arguments[1]",
    "int",
    "schemaTransform callback types or failure channels do not match",
  ],
  [
    "optionalTransform",
    "optional-transform",
    "arguments[0]",
    "int",
    "schemaOptionalTransform needs directional Option callbacks",
  ],
  [
    "optionalTransform",
    "optional-transform",
    "arguments[1]",
    "int",
    "schemaOptionalTransform needs directional Option callbacks",
  ],
  [
    "required",
    "optional-from-required",
    "arguments[0]",
    "int",
    "schemaOptionalFromRequired needs required-to-optional callbacks",
  ],
  [
    "required",
    "optional-from-required",
    "arguments[1]",
    "int",
    "schemaOptionalFromRequired needs required-to-optional callbacks",
  ],
  [
    "recursive",
    "recursive",
    "arguments[0]",
    "int",
    "schemaRecursive needs a pure body",
  ],
];

Deno.test("a Schema constructor with a non-Schema argument is rejected", () => {
  for (
    const [declaration, op, path, wrong, fragment, retype]
      of SCHEMA_ARGUMENT_ROWS
  ) {
    const ir = SCHEMA_PROGRAM.forge();
    const root = rootOf(ir, declaration);
    assertEquals(root.node.kind, "schema", declaration);
    assertEquals(root.node.op, op, declaration);
    const argument = objectAt(root.node, path);
    setValueAt(root.node, path, wrongFamilyValue(wrong, argument.span));
    if (retype !== undefined) setValueAt(root.node, retype, FAMILY_INT);
    assertValidation(
      validateModule(ir, SCHEMA_PROGRAM.sources),
      "validation/002",
      root.path,
      fragment,
      `${declaration}: ${path}`,
    );
  }
});

Deno.test("a Schema identity descriptor with a non-Schema type is rejected", () => {
  const ir = SCHEMA_PROGRAM.forge();
  const root = rootOf(ir, "text");
  assertEquals(root.node.op, "identity");
  root.node.type = FAMILY_INT;
  assertValidation(
    validateModule(ir, SCHEMA_PROGRAM.sources),
    "validation/002",
    root.path,
    "schema() needs an identity data Schema",
    "identity descriptor",
  );
});

Deno.test("a Schema identity descriptor with a make input that fits one way is rejected", () => {
  const ir = SCHEMA_PROGRAM.forge();
  const root = rootOf(ir, "text");
  assertEquals(root.node.op, "identity");
  const schema = objectAt(root.node, "type");
  assertEquals(schema.kind, "schema");
  setValueAt(root.node, "type.makeInput", {
    kind: "union",
    members: [schema.decoded, FAMILY_INT],
  });
  assertValidation(
    validateModule(ir, SCHEMA_PROGRAM.sources),
    "validation/002",
    root.path,
    "schema() needs an identity data Schema",
    "one-way make input",
  );
});

type CallbackRow = readonly [
  declaration: string,
  op: string,
  index: number,
  fragment: string,
];
const CALLBACK_ROWS: readonly CallbackRow[] = [
  [
    "withDefault",
    "constructor-default",
    1,
    "schemaConstructorDefault needs an inline make-input callback",
  ],
  ["defaulted", "default-key", 1, "schemaDefaultKey needs a callback"],
  [
    "defaultedNull",
    "default-null-key",
    1,
    "schemaDefaultNullKey needs a callback",
  ],
  [
    "defaultedEncoded",
    "default-encoded-key",
    1,
    "schemaDefaultEncodedKey needs a callback",
  ],
  [
    "transformed",
    "transform",
    2,
    "schemaTransform callback types or failure channels do not match",
  ],
  [
    "transformed",
    "transform",
    3,
    "schemaTransform callback types or failure channels do not match",
  ],
  [
    "optionalTransform",
    "optional-transform",
    2,
    "schemaOptionalTransform needs directional Option callbacks",
  ],
  [
    "optionalTransform",
    "optional-transform",
    3,
    "schemaOptionalTransform needs directional Option callbacks",
  ],
  [
    "required",
    "optional-from-required",
    2,
    "schemaOptionalFromRequired needs required-to-optional callbacks",
  ],
  [
    "required",
    "optional-from-required",
    3,
    "schemaOptionalFromRequired needs required-to-optional callbacks",
  ],
  ["recursive", "recursive", 0, "schemaRecursive needs a pure body"],
];

Deno.test("a Schema callback that fails with another error is rejected", () => {
  for (const [declaration, op, index, fragment] of CALLBACK_ROWS) {
    const ir = SCHEMA_PROGRAM.forge();
    const other = ir.declarations.find((d) =>
      d.kind === "error" && d.name === "Other"
    );
    assert(other?.kind === "error");
    const root = rootOf(ir, declaration);
    assertEquals(root.node.op, op, declaration);
    const callback = objectAt(root.node, `arguments[${index}]`);
    assertEquals(callback.kind, "closure", `${declaration}[${index}]`);
    const type = objectAt(callback, "type");
    assertEquals(type.kind, "function", `${declaration}[${index}]`);
    type.execution = "effect";
    type.effects = { failures: [other.id], requirements: [] };
    assertValidation(
      validateModule(ir, SCHEMA_PROGRAM.sources),
      "validation/002",
      root.path,
      fragment,
      `${declaration}: arguments[${index}]`,
    );
  }
});
