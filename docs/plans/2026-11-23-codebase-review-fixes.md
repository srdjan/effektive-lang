# Codebase review fixes of 2026-11-23

Date: 2026-11-23. Base: `cab99808` (v0.16.1) on local `main`.
Prefixes: `CRF` (review findings), `CRU` (execution units).

## Scope

Executes Waves 0–3 of the full-codebase review without adding new language source forms (respecting the stopping rule in [docs/status.md](../status.md)):

- **Wave 0 (`CRU1`–`CRU4`):** Repair `HEAD` `v0.16.1` changelog & release hooks; fix parser/resolver reserved words and scope bugs (`while`/`void` in `NamePattern` & `RecordBinding`, D20 TypeScript type keywords `as`/`infer`/`keyof`/`readonly`/`unique`, multi-line `CtorPattern` / type-word `<` / `with`/`fails`, `using`/`finally` block scope); fix checker/builtin soundness (`if`/`match` `Block` ending in `const` at refined type, foreign `sealed` union record literal & `map`/`filter`/`fold`/`traverse` array bypass, `retrySchedule` contravariance, exported binding-annotated function `inferred` flag, forward `Schema` refs, `schemaIdentityCall` transparent alias, cycle blocking, catch-binding refinements, `contract_origins` uninvoked closure); fix emitter lifting (`setRef`, `updateRef`, `fold`, `closure`, `unfold`), `fold` evaluation order, checked-entry `fieldAdapter`, and `Duration / 0` + `$int` `-0`.
- **Wave 1 (`CRU5`–`CRU7`):** Fix `requirement_provenance.ts` service-bound bypasses (`SpreadField` collision, callback-taking builtins) and `Some(input)` false positive; close closed-unit boundaries (`isClosedUnit` unions, `checkedTypeFitsAt`, `Instant` match patterns); close all 10 checker–validator disagreements; harden the independent validator oracle (`match` exhaustiveness/reachability/domain, structural `same()`, `containsOpaque`, `hasIdentity`, `guardedDataGroups`, closure/function `borrows`, `written.result`, `"-0"` predicates, `log` fields, serialization depth/sources).
- **Wave 2 (`CRU8`–`CRU9`):** Fix `infer_inputs.ts` / `infer_contracts.ts` (optional field reads on aliased records, `RecordBinding`, `SpreadField`/`SpreadElement`, `!`/`??`/`try`/`using`, mixed-type arithmetic, subtype conflict resolution, exhaustive `SyntaxKind`); restore D12 `deno fmt --check` compliance for refined types, checked entries, and sensitive-field helpers; kill the 2 `hasSchemaMetadata` mutation survivors; repair documentation drift.
- **Wave 3 (`CRU10`–`CRU13`):** Fix exponential `assignable` blowup via memoization (checker & validator), incremental `db.ts` diagnostic grouping, `kindName` allocation, two-pointer `isSubset`, `$sort` Schwartzian transform; harden host adapters, CLI, and `parseDenoCheck`; fix LSP semantic tokens (`\r`), `FrameDecoder`, server timer/exit/send handling, URI canonicalization/config deletion, and completion edge cases; polish VS Code grammar/client, playground highlighter/app/replay/server, and scripts.

## Orchestration plan

Executors run on `flash` (cheaper model) with strict file ownership and no git commits; the orchestrator reviews every diff line-by-line, updates `CHANGELOG.md` and `fixtures/mutation/survivors.json` as needed, runs `deno task check` / `rules:unfired` / directed `mutate`, and commits each unit cleanly on `main`.

| Unit | Model | Files | Acceptance check | Turn budget |
| --- | --- | --- | --- | --- |
| `CRU1` | Orchestrator | `CHANGELOG.md`, `.githooks/*`, `scripts/version_hook.ts`, `tests/version_hook_slow_test.ts`, `docs/plans/README.md`, `docs/plans/2026-11-23-codebase-review-fixes.md` | `docs_test.ts` and `version_hook_slow_test.ts` pass; `deno task test` passes 100% | — |
| `CRU2` | `flash` | `src/core/parse.ts`, `src/core/resolve.ts`, `tests/review_frontend_test.ts` | `while`/`void` rejected in `NamePattern`, `while:` accepted in `RecordBinding`, `as`/`infer`/`keyof`/`readonly`/`unique` rejected by D20, multi-line `Some`/`Effect`/`with`/`fails` parse, `using`/`finally` share binder scope | 35 |
| `CRU3a` | `flash` | `src/core/check_expr.ts`, `src/core/check_builtins/collections.ts`, `src/core/check_builtins/effect.ts`, `src/core/check_builtins/data.ts`, `src/core/check_builtins/layer.ts`, `src/core/check_builtins/stream.ts`, `src/core/check_builtins/scope.ts`, `src/core/contract_origins.ts`, `tests/review_soundness_test.ts` | Refined `if`/`match` `Block` ending in `const` rejected; foreign `sealed` union record & `map`/`filter`/`fold`/`traverse` rejected; `retrySchedule` contravariant; catch bindings in refinements; `contract_origins` blames call not uninvoked closure; error guards present | 45 |
| `CRU3b` | `flash` | `src/core/check_declarations.ts`, `src/core/type_lower.ts`, `src/core/types.ts`, `src/core/check_builtins/schema.ts`, `src/core/check_project.ts`, `tests/review_declarations_test.ts` | Exported binding-annotated functions not misclassified as inferred; forward `Schema<Later, Int>` succeeds; `schema()` accepts transparent alias; all cyclic SCC members blocked | 40 |
| `CRU4` | `flash` | `src/core/emit/expr.ts`, `src/core/emit/decls.ts`, `src/core/emit/families/stream.ts`, `src/core/emit/helper_declarations.ts`, `src/core/check_builtins/stream.ts`, `tests/review_emit_test.ts`, `tests/review_emit_slow_test.ts` | Lifting works in `setRef`, `updateRef`, `fold` init/cb, `closure`, `unfold` under strict `--tsc`; `fold` runs `init` before `step`; checked entry `{ toString?: Text }` accepts `{}`; `Duration / 0` throws `"division by zero"` and `$int` normalizes `-0` | 45 |
| `CRU5` | `flash` | `src/core/requirement_provenance.ts`, `tests/review_provenance_test.ts` | `SpreadField` collision and `map`/`fold`/builtin callback bypasses report `requirement-contract/002`; `Some(input)` produces no false positive | 35 |
| `CRU6` | `flash` | `src/core/check_builtins/data.ts`, `src/core/check_expr.ts`, `src/core/check_refinements.ts`, `src/core/patterns.ts`, `src/core/check_patterns.ts`, `src/core/lower.ts`, `src/core/validate/refinements.ts`, `src/core/validate/expr.ts`, `src/core/validate/typing.ts`, `src/core/validate/import_checks.ts`, `src/core/validate/families/*.ts`, `tests/review_parity_test.ts` | Closed-unit unions, checked-entry `Duration`, and `Instant` match patterns rejected; shorthand `{ x }` proves refinements; all 10 checker–validator disagreements pass check+lower+validate cleanly | 55 |
| `CRU7` | `flash` | `src/core/validate/expr.ts`, `src/core/validate/typing.ts`, `src/core/validate/declaration_checks.ts`, `src/core/validate/type_checks.ts`, `src/core/validate/recursion_checks.ts`, `src/core/validate/predicates.ts`, `src/core/validate/serialization.ts`, `src/core/validate/families/effect.ts`, `tests/review_validator_oracle_test.ts` | Forged non-exhaustive/empty/duplicate `match`, swapped-field `same()`, opaque fields, bad `hasIdentity`/`opaque: false`, nominal `guardedDataGroups`, closure/fn `borrows`, `written.result`, `"-0"` predicate, non-record `log`, and deep/unsorted serialization all rejected; `rules:unfired` = 0 | 55 |
| `CRU8` | `flash` | `src/core/infer_inputs.ts`, `src/core/infer_contracts.ts`, `tests/review_infer_inputs_test.ts` | Optional field read on aliased record, `const { a } = x`, `[...xs, 1]`, `{ ...r, a: 1 }`, `!x`, `o ?? d`, `d * n`, and compatible subtype demands all infer cleanly; exhaustive `SyntaxKind` dispatch | 45 |
| `CRU9` | `flash` | `src/core/emit/decls.ts`, `src/core/emit/fields.ts`, `tests/emit_types_mutation_test.ts`, `tests/emit_slow_test.ts`, `tests/vscode_client_test.ts`, `docs/status.md`, `docs/development.md`, `docs/language-rules.md`, `docs/api.md` | Refined types, checked entries, and sensitive-field helpers pass `deno fmt --check`; both `hasSchemaMetadata` survivors killed; all 7 doc-drift entries repaired | 40 |
| `CRU10` | `flash` | `src/core/types.ts`, `src/core/validate/typing.ts`, `src/core/db.ts`, `src/core/syntax.ts`, `src/core/emit/helper_declarations.ts`, `tests/review_perf_test.ts` | Depth-15 `Schema` and depth-30 `Ref` `assignable` complete in milliseconds; `db.ts` pre-groups diagnostics; `kindName` hoisted; two-pointer `isSubset`; `$sort` evaluates `key` once per element | 40 |
| `CRU11` | `flash` | `src/host/save_round.ts`, `src/host/deno_io.ts`, `src/host/workspace.ts`, `src/host/log.ts`, `src/cli/main.ts`, `src/cli/tsc.ts`, `src/core/emit/tsc.ts`, `tests/review_host_cli_test.ts` | `.eff`↔`.effi` removes stale `.ts`; atomic `writeText`; symlink dir shadowing & `PermissionDenied` fixed; `FsWatcher` cleanup & poll dedupe; empty `--tsc` exits 0; Windows `file:///C:/` & `\u2028`/`\u2029` parsed; `prepareLogFolder` throttled | 45 |
| `CRU12` | `flash` | `src/lsp/features.ts`, `src/lsp/jsonrpc.ts`, `src/lsp/server.ts`, `src/lsp/projects.ts`, `src/lsp/generated_texts.ts`, `src/core/editor_completion.ts`, `tests/review_lsp_editor_test.ts` | Lone-`\r` semantic tokens split per line; chunked `FrameDecoder` & duplicate `Content-Length` rejected; server send/exit/flush timers fixed; URI canonicalization & config delete handled; completion edge cases fixed | 45 |
| `CRU13` | `flash` | `editors/vscode/syntaxes/effektive.tmLanguage.json`, `editors/vscode/extension.js`, `playground/src/highlight.ts`, `playground/src/app.ts`, `playground/src/replay.ts`, `playground/serve.ts`, `playground/log_endpoint.ts`, `scripts/mutate.ts`, `scripts/package.ts`, `scripts/rules_unfired.ts`, `scripts/release.ts`, `bench/lsp_client.ts`, `tests/vscode_client_test.ts`, `tests/review_tooling_test.ts` | All VS Code, playground, script, and bench reliability fixes verified by fast tests | 45 |
| `CRU14` | Orchestrator | `docs/archive/plans/2026-11-23-codebase-review-fixes.md`, `docs/plans/README.md`, `fixtures/mutation/survivors.json` | Full `deno task check`, `rules:unfired`, directed `mutate`, `coverage`, and `behavior:compare` verified; plan archived | — |

## Execution log

| Unit | Commit | Verification |
| --- | --- | --- |
| `CRU1` | `76536e29` | `fmt`, `lint`, `check`, `test` (3461/0), `version_hook_slow_test` (7/0), `rules:unfired` (0) |
| `CRU2` | `e5159852` | `fmt`, `lint`, `check`, `test` (3469/0), `target_names_slow_test`, directed `mutate` (0/0) |
| `CRU3a` | `23f16eb3` | `fmt`, `lint`, `check`, `test` (3477/0), directed `mutate` (0/0) |
| `CRU3b` | `51c5f8e7` | `fmt`, `lint`, `check`, `test` (3486/0), directed `mutate` (23/23 killed, 0 stale); B11 kept as intentional checked-entry design from `1feb74ae` |
| `CRU4` | `b5a4ddfa` | `fmt`, `lint`, `check`, `test` (3494/0), `emit_slow_test` + `review_emit_slow_test` (11/11); B6.4 unannotated `fold` validator parity deferred to `CRU6` |
| `CRU5` | `3835b215` | `fmt`, `lint`, `check`, `test` (3502/0), `mutate` (0 stale) |
| `CRU6` | `26eed33f` | `fmt`, `lint`, `check`, `test` (3521/0), `rules:unfired` (0), `mutate` (0 stale) |
| `CRU7` | `ce4faae1` | `fmt`, `lint`, `check`, `test` (3536/0), `rules:unfired` (0), `mutate` (0 stale) |
| `CRU8` | `e416cc1c` | `fmt`, `lint`, `check`, `test` (3544/0); unary `!` kept non-inferring per `tests/inferred_inputs_test.ts:114` |
| `CRU9` | pending | |
| `CRU10` | pending | |
| `CRU11` | pending | |
| `CRU12` | pending | |
| `CRU13` | pending | |
| `CRU14` | pending | |
