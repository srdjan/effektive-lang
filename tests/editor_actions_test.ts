import { assert, assertEquals } from "@std/assert";
import {
  applySourceEdits,
  arrowActionsAt,
  clauseActionsAt,
  contractActionsAt,
  inlayHintsAt,
  Program,
} from "../src/core/frontend.ts";

const PRELUDE =
  "type Int = int\nerror Stop = {}\nerror Other = {}\nservice Clock { now(): Int }\n";

/** Titles and rewritten texts of the contract actions at the range. */
function actionsAt(
  text: string,
  start: number,
  end = start,
  allowCallerGaps = false,
  path = "m.eff",
): readonly (readonly [string, string])[] {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  return contractActionsAt(loaded.value, path, start, end, allowCallerGaps).map(
    (
      action,
    ) => [action.title, applySourceEdits(text, action.edits)] as const,
  );
}

const FAILS_ONLY = PRELUDE +
  "export const f = (): Int fails Other ~> fail(Stop({}))\n";
const FAILS_FIXED = PRELUDE +
  "export const f = (): Int fails Other | Stop ~> fail(Stop({}))\n";

Deno.test("contract actions: a path without a module has none", () => {
  assertEquals(actionsAt(FAILS_ONLY, 0, 0, false, "gone.eff"), []);
});

Deno.test("contract actions: the range may touch the first and last offset of the function", () => {
  const first = FAILS_ONLY.indexOf("export const f");
  const last = FAILS_ONLY.length - 1;
  assertEquals(actionsAt(FAILS_ONLY, last), [[
    "Add missing fails entries",
    FAILS_FIXED,
  ]]);
  assertEquals(actionsAt(FAILS_ONLY, 0, first), [[
    "Add missing fails entries",
    FAILS_FIXED,
  ]]);
  assertEquals(actionsAt(FAILS_ONLY, FAILS_ONLY.length), []);
  assertEquals(actionsAt(FAILS_ONLY, 0, first - 1), []);
});

Deno.test("contract actions: a function without a written result has none", () => {
  assertEquals(
    actionsAt(PRELUDE + "export const f = () ~> fail(Stop({}))\n", 0, 500),
    [],
  );
  assertEquals(
    actionsAt(
      PRELUDE + "export const f: () ~> Int = () ~> fail(Stop({}))\n",
      0,
      500,
    ),
    [],
  );
  assertEquals(
    actionsAt(
      PRELUDE + "export const f: () ~> Int = (): Int ~> fail(Stop({}))\n",
      0,
      500,
    ),
    [],
  );
});

Deno.test("contract actions: the title names the kinds of the missing entries", () => {
  assertEquals(
    actionsAt(
      PRELUDE + "export const f = (): Int ~> Clock.now()\n",
      0,
      500,
    ),
    [[
      "Add missing with entries",
      PRELUDE + "export const f = (): Int with Clock ~> Clock.now()\n",
    ]],
  );
  const both = "type Int = int\nerror Stop = {}\nerror Other = {}\n" +
    "service Clock { now(): Int fails Stop }\n" +
    "export const f = (): Int fails Other ~> Clock.now()\n";
  assertEquals(actionsAt(both, 0, 500), [[
    "Add missing fails and with entries",
    "type Int = int\nerror Stop = {}\nerror Other = {}\n" +
    "service Clock { now(): Int fails Stop }\n" +
    "export const f = (): Int fails Other | Stop with Clock ~> Clock.now()\n",
  ]]);
  assertEquals(actionsAt(FAILS_ONLY, 0, 500), [[
    "Add missing fails entries",
    FAILS_FIXED,
  ]]);
});

Deno.test("contract actions: a body error that ends the function blocks the action", () => {
  assertEquals(
    actionsAt(
      PRELUDE +
        'export const f = (): Int fails Other ~> fail(Stop({})) + "s"\n',
      0,
      500,
    ),
    [],
  );
});

Deno.test("contract actions: an unknown name in the body blocks the action", () => {
  assertEquals(
    actionsAt(
      PRELUDE +
        "export const f = (): Int fails Other ~> if (missing) { fail(Stop({})) } else { fail(Other({})) }\n",
      0,
      500,
    ),
    [],
  );
});

Deno.test("contract actions: a broken declaration has none", () => {
  assertEquals(
    actionsAt(
      PRELUDE + "export const f = (): Int => fail(Stop({})) +\n",
      0,
      500,
    ),
    [],
  );
});

Deno.test("contract actions: an action that breaks a closed caller needs allowCallerGaps", () => {
  const text = FAILS_ONLY + "export const g = (): Int fails Other ~> f()\n";
  assertEquals(actionsAt(text, text.indexOf("export const f")), []);
  assertEquals(
    actionsAt(text, text.indexOf("export const f"), undefined, true),
    [[
      "Add missing fails entries",
      FAILS_FIXED + "export const g = (): Int fails Other ~> f()\n",
    ]],
  );
});

/** Titles and rewritten texts of the fails clause actions at the range. */
function failsActionsAt(
  files: Readonly<Record<string, string>>,
  start: number,
  path = "m.eff",
): readonly (readonly [string, string])[] {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", ...files },
  });
  assert(loaded.ok);
  return clauseActionsAt(loaded.value, path, start).map((action) =>
    [action.title, applySourceEdits(files[path], action.edits)] as const
  );
}

/** The diagnostic codes of the project after the first fails clause action. */
function codesAfterFailsAction(text: string, start: number): string[] {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": text },
  });
  assert(loaded.ok);
  const [action] = clauseActionsAt(loaded.value, "m.eff", start);
  const edited = Program("").update({
    set: {
      "effektive.json": "{}",
      "m.eff": applySourceEdits(text, action.edits),
    },
  });
  assert(edited.ok);
  return edited.value.diagnostics.map((d) => d.code);
}

const TWO_FAILURES = PRELUDE +
  "export const f = (n: Int): Int ~> if (n > 0) { fail(Stop({})) } else { fail(Other({})) }\n";

Deno.test("fails clause: W0 the users example gets its inferred failures", () => {
  const users = Deno.readTextFileSync("fixtures/examples/users.eff");
  const service = Deno.readTextFileSync(
    "fixtures/examples/users-service.eff",
  );
  const at = users.indexOf("getUser");
  const files = {
    "users.eff": users,
    "users-service.eff": service,
  };
  assertEquals(failsActionsAt(files, at, "users.eff"), [[
    "Write fails StoreUnavailable | UserMissing",
    users.replace(
      "(id: UserId): User ~>",
      "(id: UserId): User fails StoreUnavailable | UserMissing ~>",
    ),
  ], [
    "Write with Users.find",
    users.replace(
      "(id: UserId): User ~>",
      "(id: UserId): User with Users.find ~>",
    ),
  ]]);
  const loaded = Program("").update({
    set: { "effektive.json": "{}", ...files },
  });
  assert(loaded.ok);
  const [action] = clauseActionsAt(loaded.value, "users.eff", at);
  assert(action !== undefined);
  const edited = Program("").update({
    set: {
      "effektive.json": "{}",
      ...files,
      "users.eff": applySourceEdits(users, action.edits),
    },
  });
  assert(edited.ok);
  assertEquals(edited.value.diagnostics, []);
});

Deno.test("fails clause: W1 the names come in the order of the failure set", () => {
  assertEquals(failsActionsAt({ "m.eff": TWO_FAILURES }, PRELUDE.length), [[
    "Write fails Other | Stop",
    PRELUDE +
    "export const f = (n: Int): Int fails Other | Stop ~> if (n > 0) { fail(Stop({})) } else { fail(Other({})) }\n",
  ]]);
});

Deno.test("fails clause: W2 the clause goes before a written with clause", () => {
  const text = PRELUDE +
    "export const f = (): Int with Clock.now ~> fail(Stop({}))\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), [[
    "Write fails Stop",
    PRELUDE +
    "export const f = (): Int fails Stop with Clock.now ~> fail(Stop({}))\n",
  ]]);
});

Deno.test("fails clause: W3 a split header gets the clause at the end of the result", () => {
  const text = PRELUDE +
    "export const f = (): Int\n  with Clock.now ~> fail(Stop({}))\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), [[
    "Write fails Stop",
    PRELUDE +
    "export const f = (): Int fails Stop\n  with Clock.now ~> fail(Stop({}))\n",
  ]]);
});

Deno.test("fails clause: W4 a checked input writes SchemaError", () => {
  const text = PRELUDE + "export const c = (n): Int ~> n + 1\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), [[
    "Write fails SchemaError",
    PRELUDE + "export const c = (n): Int fails SchemaError ~> n + 1\n",
  ]]);
  assertEquals(codesAfterFailsAction(text, PRELUDE.length), []);
});

Deno.test("fails clause: W5 an empty set writes never", () => {
  assertEquals(
    failsActionsAt(
      { "m.eff": PRELUDE + "export const p = (n: Int): Int => n\n" },
      PRELUDE.length,
    ),
    [[
      "Write fails never",
      PRELUDE + "export const p = (n: Int): Int fails never => n\n",
    ]],
  );
});

Deno.test("fails clause: W6 a try that handles every failure writes never", () => {
  const text = PRELUDE +
    "export const t = (): Int ~> try { fail(Stop({})) } catch { Stop(error) => 1 }\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), [[
    "Write fails never",
    PRELUDE +
    "export const t = (): Int fails never ~> try { fail(Stop({})) } catch { Stop(error) => 1 }\n",
  ]]);
});

Deno.test("fails clause: W7 an error that the module cannot see gives no action", () => {
  const lib = "export type Int = int\nerror Hidden = {}\n" +
    "export const boom = (): Int fails Hidden ~> fail(Hidden({}))\n";
  const text = 'import { Int, boom } from "./lib.eff"\n' +
    "export const f = (): Int ~> boom()\n";
  assertEquals(
    failsActionsAt({ "lib.eff": lib, "m.eff": text }, text.indexOf("f =")),
    [],
  );
});

Deno.test("fails clause: W8 a written fails clause gives no action", () => {
  const text = PRELUDE +
    "export const f = (): Int fails Stop ~> fail(Stop({}))\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), []);
});

Deno.test("fails clause: W9 a function without a written result gives no action", () => {
  assertEquals(
    failsActionsAt(
      { "m.eff": PRELUDE + "const l = (n: Int) => n\n" },
      PRELUDE.length,
    ),
    [],
  );
});

Deno.test("fails clause: W10 a function with a body error gives no action", () => {
  assertEquals(
    failsActionsAt(
      { "m.eff": PRELUDE + "export const f = (): Int => missing\n" },
      PRELUDE.length,
    ),
    [],
  );
});

Deno.test("fails clause: W11 only the header holds the cursor", () => {
  const header = TWO_FAILURES.indexOf("(n: Int)");
  const afterArrow = TWO_FAILURES.indexOf("~>") + 2;
  const body = TWO_FAILURES.indexOf("if (");
  const fixed = "Write fails Other | Stop";
  assertEquals(
    failsActionsAt({ "m.eff": TWO_FAILURES }, PRELUDE.length).map((a) => a[0]),
    [fixed],
  );
  assertEquals(
    failsActionsAt({ "m.eff": TWO_FAILURES }, afterArrow).map((a) => a[0]),
    [fixed],
  );
  assertEquals(failsActionsAt({ "m.eff": TWO_FAILURES }, body), []);
  assertEquals(
    failsActionsAt({ "m.eff": TWO_FAILURES }, header).map((a) => a[0]),
    [fixed],
  );
});

Deno.test("fails clause: W12 a cursor in the first of two headers gives the action of the first", () => {
  const text = PRELUDE + "export const a = (): Int ~> fail(Stop({}))\n" +
    "export const b = (): Int ~> fail(Other({}))\n";
  assertEquals(
    failsActionsAt({ "m.eff": text }, PRELUDE.length),
    [[
      "Write fails Stop",
      PRELUDE + "export const a = (): Int fails Stop ~> fail(Stop({}))\n" +
      "export const b = (): Int ~> fail(Other({}))\n",
    ]],
  );
});

Deno.test("fails clause: W13 a binding type gives no action", () => {
  const text = PRELUDE + "export const b: (n: Int) ~> Int = (n) ~> n\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), []);
});

Deno.test("fails clause: W14 a written never extends by replacement", () => {
  const text = PRELUDE +
    "export const p = (n: Int): Int fails never ~> fail(Stop({}))\n";
  assertEquals(actionsAt(text, PRELUDE.length), [[
    "Add missing fails entries",
    PRELUDE + "export const p = (n: Int): Int fails Stop ~> fail(Stop({}))\n",
  ]]);
});

Deno.test("fails clause: W15 a recursive function gets its clause", () => {
  const text = PRELUDE +
    "export const r = (n: Int): Int ~> if (n > 0) { r(n - 1) } else { fail(Stop({})) }\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), [[
    "Write fails Stop",
    PRELUDE +
    "export const r = (n: Int): Int fails Stop ~> if (n > 0) { r(n - 1) } else { fail(Stop({})) }\n",
  ]]);
  assertEquals(codesAfterFailsAction(text, PRELUDE.length), []);
});

Deno.test("fails clause: W16 a written with never extends by replacement", () => {
  const text = PRELUDE +
    "export const g = (): Int with never ~> Clock.now()\n";
  assertEquals(actionsAt(text, PRELUDE.length), [[
    "Add missing with entries",
    PRELUDE + "export const g = (): Int with Clock ~> Clock.now()\n",
  ]]);
});

Deno.test("fails clause: W17 a path without a module gives no action", () => {
  assertEquals(failsActionsAt({ "m.eff": TWO_FAILURES }, 0, "gone.eff"), []);
});

Deno.test("fails clause: W18 a cursor before the header gives no action", () => {
  assertEquals(failsActionsAt({ "m.eff": TWO_FAILURES }, 0), []);
});

Deno.test("fails clause: W19 an arrow with a binding type gives no action", () => {
  const text = PRELUDE +
    "export const b: (n: Int) ~> Int = (n: Int): Int => n\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), []);
});

Deno.test("fails clause: W20 a broken declaration gives no action", () => {
  const text = PRELUDE +
    "export const f = (n: Int): Int => if f (n > 0) { fail(Stop({})) } else { Clock.now() }\n";
  assertEquals(failsActionsAt({ "m.eff": text }, PRELUDE.length), []);
});

Deno.test("PRU5: contractActionsAt adds a leading space when no whitespace precedes =>", () => {
  const header =
    "type Count = int\nerror Failed = {}\nerror Other = {}\nservice Clock { now(): Count fails Failed }\n";

  // Missing `with` clause directly before `=>`.
  const noSpaceWith = `${header}export const read = (): Count~> Clock.now()\n`;
  const rev1 = Program("").update({
    set: { "effektive.json": "{}", "m.eff": noSpaceWith },
  });
  assert(rev1.ok);
  const actions1 = contractActionsAt(
    rev1.value,
    "m.eff",
    noSpaceWith.indexOf("export const read"),
    undefined,
    undefined,
  );
  assertEquals(actions1.length, 1);
  assertEquals(
    applySourceEdits(noSpaceWith, actions1[0].edits),
    `${header}export const read = (): Count with Clock ~> Clock.now()\n`,
  );

  // Missing `with` clause directly after `fails Failed=>`.
  const noSpaceAfterFails =
    `${header}export const read = (): Count fails Failed~> Clock.now()\n`;
  const rev2 = Program("").update({
    set: { "effektive.json": "{}", "m.eff": noSpaceAfterFails },
  });
  assert(rev2.ok);
  const actions2 = contractActionsAt(
    rev2.value,
    "m.eff",
    noSpaceAfterFails.indexOf("export const read"),
    undefined,
    undefined,
  );
  assertEquals(actions2.length, 1);
  assertEquals(
    applySourceEdits(noSpaceAfterFails, actions2[0].edits),
    `${header}export const read = (): Count fails Failed with Clock ~> Clock.now()\n`,
  );

  // Missing both `fails` entry and `with` clause at the same offset (`fails Other=>`).
  const noSpaceBoth =
    `${header}export const read = (): Count fails Other~> Clock.now()\n`;
  const rev3 = Program("").update({
    set: { "effektive.json": "{}", "m.eff": noSpaceBoth },
  });
  assert(rev3.ok);
  const actions3 = contractActionsAt(
    rev3.value,
    "m.eff",
    noSpaceBoth.indexOf("export const read"),
    undefined,
    undefined,
  );
  assertEquals(actions3.length, 1);
  assertEquals(
    applySourceEdits(noSpaceBoth, actions3[0].edits),
    `${header}export const read = (): Count fails Other | Failed with Clock ~> Clock.now()\n`,
  );
});

const WRITTEN_CONTRACTS = JSON.stringify({
  architecture: [{ from: "core", writtenContracts: true }],
});

const STRICT_CORE = `export type Int = int
export error Bad = { reason: string }
export const f = (n: Int): Int ~> if (n < 0) { fail(Bad({ reason: "n" })) } else { n }
`;

Deno.test("fails clause: W21 a writtenContracts diagnostic keeps the action that it asks for", () => {
  assertEquals(
    failsActionsAt(
      { "effektive.json": WRITTEN_CONTRACTS, "core.eff": STRICT_CORE },
      73,
      "core.eff",
    ),
    [[
      "Write fails Bad",
      `export type Int = int
export error Bad = { reason: string }
export const f = (n: Int): Int fails Bad ~> if (n < 0) { fail(Bad({ reason: "n" })) } else { n }
`,
    ]],
  );
});

Deno.test("inlay hints: a writtenContracts diagnostic keeps the hint of the clause that it asks for", () => {
  const loaded = Program("").update({
    set: { "effektive.json": WRITTEN_CONTRACTS, "core.eff": STRICT_CORE },
  });
  assert(loaded.ok);
  assertEquals(
    inlayHintsAt(loaded.value, "core.eff", { start: 0, end: 200 }),
    [{ position: 90, label: " fails Bad" }],
  );
});

const POOL_PORTS = `export type Int = int
export service Pool {
  idempotent query(n: Int): Int
}
`;

const POOL_CORE = `imports Pool from "./ports.eff"
import { Int } from "./ports.eff"
export const f = (n: Int): Int fails never ~> Pool.query(n)
`;

Deno.test("with clause: W22 an export in a module with service headers gets its inferred with clause", () => {
  const files = {
    "effektive.json": WRITTEN_CONTRACTS,
    "ports.eff": POOL_PORTS,
    "core.eff": POOL_CORE,
  };
  const written = `imports Pool from "./ports.eff"
import { Int } from "./ports.eff"
export const f = (n: Int): Int fails never with Pool ~> Pool.query(n)
`;
  assertEquals(failsActionsAt(files, 79, "core.eff"), [[
    "Write with Pool",
    written,
  ]]);
  const edited = Program("").update({ set: { ...files, "core.eff": written } });
  assert(edited.ok);
  assertEquals(edited.value.diagnostics, []);
});

const POOL_ACTION_FILES = {
  "effektive.json": "{}",
  "ports.eff": POOL_PORTS,
};

Deno.test("with clause: W23 an export with neither clause gets the fails action, then the with action", () => {
  const text = POOL_CORE.replace(" fails never", "");
  assertEquals(
    failsActionsAt(
      { ...POOL_ACTION_FILES, "core.eff": text },
      text.indexOf("f ="),
      "core.eff",
    ),
    [
      ["Write fails never", text.replace("Int ~>", "Int fails never ~>")],
      ["Write with Pool", text.replace("Int ~>", "Int with Pool ~>")],
    ],
  );
});

Deno.test("with clause: W24 an export with no requirements gets with never", () => {
  const text = `imports Pool from "./ports.eff"
import { Int } from "./ports.eff"
export const f = (n: Int): Int fails never => n
`;
  assertEquals(
    failsActionsAt(
      { ...POOL_ACTION_FILES, "core.eff": text },
      text.indexOf("f ="),
      "core.eff",
    ),
    [[
      "Write with never",
      text.replace("fails never =>", "fails never with never =>"),
    ]],
  );
});

Deno.test("with clause: W25 a local function in a module with service headers gets no with action", () => {
  const text = `imports Pool from "./ports.eff"
import { Int } from "./ports.eff"
const f = (n: Int): Int fails never ~> Pool.query(n)
export const g = (n: Int): Int fails never with Pool ~> f(n)
`;
  assertEquals(
    failsActionsAt(
      { ...POOL_ACTION_FILES, "core.eff": text },
      text.indexOf("f ="),
      "core.eff",
    ),
    [],
  );
});

Deno.test("with clause: W26 an export in a module without service headers gets no with action", () => {
  const text = `export type Int = int
export const f = (n: Int): Int fails never => n
`;
  assertEquals(
    failsActionsAt({ "core.eff": text }, text.indexOf("f ="), "core.eff"),
    [],
  );
});

const ARROWS = `type Int = int
export const lazy = (x: Int): Int ~> x
export const busy = (): void => sleep(1ms)
export const nest = (): Int ~> {
  const f = (y: Int) => sleep(1ms)
  0
}
export const bad = (): Int => "t"
`;

/** Title, function key, and edit of each arrow action at the range. */
function arrowActions(
  start: number,
  end?: number,
  path = "m.eff",
): readonly string[] {
  const loaded = Program("").update({
    set: { "effektive.json": "{}", "m.eff": ARROWS },
  });
  assert(loaded.ok);
  return arrowActionsAt(loaded.value, path, start, end).map((action) =>
    `${action.title} ${action.function} ${
      action.edits.map((edit) => `${edit.span.start}-${edit.span.end}`).join()
    }`
  );
}

Deno.test("arrow actions: each wrong arrow in the range has one action", () => {
  assertEquals(arrowActions(0, ARROWS.length), [
    "Write `=>` value:m#lazy 49-51",
    "Write `~>` value:m#busy 83-85",
    "Write `=>` value:m#nest 125-127",
    "Write `~>` m.eff:151 151-153",
  ]);
});

Deno.test("arrow actions: a single offset selects the arrow that it touches", () => {
  assertEquals(arrowActions(84), ["Write `~>` value:m#busy 83-85"]);
  assertEquals(arrowActions(0), []);
});

Deno.test("arrow actions: the range may touch the first and last offset of the arrow", () => {
  assertEquals(arrowActions(51), ["Write `=>` value:m#lazy 49-51"]);
  assertEquals(arrowActions(52), []);
  assertEquals(arrowActions(60, 83), ["Write `~>` value:m#busy 83-85"]);
  assertEquals(arrowActions(60, 82), []);
});

Deno.test("arrow actions: a diagnostic that is not an arrow diagnostic has none", () => {
  assertEquals(arrowActions(201, 204), []);
});

Deno.test("arrow actions: a path without a module has none", () => {
  assertEquals(arrowActions(0, ARROWS.length, "gone.eff"), []);
});
