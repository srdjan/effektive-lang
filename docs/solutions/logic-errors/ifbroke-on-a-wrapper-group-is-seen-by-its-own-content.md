---
title: An ifBroke on a wrapper group is seen by the content of that group
date: 2026-11-29
category: logic-errors
module: src/core/emit/doc.ts
problem_type: logic_error
component: emitter
symptoms:
  - "A constant type such as `Schema.Codec<Text, Text, never, never>` stays flat, its value moves below `=`, and deno fmt changes it to `= Schema\\n  .toType(Text);`"
  - "The F36 sweep goes from 42 changes to 48 changes after a fix that keys ifBroke on a group around the type"
root_cause: logic_error
resolution_type: code_fix
severity: medium
tags: [emitter, layout, deno-fmt, printer, ifbroke, group, fit-test]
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
before it pushes the content (`src/core/emit/doc.ts:707` and `:719`). Each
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
no enclosing group. Check this before you use the pattern inside an expression.

After the fix, the F36 sweep gave 0 changes. The F57, F60, F61, F63, and F37
sweeps and the fixture census stayed at 0, and `deno task check` exited 0.

## Prevention

Two tests in `tests/emit_test.ts` hold both sides. The test "a constant value
whose name does not fit beside the last line of a broken type moves below its
equals sign like deno fmt (F64)" fails without the empty group. The test "a
constant type that breaks keeps its value beside = when the value fits after
the last line (F64)" fails with the wrapper group of the first fix.

Use `ifBroke` on a group id only to read a decision that the printer made
before it reached the `ifBroke`. Do not key it on a group that contains the
docs whose fit test must ignore the choice.

## Related Issues

- `docs/solutions/logic-errors/a-hard-line-inside-an-alt-does-not-break-the-group.md`:
  another case where a fit test measures a layout that the printer does not use.
- F64 row in `docs/plans/2026-11-28-property-batches.md`.
