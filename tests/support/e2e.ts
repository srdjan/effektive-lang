// @light-fp adapter
// The end-to-end harness. A scenario copies a fixture project to a temporary
// directory, starts the real command-line tool as a subprocess for each step,
// and records what a user observes in a receipt. The receipt is a JSON text
// that the test compares byte for byte with the committed `receipt.json`.
// The receipt holds no time, no absolute path, no process id, and no random
// value. A test that imports this file starts a subprocess, so it is a slow test.

import { assertEquals } from "@std/assert";
import { fromFileUrl, relative } from "@std/path";
import { copyDirectory } from "../helpers.ts";
import { withTempDir } from "../../scripts/lib.ts";

const REPOSITORY = fromFileUrl(new URL("../../", import.meta.url));
const E2E_FIXTURES = new URL("../../fixtures/e2e/", import.meta.url);
const RECEIPT = "receipt.json";

/** Maps a relative file path to `sha256:<hex>` of the file bytes. */
export type FileHashes = Readonly<Record<string, string>>;

/** One command-line invocation and what the user observed. */
export interface Step {
  readonly argv: readonly string[];
  readonly exit: number;
  readonly stdout: string;
  readonly stderr: string;
  /** The files the step created or changed, and `deleted` for each file it removed. */
  readonly files: FileHashes;
}

export interface Receipt {
  readonly scenario: string;
  readonly inputs: FileHashes;
  readonly steps: readonly Step[];
  /** The twin event logs, by twin name. Empty for a command-line scenario. */
  readonly twins: Readonly<Record<string, unknown>>;
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sha256:${hex}`;
}

function listFiles(dir: string, base: string = dir): string[] {
  return [...Deno.readDirSync(dir)].flatMap((entry) =>
    entry.isDirectory
      ? listFiles(`${dir}/${entry.name}`, base)
      : [relative(base, `${dir}/${entry.name}`)]
  );
}

async function hashFiles(dir: string): Promise<FileHashes> {
  const entries = await Promise.all(
    listFiles(dir).map(async (path) =>
      [path, await sha256(Deno.readFileSync(`${dir}/${path}`))] as const
    ),
  );
  return Object.fromEntries(entries);
}

/** Maps each created or changed file to its hash, and each removed file to `deleted`. */
function changedFiles(before: FileHashes, after: FileHashes): FileHashes {
  const removed = Object.keys(before)
    .filter((path) => !(path in after))
    .map((path) => [path, "deleted"] as const);
  return Object.fromEntries([
    ...Object.entries(after).filter(([path, hash]) => before[path] !== hash),
    ...removed,
  ]);
}

/**
 * Replaces each occurrence of the temporary directory path with `.`. The
 * longest root goes first: on macOS `/var/...` is a suffix of `/private/var/...`.
 */
function scrub(text: string, roots: readonly string[]): string {
  return [...roots]
    .sort((a, b) => b.length - a.length)
    .reduce((acc, root) => acc.replaceAll(root, "."), text);
}

async function runStep(
  dir: string,
  roots: readonly string[],
  argv: readonly string[],
): Promise<Step> {
  const before = await hashFiles(dir);
  const output = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--config",
      `${REPOSITORY}deno.json`,
      "--allow-read",
      "--allow-write",
      "--allow-run=deno",
      `${REPOSITORY}src/cli/main.ts`,
      ...argv,
    ],
    cwd: dir,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  return {
    argv,
    exit: output.code,
    stdout: scrub(decoder.decode(output.stdout), roots),
    stderr: scrub(decoder.decode(output.stderr), roots),
    files: changedFiles(before, await hashFiles(dir)),
  };
}

function removeIfPresent(path: string): void {
  try {
    Deno.removeSync(path);
  } catch (cause) {
    if (!(cause instanceof Deno.errors.NotFound)) throw cause;
  }
}

/**
 * Copies `fixtures/e2e/<surface>/<name>/` without its receipt to a temporary
 * directory and runs each argument list of `steps` as one CLI invocation there.
 */
export function runScenario(
  surface: string,
  name: string,
  steps: readonly (readonly string[])[],
): Promise<Receipt> {
  return withTempDir("effektive-e2e-", async (dir) => {
    copyDirectory(new URL(`${surface}/${name}/`, E2E_FIXTURES), dir);
    removeIfPresent(`${dir}/${RECEIPT}`);
    const roots = [...new Set([dir, Deno.realPathSync(dir)])];
    const inputs = await hashFiles(dir);
    const observed: Step[] = [];
    for (const argv of steps) observed.push(await runStep(dir, roots, argv));
    return {
      scenario: `${surface}/${name}`,
      inputs,
      steps: observed,
      twins: {},
    };
  });
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sortKeys(item)]),
    );
  }
  return value;
}

/** The receipt text: sorted keys at every level, two-space indent, one final newline. */
export function serializeReceipt(receipt: Receipt): string {
  return JSON.stringify(sortKeys(receipt), null, 2) + "\n";
}

/**
 * Compares the receipt with the committed `receipt.json` of its scenario. With
 * `--update` in `Deno.args` it writes the file and does not fail.
 */
export function assertReceipt(receipt: Receipt): void {
  const text = serializeReceipt(receipt);
  const path = fromFileUrl(
    new URL(`${receipt.scenario}/${RECEIPT}`, E2E_FIXTURES),
  );
  if (Deno.args.includes("--update")) {
    Deno.writeTextFileSync(path, text);
    return;
  }
  assertEquals(text, Deno.readTextFileSync(path));
}
