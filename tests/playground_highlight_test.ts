// Tests for the playground highlighter: the highlight kinds, the position rule of
// the contextual words, and the order of ranges.

import { assert, assertEquals } from "@std/assert";
import {
  type HighlightKind,
  highlightTokens,
} from "../playground/src/highlight.ts";
import { exampleFiles } from "./helpers.ts";

/** The `text` slice and kind of each range, as pairs. */
function slices(text: string): [string, HighlightKind][] {
  return highlightTokens(text).map((
    r,
  ) => [text.slice(r.from, r.to), r.kind]);
}

Deno.test("the ten keyword tokens are keywords", () => {
  assertEquals(
    slices("import export const match try catch if else true false"),
    [
      ["import", "keyword"],
      ["export", "keyword"],
      ["const", "keyword"],
      ["match", "keyword"],
      ["try", "keyword"],
      ["catch", "keyword"],
      ["if", "keyword"],
      ["else", "keyword"],
      ["true", "keyword"],
      ["false", "keyword"],
    ],
  );
});

Deno.test("type, error, service, and provider are keywords at the start of a line", () => {
  assertEquals(slices("type A = { x: int }\n")[0], ["type", "keyword"]);
  assertEquals(slices("error E = { id: string }\n")[0], ["error", "keyword"]);
  assertEquals(slices("service S {\n}\n")[0], ["service", "keyword"]);
  assertEquals(slices("provider P provides S\n")[0], ["provider", "keyword"]);
  assertEquals(slices("a\n  type"), [["type", "keyword"]]);
  assertEquals(slices("a type"), []);
});

Deno.test("imports is a keyword only in the leading service-header region", () => {
  assertEquals(slices('imports Users from "./users.eff"\n').slice(0, 3), [
    ["imports", "keyword"],
    ["Users", "type"],
    ["from", "keyword"],
  ]);
  assert(!slices("const imports = 1\n").some(([word]) => word === "imports"));
  assert(
    !slices('const value = 1\nimports Users from "./users.eff"\n').some(
      ([word]) => word === "imports",
    ),
  );
  assertEquals(
    slices(
      'imports Users from "./users.eff"; imports Audit from "./audit.eff"',
    ).filter(([word]) => word === "imports"),
    [["imports", "keyword"], ["imports", "keyword"]],
  );
});

Deno.test("nominal is an ordinary name", () => {
  assert(
    slices("nominal U = { id: int }\n").every(([word]) => word !== "nominal"),
  );
  assertEquals(slices("a nominal"), []);
  assertEquals(slices("const nominal = 1\n").map(([word]) => word), [
    "const",
    "=",
    "1",
  ]);
});

Deno.test("sealed type modifiers are keywords and ordinary sealed names remain names", () => {
  assertEquals(slices("export sealed type Proof = int\n").slice(0, 3), [
    ["export", "keyword"],
    ["sealed", "keyword"],
    ["type", "keyword"],
  ]);
  assertEquals(slices("const sealed = 1\n").map(([word]) => word), [
    "const",
    "=",
    "1",
  ]);
});

Deno.test("pure function types are keywords and ordinary pure calls remain names", () => {
  assert(
    slices("type Fn = pure (value: Int) => Int\n").some(([word, kind]) =>
      word === "pure" && kind === "keyword"
    ),
  );
  assert(
    slices("type Fn = pure\n(value: Int)\n=> Int\n").some(([word, kind]) =>
      word === "pure" && kind === "keyword"
    ),
  );
  assert(
    !slices("const pure = (value: Int) => value\nconst n = pure(1)\n")
      .some(([word]) => word === "pure"),
  );
});

Deno.test("type, error, service, and provider are keywords after export", () => {
  assertEquals(slices("export type A = int\n").slice(0, 2), [
    ["export", "keyword"],
    ["type", "keyword"],
  ]);
  assertEquals(slices("export error E = { id: string }\n")[1], [
    "error",
    "keyword",
  ]);
  assertEquals(slices("export service S {\n}\n")[1], ["service", "keyword"]);
  assertEquals(slices("export provider P provides S\n")[1], [
    "provider",
    "keyword",
  ]);
});

Deno.test("error is a name in a pattern, and type elsewhere is a name", () => {
  const text = "UserMissing(error) => 1";
  assertEquals(slices(text), [
    ["UserMissing", "type"],
    ["=>", "operator"],
    ["1", "number"],
  ]);
  assertEquals(slices("const type = 1\n").map(([w]) => w), [
    "const",
    "=",
    "1",
  ]);
});

Deno.test("fails and provides are keywords anywhere", () => {
  assertEquals(
    slices("f(fails provides)"),
    [
      ["fails", "keyword"],
      ["provides", "keyword"],
    ],
  );
});

Deno.test("a prelude name is a builtin", () => {
  assertEquals(slices("fail retry provide map filter fold"), [
    ["fail", "builtin"],
    ["retry", "builtin"],
    ["provide", "builtin"],
    ["map", "builtin"],
    ["filter", "builtin"],
    ["fold", "builtin"],
  ]);
  assertEquals(slices("Some None"), [["Some", "builtin"], ["None", "builtin"]]);
});

Deno.test("a builtin type name or a capitalized name is a type", () => {
  assertEquals(slices("string int Option Ref User"), [
    ["string", "type"],
    ["int", "type"],
    ["Option", "type"],
    ["Ref", "type"],
    ["User", "type"],
  ]);
  assertEquals(slices("user"), []);
});

Deno.test("a string with an escape is one string range", () => {
  const text = 'x = "a\\"b" + 1';
  assertEquals(slices(text), [
    ["=", "operator"],
    ['"a\\"b"', "string"],
    ["+", "operator"],
    ["1", "number"],
  ]);
});

Deno.test("a number is a number", () => {
  assertEquals(slices("12 3.5"), [["12", "number"], ["3.5", "number"]]);
});

Deno.test("line and block comments are comments", () => {
  const text = "a // line\nb /* block\nspan */ c";
  assertEquals(slices(text), [
    ["// line", "comment"],
    ["/* block\nspan */", "comment"],
  ]);
});

Deno.test("operators include the pipe and the arrow", () => {
  assertEquals(slices("a |> b => c"), [
    ["|>", "operator"],
    ["=>", "operator"],
  ]);
  assertEquals(slices("a === b !== c <= d && e || f | g - h * i / j % k !l"), [
    ["===", "operator"],
    ["!==", "operator"],
    ["<=", "operator"],
    ["&&", "operator"],
    ["||", "operator"],
    ["|", "operator"],
    ["-", "operator"],
    ["*", "operator"],
    ["/", "operator"],
    ["%", "operator"],
    ["!", "operator"],
  ]);
  assertEquals(slices("{ ...x, a: 1 }"), [
    ["...", "operator"],
    ["1", "number"],
  ]);
});

Deno.test("names, punctuation, newlines, whitespace, and unknown characters give no range", () => {
  assertEquals(slices("a.b(c, d): e;\n  \t\n"), []);
  assertEquals(slices("# \u0001 @"), []);
  assertEquals(highlightTokens(""), []);
});

Deno.test("ranges are sorted and do not overlap in every example file", () => {
  const files = exampleFiles();
  for (const [path, text] of Object.entries(files)) {
    const ranges = highlightTokens(text);
    assert(ranges.length > 0 || path === "effektive.json", path);
    let end = 0;
    for (const r of ranges) {
      assert(r.from >= end, `${path}: overlap at ${r.from}`);
      assert(r.to > r.from, `${path}: empty range at ${r.from}`);
      end = r.to;
    }
  }
});

Deno.test("from is a keyword before a module path and a name elsewhere", () => {
  assertEquals(slices('import { a } from "./a.eff"'), [
    ["import", "keyword"],
    ["from", "keyword"],
    ['"./a.eff"', "string"],
  ]);
  assertEquals(slices("const from = 1"), [
    ["const", "keyword"],
    ["=", "operator"],
    ["1", "number"],
  ]);
});

Deno.test("where highlights only before a refinement lambda suffix", () => {
  assertEquals(slices("type Pos = int where n => n > 0"), [
    ["type", "keyword"],
    ["Pos", "type"],
    ["=", "operator"],
    ["int", "type"],
    ["where", "keyword"],
    ["=>", "operator"],
    [">", "operator"],
    ["0", "number"],
  ]);
  assertEquals(slices("type Pos = int where (n_1) => n_1 > 0"), [
    ["type", "keyword"],
    ["Pos", "type"],
    ["=", "operator"],
    ["int", "type"],
    ["where", "keyword"],
    ["=>", "operator"],
    [">", "operator"],
    ["0", "number"],
  ]);
  assertEquals(slices("type Pos = int where $x => $x > 0")[4], [
    "where",
    "keyword",
  ]);
  assertEquals(slices("type Pos = int where A1 => A1 > 0")[4], [
    "where",
    "keyword",
  ]);
  for (
    const nonKeyword of [
      "const where = 1",
      "where.x",
      "where   ",
      "where n",
      "where () => 1",
      "where (n + 1) => 1",
      "where (n) 1",
    ]
  ) {
    assert(
      !slices(nonKeyword).some(([word, kind]) =>
        word === "where" && kind === "keyword"
      ),
      nonKeyword,
    );
  }
});

Deno.test("using, opaque, borrow, and pure positional rules highlight only in keyword positions", () => {
  assertEquals(slices("using (db = open()) { db } finally { close() }")[0], [
    "using",
    "keyword",
  ]);
  assert(!slices("const using = 1").some(([word]) => word === "using"));

  assertEquals(slices("export opaque type Handle\n").slice(0, 3), [
    ["export", "keyword"],
    ["opaque", "keyword"],
    ["type", "keyword"],
  ]);
  assert(!slices("const opaque = 1").some(([word]) => word === "opaque"));

  assertEquals(slices("(borrow h: Handle): void => h")[0], [
    "borrow",
    "keyword",
  ]);
  assert(!slices("const borrow = 1").some(([word]) => word === "borrow"));

  assert(
    !slices("pure").some(([word, kind]) =>
      word === "pure" && kind === "keyword"
    ),
  );
});

Deno.test("playground highlighter handles opaque, borrow, and semicolon declarations", () => {
  assertEquals(slices("opaque type Handle"), [
    ["opaque", "keyword"],
    ["type", "keyword"],
    ["Handle", "type"],
  ]);
  assertEquals(slices("export opaque type Handle"), [
    ["export", "keyword"],
    ["opaque", "keyword"],
    ["type", "keyword"],
    ["Handle", "type"],
  ]);
  assertEquals(slices("const opaque = 1"), [
    ["const", "keyword"],
    ["=", "operator"],
    ["1", "number"],
  ]);
  assertEquals(slices("opaque = 1"), [
    ["=", "operator"],
    ["1", "number"],
  ]);
  assertEquals(slices("const x = opaque type"), [
    ["const", "keyword"],
    ["=", "operator"],
  ]);

  assertEquals(slices("(borrow handle: Handle): Text"), [
    ["borrow", "keyword"],
    ["Handle", "type"],
    ["Text", "type"],
  ]);
  assertEquals(slices("(borrow/* c */handle: Handle): Text"), [
    ["borrow", "keyword"],
    ["/* c */", "comment"],
    ["Handle", "type"],
    ["Text", "type"],
  ]);
  assertEquals(slices("(borrow: Int): Int => borrow"), [
    ["Int", "type"],
    ["Int", "type"],
    ["=>", "operator"],
  ]);
  assertEquals(slices("borrow x = 1"), [
    ["=", "operator"],
    ["1", "number"],
  ]);

  assertEquals(slices("type A = int; type B = int"), [
    ["type", "keyword"],
    ["A", "type"],
    ["=", "operator"],
    ["int", "type"],
    ["type", "keyword"],
    ["B", "type"],
    ["=", "operator"],
    ["int", "type"],
  ]);
  assertEquals(slices("type A = int; sealed type B = int; opaque type C"), [
    ["type", "keyword"],
    ["A", "type"],
    ["=", "operator"],
    ["int", "type"],
    ["sealed", "keyword"],
    ["type", "keyword"],
    ["B", "type"],
    ["=", "operator"],
    ["int", "type"],
    ["opaque", "keyword"],
    ["type", "keyword"],
    ["C", "type"],
  ]);
});

Deno.test("playground highlighter marks service method readonly and idempotent modifiers contextually", () => {
  const source = [
    "export service S {",
    "  readonly read(x: { a: Int }): Int; idempotent write(): void",
    "  idempotent(): Int",
    "}",
    "const block = () => { const idempotent = 1; idempotent }",
  ].join("\n");
  const tokens = slices(source);
  assert(
    tokens.some(([w, k], i) =>
      w === "readonly" && k === "keyword" && tokens[i + 1]?.[0] === "Int"
    ),
  );
  assertEquals(
    tokens.filter(([w, k]) =>
      (w === "readonly" || w === "idempotent") && k === "keyword"
    ),
    [["readonly", "keyword"], ["idempotent", "keyword"]],
  );
  // Plain service without export, method with return object type, and normal variable use.
  assertEquals(
    slices(
      "service P {\n  readonly get(): { k: Int }\n}\nconst idempotent = 1",
    ),
    [
      ["service", "keyword"],
      ["P", "type"],
      ["readonly", "keyword"],
      ["Int", "type"],
      ["const", "keyword"],
      ["=", "operator"],
      ["1", "number"],
    ],
  );

  // Leading `;`, nested braces/blocks, non-service blocks, and multiline params.
  assertEquals(
    slices("; service S {\n  readonly m(): Int\n}"),
    [
      ["service", "keyword"],
      ["S", "type"],
      ["readonly", "keyword"],
      ["Int", "type"],
    ],
  );
  assertEquals(
    slices("const f = () => {\n  readonly x\n  idempotent y\n}"),
    [
      ["const", "keyword"],
      ["=", "operator"],
      ["=>", "operator"],
    ],
  );
  assertEquals(
    slices("const f = () => {\n  service S {\n    readonly m(): Int\n  }\n}"),
    [
      ["const", "keyword"],
      ["=", "operator"],
      ["=>", "operator"],
      ["service", "keyword"],
      ["S", "type"],
      ["Int", "type"],
    ],
  );
  assertEquals(slices("foo bar {\n  readonly x\n}"), []);
  assertEquals(slices("service 1 {\n  readonly x\n}"), [
    ["service", "keyword"],
    ["1", "number"],
  ]);
  assertEquals(
    slices("const x = service S {\n  readonly x\n}"),
    [
      ["const", "keyword"],
      ["=", "operator"],
      ["S", "type"],
    ],
  );
  assertEquals(
    slices(
      "service S {\n  f(\n    readonly x: Int,\n  ): Int\n  readonly g(): Int\n}",
    ),
    [
      ["service", "keyword"],
      ["S", "type"],
      ["Int", "type"],
      ["Int", "type"],
      ["readonly", "keyword"],
      ["Int", "type"],
    ],
  );
  assertEquals(
    slices(
      "service S {\n  f(x: {\n    readonly y: Int\n  }): Int\n  a readonly b\n}",
    ),
    [
      ["service", "keyword"],
      ["S", "type"],
      ["Int", "type"],
      ["Int", "type"],
    ],
  );
});
