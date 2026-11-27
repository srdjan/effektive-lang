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
import { saveWithPool } from "./storage.ts";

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

const QuoteRepoFromPool = Layer.succeed(QuoteRepoPort)({
  save: (total) => saveWithPool(total).pipe(Effect.provide(DbPoolLive)),
});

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
    QuoteRepoFromPool,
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
