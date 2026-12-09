---
title: Services and the host boundary - Plan
type: refactor
date: 2026-12-08
---

# Services and the host boundary - Plan

## Status

Approved. The language owner decided on 2026-12-08 that `provide`, the service header `imports`, and `.effi` files go. On the same day, the owner chose option (a) for each of SHD1 to SHD6. Units SH1 to SH7 run on local `main`.

This plan replaces the 2026-12-08 removal plan (prefix RP), which is in git history at `dc4b20ee`. Two independent advisors, Fable and codex astra, wrote design proposals from one brief. Both reached the same core design. This plan combines them and resolves their differences. The proposals and their trial sources are in `~/.claude/scratch/eff-fable-design/` and `~/.claude/scratch/eff-astra-design/`. They are outside the repository and can be lost.

## The design

Source code states what it needs. The host states what to use.

| Rule | Statement |
| --- | --- |
| SH-R1 (one import form) | `import { names } from "./x.eff"` imports types, errors, values, and services. An import names things. It grants nothing. |
| SH-R2 (an export states its services) | An exported function lists the service methods that it can use in its `with` clause, as one-way row OWF08 requires. An omitted clause means none. Local and private functions infer their clause, as today. |
| SH-R3 (one file kind) | Services, errors, and types live in `.eff` files. A host handle is an operation record that a service method returns and `using` brackets. No `.effi` file, `provider`, `host:` registry, companion module, opaque type, or `borrow` remains. |
| SH-R4 (source implements, the host wires) | Source can implement a service with `layer` and bundle layers with `mergeLayers`. Source never supplies a service to a job. The host entry is the only composition root. It uses Effect's `Layer.provide` and `Effect.provide`. |
| SH-R5 (checked results) | Each service method call whose result contains a tagged record checks that result at run time. This applies to every implementation. |

One convention completes the design. An adapter does no timed work when its layer is built. It acquires on the first method call. The service workflow measurements below show why.

## Concepts for services and host code

| Today | After |
| --- | --- |
| `service` declaration | Kept |
| Ordinary import | Kept, the only import form |
| Service header `imports S from` | Removed |
| `with` clause with two inference rules (module with headers, module without headers) | Kept, with one rule |
| `.effi` interface file | Removed |
| `provider` declaration (`provides`, `fails`, `with`) | Removed |
| `host:` registry in `effektive.json` and the `host:` import specifier | Removed |
| Companion module `host.effi.ts` | Removed |
| `opaque type` and `borrow` parameters | Removed |
| `provide(layer, job)` and `provide(dependency, layer)` | Removed |
| `layer` and `mergeLayers` | Kept |
| `Layer<P, E, R>` type | Kept |
| Host entry wiring with `Effect.provide` | Kept, the only wiring place |
| Architecture rules (`allowServices`, `forbidServices`, `pure`) | Kept |
| Acquire method with `using` | Kept |

Fable counted 18 concepts today and 9 in its design without opaque types. Codex astra counted 15 today and 11 in its design. The counts use different groupings, and neither count measures learning effort.

## Before and after

Fable built every "after" source in this section with the current compiler. I reran its checks on 2026-12-08, and they gave the same results. Fable wrote whole-service clauses such as `with Users`. The `with` clauses below use the method lists that the checker reports, because 194 of 204 existing `with` lines name methods and one-way row OWF08 retires whole-service clauses.

### Example 1: a job that needs one service (`fixtures/examples/`)

Before, `users.eff`, `main.eff`, `host/providers.effi`, and `effektive.json`:

```
imports Users from "./users-service.eff"
import { Name, StoreUnavailable, User, UserId, UserMissing } from "./users-service.eff"

export const displayName = (id: UserId): Name ~>
  try {
    getUser(id).name
  } catch {
    UserMissing(error) => "Guest"
  }
```

```
import { displayName } from "./users.eff"
import { Name, StoreUnavailable } from "./users-service.eff"
import { UsersLive } from "host:providers"

export const main = (): Name ~>
  provide(UsersLive, displayName("u1"))
```

```
import { Users } from "../users-service.eff"
export provider UsersLive provides Users
```

```json
{ "host": { "providers": { "interface": "./host/providers.effi", "module": "./users-live.ts" } } }
```

After. `host/providers.effi` is deleted, and `effektive.json` is `{}`:

```
import { Name, StoreUnavailable, User, UserId, UserMissing, Users } from "./users-service.eff"

export const displayName = (id: UserId): Name with Users.find ~>
  try {
    getUser(id).name
  } catch {
    UserMissing(error) => "Guest"
  }
```

```
import { displayName } from "./users.eff"
import { Name, Users } from "./users-service.eff"

export const main = (): Name with Users.find ~> displayName("u1")
```

```ts
// host.ts
import { Effect } from "effect";
import { main } from "./main.ts";
import { UsersLive } from "./users-live.ts";

console.log(await Effect.runPromise(main().pipe(Effect.provide(UsersLive))));
```

The host prints `Ada`. A host entry without `Effect.provide(UsersLive)` fails `deno check` with TS2379.

### Example 2: a resource after validation (`fixtures/applications/service-workflow/`)

Before, `workflow.eff` and `host.effi`:

```
imports Catalog from "./contracts.eff"
imports Runtime from "host:store"
import { Request, Receipt, InvalidOrder, CatalogFailure, StoreFailure, Store } from "./contracts.eff"
import { StoreLive } from "host:store"

export const submit = (input: unknown): Receipt ~> {
    ...
        provide(StoreLive, retry(Store.save(order), { schedule: storageRetry }))
```

```
import { Store, StoreFailure } from "./contracts.eff"
export opaque type Backend
export service Runtime { database(): Backend fails StoreFailure }
export provider StoreLive provides Store fails StoreFailure with Runtime.database
```

After. `host.effi` is deleted, and `effektive.json` is `{}`:

```
import { Request, Receipt, InvalidOrder, CatalogFailure, StoreFailure, Catalog, Store } from "./contracts.eff"

export const submit = (input: unknown): Receipt with Catalog.price | Store.save ~> {
    ...
        retry(Store.save(order), { schedule: storageRetry })
```

`Runtime` and `Backend` name host details only, so they move into `adapter.ts`. The layer build does no I/O. The first `save` connects, and `Effect.cached` keeps the client:

```ts
export class Runtime extends Context.Service<Runtime, {
  readonly database: () => Effect.Effect<Backend, StoreFailure>;
}>()("host#Runtime") {}

export const StoreLive: Layer.Layer<Store, never, Runtime> = Layer
  .effect(Store)(Effect.gen(function* () {
    const runtime = yield* Runtime;
    const client = yield* Effect.cached(Effect.gen(function* () {
      const backend = yield* translate(runtime.database(), () =>
        new StoreFailure({ kind: "Permanent", stage: "provider" }));
      return yield* SqlClient.make({ /* unchanged */ }).pipe(Effect.provide(Reactivity.layer));
    }));
    return { save: (order: Order) => Effect.flatMap(client, (sql) => /* unchanged transaction */) };
  }));
```

```ts
// main.ts and runtime_test.ts
submit(request).pipe(Effect.provide(Layer.provideMerge(StoreLive, driver.layer)))
```

### Example 3: a layer that needs another layer (`fixtures/axiomatic-hexagonal/`)

Before, `storage.eff` and the host:

```
imports DbPool from "./ports.eff"

export const wireQuoteRepo = (pool: Layer<DbPool>): Layer<QuoteRepoPort> =>
  pool |> provide(QuoteRepoFromPool)
```

```ts
const QuoteRepoLive = wireQuoteRepo(DbPoolLive);
```

After. `wireQuoteRepo` is deleted, and the host composes the two layers:

```ts
import { QuoteRepoFromPool } from "./storage.ts";

const QuoteRepoLive = Layer.provide(QuoteRepoFromPool, DbPoolLive);
```

`quote.eff` loses three header lines, and each export writes its services:

```
import { AuditPort, InventoryPort, QuoteRepoPort } from "./ports.eff"

export const createQuote = (items: LineItem[]): Quote
  with InventoryPort.reserve | QuoteRepoPort.save | AuditPort.logQuote | Scope ~> {
```

The JSON report of `main.ts` is byte-equal to the report of the unchanged fixture.

### Example 4: source layers (`fixtures/applications/portable-publisher/publisher.eff`)

Before:

```
const applicationLive = mergeLayers(articleStoreLive, clockLive, lexicalLive)

export const publishArticle = (rawId: Text): PublishReceipt
  with Platform | ArticleJson | TextRules | Time ~>
  provide(applicationLive, publishArticleFeature(rawId))
```

After. Source exports the bundle, and the host runner provides it:

```
export const applicationLive: Layer<ArticleStore | Clock | Lexical, PlatformUnavailable, Platform | ArticleJson | TextRules | Time> =
  mergeLayers(articleStoreLive, clockLive, lexicalLive)

export const publishArticle = (rawId: Text): PublishReceipt
  with ArticleStore.load | ArticleStore.publish | Clock.now | Lexical.isBlank | Lexical.isWellFormed ~>
  publishArticleFeature(rawId)
```

```ts
// runner.ts: the composition root, source adapters over host drivers
const platform = Layer.mergeAll(/* unchanged host drivers */);
const dependencies = Layer.provideMerge(applicationLive, platform);
```

## Evidence

All runs used the current compiler and Effect 4.1.2 on 2026-12-08.

| Observation | Result | Source |
| --- | --- | --- |
| Workflow, host wiring, eager `StoreLive` | 14 of 18 runtime checks pass. `connect` moves before the catalog quote, and each of 7 invalid requests connects | Removal plan run, repeated by codex astra |
| Workflow, host wiring, lazy `StoreLive` | 18 of 18 runtime checks and 7 of 7 integration checks pass. No expected event list changed | Fable, rerun by me |
| Publisher | 45 of 45 checks pass, the same count as the unchanged fixture | Fable, rerun by me |
| Hexagonal tutorial without `wireQuoteRepo` | Report byte-equal to the unchanged fixture | Fable, rerun by me |
| Ordinary import of `Users`, call without `with` | `requirement-contract/001` | Fable and codex astra, rerun by me |
| Host entry that omits a service | TS2379 in `deno check` | Fable and codex astra, rerun by me |
| Host method with a wrong result type | TS2375 in `deno check` | Codex astra |
| Headers turned into ordinary imports in 9 projects | 15 new `requirement-contract/001` diagnostics in 10 modules. This is a lower bound: the checker reports a requirement only at its first export | My census |
| Opaque types in sources | 4 `.effi` files: 1 application and 3 test fixtures. `borrow` occurs in no `.eff` or `.effi` file | My search |

These parts are specified but not compiled: the call-site checks of SH-R5, the retirement diagnostics, and the removal of header inference.

## What changes

| Guarantee | Change |
| --- | --- |
| An import does not authorize a foreign operation (intent of OWD4) | Kept. The `with` clause of each export authorizes, so the check is per export, not per module |
| A module with headers infers the `with` clause of its exports | Removed. Each export that uses a service writes its clause. The count is at least 15 exports in the fixtures, plus the inline sources of tests |
| `host-boundary/001` checks a host module against its `.effi` declaration | Removed. The host's own `deno check` reports a missing service (TS2379) and a wrong method type (TS2375) |
| Source decides where a layer is built | Removed. The host decides. Acquisition timing becomes a property of the adapter. In the publisher, `Platform.acquire()` now runs before the identifier check. Its 45 checks do not observe this order |
| Source can replace an implementation inside one expression | Removed. A test supplies another layer in the host |
| `retry` checks the acquisition of a layer provided inside it | Removed with its subject. Method replayability checks stay |
| Source can catch a layer construction failure at the provision | Removed. In the lazy workflow adapter, the failure arrives through `Store.save` |
| Run-time checks of tagged host results | Moved from providers to service calls. Calls to driver layers, which have no check today, also get one. The cost needs measurement |
| `mergeLayers` rejects a service supplied twice | Kept in source. A host merge has no such check |
| Stopping rule and one-way row OWF10 (Layer composition) | Both need an amendment: the host wires implementations, and `.eff` keeps all control flow |

## Decisions

| Decision | Options | Recommendation |
| --- | --- | --- |
| SHD1 (core design) | (a) Accept rules SH-R1 to SH-R5. (b) Reject | (a). Both advisors reached it independently, and every migrated program passes its checks |
| SHD2 (who writes `with`) | (a) Exports only. Local and private functions infer (Fable). (b) Every module-level function (codex astra) | (a). Exports are the only entry from outside a module. Under (b) the publisher needed 5 more signatures |
| SHD3 (host types) | (a) Delete `opaque type` and `borrow`. (b) Keep opaque types through `import { T } from "./x.ts"` (codex astra). (c) Add `opaque type T from "./x.ts"` (Fable) | (a). No application needs them after the migration. Option (b) adds no syntax if a need appears later |
| SHD4 (result checks) | (a) Check each service call result that contains a tagged record. (b) Drop the run-time checks | (a). Measure the cost in unit SH1 before the provider wrapper goes |
| SHD5 (host type check) | (a) Each project's own task runs `deno check` on its host entry. (b) `effektive.json` lists host entries, and `build --tsc` checks them | (a). It adds no configuration |
| SHD6 (sibling site) | (a) Approve edits to the `effektive` examples, specification, and index page in unit SH6. (b) Do not approve | (a). Without it, `website_examples_slow_test` fails |

The owner chose (a) for each decision. Unit SH3 below replaces the service header part of the one-way plan unit OW4 (contracts and imports). The session that runs the one-way plan must not implement headers.

## Units

Sources migrate first, while the old forms still exist, so each step keeps the gate green. The turn budget is a limit on delegation, not an estimate.

Progress on 2026-12-08: SH1 is complete (`0c0982c9`). SH2 is complete for the five programs other than `fixtures/examples/` (`3be1ea7b`). Fifteen test files and three golden files use `fixtures/examples/` as the reference `.effi` project. So SH3, SH4, and SH5 each migrate `fixtures/examples/` for the form that they delete. The sibling site compiles its own copies of the programs, so SH3, SH4, and SH5 each land with their site edits. SH3 is complete (`62a6a358`, site `3afd8b6`). SH4 is complete (`f9203f42`, site `0a85b49`). The IR is version 13, and SH5 adds its IR removals to the same unreleased version. Source-level `provide(` occurs on 83 lines in 31 test files and 20 lines in 10 `.eff` fixtures. For SH5, `.effi` paths occur on 403 lines in 100 files, `provider` declarations on 55 lines, `opaque type` on 76 lines, and the `borrow` keyword on 75 lines.

Progress on 2026-12-09: SH5 is complete (`cb52b0fc`, site `8be3d17`). `deno task check` passed in the main tree with 4084 fast and 500 slow tests. SH5 also deleted the cleanup of old `x.effi.ts` outputs, because the project has no external users. Two property tests lost cases with the `.effi` seed programs: `type_laws` checks 13429 transitivity premises instead of 19846, and `parser_recovery` parses 67612 nodes instead of 147210. Open follow-ups: `watch --tsc` still rechecks when a hand-written `.ts` file changes, but no generated module imports one. `firstText` in `src/core/emit/emitted.ts` has a changed condition with no row in the survivor register. `runtime_semantics_property_slow_test` keeps two handle shapes that now equal `nestedNull`.

| Unit | Model | Files | Acceptance check | Turn budget |
| --- | --- | --- | --- | --- |
| SH1 (call-site checks) | Sonnet | `src/core/emit/decls.ts`, `src/core/emit/expr.ts`, `tests/emit_host_slow_test.ts` | `fixtures/emit/host-checks/host-wrong.ts` gives the same `TypeError` text through the call-site check. The cost table in `docs/status.md` gets a new measured row | 40 |
| SH2 (migrate programs) | Sonnet | The 5 applications, `fixtures/axiomatic-hexagonal/`, `fixtures/examples/`, and the end-to-end and emit fixtures that use headers, `provide`, or `.effi` | Each application test passes with unchanged expected events. Only the update command changes receipts | 60 |
| SH3 (one import form) | Sonnet | `src/core/parse.ts`, `src/core/resolve.ts`, `src/core/service_bounds.ts`, `src/core/check_project.ts`, `src/core/infer_contracts.ts`, tests with inline headers | `deno task check` passes. `imports` gives a diagnostic with a fix. `requirement-contract/001` offers a fix that writes the inferred method list | 50 |
| SH4 (delete `provide`) | Sonnet | `src/core/resolve.ts`, `src/core/check_builtins/layer.ts`, `src/core/ir.ts` (version 13), `src/core/lower.ts`, `src/core/validate/`, `src/core/emit/families/layer.ts`, `src/core/contract_origins.ts`, tests | `deno task check` passes. A `provide` call gives a diagnostic that names the host entry | 50 |
| SH5 (delete `.effi`) | Sonnet | `.effi` parse mode, `provider`, `opaque type`, `borrow`, the `host:` resolver, `src/core/project_config.ts`, the companion emission, `host-boundary/001`, tests | `deno task check` passes. A `.effi` path, a `host:` import, and a `host` configuration key each give a diagnostic | 60 |
| SH6 (docs and site) | Sonnet | `docs/language-rules.md`, both tutorials, `docs/architecture.md` (D10, Q10), `docs/status.md` (stopping rule), `CHANGELOG.md`, the one-way plan rows OWD4 and OWF10, and the sibling `effektive` files | `website_examples_slow_test` and `ir_site_slow_test` pass | 40 |
| SH7 (gate) | Opus | None | Line-by-line diff review. `deno task check` passes on a quiet machine | 10 |

## Risks

- `Effect.cached` keeps a failed first connection for the life of the layer. Each test builds a new layer, so no test covers a long-lived server layer.
- Concurrent first calls to a lazy adapter and interruption during `Runtime.database()` have no direct test.
- The call-site check also runs for source layers and can check one value at several boundaries. The cost needs measurement in SH1.
- The new `with` clauses are a migration cost for users. The count of 15 is a lower bound for the fixtures only.
- `ir.ts` is published to the site, so SH4, SH5, and SH6 land together with the site change.
