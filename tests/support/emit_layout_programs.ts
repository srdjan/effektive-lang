// @light-fp adapter
// Generated programs for the emitted layout property tests. Each program is one
// module. A program uses identifiers of 30 to 110 characters in a syntactic
// position, long strings, long closure chains in call arguments, local bindings
// with long types, refined types, checked entries, sensitive-field
// helpers, record fields that hold an option, a tuple, and a literal union,
// a recursive record type, and a local closure of one head. The text is plain
// Effektive source, so the tests compile it as it is.

import { randomBetween, randomPick } from "./random_values.ts";
import type { Random } from "./random_values.ts";

export const MIN_NAME = 30;
export const MAX_NAME = 110;

/** One generated module: a label for a failure message and its source. */
export interface LayoutProgram {
  readonly kind: string;
  readonly source: string;
}

const HEAD = "export type Int = int\nexport type Text = string\n";

/** `prefix` followed by letters, so that the identifier has `length` characters. */
function name(random: Random, prefix: string, range: Range): string {
  const total = randomBetween(random, range.lo, range.hi);
  return prefix + "abcdefghij".repeat(12).slice(0, total - prefix.length);
}

/** A string literal body of 30 to 110 characters. */
function words(random: Random, tag: string, range: Range): string {
  const length = randomBetween(random, range.lo, range.hi);
  return (tag + " lorem ipsum dolor sit amet ".repeat(5)).slice(0, length);
}

/** The lengths of an identifier or string, inclusive. */
interface Range {
  readonly lo: number;
  readonly hi: number;
}
const FULL: Range = { lo: MIN_NAME, hi: MAX_NAME };

type Form = (random: Random, range: Range) => string;

const FORMS: Readonly<Record<string, Form>> = {
  error: (r, range) => {
    const e = name(r, "Error", range);
    return `${HEAD}export error ${e} = { message: string }\nexport const read = (): Text => ${e}({ message: "ok" }).message\n`;
  },
  struct: (r, range) => {
    const f = name(r, "field", range);
    return `${HEAD}export type Box = { ${f}: string }\nexport const read = (): Text => { const box: Box = { ${f}: "ok" }\n box.${f} }\n`;
  },
  arrow: (r, range) => {
    const f = name(r, "fn", range);
    return `${HEAD}export const ${f} = (text: Text): Text => text\nexport const read = (): Text => ${f}("ok")\n`;
  },
  block: (r, range) => {
    const f = name(r, "fn", range);
    return `${HEAD}export const ${f} = (text: Text): Text => { const value = text\n value }\nexport const read = (): Text => ${f}("ok")\n`;
  },
  member: (r, range) => {
    const f = name(r, "field", range);
    return `${HEAD}export type Box = { ${f}: string }\nexport const read = (box: Box): Text => box.${f}\n`;
  },
  nested: (r, range) => {
    const f = name(r, "field", range);
    const n = name(r, "inner", range);
    return `${HEAD}export type Box = { ${n}: { ${f}: string } }\nexport const read = (box: Box): Text => box.${n}.${f}\n`;
  },
  service: (r, range) => {
    const s = name(r, "Service", range);
    return `${HEAD}export service ${s} { read(): Text }\nexport const read = (): Text with ${s}.read ~> { const value = ${s}.read()\n value }\n`;
  },
  parameter: (r, range) => {
    const t = name(r, "Alias", range);
    return `${HEAD}export type ${t} = Text\nexport const read = (value: ${t}): Text => value\n`;
  },
  longparameter: (r, range) => {
    const p = name(r, "parameter", range);
    return `${HEAD}export const read = (${p}: Text): Text => ${p}\n`;
  },
  optional: (r, range) => {
    const f = name(r, "field", range);
    return `${HEAD}export type Box = { ${f}?: string }\nexport const read = (box: Box): Option<Text> => box.${f}\n`;
  },
  brand: (r, range) => {
    const b = name(r, "Brand", range);
    return `${HEAD}export type ${b} = string\nexport const read = (text: Text): ${b} => ${b}(text)\n`;
  },
  schemamake: (r, range) => {
    const p = name(r, "schema", range);
    return `${HEAD}export const read = (${p}: Schema<Text>): Text fails SchemaIssue ~> schemaMake(${p}, "ok")\n`;
  },
  firstArm: (r, range) => {
    const s = words(r, "s", range);
    const t = words(r, "t", range);
    return `${HEAD}export const read = (s: Text): Int => match s {\n  "${s}" => 1,\n  "${t}" => 2,\n  _ => 4\n}\n`;
  },
  laterArm: (r, range) => {
    const s = words(r, "s", range);
    const t = words(r, "t", range);
    return `${HEAD}export const read = (s: Text): Int => match s {\n  "short" => 1,\n  "${s}" => 2,\n  "${t}" => 3,\n  _ => 4\n}\n`;
  },
  armName: (r, range) => {
    const f = name(r, "pick", range);
    const s = words(r, "s", range);
    return `${HEAD}export const ${f} = (s: Text): Text => s\nexport const read = (s: Text): Text => match s {\n  "${s}" => ${f}(s),\n  _ => ${f}("x")\n}\n`;
  },
  ifChain: (r, range) => {
    const s = words(r, "s", range);
    return `${HEAD}export const read = (s: Text): Int =>\n  if (s === "short") { 1 } else if (s === "${s}") { 2 } else { 4 }\n`;
  },
  ifNames: (r, range) => {
    const a = name(r, "left", range);
    const b = name(r, "right", range);
    return `${HEAD}export const read = (${a}: Int, ${b}: Int): Int =>\n  if (${a} > 1) { 1 } else if (${a} > 1 && ${b} > 1000 && ${a} < 1000) { 2 } else { 4 }\n`;
  },
  localClosures: (r, range) => {
    const [a, b, c, d] = [
      name(r, "alpha", range),
      name(r, "beta", range),
      name(r, "gamma", range),
      name(r, "delta", range),
    ];
    const [f, g, h] = [
      name(r, "adder", range),
      name(r, "mixer", range),
      name(r, "third", range),
    ];
    return `${HEAD}export const read = (n: Int): Int => {\n  const ${f} = (${a}: Int, ${b}: Int, ${c}: Int) => (z: Int) => ${a} + ${b} + ${c} + z\n  const ${g} = (${b}: Int) => (${c}: Int) => (${d}: Int) => ${b} + ${c} + ${d} + n\n  const ${h} = (${a}: Int) => (${d}: Int) => ({ left: ${a}, right: ${d}, total: ${a} + ${d} })\n  ${f}(n, n, n)(n) + ${g}(n)(n)(n) + ${h}(n)(n).total\n}\n`;
  },
  closureObject: (r, range) => {
    const [l, m, t] = [
      name(r, "left", range),
      name(r, "right", range),
      name(r, "total", range),
    ];
    return `${HEAD}const read = (xs: Int[]) => map(xs, (alpha: Int) => (beta: Int) => ({ ${l}: alpha, ${m}: beta, ${t}: alpha + beta }))\n`;
  },
  closureArgument: (r, range) => {
    const a = name(r, "alpha", range);
    const b = name(r, "beta", range);
    const [l, m, t] = [
      name(r, "left", range),
      name(r, "right", range),
      name(r, "total", range),
    ];
    return `${HEAD}const read = (xs: Int[]) => map(xs, (${a}: Int) => (${b}: Int) => ({ ${l}: ${a}, ${m}: ${b}, ${t}: ${a} + ${b} }))\n`;
  },
  closureFold: (r, range) => {
    const a = name(r, "accumulator", range);
    const c = name(r, "current", range);
    return `${HEAD}const read = (xs: Int[]) => fold(xs, (q: Int) => q, (${a}, ${c}) => (q: Int) => q + 1)\n`;
  },
  closureArrayBinding: (r, range) => {
    const [l, m, t] = [
      name(r, "left", range),
      name(r, "right", range),
      name(r, "total", range),
    ];
    const maker = name(r, "maker", range);
    return `${HEAD}const ${maker} = (n: Int) => (m: Int) => ({ ${l}: n, ${m}: m, ${t}: n + m })\nconst makers = (xs: Int[]) => map(xs, (n: Int) => ${maker}(n))\nexport const read = (xs: Int[]): Int[] => {\n  const functions = makers(xs)\n  map(functions, (f) => f(1).${l})\n}\n`;
  },
  refined: (r, range) => {
    const [a, b, w] = [
      name(r, "low", range),
      name(r, "high", range),
      name(r, "Window", range),
    ];
    return `${HEAD}export type ${w} = { ${a}: int, ${b}: int } where (w) => w.${a} > 0 && w.${b} - w.${a} >= 1\nexport type Pos${
      name(r, "N", range)
    } = int where (n) => n > 0\n`;
  },
  schemaFields: (r, range) => {
    const [o, t, u] = [
      name(r, "maybe", range),
      name(r, "pair", range),
      name(r, "kind", range),
    ];
    return `${HEAD}export type Box = { ${o}: Option<Text>, ${t}: [Int, Text], ${u}: "alpha" | "beta" }\nexport const read = (box: Box): Text => box.${u}\n`;
  },
  checked: (r, range) => {
    const [p, q] = [name(r, "first", range), name(r, "second", range)];
    const f = name(r, "entry", range);
    const s = name(r, "short", range);
    return `${HEAD}const consume = (value: Int): Int => value\nexport const ${f} = (${p}, ${q}): Int fails SchemaError ~>\n  consume(${p}.amount) + consume(${q}.amount)\nexport const ${s} = (a, b): Int fails SchemaError ~> consume(a.amount) + consume(b.amount)\n`;
  },
  sensitive: (r, range) => {
    const [w, i, l] = [
      name(r, "Wrapper", range),
      name(r, "inner", range),
      name(r, "label", range),
    ];
    const d = name(r, "decode", range);
    return `${HEAD}export type Sensitive = { __proto__?: Text, toString?: Text }\nexport type ${w} = { ${i}: Sensitive, ${l}: Text }\nconst schemaOf: Schema<${w}> = schema()\nexport const ${d} = (input: unknown): ${w} fails SchemaError ~>\n  schemaDecode(schemaOf, input)\n`;
  },
  recursive: (r, range) => {
    const t = name(r, "Tree", range);
    return `${HEAD}export type ${t} = { value: Int, children: ${t}[], groups: ${t}[][] }\n`;
  },
  localClosure: (r, range) => {
    const a = name(r, "alpha", range);
    return `${HEAD}export const read = (n: Int): Int => {\n  const s = (${a}: Int) => ({ left: ${a}, right: n })\n  s(n).left\n}\n`;
  },
};

/**
 * The name lengths of each form that stay a `deno fmt` fixed point on the
 * committed seeds. A form that is not here takes names up to `MAX_NAME`. Each
 * limit marks a compiler finding: outside it, the emitted text differs from
 * `deno fmt` output (decision D12). Remove a limit when its finding is fixed.
 */
const LIMITS: Readonly<Record<string, Range>> = {};

/** The form names, in a fixed order. */
export const FORM_KINDS: readonly string[] = Object.keys(FORMS);

/** One module of each form, with lengths drawn from `random`. */
export function layoutPrograms(random: Random): readonly LayoutProgram[] {
  return FORM_KINDS.map((kind) => ({
    kind,
    source: FORMS[kind](random, LIMITS[kind] ?? FULL),
  }));
}

/** One module of a form chosen at random. */
export function oneLayoutProgram(random: Random): LayoutProgram {
  const kind = randomPick(random, FORM_KINDS);
  return { kind, source: FORMS[kind](random, LIMITS[kind] ?? FULL) };
}
