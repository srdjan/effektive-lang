# Development

## Commands

Run `deno task` from the repository root for the current commands.
Run `deno task check` before each commit.

After a logic change, commit before running directed mutation.
The mutation task uses committed `HEAD`.
Run coverage after directed mutation.
[Testing](testing.md) describes the checks and their limits.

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
deno test --allow-all tests/lsp_slow_test.ts
```

The 2026-11-05 codebase reset plan (in git history) records the required portable results.
Native Windows process behavior remains unverified.

## Layout

The [pipeline](architecture.md#pipeline) identifies who owns each compiler stage.
The [package exports](../deno.json) name the public TypeScript entry points.

The [ignore rules](../.gitignore) exclude generated TypeScript under `fixtures/`.
They make exceptions for hand-written drivers and golden outputs.
A new hand-written `.ts` fixture that no exception covers stays untracked without any message.
The tests then pass in the working copy and fail under `git archive`.
Use `git check-ignore` to confirm the rule that applies to a new fixture. Add an exception to `.gitignore`, or force the file with `git add -f`.

The canonical specification (`../effektive/public/effektive-spec.html`) and its examples live in the sibling website repository.
Update them when a change affects a source form or the project status.
Check the Effektive examples with the compiler.
Run the site's strict checks for TypeScript panels.
Commit website edits in the website repository.

## Error fixture convention

An error fixture is a file in `fixtures/errors/` or a project directory in
`fixtures/errors/`. Its name is `<category>-<topic>`, where the category is a
diagnostic category such as `syntax` or `module`.

A single file runs as a project with one module and an empty project file. A
file whose name starts with `syntax-` only goes through the parser.

A project directory holds its own `effektive.json` and the files of the case.
The test loads every `.eff` file of the directory as an entry.

A line that contains only `// error: <code>` marks one expected diagnostic. The
diagnostic span must start on the line directly below the marker. A diagnostic
code looks like `syntax/008`.

Several marker lines in a row all apply to the first line below the run. The
test compares the sorted list of file, line, and code. The case must produce
exactly the marked diagnostics and no others.

Some files cannot hold a marker comment, such as a removed `.effi` file or
`effektive.json`. A project directory lists the diagnostics of those files in
`markers.txt`, one `<file>:<line> <code>` entry on each line.

A missing token has an empty span. The span sits at the end of the last real
token. The marker goes above the incomplete line.

The files `fixtures/parse/recovery-*.eff` use the same markers. The files
`fixtures/parse/ok-*` and the files in `fixtures/examples/` must parse with no
diagnostics.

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
   `version` in `deno.json`. It runs
   `deno task check:static`, then `deno task coverage`, then
   `deno task test:browser`. Each task must exit 0.
   The coverage task runs the fast and slow suites once with coverage enabled.
   When one of these tasks fails, the release task restores `CHANGELOG.md`
   and `deno.json`. It exits 1.
4. Commit with the subject `vX.Y.Z`. The task never commits. Never push: the
   maintainer pushes.

A maintainer can also raise `version` in `deno.json` by hand. `tests/docs_test.ts`
accepts a version above the newest heading of `CHANGELOG.md` only when
"Unreleased" has entries. Then move the entries under a heading for that version.

`deno task check:static` runs the agent rules, format, lint, and type checks.
`deno task check` runs these checks before it runs the fast and slow suites.
`deno task check:agent-rules` runs `scripts/check_agent_rules.ts`.
It fails for a Deno version that the project does not support, and for a fast test file in `tests/e2e/`.
The lint configuration loads the plugin from its source in
`../light-fp-lint`. Clone https://github.com/srdjan/light-fp-lint beside this
repository. A worktree needs that sibling folder too.
`deno task lint` fails when a file has more reports of a rule than
`scripts/lint_baseline.json`. After a cleanup, run `deno task lint --write`.

## Root lock

The key `lock` in `deno.json` freezes `deno.lock`. A task fails when an import
needs a change of the lockfile. To change a dependency on purpose, run
`deno install --frozen=false`. Then commit the new `deno.lock`.

## Format and lint scope

`deno fmt` skips `docs/`, `src/core/ir.ts`, `editors/vscode/node_modules/`, and
every `.eff` file. The file `ir.ts` keeps the layout of its
published copy. `tests/ir_site_slow_test.ts` compares the output of `site:ir`
with `typed-ir.ts` byte for byte, and checks that file alone.
`deno fmt` checks `fixtures/golden/`. `deno lint` skips `docs/` and
`fixtures/golden/`, because generated code keeps unused handler parameters. It
also skips `editors/vscode/`, which holds plain JavaScript. Both tools skip
`playground/dist/`, but `deno fmt` checks `playground/index.html` and
`playground/app.css`. The shared Deno exclusion keeps local `.claude/worktrees/`
copies out of root checks.
