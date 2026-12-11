// Runtime behavior of `random()` and `randomInt`. Each test compiles
// one module with independent validation, type-checks the emitted TypeScript
// under the strict target options, and runs it under Random.withSeed.

import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/mod.ts";
import { compileStrictTarget } from "./target_helpers.ts";

const SOURCE = `type Int = int
type Num = number
export const unit = (): Num ~> random()
export const roll = (a: Int, b: Int): Int ~> if (a < b) { randomInt(a, b) } else { a }
`;

async function compileAndRun(run: string): Promise<unknown> {
  return JSON.parse(
    await compileStrictTarget(
      { "main.eff": SOURCE },
      ["main.eff"],
      run,
      "effektive-random-",
    ),
  );
}

const DRAWS = `import { Effect, Random } from "effect";
import { unit, roll } from "./main.ts";
const ints = Effect.all([roll(0, 3), roll(0, 3), roll(0, 3), roll(0, 3), roll(0, 3), roll(0, 3), roll(0, 3), roll(0, 3)]);
const units = Effect.all([unit(), unit(), unit(), unit()]);
const draw = Effect.all({ ints, units });
const run = (seed: number) => Effect.runPromise(draw.pipe(Random.withSeed(seed)));
console.log(JSON.stringify({ first: await run(42), again: await run(42), other: await run(43) }));
`;

Deno.test("a fixed seed gives a literal randomInt and random() sequence", async () => {
  const result = await compileAndRun(DRAWS);
  // The literal randomInt(0, 3) values for seed 42 hold 0, 1 and 2 and no
  // other value: these values show the half-open bound [0, 3).
  const seed42 = {
    ints: [0, 2, 0, 0, 0, 1, 1, 1],
    units: [
      0.09487908866581074,
      0.43891319506233695,
      0.44887838124951485,
      0.9877134572415172,
    ],
  };
  assertEquals(result, {
    first: seed42,
    again: seed42,
    other: {
      ints: [1, 1, 0, 0, 1, 2, 0, 1],
      units: [
        0.870645898947423,
        0.5705898295241468,
        0.5472878282694575,
        0.38190712548633166,
      ],
    },
  });
});

Deno.test("randomInt with unproved or invalid bounds is rejected at compile time", () => {
  const rejected = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "main.eff": [
        "type Int = int",
        "export const equal = (): Int ~> randomInt(5, 5)",
        "export const reversed = (): Int ~> randomInt(5, 2)",
        "export const unguarded = (a: Int, b: Int): Int ~> randomInt(a, b)",
      ].join("\n"),
    }),
    "",
    ["main.eff"],
  );
  assert(rejected.ok);
  assertEquals(
    rejected.value.diagnostics.map((d) => d.code),
    ["type-mismatch/013", "type-mismatch/013", "type-mismatch/013"],
  );
});
