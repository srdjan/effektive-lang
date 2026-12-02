// @light-fp adapter
// The editor-client twin for the language server end-to-end scenarios. It
// starts the real server as a subprocess in the scenario project, drives it
// over stdio like an editor, and records each message that it sends and each
// message that it receives as an observed step. The twin keeps the order of the
// wire: a send is recorded when the twin writes it, and a receive is recorded
// when the twin reads it. Each wait has a deadline. The server is always shut
// down and reaped. Only two values vary between runs, and the twin normalizes
// only these: a document URI has the temporary root, so it goes through
// `project.scrub`, and a request id is its order of sending.

import { fromFileUrl, join } from "@std/path";
import { isRecord } from "../../src/core/mod.ts";
import {
  encodeMessage,
  FrameDecoder,
  type OutgoingMessage,
} from "../../src/lsp/jsonrpc.ts";
import { pathToUri } from "../../src/lsp/positions.ts";
import {
  type ObservedStep,
  type Project,
  subprocessEnvironment,
} from "./e2e.ts";
import { terminateProcess } from "./lsp_client.ts";

const REPOSITORY = fromFileUrl(new URL("../../", import.meta.url));
// A hang guard, not a performance claim: no healthy wait takes this long.
const DEFAULT_DEADLINE_MS = 60_000;

export interface Position {
  readonly line: number;
  readonly character: number;
}

/** The editor side of one server session. */
export interface Editor {
  /** The document URI of a project file, with the real temporary root. */
  uri(path: string): string;
  initialize(): Promise<unknown>;
  /** Opens a document and waits for the diagnostics of this version. */
  open(path: string, text: string, version: number): Promise<unknown>;
  /** Replaces the whole text of an open document and waits for its diagnostics. */
  change(path: string, text: string, version: number): Promise<unknown>;
  hover(path: string, position: Position): Promise<unknown>;
  definition(path: string, position: Position): Promise<unknown>;
}

export interface EditorOptions {
  /** The limit of each wait in milliseconds. */
  readonly deadlineMs?: number;
}

interface Waiter {
  readonly accepts: (message: Record<string, unknown>) => boolean;
  readonly resolve: (message: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
}

/**
 * Starts the server in `project.root`, hands an `Editor` to `drive`, and then
 * sends `shutdown` and `exit` and reaps the process. The shutdown is part of
 * the recorded steps. A failure in `drive` still reaps the process.
 */
export async function withEditor(
  project: Project,
  drive: (editor: Editor) => Promise<void>,
  options: EditorOptions = {},
): Promise<void> {
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--quiet",
      "--config",
      join(REPOSITORY, "deno.json"),
      "--allow-read",
      "--allow-write",
      join(REPOSITORY, "src/lsp/main.ts"),
    ],
    cwd: project.root,
    env: subprocessEnvironment(),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const writer = child.stdin.getWriter();
  const waiters = new Set<Waiter>();
  const inbox: Record<string, unknown>[] = [];
  const failures: string[] = [];
  let stderrText = "";
  let nextId = 1;
  let closed = false;

  const normalize = (value: unknown): unknown =>
    JSON.parse(project.scrub(JSON.stringify(value)));

  const record = (
    direction: "send" | "receive",
    message: Record<string, unknown>,
    methodOfResponse: string | undefined,
  ): void => {
    const step: ObservedStep = {
      kind: "lsp",
      direction,
      method: typeof message.method === "string"
        ? message.method
        : methodOfResponse ?? "(unknown response)",
      ...(typeof message.id === "number" ? { id: message.id } : {}),
      ...Object.fromEntries(
        ["params", "result", "error"]
          .filter((key) => message[key] !== undefined)
          .map((key) => [key, normalize(message[key])]),
      ),
    };
    project.record(step);
  };

  const methodsById = new Map<number, string>();

  const read = (async () => {
    const decoder = new FrameDecoder();
    for await (const chunk of child.stdout) {
      for (const frame of decoder.push(chunk)) {
        if (!frame.ok) {
          failures.push(`frame error: ${frame.error.message}`);
          continue;
        }
        if (!isRecord(frame.value)) continue;
        const message = frame.value;
        record(
          "receive",
          message,
          typeof message.id === "number"
            ? methodsById.get(message.id)
            : undefined,
        );
        inbox.push(message);
        for (const waiter of [...waiters]) {
          if (waiter.accepts(message)) {
            waiters.delete(waiter);
            waiter.resolve(message);
          }
        }
      }
    }
    closed = true;
    for (const waiter of waiters) {
      waiter.reject(new Error(`the server closed its output: ${stderrText}`));
    }
    waiters.clear();
  })();
  const drain = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child.stderr) {
      stderrText += decoder.decode(chunk, { stream: true });
    }
  })();

  /** Resolves with the first received message, new or already read, that `accepts`. */
  const waitFor = (
    description: string,
    accepts: (message: Record<string, unknown>) => boolean,
    skip: number,
  ): Promise<Record<string, unknown>> => {
    const seen = inbox.slice(skip).find(accepts);
    if (seen !== undefined) return Promise.resolve(seen);
    if (closed) {
      return Promise.reject(new Error(`the server is closed: ${stderrText}`));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(waiter);
        reject(new Error(`no ${description} within ${deadlineMs} ms`));
      }, deadlineMs);
      const waiter: Waiter = {
        accepts,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      waiters.add(waiter);
    });
  };

  const send = async (message: OutgoingMessage): Promise<void> => {
    record("send", message as unknown as Record<string, unknown>, undefined);
    await writer.write(encodeMessage(message));
  };

  const notify = (method: string, params?: unknown): Promise<void> =>
    send(
      params === undefined
        ? { jsonrpc: "2.0", method }
        : { jsonrpc: "2.0", method, params },
    );

  const request = async (
    method: string,
    params?: unknown,
  ): Promise<unknown> => {
    const id = nextId++;
    methodsById.set(id, method);
    const skip = inbox.length;
    await send(
      params === undefined
        ? { jsonrpc: "2.0", id, method }
        : { jsonrpc: "2.0", id, method, params },
    );
    const response = await waitFor(
      `response to ${method}`,
      (message) => message.id === id && !("method" in message),
      skip,
    );
    if ("error" in response) {
      throw new Error(`${method} failed: ${JSON.stringify(response.error)}`);
    }
    return response.result;
  };

  const uri = (path: string): string => {
    const found = pathToUri(join(project.root, path));
    if (found === undefined) throw new Error(`no URI for ${path}`);
    return found;
  };

  const published = (
    documentUri: string,
    version: number,
    skip: number,
  ): Promise<unknown> =>
    waitFor(
      `diagnostics of ${documentUri} version ${version}`,
      (message) =>
        message.method === "textDocument/publishDiagnostics" &&
        isRecord(message.params) &&
        message.params.uri === documentUri &&
        message.params.version === version,
      skip,
    ).then((message) => (message.params as Record<string, unknown>));

  const editor: Editor = {
    uri,
    initialize: async () => {
      const result = await request("initialize", {
        processId: null,
        rootUri: pathToUri(project.root) ?? null,
        capabilities: {},
      });
      await notify("initialized", {});
      return result;
    },
    open: async (path, text, version) => {
      const skip = inbox.length;
      await notify("textDocument/didOpen", {
        textDocument: {
          uri: uri(path),
          languageId: "effektive",
          version,
          text,
        },
      });
      return await published(uri(path), version, skip);
    },
    change: async (path, text, version) => {
      const skip = inbox.length;
      await notify("textDocument/didChange", {
        textDocument: { uri: uri(path), version },
        contentChanges: [{ text }],
      });
      return await published(uri(path), version, skip);
    },
    hover: (path, position) =>
      request("textDocument/hover", {
        textDocument: { uri: uri(path) },
        position,
      }),
    definition: (path, position) =>
      request("textDocument/definition", {
        textDocument: { uri: uri(path) },
        position,
      }),
  };

  let outcome: { readonly failed: false } | {
    readonly failed: true;
    readonly cause: unknown;
  } = { failed: false };
  try {
    await drive(editor);
    await request("shutdown");
    await notify("exit");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<"deadline">((resolve) => {
      timer = setTimeout(() => resolve("deadline"), deadlineMs);
    });
    try {
      const status = await Promise.race([child.status, limit]);
      if (status === "deadline") {
        throw new Error(`the server did not exit in ${deadlineMs} ms`);
      }
      if (status.code !== 0) {
        throw new Error(`the server exited with ${status.code}: ${stderrText}`);
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (cause) {
    outcome = { failed: true, cause };
  } finally {
    await terminateProcess(child);
    await writer.close().catch(() => undefined);
    await Promise.all([read, drain]);
  }
  if (outcome.failed) throw outcome.cause;
  if (failures.length > 0) throw new Error(failures.join("; "));
}
