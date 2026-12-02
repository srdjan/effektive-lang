// @light-fp adapter
// The browser side of the end-to-end harness. `withPlayground` builds and
// serves the playground in a subprocess, opens it in headless Chromium, and
// always closes the browser and stops the server. Every wait has a deadline.
// The playground server binds a fixed port, so two scenarios cannot run at the
// same time. The port stays out of each receipt. A test that imports this file
// needs a browser, so it is not part of either Deno suite: `deno task
// test:browser` runs it.

import { chromium, type Page } from "playwright-core";
import { fromFileUrl } from "@std/path";
import { subprocessEnvironment } from "./e2e.ts";
import { terminateProcess } from "./lsp_client.ts";

const REPOSITORY = fromFileUrl(new URL("../../", import.meta.url));
const SERVER_URL_LINE = /^http:\/\/127\.0\.0\.1:8790\/$/m;
// A hang guard, not a performance claim. The server builds the page first.
const DEFAULT_DEADLINE_MS = 120_000;

interface Server {
  readonly url: string;
  stop(): Promise<void>;
}

/**
 * Starts `playground/serve.ts` and waits for its URL line. The server builds
 * the page before it prints the line. On the deadline, or when the server
 * exits first, the child is stopped and the error carries its output.
 */
async function startServer(deadlineMs: number): Promise<Server> {
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--quiet",
      "--config",
      `${REPOSITORY}deno.json`,
      "--allow-read",
      "--allow-write",
      "--allow-run=deno",
      "--allow-net=127.0.0.1:8790",
      `${REPOSITORY}playground/serve.ts`,
    ],
    cwd: REPOSITORY,
    env: subprocessEnvironment(),
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const abort = new AbortController();
  let out = "";
  let err = "";
  let announce: (line: string) => void = () => {};
  const urlLine = new Promise<string>((resolve) => {
    announce = resolve;
  });
  const pump = (
    stream: ReadableStream<Uint8Array>,
    onText: (text: string) => void,
  ) => {
    const decoder = new TextDecoder();
    return stream.pipeTo(
      new WritableStream({
        write: (chunk) => onText(decoder.decode(chunk, { stream: true })),
      }),
      { signal: abort.signal },
    ).catch(() => undefined);
  };
  const pumps = [
    pump(child.stdout, (text) => {
      out += text;
      const found = SERVER_URL_LINE.exec(out);
      if (found !== null) announce(found[0]);
    }),
    pump(child.stderr, (text) => {
      err += text;
    }),
  ];
  const stop = async () => {
    await terminateProcess(child);
    abort.abort();
    await Promise.all(pumps);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), deadlineMs);
  });
  try {
    const outcome = await Promise.race([urlLine, child.status, limit]);
    if (outcome === "deadline" || typeof outcome !== "string") {
      await stop();
      throw new Error(
        outcome === "deadline"
          ? `the playground server printed no URL within ${deadlineMs} ms`
          : `the playground server exited with ${outcome.code}\n${out}${err}`,
      );
    }
    return { url: outcome, stop };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Serves the playground, opens it in headless Chromium, and hands the page to
 * `drive`. Each wait of the page has the deadline `deadlineMs`. The browser
 * and the server stop when `drive` ends, also on an error.
 */
export async function withPlayground(
  deadlineMs: number | undefined,
  drive: (page: Page) => Promise<void>,
): Promise<void> {
  const limit = deadlineMs ?? DEFAULT_DEADLINE_MS;
  const server = await startServer(limit);
  try {
    const browser = await chromium.launch({ headless: true, timeout: limit });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(limit);
      await page.goto(server.url);
      await drive(page);
    } finally {
      await browser.close();
    }
  } finally {
    await server.stop();
  }
}

/** The text of `selector` that a user sees on the page. */
export function visibleText(page: Page, selector: string): Promise<string> {
  return page.locator(selector).innerText();
}

/**
 * Replaces the whole text of the source editor, as a user does with select all
 * and paste. The compile runs on the edit, so the page then shows its result.
 */
export async function replaceSource(page: Page, text: string): Promise<void> {
  await page.locator("#source-pane .cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
}
