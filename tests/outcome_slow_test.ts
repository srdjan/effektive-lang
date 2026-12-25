// Runtime behavior of outcome-aware cleanup. Each test compiles one
// module with independent validation, type-checks the emitted TypeScript under
// the strict target options, and runs it.

import { assertEquals } from "@std/assert";
import { compileAndRun } from "./target_helpers.ts";

// `race` accepts only `readonly` methods, so the recorder methods have that marker.
const SOURCE = `type Int = int
type Text = string
export error Stop = { n: Int }
type Outcome = { _tag: "Success", success: Int } | { _tag: "Failure", failure: Stop } | { _tag: "Defect", message: Text } | { _tag: "Interrupted" }
type Settled = { _tag: "Success", success: Int } | { _tag: "Defect", message: Text } | { _tag: "Interrupted" }
export service Log {
  readonly seen(tag: Text, n: Int): void
  readonly defect(message: Text): void
  next(): Int fails Stop
  boom(which: Int): Int
}
export service Files { open(): { read: () ~> Int } }
const report = (o: Outcome): void with Log.seen | Log.defect ~> match o {
  { _tag: "Success", ...s } => Log.seen("Success", s.success),
  { _tag: "Failure", ...f } => Log.seen("Failure", f.failure.n),
  { _tag: "Defect", ...d } => Log.defect(d.message),
  { _tag: "Interrupted" } => Log.seen("Interrupted", 0)
}
const settle = (o: Settled): void with Log.seen | Log.defect ~> match o {
  { _tag: "Success", ...s } => Log.seen("Success", s.success),
  { _tag: "Defect", ...d } => Log.defect(d.message),
  { _tag: "Interrupted" } => Log.seen("Interrupted", 0)
}
export const success = (): Int with Log.seen | Log.defect ~>
  try { 7 } finally (o) { settle(o) }
export const failure = (): Int fails Stop with Log.next | Log.seen | Log.defect ~>
  try { Log.next() } finally (o) { report(o) }
export const defect = (which: Int): Int with Log.boom | Log.seen | Log.defect ~>
  try { Log.boom(which) } finally (o) { settle(o) }
export const interrupted = (): Int fails TimeoutError with Log.seen | Log.defect ~>
  timeout(try { sleep(5s)
 1 } finally (o) { settle(o) }, 20ms)
export const raced = (): Int with Log.seen | Log.defect ~>
  race([try { sleep(5s)
 1 } finally (o) { settle(o) }, { sleep(30ms)
 2 }])
export const onlyFinally = (): Int with Log.seen ~>
  try { 5 } finally { Log.seen("plain", 1) }
export const handled = (): Int with Log.next | Log.seen | Log.defect ~>
  try { Log.next() } catch { Stop(e) => 0 } finally (o) { settle(o) }
export const afterCatch = (): Int with Log.next | Log.seen | Log.defect ~>
  try { Log.next() } catch { Stop(e) => e.n } finally (o) { settle(o) }
export const resource = (): Int fails Stop with Files.open | Log.next | Log.seen | Log.defect ~>
  using (f = Files.open()) { Log.next() } finally (o) { report(o) }
export const resourceOk = (): Int with Files.open | Log.seen | Log.defect ~>
  using (f = Files.open()) { f.read() } finally (o) { settle(o) }
export const callForm = (): Int with Files.open | Log.seen | Log.defect ~>
  using (f = Files.open()) { f.read() } finally (o) { settle(o) }
export const maskedBound = (): Int fails TimeoutError with Log.seen ~>
  timeout(try { sleep(5s)
 1 } finally (o) { sleep(30ms)
 Log.seen("finalized", 1) }, 10ms)
export const maskedPlain = (): Int fails TimeoutError with Log.seen ~>
  timeout(try { sleep(5s)
 1 } finally { sleep(30ms)
 Log.seen("finalized", 2) }, 10ms)
`;

const PRELUDE = `import { Effect, Layer } from "effect";
import * as M from "./main.ts";
const events: string[] = [];
const Live = Layer.mergeAll(
  Layer.succeed(M.Log)({
    seen: (tag, n) => Effect.sync(() => { events.push(tag + ":" + n); }),
    defect: (message) => Effect.sync(() => { events.push("Defect:" + message); }),
    next: () => Effect.fail(new M.Stop({ n: 9 })),
    boom: (which) => which === 0 ? Effect.die(new Error("kaput")) : Effect.die("plain"),
  }),
  Layer.succeed(M.Files)({
    open: () => Effect.succeed({ read: () => Effect.succeed(11) }),
  }),
);
const run = <A, E>(job: Effect.Effect<A, E, M.Log | M.Files>) =>
  Effect.runPromiseExit(job.pipe(Effect.provide(Live)));
const take = () => events.splice(0);
`;

Deno.test("each outcome member reaches the finalizer with its data", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const out: Record<string, unknown> = {};
await run(M.success()); out.success = take();
const failed = await run(M.failure()); out.failure = take();
out.failureExit = failed._tag;
await run(M.defect(0)); out.errorDefect = take();
const dead = await run(M.defect(1)); out.stringDefect = take();
out.defectExit = dead._tag;
const timedOut = await run(M.interrupted()); out.interrupted = take();
out.timeoutExit = timedOut._tag;
const winner = await run(M.raced()); out.raced = take();
out.winner = winner._tag === "Success" ? winner.value : null;
console.log(JSON.stringify(out));
`,
  );
  assertEquals(result, {
    success: ["Success:7"],
    failure: ["Failure:9"],
    failureExit: "Failure",
    errorDefect: ["Defect:kaput"],
    stringDefect: ["Defect:plain"],
    defectExit: "Failure",
    interrupted: ["Interrupted:0"],
    timeoutExit: "Failure",
    raced: ["Interrupted:0"],
    winner: 2,
  });
});

Deno.test("try with only finally runs the finalizer, and catch decides what the finalizer sees", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const out: Record<string, unknown> = {};
const only = await run(M.onlyFinally());
out.only = [only._tag === "Success" ? only.value : null, ...take()];
await run(M.handled()); out.handled = take();
const caught = await run(M.afterCatch());
out.afterCatch = [caught._tag === "Success" ? caught.value : null, ...take()];
console.log(JSON.stringify(out));
`,
  );
  assertEquals(result, {
    only: [5, "plain:1"],
    handled: ["Success:0"],
    afterCatch: [9, "Success:9"],
  });
});

Deno.test("using finalizers see the outcome of the use block", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const out: Record<string, unknown> = {};
await run(M.resource()); out.failure = take();
await run(M.resourceOk()); out.success = take();
await run(M.callForm()); out.callForm = take();
console.log(JSON.stringify(out));
`,
  );
  assertEquals(result, {
    failure: ["Failure:9"],
    success: ["Success:11"],
    callForm: ["Success:11"],
  });
});

Deno.test("the finalizer is not interrupted, with and without an outcome binding", async () => {
  const result = await compileAndRun(
    SOURCE,
    `${PRELUDE}
const out: Record<string, unknown> = {};
for (const name of ["maskedBound", "maskedPlain"] as const) {
  const exit = await run(M[name]());
  // Wait past the finalizer sleep, in case timeout does not await the finalizer.
  await new Promise((resolve) => setTimeout(resolve, 100));
  out[name] = { exit: exit._tag, events: take() };
}
console.log(JSON.stringify(out));
`,
  );
  assertEquals(result, {
    maskedBound: { exit: "Failure", events: ["finalized:1"] },
    maskedPlain: { exit: "Failure", events: ["finalized:2"] },
  });
});
