# Bug properties, invariants, deletion, and gate speed

The user asked for four results on 2026-11-28 and accepted one option for each decision. The plan does them in this order: BP, IV, DL, then GS. The tests of BP and IV protect the deletions of DL. GS measures the gate after the new tests exist.

## Accepted decisions

D3 (bug properties, prefix BP): give each fixed bug a property test where a generator can reach the bug. Start with the solution records, then the code fix commits, then the fixed defects in old plan ledgers. A bug that no generator can reach gets a recorded reason.

D4 (invariants, prefix IV): list the implicit invariants. Give each one a seeded property test. Label each one "tested on N seeds, not proved" in `docs/testing.md`. A counterexample is a compiler finding for the user.

D2 (deletion, prefix DL): delete only code that coverage, mutation results, or duplicate checks show is dead or redundant. No fixed target. Report the measured fraction of deleted lines.

D1 (gate speed, prefix GS): measure each phase of `deno task check`, profile the slow phases, and cut the wall time. Do not drop a test, reduce a seed table, or loosen a check without user approval.

## Baseline (measured 2026-11-28, at b68abe33)

A cold `effektive check` of `fixtures/applications/portable-publisher` (7 modules) takes 0.13-0.27 s, with Deno startup. `deno task test` runs 3,514 tests in 9.98 s of wall time and 42.12 s of user time. `deno task test:slow` takes 81.98 s of wall time and 397.28 s of user time. The longest slow test cases take 10-17 s each. GS1 measures the format check, lint, and type check.

Lines in tracked TypeScript: `src/` 63,434, `tests/` 94,701. Fixtures: 24,748 lines.

## Rules for every unit

A test follows `docs/testing.md`: `Deno.test`, `@std/assert`, `makeRandom` from `scripts/lib.ts`, a literal seed table, and literal counts of each outcome. A failure message prints the seed and the step. A test that starts a subprocess goes in a `*_slow_test.ts` file.

Revert check (BP only): a new property test must fail when its bug comes back. In a detached scratch worktree under `~/.claude/scratch`, apply the reverse of the fix hunk, or write the smallest change that brings the defect back. Run the test there and record the failure line. Then confirm that the test passes on `main`.

A dispatch in the main tree forbids `git checkout`, `git restore`, `git stash`, and `git commit`. The orchestrator commits each unit after `deno task check` passes.

## Units

| Unit | Model | Files | Acceptance check | Turn budget |
| --- | --- | --- | --- | --- |
| BP1a | Sonnet | `docs/plans/2026-11-28-bug-ledger-records.md` | One row for each record in `docs/solutions/`, classified as a bug or not a bug | 40 |
| BP1b | Sonnet | `docs/plans/2026-11-28-bug-ledger-fix-a.md` | One row for each distinct defect in fix commits 1-6 of the list below | 60 |
| BP1c | Sonnet | `docs/plans/2026-11-28-bug-ledger-fix-b.md` | One row for each distinct defect in fix commits 7-13 of the list below | 60 |
| BP1d | Sonnet | `docs/plans/2026-11-28-bug-ledger-plans-oct.md` | One row for each fixed defect item in the 80 deleted plans of 2026-10 and `portable*` | 60 |
| BP1e | Sonnet | `docs/plans/2026-11-28-bug-ledger-plans-nov.md` | One row for each fixed defect item in the 32 deleted plans of 2026-11 | 60 |
| IV1a | Sonnet | `docs/plans/2026-11-28-invariant-ledger-front.md` | Invariants of `parse`, `resolve`, the checker, `types`, `predicates`, and inference | 60 |
| IV1b | Sonnet | `docs/plans/2026-11-28-invariant-ledger-back.md` | Invariants of `lower`, `validate/`, `emit/`, and the IR | 60 |
| IV1c | Sonnet | `docs/plans/2026-11-28-invariant-ledger-host.md` | Invariants of `src/host/`, `src/lsp/`, `src/cli/`, and the incremental driver | 60 |
| BP2+ | Sonnet | Specified after the review of BP1 | Revert check, then `deno task check` | Per batch |
| IV2+ | Sonnet | Specified after the review of IV1 | `deno task check`, and a counterexample report if one occurs | Per batch |
| BP3a | Sonnet | `src/core/emit/doc.ts`, `types.ts`, `expr.ts` (closure parameters) | F15 and F19 fixed: the forms `localClosures`, `pipelineTemporary`, `closureArgument`, and `nested` take the full name range | 60 |
| BP3b | Sonnet | `src/core/emit/expr.ts` (conditional chain and `&&` chains) | F16 fixed: the form `ifNames` takes the full name range | 60 |
| BP3c | Sonnet | `src/core/emit/fields.ts` | F17 fixed: the form `sensitive` takes the full name range | 30 |
| BP3d | Sonnet | `src/core/emit/decls.ts` (refinement predicates) | F18 fixed: the form `refined` takes the full name range | 40 |
| BP3e | Sonnet | `src/core/emit/` (`Schema.X(` heads) | F19 and F20 fixed: the forms `nested`, `sensitive`, `refined`, and `schemaFields` take the full name range | 60, then 30 |
| BP3f | Fable advice, then Sonnet | `src/core/emit/expr.ts` (arrow-chain bindings) | F21 fixed: the form `localClosures` takes the full name range | 60 |
| BP3g | Sonnet | `src/core/emit/decls.ts`, `types.ts` (recursive declarations) | F22 fixed: a new recursive-type form takes the full name range | 60 |
| BP3h | Opus | `src/core/emit/expr.ts` (the last head of a closure chain) | F23 fixed: a grid of 2520 chains stays a `deno fmt` fixed point | - |
| BP3i | Opus | `src/core/emit/expr.ts`, `doc.ts` (an empty last head, a closure of one head) | F24 and F25 fixed: the grids and the new form `localClosure` stay `deno fmt` fixed points | - |
| DL1 | Opus | `docs/plans/2026-11-28-deletion-ledger.md` | Candidate list from coverage, unused exports, the survivor register, and duplicate checks | - |
| DL2+ | Sonnet | Specified after DL1 | `deno task check`, and the coverage floors hold | Per batch |
| GS1 | Opus | `docs/plans/2026-11-28-gate-profile.md` | Wall time of each gate phase and of each slow test file | - |
| GS2+ | Sonnet | Specified after GS1 | Same test count, same seeds, lower measured wall time | Per batch |

Code fix commits for BP1b and BP1c, newest first: 1 `b97d6166`, 2 `4b9baec2`, 3 `ade95ef5`, 4 `ddc2ff05`, 5 `75616e46`, 6 `be875ae4`, 7 `330671ba`, 8 `e416cc1c`, 9 `3835b215`, 10 `b5a4ddfa`, 11 `23f16eb3`, 12 `e5159852`, 13 `76de0c2a`.

## Ledger formats

Bug ledger columns: ID, source (record path or commit), fix commit, module, defect (input and wrong result), code exists, existing test, property candidate, generator family. "Code exists" is `yes` or `removed`. A property candidate is "yes: <property>", "covered: <property test file>", or "no: <reason>".

Invariant ledger columns: ID, invariant, source (`file:line` or document section), kind, existing coverage, property candidate, generator family.

Generator families: `eff-program`, `type-pair`, `predicate`, `runtime-value`, `lsp-message`, `file-tree`, `revision-sequence`, `none`.

## Status

Completed: decisions D1-D4, the baseline, BP1a-BP1e, IV1a-IV1c, the first part of DL1 (`2026-11-28-deletion-ledger.md`), and the first part of GS1 (`2026-11-28-gate-profile.md`).

The bug ledgers hold 264 rows: 203 `yes`, 2 `covered`, and 59 `no`. The invariant ledgers hold 198 rows: 175 `yes`, 14 `covered`, and 9 `no`. The ledger agents read some files only by grep, so a batch plan spot-checks each row before use.

The batch plan `2026-11-28-property-batches.md` puts 377 rows into 43 batches with 177 laws.

The pilot BP2-01 to BP2-04 is complete. It found two compiler defects, and both have a fix and a test. The first defect: `effektive build` printed two diagnostics that differed only in their notes in an order that depended on the input order. The second defect: a string literal rejected a raw DEL (U+007F), which JSON accepts. The pilot also corrected one invariant row, IV-F04, to the span rule of `parserEnd`.

Wave 2, the batches BP2-05 to BP2-08, is complete. It found no compiler defect. The table "Results of the batches" in `2026-11-28-property-batches.md` gives each ledger correction and each row that no law can reach.

Wave 3, the batches BP2-09, BP2-10, BP2-11, and BP2-14, is complete. Each bug row fails its test when its fix is reverted. Wave 3 found three probable compiler findings, and none is confirmed yet. F3: a local binding with a borrow arrow type rejects a matching arrow. F4: `typeFromIr` converts the `decoded` type of a `Schema` twice, so a chain of k such types costs 2^k. F5: `typeFromIr` overflows the stack on a forged function-type chain of height 2100.

F4 and F5 are not production defects. Only forged IR reaches either cost, and the batch plan gives the evidence. F3 is fixed. The checker ignored `borrow` on a local arrow parameter: the arrow type dropped the flag, and the escape check and the opaque-type check did not run. The user chose to reject the form (D5). Now a local function with a `borrow` parameter gives `type-mismatch/010`.

Wave 4 found two compiler defects, and both have a fix and a test. F7: a newline after a comma in a type application, as in `Effect<Int,\n Boom>`, dropped the failure type without a diagnostic. F8: a union alias with two alias paths back to itself made `checkProject` run for about 78 s and then throw `RangeError`. Two other candidates are deliberate rules. F6: an effectful step, such as `setRef`, clears the derived refinement facts (`clearDerivedFacts`). F9: a value of `type Int = int` does not fit `int where ...`, because `Int` has identity by name.

Wave 4, the batches BP2-12, BP2-13, BP2-15, and BP2-16, is complete. Each bug row fails its test when its fix is reverted, or has a recorded reason.

Wave 5, the batches BP2-17 to BP2-20, is complete, with the same result. It found one compiler defect, and the defect has a fix and a test. F10: an input stream in a block or an `if`, passed to a stream builtin, gave a false `requirement-contract/002`. Wave 6, the batches BP2-21 to BP2-24, is complete. It found two editor defects, and each has a fix and a test. F11: a cursor right before a comment got no completions. F12: a cursor at the end of a line comment got completions. Wave 7, the batches BP2-25 to BP2-28, is complete. It found one validator defect, and the defect has a fix and a test. F13: a forged IR node of a wrong kind made `validateModule` throw. Wave 8, the batches BP2-29 to BP2-32, is complete. It found one defect in the reader of `deno check` output, and the defect has a fix and a test. F14: the line `at file://:3:7` gave a diagnostic with an empty file name. D5 is answered: the checker rejects `borrow` on a local arrow parameter. F3 is fixed. Wave 9, the batches BP2-33, BP2-35, BP2-36, and BP2-37, is complete. Each bug row fails its test when its fix is reverted, except BP-R09, which has a recorded reason. It found five printer defects. For long names, `deno fmt` changed the emitted text, against D12. F15: a closure parameter, field, or binding head. F16: the `&&` operands of a later `if` test. F17: the `hasOwn` line of a sensitive-field helper. F18: the predicate lines of a refined record type. F19: a nested record field. The fixes exposed more printer defects. F20: the head `export const name = Schema.Struct({` for a name of 50 to 58 characters. F21: an arrow-chain binding whose heads are wider than 80 columns. F22: a recursive type declaration with a name of 30 or more characters, whose `Schema.Codec<...>` head and `Schema.suspend` return type do not break. F23: a closure chain whose heads fit on one line, but the `{` or `({` of its body does not fit after them. `deno fmt` breaks the parameter list of the last head, but the emitter kept that list on one line. The code before F21 has the same defect. A grid of 2520 chains (object, expression, and block bodies, 2 and 3 heads, heads of 20 to 75 characters) changed 75 files in a declaration and 75 in a call argument before the fix, and none after it. The F23 sweeps found two more printer defects. F24: a chain of three or more heads whose last head is `()`. `deno fmt` moves `() =>` to a line of its own and keeps the heads before it on one line. F25: a local closure of one head, as in `const s = (b: Int) => ({ left: b, right: n })`. `deno fmt` keeps the arrow beside the `=` and breaks its parameter list, but the emitter moved the arrow below the `=`. Before the fix, a grid of 702 one-head closures changed 407 files, and the new form `localClosure` changed 100 of 200 files. F15 to F25 are fixed, and each fix has a test. The fix of F19 also covers the `Option`, `Tuple`, `Union`, `Literal`, and `Literals` schema calls of a field, and the new form `schemaFields` tests them.

Wave 10, the batches BP2-34, BP2-38, BP2-39, and BP2-41, is complete. Each bug row fails its test when its fix is reverted, or has a recorded reason. The batches found printer defects that `deno fmt` changes. F26 and F27: a lifted function that is called at once, as in `(($t1) => ($t2: Name) => {`, after `const $t0: Type =`. The emitter kept it beside the `=` when the first line of its broken form fit. `deno fmt` keeps it there only when the heads and the `{` fit flat, or when the first line ends at the `(` of a head that breaks and fits. Otherwise the chain moves below the `=`. These rules come from an instrumented build of dprint-plugin-typescript 0.96.1. `deno fmt` repeats the dprint pass until the text does not change, and the Deno 2.9.8 binary has the message "Formatting not stable. Bailed after". An earlier record put F26 at type names of 59 or more characters. That record was wrong, because the probe also hit F29 and F30. With a service name of 5 characters, the body of the probe differed at type names of 34 to 61 and 66 to 70 characters. F30: `deno fmt` breaks after the colon of a parameter only when the name and the colon are wider than one indentation level, so `a: Name,` keeps a long type on its line. F26, F27, and F30 are fixed. After the fix, the body of the probe is a fixed point in 5822 cases, with type names of 20 to 90 characters and service names of 5 to 45. F28 is fixed: a computed `sleep` duration, as in `sleep(10ms / n)`, emitted `Effect.suspend(() => { ... })` on one line, and `deno fmt` broke it. The `timeout` and `randomInt` blocks had the same defect. Each statement now gets a line of its own, and a guard that does not fit gets braces, as `deno fmt` adds them. After the fix, 630 generated suspend blocks are fixed points of `deno fmt`. F29 is fixed: a function type without parameters, as in `type Name = () => Effect.Effect<`, broke its type arguments. `deno fmt` moves the result below the `=>`, or the value below the `=`, when `Effect.Effect<` does not fit. A function type keeps its result beside the arrow when a parameter list can break, before the arrow or in a curried result. `deno fmt` breaks that list first. After the fix, 22702 generated layout cases are fixed points of `deno fmt`. F32 is fixed: a call argument that is not the last argument and spans lines, as in `Effect.retry(Effect.suspend(() =>` with a block job, stayed on the line of the call. `deno fmt` puts each argument on a line of its own. BP2-35.L5 now runs `deno fmt` on six generated projects. Before the fix, `deno fmt` changed 22 of their 48 modules. F31 is fixed: a `retrySchedule` step emitted `Schedule.fromStepWithMetadata<...>(Effect.succeed((meta) => { ... }))` on one line, and `deno fmt` broke it. The step is now the argument of the module helper `$schedule`. After the fix, 1830 generated schedule cases are fixed points of `deno fmt`. F33 is fixed: an option or array result type that did not fit, as in `): Option.Option<E60> =>`, kept its brackets closed, and `deno fmt` broke them. After the fix, 1290 generated result types are fixed points of `deno fmt`. A scan of all fixture projects found that `deno fmt` changes 27 of 80 emitted modules, against 33 at v0.18.0. Findings F34 to F44 record the 11 shapes. `tests/fixture_fmt_slow_test.ts` runs `deno fmt` on all fixture output and asserts the list of modules that change. F34 and F36 are fixed: a schema transformation and a recursive schema were on one line. The census list went from 28 to 25 modules. F37 is fixed in part: a long union in broken type arguments, and a long union after `=`, `:`, or `=>`, now gets one member on each line. The list went to 20 modules. The F34 sweep found F45: a constant with a long name breaks its type arguments, and `deno fmt` moves the type below the colon. F42 is fixed: a conditional now stays on one line when only its alternate breaks inside its brackets. The list went to 19 modules. The F42 sweeps found F46 and F47, two conditional shapes that the commit before the fix also had. F41 is fixed: an object now puts each property on a line of its own when one property spans lines. The list went to 18 modules. F43 is fixed in part: a tuple type now breaks at its brackets. F44 is fixed: an array body of an arrow chain stays beside the last arrow. F47 is fixed: a parenthesized alternate has the head of the expression inside it. F49, which mutation testing of the F47 fix found, is fixed: a call of a lifted arrow puts `?` and `:` on lines of their own. F45 is fixed: a module constant moves a type that does not fit below its colon, and a value that does not fit below its `=`. The F38 sweep found F48: a declaration whose result type breaks keeps a call with a block beside its arrow. The F38 fix waits for a decision of the user (D7), because the edit of `emitted.ts` was denied to a subagent. F35 waits for a decision of the user (D6), because its fix edits `decls.ts` and `expr.ts`. Next: fix the rest of F37 to F47. Then wave 11 (BP2-40, BP2-42, BP2-43). Remaining: the rest of DL1 and DL2+, and the rest of GS1 and GS2+.
