// Fast suite covering dependency-capturing `layer(...)`, checked replayability
// across layers, `effektive.json`
// `architecture` rules (`requirement-contract/004`), and `analyzeArchitectureMatrix`
// + `effektive check --matrix`.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  analyzeArchitectureMatrix,
  formatArchitectureMatrix,
  type ModuleIR,
  Program,
} from "../src/core/frontend.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { main } from "../src/cli/main.ts";
import { memoryIo, under } from "./cli_helpers.ts";

function check(files: Readonly<Record<string, string>>) {
  const updated = Program(undefined).update({ set: files });
  assert(updated.ok, JSON.stringify(updated));
  return updated.value;
}

function validateOk(files: Readonly<Record<string, string>>) {
  const revision = check(files);
  assertEquals(revision.diagnostics, []);
  const sources = revision.sourceTexts();
  for (const name of revision.moduleNames()) {
    const ir = revision.lowered(name);
    assert(ir !== undefined && ir.ok, name);
    const problems = validateModule(ir.value, sources);
    assertEquals(problems, [], `${name}: ${JSON.stringify(problems)}`);
  }
  return revision;
}

Deno.test("dependency-capturing layer lifts service requirements, preserves param inference, and validates", () => {
  validateOk({
    "effektive.json": "{}\n",
    "ports.eff": `
export type Int = int
export error Down = { reason: string }
export service Pool {
  idempotent query(n: Int): Int fails Down
}
export service Reader {
  readonly read(): Int
}
export service Repo {
  idempotent save(n: Int): Int fails Down
  readonly peek(): Int
}
`,
    "m.eff": `
import { Int, Pool, Reader, Repo } from "./ports.eff"
export const saveWithPool = (n: Int): Int with Pool.query ~> Pool.query(n)
export const RepoLive: Layer<Repo, never, Pool.query | Reader.read> =
  layer(Repo, {
    save: (n) ~> saveWithPool(n),
    peek: () ~> Reader.read(),
  })
`,
  });
});

Deno.test("dependency-capturing layer rejects Scope, self-dependencies, and unannotated replay violations", () => {
  const baseHeader = `
export type Int = int
export service Unannotated {
  mutate(n: Int): Int
}
export service Audit {
  ping(): void
}
export service IdemTarget {
  idempotent save(n: Int): Int
}
export service ReadTarget {
  readonly get(): Int
}
export service BothPool {
  idempotent write(n: Int): Int
}
`;

  // 1. Method cannot require Scope
  const scopeRev = check({
    "effektive.json": "{}\n",
    "m.eff": `${baseHeader}
export const BadScope: Layer<IdemTarget> =
  layer(IdemTarget, {
    save: (n) ~> {
      forkScoped(log("ping"))
      n
    },
  })
`,
  });
  assert(
    scopeRev.diagnostics.some((d) =>
      d.code === "type-mismatch/010" &&
      d.message.includes("cannot require `Scope`")
    ),
    JSON.stringify(scopeRev.diagnostics),
  );
  assert(
    !scopeRev.diagnostics.some((d) => d.code === "type-mismatch/003"),
    JSON.stringify(scopeRev.diagnostics),
  );

  // 2. Method cannot require a method it provides
  const selfRev = check({
    "effektive.json": "{}\n",
    "m.eff": `${baseHeader}
export const BadSelf: Layer<IdemTarget> =
  layer(IdemTarget, {
    save: (n) ~> IdemTarget.save(n),
  })
`,
  });
  assert(
    selfRev.diagnostics.some((d) =>
      d.code === "type-mismatch/010" &&
      d.message.includes("cannot require a method it provides")
    ),
    JSON.stringify(selfRev.diagnostics),
  );
  assert(
    !selfRev.diagnostics.some((d) => d.code === "type-mismatch/003"),
    JSON.stringify(selfRev.diagnostics),
  );

  // 3. `idempotent` method cannot call unannotated capability (and carries related span!)
  const idemRev = check({
    "effektive.json": "{}\n",
    "m.eff": `${baseHeader}
export const BadIdem: Layer<IdemTarget, never, Unannotated.mutate> =
  layer(IdemTarget, {
    save: (n) ~> Unannotated.mutate(n),
  })
`,
  });
  const idemDiag = idemRev.diagnostics.find((d) =>
    d.code === "requirement-contract/003" &&
    d.message.includes("IdemTarget.save")
  );
  assert(idemDiag !== undefined, JSON.stringify(idemRev.diagnostics));
  assert(
    (idemDiag.related?.length ?? 0) > 0,
    `expected related span on layer replayability diagnostic: ${
      JSON.stringify(idemDiag)
    }`,
  );

  // 4. `readonly` method cannot call `idempotent` or unannotated capability (with related span!)
  const readonlyRev = check({
    "effektive.json": "{}\n",
    "m.eff": `${baseHeader}
export const BadRead: Layer<ReadTarget, never, BothPool.write> =
  layer(ReadTarget, {
    get: () ~> BothPool.write(1),
  })
`,
  });
  const readonlyDiag = readonlyRev.diagnostics.find((d) =>
    d.code === "requirement-contract/003" &&
    d.message.includes("ReadTarget.get") &&
    d.message.includes("readonly")
  );
  assert(readonlyDiag !== undefined, JSON.stringify(readonlyRev.diagnostics));
  assert(
    (readonlyDiag.related?.length ?? 0) > 0,
    `expected related span on readonly layer diagnostic: ${
      JSON.stringify(readonlyDiag)
    }`,
  );

  // 5. Function-reference field in `layer(...)` still lifts requirements and validates cleanly
  validateOk({
    "effektive.json": "{}\n",
    "ports.eff": `
export type Int = int
export service Pool { idempotent query(n: Int): Int }
export service Repo { idempotent save(n: Int): Int }
`,
    "m.eff": `
import { Int, Pool, Repo } from "./ports.eff"
export const saveFn = (n: Int): Int with Pool.query ~> Pool.query(n)
export const RepoByRef: Layer<Repo, never, Pool.query> =
  layer(Repo, { save: saveFn })
`,
  });
});

Deno.test("independent validator catches forged layer invariant breaks", () => {
  const baseFiles = {
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service Unannotated {
  fire(n: Int): Int
}
export service Pool {
  idempotent query(n: Int): Int
}
export service Repo {
  idempotent save(n: Int): Int
}
export const PoolLive: Layer<Pool> = layer(Pool, { query: (n) => n })
export const RepoFromPool: Layer<Repo, never, Pool.query> =
  layer(Repo, { save: (n) ~> Pool.query(n) })
`,
  };
  const rev = check(baseFiles);
  assertEquals(rev.diagnostics, []);
  const lowered = rev.lowered("m");
  assert(lowered !== undefined && lowered.ok);
  const baseIr = lowered.value;
  const sources = rev.sourceTexts();
  assertEquals(validateModule(baseIr, sources), []);

  function clone(): ModuleIR {
    return JSON.parse(JSON.stringify(baseIr));
  }

  // Forge 1: layer method requires Scope
  {
    const ir = clone();
    const repoFromPool = ir.declarations.find((d) =>
      d.kind === "constant" && d.name === "RepoFromPool"
    );
    assert(repoFromPool?.kind === "constant");
    const layerExpr = repoFromPool.value;
    assert(layerExpr.kind === "layer");
    const acq = layerExpr.acquire;
    assert(acq.kind === "closure" && acq.type.kind === "function");
    const resRec = acq.type.result;
    assert(resRec.kind === "record");
    const saveFn = resRec.fields[0].type;
    assert(saveFn.kind === "function");
    (saveFn.effects.requirements as string[]).push("cap:effect/Scope");
    const diags = validateModule(ir, sources);
    assert(
      diags.some((d) =>
        d.code === "validation/006" &&
        d.message.includes("cannot require Scope")
      ),
      JSON.stringify(diags),
    );
  }

  // Forge 2: layer method requires self-provided method
  {
    const ir = clone();
    const repoFromPool = ir.declarations.find((d) =>
      d.kind === "constant" && d.name === "RepoFromPool"
    );
    assert(repoFromPool?.kind === "constant");
    const layerExpr = repoFromPool.value;
    assert(layerExpr.kind === "layer");
    const acq = layerExpr.acquire;
    assert(acq.kind === "closure" && acq.type.kind === "function");
    const resRec = acq.type.result;
    assert(resRec.kind === "record");
    const saveFn = resRec.fields[0].type;
    assert(saveFn.kind === "function");
    (saveFn.effects.requirements as string[]).push("cap:m#Repo.save");
    const diags = validateModule(ir, sources);
    assert(
      diags.some((d) =>
        d.code === "validation/006" &&
        d.message.includes("cannot require a method it provides")
      ),
      JSON.stringify(diags),
    );
  }

  // Forge 3: idempotent layer method calls unannotated capability
  {
    const ir = clone();
    const repoFromPool = ir.declarations.find((d) =>
      d.kind === "constant" && d.name === "RepoFromPool"
    );
    assert(repoFromPool?.kind === "constant");
    const layerExpr = repoFromPool.value;
    assert(layerExpr.kind === "layer");
    const acq = layerExpr.acquire;
    assert(acq.kind === "closure" && acq.type.kind === "function");
    const resRec = acq.type.result;
    assert(resRec.kind === "record");
    const saveFn = resRec.fields[0].type;
    assert(saveFn.kind === "function");
    (saveFn.effects.requirements as string[])[0] = "cap:m#Unannotated.fire";
    const diags = validateModule(ir, sources);
    assert(
      diags.some((d) =>
        d.code === "validation/003" &&
        d.message.includes("cannot call non-replayable capability")
      ),
      JSON.stringify(diags),
    );
  }

  // Forge 4: layer method return type mismatch
  {
    const ir = clone();
    const poolLive = ir.declarations.find((d) =>
      d.kind === "constant" && d.name === "PoolLive"
    );
    assert(poolLive?.kind === "constant");
    const layerExpr = poolLive.value;
    assert(layerExpr.kind === "layer");
    const acq = layerExpr.acquire;
    assert(acq.kind === "closure" && acq.type.kind === "function");
    const resRec = acq.type.result;
    assert(resRec.kind === "record");
    const qFn = resRec.fields[0].type;
    assert(qFn.kind === "function");
    (qFn as { result: unknown }).result = { kind: "primitive", name: "string" };
    const diags = validateModule(ir, sources);
    assert(
      diags.some((d) =>
        d.code === "validation/002" &&
        d.message.includes("does not fit its service contract")
      ),
      JSON.stringify(diags),
    );
  }

  // Forge 6: readonly layer method calling idempotent capability
  {
    const ir = clone();
    const rDecl = ir.declarations.find((d) =>
      d.kind === "service" && d.name === "Repo"
    );
    assert(rDecl?.kind === "service");
    (rDecl.methods as unknown[])[0] = {
      ...rDecl.methods[0]!,
      replayability: "readonly" as const,
    };
    const diags = validateModule(ir, sources);
    assert(
      diags.some((d) =>
        d.code === "validation/003" &&
        d.message.includes("cannot call non-replayable capability")
      ),
      JSON.stringify(diags),
    );
  }
});

Deno.test("effektive.json architecture rules enforce purity, service allow/forbid, and Scope", () => {
  const broken = check({
    "effektive.json": JSON.stringify({
      architecture: [
        { from: "domain", pure: true },
        {
          from: "ports",
          allowServices: ["ports#AllowedPort"],
          forbidScope: true,
        },
        {
          from: "usecase",
          forbidServices: ["ports#DbPool"],
          forbidScope: true,
        },
      ],
    }),
    "ports.eff": `
export type Int = int
export error E = { msg: string }
export service AllowedPort {
  get(): Int
}
export service DbPool {
  acquire(): Int
}
export service AuditPort {
  ping(): void
}
export const disallowedCall = (): void with AuditPort.ping ~> AuditPort.ping()
`,
    "domain.eff": `
import { Int, E, AllowedPort } from "./ports.eff"
export const failPure = (): Int ~> fail(E({ msg: "bad" }))
export const usePure = (): Int with AllowedPort.get ~> AllowedPort.get()
export const badConst: Layer<AllowedPort> = layer(AllowedPort, { get: () => 1 })
`,
    "domain2.eff": `
import { AllowedPort } from "./ports.eff"
export const leakLayer = (): Layer<AllowedPort> =>
  layer(AllowedPort, { get: () ~> AllowedPort.get() })
`,
    "usecase.eff": `
import { AuditPort, DbPool, Int } from "./ports.eff"
export const runUseCase = (): Int with AuditPort.ping | DbPool.acquire | Scope ~> {
  forkScoped(AuditPort.ping())
  DbPool.acquire()
}
`,
  });
  const archDiags = broken.diagnostics.filter((d) =>
    d.code === "requirement-contract/004"
  );
  assert(
    archDiags.some((d) =>
      d.span.source === "domain.eff" && d.message.includes("failPure")
    ),
  );
  assert(
    archDiags.some((d) =>
      d.span.source === "domain.eff" && d.message.includes("usePure")
    ),
  );
  assert(
    archDiags.some((d) =>
      d.span.source === "ports.eff" && d.message.includes("does not allow")
    ),
  );
  assert(
    archDiags.some((d) =>
      d.span.source === "usecase.eff" && d.message.includes("DbPool.acquire")
    ),
  );
  assert(
    archDiags.some((d) =>
      d.span.source === "usecase.eff" && d.message.includes("Scope")
    ),
  );

  // Verify pure: true rejects effectful/Stream/Sink/failure constants and returns, while allowing pure Int/literal/error/Schedule constants
  const badEffectConst = check({
    "effektive.json": JSON.stringify({
      architecture: [{ from: "domain", pure: true }],
    }),
    "domain.eff": `
export type Int = int
export type Text = string
export type Tag = "a" | "b"
export error Boom = { msg: string }
export const okInt: Int = 1
export const okTag: Tag = "a"
export const okErr: Boom = Boom({ msg: "ok" })
export const okSched: RetrySchedule<Boom> = retrySchedule((_e, _n) => None)
const helperFn: (x: Int) => Int = (x) => x + 1
export const okFnConst: (x: Int) => Int = helperFn
export const badEffect: Effect<Int, Boom> = defer(fail(Boom({ msg: "x" })))
export const badStream: Stream<Int, Boom> = unfold(0, (n) ~> if (n < 1) { Some([n, n + 1]) } else { fail(Boom({ msg: "s" })) })
export const badSink: Sink<Int, void, Int> = sinkForEach((_x) ~> { log("sink") })
export const badPureReturningEffect = (): Effect<Int, Boom> => defer(fail(Boom({ msg: "x" })))
export const badPureReturningFallibleClosure = (): (() ~> Int fails Boom) ~> () ~> fail(Boom({ msg: "c" }))
export const pureFnTuple = (x: Int): [Effect<Int, Boom>] => [defer(fail(Boom({ msg: "t" })))]
export const badPureFn = (x: Int): Int => x + 1
`,
  });
  const pureConstDiags = badEffectConst.diagnostics.filter((d) =>
    d.code === "requirement-contract/004"
  );
  for (
    const expectedBad of [
      "badEffect",
      "badStream",
      "badSink",
      "badPureReturningEffect",
      "badPureReturningFallibleClosure",
      "pureFnTuple",
    ]
  ) {
    assert(
      pureConstDiags.some((d) => d.message.includes(expectedBad)),
      `missing pure violation for ${expectedBad}: ${
        JSON.stringify(pureConstDiags)
      }`,
    );
  }
  for (
    const expectedOk of [
      "okInt",
      "okTag",
      "okErr",
      "okSched",
      "okFnConst",
      "badPureFn",
    ]
  ) {
    assert(
      !pureConstDiags.some((d) => d.message.includes(expectedOk)),
      `unexpected pure violation for ${expectedOk}: ${
        JSON.stringify(pureConstDiags)
      }`,
    );
  }

  // Verify constant pure rule violation (returning a Layer that captures another service)
  const badConst = check({
    "effektive.json": JSON.stringify({
      architecture: [{ from: "domain", pure: true }],
    }),
    "ports.eff": `
export type Int = int
export service A {
  idempotent get(): Int
}
export service B {
  idempotent put(x: Int): Int
}
`,
    "domain.eff": `
import { A, B } from "./ports.eff"
export const leaked: Layer<B, never, A.get> =
  layer(B, { put: (x) ~> A.get() + x })
`,
  });
  assert(
    badConst.diagnostics.some((d) =>
      d.code === "requirement-contract/004" &&
      d.message.includes("leaked") &&
      d.message.includes("pure")
    ),
    JSON.stringify(badConst.diagnostics),
  );
});

Deno.test("effektive.json invalid architecture configs produce config errors or module/001 diagnostics, and Program invalidates cache", () => {
  const program = Program(undefined);
  for (
    const raw of [
      '{"architecture": 123}',
      '{"architecture": [1]}',
      '{"architecture": [{}]}',
      '{"architecture": [{"from": "../bad"}]}',
      '{"architecture": [{"from": "core", "pure": "yes"}]}',
      '{"architecture": [{"from": "core", "forbidScope": 1}]}',
      '{"architecture": [{"from": "core", "allowServices": "bad"}]}',
      '{"architecture": [{"from": "core", "forbidServices": [1]}]}',
      '{"architecture": [{"from": "core", "forbidServices": ["bad"]}]}',
      '{"architecture": [{"from": "core", "allowServices": ["a#b#c"]}]}',
      '{"architecture": [{"from": "core", "allowServices": ["#S"]}]}',
    ]
  ) {
    assertEquals(
      program.update({ set: { "effektive.json": raw } }).ok,
      false,
      raw,
    );
  }

  // Wildcard service patterns (`*` and `sub/ports#*`) and `pure: false`
  const subCheck = check({
    "effektive.json": JSON.stringify({
      architecture: [
        {
          from: "sub/*",
          pure: false,
          forbidScope: false,
          allowServices: ["*"],
        },
        { from: "other/**", allowServices: ["sub/ports#*"] },
      ],
    }),
    "sub/ports.eff": `
export type Int = int
export service S { readonly ping(): Int }
`,
    "other/use.eff": `
import { Int, S } from "../sub/ports.eff"
export const ok = (): Int with S.ping ~> S.ping()
`,
  });
  assertEquals(subCheck.diagnostics, []);

  const unknownKey = check({
    "effektive.json": JSON.stringify({
      architecture: [{ from: "core", extraKey: 1 }],
    }),
    "core.eff": `export type Int = int\n`,
  });
  assert(
    unknownKey.diagnostics.some((d) =>
      d.code === "module/001" && d.message.includes("extraKey")
    ),
  );

  // Incremental cache invalidation when `architecture` rules change
  const prog = Program(undefined);
  const r1 = prog.update({
    set: {
      "effektive.json": "{}\n",
      "m.eff":
        `export type Num = number\nexport const f = (): Num ~> { log("hi"); 1 }\n`,
    },
  });
  assert(r1.ok);
  assertEquals(r1.value.diagnostics, []);
  const r2 = prog.update({
    set: {
      "effektive.json": JSON.stringify({
        architecture: [{ from: "m", pure: true }],
      }),
    },
  });
  assert(r2.ok);
  assert(
    r2.value.diagnostics.some((d) => d.code === "requirement-contract/004"),
  );
});

Deno.test("analyzeArchitectureMatrix classifies uncoupled, decoupled, coupled, and formats cleanly via CLI", async () => {
  // 1. Uncoupled (only pure or disjoint ports)
  const uncoupled = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service A {
  go(): Int
}
export service B {
  readonly view(): Int
}
export const pureFn = (x: Int): Int => x + 1
export const fnA = (): Int with A.go ~> A.go()
export const fnB = (): Int with B.view ~> B.view()
`,
  });
  const m1 = uncoupled.architectureMatrix();
  assertEquals(m1.classification, "uncoupled");
  assertStringIncludes(formatArchitectureMatrix(m1), "(uncoupled)");

  // 2. Coupled (overlapping write services on non-subset rows)
  const coupled = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service S1 {
  write1(): Int
}
export service S2 {
  write2(): Int
}
export service S3 {
  write3(): Int
}
export const frA = (): Int with S1.write1 | S2.write2 ~> S1.write1() + S2.write2()
export const frB = (): Int with S1.write1 | S3.write3 ~> S1.write1() + S3.write3()
`,
  });
  const m2 = coupled.architectureMatrix();
  assertEquals(m2.classification, "coupled");
  assertEquals(m2.coupled, [{
    left: "m#frA",
    right: "m#frB",
    shared: ["m#S1"],
  }]);
  const txt2 = formatArchitectureMatrix(m2);
  assertStringIncludes(txt2, "coupled pairs:");
  assertStringIncludes(txt2, "m#frA <-> m#frB on m#S1");

  // 3. Decoupled (lower triangular)
  const decoupled = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service S1 {
  idempotent step1(): Int
}
export service S2 {
  step2(): Int
}
export const base = (): Int with S1.step1 ~> S1.step1()
export const top = (): Int with S1.step1 | S2.step2 ~> S1.step1() + S2.step2()
`,
  });
  const m3 = decoupled.architectureMatrix();
  assertEquals(m3.classification, "decoupled");
  assertEquals(
    analyzeArchitectureMatrix(
      {
        modules: new Map(),
      } as unknown as Parameters<typeof analyzeArchitectureMatrix>[0],
    ).rows,
    [],
  );

  // 4. Shared readonly service stays uncoupled & multi-method aggregation merges R+I -> I, I+W -> W
  const readonlyShared = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service Config {
  readonly read(): Int
  idempotent touch(): Int
  mutate(): Int
}
export const f1 = (): Int with Config.read ~> Config.read()
export const f2 = (): Int with Config.read | Config.touch ~> Config.read() + Config.touch()
export const f3 = (): Int with Config.read | Config.touch | Config.mutate ~>
  Config.read() + Config.touch() + Config.mutate()
`,
  });
  const mRead = readonlyShared.architectureMatrix();
  assertEquals(
    mRead.rows.find((r) => r.name === "f1")?.deps.get("m#Config"),
    "R",
  );
  assertEquals(
    mRead.rows.find((r) => r.name === "f2")?.deps.get("m#Config"),
    "I",
  );
  assertEquals(
    mRead.rows.find((r) => r.name === "f3")?.deps.get("m#Config"),
    "W",
  );
  assertEquals(mRead.classification, "decoupled");

  const purelySharedReadonly = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service Config { readonly read(): Int }
export const f1 = (): Int with Config.read ~> Config.read()
export const f2 = (): Int with Config.read ~> Config.read()
`,
  });
  assertEquals(
    purelySharedReadonly.architectureMatrix().classification,
    "uncoupled",
  );

  // Shared readonly/write overlap with disjoint extra ports IS coupled!
  const readerWriterCoupled = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service Config { readonly read(): Int; write(): Int }
export service A { a(): Int }
export service B { b(): Int }
export const readerA = (): Int with Config.read | A.a ~> Config.read() + A.a()
export const writerB = (): Int with Config.write | B.b ~> Config.write() + B.b()
export const writeFirst = (): Int with Config.write | A.a ~> Config.write() + A.a()
export const zreadSecond = (): Int with Config.read | B.b ~> Config.read() + B.b()
`,
  });
  assertEquals(
    readerWriterCoupled.architectureMatrix().classification,
    "coupled",
  );
  assert(
    readerWriterCoupled.architectureMatrix().coupled.some((pair) =>
      pair.left === "m#writeFirst" && pair.right === "m#zreadSecond" &&
      pair.shared[0] === "m#Config"
    ),
  );

  // 5. CLI `--matrix` output check (1 export 1 dep + suppressed on diagnostic failure)
  const io = memoryIo(under("/proj", {
    "effektive.json": "{}\n",
    "m.eff": `
export type Num = number
export service S { idempotent op(): Num }
export const ok = (): Num with S.op ~> S.op()
`,
  }));
  assertEquals(await main(["check", "/proj", "--matrix"], io.io), 0);
  const out = io.out.join("");
  assertStringIncludes(
    out,
    "Axiomatic Design Matrix (uncoupled): 1 export, 1 dependency",
  );

  const errIo = memoryIo(under("/proj", {
    "effektive.json": "{}\n",
    "m.eff": `export const broken = (): number => 1\n`,
  }));
  assertEquals(await main(["check", "/proj", "--matrix"], errIo.io), 1);
  assertEquals(errIo.out.join("").includes("Axiomatic Design Matrix"), false);

  // 6. Equal mutable dependency sets, opposing R/W subsets, and delegation wrappers
  const equalMutable = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service S1 { w1(): Int }
export service S2 { w2(): Int }
export const f1 = (): Int with S1.w1 | S2.w2 ~> S1.w1() + S2.w2()
export const f2 = (): Int with S1.w1 | S2.w2 ~> S1.w1() + S2.w2()
`,
  }).architectureMatrix();
  assertEquals(equalMutable.classification, "coupled");
  assertEquals(equalMutable.coupled, [{
    left: "m#f1",
    right: "m#f2",
    shared: ["m#S1", "m#S2"],
  }]);

  const opposingRW = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service A { readonly r(): Int; w(): Int }
export service B { readonly r(): Int; w(): Int }
export service C { w(): Int }
export const left = (): Int with A.r | B.w ~> A.r() + B.w()
export const right = (): Int with A.w | B.r | C.w ~> A.w() + B.r() + C.w()
`,
  }).architectureMatrix();
  assertEquals(opposingRW.classification, "coupled");
  assertEquals(opposingRW.coupled, [{
    left: "m#left",
    right: "m#right",
    shared: ["m#A", "m#B"],
  }]);

  const delegated = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service S { w(): Int }
export const inner = (): Int with S.w ~> S.w()
export const outer = (): Int with S.w ~> inner()
`,
  }).architectureMatrix();
  assertEquals(delegated.classification, "decoupled");
  assertEquals(delegated.coupled, []);
});

Deno.test("DD0 regressions: layer/retry/lower guards and remaining forged validator rejections", () => {
  // 1. layerAcquireInfo mutable Set leak no longer pollutes later Sink records
  const afterLayer = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service S { idempotent get(): Int }
export service Db { write(): void }
export const testAfterLayer = (): void ~> {
  const _l: Layer<S> = layer(S, { get: () => 1 })
  const _rec: { get: () ~> Int } = { get: () ~> { Db.write(); 1 } }
  log("ok")
}
`,
  });
  assert(
    afterLayer.diagnostics.some((d) =>
      d.code === "type-mismatch/003" && d.message.includes("field `get`")
    ),
    JSON.stringify(afterLayer.diagnostics),
  );

  // 3. layer acquisition discharges Scope cleanly in checker and validator
  const scopedLayer = validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export service Note { write(): void }
export service Bg { idempotent ping(): Int }
export const bg: Layer<Bg, never, Note.write> = layer(Bg, {
  forkScoped(Note.write())
  { ping: () => 1 }
})
`,
  });
  assertEquals(scopedLayer.diagnostics, []);

  // 4. retry rejects unannotated capability and Scope inside while callbacks
  const retryPredicates = check({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Bool = boolean
export error E = {}
export service S { readonly read(): Int fails E; unsafe(e: E): Bool }
export const w = (): Int fails E with S.read | S.unsafe ~>
  retry(S.read(), { while: (e) ~> S.unsafe(e) })
export const u = (): Int fails E with S.read | Scope ~>
  retry(S.read(), { while: (_e) ~> { forkScoped(1); !true } })
`,
  });
  const retryCodes = retryPredicates.diagnostics.filter((d) =>
    d.code === "requirement-contract/003"
  );
  assert(retryCodes.length >= 2, JSON.stringify(retryPredicates.diagnostics));

  // 5. positional builtin preserves refinement proofs across lower + validator
  const proofsPreserved = validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type AnyInt = int where (n) => n >= n
export const f = (): AnyInt ~> uninterruptible(1)
`,
  });
  assertEquals(proofsPreserved.diagnostics, []);

  // 6. Validator forged-IR checks for retry predicate result, None/Some on non-option, and sort/all prelude shapes
  const rev = validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export type Bool = boolean
export error E = {}
export service S { readonly next(): Int fails E }
export const retryWhile = (): Int fails E with S.next ~>
  retry(S.next(), { while: (_e: E) => true })
export const matchOpt = (o: Option<Int>): Int =>
  match o { Some(x) => x, None => 0 }
export const sortFn = (xs: Int[]): Int[] => sort(xs)
export const allFn = (xs: Effect<Int>[]): Int[] ~> all(xs)
`,
  });
  const baseIr = rev.lowered("m");
  assert(baseIr !== undefined && baseIr.ok);
  const sources = rev.sourceTexts();
  const clone = (): ModuleIR => JSON.parse(JSON.stringify(baseIr.value));

  // 6a. effect.ts:451 (retry while non-boolean result in forged IR)
  {
    const ir = clone();
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "retryWhile"
    );
    assert(fn?.kind === "function" && fn.body.kind === "retry-with-schedule");
    const optType = fn.body.options.type;
    assert(optType.kind === "record");
    const whileType = optType.fields[0].type;
    assert(whileType.kind === "function");
    (whileType as { result: unknown }).result = {
      kind: "primitive",
      name: "int",
    };
    const diags = validateModule(ir, sources);
    assert(
      diags.some((d) => d.message.includes("needs a boolean result")),
      JSON.stringify(diags),
    );
  }

  // 6b. expr.ts:2276,2325 (Some/None patterns against non-option subject)
  {
    const ir = clone();
    const fn = ir.declarations.find((d) =>
      d.kind === "function" && d.name === "matchOpt"
    );
    assert(fn?.kind === "function" && fn.body.kind === "match");
    (fn.parameters[0] as { type: unknown }).type = {
      kind: "primitive",
      name: "int",
    };
    (fn.body.subject as { type: unknown }).type = {
      kind: "primitive",
      name: "int",
    };
    const diags = validateModule(ir, sources);
    assert(
      diags.some((d) => d.message.includes("Some")) &&
        diags.some((d) => d.message.includes("None")),
      JSON.stringify(diags),
    );
  }

  // 6c. import_checks.ts:206,236 (sort wrong return type & all invalid param count)
  {
    const ir = clone();
    const prelude = ir.imports.find((i) => i.module === "effektive:prelude");
    assert(prelude !== undefined);
    const sortVal = prelude.values.find((v) =>
      v.name.startsWith("$builtin/sort/")
    );
    assert(sortVal !== undefined && sortVal.type.kind === "function");
    (sortVal.type as { result: unknown }).result = {
      kind: "primitive",
      name: "string",
    };
    const allVal = prelude.values.find((v) =>
      v.name.startsWith("$builtin/all/")
    );
    assert(allVal !== undefined && allVal.type.kind === "function");
    (allVal.type as unknown as { parameters: unknown[] }).parameters = [];
    const diags = validateModule(ir, sources);
    assert(
      diags.some((d) => d.message.includes("returns the array type")) &&
        diags.some((d) => d.message.includes("invalid parameter count")),
      JSON.stringify(diags),
    );
  }
});

const WRITTEN_CONTRACTS = JSON.stringify({
  architecture: [{ from: "core", writtenContracts: true }],
});

const FAILING_EXPORT = `export type Int = int
export error Bad = { reason: string }
export const f = (n: Int): Int ~>`;

const POOL_PORTS = `export type Int = int
export service Pool {
  idempotent query(n: Int): Int
}
`;

Deno.test("writtenContracts requires a written fails clause and names the inferred one", () => {
  const revision = check({
    "effektive.json": WRITTEN_CONTRACTS,
    "core.eff":
      `${FAILING_EXPORT} if (n < 0) { fail(Bad({ reason: "n" })) } else { n }\n`,
  });
  assertEquals(revision.diagnostics, [{
    code: "requirement-contract/004",
    category: "requirement-contract",
    severity: "error",
    message:
      "`f` has no `fails` clause, which the `architecture` rule for `core` requires: write `fails Bad`",
    span: { source: "core.eff", start: 73, end: 74 },
  }]);
});

Deno.test("writtenContracts names an empty inferred failure set as fails never", () => {
  const revision = check({
    "effektive.json": WRITTEN_CONTRACTS,
    "core.eff": "export type Int = int\nexport const g = (n: Int): Int => n\n",
  });
  assertEquals(revision.diagnostics, [{
    code: "requirement-contract/004",
    category: "requirement-contract",
    severity: "error",
    message:
      "`g` has no `fails` clause, which the `architecture` rule for `core` requires: write `fails never`",
    span: { source: "core.eff", start: 35, end: 36 },
  }]);
});

Deno.test("writtenContracts accepts an export that writes its fails clause", () => {
  const revision = check({
    "effektive.json": WRITTEN_CONTRACTS,
    "core.eff": `${
      FAILING_EXPORT.replace("Int ~>", "Int fails Bad ~>")
    } if (n < 0) { fail(Bad({ reason: "n" })) } else { n }\n`,
  });
  assertEquals(revision.diagnostics, []);
});

Deno.test("writtenContracts keeps a written fails clause as the checked bound", () => {
  const revision = check({
    "effektive.json": WRITTEN_CONTRACTS,
    "core.eff": `export type Int = int
export error Bad = { reason: string }
export error Worse = { reason: string }
export const f = (n: Int): Int fails Bad ~> if (n < 0) { fail(Bad({ reason: "n" })) } else { fail(Worse({ reason: "n" })) }
`,
  });
  assertEquals(revision.diagnostics, [{
    code: "failure-contract/001",
    category: "failure-contract",
    severity: "error",
    message:
      "the body can fail with Worse, which the `fails` clause does not list",
    span: { source: "core.eff", start: 144, end: 223 },
    related: [{
      message: "can fail with `Worse` here",
      span: { source: "core.eff", start: 193, end: 221 },
    }],
  }]);
});

Deno.test("writtenContracts accepts an export that writes its fails and with clauses", () => {
  const revision = check({
    "effektive.json": WRITTEN_CONTRACTS,
    "ports.eff": POOL_PORTS,
    "core.eff": `import { Int, Pool } from "./ports.eff"
export const f = (n: Int): Int fails never with Pool.query ~> Pool.query(n)
`,
  });
  assertEquals(revision.diagnostics, []);
});

Deno.test("writtenContracts leaves a module that no rule matches alone", () => {
  const revision = check({
    "effektive.json": WRITTEN_CONTRACTS,
    "other.eff":
      `${FAILING_EXPORT} if (n < 0) { fail(Bad({ reason: "n" })) } else { n }\n`,
  });
  assertEquals(revision.diagnostics, []);
});

Deno.test("writtenContracts leaves exported constants and local functions alone", () => {
  const revision = check({
    "effektive.json": WRITTEN_CONTRACTS,
    "core.eff": `export type Int = int
export const answer: Int = 42
const helper = (n: Int): Int => n
`,
  });
  assertEquals(revision.diagnostics, []);
});

Deno.test("writtenContracts must be boolean", () => {
  const updated = Program(undefined).update({
    set: {
      "effektive.json":
        '{"architecture": [{"from": "core", "writtenContracts": "yes"}]}',
    },
  });
  assertEquals(updated, {
    ok: false,
    error: {
      tag: "invalid-shape",
      path: "effektive.json",
      message: "architecture entry 1 `writtenContracts` must be boolean",
    },
  });
});

Deno.test("forbidClock and forbidRandom reject direct and transitive uses across modules", () => {
  const config = JSON.stringify({
    architecture: [{
      from: "deterministic",
      forbidClock: true,
      forbidRandom: true,
    }],
  });
  const revision = check({
    "effektive.json": config,
    "helpers.eff": `export type Int = int
export type Num = number
export error Retryable = {}
const policy: RetrySchedule<Retryable> = retrySchedule((_e: Retryable, n: Int) => Some(n * 5ms))
export const readTime = (): Instant ~> now()
export const pause = (): void ~> sleep(5ms)
export const bounded = (): Int fails TimeoutError ~> timeout(1, 5ms)
export const delayedRetry = (): Int fails Retryable ~> retry(fail(Retryable({})), { schedule: policy })
export const countedRetry = (): Int fails Retryable ~> retry(fail(Retryable({})), { times: 2 })
export const roll = (): Num ~> random()
export const pick = (): Int ~> randomInt(1, 10)
`,
    "deterministic.eff":
      `import { Int, Num, Retryable, readTime, pause, bounded, delayedRetry, countedRetry, roll, pick } from "./helpers.eff"
export const directNow = (): Instant ~> now()
export const transitiveTime = (): Instant ~> readTime()
export const transitiveSleep = (): void ~> pause()
export const transitiveTimeout = (): Int fails TimeoutError ~> bounded()
export const transitiveScheduledRetry = (): Int fails Retryable ~> delayedRetry()
export const okCountedRetry = (): Int fails Retryable ~> countedRetry()
export const directRandom = (): Num ~> random()
export const transitiveRoll = (): Num ~> roll()
export const transitivePick = (): Int ~> pick()
export const deferredClock: Effect<Instant> = defer(now())
export const deferredRandom: Effect<Num> = defer(random())
`,
  });
  const found = revision.diagnostics.map((d) => ({
    code: d.code,
    message: d.message,
    hasRelated: (d.related?.length ?? 0) > 0,
  }));
  const msg = (name: string, kind: "Clock" | "Random") => ({
    code: "requirement-contract/004",
    message:
      `\`${name}\` uses runtime \`${kind}\`, which the \`architecture\` rule for \`deterministic\` forbids`,
    hasRelated: true,
  });
  assertEquals(found, [
    msg("directNow", "Clock"),
    msg("transitiveTime", "Clock"),
    msg("transitiveSleep", "Clock"),
    msg("transitiveTimeout", "Clock"),
    msg("transitiveScheduledRetry", "Clock"),
    msg("directRandom", "Random"),
    msg("transitiveRoll", "Random"),
    msg("transitivePick", "Random"),
    msg("deferredClock", "Clock"),
    msg("deferredRandom", "Random"),
  ]);
});

Deno.test("forbidClock and forbidRandom reject non-boolean config values", () => {
  for (const field of ["forbidClock", "forbidRandom"] as const) {
    const updated = Program(undefined).update({
      set: {
        "effektive.json": JSON.stringify({
          architecture: [{ from: "core", [field]: "yes" }],
        }),
      },
    });
    assertEquals(updated, {
      ok: false,
      error: {
        tag: "invalid-shape",
        path: "effektive.json",
        message: `architecture entry 1 \`${field}\` must be boolean`,
      },
    });
  }
});

Deno.test("architecture matrix surfaces Clock and Random columns alongside user service Clock", () => {
  const revision = check({
    "effektive.json": "{}",
    "ports.eff": `export service Clock {
  readonly read(): Instant
}
`,
    "app.eff": `import { Clock } from "./ports.eff"
export type Num = number
export const fromPort = (): Instant with Clock.read ~> Clock.read()
export const fromRuntime = (): Instant ~> now()
export const fromDice = (): Num ~> random()
`,
  });
  assertEquals(revision.diagnostics, []);
  const matrix = revision.architectureMatrix();
  assertEquals(matrix.coupled, []);
  assertEquals(matrix.classification, "uncoupled");
  assertEquals(
    formatArchitectureMatrix(matrix),
    [
      "Axiomatic Design Matrix (uncoupled): 3 exports, 3 dependencies",
      "FR               Mode    Random  ports#Clock  Clock",
      "app#fromDice     effect  N       .            .",
      "app#fromPort     effect  .       R            .",
      "app#fromRuntime  effect  .       .            C",
      "legend: R=readonly  I=idempotent  W=write  S=Scope  C=Clock  N=Random  D=Declassify  .=none",
      "",
    ].join("\n"),
  );
});

Deno.test("incremental updates recompute forbidClock when an imported callee body changes", () => {
  const program = Program(undefined);
  const first = program.update({
    set: {
      "effektive.json": JSON.stringify({
        architecture: [{ from: "core", forbidClock: true }],
      }),
      "helper.eff": `export type Int = int
export const helper = (): Int ~> { log("ok"); 1 }
`,
      "core.eff": `import { Int, helper } from "./helper.eff"
export const run = (): Int ~> helper()
`,
    },
  });
  assert(first.ok);
  assertEquals(first.value.diagnostics, []);

  const second = program.update({
    set: {
      "helper.eff": `export type Int = int
export const helper = (): Int ~> { sleep(1ms); 1 }
`,
    },
  });
  assert(second.ok);
  assertEquals(
    second.value.diagnostics.map((d) => d.code),
    ["requirement-contract/004"],
  );

  const third = program.update({
    set: {
      "helper.eff": `export type Int = int
export const helper = (): Int ~> { log("ok"); 1 }
`,
    },
  });
  assert(third.ok);
  assertEquals(third.value.diagnostics, []);
});
