import { assert, assertEquals } from "@std/assert";
import { Program } from "../src/core/frontend.ts";
import {
  checkModule,
  diagnosticsOf,
  emittedText,
  loweredModule,
} from "./helpers.ts";

function codesOf(source: string): string[] {
  return checkModule(source).diagnostics.map((d) => d.code);
}

// ------------------------------------------------------------------ B4

Deno.test("B4: while and void in NamePattern are rejected with syntax/007", () => {
  const header = "type Int = int\ntype MaybeInt = Int | null\n";
  const whileSource =
    `${header}const f = (x: MaybeInt): Int => match x { null => 0, while => 1 }\n`;
  const voidSource =
    `${header}const f = (x: MaybeInt): Int => match x { null => 0, void => 1 }\n`;
  assertEquals(codesOf(whileSource), ["syntax/007"]);
  assertEquals(codesOf(voidSource), ["syntax/007"]);
});

Deno.test("B4: RecordBinding allows while/void as field label with colon, rejects shorthand", () => {
  const okSingle = `type Int = int
export const f = (opts: { while: Int, void: Int }): Int => {
  const { while: cond, void: empty } = opts
  cond + empty
}
`;
  assertEquals(diagnosticsOf(okSingle), []);
  loweredModule(okSingle);
  assert(emittedText(okSingle).includes(".while"));

  const okMultiline = `type Int = int
export const f = (opts: { while: Int }): Int => {
  const {
    while
    : cond
  } = opts
  cond
}
`;
  assertEquals(diagnosticsOf(okMultiline), []);
  loweredModule(okMultiline);

  const shorthandWhile = `type Int = int
const f = (opts: { while: Int }): Int => {
  const { while } = opts
  1
}
`;
  assertEquals(codesOf(shorthandWhile), ["syntax/007"]);

  const shorthandVoid = `type Int = int
const f = (opts: { void: Int }): Int => {
  const { void } = opts
  1
}
`;
  assertEquals(codesOf(shorthandVoid), ["syntax/007"]);

  const renamedToWhile = `type Int = int
const f = (opts: { while: Int }): Int => {
  const { while: while } = opts
  1
}
`;
  assertEquals(codesOf(renamedToWhile), ["syntax/007"]);
});

// ------------------------------------------------------------------ B5

Deno.test("B5: TypeScript type-position keywords are rejected by TARGET_NAMES", () => {
  for (const name of ["as", "infer", "keyof", "readonly", "unique"]) {
    assertEquals(
      diagnosticsOf(`export type ${name} = int\n`),
      [`declaration/002 \`${name}\` is reserved because the generated TypeScript needs it`],
      name,
    );
  }
});

// ------------------------------------------------------------------ B20

Deno.test("B20: multi-line CtorPattern parses and checks cleanly", () => {
  const source = `type Int = int
export const f = (x: Option<Int>): Int => match x {
  Some(
    v
  ) => v,
  None => 0
}
`;
  assertEquals(diagnosticsOf(source), []);
  loweredModule(source);
});

Deno.test("B20: multi-line builtin typeWord < is allowed inside (), {}, [] and strict at top-level", () => {
  const insideContainers = `type Int = int
error Boom = {}
service Svc { ping(): Int }
type RecordHolder = {
  eff: Effect<
    Int,
    Boom
  >,
  effSplit: Effect
    <Int, Boom>,
  sc: Schema
    <Int>,
  sk: Sink
    <Int, Int, Boom, never, never>,
}
type TupleHolder = [
  Layer
    <Svc, Boom, never>,
]
export const f = (
  s: Stream
    <Int, Boom, Svc>,
): Int => 1
`;
  assertEquals(diagnosticsOf(insideContainers), []);

  const topLevelSig = `type Bad = Effect
  <int>
`;
  assert(codesOf(topLevelSig).includes("syntax/009"));
});

Deno.test("B20: parserSkipNl stops before service imports declaration", () => {
  const broken = `type Int = int
const x =
imports Svc from "./svc.eff"
export const y: Int = 1
`;
  const program = Program(undefined).update({
    set: {
      "effektive.json": "{}",
      "svc.eff": "type Int = int\nexport service Svc { ping(): Int }\n",
      "m.eff": broken,
    },
  });
  assert(program.ok);
  const mDiags = program.value.diagnostics.filter((d) =>
    d.span.source === "m.eff"
  );
  // `const x =` stops at the newline before `imports`, so `imports Svc` is still
  // parsed as a ServiceImport (not swallowed as an expression into `const x`).
  assertEquals(
    mDiags.map((d) => `${d.code} ${d.message}`),
    [
      "syntax/008 expected an expression, found end of line",
      "syntax/008 a service import must precede ordinary imports and declarations",
    ],
  );
});

Deno.test("B20: with and fails allow newline continuation before their name set", () => {
  const source = `type Int = int
error Err = {}
service Logger { log(n: Int): void }
service S {
  a(): Int
    fails
      Err
}
type Callback = () => Int
  fails
    Err
  with
    Logger.log
export const f = (): Int
  fails
    Err
  with
    Logger.log
  => {
    Logger.log(1)
    1
  }
`;
  assertEquals(diagnosticsOf(source), []);

  const effi = Program(undefined).update({
    set: {
      "effektive.json": "{}",
      "dep.eff": `type Int = int
export error Err = {}
export service Logger { log(): void }
export service S { op(): Int fails Err }
`,
      "host.effi": `import { Err, Logger, S } from "./dep.eff"
export provider P provides S
  fails
    Err
  with
    Logger.log
`,
    },
  });
  assert(effi.ok);
  assertEquals(effi.value.diagnostics, []);
});

Deno.test("B20: finally and using share binder scopes appropriately", () => {
  const header = `type Int = int
service Logger { log(): void }
service Jobs { open(): { read: () => Int, close: () => void } }
`;

  // 1. try ... finally (o) { const o = 2; ... } reports declaration/001
  assertEquals(
    codesOf(
      `${header}const f = (): Int with Logger.log => try { 1 } finally (o) { const o = 2; Logger.log() }\n`,
    ),
    ["declaration/001"],
  );

  // 2. using (r = ...) { const r = 2; ... } reports declaration/001
  assertEquals(
    codesOf(
      `${header}const f = (): Int with Jobs.open => using (r = Jobs.open()) { const r = 2; 1 } finally { r.close() }\n`,
    ),
    ["declaration/001"],
  );

  // 3. using (r = ...) { ... } finally (r) { ... } reports declaration/001
  assertEquals(
    codesOf(
      `${header}const f = (): Int with Jobs.open | Logger.log => using (r = Jobs.open()) { r.read() } finally (r) { Logger.log() }\n`,
    ),
    ["declaration/001"],
  );

  // 4. using (r = ...) { ... } finally (o) { const r = 1; const o = 2; Logger.log() } reports two declaration/001
  assertEquals(
    codesOf(
      `${header}const f = (): Int with Jobs.open | Logger.log => using (r = Jobs.open()) { r.read() } finally (o) { const r = 1; const o = 2; Logger.log() }\n`,
    ),
    ["declaration/001", "declaration/001"],
  );

  // 5. use and finally blocks keep independent scopes for non-resource locals
  const independent = `${header}export const f = (): Int with Jobs.open =>
  using (r = Jobs.open()) {
    const x = r.read()
    x
  } finally (o) {
    const x = 2
    r.close()
  }
`;
  assertEquals(diagnosticsOf(independent), []);
  loweredModule(independent);
});
