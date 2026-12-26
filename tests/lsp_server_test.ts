// Fast tests of the language server, driven in process through the
// harness: lifecycle, protocol edge cases, the overlay, diagnostics, scheduling.

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join as winJoin } from "@std/path/windows";
import {
  ErrorCodes,
  type OutgoingMessage,
  type ResponseMessage,
} from "../src/lsp/jsonrpc.ts";
import { SERVER_CAPABILITIES } from "../src/lsp/protocol.ts";
import type { PublishDiagnosticsParams } from "../src/lsp/protocol.ts";
import type { RequestHandler } from "../src/lsp/handler.ts";
import {
  LanguageServer,
  type ServerPorts,
  withParams,
} from "../src/lsp/server.ts";
import { memoryIo } from "./cli_helpers.ts";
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
import { narrowTextDocumentParams } from "../src/lsp/protocol.ts";

const MAIN = exampleUri("main.eff");
const USERS = exampleUri("users.eff");
const MAIN_TEXT = exampleFiles()["main.eff"];
const USERS_TEXT = exampleFiles()["users.eff"];
/** `main.eff` with a wrong argument type: an error in the open document. */
const MAIN_BROKEN = MAIN_TEXT.replace('displayName("u1")', "displayName(1)");
/** `users.eff` without `displayName`: `main.eff` fails to import it. */
const USERS_BROKEN = USERS_TEXT.replace(
  "export const displayName",
  "export const displayNameX",
);

function started(options?: unknown): Harness {
  const h = makeHarness();
  h.start(options);
  return h;
}

function result(message: ResponseMessage): unknown {
  assert("result" in message, JSON.stringify(message));
  return message.result;
}

function errorCode(message: ResponseMessage | undefined): number {
  assert(message !== undefined && "error" in message, JSON.stringify(message));
  return message.error.code;
}

function uris(list: readonly PublishDiagnosticsParams[]): string[] {
  return list.map((p) => p.uri);
}

function summary(
  p: PublishDiagnosticsParams,
): [string, number | undefined, number] {
  return [p.uri, p.version, p.diagnostics.length];
}

/** The range of the first `needle` in `text`, as an LSP range on one line. */
function rangeOf(text: string, needle: string) {
  const offset = text.indexOf(needle);
  assert(offset >= 0, needle);
  const before = text.slice(0, offset).split("\n");
  const line = before.length - 1;
  const character = before[line].length;
  return {
    start: { line, character },
    end: { line, character: character + needle.length },
  };
}

// ---- Lifecycle --------------------------------------------------------------

Deno.test("a request before initialize gets -32002", () => {
  const h = makeHarness();
  h.deliver(request(1, "textDocument/hover", {}), request(2, "shutdown"));
  assertEquals(errorCode(h.responses(1)[0]), ErrorCodes.serverNotInitialized);
  assertEquals(errorCode(h.responses(2)[0]), ErrorCodes.serverNotInitialized);
});

Deno.test("a notification before initialize is dropped, but exit counts", () => {
  const h = makeHarness();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.sent, []);
  assertEquals(h.server.projects.projects().length, 0);
  h.deliver(notification("exit"));
  assertEquals(h.exits, [1]);
});

Deno.test("initialize returns the capabilities and the server name", () => {
  const h = makeHarness();
  h.deliver(request(1, "initialize", { capabilities: {} }));
  assertEquals(result(h.responses(1)[0]), {
    capabilities: SERVER_CAPABILITIES,
    serverInfo: { name: "effektive" },
  });
  assertEquals(h.logs(), []);
});

Deno.test("a second initialize gets -32600", () => {
  const h = started();
  h.deliver(request(5, "initialize", {}));
  assertEquals(errorCode(h.responses(5)[0]), ErrorCodes.invalidRequest);
});

Deno.test("initialize with params that are not an object gets -32602", () => {
  const h = makeHarness();
  h.deliver(request(1, "initialize", 5));
  assertEquals(errorCode(h.responses(1)[0]), ErrorCodes.invalidParams);
  // The server is still uninitialized.
  h.deliver(request(2, "foo"));
  assertEquals(errorCode(h.responses(2)[0]), ErrorCodes.serverNotInitialized);
});

Deno.test("invalid option values are logged as warnings and take defaults", () => {
  const h = makeHarness();
  h.deliver(
    request(1, "initialize", {
      initializationOptions: { debounceMs: -1, writeOnSave: "yes" },
    }),
  );
  const logs = h.logs();
  assertEquals(logs.map((l) => l.type), [2, 2]);
  assertStringIncludes(logs[0].message, "debounceMs");
  assertStringIncludes(logs[1].message, "writeOnSave");
  assertEquals(h.responses(1).length, 1);
});

Deno.test("initialized and $/ notifications are ignored", () => {
  const h = started();
  h.deliver(
    notification("initialized", {}),
    notification("$/cancelRequest", { id: 3 }),
    notification("$/setTrace", { value: "off" }),
  );
  assertEquals(h.sent, []);
  assertEquals(h.stderr, []);
});

Deno.test("an unknown request gets -32601; an unknown notification is ignored", () => {
  const h = started();
  h.deliver(request(1, "foo/bar"), notification("foo/baz"));
  assertEquals(errorCode(h.responses(1)[0]), ErrorCodes.methodNotFound);
  assertEquals(h.sent.length, 1);
});

Deno.test("the feature requests are known and check their params", () => {
  const h = started();
  const methods = [
    "textDocument/hover",
    "textDocument/definition",
    "textDocument/documentSymbol",
    "effektive/generatedTypeScript",
    "effektive/stats",
  ];
  methods.forEach((method, i) => h.deliver(request(i + 1, method, {})));
  methods.forEach((_, i) =>
    assertEquals(errorCode(h.responses(i + 1)[0]), ErrorCodes.invalidParams)
  );
});

Deno.test("shutdown returns null; later requests get -32600; later notifications are dropped", () => {
  const h = started();
  h.deliver(request(1, "shutdown"));
  assertEquals(result(h.responses(1)[0]), null);
  assert(h.server.shutdownSeen);
  h.deliver(request(2, "textDocument/hover", {}), request(3, "shutdown"));
  assertEquals(errorCode(h.responses(2)[0]), ErrorCodes.invalidRequest);
  assertEquals(errorCode(h.responses(3)[0]), ErrorCodes.invalidRequest);
  h.clearSent();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.sent, []);
  assertEquals(h.server.projects.projects().length, 0);
});

Deno.test("exit gives code 0 after shutdown and 1 before", () => {
  const before = started();
  before.deliver(notification("exit"));
  assertEquals(before.exits, [1]);
  const after = started();
  after.deliver(request(1, "shutdown"), notification("exit"));
  assertEquals(after.exits, [0]);
});

Deno.test("a frame with bad JSON gets -32700 with a null id; a bad header goes to stderr", () => {
  const h = started();
  h.server.handle({
    ok: false,
    error: { tag: "bad-json", message: "Unexpected token" },
  });
  assertEquals(h.responses(null).length, 1);
  assertEquals(errorCode(h.responses(null)[0]), ErrorCodes.parseError);
  h.clearSent();
  h.server.handle({
    ok: false,
    error: { tag: "bad-header", message: "no Content-Length" },
  });
  assertEquals(h.sent, []);
  assertEquals(h.stderr.length, 1);
  assertStringIncludes(h.stderr[0], "no Content-Length");
});

Deno.test("an invalid message gets -32600 with the id that it carries", () => {
  const h = started();
  h.deliver({ jsonrpc: "1.0", id: 7, method: "x" }, 42);
  assertEquals(errorCode(h.responses(7)[0]), ErrorCodes.invalidRequest);
  assertEquals(errorCode(h.responses(null)[0]), ErrorCodes.invalidRequest);
});

Deno.test("a response from the client is ignored", () => {
  const h = started();
  h.deliver({ jsonrpc: "2.0", id: 1, result: null });
  assertEquals(h.sent, []);
});

Deno.test("invalid params for a request give -32602; for a notification they go to stderr", () => {
  const probe = new Map<string, RequestHandler>([[
    "test/probe",
    withParams(narrowTextDocumentParams, (value) => ({
      ok: true,
      value: value.textDocument.uri,
    })),
  ]]);
  const h = makeHarness({ extraRequests: probe });
  h.start();
  h.deliver(request(1, "test/probe", { textDocument: {} }));
  assertEquals(errorCode(h.responses(1)[0]), ErrorCodes.invalidParams);
  h.deliver(request(2, "test/probe", { textDocument: { uri: "file:///x" } }));
  assertEquals(result(h.responses(2)[0]), "file:///x");
  h.clearSent();
  h.deliver(notification("textDocument/didOpen", { textDocument: 5 }));
  assertEquals(h.sent, []);
  assertEquals(h.stderr.length, 1);
  assertStringIncludes(h.stderr[0], "textDocument/didOpen");
});

Deno.test("an exception in a request handler gives -32603 and the server goes on", () => {
  const boom = new Map<string, RequestHandler>([[
    "test/boom",
    () => {
      throw new Error("kaboom");
    },
  ]]);
  const h = makeHarness({ extraRequests: boom });
  h.start();
  h.deliver(request(1, "test/boom"));
  const response = h.responses(1)[0];
  assertEquals(errorCode(response), ErrorCodes.internalError);
  assert("error" in response);
  assertEquals(response.error.message, "kaboom");
  assertStringIncludes(h.stderr.join(""), "kaboom");
  h.deliver(request(2, "shutdown"));
  assertEquals(result(h.responses(2)[0]), null);
});

Deno.test("an exception in a notification handler goes to stderr and the server goes on", () => {
  const h = started();
  h.throwOnRead.add(`${ROOT}/main.eff`);
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.sent, []);
  assertStringIncludes(h.stderr.join(""), "disk failure");
  h.deliver(request(1, "shutdown"));
  assertEquals(result(h.responses(1)[0]), null);
});

// ---- Diagnostics ------------------------------------------------------------

Deno.test("didOpen of main.eff publishes an empty list with version 1 and nothing else", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.published().map(summary), [[MAIN, 1, 0]]);
  assertEquals(h.server.projects.projects().length, 1);
});

Deno.test("a didChange that adds an error publishes the open document with the new version", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 2, MAIN_BROKEN));
  const published = h.published();
  assertEquals(published.length, 1);
  assertEquals(published[0].uri, MAIN);
  assertEquals(published[0].version, 2);
  const [diagnostic] = published[0].diagnostics;
  assertEquals(published[0].diagnostics.length, 1);
  assertEquals(diagnostic.severity, 1);
  assertEquals(diagnostic.source, "effektive");
  assertStringIncludes(diagnostic.code, "/");
  assertEquals(
    diagnostic.range.start.line,
    MAIN_BROKEN.split("\n").findIndex((l) => l.includes("displayName(1)")),
  );
  // Repairing it publishes an empty list.
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 3, MAIN_TEXT));
  assertEquals(h.published().map(summary), [[MAIN, 3, 0]]);
});

Deno.test("an unchanged list is published again only for a new version", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 2, `${MAIN_TEXT}\n// note\n`));
  assertEquals(h.published().map(summary), [[MAIN, 2, 0]]);
  // Opening a second file publishes that file only: main.eff has its version and list.
  h.clearSent();
  h.deliver(didOpen(USERS, 1, USERS_TEXT));
  assertEquals(h.published().map(summary), [[USERS, 1, 0]]);
});

Deno.test("an edit of users.eff that breaks main.eff publishes main.eff, and the repair clears it once", () => {
  const h = started();
  h.deliver(didOpen(USERS, 1, USERS_TEXT));
  h.clearSent();
  h.deliver(didChangeFull(USERS, 2, USERS_BROKEN));
  const published = h.published();
  assertEquals(uris(published), [USERS, MAIN]);
  assertEquals(published[0].version, 2);
  assertEquals(published[1].version, undefined);
  assert("version" in published[0] && !("version" in published[1]));
  assertEquals(published[1].diagnostics.map((d) => d.code), [
    "unknown-name/002",
  ]);
  // The same list is not sent again.
  h.clearSent();
  h.deliver(didChangeFull(USERS, 3, `${USERS_BROKEN}\n// note\n`));
  assertEquals(uris(h.published()), [USERS]);
  // The repair publishes an empty list for main.eff, once.
  h.clearSent();
  h.deliver(didChangeFull(USERS, 4, USERS_TEXT));
  assertEquals(h.published().map(summary), [[USERS, 4, 0], [
    MAIN,
    undefined,
    0,
  ]]);
  h.clearSent();
  h.deliver(didChangeFull(USERS, 5, `${USERS_TEXT}\n// note\n`));
  assertEquals(uris(h.published()), [USERS]);
});

Deno.test("open documents are published first and sorted, then changed closed files sorted", () => {
  const h = started();
  // Open users.eff before main.eff so that the open order differs from the sorted order.
  h.deliver(didOpen(USERS, 1, USERS_TEXT), didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(uris(h.published()), [MAIN, USERS]);
  h.clearSent();
  h.deliver(
    didChangeFull(USERS, 2, USERS_BROKEN),
    didChangeFull(MAIN, 2, MAIN_BROKEN),
  );
  const published = h.published();
  assertEquals(uris(published), [MAIN, USERS]);
  assertEquals(published.map((p) => p.version), [2, 2]);
  // main.eff fails to import displayName from the broken users.eff. Its list
  // does not change when it closes, so a closed file with that list gets nothing.
  h.clearSent();
  h.deliver(didClose(MAIN));
  assertEquals(h.published(), []);
  // Closing users.eff restores the clean disk text. The list of users.eff stays
  // empty, and main.eff drops to an empty list that is published once.
  h.deliver(didClose(USERS));
  assertEquals(h.published().map(summary), [[MAIN, undefined, 0]]);
});

Deno.test("incremental edits through ranges", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.clearSent();
  h.deliver(notification("textDocument/didChange", {
    textDocument: { uri: MAIN, version: 2 },
    contentChanges: [{ range: rangeOf(MAIN_TEXT, '"u1"'), text: "1" }],
  }));
  const published = h.published();
  assertEquals(published.length, 1);
  assertEquals(published[0].version, 2);
  assertEquals(published[0].diagnostics.length, 1);
  h.clearSent();
  // Two changes in one message apply in order.
  h.deliver(notification("textDocument/didChange", {
    textDocument: { uri: MAIN, version: 3 },
    contentChanges: [
      { range: rangeOf(MAIN_BROKEN, "(1)"), text: '("u1")' },
      { range: rangeOf(MAIN_BROKEN, "main"), text: "main" },
    ],
  }));
  assertEquals(h.published().map(summary), [[MAIN, 3, 0]]);
});

Deno.test("didClose restores the disk text", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_BROKEN));
  assertEquals(h.published()[0].diagnostics.length, 1);
  h.clearSent();
  h.deliver(didClose(MAIN));
  // The disk text is clean: one empty list for the closed file.
  assertEquals(h.published().map(summary), [[MAIN, undefined, 0]]);
});

Deno.test("didClose reads the disk again, so a save while open is not lost", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.deliver(didChangeFull(MAIN, 2, MAIN_BROKEN));
  // The editor saves; the watcher ignores the open document.
  h.files.set(`${ROOT}/main.eff`, MAIN_BROKEN);
  h.deliver(watched({ uri: MAIN, type: 2 }));
  h.clearSent();
  h.deliver(didClose(MAIN));
  // The list did not change, so the closed file needs no new publish.
  assertEquals(h.published(), []);
});

Deno.test("didClose of a file that is not on disk removes it from the program", () => {
  const h = started();
  const extra = exampleUri("extra.eff");
  const broken = 'export const x = (): Num => "s"\n\ntype Num = number\n';
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.deliver(didOpen(extra, 1, broken));
  assertEquals(h.published().at(-1)?.uri, extra);
  assert((h.published().at(-1)?.diagnostics.length ?? 0) > 0);
  h.clearSent();
  h.deliver(didClose(extra));
  assertEquals(h.published().map(summary), [[extra, undefined, 0]]);
});

Deno.test("didChange and didClose for a document that is not open go to stderr", () => {
  const h = started();
  h.deliver(didChangeFull(MAIN, 2, MAIN_TEXT), didClose(MAIN));
  assertEquals(h.sent, []);
  assertEquals(h.stderr.length, 2);
  assertStringIncludes(h.stderr[0], "didChange");
  assertStringIncludes(h.stderr[1], "didClose");
});

// ---- Watched files ----------------------------------------------------------

Deno.test("watched files: create, change, and delete", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.clearSent();
  const path = `${ROOT}/extra.eff`;
  const extra = uriOf(path);
  const broken = 'export const x = (): Num => "s"\n\ntype Num = number\n';
  h.files.set(path, broken);
  h.deliver(watched({ uri: extra, type: 1 }));
  const created = h.published();
  assertEquals(uris(created), [extra]);
  assert(!("version" in created[0]));
  assertEquals(created[0].diagnostics.map((d) => d.code), [
    "type-mismatch/003",
  ]);
  h.clearSent();
  h.files.set(path, "export const x = (): Num => 1\n\ntype Num = number\n");
  h.deliver(watched({ uri: extra, type: 2 }));
  assertEquals(h.published().map(summary), [[extra, undefined, 0]]);
  h.clearSent();
  h.files.set(path, broken);
  h.deliver(watched({ uri: extra, type: 2 }));
  assertEquals(h.published().length, 1);
  h.clearSent();
  h.files.delete(path);
  h.deliver(watched({ uri: extra, type: 3 }));
  assertEquals(h.published().map(summary), [[extra, undefined, 0]]);
  // A change event for a file that is gone counts as a delete.
  h.files.set(path, broken);
  h.deliver(watched({ uri: extra, type: 1 }));
  h.clearSent();
  h.files.delete(path);
  h.deliver(watched({ uri: extra, type: 2 }));
  assertEquals(h.published().map(summary), [[extra, undefined, 0]]);
});

Deno.test("a watched event for an open document is ignored", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.clearSent();
  h.files.set(`${ROOT}/main.eff`, MAIN_BROKEN);
  h.deliver(watched({ uri: MAIN, type: 2 }));
  assertEquals(h.sent, []);
});

Deno.test("watched events outside known projects or outside source paths are ignored", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.clearSent();
  h.files.set(
    "/elsewhere/a.eff",
    "export const a = (): Num => 1\n\ntype Num = number\n",
  );
  h.files.set(`${ROOT}/notes.txt`, "text");
  h.files.set(`${ROOT}/.cache/hidden.eff`, "this is not valid");
  h.deliver(watched(
    { uri: uriOf("/elsewhere/a.eff"), type: 1 },
    { uri: uriOf(`${ROOT}/notes.txt`), type: 1 },
    { uri: uriOf(`${ROOT}/.cache/hidden.eff`), type: 1 },
    { uri: "untitled:Untitled-1", type: 1 },
  ));
  assertEquals(h.sent, []);
  assertEquals(h.server.projects.projects().length, 1);
});

// ---- Configuration errors ---------------------------------------------------

Deno.test("a configuration error is published on effektive.json and cleared later", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  const generated = (id: number) => {
    h.deliver(
      request(id, "effektive/generatedTypeScript", {
        textDocument: { uri: MAIN },
      }),
    );
    return result(h.responses(id)[0]);
  };
  const good = generated(100) as { text: string; stale: boolean };
  assertEquals(good.stale, false);
  const config = uriOf(`${ROOT}/effektive.json`);
  const goodConfig = h.files.get(`${ROOT}/effektive.json`) ?? "";
  h.clearSent();

  h.files.set(`${ROOT}/effektive.json`, "{");
  h.deliver(watched({ uri: config, type: 2 }));
  const published = h.published();
  assertEquals(published.length, 1);
  assertEquals(published[0].uri, config);
  assert(!("version" in published[0]));
  assertEquals(published[0].diagnostics.length, 1);
  assertEquals(published[0].diagnostics[0].severity, 1);
  assertEquals(published[0].diagnostics[0].code, "config");
  assertEquals(published[0].diagnostics[0].range, {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 0 },
  });
  assertStringIncludes(published[0].diagnostics[0].message, "not valid JSON");
  // The last good revision stays.
  assertEquals(generated(101), good);

  // An edit during the error is held until the next good update.
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 2, MAIN_BROKEN));
  assertEquals(h.published(), []);
  assertEquals(generated(102), good);

  h.files.set(`${ROOT}/effektive.json`, goodConfig);
  h.deliver(watched({ uri: config, type: 2 }));
  assertEquals(h.published().map(summary), [
    [MAIN, 2, 1],
    [config, undefined, 0],
  ]);
  assertEquals(generated(103), { text: good.text, stale: true });
});

// ---- Projects ---------------------------------------------------------------

Deno.test("a document outside any project gets no diagnostics and one log message", () => {
  const h = makeHarness({
    files: { ...exampleFilesAt(ROOT), "/other/a.eff": "export const a = 1\n" },
  });
  h.start();
  const other = uriOf("/other/a.eff");
  h.deliver(
    didOpen(other, 1, 'export const a = (): Num => "s"\n\ntype Num = number\n'),
  );
  assertEquals(h.published(), []);
  const logs = h.logs();
  assertEquals(logs.length, 1);
  assertEquals(logs[0].type, 3);
  assertStringIncludes(logs[0].message, other);
  // More messages for the document are silent. A new open logs nothing again.
  h.deliver(didChangeFull(other, 2, "x"), didClose(other));
  h.deliver(didOpen(other, 3, "x"));
  assertEquals(h.logs().length, 1);
  assertEquals(h.stderr, []);
  assertEquals(h.server.projects.projects().length, 0);
});

Deno.test("a path in a hidden directory gets no project", () => {
  const h = makeHarness({
    files: {
      ...exampleFilesAt(ROOT),
      [`${ROOT}/.hidden/a.eff`]: "export const a = 1\n",
    },
  });
  h.start();
  h.deliver(didOpen(uriOf(`${ROOT}/.hidden/a.eff`), 1, "x"));
  assertEquals(h.published(), []);
  assertEquals(h.logs().length, 1);
  assertEquals(h.server.projects.projects().length, 0);
});

Deno.test("a document in a subdirectory finds the project above it", () => {
  const h = makeHarness({
    files: {
      ...exampleFilesAt(ROOT),
      [`${ROOT}/sub/deep/z.eff`]:
        "export const z = (): Num => 1\n\ntype Num = number\n",
    },
  });
  h.start();
  h.deliver(
    didOpen(
      uriOf(`${ROOT}/sub/deep/z.eff`),
      1,
      "export const z = (): Num => 1\n\ntype Num = number\n",
    ),
  );
  assertEquals(h.published().map(summary), [[
    uriOf(`${ROOT}/sub/deep/z.eff`),
    1,
    0,
  ]]);
  assertEquals(h.server.projects.projects().map((p) => p.root), [ROOT]);
});

Deno.test("a path beside a project does not belong to that project", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assert(h.server.projects.lookup(MAIN) !== undefined);
  for (
    const path of [
      ROOT,
      "/work",
      `${ROOT}-other/main.eff`,
      `${ROOT}/.hidden/main.eff`,
    ]
  ) {
    assertEquals(h.server.projects.lookup(uriOf(path)), undefined, path);
  }
});

Deno.test("an encoded project path keeps its decoded root and source path", () => {
  const root = "/work/my project héllo";
  const h = makeHarness({ files: exampleFilesAt(root) });
  h.start();
  const uri = exampleUri("main.eff", root);
  h.deliver(didOpen(uri, 1, MAIN_TEXT));
  const found = h.server.projects.lookup(uri);
  assert(found !== undefined);
  assertEquals(found.project.root, root);
  assertEquals(found.path, "main.eff");
});

Deno.test("a nested project owns its own source", () => {
  const nested = `${ROOT}/nested`;
  const text = "export const nested = () => 1\n";
  const h = makeHarness({
    files: {
      ...exampleFilesAt(ROOT),
      [`${nested}/effektive.json`]: "{}",
      [`${nested}/main.eff`]: text,
    },
  });
  h.start();
  const uri = uriOf(`${nested}/main.eff`);
  h.deliver(didOpen(uri, 1, text));
  const found = h.server.projects.lookup(uri);
  assert(found !== undefined);
  assertEquals(found.project.root, nested);
  assertEquals(found.path, "main.eff");
});

Deno.test("discovery stops at a POSIX filesystem root without a config", () => {
  const h = makeHarness({
    platform: "posix",
    files: { "/a.eff": "export const a = 1\n" },
  });
  h.start();
  h.deliver(didOpen(uriOf("/a.eff", "posix"), 1, "export const a = 1\n"));
  assertEquals(h.server.projects.projects(), []);
});

Deno.test("a POSIX backslash filename stays literal", () => {
  const path = String.raw`${ROOT}/literal\name.eff`;
  const h = makeHarness({ platform: "posix" });
  h.start();
  h.deliver(didOpen(uriOf(`${ROOT}/main.eff`, "posix"), 1, MAIN_TEXT));
  const found = h.server.projects.lookup(uriOf(path, "posix"));
  assert(found !== undefined);
  assertEquals(found.path, String.raw`literal\name.eff`);
});

Deno.test("a Windows drive project is discovered with native paths", () => {
  const root = String.raw`C:\work\app`;
  const source = winJoin(root, "sub", "main.eff");
  const config = winJoin(root, "effektive.json");
  const text = "export const main = () => 1\n";
  const h = makeHarness({
    platform: "windows",
    files: {
      [config]: "{}",
      [`${root}/effektive.json`]: "{}",
      [`${root}/sub/main.eff`]: text,
    },
  });
  h.start();
  const uri = uriOf(source, "windows");
  h.deliver(didOpen(uri, 1, text));
  const found = h.server.projects.lookup(uri);
  assert(found !== undefined);
  assertEquals(found.project.root, root);
  assertEquals(found.path, "sub/main.eff");
});

Deno.test("a Windows URI on another drive does not belong to an open project", () => {
  const root = String.raw`C:\work\app`;
  const source = winJoin(root, "main.eff");
  const config = winJoin(root, "effektive.json");
  const text = "export const main = () => 1\n";
  const h = makeHarness({
    platform: "windows",
    files: {
      [config]: "{}",
      [`${root}/effektive.json`]: "{}",
      [`${root}/main.eff`]: text,
    },
  });
  h.start();
  h.deliver(didOpen(uriOf(source, "windows"), 1, text));
  assert(h.server.projects.lookup(uriOf(source, "windows")) !== undefined);
  assertEquals(
    h.server.projects.lookup(uriOf(String.raw`D:\other\main.eff`, "windows")),
    undefined,
  );
});

Deno.test("a Windows URI on another UNC share does not belong to an open project", () => {
  const root = String.raw`\\server\share-one\app`;
  const source = winJoin(root, "main.eff");
  const config = winJoin(root, "effektive.json");
  const text = "export const main = () => 1\n";
  const h = makeHarness({
    platform: "windows",
    files: {
      [config]: "{}",
      [`${root}/effektive.json`]: "{}",
      [`${root}/main.eff`]: text,
    },
  });
  h.start();
  h.deliver(didOpen(uriOf(source, "windows"), 1, text));
  assert(h.server.projects.lookup(uriOf(source, "windows")) !== undefined);
  assertEquals(
    h.server.projects.lookup(
      uriOf(String.raw`\\server\share-two\main.eff`, "windows"),
    ),
    undefined,
  );
});

Deno.test("discovery stops at a Windows UNC root without a config", () => {
  const source = String.raw`\\server\share\a.eff`;
  const h = makeHarness({
    platform: "windows",
    files: { [source]: "export const a = 1\n" },
  });
  h.start();
  h.deliver(didOpen(uriOf(source, "windows"), 1, "export const a = 1\n"));
  assertEquals(h.server.projects.projects(), []);
});

Deno.test("discovery stops at a Windows drive root without a config", () => {
  const source = String.raw`C:\a.eff`;
  const h = makeHarness({
    platform: "windows",
    files: { [source]: "export const a = 1\n" },
  });
  h.start();
  h.deliver(didOpen(uriOf(source, "windows"), 1, "export const a = 1\n"));
  assertEquals(h.server.projects.projects(), []);
});

Deno.test("two projects side by side stay separate", () => {
  const second = "/work/second";
  const h = makeHarness({
    files: {
      ...exampleFilesAt(ROOT),
      [`${second}/effektive.json`]: "{}",
      [`${second}/a.eff`]:
        "export const a = (): Num => 1\n\ntype Num = number\n",
    },
  });
  h.start();
  const a = uriOf(`${second}/a.eff`);
  h.deliver(
    didOpen(MAIN, 1, MAIN_TEXT),
    didOpen(a, 1, "export const a = (): Num => 1\n\ntype Num = number\n"),
  );
  assertEquals(h.published().map(summary), [[MAIN, 1, 0], [a, 1, 0]]);
  assertEquals(h.server.projects.projects().map((p) => p.root), [ROOT, second]);
  // An error in one project leaves the other alone.
  h.clearSent();
  h.deliver(
    didChangeFull(
      a,
      2,
      'export const a = (): Num => "s"\n\ntype Num = number\n',
    ),
  );
  const published = h.published();
  assertEquals(uris(published), [a]);
  assertEquals(published[0].diagnostics.map((d) => d.code), [
    "type-mismatch/003",
  ]);
});

// ---- Scheduling -------------------------------------------------------------

Deno.test("debounceMs 0 flushes in afterBatch with no timer", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.published().length, 1);
  assertEquals(h.timers.length, 0);
});

Deno.test("two messages in one batch give one flush", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), didChangeFull(MAIN, 2, MAIN_BROKEN));
  const published = h.published();
  assertEquals(published.length, 1);
  assertEquals(published[0].version, 2);
  const found = h.server.projects.lookup(MAIN);
  assertEquals(found?.project.lastGood?.number, 1);
});

Deno.test("a positive debounceMs schedules one timer and a second batch replaces it", () => {
  const h = started({ debounceMs: 40 });
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.published(), []);
  assertEquals(h.timers.map((t) => [t.ms, t.cancelled]), [[40, false]]);
  h.deliver(didChangeFull(MAIN, 2, MAIN_BROKEN));
  assertEquals(h.timers.map((t) => [t.ms, t.cancelled]), [[40, true], [
    40,
    false,
  ]]);
  assertEquals(h.published(), []);
  h.runTimers();
  const published = h.published();
  assertEquals(published.length, 1);
  assertEquals(published[0].version, 2);
  // A batch with nothing dirty schedules nothing.
  h.deliver(notification("$/cancelRequest", { id: 1 }));
  assertEquals(h.timers.length, 2);
});

Deno.test("a request flushes the project of its document first", () => {
  let revision: number | undefined;
  const probe = new Map<string, RequestHandler>([[
    "test/probe",
    withParams(narrowTextDocumentParams, (value, ctx) => {
      const found = ctx.projects.forRequest(value.textDocument.uri);
      revision = found?.project.lastGood?.number;
      return { ok: true, value: revision ?? null };
    }),
  ]]);
  const h = makeHarness({ extraRequests: probe });
  h.start({ debounceMs: 500 });
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.published(), []);
  h.deliver(request(1, "test/probe", { textDocument: { uri: MAIN } }));
  assertEquals(result(h.responses(1)[0]), 1);
  assertEquals(h.published().map(summary), [[MAIN, 1, 0]]);
  // The pending timer then finds nothing to do.
  h.runTimers();
  assertEquals(h.published().length, 1);
});

Deno.test("shutdown cancels a pending flush", () => {
  const h = started({ debounceMs: 40 });
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.deliver(request(1, "shutdown"));
  assertEquals(h.timers.map((t) => t.cancelled), [true]);
  h.runTimers();
  assertEquals(h.published(), []);
});

Deno.test("related spans become relatedInformation with a file URI", () => {
  const h = started();
  const dup = exampleUri("dup.eff");
  const text =
    "export const a = (): Num => 1\nexport const a = (): Num => 2\n\ntype Num = number\n";
  h.deliver(didOpen(dup, 1, text));
  const [published] = h.published();
  assertEquals(published.uri, dup);
  const withRelated = published.diagnostics.find((d) =>
    d.relatedInformation !== undefined
  );
  assert(withRelated !== undefined, JSON.stringify(published));
  assertEquals(withRelated.relatedInformation?.[0].location.uri, dup);
  assertEquals(
    withRelated.relatedInformation?.[0].message,
    "first declared here",
  );
  assertEquals(
    withRelated.relatedInformation?.[0].location.range.start.line,
    0,
  );
});

// ---- Project rebinding ------------------------------------------------------

const REBIND_ROOT = "/work/app";
const REBIND_OK = "export const x = (): Num => 1\n\ntype Num = number\n";
const REBIND_BAD = 'export const y = (): Num => "s"\n\ntype Num = number\n';

Deno.test("a removed project clears its published lists, and the outer project publishes them again", () => {
  const h = makeHarness({
    files: {
      [`${REBIND_ROOT}/effektive.json`]: "{}",
      [`${REBIND_ROOT}/main.eff`]: REBIND_OK,
      [`${REBIND_ROOT}/sub/effektive.json`]: "{}",
      [`${REBIND_ROOT}/sub/x.eff`]: REBIND_OK,
      [`${REBIND_ROOT}/sub/y.eff`]: REBIND_BAD,
    },
  });
  h.start();
  const main = uriOf(`${REBIND_ROOT}/main.eff`);
  const x = uriOf(`${REBIND_ROOT}/sub/x.eff`);
  const y = uriOf(`${REBIND_ROOT}/sub/y.eff`);
  h.deliver(didOpen(main, 1, REBIND_OK), didOpen(x, 1, REBIND_OK));
  assertEquals(h.server.projects.projects().map((p) => p.root), [
    REBIND_ROOT,
    `${REBIND_ROOT}/sub`,
  ]);
  h.clearSent();
  h.files.delete(`${REBIND_ROOT}/sub/effektive.json`);
  h.deliver(
    watched({ uri: uriOf(`${REBIND_ROOT}/sub/effektive.json`), type: 3 }),
  );
  assertEquals(h.server.projects.projects().map((p) => p.root), [REBIND_ROOT]);
  assertEquals(h.published().map(summary), [
    [y, undefined, 0],
    [x, 1, 0],
    [y, undefined, 1],
  ]);
  assertEquals(h.published()[2].diagnostics.map((d) => d.code), [
    "type-mismatch/003",
  ]);
});

Deno.test("a deleted root effektive.json keeps its open document and publishes the configuration error", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.clearSent();
  h.files.delete(`${ROOT}/effektive.json`);
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 3 }));
  assertEquals(h.server.projects.lookup(MAIN)?.project.root, ROOT);
  assertEquals(h.published().map(summary), [
    [uriOf(`${ROOT}/effektive.json`), undefined, 1],
  ]);
  assertEquals(
    h.published()[0].diagnostics.map((d) => d.message),
    [`${ROOT}/effektive.json does not exist; create it with the content \`{}\``],
  );
});

Deno.test("closing the last document of a project without effektive.json removes the project and clears its lists", () => {
  const h = started();
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  h.files.delete(`${ROOT}/effektive.json`);
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 3 }));
  h.clearSent();
  h.deliver(didClose(MAIN));
  assertEquals(h.server.projects.projects().map((p) => p.root), []);
  assertEquals(h.published().map(summary), [
    [uriOf(`${ROOT}/effektive.json`), undefined, 0],
  ]);
  h.deliver(didOpen(MAIN, 2, MAIN_TEXT));
  assertEquals(h.server.projects.lookup(MAIN), undefined);
});

Deno.test("a document opened before its effektive.json exists joins the new project with its unsaved text", () => {
  const x = uriOf(`${REBIND_ROOT}/x.eff`);
  const h = makeHarness({ files: { [`${REBIND_ROOT}/x.eff`]: REBIND_OK } });
  h.start();
  h.deliver(didOpen(x, 1, REBIND_OK));
  assertEquals(h.server.projects.projects(), []);
  h.deliver(didChangeFull(x, 2, REBIND_BAD));
  h.clearSent();
  h.files.set(`${REBIND_ROOT}/effektive.json`, "{}");
  h.deliver(watched({ uri: uriOf(`${REBIND_ROOT}/effektive.json`), type: 1 }));
  assertEquals(h.server.projects.lookup(x)?.project.root, REBIND_ROOT);
  assertEquals(h.published().map(summary), [[x, 2, 1]]);
  assertEquals(h.published()[0].diagnostics.map((d) => d.code), [
    "type-mismatch/003",
  ]);
});

Deno.test("a closed document without a project does not join a new project", () => {
  const x = uriOf(`${REBIND_ROOT}/x.eff`);
  const h = makeHarness({ files: { [`${REBIND_ROOT}/x.eff`]: REBIND_OK } });
  h.start();
  h.deliver(didOpen(x, 1, REBIND_OK));
  h.deliver(didClose(x));
  h.clearSent();
  h.files.set(`${REBIND_ROOT}/effektive.json`, "{}");
  h.deliver(watched({ uri: uriOf(`${REBIND_ROOT}/effektive.json`), type: 1 }));
  assertEquals(h.server.projects.projects(), []);
  assertEquals(h.published(), []);
});

Deno.test("a stale change to a document without a project is ignored", () => {
  const x = uriOf(`${REBIND_ROOT}/x.eff`);
  const h = makeHarness({ files: { [`${REBIND_ROOT}/x.eff`]: REBIND_OK } });
  h.start();
  h.deliver(didOpen(x, 2, REBIND_OK));
  h.deliver(didChangeFull(x, 2, REBIND_BAD));
  assertEquals(h.stderr, [`ignored stale document version 2 for ${x}\n`]);
  h.clearSent();
  h.files.set(`${REBIND_ROOT}/effektive.json`, "{}");
  h.deliver(watched({ uri: uriOf(`${REBIND_ROOT}/effektive.json`), type: 1 }));
  assertEquals(h.published().map(summary), [[x, 2, 0]]);
});

// ---- Diagnostic ownership ---------------------------------------------------

Deno.test("a module of a nested project is published only by the nested project", () => {
  const h = makeHarness({
    files: {
      [`${REBIND_ROOT}/effektive.json`]: "{}",
      [`${REBIND_ROOT}/main.eff`]: REBIND_OK,
      [`${REBIND_ROOT}/sub/effektive.json`]: "{}",
      [`${REBIND_ROOT}/sub/x.eff`]: REBIND_BAD,
    },
  });
  h.start();
  const main = uriOf(`${REBIND_ROOT}/main.eff`);
  const x = uriOf(`${REBIND_ROOT}/sub/x.eff`);
  h.deliver(didOpen(x, 1, REBIND_OK));
  h.deliver(didOpen(main, 1, REBIND_OK));
  assertEquals(
    h.published().filter((p) => p.uri === x).map(summary),
    [[x, 1, 0]],
  );
});

Deno.test("a closed file of a nested project that is not open gets no diagnostics", () => {
  const h = makeHarness({
    files: {
      [`${REBIND_ROOT}/effektive.json`]: "{}",
      [`${REBIND_ROOT}/main.eff`]: REBIND_OK,
      [`${REBIND_ROOT}/sub/effektive.json`]: "{}",
      [`${REBIND_ROOT}/sub/y.eff`]: REBIND_BAD,
    },
  });
  h.start();
  const main = uriOf(`${REBIND_ROOT}/main.eff`);
  h.deliver(didOpen(main, 1, REBIND_OK));
  assertEquals(h.published().map(summary), [[main, 1, 0]]);
});

Deno.test("a new nested effektive.json clears the outer lists of its files", () => {
  const h = makeHarness({
    files: {
      [`${REBIND_ROOT}/effektive.json`]: "{}",
      [`${REBIND_ROOT}/main.eff`]: REBIND_OK,
      [`${REBIND_ROOT}/sub/y.eff`]: REBIND_BAD,
    },
  });
  h.start();
  const main = uriOf(`${REBIND_ROOT}/main.eff`);
  const y = uriOf(`${REBIND_ROOT}/sub/y.eff`);
  h.deliver(didOpen(main, 1, REBIND_OK));
  assertEquals(
    h.published().filter((p) => p.uri === y).map(summary),
    [[y, undefined, 1]],
  );
  h.clearSent();
  h.files.set(`${REBIND_ROOT}/sub/effektive.json`, "{}");
  h.deliver(
    watched({ uri: uriOf(`${REBIND_ROOT}/sub/effektive.json`), type: 1 }),
  );
  assertEquals(h.published().map(summary), [[y, undefined, 0]]);
});

Deno.test("a removed nested project hands its closed files back to the outer project", () => {
  const h = makeHarness({
    files: {
      [`${REBIND_ROOT}/effektive.json`]: "{}",
      [`${REBIND_ROOT}/main.eff`]: REBIND_OK,
      [`${REBIND_ROOT}/sub/effektive.json`]: "{}",
      [`${REBIND_ROOT}/sub/x.eff`]: REBIND_OK,
      [`${REBIND_ROOT}/sub/y.eff`]: REBIND_BAD,
    },
  });
  h.start();
  const main = uriOf(`${REBIND_ROOT}/main.eff`);
  const x = uriOf(`${REBIND_ROOT}/sub/x.eff`);
  const y = uriOf(`${REBIND_ROOT}/sub/y.eff`);
  h.deliver(didOpen(x, 1, REBIND_OK));
  h.deliver(didClose(x));
  h.deliver(didOpen(main, 1, REBIND_OK));
  h.clearSent();
  h.files.delete(`${REBIND_ROOT}/sub/effektive.json`);
  h.deliver(
    watched({ uri: uriOf(`${REBIND_ROOT}/sub/effektive.json`), type: 3 }),
  );
  assertEquals(h.published().map(summary), [
    [y, undefined, 0],
    [y, undefined, 1],
  ]);
});

Deno.test("a new nested effektive.json clears the outer list before the nested project publishes", () => {
  const h = makeHarness({
    files: {
      [`${REBIND_ROOT}/effektive.json`]: "{}",
      [`${REBIND_ROOT}/sub/x.eff`]: REBIND_OK,
      [`${REBIND_ROOT}/sub/y.eff`]: REBIND_BAD,
    },
  });
  h.start();
  const x = uriOf(`${REBIND_ROOT}/sub/x.eff`);
  const y = uriOf(`${REBIND_ROOT}/sub/y.eff`);
  h.deliver(didOpen(x, 1, REBIND_OK));
  h.clearSent();
  h.files.set(`${REBIND_ROOT}/sub/effektive.json`, "{}");
  h.deliver(
    watched({ uri: uriOf(`${REBIND_ROOT}/sub/effektive.json`), type: 1 }),
  );
  assertEquals(h.server.projects.lookup(x)?.project.root, `${REBIND_ROOT}/sub`);
  assertEquals(h.published().map(summary), [
    [y, undefined, 0],
    [x, 1, 0],
    [y, undefined, 1],
  ]);
});

function resultOf(message: ResponseMessage | undefined): unknown {
  assert(message !== undefined && "result" in message, JSON.stringify(message));
  return message.result;
}

Deno.test("L3: a throwing ports.send in #handleRequest does not send a second error response", () => {
  const memory = memoryIo(exampleFilesAt(ROOT));
  const sent: OutgoingMessage[] = [];
  const stderr: string[] = [];
  let failSend = false;
  const ports: ServerPorts = {
    send(message) {
      sent.push(message);
      if (failSend) throw new Error("broken pipe");
    },
    fs: memory.io.fs,
    schedule: () => () => {},
    exit: () => {},
    stderr: (text) => stderr.push(text),
    memory: () => HARNESS_MEMORY,
  };
  const server = new LanguageServer(ports);
  server.handle({
    ok: true,
    value: request(0, "initialize", { capabilities: {} }),
  });
  sent.length = 0;

  // Success path: handler succeeds, ports.send throws once and propagates.
  failSend = true;
  assertThrows(
    () =>
      server.handle({
        ok: true,
        value: request(1, "textDocument/hover", {
          textDocument: { uri: MAIN },
          position: { line: 0, character: 0 },
        }),
      }),
    Error,
    "broken pipe",
  );
  assertEquals(sent.length, 1);
  const first = sent[0];
  assert("result" in first && first.id === 1);
  assertEquals(stderr, []);

  // Error-result path (-32602): handler returns failure, ports.send throws once.
  sent.length = 0;
  assertThrows(
    () =>
      server.handle({
        ok: true,
        value: request(2, "textDocument/hover", {}),
      }),
    Error,
    "broken pipe",
  );
  assertEquals(sent.length, 1);
  const second = sent[0];
  assert("error" in second && second.error.code === ErrorCodes.invalidParams);
  assertEquals(stderr, []);
});

Deno.test("L3: exit cancels a pending debounce timer without prior shutdown", () => {
  const h = makeHarness();
  h.start({ debounceMs: 50 });
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.timers.map((t) => t.cancelled), [false]);
  h.deliver(notification("exit"));
  assertEquals(h.exits, [1]);
  assertEquals(h.server.shutdownSeen, false);
  assertEquals(h.timers.map((t) => t.cancelled), [true]);
  h.runTimers();
  assertEquals(h.published(), []);
  h.deliver(request(99, "textDocument/hover", {}));
  const afterExit = h.responses(99)[0];
  assert(afterExit !== undefined && "error" in afterExit);
  assertEquals(afterExit.error.code, ErrorCodes.invalidRequest);
});

Deno.test("L3: afterBatch cancels a stale debounce timer when no dirty projects remain", () => {
  // Case 1: a request synchronously flushes the only dirty project.
  const h = makeHarness();
  h.start({ debounceMs: 50 });
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  assertEquals(h.timers.map((t) => t.cancelled), [false]);
  h.deliver(
    request(1, "textDocument/hover", {
      textDocument: { uri: MAIN },
      position: { line: 0, character: 0 },
    }),
  );
  assertEquals(h.timers.length, 1);
  assertEquals(h.timers[0].cancelled, true);

  // Case 2: didClose removes the last dead dirty project.
  h.files.delete(`${ROOT}/effektive.json`);
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 3 }));
  assertEquals(h.timers.length, 2);
  assertEquals(h.timers[1].cancelled, false);
  h.deliver(didClose(MAIN));
  assertEquals(h.timers.length, 2);
  assertEquals(h.timers[1].cancelled, true);
  h.clearSent();
  h.runTimers();
  assertEquals(h.published(), []);
});

Deno.test("L4: non-canonical open URI is canonicalized for lookup while preserving open.uri in outputs", () => {
  const root = "/work/my project héllo";
  const text =
    "type Count = int\nexport const twice = (n: Count): Count => n + n\n";
  const dupText =
    "type Count = int\nexport const twice = (n: Count): Count => n + n\nexport const twice = (n: Count): Count => n\n";
  const h = makeHarness({
    files: {
      [`${root}/effektive.json`]: "{}",
      [`${root}/main.eff`]: text,
    },
  });
  h.start();
  const canonical = uriOf(`${root}/main.eff`);
  const clientUri = canonical.replace("%C3%A9", "%c3%a9").replace(
    "main.eff",
    "m%61in.eff",
  );
  assert(clientUri !== canonical);

  // Open with non-canonical URI.
  h.deliver(didOpen(clientUri, 1, text));
  assertEquals(h.published(), [{
    uri: clientUri,
    version: 1,
    diagnostics: [],
  }]);
  assert(h.server.projects.lookup(canonical) !== undefined);

  // Subscribe to generated TypeScript using canonical URI; edit via canonical URI.
  h.deliver(
    request(1, "effektive/generatedTypeScript", {
      textDocument: { uri: canonical },
    }),
  );
  assert(resultOf(h.responses(1)[0]) !== null);
  h.clearSent();

  // didChange using canonical URI still updates the open document and emits clientUri.
  const updatedText = text.replace("n + n", "n + n + 0");
  h.deliver(didChangeFull(canonical, 2, updatedText));
  assertEquals(h.published(), [
    { uri: clientUri, version: 2, diagnostics: [] },
  ]);
  assertEquals(h.notifications("effektive/generatedChanged"), [
    { uri: clientUri },
  ]);

  // Rename / definition / references preserve clientUri and open version.
  const pos = { line: 1, character: 15 };
  h.deliver(
    request(2, "textDocument/definition", {
      textDocument: { uri: canonical },
      position: pos,
    }),
    request(3, "textDocument/references", {
      textDocument: { uri: canonical },
      position: pos,
      context: { includeDeclaration: true },
    }),
    request(4, "textDocument/rename", {
      textDocument: { uri: canonical },
      position: pos,
      newName: "doubled",
    }),
  );
  const def = resultOf(h.responses(2)[0]) as { uri: string };
  assertEquals(def.uri, clientUri);
  const refs = resultOf(h.responses(3)[0]) as { uri: string }[];
  assertEquals(refs.map((r) => r.uri), [clientUri]);
  const edit = resultOf(h.responses(4)[0]) as {
    documentChanges: { textDocument: { uri: string; version: number } }[];
  };
  assertEquals(edit.documentChanges[0].textDocument, {
    uri: clientUri,
    version: 2,
  });

  // Duplicate declaration publishes relatedInformation with clientUri.
  h.clearSent();
  h.deliver(didChangeFull(clientUri, 3, dupText));
  const [diagPublish] = h.published();
  assertEquals(diagPublish.uri, clientUri);
  assertEquals(diagPublish.version, 3);
  const related = diagPublish.diagnostics.find((d) =>
    d.relatedInformation !== undefined
  )?.relatedInformation;
  assert(related !== undefined && related.length > 0);
  assertEquals(related[0].location.uri, clientUri);

  // Closing via canonical URI clears diagnostics using clientUri (the URI that received them).
  h.clearSent();
  h.deliver(didClose(canonical));
  assertEquals(h.published(), [{ uri: clientUri, diagnostics: [] }]);

  // Reopening with canonical then replacing with clientUri replaces the document cleanly.
  h.clearSent();
  h.deliver(didOpen(canonical, 1, text), didOpen(clientUri, 2, text));
  assertEquals(h.published(), [{
    uri: clientUri,
    version: 2,
    diagnostics: [],
  }]);
});

Deno.test("L4: open effektive.json publishes config diagnostics with its version and open URI", () => {
  const h = makeHarness();
  h.start();
  const configUri = uriOf(`${ROOT}/effektive.json`).replace(
    "effektive.json",
    "%65ffektive.json",
  );
  const goodConfig = h.files.get(`${ROOT}/effektive.json`) ?? "{}";
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT), didOpen(configUri, 1, goodConfig));
  h.clearSent();

  h.deliver(didChangeFull(configUri, 2, "{"));
  assertEquals(h.published().length, 1);
  assertEquals(h.published()[0].uri, configUri);
  assertEquals(h.published()[0].version, 2);
  assertEquals(h.published()[0].diagnostics.map((d) => d.code), ["config"]);

  // A new version of the broken config republishes with version 3.
  h.clearSent();
  h.deliver(didChangeFull(configUri, 3, "{ "));
  assertEquals(h.published().length, 1);
  assertEquals(h.published()[0].uri, configUri);
  assertEquals(h.published()[0].version, 3);

  // An unrelated edit during the config error does not republish configUri.
  h.clearSent();
  h.deliver(didChangeFull(MAIN, 2, MAIN_BROKEN));
  assertEquals(h.published(), []);

  // Repairing the open config clears its diagnostic with version 4.
  h.clearSent();
  h.deliver(didChangeFull(configUri, 4, goodConfig));
  const configClear = h.published().find((p) => p.uri === configUri);
  assertEquals(configClear, { uri: configUri, version: 4, diagnostics: [] });
});

Deno.test("L4: deleting effektive.json skips saveRound and emits no type-1 save error", () => {
  const h = makeHarness();
  h.start({ writeOnSave: true });
  h.deliver(didOpen(MAIN, 1, MAIN_TEXT));
  const project = h.server.projects.lookup(MAIN)?.project;
  assert(project !== undefined);
  assertEquals(project.diskSession, undefined);

  // Delete event with config gone from disk skips saveRound.
  h.clearSent();
  h.files.delete(`${ROOT}/effektive.json`);
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 3 }));
  assertEquals(h.logs(), []);
  assertEquals(project.diskSession, undefined);

  // Changed event arriving after config was deleted from disk also skips saveRound.
  h.clearSent();
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 2 }));
  assertEquals(h.logs(), []);
  assertEquals(project.diskSession, undefined);

  // Delete event while file still exists on disk skips saveRound too.
  h.files.set(`${ROOT}/effektive.json`, exampleFiles()["effektive.json"]);
  h.clearSent();
  h.deliver(watched({ uri: uriOf(`${ROOT}/effektive.json`), type: 3 }));
  assertEquals(h.logs(), []);
  assertEquals(project.diskSession, undefined);
});

Deno.test("L4: published map prunes empty entries after sending [] once", () => {
  const h = makeHarness();
  h.start();
  h.deliver(didOpen(MAIN, 1, MAIN_BROKEN));
  const project = h.server.projects.lookup(MAIN)?.project;
  assert(project !== undefined);
  assertEquals(project.published.has("main.eff"), true);

  // Closing restores clean disk text: clears once and deletes entry from published.
  h.clearSent();
  h.deliver(didClose(MAIN));
  assertEquals(h.published(), [{ uri: MAIN, diagnostics: [] }]);
  assertEquals(project.published.size, 0);

  // Another flush does not republish [] for the closed clean file.
  h.clearSent();
  h.deliver(didOpen(exampleUri("users.eff"), 1, exampleFiles()["users.eff"]));
  assertEquals(h.published().map((p) => p.uri), [exampleUri("users.eff")]);
  assertEquals(project.published.size, 0);
});

Deno.test("L4: #logged and GeneratedTexts.#entries prune when modules disappear or projects are removed", () => {
  const root = "/work/prune";
  const good = "type Int = int\nexport const x = (): Int => 1\n";
  const bad = 'type Int = int\nexport const x = (): Int => "s"\n';
  const orphanUri = uriOf(`${root}/orphan.eff`);
  const mainUri = uriOf(`${root}/main.eff`);
  const tempUri = uriOf(`${root}/temp.eff`);

  const h = makeHarness({
    files: {
      [`${root}/orphan.eff`]: good,
      [`${root}/main.eff`]: good,
    },
  });
  h.start();

  // Open orphan before effektive.json exists -> logged once, then closed.
  h.deliver(didOpen(orphanUri, 1, good), didClose(orphanUri));
  assertEquals(h.logs().length, 1);

  // Create project, open main.eff and temp.eff (not on disk), subscribe to both.
  h.files.set(`${root}/effektive.json`, "{}");
  h.clearSent();
  h.deliver(didOpen(mainUri, 1, good), didOpen(tempUri, 1, good));
  h.deliver(
    request(1, "effektive/generatedTypeScript", {
      textDocument: { uri: mainUri },
    }),
    request(2, "effektive/generatedTypeScript", {
      textDocument: { uri: tempUri },
    }),
  );
  assert(resultOf(h.responses(1)[0]) !== null);
  assert(resultOf(h.responses(2)[0]) !== null);

  // Closing temp.eff (not on disk) makes it disappear -> pruned from GeneratedTexts.
  h.clearSent();
  h.deliver(didClose(tempUri));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  // Reopening temp.eff broken must not notify or leak prior lastGood.
  h.deliver(didOpen(tempUri, 1, bad));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  h.deliver(
    request(3, "effektive/generatedTypeScript", {
      textDocument: { uri: tempUri },
    }),
  );
  assertEquals(resultOf(h.responses(3)[0]), null);
  h.deliver(didClose(tempUri));

  // Delete effektive.json and close main.eff -> project removed -> prunes #logged & GeneratedTexts.
  h.files.delete(`${root}/effektive.json`);
  h.deliver(watched({ uri: uriOf(`${root}/effektive.json`), type: 3 }));
  h.clearSent();
  h.deliver(didClose(mainUri));
  assertEquals(h.server.projects.projects(), []);

  // Re-opening orphanUri logs again because #logged was pruned on project removal.
  h.clearSent();
  h.deliver(didOpen(orphanUri, 2, good), didClose(orphanUri));
  assertEquals(h.logs().length, 1);
  assertStringIncludes(h.logs()[0].message, "not in an Effektive project");

  // Recreating project with broken main.eff does not emit generatedChanged or leak old output.
  h.files.set(`${root}/effektive.json`, "{}");
  h.files.set(`${root}/main.eff`, bad);
  h.clearSent();
  h.deliver(didOpen(mainUri, 1, bad));
  assertEquals(h.notifications("effektive/generatedChanged"), []);
  h.deliver(
    request(4, "effektive/generatedTypeScript", {
      textDocument: { uri: mainUri },
    }),
  );
  assertEquals(resultOf(h.responses(4)[0]), null);
});

Deno.test("an orphan that joined a project and lost it again logs once more", () => {
  const root = "/work/relog";
  const good = "type Int = int\nexport const x = (): Int => 1\n";
  const orphanUri = uriOf(`${root}/orphan.eff`);
  const configUri = uriOf(`${root}/effektive.json`);
  const h = makeHarness({ files: { [`${root}/other.eff`]: good } });
  h.start();
  h.deliver(didOpen(orphanUri, 1, good));
  h.files.set(`${root}/effektive.json`, "{}");
  h.deliver(watched({ uri: configUri, type: 1 }));
  h.deliver(didOpen(uriOf(`${root}/other.eff`), 1, good));
  h.deliver(didClose(orphanUri));
  h.files.delete(`${root}/effektive.json`);
  h.deliver(watched({ uri: configUri, type: 3 }));
  h.clearSent();
  h.deliver(didOpen(orphanUri, 2, good));
  assertEquals(h.logs(), [{
    type: 3,
    message:
      `${orphanUri} is not in an Effektive project; it gets no diagnostics`,
  }]);
});

Deno.test("L4: removing a nested project preserves GeneratedTexts subscriptions covered by the outer project", () => {
  const root = "/work/outer";
  const v1 = "type Int = int\nexport const x = (): Int => 1\n";
  const v2 = "type Int = int\nexport const x = (): Int => 2\n";
  const xUri = uriOf(`${root}/sub/x.eff`);
  const h = makeHarness({
    files: {
      [`${root}/effektive.json`]: "{}",
      [`${root}/sub/effektive.json`]: "{}",
      [`${root}/sub/x.eff`]: v1,
    },
  });
  h.start();
  h.deliver(didOpen(xUri, 1, v1));
  h.deliver(
    request(1, "effektive/generatedTypeScript", {
      textDocument: { uri: xUri },
    }),
  );
  assert(resultOf(h.responses(1)[0]) !== null);
  h.files.delete(`${root}/sub/effektive.json`);
  h.deliver(watched({ uri: uriOf(`${root}/sub/effektive.json`), type: 3 }));
  h.clearSent();
  h.deliver(didChangeFull(xUri, 2, v2));
  assertEquals(h.notifications("effektive/generatedChanged"), [{ uri: xUri }]);
});

Deno.test("a Windows path under two roots that differ in case belongs to the first project", () => {
  const first = String.raw`C:\work\app`;
  const second = String.raw`C:\Work\app`;
  const text = "export const main = () => 1\n";
  const h = makeHarness({
    platform: "windows",
    files: {
      [winJoin(first, "effektive.json")]: "{}",
      [winJoin(second, "effektive.json")]: "{}",
    },
  });
  h.start();
  h.deliver(
    didOpen(uriOf(winJoin(first, "a.eff"), "windows"), 1, text),
    didOpen(uriOf(winJoin(second, "b.eff"), "windows"), 1, text),
  );
  const found = h.server.projects.lookup(
    uriOf(String.raw`C:\WORK\APP\c.eff`, "windows"),
  );
  assert(found !== undefined);
  assertEquals(found.project.root, first);
});

Deno.test("a watched event for a source file does not bind an orphan to a new effektive.json", () => {
  const root = "/work/quiet";
  const broken = 'type Int = int\nexport const x = (): Int => "s"\n';
  const h = makeHarness({ files: { [`${root}/other.eff`]: broken } });
  h.start();
  h.deliver(didOpen(uriOf(`${root}/orphan.eff`), 1, broken));
  h.files.set(`${root}/effektive.json`, "{}");
  h.clearSent();
  h.deliver(watched({ uri: uriOf(`${root}/other.eff`), type: 2 }));
  assertEquals(h.published(), []);
  assertEquals(h.server.projects.projects(), []);
});

Deno.test("removing one dead project keeps the logged orphans outside its root", () => {
  const good = "type Int = int\nexport const x = (): Int => 1\n";
  const orphanUri = uriOf("/work/loose/orphan.eff");
  const memberUri = uriOf("/work/gone/member.eff");
  const configUri = uriOf("/work/gone/effektive.json");
  const h = makeHarness({
    files: {
      "/work/gone/effektive.json": "{}",
      "/work/gone/member.eff": good,
    },
  });
  h.start();
  h.deliver(didOpen(orphanUri, 1, good));
  h.deliver(didOpen(memberUri, 1, good), didClose(memberUri));
  h.files.delete("/work/gone/effektive.json");
  h.deliver(watched({ uri: configUri, type: 3 }));
  assertEquals(h.server.projects.projects(), []);
  h.deliver(didClose(orphanUri));
  h.clearSent();
  h.deliver(didOpen(orphanUri, 2, good));
  assertEquals(h.logs(), []);
});
