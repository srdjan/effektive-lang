import { Effect, Exit, Option, Schema } from "effect";
import {
  applyDiscount,
  BoundedCents,
  decodeDiscount,
  decodeRate,
  decodeRetry,
  DiscountFactor,
  effectiveRetries,
  InvertibleRate,
  parseRate,
  probabilityToPercent,
  reciprocal,
  UnitInterval,
} from "./domain.ts";

const program = Effect.gen(function* () {
  // 1. Schema.Finite rejects NaN, Infinity, -Infinity at boundary.
  const nanExit = yield* Effect.exit(decodeRate(Number.NaN));
  const infExit = yield* Effect.exit(decodeRate(Number.POSITIVE_INFINITY));
  const negInfExit = yield* Effect.exit(decodeRate(Number.NEGATIVE_INFINITY));
  const okRate = yield* decodeRate(0.25);

  // 2. NonZeroRate rejects 0 and NaN; reciprocal computes exact 1 / x.
  const zeroOpt = parseRate(0);
  const nonZeroOpt = parseRate(4);
  const inv = reciprocal(InvertibleRate.make(4));

  // 3. Strict vs non-strict float bounds: 0 passes UnitInterval, fails DiscountFactor.
  const zeroIsUnit = Schema.is(UnitInterval)(0);
  const zeroIsFactor = Schema.is(DiscountFactor)(0);
  const oneIsFactor = Schema.is(DiscountFactor)(1);

  // 4. Bounded rounding returns exact safe int without $int wrapper.
  const pct = probabilityToPercent(UnitInterval.make(0.375));

  // 5. Tag-coupled Discount invariant at boundary & branch proof.
  const pctDiscount = yield* decodeDiscount({ kind: "percent", amount: 25 });
  const fixedDiscount = yield* decodeDiscount({ kind: "fixed", amount: 500 });
  const badPctExit = yield* Effect.exit(
    decodeDiscount({ kind: "percent", amount: 150 }),
  );
  const base = BoundedCents.make(2000);
  const pctApplied = applyDiscount(base, pctDiscount);
  const fixedApplied = applyDiscount(base, fixedDiscount);

  // 6. Boolean-coupled RetryConfig invariant at boundary & branch proof.
  const activeRetry = yield* decodeRetry({ active: true, retries: 3 });
  const inactiveRetry = yield* decodeRetry({ active: false, retries: 0 });
  const badRetryExit = yield* Effect.exit(
    decodeRetry({ active: true, retries: 0 }),
  );

  console.log(
    JSON.stringify({
      finiteRejectsBad: Exit.isFailure(nanExit) && Exit.isFailure(infExit) &&
        Exit.isFailure(negInfExit),
      okRate,
      zeroOptNone: Option.isNone(zeroOpt),
      nonZeroOptSome: Option.isSome(nonZeroOpt),
      inv,
      zeroIsUnit,
      zeroIsFactor,
      oneIsFactor,
      pct,
      pctApplied,
      fixedApplied,
      badPctRejected: Exit.isFailure(badPctExit),
      activeRetries: effectiveRetries(activeRetry),
      inactiveRetries: effectiveRetries(inactiveRetry),
      badRetryRejected: Exit.isFailure(badRetryExit),
    }),
  );
});

await Effect.runPromise(program);
