// Fast suite covering DD1–DD5 Documented Defaults:
// - DD1: direct record bodies after => and optional else on void/never if

import { assert, assertEquals } from "@std/assert";
import { Program } from "../src/core/frontend.ts";
import { validateModule } from "../src/core/validate/index.ts";

function check(files: Readonly<Record<string, string>>) {
  const updated = Program(undefined).update({ set: files });
  assert(updated.ok, JSON.stringify(updated));
  return updated.value;
}

function validateOk(files: Readonly<Record<string, string>>) {
  const revision = check(files);
  assertEquals(revision.diagnostics, []);
  const sources = revision.sourceTexts();
  for (const name of revision.moduleNames()) {
    const ir = revision.lowered(name);
    assert(ir !== undefined && ir.ok, name);
    const problems = validateModule(ir.value, sources);
    assertEquals(problems, [], `${name}: ${JSON.stringify(problems)}`);
  }
  return revision;
}

Deno.test("DD1: direct record literal bodies validate cleanly while blocks stay blocks", () => {
  validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Pair = { a: Int, b: Int }
export type Single = { a: Int }
export error E = { code: Int }

export const mk = (): Pair => { a: 1, b: 2 }
export const spread = (p: Pair): Pair => { ...p, a: 9 }
export const shorthand = (a: Int, b: Int): Pair => { a, b }
export const singleComma = (a: Int): Single => { a, }
export const matched = (o: Option<Int>): Single => match o { Some(a) => { a: a }, None => { a: 0 } }
export const blockSingle = (x: Int): Int => { x }
export const unitBody = (): void => {}
`,
  });
});

Deno.test("DD1: optional else works for void and never guards, narrows refinements, and rejects non-void", () => {
  validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Bool = boolean
export type Pos = int where n => n > 0
export error Bad = {}
export service Note {
  logIt(): void
}

export const voidBranch = (flag: Bool): void with Note.logIt => {
  if (flag) { Note.logIt() }
}

export const guardNarrow = (x: Int): Pos fails Bad => {
  if (x <= 0) { fail(Bad({})) }
  Pos(x)
}

export const voidReturnFromGuard = (x: Int): void fails Bad =>
  if (x <= 0) { fail(Bad({})) }
`,
  });

  const missingProof = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Pos = int where n => n > 0
export error Bad = {}
export const bad = (x: Int): Pos fails Bad => {
  if (x < 0) { fail(Bad({})) }
  Pos(x)
}
`,
  });
  assertEquals(
    missingProof.diagnostics.map((d) => d.code),
    ["type-mismatch/013"],
    JSON.stringify(missingProof.diagnostics),
  );

  const nonVoid = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Bool = boolean
const bad = (flag: Bool) => if (flag) { 42 }
`,
  });
  assertEquals(
    nonVoid.diagnostics.map((d) => d.code),
    ["type-mismatch/003"],
    JSON.stringify(nonVoid.diagnostics),
  );

  const assignNeverIfToInt = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Bool = boolean
export error Bad = {}
export const bad = (flag: Bool): Int fails Bad => if (flag) { fail(Bad({})) }
`,
  });
  assertEquals(
    assignNeverIfToInt.diagnostics.map((d) => d.code),
    ["type-mismatch/003"],
    JSON.stringify(assignNeverIfToInt.diagnostics),
  );

  const assignNeverIfToPos = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Pos = int where n => n > 0
export type Bool = boolean
export error Bad = {}
export const bad = (flag: Bool): Pos fails Bad => if (flag) { fail(Bad({})) }
`,
  });
  assertEquals(
    assignNeverIfToPos.diagnostics.map((d) => d.code),
    ["type-mismatch/003"],
    JSON.stringify(assignNeverIfToPos.diagnostics),
  );
});
