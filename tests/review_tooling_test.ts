// Fast regression tests for CRU13: VS Code grammar, browser playground
// highlighter/replay/server, scripts, and LSP client process disposal.

import { assert, assertEquals, assertRejects } from "@std/assert";
import * as winPath from "@std/path/windows";
import { terminateProcess } from "./support/lsp_client.ts";
import { isUnsafe, unsafeLocation } from "../playground/build.ts";
import { ALLOWED_ORIGIN } from "../playground/log_endpoint.ts";
import { route } from "../playground/serve.ts";
import {
  type HighlightKind,
  highlightTokens,
} from "../playground/src/highlight.ts";
import { editChangesOf, stepsOf } from "../playground/src/replay.ts";
import { parseRegister, type RegisterRow } from "../scripts/mutate.ts";
import {
  compareEntryName,
  guardBundle,
  REQUIRED_DENO_VERSION,
} from "../scripts/package.ts";
import { withInterruptRestore } from "../scripts/release.ts";
import {
  formatUnfired,
  parseLcovUncovered,
  rejectionLines,
} from "../scripts/rules_unfired.ts";
import { isRecord } from "./helpers.ts";

const GRAMMAR_URL = new URL(
  "../editors/vscode/syntaxes/effektive.tmLanguage.json",
  import.meta.url,
);

function grammarMatchers(): RegExp[] {
  const parsed: unknown = JSON.parse(Deno.readTextFileSync(GRAMMAR_URL));
  const collect = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(collect);
    if (!isRecord(value)) return [];
    const own = typeof value.match === "string" ? [value.match] : [];
    return own.concat(Object.values(value).flatMap(collect));
  };
  return collect(parsed).map((pattern) => new RegExp(pattern, "g"));
}

function grammarHits(text: string, word: string): number[] {
  const offsets = new Set<number>();
  for (const matcher of grammarMatchers()) {
    matcher.lastIndex = 0;
    for (
      let hit = matcher.exec(text);
      hit !== null;
      hit = matcher.exec(text)
    ) {
      if (hit[0] === word) offsets.add(hit.index);
      if (hit[0].length === 0) matcher.lastIndex += 1;
    }
  }
  return [...offsets].sort((a, b) => a - b);
}

function slices(text: string): [string, HighlightKind][] {
  return highlightTokens(text).map((range) => [
    text.slice(range.from, range.to),
    range.kind,
  ]);
}

// ---- VS Code TextMate grammar

Deno.test("tmLanguage highlights opaque and borrow modifiers contextually", () => {
  assertEquals(grammarHits("export opaque type Handle", "opaque"), [7]);
  assertEquals(grammarHits("opaque type Handle", "opaque"), [0]);
  assertEquals(grammarHits("const opaque = 1", "opaque"), []);
  assertEquals(grammarHits("opaque = 1", "opaque"), []);

  assertEquals(grammarHits("read(borrow handle: Handle): Text", "borrow"), [
    5,
  ]);
  assertEquals(
    grammarHits("const f = (a: Int, borrow h: Handle): Text => a", "borrow"),
    [19],
  );
  assertEquals(
    grammarHits("const f = (borrow: Int): Int => borrow", "borrow"),
    [],
  );
  assertEquals(grammarHits("const borrow = 1", "borrow"), []);
});

Deno.test("tmLanguage highlights from only before a quoted module path", () => {
  assertEquals(grammarHits('import { a } from "./a.eff"', "from"), [13]);
  assertEquals(grammarHits('imports Users from "./users.eff"', "from"), [14]);
  assertEquals(grammarHits("const from = 1", "from"), []);
  assertEquals(grammarHits("const x = record.from", "from"), []);
  assertEquals(grammarHits("from", "from"), []);
});

Deno.test("tmLanguage highlights single-line, nested, and multi-line pure types", () => {
  const nested = "type F = pure (cb: pure (x: Int) => Int) => Int";
  assertEquals(grammarHits(nested, "pure"), [
    nested.indexOf("pure"),
    nested.lastIndexOf("pure"),
  ]);
  assertEquals(grammarHits("type F = pure (", "pure"), [9]);
  assertEquals(grammarHits("type F = pure (a: Int,", "pure"), [9]);
  assertEquals(
    grammarHits("type F = pure (\n  a: Int,\n  b: Int,\n) => Int", "pure"),
    [9],
  );
  assertEquals(grammarHits("const pure = 1", "pure"), []);
  assertEquals(grammarHits("const n = pure(1)", "pure"), []);
  assertEquals(grammarHits("const n = pure(f(x))", "pure"), []);
  assertEquals(
    grammarHits("const n = pure(1) + ((x: Int) => x)(1)", "pure"),
    [],
  );
});

// ---- Playground highlighter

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

// ---- Playground replay offset validation

Deno.test("editChangesOf rejects NaN, Infinity, non-integer, negative, and inverted offsets", () => {
  const bad = [
    { from: Number.NaN, to: 0, insert: "" },
    { from: 0, to: Number.NaN, insert: "" },
    { from: Number.POSITIVE_INFINITY, to: 1, insert: "" },
    { from: 0, to: Number.POSITIVE_INFINITY, insert: "" },
    { from: Number.NEGATIVE_INFINITY, to: 0, insert: "" },
    { from: 0, to: Number.NEGATIVE_INFINITY, insert: "" },
    { from: 1.5, to: 2, insert: "" },
    { from: 1, to: 2.5, insert: "" },
    { from: -1, to: 0, insert: "" },
    { from: 0, to: -1, insert: "" },
    { from: 3, to: 1, insert: "" },
  ];
  for (const change of bad) {
    assertEquals(
      editChangesOf({ changes: [change] }),
      undefined,
      JSON.stringify(change),
    );
  }
  assertEquals(editChangesOf({ changes: [{ from: 0, to: 3, insert: "ab" }] }), [
    { from: 0, to: 3, insert: "ab" },
  ]);
});

Deno.test("stepsOf skips edits with invalid offsets and events with invalid timestamps", () => {
  const text = [
    '{"ms":-5,"kind":"pg.select","data":{"path":"bad-neg.eff"}}',
    '{"ms":1e309,"kind":"pg.select","data":{"path":"bad-inf.eff"}}',
    '{"ms":-1e309,"kind":"pg.select","data":{"path":"bad-ninf.eff"}}',
    '{"ms":1.5,"kind":"pg.select","data":{"path":"main.eff"}}',
    '{"ms":5,"kind":"pg.edit","data":{"path":"main.eff","changes":[{"from":-1,"to":0,"insert":"a"}]}}',
    '{"ms":6,"kind":"pg.edit","data":{"path":"main.eff","changes":[{"from":0,"to":1.5,"insert":"a"}]}}',
    '{"ms":7,"kind":"pg.edit","data":{"path":"main.eff","changes":[{"from":0,"to":1e309,"insert":"a"}]}}',
    '{"ms":8,"kind":"pg.edit","data":{"path":"main.eff","changes":[{"from":4,"to":2,"insert":"a"}]}}',
    '{"ms":11.5,"kind":"pg.edit","data":{"path":"main.eff","changes":[{"from":0,"to":0,"insert":"ok"}]}}',
  ].join("\n");
  assertEquals(stepsOf(text), [
    { tag: "select", path: "main.eff", waitMs: 1.5 },
    {
      tag: "edit",
      path: "main.eff",
      changes: [{ from: 0, to: 0, insert: "ok" }],
      waitMs: 10,
    },
  ]);
});

// ---- Playground serve.ts validation

const HOST = "127.0.0.1:8790";

function streamingPost(
  headers: Record<string, string>,
  body: string,
  pulled: { bytes: number },
): Request {
  const bytes = new TextEncoder().encode(body);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled.bytes += bytes.length;
      controller.enqueue(bytes);
      controller.close();
    },
  }, { highWaterMark: 0 });
  return new Request(`http://${HOST}/log`, {
    method: "POST",
    headers: {
      Host: HOST,
      Origin: ALLOWED_ORIGIN,
      "Content-Type": "application/json",
      ...headers,
    },
    body: stream,
    // @ts-expect-error `duplex` is missing from the DOM `RequestInit` type.
    duplex: "half",
  });
}

Deno.test("serve.ts rejects malformed Content-Length before reading the body", async () => {
  for (const bad of ["NaN", "-1", "1.5", "", "+10", "10bytes"]) {
    const pulled = { bytes: 0 };
    const response = await route(
      streamingPost({ "Content-Length": bad }, "[]", pulled),
      "/nonexistent-log-folder",
      new Map(),
    );
    assertEquals([response.status, pulled.bytes], [400, 0], bad);
  }
  for (const big of ["999999", `1${"0".repeat(400)}`]) {
    const pulled = { bytes: 0 };
    const response = await route(
      streamingPost({ "Content-Length": big }, "[]", pulled),
      "/nonexistent-log-folder",
      new Map(),
    );
    assertEquals([response.status, pulled.bytes], [413, 0], big);
  }
});

Deno.test("serve.ts rejects foreign or missing Host on static routes", async () => {
  for (const headers of [{ Host: "evil.example:8790" }, {}]) {
    const request = new Request(`http://${HOST}/index.html`, {
      method: "GET",
      headers,
    });
    const response = await route(request, undefined, new Map());
    assertEquals(response.status, 403);
    assertEquals(await response.text(), "wrong host");
  }
});

// ---- scripts/mutate.ts

Deno.test("parseRegister rejects duplicate register rows with the same site key", () => {
  const row: RegisterRow = {
    file: "src/a.ts",
    declaration: "fn",
    offset: 12,
    text: "x === 1",
    operator: "comparison",
    class: "equivalent",
    reason: "Equivalent comparison.",
  };
  const dup = parseRegister(
    JSON.stringify([row, { ...row, reason: "Again." }]),
  );
  assertEquals(dup.ok, false);
  if (!dup.ok) {
    assert(dup.error.includes("row 1"));
    assert(dup.error.includes("duplicate"));
  }

  // Different operator or expression text at the same offset remain distinct sites.
  const distinct = parseRegister(
    JSON.stringify([
      row,
      { ...row, operator: "negate-if" },
      { ...row, text: "x === 1 && y === 2", operator: "logical" },
    ]),
  );
  assertEquals(distinct.ok, true);

  // The real survivor register has no duplicate rows.
  const live = parseRegister(
    Deno.readTextFileSync(
      new URL("../fixtures/mutation/survivors.json", import.meta.url),
    ),
  );
  assertEquals(live.ok, true);
});

// ---- scripts/rules_unfired.ts

Deno.test("rules_unfired handles CRLF LCOV, backslash paths, and CRLF sources", () => {
  const lcov = [
    "TN:",
    "SF:C:\\repo\\src\\core\\validate\\expr.ts",
    "DA:10,0",
    "DA:2,1",
    "DA:4,0",
    "end_of_record",
    "",
  ].join("\r\n");
  assertEquals(parseLcovUncovered(lcov), {
    "C:/repo/src/core/validate/expr.ts": [4, 10],
  });

  const source = [
    "const x = 1;",
    "report.add(",
    "  AREA.types,",
    ");",
  ].join("\r\n");
  assertEquals(rejectionLines(source), [2]);
  assertEquals(
    formatUnfired(
      { "src/core/validate/expr.ts": [2] },
      { "src/core/validate/expr.ts": source },
    ),
    [
      "src/core/validate/expr.ts:2: report.add(",
      "1 unfired rejection sites",
    ],
  );
});

// ---- scripts/package.ts

Deno.test("compareEntryName satisfies strict weak ordering including equal names", () => {
  assertEquals(compareEntryName("a.txt", "a.txt"), 0);
  assertEquals(compareEntryName("a.txt", "b.txt"), -1);
  assertEquals(compareEntryName("b.txt", "a.txt"), 1);
  const names = ["b", "a", "b", "c", "a"];
  assertEquals([...names].sort(compareEntryName), ["a", "a", "b", "b", "c"]);
});

Deno.test("guardBundle places the Deno version check as the first static import", () => {
  const sample = 'import { x } from "./dep.js";\nconsole.log(x);\n';
  const guarded = guardBundle(sample);
  const firstLine = guarded.split("\n")[0];
  assert(firstLine.startsWith('import "data:application/javascript,'));
  assert(firstLine.endsWith('";'));
  assert(
    guarded.indexOf('import "data:application/javascript,') <
      guarded.indexOf('import { x } from "./dep.js";'),
  );
  const encoded = firstLine.slice(
    'import "data:application/javascript,'.length,
    -2,
  );
  const decoded = decodeURIComponent(encoded);
  assert(
    decoded.includes(
      `Deno.version.deno !== ${JSON.stringify(REQUIRED_DENO_VERSION)}`,
    ),
  );
  assert(decoded.includes("Deno.exit(2)"));

  const withShebang = `#!/usr/bin/env -S deno run\n${sample}`;
  const guardedShebang = guardBundle(withShebang);
  const lines = guardedShebang.split("\n");
  assertEquals(lines[0], "#!/usr/bin/env -S deno run");
  assert(lines[1].startsWith('import "data:application/javascript,'));
});

// ---- scripts/release.ts

Deno.test("withInterruptRestore restores on SIGINT or error and always removes listener", async () => {
  const trace: string[] = [];
  let registered: (() => void) | undefined;
  const ports = {
    addSignal: (listener: () => void) => {
      registered = listener;
      trace.push("add");
    },
    removeSignal: (listener: () => void) => {
      assertEquals(listener, registered);
      registered = undefined;
      trace.push("remove");
    },
    onInterrupt: () => {
      trace.push("interrupt");
    },
  };

  // Normal completion: listener is removed, no restore occurs.
  const ok = await withInterruptRestore(
    () => trace.push("restore"),
    () => Promise.resolve(42),
    ports,
  );
  assertEquals(ok, 42);
  assertEquals(trace, ["add", "remove"]);
  assertEquals(registered, undefined);

  // SIGINT during action: restores once, notifies interrupt, and removes listener.
  trace.length = 0;
  await withInterruptRestore(
    () => trace.push("restore"),
    () => {
      registered?.();
      registered?.();
      return Promise.resolve();
    },
    ports,
  );
  assertEquals(trace, ["add", "restore", "interrupt", "interrupt", "remove"]);
  assertEquals(registered, undefined);

  // Thrown error during action: restores once, rethrows, and removes listener.
  trace.length = 0;
  await assertRejects(
    () =>
      withInterruptRestore(
        () => trace.push("restore"),
        () => Promise.reject(new Error("boom")),
        ports,
      ),
    Error,
    "boom",
  );
  assertEquals(trace, ["add", "restore", "remove"]);
  assertEquals(registered, undefined);
});

// ---- tests/support/lsp_client.ts

Deno.test("terminateProcess uses SIGTERM for prompt exit and escalates to SIGKILL on timeout", async () => {
  // Prompt exit after SIGTERM: no SIGKILL sent.
  const signals1: (Deno.Signal | undefined)[] = [];
  const status1 = Promise.withResolvers<Deno.CommandStatus>();
  await terminateProcess({
    kill(signal) {
      signals1.push(signal);
      status1.resolve({ success: true, code: 0, signal: null });
    },
    status: status1.promise,
  }, 500);
  assertEquals(signals1, ["SIGTERM"]);

  // Hanging process: escalates to SIGKILL after grace period.
  const signals2: (Deno.Signal | undefined)[] = [];
  const status2 = Promise.withResolvers<Deno.CommandStatus>();
  await terminateProcess({
    kill(signal) {
      signals2.push(signal);
      if (signal === "SIGKILL") {
        status2.resolve({ success: false, code: 137, signal: "SIGKILL" });
      }
    },
    status: status2.promise,
  }, 10);
  assertEquals(signals2, ["SIGTERM", "SIGKILL"]);

  // Already-exited process: kill throwing does not prevent settling.
  await terminateProcess({
    kill() {
      throw new Deno.errors.NotFound("already exited");
    },
    status: Promise.resolve({ success: true, code: 0, signal: null }),
  }, 500);
});

// ---- PRU5: playground/build.ts unsafeLocation cross-drive check

Deno.test("PRU5: unsafeLocation allows cross-drive Windows outDir and still rejects same-drive repo paths", () => {
  const winOps = {
    relative: winPath.relative,
    isAbsolute: winPath.isAbsolute,
    join: winPath.join,
    separator: winPath.SEPARATOR,
  };
  const root = "C:\\work\\effektive-lang";
  assertEquals(unsafeLocation("D:\\build\\playground", root, winOps), false);
  assertEquals(
    unsafeLocation("C:\\work\\effektive-lang\\playground\\dist", root, winOps),
    false,
  );
  assertEquals(unsafeLocation("C:\\work\\effektive-lang", root, winOps), true);
  assertEquals(unsafeLocation("C:\\work", root, winOps), true);
  assertEquals(
    unsafeLocation("C:\\work\\effektive-lang\\src", root, winOps),
    true,
  );
  assertEquals(
    unsafeLocation(
      "C:\\work\\effektive-lang\\playground\\dist-other",
      root,
      winOps,
    ),
    true,
  );
  assertEquals(isUnsafe("/tmp/effektive-playground-check"), false);
});
