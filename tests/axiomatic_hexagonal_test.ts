// The axiomatic-hexagonal tutorial quotes `fixtures/axiomatic-hexagonal/`.
// These tests keep every quoted block, the compile-time axiom diagnostics,
// the `--matrix` output, and the pure lowering guarantees equal to what the
// project and compiler give.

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

  const dbPool = ports.value.declarations.find(
    (decl) => decl.kind === "service" && decl.name === "DbPool",
  );
  assert(dbPool !== undefined && dbPool.kind === "service");
  assertEquals(dbPool.methods[0]?.replayability, "idempotent");

  const inventory = ports.value.declarations.find(
    (decl) => decl.kind === "service" && decl.name === "InventoryPort",
  );
  assert(inventory !== undefined && inventory.kind === "service");
  assertEquals(inventory.methods[0]?.replayability, undefined);
});

Deno.test("Step 5 reproduces check --matrix and Experiments A, B, C, and D", async () => {
  const matrixIo = memoryIo(under("/quote-app", projectSources()));
  assertEquals(await main(["check", "/quote-app", "--matrix"], matrixIo.io), 0);
  const matrixOut = matrixIo.out.join("") + matrixIo.err.join("");
  assert(TUTORIAL.includes(`\`\`\`text\n${matrixOut}\`\`\``), matrixOut);

  const quote = FILES["quote.eff"]!;
  const brokenA = quote
    .replace(
      'import { calcSubtotal, LineItem, PersistenceError, Quote } from "./domain.eff"',
      'import { calcSubtotal, LineItem, PersistenceError, Quote } from "./domain.eff"\nimport { saveWithPool } from "./storage.eff"',
    )
    .replace(
      "const quoteId = retry(\n    () => QuoteRepoPort.save(total),\n    { schedule: persistenceRetry },\n  )",
      "const quoteId = saveWithPool(total)",
    );
  assert(brokenA !== quote);
  const ioA = memoryIo(under("/quote-app", {
    ...projectSources(),
    "quote.eff": brokenA,
  }));
  assertEquals(await main(["check", "/quote-app"], ioA.io), 1);
  const outputA = ioA.out.join("") + ioA.err.join("");
  assert(TUTORIAL.includes(`\`\`\`text\n${outputA}\`\`\``), outputA);

  const brokenB = quote.replace(
    "item => InventoryPort.reserve(item.sku, item.qty)",
    "item => retry(() => InventoryPort.reserve(item.sku, item.qty), { times: 2 })",
  );
  assert(brokenB !== quote);
  const ioB = memoryIo(under("/quote-app", {
    ...projectSources(),
    "quote.eff": brokenB,
  }));
  assertEquals(await main(["check", "/quote-app"], ioB.io), 1);
  const outputB = ioB.out.join("") + ioB.err.join("");
  assert(TUTORIAL.includes(`\`\`\`text\n${outputB}\`\`\``), outputB);

  const brokenC = `${FILES[
    "domain.eff"
  ]!}\nexport const clockStamp = (): Int => { log("pricing"); 0 }\nexport const leakedEffect: Effect<Int, PersistenceError> = defer(() => fail(PersistenceError({ reason: "io" })))\n`;
  const ioC = memoryIo(under("/quote-app", {
    ...projectSources(),
    "domain.eff": brokenC,
  }));
  assertEquals(await main(["check", "/quote-app"], ioC.io), 1);
  const outputC = ioC.out.join("") + ioC.err.join("");
  assert(TUTORIAL.includes(`\`\`\`text\n${outputC}\`\`\``), outputC);

  const ports = FILES["ports.eff"]!;
  const brokenD = ports.replace("idempotent acquire()", "acquire()");
  assert(brokenD !== ports);
  const ioD = memoryIo(under("/quote-app", {
    ...projectSources(),
    "ports.eff": brokenD,
  }));
  assertEquals(await main(["check", "/quote-app"], ioD.io), 1);
  const outputD = ioD.out.join("") + ioD.err.join("");
  assert(TUTORIAL.includes(`\`\`\`text\n${outputD}\`\`\``), outputD);
});
