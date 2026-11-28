// Laws of the language-server wire, over seeded generated input: the frame
// decoder under random chunking with a reused buffer, its recovery after junk
// and duplicate length headers, its behavior on random bytes, the JSON-RPC
// classifier against a model of the 2.0 shapes, and the params narrowers under
// mutations of valid params. The oracles are one whole-input decode, a JSON
// round trip, and literal tables of the required params.
//
// The decoder keeps its buffer in private fields, so the byte count that it
// retains is not observable. The bound law checks that the decoder does not
// throw and that it makes progress: it yields at most one result for each byte.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  classifyMessage,
  encodeMessage,
  FrameDecoder,
} from "../src/lsp/jsonrpc.ts";
import {
  narrowEditorPositionParams,
  narrowInitializeParams,
  narrowReferencesParams,
  narrowRenameParams,
} from "../src/lsp/protocol.ts";
import {
  EDITOR_PARAMS,
  feedChunked,
  INITIALIZE_PARAMS,
  randomBadStream,
  randomClassified,
  randomCuts,
  randomJunkChunks,
  randomMessageStream,
  randomMutation,
  randomOutgoing,
  viaJson,
} from "./support/lsp_messages.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;

type Tally = Record<string, number>;

function bump(tally: Tally, outcome: string): void {
  tally[outcome] = (tally[outcome] ?? 0) + 1;
}

function where(seed: number, step: number): string {
  return `seed ${seed} step ${step}`;
}

const encoder = new TextEncoder();

Deno.test("BP2-07.L1: chunked frame streams decode as the whole input and as the messages", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 60; step++) {
      const at = where(seed, step);
      const stream = randomMessageStream(random);
      const whole = new FrameDecoder().push(stream.bytes);
      assertEquals(
        whole,
        stream.expected.map((value) => ({ ok: true, value })),
        `${at}: whole decode`,
      );
      const cuts = randomCuts(random, stream.bytes.length);
      const chunked = feedChunked(new FrameDecoder(), stream.bytes, cuts);
      assertEquals(chunked, whole, `${at}: ${cuts.length} cuts`);
      bump(tally, stream.nonAscii ? "non-ascii" : "ascii");
      bump(tally, cuts.length === 0 ? "one chunk" : "split");

      const message = randomOutgoing(random);
      const frame = encodeMessage(message);
      const body = encoder.encode(JSON.stringify(message));
      const header = encoder.encode(
        `Content-Length: ${body.length}\r\n\r\n`,
      );
      assertEquals(frame.subarray(0, header.length), header, `${at}: header`);
      assertEquals(
        new FrameDecoder().push(frame),
        [{ ok: true, value: viaJson(message) }],
        `${at}: round trip`,
      );
      bump(
        tally,
        body.length > JSON.stringify(message).length ? "wide" : "narrow",
      );
    }
  }
  assertEquals(tally, {
    "non-ascii": 479,
    "one chunk": 156,
    ascii: 1,
    narrow: 67,
    split: 324,
    wide: 413,
  });
});

Deno.test("BP2-07.L2: junk and duplicate length headers give one error each, then later frames decode", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 40; step++) {
      const at = where(seed, step);
      const stream = randomBadStream(random);
      const whole = new FrameDecoder().push(stream.bytes);
      const cuts = randomCuts(random, stream.bytes.length);
      const chunked = feedChunked(new FrameDecoder(), stream.bytes, cuts);
      assertEquals(chunked, whole, `${at}: ${cuts.length} cuts`);
      assertEquals(whole.length, stream.expected.length, `${at}: count`);
      whole.forEach((actual, index) => {
        const expected = stream.expected[index];
        const label = `${at}: result ${index}`;
        if (expected.tag === "ok") {
          assertEquals(actual, { ok: true, value: expected.value }, label);
        } else {
          assert(!actual.ok, `${label}: expected ${expected.tag}`);
          assertEquals(actual.error.tag, expected.tag, label);
          if (expected.message !== null) {
            assertEquals(actual.error.message, expected.message, label);
          }
        }
        bump(tally, expected.tag);
      });
      bump(tally, stream.laterValid > 0 ? "later valid" : "no later valid");
    }
  }
  assertEquals(tally, {
    "bad-header": 343,
    "bad-json": 150,
    "later valid": 286,
    "no later valid": 34,
    ok: 889,
  });
});

Deno.test("BP2-07.L3: random byte chunks never throw and give at most one result for each byte", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 80; step++) {
      const at = where(seed, step);
      const decoder = new FrameDecoder();
      let bytes = 0;
      let results = 0;
      randomJunkChunks(random).forEach((chunk, index) => {
        bytes += chunk.length;
        try {
          for (const result of decoder.push(chunk)) {
            results++;
            bump(tally, result.ok ? "ok" : result.error.tag);
          }
        } catch (error) {
          throw new Error(`${at}: chunk ${index} threw ${error}`);
        }
      });
      assert(results <= bytes, `${at}: ${results} results for ${bytes} bytes`);
      bump(tally, results === 0 ? "no result" : "some result");
    }
  }
  assertEquals(tally, {
    "bad-header": 798,
    "bad-json": 193,
    "no result": 137,
    "some result": 503,
    ok: 177,
  });
});

Deno.test("BP2-07.L4: classifyMessage gives the one tag of the JSON-RPC 2.0 shape", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 150; step++) {
      const at = where(seed, step);
      const { value, expected, id } = randomClassified(random);
      const actual = classifyMessage(value);
      assertEquals(actual.tag, expected, `${at}: ${JSON.stringify(value)}`);
      if (actual.tag === "invalid") {
        assertEquals(actual.id, id, `${at}: invalid id`);
      }
      if (actual.tag === "request") {
        assertEquals(actual.message.id, id, `${at}: request id`);
      }
      bump(tally, actual.tag);
    }
  }
  assertEquals(tally, {
    invalid: 961,
    notification: 64,
    request: 56,
    response: 119,
  });
});

const POSITION_REQUIRED = [
  "textDocument",
  "textDocument.uri",
  "position",
  "position.line",
  "position.character",
];
const REQUIRED = {
  position: POSITION_REQUIRED,
  references: [...POSITION_REQUIRED, "context", "context.includeDeclaration"],
  rename: [...POSITION_REQUIRED, "newName"],
};

Deno.test("BP2-07.L5: the params narrowers return a value for each mutation of valid params", () => {
  const narrowers = [
    ["position", narrowEditorPositionParams],
    ["references", narrowReferencesParams],
    ["rename", narrowRenameParams],
  ] as const;
  for (const [name, narrow] of narrowers) {
    assertEquals(narrow(EDITOR_PARAMS).ok, true, `${name}: valid params`);
  }
  assertEquals(narrowInitializeParams(INITIALIZE_PARAMS).ok, true);

  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 150; step++) {
      const { base, op, path, params } = randomMutation(random);
      const at = `${where(seed, step)}: ${base} ${op} ${path}`;
      const initialize = narrowInitializeParams(params);
      assertEquals(
        initialize.ok,
        op !== "replace-all",
        `${at}: initialize`,
      );
      bump(tally, `initialize ${initialize.ok ? "accepted" : "rejected"}`);
      if (base !== "editor") continue;
      for (const [name, narrow] of narrowers) {
        const result = narrow(params);
        if (!result.ok) {
          assert(result.error.length > 0, `${at}: ${name} error text`);
        }
        const required = REQUIRED[name].includes(path);
        const rejected = op === "replace-all" ||
          (op !== "extra" && required);
        const accepted = op === "extra" || (op === "delete" && !required);
        if (rejected) assertEquals(result.ok, false, `${at}: ${name}`);
        if (accepted) assertEquals(result.ok, true, `${at}: ${name}`);
        bump(tally, `${name} ${result.ok ? "accepted" : "rejected"}`);
      }
    }
  }
  assertEquals(tally, {
    "initialize accepted": 876,
    "initialize rejected": 324,
    "position accepted": 354,
    "position rejected": 475,
    "references accepted": 254,
    "references rejected": 575,
    "rename accepted": 309,
    "rename rejected": 520,
  });
});
