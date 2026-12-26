// End-to-end scenarios for the command-line output that a program reads.

import { assert, assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";

Deno.test("cli check --json prints the diagnostics as one JSON object", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "check-json" },
    async (project) => {
      const clean = await project.cli(["check", "clean", "--json"]);
      assertEquals(clean.exit, 0, clean.stdout + clean.stderr);
      assertEquals(JSON.parse(clean.stdout), { diagnostics: [] });

      const text = await project.cli(["check", "broken"]);
      assertEquals(text.exit, 1, text.stdout + text.stderr);
      assertEquals(
        text.stdout,
        "a.eff:8:3: error requirement-contract/001: the body requires S.op, which the `with` clause does not list\n" +
          "a.eff:8:3: note: requires `S.op` here\n" +
          "a.eff:10:32: error unknown-name/001: unknown name `cout`\n" +
          "a.eff:11:14: error declaration/006: the exported constant `count` needs a type annotation\n" +
          "b.eff:3:55: error type-mismatch/007: the operator `+` does not accept operands of type string and int\n" +
          "b.eff:4:35: error type-mismatch/003: the function body has type int, but Text is expected\n",
      );

      const json = await project.cli(["check", "broken", "--json"]);
      assertEquals(json.exit, 1, json.stdout + json.stderr);
      assertEquals(json.stderr, text.stderr);
      // The columns count UTF-16 code units: the character before `mark + 1` takes two.
      assertEquals(JSON.parse(json.stdout), {
        diagnostics: [
          {
            code: "requirement-contract/001",
            message:
              "the body requires S.op, which the `with` clause does not list",
            path: "a.eff",
            line: 8,
            column: 3,
            endLine: 8,
            endColumn: 9,
            hint:
              "Add the listed service methods to the `with` clause, or remove their use.",
            related: [{
              path: "a.eff",
              line: 8,
              column: 3,
              endLine: 8,
              endColumn: 9,
              message: "requires `S.op` here",
            }],
          },
          {
            code: "unknown-name/001",
            message: "unknown name `cout`",
            path: "a.eff",
            line: 10,
            column: 32,
            endLine: 10,
            endColumn: 36,
            hint: "did you mean `count`?",
            related: [],
          },
          {
            code: "declaration/006",
            message: "the exported constant `count` needs a type annotation",
            path: "a.eff",
            line: 11,
            column: 14,
            endLine: 11,
            endColumn: 19,
            hint: "Write a type annotation on the exported constant.",
            related: [],
          },
          {
            code: "type-mismatch/007",
            message:
              "the operator `+` does not accept operands of type string and int",
            path: "b.eff",
            line: 3,
            column: 55,
            endLine: 3,
            endColumn: 63,
            hint:
              "Give the operator an operand of the type that it needs, and use a boolean condition.",
            related: [],
          },
          {
            code: "type-mismatch/003",
            message: "the function body has type int, but Text is expected",
            path: "b.eff",
            line: 4,
            column: 35,
            endLine: 7,
            endColumn: 2,
            hint:
              "Change the value, or the expected type, so that the value fits.",
            related: [],
          },
        ],
      });

      const fixed = await project.cli(["check", "fixable", "--fix", "--json"]);
      assertEquals(fixed.exit, 0, fixed.stdout + fixed.stderr);
      assertEquals(JSON.parse(fixed.stdout), { diagnostics: [] });
      assertEquals(
        fixed.stderr,
        "1 module, 0 diagnostics, fixed 1 function in 1 file\n",
      );

      for (const flag of ["--pretty", "--matrix", "--audit-host"]) {
        const refused = await project.cli(["check", "clean", "--json", flag]);
        assertEquals(refused.exit, 2, refused.stdout + refused.stderr);
        assertEquals(refused.stdout, "");
        assert(
          refused.stderr.startsWith(
            `effektive: \`--json\` cannot be combined with \`${flag}\`\n`,
          ),
          refused.stderr,
        );
      }
    },
  );
  assertReceipt(receipt);
});
