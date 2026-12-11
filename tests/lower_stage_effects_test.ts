// Tests for the effects of a call after a captured value in src/core/lower.ts.
// The call's effects include its arguments and invocation. The enclosing
// block also includes the effects of the capture. The tests use the public entries
// `checkProject`, `lowerProject`, and `validateModule`.

import { assert, assertEquals } from "@std/assert";
import { lowerProject } from "../src/core/frontend.ts";
import type { Effects, Expr } from "../src/core/ir.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { checkModule } from "./helpers.ts";

const CFG_LIMIT: Effects = { failures: [], requirements: ["cap:m#Cfg.limit"] };

/**
 * Lowers the function `probe` with one captured value before its result.
 * It returns the result expression and validator diagnostics.
 */
function lowerProbeWithValidation(text: string) {
  const checked = checkModule(text);
  assertEquals(checked.diagnostics.map((d) => d.message), []);
  const lowered = lowerProject(checked).get("m");
  assert(lowered?.ok === true, JSON.stringify(lowered));
  const ir = lowered.value;
  const validation = validateModule(ir, new Map([["m.eff", text]]));
  const declaration = ir.declarations.find((d) =>
    d.kind === "function" && d.name === "probe"
  );
  assert(declaration?.kind === "function");
  const body: Expr = declaration.body;
  assert(body.kind === "block");
  assertEquals(body.steps.length, 1);
  const [step] = body.steps;
  assert(step.kind === "bind");
  // The binding carries the effects of the service call.
  assertEquals(step.value.effects, CFG_LIMIT);
  assertEquals(body.effects.requirements.includes("cap:m#Cfg.limit"), true);
  return { body, stage: body.result, validation };
}

/** Lowers the probe function and requires clean validation. */
function lowerProbe(text: string) {
  const { validation, ...rest } = lowerProbeWithValidation(text);
  assertEquals(validation, []);
  return rest;
}

Deno.test("a retrySchedule call keeps the capture effects in its binding", () => {
  const { stage } = lowerProbe(`type Int = int
type Delay = Duration where (d) => d >= 0ms
error Stop = {}
service Cfg { limit(): Int }
const makeStep = () ~> { Cfg.limit(); ((e: Stop, attempt: Int): Option<Delay> => None) }
const probe = () ~> {
  const step = makeStep()
  retrySchedule(step)
}
`);
  assertEquals(stage.kind, "retry-schedule");
  assertEquals(stage.execution, "pure");
  assertEquals(stage.effects, { failures: [], requirements: [] });
});

Deno.test("direct-only effect builtins reject pipeline stages", () => {
  const text =
    `type Int = int\nconst probe = () ~> 1 |> retry({ times: 2 }) |> defer\n`;
  const checked = checkModule(text);
  assertEquals(
    checked.diagnostics.map((d) => `${d.code} ${d.message}`),
    [
      "type-mismatch/010 `retry` requires direct call syntax",
      "type-mismatch/010 `defer` requires direct call syntax",
    ],
  );
});

Deno.test("run adds the effects of invoking the captured Effect value", () => {
  const { stage } = lowerProbe(`type Int = int
error Stop = {}
service Cfg { limit(): Int }
service Jobs { next(): Int fails Stop }
const makeEffect = () ~> { Cfg.limit(); defer(Jobs.next()) }
const probe = () ~> {
  const job = makeEffect()
  run(job)
}
`);
  assertEquals(stage.kind, "run");
  assertEquals(stage.execution, "effect");
  assertEquals(stage.effects, {
    failures: ["error:m#Stop"],
    requirements: ["cap:m#Jobs.next"],
  });
});

Deno.test("schema builtins report their direct-call diagnostic for a pipeline stage", () => {
  const text =
    `type Int = int\nconst item: Schema<Int> = schema()\nconst probe = () => item |> schemaArray\n`;
  const checked = checkModule(text);
  assertEquals(
    checked.diagnostics.map((d) => `${d.code} ${d.message}`),
    ["type-mismatch/010 `schemaArray` requires direct call syntax"],
  );
  // The lowering refuses a module with a diagnostic, so the arm never runs.
  const lowered = lowerProject(checked).get("m");
  assert(lowered?.ok === false);
  assertEquals(lowered.error.tag, "diagnostics");
});

Deno.test("a fold call adds the effects of its initializer after the captured input", () => {
  const { stage } = lowerProbe(`type Int = int
error Stop = {}
service Cfg { limit(): Int }
service Jobs { next(): Int fails Stop }
const makeValues = (): Int[] with Cfg.limit ~> [Cfg.limit()]
const probe = () ~> {
  const values = makeValues()
  fold(values, Jobs.next(), (a, _n) => a)
}
`);
  assertEquals(stage.kind, "call");
  assertEquals(stage.execution, "effect");
  assertEquals(stage.effects, {
    failures: ["error:m#Stop"],
    requirements: ["cap:m#Jobs.next"],
  });
});

Deno.test("a direct perform adds the method capability after a captured value", () => {
  const { stage } = lowerProbe(`type Int = int
error Stop = {}
service Cfg { limit(): Int }
service Jobs { next(n: Int): Int fails Stop }
const makeValue = (): Int with Cfg.limit ~> Cfg.limit()
const probe = () ~> {
  const value = makeValue()
  Jobs.next(value)
}
`);
  assertEquals(stage.kind, "perform");
  assertEquals(stage.execution, "effect");
  assertEquals(stage.effects, {
    failures: ["error:m#Stop"],
    requirements: ["cap:m#Jobs.next"],
  });
});

Deno.test("fail adds the failure of the captured error value", () => {
  const { stage } = lowerProbe(`type Int = int
error Stop = {}
service Cfg { limit(): Int }
const makeError = (): Stop with Cfg.limit ~> { Cfg.limit(); Stop({}) }
const probe = () ~> {
  const error = makeError()
  fail(error)
}
`);
  assertEquals(stage.kind, "fail");
  assertEquals(stage.effects, { failures: ["error:m#Stop"], requirements: [] });
});

const SCOPED_PROBE = `type Bool = boolean
service Child { alive(): Bool }
service Cfg { limit(): Bool }
const makeJob = (): Effect<Bool, never, Child.alive> with Cfg.limit ~> {
  Cfg.limit()
  defer(Child.alive())
}
`;

Deno.test("scoped adds the effects of invoking the captured Effect value", () => {
  const { body, stage } = lowerProbe(
    `${SCOPED_PROBE}const probe = () ~> {
  const job = makeJob()
  scoped(job)
}
`,
  );
  assertEquals(stage.kind, "scoped");
  assertEquals(stage.execution, "effect");
  assertEquals(stage.effects, {
    failures: [],
    requirements: ["cap:m#Child.alive"],
  });
  assertEquals(body.effects, {
    failures: [],
    requirements: ["cap:m#Cfg.limit", "cap:m#Child.alive"],
  });
});

Deno.test("forkScoped adds the effects of the captured job and the Scope requirement", () => {
  const { body, stage } = lowerProbe(
    `${SCOPED_PROBE}const probe = () ~> {
  const job = makeJob()
  forkScoped(job)
}
`,
  );
  assertEquals(stage.kind, "fork-scoped");
  assertEquals(stage.execution, "effect");
  assertEquals(stage.effects, {
    failures: [],
    requirements: ["cap:effect/Scope", "cap:m#Child.alive"],
  });
  assertEquals(body.effects, {
    failures: [],
    requirements: [
      "cap:effect/Scope",
      "cap:m#Cfg.limit",
      "cap:m#Child.alive",
    ],
  });
});
