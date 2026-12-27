// Wave 6 (E5) tests: Statically Verified Lifecycle Transition Graphs
// - `lifecycle` contextual declaration syntax, lossless parse, and `->` thin arrow
// - Declaration theorems: structure (`lifecycle/001`), reachability (`lifecycle/002`),
//   liveness (`lifecycle/003`), guard satisfiability (`lifecycle/004`)
// - Transition authority (`lifecycle/005`) on constructors, record updates, and `schemaMake`,
//   with `schemaDecode` external boundary and multi-module propagation
// - `effektive interface` / `effektive diff` SemVer classification
// - Editor hover, semantic tokens, completion, and playground highlighting
// - Independent IR validator parity across all new rejection sites + zero-cost emission

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type {
  Declaration,
  Expr,
  LifecycleDecl,
  ModuleIR,
  TypeDecl,
} from "../src/core/ir.ts";
import {
  documentSymbols,
  semanticClassifications,
  sourceHoverAt,
} from "../src/core/frontend.ts";
import {
  buildProjectInterface,
  checkProject,
  completionsAt,
  diffProjectInterfaces,
  emitModule,
  formatContractDiff,
  lowerModule,
  memoryHost,
  parseProjectInterface,
  Program,
  serializeProjectInterface,
} from "../src/core/mod.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { validateProject } from "../src/core/validate_project.ts";
import { highlightTokens } from "../playground/src/highlight.ts";
import { assertValidProject } from "./helpers.ts";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function mut<T>(value: T): Mutable<T> {
  return value as Mutable<T>;
}

const PRELUDE =
  "export type Int = int\nexport type Text = string\nexport type Flag = boolean\n";

function checkFiles(files: Record<string, string>, entries?: string[]) {
  const all = { "effektive.json": "{}", ...files };
  const targets = entries ??
    Object.keys(all).filter((path) => path.endsWith(".eff"));
  const checked = checkProject(memoryHost(all), "", targets);
  assert(checked.ok, JSON.stringify(checked));
  return checked.value;
}

function checkSingle(source: string) {
  return checkFiles({ "main.eff": `${PRELUDE}${source}` }, ["main.eff"]);
}

function codesOf(source: string): string[] {
  return checkSingle(source).diagnostics.map((d) => d.code);
}

function lowerValid(
  files: Record<string, string>,
  entry = "main",
): { ir: ModuleIR; sources: Map<string, string> } {
  const all: Record<string, string> = { "effektive.json": "{}", ...files };
  const entries = Object.keys(all).filter((path) => path.endsWith(".eff"));
  const checked = checkProject(memoryHost(all), "", entries);
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const lowered = lowerModule(checked.value, entry);
  assert(lowered.ok, JSON.stringify(lowered));
  const sources = new Map<string, string>();
  for (const [k, v] of Object.entries(all)) {
    if (k.endsWith(".eff")) sources.set(k, v);
  }
  assertEquals(validateModule(lowered.value, sources), []);
  return { ir: lowered.value, sources };
}

function cloneIr(ir: ModuleIR): ModuleIR {
  return JSON.parse(JSON.stringify(ir)) as ModuleIR;
}

const ORDER_STATES = `
export type Cents = int where (n) => n >= 0
export tagged type Pending = { id: Text, total: Cents }
export tagged type Paid = { id: Text, total: Cents, receipt: Text } where (p) => p.total > 0
export tagged type Shipped = { id: Text, receipt: Text, tracking: Text }
export tagged type Cancelled = { id: Text, reason: Text }
export type Order = Pending | Paid | Shipped | Cancelled
`;

Deno.test("valid finite lifecycle compiles, validates independently, and emits zero runtime code", () => {
  const files = {
    "main.eff": `${PRELUDE}${ORDER_STATES}
export lifecycle OrderFlow {
  initial Pending
  Pending ->
    Paid
    | Cancelled
  Paid -> Paid | Shipped | Cancelled
  terminal Shipped, Cancelled
}

type Envelope = { order: Pending }
type Pair = [Pending, Text]

export const start = (id: Text, total: Cents): Pending =>
  Pending({ id: id, total: total })

export const payDirect = (order: Pending, receipt: Text): Paid =>
  if (order.total > 0) {
    Paid({ id: order.id, total: order.total, receipt: receipt })
  } else {
    Paid({ id: order.id, total: 1, receipt: receipt })
  }

export const payFromRecord = (box: { order: Pending }, receipt: Text): Paid =>
  Paid({ id: box.order.id, total: 10, receipt: receipt })

export const payFromEnvelope = (env: Envelope, receipt: Text): Paid =>
  Paid({ id: env.order.id, total: 10, receipt: receipt })

export const payFromTuple = (pair: Pair): Paid =>
  Paid({ id: "1", total: 10, receipt: "r" })

export const adjustPaid = (order: Paid): Paid =>
  ({ ...order, total: 25 })

export const updateInitial = (order: Pending): Pending =>
  ({ ...order, total: 50 })

export const ship = (order: Paid, tracking: Text): Shipped =>
  Shipped({ id: order.id, receipt: order.receipt, tracking: tracking })

export const cancelUnion = (order: Pending | Paid, reason: Text): Cancelled =>
  match order {
    Pending(_) => Cancelled({ id: "p", reason: reason }),
    Paid(p) => Cancelled({ id: p.id, reason: reason }),
  }

export const cancelDirectUnion = (order: Pending | Paid, reason: Text): Cancelled =>
  Cancelled({ id: "u", reason: reason })

export const instantShip = (order: Pending, receipt: Text, tracking: Text): Shipped => {
  const p = Paid({ id: order.id, total: 10, receipt: receipt })
  Shipped({ id: p.id, receipt: p.receipt, tracking: tracking })
}

const orderSchema: Schema<Order> = schema()
const paidSchema: Schema<Paid> = schema()

export const decodeOrder = (input: unknown): Order ~>
  schemaDecode(orderSchema, input)

export const makePaidFromPending = (order: Pending, receipt: Text): Paid ~>
  schemaMake(paidSchema, Paid({ id: order.id, total: 10, receipt: receipt }))

export const makePaidExisting = (paid: Paid): Paid ~>
  schemaMake(paidSchema, paid)
`,
  };
  const { ir } = lowerValid(files);
  assertEquals(ir.version, 17);
  const lc = ir.declarations.find((d): d is LifecycleDecl =>
    d.kind === "lifecycle"
  );
  assert(lc !== undefined);
  assertEquals(lc.id, "lifecycle:main#OrderFlow");
  assertEquals(lc.initial, ["type:main#Pending"]);
  assertEquals(lc.terminal, ["type:main#Cancelled", "type:main#Shipped"]);
  assertEquals(lc.transitions, [
    {
      from: "type:main#Paid",
      to: ["type:main#Cancelled", "type:main#Paid", "type:main#Shipped"],
    },
    {
      from: "type:main#Pending",
      to: ["type:main#Cancelled", "type:main#Paid"],
    },
  ]);

  const emitted = emitModule(ir);
  assert(emitted.ok);
  assert(!emitted.value.text.includes("OrderFlow"));
  assertValidProject(checkFiles(files));
});

Deno.test("valid cyclic terminal-free lifecycle (circuit breaker) compiles and validates", () => {
  const files = {
    "main.eff": `${PRELUDE}
export tagged type Closed = { failures: Int }
export tagged type Open = { untilMs: Int }
export tagged type HalfOpen = { probes: Int }

export lifecycle Breaker {
  initial Closed
  Closed -> Open
  Open -> HalfOpen
  HalfOpen -> Closed | Open
}

export const init = (): Closed => Closed({ failures: 0 })
export const trip = (c: Closed): Open => Open({ untilMs: 1000 })
export const probe = (o: Open): HalfOpen => HalfOpen({ probes: 1 })
export const reset = (h: HalfOpen): Closed => Closed({ failures: 0 })
export const reTrip = (h: HalfOpen): Open => Open({ untilMs: 2000 })
`,
  };
  lowerValid(files);
});

Deno.test("contextual words lifecycle, initial, terminal remain usable as ordinary names", () => {
  const files = {
    "main.eff": `${PRELUDE}
export type State = { lifecycle: Text, initial: Int, terminal: Flag }
export const readState = (lifecycle: Text, initial: Int, terminal: Flag): State =>
  ({ lifecycle: lifecycle, initial: initial, terminal: terminal })
`,
  };
  lowerValid(files);
});

Deno.test("lifecycle/001 rejects malformed lifecycles (missing initial, non-tagged, foreign, duplicate owner, duplicate entries, terminal outgoing)", () => {
  // Missing initial
  assertEquals(
    codesOf(`
tagged type A = { x: Int }
tagged type B = { x: Int }
lifecycle MissingInit {
  A -> B
  terminal B
}
`),
    ["lifecycle/001"],
  );

  // Non-tagged alias and untagged identity
  assertEquals(
    codesOf(`
type Alias = { x: Int }
type Untag = { x: Int }
tagged type A = { x: Int }
lifecycle BadKinds {
  initial A
  A -> Alias | Untag
}
`),
    ["lifecycle/003", "lifecycle/001", "lifecycle/001"],
  );

  // State shared across two lifecycles
  assertEquals(
    codesOf(`
tagged type A = { x: Int }
tagged type B = { x: Int }
lifecycle First {
  initial A
  A -> B
  terminal B
}
lifecycle Second {
  initial A
  terminal A
}
`),
    ["lifecycle/001", "lifecycle/001"],
  );

  // Duplicate initial, terminal, transition, and terminal with outgoing edge
  assertEquals(
    codesOf(`
tagged type A = { x: Int }
tagged type B = { x: Int }
lifecycle Dup {
  initial A, A
  A -> B
  A -> B
  B -> A
  terminal B, B
}
`),
    ["lifecycle/001", "lifecycle/001", "lifecycle/001", "lifecycle/001"],
  );

  // Foreign state cannot be owned by another module's lifecycle
  const foreignCheck = checkFiles({
    "lib.eff": `${PRELUDE}
export tagged type A = { x: Int }
export tagged type B = { x: Int }
`,
    "main.eff": `import { A, B } from "./lib.eff"
lifecycle Rogue {
  initial A
  A -> B
  terminal B
}
`,
  });
  assertEquals(
    foreignCheck.diagnostics.map((d) => d.code),
    ["lifecycle/001", "lifecycle/001", "lifecycle/001", "lifecycle/001"],
  );
});

Deno.test("lifecycle/002 rejects unreachable states", () => {
  const checked = checkSingle(`
tagged type Start = { x: Int }
tagged type Mid = { x: Int }
tagged type Orphan = { x: Int }
tagged type Done = { x: Int }
lifecycle Flow {
  initial Start
  Start -> Mid
  Mid -> Done
  Orphan -> Done
  terminal Done
}
`);
  assertEquals(checked.diagnostics.map((d) => d.code), ["lifecycle/002"]);
  assertStringIncludes(checked.diagnostics[0].message, "Orphan");
});

Deno.test("lifecycle/003 rejects dead-end traps and inescapable livelocks", () => {
  // With terminals: Stuck -> Stuck cannot reach Done
  const withTerm = checkSingle(`
tagged type Start = { x: Int }
tagged type Stuck = { x: Int }
tagged type Done = { x: Int }
lifecycle WithTerm {
  initial Start
  Start -> Stuck | Done
  Stuck -> Stuck
  terminal Done
}
`);
  assertEquals(withTerm.diagnostics.map((d) => d.code), ["lifecycle/003"]);
  assertStringIncludes(withTerm.diagnostics[0].message, "Stuck");

  // Without terminals: End has no outgoing edge and is not declared terminal
  const noTerm = checkSingle(`
tagged type Start = { x: Int }
tagged type End = { x: Int }
lifecycle NoTerm {
  initial Start
  Start -> End
}
`);
  assertEquals(noTerm.diagnostics.map((d) => d.code), ["lifecycle/003"]);
  assertStringIncludes(
    noTerm.diagnostics[0].message,
    "not declared `terminal`",
  );
});

Deno.test("lifecycle/004 rejects states with unsatisfiable where or field invariants", () => {
  const direct = checkSingle(`
tagged type Start = { x: Int }
tagged type Bad = { x: Int } where (b) => b.x > 10 && b.x < 5
tagged type Done = { x: Int }
lifecycle DirectUnsat {
  initial Start
  Start -> Bad
  Bad -> Done
  terminal Done
}
`);
  assertEquals(direct.diagnostics.map((d) => d.code), ["lifecycle/004"]);
  assertStringIncludes(direct.diagnostics[0].message, "Bad");

  const fieldConflict = checkSingle(`
type Pos = int where (n) => n > 0
tagged type Start = { x: Int }
tagged type Bad = { amount: Pos } where (b) => b.amount <= 0
tagged type Done = { x: Int }
lifecycle FieldUnsat {
  initial Start
  Start -> Bad
  Bad -> Done
  terminal Done
}
`);
  assertEquals(fieldConflict.diagnostics.map((d) => d.code), ["lifecycle/004"]);

  const lenConflict = checkSingle(`
tagged type Start = { items: Text[] }
tagged type Bad = { items: Text[] } where (b) => len(b.items) < 0
tagged type Done = { items: Text[] }
lifecycle LenUnsat {
  initial Start
  Start -> Bad
  Bad -> Done
  terminal Done
}
`);
  assertEquals(lenConflict.diagnostics.map((d) => d.code), ["lifecycle/004"]);
});

Deno.test("lifecycle/005 rejects unauthorized transitions, updates, schemaMake, and foreign bypasses", () => {
  // Multi-module: private lifecycle in contracts.eff STILL enforces in orders.eff without importing lifecycle name!
  const checked = checkFiles({
    "contracts.eff": `${PRELUDE}${ORDER_STATES}
lifecycle OrderFlow {
  initial Pending
  Pending -> Paid | Cancelled
  Paid -> Shipped | Cancelled
  terminal Shipped, Cancelled
}
`,
    "orders.eff":
      `import { Cents, Order, Paid, Pending, Shipped, Text } from "./contracts.eff"
type OptBox = { order?: Pending }
const paidSchema: Schema<Paid> = schema()

const badDirect = (id: Text): Paid => Paid({ id: id, total: 10, receipt: "r" })
const badFromShipped = (s: Shipped): Paid => Paid({ id: s.id, total: 10, receipt: "r" })
const badFromUnion = (o: Order): Paid => Paid({ id: "1", total: 10, receipt: "r" })
const badFromOptional = (b: OptBox): Paid => Paid({ id: "1", total: 10, receipt: "r" })
const badUpdatePaid = (p: Paid): Paid => ({ ...p, total: 20 })
const badUpdateShipped = (s: Shipped): Shipped => ({ ...s, tracking: "x" })
const badMake = (id: Text): Paid ~> schemaMake(paidSchema, { id: id, total: 10, receipt: "r" })
`,
  });
  assertEquals(
    checked.diagnostics.map((d) => d.code),
    [
      "lifecycle/005",
      "lifecycle/005",
      "lifecycle/005",
      "lifecycle/005",
      "lifecycle/005",
      "lifecycle/005",
      "lifecycle/005",
    ],
  );
  assertStringIncludes(
    checked.diagnostics[1].message,
    "`Shipped` cannot transition to `Paid`",
  );
  assertStringIncludes(
    checked.diagnostics[2].message,
    "without narrowing to a predecessor state",
  );
  assertStringIncludes(
    checked.diagnostics[4].message,
    "without a `Paid -> Paid` transition",
  );
});

Deno.test("effektive interface and diff classify all lifecycle SemVer changes", () => {
  const baseSource = `${PRELUDE}${ORDER_STATES}
export lifecycle OrderFlow {
  initial Pending
  Pending -> Paid | Cancelled
  Paid -> Shipped | Cancelled
  terminal Shipped, Cancelled
}
`;
  const baseChecked = checkFiles({ "orders.eff": baseSource });
  const baseIface = buildProjectInterface(baseChecked);
  const parsed = parseProjectInterface(serializeProjectInterface(baseIface));
  assert(parsed.ok);

  // 1. Add transition Pending -> Shipped => MINOR
  const addedEdge = buildProjectInterface(
    checkFiles({
      "orders.eff": baseSource.replace(
        "Pending -> Paid | Cancelled",
        "Pending -> Paid | Shipped | Cancelled",
      ),
    }),
  );
  const diffAddEdge = diffProjectInterfaces(baseIface, addedEdge);
  assertEquals(diffAddEdge.bump, "minor");
  assertStringIncludes(
    formatContractDiff(diffAddEdge),
    "added transition `Pending -> Shipped`",
  );

  // 2. Remove transition Paid -> Cancelled => MAJOR
  const removedEdge = buildProjectInterface(
    checkFiles({
      "orders.eff": baseSource.replace(
        "Paid -> Shipped | Cancelled",
        "Paid -> Shipped",
      ),
    }),
  );
  const diffRemoveEdge = diffProjectInterfaces(baseIface, removedEdge);
  assertEquals(diffRemoveEdge.bump, "major");
  assertStringIncludes(
    formatContractDiff(diffRemoveEdge),
    "removed transition `Paid -> Cancelled`",
  );

  // 3. Change initial states => MAJOR
  const changedInit = buildProjectInterface(
    checkFiles({
      "orders.eff": baseSource.replace(
        "initial Pending",
        "initial Pending, Paid",
      ),
    }),
  );
  const diffInit = diffProjectInterfaces(baseIface, changedInit);
  assertEquals(diffInit.bump, "major");
  assert(diffInit.changes.some((c) => c.summary === "changed initial states"));

  // 4. Change terminal states => MAJOR
  const changedTerm = buildProjectInterface(
    checkFiles({
      "orders.eff": `${PRELUDE}${ORDER_STATES}
export tagged type Refunded = { id: Text }
export lifecycle OrderFlow {
  initial Pending
  Pending -> Paid | Cancelled
  Paid -> Shipped | Cancelled | Refunded
  terminal Shipped, Cancelled, Refunded
}
`,
    }),
  );
  const diffTerm = diffProjectInterfaces(baseIface, changedTerm);
  assertEquals(diffTerm.bump, "major");
  assert(diffTerm.changes.some((c) => c.summary === "changed terminal states"));

  // 5. Remove lifecycle => MAJOR
  const removedLc = buildProjectInterface(
    checkFiles({ "orders.eff": `${PRELUDE}${ORDER_STATES}` }),
  );
  const diffRemovedLc = diffProjectInterfaces(baseIface, removedLc);
  assertEquals(diffRemovedLc.bump, "major");
  assert(diffRemovedLc.changes.some((c) => c.summary === "removed lifecycle"));

  // 6. Add lifecycle constraining existing states => MAJOR
  const diffAddExisting = diffProjectInterfaces(removedLc, baseIface);
  assertEquals(diffAddExisting.bump, "major");
  assert(
    diffAddExisting.changes.some((c) =>
      c.summary === "added lifecycle constraining existing state(s)"
    ),
  );

  // 7. Add brand-new lifecycle over brand-new states => MINOR
  const addedBrandNew = buildProjectInterface(
    checkFiles({
      "orders.eff": `${baseSource}
export tagged type Draft = { id: Text }
export tagged type Live = { id: Text }
export lifecycle DocFlow {
  initial Draft
  Draft -> Live
  terminal Live
}
`,
    }),
  );
  const diffBrandNew = diffProjectInterfaces(baseIface, addedBrandNew);
  assertEquals(diffBrandNew.bump, "minor");
  assert(diffBrandNew.changes.some((c) => c.summary === "added lifecycle"));
});

Deno.test("editor hover, document symbols, semantic tokens, completion, and playground highlighter support lifecycle", () => {
  const source = `${PRELUDE}
export tagged type Pending = { id: Text }
export tagged type Done = { id: Text }

export lifecycle JobFlow {
  initial Pending
  Pending -> Done
  terminal Done
}

export const mk = (id: Text): Pending => Pending({ id: id })
`;
  const program = Program(undefined);
  const updated = program.update({
    set: { "effektive.json": "{}", "main.eff": source },
  });
  assert(updated.ok);
  const rev = updated.value;
  assertEquals(rev.diagnostics, []);

  // Document symbols include lifecycle
  const syms = documentSymbols(rev, "main.eff", source);
  assert(syms.some((s) => s.name === "JobFlow" && s.kind === "lifecycle"));

  // Hover on lifecycle name shows initial/terminal summary
  const flowOffset = source.indexOf("JobFlow");
  const hover = sourceHoverAt(rev, "main.eff", flowOffset);
  assert(hover !== undefined);
  assertEquals(
    hover.contract,
    "lifecycle JobFlow (initial Pending; terminal Done)",
  );

  // Semantic classifications mark lifecycle, initial, terminal as keywords, -> as operator, JobFlow as interface
  const tokens = semanticClassifications(rev, "main.eff", source);
  const atWord = (word: string, from = 0) => {
    const start = source.indexOf(word, from);
    return tokens.find((t) => t.span.start === start);
  };
  assertEquals(atWord("lifecycle")?.type, "keyword");
  assertEquals(atWord("JobFlow")?.type, "interface");
  assertEquals(atWord("initial")?.type, "keyword");
  assertEquals(atWord("terminal")?.type, "keyword");
  assertEquals(atWord("->")?.type, "operator");

  // Completion inside lifecycle transition offers state types, not lifecycle name in value position
  const afterArrow = source.indexOf("-> Done") + 3;
  const lcCompletions = completionsAt(rev, "main.eff", afterArrow);
  assert(lcCompletions.some((c) => c.label === "Done"));
  const inValue = source.indexOf("Pending({");
  const valCompletions = completionsAt(rev, "main.eff", inValue);
  assert(!valCompletions.some((c) => c.label === "JobFlow"));

  // Playground highlighter highlights lifecycle, initial, terminal, -> inside lifecycle,
  // and keeps initial/terminal non-keyword outside lifecycle.
  const hl = highlightTokens(source);
  const hlKindAt = (word: string, from = 0) => {
    const start = source.indexOf(word, from);
    return hl.find((r) => r.from === start)?.kind;
  };
  assertEquals(hlKindAt("lifecycle"), "keyword");
  assertEquals(hlKindAt("initial"), "keyword");
  assertEquals(hlKindAt("terminal"), "keyword");
  assertEquals(hlKindAt("->"), "operator");

  const plainHl = highlightTokens("const x = initial + terminal");
  assert(!plainHl.some((r) => r.kind === "keyword" && r.from > 6));
});

Deno.test("independent IR validator fires every lifecycle rejection site on forged IR", () => {
  const baseFiles = {
    "lib.eff": `${PRELUDE}${ORDER_STATES}
export lifecycle OrderFlow {
  initial Pending
  Pending -> Paid | Cancelled
  Paid -> Shipped | Cancelled
  terminal Shipped, Cancelled
}
export const makePending = (id: Text): Pending => Pending({ id: id, total: 10 })
`,
    "main.eff":
      `import { Cents, Int, Order, OrderFlow, Paid, Pending, Shipped, Text } from "./lib.eff"
export tagged type LocalA = { id: Text, x: Int }
export tagged type LocalB = { id: Text, x: Int }
export tagged type LocalC = { id: Text, x: Int }
export lifecycle LocalFlow {
  initial LocalA
  LocalA -> LocalB
  LocalB -> LocalC
  terminal LocalC
}
const paidSchema: Schema<Paid> = schema()
export const stepA = (id: Text): LocalA => LocalA({ id: id, x: 1 })
export const stepB = (a: LocalA): LocalB => LocalB({ id: a.id, x: 2 })
export const updateA = (a: LocalA): LocalA => ({ ...a, x: 3 })
export const pay = (p: Pending): Paid => Paid({ id: p.id, total: 10, receipt: "r" })
export const mkPaid = (p: Pending): Paid ~> schemaMake(paidSchema, Paid({ id: p.id, total: 10, receipt: "r" }))
`,
  };
  const { ir: baseIr, sources } = lowerValid(baseFiles, "main");
  const { ir: libIr } = lowerValid(baseFiles, "lib");

  const validateForged = (
    sourceIr: ModuleIR,
    mutate: (ir: ModuleIR) => void,
  ): string[] => {
    const copy = cloneIr(sourceIr);
    mutate(copy);
    return validateModule(copy, sources).map((d) => `${d.code} ${d.message}`);
  };

  const findLocalFlow = (ir: ModuleIR): Mutable<LifecycleDecl> => {
    const lc = ir.declarations.find((d): d is LifecycleDecl =>
      d.kind === "lifecycle"
    );
    assert(lc !== undefined);
    return mut(lc);
  };

  // 1. Missing initial states
  const r1 = validateForged(baseIr, (ir) => {
    findLocalFlow(ir).initial = [];
  });
  assert(
    r1.some((m) => m.includes("must declare at least one initial state")),
    JSON.stringify(r1),
  );

  // 2. Unsorted / duplicate initial / terminal / transitions
  const r2 = validateForged(baseIr, (ir) => {
    findLocalFlow(ir).initial = ["type:main#LocalA", "type:main#LocalA"];
  });
  assert(
    r2.some((m) => m.includes("must be sorted and unique")),
    JSON.stringify(r2),
  );

  // 3. Non-local / non-tagged state in lifecycle
  const r3 = validateForged(baseIr, (ir) => {
    findLocalFlow(ir).terminal = ["type:lib#Shipped"];
  });
  assert(
    r3.some((m) => m.includes("must be a local tagged type")),
    JSON.stringify(r3),
  );

  // 4. State belonging to two lifecycles
  const r4 = validateForged(baseIr, (ir) => {
    const lc = findLocalFlow(ir);
    const dup: LifecycleDecl = {
      kind: "lifecycle",
      id: "lifecycle:main#DupFlow",
      name: "DupFlow",
      initial: ["type:main#LocalA"],
      transitions: [],
      terminal: ["type:main#LocalA"],
      span: lc.span,
    };
    (ir.declarations as Declaration[]).push(dup);
  });
  assert(
    r4.some((m) => m.includes("already belongs to another lifecycle")),
    JSON.stringify(r4),
  );

  // 5. Terminal state with outgoing edge
  const r5 = validateForged(baseIr, (ir) => {
    findLocalFlow(ir).transitions = [
      { from: "type:main#LocalA", to: ["type:main#LocalB"] },
      { from: "type:main#LocalB", to: ["type:main#LocalC"] },
      { from: "type:main#LocalC", to: ["type:main#LocalA"] },
    ];
  });
  assert(
    r5.some((m) => m.includes("cannot have outgoing transitions")),
    JSON.stringify(r5),
  );

  // 6. Unreachable state from initial
  const r6 = validateForged(baseIr, (ir) => {
    findLocalFlow(ir).transitions = [
      { from: "type:main#LocalA", to: ["type:main#LocalC"] },
      { from: "type:main#LocalB", to: ["type:main#LocalC"] },
    ];
  });
  assert(
    r6.some((m) => m.includes("is unreachable from initial states")),
    JSON.stringify(r6),
  );

  // 7. No terminal declared and state has no outgoing edge
  const r7 = validateForged(baseIr, (ir) => {
    findLocalFlow(ir).terminal = [];
  });
  assert(
    r7.some((m) =>
      m.includes("has no outgoing transitions and is not terminal")
    ),
    JSON.stringify(r7),
  );

  // 8. Non-terminal state cannot reach any terminal state
  const r8 = validateForged(baseIr, (ir) => {
    findLocalFlow(ir).transitions = [
      {
        from: "type:main#LocalA",
        to: ["type:main#LocalB", "type:main#LocalC"],
      },
      { from: "type:main#LocalB", to: ["type:main#LocalB"] },
    ];
  });
  assert(
    r8.some((m) => m.includes("cannot reach any terminal state")),
    JSON.stringify(r8),
  );

  // 9. Unsatisfiable state invariant (covers constant/not/and/or/difference/length in independent Bellman-Ford!)
  const r9 = validateForged(baseIr, (ir) => {
    const localB = ir.declarations.find((d): d is TypeDecl =>
      d.kind === "type" && d.name === "LocalB"
    );
    assert(localB !== undefined);
    mut(localB).predicate = {
      kind: "and",
      operands: [
        { kind: "constant", value: true },
        {
          kind: "or",
          operands: [
            {
              kind: "not",
              operand: {
                kind: "difference",
                left: { kind: "field", path: ["x"] },
                right: { kind: "zero" },
                maximum: "10",
              },
            },
            {
              kind: "difference",
              left: { kind: "zero" },
              right: { kind: "field", path: ["x"] },
              maximum: "-20",
            },
          ],
        },
        {
          kind: "difference",
          left: { kind: "field", path: ["x"] },
          right: { kind: "zero" },
          maximum: "5",
        },
      ],
    };
  });
  assert(
    r9.some((m) => m.includes("has an unsatisfiable invariant")),
    JSON.stringify(r9),
  );

  // 10. Forged nominal construction without predecessor witness
  const r10 = validateForged(baseIr, (ir) => {
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "stepB"
    );
    assert(fn !== undefined && fn.kind === "function");
    // Drop parameter a from stepB and rewrite its body to construct LocalB directly
    mut(fn).parameters = [];
    mut(fn).type = { ...fn.type, parameters: [] };
    mut(fn).body = {
      kind: "nominal",
      nominal: "type:main#LocalB",
      value: {
        kind: "record",
        fields: [
          {
            name: "id",
            value: {
              kind: "literal",
              value: "x",
              type: { kind: "primitive", name: "string" },
              execution: "pure",
              effects: { failures: [], requirements: [] },
              span: fn.span,
            },
          },
          {
            name: "x",
            value: {
              kind: "literal",
              value: 1,
              type: { kind: "primitive", name: "int" },
              execution: "pure",
              effects: { failures: [], requirements: [] },
              span: fn.span,
            },
          },
        ],
        type: {
          kind: "record",
          fields: [
            {
              name: "id",
              type: { kind: "named", id: "type:lib#Text" },
              optional: false,
            },
            {
              name: "x",
              type: { kind: "named", id: "type:main#Int" },
              optional: false,
            },
          ],
        },
        execution: "pure",
        effects: { failures: [], requirements: [] },
        span: fn.span,
      },
      type: { kind: "named", id: "type:main#LocalB" },
      execution: "pure",
      effects: { failures: [], requirements: [] },
      span: fn.span,
    } as Expr;
  });
  assert(
    r10.some((m) =>
      m.includes(
        "constructing lifecycle state type:main#LocalB requires a declared predecessor state",
      )
    ),
    JSON.stringify(r10),
  );

  // 11. Forged record update on non-initial state without self-transition
  const r11 = validateForged(baseIr, (ir) => {
    const lc = findLocalFlow(ir);
    // Make LocalB initial=false and forge updateA to take LocalB instead
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "updateA"
    );
    assert(fn !== undefined && fn.kind === "function");
    assert(lc.initial[0] === "type:main#LocalA");
    mut(fn.parameters[0]).type = { kind: "named", id: "type:main#LocalB" };
    mut(fn).type = {
      ...fn.type,
      parameters: [{ kind: "named", id: "type:main#LocalB" }],
      result: { kind: "named", id: "type:main#LocalB" },
    };
    assert(fn.body.kind === "update");
    mut(fn.body).type = { kind: "named", id: "type:main#LocalB" };
    mut(fn.body.record).type = { kind: "named", id: "type:main#LocalB" };
  });
  assert(
    r11.some((m) =>
      m.includes(
        "updating lifecycle state type:main#LocalB in place requires a self-transition",
      )
    ),
    JSON.stringify(r11),
  );

  // 12. Forged schema-make constructing non-initial lifecycle state without witness
  const r12 = validateForged(baseIr, (ir) => {
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "mkPaid"
    );
    assert(fn !== undefined && fn.kind === "function");
    assert(fn.body.kind === "schema-make");
    // Remove Pending parameter so no witness is in scope, and replace input with raw record
    mut(fn).parameters = [];
    mut(fn).type = { ...fn.type, parameters: [] };
    mut(fn.body).input = {
      kind: "record",
      fields: [],
      type: {
        kind: "record",
        fields: [
          {
            name: "id",
            type: { kind: "named", id: "type:lib#Text" },
            optional: false,
          },
          {
            name: "total",
            type: { kind: "named", id: "type:lib#Cents" },
            optional: false,
          },
          {
            name: "receipt",
            type: { kind: "named", id: "type:lib#Text" },
            optional: false,
          },
        ],
      },
      execution: "pure",
      effects: { failures: [], requirements: [] },
      span: fn.span,
    } as Expr;
  });
  assert(
    r12.some((m) =>
      m.includes(
        "schemaMake constructing lifecycle state type:lib#Paid requires a declared predecessor state",
      )
    ),
    JSON.stringify(r12),
  );

  // 13. validateProject detects stale consumer lifecycle import payload
  const checkedForProj = checkFiles(baseFiles);
  const staleMain = cloneIr(baseIr);
  const libImp = staleMain.imports.find((i) => i.module === "lib");
  assert(libImp !== undefined);
  mut(libImp.lifecycles[0]).terminal = ["type:lib#Shipped"];
  const projResults = validateProject(
    checkedForProj.analysis.project,
    new Map([
      ["lib", { ok: true, value: libIr }],
      ["main", { ok: true, value: staleMain }],
    ]),
  );
  assert(
    (projResults.get("main") ?? []).some((d) => d.code === "validation/009"),
  );
});

Deno.test("independent IR validator rejects an in-place update of a refined lifecycle state", () => {
  const { ir, sources } = lowerValid({
    "main.eff": `${PRELUDE}export tagged type Shut = { id: Text }
export tagged type Open = { id: Text }
export tagged type Gone = { id: Text }
export type Named = Open where (o) => len(o.id) > 0
export type Short = Named where (o) => len(o.id) < 8
export lifecycle Door {
  initial Shut
  Shut -> Open
  Open -> Open | Gone
  terminal Gone
}
export const rename = (o: Short): Short => ({ ...o, id: "a" })
`,
  });
  const forged = cloneIr(ir);
  const door = forged.declarations.find((d): d is LifecycleDecl =>
    d.kind === "lifecycle"
  );
  assert(door !== undefined);
  mut(door).transitions = door.transitions.map((edge) =>
    edge.from === "type:main#Open"
      ? { from: edge.from, to: ["type:main#Gone"] }
      : edge
  );
  assertEquals(
    validateModule(forged, sources).map((d) => d.message),
    [
      "declarations[9].body: updating lifecycle state type:main#Open in place requires a self-transition",
    ],
  );
});
