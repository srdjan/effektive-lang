---
title: An ifBroke on a wrapper group is seen by the content of that group
date: 2026-11-29
last_updated: 2026-11-29
category: logic-errors
module: src/core/emit/doc.ts
problem_type: logic_error
component: emitter
symptoms:
  - "A constant type such as `Schema.Codec<Text, Text, never, never>` stays flat, its value moves below `=`, and deno fmt changes it to `= Schema\\n  .toType(Text);`"
  - "The F36 sweep goes from 42 changes to 48 changes after a fix that keys ifBroke on a group around the type"
  - "A conditional `ttt ? ggg : (($t0: Int) => Effect.succeed(...));` fits in 80 columns, but it breaks before `?` and `:` after a forced group goes into one branch of an ifFits (F50)"
root_cause: logic_error
resolution_type: code_fix
severity: medium
tags: [emitter, layout, deno-fmt, printer, ifbroke, group, fit-test, alt, hard-line, forced-group]
---

# An ifBroke on a wrapper group is seen by the content of that group

## Problem

F64: a constant whose type breaks kept its value beside `=`, as in `> = name;`,
when the value opening did not fit after the last line of the type. `deno fmt`
moves the value below `=`. The fix must choose the value position from the
column after the printed type, and it must not change how the type breaks.

## What Didn't Work

The first fix wrapped the type in `group(typed, undefined, id)` and put the
value choice behind `ifBroke(id, ifFits(...), [" ", doc])`. The expectation
was that the type measures its fit with the flat branch, and that the choice
applies only after the type breaks.

The printer adds the id to `broke` when it starts the group in break mode,
before it pushes the content (`src/core/emit/doc.ts:746` and `:758`). Each
inner group of the type then measured the rest with the broken branch. That
branch ends with a hard line when the value does not fit, so the inner type
group fitted and stayed flat. The value then moved below `=`, and `deno fmt`
broke the value call instead. The F36 sweep, 1204 generated schema
transformations, gave 48 changes, against 42 before the fix.

## Solution

`exprEmitterBinding` in `src/core/emit/expr.ts` puts the choice behind an
empty forced group after the type:

```ts
const typePrinted: GroupId = {};
const beside: Doc = [
  group("", true, typePrinted),
  ifBroke(
    typePrinted,
    ifFits([" ", group(doc, true, undefined), ";"], [" ", doc], indent([hard, doc])),
    [" ", doc],
  ),
];
// ...
[prefix(typed), " =", beside],
```

## Why This Works

`fits()` never adds an id to `broke`. Each measure before the printer reaches
the empty group takes the flat branch, so the type keeps its old fit test with
the value beside `=`. The printer adds the id when it prints the empty group,
and only then evaluates the `ifFits` from the printed column.

A forced group counts as a must-break group in `hasHardLine`
(`src/core/emit/doc.ts:489`). The empty group therefore forces an enclosing
group to break. `exprEmitterBinding` serves only module constants, which have
no enclosing group.

After the fix, the F36 sweep gave 0 changes. The F57, F60, F61, F63, and F37
sweeps and the fixture census stayed at 0, and `deno task check` exited 0.

## A forced group inside an expression

The second F50 fix put a forced group inside an expression.
`conditionalPair` in `src/core/emit/expr.ts` puts a copy of the alternate in
one branch of an `ifFits`. In that copy, the arrow body forces its first
bracket to break (`openedHead` in `src/core/emit/emitted.ts`, `replaced` in
`src/core/emit/doc.ts`).

The wrong belief was that a forced group in one branch changes the layout
only when that branch prints. `hasHardLine` checks both branches of `ifbreak`,
`ifbroke`, and `iffits`, and it counts a forced group as a hard line. The
conditional group therefore always broke. All 284 emit tests passed. The f51/s
sweep went from 0 to 3 changes: `ttt ? ggg : (($t0: Int) => ...);` broke
before `?` and `:`, although it fits in 80 columns.

The fix puts the branch behind a one-option `alt`. `hasHardLine` returns false
for an `alt` (`src/core/emit/doc.ts:471`). `conditionalChain` already used
`alt([ifFits(...)])` in the same way (`src/core/emit/expr.ts:282`).

```ts
const beside = ifFits(
  [first, " ? ", arm, " : ", head],
  alt([[first, " ? ", arm, " : ", opened]]),
  apart,
);
```

The forced bracket still breaks. In flat mode, the printer prints the option
of an `alt` flat (`src/core/emit/doc.ts:872`). In break mode, it prints the
option flat when its first line fits (`:876`), and otherwise in break mode.
In both modes, an inner group with a requested break goes to break mode
(`:744`).

With the `alt`, the f51/s sweep gave 0 changes. The c41 grid went from 88 to
38 changes (the 38 are finding F66, fixed later), the F50 sweep from 1 to 0,
grid2 (5040 cases) from 80 to 0, and grid4 (90 cases) from 13 to 0.
`deno task check` exited 0.

## Prevention

Two tests in `tests/emit_test.ts` hold both sides. The test "a constant value
whose name does not fit beside the last line of a broken type moves below its
equals sign like deno fmt (F64)" fails without the empty group. The test "a
constant type that breaks keeps its value beside = when the value fits after
the last line (F64)" fails with the wrapper group of the first fix. The test
"a conditional with an arrow alternate stays on one line when it fits like
deno fmt (F50)" fails without the one-option `alt`.

Use `ifBroke` on a group id only to read a decision that the printer made
before it reached the `ifBroke`. Do not key it on a group that contains the
docs whose fit test must ignore the choice.

Inside an expression, put a forced group behind a one-option `alt`, so that
`hasHardLine` does not see it. Otherwise each enclosing group breaks, also
when the forced group is in a branch that does not print.

## Related Issues

- `docs/solutions/logic-errors/a-hard-line-inside-an-alt-does-not-break-the-group.md`:
  another case where a fit test measures a layout that the printer does not use.
- F64 and F50 rows in the 2026-11-28 property batches plan (in git history).
