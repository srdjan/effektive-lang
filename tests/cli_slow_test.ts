// Slow tests of the command-line tool. Each test starts the real CLI as a
// subprocess with `deno task effektive`, as the README shows. Tests that write
// files work in a temporary directory. Nothing is written under fixtures/.

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { decodeMappings } from "./support/source_map_decoder.ts";
import { tscConfig, tscLock } from "../src/cli/tsc.ts";
import { validationProblems } from "./validate_helpers.ts";
import { copyDirectory, FIXTURES } from "./helpers.ts";
import { deno, type Run } from "./process_helpers.ts";
import { withTempDir } from "../scripts/lib.ts";

const REPOSITORY = fromFileUrl(new URL("../", import.meta.url));

function effektive(args: readonly string[]): Promise<Run> {
  return deno(REPOSITORY, ["task", "effektive", ...args]);
}

function withTemporary<T>(body: (dir: string) => Promise<T>): Promise<T> {
  return withTempDir("effektive-cli-", body);
}

const MODULES = [
  "collections",
  "log",
  "main",
  "pay",
  "users-service",
  "users",
];

Deno.test("check on fixtures/examples prints nothing and exits 0", async () => {
  const run = await effektive(["check", "fixtures/examples"]);
  assertEquals(run.code, 0, run.stderr);
  assertEquals(run.stdout, "");
  assert(run.stderr.includes("6 modules, 0 diagnostics"), run.stderr);
  // The check wrote nothing next to the fixtures.
  for (const name of MODULES) {
    assertEquals(
      Deno.statSync(new URL(`examples/${name}.eff`, FIXTURES)).isFile,
      true,
    );
    let exists = true;
    try {
      Deno.statSync(new URL(`examples/${name}.ts`, FIXTURES));
    } catch {
      exists = false;
    }
    assertEquals(exists, false, `${name}.ts appeared in fixtures/examples`);
  }
});

Deno.test("check on an error project prints the exact diagnostic line and exits 1", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.copyFileSync(
      new URL("errors/type-mismatch-argument-count.eff", FIXTURES),
      `${dir}/m.eff`,
    );
    const run = await effektive(["check", dir]);
    assertEquals(run.code, 1, run.stderr);
    assertEquals(
      run.stdout,
      "m.eff:5:3: error type-mismatch/004: the function takes 1 argument, but 2 are given\n",
    );
    assert(run.stderr.includes("1 module, 1 diagnostic"), run.stderr);
  });
});

Deno.test("a usage error exits 2 and prints nothing on stdout", async () => {
  const unknown = await effektive(["nope"]);
  assertEquals(unknown.code, 2);
  assertEquals(unknown.stdout, "");
  assert(unknown.stderr.includes("unknown command `nope`"), unknown.stderr);
  const missing = await effektive(["check", "fixtures/does-not-exist"]);
  assertEquals(missing.code, 2);
  const flag = await effektive(["check", "fixtures/examples", "--tsc"]);
  assertEquals(flag.code, 2);
});

Deno.test("an invalid effektive.json exits 2", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{");
    const run = await effektive(["check", dir]);
    assertEquals(run.code, 2);
    assert(run.stderr.includes("effektive.json is not valid JSON"), run.stderr);
  });
});

Deno.test("build --tsc writes the golden files and the source maps, and exits 0", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("examples/", FIXTURES), dir);
    const run = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(run.code, 0, run.stderr);
    assertEquals(run.stdout, "");
    for (const name of MODULES) {
      assertEquals(
        Deno.readTextFileSync(`${dir}/${name}.ts`),
        Deno.readTextFileSync(new URL(`golden/${name}.ts`, FIXTURES)),
        name,
      );
      const map: unknown = JSON.parse(
        Deno.readTextFileSync(`${dir}/${name}.ts.map`),
      );
      assert(typeof map === "object" && map !== null && "mappings" in map);
      assert(typeof map.mappings === "string");
      assertEquals("version" in map && map.version, 3);
      assert(decodeMappings(map.mappings).ok, name);
    }
    // The CLI left no other file in the project directory.
    const names = [...Deno.readDirSync(dir)].map((e) => e.name).sort();
    assertEquals(names, [
      "collections.eff",
      "collections.ts",
      "collections.ts.map",
      "effektive.json",
      "log.eff",
      "log.ts",
      "log.ts.map",
      "main.eff",
      "main.ts",
      "main.ts.map",
      "pay.eff",
      "pay.ts",
      "pay.ts.map",
      "users-live.ts",
      "users-service.eff",
      "users-service.ts",
      "users-service.ts.map",
      "users.eff",
      "users.ts",
      "users.ts.map",
    ]);
  });
});

Deno.test("build --tsc accepts an effectful retry call with an effectful option", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      "error Boom = {}\n" +
        "service Jobs { readonly next(): Int fails Boom; keep(): (e: Boom) => Bool }\n" +
        "export const run = (): Int fails Boom with Jobs.next | Jobs.keep ~> retry(Jobs.next(), { while: Jobs.keep() })\n" +
        "\ntype Int = int\ntype Bool = boolean\n",
    );
    const checked = await effektive(["check", dir]);
    assertEquals(checked.code, 0, checked.stdout);
    assertEquals(checked.stdout, "");
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, `${built.stdout}\n${built.stderr}`);
    assertEquals(built.stdout, "");
    assert(built.stderr.includes("1 module, 0 diagnostics"), built.stderr);
  });
});

Deno.test("build --tsc accepts a source file whose name starts with a hyphen", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/-main.eff`,
      "type Int = int\nexport const main = (): Int => 1\n",
    );
    // `deno check` must check only the listed files, not this one.
    Deno.writeTextFileSync(
      `${dir}/unrelated.ts`,
      'export const n: number = "x";\n',
    );
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(built.code, 0, `${built.stdout}\n${built.stderr}`);
    assertEquals(built.stdout, "");
    assert(
      built.stderr.includes("1 module, 0 diagnostics, wrote 2 files\n"),
      built.stderr,
    );
  });
});

Deno.test("build --tsc accepts a nominal value widened to its base and compared with it", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/nominal-operators/", FIXTURES), dir);
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, `${built.stdout}\n${built.stderr}`);
    assertEquals(built.stdout, "");
    assert(built.stderr.includes("1 module, 0 diagnostics"), built.stderr);
  });
});

Deno.test("build --tsc accepts a custom retry schedule", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      [
        "error Stop = {}",
        "service Jobs { readonly next(): Int fails Stop }",
        "export const policy: RetrySchedule<Stop> = retrySchedule((error: Stop, attempt: Int): Option<Duration> =>",
        "  if (attempt < 2) { Some(0ms) } else { None })",
        "export const run = (): Int fails Stop with Jobs.next ~> retry(Jobs.next(), { schedule: policy })",
        "type Int = int",
      ].join("\n"),
    );
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, built.stdout + built.stderr);
  });
});

Deno.test("build --tsc accepts stored Effect values", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      [
        "error Stop = {}",
        "service Counter { next(): Int fails Stop }",
        "export const make = (): Effect<Int, Stop, Counter.next> => defer(Counter.next())",
        "export const use = (stored: Effect<Int, Stop, Counter.next>): Int fails Stop with Counter.next ~> run(stored)",
        "",
        "type Int = int",
        "",
      ].join("\n"),
    );
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, built.stdout + built.stderr);
  });
});

Deno.test("build --tsc accepts a pure function in every array and tuple position of an effect function type", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/lift-containers/", FIXTURES), dir);
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, `${built.stdout}\n${built.stderr}`);
    assertEquals(built.stdout, "");
    assert(built.stderr.includes("1 module, 0 diagnostics"), built.stderr);
  });
});

Deno.test("build --tsc accepts an effectful operand of the builtins that run it later", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/effectful-operands/", FIXTURES), dir);
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, `${built.stdout}\n${built.stderr}`);
    assertEquals(built.stdout, "");
    assert(built.stderr.includes("1 module, 0 diagnostics"), built.stderr);
  });
});

Deno.test("build --tsc accepts array and tuple literals", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      "service S { read(): Int }\n" +
        'export const pair = (): [Int, Text] => [1, "a"]\n' +
        "export const blank = (): Int[] => []\n" +
        "export const loaded = (): Int[] with S.read ~> [S.read(), 2]\n" +
        "\ntype Int = int\ntype Text = string\n",
    );
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, `${built.stdout}\n${built.stderr}`);
    assertEquals(built.stdout, "");
    const emitted = Deno.readTextFileSync(`${dir}/main.ts`);
    assert(emitted.includes("readonly [Int, Text]"));
    assert(emitted.includes('[1, "a"]'));
    assert(
      emitted.includes(
        "return [yield* Effect.map(S.use(($s) => $s.read()), S$read), 2]",
      ),
    );
  });
});

Deno.test("build --tsc accepts sequential traverse", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("emit/traverse/", FIXTURES), dir);
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, `${built.stdout}\n${built.stderr}`);
    assertEquals(built.stdout, "");
    assert(
      Deno.readTextFileSync(`${dir}/traverse.ts`).includes("Effect.forEach"),
    );
  });
});

Deno.test("build --tsc accepts scoped operation records", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      [
        "service Files { open(): { read: () ~> Text, close: () ~> void } }",
        "export const load = (): Text with Files.open ~>",
        "  using (file = Files.open()) { file.read() } finally { file.close() }",
        "",
        "type Text = string",
        "",
      ].join("\n"),
    );
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, built.stderr);
    assert(
      Deno.readTextFileSync(`${dir}/main.ts`).includes(
        "Effect.acquireUseRelease",
      ),
    );
  });
});

Deno.test("build --tsc accepts bounded traversal", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      "export const f = (): Int[] ~> map([1, 2], (n) => n + 1, { concurrency: 2 })\n" +
        "\ntype Int = int\n",
    );
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, built.stderr);
    assert(Deno.readTextFileSync(`${dir}/main.ts`).includes("concurrency: 2"));
  });
});

Deno.test("build --tsc accepts an incremental stream and sink", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/main.eff`,
      [
        "service Source { next(state: Int): Option<[Int, Int]> }",
        "service Consumer { accept(value: Int): void }",
        "const stream = unfold(0, (state) ~> Source.next(state))",
        "const sink = sinkForEach((value: Int) ~> Consumer.accept(value))",
        "export const main = (): void with Source.next | Consumer.accept ~> runStream(stream, sink)",
        "",
        "type Int = int",
        "",
      ].join("\n"),
    );
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, built.stderr);
    assert(Deno.readTextFileSync(`${dir}/main.ts`).includes("Stream.unfold"));
  });
});

Deno.test("a typed FileSystem host adapter builds and maps package failures", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("host-adapter-files/", FIXTURES), dir);
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, built.stderr);
    Deno.writeTextFileSync(`${dir}/deno.json`, tscConfig());
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    Deno.writeTextFileSync(`${dir}/sample.txt`, "hello from Effect\n");
    Deno.writeTextFileSync(
      `${dir}/run.ts`,
      `
import { Effect } from "effect";
import { main } from "./main.ts";
import { FilesLive } from "./files-live.ts";
const value = await Effect.runPromise(main("./sample.txt").pipe(Effect.provide(FilesLive)));
const missing = await Effect.runPromise(Effect.flip(main("./missing.txt").pipe(Effect.provide(FilesLive))));
const invalid = await Effect.runPromise(Effect.flip(main("").pipe(Effect.provide(FilesLive))));
console.log(JSON.stringify({ value, missing: missing._tag, invalid: invalid.message }));
`,
    );
    const output = await deno(dir, [
      "run",
      "--allow-read",
      "--allow-env",
      "--frozen",
      "--config",
      "deno.json",
      "--check",
      "run.ts",
    ]);
    assertEquals(output.code, 0, output.stderr);
    const result = JSON.parse(output.stdout.trim());
    assertEquals(result, {
      value: "hello from Effect\n",
      missing: "files#FileReadError",
      invalid: "invalid path",
    });
  });
});

Deno.test("watch rebuilds when a source changes and prints the rechecked modules", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("examples/", FIXTURES), dir);
    const child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--allow-read",
        "--allow-write",
        "--allow-run=deno",
        `${REPOSITORY}src/cli/main.ts`,
        "watch",
        dir,
      ],
      env: { NO_COLOR: "1" },
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const decoder = new TextDecoder();
    let log = "";
    const reading = (async () => {
      for await (const chunk of child.stderr) log += decoder.decode(chunk);
    })();
    const draining = child.stdout.pipeTo(new WritableStream());
    const until = async (needle: string, from = 0): Promise<number> => {
      for (let i = 0; i < 400; i++) {
        const at = log.indexOf(needle, from);
        if (at >= 0) return at + needle.length;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`no "${needle}" in:\n${log}`);
    };
    try {
      const started = await until("watching");
      const users = `${dir}/users.eff`;
      Deno.writeTextFileSync(
        users,
        Deno.readTextFileSync(users).replace('"Guest"', '"Visitor"'),
      );
      const after = await until("rechecked: users\n", started);
      await until("wrote 2 files", after);
      assert(Deno.readTextFileSync(`${dir}/users.ts`).includes("Visitor"));
    } finally {
      child.kill("SIGTERM");
      await child.status;
      await reading;
      await draining;
    }
  });
});

Deno.test("build accepts an inline record type 100 levels deep", async () => {
  await withTemporary(async (dir) => {
    const record = (leaf: string) =>
      "{ a: ".repeat(100) + leaf + " }".repeat(100);
    Deno.writeTextFileSync(`${dir}/effektive.json`, "{}");
    Deno.writeTextFileSync(
      `${dir}/m.eff`,
      `export const f = (x: ${record("Int")}): Int => 1\n` +
        `export const g = (y: ${record("Same")}): Int => f(y)\n` +
        "\ntype Int = int\ntype Same = Int\n",
    );
    const run = await effektive(["build", dir]);
    assertEquals(validationProblems(dir), []);
    assertEquals(run.code, 0, run.stderr);
    assert(!run.stderr.includes("validation/"), run.stderr);
  });
});

Deno.test("a host module that imports another npm package builds with --tsc under the lockfile", async () => {
  await withTemporary(async (dir) => {
    copyDirectory(new URL("host-adapter-files/", FIXTURES), dir);
    const host = `${dir}/files-live.ts`;
    Deno.writeTextFileSync(
      host,
      `import ms from "npm:ms@2.1.3";\nexport const hostMs: unknown = ms;\n` +
        Deno.readTextFileSync(host),
    );
    const built = await effektive(["build", dir, "--tsc"]);
    assertEquals(validationProblems(dir), []);
    assertEquals(built.code, 0, built.stdout + built.stderr);
  });
});

Deno.test("deno check keeps the pinned closure when a host module imports an overlapping range", async () => {
  await withTemporary(async (dir) => {
    Deno.writeTextFileSync(`${dir}/deno.json`, tscConfig());
    Deno.writeTextFileSync(`${dir}/deno.lock`, tscLock());
    Deno.writeTextFileSync(
      `${dir}/host.ts`,
      `import * as shared from "npm:@effect/platform-node-shared@^4.1.2";\n` +
        `import * as ws from "npm:ws@^8";\n` +
        `export const modules: unknown = [shared, ws];\n`,
    );
    const checked = await deno(dir, ["check", "--lock=deno.lock", "host.ts"]);
    assertEquals(checked.code, 0, checked.stderr);
    const lock = JSON.parse(Deno.readTextFileSync(`${dir}/deno.lock`));
    const pinned = JSON.parse(tscLock());
    assertEquals(Object.keys(lock.npm).length, 14);
    assertEquals(
      Object.keys(lock.npm).includes(
        "@effect/platform-node-shared@4.1.2_effect@4.1.2",
      ),
      true,
    );
    assertEquals(lock.npm, pinned.npm);
  });
});
