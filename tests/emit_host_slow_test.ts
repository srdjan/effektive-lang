// Slow tests of the emitter: host checks. Each test
// copies a fixture project to a temporary directory, builds there, and runs
// `deno check`, `deno fmt`, or `deno run` on the result. Nothing is written
// under fixtures/.

import { assert, assertEquals } from "@std/assert";
import { checkProject } from "../src/core/frontend.ts";
import { assertValidProject, copyDirectory, FIXTURES } from "./helpers.ts";
import { deno, runScript } from "./process_helpers.ts";
import {
  build,
  buildProject,
  type Built,
  check,
  fileHost,
  withTemporary,
} from "./emit_slow_helpers.ts";

// ------------------------------------------------------------------ host boundary (A6b)

Deno.test("Sink transduction replays chunks, repeats with fresh state, and preserves terminal semantics", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/sinks/", FIXTURES), dir);
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    const checked = checkProject(fileHost, dir, ["main.eff"]);
    assert(checked.ok);
    assertValidProject(checked.value);
    build(dir, ["main.eff"]);
    const formatted = await deno(dir, [
      "fmt",
      "--check",
      "main.ts",
      "contracts.ts",
    ]);
    assertEquals(formatted.code, 0, formatted.stderr);
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Sink, Stream } from "effect";
import { batches, inline, first, broad, discardForeign, makePairs, withSink } from "./main.ts";
const outputs: Array<Array<ReadonlyArray<number>>> = [];
for (const size of [1, 2, 3, 10]) {
  const source = Stream.fromArray([1, 2, 3, 4, 5]).pipe(Stream.rechunk(size));
  const saved = batches(source);
  for (let run = 0; run < 2; run++) outputs.push(await Effect.runPromise(Stream.runCollect(saved)));
}
const exact = await Effect.runPromise(Stream.runCollect(inline(Stream.make(1, 2, 3, 4))));
const empty = await Effect.runPromise(Stream.runCollect(inline(Stream.empty)));
const terminal = await Effect.runPromise(first(Stream.make(1, 2, 3, 4)));
const wider = await Effect.runPromise(Stream.runCollect(broad(Stream.make("a", "b"), Sink.take<string | number>(2))));
const foreign = await Effect.runPromise(discardForeign(Stream.make(1, 2), Sink.succeed("ok", ["rest"])));
const made = await Effect.runPromise(Stream.runCollect(withSink(Stream.make(1, 2, 3), makePairs())));
const trace: string[] = [];
const chunked = Stream.fromPull(Effect.sync(() => {
  let index = 0;
  return Effect.suspend(() => { trace.push("pull:" + index); return index++ === 0 ? Effect.succeed([1, 2, 3, 4, 5] as const) : Cause.done(); });
}));
await Effect.runPromise(Stream.runForEach(batches(chunked), (batch) => Effect.sync(() => { trace.push("batch:" + batch.join(",")); })));
let zeroPulls = 0;
const unpulled = Stream.unfold(0, (n) => Effect.sync(() => { zeroPulls++; return [n, n + 1] as const; }));
const zero = await Effect.runPromise(Stream.runCollect(withSink(unpulled, Sink.succeed([42])).pipe(Stream.take(3))));
console.log(JSON.stringify({ outputs, exact, empty, terminal, wider, foreign, made, trace, zeroPulls, zero }));
`,
    );
    assertEquals(result, {
      outputs: Array.from({ length: 8 }, () => [[1, 2], [3, 4], [5]]),
      exact: [[1, 2], [3, 4], []],
      empty: [[]],
      terminal: [1, 2],
      wider: [["a", "b"], []],
      foreign: "ok",
      made: [[1, 2], [3]],
      trace: ["pull:0", "batch:1,2", "batch:3,4", "pull:1", "batch:5"],
      zeroPulls: 0,
      zero: [[42], [42], [42]],
    });
  });
});

Deno.test("Sink construction effects stay separate from consumption services and failures", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/sinks/", FIXTURES), dir);
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    build(dir, ["main.eff"]);
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer, Option, Sink, Stream } from "effect";
import { Add, Factory, Pull, SourceStop, SinkStop, BuildStop } from "./contracts.ts";
import { fromFactory } from "./main.ts";
const events: string[] = [];
const factory = Layer.succeed(Factory)({
  source: () => Effect.sync(() => { events.push("source"); return Stream.unfold(0, (n) => Pull.use((pull) => pull.next(n)).pipe(Effect.map(Option.getOrUndefined))); }),
  sink: () => Effect.sync(() => { events.push("sink"); return Sink.foldUntil(() => 0, 2, (sum: number, n: number) => Add.use((add) => add.add(sum, n))); }),
});
const stream: Stream.Stream<number, SourceStop | SinkStop, Pull | Add> = await Effect.runPromise(fromFactory().pipe(Effect.provide(factory)));
const atConstruction = [...events];
const consume = (sourceFail: boolean, sinkFail: boolean) => {
  const seen: number[] = [];
  const job = Stream.runForEach(stream, (value) => Effect.sync(() => { seen.push(value); })).pipe(
    Effect.provideService(Pull, { next: (state) => Effect.sync(() => { events.push("pull:" + state); }).pipe(Effect.andThen(sourceFail && state === 3 ? Effect.fail(new SourceStop({})) : Effect.succeed(state < 4 ? Option.some([state + 1, state + 1] as const) : Option.none()))) }),
    Effect.provideService(Add, { add: (sum, n) => Effect.sync(() => { events.push("add:" + n); }).pipe(Effect.andThen(sinkFail && n === 3 ? Effect.fail(new SinkStop({})) : Effect.succeed(sum + n))) }),
  );
  return Effect.exit(job).pipe(Effect.map((exit) => ({ seen, tag: Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))?._tag : "Success" })));
};
const sinkFailure = await Effect.runPromise(consume(false, true));
const sourceFailure = await Effect.runPromise(consume(true, false));
const success = await Effect.runPromise(consume(false, false));
const failed = await Effect.runPromiseExit(fromFactory().pipe(Effect.provideService(Factory, {
  source: () => Effect.fail(new BuildStop({})),
  sink: () => Effect.sync(() => { throw new Error("sink constructed after failed source"); }),
})));
console.log(JSON.stringify({ atConstruction, sinkFailure, sourceFailure, success, buildFailure: Exit.isFailure(failed) && Cause.hasFails(failed.cause) }));
`,
    );
    assertEquals(result, {
      atConstruction: ["source", "sink"],
      sinkFailure: { seen: [3], tag: "contracts#SinkStop" },
      sourceFailure: { seen: [3, 3], tag: "contracts#SourceStop" },
      success: { seen: [3, 7, 0], tag: "Success" },
      buildFailure: true,
    });
  });
});

Deno.test("Sink transduction retains consumption scopes and closes pending pulls on interruption", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/sinks/", FIXTURES), dir);
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    build(dir, ["main.eff"]);
    const result = await runScript(
      dir,
      `
import { Cause, Deferred, Effect, Exit, Fiber, Scope, Sink, Stream } from "effect";
import { batches, withSink } from "./main.ts";
const events: string[] = [];
let index = 0;
const tracked = Sink.fromTransform<number, number[], never, never, number>((upstream, scope) => Effect.gen(function* () {
  const current = ++index;
  events.push("start:" + current);
  yield* Scope.addFinalizer(scope, Effect.yieldNow.pipe(Effect.andThen(Effect.sync(() => { events.push("release:" + current); }))));
  return yield* Sink.take<number>(2).transform(upstream, scope);
}));
await Effect.runPromise(Stream.runForEach(withSink(Stream.make(1, 2, 3), tracked), (value) => Effect.sync(() => { events.push("batch:" + value.join(",")); })));
const normal = [...events];
events.length = 0;
const failure = await Effect.runPromiseExit(Stream.runForEach(withSink(Stream.make(1, 2, 3), tracked), () => Effect.fail("consumer-stop")));
const consumerReleased = events.includes("release:3") && Exit.isFailure(failure);
events.length = 0;
const entered = Deferred.makeUnsafe<void>();
const pending = Stream.unfold(0, (state): Effect.Effect<readonly [number, number]> => state === 0 ? Effect.succeed([1, 1] as const) : Effect.acquireUseRelease(
  Deferred.succeed(entered, undefined), () => Effect.never,
  () => Effect.yieldNow.pipe(Effect.andThen(Effect.sync(() => { events.push("source-release"); }))),
));
await Effect.runPromise(Effect.gen(function* () {
  const child = yield* Effect.forkChild(Stream.runDrain(withSink(pending, tracked)));
  yield* Deferred.await(entered);
  yield* Fiber.interrupt(child);
}));
const interrupted = [...events].sort();
const seen: Array<ReadonlyArray<number>> = [];
const defect = await Effect.runPromiseExit(Stream.runForEach(batches(Stream.concat(Stream.make(1, 2, 3), Stream.fromEffect(Effect.die("source-defect")))), (value) => Effect.sync(() => { seen.push(value); })));
console.log(JSON.stringify({ normal, consumerReleased, interrupted, seen, defect: Exit.isFailure(defect) && Cause.hasDies(defect.cause) }));
`,
    );
    assertEquals(result, {
      normal: [
        "start:1",
        "batch:1,2",
        "start:2",
        "batch:3",
        "release:2",
        "release:1",
      ],
      consumerReleased: true,
      interrupted: ["release:4", "source-release", "start:4"],
      seen: [[1, 2]],
      defect: true,
    });
  });
});

Deno.test("Sink host layers retain leftover types across the host boundary", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/sinks/", FIXTURES), dir);
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    build(dir, ["host-main.eff"]);
    const result = await runScript(
      dir,
      `
import { Effect, Stream } from "effect";
import { make } from "./host-main.ts";
import { Add, Pull } from "./contracts.ts";
import { FactoryLive } from "./host.ts";
const source = await Effect.runPromise(make().pipe(Effect.provide(FactoryLive)));
const values = await Effect.runPromise(Stream.runCollect(source).pipe(
  Effect.provideService(Add, { add: (sum, n) => Effect.succeed(sum + n) }),
  Effect.provideService(Pull, { next: () => Effect.die("unexpected pull service") }),
));
console.log(JSON.stringify(values));
`,
    );
    assertEquals(result, [3, 3]);
    Deno.writeTextFileSync(
      `${dir}/host.ts`,
      `
import { Effect, Layer, Sink, Stream } from "effect";
import { Factory } from "./contracts.ts";
export const FactoryLive = Layer.succeed(Factory)({
  source: () => Effect.succeed(Stream.make(1)),
  sink: () => Effect.succeed(Sink.succeed(1, ["wrong leftover"])),
});
`,
    );
    const wrong = await deno(dir, ["check", "run.ts"]);
    assert(
      wrong.code !== 0 && wrong.stderr.includes("string") &&
        wrong.stderr.includes("number"),
      wrong.stderr,
    );
  });
});

Deno.test("a match throws for a value outside its type: pure, effect, and stream callback", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/unmatched/", FIXTURES), dir);
    build(dir, ["main.eff"]);
    await check(dir, ["main.ts"]);
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer, Stream } from "effect";
import * as M from "./main.ts";

const circle = M.Circle.make({ radius: "r" });
const square = M.Square.make({ side: "s" });
const outside = {
  shape: { _tag: "main#Other" },
  status: "refunded",
  figure: { kind: "triangle" },
};
const thrown = (run: () => unknown): string => {
  try {
    run();
    return "no throw";
  } catch (e) {
    return e instanceof TypeError ? e.message : String(e);
  }
};
const NamesLive = Layer.succeed(M.Names)({ label: () => Effect.succeed("n") });
const dies = (exit: Exit.Exit<unknown, unknown>): string =>
  Exit.isFailure(exit) && Cause.hasDies(exit.cause) && !Cause.hasFails(exit.cause)
    ? (Cause.squash(exit.cause) as Error).message
    : "no defect";
const effectExit = (job: Effect.Effect<unknown, never, M.Names>) =>
  Effect.runPromiseExit(job.pipe(Effect.provide(NamesLive)));
const streamExit = <A>(stream: Stream.Stream<A>) =>
  Effect.runPromiseExit(Stream.runCollect(stream));

console.log(JSON.stringify({
  pure: [
    thrown(() => M.shapePure(outside.shape as never)),
    thrown(() => M.statusPure(outside.status as never)),
    thrown(() => M.figurePure(outside.figure as never)),
  ],
  effect: [
    dies(await effectExit(M.shapeEffect(outside.shape as never))),
    dies(await effectExit(M.statusEffect(outside.status as never))),
    dies(await effectExit(M.figureEffect(outside.figure as never))),
  ],
  stream: [
    dies(await streamExit(M.shapeStream(Stream.make(outside.shape as never)))),
    dies(await streamExit(M.statusStream(Stream.make(outside.status as never)))),
    dies(await streamExit(M.figureStream(Stream.make(outside.figure as never)))),
  ],
  valid: {
    pure: [
      M.shapePure(circle), M.shapePure(square),
      M.statusPure("pending"), M.statusPure("paid"),
      M.figurePure({ kind: "circle", radius: "r" }),
      M.figurePure({ kind: "square", side: "s" }),
    ],
    effect: await Effect.runPromise(
      Effect.all([M.shapeEffect(circle), M.shapeEffect(square), M.statusEffect("pending")])
        .pipe(Effect.provide(NamesLive)),
    ),
    stream: Array.from(await Effect.runPromise(Stream.runCollect(M.shapeStream(Stream.make(circle, square))))),
  },
  wild: [M.shapeWild(circle), M.shapeWild(outside.shape as never)],
}));
`,
    );
    const m = "a match received a value outside its type";
    assertEquals(result, {
      pure: [m, m, m],
      effect: [m, m, m],
      stream: [m, m, m],
      valid: {
        pure: ["r", "s", "p", "q", "r", "s"],
        effect: ["n", "s", "n"],
        stream: ["r", "s"],
      },
      wild: ["r", "other"],
    });
  });
});

// ------------------------------------------------------------------ host checks (HB4)

const HOST_CHECKS_ENTRIES = ["main.eff"];

const HOST_CHECKS_SCRIPT = `
import { Cause, Effect, Exit, Layer, Option, Stream } from "effect";
import * as C from "./contracts.ts";
import * as M from "./main.ts";
import { AuthLive, RowsLive } from "./host.ts";

const ClockLive = Layer.succeed(C.Clock)({ now: () => Effect.succeed(7) });
const HostLive = Layer.mergeAll(Layer.provide(RowsLive, ClockLive), AuthLive, ClockLive);
type Host = Layer.Success<typeof HostLive>;
const exitOf = <A, E>(job: Effect.Effect<A, E, Host>) =>
  Effect.runPromiseExit(job.pipe(Effect.provide(HostLive)));
const value = async <A, E>(job: Effect.Effect<A, E, Host>): Promise<A> => {
  const exit = await exitOf(job);
  if (Exit.isFailure(exit)) throw new Error(Cause.pretty(exit.cause));
  return exit.value;
};
const defect = async <A, E>(job: Effect.Effect<A, E, Host>): Promise<string> => {
  const exit = await exitOf(job);
  return Exit.isFailure(exit) && Cause.hasDies(exit.cause) && !Cause.hasFails(exit.cause)
    ? (Cause.squash(exit.cause) as Error).message
    : "no defect";
};
const streamValue = <A, E>(job: Effect.Effect<Stream.Stream<A, E, C.Clock>, E, Host>) =>
  job.pipe(Effect.flatMap((stream) => Effect.all([Stream.runCollect(stream), Stream.runCollect(Stream.chunks(stream))])));
`;

function buildHostChecks(dir: string): Built {
  copyDirectory(new URL("emit/host-checks/", FIXTURES), dir);
  return buildProject(dir, HOST_CHECKS_ENTRIES);
}

Deno.test("a host check accepts a data value with a missing optional prototype-named field", async () => {
  await withTemporary(async (dir) => {
    const files: Record<string, string> = {
      "effektive.json": "{}",
      "contracts.eff": [
        "export type Text = string",
        "export tagged type Tok = { label: Text, toString?: Text }",
        "export tagged type Other = { label: Text }",
        "export type Records = Tok | Other",
        "export service Auth { token(): Tok }",
        "",
      ].join("\n"),
      "main.eff": [
        'import { Tok, Auth } from "./contracts.eff"',
        "export const token = (): Tok with Auth.token ~> Auth.token()",
        "",
      ].join("\n"),
      "h.ts": [
        'import { Effect, Layer } from "effect";',
        'import { Auth, Tok } from "./contracts.ts";',
        "// `make` reads the missing `toString` through the prototype chain.",
        'const input = Object.assign(Object.create(null), { label: "a" });',
        "export const AuthLive = Layer.succeed(Auth)({",
        "  token: () => Effect.succeed(Tok.make(input)),",
        "});",
        "",
      ].join("\n"),
    };
    for (const [path, text] of Object.entries(files)) {
      Deno.writeTextFileSync(`${dir}/${path}`, text);
    }
    build(dir, ["main.eff"]);
    const result = await runScript(
      dir,
      `
import { Effect } from "effect";
import { token } from "./main.ts";
import { AuthLive } from "./h.ts";
console.log(JSON.stringify(await Effect.runPromise(token().pipe(Effect.provide(AuthLive)))));
`,
    );
    assertEquals(result, { _tag: "contracts#Tok", label: "a" });
  });
});

Deno.test("a checked service call passes correct values, keeps stream chunks, and checks all data methods and errors", async () => {
  await withTemporary(async (dir) => {
    const built = buildHostChecks(dir);
    assertEquals([...built.paths].sort(), [
      "contracts.ts",
      "main.ts",
    ]);
    await check(dir, ["main.ts", "contracts.ts", "host.ts"]);
    const main = built.emitted.get("main")?.text ?? "";
    assert(!main.includes("Layer.mergeAll("), main);
    assert(
      main.includes('const Rows$get = $hostCheck(Entry, "Rows.get");'),
      main,
    );
    assert(
      main.includes(
        'const Rows$get$error = $hostCheck($checkedError(Boom), "Rows.get error");',
      ),
      main,
    );
    assert(
      main.includes('const Rows$total = $hostCheck(Count, "Rows.total");'),
      main,
    );
    assert(
      main.includes('const Pings$ping = $hostCheck(Text, "Pings.ping");'),
      main,
    );
    assert(
      main.includes("Effect.map(Rows.use(($s) => $s.list()), Rows$list)"),
      main,
    );
    assert(
      main.includes(
        "Effect.map(Rows.use(($s) => $s.watch()), Stream.map(Rows$watch))",
      ),
      main,
    );
    assert(main.includes("Rows.use(($s) => $s.total())"), main);
    const result = await runScript(
      dir,
      HOST_CHECKS_SCRIPT + `
const boom = await exitOf(M.get("boom"));
const [items, chunks] = await value(streamValue(M.watch()));
console.log(JSON.stringify({
  get: await value(M.get("k")),
  find: await value(M.find("f")),
  list: await value(M.list()),
  summary: await value(M.summary()),
  items,
  chunks: chunks.length,
  total: await value(M.total()),
  ping: await value(M.ping()),
  token: await value(M.token()),
  boomFails: Exit.isFailure(boom) && Cause.hasFails(boom.cause) && !Cause.hasDies(boom.cause),
}));
`,
    );
    assertEquals(result, {
      get: { _tag: "contracts#Row", id: "k1" },
      find: {
        _id: "Option",
        _tag: "Some",
        value: { _tag: "contracts#Row", id: "f" },
      },
      list: [{ _tag: "contracts#Row", id: "r" }, {
        _tag: "contracts#Gap",
        id: "g",
      }],
      summary: { count: 2, first: { _tag: "contracts#Row", id: "first" } },
      items: [
        { _tag: "contracts#Row", id: "s1" },
        { _tag: "contracts#Gap", id: "s2" },
        { _tag: "contracts#Row", id: "s3" },
      ],
      chunks: 1,
      total: 7,
      ping: "pong",
      token: { _tag: "contracts#Token", id: "t" },
      boomFails: true,
    });
  });
});

Deno.test("a wrong tag through a cast dies on each checked method and names the method and the issue path", async () => {
  await withTemporary(async (dir) => {
    buildHostChecks(dir);
    Deno.copyFileSync(`${dir}/host-wrong.ts`, `${dir}/host.ts`);
    await check(dir, ["main.ts", "contracts.ts", "host.ts"]);
    const result = await runScript(
      dir,
      HOST_CHECKS_SCRIPT + `
console.log(JSON.stringify({
  get: await defect(M.get("k")),
  find: await defect(M.find("f")),
  list: await defect(M.list()),
  watch: await defect(streamValue(M.watch())),
  summary: await defect(M.summary()),
  total: await defect(M.total()),
  ping: await value(M.ping()),
  token: await defect(M.token()),
}));
`,
    );
    assert(typeof result === "object" && result !== null);
    const found = result as Record<string, unknown>;
    const message = (method: string, path: string) => {
      const text = found[method];
      assert(typeof text === "string", `${method}: ${JSON.stringify(text)}`);
      assert(
        text.startsWith(
          `host value of Rows.${method} does not match its type: `,
        ),
        text,
      );
      assert(!text.includes("\n"), text);
      assert(path === "" || text.includes(path), `${method}: ${text}`);
    };
    message("get", "");
    message("find", "");
    message("list", "at [1]");
    message("watch", "");
    message("summary", 'at ["first"]');
    // Primitive and integer data results are checked at the host boundary too.
    message("total", "");
    assertEquals(found.ping, "pong");
    // A data type of a contracts module has a schema, so the result of Auth.token is checked too.
    const token = found.token;
    assert(typeof token === "string", JSON.stringify(token));
    assert(
      token.startsWith("host value of Auth.token does not match its type: "),
      token,
    );
  });
});

Deno.test("a service call checks the result of any layer that Effect.provide supplies", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/contracts.eff`,
      [
        "export type Text = string",
        "export tagged type Row = { id: Text }",
        "export tagged type Gap = { id: Text }",
        "export type Entry = Row | Gap",
        "export service Rows { get(key: Text): Entry }",
        "",
      ].join("\n"),
    );
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      [
        'import { Text, Entry, Rows } from "./contracts.eff"',
        "export const get = (key: Text): Entry with Rows.get ~> Rows.get(key)",
        "",
      ].join("\n"),
    );
    build(dir, ["main.eff"]);
    await check(dir, ["main.ts", "contracts.ts"]);
    const result = await runScript(
      dir,
      `
import { Effect, Layer } from "effect";
import * as C from "./contracts.ts";
import * as M from "./main.ts";

const wrongLayer = Layer.succeed(C.Rows)({
  get: () => Effect.succeed({ _tag: "contracts#Nope", id: "x" } as never),
});
const rightLayer = Layer.succeed(C.Rows)({
  get: (key) => Effect.succeed(C.Row.make({ id: key })),
});
const right = await Effect.runPromise(M.get("k").pipe(Effect.provide(rightLayer)));
const wrong = await Effect.runPromise(
  M.get("k").pipe(
    Effect.provide(wrongLayer),
    Effect.catchDefect((defect) => Effect.succeed((defect as Error).message)),
  ),
);
console.log(JSON.stringify({ right, wrong }));
`,
    );
    assertEquals(result, {
      right: { _tag: "contracts#Row", id: "k" },
      wrong:
        'host value of Rows.get does not match its type: Expected { readonly "_tag": "contracts#Row", ... } | { readonly "_tag": "contracts#Gap", ... }',
    });
  });
});

Deno.test("a service call checks typed fails errors and freezes host-provided data against aliasing", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/contracts.eff`,
      [
        "export type Text = string",
        "export type Count = int",
        "export error Denied = { reason: Text }",
        "export error Missing = { key: Text }",
        "export type Box = { items: Count[], note: Option<{ label: Text }> }",
        "export service Store {",
        "  load(): Box fails Denied",
        "  both(): Text fails Denied | Missing",
        "  ping(): Text",
        "}",
        "",
      ].join("\n"),
    );
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      [
        'import { Text, Count, Denied, Missing, Box, Store } from "./contracts.eff"',
        "export const readBoth = (): Text fails Denied | Missing with Store.both ~> Store.both()",
        "export const readAfterHost = (): { first: Count, second: Text } fails Denied with Store.load | Store.ping ~> {",
        "  const box = Store.load()",
        "  const tag = Store.ping()",
        "  const first = match at(box.items, 0) {",
        "    Some(head) => head,",
        "    None => 0",
        "  }",
        "  const note = match box.note {",
        "    Some(n) => n.label,",
        "    None => tag",
        "  }",
        "  { first: first, second: note }",
        "}",
        "const readItems = (items: Count[]): { count: Count, head: Count } => {",
        "  const n = len(items)",
        "  match at(items, 0) {",
        "    Some(first) => { count: Count(n), head: first },",
        "    None => { count: Count(n), head: 0 }",
        "  }",
        "}",
        "export const inspect = (items): { count: Count, head: Count } fails SchemaError with Store.ping ~> {",
        "  const _tag = Store.ping()",
        "  readItems(items)",
        "}",
        "",
      ].join("\n"),
    );
    build(dir, ["main.eff"]);
    await check(dir, ["main.ts", "contracts.ts"]);
    const result = await runScript(
      dir,
      `
import { Cause, Effect, Exit, Layer, Option } from "effect";
import * as C from "./contracts.ts";
import * as M from "./main.ts";

const sharedItems = [10, 20];
const sharedNote = { label: "original" };
const sharedBox = { items: sharedItems, note: Option.some(sharedNote) };
const mutatingLayer = Layer.succeed(C.Store)({
  load: () => Effect.succeed(sharedBox),
  both: () => Effect.fail(new C.Missing({ key: "k" })),
  ping: () =>
    Effect.sync(() => {
      sharedItems.push(99);
      sharedItems[0] = -1;
      sharedNote.label = "tampered";
      return "ok";
    }),
});
const isolated = await Effect.runPromise(
  M.readAfterHost().pipe(Effect.provide(mutatingLayer)),
);

const badErrorLayer = Layer.succeed(C.Store)({
  load: () => Effect.fail({ _tag: "contracts#Wrong" } as never),
  both: () => Effect.fail({ _tag: "contracts#Wrong" } as never),
  ping: () => Effect.succeed("ok"),
});
const badErrorExit = await Effect.runPromiseExit(
  M.readAfterHost().pipe(Effect.provide(badErrorLayer)),
);
const badError =
  Exit.isFailure(badErrorExit) && Cause.hasDies(badErrorExit.cause)
    ? (Cause.squash(badErrorExit.cause) as Error).message
    : "no defect";
const badUnionExit = await Effect.runPromiseExit(
  M.readBoth().pipe(Effect.provide(badErrorLayer)),
);
const badUnionError =
  Exit.isFailure(badUnionExit) && Cause.hasDies(badUnionExit.cause)
    ? (Cause.squash(badUnionExit.cause) as Error).message
    : "no defect";
const goodUnionExit = await Effect.runPromiseExit(
  M.readBoth().pipe(Effect.provide(mutatingLayer)),
);
const goodUnionTag =
  Exit.isFailure(goodUnionExit) && Cause.hasFails(goodUnionExit.cause)
    ? (Cause.squash(goodUnionExit.cause) as { _tag: string })._tag
    : "no fail";

const badPingLayer = Layer.succeed(C.Store)({
  load: () => Effect.succeed({ items: [1], note: Option.none() }),
  both: () => Effect.succeed("ok"),
  ping: () => Effect.succeed(42 as never),
});
const badPingExit = await Effect.runPromiseExit(
  M.readAfterHost().pipe(Effect.provide(badPingLayer)),
);
const badPing =
  Exit.isFailure(badPingExit) && Cause.hasDies(badPingExit.cause)
    ? (Cause.squash(badPingExit.cause) as Error).message
    : "no defect";

const entryInput = [7, 8];
const entryMutatingLayer = Layer.succeed(C.Store)({
  load: () => Effect.succeed({ items: [1], note: Option.none() }),
  both: () => Effect.succeed("ok"),
  ping: () =>
    Effect.sync(() => {
      entryInput.push(999);
      entryInput[0] = -999;
      return "mutated";
    }),
});
const inspected = await Effect.runPromise(
  M.inspect(entryInput).pipe(Effect.provide(entryMutatingLayer)),
);

console.log(JSON.stringify({ isolated, badError, badUnionError, goodUnionTag, badPing, inspected }));
`,
    );
    assert(typeof result === "object" && result !== null);
    const out = result as Record<string, unknown>;
    assertEquals(out.isolated, { first: 10, second: "original" });
    assert(
      typeof out.badError === "string" &&
        out.badError.startsWith(
          "host value of Store.load error does not match its type: ",
        ),
      String(out.badError),
    );
    assert(
      typeof out.badUnionError === "string" &&
        out.badUnionError.startsWith(
          "host value of Store.both error does not match its type: ",
        ),
      String(out.badUnionError),
    );
    assertEquals(out.goodUnionTag, "contracts#Missing");
    assert(
      typeof out.badPing === "string" &&
        out.badPing.startsWith(
          "host value of Store.ping does not match its type: ",
        ),
      String(out.badPing),
    );
    assertEquals(out.inspected, { count: 2, head: 7 });
  });
});

Deno.test("the emitted host check modules are a fixed point of deno fmt", async () => {
  await withTemporary(async (dir) => {
    const built = buildHostChecks(dir);
    const run = await deno(dir, ["fmt", "--check", ...built.paths]);
    assertEquals(run.code, 0, `deno fmt --check failed:\n${run.stderr}`);
    assert(
      run.stderr.includes("Checked 2 files"),
      `deno fmt did not check both files:\n${run.stderr}`,
    );
  });
});
