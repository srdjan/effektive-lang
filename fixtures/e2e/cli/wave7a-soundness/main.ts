import { Schema } from "effect";
import {
  combinePositive,
  joinItems,
  makeSealedPos,
  makeSmall,
  PositiveCents,
  scaleSquare,
  SmallPositive,
  splitEvenly,
} from "./domain.ts";

const decodeSmall = Schema.decodeUnknownSync(SmallPositive);
const decodePos = Schema.decodeUnknownSync(PositiveCents);

let rejectedZero = false;
try {
  decodeSmall(0);
} catch {
  rejectedZero = true;
}

let rejectedTooLarge = false;
try {
  decodeSmall(101);
} catch {
  rejectedTooLarge = true;
}

const p = decodePos(10);
const s = decodeSmall(40);
console.log(
  JSON.stringify({
    combined: combinePositive(p, 5),
    split: splitEvenly(100, p, s),
    product: scaleSquare(p, s),
    joined: joinItems([7], [8, 9]),
    clamped: makeSmall(decodePos(250)),
    sealedPos: makeSealedPos(),
    rejectedZero: rejectedZero,
    rejectedTooLarge: rejectedTooLarge,
  }),
);
