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

// Runs in the page, which the Deno type check cannot see, so it is a string.
function collectVisibleLines(paneSelector: string): string {
  return `(() => {
    const pane = document.querySelector(${JSON.stringify(paneSelector)});
    if (pane === null) return null;
    const scroller = pane.querySelector(".cm-scroller");
    const content = pane.querySelector(".cm-content");
    const gutter = pane.querySelector(".cm-lineNumbers");
    if (scroller === null || content === null || gutter === null) return null;
    const gutters = Array.from(gutter.querySelectorAll(".cm-gutterElement"))
      .filter((el) => getComputedStyle(el).visibility !== "hidden" && /^\\d+$/.test(el.textContent?.trim() ?? ""))
      .map((el) => ({ n: Number(el.textContent.trim()), top: el.getBoundingClientRect().top }));
    const lines = Array.from(content.querySelectorAll(".cm-line"))
      .map((el) => ({ text: el.innerText.replace(/\\n$/, ""), top: el.getBoundingClientRect().top }));
    const pairs = [];
    for (const g of gutters) {
      let best = null;
      let bestDist = Infinity;
      for (const l of lines) {
        const d = Math.abs(l.top - g.top);
        if (d < bestDist) { bestDist = d; best = l; }
      }
      if (best !== null && bestDist <= 3) pairs.push([g.n, best.text]);
    }
    return {
      pairs,
      scrollTop: scroller.scrollTop,
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
    };
  })()`;
}

/**
 * The full rendered text of a CodeMirror pane (`paneSelector`, such as
 * `#output-pane`), scrolling from top to bottom so virtualized lines render
 * in the DOM and pairing each visible `.cm-line` with its gutter line number.
 */
export async function editorText(
  page: Page,
  paneSelector: string,
): Promise<string> {
  await page.locator(`${paneSelector} .cm-content`).waitFor({
    state: "visible",
  });
  const byNumber = new Map<number, string>();
  await page.evaluate(
    `(() => { const s = document.querySelector(${
      JSON.stringify(paneSelector)
    } + " .cm-scroller"); if (s) s.scrollTop = 0; })()`,
  );
  for (let step = 0; step < 64; step++) {
    await page.evaluate(
      "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
    );
    const snap = await page.evaluate(collectVisibleLines(paneSelector)) as
      | null
      | {
        readonly pairs: readonly (readonly [number, string])[];
        readonly scrollTop: number;
        readonly clientHeight: number;
        readonly scrollHeight: number;
      };
    if (snap === null) {
      throw new Error(`${paneSelector} has no mounted CodeMirror editor`);
    }
    for (const [n, text] of snap.pairs) {
      byNumber.set(n, text);
    }
    if (snap.scrollTop + snap.clientHeight >= snap.scrollHeight - 1) break;
    const nextTop = snap.scrollTop +
      Math.max(100, Math.floor(snap.clientHeight * 0.7));
    await page.evaluate(
      `(() => { const s = document.querySelector(${
        JSON.stringify(paneSelector)
      } + " .cm-scroller"); if (s) s.scrollTop = ${nextTop}; })()`,
    );
  }
  await page.evaluate(
    `(() => { const s = document.querySelector(${
      JSON.stringify(paneSelector)
    } + " .cm-scroller"); if (s) s.scrollTop = 0; })()`,
  );
  const maxLine = Math.max(0, ...byNumber.keys());
  const out: string[] = [];
  for (let n = 1; n <= maxLine; n++) {
    const line = byNumber.get(n);
    if (line === undefined) {
      throw new Error(`${paneSelector} missed line ${n} while scrolling`);
    }
    out.push(line);
  }
  return out.join("\n");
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
