// Prepares a release in one step. Run `deno task release <version>`, where
// <version> is `X.Y.Z`. The task moves the entries of "Unreleased" in
// CHANGELOG.md under a new heading `## <version> - <date>`, with today's UTC
// date. It sets `version` in deno.json and src/host/version.ts to <version>.
// Then it runs `deno task check:static`, `deno task coverage`, and
// `deno task test:browser` in order. When one of these tasks fails, the script writes
// the original texts back and exits 1. The script refuses to run on a dirty working tree.
// It exits 2 when the version argument is missing. It never commits and never
// pushes: the maintainer commits with the subject `vX.Y.Z` and pushes.

import { join } from "@std/path";
import type { Result } from "../src/core/mod.ts";
import { ROOT, runProcess } from "./lib.ts";

const VERSION_TEXT = /^\d+\.\d+\.\d+$/;
const CONFIG_VERSION = /^( {2}"version": ")(\d+\.\d+\.\d+)(")/m;
const UNRELEASED = "## Unreleased\n";
const VERSION_MODULE_PATH = "src/host/version.ts";

/** Formats the pure version module kept in sync with `deno.json`. */
export function versionModuleText(version: string): string {
  return `// The release version, kept in sync with \`deno.json\` by \`scripts/release.ts\`.\nexport const VERSION = "${version}";\n`;
}

/** The reasons that `releaseTexts` refuses a release. */
export type ReleaseError =
  | { readonly tag: "bad-version"; readonly version: string }
  | { readonly tag: "no-unreleased-heading" }
  | { readonly tag: "empty-unreleased" }
  | { readonly tag: "no-config-version" }
  | {
    readonly tag: "not-rising";
    readonly version: string;
    readonly current: string;
  };

/** The new texts of CHANGELOG.md, deno.json, and src/host/version.ts. */
export type ReleaseTexts = {
  readonly changelog: string;
  readonly config: string;
  readonly versionModule: string;
};

function parts(version: string): number[] {
  return version.split(".").map(Number);
}

function rises(version: string, current: string): boolean {
  const next = parts(version);
  const old = parts(current);
  for (let i = 0; i < 3; i++) {
    if (next[i] !== old[i]) return next[i] > old[i];
  }
  return false;
}

/**
 * Computes the texts of a release. The changelog gets the heading
 * `## <version> - <date>` with the entries of "Unreleased", and the text after
 * the entries stays unchanged. The config gets the new `version` by a text
 * replacement of one line.
 */
export function releaseTexts(
  changelog: string,
  config: string,
  version: string,
  date: string,
): Result<ReleaseTexts, ReleaseError> {
  if (!VERSION_TEXT.test(version)) {
    return { ok: false, error: { tag: "bad-version", version } };
  }
  // A match in the text with a leading newline starts at the same index in
  // the changelog.
  const start = `\n${changelog}`.indexOf(`\n${UNRELEASED}`);
  if (start === -1) {
    return { ok: false, error: { tag: "no-unreleased-heading" } };
  }
  const bodyStart = start + UNRELEASED.length;
  const next = changelog.indexOf("\n## ", bodyStart - 1);
  const bodyEnd = next === -1 ? changelog.length : next + 1;
  const entries = changelog.slice(bodyStart, bodyEnd).trim();
  if (entries === "") {
    return { ok: false, error: { tag: "empty-unreleased" } };
  }
  const found = CONFIG_VERSION.exec(config);
  if (found === null) {
    return { ok: false, error: { tag: "no-config-version" } };
  }
  const current = found[2];
  if (!rises(version, current)) {
    return { ok: false, error: { tag: "not-rising", version, current } };
  }
  const rest = changelog.slice(bodyEnd);
  const section = `## ${version} - ${date}\n\n${entries}\n`;
  return {
    ok: true,
    value: {
      changelog: `${changelog.slice(0, bodyStart)}\n${section}${
        rest === "" ? "" : `\n${rest}`
      }`,
      config: config.replace(CONFIG_VERSION, `$1${version}$3`),
      versionModule: versionModuleText(version),
    },
  };
}

export function describe(error: ReleaseError): string {
  switch (error.tag) {
    case "bad-version":
      return `release: "${error.version}" is not a version of the form X.Y.Z`;
    case "no-unreleased-heading":
      return "release: CHANGELOG.md has no `## Unreleased` heading";
    case "empty-unreleased":
      return "release: Unreleased has no entries in CHANGELOG.md";
    case "no-config-version":
      return 'release: deno.json has no `  "version": "X.Y.Z"` line';
    case "not-rising":
      return `release: ${error.version} does not rise above ${error.current}`;
  }
}

async function git(args: string[]): Promise<string> {
  const output = await runProcess("git", args, {
    cwd: ROOT,
    stderr: "inherit",
  });
  return output.stdout;
}

async function runTask(name: string): Promise<boolean> {
  const output = await runProcess("deno", ["task", name], {
    cwd: ROOT,
    stdout: "inherit",
    stderr: "inherit",
  });
  return output.success;
}

async function failedTask(): Promise<string | undefined> {
  for (const name of ["check:static", "coverage", "test:browser"]) {
    if (!(await runTask(name))) return name;
  }
  return undefined;
}

export interface InterruptPorts {
  readonly addSignal: (listener: () => void) => void;
  readonly removeSignal: (listener: () => void) => void;
  readonly onInterrupt: () => void;
}

const DEFAULT_INTERRUPT_PORTS: InterruptPorts = {
  addSignal: (listener) => Deno.addSignalListener("SIGINT", listener),
  removeSignal: (listener) => Deno.removeSignalListener("SIGINT", listener),
  onInterrupt: () => {
    console.error(
      "release: interrupted. CHANGELOG.md, deno.json, and src/host/version.ts are restored.",
    );
    Deno.exit(130);
  },
};

/**
 * Runs `action` while a `SIGINT` handler stands ready to restore the release
 * files. Also restores on a thrown error, and always removes the listener.
 */
export async function withInterruptRestore<T>(
  restore: () => void,
  action: () => Promise<T>,
  ports: InterruptPorts = DEFAULT_INTERRUPT_PORTS,
): Promise<T> {
  let restored = false;
  const restoreOnce = (): void => {
    if (restored) return;
    restored = true;
    restore();
  };
  const listener = (): void => {
    restoreOnce();
    ports.onInterrupt();
  };
  ports.addSignal(listener);
  try {
    return await action();
  } catch (error) {
    restoreOnce();
    throw error;
  } finally {
    ports.removeSignal(listener);
  }
}

async function main(): Promise<number> {
  const version = Deno.args[0];
  if (version === undefined) {
    console.error("usage: deno task release <version>  (version is X.Y.Z)");
    return 2;
  }
  if ((await git(["status", "--porcelain"])).trim() !== "") {
    console.error(
      "release: the working tree is dirty. Commit or stash the changes first.",
    );
    return 1;
  }
  const changelogPath = join(ROOT, "CHANGELOG.md");
  const configPath = join(ROOT, "deno.json");
  const versionPath = join(ROOT, VERSION_MODULE_PATH);
  const changelog = await Deno.readTextFile(changelogPath);
  const config = await Deno.readTextFile(configPath);
  const versionModule = await Deno.readTextFile(versionPath);
  const date = new Date().toISOString().slice(0, 10);
  const texts = releaseTexts(changelog, config, version, date);
  if (!texts.ok) {
    console.error(describe(texts.error));
    return 1;
  }
  let restored = false;
  const restore = (): void => {
    if (restored) return;
    restored = true;
    Deno.writeTextFileSync(changelogPath, changelog);
    Deno.writeTextFileSync(configPath, config);
    Deno.writeTextFileSync(versionPath, versionModule);
  };
  const failed = await withInterruptRestore(restore, async () => {
    await Deno.writeTextFile(changelogPath, texts.value.changelog);
    await Deno.writeTextFile(configPath, texts.value.config);
    await Deno.writeTextFile(versionPath, texts.value.versionModule);
    return await failedTask();
  });
  if (failed !== undefined) {
    restore();
    console.error(
      `release: deno task ${failed} failed. CHANGELOG.md, deno.json, and src/host/version.ts are restored.`,
    );
    return 1;
  }
  console.log(
    `release: ${version} is ready. Review the diff, commit with the subject v${version}, then push.`,
  );
  return 0;
}

if (import.meta.main) Deno.exit(await main());
