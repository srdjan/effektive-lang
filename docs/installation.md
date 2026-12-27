# Local installation

Effektive requires **Deno 2.9.9 or a later 2.9 version**. The extension checks the executable before starting its server and reports missing or incompatible installations. Packaged CLI and server entry points also reject other versions. Generated TypeScript targets Effect 4.1.2.

Applications that use `@effect/platform-node` 4.1.2 require Node.js 22.19.0 or later when they run on Node.js. Compiler packaging still needs Node 20 or later, including npm.

## Build the local artifacts

From a checkout, with a supported Deno and Node 20 or later (including npm):

```sh
deno task package
```

This runs `npm ci --ignore-scripts` against the extension lockfile, bundles the full CLI and language-server dependency closures (including `@std/path`), and writes:

- `dist/effektive.js`: standalone CLI JavaScript.
- `dist/effektive-lsp.js`: standalone stdio language server.
- `dist/effektive-vscode.vsix`: extension, bundled server, syntax assets, and the complete locked client runtime dependencies and licenses.

The build needs registry access or populated build caches. Installation and startup of these artifacts need no checkout, npm installation, registry, or populated Deno cache. The VSIX uses sorted entries and fixed ZIP timestamps; identical inputs produce identical bytes. Building does not publish artifacts.

## Install the CLI

Copy `effektive.js` to a permanent local directory, then install that copy:

```sh
mkdir -p "$HOME/.local/share/effektive"
cp dist/effektive.js "$HOME/.local/share/effektive/effektive.js"
deno install --global --name effektive --no-config --no-lock --cached-only \
  --allow-read --allow-write --allow-run=deno \
  "$HOME/.local/share/effektive/effektive.js"
```

Add the bin directory printed by Deno to `PATH`. The launcher refers to the copied bundle, so retain that file. Run `effektive --help`, `effektive check /path/to/project`, or `effektive build /path/to/project`. The subprocess grant remains restricted to the PATH executable `deno`; ensure that a supported Deno is on `PATH` for `build --tsc` and `watch --tsc`.

Checking and emitting source work offline. Target checking with `--tsc` still needs the application's host dependencies, Effect 4.1.2, and `@effect/platform-node` 4.1.2 in its Deno cache or registry access. The bundle does not package application runtime dependencies.

## Install VS Code support

Use VS Code's **Extensions: Install from VSIX...** command to select the VSIX, or run:

```sh
code --install-extension dist/effektive-vscode.vsix --force
```

Open an `.eff` file. The extension uses its own bundled server. If Deno is outside VS Code's `PATH`, set `effektive.server.deno` to its executable. `effektive.server.repository` is an explicit development override for a checkout; leave it empty for normal installation.

The **Effektive: Show Generated TypeScript** command opens a read-only output document. `effektive.writeOnSave` controls generated `.ts` and `.ts.map` writes on save, and defaults to true. The first save of a session writes every module whose generated files are missing or stale. `effektive.debounceMs` defaults to zero. Reload the window after changing a server setting.

## Use the generated files on Node.js

The generated files are ES modules that import each other with `.ts` extensions. With `"module": "NodeNext"`, `tsc` rejects these imports with error TS5097. With `"rewriteRelativeImportExtensions": true` (TypeScript 5.7 or later), `tsc` accepts them and writes `.js` imports.

In the project directory, install the packages and mark the package as ES modules:

```sh
npm install effect@4.1.2
npm install --save-dev typescript@5.9.3
npm pkg set type=module
```

Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "module": "NodeNext",
    "rewriteRelativeImportExtensions": true,
    "strict": true,
    "outDir": "out"
  }
}
```

Build the generated files, compile the project, and run your host file. For the [tutorial](tutorial.md) project, the host file is `main.ts`:

```sh
effektive build .
npx tsc
node out/main.js
```

## Pass values from TypeScript

The Effektive checker does not read your TypeScript. The generated files check some values from the host and trust others. The examples use this module, `rates.eff`:

```text
export type Percent = int where (p) => p >= 0 && p <= 100
export service Rates { readonly read(): Percent }
export const same = (p: Percent): Percent => p
export const current = (): Percent with Rates.read ~> Rates.read()
```

| Value from TypeScript | Check |
| --- | --- |
| Argument of an exported function, as in `same(500)` | None. The call compiles and returns `500`, because `Percent` is `number` in TypeScript. |
| Value from the constructor, as in `Percent.make(500)` | The call throws an `Error`. |
| Result or failure of a service method, as in `Rates.read` | The Effect dies with a `TypeError`. |
| Argument of an exported `~>` function that has a checked entry | The Effect fails with `SchemaError`. A function has a checked entry when the compiler infers its input contract, or when the rule `checkedExports: true` matches its module. |
| Value of a `sealed` type | TypeScript refuses a raw value. An object spread of a sealed record compiles, and nothing checks its fields. |

So make each refined argument with its constructor, as in `same(Percent.make(50))`. To let TypeScript refuse a raw value, set `nominalBrands: true` in `effektive.json`. Then `same(500)` does not compile, and each host value needs a constructor.

## Verification

```sh
deno task test:installation
```

The smoke test rebuilds the artifacts, checks reproducible VSIX bytes, unpacks the extension outside the checkout, and starts its server with an empty `DENO_DIR`, remote imports disabled, and network access denied. It verifies initialization and generated output, installs the CLI with `deno install`, then checks and builds a temporary project through the installed launcher. These automated checks do not replace manual editor acceptance.

For installed VS Code acceptance, run `deno task test:vscode`. The default executable is `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`; set `EFFEKTIVE_VSCODE_EXECUTABLE` for another installation. This separate graphical check installs the VSIX into temporary extension and user-data directories, tests references, rename, completion, semantic tokens and missing-effect actions, checks generated preview, save and error recovery, then starts another editor process to verify restart. `--baseline` limits the run to startup, hover, generated output, save, recovery and restart. Set `EFFEKTIVE_KEEP_SMOKE=1` to retain its temporary evidence and editor logs for debugging.

Automated acceptance on 2026-10-21 used Deno 2.9.7, Node 24.21.0 and VS Code 1.143.0 on macOS arm64. The portable offline installation test passed, including reproducible archive bytes. The full installed editor run passed references, applied rename, completion, semantic tokens, both missing-effect quick fixes, generated output, save, error recovery and a new-process restart. These are automated results; the user's manual release acceptance remains separate.

The final rerun and local artifact SHA-256 hashes are preserved in git history (`installed-vscode-review.json`). The installed VSIX matched the final artifact byte for byte.
