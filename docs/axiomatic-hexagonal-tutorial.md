# Tutorial: Axiomatic Design and Hexagonal Architecture in Effektive

Combining **Axiomatic Design** (Nam Suh's Independence Axiom and Information Axiom) with **Hexagonal Architecture**, **Scoped Resource Management**, and **Structured Concurrency** gives you an architecture whose dependency boundaries, error channels, and resource lifecycles are verified before the code runs.

In hand-written TypeScript with Effect, keeping that discipline relies on convention: nothing stops a use case from calling an adapter helper directly, casting a subtotal with `as Cents`, detaching an orphan fiber with `Effect.forkDaemon`, or wrapping a non-idempotent operation in `Effect.retry`. In **Effektive**, the compiler enforces those constraints statically in source and lowers the verified program directly to Effect 4.

The complete runnable project is in [fixtures/axiomatic-hexagonal/](../fixtures/axiomatic-hexagonal/). Automated tests check every code block, diagnostic, generated module, and runtime invariant against that project.

## How the concepts map

| Concept | Axiomatic Design role | What Effektive enforces at compile time | Lowered Effect 4 primitive |
| --- | --- | --- | --- |
| Hexagonal boundaries (`service` ports, `imports` headers, `effektive.json` `architecture` rules) | **Independence Axiom** (decoupled triangular matrix) | `imports` headers bound each module's external operations (`requirement-contract/002`), while project `architecture` rules enforce `pure`, `allowServices`, `forbidServices`, `forbidScope`, and `writtenContracts` across layers (`requirement-contract/004`). | `Context.Service` + `Effect.Effect<A, E, R>` |
| Refined types, pure core, and explicit errors (`where`, `error`, nominal identity, `pure`) | **Information Axiom** ($I = -\log_2 P$, zero hidden states or throws) | Distinct domain primitives cannot mix implicitly; predicates narrow construction; typed `error` records replace throws; `"pure": true` rejects both effectful functions and exported values/returns holding `Effect`, `Stream`, `Sink`, `Layer`, or impure/fallible closures; `calcSubtotal` lowers as plain sync JS (`R = never`). | `Schema.makeFilter`, `Schema.TaggedError`, plain sync TS |
| Scoped resources and composable layers (`using ... finally`, `layer(...)`, `provide(...)`) | **Information Axiom** (deterministic system range) | Connection handles cannot escape `using` and clean up on success, failure, defect, and interruption; `layer(...)` captures upstream services cleanly; vertical `provide(depLayer, targetLayer)` wires layers in source order (`provider` before `target`). | `Effect.acquireUseRelease`, `Effect.context`, `Layer.provide` |
| Structured concurrency (`map` + `forkScoped`) | **Independence Axiom** (zero orphan tasks) | Concurrent item reservations run in parallel and interrupt siblings on first failure; `forkScoped` rejects typed failures and binds background work to the caller's `Scope`. | `Effect.forEach(..., { concurrency })`, `Effect.forkScoped`, `Scope.Scope` |
| Replayability in use cases and adapters (`readonly`, `idempotent`, `retry`, `layer(...)`) | **Information Axiom** (eliminates accidental duplicate side effects) | `retry` rejects unannotated port calls (`requirement-contract/003`), and `layer(...)` checks that any method declared `readonly` or `idempotent` calls only compatible (`readonly`/`idempotent`) capabilities. | `Effect.retry`, checked adapter methods |
| Design matrix analysis (`effektive check --matrix`) | **Independence Axiom** (empirical coupling check) | Inspects the checked contracts of exported functions and reports read/idempotent/write/Scope matrix columns and whether independent entry points stay `decoupled` or are `coupled`. | Checked-contract summary |

## Architectural matrix: Quote Creation

Routing external capabilities through Effektive `service` ports and isolating infrastructure pools behind `storage.eff` keeps the design matrix triangular (decoupled):

```text
[ FR1: Validate & Price    ]   [ X  0  0 ] [ DP1: Pure domain & schema (domain.eff)        ]
[ FR2: Reserve Inventory   ] = [ X  X  0 ] [ DP2: Port: InventoryPort (ports.eff)        ]
[ FR3: Persist & Notify    ]   [ X  X  X ] [ DP3: Ports: QuoteRepoPort + AuditPort         ]
```

## Before you start

You need Deno 2.9.8. Generated TypeScript targets Effect 4.1.2 (the first `--tsc` build downloads Effect from npm once).

Run all shell commands from the repository root in one shell. First copy [fixtures/axiomatic-hexagonal/](../fixtures/axiomatic-hexagonal/) or build it step by step in a fresh temporary directory:

```sh
quote_dir=$(mktemp -d)
echo "$quote_dir"
```

The completed project contains:

```text
effektive.json
deno.json
domain.eff
ports.eff
storage.eff
quote.eff
main.ts
```

Create `$quote_dir/effektive.json` to lock down hexagonal boundaries and domain purity:

```json
{
  "imports": [
    { "from": "domain", "allow": [] },
    { "from": "ports", "allow": ["domain"] },
    { "from": "quote", "allow": ["domain", "ports"] },
    { "from": "storage", "allow": ["domain", "ports"] }
  ],
  "architecture": [
    { "from": "domain", "pure": true },
    { "from": "quote", "forbidServices": ["ports#DbPool"] },
    {
      "from": "storage",
      "allowServices": ["ports#DbPool"],
      "forbidScope": true
    }
  ]
}
```

The `imports` rules prevent core modules from importing adapter modules directly, while `architecture` enforces **both** axioms across module boundaries (`requirement-contract/004`):

- `"from": "domain", "pure": true`: proves every export in `domain.eff`—functions, return types, and exported constants holding values such as `Effect`, `Stream`, `Sink`, `Layer`, or closures—is pure with empty failure and requirement channels.
- `"from": "quote", "forbidServices": ["ports#DbPool"]`: prevents infrastructure database-pool capabilities from leaking into the use case, even transitively through helper functions.
- `"from": "storage", "allowServices": ["ports#DbPool"], "forbidScope": true`: locks the storage adapter to `ports#DbPool` alone and forbids `Scope` from leaking out of exported storage boundaries.

Create `$quote_dir/deno.json` so Deno and `--tsc` target the same Effect version and strict TypeScript settings:

```json
{
  "imports": {
    "effect": "npm:effect@4.1.2"
  },
  "compilerOptions": {
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "noUncheckedIndexedAccess": true
  }
}
```

## Step 1: Domain and design ranges (`domain.eff`)

Under the **Information Axiom**, invalid states belong outside the domain boundary, and pure computation should have zero runtime effect coupling. Create `$quote_dir/domain.eff`:

```eff
export type Int = int
export type Sku = string where (s) => len(s) > 0
export type Cents = int where (c) => c >= 0
export type Qty = int where (q) => q > 0
export type QuoteId = string where (id) => len(id) > 0

export type LineItem = {
  sku: Sku,
  price: Cents,
  qty: Qty
}

export type Quote = {
  quoteId: QuoteId,
  total: Cents
}

export error OutOfStockError = { sku: Sku }
export error PersistenceError = { reason: string }

const lineTotal = (item: LineItem): Int => Int(item.price) * Int(item.qty)

export const calcSubtotal = (items: LineItem[]): Cents => {
  const sum = items |> fold(0, (acc, item) => acc + lineTotal(item))
  if (sum >= 0) { Cents(sum) } else { Cents(0) }
}
```

Notice two safety improvements over raw TypeScript + `as Cents`:

1. **Nominal identity across units.** Because `Cents` and `Qty` are distinct `type` declarations over `int`, `item.price * item.qty` is rejected by the compiler. `Int(item.price) * Int(item.qty)` makes the unit conversion explicit before folding.
2. **Checked design ranges without casts.** `Cents` carries `where (c) => c >= 0`, so returning the integer `sum` directly is rejected unless proven non-negative via `if (sum >= 0) { Cents(sum) } else { Cents(0) }`. Meanwhile, `calcSubtotal` performs no effects, so the compiler lowers it as a synchronous TypeScript function with zero `Effect` wrapper.

## Step 2: Hexagonal ports and replayability (`ports.eff`)

Declare the abstract ports and explicit failure sets in `$quote_dir/ports.eff`. Neither the use case nor the ports depend on a database driver:

```eff
import { Cents, OutOfStockError, PersistenceError, Qty, QuoteId, Sku } from "./domain.eff"

export service InventoryPort {
  reserve(sku: Sku, qty: Qty): void fails OutOfStockError
}

export service QuoteRepoPort {
  idempotent save(total: Cents): QuoteId fails PersistenceError
}

export service AuditPort {
  logQuote(quoteId: QuoteId): void
}

export type PoolConn = {
  insertQuote: (total: Cents) ~> QuoteId fails PersistenceError,
  close: () ~> void
}

export service DbPool {
  idempotent acquire(): PoolConn fails PersistenceError
}
```

Look closely at the port declarations:

- `QuoteRepoPort.save` and `DbPool.acquire` are marked `idempotent`, certifying that transient failures can be retried safely without duplicating state and enabling checked `idempotent` adapter layers. (Replayability is checked on service method capabilities such as `DbPool.acquire`; operations on returned `PoolConn` handles rely on the host adapter keeping law R.)
- `InventoryPort.reserve` intentionally omits `readonly` and `idempotent`. Reserving inventory mutates stock levels, so the compiler forbids putting it inside a `retry` block.
- `DbPool` lives as an infrastructure port separate from the quote use case.

## Step 3: Scoped resource adapter and checked replayability (`storage.eff`)

In Effektive, `using` expresses deterministic acquisition, use, and cleanup directly in source, and `layer(...)` builds an Effect `Layer` adapter whose method implementations can capture upstream services and have their `readonly`/`idempotent` contracts verified against the ports they call. Create `$quote_dir/storage.eff`:

```eff
imports DbPool from "./ports.eff"
import { Cents, QuoteId } from "./domain.eff"
import { QuoteRepoPort } from "./ports.eff"

export const saveWithPool = (total: Cents): QuoteId ~>
  using (conn = DbPool.acquire()) {
    conn.insertQuote(total)
  } finally {
    conn.close()
  }

export const QuoteRepoFromPool: Layer<QuoteRepoPort, never, DbPool> =
  layer(QuoteRepoPort, {
    save: (total) ~> saveWithPool(total),
  })

export const wireQuoteRepo = (
  pool: Layer<DbPool>,
): Layer<QuoteRepoPort> =>
  pool |> provide(QuoteRepoFromPool)
```

Here:

- `imports DbPool` (together with `effektive.json`'s `allowServices` and `forbidScope`) restricts `storage.eff` to infrastructure pool acquisition alone with no leaked `Scope`.
- `conn` cannot escape the `using` block by return, closure capture, or service call; once `DbPool.acquire()` succeeds, `conn.close()` runs deterministically on success, `PersistenceError`, defect, or interruption, and `using` brackets its resource via `Effect.acquireUseRelease` without introducing a `Scope` requirement.
- `QuoteRepoFromPool` implements `QuoteRepoPort.save` directly via `layer(QuoteRepoPort, { ... })` with no wrapper `() ~>` thunk: parameter `total` is inferred as `Cents`, `DbPool` is automatically captured via `Effect.context` into `Layer<QuoteRepoPort, never, DbPool>`, and the compiler verifies that `QuoteRepoPort.save` (declared `idempotent`) only requires `idempotent` or `readonly` service capabilities (`DbPool.acquire`; handle methods such as `conn.insertQuote` are outside service-capability replayability checks and stay the adapter's responsibility).
- `wireQuoteRepo` composes layers vertically inside `.eff`: `pool |> provide(QuoteRepoFromPool)` evaluates `provide(pool, QuoteRepoFromPool)` in left-to-right source order (`provider` before `target`) and lowers cleanly to Effect's `Layer.provide(QuoteRepoFromPool, pool)`.

## Step 4: Decoupled use case and structured concurrency (`quote.eff`)

Now write the functional core / orchestration module in `$quote_dir/quote.eff`:

```eff
imports InventoryPort from "./ports.eff"
imports QuoteRepoPort from "./ports.eff"
imports AuditPort from "./ports.eff"
import { calcSubtotal, LineItem, PersistenceError, Quote } from "./domain.eff"

const persistenceRetry: RetrySchedule<PersistenceError> =
  retrySchedule((_err, attempt) =>
    if (attempt <= 2) { Some(attempt * 5ms) } else { None })

export const createQuote = (items: LineItem[]): Quote ~> {
  map(
    items,
    (item) ~> InventoryPort.reserve(item.sku, item.qty),
    { concurrency: "unbounded" },
  )
  const total = calcSubtotal(items)
  const quoteId = retry(
    QuoteRepoPort.save(total),
    { schedule: persistenceRetry },
  )
  forkScoped(AuditPort.logQuote(quoteId))
  { quoteId: quoteId, total: total }
}

export const submitQuote = (input: unknown): Quote ~>
  createQuote(schemaDecode(input))
```

Four architectural guarantees come straight out of these 26 lines:

1. **Bounded dependency matrix (`imports`).** `quote.eff` declares only `InventoryPort`, `QuoteRepoPort`, and `AuditPort`. Notice what is absent: `DbPool`. The use case has no exported `with` clauses to repeat on every function because the `imports` headers act as a module-level upper bound while keeping `createQuote` and `submitQuote` decoupled from storage implementation details.
2. **Structured concurrency (`map` + `forkScoped`).** `map(..., { concurrency: "unbounded" })` reserves all line items concurrently and cancels sibling fibers immediately if any item fails with `OutOfStockError`. Then thunkless `forkScoped(AuditPort.logQuote(quoteId))` binds the audit task to the caller's `Scope` instead of leaking an untracked daemon fiber (note that `Effect.forkDaemon` in an unguarded TS snippet actually detaches from the parent scope!).
3. **Checked retry safety (`retry` + `idempotent`).** Thunkless `retry(QuoteRepoPort.save(total), ...)` retries `QuoteRepoPort.save(total)` on `PersistenceError` up to two retries (`5ms`, then `10ms`) because `QuoteRepoPort.save` is marked `idempotent`.
4. **Contextual decoding and inferred contract closure (`schemaDecode`).** Single-argument `schemaDecode(input)` infers `Schema<LineItem[]>` directly from `createQuote`'s parameter without a separate `schema()` binding. Even though neither exported function writes `fails` or `with`, the compiler infers that `createQuote` fails with `OutOfStockError | PersistenceError` and requires `InventoryPort.reserve`, `QuoteRepoPort.save`, `AuditPort.logQuote`, and `Scope`, while `submitQuote` also adds `SchemaError` at the untrusted `unknown` boundary.

## Step 5: Prove the axioms and design matrix at compile time

First check the complete project and ask the compiler to compute the **Axiomatic Design matrix** (`--matrix`):

```sh
deno task effektive check "$quote_dir" --matrix
```

The compiler verifies all contracts and architecture rules, then outputs the checked-contract FR x DP matrix for exported functions:

```text
Axiomatic Design Matrix (decoupled): 5 exports, 5 dependencies
FR                     Mode    ports#DbPool  Scope  ports#AuditPort  ports#InventoryPort  ports#QuoteRepoPort
domain#calcSubtotal    pure    .             .      .                .                    .
storage#wireQuoteRepo  pure    .             .      .                .                    .
storage#saveWithPool   effect  I             .      .                .                    .
quote#createQuote      effect  .             S      W                W                    I
quote#submitQuote      effect  .             S      W                W                    I
legend: R=readonly  I=idempotent  W=write  S=Scope  .=none
4 modules, 0 diagnostics
```

Because `domain#calcSubtotal` and `storage#wireQuoteRepo` have `0` service dependencies, `storage#saveWithPool` depends only on `idempotent` `ports#DbPool`, and `quote` routes through abstract domain ports with subset-ordered dependencies, the design matrix is provably **decoupled**. If two exports share mutable (`W`/`I`) or read–write (`R`+`W`) dependencies without forming a subset chain, `--matrix` reports `(coupled)` (while shared `R`-only and per-call `Scope` dependencies do not introduce coupling).

Now verify that the compiler rejects architectural, replay, and purity violations before any generated code runs.

### Experiment A: Break the Independence Axiom

Suppose someone tries to bypass the `QuoteRepoPort` abstraction inside `quote.eff` by importing `saveWithPool` from `./storage.eff` and calling `saveWithPool(total)` instead of `retry(QuoteRepoPort.save(total), ...)`. Running `deno task effektive check "$quote_dir"` fails at compile time across all three defense lines—the `imports` boundary (`module/005`), the `imports` service header (`requirement-contract/002`), and the `forbidServices` rule in `effektive.json` (`requirement-contract/004`):

```text
quote.eff:5:30: error module/005: module `quote` cannot import `storage` under the project import rules
quote.eff:11:14: error requirement-contract/002: `createQuote` requires undeclared service methods DbPool.acquire
quote.eff:18:19: note: requires `DbPool.acquire` here
quote.eff:11:14: error requirement-contract/004: `createQuote` requires `DbPool.acquire`, which the `architecture` rule for `quote` forbids
quote.eff:18:19: note: requires `DbPool.acquire` here
quote.eff:23:14: error requirement-contract/002: `submitQuote` requires undeclared service methods DbPool.acquire
quote.eff:24:3: note: requires `DbPool.acquire` here
quote.eff:23:14: error requirement-contract/004: `submitQuote` requires `DbPool.acquire`, which the `architecture` rule for `quote` forbids
quote.eff:24:3: note: requires `DbPool.acquire` here
4 modules, 5 diagnostics
```

Restore `quote.eff` before the next check.

### Experiment B: Break Replay Safety

Suppose someone wraps the unannotated `InventoryPort.reserve(item.sku, item.qty)` call inside `retry(InventoryPort.reserve(item.sku, item.qty), { times: 2 })`. Running `deno task effektive check "$quote_dir"` rejects the replay:

```text
quote.eff:13:15: error requirement-contract/003: `retry` cannot replay InventoryPort.reserve, which is not declared `readonly` or `idempotent`
quote.eff:13:21: note: requires `InventoryPort.reserve` here
4 modules, 1 diagnostic
```

Unless the port author explicitly certifies `reserve` as `readonly` or `idempotent`, the compiler refuses to replay non-idempotent inventory mutations. Restore `quote.eff` before the next check.

### Experiment C: Break the Pure Domain Rule (Functions and Constants)

Suppose someone adds both an effectful function `export const clockStamp = (): Int ~> { log("pricing"); 0 }` and an exported effect constant `export const leakedEffect: Effect<Int, PersistenceError> = defer(fail(PersistenceError({ reason: "io" })))` to `domain.eff`. Running `deno task effektive check "$quote_dir"` rejects both because `"from": "domain", "pure": true` in `effektive.json` forbids side effects, failures, and service requirements in both functions and exported values:

```text
domain.eff:28:14: error requirement-contract/004: `clockStamp` violates the `architecture` pure rule for `domain`: pure modules cannot perform effects, fail, or require services
domain.eff:29:14: error requirement-contract/004: `leakedEffect` violates the `architecture` pure rule for `domain`: pure modules cannot perform effects, fail, or require services
4 modules, 2 diagnostics
```

Remove both declarations from `domain.eff` before continuing.

### Experiment D: Break Adapter Replayability in `layer(...)`

Suppose someone removes `idempotent` from `DbPool.acquire()` in `ports.eff`. Even though `storage.eff` was untouched, running `deno task effektive check "$quote_dir"` rejects `QuoteRepoFromPool` because `QuoteRepoPort.save` promises `idempotent` replayability while calling non-idempotent `DbPool.acquire`:

```text
storage.eff:14:11: error requirement-contract/003: `layer` method QuoteRepoPort.save is declared `idempotent` and cannot call DbPool.acquire, which is not declared `readonly` or `idempotent`
storage.eff:14:22: note: requires `DbPool.acquire` here
4 modules, 1 diagnostic
```

Restore `idempotent acquire()` in `ports.eff` before building.

## Step 6: Build and inspect the generated Effect 4 types

Build the project and run `--tsc` to type-check the emitted TypeScript against Effect 4.1.2:

```sh
deno task effektive build "$quote_dir" --tsc
```

Inspect the generated signatures in `domain.ts`, `storage.ts`, and `quote.ts`:

```text
// domain.ts — R = never: plain synchronous TypeScript, zero Effect overhead
calcSubtotal: (items: ReadonlyArray<LineItem>) => Cents

// storage.ts — compiled from `using`, dependency-capturing `layer(...)`, and vertical `provide`
saveWithPool: (total: Cents) => Effect.Effect<QuoteId, PersistenceError, DbPool>
QuoteRepoFromPool: Layer.Layer<QuoteRepoPort, never, DbPool>
wireQuoteRepo: (pool: Layer.Layer<DbPool, never, never>) => Layer.Layer<QuoteRepoPort, never, never>

// quote.ts — decoupled ports + caller-owned Scope + typed failures
createQuote: (items: ReadonlyArray<LineItem>) => Effect.Effect<
  Quote,
  OutOfStockError | PersistenceError,
  AuditPort | InventoryPort | QuoteRepoPort | Scope.Scope
>

submitQuote: (input: unknown) => Effect.Effect<
  Quote,
  OutOfStockError | PersistenceError | Schema.SchemaError,
  AuditPort | InventoryPort | QuoteRepoPort | Scope.Scope
>
```

Every `error` compiled to `Schema.TaggedError` (`domain#OutOfStockError`, `domain#PersistenceError`), every `service` compiled to `Context.Service`, `saveWithPool` lowered directly to `Effect.acquireUseRelease`, and `Scope.Scope` surfaced in `createQuote` and `submitQuote` so callers bound the lifetime of `forkScoped` fibers.

## Step 7: Wire adapters, swap test doubles, and run (`main.ts`)

Create `$quote_dir/main.ts` to supply Effect `Layer` implementations for the ports and verify all four architectural guarantees at run time.

First, implement the database pool adapter (`DbPoolLive`) and wire it vertically using the Effektive-compiled `wireQuoteRepo` layer wiring function. The first attempt fails `insertQuote` with a transient `PersistenceError` so `retry` triggers a fresh acquire and clean close on both attempts:

```ts
import { Deferred, Effect, Layer } from "effect";
import {
  Cents,
  OutOfStockError,
  PersistenceError,
  Qty,
  QuoteId,
  Sku,
} from "./domain.ts";
import { AuditPort, DbPool, InventoryPort, QuoteRepoPort } from "./ports.ts";
import { createQuote, submitQuote } from "./quote.ts";
import { wireQuoteRepo } from "./storage.ts";

const poolEvents: string[] = [];
const auditLog: string[] = [];
const interrupted: string[] = [];

let dbAttempts = 0;
const DbPoolLive = Layer.succeed(DbPool)({
  acquire: () =>
    Effect.sync(() => {
      dbAttempts += 1;
      const attempt = dbAttempts;
      poolEvents.push(`acquire#${attempt}`);
      return {
        insertQuote: (total) =>
          attempt === 1
            ? Effect.sync(() => {
              poolEvents.push(`fail#${attempt}`);
            }).pipe(
              Effect.andThen(
                Effect.fail(new PersistenceError({ reason: "transient lock" })),
              ),
            )
            : Effect.sync(() => {
              poolEvents.push(`insert#${attempt}:${total}`);
              return QuoteId.make("quote-1");
            }),
        close: () =>
          Effect.sync(() => {
            poolEvents.push(`close#${attempt}`);
          }),
      };
    }),
});

const QuoteRepoLive = wireQuoteRepo(DbPoolLive);
```

Next, define `InventoryLive` (making `"sku-slow"` suspend until interrupted and `"sku-missing"` fail deterministically once `"sku-slow"` has started), `AuditLive`, and run the four runtime scenarios inside `Effect.scoped`:

1. **Happy path + transient retry + pool cleanup + scoped audit**: `submitQuote` succeeds on the second database attempt, closing both pooled connections cleanly and completing the scoped audit fiber.
2. **Structured concurrency sibling cancellation**: reserving `sku-slow` and `sku-missing` concurrently cancels `sku-slow` cleanly on `domain#OutOfStockError` without touching the database or audit log.
3. **Domain design-range rejection**: invalid input `[{ sku: "", price: -10, qty: 0 }]` is rejected with `SchemaError` before any port runs.
4. **Zero-mocking adapter swap**: swap `QuoteRepoFromPool` for an inline `Layer.succeed(QuoteRepoPort)` in-memory double and call `createQuote` directly without touching `DbPool`.

```ts
const program = Effect.gen(function* () {
  const slowStarted = yield* Deferred.make<void>();
  const auditDone = yield* Deferred.make<void>();

  const InventoryLive = Layer.succeed(InventoryPort)({
    reserve: (sku) => {
      if (sku === "sku-slow") {
        return Deferred.succeed(slowStarted, undefined).pipe(
          Effect.andThen(
            Effect.never.pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  interrupted.push(sku);
                })
              ),
            ),
          ),
        );
      }
      if (sku === "sku-missing") {
        return Deferred.await(slowStarted).pipe(
          Effect.andThen(Effect.fail(new OutOfStockError({ sku }))),
        );
      }
      return Effect.void;
    },
  });

  const AuditLive = Layer.succeed(AuditPort)({
    logQuote: (quoteId) =>
      Effect.sync(() => {
        auditLog.push(`audit:${quoteId}`);
      }).pipe(
        Effect.andThen(Deferred.succeed(auditDone, undefined)),
        Effect.asVoid,
      ),
  });

  const LiveLayer = Layer.mergeAll(
    InventoryLive,
    QuoteRepoLive,
    AuditLive,
  );

  // 1. Happy path with transient DB failure, retry, pool close, and scoped audit
  const quoted = yield* Effect.scoped(
    Effect.gen(function* () {
      const quote = yield* submitQuote([
        { sku: "sku-a", price: 1000, qty: 2 },
        { sku: "sku-b", price: 500, qty: 1 },
      ]);
      yield* Deferred.await(auditDone);
      return quote;
    }),
  ).pipe(Effect.provide(LiveLayer));

  // 2. Structured concurrency: OutOfStockError cancels sibling fiber immediately
  const outOfStock = yield* Effect.scoped(
    submitQuote([
      { sku: "sku-slow", price: 100, qty: 1 },
      { sku: "sku-missing", price: 200, qty: 1 },
    ]),
  ).pipe(
    Effect.map((quote) => `unexpected:${quote.quoteId}`),
    Effect.catchTag(
      "domain#OutOfStockError",
      (error) => Effect.succeed(`out-of-stock:${error.sku}`),
    ),
    Effect.provide(LiveLayer),
  );

  // 3. Domain design-range enforcement at untrusted boundary
  const invalidInput = yield* Effect.scoped(
    submitQuote([{ sku: "", price: -10, qty: 0 }]),
  ).pipe(
    Effect.map((quote) => `unexpected:${quote.quoteId}`),
    Effect.catchTag(
      "SchemaError",
      (error) => Effect.succeed(`rejected:${error._tag}`),
    ),
    Effect.provide(LiveLayer),
  );

  // 4. Effortless testing: swap QuoteRepoPort with an in-memory double (no DB)
  const InMemoryLayer = Layer.mergeAll(
    InventoryLive,
    Layer.succeed(QuoteRepoPort)({
      save: (_total) => Effect.succeed(QuoteId.make("mem-1")),
    }),
    Layer.succeed(AuditPort)({ logQuote: (_quoteId) => Effect.void }),
  );
  const inMemoryQuote = yield* Effect.scoped(
    createQuote([{
      sku: Sku.make("sku-a"),
      price: Cents.make(750),
      qty: Qty.make(2),
    }]),
  ).pipe(Effect.provide(InMemoryLayer));

  return {
    quoted,
    poolEvents,
    auditLog,
    outOfStock,
    interrupted,
    invalidInput,
    inMemoryQuote,
  };
});

const report = await Effect.runPromise(program);
console.log(JSON.stringify(report));
```

Type-check and run `main.ts`:

```sh
deno check --config "$quote_dir/deno.json" "$quote_dir/main.ts"
deno run --config "$quote_dir/deno.json" "$quote_dir/main.ts"
```

The output is:

```text
{"quoted":{"quoteId":"quote-1","total":2500},"poolEvents":["acquire#1","fail#1","close#1","acquire#2","insert#2:2500","close#2"],"auditLog":["audit:quote-1"],"outOfStock":"out-of-stock:sku-missing","interrupted":["sku-slow"],"invalidInput":"rejected:SchemaError","inMemoryQuote":{"quoteId":"mem-1","total":1500}}
```

Every piece of the output directly reflects the axioms verified at compile time:

- `"poolEvents"` proves `using ... finally` released connection `#1` after `"fail#1"` before `retry` acquired and released connection `#2`.
- `"interrupted": ["sku-slow"]` proves structured concurrency cancelled the in-flight sibling reservation immediately when `"sku-missing"` raised `domain#OutOfStockError`.
- `"invalidInput": "rejected:SchemaError"` proves the boundary schema enforced the domain's `where` design ranges before touching any port.
- `"inMemoryQuote": {"quoteId": "mem-1", "total": 1500}` proves any port can be swapped via `Layer.succeed` without mocking frameworks or real I/O.

## Next steps

- [tutorial.md](tutorial.md) walks through a smaller introductory library application step by step.
- [fixtures/axiomatic-hexagonal/](../fixtures/axiomatic-hexagonal/) holds the complete source project for this tutorial.
- [language-rules.md](language-rules.md) specifies the compiler rules behind service headers, `idempotent`/`readonly` retry safety, `using`, `forkScoped`, and nominal types.
- [fixtures/applications/](../fixtures/applications/) contains full multi-module reference applications with streams, schedules, and SQLite/in-memory adapters.
