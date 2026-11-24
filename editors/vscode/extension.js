"use strict";

// VS Code client of the Effektive language server. The VSIX includes its runtime dependencies.

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const REQUIRED_DENO_VERSION = "2.9.8";
const vscode = require("vscode");
const { LanguageClient, State } = require("vscode-languageclient/node");

// These values must equal the exports of src/lsp/protocol.ts.
const GENERATED_TYPESCRIPT_METHOD = "effektive/generatedTypeScript";
const GENERATED_CHANGED_METHOD = "effektive/generatedChanged";
const CLOSE_GENERATED_METHOD = "effektive/closeGenerated";
const GENERATED_SCHEME = "effektive-generated";

const LANGUAGE_ID = "effektive";
const SHOW_COMMAND = "effektive.showGeneratedTypeScript";
const SERVER_SETTINGS = [
  "effektive.server.deno",
  "effektive.server.repository",
  "effektive.writeOnSave",
  "effektive.debounceMs",
  "effektive.log",
];

const NO_RESULT_TEXT =
  "// No generated TypeScript yet: the module has not compiled in this session.";
const STALE_LINE =
  "// stale: the module has errors. This is the last good output.";

/** @type {LanguageClient | undefined} */
let client;
/** @type {Promise<void> | undefined} */
let started;
/** Monotonic token so a deactivate during async startup cancels launching the server. */
let activationId = 0;

/**
 * The virtual URI of a source `foo/users.eff` is `effektive-generated:foo/users.ts?<source URI>`.
 * The virtual URI of a host interface `foo/host.effi` is `effektive-generated:foo/host.effi.ts?<source URI>`.
 */
function virtualUriOf(sourceUri) {
  return vscode.Uri.from({
    scheme: GENERATED_SCHEME,
    path: sourceUri.path.replace(/\.eff$/, ".ts").replace(
      /\.effi$/,
      ".effi.ts",
    ),
    query: encodeURIComponent(sourceUri.toString()),
  });
}

/** Returns the source URI string stored in the query of a virtual URI. */
function sourceUriStringOf(virtualUri) {
  return decodeURIComponent(virtualUri.query);
}

class GeneratedContentProvider {
  constructor(getClient) {
    this.getClient = getClient;
    this.emitter = new vscode.EventEmitter();
    this.onDidChange = this.emitter.event;
  }

  fire(virtualUri) {
    this.emitter.fire(virtualUri);
  }

  dispose() {
    this.emitter.dispose();
  }

  async provideTextDocumentContent(virtualUri, token) {
    if (token?.isCancellationRequested) return "";
    const running = this.getClient();
    if (running === undefined || started === undefined) {
      return "// The Effektive language server is not running.";
    }
    try {
      await started;
    } catch (_error) {
      return "// The Effektive language server did not start. See the Effektive output channel.";
    }
    if (token?.isCancellationRequested) return "";
    try {
      const result = await running.sendRequest(
        GENERATED_TYPESCRIPT_METHOD,
        { textDocument: { uri: sourceUriStringOf(virtualUri) } },
        token,
      );
      if (token?.isCancellationRequested) return "";
      if (result === null || result === undefined) return NO_RESULT_TEXT;
      return result.stale ? `${STALE_LINE}\n${result.text}` : result.text;
    } catch (error) {
      if (token?.isCancellationRequested) return "";
      const message = error instanceof Error ? error.message : String(error);
      return `// The request for generated TypeScript failed: ${message}`;
    }
  }
}

function serverOptions() {
  const config = vscode.workspace.getConfiguration("effektive");
  const deno = config.get("server.deno", "deno") || "deno";
  const rawRepository = config.get("server.repository", "");
  const setting = typeof rawRepository === "string" ? rawRepository.trim() : "";
  const entry = setting
    ? path.join(setting, "src", "lsp", "main.ts")
    : path.join(__dirname, "server", "effektive-lsp.js");
  return {
    entry,
    options: {
      command: deno,
      args: setting
        ? [
          "run",
          "--allow-read",
          "--allow-write",
          "--config",
          path.join(setting, "deno.json"),
          entry,
        ]
        : [
          "run",
          "--no-config",
          "--no-lock",
          "--cached-only",
          "--allow-read",
          "--allow-write",
          entry,
        ],
    },
  };
}

/** Check before spawning so missing executables and version mismatches are actionable. */
function checkDeno(executable) {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      ["--version"],
      {
        encoding: "utf8",
        timeout: 5000,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          reject(
            new Error(
              `Cannot run Deno at "${executable}": ${error.message}. Install Deno ${REQUIRED_DENO_VERSION} and set effektive.server.deno to its executable.`,
            ),
          );
          return;
        }
        const version = /^deno (\S+)/m.exec(stdout)?.[1];
        if (version !== REQUIRED_DENO_VERSION) {
          reject(
            new Error(
              `Deno ${REQUIRED_DENO_VERSION} is required; "${executable}" reports ${
                version || "an unknown version"
              }. Set effektive.server.deno to Deno ${REQUIRED_DENO_VERSION}.`,
            ),
          );
          return;
        }
        resolve();
      },
    );
  });
}

async function showGeneratedTypeScript() {
  const editor = vscode.window.activeTextEditor;
  const document = editor && editor.document;
  if (
    !document || document.languageId !== LANGUAGE_ID ||
    document.uri.scheme !== "file" ||
    !/\.effi?$/.test(document.uri.path)
  ) {
    await vscode.window.showInformationMessage(
      "Open an Effektive .eff or .effi file to show its generated TypeScript.",
    );
    return;
  }
  let virtual = await vscode.workspace.openTextDocument(
    virtualUriOf(document.uri),
  );
  if (virtual.languageId !== "typescript") {
    virtual = await vscode.languages.setTextDocumentLanguage(
      virtual,
      "typescript",
    );
  }
  await vscode.window.showTextDocument(virtual, {
    viewColumn: vscode.ViewColumn.Beside,
    preview: false,
  });
}

async function activate(context) {
  const generation = ++activationId;
  const config = vscode.workspace.getConfiguration("effektive");
  const { entry, options } = serverOptions();
  // The command and the view exist on every path, so an early stop shows a clear text.
  const provider = new GeneratedContentProvider(() => client);
  context.subscriptions.push(
    provider,
    vscode.workspace.registerTextDocumentContentProvider(
      GENERATED_SCHEME,
      provider,
    ),
    vscode.commands.registerCommand(SHOW_COMMAND, showGeneratedTypeScript),
  );
  if (!fs.existsSync(entry)) {
    vscode.window.showErrorMessage(
      `Effektive: the language server was not found at ${entry}. ` +
        "Reinstall the Effektive VSIX, or set effektive.server.repository for checkout development.",
    );
    return;
  }
  try {
    await checkDeno(options.command);
  } catch (error) {
    if (generation === activationId) {
      vscode.window.showErrorMessage(`Effektive: ${error.message}`);
    }
    return;
  }
  if (generation !== activationId) return;

  const outputChannel = vscode.window.createOutputChannel("Effektive", {
    log: true,
  });
  const fileWatchers = [
    vscode.workspace.createFileSystemWatcher("**/*.eff"),
    vscode.workspace.createFileSystemWatcher("**/*.effi"),
    vscode.workspace.createFileSystemWatcher("**/effektive.json"),
  ];
  client = new LanguageClient(
    "effektive",
    "Effektive",
    options,
    {
      documentSelector: [{ scheme: "file", language: LANGUAGE_ID }],
      synchronize: {
        fileEvents: fileWatchers,
      },
      initializationOptions: {
        writeOnSave: config.get("writeOnSave", true),
        debounceMs: config.get("debounceMs", 0),
        log: config.get("log", true),
      },
      outputChannel,
    },
  );

  client.onNotification(GENERATED_CHANGED_METHOD, (params) => {
    if (params && typeof params.uri === "string") {
      provider.fire(virtualUriOf(vscode.Uri.parse(params.uri)));
    }
  });

  context.subscriptions.push(
    outputChannel,
    ...fileWatchers,
    vscode.workspace.onDidCloseTextDocument((document) => {
      if (document.uri.scheme !== GENERATED_SCHEME) return;
      const running = client;
      if (running === undefined || started === undefined) return;
      const uri = sourceUriStringOf(document.uri);
      if (!uri) return;
      started
        .then(() => {
          if (client === running) {
            return running.sendNotification(CLOSE_GENERATED_METHOD, { uri });
          }
        })
        .catch(() => undefined);
    }),
    // A restarted server has no subscriptions. Fetching each open view subscribes it again.
    client.onDidChangeState((event) => {
      if (event.newState !== State.Running) return;
      for (const document of vscode.workspace.textDocuments) {
        if (document.uri.scheme === GENERATED_SCHEME) {
          provider.fire(document.uri);
        }
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (SERVER_SETTINGS.some((name) => event.affectsConfiguration(name))) {
        vscode.window
          .showInformationMessage(
            "Effektive: a server setting changed. Reload the window to apply it.",
            "Reload Window",
          )
          .then((choice) => {
            if (choice === "Reload Window") {
              return vscode.commands.executeCommand(
                "workbench.action.reloadWindow",
              );
            }
          });
      }
    }),
  );

  started = client.start();
  started.catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    outputChannel.appendLine(`The language server failed to start: ${message}`);
  });
}

function deactivate() {
  activationId += 1;
  started = undefined;
  if (client === undefined) return undefined;
  const stopping = client.stop();
  client = undefined;
  return stopping.catch(() => undefined);
}

module.exports = { activate, deactivate };
