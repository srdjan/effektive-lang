// The contract of `requirement-contract/003` for code that runs again, that a
// lost race cancels, or that runs beside itself. The checker reads the source,
// and the validator reads the IR. Each table states the answer of both.

import { assert, assertEquals } from "@std/assert";
import {
  type CheckedProject,
  checkProject,
  lowerProject,
  memoryHost,
  Program,
} from "../src/core/frontend.ts";
import { validateModule } from "../src/core/validate/index.ts";

const PRELUDE = `type Int = int
type Bool = boolean
error Boom = { message: string }
error Late = { message: string }
service S {
  idempotent save(n: Int): Int fails Boom
  idempotent put(n: Int): void
  idempotent open(): { next: () => Int } fails Boom
  readonly read(): Int fails Boom
  readonly wait(): void
  readonly next(n: Int): Option<[Int, Int]>
}
service Meter { readonly value(): Int; idempotent reset(n: Int): void }
const saveThenRead = (n: Int) ~> { const a = S.save(n); a + S.read() }
const storedPutThenRead = defer({ S.put(1); S.read() })
const assign = (r: Ref<Int>) ~> setRef(r, 1)
const assignOwn = (r: Ref<Int>) ~> { const own = makeRef(0); setRef(own, getRef(r)) }
const nap = () ~> sleep(1ms)
const note = () ~> log("x")
const down = (n: Int): Int fails Boom with S.save | S.read ~>
  if (n <= 0) { S.read() } else { S.save(n); down(n - 1) }
const even = (r: Ref<Int>, n: Int): void ~>
  if (n <= 0) { setRef(r, 1) } else { odd(r, n - 1) }
const odd = (r: Ref<Int>, n: Int): void ~>
  if (n <= 0) { log("odd") } else { even(r, n - 1) }
`;

function body(expression: string): string {
  return `${PRELUDE}const main = (xs: Int[], flag: Bool, count: Ref<Int>, make: () ~> Ref<Int>, job: () ~> Int fails Boom with S.save | S.read) ~> ${expression}
`;
}

function retried(expression: string): string {
  return body(`retry(${expression}, { times: 1 })`);
}

function meter(value: string): string {
  return `${PRELUDE}const live = layer(Meter, {
  const cell = makeRef(0)
  const assignCell = (): Int ~> { setRef(cell, 1); 1 }
  { value: ${value}, reset: (n: Int): void ~> setRef(cell, n) }
})
`;
}

function vault(keep: string): string {
  return `${PRELUDE}service Vault { idempotent keep(n: Int): Int fails Boom }
const live = layer(Vault, { keep: ${keep} })
`;
}

function checked(source: string): CheckedProject {
  const project = checkProject(
    memoryHost({ "effektive.json": "{}", "m.eff": source }),
    "",
    ["m.eff"],
  );
  assert(project.ok);
  return project.value;
}

/** The validator codes for the IR of a program that the checker can refuse. */
function validatorCodes(project: CheckedProject, source: string): string[] {
  const lowered = lowerProject({ ...project, blocked: new Map() }).get("m");
  assert(lowered?.ok, JSON.stringify(lowered));
  return validateModule(lowered.value, new Map([["m.eff", source]])).map((d) =>
    d.code
  );
}

function assertAnswers(
  rows: Readonly<Record<string, string>>,
  refused: boolean,
): void {
  for (const [name, source] of Object.entries(rows)) {
    const project = checked(source);
    const codes = [...new Set(project.diagnostics.map((d) => d.code))];
    assertEquals(
      [codes, [...new Set(validatorCodes(project, source))]],
      refused ? [["requirement-contract/003"], ["validation/003"]] : [[], []],
      `${name}: ${JSON.stringify(project.diagnostics)}`,
    );
  }
}

Deno.test("retry refuses an attempt that can still fail after an idempotent success", () => {
  assertAnswers({
    "a timeout that can end during a later call": retried(
      "timeout({ S.put(1); S.wait() }, 1s)",
    ),
    "a timeout around a helper that sleeps": retried(
      "timeout({ S.put(1); nap() }, 1s)",
    ),
    "a timeout around several writes": retried(
      "timeout(map(xs, (x) ~> S.put(x)), 1s)",
    ),
    "a timeout around an uninterruptible job": retried(
      "timeout(uninterruptible({ S.put(1); S.wait() }), 1s)",
    ),
    "an inner timeout": retried(
      "timeout({ S.put(1); timeout(S.wait(), 1ms) }, 1s)",
    ),
    "a call after a timeout": retried("{ timeout(S.put(1), 1s); S.read() }"),
    "a handler that fails": retried(
      'try { S.put(1); S.read() } catch { Boom(_e) => fail(Late({ message: "x" })) }',
    ),
    "a handler of the timeout that fails": retried(
      'try { timeout({ S.put(1); S.wait() }, 1s) } catch { TimeoutError(_e) => fail(Late({ message: "x" })) }',
    ),
    "a finalizer after a failure": retried(
      "try { S.read() } finally { S.put(1) }",
    ),
    "a finalizer that writes only after a failure": retried(
      'try { S.read() } finally (o) { if (o._tag === "Success") { log("x") } else { S.put(1) } }',
    ),
    "a finalizer that matches the failure": retried(
      'try { S.read() } finally (o) { match (o) { { _tag: "Failure" } => S.put(1), _ => log("x") } }',
    ),
    "a finalizer inside a timeout": retried(
      "timeout(try { S.wait() } finally { S.put(1) }, 1s)",
    ),
    "a write in the body of a resource": retried(
      'using (h = S.open()) { S.put(1); S.read() } finally { log("r") }',
    ),
    "a concurrent failure": retried(
      "all([S.read(), S.put(1)], { concurrency: 2 })",
    ),
    "a forked child": retried("scoped({ forkScoped(S.put(1)); S.read() })"),
    "a write in the predicate of an inner retry": body(
      "retry(retry(S.read(), { times: 1, while: (_e) ~> { S.put(1); true } }), { times: 1 })",
    ),
    "a sink that saves each element": retried(
      "runStream(unfold(0, (n) ~> S.next(n)), sinkForEach((n: Int) ~> { S.save(n); note() }))",
    ),
  }, true);
});

Deno.test("retry follows a name to the function or the job that it runs", () => {
  assertAnswers({
    "a function": retried("saveThenRead(1)"),
    "a recursive function": retried("down(3)"),
    "a stored job": retried("run(storedPutThenRead)"),
    "a local job": body(
      "{ const j = defer({ S.put(1); S.read() }); retry(run(j), { times: 1 }) }",
    ),
    "a local job inside the attempt": retried(
      "{ const j = defer({ S.put(1); S.read() }); run(j) }",
    ),
    "a local function": body(
      "{ const j = () ~> { S.put(1); S.read() }; retry(j(), { times: 1 }) }",
    ),
  }, true);
});

Deno.test("retry accepts an attempt that cannot fail after an idempotent success", () => {
  assertAnswers({
    "a timeout around one write": retried("timeout(S.save(1), 1s)"),
    "a timeout around one uninterruptible write": retried(
      "timeout(uninterruptible(S.save(1)), 1s)",
    ),
    "a timeout whose last operation writes": retried(
      "timeout({ S.wait(); S.put(1) }, 1s)",
    ),
    "a timeout around operations that do not wait": retried(
      'timeout({ S.put(1); note(); log("x"); const _t = now(); getRef(count) }, 1s)',
    ),
    "a finalizer that writes only after a success": retried(
      'try { S.read() } finally (o) { if (o._tag === "Success") { S.put(1) } }',
    ),
    "a finalizer that matches the success": retried(
      'try { S.read() } finally (o) { match (o) { { _tag: "Success" } => S.put(1), _ => log("x") } }',
    ),
    "a finalizer of a block that cannot fail": retried(
      'try { log("x") } finally { S.put(1) }',
    ),
    "a finalizer after a handled failure": retried(
      "try { S.read() } catch { Boom(_e) => 0 } finally { S.put(1) }",
    ),
    "a failing handler of the branch that does not write": retried(
      'try { if (flag) { S.put(1) } else { const _r = S.read(); note() } } catch { Boom(_e) => fail(Late({ message: "x" })) }',
    ),
    "the acquisition of a resource": retried(
      'using (h = S.open()) { h.next() + S.read() } finally { log("r") }',
    ),
    "one retry for each call": body(
      "{ const a = retry(S.read(), { times: 1 }); retry(S.save(a), { times: 1 }) }",
    ),
    // The documented limit: a parameter has only the effects of its type.
    "a function from a parameter": retried("job()"),
  }, false);
});

Deno.test("code that runs again or beside itself cannot write an outer Ref through a name", () => {
  assertAnswers({
    "retry and a function": retried("{ assign(count); S.read() }"),
    "retry and mutual recursion": retried("odd(count, 3)"),
    "retry and a local function": body(
      "{ const w = () ~> setRef(count, 1); retry(w(), { times: 1 }) }",
    ),
    "retry and a function in a record": body(
      "{ const ops = { w: () ~> setRef(count, 1) }; retry(ops.w(), { times: 1 }) }",
    ),
    "retry and a local job": body(
      "{ const w = defer(setRef(count, 1)); retry(run(w), { times: 1 }) }",
    ),
    "retry and a Ref of unknown origin": retried(
      "{ const r = make(); setRef(r, 1) }",
    ),
    "retry and a sink callback": retried(
      "runStream(unfold(0, (n) ~> S.next(n)), sinkForEach((x: Int) ~> updateRef(count, (n) => n + x)))",
    ),
    "retry and a stream callback": retried(
      "runStream(unfold(0, (n) ~> { updateRef(count, (c) => c + 1); S.next(n) }), sinkForEach((_x: Int) ~> note()))",
    ),
    "all and a function": body(
      "all([assign(count), assign(count)], { concurrency: 2 })",
    ),
    "all and a stored list": body(
      "{ const jobs = [defer(setRef(count, 1)), defer(note())]; all(jobs, { concurrency: 2 }) }",
    ),
    "map and a function": body(
      "map(xs, (_x) ~> assign(count), { concurrency: 2 })",
    ),
    "map and a stored callback": body(
      "{ const f = (x: Int) ~> setRef(count, x); map(xs, f, { concurrency: 2 }) }",
    ),
    "map of a stream": body(
      "runStream(map(unfold(0, (n) ~> S.next(n)), (x) ~> { setRef(count, x); x }, { concurrency: 2 }), sinkForEach((_x: Int) ~> note()))",
    ),
    "race and a function": body("race([{ assign(count); 1 }, 2])"),
    "race inside race": body("race([race([{ setRef(count, 1); 1 }, 2]), 3])"),
  }, true);
});

Deno.test("parentheses, a spread, and a block around a job do not hide a write", () => {
  const jobs = "defer({ setRef(count, 1); 1 }), defer(2)";
  assertAnswers({
    "race in parentheses": body(`race(([${jobs}]))`),
    "race after a spread": body(`race([...[defer(3)], ${jobs}])`),
    "race in a spread": body(`race([...[${jobs}], defer(3)])`),
    "race and a block": body("race([({ { setRef(count, 1) }; 1 }), 2])"),
    "all in parentheses": body(`all(([${jobs}]), { concurrency: 2 })`),
    "all after a spread": body(
      `all([...[defer(3)], ${jobs}], { concurrency: 2 })`,
    ),
    "all of a record in parentheses": body(
      "all(({ a: setRef(count, 1), b: 2 }), { concurrency: 2 })",
    ),
    "all and a block": body(
      "all([({ { setRef(count, 1) } }), 2], { concurrency: 2 })",
    ),
  }, true);
  assertAnswers({
    "race in parentheses": body("race(([S.read(), S.read()]))"),
    "all in parentheses": body("all(([S.read(), S.read()]))"),
    "all of a record in parentheses": body(
      "all(({ a: S.read(), b: S.read() }))",
    ),
  }, false);
});

Deno.test("a Ref write stays legal when the code owns the Ref or does not run", () => {
  assertAnswers({
    "a function that makes its Ref": retried("{ assignOwn(count); S.read() }"),
    "a Ref of the attempt in a function": retried(
      "{ const own = makeRef(0); assign(own); S.read() }",
    ),
    "a stored function that no code calls": retried(
      "{ const w = () ~> setRef(count, 9); const _keep = w; S.read() }",
    ),
    "an unused sink": retried(
      "{ const _s = sinkForEach((_x: Int) ~> setRef(count, 1)); S.read() }",
    ),
    "an atomic update beside itself": body(
      "all([updateRef(count, (n) => n + 1), updateRef(count, (n) => n + 1)], { concurrency: 2 })",
    ),
    "a Ref of each branch": body(
      "all([{ const own = makeRef(0); setRef(own, 1) }, { const own = makeRef(0); assign(own) }], { concurrency: 2 })",
    ),
    "a Ref of each item": body(
      "map(xs, (x) ~> { const own = makeRef(0); setRef(own, x); getRef(own) }, { concurrency: 2 })",
    ),
    "jobs in sequence": body("all([setRef(count, 1), setRef(count, 2)])"),
    "a concurrency of one": body(
      "all([setRef(count, 1), setRef(count, 2)], { concurrency: 1 })",
    ),
  }, false);
});

Deno.test("a readonly method of a source layer cannot write a captured Ref", () => {
  assertAnswers({
    "in the method": meter("(): Int ~> { setRef(cell, 1); getRef(cell) }"),
    "in a named method": meter("assignCell"),
    "through a function": meter("(): Int ~> { assign(cell); 1 }"),
  }, true);
  assertAnswers({
    "its own Ref": meter(
      "(): Int ~> { const own = makeRef(1); setRef(own, 2); getRef(cell) }",
    ),
  }, false);
});

Deno.test("an idempotent method of a source layer cannot fail after an idempotent success", () => {
  assertAnswers({
    "a later call that can fail": vault(
      "(n: Int) ~> { const saved = S.save(n); saved + S.read() }",
    ),
    "a later failure of the method": vault(
      '(n: Int) ~> { const saved = S.save(n); if (saved > 1) { fail(Boom({ message: "x" })) } else { saved } }',
    ),
    "a named method": vault("saveThenRead"),
    "a method that wraps a function": vault("(n: Int) ~> saveThenRead(n)"),
    "a write in a loop": vault(
      "(n: Int) ~> { map([n, 2], (x) ~> S.save(x)); n }",
    ),
    "a finalizer after a failure": vault(
      "(_n: Int) ~> try { S.read() } finally { S.put(1) }",
    ),
  }, true);
  assertAnswers({
    "one call": vault("(n: Int) ~> S.save(n)"),
    "a retry of one call": vault(
      "(n: Int) ~> retry(S.save(n), { times: 1 })",
    ),
    "the work that can fail before the call": vault(
      "(n: Int) ~> { const seen = S.read(); S.put(n); seen }",
    ),
    "a handled failure": vault(
      "(n: Int) ~> { const saved = S.save(n); try { saved + S.read() } catch { Boom(_e) => saved } }",
    ),
    "a readonly call before a failure": vault(
      "(_n: Int) ~> { S.read(); S.read() }",
    ),
  }, false);
});

Deno.test("a changed body of an imported function changes the answer of an unchanged importer", () => {
  const store = (helper: string) =>
    `export type Int = int
export error Boom = {}
export service Store {
  idempotent save(n: Int): void
  readonly read(): Int fails Boom
}
export const step = (count: Ref<Int>): Int fails Boom with Store.save | Store.read ~> {
${helper}
}
`;
  const safe = store("  const n = Store.read()\n  Store.save(n)\n  n");
  const program = Program("");
  function answer(source: string): readonly string[] {
    const revision = program.update({
      set: {
        "effektive.json": "{}",
        "store.eff": source,
        "app.eff": `import { Boom, Int, step, Store } from "./store.eff"
export const app = (count: Ref<Int>): Int fails Boom with Store.save | Store.read ~>
  retry(step(count), { times: 1 })
`,
      },
    });
    assert(revision.ok);
    return revision.value.diagnostics.map((d) =>
      `${d.span.source} ${d.message.split(";")[0]}`
    );
  }
  assertEquals(answer(safe), []);
  assertEquals(answer(store("  Store.save(1)\n  Store.read()")), [
    "app.eff `retry` can repeat Store.save after it succeeds, because the attempt can still fail",
  ]);
  assertEquals(answer(safe), []);
  assertEquals(
    answer(store("  updateRef(count, (n) => n + 1)\n  Store.read()")),
    ["app.eff `retry` cannot write an outer `Ref`"],
  );
});
