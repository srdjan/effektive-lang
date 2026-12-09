import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/mod.ts";
import { assertValidProject } from "./helpers.ts";
const base = new URL(
  "../fixtures/applications/service-workflow/",
  import.meta.url,
);
const files = Object.fromEntries(
  ["effektive.json", "contracts.eff", "workflow.eff"].map((
    name,
  ) => [name, Deno.readTextFileSync(new URL(name, base))]),
);
function checked(source = files["workflow.eff"]) {
  const result = checkProject(
    memoryHost({ ...files, "workflow.eff": source }),
    "",
    ["workflow.eff"],
  );
  assert(result.ok, JSON.stringify(result));
  return result.value;
}
Deno.test("service workflow validates and requires Catalog.price and Store.save", () => {
  const project = checked();
  assertValidProject(project);
});
Deno.test("service workflow rejects erased result, failure and retained service contracts", () => {
  const bounded = files["workflow.eff"];
  for (
    const [error, remaining] of [
      ["SchemaError", "InvalidOrder | CatalogFailure | StoreFailure"],
      ["InvalidOrder", "SchemaError | CatalogFailure | StoreFailure"],
      ["CatalogFailure", "SchemaError | InvalidOrder | StoreFailure"],
      ["StoreFailure", "SchemaError | InvalidOrder | CatalogFailure"],
    ]
  ) {
    const source = bounded.replace(
      "Receipt with Catalog.price | Store.save",
      "Receipt\n  fails " + remaining + "\n  with Catalog.price | Store.save",
    );
    assert(
      checked(source).diagnostics.some((d) =>
        d.code === "failure-contract/001"
      ),
      error,
    );
  }
  for (const method of ["Catalog.price", "Store.save"]) {
    const source = bounded.replace(
      "with Catalog.price | Store.save",
      "with " + (method === "Catalog.price" ? "Store.save" : "Catalog.price"),
    );
    assert(
      checked(source).diagnostics.some((d) =>
        d.code === "requirement-contract/001"
      ),
      method,
    );
  }
  assert(
    checked(
      files["workflow.eff"].replace(
        "(input: unknown): Receipt",
        "(input: unknown): Receipt[]",
      ),
    ).diagnostics.some((d) => d.category === "type-mismatch"),
  );
});

Deno.test("service workflow rejects an export without a with clause", () => {
  const source = files["workflow.eff"].replace(
    "Receipt with Catalog.price | Store.save ~>",
    "Receipt ~>",
  );
  assertEquals(
    checked(source).diagnostics.map((d) => `${d.code} ${d.message}`),
    [
      "requirement-contract/001 the body requires Catalog.price, Store.save, which the `with` clause does not list",
    ],
  );
});
