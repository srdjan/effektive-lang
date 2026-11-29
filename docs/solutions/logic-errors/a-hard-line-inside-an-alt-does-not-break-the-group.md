---
title: A hard line inside an alt does not break the enclosing group
date: 2026-11-29
last_updated: 2026-11-29
category: logic-errors
module: src/core/emit/doc.ts
problem_type: logic_error
component: emitter
symptoms:
  - "An object argument whose arrow property spans lines stays on the line of the call, and deno fmt changes it (F41)"
  - "A conditional whose consequent hugs an arrow with a block stays on one line as `ttt ? Option.some<...>((x: Int) =>`, and deno fmt changes it (F46)"
  - "An arrow body such as `Stream.map(source, (s) => {` or `Option.match(o, {` stays beside its arrow, and deno fmt moves it below the arrow (F48)"
  - "A conditional whose alternate is a call that hugs an arrow stays on one line as `ttt ? Option.none() : Option.some<...>((x: Int) =>`, and deno fmt puts ? and : on lines of their own (F50)"
root_cause: logic_error
resolution_type: code_fix
severity: medium
tags: [emitter, layout, deno-fmt, printer, alt, group, hard-line, spans-lines, fit-test, hug]
---

# A hard line inside an alt does not break the enclosing group

## Problem

The printer in `src/core/emit/doc.ts` printed a group flat, although one part
of the group always prints on several lines. `deno fmt` then changed the
emitted text, against design record D12. The defect occurred four times: F41
in `bracketed`, F46 and F50 in `conditionalPair`, and F48 in
`exprEmitterArrow`, all in `src/core/emit/expr.ts`.

## Root cause

Two printer rules combine. `hasHardLine` returns false for an `alt`, by
design: a hard line inside an option must not force each parent group to
break (see `emitter-breaks-must-respect-parent-layout.md`). `fits` returns true
at the first hard line. Thus a group that is not forced measures its flat
layout, finds no hard line before the `alt`, and prints flat.

The wrong belief was that a guard on `hasHardLine(x)` finds each doc that
must print on several lines. It does not find a doc whose hard lines are only
inside an `alt`, even when each option of that `alt` has one.

## Solution

Use `spansLines(x)`. It is true when each layout of `x` holds a hard line,
and an `alt` counts only when each option counts. Pass the result as the
requested break of the enclosing group. A guard alone is not sufficient,
because the group that the guard returns still measures flat.

```ts
const spans = spansLines(arm);
if (head === undefined || hasHardLine(first) || spans || hasHardLine(head)) {
  return group(apart, spans, undefined);
}
```

`bracketed` does the same with `padded && items.some(spansLines)` as the
requested break of the object group (the F41 fix).

`exprEmitterArrow` does the same for an expression body (the F48 fix).
`deno fmt` moves a body that spans lines below its arrow, also when the first
line of the body fits beside the arrow. The first-line fit alone does not
decide the layout. A call through `callArguments` holds its hard lines inside
an `alt`, so the body group measured flat and stayed beside the arrow:

```ts
const doc = flush(body);
return [parameters, " =>", group(indent([line, doc]), spansLines(doc), bodyGroup)];
```

Of 19 layout sweeps, three improved with the F48 fix (F58 10 to 0, F41 5 to 0,
F38 90 to 66). The other 16 kept their counts, and the fixture census did not
change.

`conditionalPair` does the same for the alternate (the F50 fix). After F48,
the body group of an arrow that spans lines is a group with a requested
break. `fits` runs such a group in break mode, and the first line break ends
the measure with "fits". So the flat measure of the conditional reached
`(x: Int) =>` and passed, although the alternate never fits on one line:

```ts
const multiline = spansLines(alternate?.body ?? last);
const decision = multiline ? joined : ifFits(below, apart, joined);
return group(ifBreak(decision, together), multiline, undefined);
```

The wrong belief at F50 time was that a flat measure that passes proves that
the group fits flat. The measure stops at the first line break of an inner
group that must break. It also stops at the first hard line.

F50 had a second cause. `arrowAlternate` found the arrow only when the
alternate itself was an arrow. A call that prints an arrow in place, as
`Option.some((x: Int) =>`, hid that arrow. The `alt` doc that
`callArguments` in `src/core/emit/emitted.ts` returns now carries the arrow
and its body in an optional `hug` field (type `Hug` in `doc.ts`).
`huggedArrow` reads that field through spans and marks. A conditional gets
its alternate before `at` adds parentheses, so `huggedArrow` reads no
parenthesized call. A first
design kept the arrow in a module-level `WeakMap`. The Light FP lint rejects
that design, because it forbids `new` and module-level expressions.

The F50 sweep went from 12 changed cases to 1. The residual case, c41, stays
open: `deno fmt` breaks the body arguments when the body fits at its own
indent but not two levels deeper with `);`. The F41, F43, F44, F46, F47, F55,
F39b, and F38 sweeps stayed at 0.

For a conditional arm, `spansLines` also covers a hard line outside an `alt`.
On 2026-11-29, an instrumented run of 4055 fast tests found no arm with
`hasHardLine` true and `spansLines` false. The F46 fix therefore removed the
`hasHardLine(arm)` guard. This is measured on the test suite, not proved.

## Prevention

When a layout rule says that a part "spans lines" or "has a hard line", ask
whether that part can hold an `alt`. If it can, decide with `spansLines` and
force the group with it. Do not trust a flat measure of a group that holds a
part that spans lines: the measure stops at the first line break. Then
confirm the fix with a sweep of generated cases through
`deno fmt --no-config`. The F41, F46, F48, and F50 rows of the 2026-11-28
property batches plan record those sweeps. Git history keeps the plan after
it completes.
