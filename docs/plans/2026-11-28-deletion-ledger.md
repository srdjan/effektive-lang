# Deletion ledger (DL1)

This ledger lists the evidence for code that can go, measured on 2026-11-28 at `b68abe33`. The scratch scripts are in `~/.claude/scratch/dl1/`.

## Coverage

Both suites, merged as `deno task coverage` merges them, measure 50,170 lines in `src/` and `playground/src/`. 919 lines (1.8%) do not run, in 82 files. Six functions never run: `isParenthesizedPredicate` (`src/core/emit/decls.ts:955`), `exprEmitterLift` (`src/core/emit/expr.ts:810`), `panic` (`src/core/source.ts:70`), `sourceEvents` and `watch` (`src/host/deno_io.ts:281`, `:317`), and `schedule` and `stderr` (`src/lsp/main.ts:32`, `:41`).

Each of the six functions has a caller. The uncovered lines are mostly arms of exhaustive switches over type kinds and predicate kinds, for example `src/core/infer_contracts.ts:549-584`. Those arms handle real inputs that no test gives. They are test gaps for BP and IV, not dead code. The `deno_io.ts` and `lsp/main.ts` functions are the real-process host, which the slow tests start only as subprocesses.

## Exports

Of 1,122 top-level exports in `src/`, 962 are used in another product file. 121 are used only in their own file: removing the `export` keyword deletes no line. 38 are used only by tests. Seven of those 38 have no use in their own file: `familyRowTables`, `ModeMap`, `kindName`, `printTree`, `emitProject`, `validateProject`, and `memoryIo`. Four of the seven are documented in `docs/api.md`. `memoryIo` is the in-memory host double. `validateProject` is the independent oracle. None is dead.

## Mutation survivor register

`fixtures/mutation/survivors.json` has 30 `equivalent` rows. Eight of them record a guard that no input reaches:

| ID | Site | Evidence in the register | Result |
| --- | --- | --- | --- |
| DL-01 | `src/core/emit/expr.ts` `exprEmitterOptionMatch` | The internal-error guard is unreachable, because `missingOf` reports pattern/001 first | Stays: the type check needs the narrowing |
| DL-02 | `src/core/emit/expr.ts` `exprEmitterIsOptionalField` | The depth-64 guard: the walk never reaches depth 64 | Delete the guard and the `depth` parameter, 5 lines |
| DL-03 | `src/core/check_expr.ts` `createBodyChecker.unary` | Neither side of the guard is ever true | Delete the `operandNode === undefined` clause, 0 lines. `parts` needs the narrowing |
| DL-04 | `src/core/check_refinements.ts` `RefinementChecker.linear` | The operand is never undefined | Delete the `operand === undefined` clause, 1 line |
| DL-05 | `src/core/resolve.ts` `resolverIsConstructorName` | A NamePattern name always has text | Stays: the type check needs the narrowing |
| DL-06 | `src/core/resolve.ts` `resolverPattern` | A CtorPattern always has a first Name | Delete the `names.length > 0` guard, 2 lines |
| DL-07 | `src/core/contract_origins.ts` `contractOrigins.carries` | The `return false` arm is not reached | Stays: the type check needs the narrowing |
| DL-08 | `src/core/requirement_provenance.ts` `transferredRequirements.inputOnly` | The final `return false` is not reached | Stays: a boolean function needs its last return |

A deletion of a guard must keep the type check green without a cast or a non-null assertion. If the narrowing needs a cast, the guard stays.

The register rows of DL-02, DL-03, DL-04, and DL-06 go with their guards. The census test in `tests/mutate_slow_test.ts` shows each row that a deletion makes stale. The line counts come from each deletion in a scratch copy after `deno fmt`. The four deletions remove 8 lines.

## Duplicates

A window of 8 trimmed lines, without blank lines, comments, imports, and lone brackets, occurs at two sites in 11 cases in `src/` and `playground/src/`. The longest match is 13 lines, and the 11 matches have 102 lines. Two cross-module matches are in `src/core/validate/`. The independent validator shares no code with the checker on purpose, so these copies stay. The other matches are parameter lists, lists of names, and IR node literals. A merge of one saves a few lines and adds a helper, so no match is a candidate.

## Test redundancy pilot

The test suite has 94,701 lines and the fixtures have 24,748 lines. A redundant test kills no mutant that another test does not also kill. The pilot ran `deno task mutate --tests <file> src/lsp/projects.ts` for 8 language-server test files at `844ee6f2`. The module has 132 mutants.

| Test file | Killed | Killed by no other pilot file | Wall time |
| --- | --- | --- | --- |
| `lsp_server_test.ts` | 112 | 5 | 8.07 s |
| `lsp_projects_property_test.ts` | 115 | 2 | 9.76 s |
| `lsp_session_property_test.ts` | 68 | 1 | 7.54 s |
| `lsp_save_round_test.ts` | 76 | 2 | 12.35 s |
| `lsp_features_test.ts` | 79 | 0 | 10.27 s |
| `lsp_editor_test.ts` | 28 | 0 | 6.07 s |
| `lsp_project_state_test.ts` | 3 | 0 | 4.42 s |
| `lsp_protocol_test.ts` | 0 | 0 | 3.96 s |

The four files without a unique kill test other modules too, such as the feature, editor, and protocol modules. So a test is redundant only when it has no unique kill in each module that it reaches. That needs the full matrix of 152 source files and 263 fast test files, which is 39,976 pairs. At the 4-12 s of a pilot pair, the matrix takes about 44 to 137 hours. That range is an extrapolation: the cost of a pair depends on the mutant count of its module. A file-level result also cannot delete one test inside a file. So the pilot gives no test deletion, and test redundancy is not a DL2 unit.

The full fast suite left 5 survivors in `src/lsp/projects.ts` that have no register row, in `lookup`, `didChangeWatchedFiles`, `#removeDeadProjects`, and two in the disk comparison of `saveRound`. Two more mutants of the `parent === dir` stop of `#discover` time out, and a timeout counts as a kill. DL2-2 gives each survivor a directed test. The `lookup` survivor is not equivalent: on Windows, two roots that differ only in letter case contain the same path.

## DL2 units

DL2-1: delete the guards of DL-02, DL-04, and DL-06, delete the clause of DL-03, and remove their four register rows. The acceptance check is `deno task check`, the census test of the register, and `deno task mutate` on the four changed declarations.

DL2-2: give each of the 5 survivors of `src/lsp/projects.ts` a test that fails on its mutant. The acceptance check is `deno task check` and `deno task mutate` on the five sites.

## Status

Completed: coverage, exports, the survivor register, the duplicate check, the test-redundancy pilot, and the line count of DL-01 to DL-08. DL2-1 and DL2-2 are complete. Nothing remains.
