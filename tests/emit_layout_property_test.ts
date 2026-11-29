// Property tests of the emitted layout that need no subprocess. Three laws,
// tested on seeds and not proved. The `deno fmt` law is in
// `emit_layout_property_slow_test.ts`.
//
// L2: a program of each generated form, with one unrelated declaration added
//     at its end, emits each earlier top-level block with the same text. The
//     blocks are the text without its source map comment, cut at blank lines,
//     and the added declaration is the block that holds its name. A second
//     check pins the layout of a local closure: when the one-line type
//     annotation of the binding fits in 80 columns, the binding line is
//     `const <name>: <annotation> = (`, for parameter names of 30 to 60
//     characters.
// L3: a generated document tree rendered at a generated width has no line wider
//     than the width, unless the line holds a wide atom, which is longer than
//     the width. A tree with no hard line whose one-line width is within the
//     width renders on one line, and a tree with a break point renders on more
//     than one line when the width is one less than its one-line width.
// L4: for each function declaration of a generated program, the header text of
//     `declarationTypeText` equals the emitted header, up to white space and
//     trailing commas.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import {
  checkProject,
  lowerProject,
  memoryHost,
} from "../src/core/frontend.ts";
import { emitProject } from "../src/core/typescript.ts";
import { declarationTypeText } from "../src/core/emit/emit.ts";
import {
  bracketed,
  type Doc,
  fill,
  group,
  hard,
  indent,
  join,
  line,
  render,
} from "../src/core/emit/doc.ts";
import { generateProject } from "./support/generate.ts";
import { layoutPrograms } from "./support/emit_layout_programs.ts";
import {
  randomBetween,
  randomChance,
  randomPick,
} from "./support/random_values.ts";
import type { Random } from "./support/random_values.ts";

type Counts = Map<string, number>;

function tally(counts: Counts, key: string, by = 1): void {
  if (by === 0) return;
  counts.set(key, (counts.get(key) ?? 0) + by);
}

function sorted(counts: Counts): readonly [string, number][] {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The emitted text of each module of `files`, by module name. */
function emittedTexts(
  files: Readonly<Record<string, string>>,
  entries: readonly string[],
): ReadonlyMap<string, string> {
  const checked = checkProject(memoryHost(files), "", entries);
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics.map((d) => d.code), []);
  const emitted = emitProject(lowerProject(checked.value), {
    config: checked.value.analysis.project.config,
  });
  return new Map(
    [...emitted].map(([name, result]) => {
      assert(result.ok, `${name}: ${JSON.stringify(result)}`);
      return [name, result.value.text];
    }),
  );
}

/** The top-level blocks of an emitted text: no source map comment, cut at blank lines. */
function blocks(text: string): readonly string[] {
  return text.slice(0, text.lastIndexOf("\n//#")).split("\n\n");
}

// ------------------------------------------------------------------ BP2-35.L2

const L2_SEEDS = [1, 2, 3] as const;
Deno.test("BP2-35.L2: an added unrelated declaration leaves each earlier block unchanged", () => {
  const counts: Counts = new Map();
  for (const seed of L2_SEEDS) {
    const programs = layoutPrograms(makeRandom(seed));
    const files: Record<string, string> = { "effektive.json": "{}" };
    const withAddition: Record<string, string> = { "effektive.json": "{}" };
    for (const [i, p] of programs.entries()) {
      files[`m${i}.eff`] = p.source;
      withAddition[`m${i}.eff`] = p.source +
        `export const unrelatedDeclaration${i} = (): Text => "unrelated"\n`;
    }
    const entries = programs.map((_, i) => `m${i}.eff`);
    const before = emittedTexts(files, entries);
    const after = emittedTexts(withAddition, entries);
    for (const [i, p] of programs.entries()) {
      const label = `seed ${seed}, ${p.kind}`;
      const old = blocks(before.get(`m${i}`) ?? "");
      const added = blocks(after.get(`m${i}`) ?? "");
      const unrelated = added.filter((b) =>
        b.includes(`unrelatedDeclaration${i}`)
      );
      assertEquals(unrelated.length, 1, `${label}: the added declaration`);
      tally(counts, "added declaration");
      assertEquals(
        added.filter((b) => !b.includes(`unrelatedDeclaration${i}`)),
        old,
        `${label}: an earlier block changed`,
      );
      tally(counts, "earlier blocks kept", old.length);
    }
  }
  assertEquals(sorted(counts), [
    ["added declaration", 78],
    ["earlier blocks kept", 549],
  ]);
});

/** `n` letters after `prefix`. */
function letters(prefix: string, n: number): string {
  return prefix + "abcdefghij".repeat(7).slice(0, n - prefix.length);
}

Deno.test("BP2-35.L2: a local closure keeps its type annotation on one line when it fits", () => {
  const counts: Counts = new Map();
  for (const seed of L2_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 8; step++) {
      const binding = letters("adder", randomBetween(random, 5, 12));
      const names = ["alpha", "beta", "gamma"].map((p) =>
        letters(p, randomBetween(random, 30, 60))
      );
      const annotation = "(a: Int, b: Int, c: Int) => (a: Int) => Int";
      const source =
        `export type Int = int\nexport const read = (n: Int): Int => {\n  const ${binding} = (${
          names[0]
        }: Int, ${names[1]}: Int, ${names[2]}: Int) => (z: Int) => ${
          names[0]
        } + ${names[1]} + ${names[2]} + z\n  ${binding}(n, n, n)(n)\n}\n`;
      const text = [
        ...emittedTexts({ "effektive.json": "{}", "m.eff": source }, ["m.eff"])
          .values(),
      ][0];
      assert(
        text.includes(`\n  const ${binding}: ${annotation} = (\n`),
        `seed ${seed}, step ${step}: no one-line annotation for ${binding}:\n${text}`,
      );
      tally(counts, "one-line annotation");
    }
  }
  assertEquals(sorted(counts), [["one-line annotation", 24]]);
});

// ------------------------------------------------------------------ BP2-35.L3

/** A model of a document, with its own width computation. */
type Spec =
  | { readonly k: "atom"; readonly text: string }
  | {
    readonly k: "bracket";
    readonly open: string;
    readonly close: string;
    readonly padded: boolean;
    readonly items: readonly Spec[];
  }
  | { readonly k: "fill"; readonly items: readonly Spec[] }
  | { readonly k: "block"; readonly items: readonly Spec[] };

const WIDE = "W";

/** A tree of the given depth. `wideWidth` is the length of a wide atom, or 0 for none. */
function randomSpec(random: Random, depth: number, wideWidth: number): Spec {
  const choice = depth === 0 ? 0 : randomBetween(random, 0, 5);
  if (choice <= 1) {
    const wide = wideWidth > 0 && randomChance(random, 0.08);
    return {
      k: "atom",
      text: wide
        ? WIDE.repeat(wideWidth)
        : "abcdefghijklmnopqrstuvwxyz".slice(0, randomBetween(random, 1, 12)),
    };
  }
  const items = Array.from(
    { length: randomBetween(random, 0, 5) },
    () => randomSpec(random, depth - 1, wideWidth),
  );
  if (choice === 5) return { k: "block", items };
  if (choice === 4) return { k: "fill", items };
  return {
    k: "bracket",
    open: randomPick(random, ["(", "[", "{", "f("]),
    close: randomPick(random, [")", "]", "}"]),
    padded: randomChance(random, 0.5),
    items,
  };
}

function docOf(spec: Spec): Doc {
  if (spec.k === "atom") return spec.text;
  const items = spec.items.map(docOf);
  if (spec.k === "bracket") {
    return bracketed(spec.open, spec.close, items, spec.padded);
  }
  if (spec.k === "fill") {
    return fill(
      items.flatMap((d, i) => (i === 0 ? [d] : [line, d])),
      1,
    );
  }
  return items.length === 0
    ? "{}"
    : ["{", indent([hard, join(hard, items)]), hard, "}"];
}

/** The width of the tree on one line, or `undefined` when a hard line is inside. */
function flatWidth(spec: Spec): number | undefined {
  if (spec.k === "atom") return spec.text.length;
  if (spec.k === "block") return spec.items.length === 0 ? 2 : undefined;
  const widths = spec.items.map(flatWidth);
  if (widths.some((w) => w === undefined)) return undefined;
  const inner = widths.reduce<number>((sum, w) => sum + (w ?? 0), 0);
  if (spec.k === "fill") return inner + Math.max(0, widths.length - 1);
  if (widths.length === 0) return spec.open.length + spec.close.length;
  return spec.open.length + spec.close.length + inner +
    2 * (widths.length - 1) + (spec.padded ? 2 : 0);
}

/** True when the tree has a place where a line can break. */
function canBreak(spec: Spec): boolean {
  if (spec.k === "atom") return false;
  if (spec.k === "block") return spec.items.length > 0;
  if (spec.k === "fill") {
    return spec.items.length > 1 ||
      spec.items.some(canBreak);
  }
  return spec.items.length > 0;
}

const L3_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

Deno.test("BP2-35.L3: a rendered line fits its width unless it holds a wide atom", () => {
  const counts: Counts = new Map();
  for (const seed of L3_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 40; step++) {
      const width = randomBetween(random, 30, 60);
      const spec = randomSpec(random, 4, width + randomBetween(random, 1, 10));
      const text = render(group(docOf(spec), undefined, undefined), width)
        .text;
      const label = `seed ${seed}, step ${step}, width ${width}`;
      for (const row of text.split("\n")) {
        if (row.includes(WIDE)) {
          tally(counts, "line with a wide atom");
        } else {
          assert(
            row.length <= width,
            `${label}: ${row.length} columns in ${JSON.stringify(row)}`,
          );
          tally(counts, "line within the width");
        }
      }
    }
  }
  assertEquals(sorted(counts), [
    ["line with a wide atom", 343],
    ["line within the width", 5027],
  ]);
});

Deno.test("BP2-35.L3: a tree with no hard line renders on one line exactly when it fits", () => {
  const counts: Counts = new Map();
  for (const seed of L3_SEEDS) {
    const random = makeRandom(seed);
    for (let step = 0; step < 60; step++) {
      const spec = randomSpec(random, 4, 0);
      const flat = flatWidth(spec);
      const label = `seed ${seed}, step ${step}`;
      if (flat === undefined) {
        tally(counts, "tree with a hard line");
        continue;
      }
      const doc = group(docOf(spec), undefined, undefined);
      const text = (width: number) => render(doc, width).text;
      assertEquals(
        text(flat + randomBetween(random, 0, 5)).includes("\n"),
        false,
        `${label}: the tree of width ${flat} broke`,
      );
      tally(counts, "one line");
      if (canBreak(spec) && flat > 1) {
        assertEquals(
          text(flat - 1).includes("\n"),
          true,
          `${label}: the tree of width ${flat} stayed on one line at ${
            flat - 1
          }`,
        );
        tally(counts, "broken one column short");
      }
    }
  }
  assertEquals(sorted(counts), [
    ["broken one column short", 65],
    ["one line", 278],
    ["tree with a hard line", 202],
  ]);
});

// ------------------------------------------------------------------ BP2-35.L4

const L4_SEEDS = [1, 2, 3] as const;

/** Without white space and without a comma before a closing bracket. */
function squeezed(text: string): string {
  return text.replace(/\s+/g, "").replace(/,([)\]}>])/g, "$1");
}

Deno.test("BP2-35.L4: the one-line header equals the emitted header up to white space", () => {
  const counts: Counts = new Map();
  for (const seed of L4_SEEDS) {
    const project = generateProject({ declarations: 12, seed });
    const files: Record<string, string> = Object.fromEntries(project.sources);
    const entries = ["app.eff"];
    const programs = layoutPrograms(makeRandom(seed));
    for (const [i, p] of programs.entries()) {
      files[`layout${i}.eff`] = p.source;
      entries.push(`layout${i}.eff`);
    }
    const checked = checkProject(memoryHost(files), "", entries);
    assert(checked.ok, JSON.stringify(checked));
    assertEquals(checked.value.diagnostics.map((d) => d.code), []);
    const config = checked.value.analysis.project.config;
    const lowered = lowerProject(checked.value);
    const emitted = emitProject(lowered, { config });
    for (const [name, result] of lowered) {
      assert(result.ok, `${name}: ${JSON.stringify(result)}`);
      const module = emitted.get(name);
      assert(module?.ok, `${name}: ${JSON.stringify(module)}`);
      for (const d of result.value.declarations) {
        if (d.kind !== "function") continue;
        if (!d.written.result) {
          tally(counts, "result not written");
          continue;
        }
        const label = `seed ${seed}, ${name}.${d.name}`;
        const header = declarationTypeText(result.value, { config }, d.id);
        assert(header.ok, `${label}: ${JSON.stringify(header)}`);
        const start = module.value.text.indexOf(`const ${d.name} =`);
        assert(start >= 0, `${label}: no declaration in the emitted text`);
        const emittedHeader = squeezed(
          module.value.text.slice(start + `const ${d.name} =`.length),
        );
        const expected = squeezed(header.value) + "=>";
        assertEquals(
          emittedHeader.slice(0, expected.length),
          expected,
          `${label}: header differs`,
        );
        tally(counts, "header equal");
      }
    }
  }
  assertEquals(sorted(counts), [
    ["header equal", 112],
    ["result not written", 15],
  ]);
});

Deno.test("F15: a closure parameter wider than 80 columns moves its type below the colon", () => {
  const source =
    "export type Int = int\nconst read = (xs: Int[]) => xs |> map((a: Int) => (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: Int) => ({ l: a, r: a }))\n";
  const text = emittedTexts({ "effektive.json": "{}", "m.eff": source }, [
    "m.eff",
  ]).get("m") ?? "";
  assertStringIncludes(
    text,
    "      bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:\n        Int,\n",
  );
});
