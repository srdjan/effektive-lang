import {
  applySourceEdits,
  completionsAt,
  contractActionsAt,
  inlayHintsAt,
  occurrenceAt,
  prepareRenameAt,
  Program,
  referencesAt,
  renameAt,
  semanticClassifications,
} from "../src/core/frontend.ts";
import { assert, assertEquals } from "@std/assert";
import { diagnosticDelta } from "../src/core/diagnostic_delta.ts";

const library = `export type Int = int
export error Stop = {}
export service S { read(): Int fails Stop }
export const value = (arg: Int): Int => arg
`;
const consumer = `import { Int, Stop, S, value } from "./lib.eff"
export const use = (arg: Int): Int fails Stop with S.read ~> { const other = value(arg); S.read() + other }
`;

Deno.test("revision index shares declaration identities across imports, locals, types and capabilities", () => {
  const program = Program("");
  const loaded = program.update({
    set: { "effektive.json": "{}", "lib.eff": library, "m.eff": consumer },
  });
  assert(loaded.ok);
  assertEquals(loaded.value.diagnostics, []);
  const revision = loaded.value;
  for (const name of ["Int", "Stop", "S", "value"]) {
    const refs = referencesAt(
      revision,
      "m.eff",
      consumer.indexOf(name),
      undefined,
    );
    assert(refs.some((s) => s.source === "lib.eff"), name);
    assert(refs.some((s) => s.source === "m.eff"), name);
  }
  assertEquals(
    referencesAt(revision, "m.eff", consumer.indexOf("read"), undefined),
    [
      {
        source: "lib.eff",
        start: library.indexOf("read"),
        end: library.indexOf("read") + 4,
      },
      ...[consumer.indexOf("read"), consumer.lastIndexOf("read")].map(
        (start) => ({ source: "m.eff", start, end: start + 4 }),
      ),
    ],
  );
  assertEquals(
    referencesAt(revision, "m.eff", consumer.indexOf("arg"), false).length,
    1,
  );
});

Deno.test("indices are revision scoped and recover resolvable symbols from malformed source", () => {
  const program = Program("");
  const first = program.update({
    set: {
      "effektive.json": "{}",
      "m.eff":
        "type Int = int\nconst a = (x: Int): Int => x\nconst broken = (\n",
    },
  });
  assert(first.ok);
  const text = first.value.sourceTexts().get("m.eff") ?? "";
  assertEquals(
    referencesAt(first.value, "m.eff", text.indexOf("x:"), undefined).length,
    2,
  );
  const next = program.update({ set: { "m.eff": text.replaceAll("x", "y") } });
  assert(next.ok);
  assertEquals(
    occurrenceAt(first.value, "m.eff", text.indexOf("x:"))?.target.kind,
    "local",
  );
  assertEquals(
    occurrenceAt(next.value, "m.eff", text.indexOf("x:"))?.identity.includes(
      "/y",
    ),
    true,
  );
});

Deno.test("rename follows identities across modules and keeps explicit field names", () => {
  const text =
    "type Int = int\nexport const old = (x: Int): { x: Int } => ({ x: x })\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  const result = renameAt(loaded.value, "m.eff", text.indexOf("x:"), "fresh");
  assert(result.ok, JSON.stringify(result));
  assertEquals(
    applySourceEdits(text, result.value),
    "type Int = int\nexport const old = (fresh: Int): { x: Int } => ({ x: fresh })\n",
  );
  const multiple = Program("").update({
    set: { "effektive.json": "{}", "lib.eff": library, "m.eff": consumer },
  });
  assert(multiple.ok);
  const renamed = renameAt(
    multiple.value,
    "m.eff",
    consumer.indexOf("value"),
    "calculate",
  );
  assert(renamed.ok, JSON.stringify(renamed));
  assertEquals(renamed.value.length, 3);
});

Deno.test("rename rejects capture, conflicts, reserved names, structural fields and host origins", () => {
  const text =
    "type Int = int\nconst a = (x: Int): Int => { const other = 2; x + other }\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  for (const name of ["other", "class", "fail", "int", "Number", "bad-name"]) {
    assertEquals(
      renameAt(loaded.value, "m.eff", text.indexOf("x:"), name).ok,
      false,
      name,
    );
  }
  const fields = Program("").update({
    set: {
      "effektive.json": "{}",
      "m.eff":
        "type R = { value: int }\nconst f = (r: R): R => ({value: r.value})\n",
    },
  });
  assert(fields.ok);
  assertEquals(prepareRenameAt(fields.value, "m.eff", 15), undefined);
  const host = Program("").update({
    set: {
      "effektive.json": JSON.stringify({
        host: { native: { interface: "./native.effi", module: "./native.ts" } },
      }),
      "native.effi": "export type Int = int\n",
      "m.eff":
        'import { Int } from "host:native"\nconst f = (n: Int): Int => n\n',
    },
  });
  assert(host.ok);
  assertEquals(prepareRenameAt(host.value, "m.eff", 10), undefined);
});

Deno.test("completion orders labels by code unit, not by the host locale", () => {
  const text = `type Int = int
type Point = { b: Int, B: Int, a: Int, A: Int }
const p: Point = { b: 1, B: 2, a: 3, A: 4 }
const q: Int = p.
`;
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(
    completionsAt(loaded.value, "m.eff", text.indexOf("p.\n") + 2).map((c) =>
      c.label
    ),
    ["A", "B", "a", "b"],
  );
});

Deno.test("completion respects prefix, context, local scopes and incomplete member access", () => {
  const text = `type Int = int
 type R = { first: Int, second: Int }
 service S { read(): Int }
 const other = (): Int => 1
 const f = (outer: R): Int => { const local = 1; outer.fi }
 const g = (): Int => S.re
 `;
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(
    completionsAt(loaded.value, "m.eff", text.indexOf("outer.fi") + 8).map(
      (c) => c.label,
    ),
    ["first"],
  );
  assertEquals(
    completionsAt(loaded.value, "m.eff", text.indexOf("S.re") + 4).map((c) =>
      c.label
    ),
    ["read"],
  );
  const inBody = completionsAt(loaded.value, "m.eff", text.indexOf("outer.fi"));
  assert(inBody.some((c) => c.label === "local"));
  assert(inBody.some((c) => c.label === "outer"));
  assert(
    !completionsAt(loaded.value, "m.eff", text.indexOf("S.re")).some((c) =>
      c.label === "local"
    ),
  );
  assert(
    completionsAt(loaded.value, "m.eff", text.indexOf("outer: R") + 8).some(
      (c) => c.label === "R",
    ),
  );
});

Deno.test("type completion offers every type word and the Effect error names", () => {
  const text = "type R = { first: int }\nconst f = (outer: R): int => 1\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  const labels = new Set(
    completionsAt(loaded.value, "m.eff", text.indexOf("outer: R") + 7).map((
      c,
    ) => c.label),
  );
  for (
    const word of [
      "Effect",
      "Stream",
      "Sink",
      "Layer",
      "Schema",
      "SchemaError",
      "SchemaIssue",
      "SchemaOptional",
      "SchemaEncodedOptional",
      "SchemaDecodedOptional",
      "SchemaConstructorDefault",
      "SchemaOptionalConstructorDefault",
      "SchemaEncodedOptionalConstructorDefault",
      "SchemaDecodedOptionalConstructorDefault",
    ]
  ) assert(labels.has(word), `type completion lacks ${word}`);
});

Deno.test("rename counts configuration diagnostics on both sides of the speculative check", () => {
  const text =
    "type Int = int\nconst a = (x: Int): Int => { const other = 2; x + other }\n";
  const config = '{"unknown": 1}';
  const loaded = Program("").update({
    set: { "effektive.json": config, "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(loaded.value.diagnostics.map((d) => d.code), ["module/001"]);
  assertEquals(loaded.value.inputs().get("effektive.json"), config);
  // `Number` adds one diagnostic, and the config diagnostic counts on both sides.
  const result = renameAt(loaded.value, "m.eff", text.indexOf("x:"), "Number");
  assertEquals(result.ok, false);
});

const deltaText =
  "type Int = int\nconst f = (a: Int): Int => a + a\nconst g = (): Int => missing\n";

Deno.test("diagnosticDelta moves a diagnostic after an edit before it", () => {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": deltaText },
  });
  assert(loaded.ok);
  const before = loaded.value.analysisDiagnostics;
  assertEquals(before.map((d) => [d.code, d.span.start, d.span.end]), [
    ["unknown-name/001", 69, 76],
  ]);
  const renamed = renameAt(
    loaded.value,
    "m.eff",
    deltaText.indexOf("a:"),
    "top",
  );
  assert(renamed.ok);
  const next = Program("").update({
    set: {
      "effektive.json": "{}",
      "m.eff": applySourceEdits(deltaText, renamed.value),
    },
  });
  assert(next.ok);
  const after = next.value.analysisDiagnostics;
  assertEquals(after.map((d) => [d.code, d.span.start, d.span.end]), [
    ["unknown-name/001", 75, 82],
  ]);
  const delta = diagnosticDelta(before, after, renamed.value);
  assertEquals([delta.added, delta.removed], [[], []]);
  // Without the edits, the moved diagnostic is a new one and the old one is gone.
  const unmoved = diagnosticDelta(before, after, []);
  assertEquals([unmoved.added, unmoved.removed], [after, before]);
});

Deno.test("diagnosticDelta moves only the end of a span that contains an edit", () => {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": deltaText },
  });
  assert(loaded.ok);
  const [diagnostic] = loaded.value.analysisDiagnostics;
  const edits = [{
    span: { source: "m.eff", start: 71, end: 73 },
    text: "",
  }];
  const shrunk = { ...diagnostic, span: { ...diagnostic.span, end: 74 } };
  const same = diagnosticDelta([diagnostic], [shrunk], edits);
  assertEquals([same.added, same.removed], [[], []]);
  const startMoved = {
    ...diagnostic,
    span: { ...diagnostic.span, start: 67, end: 74 },
  };
  const moved = diagnosticDelta([diagnostic], [startMoved], edits);
  assertEquals([moved.added, moved.removed], [[startMoved], [diagnostic]]);
  // An empty edit at the start moves the start, and an empty edit at the end keeps the end.
  const insert = (at: number) => [{
    span: { source: "m.eff", start: at, end: at },
    text: "xy",
  }];
  const atStart = {
    ...diagnostic,
    span: { ...diagnostic.span, start: 71, end: 78 },
  };
  const atEnd = { ...diagnostic, span: { ...diagnostic.span, end: 76 } };
  assertEquals(diagnosticDelta([diagnostic], [atStart], insert(69)).added, []);
  assertEquals(diagnosticDelta([diagnostic], [atEnd], insert(76)).added, []);
});

Deno.test("diagnosticDelta counts a duplicate diagnostic twice", () => {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": deltaText },
  });
  assert(loaded.ok);
  const [diagnostic] = loaded.value.analysisDiagnostics;
  const other = { ...diagnostic, message: "another message" };
  const grown = diagnosticDelta([diagnostic], [diagnostic, other], []);
  assertEquals([grown.added, grown.removed], [[other], []]);
  const shrunk = diagnosticDelta([diagnostic, diagnostic], [other], []);
  assertEquals([shrunk.added, shrunk.removed], [[], [diagnostic]]);
});

Deno.test("rename rejects a new analysis diagnostic when the diagnostic count stays equal", () => {
  // The rename resolves the unknown `w` and makes `w` a duplicate binding.
  const text =
    "type Int = int\nconst f = (x: Int): Int => { const t = w; const w = 2; t + w + x }\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(loaded.value.analysisDiagnostics.map((d) => d.code), [
    "unknown-name/001",
  ]);
  assertEquals(renameAt(loaded.value, "m.eff", text.indexOf("x:"), "w"), {
    ok: false,
    error: "The new name is reserved or conflicts with an existing binding.",
  });
});

Deno.test("semantic classifications retain UTF-16 spans and lexical fallback on broken or stale text", () => {
  const text =
    "// 😀 comment\ntype Int = int\nconst f = (value: Int): Int => value + 1\nconst broken = (\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  const tokens = semanticClassifications(loaded.value, "m.eff", text);
  const at = (word: string) =>
    tokens.find((t) => t.span.start === text.indexOf(word));
  assertEquals(at("value")?.type, "parameter");
  assertEquals(at("Int")?.modifiers, ["declaration", "readonly"]);
  assertEquals(tokens[0].span.end, 13);
  const fresh = "type New = string\nconst z = (\n";
  assertEquals(
    semanticClassifications(loaded.value, "m.eff", fresh).find((t) =>
      t.span.start === fresh.indexOf("New")
    )?.type,
    "type",
  );
});

Deno.test("lexical fallback on stale text marks an error, a service, and a service method name", () => {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": "type Int = int\n" },
  });
  assert(loaded.ok);
  const fresh = "error Boom = {}\nservice Clock { now(): int }\nconst z = (\n";
  const tokens = semanticClassifications(loaded.value, "m.eff", fresh);
  const at = (word: string) =>
    tokens.find((t) => t.span.start === fresh.indexOf(word));
  assertEquals(at("Boom")?.type, "class");
  assertEquals(at("Clock")?.type, "interface");
  assertEquals(at("now")?.type, "method");
  assertEquals(at("now")?.modifiers, ["declaration", "readonly"]);
});

Deno.test("contract actions derive and validate missing effects while preserving existing entries", () => {
  for (
    const [text, expected] of [
      [
        "type Int = int\nerror Stop = {}\nerror Other = {}\nexport const f = (): Int fails Other ~> fail(Stop({}))\n",
        "type Int = int\nerror Stop = {}\nerror Other = {}\nexport const f = (): Int fails Other | Stop ~> fail(Stop({}))\n",
      ],
      [
        "type Int = int\nservice Clock { now(): Int }\nexport const f = (): Int ~> Clock.now()\n",
        "type Int = int\nservice Clock { now(): Int }\nexport const f = (): Int with Clock.now ~> Clock.now()\n",
      ],
      [
        "type Int = int\nservice Svc { one(): Int; two(): Int }\nexport const f = (): Int ~> Svc.one() + Svc.two()\n",
        "type Int = int\nservice Svc { one(): Int; two(): Int }\nexport const f = (): Int with Svc.one | Svc.two ~> Svc.one() + Svc.two()\n",
      ],
      [
        "type Int = int\nservice Svc { one(): Int; two(): Int }\nexport const f = (): Int ~> Svc.one()\n",
        "type Int = int\nservice Svc { one(): Int; two(): Int }\nexport const f = (): Int with Svc.one ~> Svc.one()\n",
      ],
      [
        "type Int = int\nservice Svc { one(): Int; two(): Int }\nexport const f = (): Int with Svc.one ~> Svc.one() + Svc.two()\n",
        "type Int = int\nservice Svc { one(): Int; two(): Int }\nexport const f = (): Int with Svc.one | Svc.two ~> Svc.one() + Svc.two()\n",
      ],
      [
        "type Int = int\nservice Alpha { a(): Int; b(): Int }\nservice Beta { c(): Int; d(): Int }\nexport const f = (): Int ~> Alpha.a() + Alpha.b() + Beta.c()\n",
        "type Int = int\nservice Alpha { a(): Int; b(): Int }\nservice Beta { c(): Int; d(): Int }\nexport const f = (): Int with Alpha.a | Alpha.b | Beta.c ~> Alpha.a() + Alpha.b() + Beta.c()\n",
      ],
      [
        "type Int = int\nerror First = {}\nerror Second = {}\nservice Clock { now(): Int fails Second }\nconst f = (): Int fails First ~> Clock.now()\n",
        "type Int = int\nerror First = {}\nerror Second = {}\nservice Clock { now(): Int fails Second }\nconst f = (): Int fails First | Second ~> Clock.now()\n",
      ],
    ]
  ) {
    const loaded = Program("").update({
      set: { "effektive.json": "{}", "m.eff": text },
    });
    assert(loaded.ok);
    const actions = contractActionsAt(
      loaded.value,
      "m.eff",
      text.indexOf("const f"),
      undefined,
      undefined,
    );
    assertEquals(actions.length, 1, JSON.stringify(loaded.value.diagnostics));
    const next = applySourceEdits(text, actions[0].edits);
    const checked = Program("").update({
      set: { "effektive.json": "{}", "m.eff": next },
    });
    assert(checked.ok);
    assertEquals(checked.value.diagnostics, [], next);
    assertEquals(next, expected);
  }
  const broken = "type Int = int\nconst f = (): Int => unknownName()\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": broken },
  });
  assert(loaded.ok);
  assertEquals(
    contractActionsAt(loaded.value, "m.eff", 0, broken.length, undefined),
    [],
  );
});

Deno.test("references separate same-named local scopes and capability rename preserves service contracts", () => {
  const text = `type Int = int
 export service S { read(): Int }
 export const first = (x: Int): Int => x
 export const second = (x: Int): Int => x
 export const third = (): Int with S.read ~> S.read()
 `;
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(
    referencesAt(loaded.value, "m.eff", text.indexOf("x:"), undefined).length,
    2,
  );
  const method = renameAt(loaded.value, "m.eff", text.indexOf("read"), "load");
  assert(method.ok, JSON.stringify(method));
  assertEquals(method.value.length, 3);
  const file = applySourceEdits(text, method.value);
  const next = Program("").update({
    set: { "effektive.json": "{}", "m.eff": file },
  });
  assert(next.ok);
  assertEquals(next.value.diagnostics, []);
  const modules = Program("").update({
    set: { "effektive.json": "{}", "lib.eff": library, "m.eff": consumer },
  });
  assert(modules.ok);
  assertEquals(
    renameAt(modules.value, "lib.eff", library.indexOf("value ="), "arg").ok,
    false,
  );
});

Deno.test("member completion tolerates whitespace around the dot", () => {
  const text =
    "type Int = int\nservice S { read(): Int }\nconst f = (): Int => S . re\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(
    completionsAt(loaded.value, "m.eff", text.indexOf("S . re") + 6).map((c) =>
      c.label
    ),
    ["read"],
  );
});

const hintSource = `import { Int, Stop, S } from "./lib.eff"
const plain = (x: Int) => x
const open = (x: Int) ~> { S.read() + x }
const result = (x: Int): Int ~> { S.read() + x }
const oneWritten = (x: Int): Int with S.read ~> { S.read() + x }
export const shown = (x: Int): Int fails Stop with S.read ~> { S.read() + x }
export const exported = (x: Int): Int with S.read ~> { S.read() + x }
`;

function hints(range?: { start: number; end: number }) {
  const loaded = Program("").update({
    set: {
      "effektive.json": "{}",
      "lib.eff": library,
      "m.eff": hintSource,
    },
  });
  assert(loaded.ok);
  return inlayHintsAt(
    loaded.value,
    "m.eff",
    range ?? { start: 0, end: hintSource.length },
  );
}

Deno.test("inlay hints show the inferred parts of local and exported functions, before a with clause", () => {
  const found = hints();
  const after = (marker: string) => hintSource.indexOf(marker) + marker.length;
  assertEquals(
    found.map((h) => [h.position, h.label]),
    [
      [after("const open = (x: Int)"), " fails Stop with S.read"],
      [after("const result = (x: Int): Int"), " fails Stop with S.read"],
      [after("const oneWritten = (x: Int): Int"), " fails Stop"],
      [after("export const exported = (x: Int): Int"), " fails Stop"],
    ],
  );
});

Deno.test("inlay hints name a reserved error by its source name", () => {
  const text = "type Int = int\nexport const c = (n): Int ~> n + 1\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(
    inlayHintsAt(loaded.value, "m.eff", { start: 0, end: text.length }),
    [
      { position: 34, label: ": Int" },
      { position: 40, label: " fails SchemaError" },
    ],
  );
});

Deno.test("inlay hints skip a function with an unknown name", () => {
  const text =
    "type Int = int\nerror Stop = {}\nexport const f = (): Int ~> if (missing) { fail(Stop({})) } else { 1 }\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(
    inlayHintsAt(loaded.value, "m.eff", { start: 0, end: text.length }),
    [],
  );
});

Deno.test("inlay hints keep only the positions inside the range", () => {
  const start = hintSource.indexOf("const result");
  const end = hintSource.indexOf("export");
  assertEquals(hints({ start, end }).length, 2);
  assertEquals(hints({ start: 0, end: 1 }), []);
});

/** The hints of one source file in the range, or of the whole file. */
function hintsOf(
  text: string,
  range?: { start: number; end: number },
  path = "m.eff",
) {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  return inlayHintsAt(
    loaded.value,
    path,
    range ?? { start: 0, end: text.length },
  );
}

Deno.test("inlay hints: a path without a module has none", () => {
  assertEquals(
    hintsOf("type Int = int\nexport const c = (n): Int ~> n + 1\n", {
      start: 0,
      end: 100,
    }, "gone.eff"),
    [],
  );
});

Deno.test("inlay hints: a range that starts or ends at a hint keeps it", () => {
  const text = "type Int = int\nexport const c = (n): Int ~> n + 1\n";
  const hint = { position: 40, label: " fails SchemaError" };
  assertEquals(hintsOf(text, { start: 40, end: 40 }), [hint]);
  assertEquals(hintsOf(text, { start: 40, end: 41 }), [hint]);
  assertEquals(hintsOf(text, { start: 39, end: 40 }), [hint]);
});

Deno.test("inlay hints: an unused inferred parameter has no hint", () => {
  assertEquals(
    hintsOf("type Int = int\nconst f = (x) => 1\n"),
    [],
  );
});

Deno.test("inlay hints: an inferred parameter of a primitive type has a hint", () => {
  assertEquals(
    hintsOf(
      "const f = (n: int): int => n\nconst g = (m) => f(m)\n",
    ),
    [{ position: 41, label: ": int" }],
  );
});

Deno.test("inlay hints: a diagnostic at the first offset of the function hides its hints", () => {
  assertEquals(
    hintsOf(
      "type Int = int\nerror Stop = {}\nexport const c = (n): Int fails Stop ~> n + 1\n",
    ),
    [],
  );
});

Deno.test("completion after a with keyword offers service methods and no values", () => {
  const text =
    "type Int = int\nservice Clock { now(): Int }\nconst other = (): Int => 1\nexport const f = (): Int with Cl ~> Clock.now()\n";
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(
    completionsAt(loaded.value, "m.eff", text.indexOf("Cl ~>") + 2).map((c) =>
      c.label
    ),
    ["Clock.now"],
  );
});

Deno.test("rename reports the failure of the first occurrence in path order, not in offset order", () => {
  const lib =
    "export type Int = int\nexport const pick = (lo: Int, hi: Int): Int => lo\n";
  const imports = 'import { Int, pick } from "./lib.eff"\n';
  const early =
    `${imports}// The prelude name below sits late in this file, behind a long comment line.
// The prelude name below sits late in this file, behind a long comment line.
export const r = (): Int ~> randomInt(1, 2)
`;
  const late =
    `${imports}export const q = (randomInt: (lo: Int, hi: Int) => Int): Int => pick(1, 2)
`;
  const loaded = Program("").update({
    set: {
      "effektive.json": "{}",
      "lib.eff": lib,
      "a.eff": early,
      "z.eff": late,
    },
  });
  assert(loaded.ok);
  assertEquals(loaded.value.diagnostics, []);
  assertEquals(
    renameAt(loaded.value, "lib.eff", lib.indexOf("pick"), "randomInt"),
    { ok: false, error: "The rename would capture another name." },
  );
});

Deno.test("classification marks an arrow const as a function and a plain const as a variable in one module", () => {
  const text = `type Int = int
const f = (x: Int): Int => x
const v: Int = 1
const g = (): Int => f(v)
`;
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(loaded.value.diagnostics, []);
  const classes = semanticClassifications(loaded.value, "m.eff", text).map((
    c,
  ) => `${text.slice(c.span.start, c.span.end)}:${c.type}`);
  assertEquals(classes, [
    "type:keyword",
    "Int:type",
    "=:operator",
    "int:type",
    "const:keyword",
    "f:function",
    "=:operator",
    "x:parameter",
    "Int:type",
    "Int:type",
    "=>:operator",
    "x:parameter",
    "const:keyword",
    "v:variable",
    "Int:type",
    "=:operator",
    "1:number",
    "const:keyword",
    "g:function",
    "=:operator",
    "Int:type",
    "=>:operator",
    "f:function",
    "v:variable",
  ]);
});

Deno.test("references at a builtin type name, a field name, and a blank offset are empty", () => {
  const text = `type Int = int
type R = { a: Int }
const r: R = { a: 1 }
const g = (): Int => r.a
`;
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  assertEquals(loaded.value.diagnostics, []);
  assertEquals(
    referencesAt(loaded.value, "m.eff", text.indexOf("= int") + 2, undefined),
    [],
  );
  assertEquals(
    referencesAt(loaded.value, "m.eff", text.indexOf("a: Int"), undefined),
    [],
  );
  assertEquals(
    referencesAt(loaded.value, "m.eff", text.indexOf("const r") + 5, undefined),
    [],
  );
});

function labelsAt(text: string, offset: number): string[] {
  const updated = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(updated.ok, JSON.stringify(updated));
  return completionsAt(updated.value, "m.eff", offset).map((c) => c.label);
}

Deno.test("E1: completions are allowed immediately after a closed string literal and suppressed inside or at end of unterminated strings", () => {
  const base =
    "type Text = string\nconst helper = (a: Text, b: Text): Text => a\n";

  // Immediately after a closed string literal `"abc"|`.
  const closed = `${base}const x = "abc"\n`;
  const afterClosed = closed.indexOf('"abc"') + '"abc"'.length;
  assert(labelsAt(closed, afterClosed).includes("helper"));
  // Inside `"ab|c"` and `"abc|"` are suppressed.
  assertEquals(labelsAt(closed, closed.indexOf('"abc"') + 1), []);
  assertEquals(labelsAt(closed, closed.indexOf('"abc"') + 4), []);

  // Immediately after empty closed string `""|`.
  const empty = `${base}const x = ""\n`;
  assert(labelsAt(empty, empty.indexOf('""') + 2).includes("helper"));
  assertEquals(labelsAt(empty, empty.indexOf('""') + 1), []);

  // Immediately after closed string ending in escaped backslash `"abc\\"|`.
  const escapedBackslash = `${base}const x = "abc\\\\"\n`;
  const escEnd = escapedBackslash.indexOf('"abc\\\\"') + '"abc\\\\"'.length;
  assert(labelsAt(escapedBackslash, escEnd).includes("helper"));

  // Immediately after closed string inside call argument `helper("abc"|)` and `helper("abc", |)`.
  const inCall = `${base}const x = helper("abc", )\n`;
  assert(
    labelsAt(inCall, inCall.indexOf('"abc"') + '"abc"'.length).includes(
      "helper",
    ),
  );
  assert(labelsAt(inCall, inCall.indexOf('"abc", ') + 7).includes("helper"));

  // At end of unterminated string `"abc|` -> suppressed.
  const unterminated = `${base}const x = "abc`;
  assertEquals(labelsAt(unterminated, unterminated.length), []);

  // Single opening quote `"` -> suppressed at end.
  const singleQuote = `${base}const x = "`;
  assertEquals(labelsAt(singleQuote, singleQuote.length), []);

  // Unterminated string ending in escaped quote `"abc\"|` -> suppressed.
  const escapedQuote = `${base}const x = "abc\\"`;
  assertEquals(labelsAt(escapedQuote, escapedQuote.length), []);

  // Unterminated string ending in three backslashes + quote `"abc\\\"|` -> suppressed.
  const tripleBackslash = `${base}const x = "abc\\\\\\"`;
  assertEquals(labelsAt(tripleBackslash, tripleBackslash.length), []);
});

Deno.test("E3 (F11): completions are allowed right before a comment and suppressed inside it", () => {
  const base =
    "type Text = string\nconst helper = (a: Text, b: Text): Text => a\n";

  // `he|// c` and `he|/* c */`: the cursor stands before the comment.
  const line = `${base}const x = he// c\n`;
  assertEquals(labelsAt(line, line.indexOf("he//") + 2), ["helper"]);
  assertEquals(labelsAt(line, line.indexOf("he//") + 3), []);
  const block = `${base}const x = he/* c */\n`;
  assertEquals(labelsAt(block, block.indexOf("he/*") + 2), ["helper"]);
  assertEquals(labelsAt(block, block.indexOf("he/*") + 3), []);
});

Deno.test("E4 (F12): completions are suppressed at the end of a line comment and of an unclosed block comment", () => {
  const base =
    "type Text = string\nconst helper = (a: Text, b: Text): Text => a\n";

  // `// he|` at the end of a line and at the end of the file.
  const line = `${base}const x = 1 // he\nconst z = 2\n`;
  assertEquals(labelsAt(line, line.indexOf("// he") + 5), []);
  const last = `${base}const x = 1 // he`;
  assertEquals(labelsAt(last, last.length), []);
  // `/* he|` with no `*/` before the end of the file.
  const open = `${base}const x = 1 /* he`;
  assertEquals(labelsAt(open, open.length), []);
  const slash = `${base}const x = 1 /*/`;
  assertEquals(labelsAt(slash, slash.length), []);
  const empty = `${base}const x = 1 /**/\n`;
  assert(labelsAt(empty, empty.indexOf("/**/") + 4).includes("helper"));
  // `/* he */|`: the cursor stands after a closed block comment.
  const closed = `${base}const x = 1 /* he */\n`;
  assert(
    labelsAt(closed, closed.indexOf("*/") + 2).includes("helper"),
  );
});

Deno.test("E2: recordBindingCompletions returns no field names after `:` in alias position", () => {
  const header =
    "type Int = int\ntype Rec = { alpha: Int, beta: Int, gamma: Int }\n";

  // Alias position with prefix: `const { alpha: x, beta: b| } = r`.
  const aliasWithPrefix =
    `${header}const f = (r: Rec): Int => { const { alpha: x, beta: b } = r; x }\n`;
  assertEquals(
    labelsAt(aliasWithPrefix, aliasWithPrefix.indexOf("beta: b") + 7),
    [],
  );

  // Alias position right after `: `: `const { alpha: | } = r`.
  const aliasBlank =
    `${header}const f = (r: Rec): Int => { const { alpha:  } = r; 1 }\n`;
  assertEquals(labelsAt(aliasBlank, aliasBlank.lastIndexOf("alpha: ") + 7), []);

  // Multi-line alias position after `:`: `const { alpha:\n  b| } = r`.
  const aliasMultiline =
    `${header}const f = (r: Rec): Int => { const { alpha:\n  b } = r; 1 }\n`;
  assertEquals(
    labelsAt(aliasMultiline, aliasMultiline.lastIndexOf("  b") + 3),
    [],
  );

  // Field positions still suggest remaining record fields.
  const emptyPattern =
    `${header}const f = (r: Rec): Int => { const {  } = r; 1 }\n`;
  assertEquals(
    labelsAt(emptyPattern, emptyPattern.lastIndexOf("{  }") + 2),
    ["alpha", "beta", "gamma"],
  );

  const afterShorthand =
    `${header}const f = (r: Rec): Int => { const { alpha,  } = r; alpha }\n`;
  assertEquals(
    labelsAt(afterShorthand, afterShorthand.lastIndexOf("alpha, ") + 7),
    ["beta", "gamma"],
  );

  const afterAliasComma =
    `${header}const f = (r: Rec): Int => { const { alpha: x,  } = r; x }\n`;
  assertEquals(
    labelsAt(afterAliasComma, afterAliasComma.lastIndexOf("alpha: x, ") + 10),
    ["beta", "gamma"],
  );

  const fieldBeforeColon =
    `${header}const f = (r: Rec): Int => { const { be: x } = r; x }\n`;
  assertEquals(
    labelsAt(fieldBeforeColon, fieldBeforeColon.lastIndexOf("be: x") + 2),
    ["beta"],
  );
});
