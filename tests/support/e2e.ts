// @light-fp adapter
// The end-to-end harness. A scenario copies a project to a temporary directory,
// runs the real command-line tool as a subprocess for each step, and records
// what a user observes in a receipt. The receipt is a JSON text that the test
// compares byte for byte with the committed `receipt.json`. The receipt holds
// no time, no absolute path, no process id, and no unseeded random value. Only
// `deno task e2e:update` writes a receipt. A test that imports this file starts
// a subprocess, so it is a slow test.

import { assertEquals } from "@std/assert";
import { dirname, fromFileUrl, join, relative, resolve } from "@std/path";
import { withTempDir } from "../../scripts/lib.ts";
import { terminateProcess } from "./lsp_client.ts";

const REPOSITORY = fromFileUrl(new URL("../../", import.meta.url));
const FIXTURES = fromFileUrl(new URL("../../fixtures/", import.meta.url));
const RECEIPT = "receipt.json";
// A hang guard, not a performance claim: no healthy step takes this long.
const DEFAULT_DEADLINE_MS = 120_000;

/** Maps a relative file path to `sha256:<hex>`, or `link:<target>` for a symbolic link. */
export type FileHashes = Readonly<Record<string, string>>;

/** One command-line invocation and what the user observed. */
export interface CliStep {
  readonly kind: "cli";
  readonly argv: readonly string[];
  readonly exit: number;
  readonly stdout: string;
  readonly stderr: string;
  /** The files that changed since the previous step: a hash, or `deleted`. */
  readonly files: FileHashes;
}

/** A file that the driver wrote, or removed (`sha256` is then `deleted`). */
export interface EditStep {
  readonly kind: "edit";
  readonly path: string;
  readonly sha256: string;
}

/** A step that another surface observed, such as a language server request. */
export type ObservedStep =
  & { readonly kind: string }
  & Readonly<Record<string, unknown>>;

export type Step = CliStep | EditStep | ObservedStep;

export interface Receipt {
  readonly scenario: string;
  readonly inputs: FileHashes;
  readonly steps: readonly Step[];
  /** The ordered event log of each twin, by twin name. */
  readonly twins: Readonly<Record<string, readonly unknown[]>>;
}

export interface ScenarioOptions {
  readonly surface: string;
  readonly name: string;
  /** A project under `fixtures/` to copy, when the scenario directory holds only its receipt. */
  readonly source?: string;
  /** The limit of one step in milliseconds. */
  readonly deadlineMs?: number;
}

/** What a scenario driver can do to its temporary project. */
export interface Project {
  /** The temporary directory of the project. */
  readonly root: string;
  /** Runs one CLI step in the project, records it, and returns it. */
  cli(argv: readonly string[]): Promise<CliStep>;
  edit(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** Appends a step that another surface observed. */
  record(step: ObservedStep): void;
  twin(name: string, events: readonly unknown[]): void;
  /** Replaces each temporary root in `text` with `<root>`. */
  scrub(text: string): string;
  /** The files that changed since the previous step. The next step compares with the state after this call. */
  changes(): Promise<FileHashes>;
}

/**
 * The environment of a subprocess. `DENO_COVERAGE_DIR` becomes absolute against
 * the working directory of this process, because a subprocess runs elsewhere.
 */
export function subprocessEnvironment(): Record<string, string> {
  const env: Record<string, string> = { NO_COLOR: "1" };
  const coverage = Deno.env.get("DENO_COVERAGE_DIR");
  if (coverage !== undefined && coverage !== "") {
    env.DENO_COVERAGE_DIR = resolve(Deno.cwd(), coverage);
  }
  return env;
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sha256:${hex}`;
}

/** Each relative path of a file or a symbolic link below `dir`. */
function listFiles(dir: string, base: string = dir): string[] {
  return [...Deno.readDirSync(dir)].flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory && !entry.isSymlink
      ? listFiles(path, base)
      : [relative(base, path)];
  });
}

async function hashFiles(dir: string): Promise<ReadonlyMap<string, string>> {
  const entries = await Promise.all(
    listFiles(dir).map(async (path) => {
      const full = join(dir, path);
      return [
        path,
        Deno.lstatSync(full).isSymlink
          ? `link:${Deno.readLinkSync(full)}`
          : await sha256(Deno.readFileSync(full)),
      ] as const;
    }),
  );
  return new Map(entries);
}

/** Maps each created or changed file to its hash, and each removed file to `deleted`. */
function changedFiles(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): FileHashes {
  const removed = [...before.keys()]
    .filter((path) => !after.has(path))
    .map((path) => [path, "deleted"] as const);
  return Object.fromEntries([
    ...[...after].filter(([path, hash]) => before.get(path) !== hash),
    ...removed,
  ]);
}

/**
 * Replaces each temporary root with `<root>`. The longest root goes first: on
 * macOS `/var/...` is a suffix of `/private/var/...`.
 */
function scrub(text: string, roots: readonly string[]): string {
  return [...roots]
    .sort((a, b) => b.length - a.length)
    .reduce((acc, root) => acc.replaceAll(root, "<root>"), text);
}

/**
 * The input files of a project directory. In a git checkout these are the files
 * that git does not ignore, so a local build output never becomes an input.
 * Elsewhere, such as a `git archive` copy, they are all files.
 */
function inputFiles(from: string): string[] {
  const git = new Deno.Command("git", {
    args: ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    cwd: from,
    stdout: "piped",
    stderr: "null",
  }).outputSync();
  if (!git.success) return listFiles(from);
  return new TextDecoder().decode(git.stdout).split("\0")
    .filter((path) => path !== "" && existsSync(join(from, path)));
}

function existsSync(path: string): boolean {
  try {
    Deno.lstatSync(path);
    return true;
  } catch (cause) {
    if (cause instanceof Deno.errors.NotFound) return false;
    throw cause;
  }
}

/**
 * Copies each input file of `from` to `to`, except a top-level receipt. A
 * symbolic link in the inputs is an error that names the link.
 */
function copyProject(from: string, to: string): void {
  for (const path of inputFiles(from)) {
    if (path === RECEIPT) continue;
    const source = join(from, path);
    if (Deno.lstatSync(source).isSymlink) {
      throw new Error(`scenario input ${path} is a symbolic link`);
    }
    const target = join(to, path);
    Deno.mkdirSync(dirname(target), { recursive: true });
    Deno.copyFileSync(source, target);
  }
}

async function drain(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  await stream.pipeTo(
    new WritableStream({
      write(chunk) {
        text += decoder.decode(chunk, { stream: true });
      },
    }),
    { signal },
  ).catch(() => undefined);
  return text + decoder.decode();
}

async function runCli(
  dir: string,
  roots: readonly string[],
  argv: readonly string[],
  deadlineMs: number,
  before: ReadonlyMap<string, string>,
): Promise<CliStep> {
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--quiet",
      "--config",
      `${REPOSITORY}deno.json`,
      "--allow-read",
      "--allow-write",
      "--allow-run=deno",
      `${REPOSITORY}src/cli/main.ts`,
      ...argv,
    ],
    cwd: dir,
    env: subprocessEnvironment(),
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const abort = new AbortController();
  const stdout = drain(child.stdout, abort.signal);
  const stderr = drain(child.stderr, abort.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), deadlineMs);
  });
  try {
    const outcome = await Promise.race([child.status, limit]);
    if (outcome === "deadline") {
      await terminateProcess(child);
      abort.abort();
      await Promise.all([stdout, stderr]);
      throw new Error(
        `step ${argv.join(" ")} passed its deadline of ${deadlineMs} ms`,
      );
    }
    const [out, err] = await Promise.all([stdout, stderr]);
    return {
      kind: "cli",
      argv,
      exit: outcome.code,
      stdout: scrub(out, roots),
      stderr: scrub(err, roots),
      files: changedFiles(before, await hashFiles(dir)),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Copies the project of a scenario to a temporary directory and hands it to
 * `drive`. The project is `fixtures/e2e/<surface>/<name>/` without its receipt,
 * or `fixtures/<source>/` when `options.source` is set.
 */
export function runScenario(
  options: ScenarioOptions,
  drive: (project: Project) => Promise<void>,
): Promise<Receipt> {
  const { surface, name } = options;
  const origin = options.source === undefined
    ? join(FIXTURES, "e2e", surface, name)
    : join(FIXTURES, options.source);
  return withTempDir("effektive-e2e-", async (dir) => {
    copyProject(origin, dir);
    const roots = [...new Set([dir, Deno.realPathSync(dir)])];
    const inputs = await hashFiles(dir);
    let state = inputs;
    const steps: Step[] = [];
    const twins: Record<string, readonly unknown[]> = {};
    const place = (path: string): string => {
      const full = resolve(dir, path);
      if (relative(dir, full).startsWith("..")) {
        throw new Error(`path ${path} is outside the project`);
      }
      return full;
    };
    const project: Project = {
      root: dir,
      async cli(argv) {
        const step = await runCli(
          dir,
          roots,
          argv,
          options.deadlineMs ?? DEFAULT_DEADLINE_MS,
          state,
        );
        steps.push(step);
        state = await hashFiles(dir);
        return step;
      },
      async edit(path, text) {
        const full = place(path);
        Deno.mkdirSync(dirname(full), { recursive: true });
        Deno.writeTextFileSync(full, text);
        steps.push({
          kind: "edit",
          path,
          sha256: await sha256(new TextEncoder().encode(text)),
        });
        state = await hashFiles(dir);
      },
      async remove(path) {
        Deno.removeSync(place(path));
        steps.push({ kind: "edit", path, sha256: "deleted" });
        state = await hashFiles(dir);
      },
      record(step) {
        steps.push(step);
      },
      twin(twinName, events) {
        twins[twinName] = events;
      },
      scrub(text) {
        return scrub(text, roots);
      },
      async changes() {
        const after = await hashFiles(dir);
        const changed = changedFiles(state, after);
        state = after;
        return changed;
      },
    };
    await drive(project);
    return {
      scenario: `${surface}/${name}`,
      inputs: Object.fromEntries(inputs),
      steps,
      twins,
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
  const path = join(FIXTURES, "e2e", receipt.scenario, RECEIPT);
  if (Deno.args.includes("--update")) {
    Deno.writeTextFileSync(path, text);
    return;
  }
  assertEquals(text, Deno.readTextFileSync(path));
}
