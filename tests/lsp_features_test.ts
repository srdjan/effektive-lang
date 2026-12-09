import { TypeScriptOutputs } from "../src/core/typescript.ts";
const outputs = new TypeScriptOutputs();
// Fast tests of the language features, driven in process through the
// harness on the examples: hover, definition, document symbols, generated
// TypeScript, save, and stats.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { lineStarts, Program, SEMANTIC_TOKEN_TYPES } from "../src/core/mod.ts";
import { isWorkspaceInput } from "../src/host/workspace.ts";
import type { OutgoingMessage, ResponseMessage } from "../src/lsp/jsonrpc.ts";
import { LanguageServer, type ServerPorts } from "../src/lsp/server.ts";
import { memoryIo } from "./cli_helpers.ts";
import type {
  DocumentSymbol,
  GeneratedTypeScriptResult,
  Hover,
  Location,
  Position,
  Range,
  StatsResult,
} from "../src/lsp/protocol.ts";
import {
  didChangeFull,
  didClose,
  didOpen,
  exampleFiles,
  exampleFilesAt,
  exampleUri,
  type Harness,
  HARNESS_MEMORY,
  makeHarness,
  notification,
  request,
  ROOT,
  uriOf,
  watched,
} from "./lsp_helpers.ts";

const MAIN = exampleUri("main.eff");
const USERS = exampleUri("users.eff");
const USERS_SERVICE = exampleUri("users-service.eff");
const PROVIDERS = exampleUri("host/providers.effi");
const MAIN_TEXT = exampleFiles()["main.eff"];
const USERS_TEXT = exampleFiles()["users.eff"];
const USERS_SERVICE_TEXT = exampleFiles()["users-service.eff"];
const PROVIDERS_TEXT = exampleFiles()["host/providers.effi"];
const MAIN_BROKEN = MAIN_TEXT.replace('displayName("u1")', "displayName(1)");
const USERS_BROKEN = USERS_TEXT.replace("Users.save(renamed)", "Users.save(1)");

function started(options?: unknown): Harness {
  const h = makeHarness();
  h.start(options);
  return h;
}

function result(message: ResponseMessage | undefined): unknown {
  assert(message !== undefined && "result" in message, JSON.stringify(message));
  return message.result;
}

/** The position of the first `needle` in `text`, plus `within` characters. */
function at(text: string, needle: string, within = 0): Position {
  const offset = text.indexOf(needle);
  assert(offset >= 0, needle);
  const before = text.slice(0, offset).split("\n");
  const line = before.length - 1;
  return { line, character: before[line].length + within };
}

function rangeOf(text: string, needle: string): Range {
  const start = at(text, needle);
  return {
    start,
    end: { line: start.line, character: start.character + needle.length },
  };
}

function position(uri: string, where: Position) {
  return { textDocument: { uri }, position: where };
}

function hoverOf(h: Harness, id: number): Hover | null {
  return result(h.responses(id)[0]) as Hover | null;
}

// ---- Hover ------------------------------------------------------------------

Deno.test("hover on a function name has the contract, the backend type, and the name range", () => {
  const h = started();
  h.deliver(
    didOpen(USERS, 1, USERS_TEXT),
    request(
      1,
      "textDocument/hover",
      position(USERS, at(USERS_TEXT, "rename", 2)),
    ),
  );
  const hover = hoverOf(h, 1);
  assert(hover !== null);
  assertEquals(hover.range, rangeOf(USERS_TEXT, "rename"));
  assertEquals(hover.contents.kind, "markdown");
  const [contract, backend] = hover.contents.value.split("\n\n");
  assertEquals(
    contract,
    "```effektive\nrename(id: UserId, name: Name) ~> User fails " +
      "StoreUnavailable | UserMissing with Users.find | Users.save\n```",
  );
  assert(backend.startsWith("```typescript\n(id: UserId, name: Name): "));
  assert(backend.endsWith("\n```"));
});

Deno.test("hover on an expression has only the contract block", () => {
  const h = started();
  h.deliver(
    didOpen(USERS, 1, USERS_TEXT),
    request(
      1,
      "textDocument/hover",
      position(USERS, at(USERS_TEXT, "getUser(id)", 1)),
    ),
  );
  const hover = hoverOf(h, 1);
  assert(hover !== null);
  assert(hover.contents.value.startsWith("```effektive\n"));
  assert(!hover.contents.value.includes("typescript"));
  assert(!hover.contents.value.includes("backend type"));
});

Deno.test("hover in a module with errors shows the unavailable line", () => {
  const h = started();
  h.deliver(
    didOpen(USERS, 1, USERS_BROKEN),
    request(
      1,
      "textDocument/hover",
      position(USERS, at(USERS_BROKEN, "rename")),
    ),
  );
  const hover = hoverOf(h, 1);
  assert(hover !== null);
  assertStringIncludes(hover.contents.value, "```effektive\nrename(");
  assert(
    hover.contents.value.endsWith(
      "\n\nbackend type: not available while the module has errors",
    ),
    hover.contents.value,
  );
});

Deno.test("hover in a document with no project is null", () => {
  const h = started();
  const orphan = uriOf("/elsewhere/a.eff");
  h.deliver(
    didOpen(orphan, 1, "export const a = (): Int => 1\n\ntype Int = int\n"),
    request(
      1,
      "textDocument/hover",
      position(orphan, { line: 0, character: 14 }),
    ),
    request(
      2,
      "textDocument/hover",
      position(USERS, { line: 0, character: 0 }),
    ),
  );
  assertEquals(result(h.responses(1)[0]), null);
  assertEquals(result(h.responses(2)[0]), null);
});

Deno.test("hover on a dirty project answers from the new text", () => {
  const h = started();
  const renamed = USERS_TEXT.replace(
    "export const rename ",
    "export const renameTo ",
  );
  h.deliver(didOpen(USERS, 1, USERS_TEXT));
  h.clearSent();
  h.deliver(
    didChangeFull(USERS, 2, renamed),
    request(1, "textDocument/hover", position(USERS, at(renamed, "renameTo"))),
  );
  const hover = hoverOf(h, 1);
  assert(hover !== null);
  assertStringIncludes(hover.contents.value, "renameTo(id: UserId");
  assertEquals(hover.range, rangeOf(renamed, "renameTo"));
});

Deno.test("hover where no node lies is null", () => {
  const h = started();
  h.deliver(
    didOpen(USERS, 1, USERS_TEXT),
    request(
      1,
      "textDocument/hover",
      position(USERS, { line: 7, character: 0 }),
    ),
  );
  // Line 7 is the closing brace of the type declaration: no checked node.
  assertEquals(result(h.responses(1)[0]), null);
});

// ---- Definition -------------------------------------------------------------

Deno.test("definition goes from main.eff into users.eff", () => {
  const h = started();
  h.deliver(
    didOpen(MAIN, 1, MAIN_TEXT),
    request(
      1,
      "textDocument/definition",
      position(MAIN, at(MAIN_TEXT, 'displayName("u1")', 3)),
    ),
  );
  const location = result(h.responses(1)[0]) as Location | null;
  assertEquals(location, {
    uri: USERS,
    range: rangeOf(USERS_TEXT, "displayName"),
  });
});

Deno.test("definition goes into a host interface file", () => {
  const h = started();
  h.deliver(
    didOpen(MAIN, 1, MAIN_TEXT),
    request(
      1,
      "textDocument/definition",
      position(MAIN, at(MAIN_TEXT, "= UsersLive", 4)),
    ),
  );
  assertEquals(result(h.responses(1)[0]), {
    uri: PROVIDERS,
    range: rangeOf(PROVIDERS_TEXT, "UsersLive"),
  });
});

Deno.test("definition on a builtin is null", () => {
  const h = started();
  h.deliver(
    didOpen(MAIN, 1, MAIN_TEXT),
    request(
      1,
      "textDocument/definition",
      position(MAIN, at(MAIN_TEXT, "Layer<Users>", 2)),
    ),
  );
  assertEquals(result(h.responses(1)[0]), null);
});

// ---- Document symbols -------------------------------------------------------

function symbolsOf(h: Harness, id: number): DocumentSymbol[] {
  const value = result(h.responses(id)[0]);
  assert(Array.isArray(value), JSON.stringify(value));
  return value as DocumentSymbol[];
}

Deno.test("document symbols have kinds, ranges, and service methods", () => {
  const h = started();
  h.deliver(
    didOpen(USERS, 1, USERS_TEXT),
    didOpen(USERS_SERVICE, 1, USERS_SERVICE_TEXT),
    request(1, "textDocument/documentSymbol", { textDocument: { uri: USERS } }),
    request(2, "textDocument/documentSymbol", {
      textDocument: { uri: USERS_SERVICE },
    }),
  );
  const symbols = symbolsOf(h, 1);
  assertEquals(
    symbols.map((s) => [s.name, s.kind]),
    [
      ["getUser", 12],
      ["rename", 12],
      ["displayName", 12],
      ["activeNames", 12],
    ],
  );
  const rename = symbols[1];
  assertEquals(rename.selectionRange, rangeOf(USERS_TEXT, "rename"));
  assertEquals(rename.range.start.line, rename.selectionRange.start.line);
  assert(rename.range.end.line > rename.range.start.line);
  assertEquals(rename.children, undefined);
  const contractSymbols = symbolsOf(h, 2);
  assertEquals(contractSymbols.map((symbol) => [symbol.name, symbol.kind]), [
    ["UserId", 23],
    ["Name", 23],
    ["User", 23],
    ["UserMissing", 5],
    ["StoreUnavailable", 5],
    ["Users", 11],
  ]);
  const users = contractSymbols[5];
  assertEquals(
    users.children?.map((c) => [c.name, c.kind]),
    [["find", 6], ["save", 6], ["all", 6]],
  );
  assertEquals(
    users.children?.[1].selectionRange,
    rangeOf(USERS_SERVICE_TEXT, "save"),
  );
});

Deno.test("document symbols of a closed file come from the disk text", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.deliver(
    request(1, "textDocument/documentSymbol", { textDocument: { uri: USERS } }),
  );
  assertEquals(symbolsOf(h, 1).length, 4);
});

Deno.test("document symbols of a host file that no module imports", () => {
  const other = exampleUri("host/other.effi");
  const text =
    'import { Users } from "../users-service.eff"\nexport provider OtherLive provides Users\n';
  const h = makeHarness({
    files: { ...exampleFilesAt(ROOT), [`${ROOT}/host/other.effi`]: text },
  });
  h.start();
  h.deliver(
    didOpen(other, 1, text),
    request(1, "textDocument/documentSymbol", { textDocument: { uri: other } }),
    request(
      2,
      "textDocument/hover",
      position(other, { line: 1, character: 18 }),
    ),
  );
  const symbols = symbolsOf(h, 1);
  assertEquals(symbols.map((s) => [s.name, s.kind]), [["OtherLive", 13]]);
  assertEquals(symbols[0].selectionRange, rangeOf(text, "OtherLive"));
  assertEquals(result(h.responses(2)[0]), null);
});

Deno.test("document symbols before the first good revision", () => {
  const h = makeHarness({
    files: { ...exampleFilesAt(ROOT), [`${ROOT}/effektive.json`]: "{" },
  });
  h.start();
  h.deliver(
    didOpen(MAIN, 1, MAIN_TEXT),
    request(1, "textDocument/documentSymbol", { textDocument: { uri: MAIN } }),
    request(2, "textDocument/hover", position(MAIN, at(MAIN_TEXT, "main", 1))),
    request(3, "effektive/generatedTypeScript", {
      textDocument: { uri: MAIN },
    }),
  );
  assertEquals(symbolsOf(h, 1).map((s) => s.name), ["live", "main"]);
  assertEquals(result(h.responses(2)[0]), null);
  assertEquals(result(h.responses(3)[0]), null);
});

// ---- Generated TypeScript ---------------------------------------------------

function generated(h: Harness, id: number, uri = MAIN) {
  h.deliver(
    request(id, "effektive/generatedTypeScript", { textDocument: { uri } }),
  );
  return result(h.responses(id)[0]) as GeneratedTypeScriptResult | null;
}

Deno.test("generated TypeScript is fresh, then stale after a breaking edit", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  const fresh = generated(h, 1);
  assert(fresh !== null);
  assertEquals(fresh.stale, false);
  assertStringIncludes(fresh.text, "export");
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 2, MAIN_BROKEN));
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: MAIN }]);
  assertEquals(generated(h, 2), { text: fresh.text, stale: true });
  // A second broken edit changes nothing for the client.
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 3, MAIN_BROKEN + "\n"));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  // The fix flips the stale flag back once, with the same text.
  h.deliver(didChangeFull(MAIN, 4, MAIN_TEXT));
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: MAIN }]);
  assertEquals(generated(h, 3), { text: fresh.text, stale: false });
});

Deno.test("generatedChanged follows a text change, not an equal text", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  const fresh = generated(h, 1);
  assert(fresh !== null);
  h.clearSent();
  // A trailing blank line leaves the generated text equal.
  h.deliver(didChangeFull(MAIN, 2, MAIN_TEXT + "\n\n"));
  assertEquals(h.published().length, 1);
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  h.deliver(didChangeFull(MAIN, 3, MAIN_TEXT.replace('"u1"', '"u2"')));
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: MAIN }]);
  const changed = generated(h, 2);
  assert(changed !== null && changed.text !== fresh.text && !changed.stale);
  // The client now has the new text: the same edit again sends nothing.
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 4, MAIN_TEXT.replace('"u1"', '"u2"') + "\n"));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
});

Deno.test("a module that never emitted gives null, and a later fix sends a notification", () => {
  const bad = exampleUri("bad.eff");
  const broken = 'export const x = (): Int => "s"\n\ntype Int = int\n';
  const h = started();
  h.deliver(didOpen(bad, 1, broken));
  assertEquals(generated(h, 1, bad), null);
  h.clearSent();
  h.deliver(didChangeFull(bad, 2, broken + "\n"));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  h.deliver(
    didChangeFull(bad, 3, "export const x = (): Int => 1\n\ntype Int = int\n"),
  );
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: bad }]);
  const fixed = generated(h, 2, bad);
  assert(fixed !== null && !fixed.stale);
});

Deno.test("only subscribed modules send generatedChanged, and a configuration error sends none", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), didOpen(USERS, 1, USERS_TEXT));
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 2, MAIN_TEXT.replace('"u1"', '"u2"')));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  assert(generated(h, 1) !== null);
  h.clearSent();
  h.files.set(`${ROOT}/effektive.json`, "{");
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 2 }));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  // A file that is neither `.eff` nor `.effi` is never subscribed.
  assertEquals(generated(h, 2, exampleUri("notes.txt")), null);
});

const APP = "/work/app";
const Y_ONE = "export const y = (): Num => 1\n\ntype Num = number\n";
const Y_TWO = "export const y = (): Num => 2\n\ntype Num = number\n";

Deno.test("a generated view keeps its subscription when its module moves to a nested project", () => {
  const y = uriOf(`${APP}/sub/y.eff`);
  const h = makeHarness({
    files: { [`${APP}/effektive.json`]: "{}", [`${APP}/sub/y.eff`]: Y_ONE },
  });
  h.start();
  h.deliver(didOpen(y, 1, Y_ONE));
  assert(generated(h, 1, y) !== null);
  h.files.set(`${APP}/sub/effektive.json`, "{}");
  h.deliver(watched({ uri: uriOf(`${APP}/sub/effektive.json`), type: 1 }));
  h.clearSent();
  h.deliver(didChangeFull(y, 2, Y_TWO));
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: y }]);
});

Deno.test("a generated view of a document without a project updates after the document joins a new project", () => {
  const x = uriOf(`${APP}/x.eff`);
  const h = makeHarness({ files: { [`${APP}/x.eff`]: Y_ONE } });
  h.start();
  h.deliver(didOpen(x, 1, Y_ONE));
  assertEquals(generated(h, 1, x), null);
  h.clearSent();
  h.files.set(`${APP}/effektive.json`, "{}");
  h.deliver(watched({ uri: uriOf(`${APP}/effektive.json`), type: 1 }));
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: x }]);
});

Deno.test("a generated TypeScript request for a URI that is not a file gets null", () => {
  const h = started();
  assertEquals(generated(h, 1, "untitled:Untitled-1"), null);
});

Deno.test("a subscribed document without a project does not stop generatedChanged of another project", () => {
  const x = uriOf("/work/other/x.eff");
  const h = makeHarness({
    files: { ...exampleFilesAt(ROOT), "/work/other/x.eff": Y_ONE },
  });
  h.start();
  h.deliver(didOpen(x, 1, Y_ONE), didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(generated(h, 1, x), null);
  assert(generated(h, 2) !== null);
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 2, MAIN_TEXT.replace('"u1"', '"u2"')));
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: MAIN }]);
});

Deno.test("effektive/closeGenerated unsubscribes a generated preview", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assert(generated(h, 1, MAIN) !== null);
  h.clearSent();
  h.deliver(notification("effektive/closeGenerated", { uri: MAIN }));
  h.deliver(didChangeFull(MAIN, 2, MAIN_TEXT.replace('"u1"', '"u2"')));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  // Re-subscribing after closing resumes notifications.
  assert(generated(h, 2, MAIN) !== null);
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 3, MAIN_TEXT.replace('"u1"', '"u3"')));
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: MAIN }]);
});

Deno.test("generated TypeScript of a host interface file is its companion module", () => {
  const h = started();
  h.deliver(didOpen(PROVIDERS, 1, PROVIDERS_TEXT));
  const fresh = generated(h, 1, PROVIDERS);
  assert(fresh !== null);
  assertEquals(fresh.stale, false);
  assertEquals(
    fresh.text,
    Deno.readTextFileSync(
      new URL("../fixtures/golden/host/providers.effi.ts", import.meta.url),
    ),
  );
  // A host file that never produced output gives null, like an `.eff` file.
  const broken = exampleUri("host/broken.effi");
  h.deliver(didOpen(broken, 1, "export provider {"));
  assertEquals(generated(h, 2, broken), null);
});

// ---- Save -------------------------------------------------------------------

const MAIN_TS = `${ROOT}/main.ts`;

function save(uri: string): unknown {
  return notification("textDocument/didSave", { textDocument: { uri } });
}

/** Sets the disk text of a project file, as an editor save does before `didSave`. */
function onDisk(h: Harness, path: string, text: string): void {
  h.files.set(`${ROOT}/${path}`, text);
}

function typeLogs(h: Harness, type: number): string[] {
  return h.logs().filter((l) => l.type === type).map((l) => l.message);
}

/** The text of `main.ts` or `users.ts` that a fresh build of the disk texts writes. */
function freshOutput(h: Harness, name: string): string {
  const set = new Map<string, string>();
  for (const [full, text] of h.files) {
    const path = full.slice(ROOT.length + 1);
    if (full.startsWith(`${ROOT}/`) && isWorkspaceInput(path)) {
      set.set(path, text);
    }
  }
  const updated = Program(ROOT).update({ set });
  assert(updated.ok);
  const emitted = outputs.emitted(updated.value, name);
  assert(emitted?.ok);
  return emitted.value.text;
}

const USERS_PURE = USERS_TEXT.replace(
  /export const displayName[\s\S]*?\n\n/,
  "export const displayName = (id: UserId): Name => Name(id)\n\n",
);

Deno.test("the first didSave writes main.ts and users.ts with their maps", () => {
  const h = started();
  const before = new Set(h.files.keys());
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), save(MAIN));
  const added = [...h.files.keys()].filter((path) => !before.has(path));
  for (
    const name of ["main", "users", "collections", "log", "pay"]
  ) {
    assert(added.includes(`${ROOT}/${name}.ts`), name);
    assert(added.includes(`${ROOT}/${name}.ts.map`), name);
  }
  assertEquals(typeLogs(h, 1), []);
  assert(typeLogs(h, 4).includes("wrote main.ts"));
  assertEquals(h.files.get(MAIN_TS), generated(h, 1)?.text);
});

Deno.test("didSave writes nothing when writeOnSave is false", () => {
  const h = started({ writeOnSave: false });
  const before = new Set(h.files.keys());
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), save(MAIN));
  assertEquals(new Set(h.files.keys()), before);
  assertEquals(h.logs(), []);
});

Deno.test("didSave of a document outside a project does nothing", () => {
  const h = started();
  const loose = uriOf("/elsewhere/loose.eff");
  h.deliver(didOpen(loose, 1, MAIN_TEXT));
  h.clearSent();
  const before = new Map(h.files);
  h.deliver(save(loose));
  assertEquals(h.files, before);
  assertEquals(h.logs(), []);
});

Deno.test("didSave of a module with an error keeps the old files", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), save(MAIN));
  const old = h.files.get(MAIN_TS);
  const oldMap = h.files.get(`${MAIN_TS}.map`);
  assert(old !== undefined && oldMap !== undefined);
  onDisk(h, "main.eff", MAIN_BROKEN);
  h.deliver(didChangeFull(MAIN, 2, MAIN_BROKEN), save(MAIN));
  assertEquals(h.files.get(MAIN_TS), old);
  assertEquals(h.files.get(`${MAIN_TS}.map`), oldMap);
  assertEquals(typeLogs(h, 1), []);
  assert(typeLogs(h, 3).includes("main is not written: it has 1 diagnostics"));
});

Deno.test("didSave of a new module with an error writes no file for it", () => {
  const h = started();
  onDisk(h, "main.eff", MAIN_BROKEN);
  h.deliver(didOpen(MAIN, 1, MAIN_BROKEN), save(MAIN));
  assert(!h.files.has(MAIN_TS) && !h.files.has(`${MAIN_TS}.map`));
});

Deno.test("didSave of a host interface file runs the round and writes no file for it", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), didOpen(PROVIDERS, 1, PROVIDERS_TEXT));
  h.deliver(save(PROVIDERS));
  assert(h.files.has(MAIN_TS));
  assert(!h.files.has(`${ROOT}/host/providers.ts`));
  const before = new Map(h.files);
  h.deliver(save(PROVIDERS));
  assertEquals(h.files, before);
});

Deno.test("didSave during a configuration error writes nothing and logs type 1", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  onDisk(h, "effektive.json", "{");
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 2 }));
  h.clearSent();
  const before = new Map(h.files);
  h.deliver(save(MAIN));
  assertEquals(h.files, before);
  assertEquals(typeLogs(h, 1).length, 1);
});

Deno.test("a write failure on save goes to window/logMessage with type 1", () => {
  const h = started();
  h.unwritable.add(MAIN_TS);
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), save(MAIN));
  const logs = typeLogs(h, 1);
  assertEquals(logs.length, 1);
  assertStringIncludes(logs[0], "cannot write main.ts");
  // The map was still written.
  assert(h.files.has(`${MAIN_TS}.map`));
});

Deno.test("didSave of a closed document still writes", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), didClose(MAIN), save(MAIN));
  assert(h.files.has(MAIN_TS));
});

Deno.test("gap A: a save with an error in users.eff on disk does not write main.ts", () => {
  const h = started();
  onDisk(h, "users.eff", USERS_BROKEN);
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), save(MAIN));
  assert(!h.files.has(MAIN_TS) && !h.files.has(`${ROOT}/users.ts`));
  assert(h.files.has(`${ROOT}/host/providers.effi.ts`));
  assert(
    typeLogs(h, 3).includes(
      "main is not written: it imports users, which is not written",
    ),
  );
  assertEquals(typeLogs(h, 1), []);
});

Deno.test("gap B: a mode flip in users.eff updates main.ts on the save of users.eff", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), save(MAIN));
  const before = h.files.get(MAIN_TS);
  assert(USERS_PURE !== USERS_TEXT);
  h.deliver(didOpen(USERS, 1, USERS_TEXT), didChangeFull(USERS, 2, USERS_PURE));
  onDisk(h, "users.eff", USERS_PURE);
  h.deliver(save(USERS));
  const after = h.files.get(MAIN_TS);
  assert(after !== before);
  assertEquals(after, freshOutput(h, "main"));
  assertEquals(h.files.get(`${ROOT}/users.ts`), freshOutput(h, "users"));
});

Deno.test("gap C: a save removes the outputs of a module deleted from the disk", () => {
  const h = started();
  const solo = "export const solo = (): Int => 1\n\ntype Int = int\n";
  onDisk(h, "solo.eff", solo);
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), save(MAIN));
  assert(h.files.has(`${ROOT}/solo.ts`) && h.files.has(`${ROOT}/solo.ts.map`));
  h.files.delete(`${ROOT}/solo.eff`);
  h.deliver(save(MAIN));
  assert(
    !h.files.has(`${ROOT}/solo.ts`) && !h.files.has(`${ROOT}/solo.ts.map`),
  );
  assert(h.files.has(MAIN_TS));
});

Deno.test("gap D: unsaved text of an open module does not reach main.ts", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), didOpen(USERS, 1, USERS_TEXT));
  h.deliver(didChangeFull(USERS, 2, USERS_PURE));
  h.deliver(save(MAIN));
  assertEquals(h.files.get(MAIN_TS), freshOutput(h, "main"));
  const saved = h.files.get(MAIN_TS);
  h.deliver(didClose(USERS), save(MAIN));
  assertEquals(h.files.get(MAIN_TS), saved);
});

Deno.test("a watched event for effektive.json runs a round, and other events run none", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.clearSent();
  // A source file event runs no round, even though the disk changed.
  onDisk(h, "users.eff", USERS_PURE);
  h.deliver(watched({ uri: USERS, type: 2 }));
  assert(!h.files.has(MAIN_TS));
  assertEquals(typeLogs(h, 4), []);
  // The configuration event runs the round for the project.
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 2 }));
  assertEquals(h.files.get(MAIN_TS), freshOutput(h, "main"));
  assert(typeLogs(h, 4).includes("wrote main.ts"));
  // A delete event for the configuration runs a round as well.
  h.clearSent();
  h.files.delete(`${ROOT}/effektive.json`);
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 3 }));
  assertEquals(typeLogs(h, 4), []);
});

Deno.test("a watched effektive.json event with writeOnSave false runs no round", () => {
  const h = started({ writeOnSave: false });
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 2 }));
  assert(!h.files.has(MAIN_TS));
  assertEquals(h.logs(), []);
});

// ---- Stats ------------------------------------------------------------------

function stats(h: Harness, id: number, uri = MAIN): StatsResult | null {
  h.deliver(request(id, "effektive/stats", { textDocument: { uri } }));
  return result(h.responses(id)[0]) as StatsResult | null;
}

Deno.test("stats has the revision, the counts, the delta, and the memory", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), didOpen(USERS, 1, USERS_TEXT));
  const first = stats(h, 1);
  assert(first !== null);
  assertEquals(first.revision, 1);
  assert(first.rechecked.includes("main") && first.rechecked.includes("users"));
  assert(first.counts.parses > 0 && first.counts.checks > 0);
  assertEquals(first.memory, HARNESS_MEMORY);
  assert(first.delta.interfaceChanged.includes("users"));

  // A body edit: the checks grow, and no interface changes.
  h.deliver(
    didChangeFull(USERS, 2, USERS_TEXT.replace('"Guest"', '"Visitor"')),
  );
  const body = stats(h, 2);
  assert(body !== null);
  assertEquals(body.revision, 2);
  assert(body.counts.parses > first.counts.parses);
  assert(body.counts.checks > first.counts.checks);
  assertEquals(body.rechecked, ["users"]);
  assertEquals(body.delta, { interfaceChanged: [], modeChanged: [] });

  // An interface edit in users.eff.
  h.deliver(
    didChangeFull(
      USERS,
      3,
      USERS_TEXT.replace(
        "export const activeNames",
        "export const activeLogins",
      ),
    ),
  );
  const header = stats(h, 3);
  assert(header !== null);
  assertEquals(header.revision, 3);
  assertEquals(header.delta.interfaceChanged, ["users"]);
  // The mode map has a new function id, so the mode map differs too.
  assertEquals(header.delta.modeChanged, ["users"]);
  assert(header.counts.checks > body.counts.checks);
});

Deno.test("stats before the first good revision, and with no project", () => {
  const h = makeHarness({
    files: { ...exampleFilesAt(ROOT), [`${ROOT}/effektive.json`]: "{" },
  });
  h.start();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  const early = stats(h, 1);
  assert(early !== null);
  assertEquals(early.revision, 0);
  assertEquals(early.rechecked, []);
  assertEquals(early.delta, { interfaceChanged: [], modeChanged: [] });
  assertEquals(early.memory, HARNESS_MEMORY);
  assertEquals(stats(h, 2, uriOf("/elsewhere/a.eff")), null);
});

function decodedTokens(
  data: readonly number[],
): {
  readonly line: number;
  readonly character: number;
  readonly length: number;
  readonly type: string;
}[] {
  const out: {
    readonly line: number;
    readonly character: number;
    readonly length: number;
    readonly type: string;
  }[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    const deltaLine = data[i];
    const deltaChar = data[i + 1];
    line += deltaLine;
    character = deltaLine === 0 ? character + deltaChar : deltaChar;
    out.push({
      line,
      character,
      length: data[i + 2],
      type: SEMANTIC_TOKEN_TYPES[data[i + 3]] ?? "unknown",
    });
  }
  return out;
}

function lineEndOffset(
  text: string,
  starts: Uint32Array,
  line: number,
): number {
  if (line + 1 >= starts.length) return text.length;
  let end = starts[line + 1];
  if (text.charCodeAt(end - 1) === 0x0a) end--;
  if (end > starts[line] && text.charCodeAt(end - 1) === 0x0d) end--;
  return end;
}

function assertTokensSingleLine(text: string, data: readonly number[]): {
  readonly line: number;
  readonly character: number;
  readonly length: number;
  readonly type: string;
  readonly slice: string;
}[] {
  const starts = lineStarts(text);
  const tokens = decodedTokens(data);
  return tokens.map((token) => {
    assert(token.line < starts.length, `line ${token.line} out of range`);
    const start = starts[token.line] + token.character;
    const end = start + token.length;
    const maxEnd = lineEndOffset(text, starts, token.line);
    assert(
      end <= maxEnd,
      `token ${JSON.stringify(token)} crosses line end (${end} > ${maxEnd})`,
    );
    const slice = text.slice(start, end);
    assert(!slice.includes("\r") && !slice.includes("\n"), slice);
    return { ...token, slice };
  });
}

Deno.test("L1: semantic tokens split multi-line block comments on lone CR, CRLF, and LF", () => {
  const cases: readonly (readonly [string, string, readonly string[]])[] = [
    [
      "lone CR",
      "/* one\rtwo\rthree */\rtype Int = int\rexport const x: Int = 1",
      ["/* one", "two", "three */"],
    ],
    [
      "CRLF with empty middle line",
      "/* one\r\n\r\ntwo */\r\ntype Int = int\r\nexport const x: Int = 1",
      ["/* one", "two */"],
    ],
    [
      "mixed LF, CR, CRLF",
      "/* a\nb\rc\r\nd */\n/* e\rf\ng */",
      ["/* a", "b", "c", "d */", "/* e", "f", "g */"],
    ],
    [
      "unterminated comment ending in CR",
      "type Int = int\r/* tail\r",
      ["/* tail"],
    ],
    [
      "unterminated comment ending in CRLF",
      "type Int = int\r\n/* tail\r\n",
      ["/* tail"],
    ],
  ];
  for (const [label, text, expectedComments] of cases) {
    const uri = uriOf("/work/cr/m.eff");
    const h = makeHarness({
      files: { "/work/cr/effektive.json": "{}", "/work/cr/m.eff": text },
    });
    h.start();
    h.deliver(
      didOpen(uri, 1, text),
      request(1, "textDocument/semanticTokens/full", {
        textDocument: { uri },
      }),
    );
    const data = (result(h.responses(1)[0]) as { data: number[] }).data;
    const tokens = assertTokensSingleLine(text, data);
    const comments = tokens.filter((t) => t.type === "comment").map((t) =>
      t.slice
    );
    assertEquals(comments, expectedComments, label);
  }
});

Deno.test("PRU5: semantic tokens stay linear on large Unix LF files and cover last-line tokens", () => {
  const lines = ["type Int = int"];
  for (let i = 0; i < 1500; i++) {
    lines.push(`const v${i}: Int = ${i}`);
  }
  // Last line has multiple tokens and no trailing newline.
  lines.push("export const tail = (x: Int): Int => x + 1");
  const text = lines.join("\n");
  const uri = uriOf("/work/perf/m.eff");
  const h = makeHarness({
    files: { "/work/perf/effektive.json": "{}", "/work/perf/m.eff": text },
  });
  h.start();
  h.deliver(
    didOpen(uri, 1, text),
    request(1, "textDocument/semanticTokens/full", { textDocument: { uri } }),
  );
  const data = (result(h.responses(1)[0]) as { data: number[] }).data;
  const tokens = assertTokensSingleLine(text, data);
  const lastLineTokens = tokens.filter((t) => t.line === lines.length - 1);
  assertEquals(
    lastLineTokens.map((t) => t.slice),
    ["export", "const", "tail", "=", "x", "Int", "Int", "=>", "x", "+", "1"],
  );
});

Deno.test("PRU5: codeActionRequest defers freshProject disk reads until candidate actions exist", () => {
  const baseText = [
    "type Count = int",
    "error Failed = {}",
    "service Clock { now(): Count fails Failed }",
    "export const ok = (x: Count): Count => x",
    "export const needsFix = (): Count ~> Clock.now()",
    "",
  ].join("\n");
  const files: Record<string, string> = {
    [`${ROOT}/effektive.json`]: "{}",
    [`${ROOT}/m.eff`]: baseText,
    [`${ROOT}/other.eff`]: "export type Other = int\n",
  };
  const baseFs = memoryIo(files).io.fs;
  let diskReads = 0;
  const trackingFs: ServerPorts["fs"] = {
    ...baseFs,
    readText: (path) => {
      diskReads += 1;
      return baseFs.readText(path);
    },
  };
  const uri = uriOf(`${ROOT}/m.eff`);
  const sent: OutgoingMessage[] = [];
  const server = new LanguageServer({
    send: (message) => {
      sent.push(message);
    },
    fs: trackingFs,
    schedule: () => () => {},
    exit: () => {},
    stderr: () => {},
    memory: () => HARNESS_MEMORY,
  });
  const send = (...messages: readonly unknown[]) => {
    for (const message of messages) server.handle({ ok: true, value: message });
    server.afterBatch();
  };
  const ask = (id: number, method: string, params: unknown): unknown => {
    send(request(id, method, params));
    const reply = sent.find(
      (m): m is ResponseMessage => "id" in m && m.id === id && !("method" in m),
    );
    return result(reply);
  };
  send(
    request(0, "initialize", { capabilities: {}, rootUri: uriOf(ROOT) }),
    notification("initialized", {}),
    didOpen(uri, 1, baseText),
  );

  // 1. `only` excludes both quickfix and refactor.rewrite -> zero disk reads.
  diskReads = 0;
  assertEquals(
    ask(1, "textDocument/codeAction", {
      textDocument: { uri },
      range: {
        start: { line: 4, character: 0 },
        end: { line: 4, character: 0 },
      },
      context: { diagnostics: [], only: ["source.organizeImports"] },
    }),
    [],
  );
  assertEquals(diskReads, 0);

  // 2. Cursor on a declaration with no quickfix or rewrite -> zero disk reads.
  diskReads = 0;
  assertEquals(
    ask(2, "textDocument/codeAction", {
      textDocument: { uri },
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
      context: { diagnostics: [] },
    }),
    [],
  );
  assertEquals(diskReads, 0);

  // 3. Cursor on `needsFix` with fresh disk -> checks disk and returns action.
  diskReads = 0;
  const freshActions = ask(3, "textDocument/codeAction", {
    textDocument: { uri },
    range: {
      start: { line: 4, character: 0 },
      end: { line: 4, character: 0 },
    },
    context: { diagnostics: [], only: ["quickfix"] },
  }) as readonly unknown[];
  assert(diskReads > 0);
  assertEquals(freshActions.length, 1);

  // 4. Stale closed file on disk (no watched notification) -> returns [].
  const mem = memoryIo(files);
  mem.files.set(`${ROOT}/other.eff`, "export type Other = string\n");
  let staleReads = 0;
  const staleServer = new LanguageServer({
    send: (message) => {
      sent.push(message);
    },
    fs: {
      ...mem.io.fs,
      readText: (path) => {
        staleReads += 1;
        return mem.io.fs.readText(path);
      },
    },
    schedule: () => () => {},
    exit: () => {},
    stderr: () => {},
    memory: () => HARNESS_MEMORY,
  });
  const deliverStale = (...messages: readonly unknown[]) => {
    for (const message of messages) {
      staleServer.handle({ ok: true, value: message });
    }
    staleServer.afterBatch();
  };
  // Load while other.eff has original text, then mutate disk out of band.
  mem.files.set(`${ROOT}/other.eff`, "export type Other = int\n");
  deliverStale(
    request(10, "initialize", { capabilities: {}, rootUri: uriOf(ROOT) }),
    notification("initialized", {}),
    didOpen(uri, 1, baseText),
  );
  mem.files.set(`${ROOT}/other.eff`, "export type Other = string\n");
  staleReads = 0;
  deliverStale(
    request(11, "textDocument/codeAction", {
      textDocument: { uri },
      range: {
        start: { line: 4, character: 0 },
        end: { line: 4, character: 0 },
      },
      context: { diagnostics: [], only: ["quickfix"] },
    }),
  );
  const staleReply = sent.find(
    (m): m is ResponseMessage => "id" in m && m.id === 11 && !("method" in m),
  );
  assert(staleReads > 0);
  assertEquals(result(staleReply), []);
});
