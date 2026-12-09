// The retired service header `imports S from "p"`: the parser diagnostic, its
// fix, and the `with` clause fix of an export.

import { assert, assertEquals } from "@std/assert";
import {
  applySourceEdits,
  contractActionsAt,
  Program,
  repairActionsAt,
} from "../src/core/frontend.ts";
import { main } from "../src/cli/main.ts";
import { memoryIo, under } from "./cli_helpers.ts";

const SERVICES = `export type Int = int
export service Users {
  find(): Int
  save(): Int
}
`;

const HEADER = `imports Users from "./services.eff"
import { Int } from "./services.eff"
export const load = (): Int with Users.find ~> Users.find()
`;

const MIGRATED = `import { Users } from "./services.eff"
import { Int } from "./services.eff"
export const load = (): Int with Users.find ~> Users.find()
`;

function load(files: Record<string, string>) {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", ...files },
  });
  assert(loaded.ok);
  return loaded.value;
}

Deno.test("a service header reports syntax/021 and no other diagnostic", () => {
  const revision = load({ "services.eff": SERVICES, "m.eff": HEADER });
  assertEquals(
    revision.diagnostics.map((d) =>
      `${d.span.source}:${d.span.start}-${d.span.end} ${d.code}: ${d.message}`
    ),
    [
      'm.eff:0-13 syntax/021: write `import { S } from "p"` and list the methods in the `with` clause of each export',
    ],
  );
});

Deno.test("a header name that an ordinary import also names gives declaration/001", () => {
  const text = `import { Users } from "./services.eff"
imports Users from "./services.eff"
`;
  const revision = load({ "services.eff": SERVICES, "m.eff": text });
  assertEquals(
    revision.diagnostics.map((d) => `${d.span.start} ${d.code}`),
    ["39 syntax/021", "47 declaration/001"],
  );
});

Deno.test("the syntax/021 fix rewrites the header in place", () => {
  const revision = load({ "services.eff": SERVICES, "m.eff": HEADER });
  const actions = repairActionsAt(revision, "m.eff", 0, 0);
  assertEquals(
    actions.map((a) => [a.title, applySourceEdits(HEADER, a.edits)]),
    [["Write `import { Users }`", MIGRATED]],
  );
  assertEquals(
    load({ "services.eff": SERVICES, "m.eff": MIGRATED }).diagnostics,
    [],
  );
});

Deno.test("check --fix rewrites a service header", async () => {
  const m = memoryIo(under("/proj", {
    "effektive.json": "{}",
    "services.eff": SERVICES,
    "m.eff": HEADER,
  }));
  const code = await main(["check", "/proj", "--fix"], m.io);
  assertEquals(code, 0, m.err.join(""));
  assertEquals(m.files.get("/proj/m.eff"), MIGRATED);
});

const NO_CLAUSE = `import { Int, Users } from "./services.eff"
export const load = (): Int ~> Users.find()
`;

Deno.test("an export that calls a service without a `with` clause gives requirement-contract/001", () => {
  const revision = load({ "services.eff": SERVICES, "m.eff": NO_CLAUSE });
  assertEquals(
    revision.diagnostics.map((d) => `${d.code}: ${d.message}`),
    [
      "requirement-contract/001: the body requires Users.find, which the `with` clause does not list",
    ],
  );
});

Deno.test("the requirement-contract/001 fix writes the required methods in the `with` clause", () => {
  const revision = load({ "services.eff": SERVICES, "m.eff": NO_CLAUSE });
  const actions = contractActionsAt(
    revision,
    "m.eff",
    0,
    NO_CLAUSE.length,
    undefined,
  );
  assertEquals(
    actions.map((a) => [a.title, applySourceEdits(NO_CLAUSE, a.edits)]),
    [[
      "Add missing with entries",
      `import { Int, Users } from "./services.eff"
export const load = (): Int with Users.find ~> Users.find()
`,
    ]],
  );
});
