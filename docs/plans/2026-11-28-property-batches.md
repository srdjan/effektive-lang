# Property test batches

This file puts the `yes:` rows of the eight bug and invariant ledgers of 2026-11-28 into batches for the units BP2+ and IV2+ of [2026-11-28-bugs-invariants-deletion-speed.md](2026-11-28-bugs-invariants-deletion-speed.md). One batch is one unit for one Sonnet executor, and the batches are in dependency order, with the shared generators first.

## Rules for all batches

Each property test uses `Deno.test`, `@std/assert`, `makeRandom` from `scripts/lib.ts`, a literal seed table, and literal counts of each outcome. A failure message prints the seed and the step. Each fast `Deno.test` runs in under one second, so the executor measures the run and sets the case count. A test that starts a subprocess goes in a `*_property_slow_test.ts` file. Each new test gets a row in the "Property tests" table of `docs/testing.md`.

A test imports a name of an entry point through that entry point: `src/core/frontend.ts`, `src/core/typescript.ts`, `src/core/mod.ts`, `src/core/ir.ts`, `src/core/validate/index.ts`, or `src/core/validate_project.ts`. A name that no entry point exports is imported from its own module, as `tests/type_laws_property_test.ts` does. Host, LSP, CLI, and playground names are imported from their own modules.

New generator code goes in `tests/support/`, one new file for each generator family. A batch that moves code out of an existing property test keeps the draw order of that code, so that the existing test keeps its seeds and literal counts. No batch changes the output of `generateProject` in `tests/support/generate.ts`.

The revert check applies to each BP row. The executor works in a detached scratch worktree under `~/.claude/scratch`. "R" means: reverse the hunk of the fix commit in the named file. "H" means: hand reintroduction, because later commits changed the file and the hunk no longer reverses cleanly. When an R hunk does not apply, the executor uses H. The new test must fail in the scratch worktree for the reason of the defect, and pass on main. IV rows have no revert check. A counterexample on main is a finding: the executor reports the seed, the step, and the input, and does not change the law to pass.

## Executor procedure

The pilot batches BP2-01 to BP2-04 set this procedure. Each executor follows it.

1. Read `AGENTS.md`, the "Property tests" section of `docs/testing.md`, the rules above, and your batch section. Grep each row ID in `docs/plans/2026-11-28-bug-ledger-*.md` and `docs/plans/2026-11-28-invariant-ledger-*.md` for its details.
2. Check each named function, export, file, and document section with grep before use. The pilot found four wrong names. Use the real name, and report the correction. When `src/core/frontend.ts` or `src/core/mod.ts` exports a name, import the name from that entry point. `tests/core_boundary_test.ts` checks this rule, so run it with your test.
3. Use `Program("").update({ set })` and its revision results for a whole program. `checkProject` takes a host and a root. A primitive such as `string` or a bare `int` in an annotation gives `declaration/013`, so a program declares `export type Text = string` and uses `Text`.
4. A support file under `tests/support/` starts with the `// @light-fp adapter` header, as `tests/support/generate.ts` does. Export each generator with a clear name and type.
5. Write the literal counts after one run. Each law counts each of its outcomes, and no count is zero. Each fast `Deno.test` runs in under 1 s on a loaded machine, so keep a margin of 3x.
6. The fast suite runs with `--allow-read` only. A test that writes files, uses the network, or starts a subprocess goes in a `*_property_slow_test.ts` file.
7. Edit only the files that your dispatch names. Do not edit `docs/testing.md`: give its new row in the handback. Import from other support files, and do not edit them unless your dispatch names them.
8. Do not run `git checkout`, `git restore`, `git stash`, `git reset`, `git add`, or `git commit` in the main tree. Do not run `deno task check`, `deno task test`, `deno task test:slow`, or `deno task mutate`. Run `deno fmt`, `deno lint`, `deno check`, and `deno test` on your own files only.
9. Shell: write `command rm -f`, `command cp`, `command mv`, and `command diff`.

Revert check, for each BP row: run `git worktree add --detach ~/.claude/scratch/<batch> main`, then copy your files into it with `command cp`. Apply R with `git -C <worktree> show <sha> -- <file> | git -C <worktree> apply -R`. When R does not apply, use H: read `git show <sha> -- <file>` and write the smallest change that brings the defect back. Run the new test in the worktree, and record the failing law and the message. Restore the file with `git -C <worktree> checkout -- <file>` before the next row; this command is allowed only with `-C` set to the scratch worktree. At the end, run `git worktree remove --force <worktree>`. When a test does not fail on the defect, make the generator stronger. When no generator can reach the defect, report the reason. Before you report a row as unreachable, find each caller of the fixed line and the input that reaches it. In wave 3, two such rows were reachable: one law forged only a correct value, and one fixed function had a second caller. Assert the exact message on a forged case, because a forged case can fail for another reason.

A law that fails on main: first compare the law with its source. When the code shows that the behavior is deliberate (for example, `parserEnd` in `src/core/parse.ts` leaves Newline tokens out of a node span), the ledger row is wrong. Restate the law to the rule of the code, cite the `file:line`, and report it as a ledger correction. Otherwise keep the test failing, and report the seed, the step, and the input as a compiler finding. Do not weaken a law without such evidence.

Handback, short, with no file contents and no full logs: the changed files, the exported names of new support files, the check results with the measured time of each new test, the count result of each changed existing test before and after, each revert check (row, R or H, the change, the failure message), the `docs/testing.md` row (`| file | What it proves | What it can miss |`, with "tested on N seeds, not proved" for IV rows), plan corrections, and findings.

## BP2-01: Type generator and assignability laws

**Rows:** BP-R03, BP-O38, IV-F27, BP-O39, IV-F26, IV-F28, BP-N46, BP-N59, BP-N49

**Laws:**

- BP2-01.L1 (BP-R03, BP-O38, IV-F27): For each generated union source U and target T, `isAssignableIn` of U to T is true exactly when each member of U fits T, and the validator `fits` gives the same answer.
- BP2-01.L2 (BP-O39, IV-F26): For each generated pair whose target is `unknown`, an identity, or a tagged type, the checker and the validator answer equals a literal table copied from `docs/language-rules.md` sections "`unknown`" and "Identity assignability", and an untagged value fits a tagged type only through its constructor.
- BP2-01.L3 (IV-F28): For each generated sealed or open identity that module A declares, the result in owner A and the result in a foreign module B equal the literal table of the rule "Sealed type assignability".
- BP2-01.L4 (BP-N46, BP-N59): For each generated pair and each alias chain of length 1 to 5 over the source, the target, or a function type inside them, the checker and the validator give the same `fits` answer as for the pair without aliases.
- BP2-01.L5 (BP-N49): For each generated closed-unit shape pair (S, T), a one-module program that binds a parameter of type S at an annotation T is accepted by `checkProject` exactly when the validator `fits(S, T)` is true.

**Test file:** `tests/assignability_property_test.ts`

**Generator:** New file `tests/support/type_gen.ts`. Move `PRIMITIVES`, `LITERALS`, `ERRORS`, `CAPABILITIES`, `anyType`, `widen`, `perturb`, `generatePair`, `plainType`, `generateWorld`, and `sidesOf` out of `tests/type_laws_property_test.ts`. That test keeps seeds `[1, 2, 3, 5, 8, 13, 21, 34]`, `PAIRS_PER_SEED` 5000, and its literal counts. Add identities and sealed identities in two owners, tagged types with constructors, alias chains of length 1 to 5, closed-unit shapes, and `typeSource(type)`, which prints a generated type as `.eff` type text for the program batches.

**Entry points:** `TypeTable` from `src/core/types.ts`; `fits` and `show` from `src/core/validate/typing.ts`; `Program` and `checkProject` from `src/core/frontend.ts`.

**Revert checks:** BP-R03: `09755da3`, `src/core/types.ts`, H. BP-O38: `09755da3`, `src/core/types.ts`, H. BP-O39: `cb0e63c5`, `src/core/types.ts`, H. BP-N46: `51c5f8e7`, `src/core/types.ts`, R. BP-N59: `26eed33f`, `src/core/validate/typing.ts`, R. BP-N49: `26eed33f`, `src/core/check_expr.ts`, R.

**Depends on:** none

**Turn budget:** 60

## BP2-02: Program transforms, lossless lexing, and lossless parsing

**Rows:** IV-F01, BP-N39, BP-N40, BP-N41, IV-F02, IV-F04, IV-F06, IV-F09, IV-F10

**Laws:**

- BP2-02.L1 (IV-F01, BP-N39, BP-N40, BP-N41): For each generated string, each token-edited program, and each prefix of a generated source (also a prefix that ends inside a comment or a string), `lex` does not throw, the concatenation of trivia and token texts equals the input, and the last token ends at the input length.
- BP2-02.L2 (IV-F02, IV-F04): For each generated and token-edited program, also a broken one, the printed syntax tree equals the input, and each node span lies inside its parent span and starts at or after the end of its previous sibling.
- BP2-02.L3 (IV-F06): Two parses of one generated program, with a parse of another program between them, give equal printed trees, node kinds, and diagnostics.
- BP2-02.L4 (IV-F09): For each generated string literal body with escapes, surrogates, and control characters, the lexer reports a diagnostic exactly when `JSON.parse` of the quoted text throws, and otherwise the literal value equals the `JSON.parse` value.
- BP2-02.L5 (IV-F10): For each generated digit and suffix string, the token kind and the diagnostic code equal a literal regular-expression table from `docs/language-rules.md` "Leading zeros".

**Test file:** `tests/syntax_lossless_property_test.ts`

**Generator:** New file `tests/support/eff_program.ts`. Move `tokenize` and `editTokens` out of `tests/acceptance_property_slow_test.ts`. That test keeps seeds 1 to 8 and its literal counts `[689, 1231]` and `[203, 397]`. Add `truncate`, `splice`, `insertTrivia` (a comment or whitespace at a token gap), `insertNewline` (at a token gap), `renameLocal`, `permuteDeclarations`, and random lexer strings. Seed programs come from `exampleFiles` in `tests/helpers.ts` and from `generateProject` in `tests/support/generate.ts`.

**Entry points:** `lex`, `Program` from `src/core/frontend.ts`; the parser and the tree printer from `src/core/parse.ts` and `src/core/syntax.ts`.

**Revert checks:** BP-N39, BP-N40, BP-N41: `76d63bfe`, `src/core/lex.ts`, R.

**Depends on:** none

**Turn budget:** 55

## BP2-03: Random values, diagnostics, and ordered sets

**Rows:** IV-F15, IV-H22, IV-H23, IV-H24, IV-H70, IV-H72, IV-H73, IV-B19, IV-B20, IV-F37

**Laws:**

- BP2-03.L1 (IV-F15, IV-H22): For each generated diagnostic list with repeats, `normalizeDiagnostics` returns a sorted list with no duplicates and the same set as the input, and a second call returns the same list.
- BP2-03.L2 (IV-H23): For each pair of generated diagnostic multisets, `diagnosticDelta` gives `added` and `removed` equal to the two multiset differences.
- BP2-03.L3 (IV-H24): For each generated text, set of non-overlapping edits, and diagnostics outside the edits, `diagnosticDelta` of the shifted diagnostics is empty.
- BP2-03.L4 (IV-H70): For each generated diagnostic list and each shuffle of it, `formatDiagnostics` prints the same lines.
- BP2-03.L5 (IV-H72, IV-H73): For each generated string list with astral and mixed-case text, `sortedUnique` returns the `new Set` contents in `compareText` order, and `compareText` is antisymmetric, transitive, and equal to code-unit order.
- BP2-03.L6 (IV-B19, IV-B20): For each generated string list, the set functions of `src/core/validate/sets.ts` equal a `Set` oracle, union is commutative, associative, and idempotent, and the set-key checks of `src/core/serialize.ts` and `src/core/validate/serialization.ts` agree.
- BP2-03.L7 (IV-F37): For each generated list of effect sets, `combine` and `sortedUnion` are commutative, associative, and idempotent, and `without` removes exactly the named items.

**Test file:** `tests/ordered_sets_property_test.ts`

**Generator:** New file `tests/support/random_values.ts`: strings with astral, surrogate, control, and mixed-case characters; string lists with repeats; diagnostic records; JSON values with nested keys; byte arrays; safe integers with a bias toward powers of two and both signs; random digraphs as adjacency lists; and `shuffle`.

**Entry points:** `normalizeDiagnostics`, `compareText`, `makeDiagnostic` from `src/core/frontend.ts`; `diagnosticDelta` from `src/core/diagnostic_delta.ts`; `sortedUnique` from `src/core/util.ts` and `src/core/validate/sets.ts`; `combine`, `sortedUnion`, `without` from `src/core/effect_set.ts`; `checkSerialization` from `src/core/validate/serialization.ts`; `formatDiagnostics` from `src/cli/format.ts`.

**Revert checks:** none (IV rows only).

**Depends on:** none

**Turn budget:** 50

## BP2-04: Predicate generator and predicate algebra

**Rows:** IV-F40, IV-F41, IV-F44, IV-F45, IV-F46, IV-F47

**Laws:**

- BP2-04.L1 (IV-F40): For each generated decimal string with signs, leading zeros, and invalid text, the decimal reader of `src/core/predicates.ts` returns the `BigInt` value exactly when a literal regular expression accepts the string, and an error otherwise.
- BP2-04.L2 (IV-F41): For each generated predicate p, a second normalization does not change the normal form, and `not(not(p))` has the truth table of p on the domain -3 to 3.
- BP2-04.L3 (IV-F44, IV-F47): For each generated term, offset, operator, linear form, and scale, evaluation on the bounded domain and on a random assignment equals direct integer arithmetic.
- BP2-04.L4 (IV-F45): For each generated predicate pair and budgets in increasing order, a status that is proved or refuted at one budget stays the same at each larger budget.
- BP2-04.L5 (IV-F46): For each generated integer predicate source text, the predicate from `src/core/predicate_source.ts` has the truth table of a JavaScript evaluation of the same text on the domain.

**Test file:** `tests/predicate_algebra_property_test.ts`

**Generator:** New file `tests/support/predicate_gen.ts`. Move `generate(random, depth)`, `evaluate`, `truthTable`, and the domain out of `tests/predicates_property_test.ts`, which keeps its seeds and counts. Add decimal strings, linear forms, and a printer of `.eff` predicate source text.

**Entry points:** `src/core/predicates.ts`, `src/core/linear.ts`, `src/core/predicate_source.ts`.

**Revert checks:** none (IV rows only).

**Depends on:** none

**Turn budget:** 45

## BP2-05: File-tree generator, the file system double, and core paths

**Rows:** IV-H68, IV-H16, IV-H17, IV-H18, IV-H19, IV-H20, BP-N12

**Laws:**

- BP2-05.L1 (IV-H68): For each generated file operation sequence, the link-aware memory file system of `tests/support/file_trees.ts` and the Deno file system in a temporary directory give equal results for each operation.
- BP2-05.L2 (IV-H17): For each generated path with `.`, `..`, empty, and plain segments, `normalize(normalize(p))` equals `normalize(p)`.
- BP2-05.L3 (IV-H18): For each generated module name n and each index i, `moduleNameOf(modulePathsOf(n)[i])` equals n.
- BP2-05.L4 (IV-H19, BP-N12): For each generated first line, `generatedSourceOf` returns a source exactly when `^// Generated from (.+\.effi?) by the Effektive compiler\. Do not edit\.$` matches and the source has no `\r`, ` `, or ` `, and `generatedSourceOf(generatedHeader(s))` equals each such source s.
- BP2-05.L5 (IV-H20, IV-H16): For each generated pair of root-relative paths, the specifier from `normalizeRelative` resolves back to the target, and each generated specifier with `..`, `.`, and empty segments gives a diagnostic or a path inside the root.

**Test file:** `tests/paths_property_test.ts`

**Generator:** New file `tests/support/file_trees.ts`: path segments and paths for both separators, module names, import graphs (chains, cycles, and DAGs) from the digraphs of `tests/support/random_values.ts`, written as project file maps, link layouts, and a `HostFs` wrapper over `memoryFs` that adds directory links and failing paths. L1 validates this double before later batches use it.

**Entry points:** `generatedHeader`, `generatedSourceOf`, `modulePathsOf`, `joinPath`, `Program` from `src/core/frontend.ts`; `normalize`, `moduleNameOf`, `normalizeRelative` from `src/core/paths.ts`; `memoryFs` from `src/host/memory_io.ts`.

**Revert checks:** BP-N12: `1c14fba4`, `src/core/paths.ts`, R.

**Depends on:** BP2-03

**Turn budget:** 55

## BP2-06: Revision-sequence generator and fresh-build equality

**Rows:** BP-R13, BP-O05, BP-A49, BP-O43, BP-N34, IV-H05, IV-H06, IV-H09, IV-H10, IV-F30, IV-F58

**Laws:**

- BP2-06.L1 (BP-R13, BP-O05, BP-A49, BP-O43, BP-N34, IV-H05, IV-H06, IV-H09, IV-H10): For each generated revision sequence over the new edit kinds, each revision gives the same sorted diagnostic text, `moduleNames()`, and `serializeModule` text of each lowered module as a fresh `Program` on the same files.
- BP2-06.L2 (IV-F30): For each generated sequence of fork and define operations on a type table, a replay of each fork on a fresh table gives equal `aliasOf` and `typeToIr` results.
- BP2-06.L3 (IV-F58): For each generated module, inserted comments and whitespace and body edits that keep the contract do not change the interface hash, and two `stripSpans` calls give the same result as one.

**Test file:** `tests/revision_sequence_property_test.ts`

**Generator:** New file `tests/support/revisions.ts`. It starts from `generateProject` output, unchanged, with a declaration count that gives at least two feature modules; the executor confirms the count with `countDeclarations`. The new edit kinds are: record unions of aliases that are created in different orders; import edges that are added and removed, with cycles; refinement proofs near the limit; host declaration reorders; declaration moves; module add, remove, and re-add; delta updates against full-set updates; and a break and a fix of `effektive.json`. Reuse `applyBodyEdit`, `applyInterfaceEdit`, `applyModeFlipEdit`, and `applyAliasEdit` from `tests/support/generate.ts`, and `insertTrivia` from `tests/support/eff_program.ts`. `tests/incremental_property_test.ts` stays unchanged.

**Entry points:** `Program`, `revisionDelta`, `serializeModule` from `src/core/frontend.ts`; `TypeTable` from `src/core/types.ts`; the hash and `stripSpans` from `src/core/interface.ts`.

**Revert checks:** BP-R13: `d3a1633b`, `src/core/types.ts`, H. BP-O05: `d3a1633b`, `src/core/types.ts`, H. BP-A49: `be875ae4`, `src/core/project.ts` (also `src/core/check_project.ts` and `src/core/db.ts`), R. BP-O43: `b5916df8`, `src/core/check_project.ts`, H. BP-N34: `d264c866`, `src/core/db.ts`, H.

**Depends on:** BP2-02

**Turn budget:** 60

## BP2-07: LSP message generator and JSON-RPC framing

**Rows:** BP-B02, BP-B03, IV-H45, IV-H46, IV-H47, IV-H48, IV-H49, IV-H50

**Laws:**

- BP2-07.L1 (BP-B03, IV-H45, IV-H46): For each generated frame stream with non-ASCII JSON bodies, split at random byte offsets into a reused chunk buffer, `FrameDecoder` yields the same messages as one decode of the whole input, and each message equals the input of `encodeMessage`.
- BP2-07.L2 (BP-B02, IV-H47): For each generated stream with junk bytes or a duplicated length header at a random place, the decoder reports one bad-header error for each bad frame and then yields every later valid frame.
- BP2-07.L3 (IV-H48): For each generated sequence of random byte chunks, the decoder does not throw, and its retained byte count stays at or below the decoder limit.
- BP2-07.L4 (IV-H49): For each generated JSON value, `classifyMessage` returns exactly one tag, and the tag equals a literal model of the JSON-RPC 2.0 shapes: request, notification, response, or invalid.
- BP2-07.L5 (IV-H50): For each generated mutation of valid params (type swaps, missing fields, extra fields), each `narrow*Params` function returns a value and does not throw.

**Test file:** `tests/jsonrpc_property_test.ts`

**Generator:** New file `tests/support/lsp_messages.ts`: JSON-RPC messages with non-ASCII strings, frames, junk, duplicate headers, chunkings, param mutations, and event sequences (open, change, close, watched-file events, and requests) over a document model. Reuse `frameOf`, `request`, `notification`, `didOpen`, `didChangeFull`, `didClose`, and `watched` from `tests/lsp_helpers.ts`.

**Entry points:** `FrameDecoder`, `encodeMessage`, `classifyMessage` from `src/lsp/jsonrpc.ts`; `narrowInitializeParams`, `narrowEditorPositionParams`, `narrowReferencesParams`, `narrowRenameParams` from `src/lsp/protocol.ts`.

**Revert checks:** BP-B02, BP-B03: `330671ba`, `src/lsp/jsonrpc.ts`, R.

**Depends on:** BP2-03

**Turn budget:** 50

## BP2-08: Type table structure laws

**Rows:** IV-F18, IV-F20, IV-F21, IV-F33, IV-F19, BP-A54, IV-F22, IV-B14, IV-F23, IV-F29, BP-A63

**Laws:**

- BP2-08.L1 (IV-F18, IV-F20, IV-F21, IV-F33): For each generated type description, two builds with permuted field lists, permuted union members, and repeated members give the same type ref and node lists, and the pattern domain of a union subject from `src/core/patterns.ts` does not change.
- BP2-08.L2 (IV-F19, BP-A54): For each generated type built in two tables after different unrelated interning, `canonicalJson(typeToIr(t))` and `showType(t)` are equal, and for each deep pair `fits` gives the same answer with a fresh memo and with a memo that earlier generated queries warmed.
- BP2-08.L3 (IV-F22, IV-B14, IV-F23): For each generated type with schema, function, and deferred nodes, an IR round trip into a fresh table gives equal canonical IR, the referenced ids equal the ids that an independent recursive reader of `named` nodes finds, and the two ref sets of `src/core/type_kinds.ts` are equal.
- BP2-08.L4 (IV-F29, BP-A63): For each generated type, `dataOnly` equals the recursive rule over `childTypes`, and for each alias chain with cycles and opaque ends `unfold` terminates, stops at the opaque type, and `dataOnly` rejects it.

**Test file:** `tests/type_table_property_test.ts`

**Generator:** `tests/support/type_gen.ts`, plus a permutation and duplication of type descriptions in that file.

**Entry points:** `TypeTable` from `src/core/types.ts`; `src/core/type_ir.ts`, `src/core/type_kinds.ts`, `src/core/patterns.ts`, `src/core/referenced_ids.ts`; `fits`, `unfold`, and `dataOnly` from `src/core/validate/typing.ts`; `canonicalJson` from `src/core/content_id.ts`; `showType` from `src/core/type_show.ts`.

**Revert checks:** BP-A54: `be875ae4`, `src/core/types.ts`, R. BP-A63: `be875ae4`, `src/core/validate/typing.ts`, R.

**Depends on:** BP2-01

**Turn budget:** 55

## BP2-09: Type depth, type printing, and ids

**Rows:** IV-F31, BP-O27, IV-B18, BP-N68, BP-N69, BP-N21, BP-N22, BP-N29, IV-F17

**Laws:**

- BP2-09.L1 (IV-F31, BP-O27, IV-B18): For each wrapped form and each depth d from a literal table between 1 and 2100, the type height equals d, the checker reports `declaration/012` exactly when d is above the declared limit and never `type-mismatch/003`, the validator reports its depth diagnostic exactly when d is above `MAX_DEPTH`, and neither throws.
- BP2-09.L2 (BP-N68, BP-N69): For each generated nested pair with depth 2 to 40, the checker and the validator give the same `fits` answer, and the seed table finishes inside the one-second limit; the revert check measures the time without the memo.
- BP2-09.L3 (BP-N21, BP-N22, BP-N29): For each generated set of named types with colliding short names, each printed list qualifies each colliding id, and `showType` and `effectText` print the short source name for each reserved identity.
- BP2-09.L4 (IV-F17): For each generated module, service, and method name with `#`, `.`, `/`, and `:`, each id from `src/core/ids.ts` gives back its parts through `moduleOfId`, `nameOfId`, and `serviceOfCapability`, and each arbitrary malformed string gives the undefined result.

**Test file:** `tests/type_depth_property_test.ts`

**Generator:** `tests/support/type_gen.ts`, plus depth chains of each wrapped form.

**Entry points:** `TypeTable` from `src/core/types.ts`; `showType`, `effectText` from `src/core/type_show.ts`; `src/core/ids.ts`; `Program` from `src/core/frontend.ts`; `validateModule` from `src/core/validate/index.ts` with `forgedModule` from `tests/helpers.ts`.

**Revert checks:** BP-O27: `a6db2a36`, `src/core/types.ts`, H. BP-N68: `32bcb64d`, `src/core/types.ts`, R. BP-N69: `32bcb64d`, `src/core/validate/typing.ts`, R. BP-N21: `9174e0cf`, `src/core/type_show.ts`, R. BP-N22: `db02d030`, `src/core/type_show.ts`, R. BP-N29: `af47d134`, `src/core/ids.ts`, H.

**Depends on:** BP2-01

**Turn budget:** 55

## BP2-10: Typed programs: operators, branches, and annotations

**Rows:** BP-R01, BP-N48, IV-F49, IV-F50, IV-F51, BP-O08, BP-O22, BP-A50, BP-A53, BP-A60, BP-B33

**Laws:**

- BP2-10.L1 (BP-R01, BP-N48, IV-F49, IV-F50): For each operator and each generated operand pair over primitive, identity, closed-unit, `Duration`, `Instant`, and refined types, the checker result equals the validator result, both operand orders of a symmetric operator give the same diagnostics, and a closed-unit position never accepts an unnamed `int` in an assignment, argument, operator, or data builtin.
- BP2-10.L2 (IV-F51): For each generated pair of branch types, a swap of the `if` branches gives the same joined type text and the same diagnostics.
- BP2-10.L3 (BP-O08, BP-O22, BP-A50, BP-A53): For each generated function type F with borrow flags and each generated arrow, the binding is accepted exactly when the arrow's function type is assignable to F, the result is the same for F inline and through an alias, and inference never changes a written parameter type.
- BP2-10.L4 (BP-B33): For each generated `attempt` callback parameter type T, the checker accepts the callback exactly when `int` is assignable to T.
- BP2-10.L5 (BP-A60): For each generated alias chain over an opaque host type used as a `borrow` parameter, the checker and the validator both accept the program.

**Test file:** `tests/typed_programs_property_test.ts`

**Generator:** `typeSource` from `tests/support/type_gen.ts` in one-module program templates in the test file; `insertTrivia` from `tests/support/eff_program.ts`.

**Entry points:** `Program`, `checkProject` from `src/core/frontend.ts`; `validateRevision` from `tests/validate_helpers.ts`.

**Revert checks:** BP-R01: `d3c5cc4b`, `src/core/types.ts`, H. BP-N48: `26eed33f`, `src/core/check_builtins/data.ts`, R. BP-O08: `8a0abf29`, `src/core/check.ts`, H. BP-O22: `f0c93a7`, `src/core/check.ts`, H. BP-A50: `be875ae4`, `src/core/check_expr.ts`, R. BP-A53: `be875ae4`, `src/core/check_declarations.ts`, R. BP-A60: `be875ae4`, `src/core/validate/declaration_checks.ts`, R. BP-B33: `23f16eb3`, `src/core/check_builtins/effect.ts`, R.

**Depends on:** BP2-01, BP2-02

**Turn budget:** 60

## BP2-11: Data shapes: sealed types, unions, aliases, and patterns

**Rows:** BP-N08, BP-B31, BP-B32, BP-O06, BP-A14, BP-A62, BP-R18, BP-N50, BP-O56, IV-F34

**Laws:**

- BP2-11.L1 (BP-N08, BP-B31, BP-B32): For each generated two-module program with a foreign sealed type of record, tuple, array, or union shape, a literal at the sealed type or at a foreign sealed union member reports `sealed/001`, a literal for a local member does not, and a collection builtin from `PRELUDE` with a foreign sealed array argument reports a diagnostic where a plain array passes.
- BP2-11.L2 (BP-O06): For each generated union of records and each permutation of its members, a record literal at the union gets the same accept or reject result.
- BP2-11.L3 (BP-A14, BP-A62): For each generated alias chain of length 1 to 5 to an error type or an option type, the checker and the validator reject a record update with the error base and accept a `some` value.
- BP2-11.L4 (BP-R18, BP-N50, BP-O56): For each generated subject type (int, Duration, literal unions, and alias chains of any depth, also past the validator bound) and each literal pattern, the checker accepts the pattern exactly when the literal fits the subject, and the validator agrees.
- BP2-11.L5 (IV-F34): For each generated finite subject type (literals, booleans, `Option`, nullable unions, tagged records) and arm list, the exhaustiveness and unreachable-arm diagnostics equal an enumeration of the finite values against the first matching arm.

**Test file:** `tests/data_shapes_property_test.ts`

**Generator:** `tests/support/type_gen.ts` for subject and member types; program templates in the test file.

**Entry points:** `Program`, `checkProject`, `PRELUDE_NAMES` from `src/core/frontend.ts`; `validateRevision` from `tests/validate_helpers.ts`.

**Revert checks:** BP-N08: `e76c32e5`, `src/core/check_expr.ts`, H. BP-B31: `23f16eb3`, `src/core/check_expr.ts`, R. BP-B32: `23f16eb3`, `src/core/check_builtins/collections.ts`, R. BP-O06: `d3a1633b`, `src/core/check_expr.ts`, H. BP-A14: `4b9baec2`, `src/core/check_expr.ts` and `src/core/validate/expr.ts`, R. BP-A62: `be875ae4`, `src/core/validate/expr.ts`, R. BP-R18: `fdadb8da`, `src/core/validate/expr.ts`, H. BP-N50: `26eed33f`, `src/core/check_patterns.ts`, R. BP-O56: `cae9e605`, `src/core/lower.ts`, H.

**Depends on:** BP2-01, BP2-02

**Turn budget:** 60

## BP2-12: Recursive declarations and mode solving

**Rows:** IV-F32, IV-B24, BP-A52, IV-F35, IV-F36, IV-F60

**Laws:**

- BP2-12.L1 (IV-F32, IV-B24, BP-A52): For each generated graph of aliases, records, and tagged groups with `Option`, array, optional-field, and union members, the checker verdict equals the validator verdict and a brute-force cycle search, and a recursive tagged group is accepted exactly when each field type is data-only.
- BP2-12.L2 (IV-F35): For each generated monotone round function over a random member set, `solveModeGroup` terminates within the round cap, each round result contains the previous one, and the final result is a fixed point.
- BP2-12.L3 (IV-F36, IV-F60): For each generated recursive group of `.eff` functions and each permutation of its declarations, the solved modes and effect sets are equal, and no exported signature has a pending mode.

**Test file:** `tests/recursion_modes_property_test.ts`

**Generator:** `tests/support/type_gen.ts` for declaration graphs; `permuteDeclarations` from `tests/support/eff_program.ts`.

**Entry points:** `Program` from `src/core/frontend.ts`; `validateRevision` from `tests/validate_helpers.ts`; `solveModeGroup` from `src/core/modes.ts`.

**Revert checks:** BP-A52: `be875ae4`, `src/core/check_declarations.ts`, R.

**Depends on:** BP2-01, BP2-02

**Turn budget:** 50

## BP2-13: Refinement regions and checker-validator agreement

**Rows:** BP-A43, BP-A44, BP-A45, BP-A46, BP-B34, BP-A47, BP-B30, BP-A48, BP-N52, BP-N53, BP-N54, BP-N55, BP-N56, BP-N57, BP-N58, BP-N60, BP-A09, BP-N51

**Laws:**

- BP2-13.L1 (BP-A43, BP-A44, BP-A45, BP-A46, BP-B34): For each generated try/catch/ensure program with a refinement proved in one region (try body, a catch handler, the defect arm, `finally`, or the code after the try), the checker rejects a use in another region that has no proof of its own, and the validator gives the same result.
- BP2-13.L2 (BP-A47, BP-B30): For each generated refined expected type and each block arm or catch handler result, the checker reports `type-mismatch/003` exactly once when the predicate does not follow from the binding and no diagnostic when it does, and the validator agrees.
- BP2-13.L3 (BP-A48, BP-N52, BP-N53, BP-N54, BP-N55, BP-N56, BP-N57, BP-N58, BP-N60, BP-A09): For each generated sequence of refinement, release, reassignment, ref, schema, and positional builtin steps, each accepted program lowers to IR that `validateRevision` accepts, and the program without the one proving step is rejected by the checker.
- BP2-13.L4 (BP-N51): For each generated record field refinement, the shorthand field form and the long field form give the same diagnostics.

**Test file:** `tests/refinement_regions_property_test.ts`

**Generator:** Refinement program templates in the test file; predicates printed by `tests/support/predicate_gen.ts`; `insertTrivia` from `tests/support/eff_program.ts`.

**Entry points:** `Program` from `src/core/frontend.ts`; `validateRevision` from `tests/validate_helpers.ts`.

**Revert checks:** BP-A43, BP-A44, BP-A45, BP-A47: `be875ae4`, `src/core/check_expr.ts`, R. BP-A46: `be875ae4`, `src/core/validate/expr.ts`, R. BP-B34: `23f16eb3`, `src/core/check_expr.ts`, R (the ledger names `src/core/check_refinements.ts`, which `23f16eb3` does not touch). BP-B30: `23f16eb3`, `src/core/check_expr.ts`, R. BP-A48: `be875ae4`, `src/core/validate/refinements.ts`, R. BP-N51, BP-N53, BP-N56: `26eed33f`, `src/core/check_refinements.ts`, R. BP-N52: `26eed33f`, `src/core/validate/refinements.ts`, R. BP-N54: `26eed33f`, `src/core/validate/typing.ts`, R. BP-N55, BP-N58: `26eed33f`, `src/core/validate/families/ref.ts`, R. BP-N57: `26eed33f`, `src/core/validate/expr.ts`, R. BP-N60: `26eed33f`, `src/core/validate/families/schema.ts`, R. BP-A09: `b97d6166`, `src/core/lower.ts`, R.

**Depends on:** BP2-02, BP2-04

**Turn budget:** 60

## BP2-14: Parser recovery, nesting depth, and reserved words

**Rows:** IV-F03, IV-F05, IV-F12, IV-F07, BP-O26, IV-F08, BP-O07, IV-F11, BP-A17, BP-B37

**Laws:**

- BP2-14.L1 (IV-F03, IV-F05, IV-F12): For each token-edited, truncated, and shuffled program in `.eff` and `.effi` mode, the parser returns a tree and diagnostics without a throw, the root `hasProblem` is true exactly when a syntax diagnostic or a `Missing` node exists, and each syntax query on each node returns children in source order without a throw.
- BP2-14.L2 (IV-F07, BP-O26): For each generated module with one corrupted declaration, the later declaration subtrees equal the original subtrees, and a declaration error after a nesting-limit error is still reported.
- BP2-14.L3 (IV-F08, BP-O07): For each parenthesis, bracket, type, and chain form with a depth or length from a literal table near 512, the update does not throw, and the diagnostic codes and the node count after the group equal literal expected values for each table row.
- BP2-14.L4 (IV-F11): For each generated expression tree over binary, unary, pipe, call, and field forms, printing with the needed parentheses and parsing again gives the same tree structure.
- BP2-14.L5 (BP-A17, BP-B37): For each reserved word in `KEYWORDS` (census), a type position or a pattern name that uses it reports `syntax/007`, and a record label or a record binding label before `:` that uses it parses.

**Test file:** `tests/parser_recovery_property_test.ts`

**Generator:** `tests/support/eff_program.ts`; expression trees in the test file.

**Entry points:** `Program`, `KEYWORDS`, `lex` from `src/core/frontend.ts`; `src/core/parse.ts`; `src/core/syntax_queries.ts`.

**Revert checks:** BP-O26: `c71d41a6`, `src/core/parse.ts`, H. BP-O07: `30b175b0`, `src/core/parse.ts`, H. BP-A17: `4b9baec2`, `src/core/parse.ts`, R. BP-B37: `e5159852`, `src/core/parse.ts`, R.

**Depends on:** BP2-02

**Turn budget:** 55

## BP2-15: Layout, trivia, renames, and declaration order

**Rows:** BP-A55, BP-B39, BP-B40, BP-B41, BP-B42, BP-N38, IV-F53, IV-F54, BP-N45, BP-B43

**Laws:**

- BP2-15.L1 (BP-A55, BP-B39, BP-B40, BP-B41, BP-B42): For each generated record literal, constructor pattern, type application, `with` clause, `fails` clause, and module header with service imports after other declarations, a newline at each allowed token gap gives the parse tree shape and checked result of the one-line form, and the same newline at the top level of a type application stays an error.
- BP2-15.L2 (BP-N38): For each generated program, a comment or whitespace between any two tokens does not change the diagnostic codes, the shifted diagnostic spans, or the interface hash.
- BP2-15.L3 (IV-F53): For each generated program, a rename of each local to a fresh name does not change the diagnostic codes or the interface text.
- BP2-15.L4 (IV-F54, BP-N45): For each generated module and each permutation of its declarations, the sorted diagnostic codes and messages and the interface hash do not change.
- BP2-15.L5 (BP-B43): For each generated `using` or `finally` block that declares a name equal to a name in an enclosing or inner scope, `declaration/001` occurs exactly when the two names share a scope.

**Test file:** `tests/layout_invariance_property_test.ts`

**Generator:** `insertNewline`, `insertTrivia`, `renameLocal`, `permuteDeclarations` from `tests/support/eff_program.ts`.

**Entry points:** `Program`, `checkProject` from `src/core/frontend.ts`; the interface hash that a revision exposes from `src/core/interface.ts`.

**Revert checks:** BP-A55: `be875ae4`, `src/core/parse.ts`, R. BP-B39, BP-B40, BP-B41, BP-B42: `e5159852`, `src/core/parse.ts`, R. BP-N38: `899ce2e7`, `src/core/check_declarations.ts`, H. BP-N45: `51c5f8e7`, `src/core/type_lower.ts`, R. BP-B43: `e5159852`, `src/core/resolve.ts`, R.

**Depends on:** BP2-02

**Turn budget:** 55

## BP2-16: Checker and editor robustness on edited programs

**Rows:** BP-A56, IV-F62, IV-F16, BP-O44, BP-A58, BP-O23, BP-B36, BP-A28, IV-H39

**Laws:**

- BP2-16.L1 (BP-A56, IV-F62, IV-F16): For each seeded single-token edit, truncation, and splice of a generated project, `Program.update` and `checkProject` return diagnostics without a throw, and each diagnostic span lies within its file text.
- BP2-16.L2 (BP-O44): For each error-token count n from a literal table up to 200,000, the check returns n diagnostics without a throw.
- BP2-16.L3 (BP-A58, BP-O23, BP-B36): For each seeded edit that adds one error (an unresolved name argument to a builtin, or an error operand in an arithmetic expression), the diagnostics are exactly that error, with no follow-up `type-mismatch` and no message that contains `<error>`.
- BP2-16.L4 (BP-A28, IV-H39): For each edited program and each cursor offset, hover, signature help, inlay hints, completion, definition, and references return without a throw, and no answer text contains `<error>`.

**Test file:** `tests/edit_robustness_property_test.ts`

**Generator:** `editTokens`, `truncate`, `splice` from `tests/support/eff_program.ts`; `generateProject` seeds. BP-A56 is partly covered: `tests/acceptance_property_slow_test.ts` already runs each edit in a try block. L1 widens the edit set to truncation and splices.

**Entry points:** `Program`, `checkProject`, `sourceHoverAt`, `signatureHelpAt`, `inlayHintsAt`, `completionsAt`, `definitionAt`, `referencesAt` from `src/core/frontend.ts`.

**Revert checks:** BP-A56: `be875ae4`, `src/core/check_expr.ts` and `src/core/check_builtins/schema.ts`, R. BP-O44: `7c180741`, `src/core/analyze.ts` (also `src/core/check_project.ts` and `src/core/db.ts`), R. BP-A58: `be875ae4`, `src/core/check_builtins/data.ts`, `stream.ts`, and `scope.ts`, R. BP-O23: `900b0eda`, `src/core/check_expr.ts`, H (the ledger names `src/core/check_binary.ts`, which `900b0eda` does not touch). BP-B36: `23f16eb3`, the six `src/core/check_builtins/*.ts` files that it touches, R. BP-A28: `ddc2ff05`, `src/core/editor_signature.ts`, R.

**Depends on:** BP2-02

**Turn budget:** 55

## BP2-17: Inferred contracts

**Rows:** BP-B15, IV-F69, BP-B16, BP-B17, BP-B18, BP-B19, BP-B20, BP-A16

**Laws:**

- BP2-17.L1 (BP-B15, IV-F69): For each generated accepted program, also with optional record fields that the body reads, the program with the inferred `fails` and `with` clauses and input types written into the source checks with no diagnostic and has an equal interface hash.
- BP2-17.L2 (BP-B16, BP-B17, BP-B18, BP-B19): For each generated body over a parameter with a record binding, a spread into a typed list or record, a `??`, `try`, or `using` context, or arithmetic over unit and refined types, the inferred contract equals the inferred contract of the plain form, and both forms check alike.
- BP2-17.L3 (BP-B20): For each generated pair of demand types on one parameter, inference picks the more specific type when one is a subtype of the other, and reports `type-mismatch/014` when neither is.
- BP2-17.L4 (BP-A16): For each generated binding annotation with a `fails` and `with` set, an arrow that omits both clauses and whose body stays within that set is accepted.

**Test file:** `tests/inferred_contracts_property_test.ts`

**Generator:** Contract program templates in the test file; `typeSource` from `tests/support/type_gen.ts` for BP-B20 is optional, and the test may use a literal type table instead.

**Entry points:** `Program`, `inlayHintsAt`, `failsClauseActionsAt`, `applySourceEdits` from `src/core/frontend.ts`.

**Revert checks:** BP-B15: `e416cc1c`, `src/core/infer_contracts.ts`, R. BP-B16, BP-B17, BP-B18, BP-B19, BP-B20: `e416cc1c`, `src/core/infer_inputs.ts`, R. BP-A16: `4b9baec2`, `src/core/check_declarations.ts`, R.

**Depends on:** BP2-02

**Turn budget:** 55

## BP2-18: Input inference across call shapes

**Rows:** BP-N09, BP-N13, BP-N32, BP-N33, IV-F65, IV-F66

**Laws:**

- BP2-18.L1 (BP-N09, BP-N13): For each generated call shape of a function or an error constructor, the pipe form `x |> f(a)` and the call form `f(x, a)` infer the same input types and give the same diagnostics.
- BP2-18.L2 (BP-N32, BP-N33): For each generated callback, an annotated callback binding, a direct callback parameter, a local arrow, and a local record field infer the same input type.
- BP2-18.L3 (IV-F65, IV-F66): For each generated callback chain with omitted annotations, a permutation of the declarations gives the same inferred input types and diagnostics, and extra callers in another module do not change the interface hash of the callee.

**Test file:** `tests/input_inference_property_test.ts`

**Generator:** Call-shape templates in the test file; `permuteDeclarations` from `tests/support/eff_program.ts`.

**Entry points:** `Program`, `sourceHoverAt` from `src/core/frontend.ts`.

**Revert checks:** BP-N09: `ddae077d`, `src/core/infer_inputs.ts`, R. BP-N13: `a8d1e655`, `src/core/infer_inputs.ts`, R. BP-N32: `e5fad976`, `src/core/infer_inputs.ts`, H. BP-N33: `ec35d42f`, `src/core/infer_inputs.ts`, H.

**Depends on:** BP2-02

**Turn budget:** 45

## BP2-19: Requirement provenance and contract origins

**Rows:** BP-B21, BP-B22, BP-B23, BP-B24, BP-N36, IV-F68, BP-A59, BP-B35, IV-F67

**Laws:**

- BP2-19.L1 (BP-B22, BP-B23, BP-B24, BP-N36): For each generated value at a bounded service call, the provenance report depends only on the origin of the value: a local value or a callback result in a collection, stream, ref, or repeat builtin is reported, an input-derived or provided value is not, and a wrapper chain or composite does not change the report or the service diagnostics.
- BP2-19.L2 (BP-B21): For each generated record literal with explicit fields and spreads in any order, the origin of each field selection is the explicit field, and the bound check result equals the result of the program without the spread.
- BP2-19.L3 (IV-F68): For each generated module whose requirements stay inside its service headers, the program with the headers and the program without them give equal produced requirement sets and equal diagnostics.
- BP2-19.L4 (BP-A59, BP-B35, IV-F67): For each generated function with a missing failure or capability, each related span of the diagnostic lies on a node that adds the reported entry, the related spans are in source order, and for a builtin call with a closure argument the origin is the call node.

**Test file:** `tests/provenance_property_test.ts`

**Generator:** Provenance program templates in the test file.

**Entry points:** `Program`, `checkProject` from `src/core/frontend.ts`.

**Revert checks:** BP-B21, BP-B22, BP-B23, BP-B24: `3835b215`, `src/core/requirement_provenance.ts`, R. BP-N36: `ce537ec5`, `src/core/check_project.ts`, H. BP-A59: `be875ae4`, `src/core/contract_origins.ts`, R. BP-B35: `23f16eb3`, `src/core/contract_origins.ts`, R.

**Depends on:** BP2-02

**Turn budget:** 55

## BP2-20: Services: stages, layers, and the architecture matrix

**Rows:** BP-R12, BP-O12, BP-O35, BP-A03, BP-A04, BP-A05, BP-A01, BP-A02, IV-H74

**Laws:**

- BP2-20.L1 (BP-R12, BP-O12, BP-O35): For each stage builtin in `PRELUDE` (census) and each generated effectful left value, `x |> s(a)` and `s(x, a)` lower to IR with equal effect sets, and each accepted stage program passes `validateRevision`.
- BP2-20.L2 (BP-A03, BP-A04, BP-A05): For each generated module, a preceding `layer(...)` call does not change the checker result of a later expression, a `layer` for a service with a `borrow` parameter is rejected by the checker and the validator, and an accepted `layer` program has no `Scope` requirement and validates.
- BP2-20.L3 (BP-A01, BP-A02, IV-H74): For each generated accepted program with services, two values that share a mutable capability with different access severities are coupled unless one access set is a strict subset of the other, a pair where one value calls the other transitively is never coupled, and two renders and a shuffled module order give the same matrix text.

**Test file:** `tests/services_property_test.ts`

**Generator:** Service program templates in the test file; `permuteDeclarations` from `tests/support/eff_program.ts`.

**Entry points:** `Program`, `serializeModule`, `analyzeArchitectureMatrix`, `formatArchitectureMatrix`, `PRELUDE_NAMES` from `src/core/frontend.ts`; `validateRevision` from `tests/validate_helpers.ts`.

**Revert checks:** BP-R12, BP-O12: `ee77782d`, `src/core/lower.ts`, H. BP-O35: commit unknown, `src/core/lower.ts`, H. BP-A03: `b97d6166`, `src/core/check_expr.ts`, R. BP-A04, BP-A05: `b97d6166`, `src/core/check_builtins/layer.ts` and `src/core/validate/families/layer.ts`, R. BP-A01, BP-A02: `b97d6166`, `src/core/architecture_matrix.ts`, R.

**Depends on:** BP2-02

**Turn budget:** 55

## BP2-21: Builtin callbacks and sinks

**Rows:** BP-A08, BP-A57, BP-A51, BP-N11, BP-R05

**Laws:**

- BP2-21.L1 (BP-A08, BP-A57): For each generated `retry` with option callbacks that fail, need services, or call a service method, the program is accepted exactly when each called method is readonly or idempotent, and the result effects include each callback failure and requirement.
- BP2-21.L2 (BP-A51): For each generated `all` over an array, tuple, or record, also an empty one, the result is effect-only, and the checker, the lowering, and the validator agree.
- BP2-21.L3 (BP-N11): For each generated scoped handle in a record, the long field form and the shorthand field form give the same escape diagnostic.
- BP2-21.L4 (BP-R05): For each of the four stream builtins and each generated sink argument built from parentheses, blocks, `if`, and `match` over `takeSink` calls and named sinks, the program checks with no diagnostic.

**Test file:** `tests/builtin_callbacks_property_test.ts`

**Generator:** Builtin call templates in the test file.

**Entry points:** `Program` from `src/core/frontend.ts`; `validateRevision` from `tests/validate_helpers.ts`.

**Revert checks:** BP-A08: `b97d6166`, `src/core/check_builtins/effect.ts`, R. BP-A57: `be875ae4`, `src/core/check_builtins/effect.ts`, R. BP-A51: `be875ae4`, `src/core/check_builtins/collections.ts`, R. BP-N11: `d866db43`, `src/core/check_builtins/scope.ts`, R. BP-R05: `730977c9`, `src/core/check_expr.ts`, H.

**Depends on:** BP2-02

**Turn budget:** 45

## BP2-22: Editor hints and contract actions

**Rows:** BP-R07, BP-N31, IV-H33, BP-A27, BP-N30, IV-H29, IV-H32, IV-H30, IV-H31

**Laws:**

- BP2-22.L1 (BP-R07, BP-N31, IV-H33): For each generated program with injected unknown names or other diagnostics, inlay hints and contract or fails actions occur only in functions whose span holds no project diagnostic.
- BP2-22.L2 (BP-A27, BP-N30, IV-H29, IV-H32): For each generated function with a missing or incomplete `fails` or `with` clause and generated whitespace before `=>`, each offered action gives text that parses and checks without the missing-clause diagnostic, and the clause failure set equals the inferred set.
- BP2-22.L3 (IV-H30, IV-H31): After the actions apply, a second query offers no action, and the CLI fix loop on a generated multi-module program with closed callers ends and a second run changes no file.

**Test file:** `tests/editor_actions_property_test.ts`

**Generator:** Function templates in the test file; `insertTrivia` from `tests/support/eff_program.ts`.

**Entry points:** `Program`, `inlayHintsAt`, `contractActionsAt`, `failsClauseActionsAt`, `applySourceEdits` from `src/core/frontend.ts`; `main` from `src/cli/main.ts` with `memoryIo` from `src/host/memory_io.ts`.

**Revert checks:** BP-R07, BP-N31: `857ed211`, `src/core/editor_hints.ts`, R. BP-A27: `ddc2ff05`, `src/core/editor_actions.ts`, R. BP-N30: `f522d57f`, `src/core/editor_actions.ts`, H.

**Depends on:** BP2-02

**Turn budget:** 55

## BP2-23: Rename and the editor index

**Rows:** IV-H25, IV-H26, IV-H27, IV-H28, IV-H34, IV-H35

**Laws:**

- BP2-23.L1 (IV-H25): For each generated text and set of non-overlapping edits, `applySourceEdits` gives the same result for each order of the edits.
- BP2-23.L2 (IV-H26, IV-H27, IV-H28): For each generated program, occurrence, and fresh legal name, the `renameAt` edits give a program with no new diagnostic, with lowered IR equal to the original up to the name, and a rename back gives the original text.
- BP2-23.L3 (IV-H34, IV-H35): For each generated program and each path, `byPath` is sorted by offset with spans inside the file, and each occurrence of the reference index is in the definition index and back.

**Test file:** `tests/rename_property_test.ts`

**Generator:** `tests/support/eff_program.ts` and `generateProject` seeds.

**Entry points:** `applySourceEdits`, `renameAt`, `prepareRenameAt`, `occurrenceAt`, `referencesAt`, `definitionAt`, `serializeModule` from `src/core/frontend.ts`; `byPath` from `src/core/editor_index.ts`.

**Revert checks:** none (IV rows only).

**Depends on:** BP2-02

**Turn budget:** 45

## BP2-24: Semantic tokens and completion

**Rows:** IV-H36, IV-H37, BP-A23, BP-B01, IV-H38, BP-B13, BP-B14, BP-A18, BP-A34

**Laws:**

- BP2-24.L1 (IV-H36, IV-H37, BP-A23, BP-B01): For each generated program with random token deletions and LF, CR, and CRLF line ends, `semanticClassifications` is sorted with no overlap, and the LSP encoding decodes to the same tokens, each range in one line and covering exactly the non-break characters of its span.
- BP2-24.L2 (IV-H38, BP-B13, BP-B14): For each generated program and cursor offset, the completion list is sorted, unique, and filtered by the prefix, empty in trivia and inside a string token (strictly inside a closed string, or at the end of an unterminated one), and has no field names after the `:` of a record binding.
- BP2-24.L3 (BP-A18, BP-A34): For each token kind (census), the editor class equals the class of `playground/src/highlight.ts`, and for each name in `BUILTIN_TYPE_NAMES` (census) the builtin-types rule of `editors/vscode/syntaxes/effektive.tmLanguage.json` matches the name.

**Test file:** `tests/semantic_tokens_property_test.ts`

**Generator:** `editTokens` from `tests/support/eff_program.ts`, with line-end rewriting in the test file.

**Entry points:** `semanticClassifications`, `completionsAt`, `TokenKind`, `BUILTIN_TYPE_NAMES` from `src/core/frontend.ts`; the semantic token encoder of `src/lsp/features.ts`; `playground/src/highlight.ts`.

**Revert checks:** BP-A23: `ddc2ff05`, `src/lsp/features.ts`, R. BP-B01: `330671ba`, `src/lsp/features.ts`, R. BP-B13, BP-B14: `330671ba`, `src/core/editor_completion.ts`, R. BP-A18: `4b9baec2`, `src/core/lex.ts`, R. BP-A34: `ddc2ff05`, `editors/vscode/syntaxes/effektive.tmLanguage.json`, R.

**Depends on:** BP2-02

**Turn budget:** 55

## BP2-25: Positions and text offsets

**Rows:** IV-F13, IV-B31, IV-H40, IV-H42, IV-H71, IV-H41, IV-F14, IV-H43, IV-H44

**Laws:**

- BP2-25.L1 (IV-F13, IV-B31, IV-H40, IV-H42, IV-H71): For each generated text with LF, CRLF, CR, astral characters, and surrogate pairs, each offset maps to a position and back to the same offset through `positionOf`, the emit span helpers, the LSP position helpers, and the CLI format helpers, and `lineIndexOf` puts each offset between two line starts.
- BP2-25.L2 (IV-H41): For each generated text and out-of-range position, the LSP offset is inside the text and does not decrease when the position increases.
- BP2-25.L3 (IV-F14): For each generated span triple, `compareSpans` is antisymmetric, transitive, and orders by start and then by end.
- BP2-25.L4 (IV-H43): For each generated text and sequence of content changes, `applyContentChanges` gives the text of an offset-based model.
- BP2-25.L5 (IV-H44): For each generated absolute path with special characters on the POSIX and Windows platforms, `uriToPath(pathToUri(p))` equals p.

**Test file:** `tests/positions_property_test.ts`

**Generator:** Texts and paths from `tests/support/random_values.ts`.

**Entry points:** `lineStarts`, `lineIndexOf`, `positionOf` from `src/core/frontend.ts`; `offsetOfGenerated` from `src/core/typescript.ts`; `compareSpans` from `src/core/source.ts`; `applyContentChanges`, `uriToPath`, `pathToUri` from `src/lsp/positions.ts`; `src/cli/format.ts`.

**Revert checks:** none (IV rows only).

**Depends on:** BP2-03

**Turn budget:** 45

## BP2-26: Graphs, canonical JSON, and digests

**Rows:** IV-H12, IV-H13, IV-F39, IV-B09, IV-B10, IV-B13

**Laws:**

- BP2-26.L1 (IV-H12, IV-H13): For each generated digraph, `stronglyConnectedComponents` partitions the nodes in reverse topological order of the condensation, two nodes share a component exactly when each reaches the other, and `isCycle` equals a reachability search.
- BP2-26.L2 (IV-F39): For each generated reference graph and each permutation of its node order, `checkInitialization` reports a cycle exactly when a brute-force reachability test finds one.
- BP2-26.L3 (IV-B09, IV-B10): For each generated JSON value rebuilt with shuffled keys and extra `undefined` keys, `canonicalJson` gives equal text, both printers parse back to the cleaned input, and the indented text without whitespace outside strings equals the compact text.
- BP2-26.L4 (IV-B13): For each generated string with a length near 55, 56, or 64 bytes and with non-ASCII text, `sha256Hex` equals the hex of `crypto.subtle.digest("SHA-256")`.

**Test file:** `tests/graphs_digests_property_test.ts`

**Generator:** Digraphs and JSON values from `tests/support/random_values.ts`.

**Entry points:** `sha256Hex` from `src/core/frontend.ts`; `stronglyConnectedComponents`, `isCycle` from `src/core/graph.ts`; `checkInitialization`, `referenceEdges` from `src/core/initialization.ts`; `canonicalJson`, `canonicalJsonIndented` from `src/core/content_id.ts`.

**Revert checks:** none (IV rows only).

**Depends on:** BP2-03

**Turn budget:** 40

## BP2-27: Lowering, serialization, and emit determinism

**Rows:** IV-B01, IV-B11, IV-B05, IV-H76, IV-B06, IV-B12, IV-B07, IV-B08, IV-F61

**Laws:**

- BP2-27.L1 (IV-B01, IV-B11): For each generated accepted program, two lowerings give equal `serializeModule` text, a serialize, parse, and serialize cycle gives equal text, and the parsed value passes `validateModule`.
- BP2-27.L2 (IV-B05, IV-H76): For each generated program, a fresh emit, a second fresh emit, a warm `TypeScriptOutputs` cache, and a program reached through a revision sequence give equal emitted text.
- BP2-27.L3 (IV-B06, IV-B12): For each generated program with its builtin calls in a permuted order, the instance ids and the set of helper declarations equal those of the original, and generated function types get equal ids exactly when their canonical texts are equal.
- BP2-27.L4 (IV-B07, IV-B08): For each lowered IR, each set key holds a strictly increasing list, and a shuffled, duplicated, or `NaN` set gives an error with the exact path of that set.
- BP2-27.L5 (IV-F61): For each generated program, the count of expression nodes equals the count of table facts, and each accepted module lowers.

**Test file:** `tests/emit_determinism_property_test.ts`

**Generator:** `tests/support/eff_program.ts`, `tests/support/revisions.ts`, and `generateProject` seeds.

**Entry points:** `Program`, `lowerModule`, `serializeModule` from `src/core/frontend.ts`; `TypeScriptOutputs` from `src/core/typescript.ts`; `validateModule` from `src/core/validate/index.ts`; `src/core/serialize.ts`; `src/core/tables.ts`.

**Revert checks:** none (IV rows only).

**Depends on:** BP2-02, BP2-06

**Turn budget:** 55

## BP2-28: Validator robustness on forged IR

**Rows:** IV-B15, IV-B16, BP-O29, IV-B17, IV-B21, IV-B43, IV-B22

**Laws:**

- BP2-28.L1 (IV-B15): For each lowered IR of a generated program with one generated annotation mutation, `validateModule` returns a nonempty list.
- BP2-28.L2 (IV-B16, BP-O29): For each lowered IR with generated deletions, null values, and wrong-kind nodes at random paths, `validateModule` returns an array of diagnostics and does not throw.
- BP2-28.L3 (IV-B17): For a forged IR with two defects, the result is one list, and the same IR with swapped declarations gives the same sorted list after the path rename.
- BP2-28.L4 (IV-B21, IV-B43): Each span of each lowered IR lies within the source text, and the failure and requirement unions of each emitted function header equal the IR sets.
- BP2-28.L5 (IV-B22): For each generated two-module project, validation is clean, and a change of one exported type in the producer only, with the old consumer IR kept, gives a diagnostic.

**Test file:** `tests/validator_robustness_property_test.ts`

**Generator:** IR mutations in the test file; `forgedModule` from `tests/helpers.ts`; `generateProject` seeds.

**Entry points:** `validateModule` from `src/core/validate/index.ts`; `validateProject` from `src/core/validate_project.ts`; `Program`, `lowerModule` from `src/core/frontend.ts`; `TypeScriptOutputs` from `src/core/typescript.ts`.

**Revert checks:** BP-O29: `fa0757b2`, `src/core/validate/index.ts`, H (the ledger names `src/core/validate/report.ts`, which `fa0757b2` does not touch).

**Depends on:** BP2-02

**Turn budget:** 50

## BP2-29: Span tables, source maps, and tool output

**Rows:** IV-B29, IV-B30, BP-N42, IV-B32, BP-N26, BP-N27, IV-B33, IV-B34, BP-N44, BP-N76

**Laws:**

- BP2-29.L1 (IV-B29, IV-B30, BP-N42): For each generated program and nesting depth, `buildSpanTable` equals a brute-force containment search, `recordAtOffset` at each offset equals a linear scan for the shortest containing record, and no lookup throws.
- BP2-29.L2 (IV-B32, BP-N26, BP-N27): For each generated safe integer with a bias toward powers of two and both signs, `decodeVlqList(encodeVlq(n))` gives `[n]`, an overlong input gives a tagged error, and each generated delta sequence gives safe accumulated positions or a tagged error.
- BP2-29.L3 (IV-B33, IV-B34): For each generated program, the decoded source map at each generated offset equals `mapOffset`, and the decoded segments have the three properties that `src/core/emit/sourcemap.ts:11` states.
- BP2-29.L4 (BP-N44, BP-N76): For each generated `deno check` output from a literal line grammar, `parseDenoCheck` gives the records of a regular-expression model.

**Test file:** `tests/source_maps_property_test.ts`

**Generator:** Integers from `tests/support/random_values.ts`; programs from `tests/support/eff_program.ts`; tool output lines in the test file.

**Entry points:** `buildSpanTable`, `recordAtOffset`, `mapOffset`, `encodeVlq`, `buildSourceMap`, `parseDenoCheck`, `TypeScriptOutputs` from `src/core/typescript.ts`; `decodeVlqList`, `decodeMappings` from `tests/support/source_map_decoder.ts`.

**Revert checks:** BP-N42: `76d63bfe`, `src/core/emit/spans.ts`, R. BP-N26: `a1e3ac13`, `src/core/emit/sourcemap.ts`, H. BP-N27: `c0f0b414`, `src/core/emit/sourcemap.ts`, H. BP-N44: `76d63bfe`, `src/core/emit/tsc.ts`, R. BP-N76: `b1948185`, `src/core/emit/tsc.ts`, R.

**Depends on:** BP2-02, BP2-03

**Turn budget:** 50

## BP2-30: Emitted runtime helpers

**Rows:** BP-B28, BP-B29, IV-B36, IV-B40, IV-F52, IV-B37, IV-B38, BP-N70, BP-O50

**Laws:**

- BP2-30.L1 (BP-B28, BP-B29, IV-B36, IV-B40, IV-F52): For each generated `int` and `Duration` operand pair near the safe limits, the emitted arithmetic, division, remainder, and rounding results equal a `BigInt` model (truncated division, rounding as `sign * floor(abs + 0.5)`), a zero divisor throws "division by zero", an out-of-range result throws, and no result is `-0`.
- BP2-30.L2 (IV-B37, IV-B38, BP-N70): For each generated array with `null` elements, `NaN` values, and `string` keys, and each index (also negative and non-integer), the emitted index helper follows the rule at `src/core/emit/helper_declarations.ts:64`, the sort is ordered and stable, and a recording key function runs once for each element.
- BP2-30.L3 (BP-O50): For each generated host data value, the checked boundary accepts exactly the values that `Schema.is` accepts, and throws a `TypeError` that names the method for the rest.

**Test file:** `tests/runtime_helpers_property_slow_test.ts`

**Generator:** Numbers and arrays from `tests/support/random_values.ts`. One program and one subprocess for each seed, with `buildMain` from `tests/emit_slow_helpers.ts` and `runScript` from `tests/process_helpers.ts`, as in `tests/sort_property_slow_test.ts`.

**Entry points:** The compiler through `buildMain`; the emitted helpers run in the subprocess.

**Revert checks:** BP-B28: `b5a4ddfa`, `src/core/emit/expr.ts`, R. BP-B29: `b5a4ddfa`, `src/core/emit/helper_declarations.ts`, R. BP-N70: `32bcb64d`, `src/core/emit/helper_declarations.ts`, R. BP-O50: `29fc5141`, `src/core/emit/decls.ts`, `emit.ts`, `scope.ts`, and `types.ts`, H (the ledger names `src/core/emit/helper_declarations.ts`, which `29fc5141` does not touch).

**Depends on:** BP2-03

**Turn budget:** 55

## BP2-31: Emitted record fields and host payloads

**Rows:** BP-R08, BP-O02, BP-O03, BP-B27, BP-A12, BP-A40

**Laws:**

- BP2-31.L1 (BP-R08, BP-O02, BP-O03, BP-B27): For each generated record type with field names from `Object.prototype` and the inherited-property set, emitted construction, read, update, schema roundtrip, and checked entry keep each own field and its presence, accept exactly the inputs of the declared type, and never read an undeclared or accessor property of a host value.
- BP2-31.L2 (BP-A12): For each generated union of records and tagged data, the emitted `$fields` adapter selects the declared branch for each generated member value.
- BP2-31.L3 (BP-A40): For each generated host provider result type that mixes tagged data with time values, the emitted module checks the payload and rejects a generated wrong value at run time.

**Test file:** `tests/emitted_fields_property_slow_test.ts`

**Generator:** Field names and values from `tests/support/random_values.ts`; host provider files in the form of `store-live.ts` from `tests/support/generate.ts`.

**Entry points:** `compileStrictTarget` from `tests/target_helpers.ts`.

**Revert checks:** BP-R08: `ebfee1fa`, `src/core/emit/fields.ts`, H. BP-O02: `ebfee1fa`, `src/core/emit/decls.ts`, H. BP-O03: commit unknown, `src/core/emit/fields.ts`, H. BP-B27: `b5a4ddfa`, `src/core/emit/decls.ts`, R. BP-A12: `b97d6166`, `src/core/emit/fields.ts`, R. BP-A40: `75616e46`, `src/core/emit/decls.ts`, R.

**Depends on:** BP2-03

**Turn budget:** 50

## BP2-32: Run-time semantics of emitted programs

**Rows:** BP-A10, BP-O40, IV-F48, BP-A41, IV-F64, BP-B26, BP-N02

**Laws:**

- BP2-32.L1 (BP-A10, BP-O40, IV-F48): For each generated refined type (also recursive, and also a record reached through a union) and each generated value, the emitted decoder accepts the value exactly when the predicate holds, and each value that an accepted program returns at a refined type satisfies the predicate.
- BP2-32.L2 (BP-A41): For each generated nullable union and runtime value, also `undefined`, the emitted coalesce returns the result of the source `match` model.
- BP2-32.L3 (IV-F64): For each generated program with `fail`, `try`, `catch`, and calls, each `_tag` that a run with random inputs raises is in the inferred failure set.
- BP2-32.L4 (BP-B26, BP-N02): Through a recording host service, the run trace of each generated fold lists `xs`, then `init`, then `step`, and a factory expression that the source writes once is recorded once.

**Test file:** `tests/runtime_semantics_property_slow_test.ts`

**Generator:** Predicates from `tests/support/predicate_gen.ts`; values from `tests/support/random_values.ts`; program templates in the test file.

**Entry points:** `compileAndRun`, `compileStrictTarget` from `tests/target_helpers.ts`.

**Revert checks:** BP-A10: `b97d6166`, `src/core/emit/decls.ts`, R. BP-O40: `4c8ced84`, `src/core/check_expr.ts`, H. BP-A41: `75616e46`, `src/core/emit/expr.ts`, R. BP-B26: `b5a4ddfa`, `src/core/emit/expr.ts`, R. BP-N02: `bee453a9`, `src/core/emit/expr.ts`, H.

**Depends on:** BP2-02, BP2-03, BP2-04

**Turn budget:** 55

## BP2-33: Strict target: result and callback shapes

**Rows:** BP-R10, BP-O37, BP-A11, BP-A39, BP-N01, BP-N61, BP-O24, IV-B42, BP-A15, BP-B25, BP-N03, BP-N04

**Laws:**

- BP2-33.L1 (BP-R10, BP-O37, BP-A11, BP-A39, BP-N01, BP-N61, BP-O24, IV-B42): For each accepted generated program with a literal result through `match`, a block, `Effect.succeed`, or `Effect.gen`, a try/catch/ensure handler result at an effect or literal type, or a pure function or job at an effect-function slot of a record, update, collection callback, or effect builtin, the emitted project passes one batched strict target check.
- BP2-33.L2 (BP-A15, BP-B25): Each program of L1 with a match over a union-typed constant, or with a pure or effectful function at a stream or callback position, runs to the value of the source model.
- BP2-33.L3 (BP-N03, BP-N04): For each builtin operand position (census of `PRELUDE`) and each generated effectful operand, the program passes the strict check and runs to the value of its bind-first form.

**Test file:** `tests/strict_shapes_property_slow_test.ts`

**Generator:** Shape templates in the test file; many programs as modules of one project, so that one `deno check` run covers a seed.

**Entry points:** `compileStrictTarget`, `runStrictTarget` from `tests/target_helpers.ts`; `Program` from `src/core/frontend.ts`; `emitProject` from `src/core/typescript.ts`.

**Revert checks:** BP-R10, BP-O37: `dd4966b9`, `src/core/emit/expr.ts`, H. BP-A11: `b97d6166`, `src/core/emit/expr.ts`, R. BP-A39: `75616e46`, `src/core/emit/expr.ts`, R. BP-N01: `712efa23`, `src/core/emit/expr.ts`, H. BP-N61: `26eed33f`, `src/core/lower.ts`, R. BP-O24: `42664745`, `src/core/emit/expr.ts`, H. BP-A15: `4b9baec2`, `src/core/emit/expr.ts`, R. BP-B25: `b5a4ddfa`, `src/core/emit/expr.ts` and `src/core/emit/families/stream.ts`, R. BP-N03: `840a01d0`, `src/core/emit/families/effect.ts`, R. BP-N04: `ada94f4b`, `src/core/emit/families/effect.ts`, R.

**Depends on:** BP2-02

**Turn budget:** 60

## BP2-34: Strict target: type shapes and names

**Rows:** BP-N06, BP-N07, BP-O36, BP-O15, BP-B38, BP-O25, BP-N23, BP-O21, IV-B47, BP-A42, BP-N05, IV-B41

**Laws:**

- BP2-34.L1 (BP-N06, BP-N07, BP-O36, BP-O15): For each accepted generated program with generated parameter counts and result types, comparisons of literal and constant operands, nested `Option`, tuple, array, and literal-field payloads, and exported declarations that reach other type names, the emitted project passes the strict check, and each type name that an exported declaration reaches is exported.
- BP2-34.L2 (BP-B38, BP-O25, BP-N23, BP-O21, IV-B47): For each name from literal tables of TypeScript reserved and type-position words, JavaScript globals, generated-name forms such as `$int` and `$p1`, `Effect`, `Math`, and long names, a program that uses the name for a type, binding, or local is rejected with a declaration diagnostic or builds, passes the strict check with no duplicate top-level binding, and runs to the result of the program with a plain name.
- BP2-34.L3 (BP-A42): For each generated program, the emitted `$fields` helper bodies are pairwise distinct, and the module passes `deno fmt --check` and the strict check.
- BP2-34.L4 (BP-N05): For each generated file name that `check` accepts, `build --tsc` also passes.
- BP2-34.L5 (IV-B41): For each generated program, the TypeScript compiler API (`npm:typescript` from `deno.json`) finds no `any` keyword type node in the emitted text.

**Test file:** `tests/strict_names_property_slow_test.ts`

**Generator:** Name tables and shape templates in the test file; the batched check of BP2-33.

**Entry points:** `compileStrictTarget`, `runStrictTarget` from `tests/target_helpers.ts`; `main` from `src/cli/main.ts` for L4.

**Revert checks:** BP-N06: `eb8c9bfa`, `src/core/emit/types.ts`, R. BP-N07: `3d1f53a4`, `src/core/emit/expr.ts`, H. BP-O36: commit unknown, `src/core/emit/expr.ts`, H. BP-O15: `5da2bbfb`, `src/core/emit/decls.ts`, H. BP-B38: `e5159852`, `src/core/resolve.ts`, R. BP-O25: `8e64f9fd`, `src/core/resolve.ts`, H. BP-N23: `cc531c0c`, `src/core/resolve.ts`, H. BP-O21: `7042b15`, `src/core/lower.ts`, H. BP-A42: `75616e46`, `src/core/emit/fields.ts` and `src/core/emit/module_state.ts`, R. BP-N05: `bbfda0c6`, `src/host/deno_io.ts`, R.

**Depends on:** BP2-02, BP2-33

**Turn budget:** 60

## BP2-35: Emitted layout: deno fmt fixed point and locality

**Rows:** BP-R09, BP-O32, BP-O33, BP-O34, BP-N15, BP-N16, BP-N17, BP-N67, IV-B27, BP-R15, IV-B28, IV-B44

**Laws:**

- BP2-35.L1 (BP-R09, BP-O32, BP-O33, BP-O34, BP-N15, BP-N16, BP-N17, BP-N67, IV-B27): For each accepted generated program with identifier lengths 30 to 110 in each syntactic position, long strings, long closure chains in call arguments, long pipeline temporaries, and `$fields` helpers, `deno fmt` in a scratch directory leaves the emitted text unchanged, and the source mappings stay valid.
- BP2-35.L2 (BP-R15): For each generated program, an added unrelated declaration does not change the emitted text of each earlier declaration.
- BP2-35.L3 (IV-B28): For each generated document tree rendered at a generated width, each line fits the width unless it holds an unbreakable text, and a tree with no hard line whose total width fits renders on one line.
- BP2-35.L4 (IV-B44): For each function declaration of a generated program, the one-line header text equals the emitted header with whitespace collapsed.
- BP2-35.L5 (finding F32): For each of six generated projects, `deno fmt` leaves the text of each emitted module unchanged.

**Test file:** `tests/emit_layout_property_slow_test.ts` for L1, and `tests/emit_layout_property_test.ts` for L2 to L4.

**Generator:** Identifier and string lengths in the test files; document trees built with `group`, `indent`, `join`, and `fill` from `src/core/emit/doc.ts`.

**Entry points:** `TypeScriptOutputs`, `emitProject` from `src/core/typescript.ts`; `render` from `src/core/emit/doc.ts`.

**Revert checks:** BP-R09: `2e53f66a`, `src/core/emit/fields.ts` and `src/core/emit/decls.ts`, R (the ledger names `src/core/emit/doc.ts`, which `2e53f66a` does not touch). BP-O32: `a691b71f`, `src/core/emit/expr.ts`, H. BP-O33: `d4c9b12`, `src/core/emit/doc.ts`, H. BP-O34: `3ab51c6a`, `src/core/emit/doc.ts`, H. BP-N15: `5a6879c3`, `src/core/emit/expr.ts`, H. BP-N16: `9c9bfed4`, `src/core/emit/expr.ts`, H. BP-N17: commit unknown, `src/core/emit/types.ts`, H. BP-N67: `2e53f66a`, `src/core/emit/fields.ts`, R. BP-R15: `0c7673b1` (probable), `src/core/emit/expr.ts`, H.

**Depends on:** BP2-02

**Turn budget:** 60

## BP2-36: Revision reuse and query counts

**Rows:** IV-H02, IV-H03, IV-H04, IV-H11, IV-H07, IV-H08

**Laws:**

- BP2-36.L1 (IV-H02, IV-H03): For each generated revision sequence, a repeat of each change set gives equal query counts after the repeat, and a body-only edit puts only the edited module in `rechecked`.
- BP2-36.L2 (IV-H04, IV-H11): For each generated revision pair, each module that is not in `rechecked` keeps the object identity of its result, and `interfaceChanged` equals a direct comparison of the interface hashes.
- BP2-36.L3 (IV-H07, IV-H08): For each generated configuration pair that differs in one field, the configuration keys differ, and for each generated pair of file maps, `set` and `remove` applied to `known` give `wanted`.

**Test file:** `tests/revision_reuse_property_test.ts`

**Generator:** `tests/support/revisions.ts`.

**Entry points:** `Program`, `Revision`, `revisionDelta`, `diffFiles` from `src/core/frontend.ts`; the key function of `src/core/project_config.ts`.

**Revert checks:** none (IV rows only).

**Depends on:** BP2-06

**Turn budget:** 40

## BP2-37: Host containment and watch paths

**Rows:** BP-N28, BP-N37, BP-A35, BP-O30, BP-N24, BP-A30, IV-H67, BP-A31

**Laws:**

- BP2-37.L1 (BP-N28, BP-N37, BP-A35, BP-O30): For each generated path pair under POSIX and Windows rules, workspace containment, LSP project discovery for a document URI, and `unsafeLocation` equal a segment-wise containment model, and an output location is unsafe exactly when it contains the root or lies inside the root outside `playground/dist`.
- BP2-37.L2 (BP-N24, BP-O30): For each generated symlink layout in a temporary directory, the playground cleanup never deletes a path inside the repository or its parents, and the output directory is never a link alias of a source directory.
- BP2-37.L3 (BP-A30, IV-H67): For each generated root and absolute path set with `/` or `\` separators, `relativeWatchPaths` returns the root-relative `/` paths of the model for the workspace and target files under the root.
- BP2-37.L4 (BP-A31): For each generated project file path, `isTargetPath` and `isWorkspaceInput` are never both true.

**Test file:** `tests/containment_property_test.ts`

**Generator:** Paths and link layouts from `tests/support/file_trees.ts`.

**Entry points:** `containedProjectPath`, `isTargetPath`, `isWorkspaceInput` from `src/host/workspace.ts`; `relativeWatchPaths` from `src/host/deno_io.ts`; `isUnderRoot`, `canonicalUri` from `src/lsp/projects.ts`; `unsafeLocation`, `isUnsafe` from `playground/build.ts`.

**Revert checks:** BP-N28: `52c9a242`, `src/host/workspace.ts`, R. BP-N37: `59a26c59`, `src/lsp/projects.ts`, H. BP-A35: `ddc2ff05`, `playground/build.ts`, R. BP-O30: `73e310a1`, `playground/build.ts`, H. BP-N24: `417e9936`, `playground/build.ts`, R. BP-A30: `ddc2ff05`, `src/host/deno_io.ts`, R. BP-A31: `ddc2ff05`, `src/host/workspace.ts`, R.

**Depends on:** BP2-05

**Turn budget:** 50

## BP2-38: Workspace reading

**Rows:** BP-O09, BP-N73, IV-H65, BP-N14, IV-F55, IV-H64, BP-N25, BP-N35

**Laws:**

- BP2-38.L1 (BP-O09, BP-N73, IV-H65): For each generated tree with directory links and each shuffle of its listings, `readWorkspace` terminates and returns the same map, with each real file under the root once.
- BP2-38.L2 (BP-N14): For each generated byte sequence, a read of invalid UTF-8 gives the read error, and a valid sequence with a BOM keeps its text.
- BP2-38.L3 (IV-F55): For each generated file listing order and a second run in a new type table, the check results are equal.
- BP2-38.L4 (IV-H64, BP-N25, BP-N35): For each generated module name with `..`, links, and absolute parts, no write leaves the project root, and for each generated failure position in an inspection sequence the generated outputs do not change.

**Test file:** `tests/workspace_property_test.ts`

**Generator:** Trees, link layouts, and failing paths from `tests/support/file_trees.ts`; byte sequences from `tests/support/random_values.ts`.

**Entry points:** `readWorkspace`, `realPath`, `containedProjectPath` from `src/host/workspace.ts`; `writeGenerated` from `src/host/outputs.ts`; the Deno file system of `src/host/deno_io.ts` for L2.

**Revert checks:** BP-O09: `f39d15b5`, `src/host/workspace.ts`, H. BP-N73: `b1948185`, `src/host/workspace.ts`, R. BP-N14: `277fe309`, `src/host/deno_io.ts`, R. BP-N25: `a5deeb69`, `src/host/outputs.ts`, H. BP-N35: `c0a5e1a2`, `src/host/workspace.ts`, R.

**Depends on:** BP2-05

**Turn budget:** 50

## BP2-39: Write plans and output ownership

**Rows:** BP-O10, IV-H58, IV-H59, IV-H60, IV-H61, IV-H62, IV-H63, BP-O52

**Laws:**

- BP2-39.L1 (BP-O10, IV-H58, IV-H59): For each generated import graph with errors in a random subset and random held modules, `planWrites` writes exactly the brute-force greatest fixpoint of modules whose imports are all written, and the plan partitions `moduleNames()`.
- BP2-39.L2 (IV-H60): For each generated project on the memory file system, a second `writeGenerated` writes nothing.
- BP2-39.L3 (IV-H61, IV-H62): For each generated pre-existing file with a random first line, a file without the generated header keeps its bytes and is never removed, and a failed map write keeps the `.ts` file.
- BP2-39.L4 (IV-H63, BP-O52): For each generated removal failure on the failing file system double, the failed names appear in `modules`, and no owned file is left without its ownership header.

**Test file:** `tests/output_ownership_property_test.ts`

**Generator:** Import graphs and the failing double from `tests/support/file_trees.ts`.

**Entry points:** `planWrites`, `writeGenerated`, `removeStaleOutputs` from `src/host/outputs.ts`; `runSaveRound` from `src/host/save_round.ts`; `Program` from `src/core/frontend.ts`.

**Revert checks:** BP-O10: `b25405ed`, `src/cli/build.ts`, H (the ledger names `src/host/outputs.ts`, which `b25405ed` does not touch). BP-O52: `e5f607b8`, `src/host/outputs.ts`, H (the ledger names `src/host/save_round.ts`, which `e5f607b8` does not touch).

**Depends on:** BP2-05

**Turn budget:** 50

## BP2-40: Save rounds, CLI sessions, and host I/O

**Rows:** BP-O11, BP-N71, IV-H57, IV-H56, IV-H69, BP-O04, BP-N75, BP-N18, IV-H66, BP-A29

**Laws:**

- BP2-40.L1 (BP-O11, BP-N71, IV-H57): For each generated sequence of module adds, removals, and renames on the memory file system, the files after the save rounds equal the files of a one-shot build of the final tree, and hand-written files stay.
- BP2-40.L2 (IV-H56): For each generated file tree with nested configs, `ownedByRoot` equals a direct ancestor search.
- BP2-40.L3 (IV-H69, BP-O04): For each generated file-tree sequence, each `Session` revision and each watch diagnostic list after host-file edits equal those of a fresh program on the same files.
- BP2-40.L4 (BP-N75, BP-N18): For each generated tree with zero owned modules, `build --tsc` exits 0, and for each generated diagnostic count, `build` prints each diagnostic and exits 1.
- BP2-40.L5 (IV-H66, BP-A29): For each generated event stream, the union of the `debounceBatches` batches equals the union of the input paths and each batch is sorted and unique, and for each byte string and schedule of short write counts `writeAll` delivers each byte in order.

**Test file:** `tests/save_rounds_property_test.ts`

**Generator:** Trees from `tests/support/file_trees.ts`; sequences from `tests/support/revisions.ts`; byte strings from `tests/support/random_values.ts`. No clock double exists for `debounceBatches`, so L5 uses a scripted async source and a small `delayMs`.

**Entry points:** `runSaveRound`, `ownedByRoot` from `src/host/save_round.ts`; `Session` from `src/cli/session.ts`; `main` from `src/cli/main.ts` with `memoryIo` from `src/host/memory_io.ts`; `debounceBatches`, `writeAll` from `src/host/deno_io.ts`.

**Revert checks:** BP-O11: `8873a3ea`, `src/cli/main.ts`, `src/host/deno_io.ts`, `src/host/io.ts`, and `src/host/outputs.ts`, H (the ledger names `src/host/save_round.ts`, which `8873a3ea` does not touch). BP-N71: `b1948185`, `src/host/save_round.ts`, R. BP-O04: `23bef538`, `src/cli/main.ts`, H. BP-N75: `b1948185`, `src/cli/tsc.ts`, R. BP-N18: `db6b34ca`, `src/cli/build.ts`, R. BP-A29: `ddc2ff05`, `src/host/deno_io.ts`, R.

**Depends on:** BP2-05, BP2-06, BP2-39

**Turn budget:** 60

## BP2-41: Import graphs

**Rows:** BP-O17, BP-N47, IV-H14, IV-H15, IV-F56, IV-F59, IV-B49

**Laws:**

- BP2-41.L1 (BP-O17, BP-N47, IV-H14, IV-H15): For each generated import graph of chains, cycles, and DAGs written as a project, linking does not throw, the module order agrees with `stronglyConnectedComponents`, the `module/003` diagnostics are sorted, unique, and one for each cyclic component, and each module in a cyclic component is blocked.
- BP2-41.L2 (IV-F56): For each generated acyclic import graph, `reachableModules` equals a brute-force closure, and the order check passes.
- BP2-41.L3 (IV-F59): For each generated project with chained imports, each referenced id of each interface payload is declared in that payload.
- BP2-41.L4 (IV-B49): For each generated import graph and each insertion order of its files, the lowered IR of each module is equal.

**Test file:** `tests/import_graph_property_test.ts`

**Generator:** Import graphs from `tests/support/file_trees.ts`.

**Entry points:** `Program`, `checkProject`, `serializeModule` from `src/core/frontend.ts`; `reachableModules` from `src/core/interface.ts`; `stronglyConnectedComponents` from `src/core/graph.ts`.

**Revert checks:** BP-O17: `de0a2133`, `src/core/project.ts`, H. BP-N47: `51c5f8e7`, `src/core/check_project.ts`, R.

**Depends on:** BP2-03, BP2-05

**Turn budget:** 45

## BP2-42: Server lifecycle and the document model

**Rows:** BP-B04, IV-H78, BP-B05, BP-B07, BP-B08, IV-H51, IV-H53

**Laws:**

- BP2-42.L1 (BP-B04, IV-H78): For each generated request sequence with a send port that throws on the Nth call, malformed params, and ports that throw, each request id receives at most one response, and the server answers each later valid request.
- BP2-42.L2 (BP-B05): For each generated message sequence that ends in `exit`, no output occurs after `exit`, and no callback of the `schedule` port stays pending.
- BP2-42.L3 (BP-B07, BP-B08, IV-H51, IV-H53): For each generated document, URI spelling, and change sequence with random versions, open, change, and close act on one document, the open text equals a model that applies only increasing versions, published diagnostics carry the open URI and the latest version, and each request sees the model text.

**Test file:** `tests/lsp_session_property_test.ts`

**Generator:** Event sequences from `tests/support/lsp_messages.ts`.

**Entry points:** `makeHarness` and the message builders of `tests/lsp_helpers.ts`; `LanguageServer` from `src/lsp/server.ts`.

**Revert checks:** BP-B04, BP-B05: `330671ba`, `src/lsp/server.ts`, R. BP-B07, BP-B08: `330671ba`, `src/lsp/projects.ts`, R.

**Depends on:** BP2-07

**Turn budget:** 55

## BP2-43: Project publishing and generated texts

**Rows:** IV-H52, IV-H54, BP-O53, BP-B10, BP-B09, BP-B11, IV-H55, BP-B12, IV-H75

**Laws:**

- BP2-43.L1 (IV-H52, IV-H54, BP-O53): For each generated LSP event sequence, the published diagnostics after two flushes equal a fresh compile of the model text, and after a sequence of saves the written outputs equal a CLI build of the disk texts.
- BP2-43.L2 (BP-B10): For each generated publish sequence, the client receives `[]` for a file exactly once for each clearing, and never for a file that had no published list.
- BP2-43.L3 (BP-B09, BP-B11, IV-H55): For each generated sequence of create, change, and delete events on config files in nested-project trees, no save error is sent for an absent config, each path has one publisher, and each notification goes only to a URI of a live module.
- BP2-43.L4 (BP-B12, IV-H75): For each generated nested project layout, removal order, and subscription sequence, a subscription survives exactly when a live project covers its file, and the notifications equal a model of the client state.

**Test file:** `tests/lsp_projects_property_test.ts`

**Generator:** Event sequences from `tests/support/lsp_messages.ts`; nested trees from `tests/support/file_trees.ts`.

**Entry points:** `makeHarness` and the message builders of `tests/lsp_helpers.ts`; `ProjectSet` from `src/lsp/projects.ts`; `GeneratedTexts` from `src/lsp/generated_texts.ts`; `main` from `src/cli/main.ts` with `memoryIo` for the CLI build.

**Revert checks:** BP-O53: `7fcf1d96`, `src/lsp/projects.ts`, H. BP-B09, BP-B10, BP-B11: `330671ba`, `src/lsp/projects.ts`, R. BP-B12: `330671ba`, `src/lsp/generated_texts.ts`, R.

**Depends on:** BP2-05, BP2-07

**Turn budget:** 55

## Dropped rows

- BP-B44: The defect is a schedule IR diagnostic path that ends in `.argument`. Neither `simpleSchedule` nor `delayMillis` exists in `src/`, the cited test file `tests/validate_family_mutation_test.ts` does not exist, and BP-O13 records the same code as removed. No program or IR can reach the claimed path.

## Rows with no law

These rows have `no:` or `covered:` in their ledger. The reasons are copied from the ledgers.

**Code removed (11):** BP-R02, BP-R06, BP-O13, BP-O14, BP-O54, BP-O55 ("code removed"); BP-A25, BP-A26 ("code removed in 6831e337"); BP-O47 ("code removed (the Fiber type is gone)"); BP-N19 ("the log envelope code no longer exists"); BP-N20 ("the playground log server no longer exists").

**Not a product defect (12):** BP-R04 ("not a product defect"); BP-R11 ("not a product defect (test and script helpers only; the record says the fix has no test)"); BP-R16, BP-R17, BP-R19, BP-R20, BP-R21, BP-R22 ("workflow only"); BP-A19, BP-A20, BP-A21, BP-A22 ("test defect").

**Reachable only with forged IR (11):** BP-A06 ("reachable only with forged IR or a capability that has no service declaration"); BP-A07 ("reachable only with forged IR, because the checker always resolves the service method"); BP-A61, BP-N63, BP-N64, BP-N65, BP-N66 ("reachable only with forged IR" or "only forged IR reaches it"); BP-N43 ("only forged IR carries a non-boolean flag; no generator of programs reaches it"); BP-N62 ("only forged IR reaches it; no program generator builds it"); BP-O57 ("needs a targeted forged IR, and directed cases cover it"); IV-B48 ("each site needs a separately forged table or IR, and the directed tests list them; a generator would only repeat the forging").

**One case that a directed test or fixture pins (11):** BP-A13 ("build tooling that matches source text with a regex, covered by a literal table of lines"); BP-O16 ("one threshold, and directed tests pin both sides of the limit"); BP-O18 ("one injected throw path, and the directed test pins it"); BP-O28 ("one diagnostic code choice, pinned by a directed fixture"); BP-O31, BP-O51 ("one message text, pinned by a directed test"); BP-O48 ("one rejected form, pinned by an error fixture"); BP-O49 ("needs a paired host module, and a directed test covers it"); BP-O58 ("needs a targeted program with a foreign sealed value, and directed cases cover it"); IV-F70 ("the directed tests in `tests/source_test.ts` cover each branch and no input space remains"); IV-H21 ("the function has three branches, and a directed table covers them").

**No generated input or no oracle (10):** BP-O01 ("depends on the host PATH and symlinks, not on a generated program"); BP-O19 ("a 48-bit hash collision is not reachable by a generator"); BP-O41 ("depends on registry state, not on a generated program"); BP-O42 ("depends on registry state"); BP-N72 ("needs a fault injected between write and rename; no generator reaches it"); IV-B26 ("a static import rule over a fixed file list, which the directed tests already check on every file"); IV-H77 ("this is a static import rule, and a generator has no input to vary"); IV-B50 ("the golden oracle is a fixed file by design, and a generator has no expected text"); IV-B45 ("the property needs an evaluation counter inside `.eff` and a runtime oracle for the count, and the directed tests cover each slot kind"); IV-B46 ("the order needs a trace oracle for `.eff` execution, which the project does not have").

**Timing, efficiency, or resource cost (5):** BP-R14 ("timing only; a seeded property cannot assert a speed ratio"); BP-A24 ("efficiency that a test sees only as a read count, and the testing rules forbid call-order assertions"); BP-A32 ("efficiency that a test sees only as a sync count"); BP-N10 ("a time cost, not a law over results; the proof budget test owns it"); BP-N74 ("a resource leak that needs an observable close hook; directed tests own it").

**Browser, editor host, or visual layout (5):** BP-A33 ("needs a VS Code host API double, and it checks resource disposal, not compiler output"); BP-A36 ("browser layout, observable only in Playwright"); BP-A37 ("browser layout and DOM state, observable only in Playwright"); BP-A38 ("browser DOM state, observable only in Playwright"); BP-O59 ("a visual layout defect").

**Same law as another row (3):** BP-B06 ("the same law as BP-B05 (no timer outlives the work that armed it) needs a clock double, so one property covers both"); BP-O20 ("the census test already iterates each IR string list"); IV-F38 ("IV-F37 states the same algebra, and these two functions are one-line wrappers of it").

**Covered by an existing property test (16):** BP-O45, BP-O46, IV-F24, IV-F25, IV-B23 (`tests/type_laws_property_test.ts`); IV-F42, IV-F43, IV-B25 (`tests/predicates_property_test.ts`); IV-F57, IV-H01 (`tests/incremental_property_test.ts`); IV-F63, IV-B02, IV-B03, IV-B04 (`tests/acceptance_property_slow_test.ts`); IV-B35 (`tests/division_property_slow_test.ts`); IV-B39 (`tests/sort_property_slow_test.ts`).

The `no:` groups hold 68 rows: 59 BP rows and 9 IV rows. The covered group holds 16 rows: 2 BP rows and 14 IV rows.

## Counts

| Item | Count |
| --- | --- |
| Batches | 43 |
| Generator batches (BP2-01 to BP2-07) | 7 |
| Laws | 177 |
| Rows closed by a law | 377 (202 BP rows, 175 IV rows) |
| Rows dropped | 1 (BP-B44) |
| Rows with no law | 84 (68 `no:` rows, 16 covered rows) |
| Ledger rows in total | 462 |

## Results of the batches

Each row gives a ledger correction or a row that no law can reach, with its evidence.

| Batch | Row | Result |
| --- | --- | --- |
| BP2-01 | BP-N59 | The fix is in `src/core/validate/families/scope.ts`. "Sealed type assignability" is the rule "Sealed type authority". |
| BP2-02 | IV-F04 | A node span leaves out Newline tokens and Missing nodes (`parserEnd`, `src/core/parse.ts:219`). The law follows that rule. |
| BP2-03 | none | Found the `formatDiagnostics` tie defect, now fixed. The two `sortedUnique` functions differ. |
| BP2-02 | none | Found the DEL rejection defect, now fixed. |
| BP2-05 | IV-H17, IV-H20 | `normalize` is `normalizeRelative`. The specifier comes from `relativeSpecifier`. The path helpers are in `src/core/paths.ts`, not `frontend.ts`. |
| BP2-05 | IV-H16 | The plan names no entry point. The law uses `loadProject` (`src/core/project.ts:357`) over `memoryHost`. |
| BP2-07 | BP-B02 | Under the recovery rule (`src/lsp/jsonrpc.ts:6`), a frame with two length headers gives one error, then its own body. |
| BP2-07 | IV-H48 | Not testable as written: the retained byte count is in private fields of `FrameDecoder`. The law checks no-throw and progress. |
| BP2-07 | BP-B02, BP-B03 | `classify` is `classifyMessage` (`src/lsp/jsonrpc.ts:321`). `tests/review_lsp_editor_test.ts` does not exist. |
| BP2-08 | BP-A54 | No law can reach it. The defect stored a depth-limited false at depth 0 as a definitive false. Each later answer stays the same, so the cost is only time, which is not measured. R applied, and all laws passed. |
| BP2-08 | BP-A63 | `dataOnly` is the one in `src/core/validate/typing.ts`. `src/core/types.ts` has another `dataOnly`. |
| BP2-14 | IV-F05 | `hasProblem` is true exactly when an Error or Missing node exists (`src/core/syntax.ts:299`). A syntax diagnostic with no such node, such as a reserved-word report, does not set it. The law follows the code. |
| BP2-14 | BP-A17, BP-B37 | The parser gives `syntax/007` only for `PARSER_CHECKED_WORDS` (`src/core/lex.ts:280`), not for `KEYWORDS`. A keyword as a record label gives `syntax/008`. |
| BP2-10 | BP-O08, BP-O22, BP-R01 | `src/core/check.ts` no longer exists. `functionOfBinding` and `checkBindingFits` are in `src/core/check_declarations.ts`. The closed-unit guard is `isClosedUnitId` in `src/core/types.ts`. |
| BP2-10 | BP-A53 | The borrow rule is one-way (`src/core/types.ts:1457`): a target borrow flag needs the flag on the source, and a source flag fits a target without it. |
| BP2-10 | BP-A50 | At module level, a written `unknown` parameter marks an inferred input. Only a local arrow keeps `unknown`. |
| BP2-10 | finding F3 | Fixed (D5 option 1). The checker ignored `borrow` on a local arrow parameter: the arrow type dropped the flag, so `const f: (borrow p: Handle) => Int = (borrow p: Handle): Int => ...` inside a function body gave `type-mismatch/003`, and the escape check and the opaque-type check did not run. Now the checker reports `type-mismatch/010` for a local function with a `borrow` parameter. The law runs the local and bare variants for each case, and 15 cases have a local borrow arrow. |
| BP2-11 | BP-A62 | The defect accepted a wrong `Some` value at an alias of an option. It did not reject a correct one, as the ledger says. The law forges a wrong value, as the old test in `tests/validate_test.ts` does. |
| BP2-11 | BP-R18 | The validator calls `tagMayEqual` for a literal pattern only on a cycle domain (`src/core/validate/expr.ts:2240`). On that domain the cycle path returns true before the bound, so the fixed branch changes no literal-pattern answer. The old test "a wrong literal pattern fails on an alias chain past the depth bound" in `tests/validate_body_guards_test.ts` passes under the revert. The law reaches the branch through a tag field type (`src/core/validate/expr.ts:2379`) with 1535 aliases. |
| BP2-11 | BP-B31, BP-B32, BP-N50 | The tests are in `tests/sealed_nominal_test.ts` and `tests/instant_test.ts`, not in `tests/review_soundness_test.ts`. |
| BP2-11 | BP-N08 | The validator side has no law: a module that the checker rejects does not lower, so no lowered module reaches the validator rule. |
| BP2-16 | BP-A56 | The defect did not throw, as the ledger says. Without the guard, the checker put an `undefined` key into the private `info` table of a function body. No diagnostic or editor answer that the laws tried shows the key. The old test PRU3-9 in `tests/parse_test.ts` reads that table, so the row is covered there. |
| BP2-16 | BP-O23 | The fix is now `arithmeticResult` in `src/core/check_binary.ts`, not in `src/core/check_expr.ts`. The revert check reintroduced the defect there by hand. |
| BP2-16 | BP-O44 | The fixed sites now append with an index, not with `push`, so the reverse hunk did not apply. The hand reintroduction of `push(...x)` at 6 sites makes both slow L2 tests overflow the stack. |
| BP2-16 | BP-A58, BP-B36 | For BP-A58, the revert check reversed only the `data.ts` hunk of `be875ae4`, and the new template `const a: Int = at(X, 0)` catches it. For BP-B36, only the `collections.ts` and `stream.ts` hunks of `23f16eb3` applied. The `data`, `effect`, `layer`, and `scope` hunks did not apply, so those parts have no revert check. |
| BP2-09 | BP-N68, BP-N69 | The memo laws catch a missing memo only through a wall-clock limit of 1 s. With the memo removed, the first slow step takes 9972 ms (`types.ts`) and 16738 ms (`validate/typing.ts`). No step-count oracle exists. |
| BP2-09 | finding F4 | Not a production defect. `typeFromIr` (`src/core/type_ir.ts:75`) converts `decoded` a second time when a `Schema` has no `makeInput`. The cost is 2^k only for a chain where each decoded type holds the next `Schema` type: 233 ms at k=20 on forged IR. The schema builtins in `src/core/check_builtins/schema.ts` build decoded types from data fields, so no source form found makes that chain. In production, the cost is one extra linear conversion. The generators set `makeInput`. |
| BP2-09 | finding F5 | Not a production defect. `typeFromIr` overflows the call stack on a forged function-type chain of height 2100. Interface IR stays in memory and is never read from disk, and the parser limit is 512, so only forged IR reaches it. The table law uses heights up to 1500. |
| BP2-12 | finding F8 | Fixed. `checkProject` ran for about 78 s and then threw `RangeError: Invalid array length` on `type A0 = R1 \| A1 \| A0` with `type A1 = A0`. `flattenUnion` (`src/core/types.ts`) followed two alias paths back to `A0` at each level, so the work doubled up to the depth bound. A union already on the path now stays a member. The source gives `declaration/007` in under 1 ms, and the generator draws more than one alias member again. |
| BP2-12 | BP-A52 | R applied and also reverted the unrelated `borrows:` hunk of `be875ae4`. L1 fails in the checker at seed 11, step 12, on a record with `raw: unknown` that a cycle reaches through `All`. |
| BP2-12 | IV-F32, IV-B24 | A tagged record needs a union alias that lists it, so the generator adds `All = Leaf \| R0 \| ...`. The validator cannot see a rejected source, so L1 forges the IR of an accepted seed module and calls `checkRecursion` with `buildWorld`. The validator reports one `validation/002` for each group member, so L1 compares unique codes. |
| BP2-12 | IV-F36 | Without service headers, an exported function needs a written `with` clause. L3 writes the full `fails` and `with` clauses, with `never` for an empty set. |
| BP2-15 | finding F7 | Fixed. A newline after a comma in a type application, as in `Effect<Int,\n Boom>`, parsed the failure as `Name("\n" "Boom")`, and `lowerFailures` dropped it without a diagnostic. The comma branch in `src/core/parse.ts` now skips newlines. The 8 type-application tests failed on the old code with a hash mismatch. |
| BP2-15 | BP-B39, BP-B40, BP-B41, BP-B42, BP-N45 | R applied, but the result failed the type check, because later commits changed the functions that the hunks use. The revert checks used H. For BP-B40, only the type-application test fails, with `unknown type Effect` and a `NamedType` tree in place of `EffectType`. |
| BP2-15 | BP-N38 | No seed program has a comment inside an `opaque type` or a `borrow` parameter, so L2 does not catch the H reintroduction. The old test "a comment between opaque and type keeps the type opaque" in `tests/modifier_decoding_test.ts` covers the row. |
| BP2-13 | finding F6 | Withdrawn. A `setRef`, `getRef`, or `makeRef` step after a proof drops the proof by the deliberate rule that each effectful step calls `clearDerivedFacts` (`src/core/check_expr.ts`). The old test "V6: clearDerivedFacts in blocks matches between checker and validator" in `tests/refinement_flow_test.ts` checks that rule. L3 makes each `Ref` before the proof, and its literal cases assert the rule. |
| BP2-13 | finding F9 | Withdrawn. A field of `type Int = int` has identity by name (`CONCEPTS.md`, "Type identity"), so its value needs a constructor to fit `int where ...`. The laws use `int` fields. |
| BP2-13 | BP-N57 | The fix is in the checker, not in `src/core/validate/expr.ts`, as the ledger says. Commit `26eed33f` added clearing in `blockConst`, in the record binding, and in `optionFallback` (`src/core/check_expr.ts`). The validator already cleared in blocks. R of the checker hunk and H of the validator clearing are both caught (L3 and L5). |
| BP2-13 | BP-A09 | Only a refinement that holds for every value puts a proof on a call result, and the L1 generator skips such clauses. L6 uses 5 tautologies at 4 positional builtins. `n > 0 \|\| n <= 0` is not a tautology to the checker. |
| BP2-13 | BP-A48 | Lowering gives each local a unique id, so a stale fact matters only under a forged id collision. L7 renames the inner `k` to the id of the outer parameter `k` and puts a donor proof on the result. An outer `const k` does not work, because `release` also drops the alias of the same id. |
| BP2-13 | BP-N52 | The lexer rejects hexadecimal, binary, and octal numbers and `_` (`syntax/006`), so the generated spellings are float and exponent only. The validator fix is the literal type guard in `linear` in `src/core/validate/refinements.ts`. H reintroductions in the checker and in the validator each fail L5. |
| BP2-13 | BP-N54 | The `src/core/typing.ts` hunk is only the closed unit check (`isClosedUnitId`). An exported function with an inferred input (a `checked` parameter) is the only path that reaches it. The nominal fix is in `src/core/validate/refinements.ts` and in `nominalArg` in `src/core/check_refinements.ts`. The closed unit H was caught only after the `FORGED_ARGUMENTS` table was added, and the `linearAt` length H only after the `LENGTH_ROWS` table was added. |
| BP2-13 | BP-N56 | The fix is in `optionFallback` and `checkOptionTakenFit` in `src/core/check_expr.ts`. An H reintroduction that attaches the proof only to `node` fails L5. |
| BP2-13 | BP-N58 | The fix is in `src/core/check_builtins/ref.ts` and `src/core/check_builtins/stream.ts`. Commit `be875ae4` replaced `streamState` with `widenType`, so R does not apply. H reintroductions for makeRef, unfold, and both fail L5. |
| BP2-13 | BP-N60 | The guardedness fix is in `src/core/check_builtins/schema.ts` and is checker-only. The `src/core/validate/families/schema.ts` hunk belongs to BP-N55. H reintroductions of the 3 parts fail L5. |
| BP2-17 | BP-B15 to BP-B20 | The cited `tests/review_infer_inputs_test.ts` no longer exists. Commit `7c93bcfd` merged it into `tests/inferred_inputs_test.ts`. A whole-file R of `e416cc1c` breaks the type check, because its hunks depend on each other, so each row used H. |
| BP2-17 | BP-B20 | The subtype selection fix is in `src/core/infer_contracts.ts` (`inputContractResolverSelect`), not in `src/core/infer_inputs.ts`, which only adds callers. One `type-mismatch/014` comes from each demand statement. |
| BP2-17 | BP-B15, IV-F69 | An exported parameter with an omitted type is a checked entry (`src/core/signatures.ts:234-241`), so writing its type changes the interface hash. L1 writes input types for local functions only. An inferred bare primitive cannot be written (`declaration/013`), so L1 skips those hints. Inlay hints are display-only and carry no edit, so this is not an editor defect. |
| BP2-18 | BP-N09, BP-N13, BP-N32, BP-N33 | `src/core/infer_inputs.ts` is now function-style (`inputEngine*`), and the pipe and call paths share `inputEngineApply`, so R does not apply. Each row used H. The BP-N32 H gives `type-mismatch/003`, not the `type-mismatch/011` of the ledger, so it approximates the defect. |
| BP2-18 | BP-N13 | The pipe form into an error constructor gives `type-mismatch/010` (the error needs a record literal), and the call form gives none, as the fix intends. L1 asserts equal input types and that exact message. An exported function cannot take a callback input (`type-mismatch/010`, no compiler-derived schema), so L3 uses an exported `callee(input)` over a local chain. |
| BP2-20 | BP-A03 | `layerMethodRecords` belongs to one body checker, so the defect shows only inside one function body. L2 places the layer and the later record literal in the same body. |
| BP2-20 | BP-O35 | No revert check. Commit `eb7bf996` made `retry` direct-only, so the ledger input `Jobs.next() \|> retry({ times: 1 })` now gives only "`retry` requires direct call syntax". The probable fix site is the `retry` arm of `stageEffects`, which `ee77782d` deleted. No commit confirms it. L1 asserts the rejection and that the direct call validates. |
| BP2-20 | BP-A04, BP-A05 | A `borrow` service must come from a host `.effi` interface. The `Scope` effect of a layer is in the acquisition effects of the provider type, not in the effects of the layer expression. The test uses `Revision.architectureMatrix()`, not `analyzeArchitectureMatrix`. |
| BP2-19 | finding F10 | Fixed. An input stream in a block or an `if`, passed to `map`, `runStream`, or `bufferStream`, gave a false `requirement-contract/002`. `addStreamElement` in `src/core/requirement_provenance.ts` did not read a block or an `if`, as `addValue` does. Commit `6bb23e7f` had removed the block step from `inputOnly`. The test "BP2-19.L1 (F10)" fails without the fix with 4 false messages. |
| BP2-19 | BP-N36 | The code of `ce537ec5` moved from `src/core/check_project.ts` to `src/core/requirement_provenance.ts`, so the H change is there. |
| BP2-19 | BP-B21 to BP-B24, BP-B35 | The cited `tests/review_provenance_test.ts` and `tests/review_soundness_test.ts` do not exist. The tests are in `tests/service_imports_test.ts` and in `tests/contract_origins_test.ts` ("B19: contractOrigins blames the call"). R of `3835b215` and `23f16eb3` does not apply, so each row used H. |
| BP2-19 | BP-B21 | The parser allows one spread, and only as the first field (`syntax/014`, `src/core/parse.ts:1640`). L2 uses one leading spread and explicit fields in any order. The collision case needs a spread source with the name of the selected label. |
| BP2-19 | BP-A59, BP-B35 | Only a builtin call that carries the entry through a non-arrow argument and through its callback reaches the fix, as in `map(mkStream(1), cb)`. The directed test in `tests/contract_origins_test.ts` still passes with the `be875ae4` hunk reversed. L4 catches it. |
| BP2-19 | IV-F68, IV-F67 | A header that does not cover a local value of `Users` gives `requirement-contract/002` by design, so L3 tests both sides. `originsOf` (`src/core/check_expr.ts:407`) sorts the related spans of the `*-contract/001` diagnostics only, so L4 checks those. |
| BP2-21 | BP-A08 | The first hunk of `b97d6166` (`method === undefined`, `src/core/check_builtins/effect.ts:153`) cannot be reached from source. `checkModuleDeclarations` puts each service of each transitively imported module into `env.services` (`src/core/check_declarations.ts:1207`). The callback hunk is the one that L1 catches. |
| BP2-21 | BP-A57 | The fixed line is the `times`-only branch of `retryCall`, not the option callbacks. Only an effectful non-literal `times`, such as `{ times: Cfg.limit() }`, shows the fix. |
| BP2-21 | BP-A51 | The second hunk (`let result = table.array(results[0])`) only interns an unused type entry. No law observes it. |
| BP2-21 | BP-N11, BP-R05 | The fix `d866db43` changed `localUses` in `src/core/check_expr.ts`, not only `src/core/scope.ts`. `takeSinkHint` and `resultsInTakeSink` are now `sinkHint` and `resultsInSink` in `src/core/check_builtins/stream.ts`. Commit `2b28b7d8` removed `aggregateStream` and `aggregateWithinStream`, so only `runStream` and `transduceStream` take a sink. Each row used H. |
| BP2-22 | BP-A27, BP-N30 | `clauseEdit` no longer exists. Its parts are `extendClause` and `insertWithClause` in `src/core/editor_actions.ts`. Each row used H. For BP-N30, the checker accepts `fails never \| Stop`, so only the text check (no `never` is left) catches the revert. |
| BP2-22 | BP-R07, BP-N31 | R of `857ed211` does not apply. `diagnosticInside` is shared by `src/core/editor_hints.ts` and `src/core/editor_actions.ts`. Each of 4 hand changes fails L1. |
| BP2-22 | IV-H30, IV-H31 | `contractActionsAt` does not add an omitted `fails` clause, because an omitted clause is inferred. Only `failsClauseActionsAt` writes it, so L2 tests the two actions apart. |
| BP2-23 | IV-H25 | Order independence holds only for edits with distinct starts. `applySourceEdits` (`src/core/editor_rename.ts:54`) applies equal starts in input order, so two inserts at one offset depend on the order. No producer emits equal starts: `renameAt` replaces non-empty names, and a combined contract action inserts at two offsets. The law is restated to distinct starts. |
| BP2-23 | IV-H27 | Renaming back gives `{ x: x }` for a shorthand `{ x }`, because a rename writes `x: new` there (`src/core/editor_rename.ts:137`). The law asserts that exact text. |
| BP2-23 | IV-H26, IV-H34 | "Up to the names" removes spans, local counters, `$record<offset>` suffixes, `$builtin` hashes, and the order of lists sorted by name. `byPath` is the field `revision.symbolIndex().byPath`, not an export. |
| BP2-24 | finding F11 | Fixed. A cursor right before a comment, as in `he\|// c`, got no completions, because `insideCommentOrString` (`src/core/editor_completion.ts:114`) used `start <= offset`. The test "E3 (F11)" in `tests/editor_queries_test.ts` fails without the fix. |
| BP2-24 | finding F12 | Fixed. The mutation run on the F11 line left the mutant `offset < end` to `<=` alive. A probe then showed that a cursor at the end of a line comment, as in `// he\|`, got completions, because the lexer ends a line comment before the newline. The check now holds the end offset of a line comment and of an unclosed block comment, and not of a closed block comment. The test "E4 (F12)" in `tests/editor_queries_test.ts` fails without the fix. |
| BP2-24 | BP-A23 | No law can reach it. The fix in `ddc2ff05` removes an O(N^2) scan, and the tokens stay the same, so the ledger text "wrong or missing last-line tokens" is wrong. R applied, and all laws passed. A time bound would be unreliable under load. |
| BP2-24 | BP-A34, BP-A18 | `BUILTIN_TYPE_NAMES` (`src/core/resolve.ts:176`) lacks `Layer` and `TimeoutError`, so L3 also reads `typeWords()` (`src/core/syntax.ts:210`) and `EFFECT_ERROR_IDS`. The playground imports `OPERATOR_KINDS` from `src/core/lex.ts`, so the census compares each kind with a literal class. |
| BP2-24 | BP-B01 | R of `330671ba` in `src/lsp/features.ts` does not apply, so the row used H. The entry point is `semanticTokensRequest`, through `makeHarness`. |
| BP2-25 | IV-F14, IV-B31 | `compareSpans` has no entry-point export, so the test imports it from `src/core/source.ts`. IV-F14 orders by source, start, then end, and the plan's L3 omits the source. No emit helper gives a 1-based line and column of an offset, so the test inverts `offsetOfGenerated` with `positionOf`. A column past a line end that is still inside the text maps into a later line by design (`src/core/emit/spans.ts:182`). Only the documented refusals give `undefined`. |
| BP2-25 | IV-H40, IV-H41 | An offset between the CR and the LF of a CRLF maps to the line end in the LSP helpers, so its round trip gives `offset - 1`. A negative LSP line counts as line 0 and keeps its character (`src/lsp/positions.ts:76`), so monotonicity holds for lines from 0. |
| BP2-26 | IV-H12, IV-F39 | `stronglyConnectedComponents` and `isCycle` come from `src/core/graph.ts`, `checkInitialization` and `referenceEdges` from `src/core/initialization.ts`, and the canonical JSON functions from `src/core/content_id.ts`. `checkInitialization` does not see deferred and eager references. `src/core/check_project.ts:524` builds its reference lists. |
| BP2-27 | IV-F61 | "Table facts" is `BodyTable.info` (`src/core/tables.ts:200`), not `BodyTable.facts`. The callee of a call with a builtin, type, error, or capability target, and the qualifier of such a field callee, have no info entry, because `invoke` checks the call (`src/core/check_expr.ts:973`). The law is restated with that exception. |
| BP2-27 | IV-B06, IV-B12 | The instance id formula is inline in `bodyLowererSpecialize` (`src/core/lower.ts:1457`) and is not exported, so L3 uses source programs and not type pairs. The lowered IR shares one span object at two places, so a forging test needs a JSON copy and not `structuredClone`. |
| BP2-28 | BP-O29 | The fix `fa0757b2` is in `src/core/validate/index.ts`, not `report.ts`. The row used H. An unguarded `buildWorld` fails 3 tests, and a removed `sources` fallback fails the deletion test. The `d.kind` hunk cannot be reached, because a null declaration throws first in the guarded `buildWorld`. |
| BP2-28 | IV-B17, IV-B43 | The sort and the removal of repeats are in `normalizeDiagnostics` (`src/core/diagnostics.ts:442`). An unexported effect function can have no typed header, so IV-B43 holds for emitted headers. |
| BP2-28 | finding F13 | Fixed. A declaration or a nested node of a wrong kind, such as `7` in place of a declaration, made `validateModule` throw. A check passed the missing `d.span` to the report (`src/core/validate/declaration_checks.ts:329`), and `normalizeDiagnostics` ran outside any guard. A finding without a span now takes the module span. The test "F13" in `tests/validate_test.ts` throws without the fix. |
| BP2-30 | BP-B28, BP-B29, IV-B36, IV-B40, IV-F52 | The rounding model is exact (the whole part and the fraction of the magnitude), not `sign * floor(abs + 0.5)`: that sum of doubles rounds `0.49999999999999994` and `4503599627370497` wrongly. `div` and `%` on `int` are already in `tests/division_property_slow_test.ts`, so L1 does not repeat them. IV-F52 holds for each operation, not for random whole expressions. |
| BP2-30 | IV-B37, IV-B38, BP-N70 | A source key function cannot record its calls, because a function-typed parameter is not pure (`execution-mode/001`), so the key-read count uses accessor rows. `$at` with a fractional index in range gives `Some(undefined)`. Checked source cannot reach that, because `at` takes an `int` index. |
| BP2-30 | BP-O50 | The fix `29fc5141` wraps host providers in `src/core/emit/decls.ts`, not in `helper_declarations.ts` as the ledger says. The row used H. |
| BP2-31 | BP-R08, BP-O02, BP-O03, BP-B27, BP-A12, BP-A40 | The commit of BP-O03 is `279c274a` (found with `git log -S`). For BP-O02, the record schema key fix of `ebfee1fa` is now in `src/core/emit/types.ts:452`, and the error constructor stays in `decls.ts`, so the revert checks covered both files. BP-R08 and BP-O03 fail through L3 and the getter trap, because L1 record values have a null prototype. The checked entry reads an undeclared getter once, in the excess-property check of Effect 4.1.2, so the law "never read an undeclared accessor" holds for decode and host adapters only. |
| BP2-29 | IV-B29, IV-B30, BP-N42, IV-B32, BP-N26, BP-N27, IV-B33, IV-B34, BP-N44, BP-N76 | R does not apply for N42, N44, and N76, so each row used H. The fixes of N26 and N27 are in the decoder, which is now `tests/support/source_map_decoder.ts`, not `src/core/emit/sourcemap.ts`. N27 used H there, and N26 used one H on the encoder and one on the decoder. IV-B34 holds up to the merge of equal consecutive targets (`src/core/emit/sourcemap.ts:11`). The ledger text of BP-N44 about builtin identities belongs to other parsers; only the embedded marker applies to `tsc.ts`. |
| BP2-29 | finding F14 | Fixed. `parseDenoCheck` read the line `at file://:3:7` as a location with the file `""`. The regular expression before `76d63bfe` needed a character after `file://`, and the manual `locationParts` (`src/core/emit/tsc.ts:85`) dropped that condition. The test "F14" in `tests/tsc_test.ts` fails without the fix. |
| BP2-32 | BP-A10, BP-O40, IV-F48 | `compileAndRun` validates the IR, and the validator reports `validation/002` for the BP-O40 defect before any run. `effektive build` does not run the validator (only the tests and `scripts/validate_fixtures.ts` import it), so L1 checks, lowers, emits, and runs without it. Each builder verdict comes from the `checkProject` diagnostics. |
| BP2-32 | BP-A41, IV-F64 | The model is `x === null ? fallback : x`. `undefined` occurs only for types that admit it: `void`, `unknown`, an opaque handle, and aliases or unions of them. L3 reads the inferred failure set from the lowered IR (`type.effects.failures`). At run time, the `_tag` of an error is `main#E1`, not `E1`. |
| BP2-32 | BP-B26, BP-N02 | A pure factory cannot call a recording service, so BP-N02 counts runs with a getter on a record. BP-B26 traces the fold through a `Log` service. BP-N02 used H at `src/core/emit/expr.ts:791`. |
| BP2-36 | IV-H02, IV-H03, IV-H04, IV-H11, IV-H07, IV-H08 | IV-H04 is false as written for a module with a rechecked import: the "refresh" decision of `src/core/db.ts` (`entry.lowerKey === keys.lowerKey ? "reuse" : "refresh"`) gives a new step object when only spans or payload change. L2 asserts identity only for a module with no rechecked transitive import. The previous revision is the last accepted one. `configKey` is not exported by `frontend.ts`, so the test imports it from `project_config.ts`. The query counts are `Program.counts()`. The review removed a host-reorder case, because a reorder is not a one-field change. Each law failed after one hand change of the code under test. |
| BP2-37 | BP-N28, BP-N37, BP-A35, BP-O30, BP-N24, BP-A30, IV-H67, BP-A31 | The fast file covers L1, L3, and L4. L2 is in a separate slow file, because it makes symbolic links in a disposable world. BP-N28, BP-O30, and BP-N24 use H, because R did not apply after later commits moved the code. BP-A30 and BP-A35 use H, because R removes the whole function or export, so the import fails and not the law. BP-A31 uses R. BP-N37 is tested through `ProjectSet.lookup` and `didOpen` with `platform` set, because `sourcePathUnder` is private. `ProjectSet.lookup` rejects `..` only through the hidden-directory rule of `isWorkspaceInput`. The review removed a second config spelling with `/` on Windows, which could hide a wrong separator. No compiler defect was found. |
| BP2-33 | BP-R10, BP-O37, BP-A11, BP-A39, BP-N01, BP-O24, IV-B42 | BP-A11 uses R. BP-R10, BP-O37, BP-A39, BP-N01, and BP-O24 use H, because R does not apply or breaks the type check. IV-B42 has no revert check. |
| BP2-33 | BP-N61 | The ledger names the wrong fix file. The `lower.ts` hunk of `26eed33f` is about `??` proofs, and R on it still passes. The real fix is `foldCallbackFits` in `src/core/validate/expr.ts`, checked with H. |
| BP2-33 | BP-A15, BP-B25, BP-N03, BP-N04 | BP-A15 uses R on `expr.ts`. BP-B25 uses R on `families/stream.ts` and H on `expr.ts` (the `setRef` and `updateRef` expected types). BP-N03 and BP-N04 use H on `families/effect.ts`. No compiler defect was found. |
| BP2-35 | BP-O32, BP-O33, BP-O34, BP-N15, BP-N16, BP-N17, BP-N67, IV-B27 | L1 catches each row with an H change, because later commits moved the code. BP-N16 needed a form with short closure heads and long fields (`closureObject`). |
| BP2-35 | BP-R15, IV-B28, IV-B44 | L2 as planned cannot catch BP-R15, because the defect does not depend on other declarations. The second L2 test (a fitting local closure annotation stays on one line) catches it with H. IV-B28 holds on 320 and 480 trees. IV-B44 holds on 109 headers. |
| BP2-35 | BP-R09 | Not caught. The fix commit `2e53f66a` changes `fields.ts` and `decls.ts`, not `doc.ts` as the ledger says, and BP-N67 covers the same commit. Two H changes failed no test. A stronger generator (a refined type with a long name and a medium predicate) is needed. |
| BP2-35 | F15-F19 | Five counterexamples to D12 on main: emitted text that `deno fmt` changes. F15: a closure parameter, field, or binding head wider than 80 columns. F16: the `&&` operands of a later `if` test (168 of 231 name-length pairs fail). F17: the `hasOwn` test line of a sensitive-field helper (`fields.ts`). F18: the predicate lines of a refined record type. F19: a nested record field `name: Schema.Struct({`. `LIMITS` holds each form inside its passing range until the fix. |
| BP2-38 | BP-O09, BP-N73, IV-H65 | L1 runs in the fast file on the link-aware memory file system. `tests/workspace_slow_test.ts` already tests real symbolic links. `randomFileTree` names its links `l0` and `l1`, which sort after `d*` and `f*`, so BP-N73 needed an extra link `a0` that sorts before the real directories. The test also adds links to the root, the parent, an outside directory, and hidden directories. |
| BP2-38 | BP-N14 | L2 is in a slow file, because it reads real files. The oracle is a UTF-8 decoder in the test, not `TextDecoder`. |
| BP2-38 | IV-F55 | L3 calls `checkProject(host, "", entries)`. The listing order is the order of `entries` and of the host map, and each call builds a new type table. No difference was found. |
| BP2-38 | IV-H64, BP-N25, BP-N35 | The "inspection sequence" is the k-th call of `absolute`, `entryKind`, `list`, or `readText`. On main, each failure position gives an error, so the "full map" outcome did not occur. The BP-N25 H change does not type-check alone (`containedPaths` becomes unused), so it ran with `--no-check`. IV-F55, IV-H64, and IV-H65 have no revert check. |
| BP2-39 | BP-O10, IV-H58, IV-H59, IV-H60, IV-H61, IV-H62, IV-H63, BP-O52 | The BP-O10 fix is in `src/host/outputs.ts`, not `src/cli/build.ts`, so the check used H. IV-H58 and IV-H59 are false as written: `planWrites().writable` is not the written set. A module with an error of its own and no held import stays in the list, and `writeGenerated` skips it (`outputs.ts:61-63`). L1 states the partition between the held keys and the written set. The single-pass revert passes every test: the cycle part of BP-O10 is not reachable, because each cycle member fails to lower with the reason `diagnostics`. IV-H63 holds only under the rule `retry`. |
| BP2-41 | BP-O17, BP-N47, IV-H14, IV-H15, IV-F56, IV-F59, IV-B49 | BP-O17 needs a chain and a ring of 10000 modules through `loadProject`, because `linkModules` is not exported and a 7-node graph cannot overflow a recursive visit. BP-N47 used H, because R does not apply. `importGraphFiles` gives `declaration/006` in `checkProject` (an exported constant has no type annotation), so L1 and L4 use a typed variant in the test file. A self-import also gives `declaration/001` in its own module, because the imported name clashes with the declared name. This is the specified behavior. |
| BP2-34 | BP-N06, BP-N07, BP-O36, BP-O15 | The history of BP-O36 is squashed into the `v0.4.0` commit `c4eecb61`, so no fix commit exists and the check used H. BP-N06 used H, because R breaks the type check. `Fiber` and `Codec` cannot be named in source, so BP-O15 reaches a private type through `Ref`, `RetrySchedule`, a `Schema` make input, and the container types. |
| BP2-34 | BP-B38, BP-O25, BP-N23, BP-O21, IV-B47 | A rejected name gives `declaration/002`, `syntax/007`, `syntax/008`, or `unknown-name/004`. BP-B38 and BP-O25 used H. The skip of BP-O21 is now in `bodyLowererNextPipelineBinding` (`lower.ts:489-502`), and the IR validator catches the capture before the strict check. |
| BP2-34 | BP-A42, BP-N05, IV-B41 | The law "the `$fields` bodies are pairwise distinct" is false: a named and an inline type with different prototype-named fields can give equal bodies. L3 states a metamorphic law instead: the helper names of a module equal those of the same module with decode only. The helper needs a required field (`prototypeField` in `fields.ts`). BP-A42 used H, because the direction parameter is gone. |
| BP2-34 | finding F28 | Fixed. A computed `sleep` duration, as in `sleep(10ms / n)`, emitted `Effect.suspend(() => { const $t0: number = $div(10, n); if ($t0 < 0) throw new RangeError("negative duration"); return Effect.sleep($t0); })` on one line, and `deno fmt` broke it. The emit tests "a computed sleep duration puts each statement of its suspended block on a line of its own like deno fmt (F28)" and "a randomInt guard that does not fit on its line gets braces like deno fmt (F28)" cover the fix. |
| BP2-35 | finding F32 | Fixed. A call argument before the last that spans lines, as in `Effect.retry(Effect.suspend(() =>` with a block job, stayed on the line of the call, and `deno fmt` put each argument on a line of its own. The hard-line test of the printer ignores each `alt`, so the call could not see the lines of a nested call. `callArguments` now uses `spansLines`, which is true when each layout of a doc holds a hard line. L5 failed on main: `deno fmt` changed 22 of 48 modules of the six projects. The emit test "a call argument before the last that spans lines puts each argument on a line of its own like deno fmt (F32)" also fails on main. Mutate on the changed lines kills 30 of 30 mutants. Three of them needed the table test of `spansLines` in `tests/emit_doc_test.ts`, because each emitted `alt` with a flat option hides them. |
| BP2-35 | finding F31 | Fixed. A `retrySchedule` step emitted `Schedule.fromStepWithMetadata<...>(Effect.succeed((meta) => { ... }))` on one line, and `deno fmt` broke it. The schedule is now a call of the module helper `$schedule`, which holds the step logic in a fixed layout. The helper call has no type argument, because `deno fmt` breaks inside the `<...>` of a generic call in an assignment. TypeScript infers `E` from the step. A `Schedule.Schedule<number, E>` type now breaks its type arguments like `deno fmt`. A sweep of 1830 generated cases gives no change under `deno fmt`. It covers a named, a computed, and an effectful step, names of 5 to 65 characters, and a local at `if` depths 0 to 4. The emit tests in `tests/emit_effectful_operands_test.ts` fail on main. Mutate gives 0 sites on the changed lines, because these lines have no comparison, logic, `if` test, or boolean return. The sweep found F33. |
| BP2-35 | finding F33 | Fixed. An option or array result type that did not fit kept its brackets closed, as in `): Option.Option<E60> =>` at 81 columns, and `deno fmt` broke them. `resultValueTypeDoc` now prints the result. After parameters, it is `alt([closed, broken, closed])`. A lookahead measures the last option of an `alt`, so the parameter list breaks first, as in `deno fmt`. Without parameters, the type argument is a group, so `(): Option.Option<` stays beside the `=` or the arrow. A first fix with a group in each position kept the parameters flat, and the emit test of `activeNames` caught it. A probe of 15 result positions with error names of 5 to 90 characters gave 445 changed of 1290 cases before the fix and none after it. The positions are a declaration with 0 or 2 parameters, a block body, an effect body, a type alias, a parameter, a local closure, a curried result, a record field, and an effect function type. The three emit tests named with (F33) fail on main. Mutate on the changed lines kills 9 of 9 mutants. |
| BP2-35 | scan of fixtures | Fixed. The census test `tests/fixture_fmt_slow_test.ts` now asserts that `deno fmt` changes none of the 88 emitted modules. On 2026-11-29 a scan emitted 80 modules from 37 fixture projects and ran `deno fmt` on each. `deno fmt` changed 27 modules in 63 places (`diff -u` hunks). At v0.18.0 (`b68abe33`), it changed 33 modules in 97 places. No module has more places at `ca65447c` than at v0.18.0, so these are old gaps, not regressions. `fixtures/emit/sinks` has no `effektive.json`, and `schema-constructor-order.eff` is an error fixture. Findings F34 to F44 give the shapes. The census test `tests/fixture_fmt_slow_test.ts` now emits 88 modules from 20 projects and asserts the exact list of 28 that change. It adds `host-adapter-files` and `ir`, and it compiles `schema-constructor-order.eff` with its import. Each fix removes its modules from that list. |
| BP2-35 | finding F34 | Fixed. A schema transformation, as in `text.pipe(Schema.decodeTo(integer, SchemaTransformation.transformEffect({ decode: ..., encode: ... })))`, was on one line. `deno fmt` breaks each call and puts each property on a line of its own. The emitter now builds the calls from `callArguments`, the object from `bracketed`, and each conversion arrow with a body that moves below `=>`. The conditional `Option.isSome(...) ? ... : Effect.fail(...)` has the four layouts of `deno fmt`. Four tests in `tests/emit_test.ts` fail on the old code. A sweep of 672 generated transform and recursive cases, with names of 5 to 52 characters, gives 0 changes. With longer names, the cases hit F45. |
| BP2-35 | finding F35 | Fixed. A schema type with metadata, as in `(Schema.Codec<...> & { readonly "~type.make.in": ...; readonly "~type.optionality": ... })`, was on one line. It occurs in a result type, a binding type, a type alias, and a `Schema.make<...>` type argument. `deno fmt` puts each member of the intersection on a line of its own after `&`. In a result type, a binding type, and a type alias, `deno fmt` also removes the parentheses. In a type argument, it puts each parenthesis on a line of its own. When the members of a binding type take lines of their own, the value after `=` keeps the indentation of the members. A make input type and a codec type argument break their brackets when they do not fit with their `;` or `,`. A make input type moves below its label when it does not fit beside it. `schemaLabelDoc` and `schemaViewArgument` in `src/core/emit/types.ts` print these layouts. Three sweeps with decoded type names of 1 to 80 characters give 0 changes, and so does a sweep of 70 type aliases with names of 2 to 71 characters. One sweep compares each `Schema.make<` type-argument block with its indentation. One compares a result type, a parameter result, a binding, and a constant. The 15 schema fixtures in the census have no one-line intersection left. Their remaining changes are F57 and F60, so the census list does not change. |
| BP2-35 | finding F36 | Fixed. A recursive schema, as in `(() => { let $t0: ...; ... })()`, was on one line. `deno fmt` puts each statement on a line of its own. The `suspend` arrow body and its `)` move down together. The call `$t0 = (callback)($t1)` moves below the `=` when it does not fit beside it and the arrow head and body fit below. 74 generated recursive cases, with type names of 17 to 90 characters, give 0 changes. In `schema-recursive-wire.eff`, `deno fmt` still changes the types of `$t0` and `$t1`, which is F35. |
| BP2-35 | finding F37 | Fixed. A long union type stayed on one line, in a type argument such as the failure list of `Effect.Effect<...>`, and in a type alias such as `type RuleEncoded = ...`. `deno fmt` puts each member on a line of its own with a leading `|`. Fixed: a failure, requirement, or `Layer.Layer` services union in broken type arguments. Its members sit at the indentation of the argument, and a line that ends at column 80 stays flat. A sweep of 756 generated cases gives 0 changes, against 540 at the previous commit. The four portable-publisher modules are clean. Fixed after that: a union after `=`, `:`, or `=>` in a type alias, an encoded mirror alias, a record field, a parameter, and a function result, and a union result of `Effect.Effect<`. When it does not fit, `deno fmt` moves it to the next line, two columns deeper, with one `| member` on each line. After parameters, the parameters break first. A sweep of 1890 generated cases gives 0 changes. The order-lifecycle contracts module is clean. Fixed last: a union inside broken brackets, as the type argument of `Option.Option<`, `ReadonlyArray<`, or `Stream.Stream<`, or as a tuple element. This covers a parameter, a function result, and a record field. A probe of 640 generated cases gives 0 changes, against 229 at the previous commit. No test has `T | null` after a label, because no source reaches that form. |
| BP2-35 | finding F38 | Fixed. A last call argument that is an arrow stayed on the line of the call, as in `Stream.map(source, (s) =>`, when its body is a match chain that spans lines. `deno fmt` puts each argument on a line of its own. `fixtures/emit/unmatched` had it 3 times. With two or more arguments, `callArguments` now keeps the last arrow beside the call only when the line through the head of its body fits there, and keeps `)` after the body. An expression body without a hard line never moves below the arrow: the call is on one line, or each argument gets a line of its own. A sweep of 160 generated cases goes from 66 changes to 0. The census list loses `emit/unmatched/main.ts`. Four tests in `tests/emit_test.ts` fail before the fix. The rule is wider than the rule of `deno fmt`: from input on one line, `deno fmt` keeps the two-argument traverse of `fixtures/golden/traverse.ts` beside the call, with `Counter.use(($s) => ...)` below the arrow. The emitter now puts each argument on a line of its own. `deno fmt` keeps both layouts, so D12 holds. The dprint source did not show the exact rule. |
| BP2-35 | finding F39 | Fixed. In `axiomatic-hexagonal/quote`, `Effect.forEach(items, (item: LineItem) => InventoryPort.use(...), { ... })` kept the inner arrow on one line, and `deno fmt` broke its body. `deno fmt` puts each argument on a line of its own when the arrow does not fit beside the call, and keeps a last record beside the arrow when the line through `{` fits. An effectful `fold` has the same rule for `Effect.reduce`. A map with options and a fold now print through `callArguments` and `member`, so the call also breaks before its dot when the line through `Effect.forEach(` does not fit. A sweep of 480 generated map and fold cases gave 51 changes, against 225 at commit 11ab8c3c. All 51 were a map without options. That map now prints through `member` and `callArguments` too, with the F38 rule. A sweep of 150 generated two-argument maps goes from 82 changes to 0. The fixture census loses `quote` and gains no module. The second change, in `Effect.suspend(() => QuoteRepoPort.use(...))`, depended on the statements before it. The probable cause is that dprint decides the body of an arrow argument from the infos of its first pass, because `if_column_number_changes` is commented out at `generate.rs:1764` of dprint-plugin-typescript 0.96.1. `deno fmt` keeps a break after `(` that it finds in its input, so the layout with each argument on a line of its own is a fixed point in each measured case. |
| BP2-35 | finding F40 | Fixed. A binding with a `yield*` value moved the value below the `=`, as in `const ref: SynchronizedRef.SynchronizedRef<null> =`. `deno fmt` keeps `yield*` beside the `=` and breaks the call or the member access. Fixed: a builtin call such as `SynchronizedRef.make(x)`, `Effect.race(...)`, or `Option.none()` was plain text, so it could not break before its dot. It now prints through `member`. A `member` call whose tail cannot break, as `()`, now measures its line with the text after it, such as `;`. Sweeps: 308 block bindings give 4 changes, against 12 at commit 6415147e. 1116 typed bindings give 32, against 80. 180 builtin calls give 16, against 30. The census has the same 17 modules, with 8 fewer changed lines in `schema-constructor-metadata` and `schema-nullable-optional`. Fixed: a type with type arguments moved below its colon when the line through `<` fit and the line through ` =` did not. `deno fmt` breaks the type arguments, as in `SynchronizedRef.SynchronizedRef<\n  number\n> =`. `singleArgument` measured the type without the ` =` after it. `typeDoc` now takes a trail, the text after the type on its line: ` =` for a binding and `,` for a tuple element. Both sweeps then give 0 changes, and the census does not change. Fixed after that: a schema decode or encode, as in `Schema.decodeUnknownEffect(schema)(input)`, was plain text, so its binding moved it below the `=`. It now prints through `member`, with each argument list from `callArguments`. A sweep of 46 decode bindings and arguments gives 0 changes, against 19 at commit 9efea582. The census loses the `axiomatic-hexagonal/quote` instance and gains no change. Closed after that: a probe had found `updateRef(v, (n) => n + 1)` with a long name in 14 of 60 cases, and that probe was not kept. A new probe of 120 cases, with expression and block bodies and names of 5 to 64 characters, gives 0 changes at commit dcb16992, against 35 at commit 6415147e. |
| BP2-35 | finding F41 | Fixed. An object argument with an arrow property stayed on the line of the call, as in `Effect.catchTags({ "contracts#TransformFailure": (error) =>`. `deno fmt` puts each property on a line of its own when one property spans lines. The cause: the hard line of the property was inside an `alt`, and `hasHardLine` skips it, so the object group stayed flat. `bracketed` now breaks an object when an item spans lines in each layout (`spansLines`). An array keeps a hugged element on its line, as `deno fmt` does. A sweep of 133 generated catch tables, records, and option matches gives 5 changes, against 26 at commit 195be50d. The 5 are F48. The stream-processor module is clean. |
| BP2-35 | finding F42 | Fixed. A conditional broke before `?` when its alternate was a call that spans lines, as in `return done\n  ? Option.none()\n  : Option.some<Pair>([`. `deno fmt` keeps `done ? Option.none() : Option.some<Pair>([` on one line. The rule of `deno fmt`: the conditional stays flat when it fits. Else, when `: <alternate>;` fits on its own line, `?` and `:` go on lines of their own. Else, when the text up to the opening bracket of the alternate fits, the conditional stays on one line and the alternate breaks inside its brackets. A parenthesized arrow alternate always takes the separate lines. A sweep of 392 generated cases gives 0 changes, against 220 at the previous commit. A sweep of 300 cases with type arguments, records, and arrays gives 0 changes, against 44. Ten tests in `tests/emit_test.ts` cover the four rules and the alternate kinds. `contextual-options.eff` is clean. |
| BP2-35 | finding F43 | Fixed. A tuple type that did not fit broke inside an element, as in `(): readonly [ReadonlyArray<() => Effect.Effect<\n  Int\n>>, Int] =>`. `deno fmt` puts each element of the tuple on a line of its own. A tuple type now breaks at its brackets, and an element that does not fit on its line breaks its type argument. A sweep of 225 generated tuple types in results, parameters, aliases, record fields, and effect results gives 2 changes, against 89 at commit 195be50d. In the last 2 cases, an element of a result tuple ended at column 80, and `deno fmt` broke it because of its trailing comma. The F40 fix of `singleArgument` measures the element with its comma. The sweep now gives 0 changes. |
| BP2-35 | finding F44 | Fixed. A curried closure with an array body moved the body below the arrow, as in `(): () => ReadonlyArray<...> => () =>\n    [() => Effect.succeed(1)];`. `deno fmt` keeps the `[` beside the last arrow. An arrow chain now treats an array body like an object body. A sweep of 300 generated chains with array, tuple, and object bodies, in declarations and arguments, gives 0 changes, against 115 at commit 7101cb63. The census list no longer has `fixtures/emit/lift-containers`. |
| BP2-35 | finding F45 | Fixed. A constant with a long name kept a generic type annotation beside its colon and broke the type arguments, as in `export const <60 characters>: Schema.Codec<\n  Text,`. `deno fmt` moves the whole type below the colon when the type fits there, as in `export const <60 characters>:\n  Schema.Codec<Text, Text, never, never> = Schema.toType(Text);`. A module constant now shares the type layout of a local binding, and its value prints in break mode. A sweep of 180 generated constants, with names of 5 to 90 characters, gives 0 changed cases, against 116 at 50cf7110. A value whose callee is plain text, as `Schema.Struct({`, keeps a broken type when its opening does not fit. That form is a fixed point of `deno fmt`, but the one-line form breaks at the dot, as in `= Schema\n  .Struct({`. |
| BP2-35 | finding F46 | Fixed. A conditional whose consequent holds a hugged arrow with a block, as in `Some((x: Int): Int => { ... })`, stayed on one line as `ttt ? Option.some<...>((x: Int) =>`. `deno fmt` puts `?` and `:` on lines of their own. The cause: the hard lines of the consequent are only inside an `alt`. `hasHardLine` skips an `alt`, and `fits` stops at the first hard line, so the group printed flat. `conditionalPair` now forces the separate lines when the consequent spans lines in each layout (`spansLines`). `spansLines` also covers a consequent with a hard line, so the guard no longer calls `hasHardLine` on it. A sweep of 270 generated conditionals gives 3 changed cases, against 21 at 54ef0970, with no new changed case. The 3 cases are F50. |
| BP2-35 | finding F47 | Fixed. A parenthesized `yield*` call alternate broke before `?`, as in `return ttt\n  ? []\n  : (yield* g(`. `deno fmt` keeps `ttt ? [] : (yield* g(` on one line. A parenthesized alternate now has the head of the expression inside it. A sweep of 189 generated conditionals gives 0 changed cases, against 11 at d766153c. |
| BP2-35 | finding F48 | Fixed. A declaration whose result type breaks kept a call with a block arrow beside its arrow, as in `): Stream.Stream<Int> => Stream.map(source, (s) => {`. `deno fmt` moves the call to the next line, as in `): Stream.Stream<Int> =>\n  Stream.map(source, (s) => {`. A call with a broken object argument had it too, as in `): Int => Option.match(o, {`. A probe shows that `deno fmt` moves each expression body that spans lines below its arrow, also after a header on one line. The rule is in `gen_arrow_body` of dprint-plugin-typescript 0.96.1: when the body spans lines, the arrow gets a newline. A block, a parenthesized expression, and an array stay beside the arrow. The cause: a hard line inside an `alt` does not break the group of the arrow body, so a call through `callArguments` stayed beside the arrow when its first line fit. The body group now breaks when each layout of the body spans lines. Of 19 earlier layout sweeps, the F58 sweep goes from 10 to 0 changes, the F41 sweep from 5 to 0, and the F38 sweep from 90 to 66. The other 16 sweeps keep their counts, and each changed case also changed at commit f7e667c2. The 66 F38 cases left wait for D7. The fixture census keeps the same 16 modules and the same 2657 removed lines. The changed line has no operator, so the mutate tool makes no mutant on it. A revert of the line fails 3 tests. |
| BP2-35 | finding F49 | Fixed. A conditional whose alternate calls a lifted arrow kept the test on one line, as in `flag ? effFn : (($t0) => () => Effect.succeed($t0()))(`. `deno fmt` puts `?` and `:` on lines of their own. Commit d766153c has the same defect. Mutation testing of the F47 fix found it. A call of a parenthesized arrow now has no head. |
| BP2-35 | finding F50 | Fixed. A conditional whose alternate calls a function with type arguments and an arrow argument stays on one line, as in `ttt ? Option.none() : Option.some<(a: Int) => Effect.Effect<Int>>((x: Int) =>`. `deno fmt` puts `?` and `:` on lines of their own. Without type arguments, as in `Option.some((x: Int) =>`, `deno fmt` keeps the conditional on one line. A one-line probe on 2026-11-29 shows both forms. The F46 sweep has it in 3 of 270 cases. A grid of 2400 generated conditionals on 2026-11-29 shows that type arguments are not the cause: `(yield* g((x: Int) =>` has it too. `deno fmt` keeps the conditional on one line only when the arrow body is a call that does not fit at the indent of the separate lines, and the first line up to `=>`, a space, and the callee of the body take at most 81 columns. A binary body always goes to separate lines. The limit of 81 is measured, but the `dprint` source does not explain it. When the conditional stays on one line, `deno fmt` also breaks the arguments of the body call, as in `=>\n      Effect.succeed(\n        $int(...),\n      )`, even when the body fits flat at its own indent. A probe on 2026-11-29 shows this for bodies of 79 to 90 columns at indent 6. A body of 78 columns goes to separate lines. The probable cause: `dprint` keeps the result "the body spans lines" from an earlier pass at the deeper indent, and the newline after `=>` clears the save point before `:`. An instrumented `dprint` can confirm it. After the F52 fix, the F50 sweep has 12 cases of F50. The fix has two parts. First, the `alt` doc that `callArguments` returns carries the arrow that it prints in place, in its `hug` field. `huggedArrow` reads that field from the call doc. So a call alternate, as `Option.some<...>((x: Int) =>`, gets the arrow rule of F51: the head runs through the head of the body. Second, a conditional whose alternate spans lines in each layout now breaks its group. Before, the fit test of the group ended at the first line of the broken arrow body, after `=>`, so the group stayed flat and never tested the line through the head. The F50 sweep goes from 12 changes to 1, and the F46 sweep goes from 3 to 0. The other sweeps keep 0 changes, and the census is unchanged. A test in `tests/emit_test.ts` fails before the fix. The last case is the quirk above: a body that fits flat at its own indent, but not two levels deeper with `);`. `deno fmt` breaks the arguments of that body, and the emitter keeps them flat. That window is 6 columns wide. The second fix makes a copy of the alternate in which the arrow body forces its first bracket to break. `conditionalPair` finds the body in the alternate by object identity. It uses the copy only when the body does not fit below the arrow. A one-option `alt` keeps the forced bracket from breaking the group of the conditional. The F50 sweep goes from 1 change to 0, and the grid of F65 goes from 88 changes to 38. A grid of 5040 alternates, half `Option.some` calls and half parenthesized arrows, goes from 80 changes to 0. All 80 are parenthesized arrows. A grid of 90 `Option.some` calls with a pure arrow goes from 13 changes to 0. The F41, F43, F44, F46, F47, F51, and F55 sweeps keep 0 changes. A test in `tests/emit_test.ts` fails before the fix. |
| BP2-35 | finding F51 | Fixed. A conditional whose alternate is a parenthesized arrow put `?` and `:` on lines of their own, as in `flag\n  ? g\n  : (($t0: Int) =>`. `deno fmt` keeps `flag ? g : (($t0: Int) =>` on one line only when two conditions hold. First, the body does not fit flat below the arrow of the separate lines, two levels deeper than the test. Second, the line through the head of the body, as `=> Effect.succeed(`, fits in 80 columns. Then the body moves below the arrow. Probes on 2026-11-29 measured this rule. In the one-line layout, `deno fmt` also breaks a body that fits in a window of 2 columns. The printer cannot express that case, and no generated case has shown it. `exprEmitterConditional` now gives the head and the body of an arrow alternate of a pair to `conditionalPair`, and `conditionalPair` applies the rule. The F51 sweep emits 78 conditionals and gives 10 changed cases, against 20 before the fix, with no new changed case. A probe of 104 conditionals with curried, record-body, array-body, and effectful arrow alternates gives 11 changed cases, against 28, with no new changed case. The F50 and F46 sweeps stay at 12 and 3 changed cases. The remaining cases are F54 and F55. Mutation testing kills 6 of 9 mutants of the changed lines. The other 3 are equivalent, and each has a register row. The first version of this row called them one mutant. That was wrong: the tool swaps the operator of each nested node, so each row is a different mutant. |
| BP2-35 | finding F52 | Fixed. A conditional whose alternate calls an arrow with a block, as in `(() => {\n ... })()`, put `?` and `:` on lines of their own. `deno fmt` keeps `ttt ? [] : (() => {` on one line when that line fits in 80 columns. A probe shows the change between 80 and 81 columns. There were two causes. `headOf` had no head for a called block. The fit test of `: <alternate>` on its own line passed at the first hard line, so it could not tell that a called block does not fit there. A called block now has the head `(() => {`, and `conditionalPair` skips the fit test for an alternate that spans lines. The F50 sweep emits 117 generated conditionals and gives 12 changed cases, against 57 before the fix, with no new changed case. The 12 cases are F50. The F46 sweep stays at 3 changed cases. Mutation testing kills 2 of 2 mutants of the changed lines. |
| BP2-35 | finding F54 | Fixed. A lifted arrow that is called at once as an argument, as in `Effect.succeed(((x: Int) => body)($t0))`, did not have the layout of `deno fmt`. `deno fmt` keeps `((x: Int) => body)(` on one line when it fits, and puts `$t0,` on a line of its own. When the body moves below the arrow, `deno fmt` indents the arguments one level deeper, from the line of the body. A broken comparison in an arrow body indents its second line, but a broken arithmetic or logical run does not. The emitter had three causes. The call `(arrow)($t0)` was plain text, so its arguments could not break. The arguments did not get the extra indent when the body moved below a single arrow or below the last arrow of a curried arrow. A comparison run on a line of its own used the form without indent. The indent rule for a broken binary comes from `get_allow_no_indent` in dprint-plugin-typescript 0.96.1, and a `deno fmt` probe agrees with it. The F51 sweep goes from 10 to 0 changed cases, and the F51 probe goes from 3 to 0. The F50, F46, and F55 sweeps keep their counts of 12, 3, and 0, with no new changed case. Mutation testing of the changed lines kills 6 of 6 mutants. |
| BP2-35 | finding F55 | Fixed. A conditional whose alternate is an effectful arrow with the body `Effect.gen(function* () {` put `?` and `:` on lines of their own. `deno fmt` keeps `ttt ? ggg : ((x: Int) =>` on one line and moves the body below the arrow, when the line through the `{` fits in 80 columns. A probe shows the change between 80 and 81 columns. The cause was that `headOf` read only the last part of `Effect.gen(function* () { ... })`, the `)`, and so gave no head. A call whose last argument ends with a block now has the head up to the `{`. This rule replaces the special case of the called block (F52). The F51 probe of arrow alternates goes from 11 to 3 changed cases, and the 3 cases are F54. The other sweeps keep their counts, with no new changed case. Mutation testing of the changed lines and of `arrowAlternate` kills 8 of 11 mutants. The other 3 are the `arrowAlternate` rows of F51. |
| BP2-35 | finding F56 | Fixed. A parameter whose one-argument type did not fit stayed on one line, as in `x: Option.Option<Option.Option<T>>,`. `deno fmt` breaks its type argument, as in `x: Option.Option<\n    Option.Option<T>\n  >,`. The cause: a parameter type got no trail, so `singleArgument` measured it without its comma. Function parameters, function type parameters, closure parameters, and lifted parameters now give their type the trail `,`. A sweep of 336 generated parameter types gives 0 changes, against 187 at commit 9efea582. A sweep of 36 lifted parameters gives 0 changes, against 20. The other layout sweeps and the fixture census give the same results as at commit 9efea582. The mutate tool makes no mutant on the four changed lines, and a revert of each line fails its own test. |
| BP2-35 | finding F57 | Fixed. A schema optional or default transformation is one line of text, as in `Schema.decodeTo(Schema.toType($t1), { decode: SchemaGetter.transformOptionalEffect(($t2) => { ... }), encode: SchemaGetter.passthrough() })`. `deno fmt` breaks each call and puts each property and statement on a line of its own. The emitter builds this line from text in `src/core/emit/families/schema.ts`. The census has 75 removed lines that contain `SchemaGetter.` or `withDecodingDefault`, and some of them also hold the F35 intersection. A call in the default callback breaks when it can, because the text after it never fits, and `deno fmt` keeps that break. Since the F40 decode fix, `Schema.decodeUnknownEffect(text)("x")` in a default callback breaks before `"x"`. A sweep of the five forms inside struct fields gives 330 cases, and each case also holds the F35 intersection `Schema.make<(... & { ... })>(`. F35 is fixed, so the F57 layouts can now be checked. The argument of `Schema.make<...>(`, as `Schema.Struct({ ... }).ast`, also stays beside `>(` when it spans lines, and `deno fmt` puts it on a line of its own. In the census, 78 of the 79 changed statements hold a transformation. The other one is F60. The view argument, the constructor default, and the three key defaults now print through `member`, `callArguments`, and the `ExprCore` builders `arrowOf`, `conditional`, and `called`. A member access on a base that spans lines keeps the call on the last line of the base. A sweep of these four forms gives 0 changes in 300 cases, with type names of 1 to 50 characters and default texts of 1 to 50 characters. The census list went from 15 to 9 modules. The null-to-missing-key form, the optional transformation, and the optional-from-required form now print in the same way. A sweep of these three forms gives 0 changes in 300 cases, with type names and parameter names of 1 to 50 characters. The census list went to 2 modules. From flat input, `deno fmt` sometimes hugs `text.pipe(Schema.decodeTo(exact, {` and sometimes does not, and both layouts are fixed points. The emitter does not hug it. |
| BP2-35 | finding F58 | Fixed. An effectful `filter` printed `Effect.filter<...>((n: Int) =>\n    ...)(xs);` from text in `src/core/emit/expr.ts`. `deno fmt` keeps the arrow on one line and breaks the second call, as in `(\n    xs,\n  );`, when the arrow fits. When the body of the arrow moves below the arrow, `deno fmt` moves `)` below the body too, as in `)(items);`. The F39 sweep found this shape, and commit 11ab8c3c has it too. The filter now prints through `member` and two `callArguments` calls, so it also breaks before its dot when the binding cannot hold `Effect.filter<`. A sweep of 320 generated filters gives 10 changes, against 292 at commit a550964d. All 10 are F48. A sweep of 31 binding names gives 0 changes. The fixture census keeps the same 16 modules. |
| BP2-40 | BP-O11, BP-N71, IV-H57, IV-H56, IV-H69, BP-O04, BP-N75, BP-N18, IV-H66, BP-A29 | Each revert check used H, because the R reverse did not apply or broke the type check. The BP-O11 defect is in `src/host/save_round.ts`. The R reverse of BP-A29 deletes the export that the test imports. No law found a counterexample on main. |
| BP2-42 | BP-B04, IV-H78, BP-B05, BP-B07, BP-B08, IV-H51, IV-H53 | The R reverse of `330671ba` does not apply to `src/lsp/server.ts`, so each check used H. A send port that throws now propagates out of `handle` (BP-B04). After `exit`, a request still gets one `invalidRequest` error (BP-B05). The fix tests of BP-B04 to BP-B08 are in `tests/lsp_server_test.ts`. The generator is `tests/support/lsp_session_gen.ts`, not `randomEventSequence`. No law found a counterexample on main. |
| BP2-43 | BP-O53, BP-B09, BP-B10, BP-B11, BP-B12, IV-H52, IV-H54, IV-H55, IV-H75 | Each revert check used H, because R does not apply. `randomEventSequence` sends URIs outside each project, and `randomFileTree` makes no nested projects, so the driver `tests/support/lsp_project_gen.ts` generates both. L2 checks only publishes without a version, because a publish with a version can repeat the list of the client. BP-B10 is seen only in the `published` map. No law found a counterexample on main. |
| BP2-43 | `330671ba` hunk in `#attach` | Removing `this.#logged.delete(key)` from `#attach` in `src/lsp/projects.ts` failed no law. The directed test "an orphan that joined a project and lost it again logs once more" in `tests/lsp_server_test.ts` fails without the hunk and passes with it. |
| BP2-35 | finding F59 | Fixed. A layer method parameter and an `unfold` state parameter kept a one-argument type on one line when only its comma went past column 80, as in `$t1: Option.Option<T>,`. `deno fmt` breaks the type argument. The cause is the F56 cause at two sites that the F56 fix missed: `layerStructural` in `src/core/emit/families/layer.ts` and the `unfold` path in `src/core/emit/families/stream.ts` gave the parameter type no trail. Both sites now give the trail `,`. A sweep of 120 generated layer and `unfold` parameters gives 0 changes, against 68 at commit 7ce79db1. The 19 other layout sweeps and the fixture census give the same results as at 7ce79db1. |
| BP2-35 | finding F60 | Fixed. The assignment of a recursive schema, as in `  $t0 = ((self: Schema.Codec<TaggedNode, TaggedNode, never, never>) =>` in `schema-optional-union.eff`, stayed beside `=` when its first line fit. `deno fmt` keeps the call beside `=` only when the first line of the arrow body, as `Schema.Union([`, also fits beside the arrow. Else the call moves below `=`. When the arrow body fits below the arrow only without `($t1);`, `deno fmt` puts `$t1` on a line of its own. `recursiveAssignment` (`src/core/emit/families/schema.ts`) had two causes. The F36 rule tested only an arrow body that fits on one line. A fit test stops at the first hard line, so a body that always spans lines, as an optional key with metadata, passed the one-line test of the whole statement. `recursiveAssignment` now tests the first line of the arrow body beside the arrow, and skips the one-line tests when `spansLines` marks the body. A sweep of 350 generated recursive schemas gives 26 changes, against 44 at commit ded729fb. Each of the 26 is F63. The fixture census gives 0 changed modules, and the F36 sweep gives the same 42 changes as at ded729fb. |
| BP2-35 | finding F61 | Fixed. The F57 census of `schema-recursive-adapters.eff` found two F35 layouts that the one-line text of F57 hid. A parameter type with metadata, as in `$t3: Schema.Codec<...> & {` in a null-key adapter, stayed beside its name when its codec broke. `deno fmt` moves it below the colon and puts each member on a line of its own after `&`. A member of a metadata record at deep indentation, as in `readonly "~type.constructor.default": "no-default";` at column 30, passed column 80. `deno fmt` moves the value below the colon. The new `parameterDoc` (`src/core/emit/types.ts`) prints a parameter through `schemaLabelDoc` for a Schema type with metadata, and through `property` for other types. The seven parameter sites use it. `metadataObject` and `withoutConstructorDefaultArgument` print each member through `property`. Before, the layer method and `unfold` state sites kept a type that did not fit beside its name on the same line. A sweep of 176 generated parameters and struct depths gives 24 changes, against 156 at commit a19cafa2. Each of the 24 is F62. A sweep of 62 layer and `unfold` parameters gives 0 changes, against 13 at a19cafa2. The two F57 sweeps of 300 cases each stay at 0 changes. |
| BP2-35 | finding F62 | Fixed. A union type argument of `Schema.Codec<`, as in `T | null,` at deep indentation, stayed on one line past column 80. `deno fmt` puts each member on a line of its own after `|`. The F37 fix did not cover the codec type arguments. The F61 sweep found this layout in 24 of 176 cases, both at commit a19cafa2 and at commit 67176f82. `schemaCodecDoc` (`src/core/emit/types.ts`) now prints the decoded and encoded types through `bracketedType`, as the tuple elements do. The F61 sweep gives 0 changes. The F37 sweep of 1,890 cases, the layer and `unfold` sweep, and the two F57 sweeps stay at 0 changes. |
| BP2-35 | finding F63 | Fixed. The F60 sweep found a struct field of a recursive type schema whose `Schema.suspend(...)` value does not fit beside a long label, as in `fxxx: Schema.suspend((): Schema.Codec<Node, NodeEncoded> => Node)`. The emitter moved the value below the label. `deno fmt` breaks at the last break point before the end of the line. When `Schema.suspend((): Schema.Codec<` does not fit, the arrow takes a line of its own after `suspend(`, with a trailing comma. When `Schema.suspend(` does not fit, the call breaks before `.suspend`. The value moves below the label only when `Schema` does not fit. The suspend doc of `schemaDoc` was text with one break in the arrow, so the probe of `property` measured the whole call. The new `suspendDoc` (`src/core/emit/types.ts`) gives the two other layouts. A sweep of 300 generated fields, with plain, array, optional, and struct values and labels of 1 to 75 characters, gives 0 changes, against 26 at commit 6c8939a9. The F60 sweep gives 0 changes, against 26. The F57, F61, and F37 sweeps stay at 0 changes, the F36 sweep gives the same 42 changes, and the fixture census stays empty. |
| BP2-35 | finding F64 | Fixed. The F36 sweep found a constant whose type breaks and whose value opening does not fit beside the last line of the type, as in `> = txxx` with a name of 77 or more characters, followed by `.pipe(`. `deno fmt` moves the value below the `=`. The emitter kept it beside. This is not PH24, which is a long name before the colon. The probe of `exprEmitterBinding` (`src/core/emit/expr.ts`) measured the first line of the broken type, so it passed. A first fix put the choice behind `ifBroke` on a group around the type. The type then measured the value below `=` and stayed flat, so the F36 sweep gave 48 changes. The fix puts the choice behind an empty forced group after the type. The type is measured with the value beside `=`, and the value moves below only when its opening does not fit after the printed type. The F36 sweep gives 0 changes, against 42 at commit 056067bb. The F57, F60, F61, F63, and F37 sweeps stay at 0 changes, and the fixture census stays empty. |
| BP2-35 | finding F65 | Fixed. A grid of 1530 conditionals in the shape of the F50 case c41 found a call alternate whose arrow body fits below the arrow, as in `: (yield* g((x: Int) =>\n        Effect.succeed(...)\n      ));`. `deno fmt` puts `?` and `:` on lines of their own. The emitter kept the conditional on one line. `conditionalPair` measured the body below the arrow with `);` after it, but a call with one argument puts its `)` on the next line. The arrow alternate now gives the text after its body: `);` for a parenthesized arrow, and nothing for a call. The grid goes from 138 changes to 88. The F41, F43, F44, F46, F47, F50, F51, and F55 sweeps keep their counts. Of the 88 cases, 50 are the open part of F50. The other 38 have a test name of 26 characters, where the line through the callee of the body is 81 columns. They are finding F66. |
| BP2-35 | finding F66 | Fixed. `deno fmt` keeps the head of an arrow alternate beside the test of a conditional past column 80, as `return ttt ? [] : (yield* g((x: Int) =>` at column 82. The extra room is two columns for each enclosing arrow whose body is below its arrow. An arrow whose body is the conditional itself clears the count. A block body, a broken call argument, a conditional arm, and a declaration value add nothing. A call alternate without an arrow, as `Effect.map(`, keeps the limit of 80. Probes with `deno fmt` on 2026-11-29 give this rule. The cause in `dprint` is not confirmed. An earlier version of this row said that a parenthesized arrow alternate and an `Option.some` alternate keep the limit of 80. That was wrong: in those probes the conditional was the direct body of an arrow, so the count was 0. The fit test also read the head of a parenthesized call alternate without its `(`. Now the `beside` test of `conditionalPair` uses `ifFitsPastBodies` for an arrow alternate, the body of `exprEmitterArrow` counts through `arrowBody`, and the head has the `(`. Four grids of 924 cases each go from 0, 0, 14, and 84 changes to 0. The c41 grid goes from 38 to 0. The F50 grids 3 and 5 go from 2 and 1 to 0. The F41, F43, F44, F46, F47, F50, F51, and F55 sweeps stay at 0. A grid of 34 call alternates without an arrow stays at 0, and the fixture `emit/schema-recursive-adapters.ts` keeps its fixed point. Only `exprEmitterArrow` counts a body. The arrow chains, the checked entry, the handler entries, and the schema filter do not count, and no probe measured them. |
| BP2-35 | known shape PH23 | Fixed. `deno fmt` puts the type argument of `Option.some<...>(` on lines of its own between `<` and `>` when it does not fit. A direct record type stays beside the brackets. An array of records, a tuple, and a function type break the brackets. `callTypeArgument` in `src/core/emit/types.ts` gives this layout. A grid of 195 cases goes from 104 changes to 2, and both are F67. The four F66 grids and 13 sweeps stay at 0. The earlier notes that an optional field gives PH23 were wrong: at cde53834, 208 of 224 optional-field cases changed in an intersection type, and at d2df7d59 none change. |
| BP2-35 | finding F67 | Fixed. In a binding, `deno fmt` breaks the value before its dot when `Option.some<` does not fit beside the `=` and `Option` does, as in `= Option\n    .some<ReadonlyArray<T>>([x]);`. The emitter moved the value below the `=`. A `member` doc for every `Some` would break 4 tests of F42 and F50, because `headOf` in `src/core/emit/emitted.ts` gives no head for a member access. Now `Some` gives a member doc in the new `assigned` field of `Emitted`, and only `exprEmitterTempBind` and `exprEmitterBinding` print it. A grid of 287 `Option.some` cases in a local binding and a top-level constant goes from 19 changes to 4, and all 4 are F68. The PH23 grid goes from 2 changes to 0. |
| BP2-35 | finding F68 | Fixed. `deno fmt` never breaks a tuple type argument inside `<...>`. From one line, it keeps a type that fits with its ` =` on one line and moves the value below the `=`, as in `Option.Option<readonly [A, B]> =\n  Option.some<readonly [A, B]>([1, 2]);`. The emitter chose the bracket layout of `singleArgument` (`src/core/emit/types.ts`) with a fit test up to the trail. Then the printer measured the tuple group with the value beside the `=` and broke the tuple inside the brackets. `deno fmt` changed that output to `Option.Option<\n  readonly [\n    A,\n    B,\n  ]\n> = ...`. The new `ifFitsFlat` in `src/core/emit/doc.ts` prints the branch that fits in flat mode, and `singleArgument` uses it. The F67 grid goes from 4 changes to 0 of 287. A grid of 164 tuple cases (a typed local binding, a tuple constant, `ReadonlyArray` and `Option.Option` of `ReadonlyArray` of a tuple) goes from 4 changes to 0. A grid of 468 constants and local bindings with names of 30 to 80 characters gives 0 changes. The PH23 grid stays at 0 of 195, and the four F66 grids stay at 0 of 924 each. |
