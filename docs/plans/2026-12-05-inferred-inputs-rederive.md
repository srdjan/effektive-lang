# Inferred inputs rederive (IIR)

Status: proposed on 2026-12-05. No item is approved. The plan changes no
behavior, diagnostic text, inferred contract, or emitted output.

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

IIR1 (dead engine state, mechanical). `inputEngineSelf` is assigned once at
`infer_inputs.ts:1362` and reassigned at 20 sites to the return value of
`inputEngineVisit`. That function returns `inputEngineSelf`, so each
reassignment stores the same object. The `visit` method returns the engine
itself, and `emptyMap()` returns a native `Map`, so `x = x.set(...)` mutates in
place. The API looks persistent but is not. Proposal: delete the 20
reassignments. Then make `visit` return `void`, or make the engine an explicit
fold `infer(state, node, expected) -> { state, type }`. Risk: low for the
deletion, medium for the fold. The fold needs a benchmark because copies can
cost time.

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
observable. Phase 1 must add characterization tests first.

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
Risk: medium, because the result depends on the iteration order.

IIR6 (known type, mechanical). `inputEngineKnownType` has complexity 33: an
`if` chain on the syntax kind with repeated origin fallbacks. Proposal: a
`switch` on the kind and one fallback helper. Risk: low.

## 4. Test-correctness findings (prerequisites)

IIT1. Diagnostics are checked with `codes(project).includes(...)` at 17 sites
in `tests/inferred_inputs_test.ts`. These checks catch a missing code only.
Replace each with an exact assertion of code, message, and span. The conflict
case near line 252 ("reports both uses") is the first to change.

IIT2. Add literal cases for the widening rules in `infer_contracts.ts:487-526`:
identical types, the error kind, `never`, union source and target, an opaque
nominal, and a container kind mismatch. All are reachable and uncovered.

IIT3. Add literal cases for the no-adoption comparison of `stream`, `sink`,
`ref`, `retry-schedule`, and `schema` (`infer_contracts.ts:549-584`, 36
uncovered lines). These cases are the characterization tests for IIR3.

IIT4. Add a diamond case: one callee deferred from two callers. It reaches the
re-enqueue path (`infer_contracts.ts:247-249`) and the skip paths (319-325).

IIT5. Add one end-to-end scenario under `tests/e2e/` for an inferred exported
entry, per `docs/testing.md`. It runs the built entry with bad input and
asserts `SchemaError`, parameter order, closed records, and no coercion.

IIT6. Add cases for a declaration without a body (parameters default to
`unknown`) and for a host refinement rejected on an inferred input.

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

Phase 1 (IIT1-IIT6). Add the tests. Check: `deno test --allow-read
tests/inferred_inputs_test.ts tests/inferred_contracts_property_test.ts
tests/input_inference_property_test.ts tests/inferred_editor_test.ts`, then
`deno task coverage`. Expected: branch coverage rises in both files, and no
source line changes.

Phase 2 (IIR1 deletion, IIR6). Check: `deno task check` and `deno task test`.
Expected: 20 fewer reassignments and a lower complexity for
`inputEngineKnownType`.

Phase 3 (IIR2, then IIR3, then IIR4, then IIR5), one commit for each item.
Rederive each unit from its contract and the Phase 1 tests without reading the
old control flow. Keep the result only when the AST branch count or the
illegal-state count falls and coverage holds. Check: `deno task check`,
`deno task test`, and `deno task coverage`.

## 9. What not to touch

`inputEngineInferKind` is a flat dispatch after `430b87cd`. Its complexity of
77 (simple count) is the count of syntax kinds, and a rewrite cannot lower it.
`inputEngineOriginOf` and `inputEngineFinish` are small. Keep the signatures
of `inferFunctionInputs`, `inferArrowInputs`, and `withInferredInputs`, which
`check_expr.ts` and `check_project.ts` call. Keep `outerLocals` read-only,
because it shares its id space with the enclosing checker. `src/core/validate/`
is out of scope: it is the independent test oracle, and its copy of
`assignable` is deliberate.
