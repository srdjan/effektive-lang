// Version pins. Each row names the source constant of a version, a file, and
// the exact text that the file must hold. A change of the constant fails each
// row of that version until the row and its file hold the new version. The
// table does not cover the guides in `docs/`.

import { assertEquals, assertStringIncludes } from "@std/assert";
import { MINIMUM_DENO_VERSION, SUPPORTED_DENO } from "../scripts/package.ts";
import { EFFECT_VERSION } from "../src/cli/tsc.ts";
import { VERSION } from "../src/host/version.ts";

const TYPESCRIPT_VERSION = "5.9.3";

const ROOT = new URL("../", import.meta.url);

const PINS: ReadonlyArray<
  readonly [version: string, file: string, text: string]
> = [
  [
    MINIMUM_DENO_VERSION,
    "editors/vscode/package.json",
    '"description": "The Deno executable that starts the language server: 2.9.9 or a later 2.9 version."',
  ],
  [
    EFFECT_VERSION,
    "fixtures/tutorial/deno.json",
    '"effect": "npm:effect@4.1.2"',
  ],
  [
    EFFECT_VERSION,
    "fixtures/axiomatic-hexagonal/deno.json",
    '"effect": "npm:effect@4.1.2"',
  ],
  [
    EFFECT_VERSION,
    "fixtures/applications/order-lifecycle/deno.json",
    '"effect": "npm:effect@4.1.2"',
  ],
  [
    EFFECT_VERSION,
    "fixtures/applications/portable-publisher/deno.json",
    '"effect": "npm:effect@4.1.2"',
  ],
  [
    EFFECT_VERSION,
    "fixtures/applications/scheduled-worker/deno.json",
    '"effect": "npm:effect@4.1.2"',
  ],
  [
    EFFECT_VERSION,
    "fixtures/applications/service-workflow/deno.json",
    '"effect": "npm:effect@4.1.2"',
  ],
  [
    EFFECT_VERSION,
    "fixtures/applications/stream-processor/deno.json",
    '"effect": "npm:effect@4.1.2"',
  ],
  [TYPESCRIPT_VERSION, "deno.json", '"typescript": "npm:typescript@5.9.3"'],
  [
    MINIMUM_DENO_VERSION,
    "README.md",
    "The project needs Deno 2.9.9 or a later 2.9 version.",
  ],
  [EFFECT_VERSION, "README.md", "Generated TypeScript targets Effect 4.1.2."],
];

for (const [version, file, text] of PINS) {
  Deno.test(`${file} holds ${text}`, () => {
    assertStringIncludes(text, version);
    const source = Deno.readTextFileSync(new URL(file, ROOT));
    assertEquals(source.includes(text), true);
  });
}

Deno.test("the project supports the running Deno version", () => {
  assertEquals(SUPPORTED_DENO.test(Deno.version.deno), true);
});

Deno.test("src/host/version.ts matches the version in deno.json", () => {
  const config: unknown = JSON.parse(
    Deno.readTextFileSync(new URL("deno.json", ROOT)),
  );
  const version = typeof config === "object" && config !== null &&
      "version" in config && typeof config.version === "string"
    ? config.version
    : undefined;
  assertEquals(VERSION, version);
});
