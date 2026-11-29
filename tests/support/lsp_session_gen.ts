// @light-fp adapter
// Seeded generators for language-server sessions: editor events over one
// project with URI spellings, a model of the open documents, and scripts of
// wire steps for the lifecycle laws. Each generator takes the `() => number` of
// `makeRandom` in `scripts/lib.ts` as its first parameter and draws from it in
// a fixed order, so one seed gives one value.

import { ErrorCodes } from "../../src/lsp/jsonrpc.ts";
import {
  didChangeFull,
  didClose,
  didOpen,
  notification,
  request,
  uriOf,
} from "../lsp_helpers.ts";
import {
  EDITOR_PARAMS,
  type MutatedParams,
  randomMutation,
} from "./lsp_messages.ts";
import {
  type Random,
  randomBelow,
  randomBetween,
  randomChance,
  randomPick,
} from "./random_values.ts";

/** The root of the project of the session world. */
export const SESSION_ROOT = "/work/proj";

/** The three files that a session opens, by root-relative path. */
export type SessionPath = "main.eff" | "é.eff" | "effektive.json";

export const SESSION_PATHS: readonly SessionPath[] = [
  "main.eff",
  "é.eff",
  "effektive.json",
];

/** The files on disk before a session. Only the config exists. */
export function sessionFiles(): Record<string, string> {
  return { [`${SESSION_ROOT}/effektive.json`]: "{}" };
}

/** The canonical URI of a session file. */
export function canonicalSessionUri(path: SessionPath): string {
  return uriOf(`${SESSION_ROOT}/${path}`);
}

/**
 * Equivalent spellings of the URI of each file: the canonical one, upper and
 * lower case percent escapes, an escaped ASCII letter, an escaped dot, and a
 * raw non-ASCII letter.
 */
const SPELLINGS: Readonly<Record<SessionPath, readonly string[]>> = {
  "main.eff": [
    "file:///work/proj/main.eff",
    "file:///work/proj/m%61in.eff",
    "file:///work/pr%6fj/main%2Eeff",
    "file:///work/pr%6Fj/ma%69n.eff",
  ],
  "é.eff": [
    "file:///work/proj/%C3%A9.eff",
    "file:///work/proj/%c3%a9.eff",
    "file:///work/proj/é.eff",
    "file:///work/pr%6fj/%C3%A9%2eeff",
  ],
  "effektive.json": [
    "file:///work/proj/effektive.json",
    "file:///work/proj/%65ffektive.json",
    "file:///work/proj/effektive%2Ejson",
    "file:///work/pr%6Fj/eff%65ktive.json",
  ],
};

/** The equivalent URI spellings of a session file. */
export function spellingsOf(path: SessionPath): readonly string[] {
  return SPELLINGS[path];
}

/** The session file that a URI spelling names, or undefined. */
export function pathOfSpelling(uri: string): SessionPath | undefined {
  return SESSION_PATHS.find((path) => SPELLINGS[path].includes(uri));
}

/** The text of a document and the symbol names that `documentSymbol` lists for it. */
export interface SessionText {
  readonly text: string;
  readonly symbols: readonly string[];
}

/** The config text that does not parse. */
export const BROKEN_CONFIG = "{";

const CONSTANTS = ["k1", "k2", "k3", "k4", "k5"];

/** A source text: one type, up to three constants, and sometimes an unknown name. */
function randomSourceText(random: Random): SessionText {
  const count = randomBelow(random, 4);
  const names: string[] = [];
  while (names.length < count) {
    const name = randomPick(random, CONSTANTS);
    if (!names.includes(name)) names.push(name);
  }
  const lines = ["type Count = int"];
  names.forEach((name, index) => {
    lines.push(`export const ${name}: Count = ${index}`);
  });
  if (randomChance(random, 0.25)) {
    lines.push("export const bad: Count = nope");
    names.push("bad");
  }
  return { text: `${lines.join("\n")}\n`, symbols: ["Count", ...names] };
}

function randomTextFor(random: Random, path: SessionPath): SessionText {
  if (path === "effektive.json") {
    return {
      text: randomChance(random, 0.35) ? BROKEN_CONFIG : "{}",
      symbols: [],
    };
  }
  return randomSourceText(random);
}

/** One editor action. `uri` is the spelling that the client sends. */
export type SessionEvent =
  | {
    readonly tag: "open" | "change";
    readonly path: SessionPath;
    readonly uri: string;
    readonly version: number;
    readonly content: SessionText;
  }
  | { readonly tag: "close"; readonly path: SessionPath; readonly uri: string }
  | {
    readonly tag: "request";
    readonly path: SessionPath;
    readonly uri: string;
  }
  | { readonly tag: "timers" };

/** One open document of the model. `uri` is the spelling of the open. */
export interface ModelDocument {
  readonly uri: string;
  readonly version: number;
  readonly content: SessionText;
}

/** The open documents by path. A change applies only with a higher version. */
export type SessionModel = ReadonlyMap<SessionPath, ModelDocument>;

/** The model after one event. */
export function applyEvent(
  model: SessionModel,
  event: SessionEvent,
): SessionModel {
  const next = new Map(model);
  switch (event.tag) {
    case "open":
      next.set(event.path, {
        uri: event.uri,
        version: event.version,
        content: event.content,
      });
      break;
    case "change": {
      const document = model.get(event.path);
      if (document !== undefined && event.version > document.version) {
        next.set(event.path, {
          uri: document.uri,
          version: event.version,
          content: event.content,
        });
      }
      break;
    }
    case "close":
      next.delete(event.path);
      break;
    case "request":
    case "timers":
      break;
  }
  return next;
}

/** True when the open config of the model parses. */
export function configHealthy(model: SessionModel): boolean {
  return model.get("effektive.json")?.content.text !== BROKEN_CONFIG;
}

/**
 * A sequence of editor events. A closed file opens more often than it does
 * anything else. An open file changes with a version below, at, or above its
 * own, closes, reopens, or gets a request. Some events name a file that is not
 * open.
 */
export function randomSessionEvents(
  random: Random,
  length: number,
): SessionEvent[] {
  const events: SessionEvent[] = [];
  let model: SessionModel = new Map();
  for (let i = 0; i < length; i++) {
    const event = randomSessionEvent(random, model);
    events.push(event);
    model = applyEvent(model, event);
  }
  return events;
}

const VERSION_STEPS = [-2, -1, 0, 1, 1, 1, 2, 3];

function randomSessionEvent(random: Random, model: SessionModel): SessionEvent {
  if (randomChance(random, 0.1)) return { tag: "timers" };
  const path = randomPick(
    random,
    [
      "main.eff",
      "main.eff",
      "é.eff",
      "é.eff",
      "effektive.json",
    ] as const,
  );
  const uri = randomPick(random, spellingsOf(path));
  const document = model.get(path);
  const roll = random();
  if (document === undefined) {
    if (roll < 0.75) {
      return {
        tag: "open",
        path,
        uri,
        version: randomBetween(random, 0, 9),
        content: randomTextFor(random, path),
      };
    }
    if (roll < 0.9) {
      return {
        tag: "change",
        path,
        uri,
        version: randomBetween(random, 0, 9),
        content: randomTextFor(random, path),
      };
    }
    return path === "effektive.json"
      ? { tag: "close", path, uri }
      : { tag: "request", path, uri };
  }
  if (roll < 0.5) {
    const version = Math.max(
      0,
      document.version + randomPick(random, VERSION_STEPS),
    );
    return {
      tag: "change",
      path,
      uri,
      version,
      content: randomTextFor(random, path),
    };
  }
  if (roll < 0.65 || path === "effektive.json" && roll < 0.8) {
    return { tag: "close", path, uri };
  }
  if (roll < 0.75) {
    return {
      tag: "open",
      path,
      uri,
      version: randomBetween(random, 0, 9),
      content: randomTextFor(random, path),
    };
  }
  return path === "effektive.json"
    ? { tag: "timers" }
    : { tag: "request", path, uri };
}

/**
 * Groups events into batches. A request and a timer event stand alone. One to
 * three notifications in a row make one batch, so that the server flushes once
 * for them.
 */
export function batchEvents(
  random: Random,
  events: readonly SessionEvent[],
): SessionEvent[][] {
  const batches: SessionEvent[][] = [];
  let open: SessionEvent[] | undefined;
  let room = 0;
  for (const event of events) {
    if (event.tag === "request" || event.tag === "timers") {
      batches.push([event]);
      open = undefined;
    } else if (open === undefined || room === 0) {
      open = [event];
      room = randomBetween(random, 0, 2);
      batches.push(open);
    } else {
      open.push(event);
      room -= 1;
    }
  }
  return batches;
}

/** The message of an event, or undefined for a timer event. */
export function eventMessage(
  event: SessionEvent,
  id: number,
): unknown {
  switch (event.tag) {
    case "open":
      return didOpen(event.uri, event.version, event.content.text);
    case "change":
      return didChangeFull(event.uri, event.version, event.content.text);
    case "close":
      return didClose(event.uri);
    case "request":
      return request(id, "textDocument/documentSymbol", {
        textDocument: { uri: event.uri },
      });
    case "timers":
      return undefined;
  }
}

/** One step of a wire script for the lifecycle law. */
export type WireStep =
  | { readonly tag: "valid"; readonly message: unknown; readonly id: number }
  | {
    readonly tag: "answered";
    readonly message: unknown;
    readonly id: number;
    /** The error code of the one response, or undefined when the params decide it. */
    readonly code?: number;
  }
  | { readonly tag: "notification"; readonly message: unknown }
  | { readonly tag: "failing-fs"; readonly message: unknown };

/** The method of the request handler that always throws. */
export const THROWING_METHOD = "test/throws";

/** The values that the throwing handler throws, by index. */
export const THROWN_VALUES: readonly unknown[] = [
  new Error("handler failure"),
  "text failure",
  undefined,
  { code: 7 },
];

/** The URI of the document that the wire scripts open. */
export const WIRE_URI = canonicalSessionUri("main.eff");

const WIRE_PARAMS = {
  textDocument: { uri: WIRE_URI },
  position: { line: 1, character: 15 },
};

const VALID_METHODS = [
  "textDocument/hover",
  "textDocument/definition",
  "textDocument/documentSymbol",
];

/** The fixed text that the wire scripts open. */
export const WIRE_TEXT =
  "type Count = int\nexport const twice = (n: Count): Count => n + n\n";

/**
 * Steps after `initialize` and `didOpen`: valid requests, requests with
 * malformed params, requests for an unknown method, a request for a handler
 * that throws, an invalid message with an id, and notifications. A
 * notification step marked `failing-fs` runs with a file system that throws.
 * Request ids are distinct.
 */
export function randomWireSteps(random: Random, length: number): WireStep[] {
  const steps: WireStep[] = [];
  let id = 100;
  for (let i = 0; i < length; i++) {
    id += 1;
    const kind = randomBelow(random, 10);
    if (kind <= 2) {
      steps.push({
        tag: "valid",
        id,
        message: request(id, randomPick(random, VALID_METHODS), WIRE_PARAMS),
      });
    } else if (kind === 3) {
      const mutation: MutatedParams = randomMutation(random);
      steps.push({
        tag: "answered",
        id,
        message: request(id, "textDocument/hover", mutation.params),
      });
    } else if (kind === 4) {
      steps.push({
        tag: "answered",
        id,
        code: ErrorCodes.methodNotFound,
        message: request(id, "test/unknown", EDITOR_PARAMS),
      });
    } else if (kind === 5) {
      steps.push({
        tag: "answered",
        id,
        code: ErrorCodes.internalError,
        message: request(id, THROWING_METHOD, WIRE_PARAMS),
      });
    } else if (kind === 6) {
      steps.push({
        tag: "answered",
        id,
        code: ErrorCodes.invalidRequest,
        message: { jsonrpc: "2.0", id, method: 5, params: {} },
      });
    } else if (kind === 7) {
      steps.push({
        tag: "notification",
        message: didChangeFull(WIRE_URI, id, randomSourceText(random).text),
      });
    } else if (kind === 8) {
      steps.push({
        tag: "notification",
        message: didOpen(WIRE_URI, id, randomSourceText(random).text),
      });
    } else {
      steps.push({
        tag: "failing-fs",
        message: notification(
          "textDocument/didClose",
          { textDocument: { uri: WIRE_URI } },
        ),
      });
    }
  }
  return steps;
}
