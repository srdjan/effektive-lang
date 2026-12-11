import { assert, assertEquals } from "@std/assert";
import {
  TARGET_COMPILER_OPTIONS,
  TARGET_IMPORTS,
  tscLock,
} from "../src/cli/tsc.ts";
import { checkProject, emitProject, memoryHost } from "../src/core/mod.ts";
import { withTempDir } from "../scripts/lib.ts";
import { assertValidProject } from "./helpers.ts";
import { compileStrictTarget } from "./target_helpers.ts";

Deno.test("sealed type types preserve their runtime representation", async () => {
  const stdout = await compileStrictTarget(
    {
      "lib.eff": `
export type Int = int
export type Text = string
export type Flag = boolean
export sealed type Positive = int
export sealed type Article = { id: Positive, title: Text }
export const positive = (value: Int): Positive => Positive(value)
export const article = (id: Positive, title: Text): Article => Article({ id: id, title: title })
export const positiveSchema: Schema<Positive> = schema()
export const decodePositive = (input: unknown): Positive fails SchemaError ~> schemaDecode(positiveSchema, input)
`,
      "main.eff": `
import { Text, Flag, Positive, Article, positiveSchema } from "./lib.eff"
export const keep = (value: Positive): Positive => value
export const equal = (value: Positive, expected: Positive): Flag => value === expected
export const title = (value: Article): Text => value.title
export const encodeValue = (value: Positive): Positive fails SchemaError ~> schemaEncode(positiveSchema, value)
`,
    },
    ["main.eff"],
    `import { Effect } from "effect";
import { article, decodePositive, positive } from "./lib.ts";
import { encodeValue, equal, keep, title } from "./main.ts";

const constructed = positive(2);
const decoded = await Effect.runPromise(decodePositive(3));
const encoded = await Effect.runPromise(encodeValue(decoded));
console.log(JSON.stringify({
  constructed: keep(constructed),
  decoded,
  encoded,
  equal: equal(decoded, positive(3)),
  title: title(article(constructed, "sealed")),
}));`,
    "effektive-sealed-nominal-",
  );
  assertEquals(JSON.parse(stdout), {
    constructed: 2,
    decoded: 3,
    encoded: 3,
    equal: true,
    title: "sealed",
  });
});

Deno.test("foreign TypeScript cannot forge sealed or sealed tagged types at compile time", async () => {
  const project = checkProject(
    memoryHost({
      "effektive.json": "{}",
      "lib.eff": [
        "export type Int = int",
        "export type Text = string",
        "export sealed type Positive = int where (n) => n > 0",
        "export sealed tagged type Token = { id: Text }",
        "export tagged type Other = { id: Text }",
        "export type Choice = Token | Other",
        "export sealed tagged type Chain = { label: Text, next: Option<Chain> }",
        "export sealed type BoxedFn = { run: () => Int }",
        "export const makePositive = (n: Int): Positive => if (n > 0) { Positive(n) } else { Positive(1) }",
        "export const makeToken = (id: Text): Token => Token({ id: id })",
        "export const makeChoice = (id: Text): Choice => Token({ id: id })",
        "export const makeChain = (label: Text): Chain => Chain({ label: label, next: None })",
        "export const makeBoxed = (): BoxedFn => BoxedFn({ run: () => 1 })",
        "export const usePositive = (p: Positive): Int => Int(p)",
        "export const useToken = (t: Token): Text => t.id",
        "export const useChain = (c: Chain): Text => c.label",
        "export const useBoxed = (b: BoxedFn): Int => b.run()",
        "",
      ].join("\n"),
    }),
    "",
    ["lib.eff"],
  );
  assert(project.ok, JSON.stringify(project));
  const lowered = assertValidProject(project.value);
  const emitted = emitProject(lowered);
  await withTempDir("effektive-sealed-brand-", async (dir) => {
    Deno.writeTextFileSync(
      `${dir}/deno.json`,
      JSON.stringify({
        imports: TARGET_IMPORTS,
        compilerOptions: TARGET_COMPILER_OPTIONS,
      }),
    );
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    for (const result of emitted.values()) {
      assert(result.ok, JSON.stringify(result));
      Deno.writeTextFileSync(`${dir}/${result.value.path}`, result.value.text);
    }
    const checkCase = async (name: string, body: string) => {
      Deno.writeTextFileSync(`${dir}/${name}`, body);
      const output = await new Deno.Command(Deno.execPath(), {
        args: ["check", "--lock=deno.lock", name],
        cwd: dir,
        stdout: "piped",
        stderr: "piped",
      }).output();
      return {
        code: output.code,
        stderr: new TextDecoder().decode(output.stderr),
      };
    };
    const rawInt = await checkCase(
      "raw-int.ts",
      'import { usePositive } from "./lib.ts";\nusePositive(3);\n',
    );
    assert(
      rawInt.code !== 0,
      "expected raw number to fail for sealed Positive",
    );
    assert(rawInt.stderr.includes("$PositiveBrand"), rawInt.stderr);

    const forgedTag = await checkCase(
      "forged-tag.ts",
      'import { Token, useToken } from "./lib.ts";\nuseToken(Token.make({ id: "x" }));\n',
    );
    assert(
      forgedTag.code !== 0,
      "expected foreign Token.make to fail for sealed tagged Token",
    );
    assert(forgedTag.stderr.includes("not callable"), forgedTag.stderr);

    const forgedPositive = await checkCase(
      "forged-positive.ts",
      'import { Positive, usePositive } from "./lib.ts";\nusePositive(Positive.make(3));\n',
    );
    assert(
      forgedPositive.code !== 0,
      "expected foreign Positive.make to fail for sealed Positive",
    );
    assert(
      forgedPositive.stderr.includes("not callable"),
      forgedPositive.stderr,
    );

    const rawTagObject = await checkCase(
      "raw-tag.ts",
      'import { useToken } from "./lib.ts";\nuseToken({ _tag: "lib#Token", id: "x" });\n',
    );
    assert(
      rawTagObject.code !== 0,
      "expected raw tagged object literal to fail for sealed tagged Token",
    );
    assert(rawTagObject.stderr.includes("$TokenBrand"), rawTagObject.stderr);

    const forgedChain = await checkCase(
      "forged-chain.ts",
      'import { Option } from "effect";\nimport { Chain, useChain } from "./lib.ts";\nuseChain(Chain.make({ label: "x", next: Option.none() }));\n',
    );
    assert(
      forgedChain.code !== 0,
      "expected foreign Chain.make to fail for recursive sealed tagged Chain",
    );
    assert(forgedChain.stderr.includes("not callable"), forgedChain.stderr);

    const rawBoxedFn = await checkCase(
      "raw-boxed.ts",
      'import { useBoxed } from "./lib.ts";\nuseBoxed({ run: () => 1 });\n',
    );
    assert(
      rawBoxedFn.code !== 0,
      "expected raw object literal to fail for type-only sealed BoxedFn",
    );
    assert(rawBoxedFn.stderr.includes("$BoxedFnBrand"), rawBoxedFn.stderr);

    const validUses = await checkCase(
      "valid-uses.ts",
      'import { makeBoxed, makeChain, makeChoice, makePositive, makeToken, useBoxed, useChain, usePositive, useToken } from "./lib.ts";\nusePositive(makePositive(2));\nuseToken(makeToken("a"));\nuseChain(makeChain("b"));\nuseBoxed(makeBoxed());\nmakeChoice("c");\n',
    );
    assertEquals(validUses.code, 0, validUses.stderr);
  });
});
