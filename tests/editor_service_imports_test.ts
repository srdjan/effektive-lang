import { assert, assertEquals } from "@std/assert";
import {
  applySourceEdits,
  completionsAt,
  definitionAt,
  inlayHintsAt,
  Program,
  referencesAt,
  renameAt,
  sourceHoverAt,
} from "../src/core/frontend.ts";

const services = `export type Text = string
export type Int = int
export service Users { read(id: Text): Text }
export service Audit { write(value: Text): void }
export service Clock { now(): Int }
`;

const source = `import { Text, Users } from "./services.eff"
const fetch = (id: Text): Text ~> Users.read(id)
`;

function load(main = source) {
  const loaded = Program("").update({
    set: {
      "effektive.json": "{}",
      "services.eff": services,
      "m.eff": main,
    },
  });
  assert(loaded.ok, JSON.stringify(loaded));
  return loaded.value;
}

Deno.test("an imported service reuses its service binding for editor queries", () => {
  const revision = load();
  assertEquals(revision.diagnostics, []);
  const imported = source.indexOf("Users");
  const declaration = services.indexOf("Users");
  assertEquals(definitionAt(revision, "m.eff", imported), {
    source: "services.eff",
    start: declaration,
    end: declaration + "Users".length,
  });
  assertEquals(
    referencesAt(revision, "m.eff", imported, undefined).map((span) =>
      span.source
    ),
    ["m.eff", "m.eff", "services.eff"],
  );
  assertEquals(
    sourceHoverAt(revision, "m.eff", imported)?.contract,
    "service Users",
  );

  const renamed = renameAt(revision, "m.eff", imported, "Accounts");
  assert(renamed.ok, JSON.stringify(renamed));
  assertEquals(renamed.value.length, 3);
  const next = Program("").update({
    set: {
      "effektive.json": "{}",
      "services.eff": applySourceEdits(
        services,
        renamed.value.filter((edit) => edit.span.source === "services.eff"),
      ),
      "m.eff": applySourceEdits(
        source,
        renamed.value.filter((edit) => edit.span.source === "m.eff"),
      ),
    },
  });
  assert(next.ok, JSON.stringify(next));
  assertEquals(next.value.diagnostics, []);
});

Deno.test("completion rejects missing modules and invalid offsets", () => {
  const revision = load();
  assertEquals(completionsAt(revision, "missing.eff", 0), []);
  assertEquals(completionsAt(revision, "m.eff", -1), []);
  assertEquals(completionsAt(revision, "m.eff", source.length + 1), []);
});

Deno.test("inlay hints show inferred requirements of a private function", () => {
  const hints = inlayHintsAt(load(), "m.eff", { start: 0, end: source.length });
  assertEquals(hints, [{
    position: source.indexOf(": Text ~>") + ": Text".length,
    label: " with Users.read",
  }]);
  assert(
    sourceHoverAt(load(), "m.eff", source.indexOf("fetch"))?.contract.endsWith(
      " with Users.read",
    ),
  );
});
