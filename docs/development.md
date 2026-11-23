# Development

This file gives the task commands, the repository layout, the error fixture
convention, the target lock, the release steps, and the format and lint scope.
The [README](../README.md) gives a short overview.

## Commands

Run every command from the repository root.

| Command                       | What it does                                                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deno task check`             | Runs the format check, the lint, the type check, the fast tests, and the slow tests.                                                                    |
| `deno task test`              | Runs the fast tests in parallel. It skips files named `*_slow_test.ts`.                                                                                 |
| `deno task test:slow`         | Runs only files named `*_slow_test.ts`, in parallel. They run `deno check`, `deno fmt`, and `deno run` with a fresh `DENO_DIR` that the task removes after. A warm-up `deno bundle` first installs esbuild in that `DENO_DIR`, so that concurrent bundles in the tests do not race.          |
| `deno task golden:update`     | Writes `fixtures/golden/<module>.ts` again from `fixtures/examples` and `fixtures/emit/traverse`, and the companion module `golden/host/providers.effi.ts`. Also writes `fixtures/ir/examples-baseline.json`, the IR snapshot of the examples and two more cases. |
| `deno task surface:update`    | Writes `fixtures/surface/cli.json` and `fixtures/surface/lsp.json` again from the current build: the command-line output and the language server replies that `tests/surface_test.ts` compares. Run it only after a deliberate change of that output. |
| `deno task lex:update`        | Writes `fixtures/lex/snapshot.json` again from the current lexer. Run it only after a deliberate change of the lexer output.                            |
| `deno task site:ir`           | Writes `../effektive/public/typed-ir.ts` from `src/core/ir.ts` and the type declarations of `src/core/predicates.ts` that it needs. Give a path to write to another file. Run it after a change of `ir.ts`. |
| `deno task behavior:compare`  | Runs the named corpus through the public entry points of two revisions: `<base> [<head>] [--out <dir>] [--only <prefix>]...`. With one revision, it writes the records of that revision and exits 0. Exit 0 for no change, 1 for a change or a missing record, 2 for a usage error or a failed run. See the comparison note below. Use it for refactors. |
| `deno task logs:report`        | Prints a Markdown report of the session logs: `[--since <N>(m|h|d)] [folder ...]`. The default window is 24h and the default folder is `playground/.effektive/logs/`. |
| `deno task logs:replay`        | Runs a logged session again on the current build: `<session.jsonl>`. Exit 0 when the outcomes match, 1 at the first difference, 2 for a usage error or an unsupported session. It skips `--tsc`, and it does not replay watch sessions. |
| `deno task rules:unfired`      | Runs the fast suite with coverage and prints `path:line: text` for each validator rejection site in `src/core/validate/` that no fast test fires, then the count. Exit 1 when the list has a site, and exit 0 when the count is 0. |
| `deno task coverage`           | Checks production ownership, then runs both suites with child-process coverage. Rejects an incomplete or invalid LCOV report. Prints directory percentages and the 20 lowest files. Exits 1 for a failed suite, report, or floor. The floors in `deno.json` remain lines 97, branches 95, functions 99. |
| `deno task mutate`             | Flips one source site at a time and runs the tests: `[--seed N] [--sample <n\|all>] [--workers N] [--tests <file>] [--only <path:line>]... <module>...`. It tests the committed HEAD in temporary copies. It prints the sites, killed, survived, and timeout counts for each module, and each survivor with its register row. Exit 0 when each survivor has a row in `fixtures/mutation/survivors.json` and no row is stale, 1 when not, 2 for a failed clean run, an infrastructure error, a bad register, or bad arguments. |
| `deno task measure`           | Prints the lines, branches, and cyclomatic numbers of the files that you name, as JSON.                                                                 |
| `deno task measure:functions` | Prints the branches and cyclomatic number of each function in the files that you name, as TSV.                                                          |
| `deno task effektive`         | Runs the command-line tool. See [Using the command line](api.md#using-the-command-line).                                                                |
| `deno task lsp`               | Runs the language server over standard input and output. See [Language server](api.md#language-server).                                                 |
| `deno task bench`             | Runs the measurement harnesses. See [Measurements](measurements.md).                                                                                    |
| `deno task playground:build`  | Writes the playground page to `playground/dist/`. See [Playground](api.md#playground).                                                                  |
| `deno task playground:serve`  | Builds the playground page, then serves it on `http://127.0.0.1:8790/`.                                                                                 |
| `deno task package`           | Builds standalone CLI/server bundles and the complete local VSIX. See [installation](installation.md).                                                  |
| `deno task release`           | Prepares a release: `<version>` as `X.Y.Z`. Moves the entries of "Unreleased" under a new dated heading, sets `version` in `deno.json`, and runs `deno task check` and `deno task coverage`. See [Release](#release). |
| `deno task test:installation` | Checks reproducible packaging and isolated offline installation.                                                                                        |
| `deno task test:vscode`       | Runs installed VSIX acceptance in a local VS Code application.                                                                                          |
| `deno task fmt`               | Formats the source files.                                                                                                                               |
| `deno task lint`              | Runs the linter.                                                                                                                                        |

The comparison runs one named corpus through the public entry points of two
revisions. The corpus holds the fixture projects of the head tree, the forged IR
that the head tree builds with `scripts/validate_fixtures.ts`, and four edit
sequences of `Program.update`. The
forged IR goes to `validateModule` in `src/core/validate/index.ts`, because no
public entry point validates one IR module. It records the full canonical result
of eight kinds: check, program, program-error, lower, lower-error, emit,
emit-error, and validate. It names each changed or missing record, and it writes
the base and head text of each difference to the output directory. On 2026-11-02
it gave 454 records, and a full comparison of two revisions took 0.78 s wall
time.
The corpus sees only fixture inputs. Inline test programs and command-line or
language server output are outside it, and the surface snapshot covers that
output. The comparison does not depend on the test suite, so moving or rewriting
tests does not change its records.

[testing.md](testing.md) describes the test layers, each oracle, the coverage floors, and the mutation register.

After a logic change, the verification order is the full gate, a local commit, directed mutation, coverage, and behavior comparison.
Mutation reads committed `HEAD`, so an uncommitted correction does not repair a mutation result.

### Portable and optional native LSP checks

The following optional command exercises native Windows paths, including drive and UNC roots.
Native Windows validation is outside the reset's acceptance scope.
The Windows tests remain skipped on other platforms.

```sh
deno test --allow-read --filter Windows tests/lsp_positions_test.ts tests/lsp_server_test.ts
```

The process command must pass on POSIX from a checkout path that contains a space.
You can also run this command on native Windows as optional validation.

```sh
deno test --allow-all tests/lsp_slow_test.ts tests/bench_lsp_slow_test.ts
```

The [archived reset authority](archive/plans/2026-11-05-codebase-reset-plan.md) records the required portable results.
Native Windows process behavior remains unverified.

## Layout

The core reads files only through `SourceHost`. It calls no Deno API. Tests may
use Deno APIs. [architecture.md](architecture.md) describes the pipeline and the
layering rules. The file-level map of `src/` is in
[api.md](api.md#source-file-map).

| Directory         | Content                                                                                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`       | The core library. It is synchronous and does no I/O. `Program` memoizes frontend queries; `TypeScriptOutputs` separately caches generated text and maps. The `validate/` subdirectory holds the independent IR validator, and `emit/` holds the Effect-TS emitter. `emit/families/` holds one file for each builtin family of the emitter. |
| `src/cli/`        | The command-line tool. Deno APIs stay here, in `src/host/`, `src/lsp/main.ts`, `bench/`, `playground/build.ts`, `playground/serve.ts`, `scripts/`, and `tests/`.                                                                                                       |
| `src/host/`       | The host adapters that the command-line tool and the language server share.                                                                                                                                                                                            |
| `src/lsp/`        | The language server.                                                                                                                                                                                                                                                   |
| `editors/vscode/` | The VS Code client. It is plain JavaScript with no build step.                                                                                                                                                                                                         |
| `playground/`     | The browser playground. The page is in `src/`, the build in `build.ts`.                                                                                                                                                                                                |
| `scripts/`        | The scripts that the tasks run: golden files, the surface and lexer snapshots, behavior comparison, mutation, coverage, the log tools, the measure scripts, the release, packaging, and the VS Code smoke test.                                                                                                     |
| `tests/`          | Deno tests and test helpers.                                                                                                                                                                                                                                           |
| `bench/`          | The measurement harnesses. They are not part of the core.                                                                                                                                                                                           |
| `fixtures/`       | Input files for the tests.                                                                                                                                                                                                                                             |
| `docs/`           | [Architecture](architecture.md), rules, status, API, measurements, and the archive of finished plans.                                                                                                                                                                 |

Within `src/core/`, `infer_inputs.ts` drives syntax traversal and source diagnostics.
The adjacent `infer_contracts.ts` resolves demands and deferred calls with a finite worklist.

The file `.gitignore` ignores `fixtures/**/*.ts` and `fixtures/**/*.ts.map`, with a list of exceptions. A new hand-written `.ts` fixture that no exception covers stays untracked without any message. The tests pass in your working copy and fail under `git archive`. Add an exception to `.gitignore`, or force the file with `git add -f`. Run `git ls-files -ci --exclude-standard` to list tracked files that the ignore rules match. Today it lists three files, which are tracked on purpose.

The directories of `fixtures/` are these.

| Directory             | Content                                                                                                                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `examples/`           | Six example programs, the host interface file, and `users-live.ts`. The Users example separates its service contract from its consumer.                                                                    |
| `golden/`             | The expected emitted TypeScript of each example and the host companion. It also contains the separate `traverse` golden module.                                                                             |
| `emit/`               | Inputs of the emitter tests: `contextual-options.eff` and the `schema-*.eff` files (19 single-file programs), and the project directories `core-data/`, `effectful-operands/`, `forms/`, `host-checks/`, `host-companion/`, `lift-containers/`, `nominal-operators/`, `sinks/`, `traverse/`, and `unmatched/`. Only `traverse/` also has a golden module. |
| `host-boundary/`      | A wrong host module, captured `deno check` output, and `manifest.json`.                                                                                                                                    |
| `ir/`                 | `examples-baseline.json`, the IR, emitted text, source map, and interface hash of the examples, a resource case, and the `empty-effect.eff` and `tagged.eff` programs, which `golden:update` writes. It also holds the log example in `example/` with its IR fixture.                                                                                                                                                                        |
| `applications/`       | The application fixtures include three gate applications, the order-lifecycle witness for types with identity, and the portable-publisher witness for memory and SQLite. |
| `tutorial/`           | The project that `docs/tutorial.md` quotes. `tests/tutorial_test.ts` and `tests/tutorial_slow_test.ts` keep the two equal.                                                                                     |
| `host-adapter-files/` | A project with a typed host adapter for `effect/FileSystem`.                                                                                                                                               |
| `lex/`                | `snapshot.json`: hashes of the lexer output for a fixed corpus.                                                                                                                                            |
| `parse/`              | Valid syntax forms (`ok-*`) and recovery inputs (`recovery-*`).                                                                                                                                            |
| `errors/`             | One file or one project directory for each error case, with markers.                                                                                                                                       |
| `surface/`            | `cli.json` and `lsp.json`: the command-line records and the language server records that `tests/surface_test.ts` compares. `deno task surface:update` writes them. |
| `mutation/`           | `survivors.json`: the register of the mutants that survive the fast tests, with a class and a reason for each mutant. `deno task mutate` reads it. |
| `coverage/`           | `ownership.json` lists the production TypeScript files that the type check or browser acceptance owns. Every other file needs runtime coverage. |
| `logs/`               | Small hand-written session logs (`*.jsonl`), one or more for each surface, for the tests of `logs:report`.                                                                                                |
| `website-examples.json` | The manifest of `tests/website_examples_slow_test.ts`. Each unit names a project directory or a single file of `../effektive/public/effektive-examples/`, its configuration, its companion files, and its expected `check` diagnostics. A new website example needs a unit. |

## Error fixture convention

An error fixture is a file in `fixtures/errors/` or a project directory in
`fixtures/errors/`. Its name is `<category>-<topic>`, where the category is a
diagnostic category such as `syntax` or `module`. A host interface file error
uses the extension `.effi`.

A single file runs as a project with one module and an empty project file. A
file whose name starts with `syntax-` only goes through the parser.

A project directory holds its own `effektive.json` and the files of the case.
The test loads every `.eff` file of the directory as an entry. A host interface
file must have an import that reaches it.

A line that contains only `// error: <code>` marks one expected diagnostic. The
diagnostic span must start on the line directly below the marker. A diagnostic
code looks like `syntax/008`.

Several marker lines in a row all apply to the first line below the run. The
test compares the sorted list of file, line, and code. The case must produce
exactly the marked diagnostics and no others.

A missing token has an empty span. The span sits at the end of the last real
token. The marker goes above the incomplete line.

The files `fixtures/parse/recovery-*.eff` use the same markers. The files
`fixtures/parse/ok-*` and the files in `fixtures/examples/` must parse with no
diagnostics. The project file `fixtures/examples/effektive.json` registers the host interface of the examples.

## Target lock

The `--tsc` check and the generated `deno.json` pin `effect` and
`@effect/platform-node` to `EFFECT_VERSION`. Their transitive packages stay open
without a lockfile. In October 2026 a new `@effect/platform-node-shared` release
needed a newer `effect` and broke the gate. The file `src/cli/target_lock.json`
pins the full closure of 14 npm packages. `tscLock()` returns its text, and
`deno check` reads it as `deno.lock`.

Generate the file again after a change of `EFFECT_VERSION` or `TARGET_IMPORTS`.
Work in an empty temporary directory.

1. Write a `deno.json` with `"nodeModulesDir": "auto"` and the two entries of
   `TARGET_IMPORTS`.
2. Write a `package.json` with
   `{ "overrides": { "@effect/platform-node-shared": "<version>" } }`. Use the
   `EFFECT_VERSION` value as `<version>`.
3. Write `a.ts`. It imports `NodeFileSystem` from `@effect/platform-node` and
   `Effect` from `effect`.
4. Run `deno run --allow-read --allow-env --config deno.json a.ts`.
5. Delete the key `workspace.packageJson` from the new `deno.lock`. Save the file
   as `src/cli/target_lock.json`.
6. Run `deno fmt src/cli/target_lock.json`.

Only the `overrides` entry in `package.json` holds the shared package at the
target version. The same entry in `deno.json` does not.

## Application lock

The application harnesses copy `tests/application_lock.json` to `deno.lock` in
their temporary directory. They run `deno` with `--frozen`. A new release of
`@std/assert` or `@std/internal` then cannot change the gate.

A change to the configuration of a fixture in `fixtures/applications/` needs a
new lockfile. Without it, the harness fails with "The lockfile is out of date".
Generate the lockfile again in an empty temporary directory.

1. Copy `fixtures/applications/order-lifecycle/deno.json` to `deno.json`.
2. Write `a.ts`. It imports `Effect` from `effect` and `assertEquals` from
   `@std/assert`.
3. Run `deno cache a.ts`.
4. Save the new `deno.lock` as `tests/application_lock.json`.
5. Run `deno fmt tests/application_lock.json`.

## Release

The history shows this path for each version. It has no release tag.

1. List each breaking change under "Breaking changes" in "Unreleased" of
   `CHANGELOG.md`.
2. Commit all other changes. The working tree must be clean.
3. Run `deno task release X.Y.Z`. The version must rise above `version` in
   `deno.json`, and "Unreleased" must have entries. The task moves the entries
   under the heading `## X.Y.Z - YYYY-MM-DD` with the UTC date of today. It sets
   `version` in `deno.json`. It runs `deno task check`, which must exit 0. Then it
   runs `deno task coverage`, which must exit 0. When the check or the coverage
   run fails, the task restores both files and exits 1.
   `tests/docs_test.ts` fails when the newest versioned heading of
   `CHANGELOG.md` differs from `version`.
4. Commit with the subject `vX.Y.Z`. The task never commits. Never push: the
   maintainer pushes.

The pre-commit hook in `.githooks/` runs `deno lint` before each commit and stops when lint fails.
The lint configuration loads `jsr:@srdjan/light-fp-lint@0.8.2` from JSR.
Each clone activates the hooks once with `git config core.hooksPath .githooks`.

The hooks also complete a bare version commit.
If `version` changes and `CHANGELOG.md` has no matching heading, the pre-commit hook moves the entries of "Unreleased" under that heading.
The hook then stages `CHANGELOG.md`.

## Root lock

The key `lock` in `deno.json` freezes `deno.lock`. A task fails when an import
needs a change of the lockfile. To change a dependency on purpose, run
`deno install --frozen=false`. Then commit the new `deno.lock`.

## Format and lint scope

`deno fmt` skips `docs/`, `src/core/ir.ts`, `editors/vscode/node_modules/`, and
every `.eff` and `.effi` file. The file `ir.ts` keeps the layout of its
published copy. `tests/ir_site_slow_test.ts` compares the output of `site:ir`
with `typed-ir.ts` byte for byte, and checks that file alone.
`deno fmt` checks `fixtures/golden/`. `deno lint` skips `docs/` and
`fixtures/golden/`, because generated code keeps unused handler parameters. It
also skips `editors/vscode/`, which holds plain JavaScript. Both tools skip
`playground/dist/`, but `deno fmt` checks `playground/index.html` and
`playground/app.css`. The shared Deno exclusion keeps local `.claude/worktrees/`
copies out of root checks.
