import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  checkProject,
  emitModule,
  emitModuleWithOptions,
  lowerModule,
  memoryHost,
} from "../src/core/mod.ts";
import { parseConfig } from "../src/core/project_config.ts";
import { validateModule } from "../src/core/validate/index.ts";

function checkFiles(
  files: Readonly<Record<string, string>>,
  entries?: readonly string[],
) {
  const withConfig = "effektive.json" in files
    ? files
    : { "effektive.json": "{}", ...files };
  const entryList = entries ??
    Object.keys(withConfig).filter((k) => k.endsWith(".eff")).sort();
  const checked = checkProject(memoryHost(withConfig), "", entryList);
  assert(checked.ok, JSON.stringify(checked));
  return checked.value;
}

function lowerAndEmit(
  files: Readonly<Record<string, string>>,
  moduleName = "m",
  nominalBrands = false,
) {
  const checked = checkFiles(files);
  assertEquals(checked.diagnostics, [], JSON.stringify(checked.diagnostics));
  const lowered = lowerModule(checked, moduleName);
  assert(lowered.ok, JSON.stringify(lowered));
  const sources = new Map<string, string>(
    Object.entries(files).filter(([k]) => k.endsWith(".eff")),
  );
  const validation = validateModule(lowered.value, sources);
  assertEquals(validation, [], JSON.stringify(validation));
  const emitted = nominalBrands
    ? emitModuleWithOptions(lowered.value, { nominalBrands: true })
    : emitModule(lowered.value);
  assert(emitted.ok, JSON.stringify(emitted));
  return { ir: lowered.value, ts: emitted.value.text };
}

// ------------------------------------------------------------------ P1a: parse(v) and parse<T>(v)

Deno.test("P1a: parse<T>(v) and expected-type parse(v) cover primitives, stacked, nested records, tagged, secret, and local sealed", () => {
  const { ir, ts } = lowerAndEmit({
    "m.eff": `export type Int = int
export type Text = string
export type Port = int where (p) => p >= 1 && p <= 65535 "port must be 1..65535"
export type PrivilegedPort = Port where (p) => p <= 1024
export type NonEmptyText = string where (s) => len(s) > 0
export type Endpoint = { host: NonEmptyText, port: Port }
export tagged type Range = { lo: Port, hi: Port } where (r) => r.lo <= r.hi "lo must be <= hi"
export secret type ApiKey = string where (s) => len(s) >= 8 "api key too short"
export sealed type LocalToken = string where (s) => len(s) >= 4
export type NonEmptyPorts = Port[] where (xs) => len(xs) > 0
export type LongDuration = Duration where (d) => d >= 1000ms

export const fromExpected = (n: Int): Option<Port> => parse(n)
export const fromExplicit = (n: Int): Int => match (parse<Port>(n)) {
  Some(p) => Int(p),
  None => 80,
}
export const fromStacked = (n: Int): Option<PrivilegedPort> => parse<PrivilegedPort>(n)
export const fromEndpoint = (h: Text, p: Int): Option<Endpoint> =>
  parse<Endpoint>({ host: h, port: p })
export const fromRange = (lo: Int, hi: Int): Option<Range> =>
  parse<Range>({ lo: lo, hi: hi })
export const fromRangeVar = (r: { lo: Int, hi: Int }): Option<Range> =>
  parse<Range>(r)
export const fromSecret = (raw: Text): Option<ApiKey> => parse<ApiKey>(raw)
export const fromLocalSealed = (raw: Text): Option<LocalToken> => parse<LocalToken>(raw)
export const fromPorts = (xs: Int[]): Option<NonEmptyPorts> => parse<NonEmptyPorts>(xs)
export const fromDuration = (d: Duration): Option<LongDuration> => parse<LongDuration>(d)
`,
  });
  assertEquals(ir.version, 17);
  assertStringIncludes(ts, "const $parse =");
  assertStringIncludes(ts, "$parse(Port, n)");
  assertStringIncludes(ts, "$parse(PrivilegedPort, n)");
  assertStringIncludes(ts, "$parse(Endpoint, { host: h, port: p })");
  assertStringIncludes(ts, '_tag: "m#Range"');
  assertStringIncludes(ts, "$parse(ApiKey, Redacted.make(raw))");
  assertStringIncludes(ts, "$parse(LocalToken, raw)");
  assertStringIncludes(ts, '"port must be 1..65535"');
  assertStringIncludes(ts, '"lo must be <= hi"');
  assertStringIncludes(ts, '"api key too short"');
});

Deno.test("P1a: parse respects sealed/001, stacked foreign sealed peeling stop, lifecycle/005, and rejects invalid calls", () => {
  // Foreign sealed rejected with sealed/001
  {
    const checked = checkFiles({
      "a.eff": "export sealed type Token = string where (s) => len(s) >= 4\n",
      "m.eff": `import { Token } from "./a.eff"
type Text = string
export const bad = (s: Text): Option<Token> => parse<Token>(s)
`,
    });
    assert(
      checked.diagnostics.some((d) =>
        d.code === "sealed/001" &&
        d.message.includes("parse into the sealed type `Token`")
      ),
      JSON.stringify(checked.diagnostics),
    );
  }

  // Stacked over foreign sealed stops peeling at foreign sealed (raw Text rejected, foreign sealed accepted)
  {
    const bad = checkFiles({
      "a.eff": "export sealed type Token = string where (s) => len(s) >= 4\n",
      "m.eff": `import { Token } from "./a.eff"
type Text = string
type ShortToken = Token where (s) => len(s) <= 16
export const bad = (s: Text): Option<ShortToken> => parse<ShortToken>(s)
`,
    });
    assert(
      bad.diagnostics.some((d) => d.code === "type-mismatch/003"),
      JSON.stringify(bad.diagnostics),
    );

    const good = lowerAndEmit({
      "a.eff": "export sealed type Token = string where (s) => len(s) >= 4\n",
      "m.eff": `import { Token } from "./a.eff"
type ShortToken = Token where (s) => len(s) <= 16
export const ok = (t: Token): Option<ShortToken> => parse<ShortToken>(t)
`,
    });
    assertStringIncludes(good.ts, "$parse(ShortToken, t)");
  }

  // Lifecycle transition authority enforced on parse<Paid>
  {
    const bad = checkFiles({
      "m.eff": `type Int = int
tagged type Draft = { id: Int }
tagged type Paid = { id: Int } where (r) => r.id > 0
lifecycle Order {
  initial Draft
  Draft -> Paid
  terminal Paid
}
export const bad = (n: Int): Option<Paid> => parse<Paid>({ id: n })
`,
    });
    assert(
      bad.diagnostics.some((d) => d.code === "lifecycle/005"),
      JSON.stringify(bad.diagnostics),
    );

    const good = lowerAndEmit({
      "m.eff": `type Int = int
tagged type Draft = { id: Int }
tagged type Paid = { id: Int } where (r) => r.id > 0
lifecycle Order {
  initial Draft
  Draft -> Paid
  terminal Paid
}
export const ok = (d: Draft): Option<Paid> => parse<Paid>({ id: d.id })
`,
    });
    assertStringIncludes(good.ts, "$parse(Paid,");
  }

  // Rejections: missing target type, wrong type arg count, non-parse type args, unknown input, closed unit, non-nominal target
  {
    const checked = checkFiles({
      "m.eff": `type Int = int
type Text = string
type Port = int where (p) => p >= 1
type Alias = Port | Text
type Fn = (x: Int) => Int
const id = (x: Int): Int => x
export const a = (n: Int): Option<Port> => {
  const _x = parse(n)
  parse<Port>(n)
}
export const b = (n: Int): Option<Port> => parse<Port, Port>(n)
export const c = (n: Int): Int => id<Int>(n)
export const d = (u: unknown): Option<Port> => parse<Port>(u)
export const e = (t: Duration): Option<Port> => parse<Port>(t)
export const f = (s: Text): Option<Alias> => parse<Alias>(s)
export const g = (fn: Fn): Option<Fn> => parse<Fn>(fn)
`,
    });
    const msgs = checked.diagnostics.map((d) => `${d.code}: ${d.message}`);
    assert(
      msgs.some((m) =>
        m.includes("type-mismatch/010") &&
        m.includes("needs a target type argument")
      ),
      JSON.stringify(msgs),
    );
    assert(
      msgs.some((m) =>
        m.includes("type-mismatch/004") &&
        m.includes("`parse` takes one type argument, but 2 are given")
      ),
      JSON.stringify(msgs),
    );
    assert(
      msgs.some((m) =>
        m.includes("type-mismatch/010") &&
        m.includes("only supported on `parse`")
      ),
      JSON.stringify(msgs),
    );
    assert(
      msgs.filter((m) => m.includes("type-mismatch/003")).length >= 2,
      JSON.stringify(msgs),
    );
    assert(
      msgs.filter((m) => m.includes("requires a data-only nominal type"))
        .length >= 2,
      JSON.stringify(msgs),
    );
  }
});

// ------------------------------------------------------------------ P1b & P7c: filterMap, first, last, reduce1

Deno.test("P1b: filterMap supports pure, expected-type parse inference, effectful, concurrency, and length bounds", () => {
  const { ts } = lowerAndEmit({
    "m.eff": `export type Int = int
export type Port = int where (p) => p >= 1 && p <= 65535
export type Bounded = Port[] where (xs) => len(xs) <= 3
export service Lookup { fetch(n: Int): Option<Port> }

export const pureExplicit = (xs: Int[]): Port[] =>
  filterMap(xs, (n: Int) => parse<Port>(n))

export const pureInferred = (xs: Int[]): Port[] =>
  filterMap(xs, (n: Int) => parse(n))

export const lengthBound = (a: Int, b: Int, c: Int): Bounded =>
  Bounded(filterMap([a, b, c], (n: Int) => parse<Port>(n)))

export const effectful = (xs: Int[]): Port[] with Lookup.fetch ~>
  filterMap(xs, (n: Int) ~> Lookup.fetch(n))

export const concurrent = (xs: Int[]): Port[] with Lookup.fetch ~>
  filterMap(xs, (n: Int) ~> Lookup.fetch(n), { concurrency: 4 })
`,
  });
  assertStringIncludes(ts, "const $filterMap =");
  assertStringIncludes(ts, "const $filterMapEffect =");
  assertStringIncludes(ts, "$filterMap(xs,");
  assertStringIncludes(ts, "$filterMapEffect(\n    xs,");
  assertStringIncludes(ts, "{ concurrency: 4 }");

  // Concurrent filterMap rejects outer setRef
  const badRef = checkFiles({
    "m.eff": `type Int = int
export const bad = (xs: Int[]): Int[] ~> {
  const r = makeRef(0)
  filterMap(xs, (n: Int): Option<Int> ~> {
    setRef(r, n)
    Some(n)
  }, { concurrency: 2 })
}
`,
  });
  assert(
    badRef.diagnostics.some((d) =>
      d.code === "requirement-contract/003" &&
      d.message.includes("concurrent `filterMap` cannot use `setRef`")
    ),
    JSON.stringify(badRef.diagnostics),
  );

  // Non-Option callback result rejected
  const badCb = checkFiles({
    "m.eff": `type Int = int
export const bad = (xs: Int[]): Int[] => filterMap(xs, (n: Int): Int => n + 1)
`,
  });
  assert(
    badCb.diagnostics.some((d) =>
      d.code === "type-mismatch/003" &&
      d.message.includes("an Option is expected")
    ),
    JSON.stringify(badCb.diagnostics),
  );
});

Deno.test("P7c: first, last, and reduce1 require compile-time non-empty proofs and support effectful reduce1", () => {
  const { ts } = lowerAndEmit({
    "m.eff": `export type Int = int
export type NonEmpty = Int[] where (xs) => len(xs) > 0
export service Audit { step(a: Int, b: Int): Int }

export const headOf = (xs: NonEmpty): Int => first(xs)
export const tailOf = (xs: NonEmpty): Int => last(xs)
export const sumOf = (xs: NonEmpty): Int => reduce1(xs, (a: Int, b: Int): Int => a + b)
export const guardedHead = (xs: Int[]): Int =>
  if (len(xs) > 0) { first(xs) + last(xs) } else { 0 }
export const literalSum = (): Int => reduce1([1, 2, 3], (a: Int, b: Int): Int => a + b)
export const effectSum = (xs: NonEmpty): Int with Audit.step ~>
  reduce1(xs, (a: Int, b: Int) ~> Audit.step(a, b))
`,
  });
  assertStringIncludes(ts, "xs[0]!");
  assertStringIncludes(ts, "$last(xs)");
  assertStringIncludes(ts, "xs.reduce(");
  assertStringIncludes(ts, "const $reduce1 =");
  assertStringIncludes(ts, "$reduce1(\n    xs,");

  // Unguarded arrays rejected by refinement/001
  const bad = checkFiles({
    "m.eff": `type Int = int
export const a = (xs: Int[]): Int => first(xs)
export const b = (xs: Int[]): Int => last(xs)
export const c = (xs: Int[]): Int => reduce1(xs, (x: Int, y: Int): Int => x + y)
`,
  });
  assertEquals(
    bad.diagnostics.filter((d) => d.code === "type-mismatch/013").length,
    3,
    JSON.stringify(bad.diagnostics),
  );
});

// ------------------------------------------------------------------ P6: errors: "all", custom where messages, architecture rules

Deno.test('P6a/b: schemaDecode supports { errors: "all" } and empty where message is rejected', () => {
  const { ts } = lowerAndEmit({
    "m.eff": `export type Int = int
export type Port = int where (p) => p >= 1 && p <= 65535 "port out of range"
const portSchema: Schema<Port> = schema()
export const decodeAll = (raw: unknown): Port fails SchemaError ~>
  schemaDecode(portSchema, raw, { errors: "all" })
export const decodeDefault = (raw: unknown): Port fails SchemaError ~>
  schemaDecode(portSchema, raw)
`,
  });
  assertStringIncludes(
    ts,
    'Schema.decodeUnknownEffect(portSchema, { errors: "all" })(raw)',
  );
  assertStringIncludes(ts, "Schema.decodeUnknownEffect(portSchema)(raw)");
  assertStringIncludes(ts, '"port out of range"');

  // Invalid schemaDecode option and empty refinement message rejected
  const bad = checkFiles({
    "m.eff": `type Int = int
type Bad = int where (n) => n > 0 ""
const s: Schema<Int> = schema()
export const f = (raw: unknown): Int fails SchemaError ~> schemaDecode(s, raw, { errors: "first" })
`,
  });
  assert(
    bad.diagnostics.some((d) =>
      d.code === "declaration/018" &&
      d.message.includes("refinement failure message cannot be empty")
    ),
    JSON.stringify(bad.diagnostics),
  );
  assert(
    bad.diagnostics.some((d) =>
      d.code === "type-mismatch/010" &&
      d.message.includes('accepts only `{ errors: "all" }`')
    ),
    JSON.stringify(bad.diagnostics),
  );
});

Deno.test("P6c: forbidUnknownInput, forbidSchemaDecode (transitive), and checkedExports architecture rules", () => {
  const config = JSON.stringify({
    architecture: [
      {
        from: "domain/**",
        forbidUnknownInput: true,
        forbidSchemaDecode: true,
      },
      {
        from: "api/**",
        checkedExports: true,
      },
    ],
  });

  // domain/** rejects unknown input and transitive schemaDecode
  const violations = checkFiles({
    "effektive.json": config,
    "codec.eff": `export type Int = int
export type Port = int where (p) => p >= 1 && p <= 65535
const portSchema: Schema<Port> = schema()
export const decodePort = (raw: unknown): Port fails SchemaError ~> schemaDecode(portSchema, raw)
`,
    "domain/core.eff": `import { decodePort, Int, Port } from "../codec.eff"
export const badUnknown = (raw: unknown): Int => 1
export const badNested = (box: { payload: unknown }): Int => 1
export const badDecode = (n: Int): Port fails SchemaError ~> decodePort(n)
export const okDomain = (p: Port): Int => Int(p) + 1
`,
  });
  const archMsgs = violations.diagnostics
    .filter((d) => d.code === "requirement-contract/004")
    .map((d) => d.message);
  assertEquals(archMsgs.length, 3, JSON.stringify(archMsgs));
  assert(
    archMsgs.some((m) => m.includes("badUnknown") && m.includes("`unknown`")),
  );
  assert(
    archMsgs.some((m) => m.includes("badNested") && m.includes("`unknown`")),
  );
  assert(
    archMsgs.some((m) =>
      m.includes("badDecode") && m.includes("`schemaDecode`")
    ),
  );

  // api/** with checkedExports wraps exported effectful data params and leaves pure exports alone
  const { ts } = lowerAndEmit(
    {
      "effektive.json": config,
      "api/orders.eff": `export type Int = int
export type Port = int where (p) => p >= 1 && p <= 65535 "port 1..65535"
export const pureHelper = (p: Port): Int => Int(p) + 1
export const handle = (p: Port): Int fails SchemaError ~> Int(p) + 1
`,
    },
    "api/orders",
  );
  assertStringIncludes(ts, 'errors: "all"');
  assertStringIncludes(ts, 'onExcessProperty: "error"');
  assertStringIncludes(ts, "Schema.toType(Port)");
  assertStringIncludes(ts, "$freeze(");

  // Written fails clause without SchemaError fails under checkedExports
  const missingSchemaErr = checkFiles({
    "effektive.json": config,
    "api/bad.eff": `export type Int = int
export type Port = int where (p) => p >= 1
error Boom { code: Int }
export const handle = (p: Port): Int fails Boom ~> Int(p) + 1
`,
  });
  assert(
    missingSchemaErr.diagnostics.some((d) => d.message.includes("SchemaError")),
    JSON.stringify(missingSchemaErr.diagnostics),
  );

  // Config validation rejects non-boolean flags
  for (
    const badJson of [
      '{"nominalBrands": "yes"}',
      '{"architecture": [{"from": "*", "forbidUnknownInput": 1}]}',
      '{"architecture": [{"from": "*", "forbidSchemaDecode": "no"}]}',
      '{"architecture": [{"from": "*", "checkedExports": []}]}',
    ]
  ) {
    const parsed = parseConfig(badJson);
    assert(!parsed.ok, badJson);
  }
});

// ------------------------------------------------------------------ P5: opt-in nominalBrands

Deno.test("P5: nominalBrands emits $nominal phantom unique-symbol brands only when enabled", () => {
  const files = {
    "domain.eff": `export type Int = int
export type Text = string
export type UserId = string
export type OrderId = string
export type Port = int where (p) => p >= 1 && p <= 65535
export type SmallPort = Port where (p) => p <= 1024
export const mkUser = (s: Text): UserId => UserId(s)
export const wrapList = (xs: Text[]): UserId[] => map(xs, (x: Text) => UserId(x))
export const widenPort = (p: SmallPort): Port => p
export const parsePort = (n: Int): Option<Port> => parse<Port>(n)
`,
  };

  const defaultOut = lowerAndEmit(files, "domain", false);
  assert(!defaultOut.ts.includes("$nominal"), defaultOut.ts);
  assert(!defaultOut.ts.includes("unique symbol"), defaultOut.ts);

  const brandedOut = lowerAndEmit(files, "domain", true);
  assertStringIncludes(brandedOut.ts, "const $nominal =");
  assertStringIncludes(
    brandedOut.ts,
    "declare const $UserIdBrand: unique symbol;",
  );
  assertStringIncludes(
    brandedOut.ts,
    "declare const $OrderIdBrand: unique symbol;",
  );
  assertStringIncludes(
    brandedOut.ts,
    "declare const $PortBrand: unique symbol;",
  );
  assertStringIncludes(
    brandedOut.ts,
    "declare const $SmallPortBrand: unique symbol;",
  );
  assertStringIncludes(brandedOut.ts, "s as unknown as UserId");
  assertStringIncludes(
    brandedOut.ts,
    "export const widenPort = (p: SmallPort): Port => p;",
  );
});
