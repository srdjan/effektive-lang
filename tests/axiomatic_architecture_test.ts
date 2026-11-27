// Fast suite covering dependency-capturing `layer(...)`, checked replayability
// across layers, vertical `provide(depLayer, targetLayer)`, `effektive.json`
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
imports Pool from "./ports.eff"
imports Reader from "./ports.eff"
imports Repo from "./ports.eff"
import { Int } from "./ports.eff"
export const saveWithPool = (n: Int): Int => Pool.query(n)
export const RepoLive: Layer<Repo, never, Pool | Reader> =
  layer(Repo, () => ({
    save: n => saveWithPool(n),
    peek: () => Reader.read(),
  }))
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
  layer(IdemTarget, () => ({
    save: n => {
      forkScoped(defer(() => Audit.ping()))
      n
    },
  }))
`,
  });
  assert(
    scopeRev.diagnostics.some((d) =>
      d.code === "type-mismatch/010" &&
      d.message.includes("cannot require `Scope`")
    ),
    JSON.stringify(scopeRev.diagnostics),
  );

  // 2. Method cannot require a method it provides
  const selfRev = check({
    "effektive.json": "{}\n",
    "m.eff": `${baseHeader}
export const BadSelf: Layer<IdemTarget> =
  layer(IdemTarget, () => ({
    save: n => IdemTarget.save(n),
  }))
`,
  });
  assert(
    selfRev.diagnostics.some((d) =>
      d.code === "type-mismatch/010" &&
      d.message.includes("cannot require a method it provides")
    ),
    JSON.stringify(selfRev.diagnostics),
  );

  // 3. `idempotent` method cannot call unannotated capability
  const idemRev = check({
    "effektive.json": "{}\n",
    "m.eff": `${baseHeader}
export const BadIdem: Layer<IdemTarget, never, Unannotated> =
  layer(IdemTarget, () => ({
    save: n => Unannotated.mutate(n),
  }))
`,
  });
  assert(
    idemRev.diagnostics.some((d) =>
      d.code === "requirement-contract/003" &&
      d.message.includes("IdemTarget.save")
    ),
    JSON.stringify(idemRev.diagnostics),
  );

  // 4. `readonly` method cannot call `idempotent` or unannotated capability
  const readonlyRev = check({
    "effektive.json": "{}\n",
    "m.eff": `${baseHeader}
export const BadRead: Layer<ReadTarget, never, BothPool> =
  layer(ReadTarget, () => ({
    get: () => BothPool.write(1),
  }))
`,
  });
  assert(
    readonlyRev.diagnostics.some((d) =>
      d.code === "requirement-contract/003" &&
      d.message.includes("ReadTarget.get") &&
      d.message.includes("readonly")
    ),
    JSON.stringify(readonlyRev.diagnostics),
  );
});

Deno.test("vertical provide(depLayer, targetLayer) discharges provided services cleanly", () => {
  const rev = validateOk({
    "effektive.json": "{}\n",
    "m.eff": `
export type Int = int
export error PoolDown = { reason: string }
export error RepoDown = { code: Int }
export service Pool {
  idempotent query(n: Int): Int fails PoolDown
}
export service Metrics {
  readonly inc(): void
}
export service Repo {
  idempotent save(n: Int): Int fails RepoDown
}
export const PoolLive: Layer<Pool> = layer(Pool, () => ({ query: n => n + 1 }))
export const RepoFromPool: Layer<Repo, never, Pool | Metrics> =
  layer(Repo, () => ({
    save: n => {
      Metrics.inc()
      try { Pool.query(n) } catch { PoolDown(_e) => fail(RepoDown({ code: 500 })) }
    },
  }))
export const PartiallyWired: Layer<Repo, never, Metrics> =
  provide(PoolLive, RepoFromPool)
export const PipedWired: Layer<Repo, never, Metrics> =
  PoolLive |> provide(RepoFromPool)
export const runWithMetrics = (): Int fails RepoDown with Metrics =>
  provide(PartiallyWired, () => Repo.save(41))
`,
  });
  assert(rev.moduleNames().includes("m"));
});

Deno.test("independent validator catches forged layer/provide-layer invariant breaks", () => {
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
export const PoolLive: Layer<Pool> = layer(Pool, () => ({ query: n => n }))
export const RepoFromPool: Layer<Repo, never, Pool> =
  layer(Repo, () => ({ save: n => Pool.query(n) }))
export const Wired: Layer<Repo> = provide(PoolLive, RepoFromPool)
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
    assert(acq.kind === "closure");
    const rec = acq.body;
    assert(rec.kind === "record");
    const saveFn = rec.fields[0].value.type;
    assert(saveFn.kind === "function");
    (saveFn.effects.requirements as string[]).push("cap:effect/Scope");
    assert(validateModule(ir, sources).length > 0);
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
    assert(acq.kind === "closure");
    const rec = acq.body;
    assert(rec.kind === "record");
    const saveFn = rec.fields[0].value.type;
    assert(saveFn.kind === "function");
    (saveFn.effects.requirements as string[]).push("cap:m#Repo.save");
    assert(validateModule(ir, sources).length > 0);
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
    assert(acq.kind === "closure");
    const rec = acq.body;
    assert(rec.kind === "record");
    const saveFn = rec.fields[0].value.type;
    assert(saveFn.kind === "function");
    (saveFn.effects.requirements as string[])[0] = "cap:m#Unannotated.fire";
    assert(validateModule(ir, sources).length > 0);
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
    assert(acq.kind === "closure");
    const rec = acq.body;
    assert(rec.kind === "record");
    const qFn = rec.fields[0].value.type;
    assert(qFn.kind === "function");
    (qFn as { result: unknown }).result = { kind: "primitive", name: "string" };
    assert(validateModule(ir, sources).length > 0);
  }

  // Forge 5: provide-layer with non-provider operand
  {
    const ir = clone();
    const wired = ir.declarations.find((d) =>
      d.kind === "constant" && d.name === "Wired"
    );
    assert(wired?.kind === "constant");
    const provideLayer = wired.value;
    assert(provideLayer.kind === "provide-layer");
    (provideLayer as { provider: unknown }).provider = {
      kind: "literal",
      value: 1,
      type: { kind: "primitive", name: "number" },
      execution: "pure",
      effects: { failures: [], requirements: [] },
      span: provideLayer.span,
    };
    assert(validateModule(ir, sources).length > 0);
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
export const disallowedCall = (): void with AuditPort => AuditPort.ping()
`,
    "domain.eff": `
import { Int, E, AllowedPort } from "./ports.eff"
export const failPure = (): Int => fail(E({ msg: "bad" }))
export const usePure = (): Int => AllowedPort.get()
export const badConst: Layer<AllowedPort> = layer(AllowedPort, () => ({ get: () => 1 }))
`,
    "domain2.eff": `
imports AllowedPort from "./ports.eff"
export const leakLayer = (): Layer<AllowedPort> =>
  layer(AllowedPort, () => ({ get: () => AllowedPort.get() }))
`,
    "usecase.eff": `
imports DbPool from "./ports.eff"
imports AuditPort from "./ports.eff"
import { Int } from "./ports.eff"
export const runUseCase = (): Int => {
  forkScoped(defer(() => AuditPort.ping()))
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
imports A from "./ports.eff"
imports B from "./ports.eff"
export const leaked: Layer<B, never, A> =
  layer(B, () => ({ put: x => A.get() + x }))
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
  const badShape = program.update({
    set: { "effektive.json": '{"architecture": 123}' },
  });
  assertEquals(badShape.ok, false);

  const badPattern = program.update({
    set: {
      "effektive.json": JSON.stringify({
        architecture: [{ from: "core", forbidServices: ["bad"] }],
      }),
    },
  });
  assertEquals(badPattern.ok, false);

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
        `export type Num = number\nexport const f = (): Num => { log("hi"); 1 }\n`,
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
export const fnA = (): Int with A.go => A.go()
export const fnB = (): Int with B.view => B.view()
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
export const frA = (): Int with S1 | S2 => S1.write1() + S2.write2()
export const frB = (): Int with S1 | S3 => S1.write1() + S3.write3()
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
export const base = (): Int with S1 => S1.step1()
export const top = (): Int with S1 | S2 => S1.step1() + S2.step2()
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

  // 4. CLI `--matrix` output check
  const io = memoryIo(under("/proj", {
    "effektive.json": "{}\n",
    "m.eff": `export type Num = number\nexport const ok = (): Num => 1\n`,
  }));
  assertEquals(await main(["check", "/proj", "--matrix"], io.io), 0);
  const out = io.out.join("");
  assertStringIncludes(
    out,
    "Axiomatic Design Matrix (uncoupled): 1 export, 0 dependencies",
  );
});
