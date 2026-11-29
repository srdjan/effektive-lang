---
title: deno fmt gives the head of an arrow alternate two columns for each arrow body
date: 2026-11-29
category: logic-errors
module: src/core/emit/expr.ts
problem_type: logic_error
component: emitter
symptoms:
  - "deno fmt keeps `return ttt ? [] : (yield* g((x: Int) =>` on one line at column 82, but the emitter puts ? and : on lines of their own (F66)"
  - "A grid of 924 conditionals inside the arrow body of an arrow body gives 84 changes under deno fmt"
  - "A fix that widens every head beside the test breaks the fixed point of the module emitted from fixtures/emit/schema-recursive-adapters.eff at `: Effect.map(`"
root_cause: logic_error
resolution_type: code_fix
severity: medium
tags: [emitter, layout, deno-fmt, printer, conditional, arrow-alternate, fit-test, iffits, arrow-body, probe]
---

# deno fmt gives the head of an arrow alternate two columns for each arrow body

## Problem

F66: `deno fmt --no-config` keeps the head of an arrow alternate beside the test
of a conditional past column 80. The emitter measured that head against 80
columns. Thus the emitter put `?` and `:` on lines of their own, and `deno fmt`
joined them again.

## Measured rule

Probes with `deno fmt --no-config` on 2026-11-29 (Deno 2.9.8) give this rule.
The rule applies only to an alternate with an arrow, such as
`(yield* g((x: Int) =>` or `(($t0: Int) =>`. The line through its head can reach
80 + 2k columns:

- Each enclosing arrow whose body is below its arrow adds 1 to k.
- An arrow whose body is the conditional itself sets k to 0.
- A block body, a broken call argument, a conditional arm, and a declaration
  value add nothing.

A call alternate without an arrow, such as `Effect.map(`, keeps the limit of 80.
The cause in `dprint` is not confirmed.

## What Didn't Work

The first probes put the conditional directly in an arrow body. That reset sets
k to 0, so those probes showed the limit of 80. From those probes, the F66 row
in the plan said that an arrow alternate keeps the limit of 80. That claim was
wrong. Only grids that put the conditional deeper inside arrow bodies showed the
extra columns.

The first fix gave the extra columns to every head beside the test. All emit
tests passed. The fixture gate then failed on the module emitted from
`fixtures/emit/schema-recursive-adapters.eff`,
and 8 of 34 cases in a grid of plain call alternates changed under `deno fmt`.

## Solution

Commit e900fb28 ("Give the head of an arrow alternate two columns per arrow body
(F66)") has the fix:

- `src/core/emit/doc.ts` adds `arrowBody`, which marks the indentation of an arrow
  body as `"conditional"` or `"other"`. The render command counts these levels in
  `bodies`, and `bodiesIn` resets the count at a conditional body.
- `ifFitsPastBodies` is an `iffits` with `past: true`. In `render`, its probe
  gets `INDENT_WIDTH * cmd.bodies` more columns. The `fits` function does not add
  this room.
- `conditionalPair` in `src/core/emit/expr.ts` uses `ifFitsPastBodies` only for
  an arrow alternate. Every other alternate uses `ifFits`.
- `exprEmitterArrow` wraps its body in `arrowBody`.
- The head of a parenthesized call alternate now includes its `(`, through
  `headOf(at(e, PREC.conditional))` in `arrowAlternate`.

After the fix, four grids of 924 cases each go from 0, 0, 14, and 84 changes to
0. The c41 grid goes from 38 to 0, and the F50 grids 3 and 5 go from 2 and 1 to
0. The F41, F43, F44, F46, F47, F50, F51, and F55 sweeps stay at 0. Five
tests in `tests/emit_test.ts` whose names end in "like deno fmt (F66)" guard the
rule, the reset, and the limit of 80 for a call without an arrow.

## Prevention

When you probe a width limit of `deno fmt`, vary the enclosing context of the
probe. Put the probe at depth 0, 1, and 2 of arrow bodies, and as the direct
body of an arrow. A single context can hide a rule that depends on depth.

When a probe shows extra room for one shape, test the nearest other shapes
before you widen them too. Run the fixture gate before you accept a change of a
fit limit.

Only `exprEmitterArrow` counts a body. The arrow chains in `expr.ts`, the
checked entry and the schema filter in `decls.ts`, and the handler entry do not
count. No probe measured them. If a layout change occurs near one of these
sites, probe that site first.

## Related

- `docs/solutions/logic-errors/a-hard-line-inside-an-alt-does-not-break-the-group.md`
- `docs/solutions/logic-errors/ifbroke-on-a-wrapper-group-is-seen-by-its-own-content.md`
