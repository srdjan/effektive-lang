// @light-fp adapter
// The entry module of the end-to-end scenarios. Arguments: the mode (`publish`
// or `contract`), the store (`twin` or `sqlite`), and a fault plan as JSON for
// the twin, for example `{"failCall":2}`. `publish` runs the publish workflow
// on one stored draft. `contract` runs a fixed key-value sequence. Each twin
// prints one JSON line with its event log, and the last line is the result. A
// failed workflow exits with code 1.
import { Cause, Effect, Option } from "effect";
import { Key, type KeyValue, Payload } from "./platform.ts";
import { publishArticle } from "./publisher.ts";
import { makeRunner } from "./runner.ts";
import { makeSqlitePlatform } from "./sqlite.ts";
import {
  errorName,
  type FaultPlan,
  makeClockTwin,
  makePlatformTwin,
} from "./twins.ts";

const [mode = "publish", store = "twin", planText = "{}"] = Deno.args;
const plan = JSON.parse(planText) as FaultPlan;
const key = Key.make("articles/welcome");
const draft = Payload.make(JSON.stringify({
  kind: "draft",
  id: "welcome",
  revision: 0,
  title: "Portable publishing",
  body: "One source workflow",
}));

const twin = makePlatformTwin(plan);
const sqlite = makeSqlitePlatform("publisher.sqlite");
const backend = store === "sqlite" ? sqlite : twin;
const withStore = <A, E>(use: (kv: KeyValue) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.scoped(Effect.flatMap(backend.backend.acquire, use)),
  );
const print = (line: unknown) => console.log(JSON.stringify(line));
const printTwins = (...logs: readonly [string, readonly unknown[]][]) => {
  for (const [name, events] of logs) print({ twin: name, events });
};

if (mode === "contract") {
  const ordinals = new Map<string, string>();
  const version = (value: string): string => {
    const known = ordinals.get(value) ?? `v${ordinals.size + 1}`;
    ordinals.set(value, known);
    return known;
  };
  // The canonical call log is the same for each store: the operation, the key,
  // and the outcome with each version as its ordinal. It records what the
  // store returns, so the SQLite store has a log of the same form as the twin.
  const calls: string[] = [];
  const logged = <A>(
    label: string,
    effect: Effect.Effect<A, unknown>,
    show: (value: A) => string,
  ) =>
    effect.pipe(
      Effect.tap((value) =>
        Effect.sync(() => calls.push(`${label}: ${show(value)}`))
      ),
      Effect.tapError((error) =>
        Effect.sync(() => calls.push(`${label}: ${errorName(error)}`))
      ),
    );
  const observed = await withStore((store) =>
    Effect.gen(function* () {
      const kv: KeyValue = {
        get: (k) =>
          logged(
            `get ${k}`,
            store.get(k),
            (found) =>
              Option.isSome(found)
                ? `found@${version(found.value.version)}`
                : "absent",
          ),
        set: (k, payload, expected) =>
          logged(`set ${k}`, store.set(k, payload, expected), (v) =>
            `wrote@${version(v)}`),
      };
      const observe = <A>(
        label: string,
        effect: Effect.Effect<A, unknown>,
        show: (value: A) => string,
      ) =>
        Effect.match(effect, {
          onSuccess: (value) =>
            `${label}: ${show(value)}`,
          onFailure: (error) =>
            `${label}: ${errorName(error)}`,
        });
      const shown = (
        found: Option.Option<{ payload: string; version: string }>,
      ) =>
        Option.isSome(found)
          ? `${found.value.payload}@${version(found.value.version)}`
          : "absent";
      const one = Payload.make("one");
      const created = yield* kv.set(key, one, Option.none());
      return [
        yield* observe("get absent", kv.get(Key.make("absent")), shown),
        `create: ${version(created)}`,
        yield* observe(
          "create again",
          kv.set(key, Payload.make("again"), Option.none()),
          version,
        ),
        yield* observe(
          "update",
          kv.set(key, Payload.make("two"), Option.some(created)),
          version,
        ),
        yield* observe(
          "update with stale version",
          kv.set(key, Payload.make("stale"), Option.some(created)),
          version,
        ),
        yield* observe("get", kv.get(key), shown),
        yield* observe(
          "empty key",
          kv.set(Key.make(""), one, Option.none()),
          version,
        ),
        yield* observe(
          "malformed payload",
          kv.set(Key.make("other"), Payload.make("\ud800"), Option.none()),
          version,
        ),
      ];
    })
  );
  if (store === "twin") printTwins(["platform", twin.events]);
  print({ result: "contract", store: "key-value", observed, calls });
} else {
  const clock = makeClockTwin(1700000000000);
  const runner = makeRunner({
    platformLayer: backend.layer,
    nowMillis: clock.nowMillis,
  });
  // The twin seeds and reads without a call event, so the fault plan counts only calls of the application.
  const seed = () =>
    store === "sqlite"
      ? withStore((kv) => kv.set(key, draft, Option.none()))
      : Effect.runPromise(twin.seed(key, draft));
  const read = () =>
    store === "sqlite"
      ? withStore((kv) => kv.get(key))
      : Effect.runPromise(twin.stored(key));
  await seed();
  const exit = await runner.runExit(publishArticle("welcome"));
  const stored = await read();
  const committed = Option.match(stored, {
    onNone: () => null,
    onSome: (entry) => JSON.parse(entry.payload) as unknown,
  });
  if (store === "twin") printTwins(["platform", twin.events]);
  printTwins(["clock", clock.events]);
  if (exit._tag === "Success") {
    print({ result: "published", receipt: exit.value, committed });
  } else {
    const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
    const cause =
      error !== null && typeof error === "object" && "cause" in error
        ? error.cause
        : null;
    print({
      result: "failed",
      error: errorName(error),
      cause: typeof cause === "string" ? cause : null,
      committed,
    });
    Deno.exit(1);
  }
}
