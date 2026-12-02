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
import { startProcess } from "./e2e.ts";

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
  let out = "";
  let err = "";
  let announce: (line: string) => void = () => {};
  const urlLine = new Promise<string>((resolve) => {
    announce = resolve;
  });
  const running = startProcess({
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
  }, (text) => {
    out += text;
    const found = SERVER_URL_LINE.exec(out);
    if (found !== null) announce(found[0]);
  }, (text) => {
    err += text;
  });
  const stop = running.stop;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), deadlineMs);
  });
  try {
    const outcome = await Promise.race([urlLine, running.child.status, limit]);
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

// Runs in the page, which the Deno type check cannot see, so it is a string.
function textCenter(selector: string, wanted: string): string {
  return `(() => {
    const root = document.querySelector(${JSON.stringify(selector)});
    const wanted = ${JSON.stringify(wanted)};
    if (root === null) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(wanted);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    return null;
  })()`;
}

/**
 * Moves the mouse over the first occurrence of `text` inside `selector`, as a
 * user does. The text may be a bare text node that no element wraps, so the
 * position comes from a text range.
 */
export async function hoverText(
  page: Page,
  selector: string,
  text: string,
): Promise<void> {
  const box: unknown = await page.evaluate(textCenter(selector, text));
  if (
    typeof box !== "object" || box === null || !("x" in box) ||
    !("y" in box) || typeof box.x !== "number" || typeof box.y !== "number"
  ) {
    throw new Error(`no text "${text}" inside ${selector}`);
  }
  await page.mouse.move(box.x, box.y);
}
