// @light-fp adapter
// End-to-end scenarios of the playground page in headless Chromium. The file
// name does not end in `_test.ts`, so neither Deno suite runs it: `deno task
// test:browser` runs it, and `deno task e2e:update` rewrites its receipts.

import { assert, assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import {
  editorText,
  hoverText,
  replaceSource,
  visibleText,
  withPlayground,
} from "../support/e2e_browser.ts";

// The fixed source renames the export `log` to `note`, so its output differs
// from the output of the original example.
const FIXED_SOURCE =
  "type Message = string\n\nexport sealed tagged type Notice = { message: Message }\n\nerror ConsoleUnavailable = { message: string }\n\nservice Console {\n  print(message: Message): void fails ConsoleUnavailable\n}\n\nexport const tagged = (message: Message): Notice => Notice({ message: message })\n\nexport const note = (message: Message): void with Console.print ~>\n  Console.print(message)\n";

const LEGACY_REQUIREMENT_SOURCE =
  "type Message = string\n\nerror ConsoleUnavailable = { message: string }\n\nservice Console {\n  print(message: Message): void fails ConsoleUnavailable\n}\n\nexport const note = (message: Message): void with Console ~>\n  Console.print(message)\n";

Deno.test("playground shows a diagnostic for a bad edit and recovers when the edit is fixed", async () => {
  const receipt = await runScenario(
    {
      surface: "playground",
      name: "edit-diagnose-recover",
      source: "examples",
    },
    async (project) => {
      await withPlayground(undefined, async (page) => {
        await page.locator("#app").waitFor({ state: "visible" });
        await page.locator('[role=tab][data-path="log.eff"]').click();
        await page.locator("#source-file", { hasText: "log.eff" }).waitFor();
        project.record({
          kind: "browser",
          action: "select the example log.eff",
          text: await visibleText(page, "#source-title"),
        });

        await replaceSource(
          page,
          "type Message = string\n\nexport const log = (message: Message): void =>\n  Console.print(message)\n",
        );
        await page.locator("#problems-title", { hasText: "Problems (1)" })
          .waitFor();
        const problems = await visibleText(page, "#problems");
        project.record({
          kind: "browser",
          action: "delete the Console service from the source",
          text: problems,
        });
        assertEquals(
          problems,
          "log.eff:4:3 unknown-name/001 unknown name `Console`",
        );
        const stale = await visibleText(page, "#stale-banner");
        project.record({
          kind: "browser",
          action: "read the output pane after the bad edit",
          text: `${stale}\n${await editorText(page, "#output-pane")}`,
        });

        await replaceSource(page, LEGACY_REQUIREMENT_SOURCE);
        await page.locator("#problems", {
          hasText: "write the required methods of service",
        }).waitFor();
        const requirement = await visibleText(page, "#problems");
        assertEquals(
          requirement,
          "log.eff:9:51 requirement-contract/005 write the required methods of service `Console`",
        );
        project.record({
          kind: "browser",
          action: "enter a whole-service requirement",
          text: requirement,
        });

        await replaceSource(page, FIXED_SOURCE);
        await page.locator("#problems-region").waitFor({ state: "hidden" });
        await page.locator("#stale-banner").waitFor({ state: "hidden" });
        const recovered = await editorText(page, "#output-pane");
        project.record({
          kind: "browser",
          action: "fix the source and read the output pane",
          text: recovered,
        });

        await hoverText(page, "#source-pane .cm-content", "note");
        const tooltip = page.locator(".cm-tooltip .pg-hover");
        await tooltip.waitFor({ state: "visible" });
        project.record({
          kind: "browser",
          action: "hover the name note in the source",
          text: await tooltip.innerText(),
        });
        assert(
          recovered.split("\n").includes(
            "export const note = (message: Message): Effect.Effect<",
          ),
          recovered,
        );
        assertEquals(
          await tooltip.innerText(),
          "Contract\nnote(message: Message) ~> void fails ConsoleUnavailable with Console.print\nBackend type\n(message: Message): Effect.Effect<void, ConsoleUnavailable, Console>",
        );

        await page.locator("#problems-region").waitFor({ state: "hidden" });
        const arrow = page.locator("#source-pane .pg-effect-arrow");
        await arrow.waitFor({ state: "visible" });
        project.record({
          kind: "browser",
          action: "read the effect arrow in the repaired source",
          text: await arrow.innerText(),
        });
        assertEquals(await arrow.innerText(), "~>");
        assertEquals(
          await page.locator("#source-pane .pg-effect-arrow").count(),
          1,
        );

        const taggedDeclaration = page.locator("#source-pane .cm-line", {
          hasText: /^export sealed tagged type Notice/,
        });
        const taggedBinding = page.locator("#source-pane .cm-line", {
          hasText: /^export const tagged/,
        });
        const taggedKeywords = await taggedDeclaration.locator(".pg-keyword")
          .allInnerTexts();
        const bindingKeywords = await taggedBinding.locator(".pg-keyword")
          .allInnerTexts();
        assertEquals(
          taggedKeywords,
          ["export", "sealed", "tagged", "type"],
        );
        assertEquals(
          bindingKeywords,
          ["export", "const"],
        );
        assertEquals(
          await page.locator("#source-pane .pg-keyword", {
            hasText: /^tagged$/,
          }).count(),
          1,
        );
        project.record({
          kind: "browser",
          action: "read combined tagged type modifiers",
          text: `${taggedKeywords.join(" ")}\n${await taggedBinding
            .innerText()}`,
        });

        await page.locator('[role=tab][data-path="collections.eff"]').click();
        await page.locator("#problems-region").waitFor({ state: "hidden" });
        await replaceSource(
          page,
          "type Int = int\nexport const selected = (): Int[] => [1] |> map((n) => n)\n",
        );
        await page.locator("#problems-title", { hasText: "Problems (1)" })
          .waitFor();
        const retired = await visibleText(page, "#problems");
        assertEquals(
          retired,
          "collections.eff:2:45 type-mismatch/015 write a direct call for the builtin `map`",
        );
        project.record({
          kind: "browser",
          action: "write a traversal stage",
          text: retired,
        });
        const pipeOperators = await page.locator("#source-pane .pg-operator", {
          hasText: /^\|>$/,
        }).count();
        assertEquals(pipeOperators, 0);
        project.record({
          kind: "browser",
          action: "count operator marks for the retired pipe",
          text: String(pipeOperators),
        });
        await replaceSource(
          page,
          "type Int = int\nexport const selected = (): Int[] => map([1], (n) => n)\n",
        );
        await page.locator("#problems-region").waitFor({ state: "hidden" });
        const direct = await editorText(page, "#output-pane");
        assert(direct.includes("[1].map("), direct);
        project.record({
          kind: "browser",
          action: "write a direct traversal call",
          text: direct,
        });
      });
    },
  );
  assertReceipt(receipt);
});

Deno.test("playground highlights refinements with comments", async () => {
  const receipt = await runScenario(
    {
      surface: "playground",
      name: "refinement-highlighting",
      source: "examples",
    },
    async (project) => {
      await withPlayground(10_000, async (page) => {
        await replaceSource(
          page,
          "export type Before = int where /* units */ (n) => n > 0\n" +
            "export type After = int where (n) /* units */ => n > 0\n" +
            "export type Multiline = int where (\nn\n)\n=> n > 0\n",
        );
        await page.locator("#problems-region").waitFor({ state: "hidden" });
        const keywords = await page.locator("#source-pane .pg-keyword", {
          hasText: /^where$/,
        }).allTextContents();
        assertEquals(keywords, ["where", "where", "where"]);
        project.record({
          kind: "browser",
          action: "read refinement keywords next to comments and line breaks",
          keywords,
        });
      });
    },
  );
  assertReceipt(receipt);
});
