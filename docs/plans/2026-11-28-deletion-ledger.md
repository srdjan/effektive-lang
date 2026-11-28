# Deletion ledger (DL1)

This ledger lists the evidence for code that can go, measured on 2026-11-28 at `b68abe33`. The scratch scripts are in `~/.claude/scratch/dl1/`.

## Coverage

Both suites, merged as `deno task coverage` merges them, measure 50,170 lines in `src/` and `playground/src/`. 919 lines (1.8%) do not run, in 82 files. Six functions never run: `isParenthesizedPredicate` (`src/core/emit/decls.ts:955`), `exprEmitterLift` (`src/core/emit/expr.ts:810`), `panic` (`src/core/source.ts:70`), `sourceEvents` and `watch` (`src/host/deno_io.ts:281`, `:317`), and `schedule` and `stderr` (`src/lsp/main.ts:32`, `:41`).

Each of the six functions has a caller. The uncovered lines are mostly arms of exhaustive switches over type kinds and predicate kinds, for example `src/core/infer_contracts.ts:549-584`. Those arms handle real inputs that no test gives. They are test gaps for BP and IV, not dead code. The `deno_io.ts` and `lsp/main.ts` functions are the real-process host, which the slow tests start only as subprocesses.

## Exports

Of 1,122 top-level exports in `src/`, 962 are used in another product file. 121 are used only in their own file: removing the `export` keyword deletes no line. 38 are used only by tests. Seven of those 38 have no use in their own file: `familyRowTables`, `ModeMap`, `kindName`, `printTree`, `emitProject`, `validateProject`, and `memoryIo`. Four of the seven are documented in `docs/api.md`. `memoryIo` is the in-memory host double. `validateProject` is the independent oracle. None is dead.

## Mutation survivor register

`fixtures/mutation/survivors.json` has 30 `equivalent` rows. Eight of them record a guard that no input reaches:

| ID | Site | Evidence in the register |
| --- | --- | --- |
| DL-01 | `src/core/emit/expr.ts` `exprEmitterOptionMatch` | The internal-error guard is unreachable, because `missingOf` reports pattern/001 first |
| DL-02 | `src/core/emit/expr.ts` `exprEmitterIsOptionalField` | The depth-64 guard: the walk never reaches depth 64 |
| DL-03 | `src/core/check_expr.ts` `createBodyChecker.unary` | Neither side of the guard is ever true |
| DL-04 | `src/core/check_refinements.ts` `RefinementChecker.linear` | The operand is never undefined |
| DL-05 | `src/core/resolve.ts` `resolverIsConstructorName` | A NamePattern name always has text |
| DL-06 | `src/core/resolve.ts` `resolverPattern` | A CtorPattern always has a first Name |
| DL-07 | `src/core/contract_origins.ts` `contractOrigins.carries` | The `return false` arm is not reached |
| DL-08 | `src/core/requirement_provenance.ts` `transferredRequirements.inputOnly` | The second `return false` arm is not reached |

A deletion of a guard must keep the type check green without a cast or a non-null assertion. If the narrowing needs a cast, the guard stays.

## Open

The test suite has 94,701 lines and the fixtures have 24,748 lines. A redundant test kills no mutant that another test does not also kill. The yield of that analysis needs a measured pilot on one module before any test deletion.

## Status

Completed: coverage, exports, and the survivor register. Remaining: the duplicate check, the test-redundancy pilot, and the line count of DL-01 to DL-08.
