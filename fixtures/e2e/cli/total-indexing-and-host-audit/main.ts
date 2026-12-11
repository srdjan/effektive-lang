import { Option, Schema } from "effect";
import {
  boundedSum,
  head,
  Int,
  NonEmpty,
  parseCount,
  Percent,
  pick,
  rawAdd,
  scaled,
} from "./app.ts";

// Safe widening `as unknown` stays permitted by `--audit-host`.
const rawPayload: unknown = JSON.parse('{"v": 42}') as unknown;
const payloadOk = typeof rawPayload === "object" && rawPayload !== null;

const decodeInt = Schema.decodeUnknownSync(Int);
const decodePercent = Schema.decodeUnknownSync(Percent);
const decodeNonEmpty = Schema.decodeUnknownSync(NonEmpty);

const xs = decodeNonEmpty([10, 20, 30]);
const negZero = parseCount(-0);
const negZeroNormalized = Option.isSome(negZero) &&
  Object.is(negZero.value, 0);

console.log(
  JSON.stringify({
    payloadOk,
    head: head(xs),
    pickValid: pick(xs, decodeInt(2)),
    pickOut: pick(xs, decodeInt(9)),
    trySafe: Option.getOrElse(parseCount(42), () => -1),
    negZeroNormalized,
    tryFracNone: Option.isNone(parseCount(1.5)),
    tryNaNNone: Option.isNone(parseCount(Number.NaN)),
    tryInfNone: Option.isNone(parseCount(Number.POSITIVE_INFINITY)),
    tryBigNone: Option.isNone(parseCount(1e20)),
    boundedSum: boundedSum(decodeInt(40), decodeInt(60)),
    scaled: scaled(decodePercent(12), decodePercent(10)),
    rawAdd: rawAdd(decodeInt(7), decodeInt(8)),
  }),
);
