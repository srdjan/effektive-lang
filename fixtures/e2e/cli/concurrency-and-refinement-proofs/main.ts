import { Effect, Layer } from "effect";
import {
  allConcurrent,
  Cache,
  filterMax5,
  prependNonEmpty,
  raceMapped,
  raceSafe,
  retriedRead,
  sumConcurrent,
  Transient,
} from "./app.ts";

let reads = 0;
const LiveCache = Layer.succeed(Cache)({
  read: () =>
    Effect.suspend(() => {
      reads += 1;
      return reads < 2
        ? Effect.fail(new Transient({ attempt: reads }))
        : Effect.succeed(99);
    }),
  warm: (n) => Effect.succeed(n),
});

const retried = await Effect.runPromise(
  retriedRead().pipe(Effect.provide(LiveCache)),
);
const readsAfterRetry = reads;
const raced = await Effect.runPromise(
  raceSafe().pipe(Effect.provide(LiveCache)),
);
const mapped = await Effect.runPromise(raceMapped([7, 8, 9]));
const summed = await Effect.runPromise(sumConcurrent([1, 2, 3, 4]));
const combined = await Effect.runPromise(allConcurrent());

console.log(JSON.stringify({
  retried,
  reads: readsAfterRetry,
  racedIsValid: raced === 99 || raced === 42,
  mappedInList: mapped === 7 || mapped === 8 || mapped === 9,
  prepended: prependNonEmpty([2, 3]),
  filtered: filterMax5([-1, 2, 0, 5]),
  summed,
  combined,
}));
