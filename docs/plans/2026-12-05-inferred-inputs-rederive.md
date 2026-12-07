# Inferred inputs rederive (IIR)

Status: proposed on 2026-12-05. Section 8 records the result of each item.
The plan changes no behavior, diagnostic text, inferred contract, or emitted
output.

## 1. Executive summary

Scope: `src/core/infer_inputs.ts` and `src/core/infer_contracts.ts`, the
inferred input contracts of `docs/inferred-input-contracts.md`. A measurement
of `src/` selected this scope. The two files hold 681 AST branches in 2,056
non-blank lines, 331 for each 1,000 lines. The rest of `src/core/*.ts` holds
225 for each 1,000 lines. The two files also have the most uncovered branches
of the large files: 83 and 17. `infer_inputs.ts` has the most of any source file.

The current suite cannot judge a rewrite yet. Phase 1 adds the missing tests.
Phase 2 removes dead engine state and separates the overloaded
`TypeRef | undefined`. Phase 3 rederives the three most complex units. Each
later phase starts only after the earlier phase passes its check.

Expected direction, not measured: fewer `let` declarations and reassignments,
fewer AST branches in the arithmetic and adoption units, and branch coverage
above the current 91.5% and 93.3%. Measure each phase with the commands in
section 8.

## 2. Baseline measurements

The AST counts come from a TypeScript compiler API walk at commit `db8c575a`.
A decision point is `if`, `else`, `?:`, `case`, `&&`, `||`, `??`, a loop,
`catch`, `?.`, or a `return` inside a branch. The table gives this full count.
The complexity of single functions in sections 3 and 9 is a simple count: it
omits `else` and early returns. Coverage merges the fast and the
slow suites at commit `829019b4`, before `430b87cd` removed five uncovered
guards from `infer_inputs.ts`.

| Module | Lines | AST branches | Functions | Max complexity | Imports out | Fan-in | Line coverage | Branch coverage | Uncovered branches | `let` lines |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `infer_inputs.ts` | 1,382 | 513 | 70 | 96 (`inputEngineInferKind`) | 15 | 2 | 97.9% | 91.5% | 83 | 22 |
| `infer_contracts.ts` | 674 | 168 | 45 | 69 (`inputContractResolverNoAdoption`) | 6 | 1 | 87.8% | 93.3% | 17 | 17 |

Tests that name the subsystem: `tests/inferred_inputs_test.ts` (60 cases),
`tests/inferred_editor_test.ts` (2), `tests/inferred_contracts_property_test.ts`
(4), and `tests/input_inference_property_test.ts` (4). The 70 cases pass in
6.5 s of wall time. No scenario in `tests/e2e/` covers the subsystem.

## 3. Findings, ranked by leverage

IIR1 (hidden engine state, type-driven). `inputEngineSelf` is reassigned at
19 sites to the return value of `inputEngineVisit`,
`inputEngineVisitArguments`, or `inputEngineBinding`. Each of them returns
`inputEngineSelf`, so each reassignment stores the same object. `emptyMap()`
returns a native `Map`, so `x = x.set(...)` mutates in place. The API looks
persistent but is not. The reassignments are not dead code: Light FP lint
rejects a discarded call result (`no-discarded-values`) and a `void` return
type (`type-forms`). A deletion attempt on 2026-12-05 gave 23 lint errors, so
the deletion step is withdrawn. Proposal: make the engine an explicit fold,
`infer(state, node, expected) -> { state, type }`, so each call returns the
state that the caller uses. Risk: medium. The fold needs a benchmark because
copies can cost time.

IIR2 (arithmetic plan, type-driven). `inputEngineArithmeticPlan` and
`inputEngineArithmeticResult` have complexity 33 and 28. The plan returns the
sentinel `{ left: undefined, right: undefined }` at 10 sites, which joins
"reject" and "no constraint" in one shape. Proposal: a `Plan` ADT with
`no-constraint` and `constrain` variants, and a table keyed by operator and
unit class (Duration, Instant, integer). Risk: low. This is the most isolated
unit.

IIR3 (no-adoption check, type-driven). `inputContractResolverNoAdoption` has
complexity 49. Each case has the form `sn.kind === tn.kind && recurse(...)`.
The order of the `&&` terms selects which recursion runs first and where
`MAX_DEPTH` stops. Proposal: a `switch` on the pair of kinds, an explicit depth
argument, and a `cutoff` result variant. Risk: high, because the order is
observable. Phase 1 must add characterization tests first. Phase 1 showed
that lines 509-510 (opaque nominal) and 526-527 (container kind mismatch) are
unreachable: assignability fails first for those shapes, and the `&&` skips
the check. Delete them in this rewrite.

IIR4 (overloaded evidence, type-driven). `TypeRef | undefined` means "no
evidence" at some sites and "unknown or error" at others. `inputEngineTable.unknown`
is a second encoding of "unknown". `isConcrete` in `infer_contracts.ts` tests
three states at once. Proposal: `Evidence = none | unknown | known(type)`.
`isConcrete` is the single point that reads all three states, so the change
can start there. Risk: medium.

IIR5 (resolver worklist, mechanical). The resolver queue at
`infer_contracts.ts:306-360` pushes to an array during its own `for...of`
loop, which drives a fixpoint. Six captured variables hold the state.
Proposal: an explicit loop over a queue value, with the state in one record.
Risk: medium, because the result depends on the iteration order. Phase 1
found no source shape that reaches lines 319-320 (skip when not queued) or
434-435 (no candidate). Prove each unreachable before deletion.

IIR6 (known type, mechanical). `inputEngineKnownType` has complexity 33: an
`if` chain on the syntax kind with repeated origin fallbacks. Proposal: a
`switch` on the kind and one fallback helper. Risk: low.

## 4. Test-correctness findings (prerequisites)

Each new test is a CLI end-to-end scenario under `tests/e2e/`, as
`docs/testing.md` requires. The existing fast tests stay unchanged.

IIT1. Diagnostics are checked with `codes(project).includes(...)` at 17 sites
in `tests/inferred_inputs_test.ts`. These checks catch a missing code only.
Pin the exact `check` output (position, code, and message) of the same rules
in the scenario `cli/inferred-input-diagnostics`. The conflict that reports
both uses comes first.

IIT2. Pin the widening rules in `infer_contracts.ts:487-526`: identical types,
the error kind, `never`, union source and target, an opaque nominal, and a
container kind mismatch. All are reachable and uncovered.

IIT3. Pin the no-adoption comparison of `stream`, `sink`, `ref`,
`retry-schedule`, and `schema` (`infer_contracts.ts:549-584`, 36 uncovered
lines). These cases are the characterization tests for IIR3.

IIT4. Pin a callee deferred twice and a contract processed twice. A nested
call such as `job(job(1))` reaches the re-enqueue path
(`infer_contracts.ts:247-249`). A diamond does not, because each arrow has
its own resolver. Lines 324-325 are reached; 319-320 are not (see IIR5).
IIT2, IIT3, and IIT4 share the scenario `cli/inferred-contract-selection`.

IIT5. Pin the entry validation of a built inferred export in the scenario
`cli/inferred-entry-validation`: `SchemaError`, parameter order, closed
records, and no coercion.

IIT6. Pin a declaration without a body (parameters default to `unknown`) and
a host refinement rejected on an inferred input, in
`cli/inferred-input-diagnostics`.

## 5. Architecture findings

The core has no I/O, and these modules import only pure functions. Ports for
`makeDiagnostic`, `showType`, `TypeLowerer`, or `typeToIr` would add ceremony
without a new seam. The one useful seam is the diagnostics: `finish` can
return issue data, and the caller can map the issues to diagnostics. That move
is optional. The real gap is hidden mutable state: 22 `let` lines in
`infer_inputs.ts`, 17 in `infer_contracts.ts`, and maps that change in place
behind an API that looks persistent (IIR1, IIR5).

## 6. Docs to update

`docs/inferred-input-contracts.md` does not change unless a phase changes the
behavior, which this plan forbids. `docs/architecture.md` needs an update only
when IIR1 or IIR5 changes the public `InputInference` shape. Keep that shape.

## 7. Additional re-basing tasks

IIR7. `tests/save_rounds_property_test.ts` (BP2-40.L5, seed 6) failed once
under load on 2026-12-05 and passed alone. A seeded property test that
depends on timing is a flake source. Find the clock dependency and replace it
with a fixed clock.

## 8. Phased plan

Phase 1 (IIT1-IIT6). Add the three scenarios. Check: `deno test --allow-all`
on each new `tests/e2e/cli_inferred_*_slow_test.ts` file, `deno task check`,
then `deno task coverage`. Expected: branch coverage rises in both files, and
no source line changes.

Phase 1 is done in `55e8d9cf`. Branch coverage rose from 91.5% to 92.9% in
`infer_inputs.ts` and from 93.3% to 95.8% in `infer_contracts.ts`.

Phase 2 (IIR6) is done in `8b965ee4`. The complexity of
`inputEngineKnownType` fell from 33 to 31. The IIR1 deletion moved to Phase 3
(see IIR1).

IIR2 is done. The first rederive changed 313 of 2,335 cases of a differential
probe, and no test failed. `952d9749` pins the three changed rules in
`cli/inferred-input-diagnostics`. The kept version gives 0 differences. The
complexity of the arithmetic units fell from 68 to 33. The LCOV branch count
of `infer_inputs.ts` fell from 926 to 832. The uncovered set stayed at 58
lines and 66 branches, so branch coverage fell from 92.9% to 92.1%. The plan
keeps its `{ left, right }` shape, because both call sites in
`inputEngineBinary` read the two fields.

IIR3 is done. `variantChildren` gives the children of each structural kind
as covariant, contravariant, or invariant, as the identity assignability
rule states. A probe of 7,766 selection pairs gives 0 differences.
`infer_contracts.ts` falls from 168 to 154 AST branches. Its maximum
complexity falls from 69 to 32, and its uncovered branches from 12 to 11.
`a22818e3` pins the refusal of adoption inside an array, which no test held.
The IIR3 finding was wrong on two points. The `&&` order is not observable,
because each term is a pure check. The rewrite keeps the guards of lines
509-510 and 526-527: the opaque check now selects no body, and the kind check
narrows the source node. Assignability needs the same kind, arity, and
fields, so the kind check is unreachable. The mutation register records it
as equivalent.

IIR4 is done. `Evidence` (none, unknown, or known with its type) replaces
`TypeRef | undefined` in the engine and the resolver API. The IIR4 finding was
wrong on one point: `unknown` is not a second encoding of "no evidence". At 21
`??` sites, an unknown value stops the fallback and `undefined` lets it
through, so the rewrite keeps three states. `TypeRef | undefined` falls from 87
to 11 occurrences. The 14 runtime `isConcrete` tests become 23 tag checks that
the type checker enforces. AST branches fall from 604 to 590, but only because
21 `??` operators became calls of `evidenceOr`. Without that helper, the count
rises by about 6. Non-blank lines rise from 2,062 to 2,083. Four probes give 0
differences: the IIR2 and IIR3 probes, 3,432 matrix expressions, and the 50
projects of the repository. The probes and the fast suite do not observe the
`??` order in `inputEngineIfExpr`, so a line review checked each site.
Mutation found an older gap: no test held the type of a destructured field.
Four cases in `cli/inferred-input-diagnostics` pin it and three new fallback
branches. The uncovered branches of `infer_inputs.ts` fall from 66 to 65.

IIR5 is done in a smaller form. Light FP lint blocks the proposed queue: a
data type cannot hold a mutable `Set` (`readonly-data`), and a loop body
cannot change the collection that it iterates (`statement-forms`). The pending
array and the queued set are the lint-conforming form of one ordered queue, so
they stay. The two unreachable branches are deleted. Each pending entry
matches one addition to the queued set, and only its own turn deletes it, so
the delete always succeeds. Each demand of a resolve step is direct or names a
field, so a candidate always exists. With both points made to throw, the four
probes, the fast suite, and the slow suite pass. `infer_contracts.ts` falls
from 155 to 152 AST branches. No check observes the queue order: a reversed
order changes no probe and no test, and only one fast test sees a blocked
re-queue.

IIR7 is done. The L5 debounce property depended on wall time: the source
starts its 20 ms gap timer, and `debounceBatches` starts its 4 ms quiet timer
next. A stall of more than 16 ms between the two puts the quiet deadline
after the gap, and the groups join. A 20 ms stall at that point made the test
fail. The probable cause of the failure under load is such a stall, but it is
not confirmed. `debounceBatches` now takes a `Schedule` port, with the real
timer as the default. The test runs on a virtual clock that fires timers in
deadline order. With a 20 ms or a 100 ms stall the test passes, and with a
quiet time longer than the gap it fails. The literal counts do not change.

IIR1 has a measured prototype and no change. A fold must copy each map that
it changes. With a copy at each of the 22 update sites of both files, the
four probes give 0 differences. A check of the 50 repository projects then
takes 82 to 84 ms against 76 to 78 ms, about 8% more, in two alternating runs
at a load average of 8 to 22. One function with 800 bindings that each read
an input field takes 19 ms against 10 ms, because each copy grows with its
map. A fold-shaped sketch with a readonly state record and `mapFrom` copies
passes Light FP lint. A full fold also changes the signature of each engine
function, and each deferred-call callback must take and return the state.

Phase 3 (IIR2, then IIR3, then IIR4, then IIR5, then IIR1), one commit for
each item.
Rederive each unit from its contract and the Phase 1 tests without reading the
old control flow. Keep the result only when the AST branch count or the
illegal-state count falls and coverage holds. Check: `deno task check`,
`deno task test`, and `deno task coverage`. Green tests and killed mutants do
not show that behavior is kept: run the same input matrix through the old and
the new tree, and require 0 differences. Pin each difference in a scenario
before the repair.

## 9. What not to touch

`inputEngineInferKind` is a flat dispatch after `430b87cd`. Its complexity of
77 (simple count) is the count of syntax kinds, and a rewrite cannot lower it.
`inputEngineOriginOf` and `inputEngineFinish` are small. Keep the signatures
of `inferFunctionInputs`, `inferArrowInputs`, and `withInferredInputs`, which
`check_expr.ts` and `check_project.ts` call. Keep `outerLocals` read-only,
because it shares its id space with the enclosing checker. `src/core/validate/`
is out of scope: it is the independent test oracle, and its copy of
`assignable` is deliberate.
