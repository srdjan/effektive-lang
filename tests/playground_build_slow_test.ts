// Slow test of the playground build. It runs `build` into a temporary
// directory, which starts `deno bundle` as a subprocess.

import { EditorState } from "@codemirror/state";
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, toFileUrl } from "@std/path";
import { build } from "../playground/build.ts";
import {
  type FocusKeyEvent,
  modalityAfterKeydown,
  outputExtensions,
  sourceExtensions,
} from "../playground/src/editor.ts";
import { Program } from "../src/core/frontend.ts";
import { withTempDir } from "../scripts/lib.ts";

const OUTPUTS: readonly string[] = [
  "index.html",
  "app.js",
  "app.css",
  "examples.json",
  "fonts/bricolage-grotesque-latin.woff2",
  "fonts/OFL.txt",
];

const EXAMPLE_PATHS: readonly string[] = [
  "collections.eff",
  "effektive.json",
  "host/providers.effi",
  "log.eff",
  "main.eff",
  "pay.eff",
  "users-service.eff",
  "users.eff",
];

Deno.test("build writes the page files and the examples", async () => {
  await withTempDir("effektive-playground-", async (dir) => {
    const out = `${dir}/dist`;
    const result = await build(out);
    assert(result.ok, result.ok ? "" : JSON.stringify(result.error));
    for (const name of OUTPUTS) {
      assert(Deno.statSync(`${out}/${name}`).isFile, `${name} is missing`);
    }
    const examples: unknown = JSON.parse(
      Deno.readTextFileSync(`${out}/examples.json`),
    );
    assert(typeof examples === "object" && examples !== null);
    assertEquals(Object.keys(examples).sort(), [...EXAMPLE_PATHS]);
    const files: Record<string, string> = {};
    for (const [path, text] of Object.entries(examples)) {
      assert(typeof text === "string", path);
      files[path] = text;
    }
    const revision = Program("").update({ set: files });
    assert(revision.ok);
    assertEquals(revision.value.diagnostics, []);
    const app = Deno.readFileSync(`${out}/app.js`);
    assert(app.byteLength > 0);
    const appText = new TextDecoder().decode(app);
    assert(
      !appText.includes("light-fp-lint"),
      "app.js must not bundle deno.json",
    );
    assert(
      !appText.includes(".claude/worktrees"),
      "app.js must not bundle deno.json",
    );
    assertEquals(result.value.appBytes, app.byteLength);
    assert(result.value.appGzipBytes > 0);
  });
});

Deno.test("build refuses repository targets reached through symbolic links", async () => {
  await withTempDir("effektive-playground-links-", async (dir) => {
    const root = `${dir}/repository`;
    Deno.mkdirSync(`${root}/playground`, { recursive: true });
    Deno.mkdirSync(`${root}/src/core`, { recursive: true });
    const sentinel = `${root}/src/core/keep.txt`;
    Deno.writeTextFileSync(sentinel, "keep");
    Deno.copyFileSync(
      fromFileUrl(new URL("../playground/build.ts", import.meta.url)),
      `${root}/playground/build.ts`,
    );
    const copied: { build: typeof build } = await import(
      toFileUrl(`${root}/playground/build.ts`).href
    );
    Deno.symlinkSync(root, `${dir}/alias`);
    Deno.symlinkSync(`${root}/src`, `${root}/playground/dist`);
    Deno.symlinkSync(`${dir}/missing`, `${dir}/dangling`);
    for (
      const out of [
        `${root}/src/core`,
        `${dir}/alias/src/core`,
        `${dir}/alias/src/new/output`,
        `${dir}/alias`,
        `${root}/playground/dist/core`,
        `${dir}/dangling`,
      ]
    ) {
      assertEquals(await copied.build(out), {
        ok: false,
        error: { tag: "unsafe-out-dir", outDir: out },
      });
      assertEquals(Deno.readTextFileSync(sentinel), "keep");
    }
  });
});

function keyEvent(overrides: Partial<FocusKeyEvent> = {}): FocusKeyEvent {
  return {
    key: "Tab",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    inEditor: false,
    ...overrides,
  };
}

Deno.test("editor keyboard focus modality tracks Tab and outside keys without triggering on typing or shortcuts", () => {
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Tab", inEditor: false })),
    "keyboard",
  );
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Tab", inEditor: true })),
    "keyboard",
  );
  for (const key of ["a", " ", "Enter", "Backspace", "ArrowRight", "Escape"]) {
    assertEquals(
      modalityAfterKeydown("pointer", keyEvent({ key, inEditor: true })),
      "pointer",
      key,
    );
    assertEquals(
      modalityAfterKeydown("keyboard", keyEvent({ key, inEditor: true })),
      "keyboard",
      key,
    );
  }
  for (const key of ["Enter", " ", "ArrowDown", "Home", "End"]) {
    assertEquals(
      modalityAfterKeydown("pointer", keyEvent({ key, inEditor: false })),
      "keyboard",
      key,
    );
  }
  for (const key of ["Shift", "Control", "Alt", "Meta"]) {
    assertEquals(
      modalityAfterKeydown("pointer", keyEvent({ key, inEditor: false })),
      "pointer",
      key,
    );
    assertEquals(
      modalityAfterKeydown("keyboard", keyEvent({ key, inEditor: false })),
      "keyboard",
      key,
    );
  }
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Tab", metaKey: true })),
    "pointer",
  );
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Tab", ctrlKey: true })),
    "pointer",
  );
  assertEquals(
    modalityAfterKeydown("pointer", keyEvent({ key: "Enter", altKey: true })),
    "pointer",
  );
});

Deno.test("sourceExtensions and outputExtensions create valid CodeMirror states", () => {
  const sourceState = EditorState.create({
    doc: "const x = 1\n",
    extensions: sourceExtensions({
      hover: () => undefined,
      onUpdate: () => {},
    }),
  });
  assertEquals(sourceState.doc.toString(), "const x = 1\n");

  const outputState = EditorState.create({
    doc: "export const x = 1;\n",
    extensions: outputExtensions(),
  });
  assertEquals(outputState.doc.toString(), "export const x = 1;\n");
  assertEquals(outputState.readOnly, true);
});
