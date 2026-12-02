// @light-fp adapter
// The entry module of the end-to-end scenarios. Argument 1 is the fault plan
// as JSON, for example `{"failPull":3}`. The module runs one stream of five
// items against the twin, then prints one JSON line for the twin event log and
// one final result line. A failed stream exits with code 1.
import { Cause, Effect, Option } from "effect";
import { InputFailure } from "./contracts.ts";
import { runProcessor } from "./processor.ts";
import { type FaultPlan, makeStreamTwin } from "./twins.ts";

const plan = JSON.parse(Deno.args[0] ?? "{}") as FaultPlan;
const twin = makeStreamTwin(plan, 5);
const exit = await Effect.runPromiseExit(
  runProcessor().pipe(Effect.provide(twin.layer)),
);
console.log(JSON.stringify({ twin: "stream", events: twin.events }));
if (exit._tag === "Success") {
  console.log(JSON.stringify({
    result: "completed",
    batches: twin.batches.map((batch) => batch.map((item) => item.value)),
    active: twin.active(),
  }));
} else {
  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  console.log(JSON.stringify({
    result: "failed",
    error: error instanceof InputFailure ? "InputFailure" : "other",
    stage: error instanceof InputFailure ? error.stage : null,
    batches: twin.batches.map((batch) => batch.map((item) => item.value)),
    active: twin.active(),
  }));
  Deno.exit(1);
}
