# Repository Guidelines

This codebase is yours to maintain: how it's built is your call, and you'll keep building on it. What it is for and which features it gets follow [Feature Selection & Completion](#feature-selection--completion).

## Project Structure & Module Organization

The core library is in `src/core/`, the command-line tool in `src/cli/`, the host adapters that the command-line tool and the language server share in `src/host/`, and the language server in `src/lsp/`. The VS Code client is in `editors/vscode/`, the browser playground in `playground/`, and the task scripts in `scripts/`. Tests and test helpers are in `tests/`. Test inputs are in `fixtures/`. Design, rules, status, and live plans are in `docs/`. Finished plans live in git history. The project status and the application stopping rule are in `docs/status.md`. `docs/development.md` describes each directory and the fixture conventions. Solved problems are recorded in `docs/solutions/<category>/`, with YAML frontmatter (`module`, `problem_type`, `tags`). Shared terms are in `CONCEPTS.md`. Search both before you change a documented area.

## Build, Test, and Development Commands

`docs/development.md` lists the exact commands. Run `deno task check` from the repository root before each commit. It runs the format check, the lint, the type check, and all tests. Use Deno 2.9.8.

## Coding Style & Naming Conventions

Follow the formatter and linter selected for the implementation language, and commit their configuration. Use consistent indentation within each file and descriptive names that reflect each module's purpose. Name files and directories using one convention per language or toolchain. Avoid adding a style rule that the configured tools cannot check unless it is necessary for readability.

## Testing Guidelines

Write no unit test after you write code for product behavior. Each new feature and each bug fix gets a headless end-to-end scenario in `tests/e2e/`. Before you fix a bug, write a scenario that reproduces the bug, and confirm that it fails for that reason. A scenario starts a public surface as a separate process. Each external party is a digital twin, and files and SQLite stay real. Each scenario writes a receipt in `fixtures/e2e/` and asserts its main claim as a literal value. Only `deno task e2e:update` writes receipts. The existing tests stay; change one only when a change of behavior breaks it. Narrow fast tests remain required in three non-E2E cases: changes to the independent IR validator (`src/core/validate/`, `src/core/validate_project.ts`, which product entry points cannot load and `rules:unfired` checks in the fast suite), literal regressions for property-test failures, and killing non-equivalent survivors surfaced by `deno task mutate` when not registered `slow-only`. [docs/testing.md](docs/testing.md#end-to-end-scenarios) states the full rule.

Tests use `Deno.test` and `@std/assert`. A fast test runs in under one second. A test that starts a subprocess goes in a file named `*_slow_test.ts`. Error fixtures follow the marker convention in `docs/development.md`. A test imports a name of an entry point through that entry point. [docs/testing.md](docs/testing.md) describes the test layers, each oracle, the coverage floors, and the mutation register. After a change of logic, run `deno task mutate` on the module.

## Commit & Pull Request Guidelines

The history uses one commit for each complete unit of work on local `main`. Use a short, imperative subject that explains the change, and a body that gives the reason. Pull requests should summarize the purpose, list the commands used to verify the change, and link related issues when available. Include screenshots for visible interface changes, and call out any setup or configuration changes reviewers need to reproduce.

Each ledger or plan uses its own ID prefix. The registry is [docs/plans/README.md](docs/plans/README.md). Pick a new prefix, and add it to the registry.

When a plan is complete, the commit that completes it deletes the plan and its evidence and updates the registry; git history preserves finished plans.

## Agent Orchestration

Before a large task, the orchestrator writes an orchestration plan for subagents. A task is large when it changes more than three files, has two or more independent units, or needs a search across many files. The orchestrator does a smaller task directly, without subagents.

The strongest available model orchestrates. It writes the plan, dispatches each unit, reviews each result, and runs the verification commands. A cheaper model executes each self-contained unit. A strong reviewer model validates a plan only when the user asks. The model names for each tool are in the global instructions of that tool.

The plan names each unit, its model, its files, its acceptance check, and its turn budget. Each dispatch carries all the context that the executor needs, because the executor cannot see the conversation. When an executor reaches its turn budget, the executor stops and hands back its status and open items. The orchestrator then splits the unit. Each executor returns a short handback: the changed files, the check results, and the open issues. It does not return file contents or full logs.

The orchestrator does not accept an executor claim as evidence. It reviews the diff line by line and runs `deno task check`. For a small defect, the orchestrator fixes the defect directly. For a large defect, it returns the unit to the executor with the specific findings.

Each model request reads the full context again, so a long context costs more on every turn. Read a line range of a large file, not the whole file. Filter command output with `head`, `tail`, or `grep`, and show only failures. Start a new subagent or session for each independent unit. Do not extend one long session.

## Feature Selection & Completion

Follow the [stopping rule](docs/status.md#stopping-rule) in [docs/status.md](docs/status.md) when selecting gap work; that file holds the live policy, the application dispositions, and the open items. Keep application orchestration in `.eff`. Add gap features only for demonstrated application blockers after checking existing source compositions, except under the accepted categories below.

Exception, accepted 2026-10-24: a compiler or syntax change can make source more terse and elegant without an application blocker. It must keep source easy to read and keep contracts closed. Each export must keep its result type. Change accepted 2026-11-03: the compiler infers an export's failure set.

Change accepted 2026-11-04: a module with service headers infers an export's omitted `with` clause. Each service header bounds the module's external service dependencies. A written `with` clause remains an optional checked bound.

Change accepted 2026-11-10: a core data operation can be selected without an application blocker. Core data operations are integer arithmetic, text, arrays, tuples, nullable unions, and unary operators. The 2026-11-10 core data operations selection plan (in git history) lists the candidates. Implementation needs a user approval of each selection.

Exception, accepted 2026-10-27: Effektive hides the verbosity of Effect. Expose an Effect feature in source only when it carries user intent that the compiler cannot infer. Use every other Effect feature inside the transpiler only. Prefer to extend an existing source form over adding a builtin name. The candidate list is in [docs/status.md](docs/status.md#effect-4-features-to-surface-in-source).

Change accepted 2026-12-02: verification tooling for contract drift and replayability can be selected without an application blocker. The 2026-12-02 vibestack study (in git history) names these items (VB1 and VB2) and the decisions VBD1 to VBD6. Under VBD5 (law R), a method marked `idempotent` promises that a call that fails with a retried error, followed by a successful call with equal arguments, has the effect of one successful call.

The website and canonical spec are in the sibling repository `../effektive/public/`.
When a change affects source forms or project status, keep the website specification and its examples current.
Verify changed Effektive examples with the compiler. Run the site's strict checks for TypeScript panels.
Commit website edits separately in that repository.
