# Effect arrow plan

Prefixes: `EA` for units, `EAD` for decisions.

## Goal

A reader can tell a pure function from an effectful function from its source text. Today a pure function and an effectful function can have the same header. Examples: `cancel` and `cancelAny` in `fixtures/applications/order-lifecycle/orders.eff:20` and `:50`, and `markPaid` and `saveOrder` in `fixtures/examples/pay.eff:31` and `:34`.

The design: `=>` marks a pure function and `~>` marks an effectful function. The compiler infers the mode as it does today. Then the checker compares the arrow with the inferred mode. The emitted TypeScript and the IR do not change.

```eff
const label = (book: Book) => book.title

const lookup = (id: BookId) ~>
  Shelf.find(id) ?? fail(BookMissing({ id }))

export const findBook = (id: BookId): Book with Shelf.find ~>
  lookup(id)

export const titles = (ids: BookId[]): Title[] with Shelf.find ~>
  map(ids, id ~> label(lookup(id)))
```

## Decisions

The user accepted these options on 2026-12-07.

| ID | Decision | Accepted option |
| --- | --- | --- |
| EAD1 | Marker | The effect arrow `~>`. Rejected: a `pure` word on arrows, and an editor-only aid. |
| EAD2 | Function types | Function types use the two arrows. The `pure` type modifier is deleted. |
| EAD3 | Strictness | Exact in both directions, for every arrow. `=>` on an effectful body is an error. `~>` on a pure body is an error. |
| EAD4 | Scope | A language rule in every project. No `effektive.json` key. |
| EAD5 | Call-site aid | Editor only: a semantic token modifier on each reference to an effectful function, and the arrow in hover. |
| EAD6 | Stopping rule | The arrow qualifies as a contract drift check. `docs/status.md` records this. |
| EAD7 | Glyph | `~>`. It has the width of `=>`, so spans and source maps keep their positions. |
| EAD8 | Website examples | Opus migrates `../effektive/public/effektive-examples/` with each syntax unit and commits there on local `main` without a push. Done for EA4 in website commit `df1ab6b`. |
| EAD9 | Website video | A new hero video replaces `demo-20261105-captions`, in the same silent captioned style. |

## Rules

**What counts as an effect.** The rule uses the existing mode from `src/core/effect_set.ts:44-56`. It adds no second definition. A body has effect mode when its failure set or requirement set is not empty, or when a part has effect mode. Examples of effect mode: a service operation, `fail`, `using`, `try ... finally`, scope builtins, `provide`, `layer`, running a stream, `retry`, `race`, `sleep`, clock, random, and `Ref` operations. `map` with an options record is an effect, also with a pure callback. `defer(expr)` and a `Stream` value that is only built are pure.

**Arrow expressions.** `params [ ":" type effects ] ( "=>" | "~>" ) body`. The rule covers module-level functions, local functions, and inline callbacks. A `match` arm and a `catch` handler keep `=>`, because an arm is not a function. A `~>` in an arm is a syntax error.

**Function types.** `(x: A) => B` is a pure function type. `(x: A) ~> B` is an effectful function type, and only it takes `fails` and `with` rows. `execution-mode/005` stays for a `=>` type with a row. A pure function still fits an effectful function type. An effectful function does not fit a pure function type.

**Inference.** The arrow is not an input to inference. The checker compares the arrow with the mode after the mode settles. A recursive group compares after its fixed point. A function with a diagnostic in its body gets no arrow diagnostic. Higher-order builtins keep the mode of their callback. A user function that calls a `~>` parameter is effectful. Effektive gets no effect variables.

**Diagnostics.**

| Code | Condition | Message | Span | Related locations |
| --- | --- | --- | --- | --- |
| `execution-mode/006` | The arrow is `=>` and the body has effect mode | "the function runs effects, so its arrow must be `~>`" | The arrow token | Each node that introduces an effect |
| `execution-mode/007` | The arrow is `~>` and the body is pure | "the function runs no effect, so its arrow must be `=>`" | The arrow token | None |

## Units

Opus dispatches each unit to a Sonnet executor (model `sonnet`, agent `sonnet-implementer`). The units run one at a time, because a parallel gate run makes slow tests fail. Each dispatch forbids `git checkout`, `git restore`, and `git stash`. Each executor commits on local `main` after `deno task check` exits 0, and does not push. Each executor hands back the changed files, the check results, and the open issues. Opus reviews each diff line by line and runs the acceptance check again before the next dispatch.

Each product change gets an end-to-end scenario under `tests/e2e/` as `docs/testing.md#end-to-end-scenarios` states. Only `deno task e2e:update` writes receipts. Each scenario also asserts its main claim as a literal value. Each unit updates the rows of `docs/language-rules.md` and `docs/editor.md` that its change makes stale.

| Unit | Content | Files | Depends on | Acceptance check | Turn budget |
| --- | --- | --- | --- | --- | --- |
| EA1 effect token modifier | Add the semantic token modifier `effect` to each reference whose target function has effect mode. Declare the modifier in the VS Code extension. Map `function.effect` to a scope that Dark Modern and Light Modern color apart from a plain function. Record the chosen scope in `docs/editor.md`. | `src/core/editor_tokens.ts`, `src/lsp/`, `editors/vscode/package.json`, `docs/editor.md` | None | An LSP scenario in `tests/e2e/lsp_slow_test.ts` asserts the modifier on a `saveOrder` reference and its absence on a `markPaid` reference. `deno task check` exits 0. | 60 |
| EA2 token and parser | Lex `~>` as a new token kind. Accept it in arrow expressions and function types. In this unit, a `~>` type means effect, and an unmarked `=>` type keeps today's meaning. `pure` before a `~>` type is a syntax error with an existing code. No checker rule. `arrowHeaderOf` accepts both arrows. The TextMate grammar and the playground highlighter give `~>` its own scope and class. | `src/core/lex.ts`, `src/core/parse.ts`, `src/core/editor_hints.ts`, `editors/vscode/syntaxes/effektive.tmLanguage.json`, `playground/src/highlight.ts`, lexer and surface snapshots | None | A CLI scenario builds one module twice, with `~>` and with `=>`. The generated `.ts` files are equal. The playground browser scenario asserts the `~>` class. `deno task check` exits 0. | 80 |
| EA3 corpus migration | Write a throwaway script outside the repository. Base it on `/Users/srdjans/.claude/scratch/explicit-effects/measure.ts`. The script rewrites tracked `.eff` and `.effi` files. It changes the arrow of each function with effect mode to `~>`, and each unmarked function type to `~>`. It does not touch `pure` types, a function with a diagnostic in its body, a file with a syntax diagnostic, `fixtures/e2e/cli/effect-arrow-same-output/arrow/`, Markdown blocks, or inline sources in `tests/`. Do not commit the script. | `fixtures/**`, golden outputs, receipts | EA2 | `deno task golden:update` changes no generated `.ts` file. The word diff contains only `=>` to `~>` edits. `deno task check` exits 0. The handback gives the edit counts. The measured scope before EA3 is 318 module-level arrows, 35 nested arrows, and 70 function types. | 80 |
| EA4 function type rule | `type_lower` reads the arrow token: `=>` is pure, `~>` is effect. Delete the `pure` type modifier from the parser, `type_lower`, and the TextMate grammar (`effektive.tmLanguage.json:122`). `type_show` and hover print the arrow. Rewrite the 7 `pure` types in 3 files and `execution-mode-pure-type-rows.eff`. Repair inline test sources whose unmarked function types break. | `src/core/type_lower.ts`, `src/core/type_show.ts`, `src/core/parse.ts`, `src/core/editor.ts`, `editors/vscode/syntaxes/effektive.tmLanguage.json`, `fixtures/**`, `tests/**`, `docs/language-rules.md` | EA3 | A CLI scenario rejects an effectful callback for a `=>` parameter type with the existing code. A hover assertion in the LSP scenario shows `~>` for `saveOrder`. `deno task check` exits 0. | 100 |
| EA5 checker rule | Add `execution-mode/006` and `execution-mode/007`. Check module-level functions beside the `expectedExecution` check (`check_expr.ts:3487`), and nested arrows where their body check ends. Reuse `contract_origins.ts` for related locations. Add an origin for an effect with empty sets, such as `sleep`. Repair the inline test sources, the embedded sources in `src/` and `playground/`, and the Markdown blocks that the rule rejects. Replace the `arrow/` half of the EA2 scenario `effect-arrow-same-output`. Swap the 15 effectful `=>` arrows in `fixtures/tutorial/library.eff`, `fixtures/tutorial/loans.eff`, and `fixtures/axiomatic-hexagonal/{ports,quote,storage}.eff` together with the Markdown blocks that tests compare with them. Add one error fixture for each code. Make sure that an existing error fixture gains no new diagnostic. | `src/core/check_expr.ts`, `src/core/diagnostics.ts`, `src/core/contract_origins.ts`, `fixtures/errors/`, `tests/**`, `docs/language-rules.md` | EA4 | A CLI scenario prints the exact 006 and 007 diagnostics for one module. `deno task check` exits 0. The handback gives the count of repaired inline sources. | 150 |
| EA6 arrow fixes | Add a quick fix for 006 and 007 that replaces the arrow token. `effektive check --fix` applies the same edit. | `src/core/editor_actions.ts`, `src/cli/main.ts` | EA5 | A CLI scenario runs `check --fix` on a module with both codes. It asserts the fixed file, then a second run that changes nothing. An LSP scenario applies the quick fix. `deno task check` exits 0. | 80 |
| EA7 documents | Explain the arrows in `README.md`, tutorial steps 3 to 8, `CONCEPTS.md`, and `CHANGELOG.md`. Rewrite each fenced `eff` block that no test compiles. | `README.md`, `docs/tutorial.md`, `CONCEPTS.md`, `CHANGELOG.md` | EA6 | `deno test --allow-read tests/docs_test.ts` passes. `deno task check` exits 0. | 50 |

EA8 (the hero video) follows EA6. It uses the website pipeline in `../effektive/demos/`: `hero-refresh/` records the playground, and `hero-captions/` adds captions with HyperFrames and exports the media. The story keeps the current workflow, written with `=>` and `~>`. One added beat shows a wrong arrow, its diagnostic, and its quick fix. The new AV1, H.264, VTT, and poster files replace the old ones in `public/media/`, and `index.html` and `main_test.ts` change to match. Acceptance: the website `deno task test` and `deno task typecheck` exit 0, and a browser check plays the video. The user reviews the render before the commit.

After EA6, `deno task coverage` passed: lines 98.35%, branches 96.74%, functions 99.73%. `src/core/arrow_modes.ts` had 89.58% branch coverage. A mutation run on that file (seed 1, all 43 sites, 197 s) killed 28 mutants, and 15 survived.

EA9 (mutation survivors) runs in the detached worktree `~/.claude/scratch/ea9`, because `deno task mutate` tests the committed `HEAD`. It gives each survivor in `src/core/arrow_modes.ts`, `arrowFixFor`, and `arrowActionsAt` a fast test, a deletion of a redundant condition, or a register row. Acceptance: mutate exits 0 for both files, and `deno task check` exits 0. Opus lands the result on `main` with `git cherry-pick --no-commit`.

After EA8, Opus moves this plan's prefixes to the historical table in `docs/plans/README.md`, fixes the link in `docs/status.md`, and deletes this plan.

## Expected effects and risks

Inference does not read the arrow. So one `check --fix` run is expected to repair all 006 and 007 diagnostics in a project. EA6 confirms this with its second run.

The count of inline `.eff` sources in `tests/` that EA4 and EA5 must repair is not measured. A loose text search finds an arrow function in 270 of 392 test files. Many of those arrows are pure and need no edit.

A file that loses a `pure` type modifier moves the columns after that modifier on its line. Its source map changes. No other file changes its source map.

## Out of this plan

The specification in the website repository needs the same arrows. The user owns that change.

A source marker on each effectful call stays out of scope (EAD5). The user can reopen it after use of the editor aid.
