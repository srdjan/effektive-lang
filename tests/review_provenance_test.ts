import { assert, assertEquals } from "@std/assert";
import { checkProject, memoryHost } from "../src/core/mod.ts";

const CONFIG = { "effektive.json": "{}" };

type Files = Readonly<Record<string, string>>;

const SERVICES = `
export type Int = int
export type Flag = boolean
export service Users { read(): Int }
export service Allowed {
  publish(job: Effect<Int, never, Users.read>): void
  publishOption(job: Option<Effect<Int, never, Users.read>>): void
  publishNestedOption(job: Option<Option<Effect<Int, never, Users.read>>>): void
  publishRecordOption(job: Option<{ job: Effect<Int, never, Users.read> }>): void
  publishPairOption(job: Option<{
    inherited: Effect<Int, never, Users.read>,
    fresh: Effect<Int, never, Users.read>
  }>): void
  publishListOption(jobs: Option<Effect<Int, never, Users.read>[]>): void
  publishMaybeRecord(input: { maybe: Option<Effect<Int, never, Users.read>> }): void
}
export const pending: Effect<Int, never, Users.read> = defer(() => Users.read())
export const makeJob = (): Effect<Int, never, Users.read> => pending
export const replaceAcc = (
  previous: Effect<Int, never, Users.read>,
  step: Int
): Effect<Int, never, Users.read> => pending
`;

function checked(files: Files, entries: readonly string[] = ["main.eff"]) {
  const result = checkProject(memoryHost({ ...CONFIG, ...files }), "", entries);
  assert(result.ok, JSON.stringify(result));
  return result.value;
}

function codes(main: string, extra: Files = {}): string[] {
  return checked({
    "services.eff": SERVICES,
    ...extra,
    "main.eff": main,
  }).diagnostics.map((diagnostic) => diagnostic.code);
}

Deno.test("record spread name collision does not bypass service bounds", () => {
  const bypassed = [
    `export const run = (job: { job: Effect<Int, never, Users.read>, other: Int }): void => {
  const updated = { ...job, job: defer(() => Users.read()) }
  Allowed.publish(updated.job)
}`,
    `export const run = (job: { job: Effect<Int, never, Users.read>, other: Int }): void => {
  const updated = { ...job, job: makeJob() }
  const { job: replaced } = updated
  Allowed.publish(replaced)
}`,
    `export const run = (a: {
  a: { b: Effect<Int, never, Users.read>, other: Int },
  b: { b: Effect<Int, never, Users.read>, other: Int }
}): void => {
  const b = a.b
  const updated = { ...a, a: { ...b, b: defer(() => Users.read()) } }
  Allowed.publish(updated.a.b)
}`,
    `export const run = (base: { job: Effect<Int, never, Users.read>, other: Int }): void => {
  const job = defer(() => Users.read())
  const updated = { ...base, job }
  Allowed.publish(updated.job)
}`,
  ];
  for (const decl of bypassed) {
    assertEquals(
      codes(`
imports Allowed from "./services.eff"
import { Int, Users, makeJob } from "./services.eff"
${decl}
`),
      ["requirement-contract/002"],
      decl,
    );
  }

  const allowed = codes(`
imports Allowed from "./services.eff"
import { Int, Users } from "./services.eff"
export const run = (job: { job: Effect<Int, never, Users.read>, other: Int }): void => {
  const updated = { ...job, other: 1 }
  const { job: kept } = updated
  Allowed.publish(updated.job)
  Allowed.publish(kept)
}
export const overrideLocal = (input: { job: Effect<Int, never, Users.read>, other: Int }): void => {
  const local = { job: defer(() => Users.read()), other: 1 }
  const updated = { ...local, job: input.job }
  Allowed.publish(updated.job)
}
`);
  assertEquals(allowed, []);
});

Deno.test("malformed record field selection after spread preserves service bounds", () => {
  const found = codes(`
imports Allowed from "./services.eff"
import { Int, Users } from "./services.eff"
export const run = (job: { job: Effect<Int, never, Users.read>, other: Int }): void => {
  const updated: { job: Effect<Int, never, Users.read>, other: Int } = { ...job, job: }
  Allowed.publish(updated.job)
}
`);
  assert(found.includes("requirement-contract/002"), JSON.stringify(found));
});

Deno.test("collection builtins enforce service bounds on locally produced inputs", () => {
  const helper = {
    "helper.eff": `
imports Allowed from "./services.eff"
import { Int, Users } from "./services.eff"
export const publishJob = (job: Effect<Int, never, Users.read>): void => Allowed.publish(job)
`,
  };
  const cases = [
    `export const run = (): void => {
  const _ = map([defer(() => Users.read())], (j) => Allowed.publish(j))
}`,
    `export const run = (): void => {
  const _ = [defer(() => Users.read())] |> map((j) => Allowed.publish(j))
}`,
    `export const run = (): void => {
  const _ = map([defer(() => Users.read())], publishJob)
}`,
    `export const run = (): void => {
  const _ = filter([defer(() => Users.read())], (j) => { Allowed.publish(j); true })
}`,
    `export const run = (): void => {
  const _ = traverse([defer(() => Users.read())], (j) => Allowed.publish(j))
}`,
    `const accept = (job: Effect<Int, never, Users.read>): void => {}
export const run = (): void => {
  const _ = sort([defer(() => Users.read())], (j) => { accept(j); 1 })
}`,
    `export const run = (): void => {
  const _ = fold([defer(() => Users.read())], 0, (acc, j) => { Allowed.publish(j); acc + 1 })
}`,
    `export const run = (): void => {
  const _ = fold([1], defer(() => Users.read()), (acc, _x) => { Allowed.publish(acc); acc })
}`,
    `export const run = (xs: Int[], input: Effect<Int, never, Users.read>): void => {
  const _ = fold(xs, input, (acc, _x) => {
    Allowed.publish(acc)
    defer(() => Users.read())
  })
}`,
    `export const run = (xs: Int[], input: Effect<Int, never, Users.read>): void => {
  const _ = fold(xs, input, replaceAcc)
}`,
    `export const run = (xs: Int[]): void => {
  const jobs = map(xs, (_x) => defer(() => Users.read()))
  const _ = map(jobs, (j) => Allowed.publish(j))
}`,
  ];
  for (const decl of cases) {
    assertEquals(
      codes(
        `
imports Allowed from "./services.eff"
import { Int, Users, replaceAcc } from "./services.eff"
import { publishJob } from "./helper.eff"
${decl}
`,
        helper,
      ),
      ["requirement-contract/002"],
      decl,
    );
  }
});

Deno.test("collection builtins keep input-derived values exempt", () => {
  const found = codes(`
imports Allowed from "./services.eff"
import { Flag, Int, Users } from "./services.eff"
const accept = (job: Effect<Int, never, Users.read>): void => {}
export const forward = (
  jobs: Effect<Int, never, Users.read>[],
  nested: Effect<Int, never, Users.read>[][],
  input: Effect<Int, never, Users.read>,
  cond: Flag
): void => {
  const _a = map(jobs, (j) => Allowed.publish(j))
  const _b = jobs |> map((j) => Allowed.publish(j))
  const _c = filter(jobs, (j) => { Allowed.publish(j); true })
  const _d = traverse(jobs, (j) => Allowed.publish(j))
  const _e = sort(jobs, (j) => { accept(j); 1 })
  const _f = fold(jobs, input, (acc, j) => {
    Allowed.publish(acc)
    Allowed.publish(j)
    if (cond) { acc } else { j }
  })
  const _g = jobs |> filter((_j) => true) |> map((j) => Allowed.publish(j))
  const _h = jobs |> sort((_j) => 1) |> map((j) => Allowed.publish(j))
  const _i = map(nested, (xs) => map(xs, (j) => Allowed.publish(j)))
}
`);
  assertEquals(found, []);
});

Deno.test("stream, ref, and repeat builtins enforce service bounds on local values", () => {
  const cases = [
    `export const run = (): void => {
  const _ = unfold(
    defer(() => Users.read()),
    (state): Option<[Int, Effect<Int, never, Users.read>]> => {
      Allowed.publish(state)
      None
    }
  )
}`,
    `export const run = (cond: Flag, input: Effect<Int, never, Users.read>): void => {
  const _ = unfold(
    input,
    (state): Option<[Int, Effect<Int, never, Users.read>]> => {
      Allowed.publish(state)
      if (cond) { Some([1, defer(() => Users.read())]) } else { None }
    }
  )
}`,
    `export const run = (xs: Stream<Int>): void => {
  const jobs = mapEffect(xs, (_x) => defer(() => Users.read()))
  const _ = mapEffect(jobs, (j) => Allowed.publish(j))
}`,
    `const accept = (job: Effect<Int, never, Users.read>): void => {}
export const run = (xs: Stream<Int>): void => {
  const jobs = mapEffect(xs, (_x) => defer(() => Users.read()))
  const _ = mapEffect(jobs, (j) => accept(j))
}`,
    `export const run = (xs: Stream<Int>): void => {
  const jobs = mapEffect(xs, (_x) => defer(() => Users.read()))
  runStream(jobs, sinkForEach((j) => Allowed.publish(j)))
}`,
    `export const run = (xs: Stream<Int>): void => {
  const jobs = mapEffect(xs, (_x) => defer(() => Users.read()))
  const _ = transduceStream(jobs, sinkForEach((j) => Allowed.publish(j)))
}`,
    `export const run = (xs: Stream<Int>): void => {
  const jobs = bufferStream(mapEffect(xs, (_x) => defer(() => Users.read())), { capacity: 2 })
  runStream(jobs, sinkForEach((j) => Allowed.publish(j)))
}`,
    `export const run = (): void => {
  const r = makeRef(defer(() => Users.read()))
  updateRef(r, (j) => {
    Allowed.publish(j)
    j
  })
}`,
    `export const run = (): void => {
  const _ = repeat(
    () => defer(() => Users.read()),
    { while: (j) => { Allowed.publish(j); false } }
  )
}`,
  ];
  for (const decl of cases) {
    assertEquals(
      codes(`
imports Allowed from "./services.eff"
import { Flag, Int, Users } from "./services.eff"
${decl}
`),
      ["requirement-contract/002"],
      decl,
    );
  }
});

Deno.test("stream, ref, and repeat builtins keep inputs and provided streams exempt", () => {
  const found = codes(`
imports Allowed from "./services.eff"
import { Flag, Int, Users } from "./services.eff"
const live: Layer<Users> = layer(Users, () => ({ read: () => 1 }))
const accept = (job: Effect<Int, never, Users.read>): void => {}
export const forwardStreams = (
  jobs: Stream<Effect<Int, never, Users.read>>,
  input: Effect<Int, never, Users.read>,
  cond: Flag
): void => {
  const _a = unfold(
    input,
    (state): Option<[Int, Effect<Int, never, Users.read>]> => {
      Allowed.publish(state)
      if (cond) { Some([1, state]) } else { None }
    }
  )
  const _b = mapEffect(jobs, (j) => Allowed.publish(j))
  const _c = mapEffect(jobs, (j) => accept(j))
  const _d = transduceStream(jobs, sinkForEach((j) => Allowed.publish(j)))
  runStream(jobs, sinkForEach((j) => Allowed.publish(j)))
  runStream(bufferStream(jobs, { capacity: 2 }), sinkForEach((j) => Allowed.publish(j)))
}
export const forwardRefAndRepeat = (input: Effect<Int, never, Users.read>): void => {
  const r = makeRef(input)
  updateRef(r, (j) => {
    Allowed.publish(j)
    j
  })
  const _ = repeat(() => input, { while: (j) => { Allowed.publish(j); false } })
}
export const runProvided = (): Int => {
  const s = unfold(0, (n): Option<[Int, Int]> => if (n < 1) { Some([Users.read(), n + 1]) } else { None })
  provide(live, () => runStream(s, sinkForEach((_n) => {})))
  provide(live, () => repeat(() => Users.read(), { until: (n) => n > 0 }))
}
`);
  assertEquals(found, []);
});

Deno.test("Some unwraps input values without false positives while catching local values", () => {
  const allowed = codes(`
imports Allowed from "./services.eff"
import { Int, Users } from "./services.eff"
export const forward = (job: Effect<Int, never, Users.read>): void => {
  const opt = Some(job)
  Allowed.publishOption(Some(job))
  Allowed.publishOption(opt)
  Allowed.publishOption(job |> Some)
  job |> Some |> Allowed.publishOption
  Allowed.publishOption(None)
  Allowed.publishNestedOption(Some(Some(job)))
  Allowed.publishRecordOption(Some({ job }))
  Allowed.publishListOption(Some([job]))
  Allowed.publishMaybeRecord({ maybe: Some(job) })
  const _ = map([Some(job)], (item) => Allowed.publishOption(item))
}
`);
  assertEquals(allowed, []);

  const rejected = [
    `export const run = (): void => Allowed.publishOption(Some(defer(() => Users.read())))`,
    `export const run = (): void => Allowed.publishOption(defer(() => Users.read()) |> Some)`,
    `export const run = (job: Effect<Int, never, Users.read>): void =>
  Allowed.publishPairOption(Some({ inherited: job, fresh: defer(() => Users.read()) }))`,
    `export const run = (job: Effect<Int, never, Users.read>): void =>
  Allowed.publishListOption(Some([job, defer(() => Users.read())]))`,
  ];
  for (const decl of rejected) {
    assertEquals(
      codes(`
imports Allowed from "./services.eff"
import { Int, Users } from "./services.eff"
${decl}
`),
      ["requirement-contract/002"],
      decl,
    );
  }
});

Deno.test("recovery preserves requirements through incomplete Some and if expressions", () => {
  const missingSomeArg = codes(`
imports Allowed from "./services.eff"
import { Int, Users } from "./services.eff"
export const run = (): void => {
  const x: Option<Effect<Int, never, Users.read>> = Some()
  Allowed.publishOption(x)
}
`);
  assertEquals(
    missingSomeArg.sort(),
    ["requirement-contract/002", "type-mismatch/004"],
  );

  const missingElse = codes(`
imports Allowed from "./services.eff"
import { Flag, Int, Users } from "./services.eff"
export const run = (cond: Flag, job: Effect<Int, never, Users.read>): void => {
  const x: Effect<Int, never, Users.read> = if (cond) { job }
  Allowed.publish(x)
}
`);
  assert(
    missingElse.includes("requirement-contract/002"),
    JSON.stringify(missingElse),
  );
});
