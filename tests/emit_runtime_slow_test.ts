// Slow tests of the emitter: data values, and running the emitted
// examples. Each test copies a fixture project to a temporary directory, builds
// there, and runs `deno check`, `deno fmt`, or `deno run` on the result.
// Nothing is written under fixtures/.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import { emitProject } from "../src/core/typescript.ts";
import { withTempDir } from "../scripts/lib.ts";
import { copyDirectory, FIXTURES } from "./helpers.ts";
import { runScript } from "./process_helpers.ts";
import { compileStrictTarget, runStrictTarget } from "./target_helpers.ts";
import {
  build,
  buildExamples,
  buildForms,
  buildMain,
  withTemporary,
} from "./emit_slow_helpers.ts";

Deno.test("data values carry a tag, keep it when widened, and round trip through a schema", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/forms/", FIXTURES), dir);
    build(dir, ["data-types.eff"]);
    const result = await runScript(
      dir,
      `
import { Effect } from "effect";
import * as M from "./data-types.ts";
const user = M.make();
const encoded = await Effect.runPromise(M.encodeUser(user));
const decoded = await Effect.runPromise(M.decodeUser(encoded));
const rejected = await Effect.runPromise(Effect.flip(M.decodeUser({ id: "u1", name: "Ann" })));
console.log(JSON.stringify({
  user,
  plain: M.plain(user),
  twin: M.twin(user),
  piped: M.piped(),
  renamed: M.rename(user, "Bo"),
  mark: M.mark(),
  encoded,
  decoded,
  untaggedRejected: rejected._tag,
}));
`,
    );
    const ann = { _tag: "data-types#User", id: "u1", name: "Ann" };
    assertEquals(result, {
      user: ann,
      plain: ann,
      twin: { _tag: "data-types#Twin", id: "u1", name: "Ann" },
      piped: { _tag: "data-types#Pin", id: "p1" },
      renamed: { ...ann, name: "Bo" },
      mark: { _tag: "data-types#Marker" },
      encoded: ann,
      decoded: ann,
      untaggedRejected: "SchemaError",
    });
  });
});

const WIDENED_RECORDS = [
  "type Int = int",
  "type Text = string",
  "tagged type A = { x: Int }",
  "tagged type B = { x: Int }",
  "tagged type C = { inner: { x: Int }, label: Text }",
  "type Variants = A | B | C",
  "const fieldsSchema: Schema<{ x: Int }> = schema()",
  "export const make = (x: Int): A => A({ x: x })",
  "export const widen = (a: A): B => B(a)",
  "export const update = (a: A): B => B({ ...a, x: 9 })",
  'export const nested = (a: A): C => C({ inner: a, label: "n" })',
  "export const encodeFields = (a: A): { x: Int } fails SchemaError ~>",
  "  schemaEncode(fieldsSchema, a)",
  "",
].join("\n");

Deno.test("a widened record value constructs another nominal type, in a copy, an update, and a nested field, and encodes without its tag", async () => {
  await withTemporary(async (dir) => {
    buildMain(dir, WIDENED_RECORDS);
    const result = await runScript(
      dir,
      `
import { Effect } from "effect";
import * as M from "./main.ts";
const a = M.make(1);
console.log(JSON.stringify({
  widen: M.widen(a),
  update: M.update(a),
  nested: M.nested(a),
  encoded: await Effect.runPromise(M.encodeFields(a)),
  source: a,
}));
`,
    );
    assertEquals(result, {
      widen: { _tag: "main#B", x: 1 },
      update: { _tag: "main#B", x: 9 },
      nested: { _tag: "main#C", inner: { x: 1 }, label: "n" },
      encoded: { x: 1 },
      source: { _tag: "main#A", x: 1 },
    });
  });
});

Deno.test("nominal operators compare and compute on the base value at run time", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/nominal-operators/", FIXTURES), dir);
    build(dir, ["main.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./main.ts";
const total = M.Cents.make(21);
console.log(JSON.stringify({
  text: M.asText(M.UserId.make("u1")),
  greet: M.greet(M.UserId.make("u1")),
  first: [M.isFirst(M.UserId.make("u1")), M.isFirst(M.UserId.make("u2"))],
  positive: [M.positive(total), M.positive(M.Cents.make(0))],
  double: M.double(total),
  shifted: M.shifted(total),
  half: M.half(total),
  square: M.square(total),
  sum: M.sum(total, total),
}));
`,
    );
    assertEquals(result, {
      text: "u1",
      greet: "u1!",
      first: [true, false],
      positive: [true, false],
      double: 42,
      shifted: 26,
      half: 10.5,
      square: 441,
      sum: 42,
    });
  });
});

Deno.test("unary operators compute on the base value at run time", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["unary.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./unary.ts";
console.log(JSON.stringify({
  negate: M.negate(5),
  negateZeroIsZero: Object.is(M.negate(0), 0),
  negateNegative: M.negate(-5),
  invert: [M.invert(true), M.invert(false)],
  negateNumber: M.negateNumber(2.5),
  scale: M.scale(2, 3),
  twice: M.twice(4),
  gap: M.gap(1, 2),
  mirror: M.mirror(-5),
  below: M.below(7),
  negateCents: M.negateCents(250),
}));
`,
    );
    assertEquals(result, {
      negate: -5,
      negateZeroIsZero: true,
      negateNegative: 5,
      invert: [false, true],
      negateNumber: -2.5,
      scale: -6,
      twice: 4,
      gap: 3,
      mirror: 5,
      below: -7,
      negateCents: -250,
    });
  });
});

Deno.test("a negative literal pattern selects its arm at run time", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["negative-pattern.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./negative-pattern.ts";
console.log(JSON.stringify({
  minusOne: M.sign(-1),
  zero: M.sign(0),
  one: M.sign(1),
  minusOneAndHalf: M.half(-1.5),
  oneAndHalf: M.half(1.5),
}));
`,
    );
    assertEquals(result, {
      minusOne: "negative one",
      zero: "zero",
      one: "other",
      minusOneAndHalf: "minus one and a half",
      oneAndHalf: "other",
    });
  });
});

Deno.test("an int remainder takes the sign of the dividend and never gives -0", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["remainder.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./remainder.ts";

console.log(JSON.stringify({
  positive: M.rest(7, 3),
  negativeDividend: M.rest(-7, 3),
  negativeDivisor: M.rest(7, -3),
  exact: M.rest(-6, 3),
  exactIsPositiveZero: Object.is(M.rest(-6, 3), 0),
  cents: [M.cents(7, 3), M.restCents(8, 5), M.odd(5), M.wrap(4)],
  sum: M.sum(1, 7, 4),
  chain: M.chain(7, 4, 2),
  nested: M.nested(10, 7, 4),
  fraction: M.fraction(7.5, 2),
  mixed: M.mixed(7.5),
  fractionChain: M.fractionChain(7.5, 2, 3),
  numberZeroIsNaN: Object.is(M.fraction(1, 0), NaN),
  numberNegativeZero: Object.is(M.fraction(-5.5, 5.5), -0),
  intByZeroGuarded: M.rest(7, 0),
  centsByZeroGuarded: M.wrap(0),
}));
`,
    );
    assertEquals(result, {
      positive: 1,
      negativeDividend: -1,
      negativeDivisor: 1,
      exact: 0,
      exactIsPositiveZero: true,
      cents: [1, 3, 1, 3],
      sum: 4,
      chain: 6,
      nested: 1,
      fraction: 1.5,
      mixed: 1.5,
      fractionChain: 4.5,
      numberZeroIsNaN: true,
      numberNegativeZero: true,
      intByZeroGuarded: 0,
      centsByZeroGuarded: 0,
    });
  });
});

Deno.test("div truncates toward zero, and the rounding builtins give an int with no -0", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["numbers.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./numbers.ts";

function message(run: () => number): string {
  try {
    run();
    return "no throw";
  } catch (e) {
    return e instanceof RangeError ? e.message : "other";
  }
}
console.log(JSON.stringify({
  quotient: [
    M.quotient(7, 2),
    M.quotient(-7, 2),
    M.quotient(7, -2),
    M.quotient(9007199254740991, 2),
  ],
  share: M.share(250),
  cut: M.cut(1999),
  area: M.area(-7, 2),
  areaZero: M.area(-7, 0),
  whole: [M.whole(-2.7), M.whole(2.7)],
  down: [M.down(-2.5), M.down(2.5)],
  up: [M.up(-2.5), M.up(2.5)],
  near: [M.near(2.5), M.near(-2.5), M.near(0.49999999999999994), M.near(-2.4)],
  toCents: M.toCents(19.99),
  nearScaled: M.nearScaled(3),
  nested: M.nested(5.5),
  ceilIsPositiveZero: Object.is(M.up(-0.5), 0),
  truncIsPositiveZero: Object.is(M.whole(-0.4), 0),
  floorIsPositiveZero: Object.is(M.down(-0), 0),
  roundIsPositiveZero: [Object.is(M.near(-0.4), 0), Object.is(M.near(-0), 0)],
  quotientIsPositiveZero: Object.is(M.quotient(-1, 2), 0),
  roundOverflow: message(() => M.near(1e300)),
  roundNaN: message(() => M.near(NaN)),
  roundInfinity: message(() => M.near(-Infinity)),
  truncOverflow: message(() => M.whole(1e300)),
  floorNaN: message(() => M.down(NaN)),
  ceilInfinity: message(() => M.up(Infinity)),
}));
`,
    );
    assertEquals(result, {
      quotient: [3, -3, -3, 4503599627370495],
      share: 225,
      cut: 19,
      area: -7,
      areaZero: 0,
      whole: [-2, 2],
      down: [-3, 2],
      up: [-2, 3],
      near: [3, -3, 0, -2],
      toCents: 20,
      nearScaled: 5,
      nested: 3,
      ceilIsPositiveZero: true,
      truncIsPositiveZero: true,
      floorIsPositiveZero: true,
      roundIsPositiveZero: [true, true],
      quotientIsPositiveZero: true,
      roundOverflow: "int overflow",
      roundNaN: "int overflow",
      roundInfinity: "int overflow",
      truncOverflow: "int overflow",
      floorNaN: "int overflow",
      ceilInfinity: "int overflow",
    });
  });
});

Deno.test("text gives the JavaScript form of a number or a boolean, and len counts UTF-16 code units", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["text.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./text.ts";

console.log(JSON.stringify({
  int: M.fromInt(42),
  negative: M.fromNumber(-1.5),
  flag: [M.fromFlag(true), M.fromFlag(false)],
  large: M.fromNumber(1e21),
  sum: M.fromNumber(0.1 + 0.2),
  cents: M.fromCents(1999),
  label: M.label(7),
  accented: M.size("h\\u00e9llo"),
  decomposed: M.size("he\\u0301llo"),
  emoji: M.size("\\u{1F600}"),
  empty: M.size(""),
  array: M.count([1, 2, 3]),
  name: M.nameSize("abc"),
  joined: M.joined("ab", "cde"),
}));
`,
    );
    assertEquals(result, {
      int: "42",
      negative: "-1.5",
      flag: ["true", "false"],
      large: "1e+21",
      sum: "0.30000000000000004",
      cents: "1999",
      label: "n=7",
      accented: 5,
      decomposed: 6,
      emoji: 2,
      empty: 0,
      array: 3,
      name: 3,
      joined: 5,
    });
  });
});

Deno.test("at gives Some for an index in range and None for an index out of range", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["at.eff"]);
    const result = await runScript(
      dir,
      `
import { Option } from "effect";
import * as M from "./at.ts";

const show = (o: Option.Option<number>) =>
  Option.isSome(o) ? { some: o.value } : { none: true };

console.log(JSON.stringify({
  second: show(M.second()),
  three: show(M.pick([10, 20, 30], 3)),
  negative: show(M.pick([10, 20, 30], -1)),
  last: show(M.pick([10, 20, 30], 2)),
  empty: show(M.pick([], 0)),
  firstOf: M.first([7, 8]),
  firstOfEmpty: M.first([]),
  priced: show(M.priced([1999])),
  matchSome: M.describe([5, 6], 1),
  matchNone: M.describe([5, 6], 2),
  matchNegative: M.describe([5, 6], -1),
  noneElement: Option.isSome(M.head([Option.none(), Option.some(1)])) ? { someNone: Option.isNone(Option.getOrThrow(M.head([Option.none(), Option.some(1)]))) } : { none: true },
}));
`,
    );
    assertEquals(result, {
      second: { some: 20 },
      three: { none: true },
      negative: { none: true },
      last: { some: 30 },
      empty: { none: true },
      firstOf: 7,
      firstOfEmpty: 0,
      priced: { some: 1999 },
      matchSome: 6,
      matchNone: -1,
      matchNegative: -1,
      noneElement: { someNone: true },
    });
  });
});

Deno.test("a data value with a missing optional prototype-named field nests in another data value", async () => {
  await withTemporary(async (dir) => {
    buildMain(
      dir,
      [
        "type Text = string",
        "export tagged type Tok = { label: Text, toString?: Text }",
        "export type Toks = Tok[]",
        "export tagged type Box = { tok: Tok, all: Toks, maybe: Option<Tok> }",
        "type Records = Tok | Box",
        "export const tok = (l: Text): Tok => Tok({ label: l })",
        'export const box = (): Box => Box({ tok: tok("a"), all: [tok("b")], maybe: Some(tok("c")) })',
        "",
      ].join("\n"),
    );
    const result = await runScript(
      dir,
      `
import { box } from "./main.ts";
console.log(JSON.stringify(box()));
`,
    );
    assertEquals(result, {
      _tag: "main#Box",
      tok: { _tag: "main#Tok", label: "a" },
      all: [{ _tag: "main#Tok", label: "b" }],
      maybe: {
        _id: "Option",
        _tag: "Some",
        value: { _tag: "main#Tok", label: "c" },
      },
    });
  });
});

Deno.test("a widened record value with a nested optional prototype-named field loses its tag and keeps the field adapter", async () => {
  await withTemporary(async (dir) => {
    buildMain(
      dir,
      [
        "type Text = string",
        "export tagged type Tok = { label: Text, toString?: Text }",
        "export type Toks = Tok[]",
        "export tagged type Box = { tok: Tok, all: Toks, maybe: Option<Tok> }",
        "export tagged type Boxed = { tok: Tok, all: Toks, maybe: Option<Tok> }",
        "type Records = Tok | Box | Boxed",
        "export const tok = (l: Text): Tok => Tok({ label: l })",
        'export const box = (): Box => Box({ tok: tok("a"), all: [tok("b")], maybe: Some(tok("c")) })',
        "export const rebox = (b: Box): Boxed => Boxed(b)",
        "",
      ].join("\n"),
    );
    const result = await runScript(
      dir,
      `
import { box, rebox } from "./main.ts";
console.log(JSON.stringify(rebox(box())));
`,
    );
    assertEquals(result, {
      _tag: "main#Boxed",
      tok: { _tag: "main#Tok", label: "a" },
      all: [{ _tag: "main#Tok", label: "b" }],
      maybe: {
        _id: "Option",
        _tag: "Some",
        value: { _tag: "main#Tok", label: "c" },
      },
    });
  });
});

Deno.test("a match over data and error types selects the arm by tag", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/forms/", FIXTURES), dir);
    build(dir, ["data-types.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./data-types.ts";
const user = M.make();
console.log(JSON.stringify({
  circle: M.describe(M.circle()),
  square: M.describe(M.square()),
  lax: [M.circular(M.circle()), M.circular(M.square())],
  outcome: [M.outcome(M.Circle.make({ radius: "r" })), M.outcome(M.reject(user))],
  kind: [M.kind(M.mark()), M.kind(M.Circle.make({ radius: "r" }))],
}));
`,
    );
    assertEquals(result, {
      circle: "r",
      square: "s",
      lax: ["r", "other"],
      outcome: ["r", "no"],
      kind: ["marker", "r"],
    });
  });
});

Deno.test("recursive data types build, encode, decode, and match", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/forms/", FIXTURES), dir);
    build(dir, ["recursive-data.eff"]);
    const result = await runScript(
      dir,
      `
import { Schema } from "effect";
import * as M from "./recursive-data.ts";
const tree = M.nested();
const list = M.two();
const forest = M.forest();
const roundTrip = <A, I>(schema: Schema.Codec<A, I>, value: A): A =>
  Schema.decodeUnknownSync(schema)(Schema.encodeSync(schema)(value));
const back = roundTrip(M.List, list);
console.log(JSON.stringify({
  tree: Schema.encodeSync(M.Tree)(tree),
  treeBack: roundTrip(M.Tree, tree),
  list: Schema.encodeSync(M.List)(list),
  listBack: back,
  length: [M.length(list), M.length(back), M.length(M.Nil.make({}))],
  forest: Schema.encodeSync(M.Forest)(forest),
  forestBack: roundTrip(M.Forest, forest)._tag,
  badTag: Schema.decodeUnknownExit(M.List)({ _tag: "recursive-data#Other" })._tag,
}));
`,
    );
    const nil = { _tag: "recursive-data#Nil" };
    const list = {
      _tag: "recursive-data#Cons",
      head: 1,
      tail: {
        _tag: "recursive-data#Cons",
        head: 2,
        tail: nil,
      },
    };
    // No union lists `Tree`, so it has no tag.
    const leaf = (label: string) => ({ label, children: [] });
    const tree = { label: "root", children: [leaf("a"), leaf("b")] };
    assertEquals(result, {
      tree,
      treeBack: tree,
      list,
      listBack: list,
      length: [2, 2, 0],
      forest: {
        _tag: "recursive-data#Forest",
        first: {
          _id: "Option",
          _tag: "Some",
          value: {
            _tag: "recursive-data#Node",
            rest: {
              _tag: "recursive-data#Forest",
              first: { _id: "Option", _tag: "None" },
            },
          },
        },
      },
      forestBack: "recursive-data#Forest",
      badTag: "Failure",
    });
  });
});

Deno.test("stored Effect values run twice after deferred construction", async () => {
  await withTemporary(async (dir) => {
    buildMain(
      dir,
      [
        "error Stop = {}",
        "export service Counter { next(): Int fails Stop }",
        "export service Factory { produce(): Effect<Int, Stop, Counter.next> }",
        "export const make = (): Effect<Int, Stop, Counter.next> => defer(Counter.next())",
        "export const fromHost = (): Int fails Stop with Counter.next | Factory.produce ~> run(Factory.produce())",
        "export const twice = (stored: Effect<Int, Stop, Counter.next>): Int fails Stop with Counter.next ~> {",
        "  const first = run(stored)",
        "  const second = run(stored)",
        "  first + second",
        "}",
        "type Int = int",
        "",
      ].join("\n"),
    );
    const result = await runScript(
      dir,
      `
import { Effect, Layer } from "effect";
import { Counter, make, twice } from "./main.ts";

let calls = 0;
const Live = Layer.succeed(Counter)({
  next: () => Effect.sync(() => ++calls),
});
const stored = make();
const before = calls;
const sum = Effect.runSync(twice(stored).pipe(Effect.provide(Live)));
console.log(JSON.stringify({ before, sum, calls }));
`,
    );
    assertEquals(result, { before: 0, sum: 3, calls: 2 });
  });
});

Deno.test("traverse runs sequentially and stops after a typed callback failure", async () => {
  await withTemporary(async (dir) => {
    buildMain(
      dir,
      [
        "error Stop = { at: int }",
        "service Probe { step(n: Int): Int fails Stop }",
        "export const run = (xs: Int[]): Int[] fails Stop with Probe.step ~> map(xs, (n) ~> Probe.step(n))",
        "export const pure = (xs: Int[]): Int[] ~> map(xs, (n) => n + 1, { concurrency: 1 })",
        "type Int = int",
        "",
      ].join("\n"),
    );
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer, Result } from "effect";
import { Probe, Stop, run, pure } from "./main.ts";

const calls: number[] = [];
const Live = Layer.succeed(Probe)({
  step: (n) => Effect.gen(function* () {
    calls.push(n);
    if (n === 3) return yield* Effect.fail(new Stop({ at: n }));
    return n * 2;
  }),
});
const empty = Effect.runSync(run([]).pipe(Effect.provide(Live)));
const success = Effect.runSync(run([1, 2]).pipe(Effect.provide(Live)));
const failed = Effect.runSyncExit(run([1, 2, 3, 4]).pipe(Effect.provide(Live)));
const found = Exit.isFailure(failed) ? Cause.findError(failed.cause) : undefined;
const stoppedAt = found !== undefined && Result.isSuccess(found) &&
    found.success instanceof Stop ? found.success.at : null;
console.log(JSON.stringify({ empty, success, stoppedAt, calls, pure: Effect.runSync(pure([1, 2])) }));
`,
    );
    assertEquals(result, {
      empty: [],
      success: [2, 4],
      stoppedAt: 3,
      calls: [1, 2, 1, 2, 3],
      pure: [2, 3],
    });
  });
});

Deno.test("effectful map, filter and fold run in order, stop at the first failure, and accumulate", async () => {
  await withTemporary(async (dir) => {
    buildMain(
      dir,
      [
        "error Stop = { at: int }",
        "service Probe {",
        "  step(n: Int): Int fails Stop",
        "  keep(n: Int): Flag fails Stop",
        "}",
        "export const m = (xs: Int[]): Int[] fails Stop with Probe.step ~> map(xs, (n) ~> Probe.step(n))",
        "export const boundMap = (input: { values: Int[] }): Int[] fails Stop with Probe.step ~> {",
        "  const values = input.values",
        "  map(values, (n) ~> Probe.step(n))",
        "}",
        "export const f = (xs: Int[]): Int[] fails Stop with Probe.keep ~> filter(xs, (n) ~> Probe.keep(n))",
        "export const g = (xs: Int[]): Int fails Stop with Probe.step ~> fold(xs, 100, (a, n) ~> a + Probe.step(n))",
        "export const pure = (xs: Int[]): Int[] => map(xs, (n) => n + 1)",
        "type Int = int",
        "type Flag = boolean",
        "",
      ].join("\n"),
    );
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer, Result } from "effect";
import { Probe, Stop, m, boundMap, f, g, pure } from "./main.ts";

const calls: string[] = [];
const Live = Layer.succeed(Probe)({
  step: (n) => Effect.gen(function* () {
    calls.push("step" + n);
    if (n === 3) return yield* Effect.fail(new Stop({ at: n }));
    return n * 2;
  }),
  keep: (n) => Effect.gen(function* () {
    calls.push("keep" + n);
    if (n === 9) return yield* Effect.fail(new Stop({ at: n }));
    return n % 2 === 0;
  }),
});
const run = <A>(job: Effect.Effect<A, Stop, Probe>) =>
  Effect.runSyncExit(job.pipe(Effect.provide(Live)));
const value = <A>(exit: Exit.Exit<A, Stop>) => Exit.isSuccess(exit) ? exit.value : null;
const stoppedAt = (exit: Exit.Exit<unknown, Stop>) => {
  const found = Exit.isFailure(exit) ? Cause.findError(exit.cause) : undefined;
  return found !== undefined && Result.isSuccess(found) ? found.success.at : null;
};
const out: Record<string, unknown> = {};
out.map = value(run(m([1, 2])));
out.mapCalls = calls.splice(0);
const boundJob = boundMap({
  get values() {
    calls.push("read values");
    return [4, 5];
  },
});
out.boundBeforeRun = calls.splice(0);
out.bound = value(run(boundJob));
out.boundCalls = calls.splice(0);
out.mapStop = stoppedAt(run(m([1, 2, 3, 4])));
out.mapStopCalls = calls.splice(0);
out.filter = value(run(f([1, 2, 3, 4])));
out.filterCalls = calls.splice(0);
out.filterStop = stoppedAt(run(f([2, 9, 4])));
out.filterStopCalls = calls.splice(0);
out.fold = value(run(g([1, 2, 4])));
out.foldCalls = calls.splice(0);
out.foldEmpty = value(run(g([])));
out.foldStop = stoppedAt(run(g([1, 3, 5])));
out.foldStopCalls = calls.splice(0);
out.pure = pure([1, 2]);
console.log(JSON.stringify(out));
`,
    );
    assertEquals(result, {
      map: [2, 4],
      mapCalls: ["step1", "step2"],
      boundBeforeRun: [],
      bound: [8, 10],
      boundCalls: ["read values", "step4", "step5"],
      mapStop: 3,
      mapStopCalls: ["step1", "step2", "step3"],
      filter: [2, 4],
      filterCalls: ["keep1", "keep2", "keep3", "keep4"],
      filterStop: 9,
      filterStopCalls: ["keep2", "keep9"],
      fold: 114,
      foldCalls: ["step1", "step2", "step4"],
      foldEmpty: 100,
      foldStop: 3,
      foldStopCalls: ["step1", "step3"],
      pure: [2, 3],
    });
  });
});

Deno.test("the emitted examples run: main, a fallback, collections, and pay", async () => {
  await withTemporary(async (dir) => {
    buildExamples(dir);
    const result = await runScript(
      dir,
      `
import { Effect, Layer, Option } from "effect";
import { main } from "./main.ts";
import { activeNames, displayName } from "./users.ts";
import { UsersLive } from "./users-live.ts";
import { activeNames as activeUserNames, total } from "./collections.ts";
import { type Order, OrderId, Orders, pay, Payments } from "./pay.ts";

const orders = new Map<string, Order>([
  ["o1", { id: OrderId.make("o1"), totalCents: 250, status: "pending" }],
]);
const events: string[] = [];
const OrdersMemory = Layer.succeed(Orders)({
  find: (id) => Effect.sync(() => {
    events.push("find:" + id);
    return Option.fromNullishOr(orders.get(id));
  }),
  save: (order) => Effect.sync(() => {
    events.push("save:" + order.id);
    orders.set(order.id, order);
  }),
});
const charges: number[] = [];
const PaymentsMemory = Layer.succeed(Payments)({
  charge: (order, amount) => Effect.sync(() => {
    events.push("charge:" + order + ":" + amount);
    charges.push(amount);
    return "ok";
  }),
});
const withPayments = Effect.provide(Layer.mergeAll(OrdersMemory, PaymentsMemory));
const paid = Effect.runSync(pay(OrderId.make("o1")).pipe(withPayments));
const missing = Effect.runSync(Effect.flip(pay(OrderId.make("missing")).pipe(withPayments)));
console.log(JSON.stringify({
  main: Effect.runSync(main().pipe(Effect.provide(UsersLive))),
  guest: Effect.runSync(displayName("nobody").pipe(Effect.provide(UsersLive))),
  active: Effect.runSync(activeNames().pipe(Effect.provide(UsersLive))),
  total: total([1, 2, 3]),
  activeUsers: activeUserNames([
    { name: "a", active: true },
    { name: "b", active: false },
  ]),
  paidStatus: paid.status,
  paidTotal: paid.totalCents,
  stored: orders.get("o1")?.status,
  charges,
  missing: missing._tag,
  events,
}));
`,
    );
    assertEquals(result, {
      main: "Ada",
      guest: "Guest",
      active: ["Ada"],
      total: 6,
      activeUsers: ["a"],
      paidStatus: "paid",
      paidTotal: 250,
      stored: "paid",
      charges: [250],
      missing: "pay#OrderNotFound",
      events: ["find:o1", "charge:o1:250", "save:o1", "find:missing"],
    });
  });
});

Deno.test("a catch with two handlers raises a handler failure to the caller (Effect.catchTags)", async () => {
  await withTemporary(async (dir) => {
    buildForms(dir);
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer, Option, Result } from "effect";
import { Id, lookup2, Store } from "./forms.ts";

const StoreMemory = Layer.succeed(Store)({
  find: () => Effect.succeed(Option.none()),
  count: () => Effect.succeed(1),
  tick: () => Effect.succeed(undefined),
});
const run = (fail: boolean) =>
  Effect.runSyncExit(
    lookup2(Id.make("x"), fail).pipe(Effect.provide(StoreMemory)),
  );
const describe = (exit: Exit.Exit<string, unknown>) => {
  if (Exit.isSuccess(exit)) return { tag: "success", value: exit.value };
  const found = Cause.findError(exit.cause);
  const error = Result.isSuccess(found) ? found.success : undefined;
  const tag = typeof error === "object" && error !== null && "_tag" in error
    ? error._tag
    : undefined;
  return { tag: "failure", error: tag };
};
// The body fails with NotFound. Its handler fails with Other. The second
// handler must not catch that failure, so the failure reaches the caller.
// The second run fails with Other, and its handler returns a value.
console.log(JSON.stringify({ first: describe(run(true)), second: describe(run(false)) }));
`,
    );
    assertEquals(result, {
      first: { tag: "failure", error: "forms#Other" },
      second: { tag: "success", value: "x" },
    });
  });
});

Deno.test("int arithmetic outside the safe range throws, and a throw inside an effect is a defect", async () => {
  await withTemporary(async (dir) => {
    buildForms(dir);
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer, Option } from "effect";
import { hoist, Id, mul, Store } from "./forms.ts";

let thrown: string | undefined;
try {
  mul(2 ** 40, 2 ** 40);
} catch (e) {
  thrown = e instanceof RangeError ? e.message : "other";
}
const StoreMemory = Layer.succeed(Store)({
  find: () => Effect.succeed(Option.none()),
  count: () => Effect.succeed(1),
  tick: () => Effect.succeed(undefined),
});
const exit = Effect.runSyncExit(
  hoist(Id.make("x"), Number.MAX_SAFE_INTEGER).pipe(Effect.provide(StoreMemory)),
);
console.log(JSON.stringify({
  thrown,
  small: mul(6, 7),
  defect: Exit.isFailure(exit) && Cause.hasDies(exit.cause) &&
    !Cause.hasFails(exit.cause),
}));
`,
    );
    assertEquals(result, { thrown: "int overflow", small: 42, defect: true });
  });
});

Deno.test("brand addition outside the safe range throws, and a throw inside an effect is a defect", async () => {
  await withTemporary(async (dir) => {
    buildForms(dir);
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer } from "effect";
import { add, bump, Count, Counter, below } from "./brand-operators.ts";

const big = Count.make(Number.MAX_SAFE_INTEGER);
let thrown: string | undefined;
try {
  add(big, Count.make(1));
} catch (e) {
  thrown = e instanceof RangeError ? e.message : "other";
}
const CounterMemory = Layer.succeed(Counter)({
  read: () => Effect.succeed(Count.make(Number.MAX_SAFE_INTEGER)),
});
const exit = Effect.runSyncExit(
  bump(Count.make(1)).pipe(Effect.provide(CounterMemory)),
);
console.log(JSON.stringify({
  thrown,
  sum: add(Count.make(40), Count.make(2)),
  below: below(Count.make(1), Count.make(2)),
  defect: Exit.isFailure(exit) && Cause.hasDies(exit.cause) &&
    !Cause.hasFails(exit.cause),
}));
`,
    );
    assertEquals(result, {
      thrown: "int overflow",
      sum: 42,
      below: true,
      defect: true,
    });
  });
});

Deno.test("a pure function lifted into an effect function slot runs", async () => {
  await withTemporary(async (dir) => {
    buildForms(dir);
    const result = await runScript(
      dir,
      `
import { Effect } from "effect";
import { useLift, useLiftClosure } from "./forms.ts";
console.log(JSON.stringify({
  lift: Effect.runSync(useLift(1)),
  closure: Effect.runSync(useLiftClosure(3)),
}));
`,
    );
    assertEquals(result, { lift: 3, closure: 12 });
  });
});

Deno.test("a retry of a pure job runs", async () => {
  await withTemporary(async (dir) => {
    buildForms(dir);
    const result = await runScript(
      dir,
      `
import { Effect } from "effect";
import { retryPure, retryPureNamed } from "./forms.ts";
console.log(JSON.stringify({
  closure: Effect.runSync(retryPure()),
  named: Effect.runSync(retryPureNamed()),
}));
`,
    );
    assertEquals(result, { closure: 2, named: 2 });
  });
});

Deno.test("a comparison of constants and of literal-union constants type-checks and gives the right result", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["constant-comparison.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./constant-comparison.ts";

console.log(JSON.stringify({
  numbers: M.numbers(),
  negated: M.negated(),
  texts: M.texts(),
  differ: M.differ(),
  flagIsOff: M.flagIsOff(),
  flagIsNot: M.flagIsNot(),
  tagIsB: M.tagIsB(),
  flagsEqual: M.flagsEqual(),
  below: M.below(),
  leftLiteral: M.leftLiteral(1),
  intIsFour: M.intIsFour(),
}));
`,
    );
    assertEquals(result, {
      numbers: false,
      negated: false,
      texts: false,
      differ: true,
      flagIsOff: false,
      flagIsNot: false,
      tagIsB: false,
      flagsEqual: false,
      below: true,
      leftLiteral: true,
      intIsFour: false,
    });
  });
});

Deno.test("a spread joins the elements and the arrays in source order", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["spread.eff"]);
    const result = await runScript(
      dir,
      `
import { Effect } from "effect";
import * as M from "./spread.ts";

console.log(JSON.stringify({
  middle: M.middle(),
  joined: M.joined([1, 2], [3]),
  joinedEmpty: M.joined([], []),
  prepend: M.prepend(0, [1, 2]),
  append: M.append([1, 2], 3),
  run: await Effect.runPromise(M.run([Effect.succeed(1), Effect.succeed(2)], Effect.succeed(3))),
}));
`,
    );
    assertEquals(result, {
      middle: [0, 1, 2, 3],
      joined: [1, 2, 3],
      joinedEmpty: [],
      prepend: [0, 1, 2],
      append: [1, 2, 3],
      run: [1, 2, 3],
    });
  });
});

Deno.test("sort orders by value, keeps equal keys in input order, and leaves the argument unchanged", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/core-data/", FIXTURES), dir);
    build(dir, ["sort.eff"]);
    const result = await runScript(
      dir,
      `
import * as M from "./sort.ts";

const input = [3, 1, 2];
const rows = [
  { k: 2, tag: "x" },
  { k: 1, tag: "y" },
  { k: 2, tag: "z" },
  { k: 1, tag: "w" },
];
const withNaN = M.nums([2, Number.NaN, 1]);
console.log(JSON.stringify({
  literal: M.literal(),
  ints: M.ints(input),
  input,
  texts: M.texts(["b", "a", "B"]),
  names: M.names(["b", "a", "B"]),
  nums: M.nums([1.5, -2, 0.5]),
  durations: M.durations([30, 10, 20]),
  prices: M.prices([300, 100, 200]),
  byK: M.byK(rows),
  rows,
  byTag: M.byTag(rows),
  empty: M.ints([]),
  nanFirstTwo: withNaN.slice(0, 2),
  nanLength: withNaN.length,
  nanLast: Number.isNaN(withNaN[2]),
  nanKeys: M.byNum([
    { k: 0 / 0, tag: "a" },
    { k: 1, tag: "b" },
    { k: 0 / 0, tag: "c" },
    { k: -1, tag: "d" },
  ]).map((p) => p.tag),
}));
`,
    );
    assertEquals(result, {
      literal: [1, 2, 3],
      ints: [1, 2, 3],
      input: [3, 1, 2],
      texts: ["B", "a", "b"],
      names: ["B", "a", "b"],
      nums: [-2, 0.5, 1.5],
      durations: [10, 20, 30],
      prices: [100, 200, 300],
      byK: [
        { k: 1, tag: "y" },
        { k: 1, tag: "w" },
        { k: 2, tag: "x" },
        { k: 2, tag: "z" },
      ],
      rows: [
        { k: 2, tag: "x" },
        { k: 1, tag: "y" },
        { k: 2, tag: "z" },
        { k: 1, tag: "w" },
      ],
      byTag: [
        { k: 1, tag: "w" },
        { k: 2, tag: "x" },
        { k: 1, tag: "y" },
        { k: 2, tag: "z" },
      ],
      empty: [],
      nanFirstTwo: [1, 2],
      nanLength: 3,
      nanLast: true,
      nanKeys: ["d", "b", "a", "c"],
    });
  });
});

Deno.test("schemaNullable decodes wire null to Option and encodes Option back to null", async () => {
  await withTemporary(async (dir) => {
    buildMain(
      dir,
      `type Text = string
const text: Schema<Text> = schema()
export const maybeText: Schema<Option<Text>, unknown> = schemaNullable(text)
export const row: Schema<{ label: Option<Text> }, { label: unknown }> =
  schemaStruct({ label: maybeText })
export const readRow = (input: unknown): { label: Option<Text> } fails SchemaError ~>
  schemaDecode(row, input)
export const writeRow = (value: { label: Option<Text> }): { label: unknown } fails SchemaError ~>
  schemaEncode(row, value)
`,
    );
    const result = await runScript(
      dir,
      `
import { Effect, Option } from "effect";
import { readRow, writeRow } from "./main.ts";

const absent = await Effect.runPromise(readRow({ label: null }));
const present = await Effect.runPromise(readRow({ label: "Ada" }));
const encodedAbsent = await Effect.runPromise(writeRow({ label: Option.none() }));
const encodedPresent = await Effect.runPromise(writeRow({ label: Option.some("Ada") }));
console.log(JSON.stringify({
  absentIsNone: Option.isNone(absent.label),
  presentValue: Option.getOrUndefined(present.label),
  encodedAbsent,
  encodedPresent,
}));
`,
    );
    assertEquals(result, {
      absentIsNone: true,
      presentValue: "Ada",
      encodedAbsent: { label: null },
      encodedPresent: { label: "Ada" },
    });
  });
});

Deno.test("structural === and !== compare dataOnly composites by value via Equal.equals", async () => {
  await withTemporary(async (dir) => {
    buildMain(
      dir,
      `type Int = int
type Text = string
type Flag = boolean
export type Pair = { a: Int, b: Text }
export tagged type Circle = { radius: Int }
export tagged type Square = { side: Int }
export type Shape = Circle | Square
export error Boom = { code: Int, tags: Text[] }
export const eqRec = (x: Pair, y: Pair): Flag => x === y
export const neRec = (x: Pair, y: Pair): Flag => x !== y
export const eqShape = (x: Shape, y: Shape): Flag => x === y
export const eqOpt = (x: Option<Pair>, y: Option<Pair>): Flag => x === y
export const eqList = (x: Pair[], y: Pair[]): Flag => x === y
export const eqTuple = (x: [Int, Option<Text>], y: [Int, Option<Text>]): Flag => x === y
export const eqErr = (x: Boom, y: Boom): Flag => x === y
export const mkBoom = (code: Int, tags: Text[]): Boom => Boom({ code: code, tags: tags })
`,
    );
    const result = await runScript(
      dir,
      `
import { Option } from "effect";
import * as M from "./main.ts";

console.log(JSON.stringify({
  recSame: M.eqRec({ a: 1, b: "x" }, { b: "x", a: 1 }),
  recDiff: M.neRec({ a: 1, b: "x" }, { a: 2, b: "x" }),
  shapeSame: M.eqShape({ _tag: "main#Circle", radius: 5 }, { _tag: "main#Circle", radius: 5 }),
  shapeDiff: M.eqShape({ _tag: "main#Circle", radius: 5 }, { _tag: "main#Square", side: 5 }),
  optSomeSame: M.eqOpt(Option.some({ a: 1, b: "x" }), Option.some({ a: 1, b: "x" })),
  optNoneSame: M.eqOpt(Option.none(), Option.none()),
  optMixed: M.eqOpt(Option.some({ a: 1, b: "x" }), Option.none()),
  listSame: M.eqList([{ a: 1, b: "x" }], [{ a: 1, b: "x" }]),
  listDiff: M.eqList([{ a: 1, b: "x" }], [{ a: 1, b: "y" }]),
  tupleSame: M.eqTuple([1, Option.some("ok")], [1, Option.some("ok")]),
  tupleDiff: M.eqTuple([1, Option.some("ok")], [1, Option.none()]),
  errSame: M.eqErr(M.mkBoom(404, ["a", "b"]), M.mkBoom(404, ["a", "b"])),
  errDiff: M.eqErr(M.mkBoom(404, ["a"]), M.mkBoom(500, ["a"])),
}));
`,
    );
    assertEquals(result, {
      recSame: true,
      recDiff: true,
      shapeSame: true,
      shapeDiff: false,
      optSomeSame: true,
      optNoneSame: true,
      optMixed: false,
      listSame: true,
      listDiff: false,
      tupleSame: true,
      tupleDiff: false,
      errSame: true,
      errDiff: false,
    });
  });
});

Deno.test("B6: pure-to-effect lifting in setRef, updateRef, fold, and unfold passes strict check and runs", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Int = int
type Text = string
error Boom = { detail: Text }
service Clock { tick(n: Int): Int fails Boom }
type PureFn = () => Int
type EffFn = () ~> Int fails Boom with Clock.tick
type ParamPure = (n: Int) => Int
type ParamEff = (n: Int) ~> Int fails Boom with Clock.tick

const pureFn = (): Int => 7
const effFn = (): Int fails Boom with Clock.tick ~> Clock.tick(10)
const makePure = (): PureFn => pureFn
const getPureEff = (): PureFn fails Boom with Clock.tick ~> {
  Clock.tick(99)
  pureFn
}
const nextFn = (_: EffFn): PureFn => pureFn
const nextFnEff = (_: EffFn): PureFn fails Boom with Clock.tick ~> {
  Clock.tick(88)
  pureFn
}
const getNextFn = (): ((f: EffFn) => PureFn) fails Boom with Clock.tick ~> {
  Clock.tick(77)
  (_) => pureFn
}

export const runSetRef = (): Int[] fails Boom with Clock.tick ~> {
  const r = makeRef(effFn)
  const v0 = getRef(r)()
  setRef(r, pureFn)
  const v1 = getRef(r)()
  setRef(r, () => 2)
  const v2 = getRef(r)()
  setRef(r, makePure())
  const v3 = getRef(r)()
  setRef(r, getPureEff())
  const v4 = getRef(r)()
  [v0, v1, v2, v3, v4]
}

export const runUpdateRef = (): Int[] fails Boom with Clock.tick ~> {
  const r = makeRef(effFn)
  updateRef(r, (_) => pureFn)
  const v1 = getRef(r)()
  updateRef(r, (_) => { const n: Int = 3; () => n })
  const v2 = getRef(r)()
  updateRef(r, (_) ~> { Clock.tick(55); pureFn })
  const v3 = getRef(r)()
  updateRef(r, nextFn)
  const v4 = getRef(r)()
  updateRef(r, nextFnEff)
  const v5 = getRef(r)()
  updateRef(r, getNextFn())
  const v6 = getRef(r)()
  [v1, v2, v3, v4, v5, v6]
}

export const runFoldInit = (): Int[] fails Boom with Clock.tick ~> {
  const empty: EffFn[] = []
  const f1: EffFn = fold(empty, pureFn, (acc, _) => effFn)
  const f2: EffFn = fold(empty, pureFn, (acc, _) ~> { Clock.tick(1); effFn })
  const f3: EffFn = fold([effFn], effFn, (acc, _): EffFn => pureFn)
  [f1(), f2(), f3()]
}

const paramPure = (n: Int): Int => n + 1
const paramEff = (n: Int): Int fails Boom with Clock.tick ~> Clock.tick(n)

export const runUnfold = (): Stream<Int, Boom, Clock.tick> =>
  unfold(paramEff, (s) ~> {
    const x = s(5)
    if (x === 6) {
      None
    } else {
      const p: [Int, ParamPure] = [x, paramPure]
      Some(p)
    }
  })

export const runUnfold0 = (): Stream<Int, Boom, Clock.tick> =>
  unfold(effFn, (s) ~> {
    const x = s()
    if (x === 7) {
      None
    } else {
      const p: [Int, PureFn] = [x, pureFn]
      Some(p)
    }
  })
`,
    },
    ["main.eff"],
    `
import { Effect, Layer, Stream } from "effect";
import { Clock, runSetRef, runUpdateRef, runFoldInit, runUnfold, runUnfold0 } from "./main.ts";
const ticks: number[] = [];
const clock = Layer.succeed(Clock)({
  tick: (n) => Effect.sync(() => { ticks.push(n); return n * 2; }),
});
const setRes = await Effect.runPromise(runSetRef().pipe(Effect.provide(clock)));
const updRes = await Effect.runPromise(runUpdateRef().pipe(Effect.provide(clock)));
const foldRes = await Effect.runPromise(runFoldInit().pipe(Effect.provide(clock)));
const unfoldRes = await Effect.runPromise(
  Stream.runCollect(runUnfold()).pipe(Effect.provide(clock)),
);
const unfold0Res = await Effect.runPromise(
  Stream.runCollect(runUnfold0()).pipe(Effect.provide(clock)),
);
console.log(JSON.stringify({ setRes, updRes, foldRes, unfoldRes, unfold0Res, ticks }));
`,
    "effektive-review-b6-",
  );
  assertEquals(JSON.parse(output), {
    setRes: [20, 7, 2, 7, 7],
    updRes: [7, 3, 7, 7, 7, 7],
    foldRes: [7, 7, 7],
    unfoldRes: [10],
    unfold0Res: [20],
    ticks: [10, 99, 55, 88, 77, 5, 10],
  });
});

Deno.test("B6.4: unannotated fold callback returning pureFn at EffFn passes strict check and runs", async () => {
  const source = `
type Int = int
service Clock { tick(): Int }
type PureFn = () => Int
type EffFn = () ~> Int with Clock.tick
const pureFn = (): Int => 42
const effFn = (): Int with Clock.tick ~> Clock.tick()
const stepFn = (_acc: EffFn, _x: EffFn): () => Int => pureFn

export const foldPure = (): EffFn => fold([effFn], effFn, (acc, _) => pureFn)
export const foldEff = (): EffFn with Clock.tick ~>
  fold([effFn], effFn, (acc, _) ~> { Clock.tick(); pureFn })
export const foldNamed = (): EffFn => fold([effFn], effFn, stepFn)
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered);
  const output = await runStrictTarget(
    emitted,
    `
import { Effect, Layer } from "effect";
import { Clock, foldPure, foldEff, foldNamed } from "./main.ts";
let ticks = 0;
const clock = Layer.succeed(Clock)({
  tick: () => Effect.sync(() => { ticks++; return 1; }),
});
const r1 = await Effect.runPromise(foldPure()().pipe(Effect.provide(clock)));
const f2 = await Effect.runPromise(foldEff().pipe(Effect.provide(clock)));
const r2 = await Effect.runPromise(f2().pipe(Effect.provide(clock)));
const r3 = await Effect.runPromise(foldNamed()().pipe(Effect.provide(clock)));
console.log(JSON.stringify({ r1, r2, r3, ticks }));
`,
    "effektive-review-b64-",
  );
  assertEquals(JSON.parse(output), { r1: 42, r2: 42, r3: 42, ticks: 1 });
});

Deno.test("B7: fold evaluates xs, init, then step in source order at runtime", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Int = int
type Text = string
service Log { log(msg: Text): void }
const getXs = (): Int[] with Log.log ~> { Log.log("xs"); [10, 5] }
const getInit = (): Int with Log.log ~> { Log.log("init"); 0 }
const getStep = (): ((acc: Int, x: Int) => Int) with Log.log ~> {
  Log.log("step")
  (acc, x) => acc + x
}
const makeThrowingStep = (): (acc: Int, x: Int) => Int => {
  const _boom = 9007199254740991 + 1
  (acc, x) => acc + x
}
const makeOkStep = (): (acc: Int, x: Int) => Int => (acc, x) => acc + x

export const orderTwo = (xs: Int[]): Int with Log.log ~>
  fold(xs, getInit(), getStep())
export const orderThree = (): Int with Log.log ~>
  fold(getXs(), getInit(), getStep())
export const initThrowsFirst = (xs: Int[]): Int with Log.log ~>
  fold(xs, 9007199254740991 + 1, getStep())
export const initRunsBeforeStepThrows = (xs: Int[]): Int with Log.log ~>
  fold(xs, getInit(), makeThrowingStep())
export const pureInitThrowsFirst = (xs: Int[]): Int =>
  fold(xs, 9007199254740991 + 1, makeOkStep())
`,
    },
    ["main.eff"],
    `
import { Cause, Effect, Exit, Layer } from "effect";
import {
  Log,
  orderTwo,
  orderThree,
  initThrowsFirst,
  initRunsBeforeStepThrows,
  pureInitThrowsFirst,
} from "./main.ts";

let events: string[] = [];
const logLayer = Layer.succeed(Log)({
  log: (msg) => Effect.sync(() => { events.push(msg); }),
});

events = [];
const sumTwo = await Effect.runPromise(orderTwo([1, 2, 3]).pipe(Effect.provide(logLayer)));
const orderTwoLog = [...events];

events = [];
const sumThree = await Effect.runPromise(orderThree().pipe(Effect.provide(logLayer)));
const orderThreeLog = [...events];

events = [];
const exit1 = await Effect.runPromiseExit(initThrowsFirst([1]).pipe(Effect.provide(logLayer)));
const initThrowsLog = [...events];
const initThrowsMsg = Exit.isFailure(exit1)
  ? String(Cause.squash(exit1.cause))
  : "none";

events = [];
const exit2 = await Effect.runPromiseExit(initRunsBeforeStepThrows([1]).pipe(Effect.provide(logLayer)));
const initBeforeStepLog = [...events];
const initBeforeStepMsg = Exit.isFailure(exit2)
  ? String(Cause.squash(exit2.cause))
  : "none";

let pureMsg = "none";
try {
  pureInitThrowsFirst([1]);
} catch (err) {
  pureMsg = err instanceof Error ? err.message : String(err);
}

console.log(JSON.stringify({
  sumTwo,
  orderTwoLog,
  sumThree,
  orderThreeLog,
  initThrowsLog,
  initThrowsMsg,
  initBeforeStepLog,
  initBeforeStepMsg,
  pureMsg,
}));
`,
    "effektive-review-b7-",
  );
  assertEquals(JSON.parse(output), {
    sumTwo: 6,
    orderTwoLog: ["init", "step"],
    sumThree: 15,
    orderThreeLog: ["xs", "init", "step"],
    initThrowsLog: [],
    initThrowsMsg: "RangeError: int overflow",
    initBeforeStepLog: ["init"],
    initBeforeStepMsg: "RangeError: int overflow",
    pureMsg: "int overflow",
  });
});

Deno.test("B8: checked entry adapts prototype-sensitive optional fields and still rejects excess/invalid inputs", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Text = string
type HasToString = { toString?: Text }
type Nested = { inner: HasToString }
const readOpt = (r: HasToString): Option<Text> => r.toString
const readNestedOpt = (n: Nested): Option<Text> => n.inner.toString
export const readEntry = (input): Option<Text> fails SchemaError ~> readOpt(input)
export const readNested = (input): Option<Text> fails SchemaError ~> readNestedOpt(input)
`,
    },
    ["main.eff"],
    `
import { Effect, Exit, Option } from "effect";
import { readEntry, readNested } from "./main.ts";

const empty = await Effect.runPromise(readEntry({}));
const present = await Effect.runPromise(readEntry({ toString: "hi" }));
const excess = await Effect.runPromiseExit(readEntry({ extra: 1 }));
const wrongType = await Effect.runPromiseExit(readEntry({ toString: 42 }));
const nullInput = await Effect.runPromiseExit(readEntry(null));
const numInput = await Effect.runPromiseExit(readEntry(42));
const arrInput = await Effect.runPromiseExit(readEntry([]));

let getterCalls = 0;
const lazy = readEntry({ get toString() { getterCalls++; return "lazy"; } });
const eagerCalls = getterCalls;
const lazyVal = await Effect.runPromise(lazy);

const nestedEmpty = await Effect.runPromise(readNested({ inner: {} }));
const nestedPresent = await Effect.runPromise(readNested({ inner: { toString: "ok" } }));
const nestedExcess = await Effect.runPromiseExit(readNested({ inner: { extra: 1 } }));

console.log(JSON.stringify({
  empty: Option.getOrNull(empty),
  present: Option.getOrNull(present),
  excessFailed: Exit.isFailure(excess),
  wrongTypeFailed: Exit.isFailure(wrongType),
  nullFailed: Exit.isFailure(nullInput),
  numFailed: Exit.isFailure(numInput),
  arrFailed: Exit.isFailure(arrInput),
  eagerCalls,
  lazyVal: Option.getOrNull(lazyVal),
  nestedEmpty: Option.getOrNull(nestedEmpty),
  nestedPresent: Option.getOrNull(nestedPresent),
  nestedExcessFailed: Exit.isFailure(nestedExcess),
}));
`,
    "effektive-review-b8-",
  );
  assertEquals(JSON.parse(output), {
    empty: null,
    present: "hi",
    excessFailed: true,
    wrongTypeFailed: true,
    nullFailed: true,
    numFailed: true,
    arrFailed: true,
    eagerCalls: 0,
    lazyVal: "lazy",
    nestedEmpty: null,
    nestedPresent: "ok",
    nestedExcessFailed: true,
  });
});

Deno.test("B21: Duration / NonZero truncates toward zero and $int normalizes -0 to +0", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Int = int
type NonZero = int where (n) => n !== 0
export const divDur = (d: Duration, n: NonZero): Duration => d / n
export const mulInt = (a: Int, b: Int): Int => Int(a * b)
export const negInt = (a: Int): Int => -a
`,
    },
    ["main.eff"],
    `
import { divDur, mulInt, negInt } from "./main.ts";

const negDurHalf = divDur(-1, 2);
const negDurThird = divDur(-10, 3);
const mulNegZero = mulInt(-1, 0);
const mulZeroNeg = mulInt(0, -5);
const negZero = negInt(0);

console.log(JSON.stringify({
  negDurHalfIsPosZero: Object.is(negDurHalf, 0),
  negDurThird,
  mulNegZeroIsPosZero: Object.is(mulNegZero, 0),
  mulZeroNegIsPosZero: Object.is(mulZeroNeg, 0),
  negZeroIsPosZero: Object.is(negZero, 0),
}));
`,
    "effektive-review-b21-",
  );
  assertEquals(JSON.parse(output), {
    negDurHalfIsPosZero: true,
    negDurThird: -3,
    mulNegZeroIsPosZero: true,
    mulZeroNegIsPosZero: true,
    negZeroIsPosZero: true,
  });

  const rejected = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "main.eff":
        "type Int = int\nexport const bad = (d: Duration, n: Int): Duration => d / n\n",
    }),
    "",
    ["main.eff"],
  );
  assert(rejected.ok);
  assertEquals(
    rejected.value.diagnostics.map((d) => d.code),
    ["type-mismatch/013"],
  );
});

Deno.test("emitted TypeScript for B6, B7, and B21 passes deno fmt --check", async () => {
  const source = `type Int = int
type Text = string
service Clock { tick(n: Int): Int }
service Log { log(msg: Text): void }
type PureFn = () => Int
type EffFn = () ~> Int with Clock.tick
const pureFn = (): Int => 1
const effFn = (): Int with Clock.tick ~> Clock.tick(0)
const nextFn = (_: EffFn): PureFn => pureFn
const nextFnEff = (_: EffFn): PureFn with Clock.tick ~> { Clock.tick(1); pureFn }
const getInit = (): Int with Log.log ~> { Log.log("init"); 0 }
const getStep = (): ((acc: Int, x: Int) => Int) with Log.log ~> {
  Log.log("step")
  (acc, x) => acc + x
}
const makeStep = (): (acc: Int, x: Int) => Int => (acc, x) => acc + x

export const b6_1 = (): void ~> {
  const r = makeRef(effFn)
  setRef(r, pureFn)
}
export const b6_2 = (): void with Clock.tick ~> {
  const r = makeRef(effFn)
  updateRef(r, (_) => pureFn)
  updateRef(r, nextFn)
  updateRef(r, nextFnEff)
}
export const b6_3 = (): EffFn => fold([effFn], pureFn, (acc, _) => effFn)
export const b6_4 = (): EffFn => fold([effFn], effFn, (acc, _): EffFn => pureFn)
export const b6_5 = (): Stream<Int> => unfold(effFn, (s) => {
  const p: [Int, PureFn] = [1, pureFn]
  Some(p)
})
export const b7_eff = (xs: Int[]): Int with Log.log ~> fold(xs, getInit(), getStep())
export const b7_pure = (xs: Int[]): Int => fold(xs, div(10, 2), makeStep())
export const b21 = (d: Duration, n: Int): Duration =>
  if (n !== 0) { d / n + (n * 1ms) } else { d }
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered);
  const mod = emitted.get("main");
  assert(mod !== undefined && mod.ok, JSON.stringify(mod));
  await withTempDir("effektive-review-fmt-", async (dir) => {
    const file = `${dir}/main.ts`;
    Deno.writeTextFileSync(file, mod.value.text);
    const run = await new Deno.Command(Deno.execPath(), {
      args: ["fmt", "--check", file],
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      run.code,
      0,
      new TextDecoder().decode(run.stderr) + "\n" + mod.value.text,
    );
  });
});

// ------------------------------------------------------------------ PRU4

Deno.test("PRU4.1: explicit fields lift pure local functions, pass strict check, and execute", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
type Int = int
service Clock { tick(n: Int): Int }
type Handler = { run: () ~> Int with Clock.tick }
type ParamHandler = { run: (n: Int) ~> Int with Clock.tick }

export const fromExplicit = (run: () => Int): Handler => ({ run: run })
export const fromLocal = (k: Int): Handler => {
  const run = (): Int => k + 1
  ({ run: run })
}
export const fromUpdate = (h: Handler, run: () => Int): Handler => ({ ...h, run: run })
export const fromParam = (run: (n: Int) => Int): ParamHandler => ({ run: run })
export const runAll = (): Int[] with Clock.tick ~> {
  const base: Handler = { run: () ~> Clock.tick(10) }
  const explicit = fromExplicit(() => 8)
  const local = fromLocal(9)
  const update = fromUpdate(base, () => 11)
  const parameter = fromParam((n) => n * 3)
  [base.run(), explicit.run(), local.run(), update.run(), parameter.run(4)]
}
`,
    },
    ["main.eff"],
    `
import { Effect, Layer } from "effect";
import { Clock, runAll } from "./main.ts";

let ticks = 0;
const clock = Layer.succeed(Clock)({
  tick: (n) => Effect.sync(() => { ticks++; return n * 2; }),
});
const values = await Effect.runPromise(runAll().pipe(Effect.provide(clock)));
console.log(JSON.stringify({ values, ticks }));
`,
    "effektive-review-pru4-1-",
  );
  assertEquals(JSON.parse(output), {
    values: [20, 8, 10, 11, 12],
    ticks: 1,
  });
});

Deno.test("PRU4.2: host layer returning { ev: Ev, at: Instant } or { ev: Ev, d: Duration } checks payloads at runtime", async () => {
  const output = await compileStrictTarget(
    {
      "effektive.json": "{}",
      "main.eff": `
export type Text = string
export tagged type Ev = { label: Text }
export tagged type Other = { label: Text }
export type EventUnion = Ev | Other
export service Feed {
  atInstant(mode: Text): { ev: Ev, at: Instant }
  withDuration(mode: Text): { ev: Ev, d: Duration }
}
export const getAt = (mode: Text): { ev: Ev, at: Instant } with Feed.atInstant ~>
  Feed.atInstant(mode)
export const getDur = (mode: Text): { ev: Ev, d: Duration } with Feed.withDuration ~>
  Feed.withDuration(mode)
`,
    },
    ["main.eff"],
    `
import { Cause, Effect, Exit } from "effect";
import { getAt, getDur } from "./main.ts";
import { FeedLive as live } from "./host.ts";

const goodAt = await Effect.runPromise(getAt("good").pipe(Effect.provide(live)));
const badTagAt = await Effect.runPromiseExit(getAt("bad-tag").pipe(Effect.provide(live)));
const badInstant = await Effect.runPromiseExit(getAt("bad-instant").pipe(Effect.provide(live)));
const goodDur = await Effect.runPromise(getDur("good").pipe(Effect.provide(live)));
const badDur = await Effect.runPromiseExit(getDur("bad-dur").pipe(Effect.provide(live)));

const squashMsg = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "ok";

console.log(JSON.stringify({
  goodAt,
  badTagAtFailed: Exit.isFailure(badTagAt),
  badTagAtHasLabel: squashMsg(badTagAt).includes("Feed.atInstant"),
  badInstantFailed: Exit.isFailure(badInstant),
  badInstantHasLabel: squashMsg(badInstant).includes("Feed.atInstant"),
  goodDur,
  badDurFailed: Exit.isFailure(badDur),
  badDurHasLabel: squashMsg(badDur).includes("Feed.withDuration"),
}));
`,
    "effektive-review-pru4-2-",
    {
      "host.ts": `
import { Effect, Layer } from "effect";
import { Ev, Feed } from "./main.ts";

export const FeedLive = Layer.succeed(Feed)({
  atInstant: (mode) => {
    if (mode === "good") {
      return Effect.succeed({ ev: Ev.make({ label: "ok" }), at: 1000 });
    }
    if (mode === "bad-tag") {
      return Effect.succeed(
        { ev: { label: "untagged" }, at: 1000 } as unknown as {
          readonly ev: Ev;
          readonly at: number;
        },
      );
    }
    return Effect.succeed({ ev: Ev.make({ label: "ok" }), at: 1.5 });
  },
  withDuration: (mode) => {
    if (mode === "good") {
      return Effect.succeed({ ev: Ev.make({ label: "dur" }), d: 250 });
    }
    return Effect.succeed(
      { ev: { label: "untagged" }, d: 250 } as unknown as {
        readonly ev: Ev;
        readonly d: number;
      },
    );
  },
});
`,
    },
  );
  assertEquals(JSON.parse(output), {
    goodAt: { ev: { _tag: "main#Ev", label: "ok" }, at: 1000 },
    badTagAtFailed: true,
    badTagAtHasLabel: true,
    badInstantFailed: true,
    badInstantHasLabel: true,
    goodDur: { ev: { _tag: "main#Ev", label: "dur" }, d: 250 },
    badDurFailed: true,
    badDurHasLabel: true,
  });
});

Deno.test("PRU4.3: schemaNullable preserves falsy present values (0, empty string, false) vs null at runtime", async () => {
  const output = await compileStrictTarget(
    {
      "effektive.json": "{}",
      "main.eff": `
type Int = int
type Text = string
type Flag = boolean
const intS: Schema<Int> = schema()
const textS: Schema<Text> = schema()
const flagS: Schema<Flag> = schema()
export const maybeInt: Schema<Option<Int>, unknown> = schemaNullable(intS)
export const maybeText: Schema<Option<Text>, unknown> = schemaNullable(textS)
export const maybeFlag: Schema<Option<Flag>, unknown> = schemaNullable(flagS)
export const decodeInt = (input: unknown): Option<Int> fails SchemaError ~> schemaDecode(maybeInt, input)
export const decodeText = (input: unknown): Option<Text> fails SchemaError ~> schemaDecode(maybeText, input)
export const decodeFlag = (input: unknown): Option<Flag> fails SchemaError ~> schemaDecode(maybeFlag, input)
`,
    },
    ["main.eff"],
    `
import { Effect, Option } from "effect";
import { decodeFlag, decodeInt, decodeText } from "./main.ts";

console.log(JSON.stringify({
  zero: Option.getOrUndefined(await Effect.runPromise(decodeInt(0))),
  intNull: Option.isNone(await Effect.runPromise(decodeInt(null))),
  empty: Option.getOrUndefined(await Effect.runPromise(decodeText(""))),
  textNull: Option.isNone(await Effect.runPromise(decodeText(null))),
  falseVal: Option.getOrUndefined(await Effect.runPromise(decodeFlag(false))),
  flagNull: Option.isNone(await Effect.runPromise(decodeFlag(null))),
}));
`,
    "effektive-review-pru4-3-",
  );
  assertEquals(JSON.parse(output), {
    zero: 0,
    intNull: true,
    empty: "",
    textNull: true,
    falseVal: false,
    flagNull: true,
  });
});

Deno.test("PRU4.4: deduplicated $fields helpers for schemaDecode, schemaEncode, and schemaMake pass deno fmt --check, strict check, and runtime", async () => {
  const source = `
type Text = string
export type HasToString = { toString?: Text }
const namedSchema: Schema<HasToString> = schema()

export const dec = (input: unknown): HasToString fails SchemaError ~>
  schemaDecode(namedSchema, input)
export const enc = (input: HasToString): HasToString fails SchemaError ~>
  schemaEncode(namedSchema, input)
export const mk = (): HasToString fails SchemaIssue ~>
  schemaMake(namedSchema, {})
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered);
  const mod = emitted.get("main");
  assert(mod !== undefined && mod.ok, JSON.stringify(mod));
  const adapterHeaders =
    mod.value.text.match(/function \$fields(?:\$\d+)?\(/g) ??
      [];
  assertEquals(adapterHeaders, [
    "function $fields(",
    "function $fields$1(",
  ], mod.value.text);
  await withTempDir("effektive-review-pru4-fmt-", async (dir) => {
    const file = `${dir}/main.ts`;
    Deno.writeTextFileSync(file, mod.value.text);
    const run = await new Deno.Command(Deno.execPath(), {
      args: ["fmt", "--check", file],
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      run.code,
      0,
      new TextDecoder().decode(run.stderr) + "\n" + mod.value.text,
    );
  });
  const output = await runStrictTarget(
    emitted,
    `
import { Effect } from "effect";
import { dec, enc, mk } from "./main.ts";

const empty = await Effect.runPromise(dec({}));
const present = await Effect.runPromise(dec({ toString: "ok" }));
const encodedEmpty = await Effect.runPromise(enc(empty));
const encodedPresent = await Effect.runPromise(enc(present));
const made = await Effect.runPromise(mk());

console.log(JSON.stringify({
  emptyHasToString: Object.hasOwn(empty, "toString"),
  presentToString: present.toString,
  encodedEmptyHasToString: Object.hasOwn(encodedEmpty, "toString"),
  encodedPresentToString: encodedPresent.toString,
  madeHasToString: Object.hasOwn(made, "toString"),
}));
`,
    "effektive-review-pru4-4-",
  );
  assertEquals(JSON.parse(output), {
    emptyHasToString: false,
    presentToString: "ok",
    encodedEmptyHasToString: false,
    encodedPresentToString: "ok",
    madeHasToString: false,
  });
});

Deno.test("REC2-2: selector match on narrowed block constants of nominal, tagged-record, and error unions passes deno fmt --check, strict check, and runtime", async () => {
  const source = `
type Int = int
type Text = string
export tagged type A = { n: Int }
export tagged type B = { s: Text }
export type AB = A | B
export type TagA = { kind: "a", n: Int }
export type TagB = { kind: "b", s: Text }
export type TagRec = { kind: "a", n: Int } | { kind: "b", s: Text }
export error E1 = { code: Int }
export error E2 = { msg: Text }

export const nominalNarrowed = (): Int => {
  const x: AB = A({ n: 1 })
  match x {
    A(a) => a.n,
    B(b) => len(b.s)
  }
}

export const nominalNarrowedB = (): Int => {
  const x: AB = B({ s: "hello" })
  match x {
    A(a) => a.n,
    B(b) => len(b.s)
  }
}

export const taggedRecordNarrowed = (): Int => {
  const x: TagRec = { kind: "a", n: 2 }
  match x {
    { kind: "a", ...a } => a.n,
    { kind: "b", ...b } => len(b.s)
  }
}

export const inlineTaggedRecordNarrowed = (): Int => {
  const x: TagA | TagB = { kind: "b", s: "abc" }
  match x {
    { kind: "a", ...a } => a.n,
    { kind: "b", ...b } => len(b.s)
  }
}

export const errorUnionNarrowed = (): Int => {
  const x: E1 | E2 = E1({ code: 7 })
  match x {
    E1(e) => e.code,
    E2(e) => len(e.msg)
  }
}

export const errorUnionNarrowed2 = (): Int => {
  const x: E1 | E2 = E2({ msg: "boom" })
  match x {
    E1(e) => e.code,
    E2(e) => len(e.msg)
  }
}
`;
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", "main.eff": source }),
    "",
    ["main.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerProject(checked.value);
  const emitted = emitProject(lowered);
  const mod = emitted.get("main");
  assert(mod !== undefined && mod.ok, JSON.stringify(mod));
  await withTempDir("effektive-review-rec2-fmt-", async (dir) => {
    const file = `${dir}/main.ts`;
    Deno.writeTextFileSync(file, mod.value.text);
    const run = await new Deno.Command(Deno.execPath(), {
      args: ["fmt", "--check", file],
      stdout: "piped",
      stderr: "piped",
    }).output();
    assertEquals(
      run.code,
      0,
      new TextDecoder().decode(run.stderr) + "\n" + mod.value.text,
    );
  });
  const output = await runStrictTarget(
    emitted,
    `
import {
  nominalNarrowed,
  nominalNarrowedB,
  taggedRecordNarrowed,
  inlineTaggedRecordNarrowed,
  errorUnionNarrowed,
  errorUnionNarrowed2,
} from "./main.ts";

console.log(JSON.stringify({
  nominalNarrowed: nominalNarrowed(),
  nominalNarrowedB: nominalNarrowedB(),
  taggedRecordNarrowed: taggedRecordNarrowed(),
  inlineTaggedRecordNarrowed: inlineTaggedRecordNarrowed(),
  errorUnionNarrowed: errorUnionNarrowed(),
  errorUnionNarrowed2: errorUnionNarrowed2(),
}));
`,
    "effektive-review-rec2-2-",
  );
  assertEquals(JSON.parse(output), {
    nominalNarrowed: 1,
    nominalNarrowedB: 5,
    taggedRecordNarrowed: 2,
    inlineTaggedRecordNarrowed: 3,
    errorUnionNarrowed: 7,
    errorUnionNarrowed2: 4,
  });
});

Deno.test("DD0 runtime: recursive untagged where schema, try/catch literal & pure closure lifting, union $fields discriminator, and layer forkScoped", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
export type Int = int
export type Text = string
export type Tag = "ok" | "err"
export error Boom = { msg: Text }
export error Other = { reason: Text }
export type NonNegNode = { count: Int, children: NonNegNode[] } where (n) => n.count >= 0
export const nodeSchema: Schema<NonNegNode> = schema()
export type ProtoUnion = { a: 1, kind: "x", toString?: Text } | { a: 1, kind: "y", nested: { toString?: Text } }
export const protoSchema: Schema<ProtoUnion> = schema()
export const decodeNode = (raw: unknown): NonNegNode ~> schemaDecode(nodeSchema, raw)
export const decodeProto = (raw: unknown): ProtoUnion ~> schemaDecode(protoSchema, raw)
export service Gate {
  failer(): Int fails Boom
  note(ev: Text): void
}
export service Bg {
  idempotent get(): Int
}
export const catchLiteral = (): Tag with Gate.failer ~>
  try {
    Gate.failer()
    "ok"
  } catch {
    Boom(_) => "err"
  }
export const catchPureFn = (): ((n: Int) ~> Int) with Gate.failer ~>
  try {
    Gate.failer()
    (n: Int) => n + 1
  } catch {
    Boom(_) => (n: Int) => n + 10
  }
export const ensureLiteral = (): Tag with Gate.failer | Gate.note ~>
  try {
    Gate.failer()
    "ok"
  } finally {
    Gate.note("done")
  }
export const bgLayer: Layer<Bg> = layer(Bg, {
  forkScoped(1)
  { get: () => 42 }
})
export const useBg = (): Int with Bg.get ~> Bg.get()
`,
    },
    ["main.eff"],
    `
import { Effect, Exit, Layer } from "effect";
import {
  catchLiteral,
  catchPureFn,
  decodeNode,
  decodeProto,
  ensureLiteral,
  Gate,
  Boom,
  bgLayer,
  useBg,
} from "./main.ts";

const notes: string[] = [];
const GateLive = Layer.succeed(Gate)({
  failer: () => Effect.fail(new Boom({ msg: "fail" })),
  note: (ev) => Effect.sync(() => { notes.push(ev); }),
});

const badNode = await Effect.runPromiseExit(decodeNode({ count: -5, children: [] }));
const goodNode = await Effect.runPromise(decodeNode({ count: 3, children: [{ count: 0, children: [] }] }));
const protoY = await Effect.runPromise(decodeProto({ a: 1, kind: "y", nested: {} }));
const lit = await Effect.runPromise(catchLiteral().pipe(Effect.provide(GateLive)));
const fn = await Effect.runPromise(catchPureFn().pipe(Effect.provide(GateLive)));
const fnOut = await Effect.runPromise(fn(5));
const ensureOut = await Effect.runPromiseExit(ensureLiteral().pipe(Effect.provide(GateLive)));
const bgOut = await Effect.runPromise(useBg().pipe(Effect.provide(bgLayer)));

console.log(JSON.stringify({
  badNodeFailed: Exit.isFailure(badNode),
  goodCount: goodNode.count,
  protoKind: protoY.kind,
  lit,
  fnOut,
  ensureFailed: Exit.isFailure(ensureOut),
  notes,
  bgOut,
}));
`,
    "effektive-dd0-runtime-",
  );
  assertEquals(JSON.parse(output), {
    badNodeFailed: true,
    goodCount: 3,
    protoKind: "y",
    lit: "err",
    fnOut: 15,
    ensureFailed: true,
    notes: ["done"],
    bgOut: 42,
  });
});

Deno.test("DD1 runtime: direct record bodies and omitted-else guards pass strict check and execute", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
export type Int = int
export type Text = string
export type Bool = boolean
export type Pos = int where (n) => n > 0
export type Pair = { a: Int, b: Int }
export type Wrap = { a: Int }
export error NonPos = { n: Int }
export service Audit {
  record(msg: Text): void
}
export const mk = (): Pair => { a: 1, b: 2 }
export const spread = (p: Pair): Pair => { ...p, a: 9 }
export const shorthand = (a: Int, b: Int): Pair => { a: a, b: b }
export const singleComma = (a: Int): Wrap => { a: a, }
export const maybeAudit = (flag: Bool): void with Audit.record ~> {
  if (flag) { Audit.record("seen") }
}
export const requirePos = (x: Int): Pos fails NonPos ~> {
  if (x <= 0) { fail(NonPos({ n: x })) }
  Pos(x)
}
`,
    },
    ["main.eff"],
    `
import { Effect, Exit, Layer } from "effect";
import {
  Audit,
  maybeAudit,
  mk,
  requirePos,
  shorthand,
  singleComma,
  spread,
} from "./main.ts";

const logs: string[] = [];
const AuditLive = Layer.succeed(Audit)({
  record: (msg) => Effect.sync(() => { logs.push(msg); }),
});

const a = mk();
const b = spread(a);
const c = shorthand(3, 4);
const d = singleComma(7);
await Effect.runPromise(maybeAudit(false).pipe(Effect.provide(AuditLive)));
await Effect.runPromise(maybeAudit(true).pipe(Effect.provide(AuditLive)));
const posOk = await Effect.runPromise(requirePos(5));
const posBad = await Effect.runPromiseExit(requirePos(0));

console.log(JSON.stringify({
  a,
  b,
  c,
  d,
  logs,
  posOk,
  posBadFailed: Exit.isFailure(posBad),
}));
`,
    "effektive-dd1-runtime-",
  );
  assertEquals(JSON.parse(output), {
    a: { a: 1, b: 2 },
    b: { a: 9, b: 2 },
    c: { a: 3, b: 4 },
    d: { a: 7 },
    logs: ["seen"],
    posOk: 5,
    posBadFailed: true,
  });
});

Deno.test("DD2 runtime: explicit schemaDecode/schemaEncode and 3-layer mergeLayers pass strict check and execute", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
export type Int = int
export type Text = string
export type Pos = int where (n) => n > 0
export type User = { name: Text, age: Pos }

const userSchema: Schema<User> = schema()
export const parseUser = (raw: unknown): User fails SchemaError ~> schemaDecode(userSchema, raw)
export const encodeUser = (u: User): User fails SchemaError ~> schemaEncode(userSchema, u)

export service S1 { v1(): Int }
export service S2 { v2(): Int }
export service S3 { v3(): Int }

export const l1: Layer<S1> = layer(S1, { v1: () => 10 })
export const l2: Layer<S2> = layer(S2, { v2: () => 20 })
export const l3: Layer<S3> = layer(S3, { v3: () => 30 })
export const merged: Layer<S1 | S2 | S3> = mergeLayers(l1, l2, l3)

export const sumAll = (): Int with S1.v1 | S2.v2 | S3.v3 ~>
  S1.v1() + S2.v2() + S3.v3()
`,
    },
    ["main.eff"],
    `
import { Effect, Exit } from "effect";
import { encodeUser, merged, parseUser, sumAll } from "./main.ts";

const okUser = await Effect.runPromise(parseUser({ name: "Ada", age: 30 }));
const badUser = await Effect.runPromiseExit(parseUser({ name: "Ada", age: 0 }));
const encoded = await Effect.runPromise(encodeUser(okUser));
const total = await Effect.runPromise(sumAll().pipe(Effect.provide(merged)));

console.log(JSON.stringify({
  okUser,
  badUserFailed: Exit.isFailure(badUser),
  encoded,
  total,
}));
`,
    "effektive-dd2-runtime-",
  );
  assertEquals(JSON.parse(output), {
    okUser: { name: "Ada", age: 30 },
    badUserFailed: true,
    encoded: { name: "Ada", age: 30 },
    total: 60,
  });
});

Deno.test("DD3 runtime: unified map handles pure arrays, concurrent effect arrays, and streams", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
export type Int = int
export service Counter {
  next(n: Int): Int
}
export service Source {
  pull(n: Int): Option<[Int, Int]>
}

export const pureArr = (xs: Int[]): Int[] => map(xs, (n) => n * 2)
export const seqArr = (xs: Int[]): Int[] with Counter.next ~> map(xs, (n) ~> Counter.next(n))
export const concArr = (xs: Int[]): Int[] with Counter.next ~> map(xs, (n) ~> Counter.next(n), { concurrency: 2 })

const s = unfold(0, (n) ~> Source.pull(n))
export const pureStream = (): Int[] with Source.pull ~>
  runStream(map(s, (n) => n + 10), takeSink(3))
export const concStream = (): Int[] with Source.pull | Counter.next ~>
  runStream(map(s, (n) ~> Counter.next(n), { concurrency: 2 }), takeSink(3))
`,
    },
    ["main.eff"],
    `
import { Effect, Layer, Option } from "effect";
import { Counter, Source, concArr, concStream, pureArr, pureStream, seqArr } from "./main.ts";

const CounterLive = Layer.succeed(Counter)({
  next: (n) => Effect.succeed(n + 1),
});
const SourceLive = Layer.succeed(Source)({
  pull: (n) => Effect.succeed(n < 3 ? Option.some([n, n + 1] as const) : Option.none()),
});

const a = pureArr([1, 2, 3]);
const b = await Effect.runPromise(seqArr([1, 2, 3]).pipe(Effect.provide(CounterLive)));
const c = await Effect.runPromise(concArr([10, 20]).pipe(Effect.provide(CounterLive)));
const d = await Effect.runPromise(pureStream().pipe(Effect.provide(SourceLive)));
const e = await Effect.runPromise(concStream().pipe(Effect.provide(Layer.mergeAll(SourceLive, CounterLive))));

console.log(JSON.stringify({ a, b, c, d, e }));
`,
    "effektive-dd3-runtime-",
  );
  assertEquals(JSON.parse(output), {
    a: [2, 4, 6],
    b: [2, 3, 4],
    c: [11, 21],
    d: [10, 11, 12],
    e: [1, 2, 3],
  });
});

Deno.test("DD4 runtime: thunkless retry, timeout, provide, layer blocks, scoped, forkScoped, all, and direct race", async () => {
  const output = await compileStrictTarget(
    {
      "main.eff": `
export type Int = int
export error Boom = {}
export service Store {
  readonly next(): Int fails Boom
}
export service Audit {
  mark(n: Int): void
  wait(): void
}

export const directStore: Layer<Store> = layer(Store, {
  next: () => 10,
})

export const blockStore: Layer<Store, never, Audit.mark> = layer(Store, {
  Audit.mark(100)
  { next: () => 25 }
})

export const useStore = (): Int fails Boom with Store.next ~> Store.next()

export const runDd4 = (): {
  retried: Int,
  timed: Int,
  scopedSum: Int,
  allRec: { a: Int, b: Int },
  allArr: Int[],
  raced: Int,
} fails Boom | TimeoutError with Store.next | Audit.mark | Audit.wait ~> {
  const retried = retry(Store.next(), { times: 2 })
  const timed = timeout(Store.next(), 500ms)
  const scopedSum = scoped({
    forkScoped(Audit.mark(7))
    Audit.wait()
    15
  })
  const allRec = all({ a: Store.next(), b: 2 })
  const allArr = all([Store.next(), 3])
  const raced = race([Store.next(), 99])
  { retried: retried, timed: timed, scopedSum: scopedSum, allRec: allRec, allArr: allArr, raced: raced }
}
`,
    },
    ["main.eff"],
    `
import { Deferred, Effect, Layer, Ref } from "effect";
import { Audit, Boom, Store, blockStore, directStore, runDd4, useStore } from "./main.ts";

const marks: number[] = [];
const attempts = Ref.makeUnsafe(0);
const childMarked = Deferred.makeUnsafe<void>();

const StoreLive = Layer.succeed(Store)({
  next: () =>
    Ref.updateAndGet(attempts, (n) => n + 1).pipe(
      Effect.flatMap((n) => n === 1 ? Effect.fail(new Boom({})) : Effect.succeed(n)),
    ),
});
const AuditLive = Layer.succeed(Audit)({
  mark: (n) =>
    Effect.sync(() => {
      marks.push(n);
    }).pipe(Effect.andThen(n === 7 ? Deferred.succeed(childMarked, undefined) : Effect.void)),
  wait: () => Deferred.await(childMarked),
});

const directProvided = await Effect.runPromise(useStore().pipe(Effect.provide(directStore)));
const blockProvided = await Effect.runPromise(
  useStore().pipe(Effect.provide(Layer.provide(blockStore, AuditLive))),
);
const rest = await Effect.runPromise(
  runDd4().pipe(Effect.provide(Layer.mergeAll(StoreLive, AuditLive))),
);
const result = { ...rest, directProvided, blockProvided };

console.log(JSON.stringify({ result, marks }));
`,
    "effektive-dd4-runtime-",
  );
  assertEquals(JSON.parse(output), {
    result: {
      retried: 2,
      timed: 3,
      directProvided: 10,
      blockProvided: 25,
      scopedSum: 15,
      allRec: { a: 4, b: 2 },
      allArr: [5, 3],
      raced: 6,
    },
    marks: [100, 7],
  });
});
