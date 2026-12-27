import { Effect, Layer } from "effect";
import {
  adder,
  Busy,
  Cents,
  choose,
  counted,
  Flag,
  isSmall,
  large,
  lengths,
  nested,
  parsed,
  patient,
  prices,
  sorted,
  Tax,
  Till,
  total,
  withTax,
} from "./app.ts";

const yes = Flag.make(true);
const no = Flag.make(false);
let reads = 0;
const till = Layer.succeed(Till)({
  read: () =>
    Effect.suspend(() => {
      reads += 1;
      return reads < 3
        ? Effect.fail(new Busy({}))
        : Effect.succeed(Cents.make(reads));
    }),
});

const line = await Effect.runPromise(parsed({ price: 4, name: "tea" }));
console.log(JSON.stringify({
  parsed: line,
  total: total(line._tag === "Some" ? [line.value, nested(no)] : []),
  choose: [choose(yes), choose(no)],
  adder: adder()(Cents.make(5)),
  sorted: sorted(),
  large: large(),
  lengths: lengths([nested(yes).name]),
  isSmall: isSmall(Cents.make(5)),
  prices: prices(),
  withTax: withTax(Tax.make(2)),
  counted: await Effect.runPromise(counted()),
  patient: await Effect.runPromise(
    patient(nested(yes).name).pipe(Effect.provide(till)),
  ),
}));
