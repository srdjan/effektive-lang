// @light-fp adapter
// The editor-client twin for the language server end-to-end scenarios. It
// drives the real server over stdio through `LspClient`, the one transport of
// the test suite. The server is a subprocess in the scenario project. The twin
// records each message that it sends and each message that it receives as an
// observed step, in wire order, with every field of the envelope. It checks
// each received envelope and fails the scenario on a bad one. It records the
// stderr of the server and fails the scenario when it is not empty. Each wait
// has a deadline. The server is always shut down and reaped. Only two values
// vary between runs, and the twin normalizes only these: a document URI has the
// temporary root, so it goes through `project.scrub`, and a request id is its
// order of sending.

import { join } from "@std/path";
import { isRecord } from "../../src/core/mod.ts";
import { pathToUri } from "../../src/lsp/positions.ts";
import { type Project, subprocessEnvironment } from "./e2e.ts";
import { LspClient, LspClientError } from "./lsp_client.ts";

// A hang guard, not a performance claim: no healthy wait takes this long.
const DEFAULT_DEADLINE_MS = 60_000;

export interface Position {
  readonly line: number;
  readonly character: number;
}

/** The editor side of one server session. */
export interface Editor {
  initialize(): Promise<unknown>;
  /** Opens a document and waits for the diagnostics of this version. */
  open(path: string, text: string, version: number): Promise<unknown>;
  /** Replaces the whole text of an open document and waits for its diagnostics. */
  change(path: string, text: string, version: number): Promise<unknown>;
  hover(path: string, position: Position): Promise<unknown>;
  definition(path: string, position: Position): Promise<unknown>;
  completion(path: string, position: Position): Promise<unknown>;
  prepareRename(path: string, position: Position): Promise<unknown>;
  rename(path: string, position: Position, newName: string): Promise<unknown>;
  /** The code actions for a range of an open document. */
  codeActions(
    path: string,
    range: { readonly start: Position; readonly end: Position },
  ): Promise<unknown>;
  /**
   * The name tokens of a document as `line:character text type modifiers`. A
   * name token has the type function, parameter or variable.
   */
  semanticTokens(path: string, text: string): Promise<readonly string[]>;
}

const NAME_TYPES = ["function", "parameter", "variable"];

const stringsOf = (value: unknown): readonly string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

const numbersOf = (value: unknown): readonly number[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is number => typeof entry === "number")
    : [];

/** The name tokens that the delta-encoded `data` holds, in document order. */
function decodeNameTokens(
  data: readonly number[],
  text: string,
  legend: {
    readonly types: readonly string[];
    readonly modifiers: readonly string[];
  },
): readonly string[] {
  const lines = text.split("\n");
  const found: string[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    line += data[i];
    character = data[i] === 0 ? character + data[i + 1] : data[i + 1];
    const type = legend.types[data[i + 3]];
    if (!NAME_TYPES.includes(type)) continue;
    const modifiers = legend.modifiers.filter((_, bit) =>
      (data[i + 4] & 1 << bit) !== 0
    );
    found.push(
      `${line}:${character} ${
        lines[line].slice(character, character + data[i + 2])
      } ${type} ${modifiers.join(",")}`,
    );
  }
  return found;
}

export interface EditorOptions {
  /** The limit of each wait in milliseconds. */
  readonly deadlineMs?: number;
  /** Allows the editor to send its own URI spelling for a project path. */
  readonly documentUri?: (path: string, canonical: string) => string;
}

const isId = (value: unknown): boolean =>
  typeof value === "string" || typeof value === "number";

const hasOnly = (
  message: Record<string, unknown>,
  allowed: readonly string[],
): boolean => Object.keys(message).every((key) => allowed.includes(key));

/**
 * The reason that a received value is not a JSON-RPC 2.0 request, response, or
 * notification with exactly the fields of its kind, or `undefined` when it is.
 */
export function envelopeProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "the message is not an object";
  if (value.jsonrpc !== "2.0") {
    return `jsonrpc is ${JSON.stringify(value.jsonrpc)}, not "2.0"`;
  }
  if ("method" in value) {
    if (typeof value.method !== "string") return "method is not a string";
    if (!("id" in value)) {
      return hasOnly(value, ["jsonrpc", "method", "params"])
        ? undefined
        : `a notification has the fields ${Object.keys(value).join(", ")}`;
    }
    if (!isId(value.id)) return "a request id is not a string or a number";
    return hasOnly(value, ["jsonrpc", "id", "method", "params"])
      ? undefined
      : `a request has the fields ${Object.keys(value).join(", ")}`;
  }
  if (!("id" in value)) return "the message has no method and no id";
  if (value.id !== null && !isId(value.id)) {
    return "a response id is not a string, a number, or null";
  }
  if ("result" in value) {
    return hasOnly(value, ["jsonrpc", "id", "result"])
      ? undefined
      : `a result response has the fields ${Object.keys(value).join(", ")}`;
  }
  if ("error" in value) {
    const error = value.error;
    if (
      !isRecord(error) || typeof error.code !== "number" ||
      typeof error.message !== "string" ||
      !hasOnly(error, ["code", "message", "data"])
    ) {
      return "the error of a response is not { code, message, data? }";
    }
    return hasOnly(value, ["jsonrpc", "id", "error"])
      ? undefined
      : `an error response has the fields ${Object.keys(value).join(", ")}`;
  }
  return "a response has neither result nor error";
}

/**
 * Starts the server in `project.root`, hands an `Editor` to `drive`, and then
 * sends `shutdown` and `exit` and reaps the process. The shutdown and the
 * server stderr are part of the recorded steps. A failure in `drive` still reaps
 * the process.
 */
export async function withEditor(
  project: Project,
  drive: (editor: Editor) => Promise<void>,
  options: EditorOptions = {},
): Promise<void> {
  const failures: string[] = [];
  const methodsById = new Map<number, string>();

  const normalize = (value: unknown): unknown =>
    JSON.parse(project.scrub(JSON.stringify(value)));

  const record = (
    direction: "send" | "receive",
    value: unknown,
  ): void => {
    if (!isRecord(value)) {
      failures.push(`${direction}: ${envelopeProblem(value)}`);
      return;
    }
    if (direction === "send" && typeof value.id === "number") {
      if (typeof value.method === "string") {
        methodsById.set(value.id, value.method);
      }
    }
    if (direction === "receive") {
      const problem = envelopeProblem(value);
      if (problem !== undefined) failures.push(`receive: ${problem}`);
    }
    const answers = direction === "receive" && !("method" in value) &&
        typeof value.id === "number"
      ? methodsById.get(value.id)
      : undefined;
    project.record({
      kind: "lsp",
      direction,
      ...Object.fromEntries(
        ["jsonrpc", "id", "method", "params", "result", "error"]
          .filter((key) => value[key] !== undefined)
          .map((key) => [key, normalize(value[key])]),
      ),
      ...(answers === undefined ? {} : { answers }),
    });
  };

  const client = new LspClient({
    executable: Deno.execPath(),
    cwd: project.root,
    timeoutMs: options.deadlineMs ?? DEFAULT_DEADLINE_MS,
    quiet: true,
    env: subprocessEnvironment(),
    onMessage: record,
  });

  const uri = (path: string): string => {
    const found = pathToUri(join(project.root, path));
    if (found === undefined) throw new Error(`no URI for ${path}`);
    return options.documentUri?.(path, found) ?? found;
  };

  async function editRequest(
    method: "textDocument/prepareRename" | "textDocument/rename",
    path: string,
    position: Position,
    newName?: string,
  ): Promise<unknown> {
    try {
      return normalize(
        await client.request(method, {
          textDocument: { uri: uri(path) },
          position,
          ...(newName === undefined ? {} : { newName }),
        }),
      );
    } catch (error) {
      if (error instanceof LspClientError && error.rpcError !== undefined) {
        return normalize({ error: error.rpcError });
      }
      throw error;
    }
  }

  let legend: {
    readonly types: readonly string[];
    readonly modifiers: readonly string[];
  } = { types: [], modifiers: [] };

  const editor: Editor = {
    initialize: async () => {
      const result = await client.initialize(undefined);
      const provider = isRecord(result) && isRecord(result.capabilities)
        ? result.capabilities.semanticTokensProvider
        : undefined;
      const found = isRecord(provider) ? provider.legend : undefined;
      if (isRecord(found)) {
        legend = {
          types: stringsOf(found.tokenTypes),
          modifiers: stringsOf(found.tokenModifiers),
        };
      }
      return normalize(result);
    },
    open: async (path, text, version) => {
      const published = client.waitForDiagnostics(uri(path), version);
      published.catch(() => undefined);
      await client.notify("textDocument/didOpen", {
        textDocument: {
          uri: uri(path),
          languageId: "effektive",
          version,
          text,
        },
      });
      return normalize(await published);
    },
    change: async (path, text, version) => {
      const published = client.waitForDiagnostics(uri(path), version);
      published.catch(() => undefined);
      await client.notify("textDocument/didChange", {
        textDocument: { uri: uri(path), version },
        contentChanges: [{ text }],
      });
      return normalize(await published);
    },
    hover: async (path, position) =>
      normalize(
        await client.request("textDocument/hover", {
          textDocument: { uri: uri(path) },
          position,
        }),
      ),
    definition: async (path, position) =>
      normalize(
        await client.request("textDocument/definition", {
          textDocument: { uri: uri(path) },
          position,
        }),
      ),
    completion: async (path, position) =>
      normalize(
        await client.request("textDocument/completion", {
          textDocument: { uri: uri(path) },
          position,
        }),
      ),
    prepareRename: (path, position) =>
      editRequest("textDocument/prepareRename", path, position),
    rename: (path, position, newName) =>
      editRequest("textDocument/rename", path, position, newName),
    codeActions: async (path, range) =>
      normalize(
        await client.request("textDocument/codeAction", {
          textDocument: { uri: uri(path) },
          range,
          context: { diagnostics: [] },
        }),
      ),
    semanticTokens: async (path, text) => {
      const result = await client.request("textDocument/semanticTokens/full", {
        textDocument: { uri: uri(path) },
      });
      return decodeNameTokens(
        isRecord(result) ? numbersOf(result.data) : [],
        text,
        legend,
      );
    },
  };

  let outcome: { readonly failed: false } | {
    readonly failed: true;
    readonly cause: unknown;
  } = { failed: false };
  try {
    await drive(editor);
    const code = await client.shutdown();
    if (code !== 0) throw new Error(`the server exited with ${code}`);
    const stderr = project.scrub(client.stderr);
    project.record({ kind: "lsp-stderr", text: stderr });
    if (stderr !== "") throw new Error(`the server wrote to stderr: ${stderr}`);
    if (client.frameErrors.length > 0) {
      failures.push(...client.frameErrors.map((e) => `frame: ${e.message}`));
    }
  } catch (cause) {
    outcome = { failed: true, cause };
  } finally {
    await client.dispose();
  }
  if (outcome.failed) throw outcome.cause;
  if (failures.length > 0) throw new Error(failures.join("; "));
}
