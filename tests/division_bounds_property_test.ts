// Property test for the bounds of `%` and `div`. Each case gives the operands
// random ranges, and brute force computes every result. The checker must refuse
// a target that excludes a result, and must prove the documented bounds when
// both ranges are closed. The independent validator must accept each proof.
import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { checkProject, lowerModule, memoryHost } from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";

/** An operand range. An absent end is open. */
type Range = { readonly lo?: number; readonly hi?: number };
type Operator = "%" | "div";

/** Values past this distance stand for the open end of a range. */
const WINDOW = 60;

function values(range: Range): number[] {
  const lo = range.lo ?? -WINDOW;
  const hi = range.hi ?? WINDOW;
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
}

function results(operator: Operator, a: Range, b: Range): number[] {
  return values(a).flatMap((x) =>
    values(b).map((y) => (operator === "%" ? x % y : Math.trunc(x / y)) + 0)
  );
}

/** The documented bounds for two closed ranges. */
function documented(
  operator: Operator,
  a: Required<Range>,
  b: Required<Range>,
): Required<Range> {
  const all = results(operator, a, b);
  if (operator === "div") {
    return { lo: Math.min(...all), hi: Math.max(...all) };
  }
  const limit = Math.max(Math.abs(b.lo), Math.abs(b.hi)) - 1;
  return {
    lo: Math.max(-limit, Math.min(a.lo, 0)),
    hi: Math.min(limit, Math.max(a.hi, 0)),
  };
}

function type(name: string, range: Range): string {
  const parts = [
    ...(range.lo === undefined ? [] : [`n >= ${range.lo}`]),
    ...(range.hi === undefined ? [] : [`n <= ${range.hi}`]),
  ];
  return parts.length === 0
    ? `type ${name} = int\n`
    : `type ${name} = int where (n) => ${parts.join(" && ")}\n`;
}

/** One exported function for each target, over the same operands. */
function program(
  operator: Operator,
  a: Range,
  b: Range,
  targets: Readonly<Record<string, Range>>,
): string {
  const call = operator === "%" ? "Int(a) % Int(b)" : "div(Int(a), Int(b))";
  return "type Int = int\n" + type("A", a) + type("B", b) +
    Object.entries(targets).map(([name, range]) =>
      type(name, range) +
      `export const f${name} = (a: A, b: B): ${name} => ${name}(${call})\n`
    ).join("");
}

function check(source: string) {
  const files = { "effektive.json": "{}", "m.eff": source };
  const checked = checkProject(memoryHost(files), "", ["m.eff"]);
  assert(checked.ok, JSON.stringify(checked));
  return { checked: checked.value, sources: new Map(Object.entries(files)) };
}

/** The targets whose adoption the checker refuses. */
function refused(source: string): string[] {
  return check(source).checked.diagnostics.map((d) => {
    assertEquals(d.code, "type-mismatch/013", `${d.message}\n${source}`);
    return /=> (\w+)\(/.exec(
      source.slice(source.lastIndexOf("\n", d.span.start)),
    )
      ?.[1] ?? "?";
  });
}

function assertValid(source: string): void {
  const { checked, sources } = check(source);
  const lowered = lowerModule(checked, "m");
  assert(lowered.ok, `${JSON.stringify(lowered)}\n${source}`);
  assertEquals(validateModule(lowered.value, sources), [], source);
}

function closed(random: () => number, from: number, to: number) {
  const pick = () => from + Math.floor(random() * (to - from + 1));
  const x = pick();
  const y = pick();
  return { lo: Math.min(x, y), hi: Math.max(x, y) };
}

for (const operator of ["%", "div"] as const) {
  Deno.test(`bounds of ${operator}: closed ranges prove the documented bounds and nothing false`, () => {
    const random = makeRandom(operator === "%" ? 11 : 17);
    for (let i = 0; i < 40; i++) {
      const a = closed(random, -12, 12);
      const b = i % 2 === 0 ? closed(random, 1, 9) : closed(random, -9, -1);
      const all = results(operator, a, b);
      const claim = documented(operator, a, b);
      const source = program(operator, a, b, {
        Claim: claim,
        Above: { lo: Math.min(...all) + 1 },
        Below: { hi: Math.max(...all) - 1 },
      });
      assertEquals(refused(source), ["Above", "Below"], source);
      assertValid(program(operator, a, b, { Claim: claim }));
    }
  });

  Deno.test(`bounds of ${operator}: an open range gives no false bound`, () => {
    const random = makeRandom(operator === "%" ? 23 : 29);
    for (let i = 0; i < 60; i++) {
      const open = (range: Required<Range>): Range => {
        const side = Math.floor(random() * 3);
        return side === 0
          ? { lo: range.lo }
          : side === 1
          ? { hi: range.hi }
          : range;
      };
      const a = i % 5 === 0 ? {} : open(closed(random, -12, 12));
      // The divisor keeps the end that is nearest to zero.
      const far = closed(random, 1, 9);
      const b = i % 4 === 0
        ? { lo: far.lo }
        : i % 4 === 1
        ? { hi: -far.lo }
        : i % 4 === 2
        ? far
        : { lo: -far.hi, hi: -far.lo };
      const all = results(operator, a, b);
      const source = program(operator, a, b, {
        Above: { lo: Math.min(...all) + 1 },
        Below: { hi: Math.max(...all) - 1 },
      });
      assertEquals(refused(source), ["Above", "Below"], source);
    }
  });
}

Deno.test("bounds of % and div: a dividend that is not negative is not exceeded", () => {
  const source = `type Int = int
type Natural = int where (n) => n >= 0
type Positive = int where (n) => n > 0
type NotAbove = { result: int, input: int } where (r) => r.result <= r.input
export const half = (a: Natural, b: Positive): NotAbove => {
  const q = div(Int(a), Int(b))
  NotAbove({ result: q, input: Int(a) })
}
export const rest = (a: Natural, b: Positive): NotAbove => {
  const r = Int(a) % Int(b)
  NotAbove({ result: r, input: Int(a) })
}
export const afterBranch = (a: Int, b: Positive): Natural =>
  if (a < 0) { Natural(0) } else { Natural(a % Int(b)) }
`;
  assertValid(source);
});

Deno.test("bounds of %: a number operand gives no integer bound", () => {
  const source = `type Num = number
type Small = number where (n) => n <= 9
export const f = (a: Num): Small => Small(Num(a) % 10)
`;
  assertEquals(check(source).checked.diagnostics.map((d) => d.code), [
    "type-mismatch/013",
  ]);
});
