// Runs the axiomatic-hexagonal tutorial commands on a copy of
// `fixtures/axiomatic-hexagonal/`, plus end-to-end runtime verification of
// multi-service `layer(...)` context capture and vertical `provide(depLayer, targetLayer)`.

import { assertEquals } from "@std/assert";
import { tscLock } from "../src/cli/tsc.ts";
import { copyDirectory, FIXTURES } from "./helpers.ts";
import { withTempDir } from "../scripts/lib.ts";
import { validationProblems } from "./validate_helpers.ts";

async function run(args: string[], cwd: string | URL): Promise<string> {
  const result = await new Deno.Command(Deno.execPath(), {
    args,
    cwd,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  const stdout = decoder.decode(result.stdout);
  assertEquals(result.code, 0, decoder.decode(result.stderr) + stdout);
  return stdout;
}

Deno.test("the axiomatic-hexagonal project builds, type-checks, and verifies runtime axioms", async () => {
  await withTempDir("effektive-axiomatic-hexagonal-", async (dir) => {
    copyDirectory(new URL("axiomatic-hexagonal/", FIXTURES), dir);
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    const root = new URL("../", import.meta.url);
    await run(["task", "effektive", "build", dir, "--tsc"], root);
    assertEquals(validationProblems(dir), []);

    const entry = [
      "--config",
      `${dir}/deno.json`,
      `--lock=${dir}/deno.lock`,
      `${dir}/main.ts`,
    ];
    await run(["check", ...entry], root);
    const output = await run(["run", ...entry], root);
    const report = JSON.parse(output);
    assertEquals(report, {
      quoted: { quoteId: "quote-1", total: 2500 },
      poolEvents: [
        "acquire#1",
        "fail#1",
        "close#1",
        "acquire#2",
        "insert#2:2500",
        "close#2",
      ],
      auditLog: ["audit:quote-1"],
      outOfStock: "out-of-stock:sku-missing",
      interrupted: ["sku-slow"],
      invalidInput: "rejected:SchemaError",
      inMemoryQuote: { quoteId: "mem-1", total: 1500 },
    });

    const tutorial = Deno.readTextFileSync(
      new URL("../docs/axiomatic-hexagonal-tutorial.md", import.meta.url),
    );
    assertEquals(tutorial.includes(`\`\`\`text\n${output}\`\`\``), true);
  });
});

Deno.test("multi-service layer capture and vertical provide-layer pass fmt --check, validation, tsc, and runtime", async () => {
  await withTempDir("effektive-layer-vertical-", async (dir) => {
    const root = new URL("../", import.meta.url);
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}\n");
    Deno.writeTextFileSync(
      `${dir}/deno.json`,
      Deno.readTextFileSync(
        new URL("axiomatic-hexagonal/deno.json", FIXTURES),
      ),
    );
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    Deno.writeTextFileSync(
      `${dir}/app.eff`,
      `export type Int = int
export service Pool {
  idempotent query(n: Int): Int
}
export service ClockPort {
  readonly offset(): Int
}
export service Repo {
  idempotent save(n: Int): Int
  readonly tag(): Int
}
export const PoolLive: Layer<Pool> = layer(Pool, () => ({ query: n => n * 2 }))
export const ClockLive: Layer<ClockPort> = layer(ClockPort, () => ({ offset: () => 10 }))
export const RepoLive: Layer<Repo, never, Pool | ClockPort> =
  layer(Repo, () => ({
    save: n => Pool.query(n) + ClockPort.offset(),
    tag: () => ClockPort.offset(),
  }))
export const BaseWired: Layer<Repo, never, Pool> =
  provide(ClockLive, RepoLive)
export const FullWired: Layer<Repo> =
  provide(PoolLive, BaseWired)
export const runApp = (): Int =>
  provide(FullWired, () => Repo.save(16) + Repo.tag())
`,
    );
    await run(["task", "effektive", "build", dir, "--tsc"], root);
    assertEquals(validationProblems(dir), []);

    Deno.writeTextFileSync(
      `${dir}/run.ts`,
      `import { Effect } from "effect";
import { runApp } from "./app.ts";
console.log(JSON.stringify(await Effect.runPromise(runApp())));
`,
    );
    const entry = [
      "--config",
      `${dir}/deno.json`,
      `--lock=${dir}/deno.lock`,
      `${dir}/run.ts`,
    ];
    await run(["check", ...entry], root);
    const stdout = await run(["run", ...entry], root);
    assertEquals(stdout.trim(), "52");
  });
});

Deno.test("provide-layer evaluates provider before target left-to-right at runtime", async () => {
  await withTempDir("effektive-provide-layer-order-", async (dir) => {
    const root = new URL("../", import.meta.url);
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}\n");
    Deno.writeTextFileSync(
      `${dir}/deno.json`,
      Deno.readTextFileSync(
        new URL("axiomatic-hexagonal/deno.json", FIXTURES),
      ),
    );
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    Deno.writeTextFileSync(
      `${dir}/app.eff`,
      `export type Int = int
export type Event = string
export service Trace {
  record(ev: Event): void
}
export service A {
  idempotent get(): Int
}
export service B {
  idempotent run(): Int
}
const makeA = (): Layer<A> with Trace => {
  Trace.record("makeA")
  layer(A, () => ({ get: () => 10 }))
}
const makeB = (): Layer<B, never, A> with Trace => {
  Trace.record("makeB")
  layer(B, () => ({ run: () => A.get() + 5 }))
}
export const runOrder = (): Int with Trace => {
  const wired = provide(makeA(), makeB())
  provide(wired, () => B.run())
}
`,
    );
    await run(["task", "effektive", "build", dir, "--tsc"], root);
    assertEquals(validationProblems(dir), []);

    Deno.writeTextFileSync(
      `${dir}/run.ts`,
      `import { Effect, Layer } from "effect";
import { runOrder, Trace } from "./app.ts";
const events: string[] = [];
const TraceLive = Layer.succeed(Trace)({
  record: (ev) => Effect.sync(() => { events.push(ev); }),
});
const result = await Effect.runPromise(runOrder().pipe(Effect.provide(TraceLive)));
console.log(JSON.stringify({ result, events }));
`,
    );
    const entry = [
      "--config",
      `${dir}/deno.json`,
      `--lock=${dir}/deno.lock`,
      `${dir}/run.ts`,
    ];
    await run(["check", ...entry], root);
    const stdout = await run(["run", ...entry], root);
    assertEquals(JSON.parse(stdout), {
      result: 15,
      events: ["makeA", "makeB"],
    });
  });
});
