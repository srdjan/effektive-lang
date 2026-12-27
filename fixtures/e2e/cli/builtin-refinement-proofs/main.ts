import { Effect, Random } from "effect";
import * as A from "./app.ts";

const rolled = await Effect.runPromise(
  A.roll(0, 10).pipe(Random.withSeed(42)),
);
const napOk = await Effect.runPromise(A.nap(0));
const napNeg = await Effect.runPromise(A.nap(-5));
const timedVal = await Effect.runPromise(A.timed({ ms: 100 }));
const pairVal = await Effect.runPromise(A.racePair());
const manyEmpty = await Effect.runPromise(A.raceMany([]));
const manyOne = await Effect.runPromise(A.raceMany([Effect.succeed(9)]));

console.log(JSON.stringify({
  safeDiv: A.safeDiv(-7, 2),
  directDiv: A.directDiv(9),
  guardedRem: [A.guardedRem(-7, 3), A.guardedRem(7, 0)],
  matchedDiv: [A.matchedDiv(15, 4), A.matchedDiv(15, 0)],
  scaleDuration: [A.scaleDuration(1000, 3), A.scaleDuration(1000, 0)],
  napOk,
  napNeg,
  timedVal,
  rolled,
  pairVal,
  manyEmpty,
  manyOne,
  bounded: [A.half(100), A.half(1), A.digit(99), A.md(-8), A.md(13)],
}));
