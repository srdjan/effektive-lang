// Wrong-argument-count tests for the prelude builtins of src/core/check_expr.ts.
// Each row calls one builtin with a wrong number of arguments and expects the
// type-mismatch/004 diagnostic with its exact message. `None` is not callable
// and is tested in builtin_report_sites_test.ts. Every test runs through the
// public entry `checkProject`.

import { assertEquals } from "@std/assert";
import {
  checkProject,
  memoryHost,
  PRELUDE_NAMES,
} from "../src/core/frontend.ts";

interface ArityRow {
  readonly builtin: string;
  readonly call: string;
  readonly message: string;
}

function noun(count: number): string {
  return `${count} argument${count === 1 ? "" : "s"}`;
}

function given(count: number): string {
  return `${count} ${count === 1 ? "is" : "are"} given`;
}

function args(count: number): string {
  return Array.from({ length: count }, (_, i) => String(i + 1)).join(", ");
}

/** Rows for a builtin with a fixed count: one call with none and one with one too many. */
function fixed(builtin: string, count: number): ArityRow[] {
  const rows: ArityRow[] = [{
    builtin,
    call: `${builtin}(${args(count + 1)})`,
    message: `\`${builtin}\` takes ${noun(count)}, but ${given(count + 1)}`,
  }];
  if (count > 0) {
    rows.push({
      builtin,
      call: `${builtin}()`,
      message: `\`${builtin}\` takes ${noun(count)}, but ${given(0)}`,
    });
  }
  return rows;
}

/** Rows for a builtin that takes `low` or `low + 1` arguments and one fixed message. */
function bounded(builtin: string, low: number, message: string): ArityRow[] {
  return [
    { builtin, call: `${builtin}(${args(low - 1)})`, message },
    { builtin, call: `${builtin}(${args(low + 2)})`, message },
  ];
}

/** Rows for a schema builtin that also accepts a third options argument. */
function schemaWithOptions(builtin: string): ArityRow[] {
  return [
    {
      builtin,
      call: `${builtin}(1)`,
      message: `\`${builtin}\` takes 2 arguments, but 1 is given`,
    },
    {
      builtin,
      call: `${builtin}(1, 2, 3, 4)`,
      message: `\`${builtin}\` takes 2 arguments, but 4 are given`,
    },
  ];
}

const ARITY_ROWS: readonly ArityRow[] = [
  ...fixed("fail", 1),
  ...fixed("retry", 2),
  ...fixed("timeout", 2),
  ...fixed("sleep", 1),
  ...fixed("now", 0),
  ...bounded("log", 1, "`log` takes a message and optional options"),
  ...fixed("random", 0),
  ...fixed("randomInt", 2),
  ...fixed("uninterruptible", 1),
  ...bounded(
    "repeat",
    1,
    "`repeat` takes a job and optional options",
  ),
  ...fixed("defer", 1),
  ...fixed("run", 1),
  ...fixed("scoped", 1),
  ...fixed("forkScoped", 1),
  ...fixed("unfold", 2),
  ...fixed("sinkForEach", 1),
  ...fixed("takeSink", 1),
  ...fixed("transduceStream", 2),
  ...fixed("runStream", 2),
  ...fixed("bufferStream", 2),
  ...[0, 2].map((count) => ({
    builtin: "race",
    call: `race(${args(count)})`,
    message:
      "`race` takes one array of jobs. Use `race([left, right])` for two jobs",
  })),
  ...fixed("makeRef", 1),
  ...fixed("getRef", 1),
  ...fixed("setRef", 2),
  ...fixed("updateRef", 2),
  ...fixed("layer", 2),
  {
    builtin: "mergeLayers",
    call: "mergeLayers()",
    message: "`mergeLayers` takes 2 arguments, but 0 are given",
  },
  {
    builtin: "mergeLayers",
    call: "mergeLayers(1)",
    message: "`mergeLayers` takes 2 arguments, but 1 is given",
  },
  ...fixed("retrySchedule", 1),
  ...fixed("schema", 0),
  ...fixed("schemaArray", 1),
  ...fixed("schemaStruct", 1),
  ...fixed("schemaOptionalKey", 1),
  ...fixed("schemaNullable", 1),
  ...fixed("schemaNullToMissingKey", 1),
  ...fixed("schemaOptionFromOptionalKey", 1),
  ...schemaWithOptions("schemaDefaultKey"),
  ...fixed("schemaConstructorDefault", 2),
  ...fixed("schemaOptionalTransform", 4),
  ...fixed("schemaOptionalFromRequired", 4),
  ...fixed("schemaUnion", 1),
  ...fixed("schemaTransform", 4),
  ...fixed("schemaRecursive", 1),
  ...schemaWithOptions("schemaDecode"),
  ...fixed("schemaEncode", 2),
  ...fixed("schemaMake", 2),
  ...fixed("Some", 1),
  ...bounded(
    "map",
    2,
    "`map` takes a collection, a callback, and an optional concurrency record",
  ),
  ...fixed("filter", 2),
  ...bounded(
    "filterMap",
    2,
    "`filterMap` takes an array, a callback, and an optional concurrency record",
  ),
  ...fixed("fold", 3),
  ...fixed("reduce1", 2),
  ...bounded(
    "all",
    1,
    "`all` takes an Effect collection and an optional concurrency record",
  ),
  ...fixed("div", 2),
  ...fixed("trunc", 1),
  ...fixed("floor", 1),
  ...fixed("round", 1),
  ...fixed("ceil", 1),
  ...fixed("text", 1),
  ...fixed("len", 1),
  ...fixed("at", 2),
  ...fixed("get", 2),
  ...fixed("first", 1),
  ...fixed("last", 1),
  ...fixed("tryInt", 1),
  ...fixed("declassify", 1),
  ...fixed("parse", 1),
  ...bounded(
    "sort",
    1,
    "`sort` takes an array and an optional key function",
  ),
];

function arityMessages(call: string): string[] {
  const result = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": `const x = ${call}\n` }),
    "",
    ["m.eff"],
  );
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.value.diagnostics
    .filter((d) => d.code === "type-mismatch/004")
    .map((d) => d.message);
}

for (const row of ARITY_ROWS) {
  Deno.test(`wrong argument count: ${row.call}`, () => {
    assertEquals(arityMessages(row.call), [row.message]);
  });
}

Deno.test("the arity table covers every prelude builtin except None", () => {
  const covered = new Set(ARITY_ROWS.map((row) => row.builtin));
  const missing = [...PRELUDE_NAMES].filter((name) =>
    name !== "None" && !covered.has(name)
  );
  assertEquals(missing, []);
  assertEquals(covered.has("None"), false);
});

Deno.test("the wrong-count messages keep their exact wording", () => {
  assertEquals(arityMessages("fail()"), [
    "`fail` takes 1 argument, but 0 are given",
  ]);
  assertEquals(arityMessages("retry(1)"), [
    "`retry` takes 2 arguments, but 1 is given",
  ]);
  assertEquals(arityMessages("now(1)"), [
    "`now` takes 0 arguments, but 1 is given",
  ]);
});

Deno.test("the optional concurrency record accepts both of its counts", () => {
  const counts: Record<string, readonly number[]> = {
    all: [1, 2],
    map: [2, 3],
    filterMap: [2, 3],
  };
  for (const [name, accepted] of Object.entries(counts)) {
    for (const count of accepted) {
      assertEquals(
        arityMessages(`${name}(${args(count)})`),
        [],
        `${name} with ${count} arguments`,
      );
    }
  }
});
