// Regression tests for Wave 0 declaration, schema, and project-cycle fixes
// (B14, B15, B16).

import { assert, assertEquals } from "@std/assert";
import { TypeTable } from "../src/core/types.ts";
import {
  checkProject,
  lowerProject,
  memoryHost,
  Program,
} from "../src/core/frontend.ts";
import { main } from "../src/cli/main.ts";
import { memoryIo } from "./cli_helpers.ts";
import { diagnosticsOf, loweredModule } from "./helpers.ts";

// ------------------------------------------------------------------ B14

Deno.test("B14: forward-referenced types and errors in Schema declarations compile and validate", () => {
  loweredModule(`type Int = int
type S1 = Schema<Later, Int>
type S2 = Schema<Int, Later>
type SErr = Schema<LaterErr>
type Later = Int
error LaterErr = { msg: string }
export const s1: S1 = schema()
export const s2: S2 = schema()
export const sErr: SErr = schema()
`);
});

Deno.test("B14: forward-referenced non-data types in Schema still fail with type-mismatch/010", () => {
  const badDecoded = diagnosticsOf(`type Int = int
type BadS = Schema<LaterEff, Int>
type LaterEff = Effect<Int>
`);
  assertEquals(
    badDecoded.map((d) => d.split(" ")[0]),
    ["type-mismatch/010"],
  );

  const badEncoded = diagnosticsOf(`type Int = int
type BadS = Schema<Int, LaterEff>
type LaterEff = Effect<Int>
`);
  assertEquals(
    badEncoded.map((d) => d.split(" ")[0]),
    ["type-mismatch/010"],
  );

  const badMakeInput = diagnosticsOf(`type Int = int
type BadS = Schema<Int, Int, never, never, LaterEff>
type LaterEff = Effect<Int>
`);
  assertEquals(
    badMakeInput.map((d) => d.split(" ")[0]),
    ["type-mismatch/010"],
  );

  const badConst = diagnosticsOf(`type Int = int
export const f = (s: Schema<Effect<Int>, Int>): Int => 1
`);
  assertEquals(
    badConst.map((d) => d.split(" ")[0]),
    ["type-mismatch/010"],
  );
});

Deno.test("B14: forward-referenced makeInput types work cleanly in checker and validator", () => {
  loweredModule(`type Int = int
type S2 = Schema<Later, Later, never, never, Later2>
type Later = Int
type Later2 = Int
export const s: S2 = schema()
export const widen = (value: S2): Schema<Int> => value
export const narrow = (value: Schema<Int>): S2 => value
`);

  loweredModule(`type S2 = Schema<Later, Later, never, never, Later2>
type Later = int
type Later2 = int
export const pass = (value: S2): S2 => value
`);
});

Deno.test("B14: recursive types in Schema work whether declared before or after Schema", () => {
  loweredModule(`type Node = { next?: Node }
type NodeSchema = Schema<Node>
export const s: NodeSchema = schema()
`);

  loweredModule(`type NodeSchema = Schema<Node>
type Node = { next?: Node }
export const s: NodeSchema = schema()
`);

  loweredModule(`type Empty = {}
type Cons = { next: Option<Node> }
type Node = Empty | Cons
type NodeSchema = Schema<Node>
export const s: NodeSchema = schema()
`);

  loweredModule(`type NodeSchema = Schema<Node>
type Node = Empty | Cons
type Empty = {}
type Cons = { next: Option<Node> }
export const s: NodeSchema = schema()
`);
});

// ------------------------------------------------------------------ B15

Deno.test("B15: schema() accepts transparent aliases at top level and inside structural types", () => {
  loweredModule(`type Int = int
type Text = string
type Alias = Int
type Alias2 = Int
type Z = Int
type Left = { a: Int }
type Right = { b: Text }
type Choice = Left | Right
type Expr = { tag: "lit", value: int } | { tag: "neg", inner: Expr }
type ExprAlias = Expr

export const sAlias: Schema<Alias, Int> = schema()
export const sRecord: Schema<{ a: Alias, b?: Alias[] }, { b?: Int[], a: Int }> = schema()
export const sOption: Schema<Option<Alias>, Option<Int>> = schema()
export const sTuple: Schema<[Alias, Int], [Int, Alias]> = schema()
export const sUnionOrder: Schema<Z | Text, Text | Int> = schema()
export const sUnionDedup: Schema<Alias | Alias2, Int> = schema()
export const sTaggedUnion: Schema<Choice, Right | Left> = schema()
export const sRecursiveAlias: Schema<ExprAlias, Expr> = schema()
`);
});

Deno.test("B15: schema() still rejects distinct identities, identity vs primitive, and mismatched shapes", () => {
  const cases = [
    `type A = int
type B = int
export const s: Schema<A, B> = schema()
`,
    `type Int = int
type S = Schema<Int, int>
export const s: S = schema()
`,
    `type Int = int
type R = { a: Int }
type S = Schema<R, { a: Int }>
export const s: S = schema()
`,
    `type Int = int
type Expr1 = { tag: "lit", value: Int } | { tag: "neg", inner: Expr1 }
type Expr2 = { tag: "lit", value: Int } | { tag: "neg", inner: Expr2 }
export const s: Schema<Expr1, Expr2> = schema()
`,
    `type Int = int
export const s: Schema<{ a: Int }, { b: Int }> = schema()
`,
    `type Int = int
export const s: Schema<{ a: Int }, { a?: Int }> = schema()
`,
  ];
  for (const source of cases) {
    const codes = diagnosticsOf(source).map((d) => d.split(" ")[0]);
    assertEquals(codes, ["type-mismatch/003"], source);
  }
});

Deno.test("B15: TypeTable.isSameData terminates on a cyclic unguarded transparent alias", () => {
  const table = TypeTable();
  const a = table.named("type:m#A");
  const b = table.named("type:m#B");
  table.defineAlias("type:m#A", b, false);
  table.defineAlias("type:m#B", a, false);
  assertEquals(table.isSameData(a, table.int), false);
});

// ------------------------------------------------------------------ B16

Deno.test("B16: every module in an import cycle is blocked from lowering", () => {
  const files = {
    "effektive.json": "{}",
    "b.eff":
      'import { c } from "./c.eff"\nexport type I = int\nexport const b = (): I => 1\n',
    "c.eff": 'import { b, I } from "./b.eff"\nexport const c = (): I => b()\n',
  };
  const checked = checkProject(memoryHost(files), "", ["b.eff", "c.eff"]);
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(
    checked.value.diagnostics.map((d) => d.code),
    ["module/003"],
  );
  assert(checked.value.blocked.has("b"), "b should be blocked");
  assert(checked.value.blocked.has("c"), "c should be blocked");

  const lowered = lowerProject(checked.value);
  assertEquals(lowered.get("b")?.ok, false);
  assertEquals(lowered.get("c")?.ok, false);

  const updated = Program("").update({ set: new Map(Object.entries(files)) });
  assert(updated.ok);
  assertEquals(updated.value.lowered("b")?.ok, false);
  assertEquals(updated.value.lowered("c")?.ok, false);
});

Deno.test("B16: 3-module cycle and self-cycle block all cycle members while healthy modules lower", async () => {
  const files = {
    "effektive.json": "{}",
    "a.eff":
      'import { b } from "./b.eff"\nexport type I = int\nexport const a = (): I => 1\n',
    "b.eff":
      'import { c } from "./c.eff"\nexport type I = int\nexport const b = (): I => 1\n',
    "c.eff": 'import { a, I } from "./a.eff"\nexport const c = (): I => a()\n',
    "self.eff":
      'import { x } from "./self.eff"\ntype I = int\nexport const x = (): I => 1\n',
    "ok.eff": "type I = int\nexport const ok = (): I => 1\n",
  };
  const checked = checkProject(
    memoryHost(files),
    "",
    ["a.eff", "b.eff", "c.eff", "self.eff", "ok.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  for (const name of ["a", "b", "c", "self"]) {
    assert(checked.value.blocked.has(name), `${name} should be blocked`);
  }
  assert(!checked.value.blocked.has("ok"), "ok should not be blocked");

  const lowered = lowerProject(checked.value);
  for (const name of ["a", "b", "c", "self"]) {
    assertEquals(lowered.get(name)?.ok, false, name);
  }
  assertEquals(lowered.get("ok")?.ok, true);

  const root = "/proj";
  const m = memoryIo(
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => [`${root}/${path}`, text]),
    ),
  );
  const code = await main(["build", root], m.io);
  assertEquals(code, 1);
  const outputs = [...m.files.keys()]
    .map((path) => path.slice(root.length + 1))
    .filter((path) => path.endsWith(".ts") || path.endsWith(".ts.map"))
    .sort();
  assertEquals(outputs, ["ok.ts", "ok.ts.map"]);
});
