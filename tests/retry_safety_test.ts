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

Deno.test("retry accepts readonly, idempotent, safe builtins, local Ref writes, outer getRef, and scoped children", () => {
  const source = `type Int = int
type Num = number
type Text = string
type Bool = boolean
service Store {
  readonly read(): Int
  idempotent write(n: Int): void
  readonly idempotent(): Int
}
const policy: RetrySchedule<TimeoutError> = retrySchedule(
  (err: TimeoutError, attempt: Int): Option<Duration> =>
    if (attempt < 2) { Some(1ms) } else { None },
)
export const ok = (count: Ref<Int>, flag: Bool): Int fails TimeoutError with Store.read | Store.write | Store.idempotent ~>
  retry({
    log("attempt")
    const t = now()
    const u = random()
    const r = randomInt(1, 3)
    sleep(0ms)
    const local = makeRef(getRef(count))
    const alias = local
    const chosen = if (flag) { local } else { makeRef(0) }
    const deferred = () ~> setRef(count, 99)
    const _d = deferred
    updateRef(alias, (n) => n + 1)
    setRef(chosen, Store.read() + Store.idempotent())
    const child = scoped({
      forkScoped({
        const _ = t
        u
      })
      1
    })
    const total = timeout(Store.read() + child, 5ms)
    Store.write(getRef(count) + r)
    total
  }, { times: 2, while: (_e) => true && !false, schedule: policy })
`;
  assertEquals(validatedDiagnostics(source), []);
});

const REPEATED_PRELUDE = `type Int = int
type Bool = boolean
error Boom = { message: string }
error Late = { message: string }
service Store {
  idempotent save(n: Int): Int fails Boom
  idempotent open(): { next: () => Int } fails Boom
  idempotent put(n: Int): void
  readonly read(): Int fails Boom
}
const both = (): Int ~> {
  const saved = Store.save(1)
  saved + Store.read()
}
`;

function repeatedSource(body: string): string {
  return `${REPEATED_PRELUDE}const job = (xs: Int[], flag: Bool) ~>
  retry(${body}, { times: 1 })
`;
}

Deno.test("retry refuses a body that can fail after an idempotent call succeeds", () => {
  const rows: readonly (readonly [string, string])[] = [
    ["{\n const a = Store.save(1)\n a + Store.read()\n }", "Store.save"],
    ["{\n const a = Store.save(1)\n a + Store.save(2)\n }", "Store.save"],
    ["all([Store.save(1), Store.save(2)])", "Store.save"],
    ["all([Store.read(), Store.save(1)], { concurrency: 2 })", "Store.save"],
    ["map(xs, (x) ~> Store.save(x))", "Store.save"],
    ["repeat(Store.save(1), { times: 2 })", "Store.save"],
    [
      '{\n Store.put(1)\n fail(Late({ message: "late" }))\n }',
      "Store.put",
    ],
    ["{\n Store.put(1)\n timeout(Store.read(), 1s)\n }", "Store.put"],
    [
      'try {\n const a = Store.save(1)\n a + Store.read()\n } catch {\n Boom(_e) => fail(Late({ message: "late" }))\n }',
      "Store.save",
    ],
  ];
  for (const [body, methods] of rows) {
    assertEquals(
      singleDiagnostics(repeatedSource(body)).map((d) => d.message),
      [
        `\`retry\` can repeat ${methods} after it succeeds, because a later call can fail; give each call its own \`retry\``,
      ],
      body,
    );
  }
});

Deno.test("retry accepts a body in which no failure can follow an idempotent success", () => {
  const rows: readonly string[] = [
    "{\n const a = Store.read()\n a + Store.save(1)\n }",
    "all([Store.read(), Store.save(1)])",
    "Store.save(1)",
    "{\n const a = Store.save(1)\n Store.put(a)\n a\n }",
    "{\n const a = Store.save(1)\n const b = try {\n Store.read()\n } catch {\n Boom(_e) => 0\n }\n a + b\n }",
    "if (flag) { Store.save(1) } else { Store.save(2) }",
    "timeout(Store.save(1), 1s)",
    'using (handle = Store.open()) {\n handle.next() + Store.read()\n } finally {\n log("released")\n }',
    // The documented limit: the rule does not look into a called function.
    "both()",
  ];
  for (const body of rows) {
    assertEquals(validatedDiagnostics(repeatedSource(body)), [], body);
  }
});

Deno.test("retry rejects direct, transitive, indirect, parameter, piped, and multi-option unannotated capabilities with related spans", () => {
  const directSource = `type Int = int
service Payments { charge(): Int }
export const f = (): Int with Payments.charge ~>
  retry(Payments.charge(), { times: 2 })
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
const helper = (): Int with Payments.charge ~> Payments.charge()
export const f = (): Int with Payments.charge ~>
  retry(helper(), { times: 2 })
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
export const f = (): Int with Payments.charge | Audit.write ~>
  retry({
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
export const s = (): Int fails E with Payments.charge ~>
  retry(Payments.charge(), { schedule: policy })
export const w = (): Int fails E with Payments.charge ~>
  retry(Payments.charge(), { while: (_e: E) => true })
export const u = (): Int fails E with Payments.charge ~>
  retry(Payments.charge(), { while: (_e: E) => !true })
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
const runCharge = (): Int with Payments.charge ~> Payments.charge()
export const indirect = (): Int with Payments.charge ~>
  retry(runCharge(), { times: 2 })
export const param = (job: () ~> Int with Payments.charge): Int with Payments.charge ~>
  retry(job(), { times: 2 })
export const piped = (): Int with Payments.charge ~>
  Payments.charge() |> retry({ times: 2 })
`;
  const indirectDiags = singleDiagnostics(indirectParamAndPipe);
  assertEquals(
    indirectDiags.map((d) => d.code),
    [
      "requirement-contract/003",
      "requirement-contract/003",
      "type-mismatch/010",
      "requirement-contract/003",
    ],
  );
  assertEquals(
    indirectDiags[0].related?.map((r) =>
      spanText(indirectParamAndPipe, r.span)
    ),
    ["runCharge()"],
  );
});

Deno.test("retry distinguishes a method literally named idempotent from a readonly-modified idempotent method", () => {
  const source = `type Int = int
service S {
  idempotent(): Int
  readonly idempotent2(): Int
}
export const bad = (): Int with S.idempotent ~>
  retry(S.idempotent(), { times: 1 })
export const good = (): Int with S.idempotent2 ~>
  retry(S.idempotent2(), { times: 1 })
`;
  const diags = singleDiagnostics(source);
  assertEquals(diags.map((d) => d.code), ["requirement-contract/003"]);
  assert(diags[0].message.includes("S.idempotent"));
});

Deno.test("retry rejects unscoped Scope alongside unsafe capabilities and checks provide layer requirements", () => {
  const scopeAndCapSource = `type Int = int
service Audit { write(): void }
export const f = (): void with Audit.write ~>
  scoped(
    retry({
      Audit.write()
      forkScoped(1)
    }, { times: 2 })
  )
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
    ["forkScoped(1)"],
  );
});

Deno.test("incremental updates reflect cross-module replayability modifier changes in retry", () => {
  const app = `import { Store } from "./dep.eff"
export const saveUser = (): void with Store.save ~>
  retry(Store.save(), { times: 2 })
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

Deno.test("retry rejects writes to outer Refs across direct, aliased, nested, and while forms", () => {
  const cases: readonly {
    readonly name: string;
    readonly source: string;
    readonly spans: readonly string[];
  }[] = [
    {
      name: "direct setRef and updateRef",
      source: `type Int = int
export const bad = (count: Ref<Int>): Int ~>
  retry({
    setRef(count, 1)
    updateRef(count, (n) => n + 1)
    getRef(count)
  }, { times: 2 })
`,
      spans: ["setRef(count, 1)", "updateRef(count, (n) => n + 1)"],
    },
    {
      name: "aliased outer Ref",
      source: `type Int = int
export const bad = (count: Ref<Int>): void ~>
  retry({
    const alias = count
    setRef(alias, 1)
  }, { times: 1 })
`,
      spans: ["setRef(alias, 1)"],
    },
    {
      name: "mixed local and outer branch",
      source: `type Int = int
type Bool = boolean
export const bad = (count: Ref<Int>, flag: Bool): void ~>
  retry({
    const chosen = if (flag) { makeRef(0) } else { count }
    setRef(chosen, 1)
  }, { times: 1 })
`,
      spans: ["setRef(chosen, 1)"],
    },
    {
      name: "inside map callback, run(defer), and while predicate",
      source: `type Int = int
error E = {}
export const bad = (count: Ref<Int>): Int[] fails E ~>
  retry({
    run(defer(setRef(count, 0)))
    map([1, 2], (n) ~> {
      updateRef(count, (c) => c + n)
      n
    })
  }, {
    times: 1,
    while: (_e) ~> {
      setRef(count, 9)
      true
    },
  })
`,
      spans: [
        "setRef(count, 0)",
        "updateRef(count, (c) => c + n)",
        "setRef(count, 9)",
      ],
    },
    {
      name: "deferred branches of all",
      source: `type Int = int
export const bad = (count: Ref<Int>): void ~>
  retry({
    all([defer(setRef(count, 1)), defer(2)])
    all({ a: defer(updateRef(count, (n) => n + 1)), b: defer(2) })
    log("done")
  }, { times: 1 })
`,
      spans: ["setRef(count, 1)", "updateRef(count, (n) => n + 1)"],
    },
  ];
  for (const item of cases) {
    const diags = singleDiagnostics(item.source);
    assert(
      diags.length >= 1 &&
        diags.every((d) => d.code === "requirement-contract/003"),
      `${item.name}: ${JSON.stringify(diags)}`,
    );
    const actualSpans = diags.flatMap((d) =>
      (d.related ?? []).map((r) => spanText(item.source, r.span))
    );
    assertEquals(actualSpans, [...item.spans], item.name);
  }
});
