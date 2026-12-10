import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { runApplication } from "../support/e2e_applications.ts";

Deno.test("cli build --tsc validates the inferred input of an exported function at entry: closed records, no coercion, parameter order", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "inferred-entry-validation" },
    async (project) => {
      const path = `${project.root}/m.eff`;
      const source = Deno.readTextFileSync(path);
      await project.edit(
        "m.eff",
        source.replace("(input)", "(input: unknown)").replace(
          "(from, to)",
          "(from: (unknown), to: unknown)",
        ),
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1, legacy.stdout + legacy.stderr);
      assertEquals(
        legacy.stdout,
        "m.eff:5:29: error type-mismatch/016: omit the `unknown` annotation for this checked entry input\n" +
          "m.eff:7:30: error type-mismatch/016: omit the `unknown` annotation for this checked entry input\n" +
          "m.eff:7:45: error type-mismatch/016: omit the `unknown` annotation for this checked entry input\n",
      );
      const fixed = await project.cli(["check", "--fix", "."]);
      assertEquals(fixed.exit, 0, fixed.stdout + fixed.stderr);
      assertEquals(
        fixed.stderr,
        "1 module, 0 diagnostics, fixed 3 locations in 1 file\n",
      );
      assertEquals(Deno.readTextFileSync(path), source);
      const repeated = await project.cli(["check", "--fix", "."]);
      assertEquals(repeated.exit, 0, repeated.stdout + repeated.stderr);
      assertEquals(repeated.files, {});

      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "main.mts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        valid: { ok: 5 },
        missing: {
          failure: "SchemaError",
          message: 'Missing key\n  at ["amount"]',
        },
        extra: {
          failure: "SchemaError",
          message: 'Expected no excess property\n  at ["tip"]',
        },
        text: {
          failure: "SchemaError",
          message: 'Expected number\n  at ["amount"]',
        },
        zero: {
          failure: "SchemaError",
          message: 'expected Positive\n  at ["amount"]',
        },
        bothInvalid: {
          failure: "SchemaError",
          message: 'expected Positive\n  at ["amount"]',
        },
        secondInvalid: {
          failure: "SchemaError",
          message: 'expected Positive\n  at ["limit"]',
        },
        bothValid: { ok: 1 },
      }]);

      const binding = `
type Entry = (value: unknown) ~> Positive fails SchemaError
export const bound: Entry = (value: unknown): Positive ~> charge(value.amount)
`;
      const retained = `
const codec: Schema<Positive> = schema()
export const decodeRaw = (raw: unknown): Positive ~> schemaDecode(codec, raw)
export const passRaw = (raw: unknown): unknown => raw
const staticOnly = (value: unknown): Positive => charge(value.amount)
export const concrete: (value: Positive) ~> Positive fails SchemaError = (value) ~> charge(value)
`;
      await project.edit(
        "m.eff",
        source.replace(
          "(input): Positive ~>",
          "(input: unknown): Positive fails never ~>",
        ) + binding + retained,
      );
      const combined = await project.cli(["check", "--fix", "."]);
      assertEquals(combined.exit, 0, combined.stdout + combined.stderr);
      assertEquals(
        combined.stderr,
        "1 module, 0 diagnostics, fixed 3 locations in 1 file\n",
      );
      assertEquals(
        Deno.readTextFileSync(path),
        source.replace(
          "(input): Positive ~>",
          "(input): Positive fails SchemaError ~>",
        ) +
          binding.replace("(value: unknown): Positive", "(value): Positive") +
          retained,
      );
      const strict = await project.cli(["build", ".", "--tsc"]);
      assertEquals(strict.exit, 0, strict.stdout + strict.stderr);
    },
  );
  assertReceipt(receipt);
});
