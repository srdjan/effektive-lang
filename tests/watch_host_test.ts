import { assert, assertEquals, assertRejects } from "@std/assert";
import { main } from "../src/cli/main.ts";
import {
  debounceBatches,
  relativeWatchPaths,
  writeAll,
} from "../src/host/deno_io.ts";
import { memoryIo } from "./cli_helpers.ts";

const source = "type Int = int\nexport const answer = (): Int => 42\n";

Deno.test("watch target checks local hosts on edits, additions, removals and polling without source rechecks", async () => {
  const m = memoryIo({
    "p/effektive.json": "{}",
    "p/m.eff": source,
    "p/helper.ts": "export const n = 1",
  });
  m.script = [
    () => {
      m.files.set("p/helper.ts", "export const n: string = 1");
      return ["helper.ts"];
    },
    () => {
      m.files.set("p/helper.ts", "export const n = 2");
    },
    () => {
      m.files.set("p/local.js", "export const value = 1");
    },
    () => {
      m.files.delete("p/local.js");
    },
    () => {
      m.files.set("p/deno.json", '{"compilerOptions":{"strict":true}}');
    },
    () => {
      m.files.set("p/config/strict.json", '{"strict":true}');
    },
    () => ["m.ts", "m.ts.map"],
    () => {
      m.files.set("p/node_modules/skip.ts", "bad");
      m.files.set("p/.cache/skip.ts", "bad");
    },
  ];
  assertEquals(await main(["watch", "p", "--tsc"], m.io), 0);
  assertEquals(m.checks.length, 7);
  assertEquals(m.err.filter((text) => text === "rechecked: m\n").length, 1);
  assertEquals(
    m.err.filter((text) => text.includes("host inputs changed")).length,
    6,
  );
});

Deno.test("watch retains configuration and source errors during host-only changes", async () => {
  const m = memoryIo({ "p/effektive.json": "{}", "p/m.eff": source });
  m.script = [
    () => {
      m.files.set("p/effektive.json", "{");
    },
    () => {
      m.files.set("p/helper.ts", "export const n = 1");
    },
    () => {
      m.files.set("p/effektive.json", "{}");
      m.files.set("p/m.eff", source.replace("42", '"bad"'));
    },
    () => {
      m.files.set("p/helper.ts", "export const n = 2");
    },
    () => {
      m.files.set("p/m.eff", source);
    },
  ];
  assertEquals(await main(["watch", "p", "--tsc"], m.io), 0);
  assertEquals(m.checks.length, 2);
  assert(m.err.some((text) => text.includes("not valid JSON")));
  assertEquals(
    m.out.filter((text) => text.includes("type-mismatch")).length,
    2,
  );
});

const WATCH_ROOT = "/proj";

Deno.test("H4: debounceBatches closes its underlying iterator on early break", async () => {
  let returnCalled = false;
  let step = 0;
  let releaseSecond: (() => void) | undefined;
  const src: AsyncIterable<readonly string[]> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          step += 1;
          if (step === 1) {
            return Promise.resolve({ value: ["a.eff"], done: false });
          }
          return new Promise((resolve) => {
            releaseSecond = () => resolve({ value: undefined, done: true });
          });
        },
        return() {
          returnCalled = true;
          releaseSecond?.();
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
  const batches: (readonly string[])[] = [];
  for await (const batch of debounceBatches(src, 5)) {
    batches.push(batch);
    break;
  }
  assertEquals(batches, [["a.eff"]]);
  assertEquals(returnCalled, true);
});

Deno.test("H4: debounceBatches clears timers and calls return when the source rejects", async () => {
  let returnCalled = false;
  let step = 0;
  const src: AsyncIterable<readonly string[]> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          step += 1;
          if (step === 1) {
            return Promise.resolve({ value: ["a.eff"], done: false });
          }
          return Promise.reject(new Error("watcher failed"));
        },
        return() {
          returnCalled = true;
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
  await assertRejects(
    async () => {
      for await (const _batch of debounceBatches(src, 50)) {
        // Wait for rejection during quiet window.
      }
    },
    Error,
    "watcher failed",
  );
  assertEquals(returnCalled, true);
});

Deno.test("H4: watch deduplicates consecutive identical read errors and resets on change or recovery", async () => {
  const m = memoryIo({
    [`${WATCH_ROOT}/effektive.json`]: "{}",
    [`${WATCH_ROOT}/a.eff`]: "type I = int\nexport const a: I = 1\n",
  });
  let failureMessage: string | undefined;
  m.script = [
    () => {
      failureMessage = "disk glitch";
    },
    () => {
      // Same error on next poll tick: must be suppressed.
    },
    () => {
      failureMessage = "i/o timeout";
    },
    () => {
      // Same new error: must be suppressed.
    },
    () => {
      // Recovers with unchanged contents: clears lastReadError.
      failureMessage = undefined;
    },
    () => {
      // Same error after recovery: must be printed again.
      failureMessage = "i/o timeout";
    },
  ];
  const io = {
    ...m.io,
    fs: {
      ...m.io.fs,
      readText: (path: string) =>
        path === `${WATCH_ROOT}/a.eff` && failureMessage !== undefined
          ? {
            ok: false as const,
            error: {
              tag: "unreadable" as const,
              path,
              message: failureMessage,
            },
          }
          : m.io.fs.readText(path),
    },
  };
  assertEquals(await main(["watch", WATCH_ROOT], io), 0);
  const errorLines = m.err.filter((line) => line.startsWith("error: "));
  assertEquals(errorLines, [
    "error: a.eff cannot be read: disk glitch\n",
    "error: a.eff cannot be read: i/o timeout\n",
    "error: a.eff cannot be read: i/o timeout\n",
  ]);
});

Deno.test("PRU5: writeAll loops until every byte of a short write is flushed", () => {
  const chunks: Uint8Array[] = [];
  const data = new TextEncoder().encode("hello world!");
  writeAll(
    {
      writeSync(bytes: Uint8Array): number {
        const take = Math.min(3, bytes.length);
        chunks.push(bytes.slice(0, take));
        return take;
      },
    },
    data,
  );
  const combined = new TextDecoder().decode(
    new Uint8Array(chunks.flatMap((c) => [...c])),
  );
  assertEquals(combined, "hello world!");
  assertEquals(chunks.length, 4);
});

Deno.test("PRU5: relativeWatchPaths normalizes Windows backslashes and filters sibling roots", () => {
  assertEquals(
    relativeWatchPaths("C:\\repo\\proj", [
      "C:\\repo\\proj\\effektive.json",
      "C:\\repo\\proj\\sub\\main.eff",
      "C:\\repo\\proj\\deno.lock",
      "C:\\repo\\proj-other\\main.eff",
      "C:\\repo\\proj\\notes.txt",
    ]),
    ["effektive.json", "sub/main.eff", "deno.lock"],
  );
  assertEquals(
    relativeWatchPaths("C:\\", ["C:\\main.eff", "D:\\main.eff"]),
    ["main.eff"],
  );
});
