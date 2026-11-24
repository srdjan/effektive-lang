// Regression tests for PRU3: core compiler soundness, incremental cycle
// invalidation, checker-validator parity, parser recovery, contract origins,
// error-recovery cascades, and validator hardening/deduplication.

import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  describeCode,
  type Expr,
  lineStarts,
  lowerProject,
  memoryHost,
  type ModuleIR,
  positionOf,
  Program,
  type Type,
} from "../src/core/mod.ts";
import { loadProject } from "../src/core/project.ts";
import { TypeTable } from "../src/core/types.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { isSubset, minus, sortedUnique } from "../src/core/validate/sets.ts";
import {
  fits,
  INT,
  same,
  STRING,
  type TypeEnv,
} from "../src/core/validate/typing.ts";
import { assertValidProject, diagnosticsOf, loweredModule } from "./helpers.ts";

function checkAndValidate(
  files: Readonly<Record<string, string>>,
  entries: readonly string[] = ["main.eff"],
): ModuleIR {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    entries,
  );
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(
    checked.value.diagnostics.map((d) => `${d.code} ${d.message}`),
    [],
  );
  assertValidProject(checked.value);
  const name = entries[0].replace(/\.(eff|effi)$/, "");
  const lowered = lowerProject(checked.value).get(name);
  assert(lowered !== undefined && lowered.ok, JSON.stringify(lowered));
  const roundTripped: ModuleIR = JSON.parse(JSON.stringify(lowered.value));
  const sources = new Map(Object.entries(files));
  assertEquals(validateModule(roundTripped, sources), []);
  return roundTripped;
}

function cloneIr<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function functionBody(ir: ModuleIR, name: string): Expr {
  const decl = ir.declarations.find(
    (d) => d.kind === "function" && d.name === name,
  );
  assert(decl !== undefined && decl.kind === "function", `missing fn ${name}`);
  return decl.body;
}

// ------------------------------------------------------------ 1. try/catch/finally refinements

Deno.test("PRU3-1 checker: try body refinements do not leak into catch handlers", () => {
  const diags = diagnosticsOf(`
type Int = int
type Pos = int where n => n > 0
error E = {}
export const bad = (n: Int): Pos => try {
  if (n > 0) {} else { fail(E({})) }
  Pos(n)
} catch {
  E(_e) => Pos(n)
}
`);
  assertEquals(diags.map((d) => d.split(" ")[0]), ["type-mismatch/013"]);
});

Deno.test("PRU3-1 checker: sibling catch handler refinements do not leak into later handlers or Defect", () => {
  const diags = diagnosticsOf(`
type Int = int
type Pos = int where n => n > 0
error E = {}
error F = {}
error G = {}
const work = (n: Int): Int fails E | F => if (n === 0) { fail(E({})) } else { fail(F({})) }
export const badSibling = (n: Int): Pos fails G => try {
  work(n)
  Pos(1)
} catch {
  E(_e) => {
    if (n > 0) {} else { fail(G({})) }
    Pos(n)
  },
  F(_f) => Pos(n),
  Defect(_d) => Pos(n)
}
`);
  assertEquals(diags.map((d) => d.split(" ")[0]), [
    "type-mismatch/013",
    "type-mismatch/013",
  ]);
});

Deno.test("PRU3-1 checker: try body refinements do not leak into finally or past try", () => {
  const finallyLeak = diagnosticsOf(`
type Int = int
type Pos = int where n => n > 0
error E = {}
export const badFinally = (n: Int): Pos fails E => try {
  if (n > 0) {} else { fail(E({})) }
  Pos(n)
} finally {
  const _p = Pos(n)
}
`);
  assertEquals(finallyLeak.map((d) => d.split(" ")[0]), ["type-mismatch/013"]);

  const postTryLeak = diagnosticsOf(`
type Int = int
type Pos = int where n => n > 0
error E = {}
export const badAfter = (n: Int): Pos => {
  const _ignored = try {
    if (n > 0) {} else { fail(E({})) }
    Pos(n)
  } catch {
    E(_e) => Pos(1)
  }
  Pos(n)
}
`);
  assertEquals(postTryLeak.map((d) => d.split(" ")[0]), ["type-mismatch/013"]);
});

Deno.test("PRU3-1 checker & validator: non-block catch handler proves refined expected type from binding", () => {
  checkAndValidate({
    "main.eff": `
type Int = int
type Pos = int where n => n > 0
type Box = { a: int } where b => b.a > 0
error E = { r: Box }
export const f = (n: Int): Pos => try {
  if (n > 0) { Pos(n) } else { fail(E({ r: { a: 1 } })) }
} catch {
  E(e) => e.r.a
}
`,
  });
});

Deno.test("PRU3-1 validator: rejects forged proofs leaking try body, sibling handler, and ensure body facts", () => {
  const catchSource = `
type Int = int
type Pos = int where n => n > 0
error E = {}
export const f = (n: Int): Pos => try {
  if (n > 0) {} else { fail(E({})) }
  Pos(n)
} catch {
  E(_e) => Pos(1)
}
`;
  const catchIr = cloneIr(loweredModule(catchSource));
  const catchBody = functionBody(catchIr, "f");
  assert(catchBody.kind === "catch" && catchBody.body.kind === "block");
  Object.assign(catchBody.handlers[0], {
    body: cloneIr(catchBody.body.result),
  });
  const catchFindings = validateModule(
    catchIr,
    new Map([["m.eff", catchSource]]),
  );
  assert(
    catchFindings.length > 0,
    "validator must reject forged proof leaked from try body into catch handler",
  );

  const siblingSource = `
type Int = int
type Pos = int where n => n > 0
error E = {}
error F = {}
error G = {}
const work = (n: Int): Int fails E | F => if (n === 0) { fail(E({})) } else { fail(F({})) }
export const f = (n: Int): Pos fails G => try {
  work(n)
  Pos(1)
} catch {
  E(_e) => {
    if (n > 0) {} else { fail(G({})) }
    Pos(n)
  },
  F(_f) => Pos(1),
  Defect(_d) => Pos(1)
}
`;
  const siblingIr = cloneIr(loweredModule(siblingSource));
  const siblingCatch = functionBody(siblingIr, "f");
  assert(
    siblingCatch.kind === "catch" &&
      siblingCatch.handlers[0].body.kind === "block",
  );
  const proved = cloneIr(siblingCatch.handlers[0].body.result);
  Object.assign(siblingCatch.handlers[1], { body: cloneIr(proved) });
  assert(siblingCatch.defect !== undefined);
  Object.assign(siblingCatch.defect, { body: cloneIr(proved) });
  const siblingFindings = validateModule(
    siblingIr,
    new Map([["m.eff", siblingSource]]),
  );
  assert(
    siblingFindings.length >= 2,
    `expected validator rejections for sibling handler and defect arm, got ${
      JSON.stringify(siblingFindings)
    }`,
  );

  const ensureSource = `
type Int = int
type Pos = int where n => n > 0
error E = {}
export const f = (n: Int): Pos fails E => try {
  if (n > 0) {} else { fail(E({})) }
  Pos(n)
} finally {
  const _p: Pos = Pos(1)
}
`;
  const ensureIr = cloneIr(loweredModule(ensureSource));
  const ensureExpr = functionBody(ensureIr, "f");
  assert(
    ensureExpr.kind === "ensure" &&
      ensureExpr.body.kind === "block" &&
      ensureExpr.finalizer.kind === "closure" &&
      ensureExpr.finalizer.body.kind === "block",
  );
  Object.assign(ensureExpr.finalizer.body.steps[0], {
    value: cloneIr(ensureExpr.body.result),
  });
  const ensureFindings = validateModule(
    ensureIr,
    new Map([["m.eff", ensureSource]]),
  );
  assert(
    ensureFindings.length > 0,
    "validator must reject forged proof leaked from ensure body into finalizer",
  );
});

// ------------------------------------------------------------ 2. Incremental cycle cache & Project.cyclic

Deno.test("PRU3-2: Program invalidates cached lowered() when import cycles are introduced and removed", () => {
  const program = Program("");
  const rev1 = program.update({
    set: {
      "effektive.json": "{}",
      "a.eff": "export type Int = int\nexport const x: Int = 1\n",
      "b.eff": 'import { Int, x } from "./a.eff"\nexport const y: Int = x\n',
    },
  });
  assert(rev1.ok, JSON.stringify(rev1));
  const lowered1 = rev1.value.lowered("b");
  assert(lowered1 !== undefined && lowered1.ok, JSON.stringify(lowered1));

  // Introduce cycle a -> b without changing a's exported signature or b's text.
  const rev2 = program.update({
    set: {
      "a.eff":
        'import { y } from "./b.eff"\nexport type Int = int\nexport const x: Int = 1\nconst _keep = () => y\n',
    },
  });
  assert(rev2.ok, JSON.stringify(rev2));
  const lowered2 = rev2.value.lowered("b");
  assert(
    lowered2 !== undefined && !lowered2.ok,
    "b must be blocked from lowering once part of a cycle",
  );

  // Remove cycle again without changing a's exported signature or b's text.
  const rev3 = program.update({
    set: {
      "a.eff": "export type Int = int\nexport const x: Int = 1\n",
    },
  });
  assert(rev3.ok, JSON.stringify(rev3));
  const lowered3 = rev3.value.lowered("b");
  assert(
    lowered3 !== undefined && lowered3.ok,
    "b must lower again once the cycle is removed",
  );

  // loadProject computes Project.cyclic once for both mutual and self cycles.
  const loaded = loadProject(
    memoryHost({
      "effektive.json": "{}",
      "a.eff": 'import { y } from "./b.eff"\nexport const x = 1\n',
      "b.eff": 'import { x } from "./a.eff"\nexport const y = 2\n',
      "self.eff": 'import { z } from "./self.eff"\nexport const z = 3\n',
      "clean.eff": "export const ok = 4\n",
    }),
    "",
    ["a.eff", "b.eff", "self.eff", "clean.eff"],
    undefined,
  );
  assert(loaded.ok, JSON.stringify(loaded));
  assertEquals([...loaded.value.cyclic].sort(), ["a", "b", "self"]);
});

// ------------------------------------------------------------ 3. Explicit unknown arrow param

Deno.test("PRU3-3: explicit (x: unknown) arrow parameter is not overwritten by inferArrowInputs", () => {
  const diags = diagnosticsOf(`
type User = { name: string }
type Text = string
const takeUser = (u: User): Text => u.name
const outer = () => {
  const bad = (x: unknown) => takeUser(x)
  bad
}
`);
  assertEquals(diags.map((d) => d.split(" ")[0]), ["type-mismatch/003"]);
  assert(diags[0].includes("unknown"), diags[0]);
});

// ------------------------------------------------------------ 4. all({}) parity

Deno.test("PRU3-4: all({}) passes check, lower, and validate cleanly", () => {
  checkAndValidate({
    "main.eff": `
type Empty = {}
export const run = (): Empty => all({})
`,
  });
});

// ------------------------------------------------------------ 5. Recursive tagged data group dataOnly

Deno.test("PRU3-5: recursive tagged data group with unknown field is rejected by checker", () => {
  const diags = diagnosticsOf(`
type Leaf = { value: int }
type Branch = { children: Tree[], raw: unknown }
type Tree = Leaf | Branch
`);
  assert(
    diags.some((d) => d.startsWith("declaration/007")),
    `expected declaration/007, got ${JSON.stringify(diags)}`,
  );
});

// ------------------------------------------------------------ 6. checkBindingFits borrows

Deno.test("PRU3-6: binding-typed borrow arrow preserves borrow flag in checkBindingFits", () => {
  checkAndValidate(
    {
      "effektive.json": JSON.stringify({
        host: { h: { interface: "./h.effi", module: "./h.ts" } },
      }),
      "h.effi": "export opaque type Handle\n",
      "main.eff": `
import { Handle } from "host:h"
type Fn = (borrow h: Handle) => void
export const f: Fn = (borrow h: Handle): void => {}
`,
    },
    ["main.eff"],
  );
});

// ------------------------------------------------------------ 7. Subtyping memoization -1 vs depthHit

Deno.test("PRU3-7: subtyping memoization keeps definitive false distinct from depthHit", () => {
  // Checker TypeTable: definitive false cached as -1 does not poison depthHit.
  let table = TypeTable();
  const strRef = table.string;
  const intRef = table.int;
  const recA = table.record([
    { name: "a", type: strRef, optional: false },
    { name: "b", type: strRef, optional: false },
  ]);
  const recB = table.record([
    { name: "a", type: intRef, optional: false },
    { name: "b", type: intRef, optional: false },
  ]);
  assertEquals(table.isAssignable(recA, recB), false);

  // Build deep alias chain past MAX_DEPTH (64) to exercise depthHit at depth 0
  // vs definitive false at depth 0 on both TypeTable and validator fits/same.
  const aliases = new Map<string, Type>();
  let prevTable = table.int;
  let prevIr: Type = INT;
  for (let i = 0; i < 70; i = i + 1) {
    const id = `type:m#A${i}` as const;
    table = table.defineAlias(id, prevTable, false);
    prevTable = table.named(id);
    aliases.set(id, prevIr);
    prevIr = { kind: "named", id: id };
  }
  const env: TypeEnv = {
    module: "m",
    aliases: aliases,
    identities: new Set(),
    opaqueBases: new Map(),
    taggedRecords: new Map(),
    errors: new Map(),
    opaque: new Set(),
    sealed: new Set(),
    refined: new Set(),
    predicates: new Map(),
  };
  assertEquals(table.isAssignable(prevTable, table.string), false);
  assertEquals(fits(env, prevIr, STRING), false);
  assertEquals(same(env, prevIr, STRING), false);
  // A union whose first branch fails definitively and second branch matches
  // must still succeed without being corrupted by depthHit.
  const unionTarget = table.union([table.string, table.int]);
  assertEquals(table.isAssignable(table.int, unionTarget), true);
  assertEquals(
    fits(env, INT, { kind: "union", members: [STRING, INT] }),
    true,
  );
});

// ------------------------------------------------------------ 8. Multiline record literal colon

Deno.test("PRU3-8: multiline record literals with newline before colon parse and check cleanly", () => {
  checkAndValidate({
    "main.eff": `
type Int = int
export const a = (): { a: Int, while: Int } => ({
  a
  : 1,
  while
  : 2
})
`,
  });
});

// ------------------------------------------------------------ 9. Broken [...] spread

Deno.test("PRU3-9: malformed [...] spread reports diagnostics without inserting undefined into bodyTable.info", () => {
  const cases = [
    `const f = () => [...]\n`,
    `type Int = int\nconst g = (): [Int] => [...]\n`,
    `const h = () => schemaUnion([...])\n`,
  ];
  for (const source of cases) {
    const checked = checkProject(
      memoryHost({ "effektive.json": "{}", "m.eff": source }),
      "",
      ["m.eff"],
    );
    assert(checked.ok, JSON.stringify(checked));
    assert(checked.value.diagnostics.length > 0, source);
    const mod = checked.value.modules.get("m");
    assert(mod !== undefined);
    for (const fn of mod.functions.values()) {
      for (const key of fn.table.info.keys()) {
        assert(
          key !== undefined,
          `bodyTable.info contained undefined key for:\n${source}`,
        );
      }
    }
  }
});

// ------------------------------------------------------------ 10. Deferred-callback contractOrigins

Deno.test("PRU3-10: deferred-callback builtins do not produce false-positive contractOrigins spans", () => {
  const source = `type Int = int
error E = {}
const f = (xs: Stream<Int>): Int fails never => {
  const _s = mapEffect(xs, (_x: Int): Int fails E => fail(E({})))
  fail(E({}))
}
`;
  const result = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": source }),
    "",
    ["m.eff"],
  );
  assert(result.ok, JSON.stringify(result));
  const diags = result.value.diagnostics;
  assertEquals(diags.length, 1);
  assertEquals(diags[0].code, "failure-contract/001");
  const related = diags[0].related ?? [];
  assertEquals(related.length, 1);
  const pos = positionOf(lineStarts(source), source, related[0].span.start);
  assertEquals(pos.line, 5);
  assertEquals(
    source.slice(related[0].span.start, related[0].span.end),
    "fail(E({}))",
  );
});

// ------------------------------------------------------------ 11. Diagnostic description & cascades

Deno.test("PRU3-11: failure-contract/001 description matches inferred export failures and error cascades are suppressed", () => {
  const description = describeCode("failure-contract/001");
  assert(
    !description.includes("An exported function and a function"),
    description,
  );
  assert(description.includes("inferred"), description);

  // bufferStream error recovery returns table.error so downstream runStream does not cascade.
  const bufferDiags = diagnosticsOf(`
type Int = int
const f = () => runStream(bufferStream(1, { capacity: 4 }), sinkForEach((_x: Int) => {}))
`);
  assertEquals(bufferDiags.map((d) => d.split(" ")[0]), ["type-mismatch/010"]);

  // at(missing, 0) returns table.error instead of Option<int>.
  const atDiags = diagnosticsOf(`
type Text = string
const f = (): Option<Text> => at(missing, 0)
`);
  assertEquals(atDiags.map((d) => d.split(" ")[0]), ["unknown-name/001"]);

  // retry({ times: ... }) includes option expression effects in retryCall.
  const retryDiags = diagnosticsOf(`
type Int = int
error E = {}
const f = (): Int fails never => retry(() => 1, { times: fail(E({})) })
`);
  assert(
    retryDiags.some((d) => d.startsWith("failure-contract/001")),
    `expected failure-contract/001 from retry option, got ${
      JSON.stringify(retryDiags)
    }`,
  );
});

// ------------------------------------------------------------ 12. Validator borrow alias, some alias, & sets

Deno.test("PRU3-12: host interface service borrow parameter via transparent alias passes checker and validator", () => {
  checkAndValidate(
    {
      "effektive.json": JSON.stringify({
        host: { h: { interface: "./h.effi", module: "./h.ts" } },
      }),
      "h.effi": `
export opaque type Handle
export type HandleAlias = Handle
export type Text = string
export service Files {
  open(): Handle
  read(borrow h: HandleAlias): Text
  close(borrow h: HandleAlias): void
}
`,
      "main.eff": `
import { Files, Text } from "host:h"
export const run = (): Text with Files.open | Files.read | Files.close => using (h = Files.open()) { Files.read(h) } finally { Files.close(h) }
`,
    },
    ["main.eff"],
  );
});

Deno.test("PRU3-12 validator: rejects non-boolean m.borrows entries and unfolds aliased Some type", () => {
  const ir = cloneIr(
    checkAndValidate(
      {
        "effektive.json": JSON.stringify({
          host: { h: { interface: "./h.effi", module: "./h.ts" } },
        }),
        "h.effi": `
export opaque type Handle
export service Files {
  read(borrow h: Handle): void
}
`,
        "main.eff": `
import { Files, Handle } from "host:h"
export const use = (borrow h: Handle): void with Files.read => Files.read(h)
`,
      },
      ["main.eff"],
    ),
  );
  const hostImport = ir.imports.find((imp) => imp.module === "host:h");
  assert(hostImport !== undefined);
  Object.assign(hostImport.services[0].methods[0], {
    borrows: [1 as unknown as boolean],
  });
  const findings = validateModule(ir, new Map());
  assert(
    findings.some((f) =>
      f.message.includes("borrow flags must match method parameters")
    ),
    JSON.stringify(findings),
  );

  // Some with transparent alias Option type validates cleanly and rejects mismatched value.
  const someSource = `
type Int = int
type MaybeInt = Option<Int>
export const good = (): MaybeInt => Some(1)
`;
  const someIr = cloneIr(loweredModule(someSource));
  assertEquals(validateModule(someIr, new Map([["m.eff", someSource]])), []);
  const goodBody = functionBody(someIr, "good");
  assert(goodBody.kind === "some");
  Object.assign(goodBody, {
    type: { kind: "named", id: "type:m#MaybeInt" },
    value: { ...goodBody.value, kind: "literal", value: "oops", type: STRING },
  });
  const badSomeFindings = validateModule(
    someIr,
    new Map([["m.eff", someSource]]),
  );
  assert(
    badSomeFindings.some((f) => f.message.includes("Some value")),
    JSON.stringify(badSomeFindings),
  );

  // sets.ts fast paths match semantics across 0, 1, and 2+ lengths.
  assertEquals(sortedUnique([]), []);
  assertEquals(sortedUnique(["a"]), ["a"]);
  assertEquals(sortedUnique(["b", "a", "b"]), ["a", "b"]);
  assertEquals(isSubset([], []), true);
  assertEquals(isSubset(["a"], []), false);
  assertEquals(isSubset(["a"], ["b", "a"]), true);
  assertEquals(isSubset(["a", "a"], ["a"]), true);
  assertEquals(isSubset(["a", "b"], ["a"]), false);
  assertEquals(isSubset(["a", "b"], ["c", "b", "a"]), true);
  assertEquals(minus([], ["a"]), []);
  assertEquals(minus(["a", "b"], []), ["a", "b"]);
  assertEquals(minus(["a", "b", "a"], ["a"]), ["b"]);
  assertEquals(minus(["a", "b", "c"], ["a", "c"]), ["b"]);
});

Deno.test("REC2-1 validator: forged record update on a named error or alias to error is rejected", () => {
  const source = `
type Int = int
error Boom = { code: Int }
type BoomAlias = Boom
type Box = { code: Int }
export const f = (b: Box): Box => ({ ...b, code: 2 })
export const useErr = (e: Boom): Boom => e
export const useAlias = (e: BoomAlias): BoomAlias => e
`;
  const baseIr = checkAndValidate({ "main.eff": source });
  const sources = new Map([["main.eff", source]]);

  for (
    const [fnName, expectedType] of [
      ["useErr", "error:main#Boom"],
      ["useAlias", "type:main#BoomAlias"],
    ] as const
  ) {
    const forged = cloneIr(baseIr);
    const updateDecl = forged.declarations.find(
      (d) => d.kind === "function" && d.name === "f",
    );
    const targetDecl = forged.declarations.find(
      (d) => d.kind === "function" && d.name === fnName,
    );
    assert(
      updateDecl?.kind === "function" && updateDecl.body.kind === "update",
    );
    assert(
      targetDecl?.kind === "function" && targetDecl.body.kind === "reference",
    );
    const errRef = cloneIr(targetDecl.body);
    const forgedUpdate: Expr = {
      ...cloneIr(updateDecl.body),
      record: errRef,
      type: errRef.type,
    };
    Object.assign(targetDecl, { body: forgedUpdate });
    const findings = validateModule(forged, sources);
    assert(
      findings.some((d) =>
        d.code === "validation/002" &&
        d.message.includes(
          `a record update needs a record, but the base has type ${expectedType}`,
        )
      ),
      `${fnName}: ${JSON.stringify(findings)}`,
    );
  }
});
