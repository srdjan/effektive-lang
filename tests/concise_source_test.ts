import { assert, assertEquals } from "@std/assert";
import {
  applySourceEdits,
  completionsAt,
  definitionAt,
  inlayHintsAt,
  Program,
  referencesAt,
  renameAt,
  semanticClassifications,
  sourceHoverAt,
} from "../src/core/frontend.ts";
import { validateRevision } from "./validate_helpers.ts";

export function checked(text: string, clean = true) {
  const updated = Program(undefined).update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(updated.ok);
  if (clean) assertEquals(updated.value.diagnostics, []);
  return updated.value;
}

Deno.test("parenthesized callbacks preserve contextual checking, nesting, shadowing, and traversal lowering", () => {
  const text = `type Int = int
const values: Int[] = [1, 2]
const nested: (x: Int) => (y: Int) => Int = (x) => (y) => x + y
export const run = (): Int[] => map(filter(values, (value) => value > 1), (value) => { const inner = map(values, (value) => value + 1); value + 1 })
`;
  const revision = checked(text);
  assert(revision.lowered("m")?.ok);
});

Deno.test("parentheses preserve inferred and recursive contracts", () => {
  const cases: readonly [string, readonly string[]][] = [
    ["const id = (value) => value", []],
    ["export const id = (value) => value", ["declaration/005"]],
    ["const recur = (value) => recur(value)", ["execution-mode/003"]],
  ];
  for (
    const [text, codes] of cases
  ) {
    const revision = checked(text, false);
    assertEquals(revision.diagnostics.map((d) => d.code), codes);
  }
  for (
    const text of ["const id = value: Int => value", "const id = a, b => a"]
  ) {
    assertEquals(
      checked(text, false).diagnostics.map((d) => d.code),
      ["unknown-name/001", "syntax/008"],
      text,
    );
  }
});

Deno.test("unannotated callback locals support references, rename, hover, completion, tokens and recovery", () => {
  const text =
    `type Int = int\nconst items: Int[] = [1]\nconst run = (): Int[] => map(items, (value) => value + 1)\n`;
  const revision = checked(text);
  const declaration = text.indexOf("value");
  const use = text.lastIndexOf("value");
  assertEquals(referencesAt(revision, "m.eff", use, undefined).length, 2);
  assertEquals(definitionAt(revision, "m.eff", use)?.start, declaration);
  assertEquals(sourceHoverAt(revision, "m.eff", use)?.contract, "Int");
  assert(
    completionsAt(revision, "m.eff", use).some((c) => c.label === "value"),
  );
  assertEquals(semanticClassifications(revision, "m.eff", text).length, 21);
  assertEquals(
    inlayHintsAt(revision, "m.eff", { start: 0, end: text.length }),
    [],
  );
  const renamed = renameAt(revision, "m.eff", declaration, "item");
  assert(renamed.ok);
  checked(applySourceEdits(text, renamed.value));
  checked(text.slice(0, use), false);
});

Deno.test("exhaustive Option matches handle None, never, aliases, and context", () => {
  const header =
    `type Int = int\ntype Maybe = Option<Int>\nerror Missing = {}\n`;
  for (
    const expression of [
      "match input { Some(value) => value, None => 2 }",
      "match input { Some(value) => value, None => fail(Missing({})) }",
      "match None { Some(value) => value, None => 2 }",
    ]
  ) {
    const revision = checked(
      header +
        `export const run = (input: Maybe): Int fails Missing ~> ${expression}`,
    );
    const a = revision.lowered("m");
    assert(a?.ok);
    const fn = a.value.declarations.find((d) => d.name === "run");
    assert(fn?.kind === "function" && fn.body.kind === "match");
  }
  checked(
    header +
      "export const chain = (first: Option<Maybe>, second: Maybe): Int => match first { Some(value) => match value { Some(inner) => inner, None => 3 }, None => match second { Some(value) => value, None => 3 } }",
  );
  checked(
    header +
      "export const right = (first: Maybe, second: Maybe): Int => match first { Some(value) => value, None => match second { Some(value) => value, None => 3 } }",
  );
  checked(
    `type Pair = [int, int]\nexport const tuple = (): Pair => match None { Some(value) => value, None => [1, 2] }`,
  );
});

Deno.test("the retired fallback operator reports syntax/020 in expression contexts", () => {
  const prefix = "type Bool = boolean\n";
  for (
    const expression of [
      "Some(true) ?? false || true",
      "Some(true) ?? false && true",
      "true || Some(true) ?? false",
    ]
  ) {
    assert(
      checked(prefix + `const run = () => ${expression}`, false).diagnostics
        .some((d) => d.code === "syntax/020"),
    );
  }
  checked(
    prefix +
      "export const run = (): Bool => match Some(true) { Some(value) => value, None => false || true }",
  );
  checked(
    "type Int = int\nexport const run = (): Int[] => map(match Some([1]) { Some(items) => items, None => [2] }, (value) => value + 1)",
  );
  for (const expression of ["1 ?? 2", "null ?? 2", "fail(Missing({})) ?? 2"]) {
    assert(
      checked(`error Missing = {}\nconst run = () => ${expression}`, false)
        .diagnostics.some((d) => d.code === "syntax/020"),
    );
  }
});

Deno.test("an Option match records effects and keeps bindings in source editor symbols", () => {
  const text = `type Int = int
service Store { find(): Option<Int>; fallback(): Int }
export const run = (): Int with Store.find | Store.fallback ~>
  match Store.find() { Some(value) => value, None => Store.fallback() }
`;
  const revision = checked(text);
  const lowered = revision.lowered("m");
  assert(lowered?.ok);
  assertEquals(
    [...validateRevision(revision, new Map([["m", lowered]])).values()].flat(),
    [],
  );
  const offset = text.lastIndexOf("fallback");
  assert(referencesAt(revision, "m.eff", offset, undefined).length === 3);
  assert(
    referencesAt(revision, "m.eff", text.indexOf("value"), undefined).length ===
      2,
  );
  const retired = text.replace(
    "match Store.find() { Some(value) => value, None => Store.fallback() }",
    "Store.find() ?? Store.fallback()",
  );
  const retiredRevision = checked(retired, false);
  assert(
    semanticClassifications(retiredRevision, "m.eff", retired).some((c) =>
      retired.slice(c.span.start, c.span.end) === "??" && c.type === "operator"
    ),
  );
  checked(retired.slice(0, retired.indexOf("??") + 2), false);
});

Deno.test("direct record reads accept optional fields, union fields, and special names", () => {
  checked(
    `type Int = int\ntype A = { id: Int, optional?: Int }\nexport const read = (value: A): Option<Int> => value.optional`,
  );
  checked(
    `type Int = int\ntype U = { id: Int, a: Int } | { id: Int, b: Int }\nexport const read = (value: U): Int => value.id`,
  );
  checked(
    `type Int = int\ntype Weird = { __proto__: Int, constructor: Int, toString: Int }\nexport const read = (value: Weird): Int => { const __proto__ = value.__proto__; const ctor = value.constructor; const toString = value.toString; __proto__ + ctor + toString }`,
  );
});

Deno.test("direct record reads support local rename, field completion, tokens and scopes", () => {
  const text =
    `type Int = int\ntype Article = { id: Int, revision: Int, optional?: Int }\nexport const read = (article: Article): Int => { const id = article.id; const expectedRevision = article.revision; id + expectedRevision }`;
  const revision = checked(text);
  const id = text.indexOf("const id") + "const ".length;
  const renamed = renameAt(revision, "m.eff", id, "articleId");
  assert(renamed.ok, JSON.stringify(renamed));
  const changed = applySourceEdits(text, renamed.value);
  assertEquals(
    changed,
    text.replace("const id", "const articleId").replace(
      "; id +",
      "; articleId +",
    ),
  );
  checked(changed);
  assertEquals(referencesAt(revision, "m.eff", id, undefined).length, 2);
  assertEquals(sourceHoverAt(revision, "m.eff", id)?.contract, "Int");
  assertEquals(
    definitionAt(revision, "m.eff", text.lastIndexOf("expectedRevision"))
      ?.start,
    text.indexOf("expectedRevision"),
  );
  const incomplete = text.replace("article.revision", "article.");
  const recovered = checked(incomplete, false);
  const offset = incomplete.lastIndexOf("article.") + "article.".length;
  const completions = completionsAt(recovered, "m.eff", offset);
  assert(
    completions.some((c) => c.label === "revision"),
    JSON.stringify(completions),
  );
  const tokens = semanticClassifications(revision, "m.eff", text);
  assert(
    tokens.some((t) =>
      t.span.start === text.lastIndexOf("revision") &&
      t.type === "property"
    ),
  );
  assert(
    !completionsAt(revision, "m.eff", text.indexOf("article.id")).some((c) =>
      c.label === "expectedRevision"
    ),
  );
});

Deno.test("resource expressions preserve empty-channel execution, and accept acquisition blocks", () => {
  const prefix =
    `type Int = int\nservice Jobs { open(): { read: () ~> Int, close: () ~> void } }\n`;
  const revision = checked(
    prefix +
      "export const run = (): Int with Jobs.open ~> using (job = { const temporary = 1; Jobs.open() }) { job.read() } finally { job.close() }",
  );
  assert(revision.lowered("m")?.ok);
  assert(
    revision.checkedModule("m")?.functions.get("value:m#run")?.mode !== "pure",
  );
  const empty = checked(
    "type Int = int\nconst run = () ~> using (job = ({ read: () => 1, close: () => {} })) { job.read() } finally { job.close() }",
  );
  const ir = empty.lowered("m");
  assert(ir?.ok);
  const fn = ir.value.declarations.find((d) => d.name === "run");
  assert(fn?.kind === "function" && fn.type.execution === "effect");
  checked(
    "type Int = int\nconst using = (input: Int): Int => input\nexport const run = (): Int => using(1)",
  );
});

Deno.test("resource expressions retain scopes, data-only results, finalizer contracts and nested capture rejection", () => {
  const prefix =
    "type Int = int\nservice Jobs { open(): { read: () ~> Int, close: () ~> void } }\n";
  const NOT_DIRECT =
    "a scoped operation record may only be used as the direct receiver of an operation call";
  const NESTED =
    "a scoped operation cannot be called inside a function, a nested `using`, or a suspended job such as `retry`, `timeout`, or `all`; call it directly in this block";
  const NOT_RECORD =
    "acquisition must return a nonempty record of required operations";
  const cases: [string, string[][]][] = [
    [
      "using (job = job.read()) { 1 } finally {}",
      [["unknown-name/001", "unknown name `job`"]],
    ],
    [
      "using (job = Jobs.open()) { const local = 1; job.read() } finally { local }",
      [["unknown-name/001", "unknown name `local`"]],
    ],
    [
      "using (job = Jobs.open()) { job } finally { job.close() }",
      [["type-mismatch/010", "the use result must be data only"], [
        "type-mismatch/010",
        NOT_DIRECT,
      ]],
    ],
    [
      "using (job = Jobs.open()) { job.read() } finally { 1 }",
      [[
        "type-mismatch/003",
        "the release result has type int, but void is expected",
      ]],
    ],
    [
      "using (job = Jobs.open()) { const captured = () ~> job.read(); captured() } finally { job.close() }",
      [["type-mismatch/010", NESTED]],
    ],
    [
      "using (outer = Jobs.open()) { using (inner = Jobs.open()) { outer.read() } finally { inner.close() } } finally { outer.close() }",
      [["type-mismatch/010", NESTED]],
    ],
    [
      "using (outer = Jobs.open()) { using (inner = outer.read()) { 1 } finally {} } finally { outer.close() }",
      [["type-mismatch/010", NESTED], ["type-mismatch/010", NOT_RECORD]],
    ],
    [
      "using (job = Jobs.open()) { const read = job.read; read() } finally { job.close() }",
      [["type-mismatch/010", NOT_DIRECT]],
    ],
    [
      "using (job = Jobs.open()) { job.read() }",
      [["syntax/008", "expected `finally`, found end of file"]],
    ],
  ];
  for (const [expression, expected] of cases) {
    assertEquals(
      checked(prefix + `const run = () => ${expression}`, false).diagnostics
        .map((d) => [d.code, d.message]),
      expected,
      expression,
    );
  }
  checked(
    prefix +
      "const run = () ~> using (outer = Jobs.open()) { using (inner = Jobs.open()) { inner.read() } finally { inner.close() } } finally { outer.close() }",
  );
});

Deno.test("resource expressions share one source identity across two scopes and distinct IR parameters", () => {
  const text =
    "type Int = int\nservice Jobs { open(): { read: () ~> Int, close: () ~> void } }\nexport const run = (): Int with Jobs.open ~> using (job = Jobs.open()) { job.read() } finally { job.close() }";
  const revision = checked(text);
  const binding = text.indexOf("job =");
  assertEquals(referencesAt(revision, "m.eff", binding, undefined).length, 3);
  const renamed = renameAt(revision, "m.eff", binding, "resource");
  assert(renamed.ok, JSON.stringify(renamed));
  checked(applySourceEdits(text, renamed.value));
  for (const offset of [text.indexOf("job.read"), text.indexOf("job.close")]) {
    assertEquals(definitionAt(revision, "m.eff", offset)?.start, binding);
    assert(
      completionsAt(revision, "m.eff", offset).some((c) => c.label === "job"),
    );
    assert(sourceHoverAt(revision, "m.eff", offset)?.contract.includes("read"));
  }
  assert(
    !completionsAt(revision, "m.eff", text.indexOf("Jobs.open()", binding))
      .some((c) => c.label === "job"),
  );
  const ir = revision.lowered("m");
  assert(ir?.ok);
  assertEquals(
    [...validateRevision(revision, new Map([["m", ir]])).values()].flat(),
    [],
  );
  const fn = ir.value.declarations.find((d) => d.name === "run");
  assert(fn?.kind === "function" && fn.body.kind === "with-resource");
  assert(fn.body.use.parameters[0].id !== fn.body.release.parameters[0].id);
  const tokens = semanticClassifications(revision, "m.eff", text);
  for (const word of ["using", "finally"]) {
    assert(
      tokens.some((t) =>
        text.slice(t.span.start, t.span.end) === word && t.type === "keyword"
      ),
    );
  }
  for (const end of [binding, text.indexOf("finally"), text.length - 1]) {
    checked(text.slice(0, end), false);
  }
});
