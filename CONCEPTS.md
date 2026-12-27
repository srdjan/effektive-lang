# Concepts

> Shared domain vocabulary for this project — entities, named processes, and status concepts with project-specific meaning. Seeded with core domain vocabulary, then accretes as ce-compound and ce-compound-refresh process learnings; direct edits are fine. Glossary only, not a spec or catch-all.

## Checking pipeline

### Typed IR

The versioned, serializable intermediate form of a checked module, in which every expression node carries an annotation.

The emitter reads only the typed IR, and the independent validator checks it, so the typed IR is the contract between the checker and every later stage.

### Annotation

The type, execution mode, and active failure and requirement sets that the checker records on each expression node of the typed IR.

The independent validator recomputes each annotation from the node's children. An annotation that copies an outside hint, such as the expected type of a binding, can differ from the recomputed value even when the program is valid.

### Expected type

The type that the checker gives to an expression from its context, such as a binding annotation or the parameter of a builtin, before the checker checks that expression.

An expected type is a constraint as well as information: the branches of a conditional or match must each fit it, and the conditional then takes it as its type. Some builtins also read their own type from it. A type built only to supply information must therefore go only to the forms that need it.
_Avoid: hint, when the type is also enforced_

### Independent validator

The second checker that recomputes every annotation of the typed IR without shared code with the source checker, and reports each disagreement.

It acts as a differential oracle: a program that the checker accepts and the validator rejects shows a defect in one of the two. A disagreement is repaired so that both derive the same annotation, not by weakening the validator.
_Avoid: IR checker, second pass_

### TypeScript outputs

The per-program `TypeScriptOutputs` cache of emitted text, span tables, and source maps.

The frontend owns checking and lazy lowering. Output queries take a revision explicitly and reuse its lowering-result object as a weak cache key. Source hover needs neither lowering nor output; combined hover takes this cache to add the backend declaration.

### Type table

The checker stores each structural type once in shared interned storage and refers to it by a reference number.

Each revision has separate alias definitions and error-record definitions over that shared storage.
Later updates cannot change the definitions that an earlier revision reads.
Cached modules retain their last-check tables.
The current revision exposes its own table through `Revision.types`.

Reference numbers depend on intern order.
A reference number must never decide an order, choice, or message that the user can see.
A canonical structural key decides those results; the reference number only breaks ties.

### Disk program

The second `Program` of a language-server project that sees only the disk texts and never the open-document overlay. Each save round updates it and writes the generated files from it.

It exists so that a generated file always comes from saved source: the overlay program serves diagnostics and hover, and the disk program serves file output.
_Avoid: mirror, shadow program_

### Complete workspace snapshot

A successful read of every required project entry.
A failed inspection returns an error and leaves the previous complete inputs available.
The existing skip rules still apply to confirmed missing files, cycles, and links outside the root.

### Prelude table

The one table that lists every prelude operation, with a flag that tells whether a source binding may shadow it.

The prelude name type and the name sets all derive from this table. The checker keeps one family row for each prelude name except the option constructors `Some` and `None`. A row holds a prologue and a handler. A name without a row is a compile error. A row may state that the handler tests its own argument count.

### Stage set in diagnostics

The checker retains the effect set of a retired pipeline stage to report migration diagnostics. The set contains the effects that the stage introduces. A quiet value is pure and has no failure or requirement. The checker uses a quiet value of the same type to check the stage independently of the left operand. Valid source uses direct calls.

## Type identity

### Type identity

A `type` declaration has identity by name. It has none when its body is a union with a non-literal member or a bare name.

Examples are `type UserId = string`, `type Cents = int`, `type Status = "pending" | "paid"`, and `type User = { id: UserId, name: Name }`. A literal-only union gives identity. The bodies `void`, `never`, and `unknown` give identity too.

Two different types with identity never mix. This holds when their bodies are equal and when they come from different modules. A value of a type with identity fits its own body. An unnamed value fits a type with identity when the value fits its body, except that identity-erased operator results (`Cents * Cents`, `Cents / 2`, `Cents % Cents`, `Duration / Duration`, `NonEmpty + ""`) require an explicit constructor to adopt an identity. Unrefined string `+` preserves string identity (`u + ""` keeps `UserId`). An unnamed value is a literal, a non-erased operator result, or an inline record, array, or tuple literal. A value of another type with identity needs the constructor, as in `Text(key)`. The builtin `Duration` and `Instant` are the closed exceptions: an unnamed value never fits either, so only a duration literal, `now()`, or arithmetic of the two types makes one.

The identity exists in the checker. The emitted TypeScript of an untagged type is the schema and the type of its body.
_Avoid: nominal type, brand type, data type_

### Transparent alias

A `type` declaration whose body is a union with a non-literal member, or a bare name. Examples are `type Article = Draft | Published` and `type Alias = User`.

A transparent alias is interchangeable with its body. It has no constructor and no identity.

### Tagged record

A record type that a `tagged type` declaration declares. Only a record identity can use `tagged` (`declaration/021`).

A tagged record value carries a runtime `_tag` of the form `<module>#<Name>`. The emitter prints `Schema.TaggedStruct`. A record literal written at exactly the expected tagged type constructs the value with no call. A computed value needs `Name(value)`.

Union membership does not tag a record. If a union would have assigned tags under the former rule, `declaration/022` names the records that need `tagged type`. A union of records with a literal discriminator field is a different concept: it needs no runtime tag.
_Avoid: nominal record, data record_

### Tagged domain

The pattern domain of a `match` subject whose members are all tagged records or errors, after transparent aliases unfold.

Arms name the members, as in `Circle(c)`. Coverage needs one arm for each member or `_`. A record pattern does not apply to a tagged domain. A subject that mixes tagged members with other members has no domain, and the checker reports it.

### Sealed type

A type with identity whose declaring module owns construction and the operations that can invalidate its rules.

The declaration uses `sealed type Name = T`. Other modules can pass, compare, and read values. The owner exports conversions and decoders when needed. `sealed` on a transparent alias gives `declaration/017`.
Emitted TypeScript attaches an unexported `unique symbol` phantom brand and disables `.make` at zero runtime cost, so type-checked foreign TypeScript cannot pass a raw value without an unsafe cast. An object spread of a sealed record, or a decode with a Schema of the type, can still make an instance that the owner did not make.
_Avoid: sealed nominal type_

### Secret type

An opaque data-only nominal identity declared with `[export] [sealed] secret type Name = Base [where ...]` (IR version 15) whose values cannot be inspected, widened, compared, logged, put into `error` fields, serialized via `schemaEncode`, or laundered through `schemaDecode` (`secret/001`).

The sole elimination form is the direct-only, non-shadowable `declassify(x)` builtin, which returns `Base` (restricted to the declaring module when `sealed` via `sealed/001`). Transitive `declassify` calls are tracked across modules for `architecture` `forbidDeclassify: true` (`requirement-contract/004`), `effektive check --matrix` (`Declassify` column `D`), and `effektive diff`. Emitted TypeScript maps `secret` types to Effect 4's `Redacted` (`Schema.RedactedFromValue`, `Redacted.make`, `Redacted.value`).
_Avoid: tainted type, redacted type_

### Closed unit

A builtin type with identity over `int`, such as `Duration` or `Instant`, that no unnamed number fits.

A value of a closed unit widens to `int`. Its arithmetic follows its own operator rules, so `Duration + Duration` gives a `Duration` and `Duration + 3` is a type mismatch. A `where` refinement over `Duration` or `Instant` (such as `type Delay = Duration where (d) => d >= 0ms`) creates a refined nominal identity that preserves closed-unit isolation while allowing proved adoption from its unit base and widening back to its unit. The numeric data builtins and `text` reject a closed unit argument. The checker and the independent validator both enforce each of these rules.

### Pure function type

A function type that requires pure execution and empty failure and requirement sets.

The form is `(value: T) => U`. The [effect arrow](#effect-arrow) gives an effect function type, as in `(value: T) ~> U`. Only an effect function type takes `fails` and `with` rows.
A pure function fits an effect function type. An effect function does not fit a pure function type.
The `pure` modifier no longer exists. Empty effect sets alone do not establish purity.

## Verification

### Surface snapshot

The refactor oracle for command-line and language server output. `fixtures/surface/cli.json` records the exit code and the ordered events of each command-line case. `fixtures/surface/lsp.json` records each message that the server sends in one scripted session.

`tests/surface_test.ts` compares the current build with these files. Run `deno task surface:update` only after a deliberate change of that output.
_Avoid: golden file, transcript_

### Slow suite

The test files that may start subprocesses, such as `deno check` and `deno run` of emitted code.

The runner runs the files in parallel, one file for each worker, and runs the tests of one file in order. So the longest file sets a lower bound on the wall time. All files run in one process, so a name built from the process ID is not private to one file. Each run starts with an empty dependency cache, and all files of the run share it. A change for speed counts only when it lowers the wall time of the whole suite.

### Mutant

One small fault that `deno task mutate` makes in a copy of the source, such as a flipped comparison.

A test kills a mutant when the test fails against that fault. A mutant that no test kills is a survivor, and it shows a missing test or a change that no input can observe.
_Avoid: mutation fixture, which is a forged IR in `scripts/validate_fixtures.ts`_

### Survivor register

The tracked list of the survivors that the project accepts, with one row and one reason for each survivor.

A mutation run fails for a survivor with no row, and for a stale row: a row that does not match exactly one site. The slow test suite finds each stale row, in every file. Only a mutation run finds a survivor with no row, so a module can keep such survivors from before a change.
_Avoid: ignore list_

### Property test

A test that generates its inputs from a literal table of seeds and asserts one law over each input.

The test also asserts literal counts of each outcome, so it cannot pass with no effective input. `docs/testing.md` lists each property test and what it can miss.
_Avoid: fuzz test_

### Scenario

An end-to-end test that starts one public surface as a separate process, drives it as a user or client would, and ends with a **Receipt**.

The surfaces are the command-line tool, the language server, the playground page in a headless browser, and a compiled application. Each external party of an application is a **Digital twin**. A scenario also asserts its main claim as a literal value, so that an update of its receipt cannot hide a wrong behavior. New features and bug fixes get scenarios, not unit tests.
_Avoid: e2e case, integration test_

### Digital twin

A stateful, in-process replica of an external party of an application, such as a job system or a remote catalog, that the real adapter code runs against.

A twin replaces the party, not the adapter. It keeps an ordered event log, accepts a scripted fault plan that can fail a call before or after its effect, and uses no wall clock and no unseeded random value. Files and SQLite stay real, so they have no twin. When a party has a real local counterpart, a conformance **Scenario** compares the canonical logs of the twin and the real adapter.
_Avoid: mock, fake, double (an in-memory double of a unit test is a different thing)_

### Receipt

The committed JSON artifact of one **Scenario**: the hashes of its inputs, each step and what the user observed, the files that each step changed, and the event log of each **Digital twin**.

The scenario compares a fresh receipt byte for byte with the committed one, so a receipt holds no time, absolute path, process ID, port, or unseeded random value. Temporary roots appear as the token `<root>`. Only the explicit update task writes receipts, and the gate never does.
_Avoid: snapshot, golden file_

## Function contracts

### `with` clause

The part of a function header that lists the services that the body needs, such as `with Users.find | Users.save`.
A name in the clause is a service method or the reserved capability `Scope`. A bare service gives `requirement-contract/005`.
A written clause is a checked upper bound. An exported function closes its omitted clause as empty. A local function still infers an omitted clause.
_Avoid: uses clause_

### `fails` clause

The part of a function header that lists the errors that the body can raise.
A written clause is a checked upper bound on the failure set of the body.
`fails never` writes an empty set. An editor action writes the inferred set as a clause.
_Avoid: error clause_

### Effect arrow

The arrow `~>` of a function that runs effects. A pure function uses the arrow `=>`.
The compiler infers the mode of the body, and then compares the written arrow with that mode.
A `=>` on a body with effect mode gives `execution-mode/006`. A `~>` on a pure body gives `execution-mode/007`.
A quick fix in the editor and `effektive check --fix` replace the wrong arrow. A `match` arm and a `catch` handler keep `=>`, because an arm is not a function.

### Inferred contract

The failure set or service set that the compiler solves from a function body, when the header omits the clause.
Every function with a body infers an omitted `fails` clause. Only a local function infers an omitted `with` clause.
A new failure, service requirement, or ambient `Clock`/`Random` dependency in an exported function reaches host TypeScript with no diagnostic unless guarded. A written `fails` clause or `effektive diff --fail-on-major` against a saved `effektive interface` snapshot guards against this.

### Contract origin

A node of a function body that introduces a failure or a service requirement, such as a `fail(...)` or a service method call.
When a written clause misses an entry, the contract diagnostic gives each origin of that entry as a related location.
Through a call, the origin is the call, not a node inside the called function.
_Avoid: error source, cause_

### Value provenance

The origin of a value or one component: an input, a local producer, or an unresolved origin.
Transferred input components keep their exemption from the module's service bound.
A produced component retains its requirements when an input contains the same capability.
An unresolved origin retains the requirements of the checked expression type.

### Replayability

An optional contextual `readonly` or `idempotent` modifier on a `service` method declaration.
Unannotated methods default to non-idempotent writes; `retry`, `race`, and replayable `layer` method implementations reject incompatible operations, `race` accepts only `readonly` methods, `retry` and `race` reject unscoped `Scope` and writes (`setRef` or `updateRef`) to an outer `Ref`, `retry` rejects a job that can fail after an `idempotent` call succeeds, and concurrent `all`/`map` (`concurrency > 1` or `"unbounded"`) reject outer `setRef` (`requirement-contract/003`). The rules follow a name to the function or the job that it holds.
`retry` also rejects a body that can fail after an `idempotent` call succeeds, because the next attempt runs that call again.
`readonly` promises that a call has no observable effect. `idempotent` promises law R: a failed call that `retry` repeats, followed by a successful call with equal arguments, has the effect of one successful call.

### Architecture rule

A project policy rule in `effektive.json` (`architecture` array) matching modules by `from` pattern to enforce `pure`, `allowServices`, `forbidServices`, `forbidScope`, `forbidClock`, `forbidRandom`, `forbidDeclassify`, `writtenContracts`, `forbidRedundantGuards`, `forbidUnknownInput`, `forbidSchemaDecode`, `checkedExports`, `readonlyServices`, or `requireSafeIntArithmetic` across matching modules (`requirement-contract/004`; `refinement/001` for redundant or impossible `if` guards; `refinement/002` for integer arithmetic without a safety proof). `writtenContracts: true` requires each exported function to write its `fails` clause. Top-level `nominalBrands: true` emits phantom TypeScript `unique symbol` brands via `$nominal` for unsealed untagged data-only nominal types.

### Design matrix

The checked-contract FR × DP table printed by `effektive check --matrix` (`analyzeArchitectureMatrix`), classifying exported functions by execution mode, replayability (`R`/`I`/`W`), `Scope` (`S`), ambient `Clock` (`C`), ambient `Random` (`N`), and overall coupling (`uncoupled`, `decoupled`, or `coupled`).

### Host audit

The static TypeScript FFI escape check invoked by `effektive check --audit-host` (`src/cli/host_audit.ts`), scanning hand-written host `.ts`/`.tsx`/`.mts`/`.cts` files for unsafe type assertions (`host-audit/001`: `as any`, `as never`, `as unknown as <T>`, non-`.tsx` `<any>`/`<never>`, while permitting safe `as unknown` widening) and suppression directives (`host-audit/002`: `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`).

## Inferred inputs

### Input contract

The finalized type that a function body requires from a parameter.
Omitted parameter types and explicit `unknown` infer the same contract.

### Callable evidence

Partial internal evidence that an expression can be called.
It holds known parameter types, optional result information, and checked flags.
It does not claim a complete function type or execution contract.

### Input demand

A type requirement for an inferred parameter or one of its field paths.
The demand retains its source node for diagnostics.

### Deferred input call

A call whose inferred callee has no usable callable contract yet.
The resolver processes each distinct recovered contract once through a finite worklist.
An unresolved call requires a concrete annotation.

### Checked entry

An exported function that accepts raw input and validates its inferred contract when its Effect executes.
Without a `fails` clause, its inferred failure set includes `SchemaError`.
Its function type carries checked flags. Its body uses finalized parameter types.

### Concrete refinement

A contextual `where` predicate on a type with identity, supporting integer difference constraints, exact IEEE-754 finite `number` ordering constraints (`Schema.Finite` + `Number.isFinite` guards), `Duration` literals, `len(x)` bounds, and discrete string-literal or boolean equality constraints (`equals-literal`).
Construction, adoption, arithmetic, updates, and float division require proof of the predicate.

### Proof certificate

A serializable record of Boolean splits and O(1)/linear-time contradiction witnesses (`false`, integer `negative-cycle`, exact binary64 `real-negative-cycle`, or discrete `literal-conflict`) for a refinement obligation.
The independent validator reconstructs the obligation and checks the certificate with separate code.
