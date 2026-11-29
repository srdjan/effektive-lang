# Testing

This file describes the test system. It states what each oracle proves and what each oracle can miss. [development.md](development.md) lists the commands, and it describes the fixture conventions.

## Test layers

| Layer | Command | Rule |
| --- | --- | --- |
| Fast | `deno task test` | The suite runs with `--allow-read` only. A test starts no subprocess, and it runs in under one second. |
| Slow | `deno task test:slow` | A test file is named `*_slow_test.ts`. A test can start a subprocess. |
| Gate | `deno task check` | The task runs the format check, the lint, the type check, and both suites. Run it before each commit. |
| Installation | `deno task test:installation` | The task checks reproducible packaging and offline installation. |
| Editor | `deno task test:vscode` | The task runs installed VSIX acceptance in a local VS Code application. |
| Browser | Browser automation or a manual session | A person or an agent runs a real user flow against the running page. |

A fast test time varies with machine load, so one run proves little. To check the one-second rule, run the fast suite three times, and keep the minimum of each test.

## Time in tests

A test must not assert wall-clock time. The result of such a test depends on machine load, and a failure then does not mean a defect. A test that measures a delay runs under `TestClock` from `effect/testing`, and it asserts the exact value. See `tests/retry_options_slow_test.ts` and `tests/repeat_slow_test.ts`.

A real timer is acceptable in one case: two timers race, and they start together. Their order then stays the same under load. A lower bound on elapsed time is also acceptable, because a timer does not fire early.

## Oracles

Each oracle covers a limited set of inputs. A pass proves the result for those inputs only.

The independent validator is a test oracle. No product path runs it, and no entry point exports it. A test imports `validateProject` from `src/core/validate_project.ts`. A test that holds a revision calls `validateRevision` in `tests/validate_helpers.ts`. A test that builds a directory calls `validationProblems` in the same file.

| Oracle | Update task | What it proves | What it can miss |
| --- | --- | --- | --- |
| Golden files in `fixtures/golden/` | `deno task golden:update` | The exact TypeScript of the generated example modules, the host companion, and the `traverse` fixture | Each other program |
| Forged IR fixtures in `scripts/validate_fixtures.ts` | None: built in memory | The validator rejects each forged IR in the fixture list | A forged form that the list does not hold |
| Surface snapshot in `fixtures/surface/` | `deno task surface:update` | The command-line and language server records | The records run in memory, so process and file behavior stay outside |
| IR snapshot in `fixtures/ir/` | `deno task golden:update` | The IR, emitted text, source map, and interface hash of the examples and two more cases | It reaches only part of the expression kinds |
| Lexer snapshot in `fixtures/lex/` | `deno task lex:update` | The tokens of a seeded random corpus of strings | Input that the corpus does not hold |
| Unfired rejection sites | None | A fast test fires each direct validator rejection | The match is textual, so a rejection through another helper is not listed |
| Website IR in `tests/ir_site_slow_test.ts` | `scripts/site_ir.ts` | The sibling `typed-ir.ts` equals the generated text byte for byte, and passes `deno check` alone. The sibling `log.ir.json` equals `fixtures/ir/example/log.ir.json` byte for byte | A `git archive` export has no sibling, so the test is ignored there |
| Website examples in `tests/website_examples_slow_test.ts` | `fixtures/website-examples.json` | Each website example gives its listed diagnostics, and it builds with `--tsc` | A snippet in an HTML page is not checked. A `git archive` export has no sibling, so the test is ignored there |

An update task writes what the current code gives. So an update can hide a defect. The reviewer must read each fixture diff, and a change needs a reason in the commit.

`tests/sourcemap_test.ts` exercises the public VLQ encoder of
`src/core/typescript.ts` against the independent decoder in
`tests/support/source_map_decoder.ts`. The decoder does not call the encoder, so
one coding error cannot pass both. Its regressions cover both safe-integer
boundaries, both signs, malformed overflow, and invalid encoder inputs.
`tests/sourcemap_overflow_test.ts` covers safe and overflowing accumulated
source-map positions. These tests cover only their listed inputs.

## What the strict target check catches

The strict target check is `deno task effektive build --tsc`. It runs `deno check` on the emitted code with strict mode. The table below states, for each defect class, whether this check catches the defect and which other kept oracle can catch it.

The evidence is the fault injections of the 2026-11-02 simplification rebase validation (decision SRD2, in git history). Fable injected faults into the checker. Astra injected faults into the IR.

| Defect | Strict target check | Other kept oracle |
| --- | --- | --- |
| A contract narrower than the body (a dropped failure or requirement) | Caught: TS2375 at the source line | - |
| A captured global | Caught | - |
| A contract wider than the body | Missed | Golden files, fixtures |
| A false rejection | Missed: the build stops before the check | Fixtures that must compile |
| A non-exhaustive `match` | Caught: the emitted guard takes `never`, so the unmatched variant gives TS2345 | - |
| A wrong execution mode | Missed | The emitter guard in `src/core/emit/expr.ts` |
| A wrong refinement proof | Missed: the type is `number` | Only the validator |
| An `int` literal `1.5` in IR | Missed | Only the validator |
| An extra failure in an inferred contract | Missed | Only the validator |

The check cannot see a wrong value that has a correct type. Do not use a pass of the check as proof of source semantics.

## Retained revisions

`tests/revision_isolation_test.ts` delays queries on retained revisions until after later definition edits. It compares independently validated IR, emitted text, mappings, and editor results with a fresh program. Its table census also checks cached-module reuse across rotating edits. The census bounds visible table identities. It does not measure retained bytes or garbage-collection timing.

## Playground output

`tests/playground_build_test.ts` checks lexical parent components without
deleting repository data. A repository child called `..scratch` stays
protected. The slow test checks supported external output and physical path
containment in a disposable repository. Its regressions cover selected root
aliases, internal directory links, and dangling links.

## Property tests

A property test generates its inputs from a literal table of seeds, with `makeRandom` from `scripts/lib.ts`. It asserts literal counts of each outcome, so it cannot pass with no effective input. A failure message prints the seed and the step.

| File | What it proves | What it can miss |
| --- | --- | --- |
| `tests/incremental_property_test.ts` | Eight seeds each compare 23 incremental revisions with fresh compilation and the older driver. Delayed queries preserve recorded results. | Each generated project has one feature module. Edits cover import policies and compatible host declarations, but exclude arbitrary configuration changes. |
| `tests/type_laws_property_test.ts` | Each generated type fits itself in the checker and validator. Plain assignment is transitive. Checker and validator results agree on generated pairs. | Generated pairs can omit rare shapes. Directed tests cover selected nominal, function, fiber, sealed, schema, and null boundaries. |
| `tests/predicates_property_test.ts` | Brute force confirms each `proved` and `disproved` result on a bounded domain. `verifyCertificate` accepts each certificate. `and` and `or` obey the identity and absorption laws. | The test does not judge an `unknown` result. |
| `tests/acceptance_property_slow_test.ts` | After seeded token edits, a program that the checker accepts lowers, validates, and emits. | The edits stay near the input programs. Only `.eff` files change. |
| `tests/division_property_slow_test.ts` | Four seeds and the safe integer limits give pairs to `div` and `%` in one subprocess. In BigInt, `div(a, b) * b + a % b` is `a`, `\|a % b\|` is less than `\|b\|`, and a nonzero `a % b` has the sign of `a`. No result is `-0`, and a zero divisor throws "division by zero" in both. | Only `int` values reach the two wrappers. The test does not judge the rounding builtins. |
| `tests/sort_property_slow_test.ts` | Four seeds give 120 arrays of records with few distinct keys to a keyed `sort` and to a plain `sort` in one subprocess. The result is a permutation of the input, the key sequence is ordered, records with equal keys keep their input order, and the argument is unchanged. | Only `int` keys reach the wrappers. A NaN key and a `string` key are in the runtime test only. |
| `tests/assignability_property_test.ts` | Tested on 8 seeds, not proved. A union fits a target exactly when each member fits, in the checker and the validator. Literal tables fix the answers for identities, tagged types, an `unknown` target, and sealed authority in the owner and in a foreign module. Alias chains of length 1 to 5 never change `fits`, also for `schema()` and a borrowed handle. A checked entry takes a closed-unit shape exactly when `fits` is true, through `Program` and through forged IR. | Identity bodies come from six fixed shapes. Closed-unit records have at most two fields. Alias chains over data go on leaves only. |
| `tests/ordered_sets_property_test.ts` | Tested on 8 seeds, not proved. `normalizeDiagnostics` is sorted, has no repeats, keeps the set, and is idempotent. `diagnosticDelta` gives the multiset differences, and is empty for diagnostics moved through edits that do not overlap. `formatDiagnostics` prints the same lines for each input order, also for two diagnostics that differ only in their notes. `sortedUnique` and `compareText` follow code-unit order. The validator set functions equal a `Set`, and `combine`, `sortedUnion`, and `without` obey the set laws. The serializer and `checkSerialization` accept the same effect sets. | Diagnostics come from a pool of six, with at most one note. The serializer check covers only `failures` and `requirements` of one constant. `diagnosticDelta` sees edits in one source only. |
| `tests/predicate_algebra_property_test.ts` | Tested on 8 seeds, not proved. `normalizeInteger` accepts exactly the text of `/^[+-]?[0-9]+$/`. `and`, `or`, and `not` give a flat normal form, and a second normalization changes nothing. `comparison` and `addLinear` equal integer arithmetic. A decided `entails` result stays the same at each larger budget. `predicateFromSource` has the truth table of a JavaScript evaluation of the same clause. | The domain is three variables in -3 to 3, plus wide values up to 50. Clause text uses one record input and offsets of 0 to 9. |
| `tests/syntax_lossless_property_test.ts` | Tested on 8 seeds, not proved (parse determinism on 4). Random lexer strings, random prefixes, and example and generated programs after six seeded transforms: `lex` does not throw, and its trivia and tokens tile the input. The printed tree equals the input. A node spans exactly from its first to its last child that is not a Newline token or a Missing node, an empty node has zero length, and the root spans the whole text. Two parses of one program agree. A string literal is rejected exactly when `JSON.parse` rejects it, and its value equals the `JSON.parse` value. Number text follows a literal table of leading zeros and duration suffixes. | Only one seed program has comments. `renameLocal` changes 16 of 160 texts. Duration integers have at most 9 digits, so the `syntax/005` limit has only a 10-row table. |
| `tests/paths_property_test.ts` | Tested on 8 seeds, not proved. `normalizeRelative` is idempotent and leaves no `.`, empty, or `..` segment. `moduleNameOf` inverts `modulePathsOf` for names with dots. `generatedSourceOf` equals the header pattern, and `generatedSourceOf(generatedHeader(s))` equals s. A `relativeSpecifier` result resolves back to its target. A generated import specifier gives one diagnostic or a module inside the root, against a stack resolver. Generated chain, cycle, DAG, and random import graphs load with the expected graph and cyclic set. | Paths use 3 plain directory names and 2 file names. The header oracle reuses the old pattern. Import specifier cases use 3 importers and 4 targets. Graphs have at most 8 nodes. |
| `tests/paths_property_slow_test.ts` | Tested on 8 seeds, not proved. For 240 generated trees with directory links and 30 operations each, `linkedMemoryFs` gives the same results and failure kinds as `denoFs` in a temporary directory, for `readText`, `writeText`, `remove`, `entryKind`, `kind`, `list`, and `absolute`. | Only directory links. Failure messages are not compared. Write failures come from structure only, not from permissions. Paths use 7 segment names. |
| `tests/typed_programs_property_test.ts` | Tested on 8 seeds, not proved. For generated operators over integer and number identities, text, boolean, refined, `Duration`, and `Instant` operands, the validator accepts each module that the checker accepts and rejects each forged operand pair that the checker rejects. A symmetric operator gives the same codes in both orders. A bare `int` is rejected in each `Duration` and `Instant` position, also in data builtins over unions. Swapped `if` branches give the same codes and joined type. An arrow binds to a generated function type with borrow flags exactly when it is assignable, inline or through aliases. An `attempt` parameter must accept `int`. Alias chains over an opaque host type pass as a borrow parameter. | Operands come from a pool of eight types. Branch joins cover `if` only. Borrow flags use one opaque type, and local arrows with a borrow flag are not tested (finding F3). The forged-IR check accepts any validator diagnostic. |
| `tests/parser_recovery_property_test.ts` | Tested on 8 seeds, not proved. For edited, cut, and shuffled programs in `.eff` and `.effi` mode, `parse` and each syntax query do not throw, and `kidsOf` is in source order. `hasProblem` is true exactly when an Error or Missing node exists, and then a syntax diagnostic exists. One corrupted declaration, also a nesting-limit error before a declaration error, leaves the later declarations equal. A literal table of 27 depths and chain lengths near 512 gives the syntax codes and node counts. Generated expression trees printed with the needed parentheses parse back to the same structure. `void` and `while` are rejected as pattern names and parse as record labels, and no lexer keyword gives `syntax/007`. | The corruptions are 7 fixed texts. Expression trees have depth 4 at most and no record, array, or arrow forms. The edit corpus has 20 programs. The census covers the parser-checked words, not the lexer reserved words. |
| `tests/revision_sequence_property_test.ts` | Tested on 6 seeds, not proved. For each of 4 profiles of 4 to 8 revisions (import edges with cycles and modules that leave and return, record unions in a new intern order, proofs near the limit of one module, and host order with a broken `effektive.json`), a delta `Program` and a full-set `Program` give the diagnostics, module names, lowered text, and emitted text of a fresh `Program`. A replay of each fork of a type table on a fresh table gives the same aliases, identity bases, and opaque flags. Trivia and body edits keep the interface hash, and `stripSpans` is idempotent. | Each sequence has at most 8 revisions on a 62-declaration project. The proofs profile is almost one fixed script. The fork law covers alias, identity, and opaque definitions only. The hash law covers one body edit and inserted trivia. |
| `tests/jsonrpc_property_test.ts` | Tested on 8 seeds, not proved. A frame stream with non-ASCII bodies, cut at random offsets and pushed through one reused buffer, decodes to the results of one whole push and to the JSON round trip of its messages. `encodeMessage` counts UTF-8 bytes in its header. Junk, bad or missing lengths, an open header block, bad JSON, and duplicate length headers each give one error, and the later frames decode. Random byte chunks never throw and give at most one result for each byte. `classifyMessage` gives the expected tag and id on generated JSON-RPC shapes. The params narrowers reject exactly the mutations of required fields and non-objects. | The retained byte count of the decoder is private, so its bound is only no-throw and progress. Bad frames are never adjacent. The decoder is not driven through the language server. Each mutation changes one node of one base. |
| `tests/type_table_property_test.ts` | Tested on 8 seeds, not proved. A description with permuted record fields, union members, failures, and capabilities interns to the same ref, with sorted unique node lists. `union` is flat, idempotent, commutative, and associative, and an error member absorbs it. Two tables with different earlier interning give equal canonical IR and `showType` text. A union target gives the answers of the separate queries, in the checker and the validator. An IR round trip keeps the IR. `referencedIds` equals an independent reader. `dataOnly` follows its recursive rule, and `unfold` stops at an opaque type and at a repeated alias. | A memo change that keeps each answer, such as BP-A54, is not visible. Generated types have depth 3 at most, and alias chains have 1 to 5 aliases. The memo law does not cover a lifted function type at the top. |
| `tests/type_depth_property_test.ts` | Tested on 8 seeds, not proved. A chain of each of 10 wrapped forms has the height d, measured with `exceedsDepth` and a naive count, up to 1500. A source program gives `declaration/012` exactly above 128 levels and never `type-mismatch/003`. Forged IR gives one depth report exactly above 1536 wrapper levels, up to 2100, and does not throw. A chain fits its transparent-alias form in both implementations from 255 to 1000 levels. Nested `Ref`, `Schema`, array, and option pairs of depth 2 to 40 get the oracle answer in both implementations in under 1 s. A printed list of ids qualifies each id whose short name another printed id shares. `showType` and `effectText` print the short name of each reserved identity. The `ids.ts` helpers invert the constructors and equal a regex oracle on malformed text. | The source chain has no function or `Schema` form. A depth above 512 is written only in IR. The memo laws use a wall-clock limit of 1 s, so they see only a large slowdown. The malformed-text oracles are regexes of the same rule. |
| `tests/data_shapes_property_test.ts` | Tested on 8 seeds, not proved. A literal at a foreign sealed record, tuple, array, or union member gives `sealed/001` in 4 contexts, and a local union member gives none. A foreign sealed array fails `map`, `filter`, `fold`, `traverse`, and `sort`, and a plain array passes. A record literal with brand-typed fields gets one answer for each order of 2 or 3 union members. An alias chain of 1 to 5 to an error rejects a record update in the checker and in forged IR. A `Some` value at an alias chain to an option is accepted, and a forged wrong value is rejected. A literal pattern fits int, Text, Duration, Instant, and literal-union subjects at alias depth 0 to 100 exactly when its literal belongs to the type, and the validator takes the lowered form. The forged validator rejects a literal pattern past the chain bound and a tag pattern whose tag field type is past the bound. For 5 subject types, `match` gives `pattern/001` and `pattern/002` exactly as an enumeration of the values against the first matching arm does. | Floats, boolean and null literal patterns, and nested patterns are not generated. The validator side of sealed literals is not tested. The cases past the bound are 4 directed ones. |
| `tests/edit_robustness_property_test.ts` and `tests/edit_robustness_property_slow_test.ts` | Tested on 8 seeds, not proved. After seeded token edits, truncations, and splices of a generated project, `Program.update` and `checkProject` return diagnostics without a throw, and each span lies within its file. A file with 1 to 200,000 error tokens gives that many diagnostics. One unresolved name in a builtin call or an arithmetic expression gives exactly one `unknown-name/001`, with no follow-up diagnostic. Hover, signature help, inlay hints, completion, definition, and references do not throw on edited programs, and no answer shows `<error>`. | The edits stay near one generated project and two programs with spreads. The counts 130,000 and 200,000 are in the slow file. Inlay hints answer only in one literal program, because the generated programs write each parameter type. The unresolved-name templates are 7 builtin calls and 10 arithmetic forms. |
| `tests/recursion_modes_property_test.ts` | Tested on 8 seeds, not proved. For 160 generated graphs of tagged records, aliases, and unions with `Option`, array, optional, and `unknown` fields, the checker gives `declaration/007` exactly when a brute force search finds a cycle of aliases alone, a cycle with no guard, or a cycle that reaches a type that is not data-only. The validator, run on forged IR, gives `validation/002` for the same graphs. `solveModeGroup` on 320 random monotone round functions ends in at most 32 rounds, each state contains the one before, the end state is the least fixed point and a fixed point of one more round, and a cap of 1 to 3 gives `settled: false` with `rounds` equal to the cap. For 80 recursive groups of `.eff` functions in 3 random declaration orders each, the solved modes and sets equal an oracle and do not change, and every exported function with a pending mode has a solved entry and a finished interface. A union alias with two alias paths back to itself gives `declaration/007` in linear time. | Graphs have at most 7 declarations, and the fields are only the forms `required`, `optional`, `array`, `option`, and `unknown`. A union inside a record field is not generated. The round functions have at most 6 members, 3 errors, and 2 capabilities. Group functions call 2 other members through nested `if`, and have one leaf each. |
| `tests/layout_invariance_property_test.ts` | Tested on 8 seeds, not proved. A newline at each allowed gap of generated record literals, constructor patterns, type applications, and `with` and `fails` clauses gives the tree, no diagnostics, and the interface hashes of the one-line form. A newline before `<` at the top level gives `syntax/009`, and a service import after an unfinished declaration stays an `ImportDecl`. Comments and whitespace between tokens keep the diagnostic codes and the interface hash, and move the spans. A rename of a local keeps the codes and the interface text. A permutation of declarations keeps the sorted diagnostics and the hash, also for schema forward references. A `using` or `finally` binder gives `declaration/001` exactly when it shares a scope. | Only the examples project has locals for the rename law. Trivia comes from 6 fixed pieces. Messages and related spans are not compared after trivia. The binder names come from a pool of 3. No seed program has a comment inside an `opaque type` or a `borrow` parameter, so `tests/modifier_decoding_test.ts` covers that case. |
| `tests/refinement_regions_property_test.ts` | Tested on 8 seeds, not proved. A refinement proved in the try body, a handler, the defect arm, or a finally body does not reach another region, in the checker and in the validator on forged IR. A refined expected type reads the binding of a handler or arm. Proving, keeping, and dropping steps agree in the checker and the validator for 5 sinks. A clearing step that stands between a proof and its sink makes the validator reject the forged proof. A positional builtin call keeps its proof when the refinement holds for every value. A proof about a released local does not prove another local with the same id in forged IR. A shorthand record field proves what the long field proves. | Clauses that hold at every point of the domain are skipped, except in the positional builtin law. Forged IR covers only the region, clearing, and released-local laws. The released-local law forges a duplicate local id by hand, because lowering never makes one. The laws use 5 sinks, 4 builtins that return `int`, small thresholds, and fixed program templates. |
| `tests/refinement_forms_property_test.ts` | Tested on 8 seeds, not proved. Over generated programs of six refinement forms, the checker diagnostics and the independent validator of the lowered IR agree. The forms are number spellings in a proof (decimal, float, exponent), error record fields, tagged record aliasing and nominal constructors (including length), closed units in a checked input, the option fallback, makeRef and unfold widening, and the guarded self of a recursive schema, plus proofs through setRef, schemaEncode, and schemaMake. Forged IR (a retyped literal, or a nominal wrapper removed from a checked-call argument) must give the exact validator message. | Fixed tables of literal rows and 8 seeds. Forged IR covers only a retyped integer literal and a `Duration` argument without its wrapper. It does not cover `Instant`, a tuple or array aggregate in a checked call, or a nested aggregate. The non-decimal number spellings that the lexer rejects (`0x`, `0b`, `0o`, `_`) cannot be generated. |
| `tests/inferred_contracts_property_test.ts` | Tested on 2 to 6 seeds, not proved. Writing the inferred `fails` and `with` clauses and the input types of local functions into 32 generated programs gives no diagnostic and an equal interface hash. 44 pairs of a form and its plain form (record binding, spread, `??`, `try`, `using`, unit and refined arithmetic) infer the literal parameters and effects and check alike. Two demand types on one parameter pick the more specific type, or give exactly one `type-mismatch/014` for each demand. An arrow with omitted clauses takes the set of its binding annotation. | Each law uses a literal row table, so a shape outside the table is not tested. The input types of exports are not written, because an omitted export input is a checked entry. An input hint with a bare primitive (`int`, `string`, `unknown`) is not written, because it gives `declaration/013`. The plain form of an arithmetic row uses `Wide` and `Pos(...)`, so it is not always the same program. |
| `tests/input_inference_property_test.ts` | Tested on 8 seeds, not proved. For generated call shapes of a function, a callback (annotated before, annotated after, or unresolved), and an error constructor, the pipe form and the call form give the same hover contract, the same interface hash, and the exact diagnostics. A pipe into an error constructor gives one `type-mismatch/010`, and the call form gives none. A callback bound by a direct parameter, three annotated bindings, a local arrow, an arrow alias, a record field, or a record alias infers the same input type at each argument position. For callback chains of depth 1 to 4 with omitted annotations, two permutations of the declarations give the same contracts and diagnostics. Callers in another module do not change the interface hash or the contract of an exported callee. | Callbacks have 1 to 3 parameters of `Int` and `Text` only. Left values are `input`, `input.f`, and `input.a.b`. Chains use one callback and two parameters. The permutation check covers contracts and diagnostics, not the interface hash. Callers are four fixed forms. |
| `tests/services_property_test.ts` | Tested on 8 seeds, not proved. For 20 stage builtins with an effectful left value, `lead() \|> s(a)` and `s(lead(), a)` lower to equal effect sets and validate. 11 direct-only names give one exact message as a stage, and 10 of them validate as a direct call. The 29 other prelude names give exact diagnostics, and a census covers each name in `PRELUDE_NAMES` once. A layer call earlier in a body does not change a later record literal result. A layer for a host service with a `borrow` parameter is rejected by the checker and, on forged IR, by the validator. An accepted layer has no `Scope` requirement, and a forged one gives exact validator messages. The architecture matrix couples two exports exactly when they share a mutable capability, neither access set is a strict subset of the other, and neither calls the other, also through a helper or a chain. Two renders and a shuffled file and declaration order give the same text. | Left values use 3 readonly prefix effects. The 29 non-stage names are tested only with a pipe of wrong arity or type. `runStream` has no call form. The delegation oracle assumes one callee for each caller. Matrix services have only the readonly, idempotent, and write kinds, and `Scope` columns are not generated. |
| `tests/provenance_property_test.ts` | Tested on 8 seeds, not proved (L3 on 4 seeds). At a bounded service call, the report depends only on the origin of the value. A local value or a callback result in a collection, fold, ref, repeat, unfold, or stream builtin gives `requirement-contract/002`. An input-derived or provided value does not, through 7 wrappers (including a block and an `if`) and through `Some`, list, record, tuple, and spread composites. A record selection follows the explicit field, whatever a spread with the same name holds, and equals the program without the spread. A service header that covers the requirement gives the same requirement sets and no extra diagnostic, and a header that does not cover a local value gives `requirement-contract/002`. Each related span of `failure-contract/001` and `requirement-contract/001` lies on the node that adds the entry (for a call with a closure argument, the call), in source order, inside the body. | The origins are local, input, and provided, with two local expressions. Builtins that take only an arrow argument (`sinkForEach`, `layer`, `retrySchedule`) cannot carry an entry and are not tested. Bodies have at most 4 statements. The `requirement-contract/002` related spans are not checked for order across capabilities. |
| `tests/builtin_callbacks_property_test.ts` | Tested on 8 seeds, not proved. A generated retry with while and until callbacks that call service methods is accepted exactly when each method is readonly or idempotent, and its result effects hold each callback failure and requirement. In forged IR, a method that loses its replayability is rejected where a callback calls it. An effectful non-literal times option reaches the result effects of retry. For generated all calls over arrays, tuples, and records, also empty ones, the checker, the lowering, and the validator agree that the call is effect-only, and a body forged to pure is rejected with validation/004. A scoped operation record and a borrowed host handle in a record give the same single escape diagnostic in the long and shorthand field forms. Sink arguments built from parentheses, blocks, if, and match over takeSink calls and named sinks check in runStream and transduceStream with the expected type and effects. | Callbacks call 6 methods of one service, at most 3 calls each. The all members come from 6 fixed expressions. The 4 handle record shapes and 4 binding shapes are fixed. Sink compositions have a depth of at most 3 and use two named sinks. sinkForEach is not covered. A capability whose service is missing from the checker environment cannot be built from source. |
| `tests/editor_actions_property_test.ts` | Tested on 6 seeds, not proved. In generated programs with 3 functions and an injected unknown name, unknown constructor, unknown type, type mismatch, or unknown field, a function with a diagnostic inside its span gets no inlay hint, no contract action and no fails clause action, and a clean function gets the exact hints and titles, with a hint at the end of its result type. For 12 templates with a missing or incomplete `fails` or `with` clause and whitespace, comments or trivia before `=>` (glued or not), each quick fix gives text with no diagnostic. The written failure set equals the inferred set, and a written `never` is replaced. The fails clause action keeps the inferred sets and the mode. After the actions apply, a second query offers no action, and `check --fix` on chains of 2 to 4 modules with closed callers ends, fixes each caller, and a second run changes no file. | Functions are single-module arrows with 1 parameter. Closed callers in the CLI chain use `fails` clauses only, not `with` clauses. The mode check covers the fails action only. Injections are one statement at the start of a block body. Hints for annotated-validated parameters are not generated. |

A property that fails is a finding about the compiler until the evidence shows otherwise. Do not weaken the property, and do not filter out the input.

`tests/output_characterization_test.ts` checks host reordering with warm, delayed, fresh, and retained revisions.
It compares emitted companion text, maps, span tables, and independent validation.

## Coverage

`deno task coverage` runs both suites with coverage, and it includes child processes through `DENO_COVERAGE_DIR`. It prints a table by directory and the 20 lowest files. The task exits 1 when a floor fails. `deno.json` holds the floors under `coverage.thresholds`.

The coverage gate reads `fixtures/coverage/ownership.json` before it runs the suites.
The manifest lists only the exceptions: the type-only modules and the browser startup modules.
The gate counts every other file under `src/` and `playground/src/` as a runtime module.
The gate rejects a manifest path that has no source file.
The inventory rejects symbolic links inside production directories.

Each runtime module requires one complete LCOV record with valid aggregate counters.
A new type-only module fails the gate until the manifest lists it.
The gate rejects missing modules, duplicate aliases, foreign paths, unfinished records, and invalid counters.
The type check owns modules that contain only types.
Playground browser acceptance owns the two DOM startup modules.
The percentage floors remain 97 for lines, 95 for branches, and 99 for functions.

These percentages cover only `src/` and `playground/src/`.
Scripts remain outside that percentage scope.
Public API tests, subprocess tests, and directed mutation check the coverage command itself.

The gate does not run this task, because it takes several minutes. `deno task release` runs it. A floor can rise. A change that lowers a floor needs a reason in the commit.

Two solver files have sites that no input can reach, so these sites have no test. Each site guards a case that the code around it rules out, and the type checker needs most of them.

| File | Function | Site | Reason |
| --- | --- | --- | --- |
| `src/core/predicates.ts` | `contradiction` | `proof === undefined` | Each finished task adds a proof, and `reduce` handles an empty operand list first. |
| `src/core/predicates.ts` | `negativeCycle` | Each `?? 0n` in the relaxation loop | Each node has a first distance before the passes start. |
| `src/core/predicate_source.ts` | `compareLinear` | `fail` after `comparison` | Source always gives a valid term and a normalized offset. |

Two groups of sites are probably unreachable, and no proof exists. In `negativeCycle`, the walk back through `predecessor` has three guards. A random run of 30,000 cases did not reach them. In `predicate_source.ts`, three branches guard a missing parse child: a missing `ParamList`, a `Param` with no `Name`, and a field expression with no second child. No tried program reached them, because the parser keeps those nodes during recovery.

Line coverage shows that a line ran. It does not show that a test detects a fault in that line. Use mutation for that.

## Mutation

`deno task mutate` makes small faults in the source, and it runs the tests against each fault. A mutant is one such fault. A survivor is a mutant that the tests do not detect. The tool works in `git archive` copies of the committed `HEAD`, so commit a test before you measure it.

```sh
deno task mutate --seed 1 --sample 6 src/core/types.ts
deno task mutate --seed 1 --sample all --workers 4 src/core/paths.ts
deno task mutate --seed 1 --sample all --tests tests/type_laws_property_test.ts --only src/core/types.ts:1380 src/core/types.ts
```

The tool has four operators: `comparison`, `logical`, `negate-if`, and `boolean-return`. The default test set is the fast suite. A mutant that only a slow test can kill therefore survives by default.

A full run of `src/` is not practical. It has about 11,000 sites, and a run takes hours. So run the tool on the modules that a change touches. The tool does not fit `src/core/emit/` against the fast suite, because the slow suite proves the emitter.

For each survivor, add a test. If no test can kill it, add a row to `fixtures/mutation/survivors.json`. A row holds `file`, `declaration`, `offset`, `text`, `operator`, `class`, and `reason`. Two classes are valid:

- `equivalent`: no input can observe the change.
- `slow-only`: the `reason` names the `*_slow_test.ts` file that kills the mutant.

A row has no line number, so a change outside its declaration does not affect it. A change inside the declaration can make it stale. The tool then exits 1, and a reviewer must check the reason again.

The tool exits 0 when each survivor has a row and each row matches one site. It exits 1 for a survivor with no row, or for a stale row. It exits 2 when the clean run fails, when no test runs, or when the register or the arguments are not valid.

A timeout does not establish that a regression detects the fault.
Each timeout needs an isolated rerun with the exact `--only` site before acceptance.
An unexplained timeout keeps the phase open, even when the command exits zero.
The [mutation review note](solutions/workflow-issues/mutation-equivalent-rows-need-a-differential-probe.md) records this distinction.

## Platform and browser acceptance

Portable path tests do not establish native Windows process behavior.
Native Windows validation is outside this reset's acceptance scope and remains unverified.
The POSIX LSP process checks must pass from a checkout path that contains spaces.
The 2026-11-05 codebase reset plan (in git history) records the portable checks and their limits.

The public playground facade checks last-good output, stale output, and recovery after an invalid edit.
A real browser session must also check source selection, output selection, and hover.
Facade tests do not establish DOM behavior or browser acceptance.
Concurrent filesystem replacement remains unmeasured.
