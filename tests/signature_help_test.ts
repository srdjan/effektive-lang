import { assert, assertEquals } from "@std/assert";
import { lineStarts, Program, signatureHelpAt } from "../src/core/frontend.ts";
import { offsetToPosition } from "../src/lsp/positions.ts";
import { SERVER_CAPABILITIES } from "../src/lsp/protocol.ts";
import { makeHarness, uriOf } from "./lsp_helpers.ts";

const dependency = `export type Text = string
const consume = (value: Text): Text => value
export const entry = (payload): Text fails SchemaError => consume(payload.name)
`;
const consumer = `import { entry, Text } from "./dep.eff"
const alias = (entry)
const local = (left: Text, right: Text): Text => left
const constantUse: Text = local("first", "second")
const use = (raw: unknown): Text fails SchemaError => { const nestedAlias = entry; local(entry(raw), alias(raw)); nestedAlias(raw) }
`;

function revision() {
  const loaded = Program(undefined).update({
    set: {
      "effektive.json": "{}",
      "dep.eff": dependency,
      "main.eff": consumer,
    },
  });
  assert(loaded.ok);
  assertEquals(loaded.value.diagnostics, []);
  return loaded.value;
}

Deno.test("signature help follows direct, imported, and aliased function values", () => {
  const checked = revision();
  const direct = signatureHelpAt(
    checked,
    "main.eff",
    consumer.indexOf("entry(raw") + "entry(".length,
  );
  assertEquals(direct, {
    label: "entry(payload: unknown -> { name: Text }): Text fails SchemaError",
    parameters: [{
      label: "payload: unknown -> { name: Text }",
      documentation:
        "This entry accepts unknown input and validates it as { name: Text }.",
    }],
    activeParameter: 0,
  });
  const constant = signatureHelpAt(
    checked,
    "main.eff",
    consumer.indexOf('local("first"') + "local(".length,
  );
  assertEquals(constant?.parameters, [
    { label: "left: Text" },
    { label: "right: Text" },
  ]);
  const alias = signatureHelpAt(
    checked,
    "main.eff",
    consumer.indexOf("alias(raw") + "alias(".length,
  );
  assertEquals(alias?.parameters, direct?.parameters);
  assert(alias?.label.startsWith("alias(payload:"));
  const nestedAlias = signatureHelpAt(
    checked,
    "main.eff",
    consumer.indexOf("nestedAlias(raw") + "nestedAlias(".length,
  );
  assertEquals(nestedAlias?.parameters, direct?.parameters);
  assert(nestedAlias?.label.startsWith("nestedAlias(payload:"));
});

Deno.test("signature help selects nested calls and the active parameter", () => {
  const checked = revision();
  const second = signatureHelpAt(
    checked,
    "main.eff",
    consumer.indexOf("local(entry(raw),") + "local(entry(raw),".length,
  );
  assertEquals(second, {
    label: "local(left: Text, right: Text): Text",
    parameters: [{ label: "left: Text" }, { label: "right: Text" }],
    activeParameter: 1,
  });
});

Deno.test("signature help tolerates an incomplete argument list", () => {
  const text = consumer.replace("nestedAlias(raw) }", "nestedAlias(");
  const loaded = Program(undefined).update({
    set: {
      "effektive.json": "{}",
      "dep.eff": dependency,
      "main.eff": text,
    },
  });
  assert(loaded.ok);
  const help = signatureHelpAt(loaded.value, "main.eff", text.length - 1);
  assert(help?.label.startsWith("nestedAlias(payload:"));
});

Deno.test("signature help does not treat a factory call as an alias", () => {
  const text = `type Int = int
const make = (wrongName: Int): (value: Int) => Int => (value: Int): Int => value
const topLevel = make(1)
const use = (): Int => { const local = make(2); local(3) + topLevel(4) }
const nested = (): Int => make(0)(1)
`;
  const loaded = Program(undefined).update({
    set: { "effektive.json": "{}", "main.eff": text },
  });
  assert(loaded.ok);
  assertEquals(loaded.value.diagnostics, []);
  for (const name of ["local", "topLevel", "make(0)"]) {
    const call = `${name}(`;
    const help = signatureHelpAt(
      loaded.value,
      "main.eff",
      text.lastIndexOf(call) + call.length,
    );
    assertEquals(help, {
      label: `${name}(arg1: Int): Int`,
      parameters: [{ label: "arg1: Int" }],
      activeParameter: 0,
    });
  }
});

Deno.test("LSP publishes and serves signature help", () => {
  assertEquals(SERVER_CAPABILITIES.signatureHelpProvider, {
    triggerCharacters: ["(", ","],
  });
  const root = "/work/signature";
  const uri = uriOf(`${root}/main.eff`);
  const harness = makeHarness({
    files: {
      [`${root}/effektive.json`]: "{}",
      [`${root}/dep.eff`]: dependency,
      [`${root}/main.eff`]: consumer,
    },
  });
  harness.start();
  harness.deliver({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: {
      textDocument: {
        uri,
        languageId: "effektive",
        version: 1,
        text: consumer,
      },
    },
  });
  const offset = consumer.indexOf("local(entry(raw),") +
    "local(entry(raw),".length;
  harness.deliver({
    jsonrpc: "2.0",
    id: 1,
    method: "textDocument/signatureHelp",
    params: {
      textDocument: { uri },
      position: offsetToPosition(consumer, lineStarts(consumer), offset),
      context: { triggerKind: 2, triggerCharacter: "," },
    },
  });
  const response = harness.responses(1)[0];
  assert(response !== undefined && "result" in response);
  assertEquals(response.result, {
    signatures: [{
      label: "local(left: Text, right: Text): Text",
      parameters: [{ label: "left: Text" }, { label: "right: Text" }],
    }],
    activeSignature: 0,
    activeParameter: 1,
  });
});

Deno.test("PRU5: signatureHelpAt renders error types as unknown (error)", () => {
  const source = [
    "const bad = (x: MissingParam): MissingResult => x",
    "const use = () => bad(1)",
    "",
  ].join("\n");
  const rev = Program("").update({
    set: { "effektive.json": "{}", "m.eff": source },
  });
  assert(rev.ok);
  const help = signatureHelpAt(
    rev.value,
    "m.eff",
    source.indexOf("bad(1)") + "bad(".length,
  );
  assert(help !== undefined);
  assertEquals(help.parameters, [{ label: "x: unknown (error)" }]);
  assertEquals(help.label, "bad(x: unknown (error)): unknown (error)");
  assert(!help.label.includes("<error>"));
});

Deno.test("signatureHelpAt prefixes service method labels with readonly or idempotent", () => {
  const source = `type Int = int
error Stop = {}
service S {
  readonly read(id: Int): Int fails Stop
  idempotent write(id: Int): void
  tick(id: Int): void
}
const f = (): Int fails Stop with S.read | S.write | S.tick => {
  S.write(1)
  S.tick(1)
  S.read(1)
}
`;
  const rev = Program("").update({
    set: { "effektive.json": "{}", "m.eff": source },
  });
  assert(rev.ok);
  assertEquals(
    signatureHelpAt(
      rev.value,
      "m.eff",
      source.indexOf("S.read(1)") + "S.read(".length,
    )?.label,
    "readonly S.read(id: Int): Int fails Stop",
  );
  assertEquals(
    signatureHelpAt(
      rev.value,
      "m.eff",
      source.indexOf("S.write(1)") + "S.write(".length,
    )?.label,
    "idempotent S.write(id: Int): void",
  );
  assertEquals(
    signatureHelpAt(
      rev.value,
      "m.eff",
      source.indexOf("S.tick(1)") + "S.tick(".length,
    )?.label,
    "S.tick(id: Int): void",
  );

  // Cross-module service method lookup preserves replayability prefix and parameter names.
  const cross = Program("").update({
    set: {
      "effektive.json": "{}",
      "svc.eff":
        "export type Id = string\nexport service Remote { readonly load(userId: Id): Id }\n",
      "main.eff":
        'imports Remote from "./svc.eff"\nimport { Id } from "./svc.eff"\nexport const f = (id: Id): Id => Remote.load(id)\n',
    },
  });
  assert(cross.ok);
  const crossSource =
    'imports Remote from "./svc.eff"\nimport { Id } from "./svc.eff"\nexport const f = (id: Id): Id => Remote.load(id)\n';
  assertEquals(
    signatureHelpAt(
      cross.value,
      "main.eff",
      crossSource.indexOf("Remote.load(id)") + "Remote.load(".length,
    )?.label,
    "readonly Remote.load(userId: Id): Id",
  );
});
