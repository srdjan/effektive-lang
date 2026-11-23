// Forged-IR tests for independent validator oracle hardening (CRU7 / §3.2).
// Exercises every rejection site added across match exhaustiveness/reachability/
// domain, structural `same()`, opaque fields, `hasIdentity`/`opaque: false`,
// `guardedDataGroups`, closure/function `borrows`, `written.result`, `"-0"`
// predicates, non-literal `log` fields, and serialization depth/sources.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import type {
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
import { createReport } from "../src/core/validate/report.ts";
import { checkRecursion } from "../src/core/validate/recursion_checks.ts";
import { same, type TypeEnv } from "../src/core/validate/typing.ts";
import { buildWorld } from "../src/core/validate/world_table.ts";
import { allExprs } from "./helpers.ts";

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type ForgedIR = Mutable<ModuleIR>;

function illegal(value: unknown): never {
  return value as never;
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

function findDecl(ir: ForgedIR, name: string): Mutable<Declaration> {
  const found = ir.declarations.find((d) => d.name === name);
  assert(found !== undefined, name);
  return found;
}

const INT: Type = { kind: "primitive", name: "int" };
const NUMBER: Type = { kind: "primitive", name: "number" };
const STRING: Type = { kind: "primitive", name: "string" };
const BOOLEAN: Type = { kind: "primitive", name: "boolean" };
const UNIT: Type = { kind: "primitive", name: "unit" };
const NEVER: Type = { kind: "primitive", name: "never" };
const UNKNOWN: Type = { kind: "primitive", name: "unknown" };

// ------------------------------------------------------------------ 1. match

const MATCH_SOURCE = `type Int = int
type Text = string
type Flag = boolean
type Mode = "a" | "b"
type MaybeInt = Int | null
type Circle = { r: Int }
type Square = { s: Int }
type Shape = Circle | Square
type Tagged = { kind: "a", tag: "x", v: Int } | { kind: "b", tag: "y", v: Int }
type OpenTagged = { kind: Text, v: Int } | { kind: "a", v: Int }
type Raw = unknown
type IntOrText = Int | Text
type DurOrText = Duration | Text

const opt = (o: Option<Int>): Int => match o { Some(v) => v, None => 0 }
const bool = (b: Flag): Int => match b { true => 1, false => 0 }
const lit = (m: Mode): Int => match m { "a" => 1, "b" => 2 }
const nom = (s: Shape): Int => match s { Circle(c) => c.r, Square(q) => q.s }
const nullable = (n: MaybeInt): Int => match n { null => 0, v => v }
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
    ["nullable", "needs _"],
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

  // Arm after `bind`: `null => 0, v => v, _ => 0`.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "nullable").body;
    assert(body.kind === "match");
    body.arms.push({
      pattern: { kind: "wildcard", span: body.arms[0].pattern.span },
      body: structuredClone(body.arms[0].body),
    });
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") && m.includes("earlier binding arm")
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
      dup.pattern.kind === "some" || dup.pattern.kind === "bind"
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

  // Non-null literal pattern inserted between `null` and `bind` on nullable union is rejected.
  {
    const { ir, sources } = lowerSource(MATCH_SOURCE);
    const body = fnDecl(ir, "nullable").body;
    assert(body.kind === "match");
    body.arms.splice(1, 0, {
      pattern: { kind: "literal", value: 1, span: body.arms[0].pattern.span },
      body: structuredClone(body.arms[0].body),
    });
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
    opaqueBases: new Map<string, Type>(),
    taggedRecords: new Map(),
    errors: new Map<string, readonly Field[]>(),
    opaque: new Set<string>(),
    sealed: new Set<string>(),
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

  // Tuples, arrays, options, refs, effects, streams, sinks, functions, providers.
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
        kind: "provider",
        provides: ["cap:m#S.a"],
        acquisition: {
          execution: "effect",
          effects: { failures: [], requirements: [] },
        },
      },
      {
        kind: "provider",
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

// ------------------------------------------------------------------ 3. containsOpaque

const OPAQUE_HOST = `export opaque type Handle
export type Text = string
export service Files {
  open(): Handle
  read(borrow handle: Handle): Text
  close(borrow handle: Handle): void
}
`;

const OPAQUE_MODULE = `import { Handle, Text, Files } from "host:files"
type Int = int
type Box = { count: Int }
type Empty = {}
type Union = Box | Empty
type Holder = { h: Handle }
error Failed = { code: Int }
type Fn = (x: Int) => Int
const readBorrowed = (borrow handle: Handle): Text with Files.read => Files.read(handle)
const useHandle = (): Text with Files.open | Files.read | Files.close =>
  using (handle = Files.open()) { readBorrowed(handle) } finally { Files.close(handle) }
`;

Deno.test("declaration_checks: tagged records and errors reject opaque fields (direct, wrapped, and aliased)", () => {
  const handle: Type = { kind: "named", id: "type:host#Handle" };
  const holder: Type = { kind: "named", id: "type:m#Holder" };
  const cases: readonly Type[] = [
    handle,
    { kind: "array", element: handle },
    { kind: "option", element: handle },
    holder,
  ];
  for (const target of ["Box", "Failed"]) {
    for (const badType of cases) {
      const { ir, sources } = lowerFiles({
        "effektive.json": JSON.stringify({
          host: { files: { interface: "./host.effi", module: "./host.ts" } },
        }),
        "host.effi": OPAQUE_HOST,
        "m.eff": OPAQUE_MODULE,
      });
      const decl = findDecl(ir, target);
      if (
        decl.kind === "type" && decl.definition.kind === "nominal" &&
        decl.definition.base.kind === "record"
      ) {
        decl.definition.base.fields[0].type = mut(badType);
      } else if (decl.kind === "error") {
        decl.fields[0].type = mut(badType);
      } else {
        assert(false, target);
      }
      const found = messages(ir, sources);
      assert(
        found.some((m) =>
          m.includes("validation/002") && m.includes("has an opaque type")
        ),
        `${target}: ${JSON.stringify(found)}`,
      );
    }
  }
});

// ------------------------------------------------------------------ 4. hasIdentity & opaque: false

Deno.test("checkTypeDecl: rejects opaque: false, alias with identity body, and sealed/refined nominal without identity body", () => {
  // opaque: false
  {
    const { ir, sources } = lowerSource("type Int = int\n");
    typeDecl(ir, "Int").opaque = false;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("opaque must be absent or true")
      ),
      JSON.stringify(found),
    );
  }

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
          "a sealed or refined nominal definition needs a body with identity",
        )
      ),
      JSON.stringify(found),
    );
  }

  // Refined nominal wrapping a bare name
  {
    const { ir, sources } = lowerSource(
      "type Int = int\ntype Pos = int where n => n > 0\n",
    );
    const pos = typeDecl(ir, "Pos");
    assert(pos.definition.kind === "nominal");
    pos.definition.base = { kind: "named", id: "type:m#Int" };
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes(
          "a sealed or refined nominal definition needs a body with identity",
        )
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
    const { ir } = lowerSource(`type Leaf = { v: int }
type Node = { left: Box }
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

// ------------------------------------------------------------------ 6. closure & FunctionType borrows

Deno.test("borrows: rejects non-boolean flags, non-opaque FunctionType borrow, and closure borrow flags", () => {
  // Non-boolean entry in FunctionType.borrows
  {
    const { ir, sources } = lowerFiles({
      "effektive.json": JSON.stringify({
        host: { files: { interface: "./host.effi", module: "./host.ts" } },
      }),
      "host.effi": OPAQUE_HOST,
      "m.eff": OPAQUE_MODULE,
    });
    const fnType = typeDecl(ir, "Fn");
    assert(
      fnType.definition.kind === "nominal" &&
        fnType.definition.base.kind === "function",
    );
    fnType.definition.base.borrows = illegal(["yes"]);
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/001") &&
        m.includes("borrow flags must match function parameters")
      ),
      JSON.stringify(found),
    );
  }

  // FunctionType.borrows[0] = true on a non-opaque parameter
  {
    const { ir, sources } = lowerFiles({
      "effektive.json": JSON.stringify({
        host: { files: { interface: "./host.effi", module: "./host.ts" } },
      }),
      "host.effi": OPAQUE_HOST,
      "m.eff": OPAQUE_MODULE,
    });
    const fnType = typeDecl(ir, "Fn");
    assert(
      fnType.definition.kind === "nominal" &&
        fnType.definition.base.kind === "function",
    );
    fnType.definition.base.borrows = [true];
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("a borrow parameter needs an opaque type")
      ),
      JSON.stringify(found),
    );
  }

  // Closure parameter with `borrow` property
  {
    const { ir, sources } = lowerSource(`type Int = int
const mapped = (): Int[] => map([1], (n) => n + 1)
`);
    const [closure] = allExprs(ir as unknown as ModuleIR, "closure");
    (closure.parameters[0] as unknown as { borrow: boolean }).borrow = true;
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("a closure cannot declare a borrow parameter")
      ),
      JSON.stringify(found),
    );
  }

  // Closure FunctionType with `borrows: [true]`
  {
    const { ir, sources } = lowerFiles({
      "effektive.json": JSON.stringify({
        host: { files: { interface: "./host.effi", module: "./host.ts" } },
      }),
      "host.effi": OPAQUE_HOST,
      "m.eff": `import { Handle, Text, Files } from "host:files"
const run = (): Text with Files.open | Files.read | Files.close =>
  using (h = Files.open()) { Files.read(h) } finally { Files.close(h) }
`,
    });
    const closures = allExprs(ir as unknown as ModuleIR, "closure");
    const useClosure = closures.find((c) => c.parameters.length === 1);
    assert(useClosure !== undefined && useClosure.type.kind === "function");
    (useClosure.type as unknown as { borrows: boolean[] }).borrows = [true];
    const found = messages(ir, sources);
    assert(
      found.some((m) =>
        m.includes("validation/002") &&
        m.includes("a closure cannot claim borrow parameters")
      ),
      JSON.stringify(found),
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
const z = () => null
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
      "type NonNeg = int where n => n >= 0\n",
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
const f = (msg: Text, fields: Fields): void => {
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
