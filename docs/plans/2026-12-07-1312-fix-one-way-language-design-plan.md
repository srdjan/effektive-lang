---
title: Effektive one-way language design - Plan
type: fix
date: 2026-12-07
---

# Effektive one-way language design - Plan

## Goal Capsule

Give readers one prescribed form for each operation. Distinct wire, failure, execution, and safety contracts retain explicit forms.

This document is the plan authority for all 57 findings from the one-way audit at compiler commit `5d56a510`. The effect arrow rollout is complete. The [plan registry](README.md) records its history.

The language owner approved OWD1 through OWD5 on 2026-12-08. The main agent owns verification and local commits. The specification owner approves grammar and contract changes.

---

## Product Contract

A programmer can write many current operations in more than one form. Some forms change meaning with type context. A declaration can also acquire a wire tag when a different declaration changes.

Use the compiler to remove dedicated duplicate entry points. Use existing layout rules for lexical choices. Where constructs impose different contracts, state when each applies. Do not add a second language mode or a general equivalence checker.

| Decision | Options | Recommendation |
| --- | --- | --- |
| OWD1 (enforcement) | Retire equivalent entry points, or keep all and teach a preferred form. | Retire duplicates that have a migration with the same observable behavior. Canonicalize layout in examples. |
| OWD2 (calls and fallback) | Use direct calls and exhaustive matching, or keep pipelines and `??`. | Use direct calls. Use an exhaustive `match` for value fallback. Use `if` for Boolean decisions. |
| OWD3 (record tags) | Declare a record's tag at its definition, or infer tags from union aliases. | Use `tagged type` and preserve each current tag string. Reject legacy unions that would silently lose inferred tags. |
| OWD4 (service permissions) | Put the requirement bound on each export or on the module. | The completed services plan (SH3 and SHD1) puts the bound on each export. Ordinary imports bind names. Each export states its active requirements in `with`. Local and private functions can infer their requirements. |
| OWD5 (compatibility) | Migrate in independent commits, or add a compatibility language mode. | Maintain one grammar per commit. Provide specific diagnostics and safe edits. Get approval for each unavoidable observable change before accepting it. |

The target preserves existing behavior after migration. A source incompatibility is expected when a grammar or builtin entry point retires. A changed wire value, failure, effect order, or service guarantee requires a separate decision.

---

## Planning Contract

Start from clean local `main` after the in-progress effect arrow changes. Capture the compiler revision and the corresponding sibling site revision. Compare existing valid programs with their migrated sources through public commands.

Use the existing checker, diagnostics, editor actions, and test harness. Each unit identifies code it deletes. Remove a migration helper when its source conversion is complete unless the editor reuses it. The ledger names one action for each audit entry. Layout and general compositions have a canonical recommendation. These cases do not require a compiler diagnostic. Reuse the current typed intermediate representation when the source change expresses the same contract. Record any public IR change before editing its version or consumers.

A source rewrite must preserve names, evaluation order, the number of evaluations, and active and deferred effects. If a mechanical edit cannot preserve them, report the source location and require a manual migration. Do not update a receipt to accept an unexplained difference.

Each unit below names its scope and gate. The turn budgets are limits on delegation, not estimates. Use two turns per named group. After the limit, the agent reports changed files, checks, and open issues. The main agent reviews the diff line by line and reruns the acceptance check.

| Unit | Prerequisite | Owner and scope |
| --- | --- | --- |
| OW1 (baseline and arrows) | Existing effect arrow work | Main agent. Freeze evidence and close the arrow and empty-record specification differences. |
| OW2 (expression syntax) | OW1 (baseline and arrows) | Syntax agent. Land arrow and record reductions, then conditional and fallback reductions. |
| OW3 (direct calls) | OW1 (baseline and arrows) | Call checker agent. Prove safe migration, then remove stages and editor support. |
| OW4 (contracts and imports) | OW1 (baseline and arrows) | Contract agent. Land permission rules, then contract spellings. |
| OW5 (explicit tagging) | OW1 (baseline and arrows) | Type checker agent. Migrate checked tag identities, then delete tag inference. |
| OW6 (effect and collection APIs) | OW3 (direct calls) | Runtime agent. Land races, retry options, and other API groups independently. |
| OW7 (Schema and validation) | OW1 (baseline and arrows) for runners. OW4 (contracts and imports) and OW5 (explicit tagging) for contract checks. | Schema agent. Land explicit runners and default normalization independently. |
| OW8 (public reference and closure) | OW2 through OW7 | Main agent. Close the ledger, verify applications, and align the sibling site. |

Units that share parser, checker, or fixture files land in sequence on local `main`. Each unit that changes accepted source updates affected documentation and sibling examples before its gate. Independent read-only checks can run in parallel. Run gates that share a cache or port one at a time.

---

## Implementation Units

### OW1. Baseline and arrows

**Files.** Existing arrow plan, `docs/language-rules.md`, `tests/e2e/cli_slow_test.ts`, `tests/e2e/lsp_slow_test.ts`, `fixtures/e2e/`, and `../effektive/public/effektive-spec.html`.

Capture exported contracts, generated outputs, diagnostics, and application receipts. Cover tracked source files, documentation blocks, generated test inputs, playground examples, and sibling site examples. Start with one fixture, then widen the same capture to the full corpus.

Use the existing plan for exact body arrows. Verify both wrong-arrow diagnostics and the public fixes. The specification describes pure `=>` and effectful `~>` function types. The rules also state that bare `=> {}` returns `void` and `=> ({})` returns an empty record.

**Baseline record.** The implementation inputs are compiler `13356ed3` and site `d1c592f`. The arrow rollout landed before this baseline. The CLI rejects both wrong-arrow cases. The CLI and editor fix the arrow in source.

The local capture in `demos/one-way-baseline/` contains 78 groups and 47 receipt hashes. Two captures produced identical bytes. The existing test suite checks generated inputs, embedded examples, and application behavior. The standalone capture stores generated output and exported interfaces where each case permits emission.

The compiler gate passed in stages, with 4,219 fast and 504 slow tests. The playground scenario and the site tests passed. The site type checker accepted 74 units.

### OW2. Expression syntax

**Files.** `src/core/parse.ts`, `src/core/syntax.ts`, `src/core/check_expr.ts`, `src/core/check_patterns.ts`, `src/core/lower.ts`, `src/core/editor_actions.ts`, and the CLI and LSP scenario files.

Require parentheses on arrow parameters. Teach a direct expression for a single result with the same scope and type. Use explicit record fields. Expand local destructuring to a single capture and ordered field reads.

Use `if` for a Boolean decision and exhaustive `match` for data cases and lazy fallback. Keep `match` for a distinct literal domain when rewriting would lose coverage or narrowing. Use an omitted `else` for a void guard when the old else is empty. Keep blocks that introduce bindings or sequencing.

The CLI scenario checks that a record initializer runs once and its fields are read in order. Another scenario checks one subject evaluation, a skipped fallback for a present value, and one fallback call for an absent value. Verify matching, narrowing, and short circuit behavior before retiring a form. Apply the same canonical rule in parser, editor, and playground paths.

**Arrow parameters.** The parser reports `syntax/017` for a bare parameter. The CLI and language server offer the same edit. The CLI scenario checks a pure callback, an effectful callback, and a refinement predicate. The playground recovers after the user adds parentheses.

The comparison found equal interface hashes in 283 module records. Of the 161 modules that emit TypeScript, one changes two generated local names. The seven affected application receipts keep the same outputs and service events.

The compiler gate passed 4,223 fast tests and 505 slow tests. The playground scenario passed. The site passed 12 tests and 74 strict TypeScript checks.

**Record fields and local bindings.** The parser requires explicit record values. The CLI and language server expand a shorthand field at safe nesting levels. Local destructuring has a manual migration with one initializer and ordered field reads. A named annotation preserves a raw literal field type when needed.

The CLI witness reads each getter in order, including one whose local remains unused. It also checks the migration of a literal union field. The comparison found equal interface hashes in 283 module records. The ten affected application receipts retain the same results and service events.

The compiler gate passed 4,224 fast tests and 506 slow tests. Coverage passed at 98.28% of lines, 96.66% of branches, and 99.73% of functions. The validator report lists zero unfired rejection sites. The site passed 12 tests and 74 strict TypeScript checks.

**Void guards.** The checker reports `declaration/020` for a complete, empty `else` when the then type fits `void`. A value branch can still use an empty alternative to return `void`. The CLI scenario checks a comment-only alternative and a contextually typed nested conditional.

The before and after guard modules emitted identical TypeScript. The runtime scenario confirmed branch execution, `void` results, and the exact typed failure.

**Absence fallback.** Source `??` gives `syntax/020`. An exhaustive `match` handles `None` or `null` with the existing IR. Add a result annotation when the rewrite needs context for a checked input.

The comparison found equal interface hashes in 29 module records. Both revisions gave the same results, effect order, and checked-entry failure. The CLI scenario also checks that `void` reaches the present arm of a nullable union.

**Boolean branching.** Before OWD6, an exhaustive Boolean `match` emitted exact literal tests. The last test led to a `TypeError` on an invalid host value. Plain `if` used a JavaScript condition. When a scalar service returned `1`, the `match` defect reached `catch { Defect(...) ... }`. The `if` called the true branch service. Both forms rejected that input with `SchemaError` when a checked entry decoded it first.

In the probe, a `true` arm followed by `_` had the same result and service events as `if (flag === true)` on all seven inputs. The checker accepts a `match` on a nullable Boolean or a foreign sealed Boolean. It rejects either value as a plain `if` condition. A singleton domain also has its own coverage rule.

**Decision OWD6 (invalid Boolean host values).** The language owner approved making `if` raise a `TypeError` for an invalid Boolean condition. This changes how existing `if` expressions handle those host values. Each migrated match must preserve its defect, evaluation order, and skipped branch calls. Ordinary exhaustive pairs use `if`. Matching remains available for distinct literal domains and wildcard behavior.

The CLI scenario verifies that `pattern/005` rejects both arm orders. The old match and new `if` produced the same runtime results and interface hash. The comparison covers a catchable defect, a single subject read, skipped branch calls, and the wildcard default expressed with strict equality.

**Expression bodies and short circuit.** A direct numeric expression and its one-expression block both returned 5. A direct and grouped record expression both returned the same `Pair`. The empty block returned `void`, and `({})` returned an empty record. A block with two effects kept both evaluations in order. [Grammar reference](../language-rules.md#lexer-and-parser)

With valid Boolean inputs, `&&` and `||` matched equivalent `if` forms. Each skipped or ran the right expression as required. An unchecked host Boolean could use JavaScript truthiness in the operators. `if` raised a `TypeError` before either branch for that input. The references preserve this boundary.

### OW3. Direct calls

**Files.** `src/core/parse.ts`, `src/core/check_expr.ts`, `src/core/lower.ts`, `src/core/check_builtins/rows.ts`, `src/core/editor_actions.ts`, `src/cli/main.ts`, editor grammar and completion files, and `fixtures/e2e/cli/emit-eval-order/`.

Convert each pipeline to calls. A stage usually inserts the left operand as the first argument. Bind the left operand before evaluating a receiver or argument when needed to keep the old order and timing. Check every suspending builtin stage. Compare inferred input evidence, origin spans, and refinement acceptance. Direct calls can suspend a job that the stage previously evaluated before the call.

Extend the existing evaluation-order scenario with an effectful left operand and stage argument. Include a service method as a qualified stage. Assert the order of their events and the result. Test a failure that stops later evaluation. Test scoped jobs and a deferred value constructed before the stage. Keep the diagnostic for a retired pipe and remove stale completion, hover, and grammar entries.

**Migration evidence.** Compiler `e4253d12` evaluates each pipeline operand before it enters the stage. Carry that order into the direct call. Where lookup can precede operand evaluation, bind the operand in the same branch or job. For example, `div(1, 0) |> Output.choose(7)` reports division by zero when the host omits `Output`. Inlining reports a missing service. A local binding before `Output.choose` preserves the original defect.

The CLI probes compared the pipeline, inline call, and call with a local binding. All three preserved the qualified call result, event order, and typed failure that stopped later calls. The probes also matched for `run`, `all`, `scoped`, `forkScoped`, and `provide`. They covered job creation, scope cleanup, child interruption, and provider preparation before job execution. The [stage property tests](../../tests/services_property_test.ts) now compare effect sets for bound and inline operands in five direct calls across eight seeds.

The inferred input, qualified call, and tested refinement cases kept their exported interface hashes. In one refined chain, an unannotated local emitted as `number`. The pipeline emitted the temporary with the proven identity `Valid`. An explicit `Valid` annotation restored the emitted type.

An untyped callback literal and an error record literal each failed as pipeline operands and passed as direct arguments. The editor must leave invalid pipelines for manual repair. With an omitted requirement, a local binding preserves the order of the related diagnostic locations. The stage location moves to the new call span.

Pipeline lowering marks its temporary as `generated: true` in the serialized intermediate representation. An explicit source binding omits that marker. Compare interface hashes, effect sets, and runtime results, and record the difference in source locations and binding metadata.

**Ordinary function stages.** The compiler reports `type-mismatch/015` at a stage that would otherwise call an ordinary function. The CLI scenario covers imported functions, local functions, callbacks, and a function that shadows a builtin. It also checks the diagnostic in a mixed chain and preserves the existing errors for an unresolved name and a wrong argument.

**Qualified service stages.** For `operand |> Service.method(argument)`, bind `operand` at the same evaluation point. Then call `Service.method(value, argument)`. Keep the binding in the same branch or job and use a fresh name.

The CLI evaluation-order receipt at `c4f719c5` compares the pipeline with this rewrite. Both run the left operation, the later argument, and the stage in that order. Both stop after the left operation when it fails. With the service absent, both report division by zero. The inline call reports a missing service.

The contract probe compared transfers of a deferred argument under an architecture rule that forbids its service. The pipe and the binding preserve exported contracts. Both permit an incoming job, also when wrapped in `Some`. Both reject a job created in the body.

The rewrite preserves the tested inferred input type, the `SchemaError` failure contract, and the exported interface hash. A guarded field still supplies its proof at the call. An explicit annotation gives the binding the same refined type as the generated temporary. A missing requirement still points to the operation. The related span now covers the direct call.

The [current CLI scenario](../../fixtures/e2e/cli/emit-eval-order/receipt.json) verifies the direct-call results. It rejects valid qualified stages with `type-mismatch/015` and checks the existing errors for an invalid type, argument count, or method name.

The [editor scenario](../../fixtures/e2e/lsp/qualified-stage-completion/receipt.json) checks that completion omits service methods after the pipeline operator. It also checks completion in a direct call and in a `with` clause.

**Identity constructor stages.** For `operand |> Target`, use `Target(operand)` when the constructor's expected type leaves the operand unchanged. To preserve the operand's original type context, bind it before the call at the same evaluation point. Use a fresh name in the same branch or job. Then call `Target(value)`.

The CLI scenario at `1765db20` compares the pipeline, the inline call, and the call with a binding. All three retag `Stored` as `Pin`, encode `m#Pin`, and accept the same guarded refinement. The call with a binding uses a `Positive` annotation. In the literal probe, all three forms have the same exported interface hash. The compiler emits the pipeline temporary as `Positive` and an unannotated local as `number`. When the proof is available at the binding, an explicit `Positive` annotation keeps the refined type of the temporary.

The direct call checks its argument against the base type of the identity. A pipeline checks the operand before it knows the stage's expected type. For `type MaybeInt = Option<Int>`, both `None |> MaybeInt` and `MaybeInt(None)` pass and have the same exported interface hash. The pipeline infers `None` as `Option<never>`. The inline call infers `Option<Int>`. Binding `None` before the call keeps `Option<never>`.

`Queue([])` passes. The pipeline `[] |> Queue` fails with `type-mismatch/012` because the empty list needs an expected type. The editor must leave invalid pipelines for manual repair.

Both forms enforce module ownership for sealed types. A transparent alias has no constructor. Error constructors already require a direct call with a record literal.

The [current CLI scenario](../../fixtures/e2e/cli/identity-constructor-migration/receipt.json) verifies direct calls and reports `type-mismatch/015` at valid tagged and untagged constructor stages. Invalid stages keep their existing errors. The [editor scenario](../../fixtures/e2e/lsp/qualified-stage-completion/receipt.json) verifies that a constructor appears in completion for a direct call and is absent after the pipeline operator.

**Pure builtin stages.** At `adda71e1`, the CLI built the pipeline, inline call, and call with a binding with `--tsc`. The runtime probes matched for `div`, `trunc`, `floor`, `round`, `ceil`, `text`, `len`, `at`, `sort`, `Some`, and `retrySchedule`. They also matched for pure array `map`, `filter`, and `fold` with the sample inputs.

All forms of `div` ran the service operands from left to right. A typed failure in the first operand skipped the second. In separate `div` and `at` probes, each Effect run read a host getter before calling a service for the second argument. Each retry schedule stopped after three attempts and returned the same typed failure.

The checker probes kept the exported interface hashes for the tested literal and annotated input cases. A direct rounding call can type an integer literal as `number`. `Some(None)` can type the operand as `Option<Int>` under a nested option, where the pipeline types it as `Option<never>`. A local binding keeps the original operand type. `Some([])` can also check an empty list that lacks the expected type as a pipeline operand.

An untyped binding can lose input evidence from `Some`. For this checked entry, the pipeline and `Some({ n: x })` infer `x: Positive` and have interface hash `f2318dd47f223cef`.

```effektive
export type Positive = int where (n) => n > 0
export const probe = (x): Option<{ n: Positive }> fails SchemaError ~>
  ({ n: x }) |> Some
```

With `const value = { n: x }`, the call `Some(value)` reports `type-mismatch/003` and the input type is `unknown`. With `const value: { n: Positive } = { n: x }`, it checks and restores the original interface hash. In the guarded field probe, the pipeline, inline call, and binding with a `Positive` annotation kept the same refinement result.

The CLI receipt at `eb2e46d8` records an ordering difference in a pure `fold`. `bag.xs |> fold(init(), step())` reads the host getter before it calls `init()` and `step()`. `fold(bag.xs, init(), step())` reads the getter last. Binding `bag.xs` at the pipeline position preserves the event order. All three return `6`. The emitter can move a field read after argument evaluation when it emits temporary bindings for both later arguments.

**Traversal boundary.** `map`, `filter`, and `fold` can also run effects. In the effectful `filter` probe, the pipeline and call with a binding waited until Effect ran before reading the input and constructing the callback. The inline call evaluated both when it built the Effect. In the concurrent `map` probe, both evaluations repeated on each run of the pipeline and call with a binding. The inline call evaluated each once. Preserve that timing when you migrate those forms.

The CLI receipt at `164d95fa` records `type-mismatch/015` at each of the 11 retired stages for pure builtins. Its editor receipt checks that completion offers `round` in a direct call.

**Traversal migration checks.** Concurrent array `map` reads fresh data on each run in the pipeline and bound forms. The second run returns `[20, 30]`. The inline call reads once at construction and returns `[10, 20]` again. Effectful `filter` evaluates the getter before it builds the callback in the pipeline and bound forms. The inline call builds the callback first, before the Effect runs. All three report `m#Rejected` at item 2 and skip item 3. The comparison is in the CLI receipt at `eb2e46d8`.

The separate array probes matched the pipeline and the local binding in 15 observations. They covered repeated runs, failed input and initializer calls, callback failure, and interruption. The inline effectful `fold` calls changed when they read the collection or constructed the callback. An interruption ran cleanup for each callback that started, including both active callbacks in the concurrent `map` probe.

For `runStream(box.source |> map(...), sink)`, an inline call or a binding inside the Stream argument reads `box.source` at Effect construction. Pulls wait until the Effect runs. A binding in the enclosing `~>` block moves the getter to each run. The receipt shows the second result changes from `[2, 3]` to `[3, 4]`.

In the Stream probes, all three forms kept the split between source construction and pull failures. The serial, bounded, and unbounded calls returned results in input order. For three elements, they reached one, two, and three active workers respectively. A failure at bound two interrupted its blocked sibling and waited for both cleanups. Keep the Stream `map` callback inline. The `filter` and `fold` builtins require an array.

The checker probes kept the same exported interfaces and effect sets for the tested checked inputs, array identities, and Stream callbacks. For `fold`, keep the result in its original type context so the accumulator retains its expected type. A guard on `row.n` proves `Positive(row.n)` in the pipeline and inline call. Binding an effectful collection before `fold` clears the proof and gives `type-mismatch/013`. The inline call in this case still evaluates the service before the initializer reads the field. Keep the checked field read after the service.

The pipeline, inline call, and local binding kept the exported interfaces and targeted runtime results in the order lifecycle and portable publisher applications. These probes covered a nested price rule and a publication grant. The application witnesses also kept their printed output and exit codes for the selected success and failure inputs.

The compiler now reports `type-mismatch/015` for valid `map`, `filter`, and `fold` stages. The CLI receipt checks the direct forms and rejects old array and Stream stages. The editor and playground scenarios also verify the `map` diagnostic. [CLI receipt](../../fixtures/e2e/cli/emit-eval-order/receipt.json)

**Effect stage migration checks.** At `8044f0f4`, an inline call to each of the five remaining stages can read a host getter when it constructs the Effect. The pipeline reads the getter during execution. A local binding at the pipeline position preserves the read on each run. For `run` and `fail`, the bound calls use values `1` and `2` on two runs. The inline calls use `1` on both runs. `fail` delivers these values in the payload of the same named error. [CLI receipt](../../fixtures/e2e/cli/emit-eval-order/receipt.json)

In the `run`, `fail`, `scoped`, and `forkScoped` probes, a throwing getter caused an Effect defect during execution in the pipeline and bound forms. The inline call threw during construction. For `run` and `fail`, the forms kept the same exported contracts for guarded operands, checked input inference, typed failures, and services. The bound calls kept the order of missing contract diagnostics in those probes. The diagnostics for the bound forms identify the full calls.

For `all`, bind a collection at the pipeline position to preserve its construction before `all` runs. The tested array, typed tuple, and record kept their result shapes and order. Serial, bounded, and unbounded calls kept the order of results and the cleanup of interrupted jobs. At concurrency two, a failed collection producer started no jobs. A child failure interrupted its blocked sibling. `all` waited for both cleanups before it returned the typed failure. Direct `all` on a literal can supply an expected tuple type and suspend individual expressions. The pipeline requires Effect values in the collection. Keep the type annotation when binding a heterogeneous tuple.

For `scoped` and `forkScoped`, bind the Effect value at the pipeline position. The tested effectful constructors kept their caller's scope and ran before the jobs started. A constructor failure or interruption prevented the job from starting. All three forms waited for cleanup after interruption. A child from `forkScoped` stayed active when its spawning fiber exited and stopped when its scope closed. `scoped` retains a constructor's `Scope` requirement. `forkScoped` accepts typed failures from construction and rejects typed failures from the child itself.

The compiler now reports `type-mismatch/015` at valid `fail`, `all`, `run`, `scoped`, and `forkScoped` stages. The CLI receipt checks each diagnostic. The editor receipt checks that `all` is offered in a direct call. The runtime checks exercise `all` with explicit Effect values and verify the scope of forked jobs. [CLI receipt](../../fixtures/e2e/cli/emit-eval-order/receipt.json)

**Pipeline recovery.** The parser keeps the old stage tree for migration diagnostics. An unfinished stage asks for a direct call. Editors suppress stage completions and the inferred result hover for a retired pipeline. They still offer completion inside arguments. The public grammar lists direct calls. [Editor receipt](../../fixtures/e2e/lsp/qualified-stage-completion/receipt.json)

If a retired pipe expression reaches lowering, lowering returns an internal error. The checker keeps the stages' effect sets for contract diagnostics. The validator still accepts generated bindings in existing version 13 IR. The comparison found identical IR, TypeScript, source maps, and interface hashes for 87 accepted modules in a census of 59 fixture projects.

### OW4. Contracts and imports

**Files.** `src/core/resolve.ts`, `src/core/service_bounds.ts`, `src/core/requirement_provenance.ts`, `src/core/check_project.ts`, `src/core/type_lower.ts`, `src/core/infer_inputs.ts`, `src/core/editor_actions.ts`, `src/cli/main.ts`, and the CLI and LSP scenario files.

**Service and host baseline.** The completed services plan is in git history at `91c9407d^`. SH3 (ordinary service imports) closed each export's active requirements. An omitted export `with` means an empty set. SH4 (host wiring) moved provision to the host entry. A source layer can implement a service. The host entry supplies the layer to the job.

The export's `with` bound covers calls through imported services and private helpers. The compiler can fix missing methods or `Scope` when it can name them. A deferred input or result carries its own requirements. Running that value adds its requirements to the caller. Architecture rules continue to inspect produced deferred values.

**Whole-service requirements.** At the audit baseline, a service name in a requirement list expanded to every declared method. Adding a method widened the list even when the function body stayed the same. The rewrite lists every method in the original service. A sole empty-service entry becomes `never`. `Scope` names the reserved requirement. The first `Layer<P, E, R>` slot takes whole services for provision.

The census at `9da6f83e` found 21 entries in nine compiler fixture files and one in the website examples. The compiler entries include 12 arrow clauses and nine Layer acquisition entries. A comparison of all 22 rewrites covered 26 modules in six fixture projects. It preserved emitted TypeScript, interface hashes, effect sets, diagnostic codes and messages, and architecture results. The independent validator also gave the same results. A separate scan found 38 candidates in 12 TypeScript test files, including parser and editor recovery cases.

**Failure aliases.** The tested alias and explicit error forms gave identical TypeScript, interface hashes, and typed catch results. This covered function and service rows and the failure slots of `Effect`, `Stream`, `Sink`, and `Layer`. Adding an error to the alias widened its consumer's row. The explicit row stayed fixed. Two portable publisher failure rows can expand `PublishFailure` to its seven public errors. [Portable publisher contracts](../../fixtures/applications/portable-publisher/grants.eff)

Only expand a failure alias when each error identity has a visible and unambiguous source name. An imported alias can include a private error. A direct import of that error gives `unknown-name/002`. Two imported aliases can also include different errors called `Busy`. Importing both identities under that name gives `declaration/001`.

Keep named failure sets for shared contracts that follow their alias and for private members. Use explicit error names for a fixed row when each identity is visible. These contracts remain distinct. [Failure set rule](../language-rules.md#expressions-modes-and-contracts)

Preserve aliases used as data types. `RetrySchedule` and catch arms already require a directly named error.

**Input annotations.** A written `unknown` on a module-level arrow can select body inference. An omitted parameter can inherit a type from its function binding. A written `unknown` on a nested arrow keeps its raw type. The census found 38 exported parameters with explicit `unknown` in compiler fixtures and nine in the website examples. Each stays raw and feeds an explicit `schemaDecode` call.

**Written bounds and defaults.** An omitted `fails` clause infers failures. A written `fails never` rejects a newly introduced failure. A private function infers its omitted `with` clause, while `with never` closes it. An export closes either form. Keep written bounds where a caller depends on detecting a change in the body.

Use the contextual type for inline callback parameters where the body has the same type. Omit a private result annotation when the body already produces that type. Keep the annotation when it supplies a refinement or another expected type. The tested private rewrite preserved the exported contract and removed the generated private return annotation. Omitting a refined result annotation caused `type-mismatch/013` at its caller.

Omit trailing defaults in type arguments. The strict probes matched interface hashes and generated TypeScript for `Effect`, `Stream`, `Sink`, `Layer`, and three Schema forms. Keep interior placeholders for later slots. Removing the empty decode requirement from an encode-only `Schema` moves the requirement to decoding. A Sink's nonempty leftover type also changes its interface.

The compiler now reports `requirement-contract/005` for a whole service in a requirement list. The CLI and editor can expand a complete list whose entries resolve. A list with comments requires a manual edit. The CLI receipt checks that a later method still needs its own requirement entry. The editor offers qualified methods for requirements and whole services for provision. [CLI receipt](../../fixtures/e2e/cli/written-contracts-scope/receipt.json)

The compiler reports `type-mismatch/016` after inference gives an exported input a checked entry contract. It reports when omission starts from the same `unknown` type. This includes a function binding that supplies `unknown`. The CLI and editor remove the annotation when the edit preserves comments. The CLI verifies the migrated source, the strict build, and validation order. [CLI receipt](../../fixtures/e2e/cli/inferred-entry-validation/receipt.json)

### OW5. Explicit tagging

**Files.** `src/core/lex.ts`, `src/core/parse.ts`, `src/core/declaration_index.ts`, and `src/core/check_declarations.ts`. Update editor completions, semantic tokens, and playground highlighting. Migrate fixtures, embedded test programs, and the sibling website.

Require explicit tags at their declarations. Use one declaration order, `[export] [sealed] tagged type`. Keep `tagged` as an ordinary identifier outside that modifier position. Require a record identity. Update the repository and website declarations in the same unit that retires automatic tagging. The diagnostic identifies the declarations that need a modifier.

Apply explicit tags before checking recursion and deferred fields. Use the existing `tagged: true` field in the typed intermediate representation. Preserve the wire tag `<module>#<Name>`, the Schema, the exported identity, and sealed authority. Use the old union rule to diagnose missing tags on local records. Only the record declaration sets its tag. Plain wire unions can use inline records with a written discriminator.

**Baseline and comparison.** At compiler `6846a567`, the census found 45 implicit tags across 13 accepted fixture files. The website at `0ab9927` has 19 declarations that depend on implicit tags. This includes nine declarations in its copy of the order lifecycle project. The prototype preserved TypeScript, tagged identities, and interface hashes in 141 module comparisons from 103 accepted fixture entries. The independent validator found no errors in either set.

The strict order lifecycle builds and runtime comparisons preserved `contracts#Shipped`, the round trip, and rejection of invalid input. The portable publisher's success and key-value cases matched on the twin and SQLite. The storage fault case matched on the twin. The prototype also matched the TypeScript for six website panels and the published order lifecycle project.

**Construction compatibility.** Keep contextual construction during the declaration migration. A strict build accepts a bare record literal whose expected type is a public alias of a private tagged record. In the two-module probe, `Published` aliases the private `Item`, and the compiler emits `Item.make(...)` for the consumer. A source import of `Item` gives `unknown-name/002`. Calling `Published` gives `type-mismatch/010` because the alias has no constructor. Retiring contextual construction needs a decision for this case.

The accepted fixture census found one contextual tagged literal in `fixtures/ir/tagged.eff`. Its explicit `Fixed(...)` rewrite emitted identical TypeScript. A separate probe also preserved the inferred checked input and its refinement when a literal became an explicit constructor call.

**Acceptance.** A CLI scenario checks that a legacy union fails before emission and names the records to mark. A plain inline union keeps its written discriminator. An explicit tagged declaration keeps its wire value when a union adds or removes it. Cover cross-module constructor patterns, a tag without a union, and guarded recursion. Check the diagnostics for reserved `_tag` fields and direct unguarded recursion. [Explicit record tags scenario](../../tests/e2e/cli_explicit_tags_slow_test.ts) [Order lifecycle scenarios](../../tests/e2e/applications_order_lifecycle_slow_test.ts)

### OW6. Effect and collection APIs

**Files.** `src/core/check_builtins/effect.ts`, `src/core/check_builtins/collections.ts`, `src/core/check_builtins/layer.ts`, `src/core/lower.ts`, `src/core/emit/families/effect.ts`, and the worker and workflow end-to-end scenarios.

Use `race([a, b])` for two jobs. Preserve operand order and suspension when editing calls. Keep the array's current type selection. When an inferred result name must stay stable, write a result annotation at the existing boundary. Retain the public `race` IR node, its validator rules, and its TypeScript output for version 13 payloads.

**Race comparison.** At compiler `e807d75f`, 237 tracked compiler `.eff` files and 30 tracked site `.eff` files have no two-argument calls. The census found 27 explicit calls in 16 TypeScript test files and one site code example. Two additional test cases already reject the pipeline form.

When the result types accept each other, the two-argument form infers the right type. The inline array infers the left type. For `Alias = Shape`, a strict build accepted both forms and an array with a written `Alias` result. This annotation restored the inferred signature shown by the editor on the original function. The rewritten module kept its interface hash. An array variable or a parenthesized array needs explicit Effect values for jobs.

Effect 4.1.2 routes both forms through `raceAll`. Seven runtime probes matched results, failure causes, defects, cleanup, and parent interruption. The initialization probe matched service call order and showed that an initialization failure prevents the jobs from starting. Both forms gave the same diagnostic when a forked job captured a borrowed handle.

**Race acceptance.** Reject the two-argument source form and point to the inline array. Extend the CLI scenario for evaluation order with the source rejection and a strict build of the array form. Check the ordered initialization and cleanup in the runtime witness. Update the site example and keep the older IR validation coverage.

The compiler now reports `type-mismatch/004` for two source arguments and shows `race([left, right])`. The CLI scenario checks ordered initialization, a typed initialization failure before job start, and loser cleanup before return. A nonempty array literal without spreads emits a direct `Effect.raceAll` call. Both computed and literal empty arrays cause a `RangeError` defect. A version 13 payload from the previous compiler still validates and emits identical TypeScript. [CLI scenario](../../tests/e2e/cli_slow_test.ts) [CLI receipt](../../fixtures/e2e/cli/emit-eval-order/receipt.json)

Use `while` for retry and repeat predicates. Invert a lone `until` as `!stop(value)`. Combine two predicates as `keep(value) && !stop(value)`. Use `~>` when either call runs effects. Keep inline predicates in context. An extracted `retry` predicate needs the job failure type in its parameter annotation. An extracted `repeat` predicate needs the job success type.

**Predicate comparison.** At compiler `50699170`, the census found 16 authored `until` options across seven files. Ten use `retry` and six use `repeat`. The static sites include one callback factory and three calls that use both predicates. Generated test cases also use `until`. Site revision `9896fcc` describes the option in prose and has no source example that uses it.

The runtime probes matched attempt counts, callback events, results, and failure causes. The type probes kept the tested interface hashes, failure sets, and service requirements. An extracted unannotated predicate lost its inferred input type when it read a field. A `RetrySchedule` still checks the job's failure type. Failures from predicates still enter the enclosing contract.

Effect 4.1.2 steps the schedule before either predicate. A false `while` skips `until`. The count limit runs after both predicates continue. The `times: 0` probe ran one job and invoked both predicates on its result. The test clock recorded attempts at 0, 10, 20, and 30 ms. Schedule exhaustion stopped the predicates on that step.

Bind predicate factories once in the original option order and scope. Keep schedule construction in that order. A deferred call builds its options on each run of the deferred value. The probes preserved setup failures before the first job. Moving factory calls inside the callback repeated them and let a job run before a setup failure. In `retry`, the checker also rejects a factory without replay permission when the predicate invokes it.

**Predicate acceptance.** Retire `until` in source options for `retry` and `repeat`. Report `type-mismatch/010` at the field and show the `while` rewrite. Preserve the old input context when checking a rejected field. The prototype gave one diagnostic per field with that context. Removing the context also produced unknown-type errors in valid predicate bodies. Ordinary `until` names and record fields stay valid. The version 13 validator and emitter retain legacy options. Verify exact order, typed failures, delays, and the two source diagnostics in a CLI scenario.

The compiler now rejects `until` in `retry` and `repeat` options. The CLI scenario checks both field diagnostics and an ordinary `until` name and field. Its runtime receipt records factory order, virtual retry times, typed failures, and repeat short circuiting. Actual version 13 payloads from the previous compiler validate, serialize, and emit identical TypeScript. [CLI scenario](../../tests/e2e/cli_predicate_options_slow_test.ts) [CLI receipt](../../fixtures/e2e/cli/predicate-options/receipt.json)

**Retry limits.** Use `times` for a fixed literal retry limit. Use `while` for a predicate on the latest failure. Use a schedule for a computed limit, a delay, or a rule that uses the attempt number. Use `times` with a schedule when the schedule also needs a fixed cap.

At compiler `52f7ca05`, the three application schedules all add delays or use failure data. At site revision `f1c8b89`, no application or website example supplies a schedule only to count retries. Fixed zero-delay schedules occur in compiler tests that check schedule-specific behavior.

The probe with `times: 2` matched a schedule that returns `Some(0ms)` for `attempt <= 2` and `None` afterward. Both ran three attempts at virtual time 0 and propagated the third failure. A schedule with `attempt < 2` ran twice. A delayed schedule ran at 0, 10, and 30 ms. An error policy stopped on a permanent second failure before it reached the count limit.

The checker accepts a nonnegative safe integer literal for `times`. A local constant or computed value gives a diagnostic. A `times` call accepts a job with multiple declared failure types. Source `RetrySchedule<E>` requires one named error declaration, including when a service supplies the schedule. The tested single-error forms kept the same exported interface.

The schedule runs its step before the `times` cap. A negative schedule delay still produced a `RangeError` defect with `times: 0`. An active schedule factory failed before the first job, even with a zero count. A successful first job in the step probe gave no schedule defect.

The compiler reference and the website specification now explain when to choose each option. The specification links from Retry schedules to Retry and layers. [Compiler reference](../language-rules.md#expressions-modes-and-contracts)

**Repeat and blocks.** Use `repeat` when the same job can run more than once. For one run without a predicate, call an effectful function directly. Use a block for distinct steps. Pass the block to `repeat` when each run needs those steps.

At compiler `20c02b25`, the scan of 238 tracked `.eff` files found four direct `repeat` calls. All four are in synthetic fixtures. At site `09337f5`, the scan of 30 tracked `.eff` files found zero calls. The specification has one embedded call. The application and tutorial scan found zero blocks with repeated identical job calls. The scheduled worker recurs over a changing job key and report, with a configured wait between jobs. [Worker](../../fixtures/applications/scheduled-worker/worker.eff)

The strict build accepted `repeat(job, { times: 2 })` and a block with three job calls. Both ran three calls with cleanup in the same order and returned 30. A typed failure, defect, or interruption during the second call stopped both forms after its cleanup. `times: 0` matched one direct effectful call. Repeating a block with two distinct steps ran both steps twice in order.

The counted form and the written-out block kept the same exported interface in the type probe. The compiler requires a literal for `times`. Replacing `repeat(1, { times: 0 })` with `1` required a pure arrow and changed the interface. Keep the existing effect contract when choosing a form.

The `while` probe returned the second success when the predicate became false. An effectful predicate still ran at `times: 0`, and its typed failure reached the caller. The predicate adds its failures and service requirements to the call. With no options, `repeat(job)` has result type `never`. The unbounded runtime probe stopped on interruption and ran the active job's cleanup.

The compiler reference and website specification now teach the selection rule and the order of the predicate and count checks. [Compiler reference](../language-rules.md#error-handling-and-retry)

**Layer merging.** Use a flat `mergeLayers` call for independent Layers with the default grouping. Keep explicit grouping when cleanup depends on it. Supply acquisition dependencies in the host with `Layer.provide` or `Layer.provideMerge`.

At compiler `eea29737`, the scan of 238 tracked `.eff` files found one call. The portable publisher already uses a flat merge of three disjoint outputs. At site `6408d33`, the scan of 30 tracked `.eff` files found zero calls. The specification describes the variadic form in prose. [Portable publisher](../../fixtures/applications/portable-publisher/publisher.eff)

The compiler nests binary merges from the left. `mergeLayers(a, b, c)` and `mergeLayers(mergeLayers(a, b), c)` emit `Layer.merge(Layer.merge(a, b), c)`. Right nesting keeps `Layer.merge(a, Layer.merge(b, c))`. All three evaluated their factories in the order A, B, C. A failure in factory B skipped factory C and all acquisitions. [Lowering](../../src/core/lower.ts) [Emission](../../src/core/emit/calls.ts)

The three groupings kept the same exported interface in the type probe. Each rejected a duplicate service. Merging a layer that needs `A.a` with a layer that provides A kept `A.a` as a requirement. [Checker](../../src/core/check_builtins/layer.ts)

All three forms acquired one instance when their consumers shared the same dependency Layer. They acquired three instances when the consumers used separate Layers. The tested consumer interruption released all three services and then the shared dependency.

The failure probe made B fail after A acquired and C started. The flat and left-nested forms released A before interrupting C. The right-nested form interrupted C before releasing A. All three reported `BuildFailed` from B. Effect 4.1.2 opens child scopes for every merge and closes a failed merge's scope before it reports the failure.

The compiler reference and website specification now describe the left grouping, cleanup order, and acquisition requirements. [Compiler reference](../language-rules.md#expressions-modes-and-contracts)

**Sort keys.** Use `sort(xs)` for the natural order of orderable elements. Use a pure key function to order by a field or a computed value.

At compiler `0106e7e7`, the scan of 238 tracked `.eff` files found eight natural sorts and three projections. All eleven are in the sorting fixture. At site `47de6cc`, the scan of 30 tracked `.eff` files found zero calls. The embedded site examples have two natural sorts and one projection. These source sets have zero literal identity keys. [Sort fixture](../../fixtures/emit/core-data/sort.eff)

The emitted helper uses the same comparator for both forms. The natural form copies the array through iteration. The keyed form computes and saves one key per element before it sorts the pairs. The helper returns the sorted elements. [Sort helper](../../src/core/emit/helper_declarations.ts)

The type probe found the same exported interfaces for `int`, `number`, `string`, and identities over `int` and `string`. Both forms rejected mixed number and string elements and an untyped empty literal. A record projection succeeded when its key type was orderable. [Sort checker](../../src/core/check_builtins/collections.ts)

The six ordinary array cases returned fresh arrays with equal contents and left their inputs unchanged. Both forms kept the input order of signed zeros and placed NaN values last. A record projection also kept input order for equal zero keys and equal NaN keys. [Stable sort test](../../tests/sort_property_slow_test.ts)

A key that called `round(x)` before returning `x` raised `RangeError("int overflow")` for `[1e30]`. The natural form returned `[1e30]`. A host array with iterator values `[9, 1]` and indexed values `[3, 2]` sorted to `[1, 9]` by iteration and `[2, 3]` by key. Apply the identity key rule to ordinary arrays and to callbacks that only return their parameter.

The compiler reference and website specification now describe when to use natural order, when to use a key, and the limits of replacement. [Compiler reference](../language-rules.md#lexer-and-parser)

**Log levels.** Omit `level: "info"` from a builtin `log` call. When the call has only a message, use `log(message)`. When it has structured fields, keep the fields record. Use a level option for a severity other than `info`.

At compiler `119b7fa9`, the scan of 238 tracked `.eff` files found one plain builtin call in an architecture error fixture. At site `4d264d1`, the scan of 30 tracked `.eff` files found zero builtin calls. The embedded Effektive examples contain one plain call. The scanned source has zero explicit `info` options. [Architecture fixture](../../fixtures/errors/requirement-contract-architecture/domain.eff)

The checker defaults the level to `info`. Both spellings emit `Effect.logWithLevel("Info")`. The emitter adds `Effect.annotateLogs` when the call has a fields record. The type probe matched the exported interfaces and emitted TypeScript for the tested pairs, including empty fields. An empty options record and a named level constant both gave `type-mismatch/010`. [Checker](../../src/core/check_builtins/effect.ts) [Emitter](../../src/core/emit/families/effect.ts)

The logger received `Info` with an ambient level of `Error`. A `Warn` minimum suppressed both `Info` forms after they evaluated their message and fields. The explicit `Warn` case passed the filter. Both forms returned `void` when their inputs succeeded.

Both forms evaluated the message before the fields and evaluated the fields in source order. A message failure skipped the fields. A failure in the first field skipped the second field and the log entry. The fields overrode matching ambient annotations for one entry. The next entry received the original host annotations. [Logging runtime tests](../../tests/log_builtin_slow_test.ts)

The compiler reference and website specification now teach the plain and fields-only forms. They explain when the call needs an options record and when the runtime filters entries. [Compiler reference](../language-rules.md#error-handling-and-retry)

**Direct calls and deferred values.** Call an effectful function directly to execute its body at that point. Use `defer(expr)` to store a computation for later execution. Use `run(value)` when the expression gives the caller an `Effect` value.

At compiler `9262b893`, the scan of 238 tracked `.eff` files found ten direct builtin `run` calls. Nine use stored or passed Effect values. The other call is `run(defer(1))` in an IR fixture. At site `02296ff`, the 30 tracked `.eff` files have zero builtin `run` calls. One embedded example runs an Effect parameter. [IR fixture](../../fixtures/ir/empty-effect.eff)

The type probe gave the direct call, the immediate deferred call, and the stored deferred call the same exported interface. The deferred forms add `Effect.suspend` in TypeScript. The checker rejected `run(Counter.next())` because the call returns an `Int`. `run(defer(1))` has effect mode. Replacing that body with `1` requires a pure arrow and changes the interface. [Checker](../../src/core/check_builtins/effect.ts) [Emitter](../../src/core/emit/families/effect.ts)

The direct call and `run(defer(Operations.apply(Inputs.next())))` matched the result and argument order in the runtime probe. An argument failure prevented the operation in both forms. Both forms ran cleanup before they reported an operation failure or interruption.

Constructing the stored job with `defer` read no input. The first run read argument 1 and returned 10. The second read argument 2 and returned 20. A binding before `defer` read the argument once, and both runs returned 10.

`run` evaluated the factory before it executed the returned job. A factory failure prevented the returned job from starting. The factory and job each contributed failures and requirements to the call.

The compiler reference, website specification, and mini-book now distinguish a direct call from `run` on an Effect value. The references also describe when arguments evaluate. [Compiler reference](../language-rules.md#effect-values)

**Control job operands.** Write the job expression directly in `retry`, `repeat`, `timeout`, or `uninterruptible`. To execute a stored `Effect` in one of these calls, use `run(job)` as the operand. These calls suspend the expression. A bare `Effect` can therefore become the result of that expression.

`all`, `race`, `scoped`, and `forkScoped` can execute an existing `Effect` directly in a job slot. An ordinary function parameter with type `Effect` requires an Effect value. Use `defer(expr)` to supply a computation to that parameter. [Control checker](../../src/core/check_builtins/effect.ts) [Collection checker](../../src/core/check_builtins/collections.ts) [Scope checker](../../src/core/check_builtins/scope.ts)

At compiler `78901e5f`, the scan of 238 tracked `.eff` files found 22 accepted calls to the four scalar controls and three rejection witnesses. All 22 accepted calls use inline jobs. At site `f568feb`, the 30 tracked `.eff` files contain seven inline jobs. The 75 embedded Effektive panels contain 12 executable inline jobs and one rejection comment. [Compiler fixture](../../fixtures/emit/effectful-operands/main.eff)

The inline and `run(stored)` timeout probes kept the same exported contract. Both runtime calls read the limit before the job's arguments. A limit failure prevented the job from starting. When the job failed, both forms propagated that failure. The bare stored timeout returned the same `Effect` value and its trace contained only the limit read. `all` executed the stored value directly and matched the inline result.

The inline and `run(stored)` repeat probes evaluated the job twice in the same order. A factory inside the repeated job built two Effects. When the caller prepared the job before `repeat`, the factory ran once and the returned Effect ran twice. A bare factory call inside `repeat` built twice and returned an Effect. Its trace contained only the factory calls.

With a 5 ms timeout, the factory inside `run` was interrupted at 5 ms. The same factory finished at 10 ms when the caller prepared it first. The caller then read the limit and ran the job successfully under the timeout. A factory failure reached the caller in both forms. Preparing the factory first made that failure occur before the limit read.

The checker rejected a factory without a replayability declaration inside `retry`. Binding its returned Effect first and retrying `run(job)` passed. Keep factory construction at the intended point when changing forms. [Retry checks](../../tests/emit_effectful_operands_slow_test.ts)

The compiler reference and website specification now explain which controls execute a stored Effect directly. They describe how moving a factory changes timeout, retry, and repeat behavior. [Compiler reference](../language-rules.md#error-handling-and-retry)

Verify exact race results, failures and defects, loser finalizers, and the empty-array defect. Compare job initialization, deferred channels, and borrowed-value restrictions. Use the test clock for retry counts and delays. Verify callback order, reference updates, and log fields in focused scenarios. Keep the application cancellation checks.

### OW7. Schema and validation

**Files.** `src/core/check_builtins/schema.ts`, `src/core/emit/families/schema.ts`, `src/core/infer_inputs.ts`, `docs/inferred-input-contracts.md`, and the CLI and service workflow scenarios.

Keep the two-argument `schemaDecode` and `schemaEncode` forms. Use a named identity Schema with the same type as the shorthand. For example, `const codec: Schema<User> = schema()` supplies a Schema for `User`. Put a decoder of sealed data in its owning module. A foreign caller can encode sealed data with the owner Schema. Keep argument and validation order.

**Schema runner comparison.** One-argument `schemaDecode` derives its Schema from the expected result type. One-argument `schemaEncode` derives its Schema from the checked argument type. The surrounding result can supply a hint when the checker checks that argument. Both calls lower to the same runner as an explicit call with an identity Schema. A bare `schema()` in the first argument gives `type-mismatch/010`. [Runner checker](../../src/core/check_builtins/schema.ts) [Runner lowering](../../src/core/lower.ts)

At compiler `f167f278`, 238 tracked `.eff` files contained six one-argument runner calls. At site `12001a8`, 30 tracked `.eff` files contained the six mirrored calls. All seven runner calls in the 75 embedded Effektive panels used two arguments. Scratch copies replaced the six compiler calls across four projects. Both variants passed strict builds and kept the interface hashes of all ten modules.

The runtime probes matched records, recursive tagged data, and exact `SchemaError` issues with the corresponding identity Schemas. Both forms discarded extra wire fields. An omitted optional field stayed absent. Both `try` expressions caught the same refinement issue and propagated the input's typed failure. A host input that failed the `Age` refinement exposed the choice of Schema. Using the nullable result type for the Schema changed the issue from `Composite` to `AnyOf`.

An explicit transformation Schema can change the wire type and require different services for decode and encode. A service that selects the Schema runs before the input expression. When Schema selection failed, the probe did not read the input.

Before retirement, a caller could decode to an unsealed private type through the expected type of a public function parameter. The contextual call passed a strict build. A consumer binding that imported the private type failed with `unknown-name/002`. An exported identity Schema and an owner-side decoder each preserved the observed result and failure. If a caller cannot name this private type, the owner supplies a Schema or decoder for the explicit form.

**Runner retirement.** The CLI reports `type-mismatch/004` for both one-argument calls. The grammar retains the two-argument runners. All six calls in the four compiler projects and the six mirrored calls use named identity Schemas. The 13 application and three CLI receipts change only source and generated file hashes. [CLI receipt](../../fixtures/e2e/cli/schema-runner-arity/receipt.json) [Migration guide](../migration.md#schema-runners)

**Derivation and composition.** At compiler `57e4077f`, `schema()` and `schemaStruct` with fields in declaration order matched all ten cases for `Item`. They returned the same values from decode, encode, and make. Both discarded extra wire fields. Both left omitted optional fields absent and rejected explicit `undefined`. They returned the same validation issues. [Schema emission](../../src/core/emit/families/schema.ts)

All four tested Schema forms kept the same exported contract and interface hash. Reordering the fields changed the key order in decoded and encoded records. With both fields invalid, the first issue changed from `["sku"]` to `["quantity"]`. A composed field transformation decoded `"legacy"` as `"current"` and reversed the mapping on encode.

Use `schema()` for an identity Schema when derivation preserves the runtime behavior. Keep composition for a field transformation, a directional requirement, or a field order that callers observe.

The compiler reference and website specification document this choice. Both describe how field order and transformations affect Schemas with the same type. [Compiler reference](../language-rules.md#schema-composition)

**Schema rejection.** In a nested field, `None` produced the fixed `InvalidValue` at `code`. An authored issue preserved its message and nested `code.policy` path. An authored copy of the generic issue matched the `None` result. The tested untagged unions attempted the next branch after either rejection. Exhausting both branches kept both issues. Defects and interruption stopped fallback, and interruption ran the active callback cleanup. `None` in `schemaOptionalTransform` omitted the field in both directions. [Rejection rule](../language-rules.md#schema-composition)

**Default selection.** The omitted make input returned 17 without a wire service. A missing wire key returned 41 after the wire default and its decoder ran. The source factory could choose 29 or delegate to the constructor default. Invalid present input bypassed the corresponding default and kept its failure channel. [Constructor rules](../language-rules.md#type-side-constructor-schemamake)

**Default options.** In the text field probe, implicit and explicit `on: "missing"` and `encodingStrategy: "passthrough"` matched. A missing key defaulted. A present value passed through, and present `undefined` failed. A null value defaulted only in the tested null mode. `encodingStrategy: "omit"` omitted the encoded field with either spelling of the missing option. [Options rule](../language-rules.md#default-options-and-encoding-strategy)

**Adapter order.** With the tested encoded wire default, both orders kept `SchemaEncodedOptionalConstructorDefault`. Make produced 4, decode produced 8, and encode omitted the field after the wrapped encoder ran. The two orders kept the same failure messages, paths, and callback events. Optional transform and bridge adapters can select a target default, and the Option adapter can reset it. The references teach the constructor-inside-wire order where both orders preserve the behavior. [Adapter rule](../language-rules.md#adapter-order-rule)

Use a generated entry check for inferred source input. Use an explicit Schema runner to decode wire values and choose where failures can be caught. Keep constructor defaults and wire defaults independent. Use one documented adapter order when both orders have the same presence and default rules.

Test extra input fields, a wire decode inside `try`, distinct make and wire defaults, and effectful callbacks. Compare exact failures, issues, decoded and encoded data, and directional service requirements.

**Rejection and input recovery.** Returned rejection data let the caller inspect `blocked` and continue to its next step. A typed `Rejected` failure skipped that step. An invalid checked input failed with `SchemaError` at `amount` before any body event. An explicit two-argument decode caught the same invalid input inside `try`, returned 9, and reached the next step. Both valid input paths returned 5. [Inferred input validation](../inferred-input-contracts.md)

### OW8. Public reference and closure

**Files.** `docs/language-rules.md`, `docs/tutorial.md`, `docs/status.md`, `CONCEPTS.md`, `CHANGELOG.md`, `fixtures/website-examples.json`, `tests/website_examples_slow_test.ts`, and the sibling specification and examples.

Teach the canonical forms in the reference, tutorial, playground, and editor. Describe the contract that warrants each retained form. Validate all embedded and standalone examples against the same compiler revision.

**Traversal and record selection.** `map` and its fold equivalent returned `[30, 10, 40, 20]`. `filter` and its fold equivalent returned `[4, 2]`. A combined fold moved a projection effect before a later predicate failure. The reference teaches each traversal by its purpose and preserves combined folds. [Traversal rule](../language-rules.md#collections-and-traversal)

Spread and rebuild matched when the optional field was absent. With the field present, only the update kept it. The tagged examples kept `main#Tagged` in both forms. The spread preserved the base and the rebuild constructed the expected tagged type. [Update rule](../language-rules.md#expressions-modes-and-contracts)

**Match arms and literal spelling.** Adding `Held` gave `pattern/001` in the match with named arms. The wildcard match stayed valid. The probes returned 1.5 for `1.5` and `15e-1`, and 5000 milliseconds for `5s` and `5000ms`. Unary `-` and `0 - e` have the same IR for supported operands. A `Duration` uses `0ms - d`. [Unary tests](../../tests/check_unary_test.ts) [Duration tests](../../tests/duration_literal_test.ts)

Check the three gate applications and both additional witnesses. Review changes in wire data, errors, cancellation, cleanup, and service acquisition. A difference requires an explanation and an accepted disposition before the unit lands. Record evidence for all ledger entries. Put source migrations in the changelog and migration guide.

---

## Verification Contract

| Gate | Pass condition |
| --- | --- |
| Behavior before edits | A public scenario reproduces a defect, demonstrates a duplicate, or distinguishes retained contracts. Each scenario asserts the relevant observable result exactly. |
| CLI and editor | Targeted `deno test --allow-all` runs for `tests/e2e/cli_slow_test.ts` and `tests/e2e/lsp_slow_test.ts` pass. Use `deno task test:browser` for playground changes. |
| Old and new comparison | Check source diagnostics and generated TypeScript. Compare exported interfaces, values, typed failures, defects, cancellation, service events, cleanup, and wire data where relevant. |
| Full compiler | `deno task check` passes on each unit. Measure the small case before scaling. Obtain approval for runs that exceed two minutes. |
| IR and coverage | Run `deno task rules:unfired` for affected validator rules and `deno task coverage` for the repository floors. Review directed mutation survivors under the existing policy. |
| Applications | The service workflow, scheduled worker, and stream processor retain their gates. The order lifecycle and portable publisher retain their witness results. |
| Site | Run the compiler's `tests/website_examples_slow_test.ts`. Run `deno task test` and `deno task typecheck` in the sibling repository. |
| Receipts | Only `deno task e2e:update` writes receipts. Read each receipt diff and compare it with its literal assertion. |

## Definition of Done

All 57 findings have evidence for their disposition. Each retired form has an exact diagnostic and a safe edit or a named manual migration. A user can follow the migration without changing the program contract. The reference and compiler agree on accepted forms.

Each unit has a local `main` commit. The final gates and five application checks pass on the combined revision. The language owner controls approval and release. Engineers keep both checkouts local.

---

## Appendix

### Audit ledger

The audit order fixes the identifiers. Retire means the compiler removes the form or implicit behavior. Canonicalize means the reference and examples use one form. Retain means the reference explains the distinct contract and a scenario verifies it.

| Finding | Action | Closure check |
| --- | --- | --- |
| OWF01 (variant representation) | Retire | OW5 (explicit tagging). Declare tags at their records. Reject ambiguous legacy unions before emission. Plain inline variants retain their written wire fields. |
| OWF02 (absence) | Retain | OW8 (public reference and closure). Use `Option` for application absence, `null` for present null data, and `?` for a missing field. Verify their distinct values. |
| OWF03 (rejected outcomes) | Retain | OW8 (public reference and closure). Use return data for inspection and `fail` to leave the normal path with a typed error. Verify both channels. |
| OWF04 (input validation) | Retain | OW7 (Schema and validation). Use inferred entry validation, wire decode, or a static refinement proof according to the boundary. |
| OWF05 (input recovery boundary) | Retain | OW7 (Schema and validation). An explicit decode can fail inside a `try`. An entry check runs before the body. Check both. |
| OWF06 (service dependencies) | Retire | Completed by SH3 (ordinary service imports). An export's `with` clause sets the active bound. A deferred parameter keeps its own requirements. |
| OWF07 (function contracts) | Retain | OW4 (contracts and imports). Infer an omitted `fails` clause or an omitted private `with` clause. An omitted export `with` closes the set. Keep written bounds to detect changes. |
| OWF08 (whole-service requirements) | Retire | OW4 (contracts and imports). Enumerate the original methods in requirement lists. Keep bare `Scope` and whole-service names in Layer provision. Verify that later method additions leave the written requirement set fixed. |
| OWF09 (provider location) | Retain | OW8 (public reference and closure). Use source Layers for source composition and TypeScript host layers for imported drivers. The host entry supplies each layer. |
| OWF10 (Layer composition) | Retain | OW6 (effect and collection APIs). Merge independent layers. Check lifetime and output capabilities. Source defines and exports layers, and `mergeLayers` merges them. Layer composition happens in the host entry with `Layer.provide`, `Layer.provideMerge`, and `Effect.provide`. Source has no `provide` (amended by the services plan, SH6; unit SH4). |
| OWF11 (cleanup) | Retain | OW8 (public reference and closure). Use `using` for a borrowed resource, `try ... finally` for protected work, and `scoped` for a scope lifetime. Verify when cleanup runs. |
| OWF12 (reference update) | Retain | OW6 (effect and collection APIs). Use `updateRef` for atomic change. Keep `getRef` and `setRef` for independent actions. Test concurrent writes. |
| OWF13 (collection representation) | Retain | OW8 (public reference and closure). Use arrays for eager homogeneous values, tuples for fixed positions, and streams for demand. Explain bracket context. |
| OWF14 (work scheduling) | Retain | OW6 (effect and collection APIs). Use blocks for sequence, `all` for independent jobs, and `map` for per-element work. Verify ordering and cancellation. |
| OWF15 (validated construction) | Retain | OW7 (Schema and validation). Use a source constructor for a checked value and `schemaMake` for runtime make input. Verify error and wire contracts. |
| OWF16 (optional wire fields) | Retain | OW7 (Schema and validation). Document each adapter's exact presence, null, direction, and service rules. Assert missing, null, and present inputs. |
| OWF17 (Schema union choice) | Retain | OW7 (Schema and validation). Use tag dispatch for tagged branches and ordered attempts for overlapping wire alternatives. Verify dispatch and branch order. |
| OWF18 (function body arrow) | Retire | OW1 (baseline and arrows). Require the existing exact arrow rule. Test both accepted modes and both wrong arrows. |
| OWF19 (direct call or pipe) | Retire | OW3 (direct calls). Retire pipelines. Verify each migrated stage keeps evaluation and suspension order. |
| OWF20 (lambda parentheses) | Retire | OW2 (expression syntax). Require parentheses around the single parameter. Verify identical inferred types. |
| OWF21 (single expression body) | Canonicalize | OW2 (expression syntax). Use direct value bodies where the expression is equivalent. Retain blocks with scope or sequence needs. |
| OWF22 (record body grouping) | Canonicalize | OW2 (expression syntax). Use a direct explicit record body. Keep grouping where an empty record would otherwise parse as a block. |
| OWF23 (record field shorthand) | Retire | OW2 (expression syntax). Use explicit field names and values. Verify binding resolution. |
| OWF24 (destructuring) | Retire | OW2 (expression syntax). Use a capture plus field reads where necessary. Verify one initializer and ordered reads. |
| OWF25 (Boolean branching) | Retire | OW2 (expression syntax). Use `if` for ordinary exhaustive Boolean pairs. Matching covers distinct data domains and wildcard behavior. Verify refinements. |
| OWF26 (short circuit) | Canonicalize | OW2 (expression syntax). Use `&&` and `\|\|` for conditional Boolean combinations. Check skipped right-hand effects. |
| OWF27 (void guard) | Retire | OW2 (expression syntax). Omit an empty else when the branch returns `void` or diverges. Verify the exact same result. |
| OWF28 (absence fallback) | Retire | OW2 (expression syntax). Migrate `??` to explicit `match`. Verify subject and fallback evaluation. |
| OWF29 (final match arm) | Canonicalize | OW8 (public reference and closure). Name the last case in an exhaustive known set. Use `_` for an intentional catch-all. Verify later variants require review in the first case. |
| OWF30 (negation) | Canonicalize | OW8 (public reference and closure). Teach unary negation for negating. Keep arbitrary subtraction and comparison. Check accepted operand classes. |
| OWF31 (contextual construction) | Retire | OW5 (explicit tagging). Use explicit construction for tagged variants. Keep ordinary literal assignability to an untagged identity. Check wire and refinement behavior. |
| OWF32 (inferred parameter) | Retire | OW4 (contracts and imports). Omit `unknown` where omission selects the same checked inference. Preserve explicit raw annotations and the effect of function binding types. |
| OWF33 (callback annotation) | Canonicalize | OW4 (contracts and imports). Use context for inline callbacks. State the contract on named arrows when they declare a signature. Check mismatches. |
| OWF34 (local result annotation) | Canonicalize | OW4 (contracts and imports). Infer a local result when it supplies no information or bound. Keep required annotations. |
| OWF35 (failure set alias) | Retain | OW4 (contracts and imports). Name a shared failure set that can follow its alias or contain private members. Write individual identities for a fixed row. |
| OWF36 (transparent aliases) | Canonicalize | OW8 (public reference and closure). Name a reusable contract. Inline an anonymous shape when it has no reusable role. Verify aliases carry no identity. |
| OWF37 (empty type channels) | Canonicalize | OW4 (contracts and imports). Omit trailing defaults. Keep interior placeholders for a later slot. Compare interface types. |
| OWF38 (set member order) | Canonicalize | OW8 (public reference and closure). Use canonical set order in the compiler output and examples. Verify ordered Schema execution keeps its separate rule. |
| OWF39 (equal literal spellings) | Canonicalize | OW8 (public reference and closure). Use simple decimals and a readable exact duration unit in examples. Keep equivalent lexical spellings and duplicate-arm checks. |
| OWF40 (formatting) | Canonicalize | OW8 (public reference and closure). Follow existing formatting rules. Keep structural newlines and grouping. |
| OWF41 (immediate effect) | Canonicalize | OW6 (effect and collection APIs). Call an effectful operation directly for immediate execution. Use `run` for an Effect value. Preserve when arguments evaluate. |
| OWF42 (control job operand) | Canonicalize | OW6 (effect and collection APIs). Use inline expressions in scalar controls and `run(job)` for stored Effects. Keep factory evaluation at the intended point. |
| OWF43 (race overload) | Retired | OW6 (effect and collection APIs). Use one array in source. Keep version 13 IR support for existing payloads. |
| OWF44 (retry and repeat predicates) | Retired | OW6 (effect and collection APIs). Use `while`. Preserve factory order, short circuit effects, and version 13 IR support. |
| OWF45 (retry limit) | Canonicalize | OW6 (effect and collection APIs). Use `times` for fixed literal limits. Use a schedule for a computed limit, a delay, or a rule that uses the attempt number. |
| OWF46 (repeat or sequence) | Canonicalize | OW6 (effect and collection APIs). Use `repeat` to run one job again. Use a block for distinct steps. Compare termination, cleanup, and the effect contract. |
| OWF47 (nested Layer merge) | Canonicalize | OW6 (effect and collection APIs). Use a flat call for the equivalent left grouping. Keep a grouping when failure cleanup depends on it. |
| OWF48 (identity sort key) | Canonicalize | OW6 (effect and collection APIs). Use `sort(xs)` for natural order on ordinary arrays. Use a key for a projection or computation. |
| OWF49 (map and filter via fold) | Canonicalize | OW8 (public reference and closure). Teach `map` and `filter` for per-element work and `fold` for reduction. Keep general callbacks legal. |
| OWF50 (record update or rebuild) | Canonicalize | OW8 (public reference and closure). Use spread for updates and a literal for new records. Check identity and absent fields. |
| OWF51 (default log level) | Canonicalize | OW6 (effect and collection APIs). Omit `level: "info"`. Keep structured fields and omit the options record when no fields remain. |
| OWF52 (Schema runner arity) | Retired | OW7 (Schema and validation). Both runners require two arguments. A private type can require a Schema or decoder from its owner. |
| OWF53 (derivation or composition) | Canonicalize | OW7 (Schema and validation). Derive an identity Schema when it preserves the runtime behavior. Keep composition for distinct transformations, directional rules, or observable field order. |
| OWF54 (Schema rejection) | Retain | OW7 (Schema and validation). Return `None` for standard rejection. Fail with `SchemaIssue` for authored detail. Verify the exact issue. |
| OWF55 (factory and defaults) | Canonicalize | OW7 (Schema and validation). Use constructor defaults for make input and wire defaults for decode. Keep factories for application decisions. |
| OWF56 (default Schema options) | Canonicalize | OW7 (Schema and validation). Omit explicit default option keys. Verify missing, present, and null values. |
| OWF57 (adapter order) | Canonicalize | OW7 (Schema and validation). Put the constructor adapter inside the wire adapter when both orders have the same semantics. Verify each default fires at its own boundary. |

### Closure evidence

| Findings | Evidence |
| --- | --- |
| OWF01, OWF31 | The [constructor migration receipt](../../fixtures/e2e/cli/identity-constructor-migration/receipt.json) checks refinement and wire tags. |
| OWF02, OWF03 | [Option tests](../../tests/concise_source_test.ts) and [nullable match tests](../../tests/check_nullable_binding_test.ts) cover absence. The [rejection comparison](#ow7-schema-and-validation) records returned data and typed failure. |
| OWF04, OWF05 | The [inferred entry scenario](../../tests/e2e/cli_inferred_entry_slow_test.ts) checks entry validation. The [recovery comparison](#ow7-schema-and-validation) records pre-body rejection and in-body recovery. |
| OWF06–OWF08 | The [services plan and checked contracts](#ow4-contracts-and-imports) record ordinary imports, explicit bounds, and method expansion. |
| OWF09, OWF10, OWF47 | The [concurrency suite](../../tests/emit_concurrency_slow_test.ts) checks host provision. The [Layer comparison](#ow6-effect-and-collection-apis) records acquisition, cleanup, and grouping. |
| OWF11–OWF14 | The [concurrency suite](../../tests/emit_concurrency_slow_test.ts) checks cleanup and atomic updates. The [stream processor scenarios](../../tests/e2e/applications_stream_processor_slow_test.ts) check ordered batches and cleanup. The [reference](../language-rules.md#collections-and-traversal) gives the collection and schedule choices. |
| OWF15–OWF17 | The [constructor tests](../../tests/schema_constructor_test.ts) and [adapter tests](../../tests/schema_adapter_source_test.ts) cover make input, optional descriptors, and Schema unions. The [Schema runtime suite](../../tests/schema_slow_test.ts) checks directional effects and cleanup. |
| OWF18–OWF20 | The CLI receipts check [arrows](../../fixtures/e2e/cli/arrow-mode-diagnostics/receipt.json), [evaluation order](../../fixtures/e2e/cli/emit-eval-order/receipt.json), and [parenthesized parameters](../../fixtures/e2e/cli/parenthesized-arrow-parameters/receipt.json). |
| OWF21–OWF28 | The [expression comparisons](#ow2-expression-syntax) record the accepted forms, removed syntax, and effect order. |
| OWF29, OWF30, OWF39 | The [match and literal comparisons](#ow8-public-reference-and-closure) record the new-variant check and equal literal values. The [unary tests](../../tests/check_unary_test.ts) check accepted operands and emitted equivalence. |
| OWF32–OWF35, OWF37 | The [contract comparisons](#ow4-contracts-and-imports) record input inference, written bounds, alias authority, and type argument defaults. |
| OWF36, OWF38 | The [alias resolution tests](../../tests/emit_alias_resolution_test.ts) distinguish transparent aliases from identities. The [Schema set tests](../../tests/schema_set_serialization_test.ts) and [IR list census](../../tests/schema_provides_set_test.ts) distinguish ordered lists from sets. |
| OWF40 | The [emitter tests](../../tests/emit_test.ts) compare exact formatting. The [language reference](../language-rules.md#lexer-and-parser) records the source syntax and structural line rules. |
| OWF41–OWF46, OWF48, OWF51 | The [effect and collection comparisons](#ow6-effect-and-collection-apis) record the runner rules, race arity, predicate retirement, and canonical options. |
| OWF49, OWF50 | The [traversal and record comparisons](#ow8-public-reference-and-closure) record matching results, effect timing, tags, and optional field presence. |
| OWF52–OWF57 | The [Schema comparisons and retirement](#ow7-schema-and-validation) record the arity receipt, identity behavior, issues, and default boundaries. |
