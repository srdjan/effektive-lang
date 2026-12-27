# Project status

This file is the one place for the current project status. It holds the
application stopping rule, the application dispositions, the language and
compiler state, the remaining and deferred gaps, and the open items. Other
documents link here and do not restate these facts. Historical plans and
evidence are preserved in git history.

The compiler target and application fixtures pin Effect 4.1.2. The dependency update adds no source form.

The 2026-12-13 tooling update fixes stale diagnostics for indirect ambient
effects. It also simplifies workspace scans, editor saves, playground updates,
and release checks. It adds no source form and keeps IR version 17.
The local check passed 4,203 fast tests and 546 slow tests. All three Chromium
scenarios passed. Coverage was 97.37% for lines, 95.54% for branches, and
99.67% for functions. The targeted pruning check killed both sampled mutants.
See [testing](testing.md) for the scope of the checks.

The completed 2026-11-05 local reset (in git history) repaired workspace snapshots, composite input provenance, coverage ownership, and portable project discovery.
Local public API, process, coverage, mutation, behavior, installation, and browser checks pass.
The optional editor-action refactor was rejected after measurement.
Native Windows behavior remains unverified outside the reset's accepted scope.
The reset added no source form and did not change the application stopping rule.

## Stopping rule

The accepted application stopping rule (originally recorded in the 2026-10-19
application acceptance rule plan, now retired to git history) bounds gap work.
Gap features stop when three complete applications compile with precise
contracts and pass failure, cancellation, and cleanup checks: a service
workflow, a scheduled worker, and a stream processor. The host wires
implementations, and `.eff` keeps all control flow. Application orchestration
stays in `.eff`. Typed host adapters supply drivers, and the host entry supplies
layers with `Effect.provide`, without concealing missing orchestration (amended
by the services plan, SH6).

All three application gates pass with existing language forms. The order
lifecycle application is a witness for types with identity and tagged records,
and the portable publisher is an exploratory witness; both pass.

Because the three application gates are satisfied, automatic API parity
additions stop. Select a new gap feature only for a demonstrated application
blocker (after checking existing source compositions and recording a minimal
witness) or under an accepted target below.
Gap item 9 (broader package interoperability) remains deferred.
Release acceptance covers editor behavior, packaging, performance, and external integration.

- A terser source form can qualify if it keeps source readable and contracts closed.
  Each export must keep its result type.
- Expose Effect in source only when the compiler cannot infer the user intent.
  Prefer to extend an existing form before adding a builtin.
  The [candidate list](#effect-4-features-to-surface-in-source) names the features.
- Core data operations can qualify. Each selection needs user approval.
  The scope is integer arithmetic, text, arrays, tuples, Option/wire nullability, and unary operators.
- Contract drift and replayability checks can qualify.
  The 2026-12-02 vibestack study records this decision.
  The user selected the `~>` effect arrow under this target on 2026-12-07.
  [Effect arrow](../CONCEPTS.md#effect-arrow) states the rule.
  A marker on each effectful call stays out of source. The editor marks those calls.
  [Replayability](../CONCEPTS.md#replayability) states the law for `idempotent` methods.

## Application dispositions

Each application uses existing Effektive forms. No compiler, IR, builtin, or
syntax change was selected for any of them. The original deterministic drivers
record calls in memory. A separate service-workflow acceptance driver uses
loopback HTTP and file-backed SQLite; [integration evidence](integration.md)
records its narrower guarantees. The fixture README of each application gives
the build and run commands.

| Application                                                             | Gate result                                                                                                                                                                                                                                                                | Limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Service workflow](../fixtures/applications/service-workflow/README.md) | Passes with an atomic SQL adapter layer and eighteen compiled runtime cases. Source owns validation, catalog use, retry selection, and the exported contract. The adapter owns one atomic save and its connection lifecycle.                                            | Separate [HTTP/SQLite checks](integration.md) cover local persistence, rollback, cancellation and cleanup. Source-authored transaction callbacks, idempotency and exactly-once submission remain outside the witness. Law R is checked for the in-memory double of `Store.save`, not for SQLite. An ambiguous commit stays Permanent, because a retry could duplicate a committed write. The simulated COMMIT error proves no retry, not real ambiguous-commit behavior. Historical witness plan (2026-10-19) in git history. |
| [Scheduled worker](../fixtures/applications/scheduled-worker/README.md) | Passes with thirteen compiled runtime cases. A source-authored concrete policy owns repetition, transient retry, and resource release. The runtime entry point owns whole-worker interruption.                                                                                  | General opaque Schedule consumers remain an API gap. The native reference comparison covers the selected fixed policy, timing, and results only. A future application that needs opaque policies, richer scheduling, or an in-source shutdown protocol must supply its own blocker witness. Historical witness plan (2026-10-19) in git history.                                                                                                   |
| [Stream processor](../fixtures/applications/stream-processor/README.md) | Passes with ordered concurrent mapping, backpressure, selective fallback, and thirteen compiled runtime cases. Source owns the whole pipeline and the session lifetime.                                                                                                    | The application promises no rollback, no exactly-once delivery, no recovery of arbitrary mixed causes, and no global memory bound from one queue capacity. Native `catchTags` can hide an accompanying defect. Historical witness plan (2026-10-19) in git history.                                                                                                                                                                                |
| [Order lifecycle](../fixtures/applications/order-lifecycle/README.md)   | A witness for types with identity and tagged records, not a gate application. Passes with eleven compiled runtime cases. Four tagged record states cross a module boundary. A `match` by name covers each state. A recursive pricing rule tree uses a tagged record, and its `Percent` rule rounds with `round`. Decoding keeps the module-qualified `_tag`. | The application has no service, no driver, and no concurrency. The percent rule is `round(base * Cents(p.percent) / 100)`, and `round` rounds half away from zero. Historical witness plan (2026-10-23 nominal examples, written before the type identity plan) in git history.                                                                                                                                                                                                                                                                                                              |
| [Portable publisher](../fixtures/applications/portable-publisher/README.md) | An exploratory portability witness, not a gate application. Source owns publication, conflict policy, grants, and serial batching. Memory and SQLite pass one shared KV suite. | The checks cover local storage in one process, finite batch completion, interruption, and cleanup. A committed write with a simulated lost acknowledgement returns uncertainty without retry. No crash recovery, exactly-once delivery, or HTTP admission protocol is promised. Historical portable-applications plan and gap assessment (2026-10-23) in git history. |

## Language and compiler state

Each row gives the state of one area, with one link to its rule.

| Area | State | Rule |
| --- | --- | --- |
| Compiler structure | The package has three entry points: the whole API, the frontend, and the TypeScript backend. The IR has version 17, and the validator rejects other wire versions without conversion. See [the structure and IR versions](#compiler-structure). | [architecture.md](architecture.md) |
| Concise source forms | An exhaustive `match` handles absence fallback. Explicit `using` and `finally` expressions lower to existing IR operations. All five application witnesses pass independent validation, strict target checks, and their runtime checks. | [Concise source forms](language-rules.md#concise-source-forms) |
| Function contracts | Every export writes its result type and infers its failure set. Each export lists the service methods that it uses in its `with` clause, and an omitted clause means none. An import grants no service method. A written `fails` clause is an optional checked upper bound. Local and private functions infer every omitted clause. An export with a checked input infers `SchemaError`. A new inferred failure can reach host TypeScript without a diagnostic. A written `fails` clause guards against this drift. Editor hints show inferred sets. Editor actions can write an inferred failure clause and extend a written closed bound. Contract diagnostics name each node that introduces a missing entry. | [Inferred contracts](language-rules.md#expressions-modes-and-contracts) |
| Type identity | A `type` declaration has identity by name. The `nominal` declaration word, the `data` declaration, and `Brand<T>` are deleted. The editor, the TextMate grammar, and the playground highlighter do not know the word `nominal`. The website and the canonical specification describe type identity from draft 0.64. | [Declarations and types](language-rules.md#declarations-and-types) |
| Services and the host boundary | Services, types, and errors live in `.eff` files. A host layer is TypeScript that imports the generated modules, and the host entry supplies layers with `Effect.provide`. Local `sealed` types emit zero-cost phantom `unique symbol` brands and disable `.make`, so type-checked foreign TypeScript cannot pass a raw value. An object spread of a sealed record is an exception. [Pass values from TypeScript](installation.md#pass-values-from-typescript) gives the checks of each boundary. Each emitted service call with a checkable data result (or stream of data) checks that result at run time, checks source-declared `fails` errors via `Effect.mapError`, and deep-clones/freezes container values via `$freeze` so retained host aliases cannot mutate validated data. Unsound host values fail loudly as `TypeError` defects. `effektive check --audit-host` statically audits hand-written host TypeScript files for FFI escapes (`as any`, `as never`, `as unknown as`, non-`.tsx` `<any>`/`<never>`, and `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`). The table below gives the historical measured cost of the original tagged-record checks. | [Emission](language-rules.md#emission) |
| Portable extensions | Sealed types, pure function types, and optional import rules are complete. The sibling website has paired source and TypeScript panels and a runnable project for all three controls. These changes do not expand the three-application stopping rule. Named platforms continue to use existing services and Layers. | [Declarations and types](language-rules.md#declarations-and-types) |
| Inferred inputs and refinements | The compiler infers closed input requirements. It proves refinements on types with identity, and the builtin and operator preconditions. Generics and abstract predicates remain deferred. See [the supported cases](#inferred-inputs-and-refinements). | [Inferred inputs and refinements](language-rules.md#inferred-inputs-and-refinements) |
| Test strength | `deno task coverage` enforces floors of 97% lines, 95% branches, and 99% functions over production modules from both suites. The ownership manifest lists the exceptions, and every other production module needs a complete LCOV record. `effektive test [root] [--seed <N>] [--samples <N>] [--paths] [--emit <path>] [--json]` synthesizes and runs a standalone offline Effect 4.1.2 replay harness (`TestClock`, `Random.withSeed`, `Arbitrary.schema` with tight IR `where` bounds, and seeded `readonly`-memoized service stubs) verifying zero defects, closed `fails` tags, `Schema.is` conformance, and bit-for-bit deterministic replay. `--paths` also runs each declared failure of each required service method, and decoded inputs for an `unknown` parameter. The historical sample at seed 20261031 covered 1,364 sites: 1,338 kills, 25 registered survivors, and one timeout. That sample does not establish current mutation acceptance. The 2026-11-05 codebase reset plan (in git history) records its directed runs and dispositions. The two `hasSchemaMetadata` (`src/core/emit/types.ts`) survivors found on 2026-11-09 are now covered by `tests/emit_test.ts`. | [testing.md](testing.md) |
| Emitted layout | `tests/emit_slow_test.ts` checks that `deno fmt` keeps the emitted forms, refined types, checked entries, and sensitive-field helpers unchanged, as design record D12 requires. A long type argument of `Option.some<...>(...)` (PH23) and a binding name longer than the line (PH24) now lay out like `deno fmt`. A binding value breaks before `.some<` when only `Option` fits beside the `=` (F67), like `deno fmt`. A tuple type argument that fits with its `=` stays on one line (F68), like `deno fmt`. A result type that is a function type with parameters or a long record (N2 of the 2026-11-10 completeness review) is now a fixed point of `deno fmt` in 516 generated cases, with names of 5 to 90 characters. A scan on 2026-11-29 found that `deno fmt` changes 27 of 80 emitted fixture modules. Findings F34 to F68 in the 2026-11-28 property batches plan (in git history) record these shapes. F34, F35, F36, F37, F38, F39, F40, F41, F42, F43, F44, F45, F46, F47, F48, F49, F50, F51, F52, F54, F55, F56, F57, F58, F59, F60, F61, F62, F63, F64, F65, F66, F67, and F68 are fixed. `deno fmt` now keeps each emitted fixture module unchanged. | [architecture.md](architecture.md#decision-record) |

The table gives the measured cost of service call checks on emitted code, with an in-memory host. The
machine was an Apple M5 Max with 18 logical cores, Deno 2.9.8, and Effect 4.1.2. The load averages were
5.21, 10.04, and 19.02 before run 1, and 4.96, 9.91, and 18.92 before run 2. Each cell gives run 1 and
run 2. Each run is one `deno bench` pass. The cost in an application with real I/O is not measured. The
last row comes from an earlier run on an Apple M4 Pro with Deno 2.9.8 and Effect 4.0.5.

| Case                              | Without check    | With check       | Added cost                                |
| --------------------------------- | ---------------- | ---------------- | ----------------------------------------- |
| One call, one data result         | 0.79 us, 0.78 us | 0.83 us, 0.83 us | 0.04 us, 0.05 us                          |
| 100 calls                         | 9.5 us, 9.5 us   | 16.4 us, 16.5 us | about 0.069 us and 0.070 us for each call |
| One call, one array of 100 values | 0.76 us, 0.78 us | 8.0 us, 7.9 us   | 7.2 us, 7.1 us                            |
| One call, a stream of 1000 values | 8.5 us, 8.7 us   | 89.7 us, 86.2 us | about 0.08 us for each element            |
| The extra arm test of one `match` | -                | -                | about 0.27 ns                             |

### Compiler structure

The package has three entry points: the whole API, the frontend, and the TypeScript backend. `TypeScriptOutputs` owns lazy generated output, so source hover does not lower or emit. Each revision retains separate type definitions over shared interned storage. So later edits cannot change earlier lazy lowering or editor queries.

The IR has version 17, and the validator rejects other wire versions without conversion. The first change of the IR wire form in a release cycle raises the version once. Later changes in the same cycle keep it. The validator is a test oracle: no entry point exports it, and no product path runs it.

The table gives the history of the IR versions.

| IR version | Draft or wave | Changes |
| --- | --- | --- |
| 11 | Draft 0.81 | Adds contextual `readonly` and `idempotent` replayability modifiers on `service` methods, and fail-closed `retry` safety checking (`requirement-contract/003`). |
| 12 | Draft 0.82, Documented Defaults (`DD0` to `DD5`) | Unifies `map`. Makes `using` auto-scoped, which removes `withScope` and the IR node `with-scope`. Makes `defer`, `retry`, `timeout`, `repeat`, `uninterruptible`, `provide`, and `layer` thunkless, with implicit suspension in `scoped`, `forkScoped`, `all`, and `race`. Runs `race` directly in effect mode. Adds N-ary `mergeLayers`, 1-arg `schemaDecode`/`schemaEncode`, omitted `else` guards, `{ ... }` record bodies, and primary `{ ... }` blocks. |
| 14 | Wave 3 | Retires domain `null` and nullable binding arms in favor of `Option<T>`, and confines `null` to Schema wire codecs (`schemaNullable`). Adds sound `dataOnly` structural `===`/`!==` via `Equal.equals`. Preserves string identity on unrefined `+`, and guards identity-erased operators from implicit identity adoption. Adds transitive `Clock`/`Random` tracking for architecture rules (`forbidClock`/`forbidRandom`, `--matrix` `C`/`N` columns). |
| 15 | Wave 5 | Adds static information-flow secrecy: `secret type`, `declassify`, deep `secret/001` sink checks, transitive `forbidDeclassify`, `--matrix` `D`, `effektive diff`, and Effect 4 `Redacted` / `Schema.RedactedFromValue` emission. |
| 16 | Wave 6 | Adds statically verified `lifecycle` transition graphs (`LifecycleDecl`, the `->` thin arrow, `lifecycle/001` to `lifecycle/005`). Proves reachability, liveness, guard satisfiability, and lexical predecessor transition authority across constructors, updates, and `schemaMake`. Adds `effektive diff` SemVer tracking and independent validator parity, with zero runtime code. |
| 17 | Wave B | Adds first-class synchronous `parse(v)` / `parse<T>(v): Option<T>`, `filterMap`, and total non-empty `first`/`last`/`reduce1`. Adds multi-error `{ errors: "all" }` boundary decoding and custom `where` messages. Adds parse-at-the-edge `architecture` rules (`forbidUnknownInput`, `forbidSchemaDecode`, `checkedExports`) and opt-in `nominalBrands: true` zero-cost TypeScript branding (`$nominal`). |
| 17 | Wave C | Adds `Schema.Finite` for `number`, exact binary64 `real-difference` float `where` refinements, and compile-time `NonZeroNumber` proofs on float `/` (including `Duration / Duration`). Adds `SafeInt` `$int(...)` elision on bounded `round`/`floor`/`ceil`/`trunc`. Adds tag-/boolean-coupled `equals-literal` `where` predicates with `literal-conflict` certificates and branch/match narrowing. |

### Inferred inputs and refinements

The compiler infers closed input requirements. Types with identity support refinements, and stacked refinements work in any declaration order. The base can be any non-secret nominal identity, tagged record, or closed unit (`Duration` / `Instant`).

The supported predicates are concrete integer, finite IEEE-754 `number` (`real-difference`), `Duration` literal, relational `len`, and tag-/boolean-coupled `equals-literal` predicates.

| Case | What the compiler does |
| --- | --- |
| `len`, `map`, `sort`, `filter`, `filterMap`, and lists with one or more spreads | Propagates the predicates through them. |
| Positive `&&` conditions | Extracts the conjuncts. |
| Monotone `+`/`-`/`*` scalar bounds | Reduces them. |
| Closed string-literal union and boolean domains | Tracks them. |
| An unsatisfiable `where` declaration | Rejects it with `declaration/023`. |
| A redundant or impossible `if` guard under `forbidRedundantGuards: true` | Rejects it with `refinement/001`. |

The compiler proves builtin and operator preconditions at compile time, and the independent validator verifies them. They cover `div`, integer `%`, float `/` (including `Duration / Duration`, `NonZeroNumber`), `Duration / int`, `sleep`, `timeout`, `randomInt`, `race`, `retrySchedule`, `first`, `last`, `reduce1`, and total indexing `get(xs, i)`. So no builtin precondition `RangeError` guard remains.

`tryInt(x)` gives a total `number -> Option<int>` conversion. Proved `SafeInt` bounds elide `$int(...)` overflow wrappers on statically bounded integer `+`, `-`, `*`, unary `-`, and bounded `round`/`floor`/`ceil`/`trunc`.

The compiler also enforces these items end to end:

| Item | Evidence or code |
| --- | --- |
| Cancellation-safe `race` and atomic `Ref` checks in concurrent `all`/`map` | `requirement-contract/003` |
| Ambient `Clock`/`Random` SemVer diffing | `effektive diff` |
| Deep-cloned and frozen host boundaries | `$freeze` |

Generics and abstract predicates remain deferred. Refinement measurement notes in git history record the bounded solver and the compiler-update checks.

## Remaining and deferred gaps

The tables below record the boundaries that remain after all three
[application gates](#stopping-rule) passed.
They are a record of gaps, not an implementation queue.

### Open API and language gaps outside the accepted target

| Area                                | Remaining boundary                                                                                                                                                                                                                                              | Existing support and evidence                                                                                                                                                                                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| General Effect and concurrency APIs | Other first-class combinators and coordination primitives lack general source forms.                                                                                                                                                 | Effect values, collections, racing, timeout, repetition, defect recovery, outcome-aware cleanup, supervised fibers and scope-bound children cover the selected subset. (The Effect 4 gap audit coverage map is in git history.)                                                                                          |
| Full Scope parity                   | Supplied close Exits, exit-aware scope finalizers, parallel finalization strategies, mandatory closure and static dependency-cycle detection remain outside the selected contract.                                                                                     | `scoped` closes its scope after the job ends, and `forkScoped` ties a child to that scope. The source has no explicit scope handle. See [Scopes and resources](language-rules.md#scopes-and-resources).                                                                                          |
| General Stream and Sink APIs        | Other operators, arbitrary source Sink constructors, chunk-cost throttling and unrestricted nested group streams need additional source and lifetime rules.                                                                                                     | Leftovers and transduction are implemented. Aggregation and keyed groups were removed on 2026-11-02 by the simplification rebase. Selected external interruption has a source composition. (The 2026-10-18 stream and schedule investigation is in git history.)                                    |
| Time control                        | `now()` reads the runtime clock (SL1). A source API that controls time directly remains a candidate without a demonstrated application blocker.                                                                                                                                                     | `effektive test` automatically runs effectful exports under virtual `TestClock` and seeded `Random` (`Random.withSeed`) with zero boilerplate; primitive clock services and native virtual-time checks also cover the selected applications. See the [stopping rule](#stopping-rule).                                                                                   |
| Schema and recursion                | Recursive Option data in an alias, mutual recursion of aliases, arbitrary self-bearing transformations and general Schema AST construction remain unsupported. Tagged records support guarded and mutual recursion (see [Tagged record recursion](language-rules.md#declarations-and-types)). | Guarded recursion preserves separate decoded, encoded and make-input types through selected adapters. (The 2026-10-19 recursive field contract is in git history.)                                                              |
| General language extensions         | User-defined generics, effect-row polymorphism, source purity assertions, macros and early returns remain deferred language extensions.                                                                                                                         | Builtin generic types and concrete source compositions cover the accepted applications. The [specification](../../effektive/public/effektive-spec.html#examples) retains the broader language boundary.                                                                |

Reopen an item only for a demonstrated application blocker or an explicit change
to the accepted target. On 2026-10-24 the user accepted one such change: a
compiler or syntax change that makes source more terse and elegant needs no
application blocker. The 2026-10-24 terse source plan (in git history) records
the first such changes: open contracts on local functions, named error sets,
union joins of tagged records, expected types in builtin callbacks, and inlay
hints. On 2026-11-03 the user accepted a second terse change: an exported
function infers its failure set and states its services with `with` (2026-11-03
inferred export failures plan, in git history). On 2026-11-04 the user accepted
a third terse change. A module with service headers inferred each export's
requirements within an explicit external service bound. On 2026-12-08 the services plan
removed service headers, `provide`, and `.effi` files. Each export now writes its `with` clause.

On 2026-11-10 the user accepted a change of the target for core data operations (decision FCD5 of the 2026-11-10 completeness review). The 2026-11-10 core data operations selection plan in git history lists the candidates. The table gives the three phases, which are done.

| Phase | Items | Result |
| --- | --- | --- |
| 1 | CO1 to CO5 | Unary `-` and `!`, negative number patterns, the remainder operator `%`, and the builtins `div`, `trunc`, `floor`, `round`, `ceil`, `text`, and `len` |
| 2 | CO6 and CO7 | The builtin `at` in `ebc2fec`, the list spread `[...xs, x]` in `865e6a7`, and the builtin `sort` in `6a35c93` |
| 3 | CO9 | A later change retired nullable unions and `??` (`syntax/020`). Wire `null` is now confined to `schemaNullable` (`Schema.OptionFromNullOr`), and `Option<T>` is the standard for domain absence (IR version 14). |

The order lifecycle witness uses `round` in a percent rule. The stream processor witness counts a batch with `len`. Tuple reads (CO8) are deferred by decision CPD4, because the record form of `all` covers the named case.

Draft 0.81, Draft 0.82, and Wave 3 came with IR versions 11, 12, and 14. [Compiler structure](#compiler-structure) lists their changes.

First check equivalent existing source compositions. Record a minimal witness, intended
contract, observed diagnostic or behavior, and the required failure,
cancellation, and cleanup semantics. No item has an automatic priority or
implementation commitment.

### Effect 4 features to surface in source

On 2026-10-27 the user accepted a second change to the target. Effektive hides
the verbosity of Effect. A source form exposes an Effect 4 feature only when the
feature carries user intent that the compiler cannot infer. The transpiler uses
the other features in the emitted TypeScript only.

Items 1 to 8, items 18 to 21, the logging half of item 16, and the secret/`Redacted` half of item 17 are done.
[language-rules.md](language-rules.md) holds their rules. The 2026-10-27 effect
surface plans (effect surface, leftovers, and second selection, in git history)
hold their history. Those source forms hide `Duration`, `Clock`, `Schedule`,
`Exit`, `Cause`, the interruption masks, `Logger`, `LogLevel`, `Random`,
`Effect.forEach`, `Effect.filter`, `Effect.reduce`, `SynchronizedRef`, and
`Effect.raceAll`.
Item 22, the Map and Set types, was done and then removed on 2026-11-02 by the
simplification rebase (in git history), because no application used it.
The general Schedule forms were done and then removed on 2026-11-02 by the
simplification rebase, because no application used them. They were
`scheduleCron`, `scheduleExponential`, `scheduleJittered`, the other seven
`schedule` names, `aggregateWithinStream`, and the `schedule` option of
`repeat`. `RetrySchedule` and the `schedule` option of `retry` stay.
The explicit scope handles were done and then removed on 2026-11-02 by the
simplification rebase, because no application used them. They were `makeScope`,
`provideScope`, `addScopeFinalizer`, `closeScope`, and the `CloseableScope`
type. `scoped`, `forkScoped`, and the `using` block stay. The prelude name
`withResource` was removed on 2026-11-09.

The table lists the open items. Each item keeps its first number. The open items
have no implementation commitment, and their forms are candidates, not accepted
syntax. Item 24 (`sort`) shipped in `6a35c93` as part of phase 2 of core data
operations.

| Item | User intent | Candidate form | Hidden Effect modules |
| --- | --- | --- | --- |
| 9 Detached work | Lifetime beyond the caller | A daemon variant of `forkScoped` | `Fiber` status APIs |
| 10 Keyed background jobs | Replace by key, or a set | One keyed form | `FiberMap`, `FiberSet` |
| 11 Coordination | Producer-consumer and fan-out design | `Queue`, `PubSub`, `Deferred`, `Semaphore` types | `Latch`, `Take` |
| 12 Observable state | Watch changes | A `Ref` change Stream | `SubscriptionRef` |
| 13 Atomic updates | Transaction boundary | `atomic { ... }` over `Ref` values | `Tx*` modules |
| 14 Caching and pools | TTL, capacity, size | `cached(job, options)`, `pool(acquire, options)` | `Cache`, `ScopedCache`, `Pool`, `RcRef`, `RcMap` |
| 15 Request batching | A batched service method | A `batched` marker | `Request`, `RequestResolver` |
| 16 Metrics | Metric names | Counters and histograms | `Metric` |
| 17 Configuration | Keys (secret status shipped via `secret type` / `declassify` / `Redacted`) | A `config` declaration | `Config`, `ConfigProvider` |
| 23 Recursive types | Recursive Option data, mutual alias recursion | Ordinary type declarations | Schema recursion |

The transpiler may use these modules without a source form: `Chunk`,
`Channel`, `Pull`, `Take`, `Cause` internals, `Scheduler`, `Runtime`,
`ManagedRuntime`, `MutableRef`, `ScopedRef`, tracing spans, `JsonSchema`,
`Arbitrary`, `StandardSchema`, `SchemaAST`, derived `Equal`, `Hash` and `Order`
instances, and `TestClock`. Blocks, `if`, `match`, and `try`/`catch` replace `tap`,
`zipWith`, `orElse`, `when`, `filterOrFail` and the `Option` and `Result`
combinators. Platform modules stay under the item 9 deferral.

### Explicit user deferral: item 9

Broader package interoperability remains deferred until the user revisits it.
This covers arbitrary external package imports, external values and
constructors, and package-specific API objects or builders authored directly in
source. Direct source composition of HTTP, SQL, RPC, AI and observability
builders belongs to this deferral. A TypeScript layer over a `.eff` service remains
available for concrete adapters. The 2026-10-18 schema ecosystem adapter
investigation (in git history) records the supported route and its limits.

A new application blocker does not revoke the explicit deferral of item 9. The
user must change that instruction before broader interoperability work starts.

### Deferred TypeScript content mapper integration

Deferred by the user on 2026-10-24 (plan prefix `TCM`, archived in git history).
That note outlined an optional experiment for TypeScript 7.1 content mappers
alongside the existing compiler and language server, with unresolved mapping,
import-identity, and unsaved-project-state risks. No experiment or adoption is
authorized. Note that `--tsc` runs `deno check` (Deno 2.9.9 embeds TypeScript
6.0.3), while `typescript@5.9.3` in `deno.json` serves `scripts/mutate.ts` under
a frozen lockfile; any future revisit must also account for `.eff`-defined
services and current TypeScript / Deno toolchains. Resume only when the user
explicitly reopens the work. Broader package interoperability remains deferred
separately.

### Deferred imports in `check --fix`

Deferred by the user on 2026-11-02 (decision XCD5 of the 2026-11-02 inferred
export contracts review, in git history).
`effektive check --fix` writes only the names that a module can see, and it adds
no import. A demonstrated application blocker reopens the work.

### Runtime behavior and evidence limits

These are limits of the selected witnesses, not automatically selected features.
The three application gates and the order lifecycle witness establish neither
complete Effect API parity nor external integration coverage.

| Boundary                        | Recorded behavior or evidence limit                                                                                                                                                             |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typed recovery and mixed causes | Native catchTags skips mixed causes that contain defects and preserves typed errors as defects. The stream witness checks both reasons and cleanup. Its session finalizers run outside item recovery.                         |
| Transaction cancellation        | Body interruption awaits rollback and release. Interruption after COMMIT starts can preserve a committed row. The simulated COMMIT error proves no retry, not actual ambiguous-commit behavior. A COMMIT that takes effect and then fails gives a permanent `StoreFailure` with the order stored. The user kept this behavior on 2026-12-02, and the scenario `service-workflow-commit-fails-after-effect` asserts it. |
| Stream failure and buffering    | Native transduction can emit a partial batch before upstream failure. The pinned backpressure trace establishes no global memory bound.                                                         |
| Delivery guarantees             | The applications promise neither exactly-once delivery nor rollback of earlier successful batches.                                                                                              |
| Lazy adapters                   | `Effect.cached` keeps a failed first connection for the life of the layer. Each test builds a new layer, so no test covers a long-lived server layer. Concurrent first calls and interruption during the first connection have no direct test.|
| External services               | Seven [loopback HTTP and file-backed SQLite checks](integration.md) cover the service workflow. Remote services, RPC, AI and telemetry acceptance remain outside that coverage.                 |

The [service workflow](../fixtures/applications/service-workflow/README.md) and
[stream processor](../fixtures/applications/stream-processor/README.md) fixtures
record these boundaries with compiled checks.

### Release acceptance

Editor behavior, packaging, performance and external integration acceptance are
tracked separately from the application gates. The selected automated release
checks pass. On 2026-12-07 the user accepted by hand the VS Code client
(version 0.19.2 of the VSIX in VS Code 1.149.0) and the playground page. These
were the two checks 5 of the 2026-10-16 language server and playground plans
(in git history). The 2026-10-21 editor-release and
save-transpilation plans and their release measurement notes (in git history)
selected the editor capabilities, local installation, HTTP/SQLite integration,
and automated release checks without adding new language forms.

### Open vibestack candidates

The 2026-12-02 vibestack study (in git history) left VB5, VB6, and VB7 open.
VB5 (secret types) shipped in IR version 15 (`secret type`, `declassify`,
`secret/001`, `forbidDeclassify`, `--matrix` `D`, and Effect 4 `Redacted`), and
VB6 (lifecycle machine declarations) shipped in IR version 16 (`lifecycle`,
`initial`, `terminal`, `->`, `lifecycle/001`–`005`, reachability/liveness/guard
satisfiability/transition authority proofs, and `effektive diff` SemVer
tracking). VB7 remains open and needs a demonstrated application blocker.

| Item | Remaining boundary | Existing support |
| --- | --- | --- |
| VB7 (principals and receipts, run-time part) | Run-time proof provenance and validation of authenticated input. The sealed restriction does not isolate generated TypeScript from unsound host code. | A `sealed type` gives its module the only construction authority. An import rule can forbid a direct import edge (`module/005`). |

## Open items

None. This section lists the items that still need a person.
