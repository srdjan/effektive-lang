# Changelog

## Unreleased

- Made `diff` report as `MAJOR` a change of a type, an error, or a service that an export reaches but does not export, and a lifecycle that starts to govern a state that existed before. Before, `diff` said `PATCH` or `MINOR`, and an unchanged caller stopped compiling.

- Made `diff` report a stronger replayability marker as `MAJOR`. Before, it was `MINOR`, and an unchanged source `layer` could stop compiling (`requirement-contract/003`).

- Made the replay rules (`requirement-contract/003`) follow a name to the code that it holds: a function, an imported function, a stored `defer` value, or a field of a literal record. Before, `retry(charge(id, card), { times: 2 })` could charge a card three times, and `all([bump(r), bump(r)], { concurrency: 2 })` could lose a write. A job from a parameter still has only the effects of its type. This change refuses source that 0.28.1 accepts. Give each call its own `retry`, or create the `Ref` inside the job. See "Safe retries" in the language rules.

- Made `retry` refuse a `timeout` that can expire after an `idempotent` call succeeds, a `finally` that makes an `idempotent` call after a failure, and a write to an outer `Ref` in a stream or sink callback. This change refuses source that 0.28.1 accepts.

- Made a source `layer` refuse a `readonly` method that writes a captured `Ref`. This change refuses source that 0.28.1 accepts.

- Made a source `layer` refuse an `idempotent` method that can fail after an `idempotent` call succeeds (`requirement-contract/003`). Before, `retry(Repo.save(n), { times: 2 })` could repeat a write of the method. This change refuses source that 0.28.1 accepts. Do the work that can fail before that call, or handle its failure.

- Made the `Ref` rules of `race`, `all`, and `map` find a write behind parentheses, a spread, or a block.

- Made `all` and `race` accept a literal list or record in parentheses, such as `race(([a(), b()]))`.

- Made `using` refuse an operation that requires `Scope` (`type-mismatch/010`). Such an operation starts a child with `forkScoped`, and the child could use the resource after its release. This change refuses source that 0.28.1 accepts. Do the work in the operation, or start the child in the use block without the handle.

- Made the error for an operation call inside `retry`, `timeout`, `all`, a function, or a nested `using` name the cause: the call must be directly in the block. Before, the message asked for a direct receiver, which the call already had.

- Made the error for a root that is a file say so and ask for the project directory. Before, `check <file>` said that the directory does not exist.

- Added `effektive --version` and `-V`, which print the version of the tool.

- Made `watch` write the outputs of a directory when its nested `effektive.json` disappears. Before, only `build` wrote them.

- Made `check --fix` check all contract repairs of a round together. In a test with 400 repairs in one module, the time fell from 15.5 s to 0.5 s. When the repairs are not safe together, it checks each one alone, as before. The new API function `projectContractActions` returns these repairs.

- Made a refinement of a lifecycle state keep the transition rule of the state. An in-place update, and a record literal at such a type, report `lifecycle/005` as the state does. This change refuses source that 0.28.1 accepts.

- Made `check` report a wrong arrow together with a missing `fails` or `with` entry. Before, the arrow appeared only after the entry was added.

- Made the compiler bound an integer `a % b` and `div(a, b)` when the divisor has a range on one side of zero. `p % 10` and `div(p, 2)` now prove a range such as `0 <= n <= 100`.

- Made the check of a host value return only the decoded value. Before, a host object whose getter gave a second value could pass the check and then give an unchecked value to proved code.

- Made a typed error from a host service check its fields, on the call and on its result stream. A changed field is a `TypeError` defect.

- Fixed `nominalBrands: true`, which could emit TypeScript that does not compile. A cast was missing for a value in a branch, a block, a callback, a list, a `Ref`, or a `Schema`.

- Made a record literal at a refined tagged type, such as `type Verified = Order where ...`, construct the tagged record. Before, `check` accepted the literal, but the emitted value had no `_tag` and `build --tsc` failed. A literal at a union with such a type, or at a refinement of such a type, now needs the constructor.

## 0.28.1 - 2026-12-27

- Stopped counting a `retry` without a `schedule` as a use of the runtime `Clock`. Such a `retry` never waits. Before, `forbidClock` refused `retry(job, { times: 3, while: keep })`, so a clock-free module could not choose which failure to retry. The `Clock` column of `check --matrix` and the label of `effektive test` change in the same way.

- Made `retry` refuse a body that can fail after an `idempotent` call succeeds (`requirement-contract/003`). The next attempt ran that call again. This change refuses source that 0.28.0 accepts. Give each call its own `retry`.

- Made `retry` refuse a write to an outer `Ref` inside a `defer` branch of `all`, such as `all([defer(setRef(count, 1))])` (`requirement-contract/003`). Before, only the form without `defer` was refused. The rules for `race` and for concurrent `all` and `map` find a nested write of this form in the same way. This change refuses source that 0.28.0 accepts. Create the `Ref` inside the `retry` body, or move the write outside `retry`.

## 0.28.0 - 2026-12-26

- Added the `architecture` rule `readonlyServices: true`. An exported declaration in a matching module that requires a service method without the `readonly` marker reports `requirement-contract/004`. The rule trusts the marker.

- Added the `architecture` rule `requireSafeIntArithmetic: true` and the code `refinement/002`. An integer `+`, `-`, or `*` in a matching module is an error when the compiler cannot prove its result safe. Unary minus is outside the rule.

- Made the error for a missing `effektive.json` say how to create the file. Before, it said only that the file does not exist.

- Made the hint for `return` in an expression say to remove it, because the last expression of a block gives its result. Before, the hints said to rename the identifier or suggested a similar name.

- Added the Node.js section to the installation guide: the `tsc` setting that accepts the `.ts` imports of the generated files.

- Added `effektive test --paths`. After the samples, each required service method fails with each error that it declares. An `unknown` parameter that the body decodes also gets inputs of the encoded type of the schema.

- Made `effektive test` print `no sample succeeded` when every sample gave a declared failure. Before, the line showed only the number of expected fails.

- Fixed the defect text of `effektive test`, which held the temporary directory. Before, two equal runs printed different text. It also no longer shows the stack frames of dependencies.

- Made `diff` name the host effect of two `MINOR` changes. A change from effect to pure now says that a TypeScript caller that runs the result as an Effect stops compiling. A stronger replayability marker now says that each host Layer must obey the new rule. The level and the exit code did not change.

- Added `check --json`, which prints the diagnostics as one JSON object with positions, hints, and related locations.

- Added `diff --host`, which reports as `MAJOR` three changes that stop a TypeScript caller of the generated files: effect to pure, a removed failure, and `nominalBrands` turned on. The interface snapshot now records `nominalBrands` when it is on.

- Added `effektive test --case <file>`, which runs one export once with the JSON arguments of a file, the generated services, and `--seed`. Before, the command ran only generated inputs.

- Fixed the file selection of `check --audit-host`. Before, a hand-written file that started with `// Generated from` escaped the audit. The audit now exempts only the complete generated header. It reads the same directories as the compiler, so it now scans `dist/` and skips each directory whose name starts with `.`.

- Rejected a service pattern that names a method, such as `"m#Store.save"`, in `allowServices` and `forbidServices`. Before, the pattern matched no service: `forbidServices` reported nothing, and `allowServices` refused the permitted method too. The project file is now invalid, and the command exits 2.

- Fixed the generated services of `effektive test`. Before, all `readonly` methods shared one result cache, so two methods with equal arguments could get the same value, and a correct export failed with a `TypeError`.

- Fixed the `reproduce with` line of `effektive test`. It now prints the `--seed` and `--samples` flags that draw the failing input again. Before, it printed the seed of one sample, and a run with that seed could pass. The JSON report is unchanged.

- Fixed `effektive test` for modules whose names differ only in punctuation, such as `a-b.eff` and `a_b.eff`. Before, both got one identifier, and the command exited 3.

- Made `effektive test` generate only the service methods that an export requires. Before, one method with a non-data result skipped each export of that service, also an export that did not use the method.

- Made `effektive test` run an export that requires a private service. Before, the command skipped it, although the generated module exports the service class.

## 0.27.2 - 2026-12-25

- Gave the payment method of the playground example `pay.eff` an order identifier. Before, no gateway could recognize a repeated `idempotent` charge.

- Restricted `race` to `readonly` service methods (`requirement-contract/003`, with independent IR validator parity). Before, a race of two `idempotent` methods passed the check, although a cancelled call and a successful call could both take effect.

- Accepted Deno 2.9.9 and each later 2.9 version in the project check, the packaged tools, and the VS Code extension. Before, each one required 2.9.9 exactly.

## 0.27.1 - 2026-12-13

- Fixed stale architecture diagnostics after edits to indirect ambient dependencies.

## 0.27.0 - 2026-12-13

- Advanced the package version to 0.27.0.

## 0.26.0 - 2026-12-13

- Completed Wave C of the Six First Principles type-driven soundness plan (stays on IR wire version 17 in the same release cycle, synced to `../effektive/public/typed-ir.ts`):
  - **Finite floating-point soundness & `real-difference` refinements (`P4a`, `P4b`)**: `number` schemas now emit `Schema.Finite` (rejecting `NaN`, `Infinity`, and `-Infinity` at every decoded boundary, checked entry, and `$hostCheck`); `where` clauses now support finite `number` order comparisons (`<`, `<=`, `>`, `>=`, `===`, `!==`) against exact IEEE-754 binary64 constants and numeric fields (e.g. `NonZeroRate = Rate where (x) => x !== 0`, `UnitInterval = Rate where (p) => p >= 0 && p <= 1`, `DiscountFactor = Rate where (x) => x > 0 && x <= 1`, `FloatBand = { lo: number, hi: number } where (r) => r.lo <= r.hi`, and mixed `int`/`number` comparisons), solved with exact $2^{1074}$-scaled `BigInt` binary64 arithmetic and lexicographic infinitesimal `(scaled, strictCount)` Bellman-Ford (`real-negative-cycle` certificates) while emitting `Number.isFinite(...) && <predicate>` filters and `Schema.isGreaterThan`/`Schema.isLessThan` bounds in `effektive test`.
  - **Non-zero float division precondition (`P4c`)**: float `/` (covering `number`, `int`, and `Duration / Duration`) now requires a compile-time `type:effect/NonZeroNumber` proof (`type-mismatch/013` on unguarded `1 / x`, `0 / 0`, `1 / 0`, or unguarded `Duration / Duration`), independently verified by the IR validator.
  - **Zero-`RangeError` bounded rounding (`P4d`)**: `round`, `floor`, `ceil`, and `trunc` now attach independently verified `type:effect/SafeInt` certificates whenever the input expression is proved bounded within `[-MAX_SAFE_INT + 1, MAX_SAFE_INT - 1]` (covering bounded floats like `round(Rate(p) * 100)`, `round(base * BoundedCents(pct) / 100)`, `int` inputs, guarded `if (x >= -1000 && x <= 1000)`, and `floor(ceil(x) / 2)`), eliding the runtime `$int(...)` overflow wrapper.
  - **Tag- & boolean-coupled `where` predicates (`P8`)**: added `{ kind: "equals-literal", path, value }` predicates and O(1)-verified `{ kind: "literal-conflict", left, right }` proof certificates supporting string-literal and boolean `===`/`!==` comparisons and bare boolean paths in `where` clauses (e.g. `Discount = { kind: "percent" | "fixed", amount: int } where (d) => d.amount > 0 && (d.kind !== "percent" || d.amount <= 100)` and `RetryConfig = { active: boolean, retries: int } where (r) => r.retries >= 0 && (r.active === false || r.retries >= 1)`), with closed finite-domain reasoning (`declaration/023` and `lifecycle/004` on uninhabited tag/boolean predicates), branch & `match` narrowing (`if (d.kind === "percent")`, `if (d.kind !== "percent")`, `if (r.active)`, `if (!r.active)`), `forbidRedundantGuards` detection, record-field bound tightening in `effektive test`, and full independent IR validator parity (`0 unfired rejection sites`).

- Completed Wave B of the Six First Principles type-driven soundness plan and bumped the IR wire version to 17:
  - **First-class synchronous `parse(v)` and `parse<T>(v): Option<T>` (`P1a`)**: parses typed primitives, stacked refinements, nested records/arrays/tuples/options, `tagged type`, `secret type` (`Redacted.make`), and local `sealed` types into `Option<T>` via zero-cast `Schema.is` (`$parse`), supporting both expected-type inference from `Option<T>` and explicit call type arguments `parse<T>(v)`, enforcing `sealed/001` (stopping input peeling at foreign `sealed`, `secret`, `tagged`, and closed-unit boundaries) and `lifecycle/005` transition authority, while rejecting untrusted `unknown` (confined to `schemaDecode`).
  - **Collection boundary & non-empty total builtins (`P1b`, `P7c`)**: added `filterMap(xs, fn[, { concurrency }])` (pure and effectful, propagating expected `B[]` into callback `Option<B>` so `filterMap(xs, (n) => parse(n))` infers `B`, enforcing atomic `Ref` discipline under parallel concurrency, and propagating `0 <= len(result) <= len(xs)` bounds) plus total proof-carrying `first(xs)`, `last(xs)`, and `reduce1(xs, fn)` (pure and effectful) requiring compile-time `len(xs) > 0` proofs and returning `E` directly without `Option`.
  - **Accumulating boundary errors, custom `where` messages, and parse-at-the-edge `architecture` rules (`P6`)**: checked entry validation now emits `{ errors: "all", onExcessProperty: "error" }` and `schemaDecode(s, input, { errors: "all" })` opts into multi-error accumulation; refined declarations accept an optional trailing message literal `where (x) => ... "message"` (`declaration/018` on empty message) emitted into `Schema.makeFilter` and `effektive test`; `effektive.json` `architecture` rules add `forbidUnknownInput: true`, transitive `forbidSchemaDecode: true`, and `checkedExports: true` (wrapping explicitly-annotated data parameters of exported `~>` functions in checked entry validation).
  - **Opt-in TypeScript nominal branding (`P5`)**: added top-level `"nominalBrands": true` in `effektive.json` (and `emitModuleWithOptions`), emitting zero-cost phantom `unique symbol` brands via `$nominal` while preserving Effect 4's runtime-validating `.make` on unsealed untagged data-only nominal types so TypeScript callers cannot swap distinct newtypes such as `UserId` and `OrderId`, while keeping default emission 100% byte-identical and cast-free.
  - **Independent IR validator parity**: validated IR v17 `parse`, `schema-decode` `allErrors`, `predicateMessage`, `first`/`last`/`reduce1`/`filterMap` shapes and non-empty proofs with `0 unfired rejection sites`.

- Completed Wave A of the Six First Principles type-driven soundness plan (zero IR wire change, stays IR version 16):
  - **Stacked nominal refinements (`P2`)**: refined types can now stack directly over any non-secret nominal identity, tagged record, or closed unit (`type PositiveCents = Cents where (c) => c > 0`, `type ShortName = NonEmptyName where (s) => len(s) <= 40`, `type ShortDelay = NonNegDelay where (d) => d <= 5000ms`), regardless of declaration order in a module, propagating all base predicates through `typeAssumptionsAt`, `inputTypeAssumptions`, closed-unit arithmetic, local sealed emission casts, and the independent IR validator.
  - **Uninhabited refinement rejection (`P3a`, `declaration/023`)**: every refined type declaration (outside `lifecycle` states, which continue reporting `lifecycle/004`) is statically checked for satisfiability against its stacked base predicates, required field refinements, and implicit `len >= 0` bounds in both the checker and the independent IR validator (`validate/refinements.ts` + `validate/lifecycle_checks.ts`).
  - **Anti-shotgun redundant-guard enforcement (`P3b`, `refinement/001`)**: added opt-in `forbidRedundantGuards: true` to `effektive.json` `architecture` rules, rejecting `if` branch guards already guaranteed (`else` unreachable) or contradicted (`then` unreachable) by refined types and facts in scope.
  - **Generalized monotone arithmetic & multi-spread length proofs (`P7a/b`)**: generalized scalar bound reduction across `+`, `-`, and `*` (proving `Positive + Positive : Positive`, `Positive + NonNeg : Positive`, `Positive * Positive : Positive`, `NonZero * NonZero : NonZero`, `HalfPercent + HalfPercent : Percent`, `p * 2 : Positive`, and `div(x, a + b)` / `div(x, a * b)` with independently verified proof certificates) and added per-spread lower bounds for multi-spread list concatenations (`[...nonEmpty, ...more]`, `[x, ...nonEmpty, ...more]`).

## 0.25.0 - 2026-12-12

- Added zero-boilerplate deterministic `TestClock` / `Random` / `Arbitrary` replay testing via `effektive test [root] [--seed <N>] [--samples <N>] [--emit <path>] [--json]`:
  - Pure IR-to-Effect-4.1.2 harness generator (`src/core/replay_harness.ts`, exported via `src/core/frontend.ts` and `src/core/mod.ts`) that extracts tight numeric interval (`isBetween` / `isGreaterThanOrEqualTo` / `isLessThanOrEqualTo`) and length (`isMinLength` / `isMaxLength`) bounds directly from IR `where` predicates, supports `secret` (`Schema.RedactedFromValue`), `sealed`, `tagged` records, `Option`, `Tuple`, `Union`, `optionalKey`, `Duration`/`Instant`, recursive `Schema.suspend`, and fallback `Schema.makeFilter` predicates.
  - Runs pure and effectful exports offline inside an isolated temporary directory with zero OS permissions (`HostIo.denoRun`, pinned `npm:effect@4.1.2` lockfile), advancing `TestClock.layer()` virtually (measuring exact millisecond virtual elapsed time inside the fiber so multi-hour `sleep(24h)` workflows finish in milliseconds), seeding `Random.withSeed`, scoping `Scope` effects, and synthesizing deterministic seeded service stubs that memoize `readonly` methods by structural `Equal.equals`.
  - Verifies zero runtime defects (`Cause.hasDies`), closed declared `fails` sets (`Cause.findErrorOption`), decoded return `Schema.is` conformance, and bit-for-bit replay determinism (`Equal.equals` + identical virtual elapsed milliseconds), reporting reproducible `--seed <N>` and failing input on failure.
  - `--emit <path>` (or `-` for stdout) emits a standalone strict-TypeScript-checked replay harness without executing it, and `--json` prints the canonical JSON report.

- Added statically verified `lifecycle` state-machine transition graphs and bumped the IR wire version to 16:
  - Contextual `[export] lifecycle Name { initial ...; From -> To1 | To2; terminal ... }` declaration syntax with `->` (`TokenKind.ThinArrow`), keeping `lifecycle`, `initial`, and `terminal` usable as ordinary identifiers everywhere outside lifecycle headers/clauses.
  - Declaration-time structural and graph verification (`lifecycle/001`–`004`): requires at least one `initial` state, local `tagged type` states belonging to at most one lifecycle, no duplicate entries/transitions, no outgoing edges from `terminal` states (`lifecycle/001`); proves every declared state is reachable from `initial` (`lifecycle/002`); proves liveness / freedom from dead-end traps and inescapable cycles (`lifecycle/003`, supporting both finite lifecycles with `terminal` states and cyclic terminal-free lifecycles); and proves no state's `where` invariant conjoined with required field refinements and `len >= 0` is provably unsatisfiable (`lifecycle/004`).
  - Static transition authority (`lifecycle/005`): constructing a non-initial lifecycle state via constructor, implicit record literal, or `schemaMake` requires a lexically in-scope predecessor witness (supporting direct parameters, narrowed `match` arms including `State(_)`, unions where every member is a predecessor, and required record/tuple/untagged-identity fields); in-place record updates `{ ...state, ... }` require `initial` or a declared self-transition `State -> State`; `schemaDecode` remains the explicit external wire boundary.
  - Cross-module contract propagation & SemVer diffing: `LifecycleDecl` and `Import.lifecycles` carry lifecycles governing exported states across modules (even without importing the lifecycle name), and `effektive diff` classifies removing a lifecycle, constraining existing states, changing `initial`/`terminal`, or removing a transition as `MAJOR` and adding a transition or brand-new lifecycle as `MINOR`.
  - Independent IR validator parity (`src/core/validate/lifecycle_checks.ts` with independent difference-constraint UNSAT checker and `0 unfired rejection sites`), zero runtime code emission (including skipping `import { LifecycleName }` in emitted `.ts`), plus editor hover, document symbols, semantic tokens, completions, TextMate grammar, and playground highlighting.

## 0.24.0 - 2026-12-12

- Added static information-flow secrecy and bumped the IR wire version to 15:
  - Contextual `secret` type modifier (`[export] [sealed] secret type Name = Base [where ...]`, or `secret sealed type`) for non-tagged data-only identities (`declaration/017` on aliases, non-literal unions, bare names, `secret tagged type`, or non-data bases; `declaration/007` on self-recursion).
  - Strict opacity and non-interference: `unfold` stops at `secret`, blocking implicit widening, implicit adoption, field reads, record updates, arithmetic, ordering, `===`/`!==`, `if`, `match`, and collection/data builtins without `declassify`, while allowing services and `schemaDecode`/`schemaMake` to forward `secret` values untouched.
  - Deep sink enforcement (`secret/001`): rejects any type containing a secret in `error` declaration fields, `log` messages and `fields`, `schemaEncode`, and raw `schemaDecode` inputs.
  - Explicit tracked elimination via direct-only, non-shadowable `declassify(x)` (`type-mismatch/010` on pipeline, `type-mismatch/003` on non-secret, `sealed/001` on foreign `sealed secret`), lowering to IR `{ kind: "declassify", value }` with full independent validator parity (`0 unfired rejection sites`).
  - Transitive cross-module `declassify` tracking powering `effektive.json` `architecture` `forbidDeclassify: true` (`requirement-contract/004` with call-chain related spans), `effektive check --matrix` (`Declassify` column `D`), and `effektive diff` (`MAJOR` on adding `declassify` or toggling `secret`; `MINOR` on removing `declassify`).
  - Effect 4 `Redacted` emission (`Schema.RedactedFromValue(...)`, `Redacted.make<Base>(...)`, `Redacted.value(...)`, `$sealed` composition, and `Schema.Codec.Encoded<typeof ...>` on encoded Schema positions), plus editor hover/completions and TextMate/playground syntax highlighting.

## 0.23.0 - 2026-12-11

- Added proof-carrying total array indexing `get(xs, i): E`: takes an array (or identity over one) and a non-unit `int` index in a direct, shadowable call, requires a compile-time proof of `0 <= i && i < len(xs)` (`type:effect/InBoundsIndex`, `type-mismatch/013` with hint `0 <= index && index < len(array)`), is verified independently by the IR validator (including refined array call results and bounded list spreads), and emits guardless `xs[i]!` with zero `Option` allocation and zero runtime bounds check.

- Added total `tryInt(x: number): Option<int>`: takes a non-unit `number` (or `int` / numeric identity) in a direct, shadowable call and emits `$tryInt(x)` returning `Some(x + 0)` for safe integers (normalizing `-0` to `+0`) and `None` for `NaN`, infinities, fractions, or out-of-range values with zero runtime throws.

- Added proved `$int` overflow elision (`type:effect/SafeInt`): on statically bounded integer `+`, `-`, `*`, and unary `-` expressions proved strictly from existing facts in scope (with safe-zero guards preventing `-0` on `*` and a 256-step solver budget cap so optional elision never starves mandatory proofs), the checker attaches a `SafeInt` certificate verified independently by the IR validator and the emitter elides the `$int(...)` runtime wrapper.

- Added `effektive check [root] --audit-host` (`src/cli/host_audit.ts`), a zero-dependency static TypeScript FFI escape audit over hand-written host `.ts`/`.tsx`/`.mts`/`.cts` files (skipping compiler-generated modules, `.d.ts` files, ignored directories, and symlinks) that flags `as any`, `as never`, `as unknown as <T>`, and non-`.tsx` `<any>`/`<never>` assertions (`host-audit/001`, while keeping safe `as unknown` widening allowed) and `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck` directives (`host-audit/002`), supporting `--pretty` and exiting `1` when findings exist.

- Enforced cancellation-safe `race` and atomic `Ref` checks in concurrent `all`/`map` (`requirement-contract/003`, with independent IR validator parity): `race` now rejects non-`readonly`/non-`idempotent` service methods, unscoped `Scope`, and direct writes (`setRef`/`updateRef`) to outer `Ref`s in raced branches; concurrent `all(..., { concurrency })` and concurrent `map(..., { concurrency })` (both array and `Stream`, when `concurrency` is `"unbounded"` or `> 1`) reject direct `setRef` on outer `Ref`s while permitting atomic `updateRef`, branch-local `Ref`s, and sequential `{ concurrency: 1 }`.

- Added relational `len` refinement propagation across `len(x)` (`>= 0`), `map` and `sort` (exact length preservation, enabling `race(map(nonEmpty, ...))` without redundant `if (len(...) > 0)` guards), `filter` (`0 <= len(result) <= len(xs)`), and list spreads (`[x, ...xs]` exact length `k + len(xs)` and multi/dynamic-spread lower bounds `>= k`), plus sound positive `&&` conjunct extraction in `if` and `&&` branches (`thenCondition`) without polluting `else`/`||`, and fixed a pre-existing validator scoping bug where function/closure parameters were released before verifying top-level return refinement proofs.

- Eliminated the last remaining builtin precondition runtime `RangeError` (`negative retry delay` in `$schedule`) by proving `retrySchedule(step)` delays non-negative (`d >= 0ms`, `type:effect/NonNegDuration`, `type-mismatch/013`) statically across inline arrows (with `attempt >= 1` and positive-constant `*`/`+` non-negativity reduction) and non-inline step functions returning `Option<D>`, and enabled refined closed-unit identities (`type Delay = Duration where (d) => d >= 0ms` and `Instant where ...`) with full closed-unit isolation and independent validator parity.

- Added transitive ambient `Clock` and `Random` dependencies to exported `ContractPayload` entries and module interface hashes in `effektive interface` / `effektive diff`: adding an ambient `Clock` or `Random` dependency to an exported function now classifies as `MAJOR` (`--fail-on-major` exits `1`), and removing one classifies as `MINOR`.

## 0.22.0 - 2026-12-11

- Confined `null` to Schema wire codecs and bumped the IR wire version to 14: source `null` in expressions, types, and patterns now reports `syntax/020`, nullable binding arms are retired (only `None` is a valid bare-name pattern), and IR `{ kind: "null" }` and `{ kind: "bind" }` nodes are removed. Domain absence standardizes on `Option<T>`, while the new `schemaNullable(Schema<D, E, RD, RE>) : Schema<Option<D>, unknown, RD, RE>` builtin emits Effect 4's `Schema.OptionFromNullOr(...)` and `schemaNullToMissingKey` / `schemaDefaultKey(..., { on: "null" })` produce wire `unknown` encoded types.

- Enabled sound structural `===` and `!==` on compatible `dataOnly` composite values (records, tagged records, `Option`, tuples, arrays, and user errors), emitting Effect 4's `Equal.equals` / `!Equal.equals` while keeping compile-time rejection (`type-mismatch/007`) of functions, effects, `unknown`, `void`, closed-unit mixing, distinct nominal identities, and tagged/plain record mixing, with full independent IR validator parity.

- Tightened operator identity preservation: unrefined string `+` preserves string identity (`u + ""` stays `UserId` and cannot adopt `Title`), while identity-erased operator results (`Cents * Cents`, `Cents / Cents`, `Cents / 2`, `Cents % Cents`, `Duration * Duration`, `Duration / Duration`, `NonEmpty + ""`, and unannotated locals bound to them) cannot implicitly adopt any untagged or refined identity without an explicit constructor (`Int(...)`, `Meters(...)`, etc.).

- Added transitive runtime `Clock` (`now`, `sleep`, `timeout`, scheduled `retry`) and `Random` (`random`, `randomInt`) tracking across modules: `effektive.json` `architecture` rules now support `forbidClock: true` and `forbidRandom: true` (`requirement-contract/004` with call-chain related spans), and `effektive check --matrix` surfaces `Clock` (`C`) and `Random` (`N`) columns without colliding with user `service Clock`.

- Eliminated emitted runtime `RangeError` guards for `div`, integer `%`, `Duration / int`, `sleep`, `timeout`, `randomInt`, and `race` by enforcing compile-time refinement preconditions (`NonZeroInt`, `NonNegDuration`, `OrderedBounds`, `NonEmptyJobs`, reporting `type-mismatch/013` with Elm-style hints) with independent IR validator proof-certificate verification. Refinement predicates and branch facts now also support `Duration` literals (`0ms`, `5s`, etc.) and `len(x)` calls. `retrySchedule` retains its runtime non-negative duration check for non-linear backoff formulas.

- Closed the TypeScript host boundary across three layers: (a) `sealed` declarations emit zero-cost unexported phantom `unique symbol` brands and disable `.make` via `$sealed` so foreign TypeScript cannot forge or pass raw values; (b) `$hostCheck` now validates all non-`void`/non-`never`/non-`unknown` checkable data service results (including primitives, `int`, `Duration`, `Instant`, `Option`, records, unions, arrays, tuples, refined, and tagged types) and source-declared service `fails` errors via `Effect.mapError`; and (c) checked entries and `$hostCheck` service results defensively deep-clone and freeze mutable JS containers via `$freeze` (decoding via `Schema.toType` at service boundaries so undeclared accessors are ignored and excess properties are stripped).

- `retry` now rejects direct writes (`setRef` and `updateRef`) to a `Ref` not created by `makeRef` inside the same `retry` attempt (`requirement-contract/003` with related spans, and independent validator `validation/003` parity). Reads via `getRef` and writes to retry-local `Ref`s stay allowed.

- Added `effektive interface [root]` and `effektive diff <before> [after] [--fail-on-major]` (plus programmatic `buildProjectInterface`, `serializeProjectInterface`, `parseProjectInterface`, `diffProjectInterfaces`, and `formatContractDiff` in `src/core/frontend.ts`) to snapshot canonical span-free project contracts and classify exported changes as `PATCH`, `MINOR`, or `MAJOR` (including inferred failure growth, execution-mode flips, replayability changes, and refinement entailment).

- Added `--pretty` to `check`, `build`, and `watch` to render multi-line diagnostics with source excerpts, span carets, inline related notes, edit-distance "did you mean" typo suggestions (`unknown-name/001..003`, `type-mismatch/005..006`), readable predicate hints on `type-mismatch/013`, and code-level repair hints (`repairCode`). LSP diagnostics also surface specific hints when present.

- Effektive requires Deno 2.9.9. The VS Code extension and the packaged CLI and server entry points reject Deno 2.9.8.

- Completion after a separator and a space offers the entries of a `with` list or a `Layer` slot. Before, it offered value names.

- `schemaDecode` and `schemaEncode` take an explicit Schema and a value. One argument gives `type-mismatch/004`. Bind an identity Schema for the same checked type. For a private type, use a Schema or decoder from the owning module. [Migration guide](docs/migration.md#schema-runners)

- `retry` and `repeat` use `while` as the predicate option. The compiler reports `type-mismatch/010` for an `until` option. Invert a lone stop predicate with `!stop(value)`. With both predicates, use `keep(value) && !stop(value)`. Use `~>` for an effectful predicate. Bind callback factories in their original order. Ordinary `until` names and record fields remain valid. The version 13 IR validator and emitter still accept the legacy option.

- The `race` builtin accepts one array. Write `race([left, right])` for two jobs. A literal without spreads suspends expressions that produce ordinary values. The version 13 IR validator and emitter still accept the `race` node.

- Declare generated record tags with `tagged type`. Each tag uses `<module>#<Name>`, independent of union membership. `declaration/022` names the records that need explicit tags in a legacy union.

- Omit `unknown` when the compiler infers the same checked entry input without the annotation. `type-mismatch/016` identifies the annotation. The editor and `check --fix` remove it when the edit preserves comments.

- Requirement lists use explicit methods such as `Store.read`. A bare service gives `requirement-contract/005`. The editor fix and `check --fix` list each current method. The Layer provision slot still takes whole services, and `Scope` names the reserved capability.

- The `fail`, `all`, `run`, `scoped`, and `forkScoped` builtins require direct calls. The compiler reports `type-mismatch/015` at the first valid stage name of a pipeline, and later stages report after that stage is rewritten. Bind the operand at its original position when an inline call would change when it runs. Keep any tuple type annotation for `all`.

- The `map`, `filter`, and `fold` builtins require direct calls. A valid stage for one of these names gives `type-mismatch/015`. Use a binding at the original evaluation point if an inline call changes when the collection is read.

- A valid stage for `Some`, `div`, `trunc`, `floor`, `round`, `ceil`, `text`, `len`, `at`, `sort`, or `retrySchedule` gives `type-mismatch/015`. Write a direct call. If the argument needs its own type context or evaluation point, bind it there first. Add an explicit type when the binding would lose checked input evidence.

- An identity constructor in a pipeline gives `type-mismatch/015` if the stage passes the call checks. Write `Target(value)`. If the constructor changes the operand's inferred type, bind the operand at its original position before you call the constructor.

- A service method in a pipeline gives `type-mismatch/015`. Bind the pipeline input at its original evaluation point. Then pass the binding as the first argument of a direct service call.

- A pipeline into an ordinary function gives `type-mismatch/015`. Write a direct call and pass the pipeline input as its first argument.

## 0.21.0 - 2026-12-09

- The service header `imports Users from "./users-service.eff"` gives `syntax/021` with a fix that writes `import { Users } from "./users-service.eff"`. An ordinary import now names a service like any other declaration, and an import grants no service method. The diagnostic `requirement-contract/002`, the header bound, is retired. Every exported function now closes an omitted `with` clause. A service call in such an export gives `requirement-contract/001`. The fix "Add missing with entries" always writes method names, for example `with Users.find | Users.save`.

- The IR version is 13. The compiler removes `provide` in both forms, with the IR nodes `provide` and `provide-layer`. A source call of `provide` gives `unknown-name/005`. Export the layer from source, and list the service methods in the `with` clause of each job. The host entry supplies the layer with `Effect.provide`, `Layer.provide`, or `Layer.provideMerge`.

- The compiler removes `.effi` host interface files, `provider` declarations, `opaque type`, the `borrow` parameter qualifier, `host:` imports, the `host` registry in `effektive.json`, and the companion module. The IR drops the fields `FunctionType.borrows`, `Parameter.borrow`, `TypeDecl.opaque`, and `MethodDecl.borrows`. The diagnostics `syntax/012`, `syntax/013`, `declaration/016`, and `host-boundary/001` no longer exist. A `.effi` file gives `module/006`. A `host:` import gives `module/007`. A `host` key in `effektive.json` gives `module/008`. Write a `service` declaration and a `layer`, and supply the layer with `Effect.provide` in the host entry. The host's own `deno check` reports a missing service or a wrong method type.

- The IR type kind `provider` is now `layer`. Diagnostics print a Layer type as `Layer<Services, E, R>`, the form that source writes.

- `watch --tsc` reruns `deno check` only after a source revision. The check reads only the generated modules, with its own `--config` and `--lock`. A change to a hand-written `.ts` file, `deno.json`, or `deno.lock` no longer prints `host inputs changed; rechecked: (none)`.

- Each service method call whose result contains a tagged record checks that result, for every implementation of the service. The check moves from the removed host provider wrapper to the call. The `TypeError` text for an unsound host value stays the same.

- Ordinary `match` expressions with `true` and `false` arms give `pattern/005`. Use `if` for this decision. An invalid Boolean condition raises the same `TypeError` as the retired form.

- The source operator `??` gives `syntax/020`. Use an exhaustive `match` for an `Option` or a nullable union.

- An empty `else` on a void guard gives `declaration/020`. This applies when the then branch fits `void`, including `never`.

- Record literals require a value for each named field. The CLI and editor can expand shorthand fields. Local destructuring gives a diagnostic. One binding and ordered field reads replace it.

- Each arrow parameter list uses parentheses. The compiler flags a bare parameter and offers a fix. This also applies to refinement predicates.

## 0.20.0 - 2026-12-08

- A function that runs effects takes the arrow `~>`, a pure function takes `=>`, and the checker reports a `=>` on a body that runs effects as `execution-mode/006` and a `~>` on a pure body as `execution-mode/007`. Before, `=>` marked both kinds of function.
- A function type uses the same arrows, so `(x: A) => B` is a pure type and `(x: A) ~> B` is an effect type that takes `fails` and `with` rows, and the `pure` type modifier is removed. Before, a `pure` modifier marked a pure function type.
- The editor marks each reference to a function that runs effects with the semantic token modifier `effect`, and hover prints `name(params) ~> Result` for it. Before, a reference to a pure function and to an effectful function looked equal.
- A quick fix "Write `~>`" or "Write `=>`" replaces a wrong arrow, and `effektive check --fix` replaces each wrong arrow in a project.

## 0.19.2 - 2026-12-07

## 0.19.1 - 2026-12-03

- few fixes

## 0.19.0 - 2026-12-03

- The editor offers the `fails` clause action and the inlay hint of a function under `writtenContracts: true`. Before, the `requirement-contract/004` diagnostic of the missing clause removed both, so they were absent for the functions that needed them.
- The editor offers a code action that writes the inferred `with` clause of an export in a module with service headers, as `Write with Pool`, or `Write with never` for an empty set. The `fails` clause action comes first. The diagnostic message of `requirement-contract/004` prints the clause in the same form.
- The documents define the promise of each replayability modifier. `readonly` promises that a call has no observable effect. `idempotent` promises law R: a call that fails with an error that `retry` repeats, followed by a successful call with equal arguments, has the effect of one successful call. It does not promise that two successful calls have the effect of one call. Before, the documents named the modifiers only through retry safety.
- An `architecture` rule in `effektive.json` accepts `writtenContracts: true`. Each exported function in a matching module must write its `fails` clause, and its `with` clause in a module with service headers. A missing clause gives `requirement-contract/004` with the inferred clause, as in `` `f` has no `fails` clause, which the `architecture` rule for `core` requires: write `fails Bad` ``. A written clause stays the checked bound, so a body change that adds a failure gives `failure-contract/001`.

## 0.18.1 - 2026-11-29

- The emitted TypeScript keeps a type argument other than a record on one line when the type fits with its trail, as `deno fmt` does, as in `Option.Option<readonly [A, B]> =\n  Option.some<readonly [A, B]>([1, 2]);`. This covers each one-argument type in a binding, a parameter, and a tuple element. Before, a tuple broke inside the brackets, as `<readonly [\n  A,\n  B,\n]>`.
- The emitted TypeScript breaks the value of a binding before `.some<` when `Option.some<` does not fit beside the `=` and `Option` does, as `deno fmt` does, as in `= Option\n  .some<ReadonlyArray<T>>([x]);`. This covers a local binding and a top-level constant. Before, the value moved below the `=`.
- The emitted TypeScript puts the type argument of `Option.some<...>(` on lines of its own when it does not fit, as `deno fmt` does, as in `Option.some<\n  ReadonlyArray<{ readonly f: T }>\n>([x]);`. A record type stays beside the brackets. Before, the type stayed on one line or broke inside the brackets.
- The emitted TypeScript keeps the head of an arrow alternate beside the test of a conditional past column 80, as `deno fmt` does, as in `return ttt ? [] : (yield* g((x: Int) =>` at column 82. The room is two more columns for each enclosing arrow body below its arrow, back to an arrow whose body is the conditional. Before, `?` and `:` went to lines of their own.
- The emitted TypeScript breaks the first bracket of an arrow body when a conditional keeps the head of its arrow alternate on the first line, as `deno fmt` does, as in `ttt ? [] : (yield* g((x: Int) =>\n  Effect.succeed(\n    body,\n  )\n));`. Before, the body stayed on one line when it fitted at its own indent but not below the arrow of the separate lines.
- The emitted TypeScript puts `?` and `:` of a conditional on lines of their own when the arrow body of a call alternate fits below the arrow, as `deno fmt` does, as in `: (yield* g((x: Int) =>\n  body\n));`. Before, the conditional stayed on one line when that body line ended at column 79 or 80.
- The emitted TypeScript moves the value of a constant below the `=` when the type breaks and the value opening does not fit after the last line of the type, as `deno fmt` does, as in `> =\n  name;`. Before, the value stayed beside the `=` and passed column 80.
- The emitted TypeScript keeps a `Schema.suspend(...)` field value beside a long label and breaks the call, as `deno fmt` does, as in `label: Schema.suspend(\n  (): Schema.Codec<Node, NodeEncoded> => Node,\n),`. A longer label breaks the call before `.suspend`. Before, the value moved below the label.
- The emitted TypeScript moves the call of a recursive schema below the `=` when the first line of its body, as `Schema.Union([`, does not fit beside the arrow, as `deno fmt` does, as in `$t0 =\n  ((self: Schema.Codec<T, T, never, never>) =>\n    Schema.Union([`. When the body fits below the arrow only without `($t1);`, `$t1` takes a line of its own. Before, the call stayed beside the `=` when the arrow fit there.
- The emitted TypeScript puts each member of a union type argument of `Schema.Codec<...>` on a line of its own after a bar when the union does not fit with its comma, as `deno fmt` does, as in `Schema.Codec<\n  T,\n  | T\n  | null,\n  never,\n  never\n>`. Before, the union stayed on one line.
- The emitted TypeScript moves a parameter type below the parameter name when the type does not fit beside the name, as `deno fmt` does. A Schema type with metadata then puts each member on a line of its own after `&`, as in `s:\n  & Schema.Codec<\n    D,\n    E,\n    never,\n    never\n  >\n  & {`. This covers a function parameter, a closure parameter, a function type parameter, a layer method parameter, an `unfold` state parameter, and a null-key adapter. A metadata member that does not fit beside its label moves below the label, as in `readonly "~type.constructor.default":\n  "with-default";`. Before, `deno fmt` changed these layouts.
- The emitted TypeScript lays out a schema view argument, a constructor default, a key default, a null-to-missing key, and an optional transformation as `deno fmt` does. A view argument that spans lines gets a line of its own after `>(`. Each call of a default breaks, and the null-key default puts each property and statement on a line of its own, as in `Schema.decodeTo(Schema.toType($t1), {\n  decode: SchemaGetter.transformOptionalEffect(($t2) => {`. Before, each default was on one line, and `deno fmt` changed it.
- The emitted TypeScript puts each member of a Schema type with metadata on a line of its own after `&`, as `deno fmt` does, in a result type, a binding type, a type alias, and a `Schema.make<...>` type argument, as in `):\n  & Schema.Codec<D, E, Read, Write>\n  & {\n    readonly "~type.make.in": M;`. Before, the intersection was on one line, and `deno fmt` changed it.
- The emitted TypeScript puts `?` and `:` of a conditional on lines of their own when its alternate is a call with an arrow and the line through the head of the arrow body does not fit, as `deno fmt` does, as in `ttt\n  ? Option.none()\n  : Option.some<...>((x: Int) =>\n    Effect.succeed(...)\n  );`. Before, the conditional stayed on one line, and `deno fmt` changed it.
- The emitted TypeScript puts each argument of a call on a line of its own when the line through the head of the last arrow body does not fit beside the call, as `deno fmt` does, as in `Stream.map(\n  source,\n  (s) => f(s, other),\n);`. This covers an effectful map of two arguments. Before, the arrow stayed on the line of the call, and `deno fmt` changed it.
- The emitted TypeScript breaks the type argument of a layer method parameter and of an `unfold` state parameter when the line through its comma does not fit, as `deno fmt` does, as in `$t1: Option.Option<\n  T\n>,`. Before, the type stayed on one line, and `deno fmt` changed it.
- The emitted TypeScript puts each member of a long union inside broken brackets on a line of its own after a bar, as `deno fmt` does, as in `x: Option.Option<\n  | A\n  | B\n>,`. This covers `Option.Option<`, `ReadonlyArray<`, `Stream.Stream<`, and a tuple element. Before, the union stayed on one line, and `deno fmt` changed it.
- The emitted TypeScript moves an arrow body that spans lines below the arrow, as `deno fmt` does, as in `> =>\n  Stream.map(source, (s) => {`. This covers a call with a block arrow and a call with a broken object argument. Before, the call stayed beside the arrow when its first line fit, and `deno fmt` changed it.
- The emitted TypeScript keeps the arrow of an effectful filter on one line and breaks the second call, as `deno fmt` does, as in `Effect.filter<Int, never, S>((n: Int) => ...)(\n  xs,\n);`. When the arrow body moves below the arrow, `)` moves below the body. When the binding cannot hold `Effect.filter<`, the call breaks before its dot. Before, `deno fmt` changed these forms.
- The emitted TypeScript puts each argument of a map with options or an effectful fold on a line of its own when the arrow does not fit beside the call, as `deno fmt` does, as in `Effect.forEach(\n  items,\n  (item: Item) =>\n    body,\n  { concurrency: "unbounded" },\n);`. A last record stays beside the arrow when the line through `{` fits. Before, the arrow stayed on one line, and `deno fmt` changed it.
- The emitted TypeScript keeps `yield*` and a schema decode or encode beside the `=` of a binding, as `deno fmt` does, as in `= yield* Schema.decodeUnknownEffect(` with the schema on the next line. When that line does not fit, the call breaks before its dot. Before, the call moved below the `=`.
- The emitted TypeScript breaks the type argument of a parameter type when the line through its comma does not fit, as `deno fmt` does, as in `x: Option.Option<\n    T\n  >,`. This covers function, function type, closure, and lifted parameters. Before, the type stayed on one line, or moved below the parameter name.
- The emitted TypeScript breaks the type argument of a binding type when the line through `<` fits and the line through `=` does not, as `deno fmt` does, as in `const v: SynchronizedRef.SynchronizedRef<\n  number\n> = yield* SynchronizedRef.make(0);`. A tuple element that ends at column 80 before its comma breaks its type argument too. Before, the type moved below the colon or stayed on one line, and `deno fmt` changed it.
- The emitted TypeScript keeps `yield*` and a builtin call beside the `=` of a binding and breaks before the dot, as `deno fmt` does, as in `= yield* SynchronizedRef\n  .make(0);`. This covers calls such as `SynchronizedRef.make`, `Effect.race`, and `Option.none()`. Before, the value moved below the `=`, and `deno fmt` changed it.
- The emitted TypeScript breaks the arguments of a lifted arrow that is called at once, as `deno fmt` does, as in `((x: Int) => body)(` with `$t0,` on the next line. When the body moves below the arrow, the arguments indent one level deeper. A broken comparison in an arrow body indents its second line. Before, `deno fmt` changed these forms.
- The emitted TypeScript keeps a conditional whose alternate is an effectful arrow on one line up to the arrow, as `deno fmt` does, as in `ttt ? ggg : ((x: Int) =>` with `Effect.gen(function* () {` below it, when the line through the `{` fits. Before, `?` and `:` went to lines of their own, and `deno fmt` changed them.
- The emitted TypeScript keeps a conditional whose alternate is a parenthesized arrow on one line up to the arrow, as `deno fmt` does, as in `ttt ? g : (($t0: Int) =>` with the body below it. This occurs when the body does not fit below the arrow of the separate lines and the line through the head of the body fits. Before, `?` and `:` went to lines of their own, and `deno fmt` changed them.
- The emitted TypeScript keeps a conditional whose alternate calls an arrow with a block on one line up to the `{`, as `deno fmt` does, as in `ttt ? [] : (() => {`, when that line fits. Before, `?` and `:` went to lines of their own, and `deno fmt` changed them.
- The emitted TypeScript puts `?` and `:` of a conditional on lines of their own when the consequent spans lines, as `deno fmt` does, as in a consequent `Option.some<...>((x: Int) =>` with a block body. Before, the conditional stayed on one line, and `deno fmt` changed it.
- The emitted TypeScript moves the type of a module constant below its colon when the type does not fit beside it, as `deno fmt` does, as in `export const <long name>:\n  Schema.Codec<Text, Text, never, never> = Schema.toType(Text);`. A short value that does not fit moves below its `=`. Before, the type broke at its brackets, and `deno fmt` changed it.
- The emitted TypeScript keeps a conditional with a parenthesized alternate on one line up to the opening bracket of the inner call, as `deno fmt` does, as in `return ttt ? [] : (yield* g(`. A conditional whose alternate calls a lifted arrow puts `?` and `:` on lines of their own. Before, `deno fmt` changed both forms.
- The emitted TypeScript keeps the array body of a curried arrow beside the last arrow, as `deno fmt` does, as in `() => () => [` with the elements below it. Before, the body moved to a line of its own, and `deno fmt` changed it.
- The emitted TypeScript puts each element of a tuple type that does not fit on a line of its own, as `deno fmt` does, as in `(): readonly [` with the elements below it. An element that does not fit on its line breaks its type argument. Before, the tuple stayed on one line and broke inside an element, and `deno fmt` changed it.
- The emitted TypeScript puts each property of an object on a line of its own when one property spans lines, as `deno fmt` does, as in `Effect.catchTags({` with each handler below it. Before, the first property stayed on the line of the `{`, and `deno fmt` changed it.
- The emitted TypeScript keeps a conditional on one line when only its alternate breaks, as `deno fmt` does, as in `return done ? Option.none() : Option.some<Pair>([`. When the alternate fits on its own line, or the text up to its opening bracket does not fit, `?` and `:` go on lines of their own. Before, the conditional always broke before `?`, and `deno fmt` changed it.
- The emitted TypeScript moves a long union type below its `=`, `:`, or `=>` as `deno fmt` does, with one `| member` on each line, two columns deeper. This covers a type alias, its encoded mirror, a record field, a parameter, and a function result. A union result of `Effect.Effect<` gets one member on each line in the type arguments. Before, the union stayed beside its label and broke inside a member, and `deno fmt` changed it.
- The emitted TypeScript puts each member of a long failure, requirement, or `Layer.Layer` services union on a line of its own after a leading `|`, as `deno fmt` does, when the type arguments of `Effect.Effect<` break. A union that fits on its line stays flat. Before, the union stayed on one line past 80 columns, and `deno fmt` changed it.
- The emitted TypeScript lays out a schema transformation and a recursive schema as `deno fmt` does. In `text.pipe(Schema.decodeTo(integer, SchemaTransformation.transformEffect({ decode, encode })))`, each call breaks, each property gets a line of its own, and each conversion body moves below its `=>`. The block of a recursive schema puts each statement on a line of its own. Before, each form was on one line, and `deno fmt` changed it.
- The emitted TypeScript breaks the type argument of an option or array result type that does not fit, as `deno fmt` does, as in `): Option.Option<\n  Name\n> =>`. A parameter list before the result breaks first. Without parameters, `(): Option.Option<` stays beside the `=` or the arrow. The rule applies to a function declaration, a function type, and an option inside an `Effect.Effect<` result. Before, the brackets stayed closed, and `deno fmt` changed 445 of 1290 generated cases.
- `retrySchedule(step)` emits `$schedule(step)`, a call of a module helper. The helper holds the schedule step in a layout that `deno fmt` keeps. The type `Schedule.Schedule<number, E>` breaks its type arguments when it does not fit, as `deno fmt` does. Before, the step was on one line inside each call, and `deno fmt` changed it. The step expression still runs once, at the call.
- The emitted TypeScript puts each call argument on a line of its own when an argument before the last spans lines, as `deno fmt` does, as in `Effect.retry(\n  Effect.suspend(() =>` with a block job. When the body of a last arrow argument moves below its arrow, the `)` of the call moves to a line of its own. Before, the call kept its first argument on its line, and `deno fmt` changed it. A new property test runs `deno fmt` on each module of six generated projects. At the previous commit, `deno fmt` changed 22 of 48 such modules.
- The emitted TypeScript puts each statement of the suspended block of `sleep`, `timeout`, and `randomInt` on a line of its own, as `deno fmt` does. A guard that does not fit on its line gets braces, as in `if (!($t1 > $t0)) {`. Before, the block was on one line, and `deno fmt` changed it.
- The emitted TypeScript lays out a function type without parameters as `deno fmt` does when its result does not fit after the arrow, as in `export type Name = () =>`. The result moves below the `=>`, or the function type moves below the `=` of a type alias. A function type keeps its result beside the arrow when a parameter list can break, before the arrow or in a curried result. `deno fmt` breaks that list first. The type of a long service member moves below its colon. Before, the type arguments of `Effect.Effect<` broke, and `deno fmt` changed them.
- The emitted TypeScript lays out a lifted function that is called at once, as in `(($t1) => ($t2: Name) => {` after `const $t0: Type =`, as `deno fmt` lays out a closure chain. The chain moves below the `=` when it fits there, and each head gets a line of its own when it does not. A head of the lifted function breaks its parameter list, and a long parameter type moves below its name. Before, the chain stayed beside the `=`, and `deno fmt` changed it.
- The emitted TypeScript keeps the type of a parameter with a one-letter name on the line of the name, as in `a: Name,` in a function type, as `deno fmt` does. Before, the type moved below the colon when the line passed 80 columns, and `deno fmt` joined it again.
- The emitted TypeScript keeps a local closure of one head beside the `=` as `deno fmt` does, as in `const s: (a: Int) => { readonly left: Int; readonly right: Int } = (`. The parameter list breaks when the line is too long, and the arrow follows the last line of a broken type annotation. Before, the arrow moved below the `=`, and `deno fmt` changed it.
- The emitted TypeScript moves a last head without parameters, as in `() =>`, to a line of its own as `deno fmt` does, when the heads of a closure chain fit on one line and the `{` or `({` of the body does not. The heads before it stay on one line. Before, each head got a line of its own, and `deno fmt` changed the chain.
- The emitted TypeScript breaks the parameter list of the last head of a closure chain as `deno fmt` does, when the heads fit on one line and the `{` or `({` of the body does not fit after them. Before, `deno fmt` changed the chain in two passes.
- The emitted TypeScript lays out a closure chain with a wide head as `deno fmt` does, as in `const f = (a: Int) => (b: Int) => body` inside a function. A head is wide when `head =>` does not fit one indent level below the declaration. The wide head breaks its parameter list, one parameter on each line. The heads stay after the `=` when the declaration line fits up to the first wide head. Otherwise the heads move below the `=`. Before, `deno fmt` changed the chain when a head was long.
- The emitted TypeScript lays out a recursive type as `deno fmt` does when its name is long. The type arguments of `Schema.Codec<`, `ReadonlyArray<`, `Option.Option<`, and `Schema.Codec.Encoded<` break one for each line. The codec type moves below the colon of the declaration when `Schema.Codec<` does not fit there, and the initializer moves with it. A record type moves its `{` below `=` when the head does not fit, and a `suspend` body that does not fit moves below `=>`. Before, `deno fmt` changed these lines.
- The emitted TypeScript lays out a `Schema.Struct({`, `Schema.Array(`, `Schema.Option(`, `Schema.Tuple([`, `Schema.Union([`, `Schema.Literal(`, or `Schema.Literals([` head as `deno fmt` does when a declaration name or a record field name is long. The call moves below `Schema` or the argument moves below the open parenthesis, as the line width requires, and a `.check(` call after the head follows its indent. Before, the call moved below the `=` or the colon, and `deno fmt` changed it.
- The emitted TypeScript lays out a long `&&` test of a later `else if` arm as `deno fmt` does. The test starts on the line of the arm when its first operand fits there, and the chain breaks after an operand that spans two lines. Before, `deno fmt` changed the test when its names were long.
- The emitted TypeScript moves the type of a long closure parameter, record type field, or typed local binding below its colon, as `deno fmt` does. Before, the line passed 80 columns.
- The emitted check of a refined record breaks a `BigInt($t0["field"])` operand as `deno fmt` does when a field name is long. Before, the operand stayed on one line past 80 columns.
- The emitted TypeScript breaks the `hasOwn` test and the field access of a sensitive-field helper, and a `Schema.toType` call, as `deno fmt` does when a name is long. Before, these lines passed 80 columns, and `deno fmt` changed them.
- A local function cannot declare a `borrow` parameter, as in `const f = (borrow h: Handle): Int => 1` inside a function body or a callback. The checker reports `type-mismatch/010`. Before, the checker dropped the flag: the escape check and the opaque-type check did not run, and a typed binding gave a false `type-mismatch/003`.
- The reader of `deno check` output reads no location from a file URL with an empty path, as in `at file://:3:7`. Before, it gave a diagnostic with an empty file name.
- The IR validator reports a declaration or a nested node of a wrong kind, such as a number in place of a declaration, as diagnostics at the module span. Before, `validateModule` threw a `TypeError`.
- The editor offers no completions at the end of a line comment, as in `// he|`, or of an unclosed block comment. Before, the list held the names that start with the typed word.
- The editor offers completions when the cursor stands right before a comment, as in `he|// c`. Before, the list was empty there.
- An input stream inside a block or an `if`, as in `map({ const t = jobs; t }, f)`, stays exempt from the service header bound. Before, the checker reported its element requirements as `requirement-contract/002`.
- A newline after a comma in a type application, as in `Effect<Int,\n Boom>`, keeps the next argument. Before, the parser dropped a failure type there without a diagnostic.
- A union alias with two alias paths back to itself, such as `type A0 = R1 | A1 | A0` with `type A1 = A0`, gives `declaration/007` at once. Before, the check ran for more than a minute and then threw `RangeError`.
- A string literal accepts a raw DEL (U+007F), as JSON does. Other raw control characters stay `syntax/003`.
- `effektive build` prints two diagnostics that differ only in their notes in the same order for each input order.

## 0.18.0 - 2026-11-27

- Concise syntax defaults (`DD1`): `if (cond) { body }` omits `else` when `body` produces `void` (including diverging guards like `fail(...)`), and direct `{ ... }` arrow/match/handler/`using`/primary expressions parse as record literals when `}`, `...`, `name:`, or `name,` follows `{` (`parse.ts`).
- Contextual schema codecs and variadic layer merging (`DD2`): 1-arg `schemaDecode(input)` and `schemaEncode(value)` infer a closed `Schema<T, T>` from their expected result type, and `mergeLayers(a, b, ...)` accepts 2 or more Layers.
- Unified `map` and auto-scoped `using` (`DD3`): `map` handles arrays (pure, sequential effectful, and `{ concurrency: N | "unbounded" }`) and `Stream` values (`Stream.map` when pure and unconfigured; `Stream.mapEffect` otherwise); `using` acquires and closes its own scope without an enclosing `scoped(...)`.
- Implicitly suspended control forms and direct effect-mode `race` (`DD4`–`DD5`): `defer`, `retry`, `timeout`, `repeat`, `uninterruptible`, `provide`, and `layer` take direct expressions, `scoped`, `forkScoped`, `all`, and `race` implicitly suspend entries, and `race` runs directly in effect execution mode.
- `layer(Service, acquire)` now supports upstream service capture in implemented methods (lifted via `Effect.context` and `Effect.provideContext`), verifies method `readonly`/`idempotent` replayability against captured capabilities (`requirement-contract/003`), and rejects `Scope` escape or self-dependencies (`type-mismatch/010`).
- Vertical Layer composition (`provide(depLayer, targetLayer)` / `depLayer |> provide(targetLayer)`) lowers to `provide-layer` IR and emits `Layer.provide` while preserving left-to-right source evaluation order.
- Added project-level `architecture` rules in `effektive.json` (`{ from, pure?, allowServices?, forbidServices?, forbidScope? }`, reporting `requirement-contract/004` with related locations) and `effektive check --matrix` (`analyzeArchitectureMatrix` / `formatArchitectureMatrix`) for IR-backed FR × DP coupling classification.
- Added the Axiomatic Design + Hexagonal Architecture tutorial ([axiomatic-hexagonal-tutorial.md](docs/axiomatic-hexagonal-tutorial.md)) and reference fixture (`fixtures/axiomatic-hexagonal/`).

Breaking changes:

- The IR moves from version 11 to version 12 (`with-scope` removed, `provide-layer` added); version 11 payloads are rejected without conversion.
- Removed prelude names `traverse`, `mapEffect`, and `withScope` (replaced by unified `map` and auto-scoped `using`).
- Made `defer`, `retry`, `timeout`, `repeat`, `uninterruptible`, `provide`, and `layer` thunkless (direct expression arguments instead of `() => ...`), made `retry`, `timeout`, `uninterruptible`, `repeat`, `defer`, `layer`, and `race` direct-call only (rejecting pipeline stages), and made `race` run directly in effect execution mode rather than returning a deferred `Effect`.

Requires Deno 2.9.8 and targets Effect 4.1.2.

## 0.17.0 - 2026-11-27

- Service methods in `.eff` and `.effi` accept one contextual `readonly` or `idempotent` modifier (`syntax/009` on a duplicate modifier), recorded as optional `MethodDecl.replayability` in IR version 11 (without altering emitted TypeScript).
- `retry` now fails closed (`requirement-contract/003`, with `contractOrigins` related locations and independent validator `validation/003` parity) when its body requires an unannotated service method or an unscoped `Scope` (`forkScoped` outside `scoped(...)`), while checking `provide` layers by their acquisition requirements and continuing to allow `log`, `now`, `random`, `randomInt`, `sleep`, `timeout`, and `Ref`.
- Editor hover, signature help, semantic tokens, playground highlighting, and the VS Code grammar surface `readonly` and `idempotent` method modifiers contextually.

## 0.16.2 - 2026-11-25

- Reserved words and target names in bindings and patterns are consistent: nullable `match` binding arms reject `while` and `void` (`syntax/007`), record destructuring accepts `while:` and `void:` as field labels while rejecting shorthand `{ while }`, and declarations or bindings cannot take TypeScript type keywords `as`, `infer`, `keyof`, `readonly`, or `unique` (`declaration/002`).
- Multi-line constructor patterns (`Some(\n v \n)`), builtin type applications inside grouped types (`Effect\n<Int>`), and newline-separated `fails`/`with` clauses parse cleanly; `using` and `finally` blocks share their binder scopes so redeclaring a resource or outcome binder reports `declaration/001`.
- Closed checker soundness and diagnostic bugs: refined `if`/`match` blocks ending in `const` or empty are rejected (`type-mismatch/003`), foreign `sealed` record literals via union expected types report `sealed/001`, foreign `sealed` arrays are rejected by `map`/`filter`/`fold`/`traverse`, `retrySchedule` checks its attempt parameter contravariantly, `try` catch bindings register in refinement checking, contract failure/requirement origins no longer blame uninvoked callback closures, and builtins suppress cascading `type-mismatch` errors on unresolved arguments.
- Forward-referenced types in `Schema<...>` declarations are validated after all module type definitions are registered, `schema()` unfolds transparent aliases when checking identity schemas, and every module in an import cycle is blocked from lowering and emission.
- Fixed emitter pure-to-effect lifting (`setRef`, `updateRef`, `fold` init/callback, `unfold` state tuple), preserved source-order evaluation in `fold` for non-trivial operands, adapted prototype-sensitive optional fields on checked entries, emitted `Duration / int` through `$div` (throwing `RangeError("division by zero")` on `/ 0`), and normalized `-0` to `+0` in `$int`.
- Fixed service-bound requirement provenance (`requirement-contract/002`): record spreads no longer shadow explicit fields with the same name, callback-taking builtins (`map`, `filter`, `fold`, `traverse`, `sort`, `unfold`, `mapEffect`, `runStream`, `transduceStream`, `updateRef`, `repeat`) inspect locally produced values, and `Some(input)`/`None` no longer cause false positives on forwarded inputs.
- Closed closed-unit boundaries (`Duration`/`Instant` unions in data builtins, checked-entry `Duration` inputs, and bare literal `match` patterns on `Instant`), enabled refinement proofs on shorthand record fields (`{ x }`), and resolved 11 checker–validator parity disagreements (refinement integer literals, `error` record fields, tagged record aliasing, `setRef`/`schemaEncode`/`schemaMake` refinements, `??` refinement proofs, block derived-fact clearing, `makeRef`/`unfold` state widening, `borrow` function aliases, `schemaRecursive` guarded bodies, and unannotated `fold` callback lifting).
- Hardened the independent IR validator oracle: enforced `match` exhaustiveness, reachability, discriminator consistency, and subject domains; replaced `same()` with strict structural equality; added opaque-field, `opaque: false`, `hasIdentity`, `guardedDataGroups` `dataOnly`, closure/function `borrows`, `written.result`, `"-0"` predicate, non-record `log`, sorted/unique `ir.sources`, and serialization walk depth checks.
- Improved input contract inference (`infer_inputs.ts` / `infer_contracts.ts`): fixed optional field reads on aliased records, added `RecordBinding` destructuring, list/record spread context, `??`/`try`/`using` propagation, sound unit/refined arithmetic and unary `-` propagation, non-adopting compatible subtype demand resolution, and exhaustive `SyntaxKind` dispatch.
- Formatted emitted refined type declarations, checked entry functions, and prototype-sensitive field helpers to match `deno fmt --check` (D12), added tests killing both `hasSchemaMetadata` mutation survivors, and repaired documentation drift across `docs/status.md`, `docs/development.md`, `docs/language-rules.md`, and `docs/api.md`.
- Eliminated exponential subtyping blowup on nested invariant `Schema`/`Ref` types via depth-sound memoization in `types.ts` and `validate/typing.ts`, pre-grouped diagnostics per source in `db.ts`, hoisted `SyntaxKind` names, replaced `isSubset` with a two-pointer scan, and switched emitted `$sort` with a key function to a single-evaluation Schwartzian transform.
- Hardened host adapters, CLI, and `parseDenoCheck`: removed stale outputs when switching `.eff` ↔ `.effi`, made `denoFs.writeText` atomic via sibling temp+rename, prevented symlink directory shadowing in `readWorkspace`, ignored OS `PermissionDenied` on symlink `statSync` in `denoFs.list`, closed `FsWatcher`/debounce iterators in `finally`, deduplicated consecutive `watch` read errors, short-circuited empty `build --tsc`, parsed Windows `file:///C:/` URLs and `\u2028`/`\u2029` messages.
- Fixed LSP and editor completion edge cases: split semantic tokens on lone `\r` line breaks, switched `FrameDecoder` to a geometric-growth sliding buffer and rejected duplicate `Content-Length` headers, narrowed request error handling and canceled debounce timers on `"exit"` and synchronous flush, canonicalized URI lookups while preserving client URIs, passed open `effektive.json` version on config errors, skipped save rounds on deleted configs, pruned unbounded maps, enabled completions immediately after closed strings, and suppressed record-binding field completions after `:`.
- Hardened VS Code extension, playground, and scripts: added `opaque`/`borrow` modifiers and contextual `from`/multi-line `pure` rules to TextMate grammar and playground highlighter, guarded VS Code virtual URI schemes/cancellation/deactivation/settings trimming, fixed playground `#cursor-line` updates, `selectFile` state validation, error badge clearing, and `serve.ts` `Host`/`Content-Length` checks, rejected duplicate survivor register rows in `mutate.ts`, hoisted packaged Deno version guards via `data:` import with strict ZIP sort comparator, handled CRLF/Windows paths in `rules_unfired.ts`, restored release files on `SIGINT`, and added `SIGKILL` escalation in the LSP test client.
- Deleted `docs/archive/`, `docs/logging.md`, `docs/measurements.md`, and `docs/rejected.md` (git history preserves completed plans and retired docs) and synced live documentation and `tests/docs_test.ts`.
- Removed the unused local session telemetry and replay pipeline across `src/host/`, `src/cli/`, `src/lsp/`, `playground/`, `editors/vscode/`, `scripts/`, `fixtures/logs/`, and `deno.json` (`logs:report`, `logs:replay`), keeping the `log()` language builtin and `src/host/version.ts` intact.
- Removed the `bench/` measurement harness and `behavior:compare` scripts and tasks, moving shared generator and LSP client helpers to `tests/support/`.
- Consolidated 41 fragmented `*_mutation_test.ts`, `review_*_test.ts`, and `pruning_*_test.ts` files into their domain suites, moved 15 single-caller `tests/helpers.ts` exports to their callers, deduplicated core helpers (`isNull`, `isIntegerType`, `validModuleSegment`/`isModuleName`, `initOf`), pruned 3 dead branches with their survivor register rows, and added targeted branch-coverage tests for `emit/identity.ts`, `emit/type_query.ts`, `emit/families/layer.ts`, and `infer_inputs.ts`.
- Polished the browser Playground: clamped hover tooltips inside `#source-pane`, removed duplicate filename text from the tablet (`720px`–`1023px`) source pane header while preserving accessible names, and gated the editor pane focus ring on keyboard modality instead of Chromium `contenteditable` `:focus-visible`.

## 0.16.1 - 2026-11-19

- Added contract test suites across the core frontend, TypeScript backend, IR, diagnostic, source-host, ownership, and host-I/O seams, and closed the `memoryFs.list` mutation survivor.
- Deduplicated derived/fitted result builders and `memoryFs` permission-denied handling, and skipped local agent harness directories during documentation link checks.

## 0.16.0 - 2026-11-17

- An inferred input piped into an error constructor gives the record-literal rule, as a literal argument does. `(input): Issue => ({ value: input }) |> Issue` gives `type-mismatch/010` "the error `Issue` needs a record literal such as Issue({ field: value })", and `input` infers `Int`, as in the call `Issue({ value: input })`.
  Before, that pipe gave `type-mismatch/003` "the argument of Issue has type { value: unknown }, but { value: Int } is expected".
- A scoped operation record or a borrowed handle in a shorthand record field gives `type-mismatch/010`, as the explicit field does. In `using (file = Files.open()) { const saved = { file }; saved } finally { file.close() }`, the field `{ file }` is an aggregate, and the record must not escape through it. The same holds for `{ handle }` with a borrowed handle or a `borrow` parameter.
  Before, `{ file }` gave no diagnostic, while `{ file: file }` gave `type-mismatch/010`.

## 0.15.9 - 2026-11-15

- A pipeline stage whose callee is an inferred parameter uses the recovered callback contract, as a call does. In `(callback, value): Int => { const fn: Fn = callback; value |> callback }` with `type Fn = (value: Int) => Int`, `value` gets the type `Int`. A stage callee whose contract the compiler cannot recover gives `type-mismatch/011`, which asks for a type annotation.
  Before, `value` stayed `unknown` and gave `type-mismatch/003`, and the unresolved stage callee gave only `type-mismatch/008`.
- The generated pipeline bindings of `a ?? b` follow source order: the bindings of `a` number before those of `b`. In `Some(xs |> map(x => x + 1)) ?? (ys |> map(y => y + 2))`, the binding of `xs` is `$p1` and the binding of `ys` is `$p2`.
  Before, the binding of `ys` was `$p1`.

## 0.15.8 - 2026-11-11

- `x ?? d` accepts a nullable union such as `type MaybeInt = Int | null`. It gives `x` when `x` is not `null`, and it evaluates the fallback `d` only for `null`. It lowers to the same IR as `match x { null => d, v => v }`, and the TypeScript output is `x ?? d`, so it accepts the subjects that the binding arm accepts: `Mode = "a" | "b" | null` and `boolean | null` stay rejected. Any other left operand gives `type-mismatch/010` "the left operand of `??` must be an Option or a nullable union".
  Before, `??` accepted only an Option, and `x ?? 0` on `Int | null` gave `type-mismatch/010` "the left operand of `??` must be an Option".
- The IR wire version is 10, and the validator rejects version 9. Version 10 adds the pattern `bind`, the binding arm of a `match` on a nullable union such as `Int | null`.

## 0.15.7 - 2026-11-10

- A record, array, or tuple literal at a sealed type that another module declares is a construction, so it gives `sealed/001`, as the explicit constructor `Bag([a])` does. This holds for the empty `[]` and for a literal nested in an array, a record field, or `Some(...)`. The validator rejects a forged one with `validation/002`.
  Before, `(a: Int): Bag => [a]` in a module that does not declare `Bag` gave 0 diagnostics, and the module constructed the sealed type without its authority.
- The unary operators `-e` and `!e` work in expressions. They bind tighter than `*` and looser than a call or a field. `-e` has the type of `0 - e` and compiles to it, so `-x` for `x = 0` is `0`. `!e` needs a `boolean` and compiles to `e === false`. A `Duration` operand and an unproven refined operand are rejected as `0 - d` and `0 - p` are. A block item after the first cannot start with `-`, because a newline ends the previous item. In a refinement, `-e` reads as `0 - e`, and `!e` is rejected.
  Before, `-x` and `!x` gave `syntax/010` with the hints "write `0 - x`" and "write `x === false`". A unary `+` still gives `syntax/010`.
- A `match` pattern can be a negative number literal, such as `-1 =>` or `-1.5 =>`, and so can the value of a record pattern field. The pattern matches as the positive literal does, and `-0` is `0`, so the arms `0` and `-0` are duplicates. A `-` before a duration, a string, a boolean, or another token gives `syntax/011`.
  Before, `-1 =>` as a pattern gave `syntax/011`, and the source could not match a negative number.
- The binary operator `%` gives the remainder. It has the precedence of `*` and `/`, and it is left associative. The typing follows `*`: two `int` operands give `int`, `Cents % 7` gives `Cents`, and `Cents % Count` is `type-mismatch/007`. A refined operand needs a proof, so the source writes `Int(p) % 2`. A `Duration` or an `Instant` operand is `type-mismatch/007`. The sign of an `int` remainder follows the dividend, so `-7 % 3` is `-1`. An `int` remainder by zero is the defect `RangeError("division by zero")`, and the result is never `-0`. A `number` remainder is the JavaScript operator, so `1.5 % 0` is `NaN`.
  Before, `%` gave `syntax/001`.
- The pure builtins `div`, `trunc`, `floor`, `round`, and `ceil` are available. `div(a, b)` divides two `int` values and truncates toward zero, so `div(a, b) * b + a % b` is `a`. `trunc`, `floor`, `round`, and `ceil` take a `number` and give an `int`. `round` rounds a half away from zero, so `round(-2.5)` is `-3`. An `int` argument widens to the `number` parameter. A `Duration` or an `Instant` argument is `type-mismatch/003`, and so is a foreign sealed value. `div(a, 0)` is the defect `RangeError("division by zero")`. A rounding result that is `NaN`, infinite, or outside the safe integers is the defect `RangeError("int overflow")`. No result is `-0`. Each name accepts a pipeline left side, as in `subtotal * 90 |> div(100)`. A module constant, a parameter, or a local with one of these names shadows the builtin. A bare name, as in `map(xs, round)`, is not a value, so the source writes `map(xs, (x) => round(x))`.
  Before, `div(7, 2)` gave `unknown-name/001`, and the source had no integer quotient and no way to turn a `number` into an `int`.
- The pure builtins `text` and `len` are available. `text(x)` takes an `int`, a `number`, or a `boolean`, or an identity over one of them, and gives a `string`. It gives the JavaScript form, so `text(1e21)` is `"1e+21"` and `text(0.1 + 0.2)` is `"0.30000000000000004"`. `len(x)` takes a `string` or an array, or an identity over one of them, and gives an `int`. It counts UTF-16 code units, as the predicate `len` of a refinement does, so `len("😀")` is `2`. A `Duration` or an `Instant` argument of `text` is `type-mismatch/003`, and so is a string or a record. Each name accepts a pipeline left side, as in `n |> text` and `xs |> len`. A module constant, a parameter, or a local with one of these names shadows the builtin, and a refinement predicate `len` stays syntactic, so `type Name = string where s => len(s) > 0` still checks next to a value `len`. A value `len(x)` gives no refinement fact. A bare name, as in `map(xs, text)`, is not a value, so the source writes `map(xs, (x) => text(x))`.
  Before, `"n=" + n` gave `type-mismatch/007` and the source had no way to turn a number into a string, and `xs.length` gave `type-mismatch/006`, so the source could not read the length of a string or an array.
- The pure builtin `at` is available. `at(xs, i)` takes an array, or an identity over one, and an `int` index, and gives an `Option` of the element. An index in range gives `Some`, and an index of `len(xs)` or more, or a negative index, gives `None`. `at` never throws, and a `null` element gives `Some(null)`. A tuple is `type-mismatch/003`, and so is an index that is a `string`, a `Duration`, or an `Instant`. `at` accepts a pipeline left side, as in `xs |> at(0)`. A module constant, a parameter, or a local named `at` shadows the builtin. A bare name, as in `map(xs, at)`, is not a value.
  Before, `at(xs, 0)` gave `unknown-name/001`, and the source had no checked way to read one element of an array.
- A list literal accepts a spread: `[x, ...xs]`, `[...xs, x]`, and `[...xs, ...ys]`. A spread value must be an array, and the element type of the literal is the common element type of all children. The literal emits one array literal, so `[...xs, x]` emits `[...xs, x]`. A literal with a spread has no proven length, so it does not fit a refined array type, and a spread in the list of `schemaUnion` is `type-mismatch/003`.
  Before, `[...xs, x]` gave `syntax/008`, and the source had no way to join arrays.
- The pure builtin `sort` is available. `sort(xs)` takes an array of an orderable type and gives a new array in ascending order. `sort(xs, key)` takes a pure key function of the element and orders by the key. An orderable type is an `int`, a `number`, a `Duration`, an `Instant`, a `string`, a union of string literals or of number literals, or an identity over one of them. The sort is stable, so elements with equal keys keep their input order, and the argument does not change. A `string` orders by UTF-16 code units, so `"B"` comes before `"a"`. A NaN key sorts after every number, and two NaN keys are equal. A boolean, a nullable union, a union of two identities, or a tuple is `type-mismatch/003`, and a key function with effects is `execution-mode/001`. `sort` accepts a pipeline left side, as in `xs |> sort` and `xs |> sort((x) => x.k)`. A module constant, a parameter, or a local named `sort` shadows the builtin. A bare name, as in `map(xs, sort)`, is not a value.
  Before, `sort(xs)` gave `unknown-name/001`, and the source had no way to order an array.
- The IR wire version is 9, and the validator rejects version 8. Version 9 adds the binary operator `%` and the builtin instance names `div`, `trunc`, `floor`, `round`, `ceil`, `text`, `len`, `at`, `concat`, and `sort`.
- `build --tsc` accepts a comparison of two literals, such as `1 === 2` or `!true`, and a comparison of a block constant whose type is a union, such as `boolean` or `"a" | "b"`, and whose value is a literal. The emitter widens the literal with `as`, so TypeScript does not narrow it.
  Before, `check` accepted such a program, but `build --tsc` failed with TS2367 "This comparison appears to be unintentional".
- `build` accepts an effectful expression as the job or an option of `retry` and `repeat`, and as the step of `retrySchedule`. The expression runs once, before the builtin starts.
  Before, `check` accepted such a program, for example `retry(make(), { times: 0 })` with an effectful `make`, but `build` stopped with "pure() received an effect-mode call node".
- `build` accepts an effectful expression as the job of `timeout` and `uninterruptible`, and as the layer or the job of `provide`. The expression runs once, before the builtin starts.
  Before, `build` stopped with "pure() received an effect-mode call node" on such a program.
- A computed step of `retrySchedule`, such as `retrySchedule(stepOf(n))`, runs once, where the source writes it.
  Before, the schedule evaluated the step expression again at each attempt.
- A computed pure function at an expected Effect function type runs once, where the source writes it, and only its call is wrapped.
  Before, the emitter moved the computation into the wrapper, so it ran at each call of the result, and a defect such as `int overflow` happened at the call instead of at construction.
- `build` writes valid TypeScript for a long signature whose result is a function type without parameters, such as `(): () => Int`.
  Before, the empty parameter list printed as a comma on its own line, and the generated file did not parse.
- A pure function in an array or tuple literal at an expected Effect function type is wrapped as an Effect function, as in a record field.
  Before, `build --tsc` failed on a program such as `[() => 1]` at `(() => Int)[]`, and a run failed with "Not a valid effect".
- `build --tsc` checks a project with a source file whose name starts with a hyphen, such as `-main.eff`.
  Before, `deno check` read the generated file name as an option and failed with "unexpected argument".

## 0.15.6 - 2026-11-09

- The language server removes a project when its last open document closes after its `effektive.json` was deleted, and it clears the lists that the project published.
  Before, the project stayed, its configuration error stayed on the deleted `effektive.json`, and requests for the document opened again were answered from that project.
- The language server keeps a generated TypeScript view subscribed when its module moves to another project, and it also subscribes the view of a document that has no project yet.
  Before, the view stopped updating after the move, and the view of a document without a project kept "No generated TypeScript yet" after the document joined a project.
- The VS Code client makes each open generated TypeScript view fetch its text again after the language server restarts.
  Before, each open view kept its old text after a server crash.
- The VS Code client registers the Show Generated TypeScript command also when the language server cannot start, and the view then says that the server is not running.
  Before, VS Code reported that the command was not found.
- The prelude no longer has the name `withResource`. Use `using (r = acquire()) { use } finally { release }`.
  Before, `withResource(() => acquire(), r => use, r => release)` was a second spelling of the same operation. A call now gives `unknown-name/001`.

## 0.15.5 - 2026-11-08

- The editor and the playground color `from` as a keyword only before a module path, and as a name everywhere else.
  Before, the editor colored `from` as a name in an import, and the playground colored it as a keyword in every position.
- A type message prints a name in a `fails`, `with`, or `provides` list as `module#Name` when another name in the message has the same short name.
  Before, two different errors named `E` from two modules printed as the same `E`.

## 0.15.4 - 2026-11-07

- The language server binds each open document to its nearest project again after a watched-file event for any `effektive.json`.
  Before, a module stayed in its first project when the user created or deleted a nested `effektive.json`, and its saves wrote nothing.
  A project that lost its `effektive.json` and its last open document is removed, and its diagnostics are cleared.
- `build`, `watch`, and the language server replace or remove a generated file whose header names the same source file from another project root.
  Before, a module that moved to a nested project, or back to the outer project, failed with "Move or delete it" and wrote nothing.
- The language server adds a document that was open before its `effektive.json` existed to the new project, with its unsaved text.
  Before, the document got no diagnostics until the user closed and opened it again.
- The language server publishes the diagnostics of a closed file only from the project that owns it.
  Before, the outer project also published a file of a nested project from the disk text, and its list replaced the list of the open document.
  A closed file of a nested project now gets no diagnostics until a file of that project opens.
- The language server marks `=` as an operator in its semantic tokens, and it no longer marks an unknown character as an operator.
  Before, `=` had no operator token, and an unknown character had one.
- The language server sorts completion labels by code unit on every machine, for example `A`, `B`, `a`, `b`.
  Before, the order followed the locale of the machine, for example `a`, `A`, `b`, `B` under an English locale.

## 0.15.3 - 2026-11-07

- Diagnostics and hover contracts name a reserved error type or capability by its short name, such as `SchemaIssue` or `Scope`.
  Before, a type mismatch could print an internal id such as `error:effect/SchemaIssue`.

## 0.15.2 - 2026-11-05

- Failed workspace inspections retain the last complete inputs and generated outputs.
  Directory links propagate inspection failures instead of silently omitting source files.
- Composite forwarding preserves input requirements through aliases, destructuring, records, tuples, and lists.
  Locally produced computations still require the appropriate service header.
- Coverage checks require an owner for every production module and reject incomplete or invalid reports.
- Language server discovery uses native path operations.
  The process launcher handles encoded spaces in checkout paths.
  Native Windows validation is outside this reset's acceptance scope and remains unverified.

## 0.15.1 - 2026-11-05

- Effect 4.1.2 preserves defects in mixed failure causes. Typed recovery skips
  such causes and converts their typed errors to defects.
- Replaying one raw Schema constructor Effect now returns a fresh result.
  Earlier replay results remain unchanged.
- Generated projects and target checks pin Effect and its Node platform packages
  to 4.1.2. The target lock pins their transitive dependencies.
- Applications that use the Node platform packages require Node.js 22.19.0 or
  later when they run on Node.js.

## 0.15.0 - 2026-11-04

- A source module can declare an external service with
  `imports Users from "./users-service.eff"`. Each header uses an explicit
  source path and must precede ordinary imports and declarations.
- Service headers bind services without providing implementations. They also
  bound the external service requirements that the module can infer.
- A module with service headers infers each function's actual omitted `with` set,
  including exported functions. A written `with` clause remains a checked
  upper bound.
- Module bounds include requirements from calls and produced values. They
  exclude input-only requirements and reserved Effect capabilities.
- `provide` removes the supplied service before the module bound check.
  Provider acquisition requirements remain.

## 0.14.1 - 2026-11-04

- The editor offers an action that writes the inferred failure set of a
  function as a `fails` clause, such as `fails StoreUnavailable | UserMissing`,
  or `fails never` for an empty set. The cursor must be in the header of a
  function with a written result type, no `fails` clause, and no diagnostic.
  The language server sends the action with the kind `refactor.rewrite`, and it
  honors `context.only`.
- The contract quick fix and `check --fix` replace a written `fails never` or
  `with never` with the missing entries, instead of appending them.
- Diagnostics, note lines, inlay hints, and signature help name a reserved
  Effect error by its source name, such as `SchemaError`, instead of
  `error:effect/SchemaError`.
- A function with an unknown name in its body gets no inlay hint and no
  contract quick fix, because its inferred sets are unreliable.
- `failure-contract/001` and `requirement-contract/001` carry a related
  location at each node of the body that introduces a missing entry: a
  `fail(...)`, a service method call, a call of a function, or a builtin call.
  Through a call, the location is the call. The `SchemaError` form names each
  checked parameter. The language server shows the locations as related
  information.
- The command-line tool prints each related location of a diagnostic as a note
  line, `path:line:column: note: message`, directly after the diagnostic line.
  This also shows the related locations that the tool dropped before, such as
  the first declaration of a duplicate name and the members of a cycle.

## 0.14.0 - 2026-11-03

- The contract keyword `uses` is now `with`, as in `User with Users`. `with` is
  a keyword, so a name cannot be `with` (`syntax/008`). The keyword applies to
  arrow headers, function types, and `.effi` providers. The meaning, the IR, and
  the emitted TypeScript do not change.
- An exported function with a body infers an omitted `fails` clause from its
  body, as a local function does. A written `fails` clause stays a checked upper
  bound. An exported function still closes its `with` clause, so an omitted
  `with` clause means no services.
- An exported function with a checked input and no `fails` clause infers
  `SchemaError`. A written `fails` clause must list `SchemaError`.
- A new failure in an export with an inferred failure set reaches host
  TypeScript with no diagnostic. Write a `fails` clause to guard against it.
- The interface of a module carries the inferred failure set of each export.
- The inlay hint shows the inferred failures of an export, before a written
  `with` clause.
- `check --fix` and the quick fix add failures only to a written `fails` clause.
  They add a missing service to the `with` clause of an export.
- The examples, the applications, and the tutorial drop the `fails` clause of
  their exported functions.

## 0.13.5 - 2026-11-03

## 0.13.0 - 2026-11-03

- The slow test runner installs esbuild once before the parallel tests start.
  This prevents concurrent bundle commands from racing during installation.
- The mutation tool extracts worker copies concurrently, reads the last test
  summary, and rejects an empty path in `--only`.
- Command-line tests cover the mutation tool and its survivor register.

## 0.12.3 - 2026-11-02

- The command `effektive check [root] --fix` adds the missing `fails` and
  `uses` entries to the exported functions. It works in rounds over all `.eff`
  files, writes each changed file once, and then prints the remaining
  diagnostics. The summary ends with `fixed K functions in M files`. The flag
  is not valid for `build` and `watch`, and `logs:replay` does not support a
  `--fix` session.
- The quick fix "Add missing fails/uses entries" now adds a service name to
  the `uses` clause when the function needs every method of the service. It
  adds method names when the function needs only some methods.

## 0.12.2 - 2026-11-02

- The IR wire version is 8, and the validator rejects version 7. This
  release removes IR kinds, so it raises the version once. A later removal in
  the same release keeps version 8.
- The `Map` and `Set` types and their eleven operations are gone: `mapOf`,
  `getMap`, `putMap`, `removeMap`, `hasMap`, `entriesMap`, `setOf`, `addSet`,
  `removeSet`, `hasSet`, and `itemsSet`. No application used them. `Map` and
  `Set` are ordinary names again, and `declaration/019` is gone. The IR loses
  the type kinds `map` and `set` and eleven expression kinds.
- The general `Schedule` forms are gone: `scheduleFromStep`,
  `scheduleRecurs`, `scheduleSpaced`, `scheduleExponential`, `scheduleCron`,
  `scheduleJittered`, `scheduleMap`, `scheduleMax`, `scheduleMin`,
  `scheduleConcat`, `aggregateWithinStream`, and the types `Schedule`,
  `ScheduleInput`, `ScheduleMetadata`, and `ScheduleDecision`. No application
  used them. `repeat` has no `schedule` option. The `schedule` option of
  `retry` takes only a `RetrySchedule`, and another value gives
  `type-mismatch/010`. The IR loses the type kind `schedule` and eleven
  expression kinds.
- The scope handles are gone: `makeScope`, `provideScope`,
  `addScopeFinalizer`, `closeScope`, and the type `CloseableScope`. No
  application used them. `scoped`, `forkScoped`, and `withResource` stay. The
  IR loses the type kind `closeable-scope` and four expression kinds.
- `partitionAll`, `validateAll`, and `allResults` are gone. No application
  used them. `all`, `traverse`, `map`, `filter`, and `fold` stay. The IR
  loses three expression kinds.
- `codec`, `decode`, `encode`, the type `Codec`, and the issue constructors
  `schemaInvalid`, `schemaAt`, and `schemaBoth` are gone. No application used
  them. The Schema builders stay, and `SchemaIssue` stays as a reserved
  error: `schemaMake` and host services still fail with it. A source
  factory can no longer add a parent path to an issue. The IR loses the type
  kind `codec` and three expression kinds.
- `withFiber`, `joinFiber`, `interruptFiber`, and the type `Fiber` are gone.
  No application used them. `scoped`, `forkScoped`, `race`, and `all` stay;
  `forkScoped` never returned a handle. The IR loses the type kind `fiber`
  and three expression kinds.
- 25 stream operators are gone: `mapGroups`, `scanStream`,
  `mapAccumStream`, `foldStream`, `foldEffectStream`, `collectStream`,
  `headStream`, `lastStream`, `drainStream`, `aggregateStream`,
  `mergeStreams`, `zipStreams`, `concatStreams`, `flatMapStreams`,
  `switchMapStreams`, `catchStream`, `retryStream`, `debounceStream`,
  `throttleStream`, `takeStream`, `dropStream`, `filterEffectStream`,
  `takeWhileEffectStream`, `takeUntilEffectStream`, and
  `dropWhileEffectStream`. No application used them. `unfold`, `mapEffect`,
  `sinkForEach`, `takeSink`, `transduceStream`, `runStream`, and
  `bufferStream` stay. The IR loses 29 expression kinds.
- `build --validate` and `Revision.validate` are gone, and `frontend.ts` no
  longer exports `validateProject`. The independent IR validator is a test
  oracle: tests import it from `src/core/validate_project.ts`. The command-line
  tool, the language server, and the playground no longer load it, and the
  playground bundle is 148 KB smaller (13.8%).
- `validateProject` reports `validation/009` when an import payload differs
  from the export of its producer module in the same call, so a consumer IR
  from a stale build no longer passes.
- A source declaration or binding named `Math`, `Error`, `String`,
  `globalThis`, `TypeError`, or `BigInt` now gives `declaration/002`. Before, such a program passed
  `check` and then failed the strict target check, because the emitted
  TypeScript uses these names as globals.
- The emitted fallback of a `match` takes `never`. So the strict target check
  reports TS2345 for a match that lacks a variant, also when the checker
  misses it. Emitted text changes in this one signature.
- A relayed TypeScript message no longer ends with the advice "Consider
  adding 'undefined' to the types of the target's properties". The
  generated code is not the user's to edit.
- A record literal used directly as a body after `=>` gives one diagnostic,
  `syntax/016`, that asks for `({ ... })`. Before, it gave `unknown-name/001`
  and `syntax/008`.
- `deno task mutate` keeps each `--only` site. Before, a second `--only`
  replaced the first without a message, so the run tested fewer sites.
- `deno task site:ir` writes the website `typed-ir.ts` from `src/core/ir.ts`
  and the predicate types that it needs. A slow test compares the two files
  byte for byte.
- `deno task behavior:compare <base> <head>` replaces
  `deno task behavior:capture`. It runs one named corpus through the public
  entry points of both revisions: the fixture projects, the forged IR files,
  and four edit sequences. It names each changed or missing record and writes
  both result texts. The capture patched private call sites and recorded only
  hashes, so a moved test changed its records.

## 0.12.1 - 2026-11-01

This reset repairs three defects. It changes no source form, no wire format,
and no IR version.

- A direct call of a parameter no longer reports `type-mismatch/011` when a
  local annotation gives that parameter a function type.
- An annotated local arrow keeps its callable evidence through bindings,
  aliases, and local record fields, so it no longer reports
  `type-mismatch/003`.
- A change of host order in `effektive.json` now updates the companion
  imports after an incremental compilation, as a fresh compilation does.
- Input contract inference resolves deferred callback contracts before it
  reports input diagnostics. Contract resolution is separate from syntax
  traversal.

## 0.12.0 - 2026-11-01

This reset changes no source form, no wire format, and no emitted text.

- `frontend.ts` and `typescript.ts` no longer export 20 names that no code
  imported. Six span helpers left the core, and nine unread fields left
  exported records.
- The declaration index holds no declaration hashes, and no header or body
  spans.
- An emission failure has the tag `internal`. The tag `unsupported` is gone.
- `deno task coverage` enforces floors over both test suites, and
  `deno task release` runs it.
- `deno task mutate` measures fault detection, and
  `fixtures/mutation/survivors.json` records each accepted survivor.
- `docs/testing.md` describes each test layer and each oracle.
- `deno task release` moves the "Unreleased" entries, sets the version, and
  runs the release checks.
- Raw measurement JSON files and review PNG files left the tree. Commit
  `5dfef94` holds them.
- `build --validate` accepts a `null` comparison of a foreign sealed type that
  holds `null`, as `check` does.
- `check` rejects a Schema with a foreign sealed make input where the Schema
  does not match, as `build --validate` does.
- `build --validate` accepts `schema()` for a named Schema type and for a make
  input that is equivalent to the decoded type, as `check` does.
- `build --validate` accepts `schemaRecursive` under a named Schema type, as
  `check` does.
- The validator rejects a literal pattern on an alias chain past its depth bound.
  It accepted any literal there before. Only a forged IR reaches that bound.

## 0.11.1 - 2026-10-30

- Retained program revisions keep their original type definitions for delayed
  lowering and editor queries.
- The playground build rejects repository output directories whose names start
  with two dots.

## 0.11.0 - 2026-10-30

- `build --tsc` resolves the pinned dependency closure of the target, not the
  newest versions in range. A host import whose range overlaps the closure
  also takes the pinned version.
- A file with very many diagnostics returns all of them and no longer crashes.
- The proof budget belongs to one module, not to one run. A module no longer
  spends the budget of an earlier module.
- `build --validate` accepts a `withFiber` callback whose parameter names the
  child type, such as `(fiber: Fiber<Int, never>) => 1` over a literal child.
  `check` and `build --tsc` already accepted it.

## 0.10.4 - 2026-10-29

Source can use more Effect features, and the playground and the logs are new.

Time and retry:

- Duration literals such as `5s` and `100ms` make a value of the new closed
  type `Duration`. `Duration` supports addition, subtraction, scaling, and
  comparison.
- `timeout(job, 5s)` limits a job and fails with the reserved error
  `TimeoutError`. `sleep(1s)` waits.
- `repeat(job)` runs a job again after each success. `repeat(job, options)`
  takes `times`, `schedule`, `while`, and `until`.
- `retry` takes the options `times`, `schedule`, `while`, and `until`, and a
  general `Schedule`.
- `scheduleExponential`, `scheduleJittered`, and `scheduleCron` build
  schedules. `scheduleCron` checks its cron expression and time zone at
  compile time.
- `now()` returns the current time as the closed type `Instant`. `Instant`
  minus `Instant` gives a `Duration`.

Failure and cleanup:

- `finally (outcome) { ... }` binds the outcome of the protected part:
  `Success`, `Failure`, `Defect`, or `Interrupted`. A `using` release can bind
  it too.
- A `catch` block can hold one `Defect(name) => expression` arm. It handles a
  defect with a `message`.
- `uninterruptible(job)` runs a job to its end, even when a `timeout` or a
  `race` interrupts it.

Callbacks and values:

- `map`, `filter`, and `fold` accept effectful callbacks. `updateRef` accepts
  an effectful callback and keeps each update atomic.
- `race` takes an array of Effect values.
- `random()` and `randomInt(min, max)` return random values from the Effect
  runtime. `log(message, options)` writes a log line with a level and fields.
- `Map<K, V>` and `Set<T>` are builtin types. `mapOf`, `getMap`, `putMap`,
  `removeMap`, `hasMap`, `entriesMap`, `setOf`, `addSet`, `removeSet`,
  `hasSet`, and `itemsSet` build and read them.

Tools:

- The playground looks and works like an IDE: a file explorer, editor tabs, a
  Problems panel, and a status bar with the cursor position and the contract.
- The playground status bar shows how many fewer code characters the source
  has than its generated Effect-TS.
- The command-line tool, the language server, and the playground write a
  local session log. `deno task logs:report` summarizes the logs, and
  `deno task logs:replay` runs a session again as a regression check.
  (The logging guide from that release is preserved in git history.)

Breaking changes:

- The IR moves to version 7. It adds the expression kinds `timeout`, `sleep`,
  `repeat`, `uninterruptible`, `ensure`, `race-all`, `schedule-exponential`,
  and `schedule-jittered`. The `catch` node has an optional `defect` handler.
  A `with-resource` release closure has one or two parameters.
  (The IR version 7 migration notes from that release are preserved in git history.)
- `Duration` and `Instant` are closed. A bare `int` does not fit them. A
  module cannot declare a type named `Duration`, `Instant`, `Map`, or `Set`.
- Millisecond arguments became `Duration` values: `scheduleSpaced`,
  `debounceStream`, and the `throttleStream` option `duration` (before
  `durationMs`). `retrySchedule` callbacks return `Option<Duration>`.
  `scheduleFromStep` decisions use `delay`, and `ScheduleMetadata` uses
  `duration`, both of type `Duration`.

Requires Deno 2.9.8 and targets Effect 4.0.5.

## 0.10.3 - 2026-10-26

Refinement proofs are stricter and do not depend on names or operand order.

- A record literal that takes a refined member of an expected union must prove
  the predicate of that member. Before, the checker accepted it with no proof.
- When a record literal fits several union members, it takes a member with no
  predicate.
- An `||` fact survives a branch join when the branches write its operands in
  a different order or grouping.
- The `type-mismatch/010` message for `mapGroups` keys now names one primitive
  type with identity.

The checker, the language server, and the tests have a simpler internal
layout. [docs/architecture.md](docs/architecture.md) describes it.

Breaking changes:

- A record literal at a refined union member with no proof now fails with
  `type-mismatch/013`. Prove the predicate, for example with an `if` that tests
  it.

Requires Deno 2.9.8 and targets Effect 4.0.5.

## 0.10.2 - 2026-10-25

Functions can omit input types, and refinement types check their predicates.

- `type Positive = int where n => n > 0` declares a refinement type.
  Construction, arithmetic, and record updates must prove the predicate. The
  independent validator checks each proof certificate again.
- An omitted parameter type or `unknown` takes its contract from the function
  body. An exported function validates raw input when its Effect executes. It
  must declare `fails SchemaError`.
- Proof facts use only integer values. A `number` value cannot establish an
  integer fact.
- A record predicate with unknown inputs is checked at the exported entry.
- A written local annotation stays authoritative during input inference.

Breaking changes:

- The IR moves to version 6.
- A host interface cannot declare a refinement or expose a refined type.

[docs/inferred-input-contracts.md](docs/inferred-input-contracts.md) describes
the rules and their limits. Requires Deno 2.9.8 and targets Effect 4.0.5.

## 0.10.1 - 2026-10-25

- The generated-code view of the editor and the playground shows the
  companion module `h.effi.ts` for a host interface file `h.effi`.
- The build no longer overwrites a `.ts` file that it did not generate. It
  reports an error and leaves the file and its map unwritten. Files from
  versions before the rename to Effektive carry another header and are now
  refused. Delete them once.
- `deno.json` is the only source of the release version. `deno task package`
  writes it into the packaged extension manifest. The VSIX file is now
  `dist/effektive-vscode.vsix`, with no version in its name.
- The build prints the message of an emit error, and names the missing source
  of a source-map error.

Requires Deno 2.9.8 and targets Effect 4.0.5.

## 0.10.0 - 2026-10-25

- A union keeps the names of its members in assignability. So
  `(v: Cents | Meters): Score => v` is now an error in the checker and the
  validator.

Breaking changes:

- Source that gives a union of types with identity where another type with
  identity is expected now fails to check.

Requires Deno 2.9.8 and targets Effect 4.0.5.

## 0.9.0 - 2026-10-25

A plain `type` declaration now has identity by name. The `nominal` keyword is gone.

- `type UserId = string`, `type Cents = int`, and `type Status = "pending" | "paid"`
  have identity. Two different types with identity never mix, also when their
  bodies are equal. A literal or an operator result fits the type with no call.
- A union with a non-literal member, such as `type Article = Draft | Published`,
  and a bare name, such as `type Alias = User`, stay transparent aliases.
- A record type that a union of its own module lists is a tagged record. A
  record literal at exactly that type constructs it with no call.
- The emitted TypeScript of an untagged type is the schema and the type of its body.

Breaking changes:

- `nominal` is an ordinary name. Replace `nominal Name = T` with `type Name = T`.
- The IR moves to version 5. It adds the flag `tagged` on a `nominal` definition.
- `declaration/014` is deleted. `declaration/017` reports `sealed` on a transparent alias.

The [language rules](docs/language-rules.md) and the language specification
describe type identity. Requires Deno 2.9.8 and targets Effect 4.0.5.

## 0.8.0 - 2026-10-24

Write less source while keeping explicit exported contracts:

- Omit parentheses around a single unannotated callback parameter: `user => user.name`.
- Unwrap an Option with `option ?? fallback`; the fallback runs only for `None`.
- Bind record fields inside a block: `const { id, revision: expectedRevision } = article`.
- Manage resources with `using (job = openJob()) { job.execute() } finally { job.close() }`.

The editor supports navigation, rename, completion, hover, and highlighting for
these forms. Examples and the language specification use the new syntax.

Includes the standalone CLI, language server, VS Code extension, and browser
playground. Requires Deno 2.9.8 and targets Effect 4.0.5.
