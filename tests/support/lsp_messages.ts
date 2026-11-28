// @light-fp adapter
// Seeded generators for the language-server wire: JSON-RPC messages with
// non-ASCII text, event sequences over a document model, frame streams with
// junk and duplicate length headers, byte chunkings with a reused buffer, JSON
// values with a known JSON-RPC class, and mutations of valid request params.
// Each generator takes the `() => number` of `makeRandom` in `scripts/lib.ts`
// as its first parameter and draws from it in a fixed order, so one seed gives
// one value.

import {
  encodeMessage,
  type FrameDecoder,
  type FrameError,
  type OutgoingMessage,
  type RequestId,
} from "../../src/lsp/jsonrpc.ts";
import type { Result } from "../../src/core/frontend.ts";
import {
  didChangeFull,
  didClose,
  didOpen,
  frameOf,
  request,
  watched,
} from "../lsp_helpers.ts";
import {
  type JsonValue,
  type Random,
  randomBelow,
  randomBetween,
  randomBytes,
  randomChance,
  randomJson,
  randomPick,
  randomSafeInteger,
  randomText,
} from "./random_values.ts";

const encoder = new TextEncoder();

const NON_ASCII = ["é", "日本", "\u{1F600}", "İ", "￿"];

/** Text that holds at least one non-ASCII character. */
function wideText(random: Random): string {
  return `${randomPick(random, NON_ASCII)}${randomText(random, 4)}`;
}

/** What a message looks like after one JSON round trip. */
export function viaJson(message: unknown): unknown {
  return JSON.parse(JSON.stringify(message));
}

/** The bytes of the parts, one after the other. */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function randomId(random: Random): RequestId {
  return randomChance(random, 0.5)
    ? randomSafeInteger(random)
    : wideText(random);
}

/** A request, notification, or response with non-ASCII strings and params. */
export function randomOutgoing(random: Random): OutgoingMessage {
  const kind = randomBelow(random, 4);
  switch (kind) {
    case 0:
      return {
        jsonrpc: "2.0",
        id: randomId(random),
        method: wideText(random),
        params: randomJson(random, 2),
      };
    case 1:
      return {
        jsonrpc: "2.0",
        method: wideText(random),
        params: randomChance(random, 0.7) ? randomJson(random, 2) : undefined,
      };
    case 2:
      return {
        jsonrpc: "2.0",
        id: randomChance(random, 0.2) ? null : randomId(random),
        result: randomJson(random, 2),
      };
    default:
      return {
        jsonrpc: "2.0",
        id: randomChance(random, 0.2) ? null : randomId(random),
        error: {
          code: randomBetween(random, -32800, -32000),
          message: wideText(random),
        },
      };
  }
}

const URIS = [
  "file:///work/a.eff",
  "file:///work/é.eff",
  "file:///work/日本/b.eff",
];
const REQUEST_METHODS = [
  "textDocument/hover",
  "textDocument/definition",
  "textDocument/documentSymbol",
];

/**
 * Editor events over a document model: an open document changes and closes,
 * a closed document opens, and watched-file events and requests come at any
 * time. The messages carry non-ASCII URIs and text.
 */
export function randomEventSequence(
  random: Random,
  length: number,
): unknown[] {
  const versions = new Map<string, number>();
  const events: unknown[] = [];
  let nextId = 1;
  for (let i = 0; i < length; i++) {
    const uri = randomPick(random, URIS);
    const version = versions.get(uri);
    const kind = randomBelow(random, 5);
    if (kind === 0 && version === undefined) {
      versions.set(uri, 1);
      events.push(didOpen(uri, 1, wideText(random)));
    } else if (kind === 1 && version !== undefined) {
      versions.set(uri, version + 1);
      events.push(didChangeFull(uri, version + 1, wideText(random)));
    } else if (kind === 2 && version !== undefined) {
      versions.delete(uri);
      events.push(didClose(uri));
    } else if (kind === 3) {
      events.push(watched({ uri, type: randomBetween(random, 1, 3) }));
    } else {
      events.push(request(nextId++, randomPick(random, REQUEST_METHODS), {
        textDocument: { uri },
        position: { line: randomBelow(random, 9), character: 0 },
      }));
    }
  }
  return events;
}

/** A frame stream of valid messages, and the messages that a decoder must yield. */
export interface MessageStream {
  readonly bytes: Uint8Array;
  readonly expected: readonly unknown[];
  /** True when a message holds a character beyond ASCII. */
  readonly nonAscii: boolean;
}

/** Event messages and typed messages in one frame stream. */
export function randomMessageStream(random: Random): MessageStream {
  const events = randomEventSequence(random, randomBetween(random, 1, 6));
  const typed = Array.from(
    { length: randomBetween(random, 1, 4) },
    () => randomOutgoing(random),
  );
  const messages: readonly unknown[] = [...events, ...typed];
  const parts = [
    ...events.map(frameOf),
    ...typed.map(encodeMessage),
  ];
  return {
    bytes: concatBytes(parts),
    expected: messages.map(viaJson),
    nonAscii: messages.some((m) => /[^\x20-\x7e]/.test(JSON.stringify(m))),
  };
}

/** One expected decoder result. A null message means that only the tag is checked. */
export type Expected =
  | { readonly tag: "ok"; readonly value: unknown }
  | {
    readonly tag: FrameError["tag"];
    readonly message: string | null;
  };

/** A stream with bad frames between valid ones, and what the decoder yields. */
export interface BadStream {
  readonly bytes: Uint8Array;
  readonly expected: readonly Expected[];
  /** The count of bad frames in the stream. */
  readonly badFrames: number;
  /** The count of valid frames that follow the first bad frame. */
  readonly laterValid: number;
}

const BAD_KINDS = 7;

function cased(random: Random, name: string): string {
  const kind = randomBelow(random, 3);
  return kind === 0
    ? name
    : kind === 1
    ? name.toLowerCase()
    : name.toUpperCase();
}

function frameWith(headers: string, body: Uint8Array): Uint8Array {
  return concatBytes([encoder.encode(`${headers}\r\n\r\n`), body]);
}

function badSegment(
  random: Random,
  kind: number,
): { bytes: Uint8Array; expected: Expected[] } {
  const length = cased(random, "Content-Length");
  switch (kind) {
    case 0: {
      const line = randomPick(random, ["Garbage", "junk é", "no colon"]);
      return {
        bytes: encoder.encode(`${line}\r\n\r\n`),
        expected: [{ tag: "bad-header", message: null }],
      };
    }
    case 1: {
      const value = randomPick(random, ["abc", "-5", "1e3", "", "12x"]);
      return {
        bytes: encoder.encode(`${length}: ${value}\r\n\r\n`),
        expected: [{ tag: "bad-header", message: null }],
      };
    }
    case 2:
      return {
        bytes: encoder.encode("X-Foo: bar\r\n\r\n"),
        expected: [{
          tag: "bad-header",
          message: "the header block has no Content-Length",
        }],
      };
    case 3:
      return {
        bytes: encoder.encode(
          `X-Padding: ${"x".repeat(8200 + randomBelow(random, 50))}`,
        ),
        expected: [{
          tag: "bad-header",
          message: "no end of header within 8192 bytes",
        }],
      };
    case 4: {
      // The recovery rule resumes at the second length header, so the body is
      // yielded after the one error.
      const message = randomOutgoing(random);
      const body = encoder.encode(JSON.stringify(message));
      const middle = randomChance(random, 0.5)
        ? "\r\nContent-Type: application/vscode-jsonrpc"
        : "";
      const second = cased(random, "Content-Length");
      return {
        bytes: frameWith(
          `${length}: ${body.length}${middle}\r\n${second}: ${body.length}`,
          body,
        ),
        expected: [
          {
            tag: "bad-header",
            message: "duplicate Content-Length header",
          },
          { tag: "ok", value: viaJson(message) },
        ],
      };
    }
    case 5: {
      const text = randomPick(random, ["{", "not json", "[1,", '"é']);
      return {
        bytes: frameWith(
          `${length}: ${encoder.encode(text).length}`,
          encoder.encode(text),
        ),
        expected: [{ tag: "bad-json", message: null }],
      };
    }
    default:
      return {
        bytes: frameWith(`${length}: 2`, Uint8Array.of(0xff, 0xfe)),
        expected: [{ tag: "bad-json", message: null }],
      };
  }
}

/**
 * Two to six frames. Each bad frame is a junk block, a bad or missing length,
 * a block that never ends, a duplicate length header, or a body that is not
 * JSON. A valid frame follows each bad frame, except at the end, so each bad
 * region gives one error.
 */
export function randomBadStream(random: Random): BadStream {
  const count = randomBetween(random, 2, 6);
  const bad: boolean[] = [];
  for (let i = 0; i < count; i++) {
    bad.push(!(bad[i - 1] ?? false) && randomChance(random, 0.5));
  }
  if (!bad.includes(true)) bad[1] = true;
  const parts: Uint8Array[] = [];
  const expected: Expected[] = [];
  let laterValid = 0;
  let seenBad = false;
  for (const isBad of bad) {
    if (isBad) {
      const segment = badSegment(random, randomBelow(random, BAD_KINDS));
      parts.push(segment.bytes);
      expected.push(...segment.expected);
      seenBad = true;
    } else {
      const message = randomOutgoing(random);
      parts.push(encodeMessage(message));
      expected.push({ tag: "ok", value: viaJson(message) });
      if (seenBad) laterValid++;
    }
  }
  return {
    bytes: concatBytes(parts),
    expected,
    badFrames: bad.filter(Boolean).length,
    laterValid,
  };
}

/** Sorted offsets in the range 0 up to and including `length`. */
export function randomCuts(random: Random, length: number): number[] {
  const kind = randomBelow(random, 3);
  if (kind === 0) return [];
  if (kind === 1 && length <= 700) {
    return Array.from({ length: length + 1 }, (_, i) => i);
  }
  const cuts: number[] = [];
  const count = randomBetween(random, 1, 12);
  for (let i = 0; i < count; i++) cuts.push(randomBelow(random, length + 1));
  return cuts.sort((a, b) => a - b);
}

/**
 * Pushes the bytes to the decoder, cut at the offsets, through one reused
 * buffer. After each push the buffer is overwritten, as a stream reader does.
 */
export function feedChunked(
  decoder: FrameDecoder,
  bytes: Uint8Array,
  cuts: readonly number[],
): Result<unknown, FrameError>[] {
  const scratch = new Uint8Array(bytes.length);
  const out: Result<unknown, FrameError>[] = [];
  let from = 0;
  for (const cut of [...cuts, bytes.length]) {
    const size = cut - from;
    scratch.set(bytes.subarray(from, cut), 0);
    out.push(...decoder.push(scratch.subarray(0, size)));
    scratch.fill(0xaa);
    from = cut;
  }
  return out;
}

const FRAGMENTS = [
  "Content-Length: ",
  "content-length:",
  "Content-Le",
  "\r\n\r\n",
  "\r\n",
  "12",
  "{}",
  ": ",
  "Content-Length: 2\r\n\r\n{}",
  "Content-Length: 1\r\n\r\n{",
];

/** Byte chunks of junk, with fragments of headers, and sometimes a long run. */
export function randomJunkChunks(random: Random): Uint8Array[] {
  const count = randomBetween(random, 1, 14);
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const kind = randomBelow(random, 8);
    chunks.push(
      kind === 0
        ? new Uint8Array(9000).fill(120)
        : kind <= 3
        ? encoder.encode(randomPick(random, FRAGMENTS))
        : randomBytes(random, 40),
    );
  }
  return chunks;
}

export type MessageClass = "request" | "notification" | "response" | "invalid";

/**
 * A JSON value and its JSON-RPC class. For a request and for an invalid value,
 * `id` is the id that the classifier keeps; otherwise it is null.
 */
export interface Classified {
  readonly value: JsonValue;
  readonly expected: MessageClass;
  readonly id: RequestId | null;
}

const BAD_IDS: readonly JsonValue[] = [null, true, [], {}, [1]];
const BAD_VERSIONS: readonly JsonValue[] = ["1.0", 2, null, "2.0 ", ["2.0"]];

function usableId(random: Random): RequestId {
  return randomChance(random, 0.5)
    ? randomBetween(random, -5, 5)
    : randomText(random, 3);
}

function extras(random: Random): { readonly [key: string]: JsonValue } {
  return randomChance(random, 0.3) ? { extra: randomJson(random, 1) } : {};
}

/**
 * A JSON value of a known JSON-RPC 2.0 class: a valid request, notification,
 * or response, a valid shape with one defect, or a random JSON value.
 */
export function randomClassified(random: Random): Classified {
  const id = usableId(random);
  const method = wideText(random);
  const params = randomJson(random, 1);
  const rpc = { jsonrpc: "2.0", ...extras(random) };
  const invalid = (value: JsonValue, kept: RequestId | null = null) => ({
    value,
    expected: "invalid" as const,
    id: kept,
  });
  const kind = randomBelow(random, 21);
  switch (kind) {
    case 0:
      return {
        value: { ...rpc, id, method, params },
        expected: "request",
        id,
      };
    case 1:
      return {
        value: { ...rpc, method, params },
        expected: "notification",
        id: null,
      };
    case 2:
      return {
        value: {
          ...rpc,
          id: randomChance(random, 0.3) ? null : id,
          result: params,
        },
        expected: "response",
        id: null,
      };
    case 3:
      return {
        value: {
          ...rpc,
          id,
          error: { code: -32600, message: method, data: params },
        },
        expected: "response",
        id: null,
      };
    case 4:
      return invalid(randomPick(random, [null, 7, "x", true, [], [1]]));
    case 5:
      return invalid({ id, method, params }, id);
    case 6:
      return invalid(
        { jsonrpc: randomPick(random, BAD_VERSIONS), id, method },
        id,
      );
    case 7:
      return invalid({
        jsonrpc: "2.0",
        id,
        method: randomPick(random, BAD_IDS),
      }, id);
    case 8:
      return invalid({
        jsonrpc: "2.0",
        id: randomPick(random, BAD_IDS),
        method,
      });
    case 9:
      return invalid({ jsonrpc: "2.0", params });
    case 10:
      return invalid({
        jsonrpc: "2.0",
        id: randomPick(random, BAD_IDS.slice(1)),
        result: 1,
      });
    case 11:
      return invalid({ jsonrpc: "2.0", id }, id);
    case 12:
      return invalid({
        jsonrpc: "2.0",
        id,
        result: null,
        error: { code: 1, message: "m" },
      }, id);
    case 13:
      return invalid({
        jsonrpc: "2.0",
        id,
        error: randomPick(random, [null, "e", 1, []]),
      }, id);
    case 14:
      return invalid(
        { jsonrpc: "2.0", id, error: { code: "1", message: "m" } },
        id,
      );
    case 15:
      return invalid(
        { jsonrpc: "2.0", id, error: { code: 1, message: 2 } },
        id,
      );
    case 16:
      return invalid({ jsonrpc: "2.0", id, error: { message: "m" } }, id);
    default: {
      const value = randomJson(random, 3);
      return { value, expected: "invalid", id: null };
    }
  }
}

/** The kind of JSON that a value holds. */
function kindOf(value: unknown): string {
  return value === null
    ? "null"
    : Array.isArray(value)
    ? "array"
    : typeof value;
}

const SWAP_POOL: readonly JsonValue[] = ["x", true, null, [], 7, {}];

/** Replaces, or removes when `update` returns undefined, the node at the path. */
function updateAt(
  root: JsonValue,
  path: readonly string[],
  update: (old: JsonValue) => JsonValue | undefined,
): JsonValue {
  if (path.length === 0) return update(root) ?? null;
  const [key, ...rest] = path;
  if (typeof root !== "object" || root === null || Array.isArray(root)) {
    return root;
  }
  const entries = Object.entries(root);
  const next: [string, JsonValue][] = [];
  for (const [name, child] of entries) {
    if (name !== key) {
      next.push([name, child]);
    } else if (rest.length === 0) {
      const changed = update(child);
      if (changed !== undefined) next.push([name, changed]);
    } else {
      next.push([name, updateAt(child, rest, update)]);
    }
  }
  return Object.fromEntries(next);
}

/** The params of an editor request that the four narrowers all accept. */
export const EDITOR_PARAMS: JsonValue = {
  textDocument: { uri: "file:///work/é.eff", version: 3 },
  position: { line: 2, character: 5 },
  context: { includeDeclaration: true },
  newName: "日本",
};

/** The params of `initialize`. */
export const INITIALIZE_PARAMS: JsonValue = {
  initializationOptions: { debounceMs: 50, writeOnSave: true },
};

/** The paths of the nodes of the editor params, which hold a value of their own. */
export const EDITOR_PATHS: readonly string[] = [
  "textDocument",
  "textDocument.uri",
  "textDocument.version",
  "position",
  "position.line",
  "position.character",
  "context",
  "context.includeDeclaration",
  "newName",
];

const INITIALIZE_PATHS: readonly string[] = [
  "initializationOptions",
  "initializationOptions.debounceMs",
  "initializationOptions.writeOnSave",
];

export type MutationOp = "swap" | "delete" | "extra" | "replace-all";

/** Params that come from a valid base by one mutation. */
export interface MutatedParams {
  readonly base: "editor" | "initialize";
  readonly op: MutationOp;
  /** The dotted path of the changed node. It is empty for "replace-all". */
  readonly path: string;
  readonly params: JsonValue;
}

/**
 * Valid params with one change: a value of another type at a path, a field
 * removed, an extra field added to an object, or the whole value replaced by
 * a value that is not an object.
 */
export function randomMutation(random: Random): MutatedParams {
  const editor = randomChance(random, 0.7);
  const baseValue = editor ? EDITOR_PARAMS : INITIALIZE_PARAMS;
  const base = editor ? "editor" : "initialize";
  const paths = editor ? EDITOR_PATHS : INITIALIZE_PATHS;
  const ops: readonly MutationOp[] = ["swap", "delete", "extra", "replace-all"];
  const op = randomPick(random, ops);
  const path = randomPick(random, paths);
  const segments = path.split(".");
  switch (op) {
    case "replace-all":
      return {
        base,
        op,
        path: "",
        params: randomPick(random, [null, 7, "x", true, [], [1]]),
      };
    case "delete":
      return {
        base,
        op,
        path,
        params: updateAt(baseValue, segments, () => undefined),
      };
    case "swap":
      return {
        base,
        op,
        path,
        params: updateAt(baseValue, segments, (old) => {
          const pool = SWAP_POOL.filter((v) => kindOf(v) !== kindOf(old));
          return randomPick(random, pool);
        }),
      };
    default: {
      const parent = segments.slice(0, -1);
      const key = randomPick(random, ["extra", "é", "zz"]);
      const objectPath = OBJECT_PATHS.includes(parent.join(".")) ? parent : [];
      return {
        base,
        op,
        path: [...objectPath, key].join("."),
        params: updateAt(
          baseValue,
          objectPath,
          (old) =>
            typeof old === "object" && old !== null && !Array.isArray(old)
              ? { ...old, [key]: randomJson(random, 1) }
              : old,
        ),
      };
    }
  }
}

const OBJECT_PATHS: readonly string[] = [
  "",
  "textDocument",
  "position",
  "context",
  "initializationOptions",
];
