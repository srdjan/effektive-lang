// @light-fp adapter
// A client over a spawned language server process, for LSP subprocess tests.
// It spawns PATH’s `deno`, or the `executable` option,
// with the arguments of the VS Code client. The client reads stdout from the start into a
// `FrameDecoder` and keeps reading while it sends. Otherwise a large response
// could fill the pipe and block the synchronous server. It drains stderr too.
//
// Requests, waits, and the exit all have a timeout. A failure rejects with an
// `LspClientError`, a tagged error with a clear message.

import { errorMessage, isRecord } from "../../src/core/mod.ts";
import { join } from "@std/path";
import { ROOT } from "../../scripts/lib.ts";
import {
  encodeMessage,
  FrameDecoder,
  type FrameError,
  type OutgoingMessage,
  type RequestId,
} from "../../src/lsp/jsonrpc.ts";
import { pathToUri } from "../../src/lsp/positions.ts";

type Timer = ReturnType<typeof setTimeout>;

/** The kinds of client failure. */
export type LspClientErrorTag =
  | "timeout"
  | "server-error"
  | "closed"
  | "write";

export class LspClientError extends Error {
  constructor(
    readonly tag: LspClientErrorTag,
    message: string,
    readonly rpcError?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "LspClientError";
  }
}

export function describeLspClientError(error: LspClientError): string {
  return `${error.tag}: ${error.message}`;
}

interface Pending {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: LspClientError) => void;
  readonly timer: Timer;
}

interface DiagnosticsWaiter {
  readonly uri: string;
  readonly version: number;
  readonly resolve: (params: unknown) => void;
  readonly reject: (error: LspClientError) => void;
  readonly timer: Timer;
}

export interface LspClientOptions {
  /** The executable to start. The default is `deno` from `PATH`. */
  readonly executable?: string;
  /**
   * The working directory of the server process. It is also the `rootUri` of
   * `initialize`, so the server logs into this folder.
   */
  readonly cwd: string;
  /** The limit of each request, wait, and exit, in milliseconds. */
  readonly timeoutMs: number;
  /** Adds `--quiet` to the `deno run` arguments. The default is off. */
  readonly quiet?: boolean;
  /** Environment variables for the server process, added to the inherited ones. */
  readonly env?: Record<string, string>;
  /**
   * Sees each message that the client sends and each message that it receives,
   * in wire order. A sent message is seen just before its write. A received
   * message is seen before the client handles it. The value is the decoded JSON.
   */
  readonly onMessage?: (
    direction: "send" | "receive",
    message: unknown,
  ) => void;
}

const DISPOSE_GRACE_MS = 2000;

/**
 * Ends a child process with SIGTERM, escalating to SIGKILL if it does not exit
 * within `graceMs`. Always clears the timer before returning.
 */
export async function terminateProcess(
  process: {
    kill(signal?: Deno.Signal): void;
    readonly status: Promise<Deno.CommandStatus>;
  },
  graceMs: number = DISPOSE_GRACE_MS,
): Promise<void> {
  try {
    process.kill("SIGTERM");
  } catch {
    // The process already ended.
  }
  let timer: Timer | undefined;
  const limit = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), graceMs);
  });
  try {
    const outcome = await Promise.race([process.status, limit]);
    if (outcome === "timeout") {
      try {
        process.kill("SIGKILL");
      } catch {
        // The process ended just before SIGKILL.
      }
      await process.status;
    }
  } finally {
    clearTimeout(timer);
  }
}

/** A running server with a continuous reader on its stdout and stderr. */
export class LspClient {
  /** The frames of stdout that did not decode. Empty on a healthy run. */
  readonly frameErrors: FrameError[] = [];
  readonly #process: Deno.ChildProcess;
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #timeoutMs: number;
  readonly #rootUri: string | null;
  readonly #onMessage:
    | ((direction: "send" | "receive", message: unknown) => void)
    | undefined;
  readonly #pending = new Map<RequestId, Pending>();
  readonly #waiters = new Set<DiagnosticsWaiter>();
  readonly #reading: Promise<void>;
  readonly #draining: Promise<void>;
  #nextId = 1;
  #writeChain: Promise<void> = Promise.resolve();
  #closed = false;
  #stderrText = "";

  constructor(options: LspClientOptions) {
    this.#timeoutMs = options.timeoutMs;
    this.#rootUri = pathToUri(options.cwd) ?? null;
    this.#onMessage = options.onMessage;
    this.#process = new Deno.Command(options.executable ?? "deno", {
      args: [
        "run",
        ...(options.quiet === true ? ["--quiet"] : []),
        "--allow-read",
        "--allow-write",
        "--config",
        join(ROOT, "deno.json"),
        join(ROOT, "src/lsp/main.ts"),
      ],
      cwd: options.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    this.#writer = this.#process.stdin.getWriter();
    this.#reading = this.#read();
    this.#draining = this.#drain();
  }

  async #read(): Promise<void> {
    const decoder = new FrameDecoder();
    try {
      for await (const chunk of this.#process.stdout) {
        for (const frame of decoder.push(chunk)) {
          if (frame.ok) {
            this.#onMessage?.("receive", frame.value);
            this.#dispatch(frame.value);
          } else this.frameErrors.push(frame.error);
        }
      }
    } finally {
      this.#closed = true;
      const error = new LspClientError(
        "closed",
        `the server closed its output${this.#stderrNote()}`,
      );
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      this.#pending.clear();
      for (const waiter of this.#waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      this.#waiters.clear();
    }
  }

  async #drain(): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of this.#process.stderr) {
      this.#stderrText += decoder.decode(chunk, { stream: true });
    }
  }

  /** Everything that the server wrote to stderr. Complete after the process exits. */
  get stderr(): string {
    return this.#stderrText;
  }

  #stderrNote(): string {
    const text = this.#stderrText.slice(-2000).trim();
    return text === "" ? "" : `; last stderr: ${text}`;
  }

  #dispatch(message: unknown): void {
    if (!isRecord(message)) return;
    if (typeof message.method === "string") {
      if (message.method === "textDocument/publishDiagnostics") {
        this.#publish(message.params);
      }
      return; // Other notifications and server requests need no answer here.
    }
    const id = message.id;
    if (typeof id !== "string" && typeof id !== "number") return;
    const pending = this.#pending.get(id);
    if (pending === undefined) return;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    if (isRecord(message.error)) {
      pending.reject(
        new LspClientError(
          "server-error",
          `${pending.method} failed: ${JSON.stringify(message.error)}`,
          message.error,
        ),
      );
    } else {
      pending.resolve(message.result);
    }
  }

  #publish(params: unknown): void {
    if (!isRecord(params)) return;
    for (const waiter of this.#waiters) {
      if (params.uri === waiter.uri && params.version === waiter.version) {
        this.#waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(params);
      }
    }
  }

  /** Writes one frame completely. Frames go out in call order. */
  notify(method: string, params?: unknown): Promise<void> {
    return this.#send(
      params === undefined
        ? { jsonrpc: "2.0", method }
        : { jsonrpc: "2.0", method, params },
    );
  }

  #send(message: OutgoingMessage): Promise<void> {
    if (this.#closed) {
      return Promise.reject(
        new LspClientError(
          "closed",
          `the server is closed${this.#stderrNote()}`,
        ),
      );
    }
    const frame = encodeMessage(message);
    const written = this.#writeChain.then(async () => {
      this.#onMessage?.("send", message);
      try {
        await this.#writer.write(frame);
      } catch (error) {
        throw new LspClientError(
          "write",
          `cannot write to the server: ${
            errorMessage(error)
          }${this.#stderrNote()}`,
        );
      }
    });
    this.#writeChain = written.catch(() => {});
    return written;
  }

  /** Sends a request. The promise rejects on an error response or a timeout. */
  request(method: string, params?: unknown): Promise<unknown> {
    const id = this.#nextId++;
    const response = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new LspClientError(
            "timeout",
            `no response to ${method} within ${this.#timeoutMs} ms${this.#stderrNote()}`,
          ),
        );
      }, this.#timeoutMs);
      this.#pending.set(id, { method, resolve, reject, timer });
    });
    // The caller sees the rejection through the chain below. This guard keeps
    // an early timeout from counting as unhandled while the write is pending.
    response.catch(() => {});
    const sent = this.#send(
      params === undefined
        ? { jsonrpc: "2.0", id, method }
        : { jsonrpc: "2.0", id, method, params },
    );
    return sent.then(() => response, (error) => {
      const pending = this.#pending.get(id);
      if (pending !== undefined) {
        clearTimeout(pending.timer);
        this.#pending.delete(id);
      }
      throw error;
    });
  }

  /**
   * Registers a wait for the first `publishDiagnostics` of `uri` with
   * `version`. The registration is synchronous, so call this before the write
   * that triggers the publish. It resolves with the notification params.
   */
  waitForDiagnostics(
    uri: string,
    version: number,
    timeoutMs: number = this.#timeoutMs,
  ): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (this.#closed) {
        reject(new LspClientError("closed", "the server is closed"));
        return;
      }
      const timer = setTimeout(() => {
        this.#waiters.delete(waiter);
        reject(
          new LspClientError(
            "timeout",
            `no diagnostics for ${uri} version ${version} within ${timeoutMs} ms${this.#stderrNote()}`,
          ),
        );
      }, timeoutMs);
      const waiter: DiagnosticsWaiter = {
        uri,
        version,
        resolve,
        reject,
        timer,
      };
      this.#waiters.add(waiter);
    });
  }

  /** The `initialize` request and the `initialized` notification. */
  async initialize(initializationOptions: unknown): Promise<unknown> {
    const result = await this.request("initialize", {
      processId: null,
      rootUri: this.#rootUri,
      capabilities: {},
      initializationOptions,
    });
    await this.notify("initialized", {});
    return result;
  }

  /**
   * Sends `shutdown` and `exit`, then waits for the process. Returns the exit
   * status. A wait over the timeout kills the process and rejects.
   */
  async shutdown(): Promise<number> {
    await this.request("shutdown");
    await this.notify("exit");
    return await this.#exitCode();
  }

  /**
   * Closes stdin and waits for the process. Returns the exit status. It does not
   * send `shutdown`, so a server that gets the end of stdin exits with 1. A wait
   * over the timeout rejects.
   */
  async finish(): Promise<number> {
    try {
      await this.#writer.close();
    } catch {
      // The server already exited and closed the pipe.
    }
    return await this.#exitCode();
  }

  /** Waits for the process and its readers, or rejects after the timeout. */
  async #exitCode(): Promise<number> {
    let timer: Timer | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(
          new LspClientError(
            "timeout",
            `the server did not exit within ${this.#timeoutMs} ms`,
          ),
        );
      }, this.#timeoutMs);
    });
    try {
      const status = await Promise.race([this.#process.status, limit]);
      await this.#settle();
      return status.code;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Waits for the readers and closes stdin. The process has exited. */
  async #settle(): Promise<void> {
    await this.#reading;
    await this.#draining;
    try {
      await this.#writer.close();
    } catch {
      // The server already exited and closed the pipe.
    }
  }

  /** Ends the process if it still runs, and waits for its resources. */
  async dispose(): Promise<void> {
    await terminateProcess(this.#process);
    await this.#settle();
  }
}
