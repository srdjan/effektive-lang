// Tests for the stage effect sets of `x |> stage` in src/core/lower.ts. The
// stage sets are the sets of the stage arguments plus the stage invocation.
// They exclude the effects of the left value, which the lowering evaluates in
// its own binding. The direct service-call case uses the same captured-value
// shape to check the perform effects. Each test runs through the public entries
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
  // The left value runs in its own binding and carries the service call.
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
error Stop = {}
service Cfg { limit(): Int }
const makeStep = () ~> { Cfg.limit(); ((e: Stop, attempt: Int): Option<Duration> => None) }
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

Deno.test("a run stage adds the invocation of the Effect value", () => {
  const { stage } = lowerProbe(`type Int = int
error Stop = {}
service Cfg { limit(): Int }
service Jobs { next(): Int fails Stop }
const makeEffect = () ~> { Cfg.limit(); defer(Jobs.next()) }
const probe = () ~> makeEffect() |> run
`);
  assertEquals(stage.kind, "run");
  assertEquals(stage.execution, "effect");
  assertEquals(stage.effects, {
    failures: ["error:m#Stop"],
    requirements: ["cap:m#Jobs.next"],
  });
});

Deno.test("schema builtins reject a pipeline stage, so the lowering arm for them is dead", () => {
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

Deno.test("a fail stage adds the failure of the error value", () => {
  const { stage } = lowerProbe(`type Int = int
error Stop = {}
service Cfg { limit(): Int }
const makeError = (): Stop with Cfg.limit ~> { Cfg.limit(); Stop({}) }
const probe = () ~> makeError() |> fail
`);
  assertEquals(stage.kind, "fail");
  assertEquals(stage.effects, { failures: ["error:m#Stop"], requirements: [] });
});

// The checker computes the stage set, so `scoped` and `forkScoped` carry the
// invocation set of the Effect value like every other stage.
const SCOPED_PROBE = `type Bool = boolean
service Child { alive(): Bool }
service Cfg { limit(): Bool }
const makeJob = (): Effect<Bool, never, Child.alive> with Cfg.limit ~> {
  Cfg.limit()
  defer(Child.alive())
}
`;

Deno.test("a scoped stage adds the Effect value sets and excludes the left value", () => {
  const { body, stage } = lowerProbe(
    `${SCOPED_PROBE}const probe = () ~> makeJob() |> scoped\n`,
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

Deno.test("a forkScoped stage adds the Scope requirement and excludes the left value", () => {
  const { body, stage } = lowerProbe(
    `${SCOPED_PROBE}const probe = () ~> makeJob() |> forkScoped\n`,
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
