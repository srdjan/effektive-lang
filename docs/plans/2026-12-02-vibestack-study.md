# Vibestack study: features for Effektive

Status: specification, revised after two reviews. On 2026-12-02 the user
accepted decisions VBD1 to VBD6 as recommended. The units run in the order of
VBD6. The ID prefix is `VB` for candidates, `VBD` for decisions, and `VBR` for
review findings.

## Purpose

This study reads the vibestack repository and selects mechanisms that can make
Effektive stronger. Each candidate names its vibestack source, the Effektive gap
that it closes, its acceptance path, and a recommendation. Each selected item
has a detailed specification and acceptance checks.

## Sources and evidence limits

The study read vibestack commit `a9da1219d3d2de38cd55f3c0e127ce10fcb210ec`
(2026-12-02) at <https://github.com/lalalune/vibestack>. It read `README.md`,
`SPEC.md`, `AGENTS.md`, `CONTRIBUTING.md`, the `sync` and `shell` skills,
`examples/order/src/app.vibe`, the `template/apps/app` sources, and modules of
`packages/vibestack/src/`. The study did not install or run vibestack. Each
vibestack behavior below is a documented or read claim, not an observed result.

The Effektive side comes from the documents, `src/`, `tests/`, and the
`fixtures/applications` tree at commit `9c722512`. A Fable review and a codex
astra review checked the first draft against both repositories. The section
[Review record](#review-record) lists each finding and its disposition.

## What vibestack is

Vibestack is a workflow for agent-built applications. A user writes stories in
`spec/**/*.md`. An agent adds one rule per checkable sentence and a Quint model
under each rule. The tools generate a TypeScript state machine, an Effect
adapter, and React hooks into `gen/`.

`pnpm check` reports these stages in order: `model`, `always`, `sometimes`,
`replay`, `types`, `proof`, `tests`, `traces`, `explore`, and `review`. The
execution order is different. `types` and `proof` run while the simulations
run. `tests`, `traces`, and `explore` wait for all three.

The effectful shell is VibeLang (`.vibe`), a TypeScript-syntax language over
Effect 4. A VibeLang function type states its failures and its services, as an
Effektive contract does. VibeLang is a separate repository. This study reads it
only through its use in vibestack.

## Acceptance paths

The accepted [application acceptance rule](2026-10-19-application-acceptance-rule.md)
says: "Select a new feature only when that evidence establishes an application
blocker." The rule says "feature", not "language feature". `AGENTS.md` lists
these accepted exceptions:

1. 2026-10-24: a compiler or syntax change that makes source more terse and
   elegant.
2. 2026-10-27: an Effect feature in source only when it carries user intent that
   the compiler cannot infer.
3. 2026-11-03 and 2026-11-04: inferred export failure sets and inferred
   requirements within service headers.
4. 2026-11-10: a core data operation, with a user approval of each selection.

Each candidate below has one of five paths:

| Path | Meaning |
| --- | --- |
| Test and docs | A test or documentation change. It adds no product behavior. A user selection is enough (decision VBD1). |
| Tooling | A new product behavior outside the language, such as a configuration key or a package entry point. It needs an accepted change of the target (decision VBD2). |
| Language | A new source form or a new meaning of an existing form. It needs a blocker or one of the exceptions above. |
| Covered | Existing Effektive forms give the guarantee. |
| Rejected | The mechanism does not fit Effektive, or its cost exceeds its value. |

## Candidate summary

| ID | Candidate | Vibestack source | Effektive gap | Path | Recommendation |
| --- | --- | --- | --- | --- | --- |
| VB1 | Contract drift guard | `spec/lock.json`, `check --frozen`, "model changed through" | A new inferred failure reaches host TypeScript with no diagnostic ([status](../status.md), function contracts row) | Tooling | Adopt with design C of VBD3 |
| VB2 | Replayability conformance suite | `contract({ idempotent, deterministic })`, conformance drivers with `reset` | `readonly` and `idempotent` are static claims that no check compares with an adapter | Tooling | Adopt after VBD4 and VBD5 |
| VB3 | Two literal boundary probes | Driver probes: `2^53`, a declared field that changes when read again | The unsafe-integer and changing-getter inputs have no case | Test and docs | Adopt |
| VB4 | Documentation census of diagnostic codes | Sync skill table of each failure and its repair | 22 registered codes occur in no document as a literal string | Test and docs | Adopt |
| VB5 | Secret types with one declassification exit | `Secret…` types, `declassify…`, review of each exit | Open item 17 (`Secret<T>`) has no rule set | Language | Defer: keep as the design reference for item 17 |
| VB6 | Lifecycle machine declarations | Quint transitions, guards, `always`, `step`, `sometimes`, `leadsTo` | Reachability and step rules have no source form | Language | Defer: no application blocker |
| VB7 | Principals and receipts | `Sender<By>` only from `*.auth.*`, `Accepted`, runtime proof registry | Source authority is covered. Runtime proof provenance is not. | Covered in part | Defer the runtime part |
| VB8 | Runtime law of `idempotent` | `idempotent` means `f(f(x))` equals `f(x)` | Two gate fixtures declare `idempotent` methods that repeat their effect | Language | Decide with VBD5 before VB2 |
| VB9 | Counterexample retention rule | Saved shrunk traces, replayed first | A generator change can drop the input that a failing seed produced | Test and docs | Adopt |

The section [Considered and not recommended](#considered-and-not-recommended)
lists 10 further mechanisms and the reason for each.

## Finding: gate fixtures contradict `idempotent`

The reviews found this defect in the existing gate applications. VB2 and VB8
depend on it.

Observed:

1. `fixtures/applications/service-workflow/contracts.eff:10` declares
   `idempotent save(order: Order)` on `Store`.
2. `StoreLive` (`adapter.ts:28-46`) runs a plain `insert into orders`. `Order`
   has no identity field, and the table has no unique constraint.
3. `workflow.eff:20` wraps `Store.save` in `retry`. The retry policy repeats only
   a `Transient` failure, and the adapter rolls back the transaction for it.
4. `fixtures/applications/scheduled-worker/contracts.eff:7-9` declares three
   `idempotent` methods. The driver `open` returns `++opened`
   (`driver.ts:19-21`).
5. `docs/language-rules.md:112` defines the modifiers only through retry
   safety. It gives no runtime law.

Inferred, not run: two calls of `save` with equal arguments insert two rows. Two
calls of `open` give two different results. The retry in the service workflow
is safe because a retried failure leaves no effect, not because `save` is
idempotent. Decision VBD5 selects the law that the modifier promises.

## VB1: contract drift guard

### Problem

An exported function infers its failure set. A module with service headers also
infers the requirements of each export. When a body change adds a failure, the
host TypeScript gets a wider error type and no Effektive diagnostic. The status
file names the guard: a written `fails` clause. Nothing enforces that guard.

### Vibestack mechanism

`spec/lock.json` records a fingerprint of each story, rule, and `//@` contract.
`pnpm check` records each changed item only when every other stage passes. The
git diff of the ledger is the review record. `pnpm check --frozen` records
nothing and fails on each item that a normal check would record. A change in a
rule that another rule relies on reports the dependent rule as "model changed
through" the first rule.

### Design C (recommended): an architecture rule that requires written clauses

1. An `architecture` rule in `effektive.json` accepts an optional key
   `writtenContracts: true`.
2. Each exported function in a matching module must write a `fails` clause.
3. In a matching module with service headers, each exported function must also
   write a `with` clause.
4. A missing clause gives `requirement-contract/004`, the existing code for an
   architecture rule violation. The message names the missing clause and its
   inferred set.
5. A written clause is already a checked upper bound. A later body change that
   adds a failure gives the existing contract diagnostic, in the command-line
   tool and in the editor.
6. The existing editor action writes the inferred failure clause.
   `effektive check --fix` writes only missing entries of an existing clause
   today. The implementer measures whether `--fix` must also write a missing
   clause. That extension is a separate step.

The `.eff` diff is the review record. Design C adds no file, no flag, no
diagnostic code, and no output format.

Costs: the authors of matching modules write clauses, so these modules lose the
terseness that the 2026-11-03 change gave. Design C guards failures and
requirements only. It does not guard parameter types or exported type bodies.

Acceptance checks, through `main(args, io)` with the doubles of
`tests/cli_helpers.ts`, with literal output:

1. A matching module with an export without `fails` gives one exact
   `requirement-contract/004` line.
2. The same export with its inferred `fails` clause gives no diagnostic.
3. A new `fail(X)` in that body gives the existing contract diagnostic for `X`.
4. A module that the rule does not match gives no new diagnostic.
5. `docs/language-rules.md` (architecture rules row) and `CONCEPTS.md`
   (architecture rule) document the key.

Probable files: `src/core/project_config.ts`, `src/core/service_bounds.ts`,
`tests/axiomatic_architecture_test.ts`, and the documents above.

### Design A (alternative): a contract ledger with a frozen check

Design A records the whole exported interface and keeps inference terse. It has
more parts. If the user selects it, the specification below applies.

1. A project opts in with `"contracts": true` in `effektive.json`.
2. The ledger file is `effektive.contracts.json` in the project root. It has a
   schema version field.
3. The ledger is the span-free interface payload of each module
   (`src/core/interface.ts`), as pretty JSON. It covers every exported
   declaration: functions with parameters, result, failures, requirements,
   execution mode, and checked-entry flag; constants; types; errors; services
   with method signatures and modifiers; and providers.
4. Names use the full canonical IR form, such as `module#Name`. The readable
   printer `showType` is not usable, because it qualifies a name only on a
   collision (`src/core/type_show.ts:1`).
5. `effektive build` and `watch` write the ledger last, only when every module
   builds and every target check passes. They write the file only when its text
   changes. A failed write is a failed build step with exit code 1.
6. The language server never writes the ledger. A nested project keeps its own
   ledger, and the outer build does not write it.
7. `effektive check --frozen` compares only when the project has no other
   diagnostic. Each difference is a diagnostic with exit code 1.
8. These cases are usage or configuration errors with exit code 2:
   `--frozen` without the `contracts` key, `--frozen` with `--fix` or `--matrix`,
   and a missing or invalid ledger under `--frozen`.

The frozen check needs a new category `contract-ledger` with codes `001`
(changed), `002` (not recorded), and `003` (recorded export removed). A changed
failure set gives the contract origin as a related location. The origin is a
node in the body of the export, and through a call it is the call.

Design A also changes these files: `src/cli/args.ts`, the closed `Category`
type and `DIAGNOSTIC_CODES` in `src/core/diagnostics.ts`, the literal list in
`tests/diagnostics_test.ts`, the explicit cases in `tests/surface_cases.ts`, and
`fixtures/surface/cli.json`. `tests/fixtures_test.ts` requires an error fixture
for each registered code. The new codes need a new fixture kind or a recorded
exemption, as `validation/009` has.

## VB2: replayability conformance suite

### Problem

`retry` trusts the `readonly` and `idempotent` modifiers, and no check compares
a modifier with an adapter. The finding above shows two gate fixtures where the
claim and the adapter differ.

### Vibestack mechanism

A `*.contract.ts` module declares `contract({ input, run, idempotent,
deterministic })`. The test run derives a property test for each declared
property and draws inputs from Effect `Arbitrary`. A conformance driver gives
`reset`, `dispatch`, and `observe`. The tools reset the driver before each
trace.

### Specified behavior

1. The suite reads the modifier of each method from the IR through the package
   API (`MethodDecl.replayability`). It needs no change of emitted TypeScript
   (decision VBD4, option D).
2. The caller gives a Layer factory, an `observe` effect that returns plain
   data, and a fault hook for the failure law. The suite derives argument
   generators from parameter Schemas where they exist. The caller gives the
   others.
3. Each case builds a fresh Layer in its own scope and closes the scope after
   the case.
4. `readonly` law: `observe` gives equal values before and after one call, for
   success and for failure.
5. `idempotent` law (law R of VBD5): a call that fails through the fault hook,
   followed by a successful call with equal arguments, gives the same `observe`
   value as one successful call on a fresh Layer. The service workflow driver
   already has phase hooks (`options.execute`) of this kind.
6. Equal results of two calls is a separate `deterministic` property. It is not
   part of the `idempotent` law.
7. Equality uses Effect `Equal` on the observed data. A fixed seed and a fixed
   number of runs make each run repeatable. A failure prints the method, the
   seed, and the shrunk arguments.

### Acceptance checks

1. The suite runs on `Store.save` through the scripted connection of
   `driver.ts` and through the file-backed SQLite of the integration driver.
2. The suite runs on `Catalog.price` in memory and over loopback HTTP, and on
   the three `Jobs` methods of the scheduled worker.
3. Each result is recorded as observed. A gate fixture that fails is a finding
   for the user. The suite is not weakened to pass it.
4. A test adapter that marks a counter increment as `readonly` fails the suite
   with the method, the seed, and the arguments in its output.
5. Two runs with the same seed give the same output.

Probable files: a testing module and its entry point in `deno.json`, the two
gate fixtures' tests, and `docs/testing.md`.

## VB3: two literal boundary probes

The existing tests already cover most vibestack probes. The service workflow
runtime tests send `1.5` and a missing field to the checked entry `submit`
(`runtime_test.ts:55`, `integration_runtime_test.ts:101`).
`tests/emitted_fields_property_slow_test.ts` covers an extra key, a wrong type,
`null`, and an undeclared getter.

Add two literal cases to the service workflow runtime test. Do not change the
generator of the property test, because new field kinds change its random draws
and every literal count.

| Case | Input to `submit` | Expected result |
| --- | --- | --- |
| Unsafe integer | `quantity: 2 ** 53` | `SchemaError`, and no call to `Catalog` or `Store` |
| Changing declared field | `quantity` is a getter that returns `1` and then `1000` | One decode of one value. The implementer records the observed result as a literal. |

The status limit "host mutation through retained aliases" stays unchanged. These
cases do not test it.

## VB4: documentation census of diagnostic codes

The registry already exists. `DIAGNOSTIC_CODES` in `src/core/diagnostics.ts`
holds 84 codes, each with a description. `tests/fixtures_test.ts` asserts an
error fixture for each registered code. The remaining gap is the documents: 22
registered codes occur in no document as a literal string. Some of them occur
in a range form, such as "`declaration/005` to `declaration/007`".

1. `docs/language-rules.md` gets one census table with three columns: the code,
   a link to its rule section, and its repair.
2. The registry keeps the condition text. The table does not repeat it.
3. A fast census test asserts that the codes of the table equal
   `registeredCodes()`.
4. The range forms in the prose stay. The census table is the literal list.

Acceptance checks: the test passes on the complete table. A removed row fails
the test with the name of the code. A registered code without a row fails the
test with that code.

## VB9: counterexample retention rule

Effektive property tests regenerate their inputs from literal seed tables. A
change of a generator can drop the input that a failing seed once produced.
Vibestack saves each shrunk counterexample and replays it first.

Add one rule to `docs/testing.md`: when a property test finds a failing input,
the fix commit adds that input as a literal case. No new persistence mechanism
is needed.

## VB5: secret types (deferred)

Status item 17 lists a candidate `config` declaration and `Secret<T>` type.
Vibestack gives a rule set that a future selection can reuse:

1. A type whose name starts with `Secret` is secret.
2. A secret value cannot reach a field, a variant payload, a collection element,
   or the result of a non-secret function. A value computed from a secret, or
   chosen by a condition on one, is secret too.
3. Verification rules may inspect secrets. Guards and helpers keep the secrecy
   checks, because a Boolean result can disclose a secret.
4. A function named `declassify…` is the one exit. Review names each exit when
   it is new or changed.
5. The check reads the source only. The host keeps secrets out of its own logs.

Effektive would map a secret to Effect `Redacted` in the transpiler only, as
the 2026-10-27 rule requires. Selection needs an application blocker.

## VB6: lifecycle machine declarations (deferred)

Vibestack derives a state machine from Quint definitions by name and signature.
It checks `always` rules, `step` rules over a before and after state,
`sometimes` reachability goals with witness traces, and `leadsTo` liveness rules
under declared fairness.

Effektive covers part of this. Tagged records and `match` model lifecycle
states, as the order lifecycle witness shows. A `where` refinement checks a
predicate at each construction with a proof certificate. Effektive has no
source form for step rules, reachability goals, or liveness. The most useful
part is the reachability check. It catches a guard that never allows its event,
which makes every rule hold trivially. Selection needs an application blocker.

## VB7: principals and receipts (covered in part)

Vibestack makes a `Sender` only in a `*.auth.*` module. A lint rule refuses a
sender read from request data. At run time, `prove` records each proof object in
a `WeakMap`, and `fileReceipt` throws on a forged or copied proof
(`packages/vibestack/src/machine.ts`).

Effektive covers source construction authority. A `sealed type Principal` in an
`auth.eff` module gives that module the only construction authority, and only
the owner derives a decoding schema. An optional import rule can forbid a
direct import edge (`module/005`).

Effektive does not cover the runtime part. `CONCEPTS.md` states that the sealed
restriction does not isolate generated TypeScript from unsound host code.
Runtime proof provenance and validation of authenticated input stay deferred.

## Considered and not recommended

| Mechanism | Reason |
| --- | --- |
| Quint models and simulation | A second specification language. Refinements and the bounded solver cover per-value predicates. |
| Dafny proofs of hand-written TypeScript (`//@`) | Effektive proves refinements with certificates and validates the IR with independent code. A second prover adds a toolchain with no identified gap. |
| `explore` stage with Bombadil | Playground acceptance is a manual user item. An automated browser review passed on 2026-10-21. |
| Vibestack Studio | A live spec viewer. Effektive has the playground and `check --matrix`. |
| Remote boxes | Infrastructure for many parallel agents. The repository runs its gate locally. |
| `doctor` command | Effektive needs only Deno 2.9.8, and `deno task check` reports a wrong setup. |
| Worktree registry with purposes | Agent infrastructure outside the language. Project memory records the worktree rules. |
| `check --json` output | The text format is stable, documented, and sorted. A second format needs a consumer first. |
| Content-addressed stage cache with `cache why` | The compiler has incremental revisions. Gate speed is separate measured work. |
| Tightness of inferred failure sets | A witness for each inferred failure needs service doubles and a path search. No application has shown harm from a dead entry. |

Two existing Effektive mechanisms match vibestack behavior. `watch` keeps the
last good output of a stopped module, and `build` writes a file only when its
text changes. Vibestack `spec watch` does the same for `gen/`.

## Decisions

VBD1 (selection of test and docs items VB3, VB4, and VB9). Options: (A) a user
selection is enough; (B) each item needs an application blocker.
Recommendation: A. These items add no product behavior.

VBD2 (target change for tooling items VB1 and VB2). Options: (A) accept a change
of the target for contract drift and replayability verification, and record it
in `AGENTS.md`; (B) wait for an application blocker. Recommendation: A. The
finding above is evidence that the static claims can be false in gate fixtures.

VBD3 (VB1 design). Options: (A) a contract ledger with `check --frozen`; (B) the
ledger plus a separate `accept` command; (C) an `architecture` rule key that
requires written clauses. Recommendation: C. It closes the named gap with no
new file, flag, code, or format. Choose A if whole-interface review is worth
its parts.

VBD4 (VB2 modifier source). Options: (A) the emitter writes a replayability
table; (B) the caller lists each modifier by hand; (C) defer VB2; (D) the suite
reads the modifiers from the IR. Recommendation: D. Option A changes the emitted
modules and their `deno fmt` fixtures. Option B can drift from the source.

VBD5 (runtime law of `idempotent`, VB8). Options: (A) repeat after success: two
calls give the effect of one call, so both gate fixtures need new adapters and
an order identity; (B) replay after failure: a call that fails with a retried
error leaves no observable effect; (C) two separate modifiers, one for each
law. Recommendation: B. `retry` repeats only after a failure, and both gate
applications rely on that law. Cost: the name `idempotent` then promises less
than its usual meaning, and the documents and the website must say so.

Correction, 2026-12-02: law B is too narrow. An idempotency-key adapter, such
as the website example `idempotent charge(key: ChargeKey, amount)`, can fail
after its effect when a reply is lost. A retry with the same key is still safe.
The user then selected law R: a call that fails with a retried error, followed
by a successful call with equal arguments, has the effect of one successful
call. Rollback adapters and key-based adapters both satisfy law R.

VBD6 (order). Options: (A) VB4, VB3, VB9, VB1, then VB2; (B) VB1 first.
Recommendation: A. The first three items need only VBD1. VB1 and VB2 wait for
VBD2, and VB2 also waits for VBD4 and VBD5.

## Implementation units (after approval)

Sonnet runs VB4, VB1, and VB2, each in its own dispatch. Opus does the
one-file units VB3 and VB9 and the documentation unit VB8 directly. Opus
reviews each diff and runs `deno task check` before each commit.

| Unit | Model | Files (probable) | Acceptance check | Turn budget |
| --- | --- | --- | --- | --- |
| VB4 | Sonnet | `docs/language-rules.md`, `tests/diagnostics_test.ts` | VB4 checks | 40 |
| VB3 | Opus | `fixtures/applications/service-workflow/runtime_test.ts` | Both literal cases pass with recorded results | 20 |
| VB9 | Opus | `docs/testing.md` | `deno task check` passes | 10 |
| VB1 (design C) | Sonnet | `src/core/project_config.ts`, `src/core/service_bounds.ts`, `tests/axiomatic_architecture_test.ts`, documents | VB1 design C checks 1 to 5 | 40 |
| VB8 | Opus | `docs/language-rules.md`, `CONCEPTS.md`, `../effektive/public/effektive-spec.html`, `../effektive/public/index.html` | The documents state law R of VBD5 | 20 |
| VB2 | Sonnet | Test support module, two gate fixtures' tests, `docs/testing.md` | VB2 checks 1 to 5 | 60 |

## Review record

Two reviewers checked the first draft: codex astra (`VBR-A`) and Fable
(`VBR-F`). Each finding below was checked against the source before it was
applied.

| ID | Finding | Disposition |
| --- | --- | --- |
| VBR-A1, VBR-F6, VBR-F7 | The ledger omitted parameters, modes, constants, errors, services, and providers; `showType` is not a serialization format | Applied to design A |
| VBR-A2, VBR-F1 | `Store.save` and the scheduled worker repeat their effects; `Catalog.price` has no SQLite adapter | Applied: new finding section, VB2 targets, VB8, VBD5 |
| VBR-A3 | Sealed types do not give vibestack's runtime receipt guarantee | Applied: VB7 is covered in part |
| VBR-A4, VBR-F2 | The IR already carries replayability; the suite lacked reset and isolation | Applied: VBD4 option D, VB2 steps 1 to 7 |
| VBR-A5, VBR-F4, VBR-F5 | The alias law did not match the vibestack probe; `1.5` and a missing field are covered; new field kinds change seed counts | Applied: VB3 reduced to two literal cases |
| VBR-A6, VBR-F3 | A registry and a fixture census already exist | Applied: VB4 reduced to the documents |
| VBR-A7 | Ledger failure cases, flags, and surface cases were missing | Applied to design A |
| VBR-A8 | The predicate exemption for secrets was too broad | Applied to VB5 rule 3 |
| VBR-A9 | Seeds do not replace saved inputs | Applied: new item VB9 |
| VBR-A10 | The language path omitted the exceptions; stages overlap | Applied to "Acceptance paths" and "What vibestack is" |
| VBR-F8 | An architecture rule key is a smaller design for VB1 | Applied: design C, recommended in VBD3 |
| VBR-F9 | The acceptance rule says "feature"; tooling needs a target change | Applied: VBD1 split into VBD1 and VBD2 |
| VBR-F10 | Order VB4 and VB3 first | Applied to VBD6 |
| VBR-F11 | Derive generators from Schemas, as vibestack does | Applied to VB2 step 2 |
