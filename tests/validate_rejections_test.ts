// Tests for the validator rejection sites that no other fast test fires.
// Each row lowers a valid program, forges one fact of the IR payload, runs the
// public entry `validateModule`, and requires the exact diagnostics. A row fails
// if its rejection is deleted.
//
// To add a row, append to ROWS. A row names the forged fact, the program it
// forges from, a `change` function, and the literal diagnostics
// (`code path: message`).
// Add a program to PROGRAMS when the existing programs lack the construct.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import type {
  ConstantDecl,
  Declaration,
  Expr,
  Field,
  FunctionDecl,
  ModuleIR,
  Type,
  TypeDecl,
} from "../src/core/ir.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { isNormalizedInteger } from "../src/core/validate/predicates.ts";
import { checkRecursion } from "../src/core/validate/recursion_checks.ts";
import { createReport } from "../src/core/validate/report.ts";
import { same, type TypeEnv } from "../src/core/validate/typing.ts";
import { buildWorld } from "../src/core/validate/world_table.ts";
import { allExprs } from "./helpers.ts";

// ------------------------------------------------------------------ programs

/** A deep mutable view of the IR, so that a row can forge one fact. */
type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type ForgedIR = Mutable<ModuleIR>;

interface Program {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
}

const FILES_SOURCE = `export type Text = string
export type Handle = { read: () ~> Text, close: () ~> void }
export service Files {
  open(): Handle
  peek(): Text
  lookup(): Text
}
`;

const CORE_SOURCE = `import { Handle, Text, Files } from "./files.eff"
type Int = int
type Small = int where (n) => n > 0
error Boom = { code: Int }
export const exported = (): Int => 1
const readHandle = (handle: Handle): Text ~> handle.read()
const pair = (): [Int, Int] => [1, 2]
const some1 = (): Option<Int> => Some(1)
const boom = (): Int fails Boom ~> fail(Boom({ code: 1 }))
const inferred = () ~> boom()
const failing = (): Int fails Boom ~> scoped(boom())
const inc = (n: Int): Int => n + 1
const bound = (a: Int): Int ~> { const job = defer(a); run(job) }
const useHandle = (): Text with Files.open ~>
  using (handle = Files.open()) { handle.read() } finally { handle.close() }
const useRecord = (): Int ~> using (ops = ({ get: () => 1 })) { ops.get() } finally {  }
const outcome = (): Int ~> try { 1 } finally (o) { }
const sc = (): Int ~> scoped(1)
const fk = (): void ~> scoped(forkScoped(1))
const mapped = (): Int[] => map([1], (n) => n + 1)
`;

const EFFECTS_SOURCE = `type Int = int
error Boom = { code: Int }
service Clock { now(): Int }
service Tick { now(): Int }
service Log { write(): void }
const timed = (): Int fails TimeoutError ~> timeout(1, 5ms)
const retryPolicy = retrySchedule((e: Boom, attempt: Int): Option<Duration> => Some(1ms))
const ran = (): Int ~> run(defer(1))
const raced = () ~> race([defer(1), defer(2)])
const clockLive = layer(Clock, { now: () => 1 })
const logLive = layer(Log, { write: () => {} })
const needy = layer(Clock, {
  Tick.now()
  { now: () => 1 }
})
const both = mergeLayers(clockLive, logLive)
const one = (): Int => 1
const traversed = (): Int[] ~> map([1, 2], (n) => n + 1, { concurrency: 2 })
const gathered = () ~> all([defer(() => 1), defer(() => 2)], { concurrency: 2 })
type Text = string
const logged = (message: Text): void ~> log(message, { fields: { n: 1 } })
`;

const FAMILIES_SOURCE = `type Int = int
type Text = string
const integer: Schema<Int> = schema()
const word = (): Text => "x"
const read = (ref: Ref<Int>): Int ~> getRef(ref)
const write = (ref: Ref<Int>): void ~> setRef(ref, 2)
const update = (ref: Ref<Int>): void ~> updateRef(ref, (n) => n)
const decodeInt = (input: unknown): Int fails SchemaError ~> schemaDecode(integer, input)
type Cents = int
type Score = int
const scored = (): Score => 1
`;

const STREAMS_SOURCE = `type Int = int
type Pairs = Sink<Int, Int[], never, never, Int>
const taken: Pairs = takeSink(2)
const buffered = (source: Stream<Int>): Stream<Int> => bufferStream(source, { capacity: 2 })
const mapped = (source: Stream<Int>): Stream<Int> => map(source, (n: Int): Int => n + 1, { concurrency: 2 })
`;

const PROGRAMS = {
  core: {
    files: {
      "effektive.json": "{}",
      "files.eff": FILES_SOURCE,
      "m.eff": CORE_SOURCE,
    },
    entry: "m.eff",
  },
  effects: {
    files: { "effektive.json": "{}", "m.eff": EFFECTS_SOURCE },
    entry: "m.eff",
  },
  families: {
    files: { "effektive.json": "{}", "m.eff": FAMILIES_SOURCE },
    entry: "m.eff",
  },
  streams: {
    files: { "effektive.json": "{}", "m.eff": STREAMS_SOURCE },
    entry: "m.eff",
  },
} as const satisfies Readonly<Record<string, Program>>;

type ProgramName = keyof typeof PROGRAMS;

const lowered = new Map<ProgramName, ModuleIR>();

/** Lowers a program once and returns a fresh copy of its module for a forge. */
function baseOf(name: ProgramName): ForgedIR {
  let base = lowered.get(name);
  if (base === undefined) {
    const program: Program = PROGRAMS[name];
    const checked = checkProject(memoryHost(program.files), "", [
      program.entry,
    ]);
    assert(checked.ok);
    assertEquals(checked.value.diagnostics, []);
    const module = lowerProject(checked.value).get("m");
    assert(module?.ok);
    assertEquals(
      validateModule(module.value, new Map(Object.entries(program.files))),
      [],
    );
    base = module.value;
    lowered.set(name, base);
  }
  // ModuleIR holds readonly arrays, which TypeScript does not accept as
  // mutable. The copy is private to one row, so the cast is safe.
  return structuredClone(base) as unknown as ForgedIR;
}

// ------------------------------------------------------------------ forge helpers

/** An illegal value for a typed field. A row uses it to forge a bad payload. */
function illegal(value: unknown): never {
  return value as never;
}

function declaration(ir: ForgedIR, name: string): Mutable<Declaration> {
  const found = ir.declarations.find((d) => d.name === name);
  assert(found !== undefined, name);
  return found;
}

/** A constant declaration, whose `value` is the expression to forge. */
function constant(ir: ForgedIR, name: string): Mutable<ConstantDecl> {
  const found = declaration(ir, name);
  assert(found.kind === "constant", name);
  return found;
}

function fn(ir: ForgedIR, name: string): Mutable<FunctionDecl> {
  const found = declaration(ir, name);
  assert(found.kind === "function", name);
  return found;
}

function find<K extends Expr["kind"]>(
  root: unknown,
  kind: K,
): Mutable<Extract<Expr, { kind: K }>> {
  let found: Mutable<Extract<Expr, { kind: K }>> | undefined;
  const visit = (value: unknown): void => {
    if (found !== undefined || typeof value !== "object" || value === null) {
      return;
    }
    if ((value as { kind?: unknown }).kind === kind) {
      found = value as Mutable<Extract<Expr, { kind: K }>>;
      return;
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(root);
  assert(found !== undefined, kind);
  return found;
}

/** Converts the accepted array source into the legacy two-job IR node. */
function legacyRace(ir: ForgedIR): Mutable<Extract<Expr, { kind: "race" }>> {
  const run = find(fn(ir, "raced").body, "run");
  const { jobs, ...current } = find(run.value, "race-all");
  assert(jobs.kind === "array" && jobs.elements.length === 2);
  const legacy: Extract<Expr, { kind: "race" }> = {
    ...current,
    kind: "race",
    left: jobs.elements[0],
    right: jobs.elements[1],
  };
  run.value = illegal(legacy);
  return legacy as Mutable<Extract<Expr, { kind: "race" }>>;
}

function filesImport(ir: ForgedIR): ForgedIR["imports"][number] {
  const found = ir.imports.find((i) => i.module === "files");
  assert(found !== undefined);
  return found;
}

function preludeImport(ir: ForgedIR): ForgedIR["imports"][number] {
  const found = ir.imports.find((i) => i.module === "effektive:prelude");
  assert(found !== undefined);
  return found;
}

/** The function type of a closure expression. */
function closureType(
  closure: Mutable<Extract<Expr, { kind: "closure" }>>,
): Mutable<Extract<Type, { kind: "function" }>> {
  const type = closure.type;
  assert(type.kind === "function");
  return type;
}

function method(ir: ForgedIR, name: string) {
  const found = filesImport(ir).services[0].methods.find((m) =>
    m.name === name
  );
  assert(found !== undefined, name);
  return found;
}

const INT: Type = { kind: "primitive", name: "int" };
const STRING: Type = { kind: "primitive", name: "string" };
const UNKNOWN: Type = { kind: "primitive", name: "unknown" };

/** A fresh literal expression of type int, copied from a function body. */
function intLiteral(
  ir: ForgedIR,
  from = "pair",
): Mutable<Extract<Expr, { kind: "literal" }>> {
  return structuredClone(find(fn(ir, from).body, "literal"));
}

// ------------------------------------------------------------------ rows

interface Row {
  readonly name: string;
  readonly program: ProgramName;
  readonly change: (ir: ForgedIR) => void;
  /** Each entry is `code path: message`, in the order that `validateModule` gives. */
  readonly expected: readonly string[];
}

const ROWS: readonly Row[] = [
  // ---------------------------------------------------------------- expr.ts
  {
    name: "a parameter identity that is not local",
    program: "core",
    change: (ir) => {
      fn(ir, "inc").parameters[0].id = illegal("value:m#n");
    },
    expected: [
      "validation/001 declarations[10].parameters[0].id: value:m#n is not a local identity",
      "validation/001 declarations[10].body.left.target: the target local:m#inc/n is not a parameter, a binding, or a declaration in scope",
    ],
  },
  {
    name: "an inferred contract that omits a body failure",
    program: "core",
    change: (ir) => {
      fn(ir, "inferred").type.effects.failures = [];
    },
    expected: [
      "validation/003 declarations[8].type.effects.failures: an inferred contract equals the body: expected [error:m#Boom], recorded []",
    ],
  },
  {
    name: "a Some value that does not fit the option element",
    program: "core",
    change: (ir) => {
      find(fn(ir, "some1").body, "some").type = {
        kind: "option",
        element: STRING,
      };
    },
    expected: [
      "validation/002 declarations[6].body: the body type Option<string> does not fit the declared result Option<type:m#Int>",
      "validation/002 declarations[6].body.value: the Some value has type int, which does not fit string",
    ],
  },
  {
    name: "a tuple element that does not fit the tuple type",
    program: "core",
    change: (ir) => {
      find(fn(ir, "pair").body, "tuple").type = {
        kind: "tuple",
        elements: [STRING, INT],
      };
    },
    expected: [
      "validation/002 declarations[5].body: the body type [string, int] does not fit the declared result [type:m#Int, type:m#Int]",
      "validation/002 declarations[5].body.elements[0]: the element has type int, which does not fit string",
    ],
  },
  {
    name: "an error construction of an undeclared error",
    program: "core",
    change: (ir) => {
      find(fn(ir, "boom").body, "error").error = "error:m#Nope";
    },
    expected: [
      "validation/001 declarations[7].body.error.error: the error error:m#Nope is not declared",
    ],
  },
  {
    name: "a generated capture marker that is false",
    program: "core",
    change: (ir) => {
      const block = find(fn(ir, "bound").body, "block");
      const step = block.steps.find((s) => s.kind === "bind");
      assert(step?.kind === "bind");
      step.generated = illegal(false);
    },
    expected: [
      "validation/002 declarations[11].body.steps[0].generated: a generated capture marker must be true",
    ],
  },
  // ---------------------------------------------------------------- scope.ts
  {
    name: "scoped over a value that is not an Effect",
    program: "core",
    change: (ir) => {
      find(fn(ir, "sc").body, "scoped").value = intLiteral(ir);
    },
    expected: [
      "validation/006 declarations[15].body: scoped needs an Effect value",
    ],
  },
  {
    name: "forkScoped over a job that is not an Effect",
    program: "core",
    change: (ir) => {
      find(fn(ir, "fk").body, "fork-scoped").job = intLiteral(ir);
    },
    expected: [
      "validation/006 declarations[16].body.value.job.body: forkScoped needs an Effect value",
    ],
  },
  {
    name: "forkScoped over a job with typed failures",
    program: "core",
    change: (ir) => {
      find(fn(ir, "fk").body, "fork-scoped").job = structuredClone(
        find(fn(ir, "failing").body, "scoped").value,
      );
    },
    expected: [
      "validation/006 declarations[16].body.value.job.body: forkScoped needs an Effect value without typed failures",
    ],
  },
  {
    name: "an acquired record that has no operations",
    program: "core",
    change: (ir) => {
      find(fn(ir, "useRecord").body, "with-resource").acquire.type = illegal({
        ...find(fn(ir, "useRecord").body, "with-resource").acquire.type,
        result: { kind: "record", fields: [] },
      });
    },
    expected: [
      "validation/002 declarations[13].body: use and release must accept the acquired operation record",
      "validation/002 declarations[13].body.acquire.type.result: acquisition must return a nonempty record of required operations",
      "validation/002 declarations[13].body.acquire.body: the body type { get: () => int [pure] } does not fit the closure result {}",
    ],
  },
  {
    name: "an operation that returns a value that is not data",
    program: "core",
    change: (ir) => {
      const acquire = find(fn(ir, "useRecord").body, "with-resource").acquire;
      assert(acquire.type.kind === "function");
      assert(acquire.type.result.kind === "record");
      const field = acquire.type.result.fields[0];
      assert(field.type.kind === "function");
      field.type.result = UNKNOWN;
    },
    expected: [
      "validation/002 declarations[13].body: use and release must accept the acquired operation record",
      "validation/002 declarations[13].body.acquire.type.result.get: an operation must take and return data-only values",
      "validation/002 declarations[13].body.acquire.body: the body type { get: () => int [pure] } does not fit the closure result { get: () => unknown [pure] }",
    ],
  },
  {
    name: "an operation that can start a child",
    program: "core",
    change: (ir) => {
      const acquire = find(fn(ir, "useRecord").body, "with-resource").acquire;
      assert(acquire.type.kind === "function");
      assert(acquire.type.result.kind === "record");
      const field = acquire.type.result.fields[0];
      assert(field.type.kind === "function");
      field.type.execution = "effect";
      field.type.effects.requirements = ["cap:effect/Scope"];
    },
    expected: [
      "validation/002 declarations[13].body: use and release must accept the acquired operation record",
      "validation/006 declarations[13].body.acquire.type.result.get: an operation cannot require Scope",
      "validation/002 declarations[13].body.acquire.body: the body type { get: () => int [pure] } does not fit the closure result { get: () => int with cap:effect/Scope [effect] }",
    ],
  },
  {
    name: "an outcome binding over a result that is not data",
    program: "core",
    change: (ir) => {
      find(fn(ir, "outcome").body, "ensure").type = UNKNOWN;
    },
    expected: [
      "validation/002 declarations[14].body.type: an outcome binding needs a data-only protected result",
      "validation/002 declarations[14].body.type: the recomputed type int does not fit the recorded type unknown",
      'validation/002 declarations[14].body.finalizer.parameters[0]: the outcome has type { _tag: "Success", success: unknown } | { _tag: "Defect", message: string } | { _tag: "Interrupted" }, recorded { _tag: "Defect", message: string } | { _tag: "Interrupted" } | { _tag: "Success", success: type:m#Int }',
    ],
  },
  {
    name: "a release that does not accept the acquired handle",
    program: "core",
    change: (ir) => {
      const release = find(fn(ir, "useHandle").body, "with-resource").release;
      assert(release.type.kind === "function");
      release.type.parameters[0] = INT;
    },
    expected: [
      "validation/002 declarations[12].body: use and release must accept the acquired operation record",
      "validation/002 declarations[12].body.release.type.parameters[0]: expected type:files#Handle, recorded int",
    ],
  },
  {
    name: "a release that does not return void",
    program: "core",
    change: (ir) => {
      const release = find(fn(ir, "useHandle").body, "with-resource").release;
      assert(release.type.kind === "function");
      release.type.result = INT;
    },
    expected: [
      "validation/002 declarations[12].body.release.body: the body type void does not fit the closure result int",
      "validation/002 declarations[12].body.release.type.result: release must return void",
    ],
  },
  {
    name: "a use callback that does not return data",
    program: "core",
    change: (ir) => {
      const use = find(fn(ir, "useHandle").body, "with-resource").use;
      assert(use.type.kind === "function");
      use.type.result = UNKNOWN;
    },
    expected: [
      "validation/002 declarations[12].body.type: expected unknown, recorded type:files#Text",
      "validation/002 declarations[12].body: the body type unknown does not fit the declared result type:files#Text",
      "validation/002 declarations[12].body.use.body: the body type type:files#Text does not fit the closure result unknown",
      "validation/002 declarations[12].body.use.type.result: use must return data only",
    ],
  },
  // ------------------------------------------- type, declaration, recursion, import checks
  {
    name: "a service method with a wrong capability identity",
    program: "core",
    change: (ir) => {
      method(ir, "peek").id = "cap:files#Files.other";
    },
    expected: [
      "validation/001 imports[0].services[0].methods[1].id: expected the capability identity cap:files#Files.peek, recorded cap:files#Files.other",
    ],
  },
  {
    name: "a service that declares a capability twice",
    program: "core",
    change: (ir) => {
      const peek = method(ir, "peek");
      const lookup = method(ir, "lookup");
      lookup.name = peek.name;
      lookup.id = peek.id;
    },
    expected: [
      "validation/001 imports[0].services[0].methods[2].id: the capability cap:files#Files.peek is declared twice",
    ],
  },
  {
    name: "a service method that claims checked entry validation",
    program: "core",
    change: (ir) => {
      method(ir, "peek").type.checked = [true];
    },
    expected: [
      "validation/001 imports[0].services[0].methods[1].type: checked flags must be booleans and match function parameters",
      "validation/003 imports[0].services[0].methods[1].type.checked: a checked function must declare SchemaError",
      "validation/003 imports[0].services[0].methods[1].type.checked: a service method cannot claim checked entry validation",
    ],
  },
  {
    name: "a declaration with a wrong identity",
    program: "core",
    change: (ir) => {
      declaration(ir, "outcome").id = illegal("value:m#other");
    },
    expected: [
      "validation/001 declarations[14].id: expected the identity value:m#outcome, recorded value:m#other",
    ],
  },
  {
    name: "an export that appears twice",
    program: "core",
    change: (ir) => {
      ir.exports = [ir.exports[0], ir.exports[0]];
    },
    expected: [
      "validation/001 exports[1]: the export value:m#exported appears twice",
    ],
  },
  {
    name: "a builtin whose type is not a function",
    program: "core",
    change: (ir) => {
      preludeImport(ir).values[0].type = INT;
    },
    expected: [
      "validation/002 imports[1].values[0].type: a builtin has a function type, recorded primitive",
      "validation/002 declarations[17].body.callee.type: expected int, recorded (int[], (int) => int [pure]) => int[] [pure]",
      "validation/002 declarations[17].body.callee: the callee has type int, which is not a function",
    ],
  },
  {
    name: "an import payload that declares an identity twice",
    program: "core",
    change: (ir) => {
      const imp = filesImport(ir);
      imp.types.push(structuredClone(imp.types[0]));
    },
    expected: [
      "validation/001 imports[0].types[2].id: the payload declares type:files#Handle twice",
    ],
  },
  {
    name: "a prelude payload that declares an identity of the module",
    program: "core",
    change: (ir) => {
      preludeImport(ir).values[0].id = illegal("value:m#mapped");
    },
    expected: [
      "validation/001 imports[1].exports: the prelude import exports exactly the builtin ids of its values",
      "validation/001 imports[1].exports[0]: the module effektive:prelude exports value:m#$builtin/map/a648b6255b2f, which its payload does not declare",
      "validation/001 imports[1].values[0].id: a builtin identity has the form value:m#$builtin/<name>/<hash>, recorded value:m#mapped",
      "validation/001 imports[1].values[0].id: the payload declares value:m#mapped, which this module declares itself",
      "validation/001 declarations[17].body.callee.target: the target value:m#$builtin/map/a648b6255b2f is not a parameter, a binding, or a declaration in scope",
    ],
  },
  {
    name: "a prelude import with a type",
    program: "core",
    change: (ir) => {
      preludeImport(ir).types.push(structuredClone(filesImport(ir).types[0]));
    },
    expected: [
      "validation/001 imports[1]: the prelude import has no bindings, types, errors, services, or lifecycles",
    ],
  },
  {
    name: "a prelude import that exports no builtin",
    program: "core",
    change: (ir) => {
      preludeImport(ir).exports = [];
    },
    expected: [
      "validation/001 imports[1].exports: the prelude import exports exactly the builtin ids of its values",
    ],
  },
  {
    name: "a builtin name that differs from its identity",
    program: "core",
    change: (ir) => {
      preludeImport(ir).values[0].name = "other";
    },
    expected: [
      "validation/001 imports[1].values[0].name: the builtin name is the text after # in its identity, recorded other",
    ],
  },
  // ---------------------------------------------------------------- effect.ts
  {
    name: "a timeout duration that is not a Duration",
    program: "effects",
    change: (ir) => {
      const t = find(fn(ir, "timed").body, "timeout");
      t.durationMs = illegal(find(t.durationMs, "literal"));
    },
    expected: [
      "validation/002 declarations[5].body.durationMs: timeout needs a Duration, found int",
    ],
  },
  {
    name: "a retry schedule step that is not a function",
    program: "effects",
    change: (ir) => {
      const r = find(constant(ir, "retryPolicy").value, "retry-schedule");
      r.step = intLiteral(ir, "one");
    },
    expected: [
      "validation/006 declarations[6].value.step: retry schedule needs a two-parameter callback",
    ],
  },
  {
    name: "a retry schedule error parameter that is not a declared error",
    program: "effects",
    change: (ir) => {
      const step = find(constant(ir, "retryPolicy").value, "closure");
      step.parameters[0].type = INT;
      closureType(step).parameters[0] = INT;
    },
    expected: [
      "validation/002 declarations[6].value.type: expected RetrySchedule<int>, recorded RetrySchedule<error:m#Boom>",
      "validation/002 declarations[6].value: the initializer type RetrySchedule<int> does not fit the constant type RetrySchedule<error:m#Boom>",
      "validation/002 declarations[6].value.step: retry schedule needs a declared error parameter",
    ],
  },
  {
    name: "a retry schedule attempt parameter that is not an int",
    program: "effects",
    change: (ir) => {
      const step = find(constant(ir, "retryPolicy").value, "closure");
      step.parameters[1].type = STRING;
      closureType(step).parameters[1] = STRING;
    },
    expected: [
      "validation/002 declarations[6].value.step: retry schedule needs an Int attempt and Option<Duration> result",
    ],
  },
  {
    name: "a retry schedule callback that is not pure",
    program: "effects",
    change: (ir) => {
      const step = find(constant(ir, "retryPolicy").value, "closure");
      closureType(step).execution = "effect";
    },
    expected: [
      "validation/004 declarations[6].value.step.type.execution: expected pure, recorded effect",
      "validation/006 declarations[6].value.step: retry schedule callback must be pure",
    ],
  },
  {
    name: "run of a value that is not an Effect",
    program: "effects",
    change: (ir) => {
      find(fn(ir, "ran").body, "run").value = intLiteral(ir, "one");
    },
    expected: [
      "validation/006 declarations[7].body.value: run needs an Effect value, but the expression has type int",
    ],
  },
  {
    name: "race of a value that is not an Effect",
    program: "effects",
    change: (ir) => {
      legacyRace(ir).left = intLiteral(ir, "one");
    },
    expected: [
      "validation/002 declarations[8].body.value: race needs two Effect values",
    ],
  },
  {
    name: "a log with a level that does not exist",
    program: "effects",
    change: (ir) => {
      Object.assign(find(fn(ir, "logged").body, "log"), { level: "loud" });
    },
    expected: [
      "validation/006 declarations[17].body.level: log needs a level of trace, debug, info, warn, error, fatal, recorded loud",
    ],
  },
  {
    name: "a log whose fields are not a record",
    program: "effects",
    change: (ir) => {
      const node = find(fn(ir, "logged").body, "log");
      node.fields = structuredClone(node.message);
    },
    expected: [
      "validation/002 declarations[17].body.fields: log needs a record of fields, found type:m#Text",
    ],
  },
  {
    name: "a log field that is not data",
    program: "effects",
    change: (ir) => {
      const record = find(fn(ir, "logged").body, "record");
      record.type = illegal({
        kind: "record",
        fields: [{
          name: "n",
          type: {
            kind: "function",
            parameters: [],
            result: INT,
            execution: "pure",
            effects: { failures: [], requirements: [] },
          },
          optional: false,
        }],
      });
    },
    expected: [
      "validation/002 declarations[17].body.fields: log field n must be data, found () => int [pure]",
      "validation/002 declarations[17].body.fields.fields[0].value: the value of n has type int, which does not fit () => int [pure]",
    ],
  },
  {
    name: "a race of Effects with unrelated success types",
    program: "effects",
    change: (ir) => {
      const right = find(legacyRace(ir).right, "defer");
      const job = find(right, "closure");
      Object.assign(job.body, { type: STRING, value: illegal("s") });
      closureType(job).result = STRING;
      Object.assign(right.type, { result: STRING });
    },
    expected: [
      "validation/002 declarations[8].body.value: race needs compatible success types",
    ],
  },
  // ---------------------------------------------------------------- layer.ts
  {
    name: "a layer of a service that is not declared",
    program: "effects",
    change: (ir) => {
      find(constant(ir, "clockLive").value, "layer").service = illegal(
        "service:m#Nope",
      );
    },
    expected: [
      "validation/006 declarations[9].value: layer needs a declared service and inline zero-argument callback",
    ],
  },
  {
    name: "a layer record with fewer fields than the service methods",
    program: "effects",
    change: (ir) => {
      const result = closureType(
        find(constant(ir, "clockLive").value, "closure"),
      ).result;
      assert(result.kind === "record");
      result.fields = [];
    },
    expected: [
      "validation/002 declarations[9].value.acquire.body: the body type { now: () => type:m#Int [effect] } does not fit the closure result {}",
      "validation/002 declarations[9].value.acquire: layer must return exactly the service methods",
    ],
  },
  {
    name: "a layer method that does not fit its service contract",
    program: "effects",
    change: (ir) => {
      const result = closureType(
        find(constant(ir, "clockLive").value, "closure"),
      ).result;
      assert(result.kind === "record");
      result.fields[0].type = INT;
    },
    expected: [
      "validation/002 declarations[9].value.acquire.body: the body type { now: () => type:m#Int [effect] } does not fit the closure result { now: int }",
      "validation/002 declarations[9].value.acquire: layer method now does not fit its service contract",
    ],
  },
  {
    name: "a layer acquisition that requires a method it provides",
    program: "effects",
    change: (ir) => {
      find(constant(ir, "needy").value, "layer").service = illegal(
        "service:m#Tick",
      );
    },
    expected: [
      "validation/002 declarations[11].value.type: expected layer provides cap:m#Tick.now [effect], recorded layer provides cap:m#Clock.now [effect]",
      "validation/002 declarations[11].value: the initializer type layer provides cap:m#Tick.now [effect] does not fit the constant type layer provides cap:m#Clock.now [effect]",
      "validation/006 declarations[11].value: layer acquisition requires a method it provides",
    ],
  },
  {
    name: "mergeLayers of a value that is not a Layer",
    program: "effects",
    change: (ir) => {
      find(constant(ir, "both").value, "merge-layers").left = intLiteral(
        ir,
        "one",
      );
    },
    expected: [
      "validation/002 declarations[12].value: mergeLayers needs two Layer values",
    ],
  },
  // ---------------------------------------------------------------- families
  {
    name: "a getRef over a value that is not a Ref",
    program: "families",
    change: (ir) => {
      find(fn(ir, "read").body, "get-ref").ref = intLiteral(ir, "word");
    },
    expected: [
      "validation/002 declarations[4].body: get-ref needs a Ref value",
    ],
  },
  {
    name: "a setRef of a value that does not fit the Ref element",
    program: "families",
    change: (ir) => {
      find(fn(ir, "write").body, "set-ref").value = intLiteral(ir, "word");
    },
    expected: [
      "validation/002 declarations[5].body.value: the new value must fit the Ref element",
    ],
  },
  {
    name: "an updateRef whose callback is not a function",
    program: "families",
    change: (ir) => {
      find(fn(ir, "update").body, "update-ref").transform = intLiteral(
        ir,
        "word",
      );
    },
    expected: [
      "validation/004 declarations[6].body.transform: updateRef needs an element-to-element callback",
    ],
  },
  {
    name: "a schemaDecode over a value that is not a Schema",
    program: "families",
    change: (ir) => {
      find(fn(ir, "decodeInt").body, "schema-decode").schema = intLiteral(
        ir,
        "word",
      );
    },
    expected: [
      "validation/002 declarations[7].body: schema runner needs an ordinary Schema value",
    ],
  },
  {
    name: "a takeSink count that is not a positive integer",
    program: "streams",
    change: (ir) => {
      Object.assign(constant(ir, "taken").value, { count: 0 });
    },
    expected: [
      "validation/006 declarations[2].value: takeSink needs a positive safe integer count",
    ],
  },
  {
    name: "a bufferStream capacity that is not a positive integer",
    program: "streams",
    change: (ir) => {
      Object.assign(find(fn(ir, "buffered").body, "buffer-stream"), {
        capacity: 0,
      });
    },
    expected: [
      "validation/006 declarations[3].body: bufferStream capacity must be a positive safe integer",
    ],
  },
  {
    name: "a mapEffect concurrency that is not a positive integer",
    program: "streams",
    change: (ir) => {
      Object.assign(find(fn(ir, "mapped").body, "map-effect"), {
        concurrency: 0,
      });
    },
    expected: [
      "validation/006 declarations[4].body.concurrency: mapEffect concurrency must be a positive safe integer or unbounded",
    ],
  },
  {
    name: "a traverse concurrency that is not a positive integer",
    program: "effects",
    change: (ir) => {
      const call = find(fn(ir, "traversed").body, "call");
      Object.assign(find(call.arguments[2], "literal"), { value: 0 });
    },
    expected: [
      "validation/006 declarations[14].body.arguments[2]: traverse needs a positive safe integer or unbounded concurrency literal",
    ],
  },
  {
    name: "an all concurrency that is not a positive integer",
    program: "effects",
    change: (ir) => {
      const call = find(fn(ir, "gathered").body, "call");
      Object.assign(find(call.arguments[1], "literal"), { value: 0 });
    },
    expected: [
      "validation/006 declarations[15].body.arguments[1]: all needs a positive safe integer or unbounded concurrency literal",
    ],
  },
  {
    name: "an IR format that is not the current one",
    program: "streams",
    change: (ir) => {
      Object.assign(ir, { format: "other-ir", version: 9 });
    },
    expected: [
      "validation/008 format: expected the format light-functional-ir version 17, recorded other-ir version 9",
    ],
  },
  {
    name: "a span with a fractional offset",
    program: "streams",
    change: (ir) => {
      Object.assign(fn(ir, "buffered").span, { start: 1.5 });
    },
    expected: [
      "validation/008 declarations[3].span: a span has integer offsets",
    ],
  },
  // ---------------------------------------------------------------- serialization.ts
  {
    name: "a span that starts before the source",
    program: "streams",
    change: (ir) => {
      Object.assign(fn(ir, "buffered").span, { start: -1 });
    },
    expected: [
      "validation/008 declarations[3].span: a span needs 0 <= start <= end, recorded -1..189",
    ],
  },
  {
    name: "a span that ends before it starts",
    program: "streams",
    change: (ir) => {
      Object.assign(fn(ir, "buffered").span, { start: 5, end: 4 });
    },
    expected: [
      "validation/008 declarations[3].span: a span needs 0 <= start <= end, recorded 5..4",
    ],
  },
  {
    name: "a span in a source that the module does not list",
    program: "streams",
    change: (ir) => {
      Object.assign(fn(ir, "buffered").span, { source: "other.eff" });
    },
    expected: [
      "validation/008 declarations[3].span: the source other.eff is not listed in the sources of the module",
    ],
  },
  {
    name: "a span in a listed source without a supplied text",
    program: "streams",
    change: (ir) => {
      ir.sources.push("other.eff");
      Object.assign(fn(ir, "buffered").span, { source: "other.eff" });
    },
    expected: [
      "validation/008 sources[1]: the source other.eff is not among the supplied source texts",
      "validation/008 declarations[3].span: the source other.eff is not among the supplied source texts",
    ],
  },
  {
    name: "a span that ends after the source text",
    program: "streams",
    change: (ir) => {
      Object.assign(fn(ir, "buffered").span, { end: 100000 });
    },
    expected: [
      "validation/008 declarations[3].span: the span 97..100000 ends after the end of m.eff, which has 299 code units",
    ],
  },
  {
    name: "an export that the module does not declare",
    program: "core",
    change: (ir) => {
      ir.exports = [illegal("value:m#missing")];
    },
    expected: [
      "validation/001 exports[0]: the export value:m#missing is not declared in this module",
    ],
  },
  {
    name: "a Layer of a method that no service declares",
    program: "effects",
    change: (ir) => {
      const type = constant(ir, "clockLive").type;
      assert(type.kind === "layer");
      type.provides = [illegal("cap:m#Clock.missing")];
    },
    expected: [
      "validation/001 declarations[9].type.provides[0]: the provided capability cap:m#Clock.missing is not a declared service method",
      "validation/002 declarations[9].value: the initializer type layer provides cap:m#Clock.now [effect] does not fit the constant type layer provides cap:m#Clock.missing [effect]",
      "validation/002 declarations[12].value.type: expected layer provides cap:m#Clock.missing | cap:m#Log.write [effect], recorded layer provides cap:m#Clock.now | cap:m#Log.write [effect]",
      "validation/002 declarations[12].value: the initializer type layer provides cap:m#Clock.missing | cap:m#Log.write [effect] does not fit the constant type layer provides cap:m#Clock.now | cap:m#Log.write [effect]",
      "validation/002 declarations[12].value.left.type: expected layer provides cap:m#Clock.missing [effect], recorded layer provides cap:m#Clock.now [effect]",
    ],
  },
  {
    name: "mergeLayers of two layers that provide one service",
    program: "effects",
    change: (ir) => {
      const merge = find(constant(ir, "both").value, "merge-layers");
      merge.right = structuredClone(merge.left);
    },
    expected: [
      "validation/002 declarations[12].value.type: expected layer provides cap:m#Clock.now [effect], recorded layer provides cap:m#Clock.now | cap:m#Log.write [effect]",
      "validation/002 declarations[12].value: the initializer type layer provides cap:m#Clock.now [effect] does not fit the constant type layer provides cap:m#Clock.now | cap:m#Log.write [effect]",
      "validation/006 declarations[12].value: mergeLayers cannot provide one service twice",
    ],
  },
  {
    name: "a span without an end offset",
    program: "core",
    change: (ir) => {
      fn(ir, "inc").span = illegal({ source: "m.eff", start: 0 });
    },
    expected: [
      "validation/008 declarations[10].span: a span has a source and two offsets",
    ],
  },
];

for (const row of ROWS) {
  Deno.test(`rejection: ${row.name}`, () => {
    const ir = baseOf(row.program);
    row.change(ir);
    const program: Program = PROGRAMS[row.program];
    const actual = validateModule(
      ir as ModuleIR,
      new Map(Object.entries(program.files)),
    ).map((d) => `${d.code} ${d.message}`);
    assertEquals(actual, row.expected);
  });
}

function mut<T>(value: T): Mutable<T> {
  return value as Mutable<T>;
}

function lowerFiles(
  files: Readonly<Record<string, string>>,
  entry = "m.eff",
  moduleName = "m",
): { readonly ir: ForgedIR; readonly sources: Map<string, string> } {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    [entry],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value).get(moduleName);
  assert(lowered?.ok === true, JSON.stringify(lowered));
  const sources = new Map<string, string>(Object.entries(files));
  assertEquals(validateModule(lowered.value, sources), []);
  return {
    ir: structuredClone(lowered.value) as unknown as ForgedIR,
    sources,
  };
}

function lowerSource(
  source: string,
): { readonly ir: ForgedIR; readonly sources: Map<string, string> } {
  return lowerFiles({ "m.eff": source });
}

function messages(
  ir: ForgedIR,
  sources: ReadonlyMap<string, string>,
): string[] {
  return validateModule(ir as unknown as ModuleIR, sources).map(
    (d) => `${d.code} ${d.message}`,
  );
}

function fnDecl(ir: ForgedIR, name: string): Mutable<FunctionDecl> {
  const found = ir.declarations.find(
    (d): d is Mutable<FunctionDecl> => d.kind === "function" && d.name === name,
  );
  assert(found !== undefined, name);
  return found;
}

function typeDecl(ir: ForgedIR, name: string): Mutable<TypeDecl> {
  const found = ir.declarations.find(
    (d): d is Mutable<TypeDecl> => d.kind === "type" && d.name === name,
  );
  assert(found !== undefined, name);
  return found;
}

const NUMBER: Type = { kind: "primitive", name: "number" };
const BOOLEAN: Type = { kind: "primitive", name: "boolean" };
const UNIT: Type = { kind: "primitive", name: "unit" };
const NEVER: Type = { kind: "primitive", name: "never" };

// ------------------------------------------------------------------ 1. match

const MATCH_SOURCE = `type Int = int
type Text = string
type Flag = boolean
type Mode = "a" | "b"
tagged type Circle = { r: Int }
tagged type Square = { s: Int }
type Shape = Circle | Square
type Tagged = { kind: "a", tag: "x", v: Int } | { kind: "b", tag: "y", v: Int }
type OpenTagged = { kind: Text, v: Int } | { kind: "a", v: Int }
type Raw = unknown
type IntOrText = Int | Text
type DurOrText = Duration | Text

const opt = (o: Option<Int>): Int => match o { Some(v) => v, None => 0 }
const bool = (b: Flag): Int => match b { true => 1, _ => 0 }
const lit = (m: Mode): Int => match m { "a" => 1, "b" => 2 }
const nom = (s: Shape): Int => match s { Circle(c) => c.r, Square(q) => q.s }
const tagged = (t: Tagged): Int => match t { { kind: "a", ...a } => a.v, { kind: "b", ...b } => b.v }
const openTagged = (t: OpenTagged): Int => match t { { kind: "a", ...a } => a.v, _ => 0 }
const openInt = (n: Int): Int => match n { 0 => 1, _ => 2 }
const dur = (d: Duration): Int => match d { 5ms => 1, _ => 2 }
const inst = (t: Instant): Int => match t { _ => 1 }
`;

Deno.test("match: empty arms list is rejected", () => {
  const { ir, sources } = lowerSource(MATCH_SOURCE);
  const body = fnDecl(ir, "opt").body;
  assert(body.kind === "match");
  body.arms = [];
  const found = messages(ir, sources);
  assert(
    found.some((m) =>
      m.includes("validation/002") &&
      m.includes("a match must have at least one arm")
    ),
    JSON.stringify(found),
  );
});

Deno.test("match: non-exhaustive matches are rejected across every domain", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["opt", "needs None"],
    ["bool", "needs false"],
    ["lit", 'needs "b"'],
    ["nom", "needs type:m#Square"],
    ["tagged", 'needs { kind: "b" }'],
    ["openTagged", "needs _"],
    ["openInt", "needs _"],
    ["dur", "needs _"],
  ];
  for (const [name, expected] of cases) {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, name).body;
    assert(body.kind === "match", name);
    body.arms.pop();
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") && m.includes("not exhaustive") &&
        m.includes(expected)
      ),
      `${name}: ${JSON.stringify(found)}`,
    );
  }

  // Also test missing `Some` on Option and missing `null` on nullable (only `_` absent).
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "opt").body;
    assert(body.kind === "match");
    body.arms.shift();
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") && m.includes("needs Some")
      ),
      JSON.stringify(found),
    );
  }

  // Instant without wildcard (only a non-covering empty/forged arm).
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "inst").body;
    assert(body.kind === "match");
    const span = body.arms[0].pattern.span;
    body.arms = [{
      pattern: { kind: "literal", value: 1, span },
      body: structuredClone(body.arms[0].body),
    }];
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("the literal 1 does not belong")
      ),
      JSON.stringify(found),
    );
  }
});

Deno.test("match: unreachable and duplicate arms are rejected", () => {
  // Arm after wildcard: `_ => 2, 0 => 1`.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "openInt").body;
    assert(body.kind === "match");
    body.arms.reverse();
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") && m.includes("earlier wildcard arm")
      ),
      JSON.stringify(found),
    );
  }

  // Duplicate `Some` (with distinct local binding id so duplicate-local doesn't mask it).
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "opt").body;
    assert(body.kind === "match");
    const dup = structuredClone(body.arms[0]);
    assert(dup.pattern.kind === "some");
    dup.pattern.binding.id = "local:m#opt/v2";
    dup.body = structuredClone(body.arms[1].body);
    body.arms.splice(1, 0, dup);
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("earlier arm matches the same value")
      ),
      JSON.stringify(found),
    );
  }

  // Duplicate `None`.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "opt").body;
    assert(body.kind === "match");
    body.arms.push(structuredClone(body.arms[1]));
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("earlier arm matches the same value")
      ),
      JSON.stringify(found),
    );
  }

  // Duplicate literal, duration, nominal, and tag arms.
  for (const name of ["openInt", "dur", "nom", "tagged"]) {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, name).body;
    assert(body.kind === "match", name);
    const dup = structuredClone(body.arms[0]);
    if (
      dup.pattern.kind === "nominal" || dup.pattern.kind === "error" ||
      dup.pattern.kind === "some"
    ) {
      dup.pattern.binding.id = `local:m#${name}/dup`;
      dup.body = {
        ...structuredClone(
          fnDecl(ir, "opt").body.kind === "match"
            ? fnDecl(ir, "opt").body
            : body,
        ),
        kind: "literal",
        value: 0,
        type: INT,
        execution: "pure",
        effects: { failures: [], requirements: [] },
        span: dup.body.span,
      };
    } else if (dup.pattern.kind === "tag" && dup.pattern.binding !== null) {
      dup.pattern.binding.id = `local:m#${name}/dup`;
      dup.body = {
        kind: "literal",
        value: 0,
        type: INT,
        execution: "pure",
        effects: { failures: [], requirements: [] },
        span: dup.body.span,
      };
    }
    body.arms.splice(1, 0, dup);
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("earlier arm matches the same value")
      ),
      `${name}: ${JSON.stringify(found)}`,
    );
  }

  // Redundant wildcard after exhaustive arms (`Some`, `None`, `_`).
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "opt").body;
    assert(body.kind === "match");
    body.arms.push({
      pattern: { kind: "wildcard", span: body.arms[1].pattern.span },
      body: structuredClone(body.arms[1].body),
    });
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("earlier arms already cover every value")
      ),
      JSON.stringify(found),
    );
  }
});

Deno.test("match: mixed tag discriminator fields and non-string tag values are rejected", () => {
  // Mixed discriminator field names (`kind` then `tag`).
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "tagged").body;
    assert(body.kind === "match");
    assert(body.arms[1].pattern.kind === "tag");
    body.arms[1].pattern.field = "tag";
    body.arms[1].pattern.value = "y";
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("every arm must use the same discriminator field")
      ),
      JSON.stringify(found),
    );
  }

  // Non-string tag value.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "tagged").body;
    assert(body.kind === "match");
    assert(body.arms[0].pattern.kind === "tag");
    body.arms[0].pattern.value = illegal(42);
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("a tag pattern value must be a string")
      ),
      JSON.stringify(found),
    );
  }
});

Deno.test("match: unsupported subjects and literal/duration patterns on unknown or mixed unions are rejected", () => {
  // Wildcard-only match on `unknown` is rejected on subject.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const fn = fnDecl(ir, "inst");
    const raw: Type = { kind: "named", id: "type:m#Raw" };
    fn.parameters[0].type = raw;
    fn.type.parameters[0] = raw;
    assert(fn.body.kind === "match");
    fn.body.subject.type = raw;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("a match cannot take a value of type type:m#Raw")
      ),
      JSON.stringify(found),
    );
  }

  // Literal pattern on `unknown` is rejected.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const fn = fnDecl(ir, "openInt");
    const raw: Type = { kind: "named", id: "type:m#Raw" };
    fn.parameters[0].type = raw;
    fn.type.parameters[0] = raw;
    assert(fn.body.kind === "match");
    fn.body.subject.type = raw;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes(
          "the literal 0 does not belong to the subject of type type:m#Raw",
        )
      ),
      JSON.stringify(found),
    );
  }

  // Literal pattern on unsupported mixed union `Int | Text` is rejected.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const fn = fnDecl(ir, "openInt");
    const mixed: Type = { kind: "named", id: "type:m#IntOrText" };
    fn.parameters[0].type = mixed;
    fn.type.parameters[0] = mixed;
    assert(fn.body.kind === "match");
    fn.body.subject.type = mixed;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("the literal 0 does not belong")
      ),
      JSON.stringify(found),
    );
  }

  // Duration pattern on unsupported mixed union `Duration | Text` is rejected.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const fn = fnDecl(ir, "dur");
    const mixed: Type = { kind: "named", id: "type:m#DurOrText" };
    fn.parameters[0].type = mixed;
    fn.type.parameters[0] = mixed;
    assert(fn.body.kind === "match");
    fn.body.subject.type = mixed;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("the duration 5ms does not belong")
      ),
      JSON.stringify(found),
    );
  }
});

// ------------------------------------------------------------------ 2. structural same()

Deno.test("same(): rejects swapped nominal/base fields and checks all type kinds structurally", () => {
  const idA: Type = { kind: "named", id: "type:m#A" };
  const idB: Type = { kind: "named", id: "type:m#B" };
  const aliasInt: Type = { kind: "named", id: "type:m#AliasInt" };
  const aliasUnion: Type = { kind: "named", id: "type:m#AB" };
  const rec1: Type = { kind: "named", id: "type:m#Rec1" };
  const rec2: Type = { kind: "named", id: "type:m#Rec2" };
  const loop: Type = { kind: "named", id: "type:m#Loop" };

  const env: TypeEnv = {
    module: "m",
    aliases: new Map<string, Type>([
      ["type:m#A", INT],
      ["type:m#B", INT],
      ["type:m#AliasInt", INT],
      ["type:m#AB", { kind: "union", members: [idA, idB] }],
      [
        "type:m#Rec1",
        {
          kind: "record",
          fields: [{
            name: "kids",
            type: { kind: "array", element: rec1 },
            optional: false,
          }],
        },
      ],
      [
        "type:m#Rec2",
        {
          kind: "record",
          fields: [{
            name: "kids",
            type: { kind: "array", element: rec2 },
            optional: false,
          }],
        },
      ],
      ["type:m#Loop", loop],
    ]),
    identities: new Set(["type:m#A", "type:m#B"]),
    taggedRecords: new Map(),
    errors: new Map<string, readonly Field[]>(),
    sealed: new Set<string>(),
    secret: new Set<string>(),
  };

  const recXY = (x: Type, y: Type): Type => ({
    kind: "record",
    fields: [
      { name: "x", type: x, optional: false },
      { name: "y", type: y, optional: false },
    ],
  });

  // The exact swapped-field blind spot: `{ x: A, y: int }` vs `{ x: int, y: A }`.
  assertEquals(same(env, recXY(idA, INT), recXY(INT, idA)), false);
  assertEquals(same(env, recXY(idA, INT), recXY(idA, aliasInt)), true);
  assertEquals(
    same(env, recXY(idA, INT), {
      kind: "record",
      fields: [
        { name: "y", type: INT, optional: false },
        { name: "x", type: idA, optional: false },
      ],
    }),
    true,
  );
  assertEquals(same(env, idA, INT), false);
  assertEquals(same(env, aliasInt, INT), true);
  assertEquals(same(env, idA, idB), false);

  // Order-independent & flattened unions without identity adoption.
  assertEquals(
    same(
      env,
      { kind: "union", members: [aliasUnion, STRING] },
      { kind: "union", members: [STRING, idB, idA] },
    ),
    true,
  );
  assertEquals(
    same(
      env,
      { kind: "union", members: [idA, INT] },
      INT,
    ),
    false,
  );
  assertEquals(
    same(env, { kind: "union", members: [idA, idA] }, idA),
    true,
  );

  // Tuples, arrays, options, refs, effects, streams, sinks, functions, Layers.
  assertEquals(
    same(env, { kind: "tuple", elements: [idA, INT] }, {
      kind: "tuple",
      elements: [INT, idA],
    }),
    false,
  );
  assertEquals(
    same(env, { kind: "tuple", elements: [idA, INT] }, {
      kind: "tuple",
      elements: [idA, aliasInt],
    }),
    true,
  );
  assertEquals(
    same(env, { kind: "array", element: idA }, { kind: "array", element: INT }),
    false,
  );
  assertEquals(
    same(env, { kind: "option", element: idA }, {
      kind: "option",
      element: INT,
    }),
    false,
  );
  assertEquals(
    same(env, { kind: "ref", element: idA }, { kind: "ref", element: INT }),
    false,
  );
  assertEquals(
    same(
      env,
      {
        kind: "effect",
        result: idA,
        effects: { failures: [], requirements: [] },
      },
      {
        kind: "effect",
        result: INT,
        effects: { failures: [], requirements: [] },
      },
    ),
    false,
  );
  assertEquals(
    same(
      env,
      {
        kind: "stream",
        element: idA,
        effects: { failures: [], requirements: [] },
      },
      {
        kind: "stream",
        element: INT,
        effects: { failures: [], requirements: [] },
      },
    ),
    false,
  );
  assertEquals(
    same(
      env,
      {
        kind: "sink",
        input: idA,
        result: BOOLEAN,
        effects: { failures: [], requirements: [] },
      },
      {
        kind: "sink",
        input: idA,
        result: BOOLEAN,
        leftover: NEVER,
        effects: { failures: [], requirements: [] },
      },
    ),
    true,
  );
  assertEquals(
    same(
      env,
      {
        kind: "sink",
        input: idA,
        result: BOOLEAN,
        effects: { failures: [], requirements: [] },
      },
      {
        kind: "sink",
        input: INT,
        result: BOOLEAN,
        effects: { failures: [], requirements: [] },
      },
    ),
    false,
  );
  assertEquals(
    same(
      env,
      {
        kind: "function",
        execution: "pure",
        parameters: [idA],
        result: INT,
        effects: { failures: [], requirements: [] },
      },
      {
        kind: "function",
        execution: "pure",
        parameters: [INT],
        result: idA,
        effects: { failures: [], requirements: [] },
      },
    ),
    false,
  );
  assertEquals(
    same(
      env,
      {
        kind: "layer",
        provides: ["cap:m#S.a"],
        acquisition: {
          execution: "effect",
          effects: { failures: [], requirements: [] },
        },
      },
      {
        kind: "layer",
        provides: ["cap:m#S.a"],
        acquisition: {
          execution: "pure",
          effects: { failures: [], requirements: [] },
        },
      },
    ),
    false,
  );

  // Recursive aliases terminate cleanly.
  assertEquals(same(env, rec1, rec1), true);
  assertEquals(same(env, rec1, rec2), false);
  assertEquals(same(env, loop, loop), true);
  assertEquals(same(env, loop, INT), false);
});

Deno.test("same(): forged IR with swapped nominal/base record fields is rejected by validateModule", () => {
  const { ir, sources } = lowerSource(`type A = int
type Pair = { x: A, y: int }
const id = (p: Pair): Pair => p
`);
  const fn = fnDecl(ir, "id");
  const swapped: Type = {
    kind: "record",
    fields: [
      { name: "x", type: INT, optional: false },
      { name: "y", type: { kind: "named", id: "type:m#A" }, optional: false },
    ],
  };
  fn.parameters[0].type = {
    kind: "record",
    fields: [
      { name: "x", type: { kind: "named", id: "type:m#A" }, optional: false },
      { name: "y", type: INT, optional: false },
    ],
  };
  fn.type.parameters[0] = mut(swapped);
  const found = messages(ir, sources);
  assert(
    found.some((m) =>
      m.includes("validation/002") &&
      m.includes("declarations[2].type.parameters[0]")
    ),
    JSON.stringify(found),
  );
});

// ------------------------------------------------------------------ 4. hasIdentity

Deno.test("checkTypeDecl: rejects alias with identity body, and sealed/refined nominal without identity body", () => {
  // Transparent alias wrapping a record, array, or literal-only union
  const identityBodies: readonly Type[] = [
    { kind: "record", fields: [{ name: "a", type: INT, optional: false }] },
    { kind: "array", element: INT },
    {
      kind: "union",
      members: [
        { kind: "literal", value: "a" },
        { kind: "literal", value: "b" },
      ],
    },
  ];
  for (const body of identityBodies) {
    const { ir, sources } = lowerSource("type Int = int\ntype Alias = Int\n");
    const alias = typeDecl(ir, "Alias");
    assert(alias.definition.kind === "alias");
    alias.definition.type = mut(body);
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("a transparent alias cannot wrap a body with identity")
      ),
      JSON.stringify(found),
    );
  }

  // Sealed nominal wrapping a bare name or non-literal union
  for (
    const badBase of [
      { kind: "named" as const, id: "type:m#Int" as const },
      { kind: "union" as const, members: [INT, STRING] },
    ]
  ) {
    const { ir, sources } = lowerSource(
      "type Int = int\nsealed type Secret = int\n",
    );
    const secret = typeDecl(ir, "Secret");
    assert(secret.definition.kind === "nominal");
    secret.definition.base = badBase;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes(
          "a sealed, secret, or refined nominal definition needs a body with identity",
        )
      ),
      JSON.stringify(found),
    );
  }

  // Refined nominal wrapping a transparent union or secret base
  {
    const { ir, sources } = lowerSource(
      "type Choice = int | string\ntype Pos = int where (n) => n > 0\n",
    );
    const pos = typeDecl(ir, "Pos");
    assert(pos.definition.kind === "nominal");
    pos.definition.base = { kind: "named", id: "type:m#Choice" };
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes(
          "a sealed, secret, or refined nominal definition needs a body with identity",
        )
      ),
      JSON.stringify(found),
    );
  }

  // Refined nominal with unsatisfiable predicate
  {
    const { ir, sources } = lowerSource(
      "type Pos = int where (n) => n > 0\n",
    );
    const pos = typeDecl(ir, "Pos");
    pos.predicate = mut({
      kind: "and" as const,
      operands: [
        {
          kind: "difference" as const,
          left: { kind: "zero" as const },
          right: { kind: "input" as const },
          maximum: "-10",
        },
        {
          kind: "difference" as const,
          left: { kind: "input" as const },
          right: { kind: "zero" as const },
          maximum: "5",
        },
      ],
    });
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("the refinement predicate is unsatisfiable")
      ),
      JSON.stringify(found),
    );
  }
});

// ------------------------------------------------------------------ 5. guardedDataGroups

Deno.test("recursion_checks: rejects untagged nominal mutual cycles and non-data cycles in guardedDataGroups", () => {
  // Mutual recursion of two untagged nominals with no tagged record
  {
    const { ir } = lowerSource(
      "type A = { x: int }\ntype B = { y: int }\n",
    );
    const a = typeDecl(ir, "A");
    const b = typeDecl(ir, "B");
    a.definition = {
      kind: "nominal",
      base: {
        kind: "record",
        fields: [{
          name: "b",
          type: { kind: "named", id: "type:m#B" },
          optional: true,
        }],
      },
    };
    b.definition = {
      kind: "nominal",
      base: {
        kind: "record",
        fields: [{
          name: "a",
          type: { kind: "named", id: "type:m#A" },
          optional: true,
        }],
      },
    };
    const report = createReport();
    checkRecursion(
      { world: buildWorld(ir as unknown as ModuleIR), report },
      ir as unknown as ModuleIR,
    );
    assert(
      report.items().some((d) =>
        d.code === "validation/002" && d.message.includes("refers to itself")
      ),
      JSON.stringify(report.items()),
    );
  }

  // Non-data cycles (`Effect`, `unknown`, `unit`) inside a tagged recursive group
  const nonDataBodies: readonly Type[] = [
    {
      kind: "effect",
      result: { kind: "array", element: { kind: "named", id: "type:m#Node" } },
      effects: { failures: [], requirements: [] },
    },
    {
      kind: "union",
      members: [
        { kind: "array", element: { kind: "named", id: "type:m#Node" } },
        UNKNOWN,
      ],
    },
    {
      kind: "union",
      members: [
        { kind: "array", element: { kind: "named", id: "type:m#Node" } },
        UNIT,
      ],
    },
  ];
  for (const badBody of nonDataBodies) {
    const { ir } = lowerSource(`tagged type Leaf = { v: int }
tagged type Node = { left: Box }
type Box = Node[]
type Tree = Node | Leaf
`);
    typeDecl(ir, "Box").definition = { kind: "nominal", base: mut(badBody) };
    const report = createReport();
    checkRecursion(
      { world: buildWorld(ir as unknown as ModuleIR), report },
      ir as unknown as ModuleIR,
    );
    assert(
      report.items().some((d) =>
        d.code === "validation/002" && d.message.includes("refers to itself")
      ),
      JSON.stringify(report.items()),
    );
  }
});

// ------------------------------------------------------------------ 7. written.result & written booleans

Deno.test("checkFunction: validates written booleans and rejects widened result when written.result is false", () => {
  // Non-boolean written flags
  for (const key of ["result", "fails", "uses"] as const) {
    const { ir, sources } = lowerSource("const f = () => 1\n");
    fnDecl(ir, "f").written[key] = illegal("yes");
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/003") &&
        m.includes(`written.${key} must be a boolean`)
      ),
      `${key}: ${JSON.stringify(found)}`,
    );
  }

  // Forged widened `d.type.result` when `written.result === false`
  for (
    const forgedResult of [
      UNKNOWN,
      { kind: "union" as const, members: [INT, STRING] },
      NUMBER,
    ]
  ) {
    const { ir, sources } = lowerSource("const f = () => 1\n");
    fnDecl(ir, "f").type.result = forgedResult;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("an inferred result equals the widened body")
      ),
      JSON.stringify(found),
    );
  }

  // Valid inferred local functions covering all widened literal kinds pass cleanly
  const valid = lowerSource(`type Bool = boolean
const i = () => 1
const n = () => 1.5
const s = () => "hi"
const b = () => true
const u = (flag: Bool) => if (flag) { 1 } else { 1.5 }
`);
  assertEquals(messages(valid.ir, valid.sources), []);
});

// ------------------------------------------------------------------ 8. isNormalizedInteger "-0"

Deno.test("predicates: isNormalizedInteger rejects -0 and forged -0 predicate is rejected", () => {
  assertEquals(isNormalizedInteger("0"), true);
  assertEquals(isNormalizedInteger("-1"), true);
  assertEquals(isNormalizedInteger("42"), true);
  assertEquals(isNormalizedInteger("-0"), false);
  assertEquals(isNormalizedInteger("01"), false);
  assertEquals(isNormalizedInteger("-01"), false);
  assertEquals(isNormalizedInteger(""), false);

  // Forged `-0` in a declared refinement predicate
  {
    const { ir, sources } = lowerSource(
      "type NonNeg = int where (n) => n >= 0\n",
    );
    const decl = typeDecl(ir, "NonNeg");
    assert(
      decl.predicate !== undefined && decl.predicate.kind === "difference",
    );
    decl.predicate.maximum = "-0";
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") && m.includes("normalized integer")
      ),
      JSON.stringify(found),
    );
  }
});

// ------------------------------------------------------------------ 9. log fields record literal

Deno.test("log: rejects non-record-literal fields expression of record type", () => {
  const { ir, sources } = lowerSource(`type Int = int
type Text = string
type Fields = { n: Int }
const f = (msg: Text, fields: Fields): void ~> {
  const _keep = fields
  log(msg, { fields: { n: 1 } })
}
`);
  const [logExpr] = allExprs(ir as unknown as ModuleIR, "log");
  const ref = allExprs(ir as unknown as ModuleIR, "reference").find((r) =>
    r.type.kind === "named" && r.type.id === "type:m#Fields"
  );
  assert(ref !== undefined);
  (logExpr as unknown as { fields: Expr }).fields = structuredClone(ref);
  const found = messages(ir, sources);
  assert(
    found.some((m) =>
      m.includes("validation/002") &&
      m.includes("log needs a record literal of fields")
    ),
    JSON.stringify(found),
  );
});

// ------------------------------------------------------------------ 10. serialization sources & depth cap

Deno.test("serialization: rejects unsorted or duplicate ir.sources and caps deep nesting without stack overflow", () => {
  // Unsorted ir.sources
  {
    const { ir, sources } = lowerSource("type Int = int\n");
    sources.set("a.eff", "");
    ir.sources = ["m.eff", "a.eff"];
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/008") &&
        m.includes("sources must be sorted and unique")
      ),
      JSON.stringify(found),
    );
  }

  // Duplicate ir.sources
  {
    const { ir, sources } = lowerSource("type Int = int\n");
    ir.sources = ["m.eff", "m.eff"];
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/008") &&
        m.includes("sources must be sorted and unique")
      ),
      JSON.stringify(found),
    );
  }

  // Deeply nested forged IR (> 2048 levels) reports validation/008 instead of RangeError
  {
    const { ir, sources } = lowerSource("type Int = int\n");
    let deep: Type = INT;
    for (let i = 0; i < 2100; i++) {
      deep = { kind: "array", element: deep };
    }
    const decl = typeDecl(ir, "Int");
    assert(decl.definition.kind === "nominal");
    decl.definition.base = mut(deep);
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/008") &&
        m.includes("IR nesting exceeds 2048 levels")
      ),
      JSON.stringify(found),
    );
  }
});

// ------------------------------------------------------------------ 11. Wave B parse, boundary builtins, and predicateMessage rejections

Deno.test("parse: rejects non-nominal target, foreign sealed, missing lifecycle witness, and mismatched input", () => {
  // Non-nominal target (transparent alias)
  {
    const { ir, sources } = lowerSource(`type Int = int
type Text = string
type Port = int where (p) => p >= 1
type Alias = Port | Text
const f = (n: Int): Option<Port> => parse<Port>(n)
`);
    const [p] = allExprs(ir as unknown as ModuleIR, "parse");
    (p as unknown as { target: string }).target = "type:m#Alias";
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("parse target type:m#Alias must be a data-only nominal type")
      ),
      JSON.stringify(found),
    );
  }

  // Foreign sealed target
  {
    const { ir, sources } = lowerFiles({
      "a.eff": "export sealed type SecretPort = int where (p) => p >= 1\n",
      "m.eff": `import { SecretPort } from "./a.eff"
type Int = int
type LocalPort = int where (p) => p >= 1
export const keep = (p: SecretPort): SecretPort => p
const f = (n: Int): Option<LocalPort> => parse<LocalPort>(n)
`,
    });
    const [p] = allExprs(ir as unknown as ModuleIR, "parse");
    (p as unknown as { target: string }).target = "type:a#SecretPort";
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes(
          "cannot parse into the foreign sealed type type:a#SecretPort",
        )
      ),
      JSON.stringify(found),
    );
  }

  // Missing lifecycle predecessor witness
  {
    const { ir, sources } = lowerSource(`type Int = int
tagged type Draft = { id: Int }
tagged type Paid = { id: Int } where (r) => r.id > 0
lifecycle Order {
  initial Draft
  Draft -> Paid
  terminal Paid
}
const f = (d: Draft): Option<Paid> => parse<Paid>({ id: d.id })
`);
    const func = fn(ir, "f");
    func.parameters = [];
    func.type.parameters = [];
    const [p] = allExprs(ir as unknown as ModuleIR, "parse");
    const rec = (p as unknown as { value: Mutable<Expr> }).value;
    assert(rec.kind === "record");
    rec.fields[0].value = mut({
      kind: "literal",
      value: 1,
      type: INT,
      execution: "pure",
      effects: { failures: [], requirements: [] },
      span: rec.fields[0].value.span,
    });
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes(
          "parsing into lifecycle state type:m#Paid requires a declared predecessor state in scope",
        )
      ),
      JSON.stringify(found),
    );
  }

  // Value type does not fit peeled input type
  {
    const { ir, sources } = lowerSource(`type Int = int
type Port = int where (p) => p >= 1
const f = (n: Int): Option<Port> => parse<Port>(n)
`);
    const [p] = allExprs(ir as unknown as ModuleIR, "parse");
    (p as unknown as { value: Expr }).value = {
      kind: "literal",
      value: "bad",
      type: STRING,
      execution: "pure",
      effects: { failures: [], requirements: [] },
      span: p.value.span,
    };
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("parse value of type") &&
        m.includes("does not fit")
      ),
      JSON.stringify(found),
    );
  }
});

Deno.test("Wave B forged IR: schema-decode allErrors, predicateMessage, and first/last/reduce1/filterMap shapes", () => {
  // Forged non-boolean allErrors on schema-decode
  {
    const { ir, sources } = lowerSource(`type Port = int where (p) => p >= 1
const s: Schema<Port> = schema()
const f = (raw: unknown): Port fails SchemaError ~> schemaDecode(s, raw, { errors: "all" })
`);
    const [dec] = allExprs(ir as unknown as ModuleIR, "schema-decode");
    (dec as unknown as { allErrors: unknown }).allErrors = "yes";
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("schemaDecode allErrors must be true when present")
      ),
      JSON.stringify(found),
    );
  }

  // Forged predicateMessage on unrefined type
  {
    const { ir, sources } = lowerSource("type Plain = int\n");
    const decl = typeDecl(ir, "Plain");
    (decl as unknown as { predicateMessage: string }).predicateMessage = "nope";
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes(
          "a predicateMessage requires a non-empty string on a refined type",
        )
      ),
      JSON.stringify(found),
    );
  }

  // Forged first builtin import shapes (non-array parameter and wrong result)
  {
    const { ir, sources } = lowerSource(`type Int = int
const f = (): Int => first([1, 2])
`);
    const prelude = preludeImport(ir);
    const firstImport = prelude.values.find((v) =>
      v.id.includes("$builtin/first/")
    );
    assert(firstImport !== undefined && firstImport.type.kind === "function");
    firstImport.type.parameters = [INT];
    const foundParam = messages(ir, sources);
    assert(
      foundParam.some((m) =>
        m.includes("validation/002") && m.includes("takes one array parameter")
      ),
      JSON.stringify(foundParam),
    );
    firstImport.type.parameters = [{ kind: "array", element: INT }];
    firstImport.type.result = STRING;
    const foundResult = messages(ir, sources);
    assert(
      foundResult.some((m) =>
        m.includes("validation/002") &&
        m.includes("returns the array element type")
      ),
      JSON.stringify(foundResult),
    );
  }

  // Forged reduce1 builtin import shape (mismatched callback accumulator type)
  {
    const { ir, sources } = lowerSource(`type Int = int
const f = (): Int => reduce1([1, 2], (a: Int, b: Int): Int => a + b)
`);
    const prelude = preludeImport(ir);
    const reduceImport = prelude.values.find((v) =>
      v.id.includes("$builtin/reduce1/")
    );
    assert(reduceImport !== undefined && reduceImport.type.kind === "function");
    reduceImport.type.result = STRING;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("does not keep one element accumulator type")
      ),
      JSON.stringify(found),
    );
  }

  // Forged filterMap builtin import shape (non-Option callback result)
  {
    const { ir, sources } = lowerSource(`type Int = int
const f = (xs: Int[]): Int[] => filterMap(xs, (n: Int): Option<Int> => Some(n))
`);
    const prelude = preludeImport(ir);
    const fmImport = prelude.values.find((v) =>
      v.id.includes("$builtin/filterMap/")
    );
    assert(fmImport !== undefined && fmImport.type.kind === "function");
    fmImport.type.result = { kind: "array", element: STRING };
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("returns an array of the callback Option element")
      ),
      JSON.stringify(found),
    );
  }
});
