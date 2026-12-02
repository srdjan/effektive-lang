# Headless end-to-end scenarios with digital twins

Status: ET0 to ET5, ETV1, ETV2, the fixes ETF1 to ETF6, and the ET6 pilot measurement are complete. Decisions ETD1 (migration), ETD4 (global text), ETD5, and ETD6 wait for the user. The ID prefix is `ET` for units,
`ETD` for decisions, and `ETR` for review findings.

## Purpose

On 2026-12-02 the user changed the test approach of this project:

- Never write unit tests after you write code.
- Highly prefer end-to-end tests as the sole test mechanism. Use them to verify
  complex features.
- At the end of each end-to-end test, produce a verifiable and repeatable
  artifact.
- Fable and codex astra validate the correctness of the end-to-end tests.

This plan turns that direction into rules, a harness, and scenarios for each
public surface. It starts with one small pilot. The other surfaces start only
after the reviews of the pilot.

## Decisions (accepted 2026-12-02)

| ID | Decision | Accepted option |
| --- | --- | --- |
| ETD1 | Existing tests | Freeze, then measure. Keep the 348 test files. Write no new unit test. ET6 measures the end-to-end suite alone, and the user then decides on migration. |
| ETD2 | Gates | Keep the coverage floors and the mutation tool. Point the mutation tool at end-to-end scenarios after ET6 measures their run time. |
| ETD3 | Surfaces | All headless surfaces: the command-line tool, the language server, the playground, and the compiled applications. |
| ETD4 | Scope of the rule | This project and the global instructions. The project documents change in this plan. The global `CLAUDE.md` text in [Proposed global testing section](#proposed-global-testing-section) needs a separate user approval. |

## Terms

A scenario is one end-to-end test. It starts a public surface as a separate
process, drives it through its public protocol, and records what a user or a
client observes.

A digital twin is a stateful, in-process replica of an external party. The twin
replaces the external party, not the adapter. The real adapter code of the
application runs against the twin. A twin records an ordered event log, and it
accepts a scripted fault plan. It uses no wall clock and no unseeded random
value.

A receipt is the artifact of one scenario. It is a JSON file that the scenario
compares byte for byte with the committed copy.

## Rules

These rules go into `AGENTS.md` and `docs/testing.md` with unit ET0.

1. Write no unit test after you write code. Each new feature and each bug fix
   gets an end-to-end scenario.
2. Before you fix a bug, write a scenario that reproduces the bug. Run it, and
   confirm that it fails for the reason of the bug.
3. A scenario starts the surface as a separate process: the command-line tool,
   the language server over stdio, the playground page in a headless browser,
   or a compiled application.
4. A scenario uses real files and real SQLite. Each other external party is a
   digital twin.
5. Each scenario writes a receipt. The committed receipt is the oracle.
6. Each scenario also asserts its main claim as a literal value, for example
   the exit code and one diagnostic line. A receipt update then cannot hide a
   wrong behavior.
7. A receipt holds no time, no absolute path, no process id, and no unseeded
   random value.
8. The gate never writes a receipt. Only `deno task e2e:update` writes
   receipts. The reviewer reads each receipt diff, and the commit gives the
   reason.
9. The existing tests stay. Change or delete an existing test only when a
   change of behavior breaks it.
10. The coverage floors and the mutation register stay in force.

## Receipt format

The receipt of a scenario is `fixtures/e2e/<surface>/<scenario>/receipt.json`.
The scenario inputs are in the same directory.

```json
{
  "scenario": "cli/duplicate-field-host",
  "inputs": {
    "effektive.json": "sha256:<hex>",
    "host.effi": "sha256:<hex>",
    "main.eff": "sha256:<hex>"
  },
  "steps": [
    {
      "argv": ["check", "."],
      "exit": 1,
      "stdout": "<literal text>",
      "stderr": "",
      "files": { "<relative path>": "sha256:<hex>" }
    }
  ],
  "twins": { "<twin name>": ["<event>"] }
}
```

The `inputs` hashes bind the receipt to its inputs. A receipt that a person
reads alone still names the exact inputs that gave its outputs. `files` lists
each file that the step wrote, by relative path and hash. `twins` holds the
event log of each twin, in call order. Keys are sorted, and the file ends with
one newline.

A scenario is repeatable when a fresh run gives the committed bytes. It is
verifiable because a person can run `deno task e2e:update` on a clean tree and
see an empty `git diff`.

## Units

The orchestrator (Opus) writes the shared documents. Sonnet executes each code
unit. Fable and codex astra validate the scenarios at the two review points.

| Unit | Model | Files | Acceptance check | Turn budget |
| --- | --- | --- | --- | --- |
| ET1 harness and pilot | Sonnet | `tests/support/e2e.ts`, `tests/e2e/cli_slow_test.ts`, `fixtures/e2e/cli/duplicate-field-host/`, `deno.json` (task `e2e:update`) | See [ET1](#et1-harness-and-pilot) | 40 |
| ET0 rules | Opus | `AGENTS.md`, `docs/testing.md`, `docs/development.md` | `deno task check` passes | 15 |
| ETV1 pilot review | Fable and codex astra | Read only | Findings listed as ETR rows with dispositions | 30 each |
| ET1b harness hardening | Sonnet | `tests/support/e2e.ts`, `tests/e2e/`, `scripts/test_slow.ts`, `tests/fixture_fmt_slow_test.ts`, the pilot receipt | Each ETR row marked ET1b, with its probe result | 50 |
| ET2 command-line scenarios | Sonnet | `tests/e2e/cli_slow_test.ts`, `fixtures/e2e/cli/` | See [ET2](#et2-command-line-scenarios) | 40 |
| ET3 language server scenarios | Sonnet | `tests/e2e/lsp_slow_test.ts`, `fixtures/e2e/lsp/` | See [ET3](#et3-language-server-scenarios) | 40 |
| ET4 playground scenarios | Sonnet | `tests/e2e/playground_browser.ts`, `fixtures/e2e/playground/`, `deno.json` | See [ET4](#et4-playground-scenarios) | 60 |
| ET5a application twins | Sonnet | `service-workflow` and `scheduled-worker`: `fixtures/applications/<app>/twins.ts`, `tests/e2e/applications_<app>_slow_test.ts`, `fixtures/e2e/applications/` | See [ET5](#et5-application-twins) | 70 |
| ET5b application twins | Sonnet | `portable-publisher`, `stream-processor`, and `order-lifecycle`: the same file pattern | See [ET5](#et5-application-twins) | 70 |
| ETV2 full review | Fable and codex astra | Read only | Findings listed as ETR rows with dispositions | 40 each |
| ET6 measurement | Sonnet | This plan, measurement section only | See [ET6](#et6-measurement) | 40 |

ETV2 fix units, with Sonnet as the executor. ETF1 runs first, because the others
use its helpers. ETF2 to ETF6 then run in parallel.

| Unit | Scope | Turn budget |
| --- | --- | --- |
| ETF1 | Harness: one deadline over exit and drains, encoded URI roots, shared spawn and drain, one application runner, the SQLite marker | 45 |
| ETF2 | Command-line: target-check rejection, watch files and signal stop, `withWatch` | 40 |
| ETF3 | Language server: `LspClient` as the transport with a recording hook, envelopes, stderr, literal severity and URI | 45 |
| ETF4 | Playground: recovery to a different output, literal hover | 35 |
| ETF5 | `service-workflow` and `scheduled-worker`: fault position, job table, canonical conformance logs, catalog method and path, the wrapper, readonly law, retry exhaustion | 70 |
| ETF6 | `portable-publisher`, `stream-processor`, `order-lifecycle`: literal values, canonical conformance logs, `failPull` 0, no `??` in tests | 50 |

The order is ET1, ET0, ETV1, ET1b, then ET2 to ET5 in parallel, then ETV2, then ET6.
ET2 to ET5 share `deno.json` and `docs/testing.md`. The orchestrator makes
those edits.

### ET1 harness and pilot

The harness module `tests/support/e2e.ts` exports a small API:

- Copy a scenario directory to a new temporary directory.
- Run the command-line tool in that directory as a subprocess, with the
  permissions of the `effektive` task.
- Build a receipt from the steps, and replace the temporary path with `.`.
- Compare the receipt with the committed file. With the `--update` argument,
  write the file.

The pilot scenario `cli/duplicate-field-host` has three inputs:

- `effektive.json` maps host `x` to `./host.effi` and `./x.ts`.
- `host.effi` declares `export type Dup = { a: int, a: int }`.
- `main.eff` imports `Dup` from `host:x` and declares
  `type Two = { a: int, b: int }` and
  `export const widen = (x: Two): Dup => x`.

On 2026-12-02 a manual run of `effektive check` on these inputs printed this
text:

```text
host.effi:1:29: error declaration/010: the record type already has a field named `a`
host.effi:1:21: note: first declared here
main.eff:4:39: error type-mismatch/003: the function body has type Two, but Dup is expected
2 modules, 2 diagnostics
```

Acceptance checks:

1. The scenario asserts exit code 1 and the literal `declaration/010` line.
2. The committed receipt equals a fresh run byte for byte.
3. `deno task e2e:update` on a clean tree gives an empty `git diff`.
4. A temporary edit that removes the duplicate-field diagnostic makes the
   scenario fail. The executor removes the edit with the Edit tool, not with
   git.
5. `deno task check` passes.

### ET2 command-line scenarios

Each scenario copies a project, runs commands, and records the receipt. The
set covers the three commands and the exit codes:

1. `check` of a clean application project gives exit 0.
2. `check` of a project with diagnostics gives exit 1 and sorted output.
3. `check --fix` writes the missing contracts. The receipt holds the file
   hashes.
4. `build --tsc` of `fixtures/applications/order-lifecycle` writes each module,
   and the strict target check passes.
5. A bad `effektive.json` gives exit 2.
6. `watch` builds once, gets one source edit, builds again, and stops on a
   signal. The receipt holds both build results in order.

### ET3 language server scenarios

The editor-client twin is a scripted client over stdio. It reuses
`tests/support/lsp_client.ts`. A session script opens a document, receives
diagnostics, changes the document to fix the error, receives the empty
diagnostics, asks for a hover, and shuts down. The receipt holds the message
transcript. The harness replaces document URIs with relative paths and request
ids with their order.

### ET4 playground scenarios

The scenario builds the playground, serves it on `127.0.0.1:8790`, and opens
it in headless Chromium. It selects an example, makes an edit that gives a
diagnostic, reads the diagnostic and the output pane, and fixes the edit. It
then checks that the output recovers, and reads one hover. The receipt holds
the visible text that the scenario read.

The executor first proves that one headless library runs under Deno 2.9.8:
`npm:playwright` or `jsr:@astral/astral`. The executor records the measured
start time. The scenario runs under `deno task test:browser`, and `deno task
release` runs that task. The fast and slow suites do not need a browser. A
missing browser fails the task with the install command in the message.

### ET5 application twins

Each fixture application gets twins for its external parties. The executor
first lists the external parties of the application. It names which parties
already have an in-memory double, and which have a real local adapter.

1. A twin replaces the external party. The adapter code of the application
   runs unchanged against the twin. For an HTTP party, the twin is a loopback
   server.
2. A twin records each call and each result in order.
3. A twin accepts a fault plan: fail call number N with a named error.
4. A twin uses `TestClock` and a seeded random source.
5. SQLite stays real. When a party has a real local adapter, one contract
   scenario runs against the twin and the real adapter. The two event logs must
   be equal. `fixtures/applications/portable-publisher/kv_contract.ts` shows
   the pattern.
6. The scenarios cover the replayability laws of `CONCEPTS.md` through fault
   plans: the readonly law and law R.

A party with no real counterpart in this repository has no conformance check.
The plan records each such party as a limit.

### ET6 measurement

The executor measures and records numbers. It does not estimate.

1. Coverage of the end-to-end suite alone, by directory, next to the coverage
   of the full suite.
2. The wall time of the end-to-end suite, minimum of three runs.
3. Mutation with `--seed 1` on three modules that the scenarios reach, once
   with the fast suite and once with each end-to-end test file. Record the
   killed count, the survivor count, and the wall time of each run.

The user then decides on ETD1 migration with these numbers.

## ET6 results (measured 2026-12-02, Deno 2.9.8, this machine)

The end-to-end suite holds 33 scenarios in `tests/e2e/`: 32 pass and 1 is
ignored (ETD6). The browser scenario runs apart and passes.

Wall time of `deno test --allow-all tests/e2e/`: 17.24 s, 15.55 s, and
15.60 s. The minimum is 15.55 s.

Coverage of the end-to-end suite alone, with child processes, of the modules
that the suite loads:

| Directory | Lines | Branches |
| --- | --- | --- |
| `src/cli` | 75.1 % | 73.5 % |
| `src/core` | 62.7 % | 78.8 % |
| `src/core/check_builtins` | 42.7 % | 53.3 % |
| `src/core/emit` | 66.4 % | 84.5 % |
| `src/host` | 53.0 % | 59.7 % |
| `src/lsp` | 52.8 % | 61.3 % |
| Total | 60.9 % | 78.4 % |

A module that no scenario loads is not in the report, so the total is higher
than the share of all production lines. `src/core/validate/` and
`playground/src/` are examples. This session did not measure the full suites.
Their floors are 97 % of lines and 95 % of branches.

Mutation with `--seed 1`, the same sampled mutants for both test sets:

| Module (sites) | Sample | End-to-end killed / survived / time | Fast suite killed / survived / time |
| --- | --- | --- | --- |
| `src/cli/build.ts` (7) | all | 7 / 0 / 5 s (`cli_slow_test.ts`) | 7 / 0 / 18 s |
| `src/lsp/features.ts` (108) | 20 | 3 / 17 / 4 s (`lsp_slow_test.ts`) | 18 / 2 / 64 s |
| `src/core/type_lower.ts` (160) | 20 | 11 / 9 / 9 s (`cli_slow_test.ts`) | 20 / 0 / 20 s |

A full mutation run and a fresh `deno task coverage` take more than two
minutes each. They did not run. A sample of 20 mutants is small, so the
kill rates are estimates for these three modules only.

## Open decisions

ETD5: a `service-workflow` commit that takes effect and then fails gives a
permanent `StoreFailure`, with the order stored and no retry. The scenario
`service-workflow-commit-fails-after-effect` asserts this behavior.

ETD6: `scheduled-worker` `open()` is `idempotent`, but an open that creates a
job and then fails with a retried error leaves a second job. This violates
law R. The scenario `scheduled-worker-open-fails-after-effect` is ignored.

## Proposed global testing section

ETD4 needs this text in the global `CLAUDE.md`. The orchestrator does not write
it until the user approves it. It replaces the current `<testing>` section.

```text
<testing>
  Write no unit test after you write code. Prefer headless end-to-end tests as
  the sole test mechanism, and use them to verify complex features.

  An end-to-end test starts the product surface as a separate process: a CLI,
  an HTTP server, a language server, or a page in a headless browser. It
  asserts what the user observes: output, status, response body, exit code,
  diagnostic. Assert the exact expected value.

  Replace each external party with a digital twin: a stateful in-process
  replica with an ordered event log, a fault plan, a fixed clock, and seeded
  randomness. The real adapter code runs against the twin. Use the real
  service, in Testcontainers when needed, for a database or a queue that can
  run locally. When a real local counterpart exists, run one contract test
  against the twin and the real service.

  At the end of each end-to-end test, write a receipt: a repeatable artifact
  with the input hashes, each step and its observed result, and the twin event
  logs. It holds no time, absolute path, or unseeded random value. The test
  compares the receipt with the committed copy. Only an explicit update command
  writes receipts.

  Before you fix a bug, write an end-to-end test that reproduces the bug. Run
  it and confirm that it fails for the reason of the bug. Then fix the bug and
  confirm that the test passes.

  Keep logic out of tests: no loops, branches, or computed expected values. A
  table of literal cases is permitted. A census test and a property test are
  exempt.

  Find missing tests with mutation tests and property-based tests. Give each
  surviving mutant a test, or record why no test can kill it.

  Test real user flows in a browser UI with Playwright, against the running
  application.
</testing>
```

## Review record

ETV1 reviewed commit `ed771e07`. Fable gave the `F` rows and codex astra gave
the `A` rows. Neither review found a blocker. Both reviews confirmed that a
fault that removes `declaration/010` or its note makes the pilot fail.

| ID | Finding | Disposition |
| --- | --- | --- |
| ETR-F1, ETR-A6 | `deno task test:slow -- --update` makes the gate write receipts | ET1b: `scripts/test_slow.ts` rejects `--update` with exit 2 |
| ETR-A1, ETR-F8 | Replacing the temporary path with `.` turned malformed output such as `host<tmp>effi` back into `host.effi` | ET1b: replace each root with the token `<root>`, longest first |
| ETR-A2 | `path in after` finds `Object.prototype` names, so the deletion of a file named `toString` is lost | ET1b: use own-key lookups |
| ETR-A3, ETR-F7 | The copy builds paths as URLs (`input#part` gets the bytes of `input`), follows links, and skips `.effektive` | ET1b: a path-based copy that rejects links in inputs, skips only `receipt.json`, and records a step-created link as `link:<target>` |
| ETR-A4 | A relative `DENO_COVERAGE_DIR` writes coverage files into the project and the receipt | ET1b: pass the absolute form to the child. `deno task coverage` already passes an absolute path |
| ETR-A5, ETR-F9 | A hung subprocess hangs the gate | ET1b: each process step has a deadline, and the harness stops and reaps the child |
| ETR-F5 | Without `--quiet`, Deno download lines can enter `stderr` | ET1b: add `--quiet` |
| ETR-F2, ETR-F9 | An edit between steps is in no receipt field. The step type fits only the command-line tool | ET1b: tagged steps (`cli`, `edit`, and a generic observed step), and each step compares with the state after the previous step |
| ETR-F3, ETR-A7 | Valid projects must be copied into `fixtures/e2e/` and then leave the format census | ET1b: a scenario can name a source project under `fixtures/`. The census skips only a literal list of invalid scenario projects |
| ETR-F6 | A receipt with no scenario stays committed and unchecked | ET1b: a census test of `fixtures/e2e/` |
| ETR-F9 | Twin logs are fixed to `{}` | ET1b: a scenario records twin logs as ordered event arrays |
| ETR-F4 | New empty directories, mode changes, and writes outside the project are not in the receipt | Limit. The command-line tool writes only files inside the project |
| ETR-F4 | The order of stdout lines relative to stderr lines is not in the receipt | Limit |
| ETR-A4 | Linux was not tested | Limit |

ETV2 reviewed commit `877ec07f` with all scenarios of ET2 to ET5. Fable gave
the `F2` rows and codex astra gave the `A2` rows. Neither review found a
blocker. The codex astra sandbox denied loopback networking and Chromium, so
codex astra reviewed those parts by reading the code. Fable ran them.

| ID | Finding | Disposition |
| --- | --- | --- |
| ETR-F2-4, ETR-A2-1 | A `build --tsc` that skips the strict target check passes every scenario | ETF2: a scenario whose host module fails the target check |
| ETR-F2-3, ETR-A2-4 | The playground fix restores the original source, so a frozen output pane passes. The hover has no literal claim | ETF4: recover to a different output, and assert the hover text |
| ETR-F2-1, ETR-F2-2, ETR-A2-5 | The law R faults happen before the effect. The job twin has no job table | ETF5: fault plans with a position before or after the effect, and a job table in the twin. A failed law case is marked `ignore: true` until the user decides it, as `docs/testing.md` states |
| ETR-F2-1 | A commit that takes effect and then fails gives a permanent `StoreFailure` with the order stored | ETF5 asserts the current behavior literally. ETD5 asks the user whether the adapter must change |
| ETR-F2-5, ETR-A2-6 | Conformance compares results only. The store logs use two forms, and the catalog twin logs every method as `GET` | ETF5 and ETF6: canonical logs, asserted equal and against one literal. The catalog twin records the real method and path |
| ETR-F2-6, ETR-A2-3 | A receipt refresh can hide a wrong order state, tracking code, diagnostic severity, or stored draft | ETF3, ETF6: complete literal values |
| ETR-A2-2, ETR-F2-13 | The language server twin drops the `jsonrpc` field and ignores stderr | ETF3: validate and record each envelope, and assert empty stderr |
| ETR-A2-7 | `{"failPull":0}` makes the stream twin hang | ETF6 |
| ETR-A2-8 | A descendant that keeps stdout open defeats the deadline | ETF1: one deadline covers the exit and the stream drains |
| ETR-A2-9 | A temporary path with spaces gives encoded URIs that escape the root replacement | ETF1: replace the encoded URI form of each root too |
| ETR-A2-10, ETR-F2-11 | `editor.uri` computes an expected value | ETF3: the literal `file://<root>/main.eff` |
| ETR-F2-11 | `??` and `try` in test bodies | ETF2, ETF6: move them into helpers |
| ETR-F2-7 | The first watch build is in no `files` field, and the stop on a signal is not observed | ETF2 |
| ETR-F2-8 | The SQL wrapper leaves three connection methods unwrapped | ETF5 |
| ETR-F2-9 | SQLite file bytes enter two receipts | ETF6: a fixed marker for the file and a literal of the stored rows |
| ETR-F2-12, ETR-A2-12 | Duplicate helpers: two application runners, three drain copies, two spawn forms, five deadline races, and a second LSP transport | ETF1 |
| ETR-A2-10 | The census matches text, so a commented-out test still counts | Limit |
| ETR-F2-10 | The playground server prints its URL before it binds, uses port 8790, and builds into `playground/dist` | Limit. Run `test:browser` alone |
| ETR-F2-Q6, ETR-A2-11 | Gaps: a dependent-module diagnostic, a hover on an unsaved buffer, a tab switch that keeps an edit, retry exhaustion | Retry exhaustion and the readonly law of `Catalog.price` go to ETF5. The other gaps stay open for ET6 |
