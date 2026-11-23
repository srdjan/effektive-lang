// @light-fp adapter
// The event log: one JSON object per line, plus content-addressed text blobs.
// Logging never breaks the program: after a write failure the file log turns
// itself off. The core never imports this file.

import { caught, isRecord, type Result, sha256Hex } from "../core/mod.ts";
import config from "../../deno.json" with { type: "json" };
import { type Envelope, sessionFileName, type Surface } from "./log_schema.ts";
import type { EventLog, FileFailure } from "./ports.ts";

/** The release version from `deno.json`. */
export const BUILD: string = config.version;

/** A log that records nothing. */
export const noLog: EventLog = {
  append: () => {},
  blob: sha256Hex,
};

/** The sources of time, identity, and version. Tests inject all of them. */
export interface LogClock {
  now?: () => Date;
  /** Monotonic milliseconds. */
  clock?: () => number;
  session?: string;
  build?: string;
}

function envelopes(
  surface: Surface,
  options: LogClock,
): { session: string; next(kind: string, data: unknown): Envelope } {
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => performance.now());
  const session = options.session ?? crypto.randomUUID();
  const build = options.build ?? BUILD;
  const start = clock();
  let seq = 0;
  return {
    session,
    next: (kind, data) => ({
      v: 1,
      t: now().toISOString(),
      ms: Math.round((clock() - start) * 10) / 10,
      surface,
      session,
      seq: seq++,
      build,
      kind,
      data,
    }),
  };
}

/** A log that keeps its events and blobs in memory. The tests and the playground page use it. */
export function memoryLog(
  surface: Surface,
  options: LogClock = {},
): EventLog & { events: Envelope[]; blobs: Map<string, string> } {
  const factory = envelopes(surface, options);
  const events: Envelope[] = [];
  const blobs = new Map<string, string>();
  return {
    events,
    blobs,
    append: (kind, data) => {
      events.push(factory.next(kind, data));
    },
    blob: (text) => {
      const hash = sha256Hex(text);
      blobs.set(hash, text);
      return hash;
    },
  };
}

export interface LogEntry {
  readonly name: string;
  /** Modification time, in milliseconds since the epoch. */
  readonly mtimeMs: number;
}

export interface LogFs {
  /** Creates the directory and its parents. */
  mkdir(path: string): Result<void, FileFailure>;
  readText(path: string): Result<string, FileFailure>;
  /** Writes the whole file. */
  writeText(path: string, text: string): Result<void, FileFailure>;
  /** Appends to the file, and creates it when missing. */
  appendText(path: string, text: string): Result<void, FileFailure>;
  exists(path: string): boolean;
  /** The files of a directory, not its sub-directories. */
  list(path: string): Result<readonly LogEntry[], FileFailure>;
  /** Sets the modification time of a file to now. */
  touch(path: string): Result<void, FileFailure>;
  remove(path: string): Result<void, FileFailure>;
}

interface FileLogOptions extends LogClock {
  readonly fs: LogFs;
  readonly projectDir: string;
  readonly surface: Surface;
}

const ROTATION_MS = 7 * 24 * 60 * 60 * 1000;
const GC_INTERVAL_MS = 60 * 60 * 1000;
const GC_STAMP = ".gc";

function lastGcTime(
  fs: LogFs,
  stampPath: string,
  stampEntry: LogEntry,
): number {
  const read = fs.readText(stampPath);
  if (read.ok) {
    const trimmed = read.value.trim();
    if (trimmed !== "") {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return stampEntry.mtimeMs;
}

/**
 * Prepares `<projectDir>/.effektive/logs/`: creates the folders, writes the
 * self-ignoring `.gitignore`, and deletes session files older than seven days.
 * Old blobs stay while a retained session references them. Unreadable or
 * damaged sessions prevent blob cleanup. When old blobs remain after a sweep,
 * a `.gc` stamp throttles repeated startup scans to at most once per hour.
 * The result is the logs folder. It fails only when the folders or the
 * `.gitignore` cannot be written.
 */
export function prepareLogFolder(
  fs: LogFs,
  projectDir: string,
  now: Date,
): Result<string, FileFailure> {
  const root = `${projectDir}/.effektive`;
  const logs = `${root}/logs`;
  const blobs = `${logs}/blobs`;
  const made = fs.mkdir(blobs);
  if (!made.ok) return made;
  const ignore = `${root}/.gitignore`;
  if (!fs.exists(ignore)) {
    const written = fs.writeText(ignore, "*\n");
    if (!written.ok) return written;
  }
  const nowMs = now.getTime();
  const cutoff = nowMs - ROTATION_MS;
  const sessions = fs.list(logs);
  if (!sessions.ok) return { ok: true, value: logs };
  const retained: string[] = [];
  let stampEntry: LogEntry | undefined;
  for (const entry of sessions.value) {
    if (entry.name === GC_STAMP) {
      stampEntry = entry;
      continue;
    }
    if (!entry.name.endsWith(".jsonl")) continue;
    const path = `${logs}/${entry.name}`;
    if (entry.mtimeMs < cutoff && fs.remove(path).ok) continue;
    retained.push(path);
  }
  const stampPath = `${logs}/${GC_STAMP}`;
  if (stampEntry !== undefined) {
    const elapsed = nowMs - lastGcTime(fs, stampPath, stampEntry);
    if (elapsed >= 0 && elapsed < GC_INTERVAL_MS) {
      return { ok: true, value: logs };
    }
  }
  const listed = fs.list(blobs);
  if (!listed.ok) return { ok: true, value: logs };
  const old = listed.value.filter((entry) =>
    entry.name.endsWith(".txt") && entry.mtimeMs < cutoff
  );
  if (old.length === 0) {
    if (stampEntry !== undefined) fs.remove(stampPath);
    return { ok: true, value: logs };
  }
  const hashes = new Set<string>();
  for (const path of retained) {
    const read = fs.readText(path);
    if (!read.ok) {
      fs.writeText(stampPath, String(nowMs));
      return { ok: true, value: logs };
    }
    for (const line of read.value.split("\n")) {
      if (line.trim() === "") continue;
      const event = caught((): unknown => JSON.parse(line));
      if (!event.ok) {
        fs.writeText(stampPath, String(nowMs));
        return { ok: true, value: logs };
      }
      const data = isRecord(event.value) ? event.value.data : undefined;
      if (isRecord(data) && typeof data.hash === "string") {
        hashes.add(data.hash);
      }
    }
  }
  let remainingOld = 0;
  for (const entry of old) {
    if (hashes.has(entry.name.slice(0, -4))) {
      remainingOld += 1;
    } else if (!fs.remove(`${blobs}/${entry.name}`).ok) {
      remainingOld += 1;
    }
  }
  if (remainingOld > 0) fs.writeText(stampPath, String(nowMs));
  else if (stampEntry !== undefined) fs.remove(stampPath);
  return { ok: true, value: logs };
}

/**
 * Opens the log of one session in `<projectDir>/.effektive/logs/`. It fails
 * only when the folders cannot be created.
 */
export function openFileLog(
  options: FileLogOptions,
): Result<EventLog, FileFailure> {
  const { fs, projectDir, surface } = options;
  const now = options.now ?? (() => new Date());
  const prepared = prepareLogFolder(fs, projectDir, now());
  if (!prepared.ok) return prepared;
  const logs = prepared.value;
  const blobs = `${logs}/blobs`;
  const factory = envelopes(surface, { ...options, now });
  const file = `${logs}/${sessionFileName(surface, now(), factory.session)}`;
  let enabled = true;
  const guard = (run: () => Result<void, FileFailure>) => {
    // A throwing file system counts as a write failure.
    const done = caught(run);
    if (!done.ok || !done.value.ok) enabled = false;
  };
  return {
    ok: true,
    value: {
      append: (kind, data) => {
        if (!enabled) return;
        guard(() =>
          fs.appendText(file, JSON.stringify(factory.next(kind, data)) + "\n")
        );
      },
      blob: (text) => {
        const hash = sha256Hex(text);
        if (!enabled) return hash;
        const path = `${blobs}/${hash}.txt`;
        guard(() =>
          fs.exists(path) ? fs.touch(path) : fs.writeText(path, text)
        );
        return hash;
      },
    },
  };
}
