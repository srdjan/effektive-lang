import { assert, assertEquals } from "@std/assert";
import {
  checkProject,
  type Diagnostic,
  memoryHost,
  Program,
} from "../src/core/frontend.ts";
import { loweredModule, spanText } from "./helpers.ts";

function checkDiagnostics(
  files: Record<string, string>,
  entries: readonly string[] = ["m.eff"],
): readonly Diagnostic[] {
  const checked = checkProject(memoryHost(files), "", entries);
  assert(checked.ok, JSON.stringify(checked));
  return checked.value.diagnostics;
}

function singleDiagnostics(source: string): readonly Diagnostic[] {
  return checkDiagnostics({ "effektive.json": "{}", "m.eff": source });
}

function validatedDiagnostics(
  source: string,
): readonly Diagnostic[] {
  loweredModule(source);
  return [];
}

Deno.test("retry accepts readonly, idempotent, safe builtins, Ref, and scoped children", () => {
  const source = `type Int = int
type Num = number
type Text = string
service Store {
  readonly read(): Int
  idempotent write(n: Int): void
  readonly idempotent(): Int
}
const policy: RetrySchedule<TimeoutError> = retrySchedule(
  (err: TimeoutError, attempt: Int): Option<Duration> =>
    if (attempt < 2) { Some(1ms) } else { None },
)
export const ok = (count: Ref<Int>): Int fails TimeoutError with Store.read | Store.write | Store.idempotent =>
  retry(() => {
    log("attempt")
    const t = now()
    const u = random()
    const r = randomInt(1, 3)
    sleep(0ms)
    updateRef(count, (n) => n + 1)
    Store.write(getRef(count) + r)
    setRef(count, Store.read() + Store.idempotent())
    const child = scoped(defer(() => {
      forkScoped(defer(() => {
        const _ = t
        u
      }))
      1
    }))
    timeout(() => Store.read() + child, 5ms)
  }, { times: 2, while: (_e) => true, until: (_e) => false, schedule: policy })
`;
  assertEquals(validatedDiagnostics(source), []);
});

Deno.test("retry accepts readonly/idempotent methods inside provide layers when the layer itself is replayable", () => {
  const source = `type Int = int
service Unsafe {
  charge(): Int
}
service Helper {
  readonly read(): Int
}
const SafeLayer = layer(Unsafe, () => {
  const value = Helper.read()
  ({
    charge: () => value,
  })
})
export const ok = (): Int with Helper.read =>
  retry(() => provide(SafeLayer, () => Unsafe.charge()), { times: 2 })
`;
  assertEquals(validatedDiagnostics(source), []);
});

Deno.test("retry rejects direct, transitive, indirect, parameter, piped, and multi-option unannotated capabilities with related spans", () => {
  const directSource = `type Int = int
service Payments { charge(): Int }
export const f = (): Int with Payments.charge =>
  retry(() => Payments.charge(), { times: 2 })
`;
  const direct = singleDiagnostics(directSource);
  assertEquals(direct.length, 1);
  assertEquals(direct[0].code, "requirement-contract/003");
  assert(direct[0].message.includes("Payments.charge, which is not declared"));
  assertEquals(
    direct[0].related?.map((r) => spanText(directSource, r.span)),
    ["Payments.charge()"],
  );

  const transitiveSource = `type Int = int
service Payments { charge(): Int }
const helper = (): Int with Payments.charge => Payments.charge()
export const f = (): Int with Payments.charge =>
  retry(() => helper(), { times: 2 })
`;
  const transitive = singleDiagnostics(transitiveSource);
  assertEquals(transitive.length, 1);
  assertEquals(transitive[0].code, "requirement-contract/003");
  assert(
    transitive[0].message.includes("Payments.charge, which is not declared"),
  );
  assertEquals(
    transitive[0].related?.map((r) => spanText(transitiveSource, r.span)),
    ["helper()"],
  );

  const multipleSource = `type Int = int
service Payments { charge(): Int }
service Audit { write(): void }
export const f = (): Int with Payments.charge | Audit.write =>
  retry(() => {
    Audit.write()
    Payments.charge()
  }, { times: 2 })
`;
  const multiple = singleDiagnostics(multipleSource);
  assertEquals(multiple.length, 1);
  assertEquals(multiple[0].code, "requirement-contract/003");
  assert(multiple[0].message.includes("which are not declared"));

  const scheduleForms = `type Int = int
error E = {}
service Payments { charge(): Int fails E }
const policy: RetrySchedule<E> = retrySchedule((_e: E, _a: Int): Option<Duration> => None)
export const s = (): Int fails E with Payments.charge =>
  retry(() => Payments.charge(), { schedule: policy })
export const w = (): Int fails E with Payments.charge =>
  retry(() => Payments.charge(), { while: (_e: E) => true })
export const u = (): Int fails E with Payments.charge =>
  retry(() => Payments.charge(), { until: (_e: E) => true })
`;
  assertEquals(
    singleDiagnostics(scheduleForms).map((d) => d.code),
    [
      "requirement-contract/003",
      "requirement-contract/003",
      "requirement-contract/003",
    ],
  );

  const indirectParamAndPipe = `type Int = int
service Payments { charge(): Int }
const runCharge = (): Int with Payments.charge => Payments.charge()
export const indirect = (): Int with Payments.charge =>
  retry(runCharge, { times: 2 })
export const param = (job: () => Int with Payments.charge): Int with Payments.charge =>
  retry(job, { times: 2 })
export const piped = (): Int with Payments.charge =>
  (() => Payments.charge()) |> retry({ times: 2 })
`;
  const indirectDiags = singleDiagnostics(indirectParamAndPipe);
  assertEquals(
    indirectDiags.map((d) => d.code),
    [
      "requirement-contract/003",
      "requirement-contract/003",
      "requirement-contract/003",
    ],
  );
  assertEquals(indirectDiags[0].related, undefined);
});

Deno.test("retry distinguishes a method literally named idempotent from a readonly-modified idempotent method", () => {
  const source = `type Int = int
service S {
  idempotent(): Int
  readonly idempotent2(): Int
}
export const bad = (): Int with S.idempotent =>
  retry(() => S.idempotent(), { times: 1 })
export const good = (): Int with S.idempotent2 =>
  retry(() => S.idempotent2(), { times: 1 })
`;
  const diags = singleDiagnostics(source);
  assertEquals(diags.map((d) => d.code), ["requirement-contract/003"]);
  assert(diags[0].message.includes("S.idempotent"));
});

Deno.test("retry rejects unscoped Scope alongside unsafe capabilities and checks provide layer requirements", () => {
  const scopeAndCapSource = `type Int = int
service Audit { write(): void }
export const f = (): void with Audit.write =>
  scoped(defer(() =>
    retry(() => {
      Audit.write()
      forkScoped(defer(() => 1))
    }, { times: 2 })
  ))
`;
  const scopeAndCap = singleDiagnostics(scopeAndCapSource);
  assertEquals(
    scopeAndCap.map((d) => d.code),
    ["requirement-contract/003", "requirement-contract/003"],
  );
  assert(scopeAndCap[0].message.includes("Audit.write"));
  assert(scopeAndCap[1].message.includes("unscoped `Scope`"));
  assertEquals(
    scopeAndCap[1].related?.map((r) => spanText(scopeAndCapSource, r.span)),
    ["forkScoped(defer(() => 1))"],
  );

  const unsafeLayer = `type Int = int
service Target { run(): Int }
service Audit { write(): Int }
const BadLayer = layer(Target, () => {
  const value = Audit.write()
  ({
    run: () => value,
  })
})
export const f = (): Int with Audit.write =>
  retry(() => provide(BadLayer, () => Target.run()), { times: 2 })
`;
  const layerDiags = singleDiagnostics(unsafeLayer);
  assertEquals(layerDiags.map((d) => d.code), ["requirement-contract/003"]);
  assert(layerDiags[0].message.includes("Audit.write"));
  assert(!layerDiags[0].message.includes("Target.run"));
});

Deno.test("incremental updates reflect cross-module replayability modifier changes in retry", () => {
  const app = `import { Store } from "./dep.eff"
export const saveUser = (): void with Store.save =>
  retry(() => Store.save(), { times: 2 })
`;
  const program = Program("");
  const first = program.update({
    set: {
      "effektive.json": "{}",
      "dep.eff": "export service Store { save(): void }\n",
      "app.eff": app,
    },
  });
  assert(first.ok);
  assertEquals(
    first.value.diagnostics.map((d) => d.code),
    ["requirement-contract/003"],
  );

  const second = program.update({
    set: {
      "dep.eff": "export service Store { idempotent save(): void }\n",
    },
  });
  assert(second.ok);
  assertEquals(second.value.diagnostics, []);

  const third = program.update({
    set: {
      "dep.eff": "export service Store { save(): void }\n",
    },
  });
  assert(third.ok);
  assertEquals(
    third.value.diagnostics.map((d) => d.code),
    ["requirement-contract/003"],
  );
});
