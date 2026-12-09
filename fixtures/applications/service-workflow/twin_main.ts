// @light-fp adapter
// Runs the compiled service workflow against its twins and prints JSON lines:
// one `{"twin","events"}` line for each twin log, then one `{"result"}` line.
// Usage: twin_main.ts '<fault plan>' '<request>'. The fault plan is a JSON
// object: `store` is "sqlite" (default) or "memory", `catalog` lists
// `{call,status}` faults, `faults` lists `{phase,n,position}` write or commit
// faults of the SQLite store (see StoreFault), and `op` is "submit" (default)
// or "price", which calls only Catalog.price for the `sku` of the request. The
// catalog twin serves both stores. A `phases` line gives the statement kinds
// of the store, so that both stores can be compared.
import { DatabaseSync } from "node:sqlite";
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect";
import { Catalog } from "./contracts.ts";
import { Runtime, StoreLive } from "./adapter.ts";
import { makeDriver } from "./driver.ts";
import { makeIntegrationDriver } from "./integration_driver.ts";
import {
  faultStoreConnection,
  startCatalogTwin,
  type StoreEvent,
} from "./twins.ts";
import { submit } from "./workflow.ts";

const Plan = Schema.Struct({
  store: Schema.optionalKey(Schema.Literals(["sqlite", "memory"])),
  catalog: Schema.optionalKey(
    Schema.Array(Schema.Struct({ call: Schema.Number, status: Schema.Number })),
  ),
  faults: Schema.optionalKey(
    Schema.Array(Schema.Struct({
      phase: Schema.Literals(["write", "commit"]),
      n: Schema.Number,
      position: Schema.Literals(["before", "after"]),
    })),
  ),
  op: Schema.optionalKey(Schema.Literals(["submit", "price"])),
});
const [planText = "{}", requestText = "{}"] = Deno.args;
const plan = Schema.decodeUnknownSync(Plan)(JSON.parse(planText));
const request: unknown = JSON.parse(requestText);

const print = (line: unknown) => console.log(JSON.stringify(line));

const Sku = Schema.Struct({ sku: Schema.String });

interface Outcome {
  readonly exit: Exit.Exit<unknown, object>;
  readonly rows: readonly unknown[];
}

async function runOnSqlite(): Promise<Outcome> {
  const dir = await Deno.makeTempDir({ dir: ".", prefix: "twin-" });
  const databasePath = `${Deno.cwd()}/${dir}/orders.sqlite`;
  const database = new DatabaseSync(databasePath);
  database.exec(
    "create table orders (sku TEXT NOT NULL, quantity INTEGER NOT NULL, total INTEGER NOT NULL)",
  );
  database.close();
  const catalog = startCatalogTwin(plan.catalog ?? []);
  const store: StoreEvent[] = [];
  try {
    const base = makeIntegrationDriver({
      databasePath,
      catalogUrl: catalog.url,
    });
    const wrap = faultStoreConnection(plan.faults ?? [], store);
    // The same Runtime service, with each leased connection wrapped.
    const runtime = Layer.effect(Runtime)(Effect.gen(function* () {
      const inner = yield* Runtime;
      return {
        database: () =>
          inner.database().pipe(
            Effect.map((backend) => ({
              acquire: backend.acquire.pipe(Effect.map(wrap)),
            })),
          ),
      };
    })).pipe(Layer.provide(base.layer));
    const price = Layer.effect(Catalog)(Catalog.use(Effect.succeed)).pipe(
      Layer.provide(base.layer),
    );
    // The `price` operation calls only the catalog, so the store stays untouched.
    const exit = plan.op === "price"
      ? await Effect.runPromiseExit(
        Catalog.use((service) =>
          service.price(Schema.decodeUnknownSync(Sku)(request).sku)
        ).pipe(Effect.provide(price)),
      )
      : await Effect.runPromiseExit(
        submit(request).pipe(
          Effect.provide(
            Layer.provideMerge(StoreLive, Layer.merge(runtime, price)),
          ),
        ),
      );
    // Reopen the file independently of the driver.
    const reopened = new DatabaseSync(databasePath);
    const rows = reopened.prepare("select sku, quantity, total from orders")
      .all().map((row) => ({ ...row }));
    reopened.close();
    print({ twin: "catalog", events: catalog.events });
    print({ twin: "store", events: store });
    print({ twin: "phases", events: store.map((event) => event.phase) });
    return { exit, rows };
  } finally {
    await catalog.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
}

async function runInMemory(): Promise<Outcome> {
  const catalog = startCatalogTwin(plan.catalog ?? []);
  try {
    // The in-memory driver quotes through the real HTTP code of the catalog twin.
    const base = makeIntegrationDriver({
      databasePath: "unused.sqlite",
      catalogUrl: catalog.url,
    });
    const driver = makeDriver({
      price: (sku) =>
        Catalog.use((service) => service.price(sku)).pipe(
          Effect.provide(base.layer),
        ),
    });
    const exit = await Effect.runPromiseExit(
      submit(request).pipe(
        Effect.provide(Layer.provideMerge(StoreLive, driver.layer)),
      ),
    );
    print({ twin: "catalog", events: catalog.events });
    print({ twin: "store", events: driver.events });
    print({
      twin: "phases",
      events: driver.events.flatMap((event) => {
        const phase = /^(begin|write|commit|rollback):/.exec(event)?.[1];
        return phase === undefined ? [] : [phase];
      }),
    });
    return { exit, rows: driver.committed };
  } finally {
    await catalog.shutdown();
  }
}

const { exit, rows } = plan.store === "memory"
  ? await runInMemory()
  : await runOnSqlite();
if (Exit.isSuccess(exit)) {
  print({
    result: plan.op === "price"
      ? { outcome: "success", price: exit.value, rows }
      : { outcome: "success", receipt: exit.value, rows },
  });
} else {
  const error = Cause.findErrorOption(exit.cause);
  print({
    result: {
      outcome: "failure",
      error: Option.isSome(error) ? { ...error.value } : String(exit.cause),
      rows,
    },
  });
  Deno.exit(1);
}
