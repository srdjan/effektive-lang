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
import { assertValidProject, diagnosticsOf } from "./helpers.ts";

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

function parameterTypes(project: CheckedProject, module: string, name: string) {
  const body = project.modules.get(module)?.functions.get(
    `value:${module}#${name}` as ValueId,
  );
  assert(body !== undefined, name);
  return body.signature.parameters.map((parameter) =>
    showType(project.table, parameter.type.ref)
  );
}

function functionType(project: CheckedProject, module: string, name: string) {
  const body = project.modules.get(module)?.functions.get(
    `value:${module}#${name}` as ValueId,
  );
  assert(body !== undefined, name);
  return showType(project.table, body.type);
}

function codes(project: CheckedProject): string[] {
  return project.diagnostics.map((diagnostic) => diagnostic.code);
}

Deno.test("infers nested closed input records through simple aliases", () => {
  const project = checkText(`
type Text = string
const consume = (value: Text): Text => value
const read = (input): Text => {
  const user = input.user
  consume(user.name)
}
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "read"), [
    "{ user: { name: Text } }",
  ]);
});

Deno.test("keeps an unconstrained required field as unknown", () => {
  const project = checkText(`
const read = (input) => input.name
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "read"), ["{ name: unknown }"]);
});

Deno.test("omitted and explicit unknown inputs infer equally", () => {
  const project = checkText(`
type Text = string
const consume = (value: Text): Text => value
const omitted = (input): Text => consume(input.name)
const explicit = (input: unknown): Text => consume(input.name)
`);
  assertEquals(codes(project), []);
  assertEquals(
    parameterTypes(project, "m", "omitted"),
    parameterTypes(project, "m", "explicit"),
  );
});

Deno.test("infers an input from a unary operand as from 0 - input", () => {
  const project = checkText(`
type Int = int
const negated = (input): Int => -input
const subtracted = (input): Int => 0 - input
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "negated"), ["Int"]);
  assertEquals(
    parameterTypes(project, "m", "negated"),
    parameterTypes(project, "m", "subtracted"),
  );
});

Deno.test("infers an input from a % operand as from a * operand", () => {
  const project = checkText(`
type Int = int
const remainder = (input): Int => input % 7
const product = (input): Int => input * 7
const flipped = (input): Int => 7 % input
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "remainder"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "product"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "flipped"), ["Int"]);
});

Deno.test("infers no input from a negated operand, as from input === false", () => {
  const project = checkText(`
type Flag = boolean
const negated = (input): Flag => !input
const compared = (input): Flag => input === false
`);
  assertEquals(codes(project), ["type-mismatch/007", "type-mismatch/007"]);
  assertEquals(parameterTypes(project, "m", "negated"), ["unknown"]);
});

Deno.test("infers from explicit result and local annotation contexts", () => {
  const project = checkText(`
type Int = int
const arithmetic = (input): Int => input + 1
const annotated = (input): Int => { const value: Int = input; value }
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "arithmetic"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "annotated"), ["Int"]);
});

Deno.test("retains local function annotations for later calls and aliases", () => {
  const project = checkText(`
type Int = int
const omitted = (input): Int ~> {
  const fn: (n: Int) ~> Int = input
  const alias = fn
  alias(1)
}
const explicit = (input: unknown): Int ~> {
  const fn: (n: Int) ~> Int = input
  fn(1)
}
`);
  assertEquals(codes(project), []);
  const omitted = parameterTypes(project, "m", "omitted");
  assertEquals(omitted, ["(Int) ~> Int"]);
  assertEquals(
    omitted,
    parameterTypes(project, "m", "explicit"),
  );
  assertValidProject(project);
});

Deno.test("retains local record annotations for later field uses", () => {
  const project = checkText(`
type Int = int
type Input = { value: Int }
const read = (input) => {
  const record: Input = input
  record.value
}
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "read"), ["Input"]);
  assertEquals(functionType(project, "m", "read"), "(Input) => Int");
  assertValidProject(project);
});

Deno.test("checks an incompatible annotated initializer after collecting its input demand", () => {
  const project = checkText(`
type Int = int
const consume = (value: Int): Int => value
const bad = (input): Int => {
  const fn: (n: Int) ~> Int = consume(input)
  1
}
`);
  assertEquals(codes(project), ["type-mismatch/003"]);
  assertEquals(parameterTypes(project, "m", "bad"), ["Int"]);
});

Deno.test("keeps local annotation inference independent of callers", () => {
  const project = checkText(`
type Int = int
type Text = string
const inferred = (input): Int ~> {
  const fn: (n: Int) ~> Int = input
  fn(1)
}
const caller = (callback: (text: Text) ~> Int): Int ~> inferred(callback)
`);
  assertEquals(codes(project), ["type-mismatch/003"]);
  assertEquals(parameterTypes(project, "m", "inferred"), ["(Int) ~> Int"]);
});

Deno.test("infers through forward calls and function aliases", () => {
  const project = checkText(`
type Int = int
const caller = (input): Int => { const call = callee; call(input) }
const callee = (value: Int): Int => value
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "caller"), ["Int"]);
});

Deno.test("infers imported function input contracts", () => {
  const project = checkFiles({
    "dep.eff":
      `export type Text = string\nexport const consume = (value: Text): Text => value`,
    "main.eff":
      `import { consume, Text } from "./dep.eff"\nconst call = (input): Text => consume(input)`,
  }, ["main.eff"]);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "main", "call"), ["Text"]);
});

Deno.test("combines requirements from separate branches", () => {
  const project = checkText(`
type Text = string
type Int = int
type Bool = boolean
const text = (value: Text): Text => value
const consumeCount = (value: Int): Int => value
const read = (input, choose: Bool): Text =>
  if (choose) { text(input.name) } else { consumeCount(input.count); "none" }
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "read"), [
    "{ count: Int, name: Text }",
    "Bool",
  ]);
});

Deno.test("leaves unused and raw unknown inputs unconstrained", () => {
  const project = checkText(`
type Text = string
const unused = (input): Text => "ok"
const textSchema: Schema<Text> = schema()
const decodeValue = (input: unknown): Text fails SchemaError ~> schemaDecode(textSchema, input)
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "unused"), ["unknown"]);
  assertEquals(parameterTypes(project, "m", "decodeValue"), ["unknown"]);
});

Deno.test("reports both conflicting inferred uses without widening identity", () => {
  const project = checkText(`
type Left = string
type Right = string
const left = (value: Left): Left => value
const right = (value: Right): Right => value
const conflict = (input): Left => { right(input); left(input) }
`);
  assertEquals(codes(project).filter((code) => code === "type-mismatch/014"), [
    "type-mismatch/014",
    "type-mismatch/014",
  ]);
  assertEquals(parameterTypes(project, "m", "conflict"), ["Right"]);
});

Deno.test("retains a demanded identity when compatible field paths are used", () => {
  const project = checkText(`
type Text = string
type Int = int
type User = { id: Int, name: Text }
const consumeUser = (value: User): User => value
const consumeText = (value: Text): Text => value
const read = (input): User => { consumeText(input.name); consumeUser(input) }
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "read"), ["User"]);
});

Deno.test("requires annotations for recursive inferred inputs", () => {
  const project = checkText(`
type Int = int
const loop = (input): Int => loop(input)
`);
  assert(codes(project).includes("execution-mode/003"));
});

Deno.test("uses expected callback types to infer captured inputs", () => {
  const project = checkText(`
type Int = int
const apply = (callback: (value: Int) ~> Int): Int ~> callback(1)
const captured = (input): Int ~> apply((value) => value + input)
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "captured"), ["Int"]);
});

Deno.test("infers omitted local arrow inputs from their bodies", () => {
  const project = checkText(`
type Int = int
const consume = (value: Int): Int => value
const outer = (): Int => { const local = (input) => consume(input); local(1) }
`);
  assertEquals(codes(project), []);
});

Deno.test("uses annotated local arrow evidence through aliases and records", () => {
  const project = checkText(`
type Int = int
const direct = (input): Int => {
  const fn = (n: Int): Int => n
  fn(input)
}
const aliased = (input): Int => {
  const fn = (n: Int): Int => n
  const alias = (fn)
  alias(input)
}
const field = (input): Int => {
  const record = { fn: (n: Int): Int => n }
  record.fn(input)
}
const fieldAlias = (input): Int => {
  const record = { fn: (n: Int): Int => n }
  const alias = record
  alias.fn(input)
}
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "direct"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "aliased"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "field"), ["Int"]);
  assertEquals(parameterTypes(project, "m", "fieldAlias"), ["Int"]);
  assertValidProject(project);
});

Deno.test("keeps arrow contracts separate from callable inference evidence", () => {
  const effectful = checkText(`
type Int = int
error LocalFailure = { value: Int }
service LocalService { read(): Int }
const effectful = (input): Int fails LocalFailure with LocalService.read ~> {
  const fn = (n: Int): Int fails LocalFailure with LocalService.read ~> {
    if (n > 0) { LocalService.read() } else { fail(LocalFailure({ value: n })) }
  }
  fn(input)
}
`);
  assertEquals(codes(effectful), []);
  assertEquals(parameterTypes(effectful, "m", "effectful"), ["Int"]);
  const body = effectful.modules.get("m")?.functions.get(
    "value:m#effectful" as ValueId,
  );
  assert(body !== undefined);
  assertEquals(body.mode, "effect");
  assertEquals(body.failures, ["error:m#LocalFailure"]);
  assertEquals(body.requirements, ["cap:m#LocalService.read"]);
  assertValidProject(effectful);

  const invalid = checkText(`
type Int = int
const invalid = (): Int => {
  const fn = (n: Int): Int => n
  fn("wrong")
}
`);
  assert(codes(invalid).includes("type-mismatch/003"));
});

Deno.test("marks exported inferred inputs as checked effect entries", () => {
  const project = checkText(`
type Text = string
const consume = (value: Text): Text => value
export const entry = (input): Text fails SchemaError ~> consume(input.name)
`);
  assertEquals(codes(project), []);
  const body = project.modules.get("m")?.functions.get(
    "value:m#entry" as ValueId,
  );
  assert(body !== undefined);
  assertEquals(body.mode, "effect");
  assertEquals(body.failures, ["error:effect/SchemaError"]);
  const type = project.table.node(body.type);
  assert(type.kind === "function");
  assertEquals(type.checked, [true]);
});

Deno.test("infers SchemaError for an exported inferred input with no fails clause", () => {
  const project = checkText(`
type Text = string
const consume = (value: Text): Text => value
export const entry = (input): Text ~> consume(input.name)
`);
  assertEquals(codes(project), []);
  const body = project.modules.get("m")?.functions.get(
    "value:m#entry" as ValueId,
  );
  assert(body !== undefined);
  assertEquals(body.mode, "effect");
  assertEquals(body.failures, ["error:effect/SchemaError"]);
});

Deno.test("requires SchemaError in a written fails clause of an exported inferred input", () => {
  const project = checkText(`
type Text = string
error Other = {}
const consume = (value: Text): Text => value
export const entry = (input): Text fails Other ~> consume(input.name)
`);
  assertEquals(codes(project), ["failure-contract/001"]);
});

Deno.test("accepts raw unknown only at checked parameters", () => {
  const project = checkText(`
type Text = string
const consume = (value: Text): Text => value
export const entry = (input): Text fails SchemaError ~> consume(input.name)
const raw = (input: unknown): Text fails SchemaError ~> entry(input)
const nested = (input: { name: unknown }): Text fails SchemaError ~> entry(input)
const bad = (): Text fails SchemaError ~> entry({ name: "ok", extra: 1 })
`);
  assertEquals(
    codes(project).filter((code) => code === "type-mismatch/003"),
    [],
  );
  assert(codes(project).includes("type-mismatch/005"));
});

Deno.test("a checked parameter accepts a union, a union target, and a tuple that hold unknown", () => {
  const project = checkText(`
type Text = string
type Pair = [Text, Text]
type Named = { name: Text }
const consume = (value: Named): Text => value.name
const consumeU = (value: Text | Named): Text => "x"
const consumeP = (value: Pair): Text => "y"
export const entry = (input): Text fails SchemaError ~> consume(input)
export const entryU = (input): Text fails SchemaError ~> consumeU(input)
export const entryP = (input): Text fails SchemaError ~> consumeP(input)
const fromUnion = (input: { name: unknown } | { name: Text }): Text fails SchemaError ~> entry(input)
const toUnion = (input: { name: unknown }): Text fails SchemaError ~> entryU(input)
const fromTuple = (input: [unknown, Text]): Text fails SchemaError ~> entryP(input)
`);
  assertEquals(project.diagnostics.map((d) => d.code), []);
});

Deno.test("a checked parameter rejects a short tuple and a tuple with a wrong element", () => {
  const project = checkText(`
type Text = string
type Pair = [Text, Text]
const consumeP = (value: Pair): Text => "y"
export const entryP = (input): Text fails SchemaError ~> consumeP(input)
const shortTuple = (input: [unknown]): Text fails SchemaError ~> entryP(input)
const wrongTuple = (input: [unknown, { a: Text }]): Text fails SchemaError ~> entryP(input)
`);
  assertEquals(
    project.diagnostics.map((d) => `${d.code} ${d.message}`),
    [
      "type-mismatch/003 argument 1 has type [unknown], but Pair is expected",
      "type-mismatch/003 argument 1 has type [unknown, { a: Text }], but Pair is expected",
    ],
  );
});

Deno.test("publishes inferred input contracts through module interfaces", () => {
  const project = checkFiles({
    "dep.eff": `
export type Text = string
const consume = (value: Text): Text => value
export const entry = (input): Text fails SchemaError ~> consume(input.name)
`,
    "main.eff": `
import { entry, Text } from "./dep.eff"
const raw = (input: unknown): Text fails SchemaError ~> { const alias = entry; alias(input) }
`,
  }, ["main.eff"]);
  assertEquals(codes(project), []);
});

Deno.test("infers constructor input contracts", () => {
  const project = checkText(`
type Text = string
type User = { name: Text }
const make = (input): User => User(input)
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "make"), ["{ name: Text }"]);
});

Deno.test("infers a refined input from a call and from a pipe into the refined type", () => {
  const project = checkText(`
type Positive = int where (n) => n > 0
const called = (input): Positive => Positive(input)
const piped = (input): Positive => input |> Positive
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "called"), ["Positive"]);
  assertEquals(parameterTypes(project, "m", "piped"), ["Positive"]);
});

Deno.test("does not select an input type from an operator alone", () => {
  const project = checkText(`
const ambiguous = (input) => input + 1
`);
  assertEquals(parameterTypes(project, "m", "ambiguous"), ["unknown"]);
  assert(codes(project).includes("type-mismatch/007"));
});

Deno.test("requires an annotation for an unresolved inferred callback", () => {
  const project = checkText(`
type Int = int
const call = (callback): Int => callback(1)
`);
  assertEquals(parameterTypes(project, "m", "call"), ["unknown"]);
  assert(codes(project).includes("type-mismatch/011"));
});

Deno.test("resolves deferred inferred callbacks from later and nested contracts", () => {
  const project = checkText(`
type Int = int
type Fn = (value: Int) ~> Int
type Callbacks = { run: Fn }
const direct = (input): Int ~> { const fn: Fn = input; input(1) }
const before = (input): Int ~> { input(1); const fn: Fn = input; 1 }
const aliased = (input): Int ~> { const alias = input; const fn: Fn = input; alias(1) }
const whole = (input): Int ~> { const callbacks: Callbacks = input; input.run(1) }
const field = (input): Int ~> { const fn: Fn = input.run; input.run(1) }
const nested = (input): Int ~> {
  const alias = input.callbacks.run
  const fn: Fn = alias
  input.callbacks.run(1)
}
const pair = (callback, value): Int ~> {
  const fn: Fn = callback
  callback(value)
}
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "direct"), ["Fn"]);
  assertEquals(parameterTypes(project, "m", "before"), ["Fn"]);
  assertEquals(parameterTypes(project, "m", "aliased"), ["Fn"]);
  assertEquals(parameterTypes(project, "m", "whole"), ["Callbacks"]);
  assertEquals(parameterTypes(project, "m", "field"), ["{ run: Fn }"]);
  assertEquals(parameterTypes(project, "m", "nested"), [
    "{ callbacks: { run: Fn } }",
  ]);
  assertEquals(parameterTypes(project, "m", "pair"), ["Fn", "Int"]);
  assertValidProject(project);
});

Deno.test("propagates deferred callback contracts through dependent calls", () => {
  const project = checkText(`
type Int = int
type Fn = (value: Int) ~> Int
type Higher = (callback: Fn) ~> Int
const chained = (higher, callback, value): Int ~> {
  callback(value)
  higher(callback)
  const annotated: Higher = higher
  1
}
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "chained"), [
    "Higher",
    "Fn",
    "Int",
  ]);
  assertValidProject(project);
});

Deno.test("resolves a deferred inferred callback before rejecting its pipe stage", () => {
  const project = checkText(`
type Int = int
type Fn = (value: Int) ~> Int
type Pair = (value: Int, extra: Int) ~> Int
const piped = (callback, value): Int ~> {
  const fn: Fn = callback
  value |> callback
}
const staged = (callback, value, extra): Int ~> {
  const fn: Pair = callback
  value |> callback(extra)
}
`);
  assertEquals(codes(project), ["type-mismatch/015", "type-mismatch/015"]);
  assertEquals(parameterTypes(project, "m", "piped"), ["Fn", "Int"]);
  assertEquals(parameterTypes(project, "m", "staged"), ["Pair", "Int", "Int"]);
});

Deno.test("infers an input from the record argument of an error constructor", () => {
  const project = checkText(`
type Int = int
error Issue = { value: Int }
const build = (input): Issue => Issue({ value: input })
`);
  assertEquals(project.diagnostics, []);
  assertEquals(parameterTypes(project, "m", "build"), ["Int"]);
  assertValidProject(project);
});

Deno.test("reports the record-literal rule for an input piped into an error constructor", () => {
  const project = checkText(`
type Int = int
error Issue = { value: Int }
const build = (input): Issue => ({ value: input }) |> Issue
`);
  assertEquals(
    project.diagnostics.map((d) => `${d.code} ${d.message}`),
    [
      "type-mismatch/010 the error `Issue` needs a record literal such as Issue({ field: value })",
    ],
  );
  assertEquals(parameterTypes(project, "m", "build"), ["Int"]);
});

Deno.test("requires an annotation for an unresolved inferred callback in a pipe stage", () => {
  const project = checkText(`
type Int = int
const piped = (callback): Int => 1 |> callback
`);
  assertEquals(parameterTypes(project, "m", "piped"), ["unknown"]);
  assertEquals(codes(project), ["type-mismatch/008", "type-mismatch/011"]);
});

Deno.test("keeps deferred callback diagnostics and local identities independent", () => {
  const unresolved = checkText(`
type Int = int
type Fn = (value: Int) ~> Int
const read = (input): Int ~> {
  const typed: Fn = input.known
  input.known(1)
  input.missing(1)
  1
}
`);
  assertEquals(
    codes(unresolved).filter((code) => code === "type-mismatch/011"),
    ["type-mismatch/011"],
  );

  const conflict = checkText(`
type Int = int
type Text = string
type IntFn = (value: Int) ~> Int
type TextFn = (value: Text) ~> Int
const read = (input): Int ~> {
  const first: IntFn = input
  const second: TextFn = input
  input(1)
}
`);
  assert(codes(conflict).includes("type-mismatch/014"));

  const shadowed = checkText(`
type Int = int
type Fn = (value: Int) ~> Int
type Text = string
const read = (input): Int ~> {
  const local = (input): Text => { const value: Text = input; value }
  const fn: Fn = input
  local("text")
  input(1)
}
`);
  assertEquals(codes(shadowed), []);
  assertEquals(parameterTypes(shadowed, "m", "read"), ["Fn"]);
  assertValidProject(shadowed);
});

Deno.test("omitted and explicit unknown callbacks resolve equally", () => {
  const project = checkText(`
type Int = int
type Fn = (value: Int) ~> Int
const omitted = (input): Int ~> { const fn: Fn = input; input(1) }
const explicit = (input: unknown): Int ~> { const fn: Fn = input; input(1) }
`);
  assertEquals(codes(project), []);
  assertEquals(
    parameterTypes(project, "m", "omitted"),
    parameterTypes(project, "m", "explicit"),
  );
  assertValidProject(project);
});

Deno.test("infers through direct calls and expected record fields", () => {
  const project = checkText(`
type Text = string
type Box = { value: Text }
const consume = (value: Text): Text => value
const piped = (input): Text => consume(input)
const boxed = (value): Box => ({ value: value })
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "piped"), ["Text"]);
  assertEquals(parameterTypes(project, "m", "boxed"), ["Text"]);
});

Deno.test("checked callees keep forwarding inputs raw and preserve known refinement obligations", () => {
  const project = checkText(`
type Positive = int where (n) => n > 0
type Int = int
const consume = (value: Positive): Positive => value
export const entry = (input): Positive fails SchemaError ~> consume(input.amount)
const forward = (input: unknown): Positive fails SchemaError ~> entry(input)
const direct = (raw: unknown): Positive fails SchemaError ~> entry({ amount: raw })
const invalid = (raw: unknown): Positive fails SchemaError ~> entry({ amount: 0 })
service Host { raw(): unknown }
const hidden = (): Positive fails SchemaError with Host ~> entry({ amount: Positive(Host.raw()) })
`);
  assertEquals(parameterTypes(project, "m", "forward"), ["unknown"]);
  assertEquals(parameterTypes(project, "m", "direct"), ["unknown"]);
  assert(codes(project).includes("type-mismatch/013"));
  assert(codes(project).includes("type-mismatch/003"));
});

Deno.test("inferred exported contracts reject deferred schema inputs", () => {
  const project = checkText(`
type Int = int
type Job = (value: Int) ~> Int
const use = (job: Job): Int ~> job(1)
export const entry = (job): Int fails SchemaError ~> use(job)
`);
  assert(codes(project).includes("type-mismatch/010"));
});

Deno.test("typed callback fields supply requirements to inferred arguments", () => {
  const project = checkText(`
type Int = int
type Callbacks = { run: (value: Int) ~> Int }
const read = (callbacks: Callbacks, input): Int ~> callbacks.run(input)
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "read"), ["Callbacks", "Int"]);
  assertValidProject(project);
});

Deno.test("compatible error fields retain a demanded error identity", () => {
  const project = checkText(`
type Int = int
error Issue = { value: Int }
const read = (input): Int => {
  const issue: Issue = input
  input.value
  1
}
`);
  assertEquals(codes(project), []);
  assertEquals(parameterTypes(project, "m", "read"), ["Issue"]);
  assertValidProject(project);
});

Deno.test("incomplete field recovery preserves inferred input contracts", () => {
  for (
    const [expression, expectedCodes] of [
      ["consume(input).", ["syntax/008"]],
      ["consume(input).if", ["type-mismatch/003", "syntax/008"]],
    ] as const
  ) {
    const project = checkText(`
type Int = int
const consume = (value: Int): Int => value
const read = (input): Int => ${expression}
`);
    assertEquals(codes(project), [...expectedCodes]);
    assertEquals(parameterTypes(project, "m", "read"), ["unknown"]);
  }
});

const LIST_AND_MATCH_SOURCE = `type Text = string
type Int = int
const consume = (value: Text): Text => value
const sum = (xs: Int[]): Int => 1
const listed = (a): Int => sum([a])
const fallback = (a, o: Option<Text>): Text =>
  match o { Some(value) => value, None => consume(a) }
`;

Deno.test("an input in a list literal takes the element type that the list expects", () => {
  const project = checkText(LIST_AND_MATCH_SOURCE);
  assertEquals(project.diagnostics, []);
  assertEquals(parameterTypes(project, "m", "listed"), ["Int"]);
});

Deno.test("an input in an Option match arm takes the type that its use demands", () => {
  const project = checkText(LIST_AND_MATCH_SOURCE);
  assertEquals(project.diagnostics, []);
  assertEquals(parameterTypes(project, "m", "fallback"), [
    "Text",
    "Option<Text>",
  ]);
});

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

Deno.test("optional field read on aliased record infers cleanly without false conflict", () => {
  const project = assertCleanAndValid(`
type Text = string
type User = { nick?: Text }
type OptUnion = { nick?: Text } | { nick: Text }
export const readOpt = (x): Option<Text> ~> {
  const u: User = x
  u.nick
}
export const readOptFallback = (x, fallback): Text ~> {
  const u: User = x
  match u.nick { Some(value) => value, None => fallback }
}
const readOptUnannotated = (x, fallback): Text => {
  const u: User = x
  match u.nick { Some(value) => value, None => fallback }
}
export const readNestedOpt = (x): Option<Text> ~> {
  const u: User = x.inner
  u.nick
}
export const readUnionOpt = (x): Option<Text> ~> {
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

Deno.test("field reads infer direct, aliased, chained, annotated, and callable fields", () => {
  const project = assertCleanAndValid(`
type Int = int
type Text = string
type User = { nick?: Text }
type Runner = { run: (value: Int) ~> Int }
const useInt = (value: Int): Int => value
export const direct = (x): Int ~> {
  const a = x.a
  useInt(a)
}
export const renamed = (x): Int ~> {
  const localA = x.a
  useInt(localA)
}
export const multi = (x): Int ~> {
  const a = x.a
  const c = x.b
  a + c
}
export const chained = (x): Int ~> {
  const inner = x.inner
  const a = inner.a
  useInt(a)
}
export const fieldPath = (x): Int ~> {
  const a = x.inner.a
  useInt(a)
}
const unusedField = (x): Int => {
  const a = x.a
  1
}
export const annotatedOpt = (x): Option<Text> ~> {
  const user: User = x
  user.nick
}
const localCallable = (x): Int => {
  const local = { run: (n: Int): Int => n }
  const run = local.run
  run(x)
}
const deferredCallable = (x, y): Int ~> {
  const run = x.run
  const box: Runner = x
  run(y)
}
`);
  assertEquals(parameterTypes(project, "m", "direct"), ["{ a: Int }"]);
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
type Range = { lo: Int, hi: Int } where (r) => r.lo <= r.hi
export const spreadList = (xs): Int[] ~> [...xs, 1]
export const spreadListMulti = (xs, y, ys): Int[] ~> [...xs, y, ...ys]
export const spreadNamedList = (xs): Ints ~> [...xs, 1]
export const spreadRecord = (r): { a: Int, b: Text } ~> ({ ...r, a: 1 })
export const spreadRecordValue = (r, x): { a: Int, b: Text } ~> ({ ...r, a: x })
export const spreadNamedRecord = (r, x): User ~> ({ ...r, a: x })
const spreadTypedBase = (r: User, x) => ({ ...r, a: x })
export const spreadOptField = (r, x): OptUser ~> ({ ...r, nick: x })
export const spreadRefined = (r): Range ~> ({ ...r, hi: r.hi + 1 })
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
type NonEmpty = int[] where (a) => len(a) > 0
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

Deno.test("Option matches, try/catch/finally, and using expressions propagate context", () => {
  const project = assertCleanAndValid(`
type Int = int
type Text = string
type Flag = boolean
type MaybeInt = Int | null
error Boom = { delay: Duration }
service Db {
  open(): { query: (sql: Text) ~> Int }
  close(): void
  log(text: Text): void
}
const risky = (value: Int): Int fails Boom ~> value
const riskyDur = (value: Int): Duration fails Boom ~> 5s
const useText = (value: Text): Text => value
const isReady = (value: Int): Flag => value > 0
export const optAnnotated = (o: Option<Int>, d): Int ~>
  match o { Some(value) => value, None => d }
const optUnannotated = (o: Option<Int>, d): Int =>
  match o { Some(value) => value, None => d }
export const nullAnnotated = (o: MaybeInt, d): Int ~>
  match o { null => d, present => present }
const nullUnannotated = (o: MaybeInt, d): Int =>
  match o { null => d, present => present }
export const tryCatch = (a, b): Int ~>
  try { risky(a) } catch { Boom(e) => b }
export const tryCatchBinding = (a, n): Duration ~>
  try { riskyDur(a) } catch { Boom(e) => e.delay * n }
export const tryDefect = (a, b, c): Int ~>
  try { risky(a) } catch {
    Boom(e) => b,
    Defect(d) => { useText(d.message); c }
  }
export const tryFinally = (x, y): Int with Db.log ~>
  try { x } finally { Db.log(y) }
export const usingOp = (sql): Int with Db.open | Db.close ~>
  using (db = Db.open()) {
    db.query(sql)
  } finally {
    Db.close()
  }
export const usingResult = (x, y): Int with Db.open | Db.close | Db.log ~>
  using (db = Db.open()) {
    x
  } finally {
    Db.log(y)
    Db.close()
  }
const usingInline = (x): Int ~>
  using (h = ({ run: (n: Int): Int => n })) {
    h.run(x)
  } finally (out) {
    Db.close()
  }
export const notInnerCall = (x): Flag ~> !isReady(x)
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
});

Deno.test("sound unit and refined arithmetic context propagation", () => {
  const project = assertCleanAndValid(`
type Int = int
type Pos = int where (n) => n > 0
service Clock { now(): Instant }
const useDur = (value: Duration): Duration => value
const toDur = (value: Int): Duration => 5s
export const scaleRight = (d: Duration, n): Duration ~> d * n
export const scaleLeft = (n, d: Duration): Duration ~> n * d
export const divByScalar = (d: Duration, n): Duration ~> d / n
const divBoth = (d, n): Duration => d / n
export const scaleLitLeft = (n): Duration ~> 5s * n
export const scaleLitRight = (n): Duration ~> n * 5s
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
const durViaBoundCall = (x, n): Duration => {
  const duration = toDur(x)
  duration * n
}
const durViaBinary = (n): Duration => (1s + 2s) * n
const durViaInstantDiff = (t1: Instant, t2: Instant, n): Duration =>
  (t1 - t2) * n
const addDur = (t: Instant, d): Instant => t + d
const addDurLeft = (d, t: Instant): Instant => d + t
const addDurClock = (d): Instant with Clock.now ~> Clock.now() + d
const addDurNested = (t: Instant, d): Instant => (t + 5s) + d
const subDur = (t, d): Instant => t - d
const diffRight = (t1: Instant, t2): Duration => t1 - t2
const diffLeft = (t1, t2: Instant): Duration => t1 - t2
const shiftLit = (t): Instant => t + 5s
export const refinedNeg = (x): Pos ~> if (x < 0) { -x } else { Pos(1) }
export const refinedAdd = (x): Pos ~> if (x >= 0) { x + 1 } else { Pos(1) }
export const refinedSub = (a, b): Pos ~> if (a > b) { a - b } else { Pos(1) }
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
  assertEquals(parameterTypes(project, "m", "durViaBoundCall"), ["Int", "int"]);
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
type Pos = int where (n) => n > 0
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
type Pos = int where (n) => n > 0
type NumBox = { a: number }
type StrBox = { s: string }
const usePos = (value: Pos): Pos => value
const useUserId = (value: UserId): UserId => value
const useMaybeUserId = (value: MaybeUserId): MaybeUserId => value
const useIntId = (value: Int): Int => value
const usePureFn = (fn: (value: Int) => Int): Int => fn(1)
const useEffFn = (fn: (value: Int) ~> Int): Int ~> fn(1)
const useIds = (items: UserId[]): UserId[] => items
const useOptId = (value: Option<UserId>): Option<UserId> => value
const useEffId = (job: Effect<UserId>): Effect<UserId> => job
export const intThenNum = (x): NumBox ~> {
  const d: Duration = 5s * x
  ({ a: x })
}
export const numThenInt = (x): Duration ~> {
  const box: NumBox = { a: x }
  5s * x
}
export const posThenInt = (x): Duration ~> {
  usePos(x)
  5s * x
}
export const intThenPos = (x): Pos ~> {
  const d: Duration = 5s * x
  usePos(x)
}
export const idThenStr = (x): StrBox ~> {
  useUserId(x)
  ({ s: x })
}
export const strThenId = (x): UserId ~> {
  const box: StrBox = { s: x }
  useUserId(x)
}
export const idThenNullable = (x): MaybeUserId ~> { useUserId(x); x }
export const nullableThenId = (x): UserId ~> { useMaybeUserId(x); x }
export const intIdThenNum = (x): NumBox ~> {
  useIntId(x)
  ({ a: x })
}
export const recordNarrow = (x): { a: MaybeUserId } ~> { useUserId(x.a); x }
const pureThenEff = (fn): Int ~> { usePureFn(fn); useEffFn(fn) }
const effThenPure = (fn): Int ~> { useEffFn(fn); usePureFn(fn) }
export const arrayNarrow = (xs): MaybeUserId[] ~> { useIds(xs); xs }
export const optionNarrow = (o): Option<MaybeUserId> ~> { useOptId(o); o }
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
    "(Int) => Int",
  ]);
  assertEquals(parameterTypes(project, "m", "effThenPure"), [
    "(Int) => Int",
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
type Pos = int where (n) => n > 0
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
type Pos = int where (n) => n > 0
type MaybeInt = Int | null
error Boom = { code: Int }
service Db {
  open(): { query: (sql: Text) ~> Int }
  close(): void
  log(text: Text): void
}
const risky = (value: Int): Int fails Boom ~> value
const useDur = (value: Duration): Duration => value
export const makeTuple = (a, b): [Int, Text] ~> [a, b]
export const wrapSome = (x): Option<Int> ~> Some(x)
const wrapSomeUnannotated = (x: Int) => Some(x)
export const maybeNull = (flag: Flag, x): MaybeInt ~> if (flag) { x } else { null }
export const floatLit = (x): Num ~> x + 1.5
export const addFromDur = (d: Duration, t): Instant ~> d + t
export const subDurBoth = (a: Duration, b): Duration ~> a - b
export const mulPosCall = (x, d: Duration): Duration ~> d * Pos(x)
export const mulPosPipe = (x, d: Duration): Duration ~> d * (x |> Pos)
export const fieldKnownDur = (box: { d: Duration }, n): Duration ~> box.d * n
export const fieldOriginDur = (box, n): Duration ~> {
  useDur(box.d)
  box.d * n
}
export const callKnownDur = (box: { get: () ~> Duration }, n): Duration ~>
  box.get() * n
export const ifKnownDur = (flag: Flag, n): Duration ~>
  (if (flag) { 1s } else { 2s }) * n
export const matchBranch = (o: Option<Int>, fallback): Int ~>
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
const tryFinallyNamed = (a) ~>
  try { risky(a) } catch { Boom(e) => e.code } finally (out) { Db.log("ok") }
const usingUnannotated = (sql) ~>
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
    "{ get: () ~> Duration }",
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

  const edge = checkFiles({
    "dep.eff": "export sealed type SecretList = int[]\n",
    "main.eff": `import { SecretList } from "./dep.eff"
type Int = int
type Pos = int where (n) => n > 0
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

Deno.test("PRU3-3: explicit (x: unknown) arrow parameter is not overwritten by inferArrowInputs", () => {
  const diags = diagnosticsOf(`
type User = { name: string }
type Text = string
const takeUser = (u: User): Text => u.name
const outer = () => {
  const bad = (x: unknown) => takeUser(x)
  bad
}
`);
  assertEquals(diags.map((d) => d.split(" ")[0]), ["type-mismatch/003"]);
  assert(diags[0].includes("unknown"), diags[0]);
});

// ------------------------------------------------------------------ recovered and ill-typed bodies

const RECOVERY_HEAD = `type Int = int
type Text = string
type Rec = { a: Int }
error E = {}
service S {
  open(): Int
  close(n: Int): void
}
const id = (n: Int): Int => n
`;

/**
 * Bodies of a function with an inferred input, many with a parse error or a
 * type error. Each row gives the diagnostic codes of the module, which holds
 * the body twice: once as the result of `f`, once after a local in `g`.
 * Inference must walk each recovered shape without a crash or a cascade.
 */
const RECOVERY_ROWS: readonly (readonly [string, readonly string[]])[] = [
  ["()", ["syntax/008", "syntax/008"]],
  ["x.", ["syntax/008", "syntax/008"]],
  ["x |>", ["syntax/008", "syntax/008"]],
  ["x |> ()", ["syntax/008", "syntax/008"]],
  ["Some()", ["type-mismatch/004", "type-mismatch/004"]],
  ["x ??", ["syntax/020", "syntax/008", "syntax/020", "syntax/008"]],
  ["{ const = x; 1 }", ["syntax/008", "syntax/008"]],
  ["{ const a = ; a }", ["syntax/008", "syntax/008"]],
  ["{ const { a } = ; a }", [
    "syntax/019",
    "syntax/008",
    "syntax/019",
    "syntax/008",
  ]],
  ["{ const { : b } = x; 1 }", [
    "syntax/019",
    "syntax/008",
    "syntax/019",
    "syntax/008",
  ]],
  ["{ const { a: } = x; 1 }", [
    "syntax/019",
    "syntax/008",
    "syntax/019",
    "syntax/008",
  ]],
  ["{ const a = x.a; a }", []],
  ["try { x } catch { E => x }", ["syntax/008", "syntax/008"]],
  ["try { id(x) } catch { E(e) => }", ["syntax/008", "syntax/008"]],
  ["try { id(x) } catch { E( => 1 }", ["syntax/008", "syntax/008"]],
  ["using (= S.open()) { id(x) } finally { S.close(x) }", [
    "unknown-name/001",
    "syntax/008",
    "syntax/008",
    "unknown-name/001",
    "syntax/008",
    "syntax/008",
  ]],
  ["using (h = S.open()) { } finally { }", [
    "type-mismatch/010",
    "type-mismatch/010",
  ]],
  ["(: Int) => x", ["syntax/008", "syntax/008"]],
  ["({ a: })", ["syntax/008", "syntax/008"]],
  ["({ : 1 })", ["syntax/008", "syntax/008"]],
  ["({ a: x, ...})", ["syntax/014", "syntax/008", "syntax/014", "syntax/008"]],
  ["[x, ]", []],
  ["[...]", ["syntax/008", "syntax/008"]],
  ["[x, ...]", ["syntax/008", "syntax/008"]],
  ["x + ", ["syntax/008", "syntax/008"]],
  ["+ x", ["syntax/010", "syntax/010"]],
  ["(1)(x)", ["type-mismatch/008", "type-mismatch/008"]],
  ["x @ 1", ["syntax/001", "syntax/001"]],
  ["id(x) |> ", ["syntax/008", "syntax/008"]],
  ["x.a.", ["syntax/008", "syntax/008"]],
  ["(x).a + 1", ["type-mismatch/007", "type-mismatch/007"]],
  ["id(x.)", ["syntax/008", "syntax/008"]],
  ["if (x) { }", []],
  ["match x { }", ["pattern/004", "pattern/004"]],
  ["1 + x.a", ["type-mismatch/007", "type-mismatch/007"]],
  ["0x", ["syntax/006", "syntax/006"]],
  ["1_", ["syntax/006", "syntax/006"]],
  ["1e", ["syntax/006", "syntax/006"]],
  ["x as Int", ["syntax/008", "syntax/008"]],
  ["x * (1 + )", ["syntax/008", "syntax/008"]],
  ["x + (1 |> )", ["syntax/008", "syntax/008"]],
  ["x + (1 |> id)", [
    "type-mismatch/007",
    "type-mismatch/015",
    "type-mismatch/007",
    "type-mismatch/015",
  ]],
  ["x + (1 |> id())", [
    "type-mismatch/007",
    "type-mismatch/015",
    "type-mismatch/007",
    "type-mismatch/015",
  ]],
  ["x + (x.)", ["syntax/008", "syntax/008"]],
  ["x + (id)()", [
    "type-mismatch/007",
    "type-mismatch/004",
    "type-mismatch/007",
    "type-mismatch/004",
  ]],
  ["x + id(1)", ["type-mismatch/007", "type-mismatch/007"]],
  ["x.()", ["syntax/008", "syntax/008"]],
  ["(x.)(1)", ["syntax/008", "syntax/008"]],
  ["?? x", ["syntax/008", "syntax/020", "syntax/008", "syntax/020"]],
  [
    "Some(x) ?? ",
    ["syntax/020", "syntax/008", "syntax/020", "syntax/008"],
  ],
  ["{ const a: Int = x; a }", []],
  ["{ const a = x.a; const c = x.b; c }", []],
  ["{ const {} = x; 1 }", [
    "syntax/019",
    "syntax/008",
    "syntax/019",
    "syntax/008",
  ]],
  ["try { x } catch { E(e) => e }", [
    "failure-contract/002",
    "type-mismatch/009",
    "failure-contract/002",
    "type-mismatch/009",
  ]],
  ["try { x } catch { Defect(d) => d.message }", [
    "type-mismatch/009",
    "type-mismatch/009",
  ]],
  ["try { x } finally (o) { }", ["type-mismatch/010", "type-mismatch/010"]],
  ["using (h = S.open()) { h } finally { S.close(h) }", [
    "type-mismatch/010",
    "type-mismatch/010",
    "type-mismatch/010",
    "type-mismatch/010",
    "type-mismatch/010",
    "type-mismatch/010",
  ]],
  ["(y) => x + y", ["type-mismatch/007", "type-mismatch/007"]],
  ["(y: Int) => x + y", ["type-mismatch/007", "type-mismatch/007"]],
  ["(, y) => x", ["syntax/008", "syntax/008"]],
  ["({ a: x, b: b })", ["unknown-name/001", "unknown-name/001"]],
  ["({ a: x, ...x })", [
    "syntax/014",
    "type-mismatch/005",
    "syntax/014",
    "type-mismatch/005",
  ]],
  ["[x, ...x]", ["type-mismatch/003", "type-mismatch/003"]],
  ["[...x, 1]", ["type-mismatch/003", "type-mismatch/003"]],
];

Deno.test("inference over recovered and ill-typed bodies keeps the checker diagnostics", () => {
  for (const [body, codes] of RECOVERY_ROWS) {
    const text = `${RECOVERY_HEAD}const f = (x) => ${body}\n` +
      `const g = (x, y) => { const k = x; ${body} }\n`;
    const checked = checkProject(
      memoryHost({ "effektive.json": "{}", "m.eff": text }),
      "",
      ["m.eff"],
    );
    assert(checked.ok, body);
    assertEquals(checked.value.diagnostics.map((d) => d.code), codes, body);
  }
});

Deno.test("an Instant minus an unknown input demands nothing without an expected type", () => {
  const project = checkText(`
const gap = (t: Instant, n) => t - n
`);
  assertEquals(parameterTypes(project, "m", "gap"), ["Instant", "unknown"]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("a Duration plus an unknown input demands nothing under an expected int", () => {
  const project = checkText(`
type Int = int
const widen = (d: Duration, n): Int => d + n
`);
  assertEquals(parameterTypes(project, "m", "widen"), ["Duration", "unknown"]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("a Duration minus an unknown input demands nothing without an expected Duration", () => {
  const project = checkText(`
const shrink = (d: Duration, n) => d - n
`);
  assertEquals(parameterTypes(project, "m", "shrink"), ["Duration", "unknown"]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("Instant minus Duration gives an Instant that demands a Duration from a later input", () => {
  const project = checkText(`
const shifted = (t: Instant, d) => (t - 5s) + d
`);
  assertEquals(parameterTypes(project, "m", "shifted"), [
    "Instant",
    "Duration",
  ]);
  assertEquals(codes(project), []);
});

Deno.test("Instant plus Instant has no result type and demands nothing from a later input", () => {
  const project = checkText(`
const doubled = (t: Instant, u: Instant, d) => (t + u) + d
`);
  assertEquals(parameterTypes(project, "m", "doubled"), [
    "Instant",
    "Instant",
    "unknown",
  ]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("Instant minus int has no result type and demands nothing from a later input", () => {
  const project = checkText(`
type Int = int
const skewed = (t: Instant, n: Int, d) => (t - n) + d
`);
  assertEquals(parameterTypes(project, "m", "skewed"), [
    "Instant",
    "Int",
    "unknown",
  ]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("Instant times Duration has no result type and demands nothing from a later input", () => {
  const project = checkText(`
const scaled = (t: Instant, d) => (t * 5s) + d
`);
  assertEquals(parameterTypes(project, "m", "scaled"), ["Instant", "unknown"]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("Duration minus Instant has a result type of unknown that leaves the next demand to the expected int", () => {
  const project = checkText(`
type Int = int
const mixed = (d: Duration, t: Instant, n): Int => (d - t) + n
`);
  assertEquals(parameterTypes(project, "m", "mixed"), [
    "Duration",
    "Instant",
    "Int",
  ]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("Duration minus Duration gives a Duration that demands an int from a later factor", () => {
  const project = checkText(`
const span = (a: Duration, b: Duration, n): Duration => (a - b) * n
`);
  assertEquals(parameterTypes(project, "m", "span"), [
    "Duration",
    "Duration",
    "int",
  ]);
  assertEquals(codes(project), []);
});

Deno.test("Duration plus int has no result type and demands nothing from a later factor", () => {
  const project = checkText(`
type Int = int
const offset = (d: Duration, n: Int, x): Duration => (d + n) * x
`);
  assertEquals(parameterTypes(project, "m", "offset"), [
    "Duration",
    "Int",
    "unknown",
  ]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("int plus Duration has no result type and demands nothing from a later factor", () => {
  const project = checkText(`
type Int = int
const lead = (n: Int, d: Duration, x): Duration => (n + d) * x
`);
  assertEquals(parameterTypes(project, "m", "lead"), [
    "Int",
    "Duration",
    "unknown",
  ]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("Duration times Duration has no result type and demands nothing from a later factor", () => {
  const project = checkText(`
const square = (d: Duration, x): Duration => (d * d) * x
`);
  assertEquals(parameterTypes(project, "m", "square"), ["Duration", "unknown"]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});

Deno.test("Duration divided by Duration has no result type and demands nothing from a later factor", () => {
  const project = checkText(`
const ratio = (a: Duration, b: Duration, x): Duration => (a / b) * x
`);
  assertEquals(parameterTypes(project, "m", "ratio"), [
    "Duration",
    "Duration",
    "unknown",
  ]);
  assertEquals(codes(project), ["type-mismatch/007"]);
});
