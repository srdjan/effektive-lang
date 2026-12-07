import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  completionsAt,
  lowerProject,
  memoryHost,
  Program,
  semanticClassifications,
} from "../src/core/mod.ts";
import type { FunctionDecl } from "../src/core/ir.ts";
import { showType } from "../src/core/type_show.ts";
import { assertValidProject } from "./helpers.ts";

const CONFIG = { "effektive.json": "{}" };

function checked(files: Readonly<Record<string, string>>, entries: string[]) {
  const result = checkProject(memoryHost({ ...CONFIG, ...files }), "", entries);
  assert(result.ok, JSON.stringify(result));
  return result.value;
}

function functionDeclaration(
  declarations: readonly { readonly kind: string; readonly name: string }[],
  name: string,
): FunctionDecl {
  const declaration = declarations.find((item) => item.name === name);
  assert(declaration?.kind === "function", `no function named ${name}`);
  return declaration as FunctionDecl;
}

Deno.test("pure function types accept inferred imports and inline arrows", () => {
  const project = checked({
    "lib.eff": `
export type Int = int
export const increment = (value: Int): Int => value + 1
`,
    "main.eff": `
import { Int, increment } from "./lib.eff"
export const apply = (value: Int, callback: (value: Int) => Int): Int => callback(value)
export const imported = (value: Int): Int => apply(value, increment)
export const inline = (value: Int): Int => apply(value, (item) => item + 2)
`,
  }, ["main.eff"]);
  const lowered = assertValidProject(project);

  const main = lowered.get("main");
  assert(main?.ok);
  const apply = functionDeclaration(main.value.declarations, "apply");
  const callback = apply.type.parameters[1];
  assert(callback?.kind === "function");
  assertEquals(callback.execution, "pure");
  assertEquals(callback.effects, { failures: [], requirements: [] });
});

Deno.test("pure functions fit effect function types without changing their execution", () => {
  const project = checked({
    "main.eff": `
type Int = int
const increment = (value: Int): Int => value + 1
export const applyEffect = (value: Int, callback: (value: Int) ~> Int): Int ~> callback(value)
export const lifted = (value: Int): Int ~> applyEffect(value, increment)
`,
  }, ["main.eff"]);
  assertEquals(project.diagnostics, []);
  const main = lowerProject(project).get("main");
  assert(main?.ok);
  const apply = functionDeclaration(main.value.declarations, "applyEffect");
  const callback = apply.type.parameters[1];
  assert(callback?.kind === "function");
  assertEquals(callback.execution, "effect");
});

Deno.test("pure function types reject effect functions and declared rows", () => {
  const effect = checked({
    "main.eff": `
type Int = int
service Clock { now(): Int }
const effectful = (): Int with Clock.now ~> Clock.now()
const apply = (callback: () => Int): Int => callback()
export const bad = (): Int with Clock.now ~> apply(effectful)
`,
  }, ["main.eff"]);
  assertEquals(effect.diagnostics.map((diagnostic) => diagnostic.code), [
    "type-mismatch/003",
  ]);

  const provided = checked({
    "main.eff": `
type Int = int
service Clock { now(): Int }
const clock = layer(Clock, { now: () => 1 })
const effectful = (): Int ~> provide(clock, Clock.now())
const apply = (callback: () => Int): Int => callback()
export const bad = (): Int => apply(effectful)
`,
  }, ["main.eff"]);
  assertEquals(provided.diagnostics.map((diagnostic) => diagnostic.code), [
    "type-mismatch/003",
  ]);

  const binding = checked({
    "main.eff": `
type Int = int
export const bad: () => Int = (): Int ~> run(defer(1))
`,
  }, ["main.eff"]);
  assertEquals(binding.diagnostics.map((diagnostic) => diagnostic.code), [
    "type-mismatch/003",
  ]);

  const rows = checked({
    "main.eff": `
type Int = int
error Stop = {}
service Clock { now(): Int }
export type Failing = () => Int fails Stop
export type Requiring = () => Int with Clock.now
`,
  }, ["main.eff"]);
  assertEquals(rows.diagnostics.map((diagnostic) => diagnostic.code), [
    "execution-mode/005",
    "execution-mode/005",
  ]);
});

Deno.test("run and provide stay effectful while constructing defer stays pure", () => {
  const project = checked({
    "main.eff": `
type Int = int
service Clock { now(): Int }
const clock = layer(Clock, { now: () => 1 })
export const ran = (): Int ~> run(defer(1))
export const provided = (): Int ~> provide(clock, Clock.now())
`,
  }, ["main.eff"]);
  assertEquals(project.diagnostics, []);
  const main = lowerProject(project).get("main");
  assert(main?.ok);
  for (const name of ["ran", "provided"]) {
    const declaration = functionDeclaration(main.value.declarations, name);
    assertEquals(declaration.type.execution, "effect", name);
    assertEquals(declaration.type.effects, {
      failures: [],
      requirements: [],
    }, name);
  }
  const ran = functionDeclaration(main.value.declarations, "ran");
  assert(ran.body.kind === "run");
  assert(ran.body.value.kind === "defer");
  assertEquals(ran.body.value.execution, "pure");
});

Deno.test("displayed function types show the arrow", () => {
  const project = checked({
    "main.eff": `
type Int = int
export const apply = (callback: (value: Int) => Int): (value: Int) => Int => callback
`,
  }, ["main.eff"]);
  assertEquals(project.diagnostics, []);
  const apply = project.modules.get("main")?.functions.get("value:main#apply");
  assert(apply !== undefined);
  const callback = apply.signature.parameters[0].type.ref;
  assertEquals(showType(project.table, callback), "(Int) => Int");
});

Deno.test("pure is an ordinary type name in editor tooling", () => {
  const bindingText = "type pure = int\nexport const value: pu = 1\n";
  const binding = Program("").update({
    set: { "effektive.json": "{}", "main.eff": bindingText },
  });
  assert(binding.ok, JSON.stringify(binding));
  assertEquals(
    completionsAt(binding.value, "main.eff", bindingText.indexOf("pu =") + 2)
      .find((item) => item.label === "pure")?.kind,
    "type",
  );
  assertEquals(
    semanticClassifications(binding.value, "main.eff", bindingText).find((
      item,
    ) => item.span.start === bindingText.indexOf("pure"))?.type,
    "type",
  );
});
