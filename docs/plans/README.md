# Plan registry

Each ledger or plan uses its own ID prefix. A new document must not reuse a prefix that an active or historical plan already used for different items. Pick a new prefix, and add it to this table. When a plan is complete, delete it from `docs/plans/` and move its prefix to the historical table below; git history preserves completed plans.

## Active plans

| Prefix | Plan | Scope |
| --- | --- | --- |
| OW, OWD, OWF | [2026-12-07 one-way language design](2026-12-07-1312-fix-one-way-language-design-plan.md) | Canonical source forms, contracts, and checks for all 57 audit entries |
| SH, SH-R, SHD | [2026-12-08 services and the host boundary](2026-12-08-1624-refactor-services-and-host-boundary-plan.md) | Proposal to remove `provide`, service headers, and `.effi` files |

## Historical prefixes (in git history)

| Prefix | Historical plan | Scope |
| --- | --- | --- |
| — | 2026-10-19 application acceptance rule | Application acceptance rule and stopping boundary (completed; live policy in `docs/status.md#stopping-rule`) |
| R, P0, D | 2026-10-20 rederive review | Rederive review |
| H, P, S, T, W, Q | 2026-10-20 hardening and pruning | Hardening and pruning |
| FI | 2026-10-20 extreme identifier formatting | Extreme identifier formatting |
| RS | 2026-10-21 refactor and simplify | Refactor and simplify |
| AU | 2026-10-21 audit fixes | Audit fixes |
| SV | 2026-10-21 save transpilation | Save transpilation |
| FX | 2026-10-21 correctness fixes | Accepted correctness work |
| ER | 2026-10-21 editor release | Accepted release work |
| CK, IC, ED | 2026-10-22 decoupling review | Decoupling work |
| NT | 2026-10-23 nominal data types | Nominal data types |
| EX | 2026-10-23 nominal examples | Nominal examples |
| HB | 2026-10-23 host boundary checks | Host boundary checks |
| CM | 2026-10-23 host interface companion | Companion module of host interfaces |
| NM | 2026-10-23 nominal keyword | The `nominal` keyword |
| PP | 2026-10-23 portable applications | Portable application roadmap |
| PX | 2026-10-23 portable extensions | Approved portable extensions |
| TE | 2026-10-24 terse source | Terse source work |
| MS | 2026-10-24 compiler boundaries and source forms | Compiler boundaries, IR v4, and concise source forms |
| NI | 2026-10-24 implicit nominal ideation | Ideation for nominal identity on `type` declarations |
| TI | 2026-10-24 type identity | Type identity work |
| TCM | 2026-10-24 TypeScript content mappers | Deferred TypeScript 7.1 content mapper integration experiment (archived; summary in `docs/status.md`) |
| TD | 2026-10-25 type identity rederive | Type identity rederive plan |
| RV | 2026-10-25 architecture review | Architecture review |
| RF | 2026-10-25 review follow-up | Follow-up work of the architecture review |
| RW | 2026-10-25 review remaining | Remaining work of the architecture review |
| IN | 2026-10-25 inferred input contracts | Inferred input contracts and automatic validation |
| RB, RBF | 2026-10-25 reset | Reset work |
| PW | 2026-10-26 playground workbench | Playground workbench layout |
| LG, FR | 2026-10-26 self-improvement loop | Session logging, report, and replay |
| ES | 2026-10-27 effect surface | First selection of Effect 4 features to surface in source |
| LR | 2026-10-27 replay integrity | Replay ordering and source retention |
| EL | 2026-10-27 effect surface leftovers | Open points of the effect surface plan |
| SL | 2026-10-27 second effect selection | Second selection of Effect features: `now()`, `random()`, logging, `Map` and `Set` |
| SB, SBF | 2026-10-30 stable base reset | Stable base reset |
| RST, RSTF, RSTD | 2026-10-30 reset implementation | Parallel reset plan, not selected |
| NB, NBF, NBD | 2026-10-30 reset base | Revision definitions and playground output paths |
| FN, FNF, FND | 2026-10-31 foundation reset | Foundation reset |
| MU, MUS, MUF | 2026-11-01 mutation survivors | Mutation survivors in validator and checker |
| CR | 2026-11-01 compiler reset | Compiler reset |
| SR, SRD, FB, AS, VF, VA | 2026-11-02 simplification rebase | Simplification rebase proposal and validation evidence |
| XC, XCD, XCU | 2026-11-02 inferred export contracts review | Review of inferred `fails` and `uses` on exported functions |
| CA | 2026-11-03 concurrent awaits | Concurrent awaits on hot paths |
| MT | 2026-11-03 mutation tool register | Mutation register of the mutation tool |
| FE, FEF | 2026-11-03 fresh-eyes fixes | Completed fixes from the fresh-eyes review |
| EID, EIU, EIF | 2026-11-03 inferred export failures | Inferred failure sets on exports and the `with` clause |
| AD, K | 2026-11-04 feature review | Feature review: ranked candidates and critique |
| PVD, PVU, PVF | 2026-11-04 contract provenance | Contract provenance: related locations on contract diagnostics |
| WFD, WFU, WFF | 2026-11-04 write inferred fails | Editor action that writes the inferred failure set as a `fails` clause |
| SID, SIU, SIF | 2026-11-04 service imports | Explicit service imports and inferred function requirements |
| EU | 2026-11-04 effect upgrade | Effect 4.1.2 pins and compatibility |
| RCP | 2026-11-05 codebase reset | Completed correctness, verification, and simplification reset |
| UNP, UNF, UNU | 2026-11-06 untangle codebase | Untangle refactor |
| PBF, PBD, PBU | 2026-11-07 project rebinding | Project rebinding after `effektive.json` events |
| DOF, DOD, DOU | 2026-11-07 diagnostic ownership | Diagnostic ownership of nested project files |
| KN | 2026-11-07 untangle knots | Remaining knots refactor |
| QN, QNU | 2026-11-07 qualify effect names | Qualified names in the effect lists of type messages |
| RTU, RTD | 2026-11-07 remaining follow-ups | Remaining follow-ups of the knots work |
| DMU, DMM | 2026-11-09 deeper modules | Fewer and deeper modules, smaller interfaces, and fewer try blocks |
| PH, PHD, PHF, PHU | 2026-11-09 prune and harden | Pruning and hardening list before more features |
| DA, DAU | 2026-11-09 docs audit | Audit of the live documentation against the code |
| FC, FF, FA, FCD, FCU | 2026-11-10 completeness review | Feature completeness review |
| CO, COD, COU, COV, CPD, CPR, CPU, CPV, CQD, CQR, CQU, CQV | 2026-11-10 core data operations | Selection and implementation of core data operations |
| CC, CCD, CCU | 2026-11-10 constant comparison | Fix of N3: constant comparisons rejected by `build --tsc` |
| SC, SCD, SCU | 2026-11-10 sealed literal construction | Fix of N4: record, array, or tuple literal constructing a foreign sealed type |
| FY, FYD, FYU, FYO, FYA | 2026-11-15 fresh-eyes review | Fresh-eyes cleanup review of the whole repository |
| OS, OSU | 2026-11-15 old survivors | Old mutation survivors, register reasons, and `nodeText` reuse |
| IX, IXU | 2026-11-15 index survivors | Old mutation survivors of the declaration and editor indexes |
| LFA | 2026-11-16 light-fp adoption | Adopt Light FP lint 0.8.0 without behavior changes |
| FZ, FZD, FZU, FZO, FZA | 2026-11-16 fresh-eyes review | Second fresh-eyes review of the whole repository |
| FWU | 2026-11-16 fresh-eyes follow-up | Follow-up of the second fresh-eyes review |
| CRF, CRU | 2026-11-23 codebase review fixes | Full-codebase review fixes |
| DD | 2026-11-27 documented defaults | Documented defaults: unified `map`, auto-scoped `using`, thunkless builtins, direct `race` |
| BP, IV, DL, GS | 2026-11-28 bugs, invariants, deletion, and speed | Property tests of fixed bugs and implicit invariants, evidence-based deletion, and gate speed |
| VB, VBD, VBR | 2026-12-02 vibestack study | Vibestack study: candidate features, specifications, and decisions |
| ET, ETD, ETR | 2026-12-02 end-to-end scenarios | Headless end-to-end scenarios with digital twins and receipts |
| IIR, IIT | 2026-12-05 inferred inputs rederive | Tests, then a measured rederive of the inferred input contracts (IIR1 dropped after its prototype) |
| EA, EAD | 2026-12-07 effect arrow | The `~>` effect arrow, its checker rule, the editor aid, and the website hero video |
| RP, RPD | 2026-12-08 remove explicit provide | Proposal to remove `provide` (superseded by the services and host boundary plan) |
