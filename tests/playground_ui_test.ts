// Fast contract tests for playground UI polish: source-pane hover tooltip
// clamping, tablet header deduplication, and keyboard-only focus rings.

import { assert } from "@std/assert";
import { fromFileUrl } from "@std/path";

const ROOT = fromFileUrl(new URL("../", import.meta.url));

Deno.test("source hover tooltips clamp inside #source-pane without viewport-wide width", () => {
  const css = Deno.readTextFileSync(`${ROOT}playground/app.css`);
  const editorTs = Deno.readTextFileSync(`${ROOT}playground/src/editor.ts`);

  assert(
    editorTs.includes(
      "tooltipSpace: (view) => view.dom.getBoundingClientRect()",
    ),
  );
  assert(editorTs.includes('position: "absolute"'));
  assert(!editorTs.includes("90vw"));

  assert(css.includes("#source-pane .cm-tooltip-hover"));
  assert(css.includes("max-width: min(36rem, calc(100% - 16px));"));
  assert(css.includes("overflow-wrap: anywhere;"));
  assert(css.includes("word-break: break-word;"));
});

Deno.test("tablet layout shows Source in #source-title without repeating #source-file, while desktop restores it", () => {
  const html = Deno.readTextFileSync(`${ROOT}playground/index.html`);
  const css = Deno.readTextFileSync(`${ROOT}playground/app.css`);

  assert(html.includes('<span class="source-label">Source </span>'));
  assert(html.includes('id="source-file"'));

  const wideStart = css.indexOf("@media (min-width: 720px) {");
  const desktopStart = css.indexOf("@media (min-width: 1024px) {");
  assert(wideStart > 0 && desktopStart > wideStart);

  const tabletBlock = css.slice(wideStart, desktopStart);
  const desktopBlock = css.slice(desktopStart);

  assert(tabletBlock.includes("#source-file {"));
  assert(tabletBlock.includes("clip-path: inset(50%);"));
  assert(desktopBlock.includes("#source-title > .source-label {"));
  assert(desktopBlock.includes("#source-file {"));
  assert(desktopBlock.includes("clip-path: none;"));
});

Deno.test("editor panes gate focus rings on keyboard modality instead of Chromium contenteditable :focus-visible", () => {
  const css = Deno.readTextFileSync(`${ROOT}playground/app.css`);
  const editorTs = Deno.readTextFileSync(`${ROOT}playground/src/editor.ts`);

  assert(!editorTs.includes(":has(.cm-content:focus-visible)"));
  assert(editorTs.includes('const KEYBOARD_FOCUS_CLASS = "keyboard-focus"'));
  assert(css.includes(".pane .cm-content:focus-visible"));
  assert(css.includes(".pane.keyboard-focus::after"));
  assert(css.includes("2px solid var(--accent)"));
});
