import { Effect, Layer } from "effect";
import { Clock } from "./ports.ts";
import { area, fromUserClock, prefixId } from "./deterministic.ts";
import { nextRoll, portTime, systemTime } from "./app.ts";

const FixedClock = Layer.succeed(Clock)({
  tick: () => Effect.succeed(1_700_000_000_000),
});

const fixed = await Effect.runPromise(
  fromUserClock().pipe(Effect.provide(FixedClock)),
);
const port = await Effect.runPromise(
  portTime().pipe(Effect.provide(FixedClock)),
);
const sys = await Effect.runPromise(systemTime());
const roll = await Effect.runPromise(nextRoll());

console.log(JSON.stringify({
  prefixId: prefixId("42"),
  area: area(6, 7),
  fixed,
  port,
  systemTimeIsPositiveInt: Number.isSafeInteger(sys) && sys > 0,
  rollInRange: Number.isSafeInteger(roll) && roll >= 1 && roll < 7,
}));
