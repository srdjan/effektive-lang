import { assertEquals } from "@std/assert";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { runApplication } from "../support/e2e_applications.ts";

Deno.test("explicit record tags keep their wire values when a union adds a member", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "explicit-record-tags" },
    async (project) => {
      const legacy = await project.cli(["build", ".", "--tsc"]);
      assertEquals(legacy.exit, 1, legacy.stdout + legacy.stderr);
      assertEquals(legacy.files, {});
      assertEquals(
        legacy.stdout,
        "domain.eff:5:13: error declaration/022: write `tagged type` on `Item`, `Other`\n",
      );

      const domain = `export type Count = int
export tagged type Item = { value: Count }
export tagged type Node = { children: Node[], value: Count }
export sealed tagged type Secret = { value: Count }
tagged type Hidden = { value: Count }
export type Visible = Hidden
export type Plain = { kind: "clear" } | { kind: "masked" }
export const makeNode = (): Node => Node({ children: [Node({ children: [], value: 1 })], value: 2 })
export const makeSecret = (): Secret => Secret({ value: 7 })
export const plain = (): Plain => ({ kind: "clear" })
`;
      await project.edit("domain.eff", domain);
      const consumer = `import { Count, Item, Visible } from "./domain.eff"
export const create = (): Item => Item({ value: 3 })
export const createVisible = (): Visible => ({ value: 5 })
`;
      await project.edit(
        "use.eff",
        consumer + "export const read = (item: Item): Count => item.value\n",
      );
      const standalone = await project.cli(["build", ".", "--tsc"]);
      assertEquals(standalone.exit, 0, standalone.stdout + standalone.stderr);
      const expected = [{
        item: { _tag: "domain#Item", value: 3 },
        value: 3,
        node: {
          _tag: "domain#Node",
          children: [{ _tag: "domain#Node", children: [], value: 1 }],
          value: 2,
        },
        secret: { _tag: "domain#Secret", value: 7 },
        plain: { kind: "clear" },
        visible: { _tag: "domain#Hidden", value: 5 },
      }];
      const before = await runApplication(project, "main.mts");
      assertEquals(before.exit, 0, before.stderr);
      assertEquals(before.lines, expected);

      await project.edit(
        "domain.eff",
        domain + `export tagged type Other = { reason: Count }
export type Choice = Item | Other
`,
      );
      await project.edit(
        "use.eff",
        `import { Choice, Count, Item, Other, Visible } from "./domain.eff"
export const create = (): Item => Item({ value: 3 })
export const createVisible = (): Visible => ({ value: 5 })
export const read = (choice: Choice): Count => match choice {
  Item(item) => item.value,
  Other(other) => other.reason
}
`,
      );
      const withUnion = await project.cli(["build", ".", "--tsc"]);
      assertEquals(withUnion.exit, 0, withUnion.stdout + withUnion.stderr);
      const after = await runApplication(project, "main.mts");
      assertEquals(after.exit, 0, after.stderr);
      assertEquals(after.lines, expected);
    },
  );
  assertReceipt(receipt);
});
