import { Effect, Option } from "effect";
import {
  eqErr,
  eqList,
  eqOpt,
  eqPair,
  eqShape,
  eqTuple,
  mkBoom,
  nePair,
  readWire,
  writeWire,
} from "./domain.ts";

const decodedNull = await Effect.runPromise(
  readWire({ name: null, nick: null }),
);
const decodedSome = await Effect.runPromise(
  readWire({ name: "Ada", nick: "A" }),
);
const encodedNull = await Effect.runPromise(writeWire({ name: Option.none() }));
const encodedSome = await Effect.runPromise(
  writeWire({ name: Option.some("Ada"), nick: "A" }),
);

console.log(JSON.stringify({
  decodedNullIsNone: Option.isNone(decodedNull.name),
  decodedNullHasNick: Object.hasOwn(decodedNull, "nick"),
  decodedSomeName: Option.getOrUndefined(decodedSome.name),
  decodedSomeNick: decodedSome.nick,
  encodedNull,
  encodedSome,
  recSameKeyOrder: eqPair({ a: 1, b: "x" }, { b: "x", a: 1 }),
  recDiff: nePair({ a: 1, b: "x" }, { a: 2, b: "x" }),
  shapeSame: eqShape(
    { _tag: "domain#Circle", radius: 5 },
    { _tag: "domain#Circle", radius: 5 },
  ),
  shapeDiff: eqShape(
    { _tag: "domain#Circle", radius: 5 },
    { _tag: "domain#Square", side: 5 },
  ),
  optSame: eqOpt(
    Option.some({ a: 1, b: "x" }),
    Option.some({ a: 1, b: "x" }),
  ),
  optNone: eqOpt(Option.none(), Option.none()),
  optMixed: eqOpt(Option.some({ a: 1, b: "x" }), Option.none()),
  listSame: eqList([{ a: 1, b: "x" }], [{ a: 1, b: "x" }]),
  listDiff: eqList([{ a: 1, b: "x" }], [{ a: 1, b: "y" }]),
  tupleSame: eqTuple([1, Option.some("ok")], [1, Option.some("ok")]),
  tupleDiff: eqTuple([1, Option.some("ok")], [1, Option.none()]),
  errSame: eqErr(mkBoom(404, ["a", "b"]), mkBoom(404, ["a", "b"])),
  errDiff: eqErr(mkBoom(404, ["a"]), mkBoom(500, ["a"])),
}));
