# Bug ledger: plans of 2026-10

This ledger lists each fixed product defect that the 80 deleted top-level plans of 2026-10 and `portable*` record. Doc-only drift, refactors, and tooling items are out of scope. Existing-test names come from a name search, and a `none` entry means that no test matched by name.

| ID | Source | Fix commit | Module | Defect | Code exists | Existing test | Property candidate | Generator family |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BP-O01 | 2026-10-21-correctness-fixes.md FX1 | abf0a482 | src/host/deno_io.ts | A `deno` found through a symlink on PATH with restricted run permission -> the subprocess fails to start. | yes | none | no: depends on the host PATH and symlinks, not on a generated program | none |
| BP-O02 | 2026-10-21-correctness-fixes.md FX2 | ebfee1fa | src/core/emit/decls.ts | A record field named `__proto__` or another inherited name, or an optional sensitive field -> the field is lost, inherited, or rejected by the runtime schema. | yes | tests/sensitive_fields_slow_test.ts "sensitive records preserve absence, updates, nesting and one receiver evaluation" | yes: for generated records with field names from the inherited-property set, construction, update, and schema roundtrip keep each own field and its presence | runtime-value |
| BP-O03 | 2026-10-21-correctness-fixes.md FX2 boundary follow-up | unknown | src/core/emit/fields.ts | A host value with an undeclared throwing getter, or an own optional `unknown` field set to `undefined` -> the adapter reads the ignored field, or reads the optional field as absent. | yes | tests/sensitive_fields_slow_test.ts "optional error presence survives imports" (nearest by name) | yes: for generated host values with extra or accessor fields, adapting never reads an undeclared property and keeps own presence | runtime-value |
| BP-O04 | 2026-10-21-correctness-fixes.md FX3 | 23bef538 | src/cli/main.ts | An edit, addition, or removal of a local host `.ts` or JSON file in watch mode -> no target recheck and stale diagnostics. | yes | tests/watch_host_test.ts "watch target checks local hosts on edits, additions, removals and polling without source rechecks" | yes: after any generated sequence of host-file edits, the watch diagnostics equal a fresh check | revision-sequence |
| BP-O05 | 2026-10-21-audit-fixes.md AU1 | d3a1633b | src/core/types.ts | A union of aliases whose types were created in another order in an earlier revision -> member order and diagnostic text differ from a fresh compile. | yes | tests/record_union_test.ts "union member order does not depend on the revision history" | yes: for any revision sequence, diagnostics equal those of a fresh compile when the programs hold unions of aliases created in different orders (extend the generator of tests/incremental_property_test.ts, which has no unions today) | revision-sequence |
| BP-O06 | 2026-10-21-audit-fixes.md AU2 | d3a1633b | src/core/check_expr.ts | A record literal with a name-typed field against a union of records -> false `type-mismatch/003`, and swapping the member order changes the result. | yes | tests/record_union_test.ts "record construction selects union members by literal values and alias tags" | yes: permuting the members of a union of records never changes whether a record literal is accepted | eff-program |
| BP-O07 | 2026-10-21-audit-fixes.md AU3 | 30b175b0 | src/core/parse.ts | A left-deep chain of 4000 `+`, `\|>`, calls, fields, or `[]` -> `Maximum call stack size exceeded` instead of `syntax/009`. | yes | tests/parse_chain_test.ts "valid chains go through check, lower, validate, emit, and the source map" | yes: for each chain form and generated length, update never throws, and the diagnostics are empty or `syntax/009` | eff-program |
| BP-O08 | 2026-10-21-audit-fixes.md AU4 | 8a0abf29 | src/core/check.ts | `export const f: F = (x: int): int => x` with `type F` a function type alias -> `type-mismatch/003`, "the value is a function". | yes | tests/function_alias_binding_test.ts "a module constant accepts an arrow through a function type alias" | yes: an arrow fits a function type alias exactly when it fits the inline function type | eff-program |
| BP-O09 | 2026-10-21-audit-fixes.md AU5 | f39d15b5 | src/host/workspace.ts | A directory link cycle or a link to the parent of the root -> `check` runs for minutes or reads modules outside the root. | yes | tests/workspace_slow_test.ts "check ends on real symlink cycles and reads each module once" | yes: for any generated tree with directory links, readWorkspace ends and returns exactly the files under the root, each once | file-tree |
| BP-O10 | 2026-10-21-audit-fixes.md AU6 | b25405ed | src/host/outputs.ts | Module `b` has an error and `a` imports `b` -> `build` writes `a.ts` and not `b.ts`, so the output cannot load. | yes | tests/build_imports_test.ts "build writes no module that imports a module with an error" | yes: for any generated import graph with errors in a subset, each written module has all its imports written | file-tree |
| BP-O11 | 2026-10-21-audit-fixes.md AU7 | 8873a3ea | src/host/save_round.ts | A module renamed or removed in watch -> its old `.ts` and `.ts.map` stay on disk. | yes | tests/watch_host_test.ts "H1: watch removes stale .ts outputs when a module switches from .eff to .effi" | yes: after any generated sequence of module adds, removals, and renames, the generated outputs equal those of a fresh build, and hand-written files stay | revision-sequence |
| BP-O12 | 2026-10-22-decoupling-review.md IC1b (plan check finding) | ee77782d | src/core/lower.ts | `makeJob() \|> scoped` -> the checker accepts, and the IR fails validation with 3 diagnostics. | yes | tests/lower_stage_effects_test.ts "a scoped stage adds the Effect value sets and excludes the left value" | yes: every program that the checker accepts, with each builtin used as a pipeline stage, lowers and validates (extend the generator of tests/acceptance_property_slow_test.ts with stage forms) | eff-program |
| BP-O13 | 2026-10-22-decoupling-review.md IC6a | 76de0c2a | src/core/validate/expr.ts | The validator checks the `simpleSchedule` argument under `.argument`, but the IR fields are `times` and `delayMillis` -> a wrong diagnostic path. | removed | none | no: code removed | none |
| BP-O14 | 2026-10-20-rederive-review.md D1 | 99f28f4a | src/core/check_builtins/schema.ts | `codec` over `SchemaIssue` or `SchemaError` -> checker and validator accept, and `deno check` of the emitted TypeScript fails. | removed | none | no: code removed | none |
| BP-O15 | 2026-10-20-rederive-review.md D2 | 5da2bbfb | src/core/emit/decls.ts | `export type A = { r: Ref<B> }` -> `type B` is emitted without `export`. | yes | none | yes: every type name reachable from an exported declaration is exported, and the emitted module passes `deno check` | eff-program |
| BP-O16 | 2026-10-20-rederive-review.md D3 | 5a4d684e | src/core/validate/world.ts | A type deeper than 200 levels -> the validator stops without a report. | yes | tests/validate_depth_bound_test.ts "a type at depth 1537 gives one depth report and no deeper report" | no: one threshold, and directed tests pin both sides of the limit | none |
| BP-O17 | 2026-10-20-hardening-pruning.md H1 | de0a2133 | src/core/project.ts | A chain of 8000 modules -> `RangeError: Maximum call stack size exceeded` in `linkModules`. | yes | tests/project_test.ts "a chain of 10000 modules links without overflowing the stack" | yes: for generated import graphs of chains, cycles, and DAGs, linking never throws, and order and cycle diagnostics match a reference | file-tree |
| BP-O18 | 2026-10-20-hardening-pruning.md H2 | unknown | src/cli/main.ts | An internal throw in the checker -> uncaught error and exit code 1, which looks like a normal failed check. | yes | tests/cli_test.ts "an unexpected throw is an internal error with exit code 3" | no: one injected throw path, and the directed test pins it | none |
| BP-O19 | 2026-10-20-hardening-pruning.md H3 | 6e088cf0 | src/core/lower.ts | Two types with the same 48-bit builtin id prefix -> one builtin instance is shared silently. | yes | none | no: a 48-bit hash collision is not reachable by a generator | none |
| BP-O20 | 2026-10-20-hardening-pruning.md H4 | a7f00084 | src/core/serialize.ts | An unsorted `provides` set -> the serializer does not report it, because `SET_KEYS` omits the name. | yes | tests/schema_provides_set_test.ts "every string list in the IR is a known set or a known ordered list" | no: the census test already iterates each IR string list | none |
| BP-O21 | 2026-10-17-disagreements.md C1 | 7042b15 | src/core/lower.ts | A source local named `$p1` in `y \|> add($p1)` -> emitted `add($p1, $p1)` and a wrong result. | yes | tests/lower_test.ts "a pipeline binding skips a $p name that the source uses" | yes: renaming any source local to a name from the generated-name space never changes the run result | eff-program |
| BP-O22 | 2026-10-17-disagreements.md C2 | f0c93a7 | src/core/check.ts | `const f: (x: int) => string = (x: int): int => x` -> no diagnostic. | yes | tests/check_body_test.ts "a binding annotation with a function type supplies the signature and the mode" (nearest by name) | yes: a module arrow with an annotation is accepted exactly when its function type is assignable to the annotation | type-pair |
| BP-O23 | 2026-10-17-disagreements.md C3 | 900b0eda | src/core/check_binary.ts | `const x: int = y - 1` with `y` unknown -> a second `type-mismatch/003` after the first error. | yes | none | yes: a program with one error inside an arithmetic expression gives one error diagnostic, whatever operators surround it | eff-program |
| BP-O24 | 2026-10-17-disagreements.md C4 | 42664745 | src/core/emit/expr.ts | `retry(() => 2, { times: 2 })` with a pure job -> emitted TypeScript fails `deno check` with TS2322. | yes | none | yes: each pure job passed to an effect builtin emits TypeScript that passes `deno check` | eff-program |
| BP-O25 | 2026-10-17-disagreements.md C5 | 8e64f9fd | src/core/resolve.ts | A source name `Number`, `undefined`, `ReadonlyArray`, or `any` -> the emitted TypeScript fails to check or changes a result. | yes | none | yes: a source binding named from the set of TypeScript globals is rejected, or the program builds and runs as before | eff-program |
| BP-O26 | 2026-10-17-disagreements.md C6 | c71d41a6 | src/core/parse.ts | 300 nested `(` -> the nesting-limit recovery skips the next two declarations and their error. | yes | tests/parse_test.ts "nesting up to 100 levels parses; deeper input is reported and never overflows the stack" | yes: after a nesting-limit error, a later declaration error is still reported | eff-program |
| BP-O27 | 2026-10-17-disagreements.md C7 | a6db2a36 | src/core/types.ts | A record type 300 levels deep compared with `int` -> a false `type-mismatch/003` from a silent depth cap. | yes | none | yes: each generated type up to the declared limit fits itself, and a deeper type gives `declaration/012`, never `type-mismatch/003` | type-pair |
| BP-O28 | 2026-10-17-disagreements.md C8 | 4cade146 | src/core/check_expr.ts | A second handler for an absent error -> `/002` instead of `/003`. | yes | none | no: one diagnostic code choice, pinned by a directed fixture | none |
| BP-O29 | 2026-10-17-disagreements.md C9 | fa0757b2 | src/core/validate/report.ts | A `null` declaration in the IR -> `validateModule` throws a TypeError instead of `validation/008`. | yes | none | yes: for each random corruption of a valid IR, the validator returns diagnostics and never throws | runtime-value |
| BP-O30 | 2026-10-17-disagreements.md C10 | 73e310a1 | playground/build.ts | `playground:build <dir>` with a source directory -> the build deletes it. | yes | tests/playground_build_slow_test.ts "build refuses repository targets reached through symbolic links" | yes: the output directory is never equal to, an ancestor of, or a link alias of a source directory | file-tree |
| BP-O31 | 2026-10-17-disagreements.md C12 | 2ace4904 | src/core/check_unary.ts | `!x` with a non-boolean -> a hint that says to write `0 - x`. | yes | tests/check_unary_test.ts "a unary chain deeper than the nesting limit is reported, not checked" (same file, not the hint) | no: one message text, pinned by a directed test | none |
| BP-O32 | 2026-10-17-disagreements.md C15, N3 | a691b71f | src/core/emit/expr.ts | A long string or a long name in the first match arm -> the emitted text is not a `deno fmt` fixed point. | yes | tests/emit_slow_test.ts fmt fixed-point test over the forms | yes: the emitted text of each generated program, with long names and strings, equals its `deno fmt` output | eff-program |
| BP-O33 | 2026-10-17-disagreements.md N5, N7 | d4c9b12, 377a502 | src/core/emit/doc.ts | A selector test over 80 columns in a later match arm, or a long `===` in an `if` chain -> the emitted text is not a `deno fmt` fixed point. | yes | tests/emit_slow_test.ts fmt fixed-point test over the forms | yes: same law as BP-O32 | eff-program |
| BP-O34 | 2026-10-20-extreme-identifier-formatting.md FI1-FI19 | 3ab51c6a | src/core/emit/doc.ts | Identifiers of 45 to 64 characters in error names, struct fields, function names, and parameters -> the emitted text is not a `deno fmt` fixed point. | yes | tests/emit_extreme_identifiers_slow_test.ts "extreme identifiers preserve formatting, execution and source mappings at wrapping boundaries" | yes: same law as BP-O32, with identifier lengths 30 to 110 in each position | eff-program |
| BP-O35 | 2026-10-17-effect4-gap-closure.md phase 1 | unknown | src/core/lower.ts | `Jobs.next() \|> retry({ times: 1 })` -> a valid pipeline fails IR validation. | yes | tests/lower_stage_effects_test.ts "a retrySchedule stage keeps only its own sets" (nearest by name) | yes: same law as BP-O12 | eff-program |
| BP-O36 | 2026-10-18-general-stream-schedule-design.md contextual tuple regression | unknown | src/core/emit/expr.ts | `Some([{ kind: "End", value: 0 }, true])` in an annotated callback branch -> the tuple widens to an array, and strict `deno check` gives TS2375. | yes | fixtures/emit/contextual-options.eff (emit fixture) | yes: nested Option, tuple, array, and literal-field payloads emit TypeScript that passes strict `deno check` | eff-program |
| BP-O37 | 2026-10-23-nominal-examples.md EX3 | dd4966b9 | src/core/emit/expr.ts | A string literal result in a `match` arm, block, or `Effect.succeed` -> the emitted type widens to `string`, and `deno check` fails. | yes | tests/emit_test.ts "a literal result in a generated function is as const" | yes: for generated functions that return literals through match, block, or effect forms, the emitted result type equals the declared type | eff-program |
| BP-O38 | 2026-10-25-type-identity-rederive.md TD1 | 09755da3 | src/core/types.ts | A union of two identities assigned to a third identity -> the union splits, and each member widens to the base, so the program is accepted. | yes | tests/check_body_test.ts "a union of two identities does not fit a third identity" | yes: a union fits an identity type only when each member fits it, and a plain assignment never loses an identity | type-pair |
| BP-O39 | 2026-10-24-implicit-nominal-ideation.md NI24 | cb0e63c5 | src/core/types.ts | `const r: Rule = { amount: 50 }` or an untagged record bound to a tagged type -> accepted, so an untagged value takes a tagged type. | yes | tests/check_body_test.ts "a record literal at a union of tagged records names the constructors" | yes: an untagged value fits a tagged type only through its constructor, over generated type pairs with identities | type-pair |
| BP-O40 | 2026-10-25-reset.md RBF20 | 4c8ced84 | src/core/check_expr.ts | `(a: Int, b: Int): Either \| Stop => ({ a: a, b: b })` with a refined `Either` -> accepted without a proof, and the emitted function returns a value that breaks the predicate. | yes | tests/refinement_raw_record_test.ts "raw record components defer relational predicates to checked entries" | yes: a record accepted at a refined type, directly or through a union, satisfies the predicate at run time on generated inputs | eff-program |
| BP-O41 | 2026-10-30-stable-base-reset.md SBF1 | 1828afa7 | tests/target_helpers.ts | A fresh npm resolution of `@effect/platform-node` -> a mixed package version and `ERR_MODULE_NOT_FOUND` in the test run. | yes | none | no: depends on registry state, not on a generated program | none |
| BP-O42 | 2026-10-30-stable-base-reset.md SBF2, SBF3 | 54f00286, b6668f4b | src/cli/tsc.ts | `build --tsc` with `--no-lock` and floating transitive packages -> the user build depends on the registry. | yes | none | no: depends on registry state | none |
| BP-O43 | 2026-10-30-stable-base-reset.md SBF11 | b5916df8 | src/core/check_project.ts | A fresh run over `a.eff` with 10,000 proofs and `z.eff` with one proof -> `type-mismatch/013` on `z.eff`, and 0 diagnostics for an incremental `Program`. | yes | tests/proof_budget_slow_test.ts "a module above the aggregate limit does not spend the budget of another module" | yes: fresh and incremental results agree for generated modules with refinement proofs near the limit (the generator of tests/incremental_property_test.ts has no proofs) | revision-sequence |
| BP-O44 | 2026-10-30-stable-base-reset.md SBF12 | 7c180741, 6690d666 | src/core/analyze.ts | A file with 130,000 parse errors -> `RangeError` from `diagnostics.push(...)`. | yes | none | yes: for a generated count of error tokens up to 200,000, check returns that many diagnostics and does not throw | eff-program |
| BP-O45 | 2026-10-31-foundation-reset.md FNF28 | 6359f270 | src/core/types.ts | `Schema<int, int, never, never, Positive>` passed as `Schema<int>` with a sealed `Positive` -> the checker accepts, and the validator rejects with `validation/002`. | yes | tests/type_laws_property_test.ts (found by this test) | covered: tests/type_laws_property_test.ts | type-pair |
| BP-O46 | 2026-10-31-foundation-reset.md FNF29 | 14e027c3 | src/core/check_binary.ts | `c === null` with a foreign sealed `Code = null \| 1` -> the checker accepts, and the validator rejects with `validation/002`. | yes | tests/type_laws_property_test.ts (found by this test) | covered: tests/type_laws_property_test.ts | type-pair |
| BP-O47 | 2026-10-30-stable-base-reset.md SBF28 | aa3448ab | src/core/validate/typing.ts | `withFiber(defer(() => 1), (fiber: Fiber<Int, never>) => 1)` with `type Int = int` -> `build --validate` rejects what the checker accepts. | removed | none | no: code removed (the Fiber type is gone) | none |
| BP-O48 | 2026-10-23-host-interface-companion.md CM3 | d7f0691b | src/core/check_declarations.ts | `data Box = { c: Conn }` with an opaque `Conn` -> the emitted schema names a type as a value, and `--tsc` reports TS2693. | yes | fixtures/errors/declaration-opaque-field (error fixture) | no: one rejected form, pinned by an error fixture | none |
| BP-O49 | 2026-10-23-host-interface-companion.md CM bindHost finding | c877fc3d | src/core/emit/scope.ts | An error declared in a `.effi` file -> the emitted code imports it from `<module>.ts` and not from the host module path. | yes | none | no: needs a paired host module, and a directed test covers it | none |
| BP-O50 | 2026-10-23-host-boundary-checks.md HB4 | 29fc5141 | src/core/emit/helper_declarations.ts | A host provider that returns a value with a wrong `_tag` through an unsound cast -> the value takes the last match arm at run time. | yes | tests/emit_host_slow_test.ts "a wrong tag through a cast dies on each checked method and names the method and the issue path" | yes: for generated host data values, the checked boundary accepts exactly the values that `Schema.is` accepts and throws a `TypeError` that names the method for the rest | runtime-value |
| BP-O51 | 2026-10-25-review-remaining.md RW1 | 4d5531b5 | src/host/outputs.ts | An emit or source-map error -> `writeGenerated` prints only `internal`. | yes | tests/outputs_generation_test.ts "writeGenerated refuses failed inspections without changing files" | no: one message text, pinned by a directed test | none |
| BP-O52 | 2026-10-21-save-transpilation.md SV2 | e5f607b8 | src/host/save_round.ts | A `.ts.map` that cannot be removed -> `removeStaleOutputs` has already removed the `.ts` header that proves ownership. | yes | tests/outputs_stale_test.ts "removeStaleOutputs keeps the .ts file when its map cannot be removed" | yes: for each single removal failure in a generated output tree, no owned file is left without its ownership header | file-tree |
| BP-O53 | 2026-10-21-save-transpilation.md SV3, SV4 | 7fcf1d96 | src/lsp/projects.ts | An LSP save with an error in `b` -> the save wrote `a.ts` with an import of the unwritten `b.ts`. | yes | tests/lsp_save_round_test.ts | yes: after any generated sequence of saves, the written outputs equal those of a CLI build of the disk texts | lsp-message |
| BP-O54 | 2026-10-27-replay-integrity.md LR1 | e0326696 | playground/src/log_client.ts | Two playground log requests in flight -> the server appends them in reverse order, and replay rebuilds other source text. | removed | none | no: code removed | none |
| BP-O55 | 2026-10-27-replay-integrity.md LR2 | 1d8258f4 | src/host/log.ts | A retained session older than eight days -> the cleanup deletes its source blob, and replay returns `unsupported`. | removed | none | no: code removed | none |
| BP-O56 | 2026-10-27-effect-surface-leftovers.md point (b) | cae9e605 | src/core/lower.ts | `match (n) { 5s => ... }` with `n: Int`, or `5000` against a `Duration` -> accepted, because both patterns lower to the literal 5000. | yes | tests/duration_literal_test.ts | yes: a literal pattern is accepted exactly when its literal type equals the subject type, over generated int and duration literals | eff-program |
| BP-O57 | portable-extensions-worklog.md identity findings | unknown | src/core/validate/world.ts | An imported declaration that claims the identity of the consumer, or an IR module name that differs from its map key -> the validator accepts. | yes | tests/sealed_identity_validation_test.ts | no: needs a targeted forged IR, and directed cases cover it | none |
| BP-O58 | portable-extensions-worklog.md schemaTransform bypass | unknown | src/core/check_builtins/schema.ts | A foreign Schema passes a sealed value into an effectful callback while the decoded type stays unsealed -> checker and validator accept, and the callback can store the value. | yes | tests/sealed_schema_input_test.ts | no: needs a targeted program with a foreign sealed value, and directed cases cover it | none |
| BP-O59 | 2026-10-16-playground.md G3 | 886b34b | playground/app.css | A badge label at a 375 pixel viewport -> the page widens. | yes | none | no: a visual layout defect | none |

## Counts

Row total: 59.

Property candidate counts: `yes` 37, `covered` 2, `no` 20.

Open items:

- BP-O03, O18, O35, O36, O57, and O58 have an `unknown` fix commit. The plan text names no commit, and the commit subject search found no match.
- Existing-test names for BP-O22, O31, O35, and O03 are the nearest test by name, and no test was run to confirm that it catches the defect.
- The findings FNF28, FNF29, and SBF28 were open in the plan text. Later commits repaired them or removed their code.

Plan files with a product defect: 24 of 80. The other 56 plan files had no product defect:

- 2026-10-30-reset-base.md
- 2026-10-30-reset-implementation.md
- 2026-10-27-second-effect-selection.md
- 2026-10-27-effect-surface.md
- 2026-10-26-self-improvement-loop.md
- 2026-10-26-playground-workbench.md
- 2026-10-21-editor-release.md
- 2026-10-23-portable-applications.md
- 2026-10-23-portable-extensions.md
- 2026-10-24-terse-source.md
- portable-applications-gaps.md
- portable-applications-worklog.md
- 2026-10-25-review-follow-up.md
- 2026-10-23-nominal-keyword.md
- 2026-10-23-nominal-data-types.md
- 2026-10-21-refactor-simplify.md
- 2026-10-16-lsp.md
- 2026-10-16-phase-a.md
- 2026-10-17-bounded-traversal-design.md
- 2026-10-17-d21-d23.md
- 2026-10-17-effect-value-design.md
- 2026-10-17-r1-and-brand-operators.md
- 2026-10-17-r2-nominal-records.md
- 2026-10-17-scoped-resource-design.md
- 2026-10-17-spec-amendment-collections.md
- 2026-10-17-spec-amendment-effect-values.md
- 2026-10-17-stream-design.md
- 2026-10-18-async-aggregation-contract.md
- 2026-10-18-explicit-scope-design.md
- 2026-10-18-general-schedule-contract.md
- 2026-10-18-keyed-group-contract.md
- 2026-10-18-schedule-composition-contract.md
- 2026-10-18-schema-composition-recursion-contract.md
- 2026-10-18-schema-ecosystem-design.md
- 2026-10-18-schema-optional-union-issues-contract.md
- 2026-10-18-scope-ownership-contract.md
- 2026-10-18-sink-leftover-contract.md
- 2026-10-19-scheduled-worker-application.md
- 2026-10-19-schema-constructor-contract.md
- 2026-10-19-schema-constructor-fields-contract.md
- 2026-10-19-schema-constructor-metadata-contract.md
- 2026-10-19-schema-constructor-optional-contract.md
- 2026-10-19-schema-constructor-order-contract.md
- 2026-10-19-schema-constructor-recursive-contract.md
- 2026-10-19-schema-default-encoding-contract.md
- 2026-10-19-schema-effectful-optional-contract.md
- 2026-10-19-schema-encoded-default-contract.md
- 2026-10-19-schema-general-union-contract.md
- 2026-10-19-schema-null-default-contract.md
- 2026-10-19-schema-nullable-optional-contract.md
- 2026-10-19-schema-optional-transform-defaults-contract.md
- 2026-10-19-schema-recursive-adapters-contract.md
- 2026-10-19-schema-recursive-wire-contract.md
- 2026-10-19-schema-required-optional-contract.md
- 2026-10-19-service-workflow-application.md
- 2026-10-19-stream-processor-application.md
