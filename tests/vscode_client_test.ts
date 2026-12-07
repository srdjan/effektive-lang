import { assert, assertEquals } from "@std/assert";
import { runInNewContext } from "node:vm";
import * as path from "node:path";
import {
  releaseManifest,
  releaseVersion,
  REQUIRED_DENO_VERSION,
} from "../scripts/package.ts";
import {
  BUILTIN_TYPE_NAMES,
  contextualWordsOf,
  generatedPathOf,
  KEYWORDS,
  PRELUDE_NAMES,
} from "../src/core/frontend.ts";
import {
  CLOSE_GENERATED_METHOD,
  DEFAULT_INITIALIZATION_OPTIONS,
  GENERATED_CHANGED_METHOD,
  GENERATED_SCHEME,
  GENERATED_TYPESCRIPT_METHOD,
} from "../src/lsp/protocol.ts";
import { isRecord } from "./helpers.ts";

const CLIENT = new URL("../editors/vscode/", import.meta.url);

type Json = Record<string, unknown>;

function readJson(relative: string): Json {
  const parsed: unknown = JSON.parse(
    Deno.readTextFileSync(new URL(relative, CLIENT)),
  );
  assert(isRecord(parsed), `${relative} must hold a JSON object`);
  return parsed;
}

function field(value: unknown, key: string): unknown {
  assert(isRecord(value), `expected an object that holds "${key}"`);
  return value[key];
}

function list(value: unknown): readonly unknown[] {
  assert(Array.isArray(value), "expected an array");
  return value;
}

/** Collects every `match` regular expression text of a grammar, at any depth. */
function collectMatches(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(collectMatches);
  if (!isRecord(value)) return [];
  const own = typeof value.match === "string" ? [value.match] : [];
  return own.concat(Object.values(value).flatMap(collectMatches));
}

Deno.test("the release version comes only from deno.json", () => {
  const denoJson = Deno.readTextFileSync(
    new URL("../deno.json", import.meta.url),
  );
  const version = releaseVersion(denoJson);
  const source = Deno.readTextFileSync(new URL("package.json", CLIENT));
  const released: unknown = JSON.parse(releaseManifest(source, version));
  assertEquals(field(released, "version"), version);
  // The source manifest and its lock file hold a fixed placeholder, so no
  // second copy of the release version can drift.
  assertEquals(field(readJson("package.json"), "version"), "0.0.0");
  const lock = readJson("package-lock.json");
  assertEquals(field(lock, "version"), "0.0.0");
  assertEquals(field(field(field(lock, "packages"), ""), "version"), "0.0.0");
});

Deno.test("package.json contributes the effektive language and grammar", () => {
  const pkg = readJson("package.json");
  assertEquals(pkg.name, "effektive-vscode");
  assertEquals(pkg.main, "./extension.js");
  const contributes = field(pkg, "contributes");

  const languages = list(field(contributes, "languages"));
  assertEquals(languages.length, 1);
  assertEquals(field(languages[0], "id"), "effektive");
  assertEquals(field(languages[0], "extensions"), [".eff", ".effi"]);
  assertEquals(field(languages[0], "aliases"), ["Effektive"]);
  assertEquals(
    field(languages[0], "configuration"),
    "./language-configuration.json",
  );

  const grammars = list(field(contributes, "grammars"));
  assertEquals(grammars.length, 1);
  assertEquals(field(grammars[0], "scopeName"), "source.effektive");
  assertEquals(
    field(grammars[0], "path"),
    "./syntaxes/effektive.tmLanguage.json",
  );
  assertEquals(field(grammars[0], "language"), "effektive");
});

Deno.test("package.json contributes the command and the five settings", () => {
  const contributes = field(readJson("package.json"), "contributes");

  const commands = list(field(contributes, "commands"));
  assertEquals(commands.length, 1);
  assertEquals(
    field(commands[0], "command"),
    "effektive.showGeneratedTypeScript",
  );
  assertEquals(
    field(commands[0], "title"),
    "Effektive: Show Generated TypeScript",
  );

  const menus = field(contributes, "menus");
  for (const place of ["editor/title", "commandPalette"]) {
    const entries = list(field(menus, place));
    assertEquals(entries.length, 1);
    assertEquals(field(entries[0], "when"), "editorLangId == effektive");
  }

  const properties = field(field(contributes, "configuration"), "properties");
  assert(isRecord(properties));
  assertEquals(Object.keys(properties).sort(), [
    "effektive.debounceMs",
    "effektive.server.deno",
    "effektive.server.repository",
    "effektive.writeOnSave",
  ]);
  assertEquals(field(properties["effektive.server.deno"], "default"), "deno");
  assertEquals(
    field(properties["effektive.server.repository"], "default"),
    "",
  );
  assertEquals(field(properties["effektive.writeOnSave"], "default"), true);
  assertEquals(field(properties["effektive.debounceMs"], "default"), 0);
  assertEquals(field(properties["effektive.debounceMs"], "minimum"), 0);
});

Deno.test("package.json activates on the language and the command", () => {
  const events = list(field(readJson("package.json"), "activationEvents"));
  assert(events.includes("onLanguage:effektive"));
  assert(events.includes("onCommand:effektive.showGeneratedTypeScript"));
});

Deno.test("the grammar names the scope and every lexer keyword", () => {
  const grammar = readJson("syntaxes/effektive.tmLanguage.json");
  assertEquals(grammar.scopeName, "source.effektive");
  const words = [
    ...KEYWORDS.keys(),
    ...PRELUDE_NAMES,
    ...BUILTIN_TYPE_NAMES,
    // Contextual words that the grammar matches as a bare word. The modifiers,
    // positional words, and import words (`from`, `imports`) need a lookahead,
    // so a bare token does not match.
    ...contextualWordsOf(["declaration", "clause"]),
  ];
  const matchers = collectMatches(grammar).map((match) => new RegExp(match));
  for (const token of [...words, "|>", "=>", "~>", "%"]) {
    assert(
      matchers.some((matcher) => matcher.exec(token)?.[0] === token),
      `the grammar must match the whole token "${token}"`,
    );
  }
});

Deno.test("the grammar does not highlight nominal", () => {
  const matchers = collectMatches(
    readJson("syntaxes/effektive.tmLanguage.json"),
  )
    .map((match) => new RegExp(match));
  const found = (text: string): string | undefined =>
    matchers.map((m) => m.exec(text)?.[0]).find((hit) => hit === "nominal");
  assertEquals(found("nominal User = { id: string }"), undefined);
  assertEquals(found("const nominal = 1"), undefined);
  assertEquals(found("const f = (nominal: Int): Int => nominal"), undefined);
});

Deno.test("the grammar highlights sealed, opaque, borrow, and pure only as modifiers", () => {
  const matchers = collectMatches(
    readJson("syntaxes/effektive.tmLanguage.json"),
  ).map((match) => new RegExp(match));
  const found = (text: string, word: string): string | undefined =>
    matchers.map((matcher) => matcher.exec(text)?.[0]).find((hit) =>
      hit === word
    );
  assertEquals(
    found("export sealed type User = {}", "sealed"),
    "sealed",
  );
  assertEquals(found("const sealed = 1", "sealed"), undefined);
  assertEquals(found("export opaque type Handle", "opaque"), "opaque");
  assertEquals(found("opaque type Handle", "opaque"), "opaque");
  assertEquals(found("const opaque = 1", "opaque"), undefined);
  assertEquals(found("(borrow handle: Handle): Text", "borrow"), "borrow");
  assertEquals(found("(borrow: Int): Int => borrow", "borrow"), undefined);
  assertEquals(found("const borrow = 1", "borrow"), undefined);
  assertEquals(found("pure (value: Int) => Int", "pure"), "pure");
  assertEquals(found("pure (\n  value: Int,\n) => Int", "pure"), "pure");
  assertEquals(found("type Fn = pure (", "pure"), "pure");
  assertEquals(found("const pure = 1", "pure"), undefined);
  assertEquals(found("const n = pure(1)", "pure"), undefined);
  assertEquals(found("  readonly find(id: Int): Int", "readonly"), "readonly");
  assertEquals(
    found("  idempotent save(u: User): void", "idempotent"),
    "idempotent",
  );
  assertEquals(found("  idempotent(): Int", "idempotent"), undefined);
  assertEquals(found("const idempotent = 1", "idempotent"), undefined);
  assertEquals(found("readonly = 1", "readonly"), undefined);
});

Deno.test("the grammar highlights from only before a quoted module path", () => {
  const matchers = collectMatches(
    readJson("syntaxes/effektive.tmLanguage.json"),
  ).map((match) => new RegExp(match));
  const found = (text: string): string | undefined =>
    matchers.map((matcher) => matcher.exec(text)?.[0]).find((hit) =>
      hit === "from"
    );
  assertEquals(found('import { a } from "./a.eff"'), "from");
  assertEquals(found('imports Users from "./users.eff"'), "from");
  assertEquals(found("const from = 1"), undefined);
  assertEquals(found("from"), undefined);
});

Deno.test("the grammar highlights imports only in a service header", () => {
  const matchers = collectMatches(
    readJson("syntaxes/effektive.tmLanguage.json"),
  ).map((match) => new RegExp(match, "m"));
  const found = (text: string): boolean =>
    matchers.some((matcher) => matcher.exec(text)?.[0].includes("imports"));
  assert(found('imports Users from "./users.eff"'));
  assert(found('; imports Audit from "./audit.eff"'));
  assert(!found("const imports = 1"));
});

Deno.test("the builtin-types rule matches every builtin type name exactly", () => {
  const rule = field(
    field(readJson("syntaxes/effektive.tmLanguage.json"), "repository"),
    "builtin-types",
  );
  assertEquals(field(rule, "name"), "support.type.builtin.effektive");
  const match = field(rule, "match");
  assert(typeof match === "string", "the rule must hold a match expression");
  const matcher = new RegExp(match);
  for (const name of BUILTIN_TYPE_NAMES) {
    assertEquals(
      matcher.exec(name)?.[0],
      name,
      `the builtin-types rule must match the whole name "${name}"`,
    );
  }
});

Deno.test("extension.js uses the method names and scheme of the server", () => {
  const source = Deno.readTextFileSync(new URL("extension.js", CLIENT));
  for (
    const value of [
      GENERATED_TYPESCRIPT_METHOD,
      GENERATED_CHANGED_METHOD,
      CLOSE_GENERATED_METHOD,
      GENERATED_SCHEME,
    ]
  ) {
    assert(
      source.includes(`"${value}"`),
      `extension.js must hold the string literal "${value}"`,
    );
  }
});

Deno.test("extension.js requires the Deno version of the packager", () => {
  const source = Deno.readTextFileSync(new URL("extension.js", CLIENT));
  assert(
    source.includes(
      `const REQUIRED_DENO_VERSION = "${REQUIRED_DENO_VERSION}";`,
    ),
    "extension.js must require the Deno version of scripts/package.ts",
  );
});

interface FakeToken {
  isCancellationRequested: boolean;
}

interface ActivateOptions {
  readonly openLanguageId?: string;
  readonly startPromise?: () => Promise<void>;
  readonly deferCheckDeno?: (deliver: () => void) => void;
  readonly sendRequest?: (
    method: string,
    params: unknown,
    token?: FakeToken,
  ) => Promise<unknown>;
}

function startClient(
  settings: Record<string, unknown>,
  denoVersion: string | Error,
  options: ActivateOptions = {},
) {
  const errors: string[] = [];
  const infos: string[] = [];
  const launches: { command: string; args: string[] }[] = [];
  const clientOptions: { initializationOptions: unknown }[] = [];
  const commands = new Map<string, () => Promise<void>>();
  const notifications = new Map<string, (params: unknown) => void>();
  const sentNotifications: { method: string; params: unknown }[] = [];
  const opened: FakeUri[] = [];
  const shown: { readonly languageId: string; readonly switched?: true }[] = [];
  const requests: { method: string; params: unknown; token?: FakeToken }[] = [];
  const fired: FakeUri[] = [];
  const textDocuments: { uri: FakeUri }[] = [];
  const stateListeners: ((event: unknown) => void)[] = [];
  const closeListeners: ((doc: { uri: FakeUri }) => void)[] = [];
  const closeDisposables: unknown[] = [];
  const watchers: {
    readonly pattern: string;
    disposed: boolean;
    dispose(): void;
  }[] = [];
  const subscriptions: unknown[] = [];
  let stopCalls = 0;
  const providers = new Map<string, {
    provideTextDocumentContent(
      uri: FakeUri,
      token?: FakeToken,
    ): Promise<string>;
  }>();
  const editor: { document?: { languageId: string; uri: FakeUri } } = {};
  class Client {
    constructor(
      _id: string,
      _name: string,
      serverOptions: { command: string; args: string[] },
      clientOption: { initializationOptions: unknown },
    ) {
      launches.push(serverOptions);
      clientOptions.push(clientOption);
    }
    onNotification(method: string, handler: (params: unknown) => void) {
      notifications.set(method, handler);
    }
    sendNotification(method: string, params: unknown) {
      sentNotifications.push({ method, params });
      return Promise.resolve();
    }
    onDidChangeState(listener: (event: unknown) => void) {
      stateListeners.push(listener);
      return { dispose() {} };
    }
    start() {
      return options.startPromise?.() ?? Promise.resolve();
    }
    stop() {
      stopCalls += 1;
      return Promise.resolve();
    }
    sendRequest(method: string, params: unknown, token?: FakeToken) {
      requests.push(
        token === undefined ? { method, params } : { method, params, token },
      );
      if (options.sendRequest !== undefined) {
        return options.sendRequest(method, params, token);
      }
      return Promise.resolve({ text: "export const x = 1;\n", stale: false });
    }
  }
  const module = {
    exports: {} as {
      activate?: (context: unknown) => Promise<void> | void;
      deactivate?: () => Promise<void> | undefined;
    },
  };
  const vscode = {
    workspace: {
      getConfiguration: () => ({
        get: (name: string, fallback: unknown) => settings[name] ?? fallback,
      }),
      createFileSystemWatcher: (pattern: string) => {
        const watcher = {
          pattern,
          disposed: false,
          dispose() {
            watcher.disposed = true;
          },
        };
        watchers.push(watcher);
        return watcher;
      },
      textDocuments,
      registerTextDocumentContentProvider: (
        scheme: string,
        provider: {
          provideTextDocumentContent(
            uri: FakeUri,
            token?: FakeToken,
          ): Promise<string>;
        },
      ) => {
        providers.set(scheme, provider);
        return {};
      },
      openTextDocument: (uri: FakeUri) => {
        opened.push(uri);
        return Promise.resolve({
          languageId: options.openLanguageId ?? "typescript",
        });
      },
      onDidCloseTextDocument: (listener: (doc: { uri: FakeUri }) => void) => {
        closeListeners.push(listener);
        const disposable = { dispose() {} };
        closeDisposables.push(disposable);
        return disposable;
      },
      onDidChangeConfiguration: () => ({}),
    },
    Uri: {
      from: (parts: Omit<FakeUri, "toString">) => fakeUri(parts),
      parse: (text: string) =>
        fakeUri({ scheme: "file", path: text, query: "" }),
    },
    ViewColumn: { Beside: -2 },
    languages: {
      setTextDocumentLanguage: (
        _doc: { languageId: string },
        languageId: string,
      ) => Promise.resolve({ languageId, switched: true as const }),
    },
    window: {
      get activeTextEditor() {
        return editor.document === undefined ? undefined : editor;
      },
      showErrorMessage: (message: string) => errors.push(message),
      showInformationMessage: (message: string) => {
        infos.push(message);
        return Promise.resolve();
      },
      showTextDocument: (
        doc: { readonly languageId: string; readonly switched?: true },
      ) => {
        shown.push(doc);
        return Promise.resolve();
      },
      createOutputChannel: (_name: string, options: { log?: boolean }) => {
        assertEquals(
          options.log,
          true,
          "languageclient 10 requires a log output channel",
        );
        return {};
      },
    },
    commands: {
      registerCommand: (name: string, run: () => Promise<void>) => {
        commands.set(name, run);
        return {};
      },
    },
    EventEmitter: class {
      event = () => {};
      fire(uri: FakeUri) {
        fired.push(uri);
      }
    },
  };
  runInNewContext(Deno.readTextFileSync(new URL("extension.js", CLIENT)), {
    module,
    __dirname: "/installed/effektive",
    require: (name: string) => {
      if (name === "fs") return { existsSync: () => true };
      if (name === "path") return path;
      if (name === "vscode") return vscode;
      if (name === "vscode-languageclient/node") {
        return {
          LanguageClient: Client,
          State: { Stopped: 1, Running: 2, Starting: 3 },
        };
      }
      if (name === "child_process") {
        return {
          execFile: (
            _file: string,
            _args: readonly string[],
            _opts: unknown,
            callback: (error: Error | null, stdout: string) => void,
          ) => {
            const deliver = () => {
              if (denoVersion instanceof Error) callback(denoVersion, "");
              else callback(null, `deno ${denoVersion}\nv8 test\n`);
            };
            if (options.deferCheckDeno !== undefined) {
              options.deferCheckDeno(deliver);
            } else {
              queueMicrotask(deliver);
            }
          },
        };
      }
      throw new Error(`unexpected dependency ${name}`);
    },
  });
  const activation = Promise.resolve(module.exports.activate!({
    subscriptions,
  }));
  return {
    activation,
    errors,
    infos,
    launches,
    clientOptions,
    commands,
    notifications,
    sentNotifications,
    opened,
    shown,
    requests,
    fired,
    editor,
    textDocuments,
    providers,
    watchers,
    closeDisposables,
    subscriptions,
    stopCount: () => stopCalls,
    deactivate: () => module.exports.deactivate!(),
    changeState: (event: unknown) => {
      for (const listener of stateListeners) listener(event);
    },
    closeDocument: (uri: FakeUri) => {
      for (const listener of closeListeners) listener({ uri });
    },
  };
}

async function activateClient(
  settings: Record<string, unknown>,
  denoVersion: string | Error,
  options: ActivateOptions = {},
) {
  const started = startClient(settings, denoVersion, options);
  await started.activation;
  return started;
}

interface FakeUri {
  readonly scheme: string;
  readonly path: string;
  readonly query: string;
  toString(): string;
}

function fakeUri(parts: Omit<FakeUri, "toString">): FakeUri {
  return {
    ...parts,
    toString: () =>
      `${parts.scheme}:${parts.path}${parts.query ? `?${parts.query}` : ""}`,
  };
}

Deno.test("the installed client starts its bundled server without checkout configuration", async () => {
  const { errors, launches } = await activateClient({}, REQUIRED_DENO_VERSION);
  assertEquals(errors, []);
  assertEquals(launches.length, 1);
  assertEquals(launches[0].command, "deno");
  assertEquals(Array.from(launches[0].args), [
    "run",
    "--no-config",
    "--no-lock",
    "--cached-only",
    "--allow-read",
    "--allow-write",
    "/installed/effektive/server/effektive-lsp.js",
  ]);
});

Deno.test("the client keeps an explicit checkout development override", async () => {
  const { errors, launches } = await activateClient({
    "server.repository": "/work/effektive",
    "server.deno": "/tools/deno",
  }, REQUIRED_DENO_VERSION);
  assertEquals(errors, []);
  assertEquals(launches[0].command, "/tools/deno");
  assertEquals(Array.from(launches[0].args), [
    "run",
    "--allow-read",
    "--allow-write",
    "--config",
    "/work/effektive/deno.json",
    "/work/effektive/src/lsp/main.ts",
  ]);
});

Deno.test("missing or incompatible Deno prevents startup with an actionable error", async () => {
  for (const version of ["2.9.6", "2.9.7", "3.0.0", new Error("ENOENT")]) {
    const { errors, launches } = await activateClient({}, version);
    assertEquals(launches, []);
    assertEquals(errors.length, 1);
    assert(errors[0].includes(REQUIRED_DENO_VERSION));
    assert(errors[0].includes("effektive.server.deno"));
    if (version instanceof Error) assert(errors[0].includes("ENOENT"));
  }
});

Deno.test("the Show command opens a not-running view when Deno is missing", async () => {
  const client = await activateClient({}, new Error("ENOENT"));
  const show = client.commands.get("effektive.showGeneratedTypeScript");
  assert(show !== undefined, "the command must be registered");
  client.editor.document = {
    languageId: "effektive",
    uri: fakeUri({ scheme: "file", path: "/work/app/users.eff", query: "" }),
  };
  await show();
  const virtual = client.opened.at(-1);
  const provider = client.providers.get(GENERATED_SCHEME);
  assert(virtual !== undefined, "the command must open a virtual document");
  assert(provider !== undefined, "the content provider must be registered");
  assertEquals(
    await provider.provideTextDocumentContent(virtual),
    "// The Effektive language server is not running.",
  );
});

Deno.test("the generated view maps .eff to .ts and .effi to .effi.ts", async () => {
  const client = await activateClient({}, REQUIRED_DENO_VERSION);
  const show = client.commands.get("effektive.showGeneratedTypeScript");
  assert(show !== undefined, "the command must be registered");
  for (
    const [source, generated] of [
      ["/work/app/users.eff", "/work/app/users.ts"],
      ["/work/app/host.effi", "/work/app/host.effi.ts"],
    ]
  ) {
    const uri = fakeUri({ scheme: "file", path: source, query: "" });
    client.editor.document = { languageId: "effektive", uri };
    await show();
    const virtual = client.opened.at(-1);
    assertEquals(virtual?.scheme, GENERATED_SCHEME);
    assertEquals(virtual?.path, generated);
    assertEquals(virtual?.query, encodeURIComponent(uri.toString()));
  }
  assertEquals(client.infos, []);
  client.editor.document = {
    languageId: "effektive",
    uri: fakeUri({ scheme: "file", path: "/work/app/notes.txt", query: "" }),
  };
  await show();
  assertEquals(client.opened.length, 2);
  assertEquals(client.infos.length, 1);
});

Deno.test("a generatedChanged notification refreshes the .effi.ts view", async () => {
  const client = await activateClient({}, REQUIRED_DENO_VERSION);
  const changed = client.notifications.get(GENERATED_CHANGED_METHOD);
  assert(changed !== undefined, "the notification must have a handler");
  changed({ uri: "/work/app/host.effi" });
  assertEquals(client.fired.map((uri) => uri.path), ["/work/app/host.effi.ts"]);
});

Deno.test("a restarted server makes each open generated view fetch again", async () => {
  const client = await activateClient({}, REQUIRED_DENO_VERSION);
  client.textDocuments.push(
    {
      uri: fakeUri({
        scheme: GENERATED_SCHEME,
        path: "/work/app/users.ts",
        query: "",
      }),
    },
    {
      uri: fakeUri({ scheme: "file", path: "/work/app/users.eff", query: "" }),
    },
  );
  client.changeState({ oldState: 3, newState: 2 });
  assertEquals(client.fired.map((uri) => uri.path), ["/work/app/users.ts"]);
});

Deno.test("the client sends the initialization defaults of the server", async () => {
  const { clientOptions } = await activateClient({}, REQUIRED_DENO_VERSION);
  assertEquals(clientOptions.length, 1);
  // The client runs in another realm, so compare the JSON the server receives.
  assertEquals(
    JSON.parse(JSON.stringify(clientOptions[0].initializationOptions)),
    DEFAULT_INITIALIZATION_OPTIONS,
  );
});

Deno.test("the setting defaults of package.json equal the server defaults", () => {
  const properties = field(
    field(field(readJson("package.json"), "contributes"), "configuration"),
    "properties",
  );
  assertEquals(
    {
      debounceMs: field(field(properties, "effektive.debounceMs"), "default"),
      writeOnSave: field(field(properties, "effektive.writeOnSave"), "default"),
    },
    DEFAULT_INITIALIZATION_OPTIONS,
  );
});

Deno.test("the virtual URI of the client matches the generated path of the core", async () => {
  const { notifications, fired } = await activateClient(
    {},
    REQUIRED_DENO_VERSION,
  );
  const changed = notifications.get(GENERATED_CHANGED_METHOD);
  assert(changed !== undefined);
  changed({ uri: "foo/users.eff" });
  changed({ uri: "foo/host.effi" });
  assertEquals(fired.map((uri) => uri.path), [
    generatedPathOf("foo/users.eff"),
    generatedPathOf("foo/host.effi"),
  ]);
  assertEquals(fired.map((uri) => uri.path), [
    "foo/users.ts",
    "foo/host.effi.ts",
  ]);
});

Deno.test("server.repository is trimmed and whitespace-only uses the bundled server", async () => {
  const blank = await activateClient(
    { "server.repository": "   \t  " },
    REQUIRED_DENO_VERSION,
  );
  assertEquals(blank.errors, []);
  assertEquals(
    blank.launches[0].args.at(-1),
    "/installed/effektive/server/effektive-lsp.js",
  );

  const padded = await activateClient(
    { "server.repository": "  /work/effektive  " },
    REQUIRED_DENO_VERSION,
  );
  assertEquals(padded.errors, []);
  assertEquals(
    padded.launches[0].args.at(-1),
    "/work/effektive/src/lsp/main.ts",
  );
});

Deno.test("Show Generated TypeScript skips non-file URIs and shows the language-switched document", async () => {
  const client = await activateClient({}, REQUIRED_DENO_VERSION, {
    openLanguageId: "plaintext",
  });
  const show = client.commands.get("effektive.showGeneratedTypeScript");
  assert(show !== undefined);

  client.editor.document = {
    languageId: "effektive",
    uri: fakeUri({ scheme: "git", path: "/work/app/users.eff", query: "" }),
  };
  await show();
  assertEquals(client.opened, []);
  assertEquals(client.infos.length, 1);

  client.editor.document = {
    languageId: "effektive",
    uri: fakeUri({ scheme: "file", path: "/work/app/users.eff", query: "" }),
  };
  await show();
  assertEquals(client.opened.length, 1);
  assertEquals(client.shown.length, 1);
  assertEquals(client.shown[0], { languageId: "typescript", switched: true });
});

Deno.test("provideTextDocumentContent respects CancellationToken and passes it to sendRequest", async () => {
  const startGate = Promise.withResolvers<void>();
  const client = await activateClient({}, REQUIRED_DENO_VERSION, {
    startPromise: () => startGate.promise,
    sendRequest: (_method, _params, token) => {
      if (token !== undefined) token.isCancellationRequested = true;
      return Promise.resolve({ text: "ignored", stale: false });
    },
  });
  const provider = client.providers.get(GENERATED_SCHEME);
  assert(provider !== undefined);
  const virtual = fakeUri({
    scheme: GENERATED_SCHEME,
    path: "/work/app/users.ts",
    query: encodeURIComponent("file:/work/app/users.eff"),
  });

  // Pre-cancelled token returns empty immediately without waiting on startup.
  const preCancelled: FakeToken = { isCancellationRequested: true };
  assertEquals(
    await provider.provideTextDocumentContent(virtual, preCancelled),
    "",
  );
  assertEquals(client.requests.length, 0);

  // Cancelled while awaiting startup does not send a request.
  const midStart: FakeToken = { isCancellationRequested: false };
  const pending = provider.provideTextDocumentContent(virtual, midStart);
  midStart.isCancellationRequested = true;
  startGate.resolve();
  assertEquals(await pending, "");
  assertEquals(client.requests.length, 0);

  // Token is forwarded to sendRequest and honoured when cancelled during flight.
  const inFlight: FakeToken = { isCancellationRequested: false };
  assertEquals(
    await provider.provideTextDocumentContent(virtual, inFlight),
    "",
  );
  assertEquals(client.requests.length, 1);
  assertEquals(client.requests[0].token, inFlight);
});

Deno.test("deactivate resets client and started state cleanly", async () => {
  const client = await activateClient({}, REQUIRED_DENO_VERSION);
  const provider = client.providers.get(GENERATED_SCHEME);
  assert(provider !== undefined);
  const virtual = fakeUri({
    scheme: GENERATED_SCHEME,
    path: "/work/app/users.ts",
    query: encodeURIComponent("file:/work/app/users.eff"),
  });
  assertEquals(
    await provider.provideTextDocumentContent(virtual),
    "export const x = 1;\n",
  );
  await client.deactivate();
  assertEquals(client.stopCount(), 1);
  assertEquals(
    await provider.provideTextDocumentContent(virtual),
    "// The Effektive language server is not running.",
  );
});

Deno.test("PRU5: activate registers all three file system watchers in context.subscriptions", async () => {
  const client = await activateClient({}, REQUIRED_DENO_VERSION);
  assertEquals(
    client.watchers.map((w) => w.pattern),
    ["**/*.eff", "**/*.effi", "**/effektive.json"],
  );
  for (const watcher of client.watchers) {
    assert(
      client.subscriptions.includes(watcher),
      `watcher ${watcher.pattern} must be pushed to context.subscriptions`,
    );
  }
});

Deno.test("closing a generated preview sends effektive/closeGenerated and registers its disposable", async () => {
  const client = await activateClient({}, REQUIRED_DENO_VERSION);
  assertEquals(client.closeDisposables.length, 1);
  assert(client.subscriptions.includes(client.closeDisposables[0]));

  // Non-generated documents do not trigger closeGenerated.
  client.closeDocument(
    fakeUri({ scheme: "file", path: "/work/app/users.eff", query: "" }),
  );
  // Closing a generated preview sends closeGenerated with the decoded source URI.
  client.closeDocument(
    fakeUri({
      scheme: GENERATED_SCHEME,
      path: "/work/app/users.ts",
      query: encodeURIComponent("file:///work/app/users.eff"),
    }),
  );
  await Promise.resolve();
  await Promise.resolve();
  assertEquals(JSON.parse(JSON.stringify(client.sentNotifications)), [{
    method: CLOSE_GENERATED_METHOD,
    params: { uri: "file:///work/app/users.eff" },
  }]);
});

Deno.test("checkDeno runs asynchronously before starting the language client", async () => {
  let finishCheck: (() => void) | undefined;
  const client = startClient({}, REQUIRED_DENO_VERSION, {
    deferCheckDeno: (deliver) => {
      finishCheck = deliver;
    },
  });
  assert(finishCheck !== undefined);
  assertEquals(client.launches, []);
  finishCheck();
  await client.activation;
  assertEquals(client.errors, []);
  assertEquals(client.launches.length, 1);

  // Deactivating while checkDeno is still pending prevents launching a client.
  let finishCancelled: (() => void) | undefined;
  const cancelled = startClient({}, REQUIRED_DENO_VERSION, {
    deferCheckDeno: (deliver) => {
      finishCancelled = deliver;
    },
  });
  assert(finishCancelled !== undefined);
  cancelled.deactivate();
  finishCancelled();
  await cancelled.activation;
  assertEquals(cancelled.launches, []);
});

Deno.test("PRU5: builtin-types rule highlights Layer and TimeoutError", () => {
  const rule = field(
    field(readJson("syntaxes/effektive.tmLanguage.json"), "repository"),
    "builtin-types",
  );
  const match = field(rule, "match");
  assert(typeof match === "string");
  const matcher = new RegExp(match);
  for (const name of ["Layer", "TimeoutError"]) {
    assertEquals(matcher.exec(name)?.[0], name);
  }
});

const GRAMMAR_URL = new URL(
  "../editors/vscode/syntaxes/effektive.tmLanguage.json",
  import.meta.url,
);

function grammarMatchers(): RegExp[] {
  const parsed: unknown = JSON.parse(Deno.readTextFileSync(GRAMMAR_URL));
  const collect = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(collect);
    if (!isRecord(value)) return [];
    const own = typeof value.match === "string" ? [value.match] : [];
    return own.concat(Object.values(value).flatMap(collect));
  };
  return collect(parsed).map((pattern) => new RegExp(pattern, "g"));
}

function grammarHits(text: string, word: string): number[] {
  const offsets = new Set<number>();
  for (const matcher of grammarMatchers()) {
    matcher.lastIndex = 0;
    for (
      let hit = matcher.exec(text);
      hit !== null;
      hit = matcher.exec(text)
    ) {
      if (hit[0] === word) offsets.add(hit.index);
      if (hit[0].length === 0) matcher.lastIndex += 1;
    }
  }
  return [...offsets].sort((a, b) => a - b);
}

Deno.test("tmLanguage highlights opaque and borrow modifiers contextually", () => {
  assertEquals(grammarHits("export opaque type Handle", "opaque"), [7]);
  assertEquals(grammarHits("opaque type Handle", "opaque"), [0]);
  assertEquals(grammarHits("const opaque = 1", "opaque"), []);
  assertEquals(grammarHits("opaque = 1", "opaque"), []);

  assertEquals(grammarHits("read(borrow handle: Handle): Text", "borrow"), [
    5,
  ]);
  assertEquals(
    grammarHits("const f = (a: Int, borrow h: Handle): Text => a", "borrow"),
    [19],
  );
  assertEquals(
    grammarHits("const f = (borrow: Int): Int => borrow", "borrow"),
    [],
  );
  assertEquals(grammarHits("const borrow = 1", "borrow"), []);
});

Deno.test("tmLanguage highlights from only before a quoted module path", () => {
  assertEquals(grammarHits('import { a } from "./a.eff"', "from"), [13]);
  assertEquals(grammarHits('imports Users from "./users.eff"', "from"), [14]);
  assertEquals(grammarHits("const from = 1", "from"), []);
  assertEquals(grammarHits("const x = record.from", "from"), []);
  assertEquals(grammarHits("from", "from"), []);
});

Deno.test("tmLanguage highlights single-line, nested, and multi-line pure types", () => {
  const nested = "type F = pure (cb: pure (x: Int) => Int) => Int";
  assertEquals(grammarHits(nested, "pure"), [
    nested.indexOf("pure"),
    nested.lastIndexOf("pure"),
  ]);
  assertEquals(grammarHits("type F = pure (", "pure"), [9]);
  assertEquals(grammarHits("type F = pure (a: Int,", "pure"), [9]);
  assertEquals(
    grammarHits("type F = pure (\n  a: Int,\n  b: Int,\n) => Int", "pure"),
    [9],
  );
  assertEquals(grammarHits("const pure = 1", "pure"), []);
  assertEquals(grammarHits("const n = pure(1)", "pure"), []);
  assertEquals(grammarHits("const n = pure(f(x))", "pure"), []);
  assertEquals(
    grammarHits("const n = pure(1) + ((x: Int) => x)(1)", "pure"),
    [],
  );
});
