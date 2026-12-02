// @light-fp adapter
// Runs the compiled service workflow against its twins and prints JSON lines:
// one `{"twin","events"}` line for each twin log, then one `{"result"}` line.
// Usage: twin_main.ts '<fault plan>' '<request>'. The fault plan is a JSON
// object: `store` is "sqlite" (default) or "memory", `catalog` lists
// `{call,status}` faults, and `writes` lists the numbered store writes that
// fail with a retryable error.
import { DatabaseSync } from "node:sqlite";
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect";
import { Catalog } from "./contracts.ts";
import { Runtime } from "./host.effi.ts";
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
  writes: Schema.optionalKey(Schema.Array(Schema.Number)),
});
const [planText = "{}", requestText = "{}"] = Deno.args;
const plan = Schema.decodeUnknownSync(Plan)(JSON.parse(planText));
const request: unknown = JSON.parse(requestText);

const print = (line: unknown) => console.log(JSON.stringify(line));

async function runOnSqlite() {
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
    const wrap = faultStoreConnection(plan.writes ?? [], store);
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
    const exit = await Effect.runPromiseExit(
      submit(request).pipe(Effect.provide(Layer.merge(runtime, price))),
    );
    // Reopen the file independently of the driver.
    const reopened = new DatabaseSync(databasePath);
    const rows = reopened.prepare("select sku, quantity, total from orders")
      .all().map((row) => ({ ...row }));
    reopened.close();
    print({ twin: "catalog", events: catalog.events });
    print({ twin: "store", events: store });
    return { exit, rows };
  } finally {
    await catalog.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
}

async function runInMemory() {
  const driver = makeDriver();
  const exit = await Effect.runPromiseExit(
    submit(request).pipe(Effect.provide(driver.layer)),
  );
  print({ twin: "store", events: driver.events });
  return { exit, rows: driver.committed };
}

const { exit, rows } = plan.store === "memory"
  ? await runInMemory()
  : await runOnSqlite();
if (Exit.isSuccess(exit)) {
  print({ result: { outcome: "success", receipt: exit.value, rows } });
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
