// Regression tests for Wave 3 unit CRU12 (L1-L4, E1-E2):
// LSP semantic tokens on lone \r, FrameDecoder chunked decoding & duplicate
// Content-Length, LanguageServer send/exit/afterBatch timers, ProjectSet URI
// canonicalization / open config version / config deletion / map pruning,
// and core completion edge cases.

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  applySourceEdits,
  completionsAt,
  contractActionsAt,
  lineStarts,
  Program,
  SEMANTIC_TOKEN_TYPES,
  signatureHelpAt,
} from "../src/core/mod.ts";
import { memoryLog } from "../src/host/log.ts";
import {
  ErrorCodes,
  FrameDecoder,
  type OutgoingMessage,
  type ResponseMessage,
} from "../src/lsp/jsonrpc.ts";
import { LanguageServer, type ServerPorts } from "../src/lsp/server.ts";
import { WireLog } from "../src/lsp/wire_log.ts";
import { replaySession } from "../scripts/logs_replay.ts";
import { memoryIo } from "./cli_helpers.ts";
import {
  didChangeFull,
  didClose,
  didOpen,
  exampleFiles,
  exampleFilesAt,
  exampleUri,
  frameOf,
  HARNESS_MEMORY,
  makeHarness,
  notification,
  request,
  ROOT,
  uriOf,
  watched,
} from "./lsp_helpers.ts";

const encoder = new TextEncoder();
const MAIN = exampleUri("main.eff");
const MAIN_TEXT = exampleFiles()["main.eff"];
const MAIN_BROKEN = MAIN_TEXT.replace('displayName("u1")', "displayName(1)");

function resultOf(message: ResponseMessage | undefined): unknown {
  assert(message !== undefined && "result" in message, JSON.stringify(message));
  return message.result;
}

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

// ---- L1: semanticTokensRequest on \r, \r\n, and \n --------------------------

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
    const data = (resultOf(h.responses(1)[0]) as { data: number[] }).data;
    const tokens = assertTokensSingleLine(text, data);
    const comments = tokens.filter((t) => t.type === "comment").map((t) =>
      t.slice
    );
    assertEquals(comments, expectedComments, label);
  }
});

// ---- L2: FrameDecoder duplicate Content-Length and chunked buffer -----------

Deno.test("L2: FrameDecoder rejects duplicate Content-Length headers and recovers", () => {
  const decoder = new FrameDecoder();
  const duplicate = encoder.encode(
    'Content-Length: 2\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: 7\r\n\r\n{"a":1}',
  );
  const results = decoder.push(duplicate);
  assertEquals(results.length, 2);
  assertEquals(results[0], {
    ok: false,
    error: { tag: "bad-header", message: "duplicate Content-Length header" },
  });
  assertEquals(results[1], { ok: true, value: { a: 1 } });
});

Deno.test("L2: FrameDecoder decodes 1,000+ small chunks linearly without mutating on reused input buffers", () => {
  const payload = { jsonrpc: "2.0", id: 42, result: "x".repeat(90_000) };
  const full = frameOf(payload);
  const decoder = new FrameDecoder();
  const decoded: unknown[] = [];
  const chunkSize = Math.max(1, Math.floor(full.length / 1_200));
  // Reuse a single scratch buffer across pushes to prove the decoder copies bytes.
  const scratch = new Uint8Array(chunkSize);
  let chunks = 0;
  for (let i = 0; i < full.length; i += chunkSize) {
    const slice = full.subarray(i, Math.min(i + chunkSize, full.length));
    scratch.set(slice, 0);
    const view = scratch.subarray(0, slice.length);
    for (const r of decoder.push(view)) {
      assert(r.ok);
      decoded.push(r.value);
    }
    // Overwrite scratch immediately after push.
    scratch.fill(0xff);
    chunks++;
  }
  assert(chunks > 1_000, `expected > 1000 chunks, got ${chunks}`);
  assertEquals(decoded, [payload]);
  // Follow with empty chunk, sliding-window compaction, and large garbage skip.
  assertEquals(decoder.push(new Uint8Array(0)), []);
  const small = frameOf({ jsonrpc: "2.0", id: 1, result: "a".repeat(200) });
  // Push frames with partial tails so #head advances past half the buffer and compacts.
  for (let i = 0; i < 8; i++) {
    const first = decoder.push(small.subarray(0, 150));
    const second = decoder.push(small.subarray(150));
    assertEquals(
      [...first, ...second].map((r) => (r.ok ? r.value : r.error)),
      [{ jsonrpc: "2.0", id: 1, result: "a".repeat(200) }],
    );
  }
  // Oversized garbage (> 64 KiB) triggers #keepTail buffer shrinking and recovers.
  const bad = encoder.encode(`Garbage\r\n\r\n${"z".repeat(70_000)}`);
  const skipped = decoder.push(bad);
  assertEquals(skipped.length, 1);
  assert(!skipped[0].ok && skipped[0].error.tag === "bad-header");
  const after = decoder.push(frameOf({ ok: true }));
  assertEquals(after, [{ ok: true, value: { ok: true } }]);
});

Deno.test("L2: FrameDecoder compacts when head passes half capacity and grows when needed exceeds capacity", () => {
  // Compaction path: #tail + chunk > 1024, needed <= 1024, #head * 2 >= 1024.
  const compactDecoder = new FrameDecoder();
  const f1 = frameOf({ a: "1".repeat(600) });
  const f2 = frameOf({ b: "2".repeat(450) });
  const chunk1 = new Uint8Array(f1.length + 300);
  chunk1.set(f1, 0);
  chunk1.set(f2.subarray(0, 300), f1.length);
  assertEquals(compactDecoder.push(chunk1), [
    { ok: true, value: { a: "1".repeat(600) } },
  ]);
  assertEquals(compactDecoder.push(f2.subarray(300)), [
    { ok: true, value: { b: "2".repeat(450) } },
  ]);

  // Growth path with #head * 2 >= 1024 but needed > 1024 (must grow, not compact).
  const growOverHalfDecoder = new FrameDecoder();
  const f3 = frameOf({ c: "3".repeat(900) });
  const chunk2 = new Uint8Array(f1.length + 300);
  chunk2.set(f1, 0);
  chunk2.set(f3.subarray(0, 300), f1.length);
  assertEquals(growOverHalfDecoder.push(chunk2), [
    { ok: true, value: { a: "1".repeat(600) } },
  ]);
  assertEquals(growOverHalfDecoder.push(f3.subarray(300)), [
    { ok: true, value: { c: "3".repeat(900) } },
  ]);

  // Growth path with #head * 2 < 1024 (small consumed prefix, large remaining).
  const decoder = new FrameDecoder();
  const first = frameOf({ a: 1 });
  const second = frameOf({ b: "y".repeat(1_000) });
  const combined = new Uint8Array(first.length + 900);
  combined.set(first, 0);
  combined.set(second.subarray(0, 900), first.length);
  const out1 = decoder.push(combined);
  assertEquals(out1, [{ ok: true, value: { a: 1 } }]);
  const out2 = decoder.push(second.subarray(900));
  assertEquals(out2, [{ ok: true, value: { b: "y".repeat(1_000) } }]);
});

// ---- L3: server.ts send throw, exit timer leak, afterBatch timer cleanup ----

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

// ---- L4: URI canonicalization, open config version, config delete, pruning --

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
  const canonical = uriOf(`${root}/main.eff`); // file:///work/my%20project%20h%C3%A9llo/main.eff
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
  const pos = { line: 1, character: 15 }; // on `twice`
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

// ---- E1: insideCommentOrString right after closed string literal ------------

function loadModule(text: string) {
  const updated = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(updated.ok, JSON.stringify(updated));
  return updated.value;
}

function labelsAt(text: string, offset: number): string[] {
  return completionsAt(loadModule(text), "m.eff", offset).map((c) => c.label);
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

// ---- E2: recordBindingCompletions after `:` ---------------------------------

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

// ---- PRU5: contractActionsAt spacing, signatureHelp cleanErrors, O(N)
//      semantic tokens, deferred freshProject in codeAction, WireLog absolute

Deno.test("PRU5: contractActionsAt adds a leading space when no whitespace precedes =>", () => {
  const header =
    "type Count = int\nerror Failed = {}\nerror Other = {}\nservice Clock { now(): Count fails Failed }\n";

  // Missing `with` clause directly before `=>`.
  const noSpaceWith = `${header}export const read = (): Count=> Clock.now()\n`;
  const rev1 = Program("").update({
    set: { "effektive.json": "{}", "m.eff": noSpaceWith },
  });
  assert(rev1.ok);
  const actions1 = contractActionsAt(
    rev1.value,
    "m.eff",
    noSpaceWith.indexOf("export const read"),
    undefined,
    undefined,
  );
  assertEquals(actions1.length, 1);
  assertEquals(
    applySourceEdits(noSpaceWith, actions1[0].edits),
    `${header}export const read = (): Count with Clock => Clock.now()\n`,
  );

  // Missing `with` clause directly after `fails Failed=>`.
  const noSpaceAfterFails =
    `${header}export const read = (): Count fails Failed=> Clock.now()\n`;
  const rev2 = Program("").update({
    set: { "effektive.json": "{}", "m.eff": noSpaceAfterFails },
  });
  assert(rev2.ok);
  const actions2 = contractActionsAt(
    rev2.value,
    "m.eff",
    noSpaceAfterFails.indexOf("export const read"),
    undefined,
    undefined,
  );
  assertEquals(actions2.length, 1);
  assertEquals(
    applySourceEdits(noSpaceAfterFails, actions2[0].edits),
    `${header}export const read = (): Count fails Failed with Clock => Clock.now()\n`,
  );

  // Missing both `fails` entry and `with` clause at the same offset (`fails Other=>`).
  const noSpaceBoth =
    `${header}export const read = (): Count fails Other=> Clock.now()\n`;
  const rev3 = Program("").update({
    set: { "effektive.json": "{}", "m.eff": noSpaceBoth },
  });
  assert(rev3.ok);
  const actions3 = contractActionsAt(
    rev3.value,
    "m.eff",
    noSpaceBoth.indexOf("export const read"),
    undefined,
    undefined,
  );
  assertEquals(actions3.length, 1);
  assertEquals(
    applySourceEdits(noSpaceBoth, actions3[0].edits),
    `${header}export const read = (): Count fails Other | Failed with Clock => Clock.now()\n`,
  );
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
  const data = (resultOf(h.responses(1)[0]) as { data: number[] }).data;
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
    "export const needsFix = (): Count => Clock.now()",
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
    return resultOf(reply);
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
  assertEquals(resultOf(staleReply), []);
});

Deno.test("PRU5: WireLog records throwing fs.absolute and replays without shifting fsEvents", async () => {
  const files = exampleFilesAt(ROOT);
  const baseFs = memoryIo(files).io.fs;
  const fsWithBadLink: ServerPorts["fs"] = {
    ...baseFs,
    entryKind: (path) =>
      path === `${ROOT}/main.eff`
        ? { ok: true, value: "symlink" }
        : baseFs.entryKind(path),
    absolute: (path) => {
      if (path === `${ROOT}/main.eff`) throw new Error("unresolved target");
      return baseFs.absolute(path);
    },
  };
  const log = memoryLog("lsp");
  const wire = new WireLog(() => log);
  const server = new LanguageServer(wire.ports({
    send: () => {},
    fs: fsWithBadLink,
    schedule: () => () => {},
    exit: () => {},
    stderr: () => {},
    memory: () => HARNESS_MEMORY,
  }));
  const decoder = new FrameDecoder();
  const deliver = (...messages: readonly unknown[]) => {
    for (const message of messages) {
      for (const frame of decoder.push(frameOf(message))) {
        wire.frame(frame);
        server.handle(frame);
      }
    }
    wire.batch();
    server.afterBatch();
  };
  deliver(
    request(0, "initialize", { capabilities: {}, rootUri: uriOf(ROOT) }),
    notification("initialized", {}),
    didOpen(exampleUri("main.eff"), 1, MAIN_TEXT),
    request(1, "shutdown"),
    notification("exit"),
  );

  const absError = log.events.find(
    (e) =>
      e.kind === "lsp.fs" && typeof e.data === "object" && e.data !== null &&
      "op" in e.data && e.data.op === "absolute" && "error" in e.data,
  );
  assert(absError !== undefined);
  assertEquals(
    (await replaySession(log.events, (hash) => log.blobs.get(hash))).tag,
    "same",
  );
});

Deno.test("PRU5: WireLog discards buffered events without running builders when log is off", () => {
  let builderReads = 0;
  const wire = new WireLog(() => {
    throw new Error("should not open log");
  });
  const baseFs = memoryIo({ "/p/a.eff": "type A = int\n" }).io.fs;
  const ports = wire.ports({
    send: () => {},
    fs: {
      ...baseFs,
      readText: () => ({
        ok: true,
        get value() {
          builderReads += 1;
          return "type A = int\n";
        },
      }),
    },
    schedule: () => () => {},
    exit: () => {},
    stderr: () => {},
    memory: () => HARNESS_MEMORY,
  });
  // Queue a pre-initialize readText event whose deferred builder reads result.value.
  ports.fs.readText("/p/a.eff");
  // Disable logging on initialize: buffered builders must not run.
  wire.frame({
    ok: true,
    value: {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { rootUri: uriOf("/p"), initializationOptions: { log: false } },
    },
  });
  assertEquals(builderReads, 0);
  // Subsequent fs calls also work normally without triggering builders.
  assert(ports.fs.readText("/p/a.eff").ok);
  assertEquals(builderReads, 0);
});
