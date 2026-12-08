---
title: Remove explicit provide - Plan
type: refactor
date: 2026-12-08
---

# Remove explicit `provide` - Plan

## Status

Proposal. The language owner has not decided RPD1 (direction). No compiler, fixture, or site file changes until RPD1 has an answer.

## Goal

Source code states the services that it needs. Source code does not supply them. The host entry point supplies every service with Effect's `Effect.provide` and `Layer.provide`.

## Evidence

All counts are from commit `e973c6be` on 2026-12-08.

| Item | Observed |
| --- | --- |
| `provide` calls in `.eff` files | 24 calls in 13 files: 2 applications, the hexagonal tutorial, examples, 3 end-to-end fixtures, 4 emit fixtures, and 1 parse fixture |
| `provider` declarations in `.effi` files | 13 declarations in 10 files |
| `provide(` lines in tests | 83 lines in 31 files under `tests/` |
| Sibling `effektive` repository | 3 example files, 4 lines in `effektive-spec.html` and `index.html`, and 1 solution note |
| Compiler parts | The builtin `provide` in `resolve.ts`, `provideCall` in `check_builtins/layer.ts`, the IR nodes `provide` and `provide-layer` (`ir.ts:202`, `ir.ts:230`, IR version 12), and the validator, emitter, lowering, and contract-origin cases |
| Rules that name `provide` | `retry` checks the acquisition of a provided layer (`docs/language-rules.md:114`). The service bound removes a provided service (`docs/language-rules.md:130`). Host provider results get run-time checks (`docs/language-rules.md:733`) |
| Accepted decisions that keep `provide` | One-way plan OWF10 (Layer composition) says "Retain". The stopping rule says "Application orchestration stays in `.eff`" (`docs/status.md:24`) |

The `provider` type kind in the checker also types `Layer` values. Removal keeps that type kind. Only the `.effi` declaration form and the two IR nodes go.

### Measurements

A probe with Effect 4.1.2 compared three placements of one layer that records `connect` when it is built.

| Placement | Valid request | Invalid request |
| --- | --- | --- |
| `provide` after validation (today's source form) | `validate`, `connect`, `save` | `validate` |
| `Effect.provide` at the host entry | `connect`, `validate`, `save` | `connect`, `validate` |
| Host entry, adapter connects on first `save` (cached) | `validate`, `connect`, `save` | `validate` |

The third row connected once for two saves. It used a fake store, not the SQL adapter.

A scratch copy of the service workflow application moved `StoreLive` to the host entry of `runtime_test.ts`. 14 of 18 runtime checks passed, including all retry and interruption checks. These 4 checks failed:

| Check | Expected events | Observed events |
| --- | --- | --- |
| returns a validated receipt | `quote:book`, `connect`, `lease:1`, ... | `connect`, `quote:book`, `lease:1`, ... |
| invalid requests fail before any service or provider is invoked | none | `connect` for each of the 7 requests |
| catalog rejection and invalid prices start no transaction | no `connect` | `connect` first |
| provider and lease failures remain permanent | `quote:book`, `connect` | `connect` first |

Before the edit to `runtime_test.ts`, TypeScript rejected two test sites that did not supply `Store`. So the host's type check catches a missing service after the removal.

The current compiler checks all four "after" sources below with 0 diagnostics.

## Decisions

| Decision | Options | Recommendation |
| --- | --- | --- |
| RPD1 (direction) | (a) Keep `provide`. (b) Remove `provide` and `.effi` providers. The host supplies all services. (c) Remove `provide`. The compiler supplies a visible provider or layer automatically. | (a). Removal deletes one builtin and two IR nodes. It adds no guarantee. It changes one application gate, and it moves service wiring out of `.eff`. |
| RPD2 (workflow lifetime, only for RPD1 b) | (a) Accept the new event order and update the 4 runtime checks and the README. (b) Change `StoreLive` to connect on the first `save` and cache the connection. | (b). The probe kept today's order. The SQL adapter version needs the 18 runtime checks. |
| RPD3 (host value checks, only for RPD1 b) | (a) Drop the run-time `Schema.is` checks of host provider results. (b) Check each service method result that contains a tagged record at the emitted call site. | (b). It keeps an enforced guarantee. Its cost for each call needs measurement against the `docs/status.md` table. |
| RPD4 (sibling site, only for RPD1 b) | (a) Approve edits to the `effektive` examples, specification, and index page in unit RP6 (docs and site). (b) Do not approve. | (a). Without it, `website_examples_slow_test` fails, and unit RP7 (gate) cannot pass. |

Option RPD1 c needs a rule for where the compiler inserts the provision. At the export boundary, the event order changes as in RPD1 b. At the innermost use, a provision inside `retry` builds the layer again on each attempt. An import would also change run-time behavior, and two visible providers for one service would need a new diagnostic.

## Before and after

### Example 1: a job that needs one service (`fixtures/examples/main.eff`)

Before:

```
import { displayName } from "./users.eff"
import { Name, StoreUnavailable } from "./users-service.eff"
import { UsersLive } from "host:providers"

export const main = (): Name ~>
  provide(UsersLive, displayName("u1"))
```

`host/providers.effi` declares `export provider UsersLive provides Users`. The emitted code is:

```ts
const UsersLive$host: Layer.Layer<Users> = UsersLive;

export const main = (): Effect.Effect<Name, StoreUnavailable> =>
  Effect.provide(Effect.suspend(() => displayName("u1")), UsersLive$host);
```

After (RPD1 b). The service header replaces the provider import, and `host/providers.effi` is deleted:

```
imports Users from "./users-service.eff"
import { displayName } from "./users.eff"
import { Name, StoreUnavailable } from "./users-service.eff"

export const main = (): Name ~> displayName("u1")
```

The emitted code, built by the current compiler:

```ts
export const main = (): Effect.Effect<Name, StoreUnavailable, Users> =>
  displayName("u1");
```

The host entry supplies the layer (not run):

```ts
await Effect.runPromise(main().pipe(Effect.provide(UsersLive)));
```

### Example 2: a provider after validation (`fixtures/applications/service-workflow/workflow.eff`)

Before:

```
imports Catalog from "./contracts.eff"
imports Runtime from "host:store"
import { Request, Receipt, InvalidOrder, CatalogFailure, StoreFailure, Store } from "./contracts.eff"
import { StoreLive } from "host:store"
...
        const order = { sku: request.sku, quantity: request.quantity, total: unitPrice * request.quantity }
        provide(StoreLive, retry(Store.save(order), { schedule: storageRetry }))
```

`submit` has the type `Effect<Receipt, ..., Catalog | Runtime>`. `StoreLive` connects only after validation and the catalog price.

After (RPD1 b):

```
imports Catalog from "./contracts.eff"
imports Store from "./contracts.eff"
import { Request, Receipt, InvalidOrder, CatalogFailure, StoreFailure } from "./contracts.eff"
...
        const order = { sku: request.sku, quantity: request.quantity, total: unitPrice * request.quantity }
        retry(Store.save(order), { schedule: storageRetry })
```

`submit` has the type `Effect<Receipt, ..., Catalog | Store>`. The runtime test supplies both layers:

```ts
submit(request).pipe(Effect.provide(StoreLive), Effect.provide(driver.layer))
```

With RPD2 a, this run gives the 4 failures in the measurements table. `Runtime` and `Backend` must move from `host.effi` into the adapter, because no source module imports `host:store` after the change.

### Example 3: source layers (`fixtures/applications/portable-publisher/publisher.eff`)

Before:

```
const applicationLive = mergeLayers(articleStoreLive, clockLive, lexicalLive)

export const publishArticle = (rawId: Text): PublishReceipt
  with Platform | ArticleJson | TextRules | Time ~>
  provide(applicationLive, publishArticleFeature(rawId))
```

After (RPD1 b). The source exports the merged layer, and the export states the services that the layer used to supply:

```
export const applicationLive: Layer<ArticleStore | Clock | Lexical, PlatformUnavailable, Platform | ArticleJson | TextRules | Time> =
  mergeLayers(articleStoreLive, clockLive, lexicalLive)

export const publishArticle = (rawId: Text): PublishReceipt
  with ArticleStore | Clock | Lexical ~>
  publishArticleFeature(rawId)
```

The host runner adds one provision (not run):

```ts
program.pipe(Effect.provide(applicationLive), Effect.provide(dependencies))
```

### Example 4: a layer that needs another layer (`fixtures/axiomatic-hexagonal/storage.eff`)

Before:

```
export const wireQuoteRepo = (
  pool: Layer<DbPool>,
): Layer<QuoteRepoPort> =>
  pool |> provide(QuoteRepoFromPool)
```

After (RPD1 b). `wireQuoteRepo` is deleted. The host composes the layers with the call that the emitter produced before (not run):

```ts
const QuoteRepoLive = Layer.provide(QuoteRepoFromPool, DbPoolLive);
```

### Example 5: automatic provision (RPD1 c, not built)

```
import { StoreLive } from "host:store"
...
        retry(Store.save(order), { schedule: storageRetry })
```

The import alone supplies `Store`. Nothing in the body shows where `StoreLive` connects or how often.

## What changes for each rule

| Rule | After RPD1 b |
| --- | --- |
| Requirement sets, service headers, and architecture rules | Kept. The sets grow by the services that `provide` removed. Each module needs a header for each such service |
| `retry` check of a provided layer's acquisition | Deleted. No source form provides a layer |
| Service bound discharge by `provide` | Deleted |
| `host-boundary/001` for a provider alias | Deleted. TypeScript checks the host entry instead, as the measurement shows |
| Run-time checks of host provider results | Deleted, or moved to call sites by RPD3 b |
| Control of acquisition time | Moves from source to the host entry and the adapters |
| Stopping rule and OWF10 | Both need an amendment: service wiring becomes host-owned |

## Units (only after RPD1 b)

Each unit lands on local `main` and keeps the gate green. Sources migrate first, while `provide` still exists, so each step is testable. The turn budget is a limit on delegation, not an estimate. Start after one-way unit OW3 (direct calls), because OW3 already removes the pipeline form `|> provide`.

| Unit | Model | Files | Acceptance check | Turn budget |
| --- | --- | --- | --- | --- |
| RP1 (baseline) | Opus | None | `deno task check` passes on clean `main`. Record the receipts and the 18 workflow runtime events | 10 |
| RP2 (lazy adapter, RPD2 b) | Sonnet | `fixtures/applications/service-workflow/adapter.ts` | The 18 workflow runtime checks pass with `provide` still in source | 30 |
| RP3 (migrate sources and hosts) | Sonnet | The 13 `.eff` files, their host entries, `.effi` files, golden outputs, and end-to-end receipts | Each application test passes. Receipts change only in emitted TypeScript, and the update command writes them | 60 |
| RP4 (call-site host checks, RPD3 b) | Sonnet | `src/core/emit/decls.ts`, `src/core/emit/expr.ts`, `tests/emit_host_slow_test.ts` | `fixtures/emit/host-checks/host-wrong.ts` gives the same `TypeError` text. Measure the cost for each call | 40 |
| RP5 (delete the builtin and the declaration form) | Sonnet | `resolve.ts`, `check_builtins/layer.ts`, `ir.ts` (version 13), `lower.ts`, `validate/`, `emit/families/layer.ts`, `contract_origins.ts`, `parse.ts`, `lex.ts`, `check_declarations.ts`, editor completion, and the 31 test files | `deno task check` passes. A `provide` call gives a specific diagnostic that names the host entry | 60 |
| RP6 (docs and site) | Sonnet | `docs/language-rules.md`, both tutorials, `docs/architecture.md` (D10, Q10), `docs/status.md` (stopping rule), `CHANGELOG.md`, the one-way plan row OWF10, and the sibling `effektive` files | `website_examples_slow_test` and `ir_site_slow_test` pass | 40 |
| RP7 (gate) | Opus | None | Line-by-line diff review. `deno task check` passes on a quiet machine | 10 |

## Risks

- The lazy adapter of RP2 creates the SQL client inside a cached effect. Its scope and interruption behavior have no test yet.
- Effect may memoize a layer across `Effect.provide` calls. The probe built the layer once for each run and did not test replay of one returned Effect.
- RP5 changes the public IR. `ir.ts` is published to the site, so RP5 and RP6 land together.
