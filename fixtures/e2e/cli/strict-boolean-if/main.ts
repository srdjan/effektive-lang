import { Effect, Option } from "effect";
import {
  combined,
  compare,
  decide,
  Flags,
  fromHost,
  optional,
} from "./branches.ts";

function outcome(run: () => string): string {
  try {
    return run();
  } catch (error) {
    return String(error);
  }
}

async function observe(value: boolean) {
  const events: string[] = [];
  const live = {
    read: () =>
      Effect.sync(() => {
        events.push("read");
        return value;
      }),
    on: () =>
      Effect.sync(() => {
        events.push("on");
        return "on";
      }),
    off: () =>
      Effect.sync(() => {
        events.push("off");
        return "off";
      }),
  };
  const result = await Effect.runPromise(
    Effect.provideService(fromHost(), Flags, live),
  );
  return { result, events };
}

const invalid = 1 as unknown as boolean;
const invalidFalsy = 0 as unknown as boolean;
console.log(JSON.stringify({
  direct: [decide(true), decide(false)],
  invalid: outcome(() => decide(invalid)),
  invalidFalsy: outcome(() => decide(invalidFalsy)),
  invalidLogicalResult: outcome(() => combined(invalid, false)),
  strictComparison: compare(invalid),
  optional: optional(Option.none()),
  on: await observe(true),
  off: await observe(false),
  defect: await observe(invalid),
}));
