// @light-fp adapter
// End-to-end scenarios of the playground page in headless Chromium. The file
// name does not end in `_test.ts`, so neither Deno suite runs it: `deno task
// test:browser` runs it, and `deno task e2e:update` rewrites its receipts.

import { assert, assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import {
  replaceSource,
  visibleText,
  withPlayground,
} from "../support/e2e_browser.ts";

const GOOD_SOURCE =
  "type Message = string\n\nerror ConsoleUnavailable = { message: string }\n\nservice Console {\n  print(message: Message): void fails ConsoleUnavailable\n}\n\nexport const log = (message: Message): void with Console =>\n  Console.print(message)\n";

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
          text: `${stale}\n${await visibleText(
            page,
            "#output-pane .cm-content",
          )}`,
        });

        await replaceSource(page, GOOD_SOURCE);
        await page.locator("#problems-region").waitFor({ state: "hidden" });
        await page.locator("#stale-banner").waitFor({ state: "hidden" });
        const recovered = await visibleText(page, "#output-pane .cm-content");
        project.record({
          kind: "browser",
          action: "fix the source and read the output pane",
          text: recovered,
        });

        await page.locator('#source-pane span:text-is("log")').first().hover();
        const tooltip = page.locator(".cm-tooltip .pg-hover");
        await tooltip.waitFor({ state: "visible" });
        project.record({
          kind: "browser",
          action: "hover the name log in the source",
          text: await tooltip.innerText(),
        });
        assert(
          recovered.split("\n").includes(
            "export class Console extends Context.Service<Console, {",
          ),
          recovered,
        );
      });
    },
  );
  assertReceipt(receipt);
});
