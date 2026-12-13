// @light-fp adapter
/// <reference lib="dom" />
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

        const paneBox = await page.locator("#source-pane").boundingBox();
        const tooltipBox = await page.locator(".cm-tooltip-hover")
          .boundingBox();
        assert(paneBox !== null && tooltipBox !== null);
        assert(tooltipBox.x >= paneBox.x);
        assert(tooltipBox.x + tooltipBox.width <= paneBox.x + paneBox.width);
        assert(tooltipBox.y >= paneBox.y);
        assert(
          tooltipBox.y + tooltipBox.height <= paneBox.y + paneBox.height,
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

        const selectedFile = page.getByRole("tab", {
          name: "collections.eff",
          exact: true,
        });
        await selectedFile.focus();
        await page.keyboard.press("Tab");
        assertEquals(
          await page.locator("#source-pane .cm-content:focus").count(),
          1,
        );
        const sourcePane = page.locator("#source-pane");
        const ring = (pane: Element): string =>
          getComputedStyle(pane, "::after").borderTopStyle;
        assertEquals(await sourcePane.evaluate(ring), "solid");
        await page.locator("#source-pane .cm-content").click();
        assertEquals(await sourcePane.evaluate(ring), "none");

        await selectedFile.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        assertEquals(
          await page.locator("#output-pane .cm-content:focus").count(),
          1,
        );
        const outputPane = page.locator("#output-pane");
        assertEquals(await outputPane.evaluate(ring), "solid");
        await page.locator("#output-pane .cm-content").click();
        assertEquals(await outputPane.evaluate(ring), "none");

        const sourceName = page.locator("#source-file");
        const sourceLabel = page.locator("#source-title .source-label");
        const hasWidth = (label: Element): boolean =>
          label.getBoundingClientRect().width > 1;
        assertEquals(await sourceName.evaluate(hasWidth), true);
        assertEquals(await sourceLabel.evaluate(hasWidth), false);
        await page.setViewportSize({ width: 800, height: 720 });
        assertEquals(await sourceName.evaluate(hasWidth), false);
        assertEquals(await sourceLabel.evaluate(hasWidth), true);
        assertEquals(
          await page.getByRole("region", { name: "Source collections.eff" })
            .count(),
          1,
        );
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

Deno.test("playground keeps the mobile editor steady as the contract changes", async () => {
  const receipt = await runScenario(
    { surface: "playground", name: "mobile-contract", source: "examples" },
    async (project) => {
      await withPlayground(10_000, async (page) => {
        await page.setViewportSize({ width: 375, height: 812 });
        await replaceSource(
          page,
          "type Message = string\n" +
            "export const contract = (firstArgument: Message, secondArgument: Message, thirdArgument: Message, fourthArgument: Message, fifthArgument: Message): Message => firstArgument\n" +
            "export const otherContract = (firstArgument: Message, secondArgument: Message, thirdArgument: Message, fourthArgument: Message, fifthArgument: Message): Message => secondArgument\n",
        );
        await page.locator("#cursor-position", { hasText: "Ln 4, Col 1" })
          .waitFor();
        const pane = page.locator("#source-pane");
        const before = await pane.boundingBox();
        assert(before !== null);
        await hoverText(page, "#source-pane .cm-content", "contract");
        await page.mouse.down();
        await page.mouse.up();
        const contract = page.locator("#cursor-line", {
          hasText: "contract(firstArgument: Message",
        });
        await contract.waitFor({ state: "visible" });
        const after = await pane.boundingBox();
        assertEquals(after?.height, before.height);
        project.record({
          kind: "browser",
          action: "move the cursor from a blank line to the contract",
          text: await contract.innerText(),
          editorHeightStable: after?.height === before.height,
        });

        await page.keyboard.press("Tab");
        assertEquals(await page.locator("#cursor-line:focus").count(), 1);
        await page.keyboard.press("End");
        await page.waitForFunction(
          "document.getElementById('cursor-line').scrollTop > 0",
        );
        await page.locator("html").evaluate((html) => {
          html.style.zoom = "2";
        });
        assertEquals(
          await contract.evaluate((el) => el.scrollHeight > el.clientHeight),
          true,
        );
        assertEquals(
          await contract.evaluate(
            (el) => el.getBoundingClientRect().right <= innerWidth,
          ),
          true,
        );
        await page.keyboard.press("Home");
        await page.waitForFunction(
          "document.getElementById('cursor-line').scrollTop === 0",
        );
        project.record({
          kind: "browser",
          action:
            "scroll the long contract by keyboard at 375 pixels and at 200% CSS zoom",
          keyboardScroll: true,
        });
        await page.locator("html").evaluate((html) => {
          html.style.zoom = "";
        });

        await contract.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        assert(await contract.evaluate((el) => el.scrollTop > 0));
        await hoverText(page, "#source-pane .cm-content", "otherContract");
        await page.mouse.down();
        await page.mouse.up();
        const otherContract = page.locator("#cursor-line", {
          hasText: "otherContract(firstArgument: Message",
        });
        await otherContract.waitFor({ state: "visible" });
        assertEquals(await otherContract.evaluate((el) => el.scrollTop), 0);

        const views = page.getByRole("tablist", { name: "Views" });
        const source = views.getByRole("tab", { name: "Source" });
        const output = views.getByRole("tab", { name: "TypeScript" });
        await source.focus();
        await page.keyboard.press("ArrowRight");
        const emptyProblems = views.getByRole("tab", { name: "Problems (0)" });
        assertEquals(await emptyProblems.getAttribute("aria-selected"), "true");
        assertEquals(await visibleText(page, "#no-problems"), "No problems");
        await page.keyboard.press("End");
        assertEquals(await output.getAttribute("aria-selected"), "true");
        await page.setViewportSize({ width: 720, height: 812 });
        await page.getByRole("region", { name: "Source main.eff" }).waitFor();
        await page.setViewportSize({ width: 719, height: 812 });
        await page.getByRole("tabpanel", { name: "TypeScript" }).waitFor();
        await output.focus();
        await page.keyboard.press("Home");
        await page.getByRole("tabpanel", { name: "Source" }).waitFor();
        await page.setViewportSize({ width: 375, height: 812 });

        await pane.locator(".cm-content").click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText("@");
        const mainWithError = page.getByRole("tab", {
          name: "main.eff 1 error",
          exact: true,
        });
        await mainWithError.waitFor();
        await page.getByRole("tab", { name: "log.eff", exact: true }).click();
        await page.goBack();
        await mainWithError.waitFor();
        assertEquals(await mainWithError.getAttribute("aria-selected"), "true");
        await views.getByRole("tab", { name: "Problems (1)" }).click();
        assertEquals(
          await visibleText(page, "#problems .problem-where"),
          "main.eff:4:1",
        );
        await page.locator("#problems button").click();
        assertEquals(await source.getAttribute("aria-selected"), "true");
        assertEquals(await pane.locator(".cm-content:focus").count(), 1);
        await page.keyboard.press("ControlOrMeta+z");
        await emptyProblems.waitFor();
        assertEquals(
          (await pane.locator(".cm-content").innerText()).includes("@"),
          false,
        );
        project.record({
          kind: "browser",
          action:
            "return to the edited file, open its problem, and undo the edit",
          location: "main.eff:4:1",
          editorFocused: true,
          remainingProblems: "Problems (0)",
        });
      });
    },
  );
  assertReceipt(receipt);
});
