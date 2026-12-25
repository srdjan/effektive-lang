# Migrate source to the current forms

These changes apply to the source compiler. The [changelog](../CHANGELOG.md) records which forms changed.

`effektive check --fix` applies available edits. Review each changed call if it evaluates arguments, introduces a binding, or changes the expected type.

## Functions and expressions

Use `=>` for a pure arrow and `~>` for an arrow that runs effects. Put parentheses around arrow parameters. Write each record field as `name: value`.

Replace local destructuring with one binding and reads in the original field order. Use a direct expression for a one-expression body. Use `({})` for an empty record result.

Use `if` for ordinary Boolean decisions. Omit the empty `else` of a `void` guard. Replace `??` and domain `null` with `Option<T>` and an exhaustive `match` (`Some(value) => ...`, `None => ...`). Keep the fallback in its own arm so it runs only when selected.

## Calls and control

Pass a pipeline input as the first argument of a direct call. Bind it at its original evaluation point when an inline call moves the evaluation. Keep a type annotation when it supplies context or a refinement proof.

Use `race([left, right])` for two jobs. Put each effectful operand directly in the literal. Use `run(job)` to execute a stored `Effect` inside `retry`, `repeat`, `timeout`, or `uninterruptible`.

Call only `readonly` service methods in a `race` branch. Race the reads, then call the `idempotent` method once with the result.

Use `while` in `retry` and `repeat`. Replace a lone `until: stop` with a predicate that returns `!stop(value)`. When both predicates occur, preserve their order with `keep(value) && !stop(value)`.

## Services and tags

Import a service with an ordinary import. List each required service method in `with`, such as `Store.read`. Use `Scope` for the reserved requirement. Export source layers and supply them in the TypeScript host entry.

Write `tagged type` on each record that has a generated tag. Use the record constructor when the expected type is a union. Check that the tag string remains the same in wire data.

Omit a written `unknown` when the compiler reports `type-mismatch/016`. Keep an explicit raw input when the body supplies its own validation boundary.

## Schema runners

Both `schemaDecode` and `schemaEncode` take a Schema and a value. A one-argument call gives `type-mismatch/004`.

Use the previous decode target or checked encode input as `T` in a named identity Schema. For a `User` record, the migration has this shape.

```eff
const userSchema: Schema<User> = schema()

export const decodeUser = (input: unknown): User fails SchemaError ~>
  schemaDecode(userSchema, input)

export const encodeUser = (user: User): User fails SchemaError ~>
  schemaEncode(userSchema, user)
```

If the type is private, its owner can export the identity Schema or a decoder. Decode sealed data in its owner. A foreign caller can encode a sealed value with a Schema supplied by the owner.

## Wire nullability and identity arithmetic

Domain code no longer allows `null` in expressions, types, or patterns (`syntax/020`). Represent domain absence with `Option<T>` (`Some(v)` / `None`) and wrap nullable wire fields with `schemaNullable(itemSchema)` (which decodes wire `null` to `None` and encodes `None` to `null` via `Schema.OptionFromNullOr`). Wire-nullable field types in `schemaNullToMissingKey` and `schemaDefaultKey(..., { on: "null" })` have encoded type `unknown`.

Identity-erased operator results (`Cents * Cents`, `Cents / Cents`, `Cents / 2`, `Cents % Cents`, `Duration * Duration`, `Duration / Duration`, `NonEmpty + ""`) no longer implicitly adopt an identity type. Wrap the result with an explicit constructor such as `Int(a % b)` or `Cents(a * b)`. Unrefined string `+` preserves string identity (`u + ""` keeps `UserId`).

After a manual edit, run `effektive check` and `effektive build --tsc` on the changed project. Compare its observable output and failures.
