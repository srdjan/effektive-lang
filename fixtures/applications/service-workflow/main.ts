import { Effect, Layer } from "effect";
import { StoreLive } from "./adapter.ts";
import { makeDriver } from "./driver.ts";
import { submit } from "./workflow.ts";
const driver = makeDriver();
const receipt = await Effect.runPromise(
  submit({ sku: "book", quantity: 2 }).pipe(
    Effect.provide(Layer.provideMerge(StoreLive, driver.layer)),
  ),
);
console.log(
  JSON.stringify({
    receipt,
    committed: driver.committed,
    active: driver.active.size,
  }),
);
