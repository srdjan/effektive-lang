// @light-fp adapter
// The entry module of the end-to-end scenarios. It takes one JSON order input
// as its argument, decodes it, and walks the order through its states. Each
// result is one JSON line, and the final line names the state of the restored
// order. A rejected input exits with code 1.
import { Cause, Effect, Schema } from "effect";
import {
  cancelAny,
  decodeOrder,
  describe,
  encodeOrder,
  fromInput,
  pay,
  ship,
  stateOf,
} from "./orders.ts";

const input: unknown = JSON.parse(Deno.args[0] ?? "null");
const decoded = await Effect.runPromiseExit(
  Effect.suspend(() => fromInput(input)),
);
if (decoded._tag === "Failure") {
  const error = Cause.squash(decoded.cause);
  console.log(JSON.stringify({
    result: "rejected",
    error: error instanceof Schema.SchemaError ? "SchemaError" : "other",
  }));
  Deno.exit(1);
}
const pending = decoded.value;
const paid = pay(pending, { number: "R1" });
const shipped = ship(paid, { code: "T1" });
const encoded = await Effect.runPromise(encodeOrder(shipped));
const restored = await Effect.runPromise(
  decodeOrder(JSON.parse(JSON.stringify(encoded))),
);
const cancelled = await Effect.runPromiseExit(
  cancelAny(shipped, { note: "late" }),
);
console.log(JSON.stringify({
  states: [pending, paid, shipped].map(stateOf),
  encoded,
  restored: describe(restored),
  cancelShipped: cancelled._tag,
}));
console.log(JSON.stringify({ result: stateOf(restored), id: restored.id }));
