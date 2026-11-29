// Laws of the language-server lifecycle and its document model, over seeded
// generated sessions. L1: a send port that throws, malformed params, and
// handlers and file systems that throw never give one request id two
// responses, and the server answers each later valid request. L2: after `exit`
// no callback of the schedule port stays pending and the server sends nothing
// but an error response to a request. L3: open, change, and close under
// equivalent URI spellings act on one document, the open text equals a model
// that applies only increasing versions, each publish carries the open URI and
// the latest version, and each request sees the model text.
//
// The oracle of L3 is the model of `tests/support/lsp_session_gen.ts`, which
// applies a change only when its version is above the version of the document.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { memoryIo } from "./cli_helpers.ts";
import {
  didOpen,
  type Harness,
  HARNESS_MEMORY,
  makeHarness,
  notification,
  request,
} from "./lsp_helpers.ts";
import { ErrorCodes } from "../src/lsp/jsonrpc.ts";
import type { OutgoingMessage, ResponseMessage } from "../src/lsp/jsonrpc.ts";
import type { HostFs } from "../src/host/io.ts";
import type { RequestHandler } from "../src/lsp/handler.ts";
import { LanguageServer, type ServerPorts } from "../src/lsp/server.ts";
import type { PublishDiagnosticsParams } from "../src/lsp/protocol.ts";
import {
  applyEvent,
  batchEvents,
  canonicalSessionUri,
  configHealthy,
  eventMessage,
  pathOfSpelling,
  randomSessionEvents,
  randomWireSteps,
  SESSION_PATHS,
  type SessionEvent,
  sessionFiles,
  type SessionModel,
  type SessionPath,
  spellingsOf,
  THROWING_METHOD,
  THROWN_VALUES,
  WIRE_TEXT,
  WIRE_URI,
} from "./support/lsp_session_gen.ts";
import {
  randomBetween,
  randomChance,
  randomPick,
} from "./support/random_values.ts";

// ---- L1: the wire with failing ports ----------------------------------------

const WIRE_SEEDS = [
  3,
  11,
  19,
  27,
  35,
  43,
  51,
  59,
  67,
  75,
  83,
  91,
  99,
  107,
  115,
  123,
  131,
  139,
  147,
  155,
  163,
  171,
  179,
  187,
];

interface WireCounts {
  /** Throws of the send port that went out of `handle` for a valid request. */
  thrownOnValid: number;
  /** Throws of the send port that went out of `handle` for an error response. */
  thrownOnError: number;
  /** Throws of the send port that the server contained. */
  contained: number;
  /** Valid requests that the server answered. */
  valid: number;
  /** Requests that got an error response. */
  errors: number;
  /** Notifications with a file system that throws. */
  failingFs: number;
}

function responsesTo(sent: readonly OutgoingMessage[], id: number) {
  return sent.filter((m): m is ResponseMessage =>
    "id" in m && !("method" in m) && m.id === id
  );
}

function runWire(seed: number, counts: WireCounts): void {
  const random = makeRandom(seed);
  const steps = randomWireSteps(random, 14);
  const throwAt = new Set([
    randomBetween(random, 1, 12),
    randomBetween(random, 1, 12),
    randomBetween(random, 1, 12),
  ]);
  const memory = memoryIo(sessionFiles());
  const base = memory.io.fs;
  let failFs = false;
  const fs: HostFs = {
    ...base,
    readText(path) {
      if (failFs) throw new Error("disk failure");
      return base.readText(path);
    },
    list(path) {
      if (failFs) throw new Error("disk failure");
      return base.list(path);
    },
  };
  const sent: OutgoingMessage[] = [];
  const exits: number[] = [];
  const lines: string[] = [];
  let calls = 0;
  let armed = false;
  let thrown = 0;
  const ports: ServerPorts = {
    send(message) {
      sent.push(message);
      calls += 1;
      if (armed && throwAt.has(calls)) {
        thrown += 1;
        throw new Error("broken pipe");
      }
    },
    fs,
    schedule: () => () => {},
    exit: (code) => exits.push(code),
    stderr: (text) => lines.push(text),
    memory: () => HARNESS_MEMORY,
  };
  const throwing: RequestHandler = () => {
    throw randomPick(random, THROWN_VALUES);
  };
  const server = new LanguageServer(ports, {
    extraRequests: new Map([[THROWING_METHOD, throwing]]),
  });
  server.handle({
    ok: true,
    value: request(0, "initialize", { capabilities: {} }),
  });
  server.handle({ ok: true, value: didOpen(WIRE_URI, 1, WIRE_TEXT) });
  server.afterBatch();
  sent.length = 0;
  calls = 0;
  armed = true;
  let propagated = 0;
  steps.forEach((step, index) => {
    const label = `seed ${seed} step ${index} ${step.tag}`;
    failFs = step.tag === "failing-fs";
    const linesBefore = lines.length;
    try {
      server.handle({ ok: true, value: step.message });
    } catch {
      propagated += 1;
      if (step.tag === "valid") counts.thrownOnValid += 1;
      else counts.thrownOnError += 1;
    }
    try {
      server.afterBatch();
    } catch {
      assert(false, `${label}: afterBatch threw`);
    }
    failFs = false;
    if (
      lines.slice(linesBefore).some((line) =>
        line.startsWith("textDocument/didClose failed: Error: disk failure")
      )
    ) counts.failingFs += 1;
    if (step.tag === "valid" || step.tag === "answered") {
      const responses = responsesTo(sent, step.id);
      assertEquals(responses.length, 1, `${label}: responses to ${step.id}`);
      if (step.tag === "valid") {
        assert(
          "result" in responses[0],
          `${label}: ${JSON.stringify(responses[0])}`,
        );
        counts.valid += 1;
      } else {
        const response = responses[0];
        if (step.code !== undefined) {
          assert("error" in response, `${label}: ${JSON.stringify(response)}`);
          assertEquals(response.error.code, step.code, label);
        }
        if ("error" in response) counts.errors += 1;
      }
    }
  });
  // No request id has two responses, and the process never ends.
  const ids = sent.flatMap((m) =>
    "id" in m && !("method" in m) && m.id !== null ? [m.id] : []
  );
  assertEquals(
    new Set(ids).size,
    ids.length,
    `seed ${seed}: repeated response id`,
  );
  assertEquals(exits, [], `seed ${seed}: the server ended the process`);
  // After each throw, the server answers a fresh valid request.
  armed = false;
  server.handle({
    ok: true,
    value: request(9000, "textDocument/hover", {
      textDocument: { uri: WIRE_URI },
      position: { line: 0, character: 0 },
    }),
  });
  const last = responsesTo(sent, 9000);
  assertEquals(last.length, 1, `seed ${seed}: final request`);
  assert("result" in last[0], `seed ${seed}: ${JSON.stringify(last[0])}`);
  counts.contained += thrown - propagated;
}

Deno.test("L1: a throwing send, bad params, and throwing handlers give one response per id", () => {
  const counts: WireCounts = {
    thrownOnValid: 0,
    thrownOnError: 0,
    contained: 0,
    valid: 0,
    errors: 0,
    failingFs: 0,
  };
  for (const seed of WIRE_SEEDS) runWire(seed, counts);
  assertEquals(counts, {
    thrownOnValid: 24,
    thrownOnError: 24,
    contained: 16,
    valid: 103,
    errors: 121,
    failingFs: 24,
  });
});

// ---- L2: exit ----------------------------------------------------------------

const EXIT_SEEDS = [
  5,
  13,
  21,
  29,
  37,
  45,
  53,
  61,
  69,
  77,
  85,
  93,
  101,
  109,
  117,
  125,
  133,
  141,
  149,
  157,
  165,
  173,
  181,
  189,
];

interface ExitCounts {
  withShutdown: number;
  withoutShutdown: number;
  /** Timers that were armed when `exit` came. */
  armedAtExit: number;
  /** Notifications and timers that came after `exit`. */
  afterExit: number;
  /** Steps where the timer rule held with an armed timer. */
  timerSteps: number;
}

function pending(h: Harness): number {
  return h.timers.filter((t) => !t.cancelled && !t.fired).length;
}

function runExit(seed: number, counts: ExitCounts): void {
  const random = makeRandom(seed);
  const debounceMs = randomPick(random, [10, 50, 200]);
  const events = randomSessionEvents(random, 24);
  const batches = batchEvents(random, events);
  const shutdownFirst = randomChance(random, 0.4);
  const h = makeHarness({ files: sessionFiles() });
  h.start({ debounceMs });
  let id = 1;
  batches.forEach((batch, index) => {
    const label = `seed ${seed} batch ${index}`;
    if (batch[0].tag === "timers") h.runTimers();
    else h.deliver(...batch.map((event) => eventMessage(event, id++)));
    // A timer is pending exactly while a project waits for its flush.
    const dirty = h.server.projects.dirtyProjects().length;
    assertEquals(pending(h), dirty === 0 ? 0 : 1, `${label}: pending timers`);
    if (dirty > 0) counts.timerSteps += 1;
  });
  // Leave one project dirty, with its flush armed, for half of the seeds.
  if (randomChance(random, 0.5)) {
    h.deliver(didOpen(canonicalSessionUri("main.eff"), 1, WIRE_TEXT));
  }
  const armed = pending(h);
  counts.armedAtExit += armed;
  if (shutdownFirst) {
    h.deliver(request(900, "shutdown"));
    counts.withShutdown += 1;
  } else counts.withoutShutdown += 1;
  h.clearSent();
  h.deliver(notification("exit"));
  assertEquals(h.exits, [shutdownFirst ? 0 : 1], `seed ${seed}: exit code`);
  assertEquals(pending(h), 0, `seed ${seed}: a timer stays pending after exit`);
  assertEquals(h.sent, [], `seed ${seed}: output at exit`);
  // Later notifications, timers, and one request produce no output but one error.
  const later = randomSessionEvents(random, 6);
  for (const event of later) {
    const message = eventMessage(event, id++);
    if (event.tag === "request") continue;
    if (message === undefined) h.runTimers();
    else h.deliver(message);
    counts.afterExit += 1;
  }
  h.runTimers();
  assertEquals(h.sent, [], `seed ${seed}: output after exit`);
  assertEquals(pending(h), 0, `seed ${seed}: a timer is pending after exit`);
  h.deliver(request(901, "textDocument/hover", {}));
  const answers = h.responses(901);
  assertEquals(answers.length, 1, `seed ${seed}: the request after exit`);
  assert("error" in answers[0], `seed ${seed}: ${JSON.stringify(answers[0])}`);
  assertEquals(
    answers[0].error.code,
    ErrorCodes.invalidRequest,
    `seed ${seed}`,
  );
  assertEquals(h.sent.length, 1, `seed ${seed}: output after exit`);
}

Deno.test("L2: after exit no timer stays pending and the server sends only an error response", () => {
  const counts: ExitCounts = {
    withShutdown: 0,
    withoutShutdown: 0,
    armedAtExit: 0,
    afterExit: 0,
    timerSteps: 0,
  };
  for (const seed of EXIT_SEEDS) runExit(seed, counts);
  assertEquals(counts, {
    withShutdown: 13,
    withoutShutdown: 11,
    armedAtExit: 20,
    afterExit: 128,
    timerSteps: 245,
  });
});

// ---- L3: the document model --------------------------------------------------

const MODEL_SEEDS = [
  2,
  7,
  12,
  17,
  22,
  27,
  32,
  37,
  42,
  47,
  52,
  57,
  62,
  67,
  72,
  77,
];

interface ModelCounts {
  opens: number;
  /** Changes with a version above the open version. */
  accepted: number;
  /** Changes that the server must drop. */
  dropped: number;
  closes: number;
  /** Events that use a spelling other than the canonical URI. */
  spelled: number;
  /** Requests that read a text. */
  requests: number;
  /** Steps with a broken open config. */
  brokenConfig: number;
  /** Publishes of the open config with its version. */
  configPublishes: number;
  /** Checks of the latest publish of an open source document. */
  publishChecks: number;
}

function runModel(seed: number, counts: ModelCounts): void {
  const random = makeRandom(seed);
  const debounceMs = randomPick(random, [0, 0, 50]);
  const events = randomSessionEvents(random, 60);
  const batches = batchEvents(random, events);
  const h = makeHarness({ files: sessionFiles() });
  h.start({ debounceMs });
  let model: SessionModel = new Map();
  const latest = new Map<
    SessionPath,
    { uri: string; version: number | undefined }
  >();
  const uris = new Map<SessionPath, Set<string>>();
  let id = 1;
  batches.forEach((batch, index) => {
    const label = `seed ${seed} batch ${index} ${
      batch.map((e) => e.tag).join("+")
    }`;
    for (const event of batch) {
      model = observe(model, event, counts);
      if (event.tag === "open") {
        const set = uris.get(event.path) ?? new Set<string>();
        set.add(event.uri);
        uris.set(event.path, set);
      }
    }
    h.clearSent();
    const event = batch[0];
    let requestId = 0;
    if (event.tag === "timers") h.runTimers();
    else {
      if (event.tag === "request") requestId = id;
      h.deliver(...batch.map((e) => eventMessage(e, id++)));
    }
    const settled = debounceMs === 0 || event.tag === "request" ||
      event.tag === "timers";
    checkPublishes(h, label, model, latest, uris, settled, counts);
    checkOpenTexts(h, label, model);
    if (event.tag === "request") {
      checkRequest(h, label, model, event, requestId, counts);
    }
  });
}

function observe(
  model: SessionModel,
  event: SessionEvent,
  counts: ModelCounts,
): SessionModel {
  const next = applyEvent(model, event);
  if (event.tag === "open") counts.opens += 1;
  if (event.tag === "close" && model.has(event.path)) counts.closes += 1;
  if (event.tag === "change") {
    if (next.get(event.path) !== model.get(event.path)) counts.accepted += 1;
    else if (model.has(event.path)) counts.dropped += 1;
  }
  if (
    event.tag !== "timers" && event.uri !== canonicalSessionUri(event.path)
  ) counts.spelled += 1;
  if (!configHealthy(next)) counts.brokenConfig += 1;
  return next;
}

/** The open text, version, and URI of the server equal the model, for every spelling. */
function checkOpenTexts(
  h: Harness,
  label: string,
  model: SessionModel,
): void {
  const project = h.server.projects.projects()[0];
  for (const path of SESSION_PATHS) {
    const open = project?.open.get(path);
    const expected = model.get(path);
    assertEquals(
      open === undefined ? undefined : {
        uri: open.uri,
        version: open.version,
        text: open.text,
      },
      expected === undefined ? undefined : {
        uri: expected.uri,
        version: expected.version,
        text: expected.content.text,
      },
      `${label}: open document ${path}`,
    );
    if (expected === undefined) continue;
    for (const spelling of spellingsOf(path)) {
      const found = h.server.projects.lookup(spelling);
      assert(
        found !== undefined && found.project === project && found.path === path,
        `${label}: ${spelling} does not name ${path}`,
      );
    }
  }
}

/** Each publish carries the open URI and the model version, and the client holds the latest one. */
function checkPublishes(
  h: Harness,
  label: string,
  model: SessionModel,
  latest: Map<SessionPath, { uri: string; version: number | undefined }>,
  uris: ReadonlyMap<SessionPath, ReadonlySet<string>>,
  settled: boolean,
  counts: ModelCounts,
): void {
  const byPath = new Map<SessionPath, PublishDiagnosticsParams>();
  for (const params of h.published()) {
    const path = pathOfSpelling(params.uri);
    assert(path !== undefined, `${label}: publish to ${params.uri}`);
    assert(!byPath.has(path), `${label}: two publishes for ${path}`);
    byPath.set(path, params);
  }
  if (!settled) assertEquals(byPath.size, 0, `${label}: publish before flush`);
  for (const [path, params] of byPath) {
    const document = model.get(path);
    if (document === undefined) {
      assertEquals(params.version, undefined, `${label}: ${path} closed`);
      assertEquals(params.diagnostics, [], `${label}: ${path} closed`);
      assert(uris.get(path)?.has(params.uri), `${label}: ${params.uri}`);
      latest.delete(path);
      continue;
    }
    assertEquals(
      { uri: params.uri, version: params.version },
      { uri: document.uri, version: document.version },
      `${label}: publish for ${path}`,
    );
    latest.set(path, { uri: params.uri, version: params.version });
    if (path === "effektive.json" && params.version !== undefined) {
      counts.configPublishes += 1;
    }
  }
  if (!settled) return;
  for (const [path, document] of model) {
    if (path !== "effektive.json" && !configHealthy(model)) continue;
    assertEquals(
      latest.get(path),
      { uri: document.uri, version: document.version },
      `${label}: latest publish for ${path}`,
    );
    if (path !== "effektive.json") counts.publishChecks += 1;
  }
}

/** A request flushes its project and reads the model text. */
function checkRequest(
  h: Harness,
  label: string,
  model: SessionModel,
  event: SessionEvent,
  id: number,
  counts: ModelCounts,
): void {
  assertEquals(event.tag, "request");
  if (event.tag !== "request") return;
  const project = h.server.projects.projects()[0];
  assertEquals(project?.dirty ?? false, false, `${label}: dirty after request`);
  if (!configHealthy(model)) return;
  const responses = h.responses(id);
  assertEquals(responses.length, 1, `${label}: responses`);
  const response = responses[0];
  assert("result" in response, `${label}: ${JSON.stringify(response)}`);
  const document = model.get(event.path);
  if (document === undefined) {
    assertEquals(response.result, null, `${label}: closed ${event.path}`);
    return;
  }
  const names = (response.result as readonly { name: string }[]).map((s) =>
    s.name
  );
  assertEquals(names, document.content.symbols, `${label}: symbols`);
  counts.requests += 1;
}

Deno.test("L3: documents follow the model under URI spellings, versions, and requests", () => {
  const counts: ModelCounts = {
    opens: 0,
    accepted: 0,
    dropped: 0,
    closes: 0,
    spelled: 0,
    requests: 0,
    brokenConfig: 0,
    configPublishes: 0,
    publishChecks: 0,
  };
  for (const seed of MODEL_SEEDS) runModel(seed, counts);
  assertEquals(counts, {
    opens: 207,
    accepted: 211,
    dropped: 135,
    closes: 121,
    spelled: 622,
    requests: 96,
    brokenConfig: 181,
    configPublishes: 68,
    publishChecks: 669,
  });
});
