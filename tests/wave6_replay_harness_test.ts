// Fast unit tests for the deterministic TestClock / Random / Arbitrary replay
// harness generator (`src/core/replay_harness.ts`), CLI argument parsing
// (`effektive test`), and in-process `runReplayTest` execution.

import { assert, assertEquals } from "@std/assert";
import { parseArgs } from "../src/cli/args.ts";
import { main } from "../src/cli/main.ts";
import {
  checkProject,
  formatReplayReport,
  generateReplayHarness,
  lowerModule,
  memoryHost,
  type ModuleIR,
  parseReplayReport,
  type ReplayReport,
} from "../src/core/mod.ts";
import type { DenoRunRequest, DenoRunResult } from "../src/host/io.ts";
import { memoryIo, under } from "./cli_helpers.ts";

const ROOT = "/proj";

function compileAndGenerate(
  files: Readonly<Record<string, string>>,
  options?: Parameters<typeof generateReplayHarness>[2],
) {
  const fullFiles: Record<string, string> = {
    "effektive.json": "{}",
    ...files,
  };
  const entries = Object.keys(files).filter((p) => p.endsWith(".eff"));
  const checkedResult = checkProject(memoryHost(fullFiles), ".", entries);
  assert(
    checkedResult.ok,
    checkedResult.ok ? "" : JSON.stringify(checkedResult.error),
  );
  const checked = checkedResult.value;
  assertEquals(
    checked.diagnostics,
    [],
    checked.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
  );
  const irs = new Map<string, ModuleIR>();
  for (const name of checked.modules.keys()) {
    const lowered = lowerModule(checked, name);
    assert(lowered.ok, lowered.ok ? "" : JSON.stringify(lowered.error));
    irs.set(name, lowered.value);
  }
  return generateReplayHarness(checked, irs, options);
}

// ------------------------------------------------------------------ parseArgs

Deno.test("parseArgs parses `test` defaults and all flag forms", () => {
  assertEquals(parseArgs(["test"]), {
    ok: true,
    value: {
      kind: "test",
      root: ".",
      seed: 1,
      samples: 12,
      emit: undefined,
      json: false,
      paths: false,
      caseFile: undefined,
    },
  });
  assertEquals(
    parseArgs([
      "test",
      "app",
      "--seed",
      "42",
      "--samples",
      "25",
      "--emit",
      "tests/replay.ts",
      "--json",
    ]),
    {
      ok: true,
      value: {
        kind: "test",
        root: "app",
        seed: 42,
        samples: 25,
        emit: "tests/replay.ts",
        json: true,
        paths: false,
        caseFile: undefined,
      },
    },
  );
  assertEquals(
    parseArgs([
      "test",
      "--seed=0",
      "--samples=5",
      "--emit=-",
      "dir",
    ]),
    {
      ok: true,
      value: {
        kind: "test",
        root: "dir",
        seed: 0,
        samples: 5,
        emit: "-",
        json: false,
        paths: false,
        caseFile: undefined,
      },
    },
  );
});

Deno.test("parseArgs rejects malformed `test` flags and extra arguments", () => {
  for (
    const args of [
      ["test", "--seed"],
      ["test", "--seed="],
      ["test", "--seed", "-1"],
      ["test", "--seed", "abc"],
      ["test", "--samples"],
      ["test", "--samples="],
      ["test", "--samples", "0"],
      ["test", "--samples", "notanumber"],
      ["test", "--emit"],
      ["test", "--emit="],
      ["test", "--unknown"],
      ["test", "a", "b"],
    ]
  ) {
    assertEquals(parseArgs(args).ok, false, args.join(" "));
  }
});

// ------------------------------------------------------ generateReplayHarness

Deno.test("generateReplayHarness synthesizes tight Schema bounds, stubs, and ambient metadata", () => {
  const harness = compileAndGenerate(
    {
      "types.eff": `
export type Int = int
export type Num = number
export type Text = string
export type Flag = boolean
export type Port = int where (p) => p >= 8000 && p <= 8080
export type AtLeastTen = int where (n) => n >= 10
export type AtMostFive = int where (n) => n <= 5
export type HugeBound = int where (n) => n >= 200000
export type ShortText = string where (s) => len(s) >= 1 && len(s) <= 16
export type NonEmptyInts = Int[] where (xs) => len(xs) >= 1
export type ShortWait = Duration where (d) => d >= 0ms && d <= 5000ms
export type CrossRange = { lo: Int, hi: Int } where (r) => r.lo <= r.hi
export type NonZeroOrNeg = int where (n) => n < 0 || n > 0
export type NotZero = int where (n) => n !== 0
export sealed secret type Token = string where (s) => len(s) >= 3
export tagged type Node = { label: Text, next: Option<Node> }
export type Pair = [Port, Flag]
export type OptRec = { a: Text, b?: Int }
export type Choice = "on" | "off"
export error Boom = { code: Int }

export service Cache {
  readonly get(k: Text): Option<Int>
  put(k: Text, v: Int): void
}

export service Audit {
  record(msg: Text): void
}
`,
      "app.eff": `
import {
  AtLeastTen,
  AtMostFive,
  Audit,
  Boom,
  Cache,
  Choice,
  CrossRange,
  Flag,
  HugeBound,
  Int,
  Node,
  NonEmptyInts,
  NonZeroOrNeg,
  NotZero,
  Num,
  OptRec,
  Pair,
  Port,
  ShortText,
  ShortWait,
  Text,
  Token,
} from "./types.eff"

export const pureAll = (
  p: Port,
  a: AtLeastTen,
  b: AtMostFive,
  h: HugeBound,
  s: ShortText,
  xs: NonEmptyInts,
  w: ShortWait,
  r: CrossRange,
  nz: NonZeroOrNeg,
  notZ: NotZero,
  tok: Token,
  node: Node,
  pair: Pair,
  opt: OptRec,
  ch: Choice,
  u: unknown,
  num: Num,
  d: Duration,
  t: Instant,
): { p: Port, tok: Token, ch: Choice, d: Duration, t: Instant } =>
  ({ p: p, tok: tok, ch: ch, d: d, t: t })

export const zeroArgPure = (): Int => Int(7)

export const zeroArgRandom = (): Int ~> Int(randomInt(1, 10))

export const withServicesAndClock = (
  k: Text,
): Int fails Boom | TimeoutError with Cache.get | Cache.put | Audit.record ~> {
  sleep(10ms)
  const hit = Cache.get(k)
  Audit.record(k)
  match (hit) {
    Some(v) => v,
    None => {
      Cache.put(k, Int(1))
      fail(Boom({ code: Int(404) }))
    },
  }
}

export const withScope = (k: Text): Text with Scope ~>
  using (r = { read: () => k, close: () ~> sleep(1ms) }) { r.read() } finally { r.close() }

export const schemaParam = (s: Schema<Int>): Int => Int(1)

export const scheduleResult = (): RetrySchedule<Boom> =>
  retrySchedule((_e, _a) => None)
`,
    },
    { seed: 7, samples: 10, maxClockSteps: 32, modulePrefix: "../" },
  );

  assertEquals(harness.runnableCount, 5);
  assertEquals(harness.skippedCount, 2);
  const code = harness.code;
  assert(code.includes("const BASE_SEED = 7;"));
  assert(code.includes("const SAMPLES_PER_EXPORT = 10;"));
  assert(code.includes("const MAX_CLOCK_STEPS = 32;"));
  assert(code.includes('from "../app.ts"'));
  assert(code.includes('from "../types.ts"'));
  assert(code.includes("Schema.isBetween({ minimum: 8000, maximum: 8080 })"));
  assert(code.includes("Schema.isGreaterThanOrEqualTo(10)"));
  assert(code.includes("Schema.isLessThanOrEqualTo(5)"));
  assert(code.includes("Schema.isMinLength(1)"));
  assert(code.includes("Schema.isMaxLength(16)"));
  assert(code.includes("Schema.RedactedFromValue("));
  assert(code.includes("Schema.suspend("));
  assert(code.includes("Schema.optionalKey("));
  assert(code.includes("Schema.Tuple(["));
  assert(code.includes('Schema.Literal("on")'));
  assert(code.includes("Schema.makeFilter("));
  assert(code.includes("Layer.mergeAll("));
  assert(code.includes("Layer.succeed($M_types.Cache,"));
  assert(code.includes("Equal.equals(entry[0], args)"));
  assert(code.includes("usesScope: true"));
  assert(code.includes('["TimeoutError","types#Boom"]'));
  assert(code.includes("ambient: { clock: true, random: false }"));
  assert(code.includes("ambient: { clock: false, random: true }"));
  assert(code.includes("parameter `s` has non-data type"));
  assert(code.includes("result has non-data type"));
});

Deno.test("generateReplayHarness skips an export that uses a non-data service method", () => {
  const harness = compileAndGenerate({
    "m.eff": `
export type Int = int
service PrivateSvc {
  ping(): Int
}
export service BadSvc {
  make(): (x: Int) => Int
}
export const usesPrivate = (): Int with PrivateSvc.ping ~> PrivateSvc.ping()
export const usesBadSvc = (): Int with BadSvc.make ~> {
  const f = BadSvc.make()
  f(Int(1))
}
`,
  });
  assertEquals(harness.runnableCount, 1);
  assertEquals(harness.skippedCount, 1);
  assert(
    harness.code.includes("service method `BadSvc.make` returns non-data type"),
  );
});

// ----------------------------------------- parseReplayReport & formatReplayReport

Deno.test("parseReplayReport parses valid JSON with leading noise and rejects invalid shapes", () => {
  const sample: ReplayReport = {
    seed: 5,
    samplesPerExport: 4,
    passed: 2,
    failed: 1,
    skipped: 1,
    results: [
      {
        module: "a",
        name: "f",
        execution: "pure",
        status: "pass",
        samples: 1,
        passed: 1,
        expectedFailures: 0,
        replayed: true,
        maxVirtualMs: 0,
        ambient: { clock: false, random: false },
      },
      {
        module: "a",
        name: "g",
        execution: "effect",
        status: "pass",
        samples: 4,
        passed: 4,
        expectedFailures: 1,
        replayed: true,
        maxVirtualMs: 1500,
        ambient: { clock: true, random: true },
      },
      {
        module: "a",
        name: "h",
        execution: "effect",
        status: "fail",
        samples: 2,
        passed: 1,
        expectedFailures: 0,
        replayed: false,
        maxVirtualMs: 50,
        ambient: { clock: true, random: false },
        reason: "defect: boom",
        failingSeed: 6,
        failingInput: [42],
      },
      {
        module: "a",
        name: "s",
        execution: "pure",
        status: "skip",
        samples: 0,
        passed: 0,
        expectedFailures: 0,
        replayed: false,
        maxVirtualMs: 0,
        ambient: { clock: false, random: false },
        reason: "result has non-data type",
      },
    ],
  };

  const parsed = parseReplayReport(
    `debug log line\n${JSON.stringify(sample)}\n`,
  );
  assert(parsed.ok);
  assertEquals(parsed.value, sample);

  const formatted = formatReplayReport(sample);
  assert(
    formatted.includes("Deterministic replay (seed 5, 4 samples/export):"),
  );
  assert(formatted.includes("PASS  a#f (pure) — 1 sample, replay OK"));
  assert(
    formatted.includes(
      "PASS  a#g (effect, Clock, Random) — 4 samples, 1 expected fail, replay OK, virtual 1.5s",
    ),
  );
  assert(formatted.includes("FAIL  a#h (effect, Clock) — defect: boom"));
  assert(
    formatted.includes("reproduce with: --seed 5 --samples 2  input: [42]"),
  );
  assert(
    formatted.includes("SKIP  a#s (pure) — skipped: result has non-data type"),
  );
  assert(formatted.includes("Summary: 2 passed, 1 failed, 1 skipped (seed 5)"));

  // Check sub-second & multi-hour virtual time formatting too.
  const subAndHours = formatReplayReport({
    seed: 1,
    samplesPerExport: 2,
    passed: 2,
    failed: 0,
    skipped: 0,
    results: [
      {
        module: "t",
        name: "ms",
        execution: "effect",
        status: "pass",
        samples: 2,
        passed: 2,
        expectedFailures: 2,
        replayed: false,
        maxVirtualMs: 250,
        ambient: { clock: true, random: false },
      },
      {
        module: "t",
        name: "hr",
        execution: "effect",
        status: "pass",
        samples: 2,
        passed: 2,
        expectedFailures: 0,
        replayed: true,
        maxVirtualMs: 3_661_000,
        ambient: { clock: true, random: false },
      },
    ],
  });
  assert(
    subAndHours.includes(
      "2 expected fails, no sample succeeded, virtual 250ms",
    ),
  );
  assert(subAndHours.includes("virtual 1h 1m 1s"));

  assertEquals(parseReplayReport("not json").ok, false);
  assertEquals(parseReplayReport("{}").ok, false);
  assertEquals(
    parseReplayReport(JSON.stringify({ ...sample, results: [{ bad: true }] }))
      .ok,
    false,
  );
});

// -------------------------------------------------- in-process CLI test runner

const CLEAN_PROJECT = under(ROOT, {
  "effektive.json": "{}",
  "m.eff": `
export type Int = int
export const inc = (n: Int): Int => Int(n + 1)
`,
});

const BROKEN_PROJECT = under(ROOT, {
  "effektive.json": "{}",
  "m.eff": `export const bad = (): int => "nope"\n`,
});

function withFakeDenoRun(
  files: Readonly<Record<string, string>>,
  denoRun?: (
    req: DenoRunRequest,
  ) => Promise<
    { ok: true; value: DenoRunResult } | {
      ok: false;
      error: { message: string };
    }
  >,
) {
  const m = memoryIo(files);
  const io = denoRun === undefined ? m.io : { ...m.io, denoRun };
  return { m, io };
}

Deno.test("cli `test` supports --emit stdout, --emit file, nested prefix, and path guard", async () => {
  {
    const { m, io } = withFakeDenoRun(CLEAN_PROJECT);
    const code = await main(["test", ROOT, "--emit", "-", "--seed", "9"], io);
    assertEquals(code, 0);
    assert(m.out.join("").includes("const BASE_SEED = 9;"));
    assert(m.out.join("").includes('from "./m.ts"'));
  }
  {
    const { m, io } = withFakeDenoRun(CLEAN_PROJECT);
    const code = await main(
      ["test", ROOT, "--emit", "./tests/replay.ts", "--samples", "3"],
      io,
    );
    assertEquals(code, 0);
    assert(
      m.err.join("").includes("wrote replay harness to ./tests/replay.ts"),
    );
    const written = m.io.fs.readText(`${ROOT}/tests/replay.ts`);
    assert(written.ok);
    assert(written.value.includes('from "../m.ts"'));
    assert(written.value.includes("const SAMPLES_PER_EXPORT = 3;"));
  }
  {
    const { m, io } = withFakeDenoRun(CLEAN_PROJECT);
    const code = await main(["test", ROOT, "--emit", "../outside.ts"], io);
    assertEquals(code, 2);
    assert(m.err.join("").includes("cannot write ../outside.ts"));
  }
  {
    const { m, io } = withFakeDenoRun(CLEAN_PROJECT);
    const readOnlyIo = {
      ...io,
      fs: {
        ...io.fs,
        writeText: () => ({
          ok: false as const,
          error: { message: "disk full" },
        }),
      },
    };
    const code = await main(["test", ROOT, "--emit", "out.ts"], readOnlyIo);
    assertEquals(code, 3);
    assert(m.err.join("").includes("disk full"));
  }
});

Deno.test("cli `test` handles diagnostics, missing runner, runner errors, pass, fail, and --json", async () => {
  // Compile error exits 1 before running harness.
  {
    let ran = false;
    const { m, io } = withFakeDenoRun(BROKEN_PROJECT, () => {
      ran = true;
      return Promise.resolve({
        ok: true,
        value: { code: 0, stdout: "", stderr: "" },
      });
    });
    const code = await main(["test", ROOT], io);
    assertEquals(code, 1);
    assertEquals(ran, false);
    assert(m.out.join("").includes("type-mismatch"));
  }

  // Missing `denoRun` exits 3.
  {
    const { m, io } = withFakeDenoRun(CLEAN_PROJECT);
    const code = await main(["test", ROOT], io);
    assertEquals(code, 3);
    assert(m.err.join("").includes("not available"));
  }

  // `denoRun` failure exits 3.
  {
    const { m, io } = withFakeDenoRun(
      CLEAN_PROJECT,
      () => Promise.resolve({ ok: false, error: { message: "spawn failed" } }),
    );
    const code = await main(["test", ROOT], io);
    assertEquals(code, 3);
    assert(m.err.join("").includes("spawn failed"));
  }

  // Subprocess non-zero exit exits 3.
  {
    const { m, io } = withFakeDenoRun(
      CLEAN_PROJECT,
      () =>
        Promise.resolve({
          ok: true,
          value: { code: 1, stdout: "", stderr: "boom" },
        }),
    );
    const code = await main(["test", ROOT], io);
    assertEquals(code, 3);
    assert(m.err.join("").includes("replay harness crashed"));
  }

  // Malformed JSON output exits 3.
  {
    const { m, io } = withFakeDenoRun(
      CLEAN_PROJECT,
      () =>
        Promise.resolve({
          ok: true,
          value: { code: 0, stdout: "garbage", stderr: "" },
        }),
    );
    const code = await main(["test", ROOT], io);
    assertEquals(code, 3);
    assert(m.err.join("").includes("not valid JSON"));
  }

  // Passing report in human and --json modes exits 0.
  const passReport: ReplayReport = {
    seed: 1,
    samplesPerExport: 12,
    passed: 1,
    failed: 0,
    skipped: 0,
    results: [
      {
        module: "m",
        name: "inc",
        execution: "pure",
        status: "pass",
        samples: 12,
        passed: 12,
        expectedFailures: 0,
        replayed: true,
        maxVirtualMs: 0,
        ambient: { clock: false, random: false },
      },
    ],
  };
  {
    let seenRequest: DenoRunRequest | undefined;
    const { m, io } = withFakeDenoRun(CLEAN_PROJECT, (req) => {
      seenRequest = req;
      return Promise.resolve({
        ok: true,
        value: {
          code: 0,
          stdout: `${JSON.stringify(passReport)}\n`,
          stderr: "",
        },
      });
    });
    const code = await main(["test", ROOT], io);
    assertEquals(code, 0);
    assert(seenRequest !== undefined);
    assert("m.ts" in seenRequest.files);
    assert(seenRequest.entry in seenRequest.files);
    assert(m.out.join("").includes("PASS  m#inc (pure)"));
  }
  {
    const { m, io } = withFakeDenoRun(CLEAN_PROJECT, () =>
      Promise.resolve({
        ok: true,
        value: {
          code: 0,
          stdout: `${JSON.stringify(passReport)}\n`,
          stderr: "",
        },
      }));
    const code = await main(["test", ROOT, "--json"], io);
    assertEquals(code, 0);
    assertEquals(JSON.parse(m.out.join("")), passReport);
  }

  // Failing report exits 1.
  const failReport: ReplayReport = {
    ...passReport,
    passed: 0,
    failed: 1,
    results: [
      {
        ...passReport.results[0]!,
        status: "fail",
        replayed: false,
        reason: "defect: overflow",
        failingSeed: 3,
        failingInput: [999],
      },
    ],
  };
  {
    const { m, io } = withFakeDenoRun(CLEAN_PROJECT, () =>
      Promise.resolve({
        ok: true,
        value: {
          code: 0,
          stdout: `${JSON.stringify(failReport)}\n`,
          stderr: "",
        },
      }));
    const code = await main(["test", ROOT], io);
    assertEquals(code, 1);
    assert(m.out.join("").includes("FAIL  m#inc (pure) — defect: overflow"));
  }
});
