// The axiomatic-hexagonal tutorial quotes `fixtures/axiomatic-hexagonal/`.
// These tests keep every quoted block, the compile-time axiom diagnostics,
// and the pure lowering guarantees equal to what the project and compiler give.

import { assert, assertEquals } from "@std/assert";
import { Program } from "../src/core/frontend.ts";
import { main } from "../src/cli/main.ts";
import { memoryIo, under } from "./cli_helpers.ts";

const TUTORIAL = Deno.readTextFileSync(
  new URL("../docs/axiomatic-hexagonal-tutorial.md", import.meta.url),
);
const SOURCES = [
  "effektive.json",
  "deno.json",
  "domain.eff",
  "ports.eff",
  "storage.eff",
  "quote.eff",
];
const FILES: Record<string, string> = Object.fromEntries(
  [...SOURCES, "main.ts"].map((name) => [
    name,
    Deno.readTextFileSync(
      new URL(`../fixtures/axiomatic-hexagonal/${name}`, import.meta.url),
    ),
  ]),
);

function check(files: Record<string, string>) {
  const updated = Program(undefined).update({ set: files });
  assert(updated.ok);
  return updated.value;
}

function projectSources(): Record<string, string> {
  return Object.fromEntries(
    SOURCES.filter((name) => name !== "deno.json").map((name) => [
      name,
      FILES[name]!,
    ]),
  );
}

Deno.test("each eff, ts, and json block of the axiomatic-hexagonal tutorial is in the fixture project", () => {
  const blocks = [...TUTORIAL.matchAll(/```(eff|ts|json)\n([\s\S]*?)```/g)];
  assert(blocks.length >= 8, `${blocks.length} blocks`);
  for (const [, , body] of blocks) {
    assert(
      Object.values(FILES).some((text) => text.includes(body!)),
      `not in fixtures/axiomatic-hexagonal:\n${body}`,
    );
  }
});

Deno.test("the axiomatic-hexagonal project checks without diagnostics and preserves pure core + replayability", () => {
  const revision = check(projectSources());
  assertEquals(revision.diagnostics, []);

  const domain = revision.lowered("domain");
  assert(domain !== undefined && domain.ok);
  const calcSubtotal = domain.value.declarations.find(
    (decl) => decl.kind === "function" && decl.name === "calcSubtotal",
  );
  assert(calcSubtotal !== undefined && calcSubtotal.kind === "function");
  assertEquals(calcSubtotal.type.execution, "pure");
  assertEquals(calcSubtotal.type.effects.failures, []);
  assertEquals(calcSubtotal.type.effects.requirements, []);

  const ports = revision.lowered("ports");
  assert(ports !== undefined && ports.ok);
  const quoteRepo = ports.value.declarations.find(
    (decl) => decl.kind === "service" && decl.name === "QuoteRepoPort",
  );
  assert(quoteRepo !== undefined && quoteRepo.kind === "service");
  assertEquals(quoteRepo.methods[0]?.replayability, "idempotent");

  const inventory = ports.value.declarations.find(
    (decl) => decl.kind === "service" && decl.name === "InventoryPort",
  );
  assert(inventory !== undefined && inventory.kind === "service");
  assertEquals(inventory.methods[0]?.replayability, undefined);
});

Deno.test("Step 5 Experiment A reproduces the Independence Axiom diagnostic", async () => {
  const quote = FILES["quote.eff"]!;
  const broken = quote
    .replace(
      'import { calcSubtotal, LineItem, PersistenceError, Quote } from "./domain.eff"',
      'import { calcSubtotal, LineItem, PersistenceError, Quote } from "./domain.eff"\nimport { saveWithPool } from "./storage.eff"',
    )
    .replace(
      "const quoteId = retry(\n    () => QuoteRepoPort.save(total),\n    { schedule: persistenceRetry },\n  )",
      "const quoteId = saveWithPool(total)",
    );
  assert(broken !== quote);
  const io = memoryIo(under("/quote-app", {
    ...projectSources(),
    "quote.eff": broken,
  }));
  assertEquals(await main(["check", "/quote-app"], io.io), 1);
  const output = io.out.join("") + io.err.join("");
  assert(TUTORIAL.includes(`\`\`\`text\n${output}\`\`\``), output);
});

Deno.test("Step 5 Experiment B reproduces the Retry Safety diagnostic", async () => {
  const quote = FILES["quote.eff"]!;
  const broken = quote.replace(
    "item => InventoryPort.reserve(item.sku, item.qty)",
    "item => retry(() => InventoryPort.reserve(item.sku, item.qty), { times: 2 })",
  );
  assert(broken !== quote);
  const io = memoryIo(under("/quote-app", {
    ...projectSources(),
    "quote.eff": broken,
  }));
  assertEquals(await main(["check", "/quote-app"], io.io), 1);
  const output = io.out.join("") + io.err.join("");
  assert(TUTORIAL.includes(`\`\`\`text\n${output}\`\`\``), output);
});
