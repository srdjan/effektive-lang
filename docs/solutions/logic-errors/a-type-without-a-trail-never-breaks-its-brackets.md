---
title: A type without a trail never breaks its brackets
date: 2026-11-29
category: logic-errors
module: src/core/emit/types.ts
problem_type: logic_error
component: emitter
symptoms:
  - "A long parameter type such as `Option.Option<...>` that ends at column 80 before its comma stays on one line, and deno fmt breaks its type argument (F56)"
  - "A layer method parameter or an `unfold` state parameter of type `Option.Option<...>` stays on one line at column 80, and deno fmt breaks it (F59)"
root_cause: logic_error
resolution_type: code_fix
severity: medium
tags: [emitter, layout, deno-fmt, printer, trail, type-arguments, fits]
---

# A type without a trail never breaks its brackets

## Problem

`deno fmt` changed emitted function, function type, closure, and lifted
parameters, against design record D12. A parameter type with one type
argument, such as `Option.Option<T>` or `ReadonlyArray<T>`, stayed on one line
when only its comma went past column 80. `deno fmt` broke the type argument
onto lines of its own.

## Root cause

`typeDoc` and `fieldTypeDoc` in `src/core/emit/types.ts` take a `trail`: the
text that follows the type on its line, such as `,` or ` =`. The trail has two
roles. `singleArgument` measures the type together with the trail. When the
trail is `undefined`, `singleArgument` returns the closed brackets and never
offers the broken layout.

The wrong belief was that a parameter site could pass `undefined`, because the
enclosing list prints the comma. In fact `undefined` means "keep the brackets
closed", not "no text follows". A type that fitted without its comma, and did
not fit with it, kept its brackets closed.

## Solution

Commit 62856c49 passes the trail `","` at each parameter type site in
`decls.ts`, `expr.ts`, and `types.ts`. A sweep of 336 generated parameter
types through `deno fmt --no-config` gave 187 changes before the fix and 0
after. The F37 fix in commit e2d84901 uses the same rule for tuple elements:

```ts
tupleTypeDoc(type, (t) => bracketedType(scope, t, typeDoc(scope, t, ",")))
```

The F56 fix missed two parameter sites in the emitter families. Commit
5a42e429 (F59) passes `","` in `layerStructural` in
`src/core/emit/families/layer.ts` and in the `unfold` path in
`src/core/emit/families/stream.ts`. A sweep of 120 layer and `unfold`
parameters gave 68 changes before the fix and 0 after.

## Prevention

At each new call of `typeDoc` or `fieldTypeDoc`, pass the text that `deno fmt`
prints directly after the type on that line. Pass `undefined` only when
`deno fmt` keeps the brackets of that type closed at any width, and confirm
that with a sweep at the width boundary. Grep the existing calls with an
`undefined` trail when a sweep shows a one-argument type that `deno fmt`
breaks. Include `src/core/emit/families/` in that grep, because F59 was
there.
