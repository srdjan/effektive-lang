// Laws BP2-17.L1 to L4: the inferred contract of a function. L1 writes the
// inferred `fails` and `with` clauses (and the inferred input types of local
// functions) into generated accepted programs, and the result checks with no
// diagnostic and has the interface hash of the original. An export writes its
// own `with` clause first. L2 compares a body with a local field read, a
// spread, a fallback, `try`, `using`, or unit and refined arithmetic with its
// plain form. L3 gives two demand types to one parameter. L4 gives an arrow
// with an omitted `fails` and `with` clause the set of its binding annotation.
// A law of tested seeds is not a proof.

import { assert, assertEquals } from "@std/assert";
import {
  applySourceEdits,
  clauseActionsAt,
  inlayHintsAt,
  Program,
  type Revision,
} from "../src/core/frontend.ts";
import { showType } from "../src/core/type_show.ts";
import { makeRandom } from "../scripts/lib.ts";
import { pick } from "./support/predicate_gen.ts";

const SEEDS = [1, 2] as const;

const SERVICES = `export type Int = int
export type Text = string
export type Pos = int where (n) => n > 0
export type User = { name: Text, nick?: Text }
export type Ints = Int[]
export error Boom = { code: Int }
export error Oops = { msg: Text }
export service Svc {
  ping(n: Int): Int fails Boom
  note(t: Text): Text fails Oops
  tick(): Int
}
export service Db {
  open(): { query: (sql: Text) ~> Int }
  close(): void
}
`;

const HEAD =
  `import { Boom, Db, Int, Ints, Oops, Pos, Svc, Text, User } from "./svc.eff"
type MaybeInt = Int | null
type Wide = int where (n) => n > -1000
type NonEmpty = Int[] where (a) => len(a) > 0
type Range = { lo: Int, hi: Int } where (r) => r.lo <= r.hi
const useInt = (v: Int): Int => v
const useText = (v: Text): Text => v
const usePos = (v: Pos): Pos => v
const risky = (v: Int): Int fails Boom ~> v
`;

function compile(
  head: string,
  body: string,
  seed: number,
  step: number,
): Revision {
  const updated = Program("").update({
    set: new Map([
      ["effektive.json", "{}"],
      ["svc.eff", SERVICES],
      ["m.eff", head + body],
    ]),
  });
  if (!updated.ok) throw new Error(`seed ${seed}, step ${step}: no project`);
  return updated.value;
}

function messagesOf(revision: Revision): readonly string[] {
  return revision.diagnostics.map((item) => `${item.code} ${item.message}`);
}

const tally = (counts: Map<string, number>, key: string, by = 1): void => {
  counts.set(key, (counts.get(key) ?? 0) + by);
};

const sorted = (counts: Map<string, number>): readonly [string, number][] =>
  [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** The inferred contract of function `name`: its parameters and effects. */
function contractOf(
  revision: Revision,
  name: string,
): { readonly params: string; readonly effects: string } {
  const module = revision.checkedModule("m");
  assert(module !== undefined, "module m");
  for (const fn of module.functions.values()) {
    if (fn.signature.name !== name) continue;
    const short = (id: string): string => id.slice(id.indexOf("#") + 1);
    return {
      params: fn.signature.parameters.map((parameter) =>
        showType(revision.types, parameter.type.ref)
      ).join(", "),
      effects: `fails [${fn.failures.map(short).sort().join(" | ")}] with [${
        fn.requirements.map(short).sort().join(" | ")
      }]`,
    };
  }
  throw new Error(`no function ${name}`);
}

type Row = {
  readonly label: string;
  /** The form that the law names, an arrow with omitted input types. */
  readonly form: string;
  /** The plain form: annotated parameters or field access. */
  readonly plain: string;
  /** The inferred parameters of the form. */
  readonly params: string;
  /** The inferred parameters of the plain form. */
  readonly plainParams: string;
  /** The inferred effects of the form and of the plain form. */
  readonly effects?: string;
  readonly plainEffects?: string;
  /** The diagnostics of the form and of the plain form, when not empty. */
  readonly formDiagnostics?: readonly string[];
  readonly plainDiagnostics?: readonly string[];
};

const NONE = "fails [] with []";

function same(
  label: string,
  form: string,
  plain: string,
  params: string,
  effects: string = NONE,
): Row {
  return { label, form, plain, params, plainParams: params, effects };
}

const BINDING_ROWS: readonly Row[] = [
  {
    label: "B16 local field read",
    form: "(x): Int => {\n  const a = x.a\n  useInt(a)\n}",
    plain: "(x): Int => useInt(x.a)",
    params: "{ a: Int }",
    plainParams: "{ a: Int }",
  },
  same(
    "B16 renamed",
    "(x): Int => {\n  const v = x.a\n  useInt(v)\n}",
    "(x): Int => useInt(x.a)",
    "{ a: Int }",
  ),
  same(
    "B16 two fields",
    "(x): Int => {\n  const a = x.a\n  const c = x.b\n  a + c\n}",
    "(x): Int => x.a + x.b",
    "{ a: Int, b: Int }",
  ),
  same(
    "B16 chained",
    "(x): Int => {\n  const inner = x.inner\n  const a = inner.a\n  useInt(a)\n}",
    "(x): Int => useInt(x.inner.a)",
    "{ inner: { a: Int } }",
  ),
  same(
    "B16 field path",
    "(x): Int => {\n  const a = x.inner.a\n  useInt(a)\n}",
    "(x): Int => useInt(x.inner.a)",
    "{ inner: { a: Int } }",
  ),
  same(
    "B16 annotated optional",
    "(x): Option<Text> => {\n  const user: User = x\n  const nick = user.nick\n  nick\n}",
    "(x): Option<Text> => {\n  const u: User = x\n  u.nick\n}",
    "User",
  ),
  same(
    "B16 text field",
    "(x): Text => {\n  const name = x.name\n  useText(name)\n}",
    "(x): Text => useText(x.name)",
    "{ name: Text }",
  ),
  same(
    "B16 refined field",
    "(x): Pos => {\n  const n = x.n\n  usePos(n)\n}",
    "(x): Pos => usePos(x.n)",
    "{ n: Pos }",
  ),
  same(
    "B16 mixed fields",
    "(x): Int => {\n  const name = x.name\n  const age = x.age\n  useText(name)\n  useInt(age)\n}",
    "(x): Int => {\n  useText(x.name)\n  useInt(x.age)\n}",
    "{ age: Int, name: Text }",
  ),
  same(
    "B16 callable field",
    "(x): Int => {\n  const record = { run: (n: Int): Int => n }\n  const run = record.run\n  run(x)\n}",
    "(x): Int => {\n  const r = { run: (n: Int): Int => n }\n  r.run(x)\n}",
    "Int",
  ),
  same(
    "B17 list spread",
    "(xs): Int[] => [...xs, 1]",
    "(xs: Int[]): Int[] => [...xs, 1]",
    "Int[]",
  ),
  same(
    "B17 text list spread",
    '(xs): Text[] => [...xs, "z"]',
    '(xs: Text[]): Text[] => [...xs, "z"]',
    "Text[]",
  ),
  same(
    "B17 two spreads",
    "(xs, y, ys): Int[] => [...xs, y, ...ys]",
    "(xs: Int[], y: Int, ys: Int[]): Int[] => [...xs, y, ...ys]",
    "Int[], Int, Int[]",
  ),
  same(
    "B17 named list",
    "(xs): Ints => [...xs, 1]",
    "(xs: Ints): Ints => [...xs, 1]",
    "Ints",
  ),
  same(
    "B17 record spread",
    "(r): { a: Int, b: Text } => ({ ...r, a: 1 })",
    "(r: { a: Int, b: Text }): { a: Int, b: Text } => ({ ...r, a: 1 })",
    "{ a: Int, b: Text }",
  ),
  same(
    "B17 record spread value",
    "(r, x): { a: Int, b: Text } => ({ ...r, a: x })",
    "(r: { a: Int, b: Text }, x: Int): { a: Int, b: Text } => ({ ...r, a: x })",
    "{ a: Int, b: Text }, Int",
  ),
  same(
    "B17 refined record spread",
    "(r): Range => ({ ...r, hi: r.hi + 1 })",
    "(r: Range): Range => ({ ...r, hi: r.hi + 1 })",
    "Range",
  ),
  same(
    "B17 optional field spread",
    "(r, x): User => ({ ...r, nick: x })",
    "(r: User, x: Text): User => ({ ...r, nick: x })",
    "User, Text",
  ),
  {
    label: "B17 refined list spread",
    form: "(xs): Pos[] => [...xs, Pos(1)]",
    plain: "(xs: Pos[]): Pos[] => [...xs, Pos(1)]",
    params: "Pos[]",
    plainParams: "Pos[]",
  },
  same(
    "B18 Option match",
    "(o: Option<Int>, d): Int => match o { Some(value) => value, None => d }",
    "(o: Option<Int>, d: Int): Int => match o { Some(value) => value, None => d }",
    "Option<Int>, Int",
  ),
  same(
    "B18 nullable match",
    "(o: MaybeInt, d): Int => match o { null => d, present => present }",
    "(o: MaybeInt, d: Int): Int => match o { null => d, present => present }",
    "MaybeInt, Int",
  ),
  same(
    "B18 optional field match",
    "(x, d): Text => {\n  const u: User = x\n  match u.nick { Some(value) => value, None => d }\n}",
    "(x: User, d: Text): Text => {\n  const u: User = x\n  match u.nick { Some(value) => value, None => d }\n}",
    "User, Text",
  ),
  same(
    "B18 try catch",
    "(a, b): Int ~> try { risky(a) } catch { Boom(e) => b }",
    "(a: Int, b: Int): Int ~> try { risky(a) } catch { Boom(e) => b }",
    "Int, Int",
    NONE,
  ),
  same(
    "B18 try catch defect",
    "(a, b, c): Int ~> try { risky(a) } catch {\n  Boom(e) => b,\n  Defect(d) => { useText(d.message); c }\n}",
    "(a: Int, b: Int, c: Int): Int ~> try { risky(a) } catch {\n  Boom(e) => b,\n  Defect(d) => { useText(d.message); c }\n}",
    "Int, Int, Int",
    NONE,
  ),
  same(
    "B18 try finally",
    "(x, y): Int ~> try { x } finally { useText(y); Db.close() }",
    "(x: Int, y: Text): Int ~> try { x } finally { useText(y); Db.close() }",
    "Int, Text",
    "fails [] with [Db.close]",
  ),
  same(
    "B18 using",
    "(sql): Int ~> using (db = Db.open()) {\n  db.query(sql)\n} finally {\n  Db.close()\n}",
    "(sql: Text): Int ~> using (db = Db.open()) {\n  db.query(sql)\n} finally {\n  Db.close()\n}",
    "Text",
    "fails [] with [Db.close | Db.open]",
  ),
  same(
    "B18 using result",
    "(x, y): Int ~> using (db = Db.open()) {\n  x\n} finally {\n  useText(y)\n  Db.close()\n}",
    "(x: Int, y: Text): Int ~> using (db = Db.open()) {\n  x\n} finally {\n  useText(y)\n  Db.close()\n}",
    "Int, Text",
    "fails [] with [Db.close | Db.open]",
  ),
  {
    label: "B19 duration scale",
    form: "(d: Duration, n): Duration => d * n",
    plain: "(d: Duration, n: Int): Duration => d * n",
    params: "Duration, int",
    plainParams: "Duration, Int",
  },
  {
    label: "B19 duration scale left",
    form: "(n, d: Duration): Duration => n * d",
    plain: "(n: Int, d: Duration): Duration => n * d",
    params: "int, Duration",
    plainParams: "Int, Duration",
  },
  {
    label: "B19 duration divide",
    form: "(d: Duration, n): Duration => if (n !== 0) { d / n } else { 0ms }",
    plain:
      "(d: Duration, n: Int): Duration => if (n !== 0) { d / n } else { 0ms }",
    params: "Duration, int",
    plainParams: "Duration, Int",
  },
  {
    label: "B19 literal scale",
    form: "(n): Duration => 5s * n",
    plain: "(n: Int): Duration => 5s * n",
    params: "int",
    plainParams: "Int",
  },
  same(
    "B19 duration from literal",
    "(d): Duration => d * 2",
    "(d: Duration): Duration => d * 2",
    "Duration",
  ),
  same(
    "B19 instant plus duration",
    "(t: Instant, d): Instant => t + d",
    "(t: Instant, d: Duration): Instant => t + d",
    "Instant, Duration",
  ),
  same(
    "B19 duration plus instant",
    "(d, t: Instant): Instant => d + t",
    "(d: Duration, t: Instant): Instant => d + t",
    "Duration, Instant",
  ),
  same(
    "B19 instant minus duration",
    "(t, d): Instant => t - d",
    "(t: Instant, d: Duration): Instant => t - d",
    "Instant, Duration",
  ),
  same(
    "B19 instant difference",
    "(t1: Instant, t2): Duration => t1 - t2",
    "(t1: Instant, t2: Instant): Duration => t1 - t2",
    "Instant, Instant",
  ),
  {
    label: "B19 refined negation",
    form: "(x): Pos => if (x < 0) { -x } else { Pos(1) }",
    plain: "(x: Wide): Pos => if (x < 0) { Pos(-x) } else { Pos(1) }",
    params: "int",
    plainParams: "Wide",
  },
  {
    label: "B19 refined add",
    form: "(x): Pos => if (x >= 0) { x + 1 } else { Pos(1) }",
    plain: "(x: Wide): Pos => if (x >= 0) { Pos(x + 1) } else { Pos(1) }",
    params: "int",
    plainParams: "Wide",
  },
  {
    label: "B19 refined subtract",
    form: "(a, b): Pos => if (a > b) { a - b } else { Pos(1) }",
    plain:
      "(a: Wide, b: Wide): Pos => if (a > b) { Pos(a - b) } else { Pos(1) }",
    params: "int, int",
    plainParams: "Wide, Wide",
  },
  {
    label: "B17 refined list rejected",
    form: "(xs): NonEmpty => [...xs, 1]",
    plain: "(xs: Ints): NonEmpty => [...xs, 1]",
    params: "Int[]",
    plainParams: "Ints",
    formDiagnostics: [
      "type-mismatch/013 the function body does not prove the required refinement NonEmpty",
    ],
    plainDiagnostics: [
      "type-mismatch/013 the function body does not prove the required refinement NonEmpty",
    ],
  },
  {
    label: "B17 tuple spread rejected",
    form: "(xs): [Int, Int] => [...xs]",
    plain: "(xs: Ints): [Int, Int] => [...xs]",
    params: "unknown",
    plainParams: "Ints",
    formDiagnostics: [
      "type-mismatch/012 a spread gives an array, but the tuple [Int, Int] is expected",
    ],
    plainDiagnostics: [
      "type-mismatch/012 a spread gives an array, but the tuple [Int, Int] is expected",
    ],
  },
  {
    label: "B19 unproved negation rejected",
    form: "(x): Pos => -x",
    plain: "(x: Wide): Pos => -x",
    params: "int",
    plainParams: "Wide",
    formDiagnostics: [
      "type-mismatch/013 the function body does not prove the required refinement Pos",
    ],
    plainDiagnostics: [
      "type-mismatch/003 the function body has type Wide, but Pos is expected",
      "type-mismatch/013 the arithmetic result does not prove the required refinement Wide",
    ],
  },
  {
    label: "B19 duration negation rejected",
    form: "(d): Duration => -d",
    plain: "(d: Duration): Duration => -d",
    params: "unknown",
    plainParams: "Duration",
    formDiagnostics: [
      "type-mismatch/007 the operator `-` does not accept an operand of type unknown",
    ],
    plainDiagnostics: [
      "type-mismatch/007 the operator `-` does not accept an operand of type Duration",
    ],
  },
  {
    label: "B19 unit product rejected",
    form: "(a, b): Duration => a * b",
    plain: "(a: Int, b: Int): Duration => a * b",
    params: "unknown, unknown",
    plainParams: "Int, Int",
    formDiagnostics: [
      "type-mismatch/007 the operator `*` does not accept operands of type unknown and unknown",
    ],
    plainDiagnostics: [
      "type-mismatch/003 the function body has type int, but Duration is expected",
    ],
  },
];

/** The items in a seeded order. */
function shuffled<T>(random: () => number, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The source of one declaration, and the function name it declares. */
function declaration(name: string, arrow: string, exported: boolean): string {
  // An exported function that omits a parameter type is a checked entry, so it
  // has effect mode and takes `~>`.
  const checkedEntry = exported &&
    (/^\(([^)]*)\)/.exec(arrow)?.[1] ?? "").split(",").some((parameter) =>
      parameter.trim() !== "" && !parameter.includes(":")
    );
  const arrowed = checkedEntry
    ? arrow.replace(/^(.*?) [=~]> /, "$1 ~> ")
    : arrow;
  // An exported function that calls a service writes the methods in a `with`
  // clause, because an omitted clause of an export means none.
  const methods = [
    ...new Set(arrow.match(/\b(?:Svc|Db)\.\w+/g) ?? []),
  ].sort().join(" | ");
  const written = exported && methods !== "" && !/ with /.test(arrowed)
    ? arrowed.replace(/^(.*?) ([=~]> )/, `$1 with ${methods} $2`)
    : arrowed;
  return `${exported ? "export " : ""}const ${name} = ${written}\n`;
}

type Placed = { readonly name: string; readonly start: number; end: number };

/** Writes `parts` after `head` and records where each declaration stands. */
function place(
  head: string,
  parts: readonly (readonly [name: string, arrow: string, exported: boolean])[],
): { readonly body: string; readonly placed: readonly Placed[] } {
  let body = "";
  const placed: Placed[] = [];
  for (const [name, arrow, exported] of parts) {
    const start = head.length + body.length;
    body += declaration(name, arrow, exported);
    placed.push({ name, start, end: head.length + body.length });
  }
  return { body, placed };
}

function inside(revision: Revision, placed: Placed): readonly string[] {
  return revision.diagnostics.filter((item) =>
    item.span.source === "m.eff" && item.span.start >= placed.start &&
    item.span.start < placed.end
  ).map((item) => `${item.code} ${item.message}`);
}

Deno.test("BP2-17.L2: a form with a binding, spread, fallback, try, using, or arithmetic infers as its plain form", () => {
  const counts = new Map<string, number>();
  const drawn = new Set<string>();
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const order = shuffled(random, BINDING_ROWS);
    for (let step = 0; step * 5 < order.length; step++) {
      const where = `seed ${seed}, step ${step}`;
      const rows = order.slice(step * 5, step * 5 + 5);
      const parts = rows.flatMap((
        row,
        index,
      ) => [
        [`f${index}`, row.form, false] as const,
        [`p${index}`, row.plain, false] as const,
      ]);
      const { body, placed } = place(HEAD, parts);
      const revision = compile(HEAD, body, seed, step);
      rows.forEach((row, index) => {
        drawn.add(row.label);
        const form = contractOf(revision, `f${index}`);
        const plain = contractOf(revision, `p${index}`);
        assertEquals(form.params, row.params, `${where}: ${row.label} form`);
        assertEquals(
          plain.params,
          row.plainParams,
          `${where}: ${row.label} plain`,
        );
        assertEquals(
          form.effects,
          row.effects ?? NONE,
          `${where}: ${row.label} form effects`,
        );
        assertEquals(
          plain.effects,
          row.plainEffects ?? row.effects ?? NONE,
          `${where}: ${row.label} plain effects`,
        );
        assertEquals(
          inside(revision, placed[2 * index]),
          row.formDiagnostics ?? [],
          `${where}: ${row.label} form diagnostics`,
        );
        assertEquals(
          inside(revision, placed[2 * index + 1]),
          row.plainDiagnostics ?? [],
          `${where}: ${row.label} plain diagnostics`,
        );
        tally(counts, row.label.slice(0, 3));
      });
    }
  }
  assertEquals(drawn.size, BINDING_ROWS.length, "every row is drawn");
  assertEquals(sorted(counts), [
    ["B16", 20],
    ["B17", 22],
    ["B18", 16],
    ["B19", 30],
  ]);
});

/** Accepted bodies with failures, services, optional field reads, and written clauses. */
const EFFECT_ROWS: readonly string[] = [
  "(x): Text => useText(x.name)",
  "(x): Option<Text> => {\n  const u: User = x\n  u.nick\n}",
  "(x, d): Text => {\n  const u: User = x\n  match u.nick { Some(value) => value, None => d }\n}",
  "(x): Text => Svc.note(x)",
  "(n): Int ~> Svc.ping(n)",
  "(): Int ~> Svc.tick()",
  "(n): Int => {\n  Svc.tick()\n  risky(n)\n}",
  "(n, t): Int => {\n  Svc.note(t)\n  Svc.ping(n)\n}",
  "(a, b): Int ~> try { Svc.ping(a) } catch { Boom(e) => b }",
  "(sql): Int ~> using (db = Db.open()) {\n  db.query(sql)\n} finally {\n  Db.close()\n}",
  "(x): Int => {\n  const a = x.a\n  useInt(a)\n}",
  "(n: Int): Int fails Boom ~> risky(n)",
  "(t): Text with Svc.note ~> Svc.note(t)",
  "(n: Int): Int fails Boom with Svc.ping ~> Svc.ping(n)",
  "(n: Int): Int fails never => n",
  "(x): Option<Text> => {\n  const u: User = x.inner\n  u.nick\n}",
];

/** The inferred clauses of one revision, written into the source. */
function writeClauses(
  revision: Revision,
  source: string,
  exportedLines: ReadonlySet<number>,
): {
  readonly text: string;
  readonly clauses: number;
  readonly inputs: number;
} {
  const hints = inlayHintsAt(revision, "m.eff", {
    start: 0,
    end: source.length,
  });
  let clauses = 0;
  let inputs = 0;
  const edits = hints.flatMap((hint) => {
    const isClause = hint.label.startsWith(" fails") ||
      hint.label.startsWith(" with");
    const line = source.slice(0, hint.position).split("\n").length - 1;
    // An exported input stays a checked entry only while its type is omitted.
    if (!isClause && (exportedLines.has(line) || hint.label.startsWith(" "))) {
      return [];
    }
    // A bare primitive in an annotation gives declaration/013.
    if (
      !isClause && /\b(int|number|string|boolean|unknown)\b/.test(hint.label)
    ) {
      return [];
    }
    if (isClause) clauses++;
    else inputs++;
    return [{
      span: { source: "m.eff", start: hint.position, end: hint.position },
      text: hint.label,
    }];
  });
  return { text: applySourceEdits(source, edits), clauses, inputs };
}

Deno.test("BP2-17.L1: the inferred clauses and input types, written out, check and keep the interface hash", () => {
  const counts = new Map<string, number>();
  const pool = [
    ...EFFECT_ROWS,
    ...BINDING_ROWS.filter((row) =>
      row.formDiagnostics === undefined && row.plainDiagnostics === undefined
    ).flatMap((row) => [row.form, row.plain]),
  ];
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const order = shuffled(random, pool);
    for (let step = 0; step * 6 < order.length; step++) {
      const where = `seed ${seed}, step ${step}`;
      const chosen = order.slice(step * 6, step * 6 + 6);
      const parts = chosen.map((arrow, index) =>
        [`f${index}`, arrow, random() < 0.5] as const
      );
      const { body, placed } = place(HEAD, parts);
      const source = HEAD + body;
      const revision = compile(HEAD, body, seed, step);
      assertEquals(messagesOf(revision), [], `${where}: original ${source}`);
      const exported = new Set(
        source.split("\n").flatMap((line, index) =>
          line.startsWith("export ") ? [index] : []
        ),
      );
      const written = writeClauses(revision, source, exported);
      const again = compile(HEAD, written.text.slice(HEAD.length), seed, step);
      assertEquals(
        messagesOf(again),
        [],
        `${where}: written ${written.text}`,
      );
      assertEquals(
        again.interfaceHash("m"),
        revision.interfaceHash("m"),
        `${where}: interface hash of ${written.text}`,
      );
      const left = inlayHintsAt(again, "m.eff", {
        start: 0,
        end: written.text.length,
      }).filter((hint) =>
        hint.label.startsWith(" f") || hint.label.startsWith(" w")
      );
      assertEquals(left, [], `${where}: clauses left in ${written.text}`);
      // The action of a function writes the same `fails` clause as its hint.
      for (const one of placed) {
        const action = clauseActionsAt(revision, "m.eff", one.start + 6)
          .filter((candidate) => candidate.title.startsWith("Write fails"));
        const hint = inlayHintsAt(revision, "m.eff", {
          start: 0,
          end: source.length,
        }).find((candidate) =>
          candidate.position >= one.start && candidate.position < one.end &&
          candidate.label.startsWith(" f")
        );
        if (action.length === 0) tally(counts, "no action");
        else if (hint === undefined) {
          assertEquals(action[0].edits[0].text, " fails never", where);
          tally(counts, "action fails never");
        } else {
          assert(
            hint.label.startsWith(action[0].edits[0].text),
            `${where}: ${hint.label} against ${action[0].edits[0].text}`,
          );
          tally(counts, "action matches hint");
        }
      }
      tally(counts, "programs");
      tally(counts, "clauses written", written.clauses);
      tally(counts, "inputs written", written.inputs);
      tally(counts, "exported lines", exported.size);
    }
  }
  assertEquals(sorted(counts), [
    ["action fails never", 120],
    ["action matches hint", 62],
    ["clauses written", 69],
    ["exported lines", 94],
    ["inputs written", 76],
    ["no action", 6],
    ["programs", 32],
  ]);
});

const DEMAND_HEAD = `type Int = int
type Count = int
type UserId = string
type Email = string
type Text = string
type MaybeUserId = UserId | null
type Pos = int where (n) => n > 0
type NumBox = { a: number }
type StrBox = { s: string }
const useInt = (v: Int): Int => v
const useCount = (v: Count): Count => v
const useText = (v: Text): Text => v
const usePos = (v: Pos): Pos => v
const useUserId = (v: UserId): UserId => v
const useEmail = (v: Email): Email => v
const useMaybeUserId = (v: MaybeUserId): MaybeUserId => v
`;

/** The statements that demand a type of the parameter `x`. */
const DEMANDS = {
  int: "const d: Duration = 5s * x",
  num: "const b: NumBox = { a: x }",
  str: "const s: StrBox = { s: x }",
  pos: "usePos(x)",
  Int: "useInt(x)",
  Count: "useCount(x)",
  uid: "useUserId(x)",
  email: "useEmail(x)",
  muid: "useMaybeUserId(x)",
  Text: "useText(x)",
} as const;

type Demand = keyof typeof DEMANDS;

type DemandPair = {
  readonly first: Demand;
  readonly second: Demand;
  /** The type that inference picks, or the two conflict texts in each order. */
  readonly winner?: string;
  readonly conflict?: readonly [
    firstThenSecond: string,
    secondThenFirst: string,
  ];
};

const DEMAND_PAIRS: readonly DemandPair[] = [
  { first: "int", second: "num", winner: "int" },
  { first: "pos", second: "int", winner: "Pos" },
  { first: "Int", second: "num", winner: "Int" },
  { first: "uid", second: "str", winner: "UserId" },
  { first: "uid", second: "muid", winner: "UserId" },
  { first: "pos", second: "num", winner: "Pos" },
  { first: "Count", second: "num", winner: "Count" },
  { first: "Text", second: "str", winner: "Text" },
  {
    first: "Int",
    second: "Count",
    conflict: ["Int and Count", "Count and Int"],
  },
  {
    first: "uid",
    second: "email",
    conflict: ["UserId and Email", "Email and UserId"],
  },
  {
    first: "uid",
    second: "Text",
    conflict: ["UserId and Text", "Text and UserId"],
  },
  { first: "pos", second: "Int", conflict: ["Pos and Int", "Int and Pos"] },
  {
    first: "int",
    second: "str",
    conflict: ["int and string", "string and int"],
  },
  {
    first: "num",
    second: "str",
    conflict: ["number and string", "string and number"],
  },
];

Deno.test("BP2-17.L3: two demand types on one parameter pick the more specific type or conflict", () => {
  const counts = new Map<string, number>();
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const random = makeRandom(seed);
    const order = shuffled(random, DEMAND_PAIRS);
    const cases = order.map((pair) => {
      const swapped = random() < 0.5;
      const again = random() < 0.5;
      const [a, b] = swapped
        ? [pair.second, pair.first]
        : [pair.first, pair.second];
      const lines = [DEMANDS[a], DEMANDS[b], ...(again ? [DEMANDS[a]] : [])];
      return { pair, swapped, again, lines };
    });
    const parts = cases.map((one, index) =>
      [
        `f${index}`,
        `(x): Int => {\n  ${one.lines.join("\n  ")}\n  1\n}`,
        false,
      ] as const
    );
    const { body, placed } = place(DEMAND_HEAD, parts);
    const revision = compile(DEMAND_HEAD, body, seed, 0);
    cases.forEach((one, index) => {
      const where = `seed ${seed}, function f${index}: ${one.lines.join("; ")}`;
      const found = inside(revision, placed[index]).filter((message) =>
        message.startsWith("type-mismatch/014")
      );
      if (one.pair.winner !== undefined) {
        assertEquals(found, [], where);
        assertEquals(
          contractOf(revision, `f${index}`).params,
          one.pair.winner,
          where,
        );
        tally(counts, one.again ? "subtype, repeated" : "subtype");
      } else {
        const text = one.pair.conflict?.[one.swapped ? 1 : 0];
        const message =
          `type-mismatch/014 the inferred input \`x\` has conflicting requirements at \`x\`: ${text}`;
        assertEquals(
          found,
          one.again ? [message, message, message] : [message, message],
          where,
        );
        tally(counts, one.again ? "conflict, repeated" : "conflict");
      }
    });
  }
  assertEquals(sorted(counts), [
    ["conflict", 16],
    ["conflict, repeated", 20],
    ["subtype", 23],
    ["subtype, repeated", 25],
  ]);
});

/** The calls of the service `Svc`, with the failure and the service that each needs. */
const CALLS = [
  { text: "Svc.ping(n)", failure: "Boom", service: "Svc.ping" },
  { text: 'Svc.note("t")', failure: "Oops", service: "Svc.note" },
  { text: "Svc.tick()", failure: undefined, service: "Svc.tick" },
] as const;

const FAILURE_SETS: readonly (readonly string[])[] = [
  [],
  ["Boom"],
  ["Oops"],
  ["Boom", "Oops"],
];

Deno.test("BP2-17.L4: an arrow that omits fails and with takes the set of its binding annotation", () => {
  const counts = new Map<string, number>();
  for (const seed of [1, 2, 3, 4]) {
    const random = makeRandom(seed);
    const types: string[] = [];
    const parts: (readonly [string, string, boolean])[] = [];
    for (let step = 0; step < 12; step++) {
      const fails = pick(random, FAILURE_SETS);
      const services = CALLS.filter(() => random() < 0.6);
      const allowed = services.filter((call) =>
        call.failure === undefined || fails.includes(call.failure)
      );
      const called = allowed.filter(() => random() < 0.8);
      const failsClause = fails.length === 0
        ? (random() < 0.5 ? " fails never" : "")
        : ` fails ${fails.join(" | ")}`;
      const withClause = services.length === 0
        ? ""
        : ` with ${services.map((call) => call.service).join(" | ")}`;
      types.push(
        `type H${step} = (n: Int) ~> Int${failsClause}${withClause}\n`,
      );
      const statements = called.map((call) => `  ${call.text}\n`).join("");
      parts.push([
        `h${step}`,
        `(n: Int): Int ${
          fails.length === 0 && services.length === 0 ? "=>" : "~>"
        } {\n${statements}  n\n}`,
        random() < 0.5,
      ]);
      tally(counts, `calls ${called.length}`);
      tally(counts, `fails ${fails.length}`);
      tally(counts, `with ${services.length}`);
    }
    // A binding annotation gives the arrow its type: `const h: H = arrow`.
    const head = HEAD + types.join("");
    const { body } = place(
      head,
      parts.map(([name, arrow, exported], index) =>
        [`${name}: H${index}`, arrow, exported] as const
      ),
    );
    const revision = compile(head, body, seed, 0);
    assertEquals(messagesOf(revision), [], `seed ${seed}: ${head + body}`);
  }
  assertEquals(sorted(counts), [
    ["calls 0", 20],
    ["calls 1", 18],
    ["calls 2", 8],
    ["calls 3", 2],
    ["fails 0", 8],
    ["fails 1", 30],
    ["fails 2", 10],
    ["with 0", 3],
    ["with 1", 18],
    ["with 2", 16],
    ["with 3", 11],
  ]);

  const missingFails = compile(
    HEAD + "type H = (n: Int) ~> Int with Svc.ping\n",
    "const h: H = (n: Int): Int ~> Svc.ping(n)\n",
    0,
    0,
  );
  assertEquals(messagesOf(missingFails), [
    "failure-contract/001 the body can fail with Boom, which the `fails` clause does not list",
  ]);
  const missingWith = compile(
    HEAD + "type H = (n: Int) ~> Int fails Boom\n",
    "const h: H = (n: Int): Int ~> Svc.ping(n)\n",
    0,
    0,
  );
  assertEquals(messagesOf(missingWith), [
    "requirement-contract/001 the body requires Svc.ping, which the `with` clause does not list",
  ]);
});
