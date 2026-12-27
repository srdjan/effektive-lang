import {
  ceiled,
  floored,
  PairInput,
  ProductInput,
  QuotientInput,
  rounded,
  roundedPair,
  roundedProduct,
  roundedQuotient,
  truncated,
} from "./math.ts";

function observe(value: () => number): number | string {
  try {
    return value();
  } catch (error) {
    if (error instanceof RangeError) return `${error.name}: ${error.message}`;
    throw error;
  }
}

const maximum = 9007199254740991;
const neighbor = 9007199254740990;
const rounding = [rounded, floored, ceiled, truncated].map((round) => [
  observe(() => round(maximum)),
  observe(() => round(-maximum)),
  round(neighbor),
  round(-neighbor),
]);
console.log(JSON.stringify({
  rounding,
  product: observe(() => roundedProduct(ProductInput.make(729327874877813))),
  quotient: observe(() =>
    roundedQuotient(QuotientInput.make(1188734128843697))
  ),
  pair: observe(() =>
    roundedPair(PairInput.make(94898366), PairInput.make(94898366))
  ),
}));
