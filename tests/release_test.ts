import { assert, assertEquals, assertRejects } from "@std/assert";
import { compareEntryName, guardBundle } from "../scripts/package.ts";
import {
  describe,
  releaseTexts,
  withInterruptRestore,
} from "../scripts/release.ts";

const CONFIG = `{
  "name": "@x/y",
  "version": "0.9.9",
  "license": "MIT"
}
`;

const CHANGELOG = `# Changelog

## Unreleased

- First entry.
- Second entry
  with a second line.

## 0.9.9 - 2026-10-01

- Older entry.
`;

const HEADING_ONLY = `# Changelog

## Unreleased

## 0.9.9 - 2026-10-01

- Older entry.
`;

const BLANK_ONLY = `# Changelog

## Unreleased


## 0.9.9 - 2026-10-01

- Older entry.
`;

const LAST_SECTION = `# Changelog

## Unreleased

- Only entry.
`;

type Case = {
  readonly name: string;
  readonly changelog: string;
  readonly config: string;
  readonly version: string;
  readonly expected: ReturnType<typeof releaseTexts>;
};

const CASES: readonly Case[] = [
  {
    name: "moves the entries under the new heading",
    changelog: CHANGELOG,
    config: CONFIG,
    version: "0.10.0",
    expected: {
      ok: true,
      value: {
        changelog: `# Changelog

## Unreleased

## 0.10.0 - 2026-11-01

- First entry.
- Second entry
  with a second line.

## 0.9.9 - 2026-10-01

- Older entry.
`,
        config: `{
  "name": "@x/y",
  "version": "0.10.0",
  "license": "MIT"
}
`,
        versionModule:
          '// The release version, kept in sync with `deno.json` by `scripts/release.ts`.\nexport const VERSION = "0.10.0";\n',
      },
    },
  },
  {
    name: "moves entries when Unreleased is the last section",
    changelog: LAST_SECTION,
    config: CONFIG,
    version: "1.0.0",
    expected: {
      ok: true,
      value: {
        changelog: `# Changelog

## Unreleased

## 1.0.0 - 2026-11-01

- Only entry.
`,
        config: `{
  "name": "@x/y",
  "version": "1.0.0",
  "license": "MIT"
}
`,
        versionModule:
          '// The release version, kept in sync with `deno.json` by `scripts/release.ts`.\nexport const VERSION = "1.0.0";\n',
      },
    },
  },
  {
    name: "rejects an empty Unreleased section",
    changelog: HEADING_ONLY,
    config: CONFIG,
    version: "0.10.0",
    expected: { ok: false, error: { tag: "empty-unreleased" } },
  },
  {
    name: "rejects a whitespace-only Unreleased section",
    changelog: BLANK_ONLY,
    config: CONFIG,
    version: "0.10.0",
    expected: { ok: false, error: { tag: "empty-unreleased" } },
  },
  {
    name: "rejects an equal version",
    changelog: CHANGELOG,
    config: CONFIG,
    version: "0.9.9",
    expected: {
      ok: false,
      error: { tag: "not-rising", version: "0.9.9", current: "0.9.9" },
    },
  },
  {
    name: "rejects a lower version",
    changelog: CHANGELOG,
    config: CONFIG,
    version: "0.9.8",
    expected: {
      ok: false,
      error: { tag: "not-rising", version: "0.9.8", current: "0.9.9" },
    },
  },
  {
    name: "rejects a version text that is not X.Y.Z",
    changelog: CHANGELOG,
    config: CONFIG,
    version: "1.0",
    expected: { ok: false, error: { tag: "bad-version", version: "1.0" } },
  },
  {
    name: "rejects a changelog without the Unreleased heading",
    changelog: "# Changelog\n\n## 0.9.9 - 2026-10-01\n\n- Older entry.\n",
    config: CONFIG,
    version: "0.10.0",
    expected: { ok: false, error: { tag: "no-unreleased-heading" } },
  },
  {
    name: "rejects a config without a version line",
    changelog: CHANGELOG,
    config: '{\n  "name": "@x/y"\n}\n',
    version: "0.10.0",
    expected: { ok: false, error: { tag: "no-config-version" } },
  },
];

for (const c of CASES) {
  Deno.test(`releaseTexts ${c.name}`, () => {
    assertEquals(
      releaseTexts(c.changelog, c.config, c.version, "2026-11-01"),
      c.expected,
    );
  });
}

Deno.test("describe writes one text for each release error", () => {
  assertEquals(
    describe({ tag: "bad-version", version: "1.0" }),
    'release: "1.0" is not a version of the form X.Y.Z',
  );
  assertEquals(
    describe({ tag: "no-unreleased-heading" }),
    "release: CHANGELOG.md has no `## Unreleased` heading",
  );
  assertEquals(
    describe({ tag: "empty-unreleased" }),
    "release: Unreleased has no entries in CHANGELOG.md",
  );
  assertEquals(
    describe({ tag: "no-config-version" }),
    'release: deno.json has no `  "version": "X.Y.Z"` line',
  );
  assertEquals(
    describe({ tag: "not-rising", version: "0.9.8", current: "0.9.9" }),
    "release: 0.9.8 does not rise above 0.9.9",
  );
});

Deno.test("compareEntryName satisfies strict weak ordering including equal names", () => {
  assertEquals(compareEntryName("a.txt", "a.txt"), 0);
  assertEquals(compareEntryName("a.txt", "b.txt"), -1);
  assertEquals(compareEntryName("b.txt", "a.txt"), 1);
  const names = ["b", "a", "b", "c", "a"];
  assertEquals([...names].sort(compareEntryName), ["a", "a", "b", "b", "c"]);
});

Deno.test("guardBundle places the Deno version check as the first static import", () => {
  const sample = 'import { x } from "./dep.js";\nconsole.log(x);\n';
  const guarded = guardBundle(sample);
  const firstLine = guarded.split("\n")[0];
  assert(firstLine.startsWith('import "data:application/javascript,'));
  assert(firstLine.endsWith('";'));
  assert(
    guarded.indexOf('import "data:application/javascript,') <
      guarded.indexOf('import { x } from "./dep.js";'),
  );
  const encoded = firstLine.slice(
    'import "data:application/javascript,'.length,
    -2,
  );
  const decoded = decodeURIComponent(encoded);
  const exitCodes = (version: string): readonly number[] => {
    const codes: number[] = [];
    new Function("Deno", "console", decoded)(
      { version: { deno: version }, exit: (code: number) => codes.push(code) },
      { error: () => {} },
    );
    return codes;
  };
  for (const version of ["2.9.9", "2.9.10", "2.9.42"]) {
    assertEquals(exitCodes(version), [], version);
  }
  for (const version of ["2.9.8", "2.8.12", "2.10.9", "3.0.0", "2.9.10-rc.1"]) {
    assertEquals(exitCodes(version), [2], version);
  }

  const withShebang = `#!/usr/bin/env -S deno run\n${sample}`;
  const guardedShebang = guardBundle(withShebang);
  const lines = guardedShebang.split("\n");
  assertEquals(lines[0], "#!/usr/bin/env -S deno run");
  assert(lines[1].startsWith('import "data:application/javascript,'));
});

Deno.test("withInterruptRestore restores on SIGINT or error and always removes listener", async () => {
  const trace: string[] = [];
  let registered: (() => void) | undefined;
  const ports = {
    addSignal: (listener: () => void) => {
      registered = listener;
      trace.push("add");
    },
    removeSignal: (listener: () => void) => {
      assertEquals(listener, registered);
      registered = undefined;
      trace.push("remove");
    },
    onInterrupt: () => {
      trace.push("interrupt");
    },
  };

  // Normal completion: listener is removed, no restore occurs.
  const ok = await withInterruptRestore(
    () => trace.push("restore"),
    () => Promise.resolve(42),
    ports,
  );
  assertEquals(ok, 42);
  assertEquals(trace, ["add", "remove"]);
  assertEquals(registered, undefined);

  // SIGINT during action: restores once, notifies interrupt, and removes listener.
  trace.length = 0;
  await withInterruptRestore(
    () => trace.push("restore"),
    () => {
      registered?.();
      registered?.();
      return Promise.resolve();
    },
    ports,
  );
  assertEquals(trace, ["add", "restore", "interrupt", "interrupt", "remove"]);
  assertEquals(registered, undefined);

  // Thrown error during action: restores once, rethrows, and removes listener.
  trace.length = 0;
  await assertRejects(
    () =>
      withInterruptRestore(
        () => trace.push("restore"),
        () => Promise.reject(new Error("boom")),
        ports,
      ),
    Error,
    "boom",
  );
  assertEquals(trace, ["add", "restore", "remove"]);
  assertEquals(registered, undefined);
});
