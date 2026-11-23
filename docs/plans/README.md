# Plan registry

Each ledger or plan uses its own ID prefix. A new document must not reuse a prefix that another document uses for different items. Pick a new prefix, and add it to this table. A plan that is complete moves to `docs/archive/plans/`, and its row gets the new path.

| Prefix | Document | Scope |
| --- | --- | --- |
| — | [`docs/plans/2026-10-19-application-acceptance-rule.md`](2026-10-19-application-acceptance-rule.md) | Application acceptance rule and feature-selection stopping boundary |
| R, P0, D | [`docs/archive/plans/2026-10-20-rederive-review.md`](../archive/plans/2026-10-20-rederive-review.md) | Rederive review |
| H, P, S, T, W, Q | [`docs/archive/plans/2026-10-20-hardening-pruning.md`](../archive/plans/2026-10-20-hardening-pruning.md) | Hardening and pruning |
| FI | [`docs/archive/plans/2026-10-20-extreme-identifier-formatting.md`](../archive/plans/2026-10-20-extreme-identifier-formatting.md) | Extreme identifier formatting |
| RS | [`docs/archive/plans/2026-10-21-refactor-simplify.md`](../archive/plans/2026-10-21-refactor-simplify.md) | Refactor and simplify |
| AU | [`docs/archive/plans/2026-10-21-audit-fixes.md`](../archive/plans/2026-10-21-audit-fixes.md) | Audit fixes |
| SV | [`docs/archive/plans/2026-10-21-save-transpilation.md`](../archive/plans/2026-10-21-save-transpilation.md) | Save transpilation |
| FX | [`docs/archive/plans/2026-10-21-correctness-fixes.md`](../archive/plans/2026-10-21-correctness-fixes.md) | Accepted correctness work |
| ER | [`docs/archive/plans/2026-10-21-editor-release.md`](../archive/plans/2026-10-21-editor-release.md) | Accepted release work |
| CK, IC, ED | [`docs/archive/plans/2026-10-22-decoupling-review.md`](../archive/plans/2026-10-22-decoupling-review.md) | Decoupling work |
| NT | [`docs/archive/plans/2026-10-23-nominal-data-types.md`](../archive/plans/2026-10-23-nominal-data-types.md) | Nominal data types |
| EX | [`docs/archive/plans/2026-10-23-nominal-examples.md`](../archive/plans/2026-10-23-nominal-examples.md) | Nominal examples |
| HB | [`docs/archive/plans/2026-10-23-host-boundary-checks.md`](../archive/plans/2026-10-23-host-boundary-checks.md) | Host boundary checks |
| CM | [`docs/archive/plans/2026-10-23-host-interface-companion.md`](../archive/plans/2026-10-23-host-interface-companion.md) | Companion module of host interfaces |
| NM | [`docs/archive/plans/2026-10-23-nominal-keyword.md`](../archive/plans/2026-10-23-nominal-keyword.md) | The `nominal` keyword |
| PP | [`docs/archive/plans/2026-10-23-portable-applications.md`](../archive/plans/2026-10-23-portable-applications.md) | Portable application roadmap |
| PX | [`docs/archive/plans/2026-10-23-portable-extensions.md`](../archive/plans/2026-10-23-portable-extensions.md) | Approved portable extensions |
| TE | [`docs/archive/plans/2026-10-24-terse-source.md`](../archive/plans/2026-10-24-terse-source.md) | Terse source work |
| MS | [`docs/archive/plans/2026-10-24-compiler-boundaries-source-forms.md`](../archive/plans/2026-10-24-compiler-boundaries-source-forms.md) | Compiler boundaries, IR v4, and concise source forms |
| NI | [`docs/archive/plans/2026-10-24-implicit-nominal-ideation.md`](../archive/plans/2026-10-24-implicit-nominal-ideation.md) | Ideation for nominal identity on `type` declarations |
| TI | [`docs/archive/plans/2026-10-24-type-identity.md`](../archive/plans/2026-10-24-type-identity.md) | Type identity work |
| TD | [`docs/archive/plans/2026-10-25-type-identity-rederive.md`](../archive/plans/2026-10-25-type-identity-rederive.md) | Type identity rederive plan |
| TCM | [`docs/plans/2026-10-24-typescript-content-mappers.md`](2026-10-24-typescript-content-mappers.md) | Deferred TypeScript content mapper integration experiment and adoption assessment |
| RV | [`docs/archive/architecture-review-2026-10-25.md`](../archive/architecture-review-2026-10-25.md) | Architecture review |
| RF | [`docs/archive/plans/2026-10-25-review-follow-up.md`](../archive/plans/2026-10-25-review-follow-up.md) | Follow-up work of the architecture review |
| RW | [`docs/archive/plans/2026-10-25-review-remaining.md`](../archive/plans/2026-10-25-review-remaining.md) | Remaining work of the architecture review |
| IN | [`docs/archive/plans/2026-10-25-inferred-input-contracts.md`](../archive/plans/2026-10-25-inferred-input-contracts.md) | Inferred input contracts and automatic validation |
| RB (phases), RBF (findings) | [`docs/archive/plans/2026-10-25-reset.md`](../archive/plans/2026-10-25-reset.md) | Reset work |
| PW | [`docs/archive/plans/2026-10-26-playground-workbench.md`](../archive/plans/2026-10-26-playground-workbench.md) | Playground workbench layout |
| LG (phases), FR (findings) | [`docs/archive/plans/2026-10-26-self-improvement-loop.md`](../archive/plans/2026-10-26-self-improvement-loop.md) | Logging, report, replay, and the self-improvement loop |
| ES | [`docs/archive/plans/2026-10-27-effect-surface.md`](../archive/plans/2026-10-27-effect-surface.md) | First selection of Effect 4 features to surface in source |
| LR | [`docs/archive/plans/2026-10-27-replay-integrity.md`](../archive/plans/2026-10-27-replay-integrity.md) | Replay ordering and source retention |
| EL | [`docs/archive/plans/2026-10-27-effect-surface-leftovers.md`](../archive/plans/2026-10-27-effect-surface-leftovers.md) | Open points of the effect surface plan: Cron, typed duration patterns, one callback test |
| SL | [`docs/archive/plans/2026-10-27-second-effect-selection.md`](../archive/plans/2026-10-27-second-effect-selection.md) | Second selection of Effect features: `now()`, `random()`, logging, `Map` and `Set` |
| SB (phases), SBF (findings) | [`docs/archive/plans/2026-10-30-stable-base-reset.md`](../archive/plans/2026-10-30-stable-base-reset.md) | Stable base reset |
| CA | [`docs/archive/plans/2026-11-03-concurrent-awaits.md`](../archive/plans/2026-11-03-concurrent-awaits.md) | Concurrent awaits on hot paths |
| MT | [`docs/archive/plans/2026-11-03-mutation-tool-register.md`](../archive/plans/2026-11-03-mutation-tool-register.md) | Mutation register of the mutation tool |
| RST (phases), RSTF (findings), RSTD (decisions) | [`docs/archive/plans/2026-10-30-reset-implementation.md`](../archive/plans/2026-10-30-reset-implementation.md) | Parallel reset plan, not selected |
| NB (phases), NBF (findings), NBD (decisions) | [`docs/archive/plans/2026-10-30-reset-base.md`](../archive/plans/2026-10-30-reset-base.md) | Revision definitions and playground output paths |
| FN (phases), FNF (findings), FND (decisions) | [`docs/archive/plans/2026-10-31-foundation-reset.md`](../archive/plans/2026-10-31-foundation-reset.md) | Foundation reset |
| MU (batches), MUS (survivors), MUF (findings) | [`docs/archive/plans/2026-11-01-mutation-survivors.md`](../archive/plans/2026-11-01-mutation-survivors.md) | Mutation survivors in three modules of the validator and the checker |
| CR (phases) | [`docs/archive/plans/2026-11-01-compiler-reset.md`](../archive/plans/2026-11-01-compiler-reset.md) | Compiler reset |
| SR (items), SRD (decisions), FB and AS (analysis findings), VF and VA (validation findings) | [`docs/archive/plans/2026-11-02-simplification-rebase.md`](../archive/plans/2026-11-02-simplification-rebase.md) | Simplification rebase proposal, with its analysis and validation evidence |
| XC (findings), XCD (decisions), XCU (units) | [`docs/archive/plans/2026-11-02-inferred-export-contracts-review.md`](../archive/plans/2026-11-02-inferred-export-contracts-review.md) | Review of inferred `fails` and `uses` on exported functions |
| FE (phases), FEF (findings) | [`docs/archive/plans/2026-11-03-fresh-eyes-fixes.md`](../archive/plans/2026-11-03-fresh-eyes-fixes.md) | Completed fixes from the fresh-eyes review; progress and checks are in its evidence file |
| EID (decisions), EIU (units), EIF (findings) | [`docs/archive/plans/2026-11-03-inferred-export-failures.md`](../archive/plans/2026-11-03-inferred-export-failures.md) | Inferred failure sets on exports and the `with` clause |
| AD (candidates), K (critique points) | [`docs/archive/feature-review-2026-11-04.md`](../archive/feature-review-2026-11-04.md) | Feature review of 2026-11-04: ranked candidates and their critique |
| PVD (decisions), PVU (units), PVF (findings) | [`docs/archive/plans/2026-11-04-contract-provenance.md`](../archive/plans/2026-11-04-contract-provenance.md) | Contract provenance, phase 1: related locations on contract diagnostics |
| WFD (decisions), WFU (units), WFF (findings) | [`docs/archive/plans/2026-11-04-write-inferred-fails.md`](../archive/plans/2026-11-04-write-inferred-fails.md) | Editor action that writes the inferred failure set as a `fails` clause |
| SID (decisions), SIU (units), SIF (findings) | [`docs/archive/plans/2026-11-04-service-imports.md`](../archive/plans/2026-11-04-service-imports.md) | Explicit service imports and inferred function requirements |
| EU (units) | [`docs/archive/plans/2026-11-04-effect-upgrade.md`](../archive/plans/2026-11-04-effect-upgrade.md) | Effect 4.1.2 pins and compatibility; checks are in the evidence file |
| RCP (phases and findings) | [`docs/archive/plans/2026-11-05-codebase-reset-plan.md`](../archive/plans/2026-11-05-codebase-reset-plan.md) | Completed correctness, verification, and simplification reset |
| UNP (items, written `<slice>.<kind><n>`), UNF (fixes), UNU (units) | [`docs/archive/plans/2026-11-06-untangle-codebase.md`](../archive/plans/2026-11-06-untangle-codebase.md) | Untangle refactor: hidden links, needless links, surplus, and special cases |
| PBF (findings), PBD (decisions), PBU (units) | [`docs/archive/plans/2026-11-07-project-rebinding.md`](../archive/plans/2026-11-07-project-rebinding.md) | Project rebinding after `effektive.json` events |
| DOF (findings), DOD (decisions), DOU (units) | [`docs/archive/plans/2026-11-07-diagnostic-ownership.md`](../archive/plans/2026-11-07-diagnostic-ownership.md) | Diagnostic ownership of nested project files |
| KN (knots) | [`docs/archive/plans/2026-11-07-untangle-knots.md`](../archive/plans/2026-11-07-untangle-knots.md) | Remaining knots: leaky abstractions, drifted copies, stale workarounds, and empty wrappers |
| QN (defects), QNU (units) | [`docs/archive/plans/2026-11-07-qualify-effect-names.md`](../archive/plans/2026-11-07-qualify-effect-names.md) | Qualified names in the effect lists of type messages |
| RTU (units), RTD (decisions) | [`docs/archive/plans/2026-11-07-remaining-follow-ups.md`](../archive/plans/2026-11-07-remaining-follow-ups.md) | Remaining follow-ups of the knots work |
| DMU (units), DMM (merges) | [`docs/archive/plans/2026-11-09-deeper-modules.md`](../archive/plans/2026-11-09-deeper-modules.md) | Fewer and deeper modules, smaller interfaces, and fewer try blocks |
| PH (items), PHD (decisions), PHF (review findings), PHU (units) | [`docs/archive/plans/2026-11-09-prune-harden.md`](../archive/plans/2026-11-09-prune-harden.md) | Pruning and hardening list before more features, with adversarial reviews and pilots |
| DA (findings), DAU (units) | [`docs/archive/plans/2026-11-09-docs-audit.md`](../archive/plans/2026-11-09-docs-audit.md) | Audit of the live documentation against the code |
| FC (draft findings), FF (Fable findings), FA (astra findings), FCD (decisions), FCU (units) | [`docs/archive/plans/2026-11-10-completeness-review.md`](../archive/plans/2026-11-10-completeness-review.md) | Feature completeness review with two independent reviewers |
| CO (items), COD (decisions), COU (phase 1 units), COV (phase 1 validation findings), CPD (phase 2 decisions), CPR (phase 2 shared rules), CPU (phase 2 units), CPV (phase 2 validation findings), CQD (phase 3 decisions), CQR (phase 3 shared rules), CQU (phase 3 units), CQV (phase 3 validation findings) | [`docs/archive/plans/2026-11-10-core-data-operations.md`](../archive/plans/2026-11-10-core-data-operations.md) | Selection plan for core data operations: arithmetic, text, arrays, tuples, nullable unions, unary operators |
| CC (shapes), CCD (decisions), CCU (units) | [`docs/archive/plans/2026-11-10-constant-comparison.md`](../archive/plans/2026-11-10-constant-comparison.md) | Fix of N3: `check` accepts a constant comparison that `build --tsc` rejects with TS2367 |
| SC (shapes), SCD (decisions), SCU (units) | [`docs/archive/plans/2026-11-10-sealed-literal-construction.md`](../archive/plans/2026-11-10-sealed-literal-construction.md) | Fix of N4: a record, array, or tuple literal constructs a foreign sealed type |
| FY (findings), FYD (decisions), FYU (units), FYO (open items), FYA (abstraction candidates) | [`docs/archive/plans/2026-11-15-fresh-eyes-review.md`](../archive/plans/2026-11-15-fresh-eyes-review.md) | Fresh-eyes cleanup review of the whole repository and its plan |
| OS (items), OSU (units) | [`docs/archive/plans/2026-11-15-old-survivors.md`](../archive/plans/2026-11-15-old-survivors.md) | Old mutation survivors, register reasons, and the `nodeText` reuse |
| IX (items), IXU (units) | [`docs/archive/plans/2026-11-15-index-survivors.md`](../archive/plans/2026-11-15-index-survivors.md) | Old mutation survivors of the declaration and editor indexes |
| LFA (adoption units) | [`docs/archive/plans/2026-11-16-light-fp-adoption.md`](../archive/plans/2026-11-16-light-fp-adoption.md) | Adopt Light FP lint 0.8.0 without behavior changes |
| FZ (findings), FZD (decisions), FZU (units), FZO (open items), FZA (abstraction suggestions) | [`docs/archive/plans/2026-11-16-fresh-eyes-review.md`](../archive/plans/2026-11-16-fresh-eyes-review.md) | Second fresh-eyes review of the whole repository, after the Light FP lint rewrite |
| FWU (units) | [`docs/archive/plans/2026-11-16-fresh-eyes-follow-up.md`](../archive/plans/2026-11-16-fresh-eyes-follow-up.md) | Follow-up of the second fresh-eyes review: older survivors, four abstraction suggestions, and file URL paths |
| CRF (findings), CRU (units) | [`docs/archive/plans/2026-11-23-codebase-review-fixes.md`](../archive/plans/2026-11-23-codebase-review-fixes.md) | Full-codebase review fixes: release gate, compiler soundness, validator parity/oracle, input inference, D12 layout, performance, and tooling |
