// Wave 5 (E4) tests: Static Information-Flow Secrecy
// - `secret type` & `sealed secret type` declarations and opacity
// - Deep sink blocking (`secret/001`) on errors, log, schemaEncode, schemaDecode
// - Explicit `declassify(x)` (direct-only, non-shadowable, sealed-owner checked)
// - Transitive `forbidDeclassify`, `--matrix` `D`, `effektive diff`, editor & highlighter
// - Independent validator parity across all 8 new rejection sites + Effect Redacted emission

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Expr, ModuleIR, Type, TypeDecl } from "../src/core/ir.ts";
import { sourceHoverAt } from "../src/core/frontend.ts";
import {
  analyzeArchitectureMatrix,
  buildProjectInterface,
  checkProject,
  completionsAt,
  diffProjectInterfaces,
  emitModule,
  formatArchitectureMatrix,
  memoryHost,
  parseProjectInterface,
  Program,
  serializeProjectInterface,
} from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { highlightTokens } from "../playground/src/highlight.ts";
import { assertValidProject } from "./helpers.ts";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function mut<T>(value: T): Mutable<T> {
  return value as Mutable<T>;
}

const PRELUDE =
  "type Int = int\ntype Num = number\ntype Text = string\ntype Flag = boolean\n";

function checkFiles(files: Record<string, string>, entries?: string[]) {
  const all = { "effektive.json": "{}", ...files };
  const targets = entries ??
    Object.keys(all).filter((path) => path.endsWith(".eff"));
  const checked = checkProject(memoryHost(all), "", targets);
  assert(checked.ok, JSON.stringify(checked));
  return checked.value;
}

function checkSingle(source: string) {
  return checkFiles({ "main.eff": `${PRELUDE}${source}` }, ["main.eff"]);
}

function codesOf(source: string): string[] {
  return checkSingle(source).diagnostics.map((d) => d.code);
}

function lowerValid(
  files: Record<string, string>,
  entry = "main",
): { ir: ModuleIR; sources: Map<string, string> } {
  const all: Record<string, string> = { "effektive.json": "{}", ...files };
  const entries = Object.keys(all).filter((path) => path.endsWith(".eff"));
  const checked = checkProject(memoryHost(all), "", entries);
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(
    checked.value.diagnostics,
    [],
    JSON.stringify(checked.value.diagnostics),
  );
  const lowered = assertValidProject(checked.value);
  const mod = lowered.get(entry);
  assert(mod !== undefined && mod.ok);
  const sources = new Map<string, string>();
  for (const [k, v] of Object.entries(all)) {
    if (k.endsWith(".eff")) sources.set(k, v);
  }
  assertEquals(validateModule(mod.value, sources), []);
  return { ir: structuredClone(mod.value), sources };
}

function emitValid(source: string): string {
  const { ir } = lowerValid({ "main.eff": `${PRELUDE}${source}` });
  const emitted = emitModule(ir);
  assert(emitted.ok, JSON.stringify(emitted));
  return emitted.value.text;
}

// ------------------------------------------------------------------ Declarations

Deno.test("secret type declarations accept data-only identities in all modifier orders", () => {
  const emitted = emitValid(`
export secret type ApiKey = string
export sealed secret type Token = string where (s) => len(s) > 0
export secret sealed type Pin = int where (n) => n >= 1000
export secret type Creds = { user: Text, pass: Text }
export secret type Role = "admin" | "user"
export type AliasKey = ApiKey

export const mk = (): Token => Token("sk-live")
export const mkPin = (): Pin => Pin(1234)
export const mkCreds = (): Creds => Creds({ user: "a", pass: "b" })
export const mkRole = (): Role => Role("admin")
export const unwrapAlias = (k: AliasKey): Text => declassify(k)
export const unwrapToken = (t: Token): Text => declassify(t)
export const unwrapCreds = (c: Creds): Text => declassify(c).pass
export const secret: Int = 1
export const useLocalSecret = (): Int => {
  const secret = 2
  secret + 1
}
export type SecretField = { secret: Text }
export const rec: SecretField = { secret: "ok" }
`);
  assertStringIncludes(emitted, "Redacted");
  assertStringIncludes(emitted, "Schema.RedactedFromValue(Schema.String)");
  assertStringIncludes(emitted, "Redacted.make<string>");
  assertStringIncludes(
    emitted,
    'Redacted.make<"admin" | "user">("admin" as const)',
  );
  assertStringIncludes(emitted, "Redacted.value(");
  assertStringIncludes(emitted, "$sealed<typeof $TokenBrand>()");
});

Deno.test("secret rejects tagged, transparent aliases, non-data bases, and recursion", () => {
  assertEquals(codesOf("secret tagged type T = { a: Text }\n"), [
    "declaration/017",
  ]);
  assertEquals(codesOf("sealed secret tagged type T = { a: Text }\n"), [
    "declaration/017",
  ]);
  assertEquals(codesOf("secret sealed tagged type T = { a: Text }\n"), [
    "declaration/017",
  ]);
  assertEquals(codesOf("secret type Alias = Text\n"), ["declaration/017"]);
  assertEquals(codesOf("secret type U = Int | Text\n"), ["declaration/017"]);
  assertEquals(codesOf("secret type Fn = () => Int\n"), ["declaration/017"]);
  assertEquals(codesOf("secret type Eff = Effect<Text>\n"), [
    "declaration/017",
  ]);
  assertEquals(codesOf("secret type WrapFn = { f: () => Int }\n"), [
    "declaration/017",
  ]);
  assertEquals(codesOf("secret type Unk = unknown\n"), ["declaration/017"]);
  assertEquals(codesOf("secret type Empty = void\n"), ["declaration/017"]);
  assertEquals(codesOf("secret type Rec = { next?: Rec }\n"), [
    "declaration/007",
  ]);
});

Deno.test("declassify cannot be shadowed", () => {
  const codes = codesOf("const declassify = 1\n");
  assert(codes.includes("declaration/002"), JSON.stringify(codes));
});

// ------------------------------------------------------------------ Opacity & non-interference

Deno.test("secret types are strictly opaque without declassify", () => {
  const base = `
secret type ApiKey = string
secret type NonEmptyKey = string where (s) => len(s) > 0
secret type Pin = int
secret type SecretFlag = boolean
secret type Creds = { user: Text, pass: Text }
secret type SecretList = Int[]
secret type Role = "admin" | "user"
type Wrapped = { key: ApiKey }
`;
  // No implicit widening
  assertEquals(
    codesOf(`${base}const widen = (k: ApiKey): Text => k\n`),
    ["type-mismatch/003"],
  );
  // No implicit adoption (plain, refined, or record literal)
  assertEquals(
    codesOf(`${base}const adopt: ApiKey = "raw"\n`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`${base}const adoptRefined: NonEmptyKey = "raw"\n`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`${base}const adoptRec: Creds = { user: "a", pass: "b" }\n`),
    ["type-mismatch/003"],
  );
  // No field read or record update
  assertEquals(
    codesOf(`${base}const readPass = (c: Creds): Text => c.pass\n`),
    ["type-mismatch/006"],
  );
  assertEquals(
    codesOf(
      `${base}const upd = (c: Creds): Creds => ({ ...c, pass: "x" })\n`,
    ),
    ["type-mismatch/005"],
  );
  // No builtin inspection on secrets
  assertEquals(
    codesOf(`${base}const f = (k: ApiKey): Int => len(k)\n`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`${base}const f = (p: Pin): Text => text(p)\n`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`${base}const f = (xs: SecretList): Option<Int> => at(xs, 0)\n`),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(`${base}const f = (xs: SecretList) => sort(xs)\n`),
    ["type-mismatch/003"],
  );
  // No arithmetic, concatenation, ordering, equality, boolean branch, or match
  assertEquals(
    codesOf(`${base}const f = (a: Pin, b: Pin): Pin => a + b\n`),
    ["type-mismatch/007"],
  );
  assertEquals(
    codesOf(`${base}const f = (a: ApiKey, b: ApiKey): ApiKey => a + b\n`),
    ["type-mismatch/007"],
  );
  assertEquals(
    codesOf(`${base}const f = (a: Pin, b: Pin): Flag => a < b\n`),
    ["type-mismatch/007"],
  );
  assertEquals(
    codesOf(`${base}const f = (a: ApiKey, b: ApiKey): Flag => a === b\n`),
    ["type-mismatch/007"],
  );
  assertEquals(
    codesOf(`${base}const f = (a: ApiKey, b: ApiKey): Flag => a !== b\n`),
    ["type-mismatch/007"],
  );
  assertEquals(
    codesOf(`${base}const f = (a: Wrapped, b: Wrapped): Flag => a === b\n`),
    ["type-mismatch/007"],
  );
  assertEquals(
    codesOf(
      `${base}const f = (b: SecretFlag): Int => if (b) { 1 } else { 0 }\n`,
    ),
    ["type-mismatch/007"],
  );
  assertEquals(
    codesOf(
      `${base}const f = (r: Role): Int => match r { "admin" => 1, "user" => 2 }\n`,
    ),
    ["pattern/004"],
  );
});

Deno.test("checked calls reject raw base values for secret parameters while accepting secret values", () => {
  const bad = checkFiles({
    "main.eff": `${PRELUDE}
export secret type ApiKey = string
export const checkKey = (key: ApiKey): Int => 1
export const badCall = (): Int => checkKey("raw")
`,
  });
  assertEquals(bad.diagnostics.map((d) => d.code), ["type-mismatch/003"]);
});

// ------------------------------------------------------------------ Deep sinks (secret/001)

Deno.test("secret/001 blocks secret values in errors, logs, schemaEncode, and schemaDecode inputs", () => {
  const base = `
secret type ApiKey = string
type Req = { key: ApiKey, note: Text }
type AliasKey = ApiKey
`;
  // Direct and nested error fields
  assertEquals(
    codesOf(`${base}error E1 = { key: ApiKey }\n`),
    ["secret/001"],
  );
  assertEquals(
    codesOf(`${base}error E2 = { req: Option<Req> }\n`),
    ["secret/001"],
  );
  assertEquals(
    codesOf(`${base}error E3 = { k: AliasKey }\n`),
    ["secret/001"],
  );
  // log message and log fields (direct and nested)
  assertEquals(
    codesOf(`${base}const f = (k: ApiKey) ~> log(k)\n`),
    ["secret/001"],
  );
  assertEquals(
    codesOf(
      `${base}const f = (k: ApiKey) ~> log("hi", { fields: { k: k } })\n`,
    ),
    ["secret/001"],
  );
  assertEquals(
    codesOf(
      `${base}const f = (r: Req) ~> log("hi", { fields: { list: [r] } })\n`,
    ),
    ["secret/001"],
  );
  // schemaEncode (direct and nested)
  assertEquals(
    codesOf(
      `${base}const s: Schema<ApiKey> = schema()\nconst f = (k: ApiKey) ~> schemaEncode(s, k)\n`,
    ),
    ["secret/001"],
  );
  assertEquals(
    codesOf(
      `${base}const s: Schema<Req> = schema()\nconst f = (r: Req) ~> schemaEncode(s, r)\n`,
    ),
    ["secret/001"],
  );
  // schemaDecode raw secret input laundering
  assertEquals(
    codesOf(
      `${base}const s: Schema<Text> = schema()\nconst f = (k: ApiKey) ~> schemaDecode(s, k)\n`,
    ),
    ["secret/001"],
  );
  assertEquals(
    codesOf(
      `${base}const s: Schema<Text> = schema()\nconst f = (r: Req) ~> schemaDecode(s, r)\n`,
    ),
    ["secret/001"],
  );
});

Deno.test("clean domain code passes secrets across services, schemas, Option, and Ref without declassify", () => {
  const emitted = emitValid(`
export secret type ApiKey = string where (s) => len(s) > 0
export type AuthReq = { apiKey: ApiKey, tenant: Text }
export service Vault {
  readonly verify(key: ApiKey): Flag
}
export const reqSchema: Schema<AuthReq> = schema()
export const optSchema: Schema<Option<ApiKey>> = schema()
export const decodeReq = (raw: unknown): AuthReq fails SchemaError ~> schemaDecode(reqSchema, raw)
export const makeReq = (req: AuthReq): AuthReq fails SchemaIssue ~> schemaMake(reqSchema, req)
export const handle = (raw: unknown): Flag fails SchemaError with Vault.verify ~> {
  const req = schemaDecode(reqSchema, raw)
  const r = makeRef(req.apiKey)
  const k = getRef(r)
  Vault.verify(k)
}
`);
  assertStringIncludes(emitted, "Schema.Codec.Encoded<typeof AuthReq>");
  assertStringIncludes(emitted, "> = AuthReq;");
  assertStringIncludes(
    emitted,
    "Option.Option<Schema.Codec.Encoded<typeof ApiKey>>",
  );
  assertStringIncludes(emitted, "> = Schema.Option(ApiKey);");
});

// ------------------------------------------------------------------ declassify rules

Deno.test("declassify rejects non-secrets, pipelines, and foreign sealed secrets", () => {
  assertEquals(
    codesOf('const x = declassify("plain")\n'),
    ["type-mismatch/003"],
  );
  assertEquals(
    codesOf(
      'secret type ApiKey = string\nconst x = ApiKey("a") |> declassify\n',
    ),
    ["type-mismatch/010"],
  );

  // Foreign sealed secret rejected with sealed/001
  const foreignSealed = checkFiles({
    "auth.eff": `export type Text = string
export sealed secret type Token = string
export const issue = (s: Text): Token => Token(s)
export const expose = (t: Token): Text => declassify(t)
`,
    "app.eff": `import { Text, Token } from "./auth.eff"
export const steal = (t: Token): Text => declassify(t)
`,
  });
  assertEquals(
    foreignSealed.diagnostics.map((d) => d.code),
    ["sealed/001"],
  );

  // Foreign non-sealed secret CAN be constructed and declassified
  const foreignOpen = lowerValid({
    "auth.eff": `export type Text = string
export secret type ApiKey = string
`,
    "app.eff": `import { ApiKey, Text } from "./auth.eff"
export const roundtrip = (s: Text): Text => declassify(ApiKey(s))
`,
  }, "app");
  assert(foreignOpen.ir.version === 15);
});

// ------------------------------------------------------------------ Architecture rules, matrix, diff

Deno.test("forbidDeclassify blocks direct and transitive declassify and updates incrementally", () => {
  const program = Program(undefined);
  const first = program.update({
    set: {
      "effektive.json": JSON.stringify({
        architecture: [{ from: "domain", forbidDeclassify: true }],
      }),
      "auth.eff": `export type Text = string
export secret type ApiKey = string
export const safeHelper = (k: ApiKey): ApiKey => k
`,
      "domain.eff": `import { ApiKey, safeHelper } from "./auth.eff"
export const run = (k: ApiKey): ApiKey => safeHelper(k)
`,
    },
  });
  assert(first.ok);
  assertEquals(first.value.diagnostics, []);

  // Now auth.eff starts calling declassify transitively -> domain.eff must fail!
  const second = program.update({
    set: {
      "auth.eff": `export type Text = string
export secret type ApiKey = string
export const safeHelper = (k: ApiKey): ApiKey => ApiKey(declassify(k))
`,
    },
  });
  assert(second.ok);
  assertEquals(
    second.value.diagnostics.map((d) => d.code),
    ["requirement-contract/004"],
  );
  assertStringIncludes(
    second.value.diagnostics[0].message,
    "calls `declassify`",
  );
  assert(
    (second.value.diagnostics[0].related?.length ?? 0) > 0,
    "expected related spans pointing to transitive declassify call",
  );

  // Invalid config type for forbidDeclassify
  const invalidConfig = checkProject(
    memoryHost({
      "effektive.json": JSON.stringify({
        architecture: [{ from: "domain", forbidDeclassify: "yes" }],
      }),
      "domain.eff": "export type Int = int\n",
    }),
    "",
    ["domain.eff"],
  );
  assert(!invalidConfig.ok);
});

Deno.test("architecture matrix surfaces Declassify (D) column and legend", () => {
  const checked = checkFiles({
    "auth.eff": `export type Text = string
export secret type ApiKey = string
export const forward = (k: ApiKey): ApiKey => k
export const header = (k: ApiKey): Text => declassify(k)
`,
  });
  assertEquals(checked.diagnostics, []);
  const matrix = analyzeArchitectureMatrix(checked);
  assertEquals(
    formatArchitectureMatrix(matrix),
    [
      "Axiomatic Design Matrix (uncoupled): 2 exports, 1 dependency",
      "FR            Mode  Declassify",
      "auth#forward  pure  .",
      "auth#header   pure  D",
      "legend: R=readonly  I=idempotent  W=write  S=Scope  C=Clock  N=Random  D=Declassify  .=none",
      "",
    ].join("\n"),
  );
});

Deno.test("effektive diff classifies declassify additions as MAJOR, removals as MINOR, and secret toggles as MAJOR", () => {
  const beforeChecked = checkFiles({
    "auth.eff": `export type Text = string
export secret type ApiKey = string
export type PublicId = string
export const useKey = (k: ApiKey): ApiKey => k
export const readKey = (k: ApiKey): Text => declassify(k)
`,
  });
  const afterChecked = checkFiles({
    "auth.eff": `export type Text = string
export type ApiKey = string
export secret type PublicId = string
export const useKey = (k: PublicId): PublicId => PublicId(declassify(k))
export const readKey = (k: ApiKey): Text => k
`,
  });
  const beforeIface = buildProjectInterface(beforeChecked);
  const afterIface = buildProjectInterface(afterChecked);

  // Round-trip interface snapshot serialization & parsing with `declassify: true`
  const roundTripped = parseProjectInterface(
    serializeProjectInterface(beforeIface),
  );
  assert(roundTripped.ok, JSON.stringify(roundTripped));
  assertEquals(roundTripped.value, beforeIface);

  const diff = diffProjectInterfaces(beforeIface, afterIface);
  assertEquals(diff.bump, "major");
  assert(
    diff.changes.some((c) =>
      c.kind === "value" && c.name === "useKey" && c.level === "major" &&
      c.summary === "added secret declassification"
    ),
    JSON.stringify(diff.changes),
  );
  assert(
    diff.changes.some((c) =>
      c.kind === "value" && c.name === "readKey" && c.level === "minor" &&
      c.summary === "removed secret declassification"
    ),
    JSON.stringify(diff.changes),
  );
  assert(
    diff.changes.some((c) =>
      c.kind === "type" && c.name === "ApiKey" && c.level === "major" &&
      c.summary === "removed secret modifier from type"
    ),
    JSON.stringify(diff.changes),
  );
  assert(
    diff.changes.some((c) =>
      c.kind === "type" && c.name === "PublicId" && c.level === "major" &&
      c.summary === "marked previously public type as secret"
    ),
    JSON.stringify(diff.changes),
  );
});

// ------------------------------------------------------------------ Editor & highlighter

Deno.test("editor hover, completions, and playground highlighter recognize secret and declassify", () => {
  const source = `export type Text = string
export secret type ApiKey = string
export sealed secret type Token = string
export const f = (k: ApiKey, t: Token): Text => declassify(k)
`;
  const program = Program(undefined);
  const rev = program.update({
    set: { "effektive.json": "{}", "m.eff": source },
  });
  assert(rev.ok);
  assertEquals(rev.value.diagnostics, []);

  const apiKeyHover = sourceHoverAt(
    rev.value,
    "m.eff",
    source.indexOf("ApiKey,"),
  );
  assertEquals(apiKeyHover?.contract, "secret type ApiKey");
  const tokenHover = sourceHoverAt(
    rev.value,
    "m.eff",
    source.indexOf("Token)"),
  );
  assertEquals(tokenHover?.contract, "sealed secret type Token");

  const startRev = program.update({
    set: { "effektive.json": "{}", "m.eff": "sec" },
  });
  assert(startRev.ok);
  assert(
    completionsAt(startRev.value, "m.eff", 3).some((c) =>
      c.label === "secret" && c.kind === "keyword"
    ),
  );

  const afterSecretRev = program.update({
    set: { "effektive.json": "{}", "m.eff": "secret " },
  });
  assert(afterSecretRev.ok);
  const afterSecret = completionsAt(afterSecretRev.value, "m.eff", 7).map((c) =>
    c.label
  );
  assert(afterSecret.includes("sealed") && afterSecret.includes("type"));

  const tokens = highlightTokens(source);
  const at = (needle: string) => {
    const pos = source.indexOf(needle);
    return tokens.find((r) => r.from === pos)?.kind;
  };
  assertEquals(at("secret type"), "keyword");
  assertEquals(at("sealed secret"), "keyword");
  assertEquals(at("declassify"), "builtin");
});

// ------------------------------------------------------------------ Validator parity (all 8 new rejection sites!)

Deno.test("validator rejects all forged secret and declassify violations (sites 1-8 + opacity)", () => {
  const messagesOf = (ir: ModuleIR, sources: ReadonlyMap<string, string>) =>
    validateModule(ir, sources).map((d) => `${d.code} ${d.message}`);

  // Site 1: definition.secret on alias / non-true / combined with tagged
  {
    const { ir, sources } = lowerValid({
      "main.eff": `${PRELUDE}export type Alias = Text\n`,
    });
    const decl = ir.declarations.find((d): d is TypeDecl =>
      d.kind === "type" && d.name === "Alias"
    )!;
    (decl.definition as unknown as Record<string, unknown>).secret = true;
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) =>
        m.includes("secret must be true and belongs only to a non-tagged type")
      ),
      JSON.stringify(msgs),
    );
  }
  {
    const { ir, sources } = lowerValid({
      "main.eff": `${PRELUDE}export tagged type Box = { x: Int }\n`,
    });
    const decl = ir.declarations.find((d): d is TypeDecl =>
      d.kind === "type" && d.name === "Box"
    )!;
    (decl.definition as unknown as Record<string, unknown>).secret = true;
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) =>
        m.includes("secret must be true and belongs only to a non-tagged type")
      ),
      JSON.stringify(msgs),
    );
  }

  // Site 2: definition.secret wrapping non-data-only base (function type)
  {
    const { ir, sources } = lowerValid({
      "main.eff": `${PRELUDE}export secret type ApiKey = string\n`,
    });
    const decl = ir.declarations.find((d): d is TypeDecl =>
      d.kind === "type" && d.name === "ApiKey"
    )!;
    assert(decl.definition.kind === "nominal");
    mut(decl.definition).base = {
      kind: "function",
      execution: "pure",
      parameters: [],
      result: { kind: "primitive", name: "int" },
      effects: { failures: [], requirements: [] },
    };
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) =>
        m.includes("a secret type must wrap schema-compatible data")
      ),
      JSON.stringify(msgs),
    );
  }

  // Site 3: error declaration field holding a secret type
  {
    const { ir, sources } = lowerValid({
      "main.eff":
        `${PRELUDE}export secret type ApiKey = string\nexport error E = { msg: Text }\n`,
    });
    const err = ir.declarations.find((d) =>
      d.kind === "error" && d.name === "E"
    )!;
    assert(err.kind === "error");
    mut(err.fields[0]).type = { kind: "named", id: "type:main#ApiKey" };
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) => m.includes("error field msg cannot hold a secret type")),
      JSON.stringify(msgs),
    );
  }

  // Site 4: declassify on a non-secret value
  {
    const { ir, sources } = lowerValid({
      "main.eff":
        `${PRELUDE}export secret type ApiKey = string\nexport const f = (k: ApiKey): Text => declassify(k)\n`,
    });
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "f"
    )!;
    assert(fn.kind === "function");
    mut(fn.parameters[0]).type = { kind: "primitive", name: "string" };
    (fn.type.parameters as Type[])[0] = { kind: "primitive", name: "string" };
    assert(fn.body.kind === "declassify");
    mut(fn.body.value).type = { kind: "primitive", name: "string" };
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) => m.includes("declassify expects a secret type")),
      JSON.stringify(msgs),
    );
  }

  // Site 5: declassify on a foreign sealed secret type
  {
    const { ir, sources } = lowerValid({
      "auth.eff": `export type Text = string
export secret type Token = string
`,
      "main.eff": `import { Text, Token } from "./auth.eff"
export const f = (t: Token): Text => declassify(t)
`,
    });
    const importedToken = ir.imports
      .flatMap((imp) => imp.types)
      .find((t) => t.id === "type:auth#Token")!;
    assert(importedToken.definition.kind === "nominal");
    (importedToken.definition as unknown as Record<string, unknown>).sealed =
      true;
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) =>
        m.includes("cannot declassify the foreign sealed secret type")
      ),
      JSON.stringify(msgs),
    );
  }

  // Site 6: log field holding a secret type
  {
    const { ir, sources } = lowerValid({
      "main.eff": `${PRELUDE}export secret type ApiKey = string
export const f = (k: ApiKey, s: Text): void ~> log("ok", { fields: { x: s } })
`,
    });
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "f"
    )!;
    assert(fn.kind === "function" && fn.body.kind === "log");
    assert(fn.body.fields !== null && fn.body.fields.kind === "record");
    const secretType: Type = { kind: "named", id: "type:main#ApiKey" };
    mut(fn.body.fields.fields[0].value).type = secretType;
    if (fn.body.fields.fields[0].value.kind === "reference") {
      mut(fn.body.fields.fields[0].value).target = fn.parameters[0].id;
    }
    mut(fn.body.fields).type = {
      kind: "record",
      fields: [{ name: "x", type: secretType, optional: false }],
    };
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) => m.includes("log field x cannot hold a secret type")),
      JSON.stringify(msgs),
    );
  }

  // Site 7: schema-decode input holding a secret type
  {
    const { ir, sources } = lowerValid({
      "main.eff": `${PRELUDE}export secret type ApiKey = string
const s: Schema<Text> = schema()
export const f = (k: ApiKey, raw: unknown): Text fails SchemaError ~> schemaDecode(s, raw)
`,
    });
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "f"
    )!;
    assert(fn.kind === "function" && fn.body.kind === "schema-decode");
    const secretType: Type = { kind: "named", id: "type:main#ApiKey" };
    mut(fn.body.input).type = secretType;
    if (fn.body.input.kind === "reference") {
      mut(fn.body.input).target = fn.parameters[0].id;
    }
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) =>
        m.includes("schemaDecode input cannot hold a secret type")
      ),
      JSON.stringify(msgs),
    );
  }

  // Site 8: schema-encode serializing a secret type
  {
    const { ir, sources } = lowerValid({
      "main.eff": `${PRELUDE}export secret type ApiKey = string
const keySchema: Schema<ApiKey> = schema()
const textSchema: Schema<Text> = schema()
export const f = (k: ApiKey, s: Text): Text fails SchemaError ~> schemaEncode(textSchema, s)
`,
    });
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "f"
    )!;
    const ks = ir.declarations.find((d) =>
      d.kind === "constant" && d.name === "keySchema"
    )!;
    assert(
      fn.kind === "function" && fn.body.kind === "schema-encode" &&
        ks.kind === "constant",
    );
    const secretType: Type = { kind: "named", id: "type:main#ApiKey" };
    mut(fn.body.schema).type = ks.type;
    if (fn.body.schema.kind === "reference") {
      mut(fn.body.schema).target = ks.id;
    }
    mut(fn.body.input).type = secretType;
    if (fn.body.input.kind === "reference") {
      mut(fn.body.input).target = fn.parameters[0].id;
    }
    mut(fn.body).type = secretType;
    mut(fn.type).result = secretType;
    const msgs = messagesOf(ir, sources);
    assert(
      msgs.some((m) =>
        m.includes("schemaEncode cannot serialize a secret type")
      ),
      JSON.stringify(msgs),
    );
  }

  // Forged equality (`===`) on secrets is rejected by validator too
  {
    const { ir, sources } = lowerValid({
      "main.eff": `${PRELUDE}export secret type ApiKey = string
export const f = (a: ApiKey, b: ApiKey): Flag => declassify(a) === declassify(b)
`,
    });
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "f"
    )!;
    assert(fn.kind === "function" && fn.body.kind === "binary");
    const secretType: Type = { kind: "named", id: "type:main#ApiKey" };
    const refExpr = (target: `local:${string}`): Expr => ({
      kind: "reference",
      target,
      type: secretType,
      execution: "pure",
      effects: { failures: [], requirements: [] },
      span: fn.body.span,
    });
    mut(fn.body).left = refExpr(fn.parameters[0].id);
    mut(fn.body).right = refExpr(fn.parameters[1].id);
    const msgs = messagesOf(ir, sources);
    assert(msgs.length > 0, "expected validator to reject secret === secret");
  }
});
