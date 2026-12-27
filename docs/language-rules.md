# Language rules

The canonical specification governs the language: `../effektive/public/effektive-spec.html` in the sibling repository. This file records the implemented subset and the choices that the implementation made where the specification is silent. The spec owner can override each rule. When the specification and this file disagree, the specification wins, and this file needs a correction.

Each row gives one rule and its evidence: source files, tests, or the dated design note in git history that chose the rule. The policy for a silent specification: the implementer picks the stricter rule and records it here.

The sections follow the language topics: core forms, modules and exports, effects and contracts, collections, scopes and resources, streams and sinks, schedules, Schema, diagnostics, and the rules of the lowering, emission, and tooling stages.


## Core forms

### Lexer and parser

| Rule | Choice | Evidence |
| --- | --- | --- |
| Raw control characters in strings | Rejected (`syntax/003`), because JSON rejects them | [lex.ts](../src/core/lex.ts) |
| Leading zeros in numbers | `01` is rejected (`syntax/006`) | [lex.ts](../src/core/lex.ts) |
| The word `return` | A block gives the value of its last expression. So `return` in an expression gets this hint on `syntax/007` and on `unknown-name/001`: remove the word. A binding named `return` keeps the rename hint. | [parse.ts](../src/core/parse.ts), [resolve.ts](../src/core/resolve.ts) |
| Effect arrow `~>` | The lexer reads `~` followed by `>` as one token, `EffectArrow`. A lone `~` stays an unexpected character (`syntax/001`). An arrow expression and a function type accept `~>` in place of `=>`. In a function type, `=>` is pure and `~>` is effect. The checker infers the mode of the body and compares it with the arrow (see the row "Arrow against inferred mode"). A `match` arm and a `catch` handler accept only `=>`. | [lex.ts](../src/core/lex.ts), [parse.ts](../src/core/parse.ts) |
| Duration literals | An integer followed directly by `ms`, `s`, `m`, or `h` is one number token with type `Duration`. Its value is in milliseconds: `5s` is `5000`. Other suffixes, and a suffix after a fraction or exponent, are `syntax/006`. A value over the largest safe integer is `syntax/005`. Lowering wraps the millisecond value in a `nominal` node of `type:effect/Duration`. The emitted TypeScript holds the millisecond number. A `match` literal pattern `5s` is a duration pattern, and only a `Duration` subject accepts it. On any other subject it is `pattern/003`. A plain number pattern such as `5000` does not fit a `Duration` subject, and is `pattern/003`. Lowering gives the IR pattern `duration` with the millisecond value, so `5s` and a later `5000ms` arm are `pattern/002`. The emitted TypeScript compares with the number | [lex.ts](../src/core/lex.ts), 2026-10-27-effect-surface, ES1b |
| Choosing a literal spelling | Use a simple decimal when it expresses the value clearly. Use a readable exact duration unit, such as `5s` for `5000ms`. | 2026-12-07-one-way-language-design, OW8 |
| Duration type | `Duration` is a builtin type word with the identity `type:effect/Duration`, an untagged identity over `int`. A module cannot declare a type named `Duration` (`declaration/002`). `Duration` is closed, as `Instant` is: no unnamed value (a bare int literal, an `int` variable or field) fits it, so only a duration literal, a `Duration` operation, `Instant - Instant`, or a boundary value of type `Duration` makes one. A `Duration` widens to `int`. A constructor of an `int` identity converts it, as in `Millis(d)` with `type Millis = int`, and `n * 1ms` converts a count back. It emits as `number`, and its schema is the int schema, so an entry or a codec rejects a non-integer and accepts a negative value. | [types.ts](../src/core/types.ts), [typing.ts](../src/core/validate/typing.ts), 2026-10-27-effect-surface, ES1b |
| Duration arithmetic | `Duration + Duration` and `Duration - Duration` give `Duration`. `Duration + int` and `Duration - int` give `type-mismatch/007`. `Duration * int` and `int * Duration` give `Duration`. `Duration / int` gives `Duration`, truncates toward zero, and requires a compile-time refinement proof that the divisor is non-zero (`type:effect/NonZeroInt`, `type-mismatch/013` otherwise). `Duration / Duration` gives `number`. A comparison (`<`, `<=`, `>`, `>=`, `===`, `!==`) needs two `Duration` values and gives `boolean`; a `Duration` compared with an `int`, a `number` or an `Instant` is `type-mismatch/007`. Every other arithmetic mix widens to the base type, so `5s * 2.5` is a `number`. The emitter keeps the `$int` guard on `Duration` results and prints guardless `$div(a, b)` for `Duration / int`. The independent validator recomputes each rule and verifies the non-zero divisor proof certificate | [check_binary.ts](../src/core/check_binary.ts), [check_refinements.ts](../src/core/check_refinements.ts), [expr.ts](../src/core/validate/expr.ts), 2026-10-27-effect-surface, ES1b |
| Instant type | `Instant` is a builtin type word with the identity `type:effect/Instant`, a closed untagged identity over `int`: a number of milliseconds since the Unix epoch. A module cannot declare a type named `Instant` (`declaration/002`). No unnamed value fits it, and no literal makes one. `now()`, `Instant` arithmetic, and a host service result or schema field of type `Instant` give one. An `Instant` widens to `int`. It emits as `number`, and its schema is the int schema. | [types.ts](../src/core/types.ts), [typing.ts](../src/core/validate/typing.ts), 2026-10-27-second-effect-selection |
| Instant arithmetic | `Instant - Instant` gives `Duration`. `Instant + Duration`, `Duration + Instant` and `Instant - Duration` give `Instant`. Every other arithmetic mix with an `Instant` is `type-mismatch/007`, including `Instant + Instant`, `Duration - Instant`, and `+`, `-`, `*`, `/` and `%` with an `int` or a `number`. Two `Instant` values compare with `<`, `<=`, `>`, `>=`, `===` and `!==`; a comparison with any other type is `type-mismatch/007`. The rule runs before the `Duration` rules and before the shared-identity rule, in the checker and in the independent validator. | [check_binary.ts](../src/core/check_binary.ts), [expr.ts](../src/core/validate/expr.ts), 2026-10-27-second-effect-selection |
| Unary operators | `-e` and `!e` bind tighter than `*` and looser than a call or a field. So `-a * b` is `(-a) * b`, `-a.b` is `-(a.b)`, `-f(x)` is `-(f(x))`, `!a === b` is `(!a) === b`, and `a - -b` is `a - (-b)`. The checker types `-e` as `0 - e` and `!e` as `e === false`, so `-e` gives `int` for `int`, `number` for `number`, and `Cents` for an owned untagged identity `Cents` over `int`. `!e` needs a `boolean` or an identity over `boolean`, and gives `boolean`. A wrong operand is `type-mismatch/007`, and the message names the unary operator. Lowering gives the IR of the binary form: `-x` is a `binary` `-` with a literal `0` on the left, and `!e` is a `binary` `===` with a literal `false` on the right. So `-x` for `x = 0` is `0`, not `-0`, and the IR version does not change. A unary `+` is `syntax/010` | [parse.ts](../src/core/parse.ts), [check_expr.ts](../src/core/check_expr.ts), [lower.ts](../src/core/lower.ts), [tests/check_unary_test.ts](../tests/check_unary_test.ts) |
| Negating a value | Use unary `-` to negate a number. Use binary `-` to subtract a value. Write `0ms - d` to negate a `Duration`. | 2026-12-07-one-way-language-design, OW8 |
| Unary minus at the start of a block item | A block item after the first cannot start with `-`. It is `syntax/010` with the hint "put `-` at the end of the previous line, or write `(-x)`". A newline ends an item, so `const total = price` and a next line `- discount` would otherwise read as two statements. The first item can start with `-`, as in `{ -x }`. A later item can start with `!`, because `!` has no binary reading | [parse.ts](../src/core/parse.ts), [syntax-unary-operator](../fixtures/errors/syntax-unary-operator.eff) |
| Unary minus on a refined or `Duration` operand | `-e` follows `0 - e`. A refined operand needs a proof, so `-p` for a refined `Pos` is `type-mismatch/013`, and the source writes `-Int(p)` for the plain value. A `Duration` operand gives `type-mismatch/007`, and the source writes `0ms - d` | [check_expr.ts](../src/core/check_expr.ts), [check_binary.ts](../src/core/check_binary.ts) |
| Unary operators in a refinement | In a refinement predicate, `-e` reads as `0 - e`, so `(n) => n >= -5` is accepted. `!e` gives `declaration/018` with the message "a refinement does not support `!`". The refinement checker reads `-e` as `0 - e` in a proof, gives no fact for `!e`, and keeps the refinement of a `-e` result that it can prove | [predicate_source.ts](../src/core/predicate_source.ts), [check_refinements.ts](../src/core/check_refinements.ts) |
| Remainder `%` | `%` has the precedence of `*` and `/`, and it is left associative. The typing follows `*`. Two `int` operands give `int`. `Cents % Cents` gives the plain `int`, `Cents % 7` and `7 % c` give `Cents`, and `Cents % Count` is `type-mismatch/007`. A refined operand needs a proof, so `p % 2` for a refined `Pos` is `type-mismatch/013`, and the source writes `Int(p) % 2`. A `number` with an `int` or a `number` gives `number`. A `Duration` operand is `type-mismatch/007` in each position (`Duration % Duration`, `Duration % 2`, `2 % Duration`), and so is an `Instant` operand. A refinement predicate rejects `%` with the message that `*` gives. The sign of an `int` remainder follows the dividend, as in JavaScript: `-7 % 3` is `-1` and `7 % -3` is `1`. IR version 9 added the `%` operator, and the independent validator gives the same typing and the same `Duration` mismatch | [lex.ts](../src/core/lex.ts), [check_binary.ts](../src/core/check_binary.ts), [expr.ts](../src/core/validate/expr.ts), [tests/check_remainder_test.ts](../tests/check_remainder_test.ts) |
| Remainder at run time | An `int` remainder requires a compile-time refinement proof that the divisor is non-zero (`type:effect/NonZeroInt`, `type-mismatch/013` otherwise), independently verified by the IR validator. It emits the guardless helper call `$rem(a, b)` (`left % right + 0`), and it does not join a run of `*`. So an `int` remainder is never `-0`: `-6 % 3` is `0`, and `Object.is(result, 0)` is true. A `number` remainder emits the plain JavaScript operator `a % b`. So `1.5 % 0` is `NaN` and `-5.5 % 5.5` is `-0`, with no defect | [expr.ts](../src/core/emit/expr.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts), [remainder.eff](../fixtures/emit/core-data/remainder.eff) |
| Integer division `div` | `div(a, b)` takes two `int` values and gives an `int`: the quotient truncated toward zero, the partner of `%`, so `div(a, b) * b + a % b` is `a`. For example `div(7, 2)` is `3`, `div(-7, 2)` is `-3`, and `div(7, -2)` is `-3`. The quotient is exact for every safe integer, as `div(9007199254740991, 2)` is `4503599627370495`. The divisor must satisfy a compile-time non-zero refinement proof (`type:effect/NonZeroInt`, `type-mismatch/013` otherwise), independently verified by the IR validator. The result is never `-0`. The call emits the guardless helper `$div(a, b)`, which divides as `BigInt` values | [data.ts](../src/core/check_builtins/data.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts), [tests/check_data_builtins_test.ts](../tests/check_data_builtins_test.ts), [tests/builtin_refinements_validation_test.ts](../tests/builtin_refinements_validation_test.ts), [numbers.eff](../fixtures/emit/core-data/numbers.eff) |
| Rounding builtins | `trunc(x)`, `floor(x)`, `round(x)`, and `ceil(x)` take one `number` and give an `int`. `trunc` rounds toward zero, `floor` down, `ceil` up, and `round` to the nearest integer with a half away from zero: `round(2.5)` is `3` and `round(-2.5)` is `-3`. `trunc(-2.7)` is `-2`, `floor(-2.5)` is `-3`, and `ceil(-0.5)` is `0`. A result that is `NaN`, infinite, or outside the safe integers is the defect `RangeError("int overflow")`, as `round(1e300)` is. No result is `-0`: `ceil(-0.5)` and `round(-0.4)` give `0`, and `Object.is(result, 0)` is true. When the argument is statically proved within `[-9007199254740990, 9007199254740990]` (or an `int`), the checker attaches `type:effect/SafeInt` (verified independently by the validator) and elides `$int(...)`, emitting `Math.<name>(x) + 0` or `$round(x)` directly; otherwise `trunc`, `floor`, and `ceil` emit `$int(Math.<name>(x) + 0)`, and `round` emits `$int($round(x))` | [data.ts](../src/core/check_builtins/data.ts), [check_refinements.ts](../src/core/check_refinements.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts), [numbers.eff](../fixtures/emit/core-data/numbers.eff) |
| Total `tryInt` | `tryInt(x)` takes one `number` (or `int` / numeric identity; rejects closed units `Duration` and `Instant` with `type-mismatch/003`) in a direct, shadowable call (`type-mismatch/010` on pipeline) and returns `Option<int>`. Emits `$tryInt(x)`: `Option.some(x + 0)` when `Number.isSafeInteger(x)` (normalizing `-0` to `+0`) and `Option.none()` on `NaN`, infinities, fractions, or out-of-range numbers, with zero runtime throws. The independent validator checks the `(number) => Option<int>` pure instance shape and rejects forged closed-unit arguments | [data.ts](../src/core/check_builtins/data.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts), [import_checks.ts](../src/core/validate/import_checks.ts), [tests/wave4b_soundness_test.ts](../tests/wave4b_soundness_test.ts) |
| Types of `div` and the rounding builtins | `div` is `(int, int) => int`, and each rounding builtin is `(number) => int`. An `int` argument, or an identity over `int` or `number`, widens to the parameter as for any function. A `Duration` or an `Instant` argument is `type-mismatch/003`, although each widens to `int` elsewhere; the source converts with `Int(d)`. The validator rejects such an argument in a forged call with `validation/002`. A foreign sealed value does not widen, so it is `type-mismatch/003` too. The `int` result fits an untagged identity that the module owns and that has no predicate, so `const c: Cents = round(x)` checks. A refined identity needs a proof, so `const p: Pos = round(x)` is `type-mismatch/013`. A value of a rounding builtin gives no refinement fact. A value of `div` gives bounds as [inferred inputs and refinements](#inferred-inputs-and-refinements) describes | [data.ts](../src/core/check_builtins/data.ts), [import_checks.ts](../src/core/validate/import_checks.ts), [tests/check_data_builtins_test.ts](../tests/check_data_builtins_test.ts) |
| Names of `div` and the rounding builtins | These builtins require a direct call. A bare name is not a value, so `map(xs, round)` is `unknown-name/004`, and the source writes `map(xs, (x) => round(x))`. Each name is shadowable: a module constant, a parameter, or a local named `round` hides the builtin. The IR holds each use as a `call` of a `$builtin/<name>/<hash>` reference, and the independent validator accepts exactly the instance types above, pure with empty effect sets | [resolve.ts](../src/core/resolve.ts), [import_checks.ts](../src/core/validate/import_checks.ts), [tests/validate_data_builtins_test.ts](../tests/validate_data_builtins_test.ts) |
| `text` | `text(x)` takes one `int`, `number`, or `boolean`, or an identity over one of them, and gives a `string`. The call emits `String(x)`, so the result is the JavaScript form of the value: `text(42)` is `"42"`, `text(-1.5)` is `"-1.5"`, `text(true)` is `"true"`, `text(1e21)` is `"1e+21"`, and `text(0.1 + 0.2)` is `"0.30000000000000004"`. The instance type is `(number) => string` for an `int` or a `number` argument, and `(boolean) => string` for a `boolean` argument. A `string`, a record, an array, or a union is `type-mismatch/003` with the message "but number or boolean is expected". A `Duration` or an `Instant` argument is `type-mismatch/003` too, although each widens to `int` elsewhere (D4); the source converts with `Int(d)`. A foreign sealed value does not widen, so it is `type-mismatch/003`. So `"n=" + text(n)` checks, and `"n=" + n` is `type-mismatch/007`. The `string` result fits an untagged identity that the module owns, so `const l: Label = text(1)` checks for `type Label = string`, and a refined identity needs a proof, so a `string` where `len(s) > 0` is `type-mismatch/013` | [data.ts](../src/core/check_builtins/data.ts), [expr.ts](../src/core/emit/expr.ts), [tests/check_text_len_test.ts](../tests/check_text_len_test.ts), [text.eff](../fixtures/emit/core-data/text.eff) |
| `len` | `len(x)` takes one `string` or one array, or an identity over one of them, and gives an `int`. It counts UTF-16 code units, as the refinement predicate `len` does, and emits `x.length`. So `len("héllo")` is `5` for the composed `é`, `len("😀")` is `2`, `len("")` is `0`, and `len([1, 2, 3])` is `3`. The instance type is `(string) => int` or `(E[]) => int` with the unfolded array type of the argument. A number, a boolean, a record, a tuple, a `Duration`, or an `Instant` is `type-mismatch/003` with the message "but string or an array is expected". The `int` result fits an untagged identity that the module owns, so `const c: Cents = len(s)` checks. A refined identity needs a proof, so `const p: Pos = len(s)` is `type-mismatch/013`. A value `len(x)` gives no refinement fact | [data.ts](../src/core/check_builtins/data.ts), [expr.ts](../src/core/emit/expr.ts), [tests/check_text_len_test.ts](../tests/check_text_len_test.ts), [text.eff](../fixtures/emit/core-data/text.eff) |
| Names of `text` and `len` | These builtins require a direct call. A bare name is not a value, so `map(xs, text)` is `unknown-name/004`, and the source writes `map(xs, (x) => text(x))`. Each name is shadowable: a module constant, a parameter, or a local named `text` or `len` hides the builtin, and 14 fixture files bind `text` as a module constant. The refinement predicate `len` stays syntactic: [predicate_source.ts](../src/core/predicate_source.ts) compares the callee text, and the resolver does not visit a refinement clause. So a module constant named `len` shadows only the value builtin, and `type Name = string where (s) => len(s) > 0` keeps working next to a value `len(x)`. The independent validator accepts exactly the instance types above, pure with empty effect sets, and rejects a `Duration` argument of `text` with `validation/002` | [resolve.ts](../src/core/resolve.ts), [import_checks.ts](../src/core/validate/import_checks.ts), [tests/validate_data_builtins_test.ts](../tests/validate_data_builtins_test.ts) |
| `at` | `at(xs, i)` takes one array, or an identity over one, and one `int` index, and gives an `Option` of the element. The instance type is `(E[], int) => Option<E>` with the unfolded array type of the first argument. An index from `0` to `len(xs) - 1` gives `Some(xs[i])`. An index of `len(xs)` or more, and a negative index, give `None`, so `at` never throws. An element such as `None` (or a host `null` in `unknown[]`) still gives `Some(xs[i])`, because the helper `$at` tests the index and not the value. The call emits `$at(xs, i)`. A tuple, a string, or a record in the first position is `type-mismatch/003` with the message "but an array is expected". An index that is a `string` is `type-mismatch/003` with the message "but int is expected". A `Duration` or an `Instant` index is `type-mismatch/003` too, although each widens to `int` elsewhere, and the validator rejects it in a forged call with `validation/002`. An array of an identity gives the matching option, so `at(cents, 0)` with `cents: Cents[]` fits `Option<Cents>`. `at` requires a direct call. A source binding can shadow it, as it can shadow `text` or `len` | [data.ts](../src/core/check_builtins/data.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts), [import_checks.ts](../src/core/validate/import_checks.ts), [tests/check_at_test.ts](../tests/check_at_test.ts), [at.eff](../fixtures/emit/core-data/at.eff) |
| Total indexing `get` | `get(xs, i)` takes one array (or identity over one) and one non-unit `int` index in a direct, shadowable call (`type-mismatch/010` on pipeline), requires a compile-time proof that `0 <= i && i < len(xs)` (`type:effect/InBoundsIndex`, `type-mismatch/013` with hint `0 <= index && index < len(array)`), and returns `E` directly (no `Option` wrapper). Emits guardless `xs[i]!` (sound under strict `noUncheckedIndexedAccess`). Rejects non-arrays and closed-unit (`Duration`/`Instant`) indices with `type-mismatch/003`. The independent validator checks the `(E[], int) => E` pure instance shape, rejects closed-unit indices, and independently verifies the `InBoundsIndex` proof certificate | [data.ts](../src/core/check_builtins/data.ts), [check_refinements.ts](../src/core/check_refinements.ts), [validate/refinements.ts](../src/core/validate/refinements.ts), [tests/wave4b_soundness_test.ts](../tests/wave4b_soundness_test.ts) |
| Total non-empty operations `first`, `last`, `reduce1` | `first(xs)`, `last(xs)`, and `reduce1(xs, fn)` are direct, shadowable builtins requiring a compile-time non-empty array proof (`len(xs) > 0`, `type:effect/NonEmptyJobs`, `type-mismatch/013`), returning `E` directly without an `Option` wrapper. `reduce1` supports both pure (`=>`, emitting `xs.reduce(fn)`) and effectful (`~>`, emitting `$reduce1(xs, fn)`) callbacks; `first` emits `xs[0]!` and `last` emits `$last(xs)`. The independent validator checks their builtin shapes and verifies the non-empty proof certificate | [data.ts](../src/core/check_builtins/data.ts), [collections.ts](../src/core/check_builtins/collections.ts), [validate/import_checks.ts](../src/core/validate/import_checks.ts), [tests/wave7b_parse_boundary_test.ts](../tests/wave7b_parse_boundary_test.ts) |
| Synchronous parsing `parse` and `filterMap` | `parse(value)` (inferring `T` from expected `Option<T>`) and `parse<T>(value)` synchronously parse a typed input into any data-only nominal type `T` (primitives, stacked refinements, nested records/arrays/tuples/options, `tagged type`, `secret type`, and local `sealed` types), returning `Option<T>` cleanly via `$parse(T, ...)` (`Schema.is` narrowing with zero casts). Respects `sealed/001` (and stops input peeling at foreign `sealed`, `secret`, `tagged`, and closed-unit boundaries) and `lifecycle/005` transition authority; rejects raw `unknown` (use `schemaDecode` at untrusted wire boundaries). `filterMap(xs, fn[, { concurrency }])` maps elements to `Option<B>` (propagating expected `B[]` element type into `Option<B>` so `filterMap(xs, (n) => parse(n))` infers `B`), compacts `Some` payloads via `$filterMap` / `$filterMapEffect`, enforces atomic `Ref` discipline under parallel concurrency (`requirement-contract/003`), and propagates `0 <= len(result) <= len(xs)` | [parse.ts](../src/core/parse.ts), [data.ts](../src/core/check_builtins/data.ts), [collections.ts](../src/core/check_builtins/collections.ts), [emit/expr.ts](../src/core/emit/expr.ts), [validate/expr.ts](../src/core/validate/expr.ts), [tests/wave7b_parse_boundary_test.ts](../tests/wave7b_parse_boundary_test.ts) |
| `sort` | `sort(xs)` and `sort(xs, key)` give a new array in ascending order. The element type without a key, and the key type with a key, must be orderable. The key function must be pure. The sort is stable. See [The `sort` builtin](#the-sort-builtin). | [collections.ts](../src/core/check_builtins/collections.ts), [check_binary.ts](../src/core/check_binary.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts), [import_checks.ts](../src/core/validate/import_checks.ts), [tests/check_sort_test.ts](../tests/check_sort_test.ts), [tests/sort_property_slow_test.ts](../tests/sort_property_slow_test.ts), [sort.eff](../fixtures/emit/core-data/sort.eff) |
| Choosing a sort key | Use `sort(xs)` when the element values give the order you need. Use `sort(xs, key)` to order by a field or a computed value. On an ordinary array, `sort(xs, (x) => x)` gives the same order as `sort(xs)`. A key can raise a defect during a check, even if it returns its argument when the check succeeds. A host array with a custom iterator can give different results because the natural form uses iteration and the keyed form uses `map`. | 2026-12-07-one-way-language-design, OW6 |
| List spread | `...value` in a list literal puts the elements of an array into the new array. A literal can hold several spreads. All children need one common element type. A literal with a spread has no proven length. See [List spread](#list-spread). | [check_expr.ts](../src/core/check_expr.ts), [lower.ts](../src/core/lower.ts), [expr.ts](../src/core/emit/expr.ts), [import_checks.ts](../src/core/validate/import_checks.ts), [tests/check_spread_test.ts](../tests/check_spread_test.ts), [spread.eff](../fixtures/emit/core-data/spread.eff) |
| Negative literal pattern | A pattern, and the value of a record pattern field, accept `-` before a number literal, as in `-1` or `-1.5`. The pattern matches as the positive literal does, with the negative value, and the IR literal pattern holds that number. `-0` is the value `0`, so the arms `0` and `-0` give the duplicate-arm diagnostic `pattern/002`. A `-` before a duration, a string, a boolean, or any other token is `syntax/011`. A record pattern needs a string discriminator, so `{ n: -1, ...r }` gives `pattern/004`, as `{ n: 1, ...r }` does | [parse.ts](../src/core/parse.ts), [syntax_queries.ts](../src/core/syntax_queries.ts), [tests/check_negative_pattern_test.ts](../tests/check_negative_pattern_test.ts) |
| Union continuation | A newline before `\|` does not continue a type; a newline after `\|` does. Inside parentheses a newline is not significant, so `(int` newline `\| string)` continues | [parse.ts](../src/core/parse.ts) |
| `fails` and `with` on a new line | Continue a clause only when an identifier follows | [parse.ts](../src/core/parse.ts) |
| `Some(_)` | Accepted; `_` is the binding name | [parse.ts](../src/core/parse.ts) |
| Nesting depth | 512 levels of expressions and types. An expression parenthesis counts two levels; a type parenthesis counts one. Deeper input is `syntax/009`, and the parser skips only the one group at the limit | [parse.ts](../src/core/parse.ts) |
| Record literal body | An arrow, match arm, handler, or `using` acquisition can start a record body with a spread or an explicit field. An empty block `{}` returns `void`. In a body, write `({})` for an empty record. | [parse.ts](../src/core/parse.ts), [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| Single expression bodies | Use a direct expression when a block contains only its final expression. Keep a block for bindings or earlier evaluations. | 2026-12-07-one-way-language-design, OW2 |
| Omitted `else` guards | Omit an empty `else` when the then branch fits `void`. This includes branches of type `never`. A value-producing branch can keep an empty `else` to return `void` in the other case. | [check_expr.ts](../src/core/check_expr.ts), [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| Boolean decisions | Use `if` for the two literal arms `true` and `false` when the subject fits `boolean`. A final wildcard selects the fallback even for an invalid host value. | [check_expr.ts](../src/core/check_expr.ts) |
| Short circuit | Use `&&` and `\|\|` for conditional Boolean combinations. The right operand runs only when the operator needs its value. The rewrite from `if` requires a valid Boolean operand. An invalid value from an unchecked host position can behave differently. | 2026-12-07-one-way-language-design, OW2 |
| Parenthesized types | `(A \| B)[]` and the empty tuple type are accepted | [parse.ts](../src/core/parse.ts) |

### The `sort` builtin

`sort(xs)` takes one array, or an identity over one, and gives an array of the same type in ascending order. `sort(xs, key)` takes a pure key function of one parameter, the element, and orders by the key. The element type without a key, and the key type with a key, must be orderable.

An orderable type is a type that `<` accepts. These types are `int`, `number`, the closed units `Duration` and `Instant`, and `string`. A union of string literals, a union of number literals, and an identity over an orderable type are also orderable. A boolean, an `Option<Int>`, and a union of two identities are not orderable.

| Case | Code | Message |
| --- | --- | --- |
| A boolean or `Option` element | `type-mismatch/003` | "the argument has type Flag[], but an array of an orderable type is expected" |
| A boolean key | `type-mismatch/003` | "the key has type Flag, but an orderable type is expected" |
| A tuple, a string, or a record in the first position | `type-mismatch/003` | "the argument has type Pair, but an array is expected" |
| A key function that has effects | `execution-mode/001` | "the callback of `sort` must be pure with empty failure and requirement sets" |

A key function cannot have effects because, unlike `map`, this call does not allow an effect callback.

The instance type is `(E[]) => E[]` or `(E[], (E) => K) => E[]`, where `E[]` is the unfolded array type of the first argument. The instance is pure with empty effect sets, so an array of an identity gives the matching array.

The call emits `$sort(xs)` or `$sort(xs, key)`. The helper copies the array, so the argument does not change. It uses the JavaScript stable sort, so elements with equal keys keep their input order.

A `string` orders by UTF-16 code units, so `sort(["b", "a", "B"])` is `["B", "a", "b"]`. A NaN from host JavaScript sorts after every other number, and two NaN values are equal. In source, the compiler rejects `0 / 0`, because `/` requires a non-zero divisor.

`sort` requires a direct call. A source binding can shadow it, as it can shadow `text` or `len`.

The independent validator accepts exactly these instance types. It rejects a key of a type that is not a number or a string with `validation/002`. It also rejects a call with an effectful key closure.

### List spread

A list literal accepts `...value` as a child at any position, and a literal can hold several spreads: `[x, ...xs]`, `[...xs, x]`, and `[...xs, ...ys]`. Each spread value must be an array, or an identity over one. The element type of the literal is the common element type of all children, as for a literal without a spread.

| Case | Code | Message or reason |
| --- | --- | --- |
| A spread of a value of another type | `type-mismatch/003` | "the spread has type T, but an array is expected". A parameter without a type gives "unknown" for T. |
| A spread of another element type | `type-mismatch/012` | "spread element N has element type T, which has no common array element type with U". N is the 1-based position of the child. |
| A spread where the expected type is a tuple | `type-mismatch/012` | "a spread gives an array, but the tuple T is expected" |
| A literal with a spread where a refined array type is expected | `type-mismatch/013` | The literal has no proven length. |
| A spread in the list of `schemaUnion` | `type-mismatch/003` | "`schemaUnion` takes a list literal of schemas without a spread" |

The checker records the closed type of the internal instance `concat` on the `list` fact, with one array parameter for each child. Lowering gives a call of `concat`: a spread child is its value, and each other child is a one-element array. `concat` is not a prelude name, so source `concat(...)` stays `unknown-name/001`. The call emits one array literal, such as `[...xs, x]`, and no `concat` name appears.

The independent validator accepts one or more parameters, each an array type that is the same as the result, pure with empty effect sets. It rejects any other shape with `validation/002`.

### Declarations and types

| Rule | Choice | Evidence |
| --- | --- | --- |
| Type identity | A `type` body that is not a union with a non-literal member and not a bare name gives identity by name. A literal-only union and the bodies `void`, `never`, and `unknown` give identity too. The type has the id `type:<module>#<Name>`. `nominal` is an ordinary name, and so is `data`. `Brand` and `unbrand` are unknown names. A `.eff` file declares types with identity | 2026-10-24-type-identity, [check_declarations.ts](../src/core/check_declarations.ts) |
| Transparent alias | A union body with a non-literal member and a bare-name body give a transparent alias, such as `type Article = Draft | Published` and `type Alias = User`. The alias is interchangeable with its body. It has no constructor: a call gives `type-mismatch/010`, which says that the name has no identity. `sealed` on a transparent alias gives `declaration/017` | 2026-10-24-type-identity, [check_declarations.ts](../src/core/check_declarations.ts) |
| Choosing an alias | Use a transparent alias to name a reusable type. Write an anonymous shape directly when it serves one local use. | 2026-12-07-one-way-language-design, OW8 |
| Identity assignability | Two different identities never mix (`type-mismatch/003`). A value fits its own body. An unnamed value can fit an untagged identity. The independent validator applies the same rule. See [Identity assignability](#identity-assignability). | [types.ts](../src/core/types.ts), [check_expr.ts](../src/core/check_expr.ts), [typing.ts](../src/core/validate/typing.ts), [expr.ts](../src/core/validate/expr.ts) |
| Tagged records | `[export] [sealed] tagged type Name = { ... }` declares a record with a runtime `_tag` of `<module>#<Name>`. Only a record identity can use `tagged` (`declaration/021`). An empty record and optional fields are legal. The field name `_tag` is reserved on a tagged record and on an `error` (`declaration/009`). If a union would have assigned tags under the former rule, `declaration/022` names the local records that need explicit tags. | [check_declarations.ts](../src/core/check_declarations.ts) |
| Tagged record and error fields | A field type must have an encoded form. A function type or a deferred type in a tagged record field or an `error` field gives `declaration/015`. This holds at any depth and after aliases unfold, and it reports at the field, not at the union line. Deferred types are Effect, Stream, Sink, RetrySchedule, Ref, Schema, Layer, and scope types. `unknown` stays legal. An untagged identity follows the alias rules, so a function body is legal there. A `using` operation record has function fields, so it stays an untagged record | 2026-10-23-nominal-data-types, [types.ts](../src/core/types.ts), [check_declarations.ts](../src/core/check_declarations.ts) |
| Sealed type authority | `[export] sealed [tagged] type Name = T` gives the declaring `.eff` module construction authority. Other modules can pass values, compare primitive values, and read record fields. Foreign construction, unnamed flow-in, updates, arithmetic, and widening to the body are rejected. A record, array, or tuple literal at a foreign sealed type is a construction and gives `sealed/001`, once for each literal, also when the literal is nested in another expression whose expected type is that sealed type; the validator rejects a forged one with `validation/002`. Unmarked types with identity stay open. `sealed` on a transparent alias gives `declaration/017` | portable extensions plan, 2026-10-24-type-identity, [tests/check_sealed_literal_test.ts](../tests/check_sealed_literal_test.ts) |
| Sealed schemas | Only the declaring module can derive a schema whose decoded type contains its sealed type. Foreign decoding and `schemaMake` also fail, including nested sealed positions. The owner can export an explicit decoder. Schema encoding remains legal. A Schema keeps a sealed make input, so another module cannot use that Schema where a different make input is expected | portable extensions plan |
| Sealed Schema callback inputs | A Schema constructor cannot pass a foreign sealed decoded value into a callback. This restriction holds when its final decoded result is unsealed. The owner can export the complete transformer | portable extensions plan |
| Secret types and static non-interference | `secret type` declares an opaque data-only nominal identity. Only `declassify(x)` gives its `Base` value. A secret cannot reach an error field, `log`, `schemaEncode`, or the raw input of `schemaDecode` (`secret/001`). See [Secret types and static non-interference](#secret-types-and-static-non-interference). | [types.ts](../src/core/types.ts), [check_declarations.ts](../src/core/check_declarations.ts), [data.ts](../src/core/check_builtins/data.ts), [ambient_effects.ts](../src/core/ambient_effects.ts), [validate/expr.ts](../src/core/validate/expr.ts), [tests/wave5_secret_test.ts](../tests/wave5_secret_test.ts) |
| Verified lifecycle state machines | `lifecycle Name { ... }` declares a state-machine contract over local `tagged type` states, with no runtime cost. The compiler and the IR validator prove reachability, liveness, guard satisfiability, and transition authority. See [Verified lifecycle state machines](#verified-lifecycle-state-machines). | [lifecycle.ts](../src/core/lifecycle.ts), [check_declarations.ts](../src/core/check_declarations.ts), [check_expr.ts](../src/core/check_expr.ts), [validate/lifecycle_checks.ts](../src/core/validate/lifecycle_checks.ts), [contract_diff.ts](../src/core/contract_diff.ts) |
| Tagged record recursion | A tagged record can refer to itself, and tagged records can refer to each other. An alias can be part of the cycle. A cycle needs a tagged record and a base case. The base case is a path through an `Option`, an array, or an optional field. A union with a member outside the cycle is also a base case. An untagged record identity in a cycle follows the alias rules. So two untagged records in mutual recursion give `declaration/007`, unless a union tags one | 2026-10-23-nominal-data-types, [check_declarations.ts](../src/core/check_declarations.ts), [recursion_checks.ts](../src/core/validate/recursion_checks.ts) |
| Rejected identity cycles | A cycle of required fields only, or of aliases only, gives `declaration/007`. A cycle through an error also gives `declaration/007`. A cycle of untagged identities follows the alias rules. The checker and the validator apply the rule independently | [check_declarations.ts](../src/core/check_declarations.ts), [recursion_checks.ts](../src/core/validate/recursion_checks.ts) |
| `unknown` | Not a top type: only `unknown`, `never`, and the error type fit it | [types.ts](../src/core/types.ts) |
| Input inference | A binding type can supply an omitted parameter type. The body and its type context supply inference constraints. If an exported input has entry validation and omission gives the same contract, a written `unknown` gives `type-mismatch/016`. A written `unknown` on a nested arrow keeps its raw type. Unconstrained inputs remain `unknown`. Recursive inferred inputs need concrete annotations. | [Input contracts](inferred-input-contracts.md) |
| Function types in type syntax | `(value: T) => U` is a pure function type. It has empty failure and requirement sets, and a `fails` or `with` row is an error (`execution-mode/005`). `(value: T) ~> U` is an effect function type, and only it takes `fails` and `with` rows. A pure function fits an effect function type. An effect function never fits a pure function type. The editor prints the same arrows. There is no `pure` modifier: `pure` is an ordinary name | portable extensions plan, [check_declarations.ts](../src/core/check_declarations.ts), [type_lower.ts](../src/core/type_lower.ts) |
| Sealed IR | A sealed type with identity lowers to a `nominal` IR definition with `sealed: true`; interfaces and hashes retain the flag. Project validation binds module names to lowered keys and rejects consumer-owned import identities. It checks operations against declaration metadata and compares import payloads with available producer IR from the same validation call. The comparison covers exported identities, binding targets, producer-owned declarations, and supporting declarations carried by the producer. It ignores spans and skips host imports, the prelude import, and absent producers. At emit time, a local `sealed` declaration attaches an unexported TypeScript phantom `unique symbol` brand (`declare const $<Name>Brand: unique symbol;`) and disables `.make` (`& { readonly make: never }`) through the zero-cost `$sealed` helper, preventing type-checked foreign TypeScript from passing raw values or calling `Name.make(...)` while keeping runtime values unchanged | portable extensions plan, [validate_project.ts](../src/core/validate_project.ts), [decls.ts](../src/core/emit/decls.ts), [tests/sealed_nominal_slow_test.ts](../tests/sealed_nominal_slow_test.ts) |
| Layer compatibility | Equal `provides`, compatible execution, acquisition sets as subsets | [types.ts](../src/core/types.ts) |
| Effect value compatibility | `Effect<A, E, R>` checks `A` covariantly and requires the source's deferred failure and requirement sets to be subsets of the target's sets. Omitted sets and `never` mean empty sets | 2026-10-17-effect-value-design |
| Interface hash | The hash is FNV-1a 64 over canonical JSON of the interface payload after removal of every `span` key. The payload covers exported identities, exported value contracts, and supporting declarations that those contracts reach. A body edit changes the hash when it changes an exported contract, including an inferred input type or execution mode. A body or comment edit that changes only implementation text or spans leaves the hash unchanged | 2026-10-16-phase-a, [interface.ts](../src/core/interface.ts) |
| Interface payload | Also carries the declarations of other modules that the exports reach, so the hash covers them | transpiler-design, [interface.ts](../src/core/interface.ts) |
| Primitive positions | R1, `declaration/013`, decisions D26 to D31: a type node that resolves to `string`, `int`, `number`, or `boolean`, and every literal type node, can occur only inside the body of a `type` or `error` declaration. The rule covers parameters, results, service methods, constant annotations, local annotations, function types, and type arguments. `void`, `never`, `unknown`, and other type forms are legal. The pass skips parser error regions, because the parser reported them, and it checks a broken declaration, because its annotations parsed | [architecture.md](architecture.md) |
| Type depth | A type declaration deeper than 128 levels, counting aliases, is `declaration/012`, and the alias becomes the error type. The comparison caps are 1536 | 2026-10-17-d21-d23 |

### Identity assignability

Two different identities never mix, in any position, with equal bodies, and across modules (`type-mismatch/003`). A value fits its own body. After it widens to its body, it takes no other name at that level. So a named `int` does not fit a different named `number`.

An unnamed value is a literal, a non-erased operator result, an inline record, array, or tuple literal, or a builtin result typed by a primitive. It fits an untagged identity whose body it fits, with one exception.

The exception is an identity-erased operator result. Such results are `Cents * Cents`, `Cents / Cents`, `Cents / 2`, `Cents % Cents`, `Duration * Duration`, `Duration / Duration`, and `NonEmpty + ""`. An unannotated local that is bound to one of them is also identity-erased. Such a value cannot implicitly adopt any untagged or refined identity without an explicit constructor.

A union is not an unnamed value: each member keeps its name. So `Cents | Meters` does not fit `Score`, and `1 | 2` fits `Cents`. A field read, a call result, a branch join, and a spread update keep their names.

| Type or position | Rule |
| --- | --- |
| Arrays, options, records, tuples, and unions | The identity rule holds inside them. |
| `Ref`, `RetrySchedule`, and `Schema` | They stay invariant by two-way assignability. |
| Function parameter | It stays contravariant. |
| Error | It does not widen. |
| Identity with body `never` | It fits every type. |
| Identity with body `unknown` | It accepts a value of type `unknown` or `never`, as `unknown` does. |
| Sealed value | It widens only inside its declaring module. |

The independent validator applies the same rule.

### Secret types and static non-interference

`[export] [sealed] secret type Name = Base [where (x) => ...]` (or `secret sealed type`) declares an opaque data-only nominal identity.

| Refused declaration | Code |
| --- | --- |
| `secret` on a transparent alias, a non-literal union, or a bare name | `declaration/017` |
| `secret tagged type` | `declaration/017` |
| A non-data base, such as a function, an Effect, `unknown`, or `void` | `declaration/017` |
| Self-recursion | `declaration/007` |

`unfold` stops at `secret`. So it blocks implicit widening and implicit adoption (plain, refined, or record literal). It also blocks field reads, record updates, arithmetic, ordering, `===`/`!==`, `if`, `match`, and collection and data builtins. Each of these needs an explicit `declassify`.

Deep sink checks report `secret/001` for any type that contains a secret. The sinks are an `error` declaration field, `log(msg)`, `log(msg, { fields })`, `schemaEncode`, and the raw input of `schemaDecode`.

Service methods, and `schemaDecode` and `schemaMake` results, may accept and return `secret` values. So domain code can forward credentials and never declassify them.

`declassify(x)` is a direct-only, non-shadowable, pure prelude builtin that returns `Base`. It lowers to the IR node `{ kind: "declassify", value }` (IR version 15).

| Refused use of `declassify` | Code |
| --- | --- |
| A pipeline stage | `type-mismatch/010` |
| A value that is not secret | `type-mismatch/003` |
| A foreign `sealed secret` | `sealed/001` |

The compiler tracks transitive `declassify` calls across modules. Three tools use the result.

| Tool | Result |
| --- | --- |
| `effektive.json` `architecture` `forbidDeclassify: true` | `requirement-contract/004` with call-chain related spans |
| `effektive check --matrix` | The `Declassify` column `D` |
| `effektive diff` | `MAJOR` on adding `declassify` or toggling `secret`; `MINOR` on removing `declassify` |

The compiler emits Effect 4 `Schema.RedactedFromValue(...)`, `Redacted.make<Base>(...)`, and `Redacted.value(...)`. For a `sealed` type, it wraps the schema in `$sealed<...>()`. Encoded Schema positions use `Schema.Codec.Encoded<typeof ...>`. The independent validator enforces full parity.

### Verified lifecycle state machines

`[export] lifecycle Name { initial ...; From -> To1 | To2; terminal ... }` declares a state-machine contract (IR version 16, `LifecycleDecl`). The states are local `tagged type` declarations, and each state belongs to at most one lifecycle. The contract has zero runtime cost: the compiler emits zero runtime code for it.

The compiler and the independent IR validator check the declaration and prove four static theorems.

| Code | Fault or theorem |
| --- | --- |
| `lifecycle/001` | A missing `initial`, a non-local or non-tagged state, or a state in two lifecycles. A duplicate entry or edge, or an edge from a `terminal` state. |
| `lifecycle/002` | Reachability: every state is reachable from `initial`. |
| `lifecycle/003` | Liveness: every non-terminal state can reach a `terminal` state, or has an outgoing edge when no `terminal` is declared. |
| `lifecycle/004` | Guard satisfiability: no state has a provably unsatisfiable `where` invariant, joined with required field refinements and `len >= 0`. |
| `lifecycle/005` | Transition authority |

For transition authority, a constructor or `schemaMake` that builds a non-initial state requires a predecessor witness that is lexically in scope. An in-place record update requires `initial` or a self-transition. `schemaDecode` remains the explicit external boundary.

Lifecycles that govern exported states propagate through `InterfacePayload` and `Import.lifecycles`. `effektive diff` classifies each lifecycle change.

| Change | Class |
| --- | --- |
| Remove a lifecycle, constrain existing states, change `initial`/`terminal`, or remove a transition | `MAJOR` |
| Add a transition, or a new lifecycle that constrains no existing state | `MINOR` |

### Expressions, modes, and contracts

| Rule | Choice | Evidence |
| --- | --- | --- |
| Inferred contracts | A function with a body infers each omitted `fails` clause. An exported function closes an omitted `with` clause as empty, so it lists each service method that it needs. A local or private function infers an omitted `with` clause. A written clause is a checked upper bound. `fails never` and `with never` write empty bounds. An export with a checked input infers `SchemaError`. A written `fails` clause must list `SchemaError`. A function type in a binding annotation closes every contract part. Service methods and function types state explicit sets because they have no bodies. Interfaces carry each export's solved sets. The IR field remains `written.uses` for a written `with` clause. The validator checks a written set as a bound and an inferred set as exact | [check_declarations.ts](../src/core/check_declarations.ts), [check_project.ts](../src/core/check_project.ts), [service_imports_test.ts](../tests/service_imports_test.ts) |
| Named error sets | A `fails` clause can name a type alias whose unfolded body is an error or a union of errors, also an alias of aliases. The checker expands it to error identities, so the IR keeps sets of errors. A member that is not an error gives `failure-contract/004`. The rule covers contracts, function types, and service methods | [check_declarations.ts](../src/core/check_declarations.ts), [resolve.ts](../src/core/resolve.ts) |
| Choosing a failure set | Use a named failure set when consumers should follow changes to its members. Name individual errors when the clause needs a fixed set. An exported alias can include an error private to its module. | 2026-12-07-one-way-language-design, OW4 |
| Contract diagnostics | One diagnostic for each contract kind of a function: `failure-contract/001` lists every extra error, and `requirement-contract/001` lists every extra capability. Each diagnostic carries a related location at each node of the body that introduces a missing entry, in source order. A location is the smallest node that carries the entry: a `fail(...)`, a service method call, a call of a function, or a builtin call that adds the entry. Through a call, the location is the call. A `try` hides the locations in its protected block for an error that one of its handlers names. The `SchemaError` form names each checked parameter | [check_expr.ts](../src/core/check_expr.ts), [contract_origins.ts](../src/core/contract_origins.ts) |
| Literal widening | Unannotated bindings, branch joins, inferred results, and the `fold` accumulator widen literals to primitives | [check_expr.ts](../src/core/check_expr.ts) |
| Branch joins | Without an expected type, one branch type must accept the other. When every branch type is a tagged record or an error, the branches of an `if`, `match`, or `try` join to their union instead. The predicate is the one of the match domain, so a `match` over the joined value checks coverage. Other types form no union and keep `type-mismatch/009` | [check_expr.ts](../src/core/check_expr.ts), 2026-10-24-terse-source |
| Contextual record unions | Known literal field values select among shape-compatible record members first. The types of name references to settled locals, values, and layers select next. Remaining candidates keep the canonical member order, which is the order of the member IR text and does not depend on the history of the type table. The checker applies contextual field types after the choice | [check_expr.ts](../src/core/check_expr.ts) |
| Discriminator coverage | A record match needs a wildcard when a member lacks the chosen field or has an optional or open discriminator. A discriminator binding retains every member whose field can equal the literal at runtime, including optional fields, erased identity bodies and unknown values. A subject with a tagged record or error member does not use a discriminator (see "Match by name"). Generated tests guard property access when another member lacks the field | [patterns.ts](../src/core/patterns.ts), [check_expr.ts](../src/core/check_expr.ts) |
| Local recursion | A block-level function cannot call itself (`execution-mode/003`). The specification states this limit with its rule for recursive functions | [check_expr.ts](../src/core/check_expr.ts) |
| Mode fixed point | A recursive group solves execution modes and open effect sets together. A recursive local needs parameter and result annotations (`execution-mode/003`), not `fails` or `with`. Round cap 32 (`execution-mode/004`) | 2026-10-16-phase-a |
| Arrow against inferred mode | The compiler infers the mode of each arrow expression: a module function, a local function, an inline callback, an arrow in a module constant initializer, and a refinement predicate. The checker then compares the written arrow with that mode, exactly in both directions. A `=>` arrow on a body with effect mode is `execution-mode/006` with the message "the function runs effects, so its arrow must be `~>`". The related locations name each node that introduces a failure, a requirement, or the effect mode (such as `sleep`). A `~>` arrow on a pure body is `execution-mode/007` with the message "the function runs no effect, so its arrow must be `=>`". Both diagnostics have the arrow token as span. An arrow with another diagnostic inside gets none. `failure-contract/001` and `requirement-contract/001` are exceptions, because a missing entry does not change the inferred mode. A group of recursive functions is compared after its fixed point. A `~>` arrow over a body with an unresolved name gets no 007, because the error hides the effects. A `match` arm and a `catch` handler keep `=>` and are not arrow expressions | [arrow_modes.ts](../src/core/arrow_modes.ts), [contract_origins.ts](../src/core/contract_origins.ts), [execution-mode-arrow-effect.eff](../fixtures/errors/execution-mode-arrow-effect.eff), [execution-mode-arrow-pure.eff](../fixtures/errors/execution-mode-arrow-pure.eff) |
| Equality | `===` and `!==` accept compatible `dataOnly` operands: primitive classes (string, numeric, boolean, literal unions, and primitive identities), closed units (`Duration`, `Instant`), and compatible composite `dataOnly` values (records, tagged records, `Option`, tuples, arrays, and user errors). Functions, effects, streams, sinks, layers, refs, schemas, `unknown`, `void`, closed-unit mixing, distinct nominal identities, and tagged/plain record mixing are rejected (`type-mismatch/007`). Primitive and literal comparisons emit `===` / `!==`; composite structural comparisons emit Effect 4's `Equal.equals(left, right)` / `!Equal.equals(left, right)`. The independent validator checks the same `dataOnly` compatibility rule | [check_binary.ts](../src/core/check_binary.ts), [types.ts](../src/core/types.ts), [emit/expr.ts](../src/core/emit/expr.ts), [validate/typing.ts](../src/core/validate/typing.ts) |
| Type construction | `User(value)` takes one argument. The argument can be any expression that fits the body: a literal or a value of a type with identity that widens. The result type is `User`. A wrong argument type is `type-mismatch/003`, and a wrong argument count is `type-mismatch/004`. A transparent alias is not a constructor (`type-mismatch/010`). The checker records the fact `identity-construction` for an untagged identity and for a tagged record, and lowering gives the IR node `nominal` for both | [check_expr.ts](../src/core/check_expr.ts), 2026-10-24-type-identity |
| Tagged record construction | A record literal at an expected tagged type constructs it, and the emitter prints `Name.make(...)`. At a refinement of a tagged type, such as `type Verified = Order where ...`, the literal constructs `Order` and must prove the predicate. At a refinement of that refinement, write its constructor. A record literal at an expected union of variants gives `type-mismatch/003`, and the message names the constructors. A computed value needs `Name(value)`. An unnamed value never fits a tagged record by assignability | [check_expr.ts](../src/core/check_expr.ts), 2026-10-24-type-identity |
| Record field read and update | `user.name` reads a field of the body record of a tagged or untagged record identity. An optional field reads as `Option`. The update `{ ...user, name: n }` keeps the type `User`. The update rejects a field that the body record lacks | [check_expr.ts](../src/core/check_expr.ts) |
| Updating or constructing a record | Use `{ ...record, field: value }` to update an existing record. An update keeps the base type and each unreplaced field that is present. Use a literal to choose the fields of a new record. Use `Name(value)` when a new tagged record has no expected tagged type. | 2026-12-07-one-way-language-design, OW8 |
| Match by name | A `match` on a subject whose members are all tagged records or errors, after transparent aliases unfold, uses name patterns `Name(binding)` and `_`. Coverage needs one arm for each member, or `_`. The binding has the member type. A name that is not a member gives `pattern/003`. A missing member gives `pattern/001`, and a repeated member gives `pattern/002` | 2026-10-23-nominal-data-types, [patterns.ts](../src/core/patterns.ts), [check_patterns.ts](../src/core/check_patterns.ts) |
| Choosing the final match arm | Name the final case when the match handles each known variant. Use `_` for a default that also handles a variant added later. | 2026-12-07-one-way-language-design, OW8 |
| Bare-name patterns | `None` is the only valid bare-name pattern. Domain `null` and nullable binding arms are retired (`syntax/020` for `null`; any other bare name in a pattern gives `pattern/004`). Use `Option<T>` (`Some(x)` / `None`) for domain absence, and `schemaNullable(...)` for nullable wire data. IR version 14 removes the `{ kind: "null" }` expression, type, and pattern nodes and the `{ kind: "bind" }` pattern node | [check_patterns.ts](../src/core/check_patterns.ts), [parse.ts](../src/core/parse.ts), [tests/validate_nullable_bind_test.ts](../tests/validate_nullable_bind_test.ts) |
| Match by name limits | A record pattern on such a subject gives `pattern/004`. A subject that mixes tagged records or errors with other types gives `pattern/004` once, at the subject. A constructor pattern that names a transparent alias or a type with identity that has no runtime tag gives `pattern/004`. For a record identity the message says that no union alias of its module lists it. A name without a binding gives `pattern/004` | [check_patterns.ts](../src/core/check_patterns.ts), [check_expr.ts](../src/core/check_expr.ts) |
| Catch handlers | A `catch` handler names an error only, never a named error set. `catch { User(u) => ... }` gives `unknown-name/004`, which says that the name is a type, not an error | [resolve.ts](../src/core/resolve.ts) |
| Returning or failing | Return rejection data when the caller needs to inspect it and continue. Use `fail` when rejection leaves the current normal path with a typed error. | 2026-12-07-one-way-language-design, OW7 |
| try and finally | `try { ... } catch { ... } finally { ... }`. `try` needs `catch`, `finally`, or both, and `catch` comes first. A `try` with neither is `syntax/008`. The finalizer block must return `void`. Its failures and requirements join the failures and requirements of the whole `try`, as release failures join a `using` result. The type of the `try` is the type of the block and its handlers. | 2026-10-27-effect-surface |
| Finalizer timing | The finalizer runs once, after the protected part succeeds, fails, dies or is interrupted, and the runtime does not interrupt it. The backend uses `Effect.ensuring` without a binding and `Effect.onExit` with one. The protected part of a `try` is the block with its `catch` handlers, so the finalizer sees the outcome after the handlers. The protected part of `using` is the use block. | 2026-10-27-effect-surface |
| Outcome binding | `finally (outcome) { ... }` binds a local that only the finalizer block sees. Its type is the structural union `{ _tag: "Success", success: A } \| { _tag: "Failure", failure: E } \| { _tag: "Defect", message: string } \| { _tag: "Interrupted" }`, with no new type word. `A` is the result type of the protected part. `E` is the union of its remaining failures, and the `Failure` member is absent when none remain. Read the binding with `match` on `_tag`. Hover shows the union. The independent validator recomputes the union. | 2026-10-27-effect-surface |
| Outcome of mixed causes | A typed failure wins over a defect, and a defect wins over an interruption. The outcome is `Interrupted` only when the cause has no typed failure and no defect. `message` is the `message` of an `Error` defect, or `String(defect)` otherwise. | 2026-10-27-effect-surface |
| Outcome data rule | A `try` that binds the outcome needs a data-only result type, as the `using` result does. A function result gives `type-mismatch/010`. A `try` without the binding keeps any result type. | 2026-10-27-effect-surface |
| Outcome helper | One emitted helper `$outcome` maps an `Exit` to the outcome record. The module declares it when a finalizer binds the outcome. | 2026-10-27-effect-surface |
| IR for finalizers | `ensure { body, finalizer }` has a closure with zero or one parameter. `try ... catch ... finally` lowers to `ensure` around the `catch` node. The `with-resource` release closure has one or two parameters. The change kept the IR version. | 2026-10-27-effect-surface |
| Defect arm | A `catch` block holds at most one arm `Defect(name) => expression`. `name` has type `{ message: string }`: the `message` of an `Error` defect, else the string form of the defect. A block with only a Defect arm is valid, and the arm needs no failure in the protected set. Its body type joins the result like other handlers, and its failures and requirements join the `try`. Interruption and typed failures are not caught. A second Defect arm is `failure-contract/003`. | 2026-10-27-effect-surface |
| Defect is a keyword | `Defect` is a handler keyword, not an error identity. A declaration named `Defect` is a declaration diagnostic, and `fails Defect` is rejected. | 2026-10-27-effect-surface |
| Defect arm scope | `Effect.catchDefect` wraps outside the typed handlers, so the arm also catches a defect raised in the body of a typed handler. With `finally`, the finalizer sees the outcome after the arm, so a handled defect gives `Success`. | 2026-10-27-effect-surface |
| IR for the Defect arm | The `catch` node has an optional `defect: { binding, body, span }`. The validator requires the binding type `{ message: string }` and joins the body with the result. The change kept the IR version. | 2026-10-27-effect-surface |
| Data-only types with identity | A type with identity is data only when its body is data only. So values of such types can occur in Schemas and `using` results | [types.ts](../src/core/types.ts) |
| Identity operators | Ordering (`<`, `<=`, `>`, `>=`) and arithmetic use the comparison class of each operand: a primitive name, a closed unit, or an identity over a primitive body. Two classes are compatible when they are equal, or when one is an identity over the other. A union that mixes an identity with its body has no class. Equality (`===`, `!==`) extends beyond primitive classes to compatible `dataOnly` composite values (see "Equality") | [check_binary.ts](../src/core/check_binary.ts), [types.ts](../src/core/types.ts), [architecture.md](architecture.md) |
| Identity comparisons | `<`, `<=`, `>`, and `>=` require compatible orderable classes (`type-mismatch/007`: numeric, string, closed unit, or identity over one). `===` and `!==` accept compatible `dataOnly` operands including records, tagged records, `Option`, tuples, arrays, and errors. `id === "u1"`, `status === "a"`, `total > 0`, and `pairA === pairB` are legal; `userId === email`, `cents < meters`, and tagged/plain record mixing are errors | [check_binary.ts](../src/core/check_binary.ts), [types.ts](../src/core/types.ts) |
| Identity arithmetic | An operand is named when its type, after transparent aliases, is an identity. One named numeric operand and one unnamed operand that fits its body give the named type for `+`, `-`, `*`, and `%`, in either order. Otherwise the result widens, so `cents * 1.5` gives `number`. `/` gives `number`. Two operands of one identity: `+` and `-` give the name, while `*` and `%` erase the identity to the body. Unrefined string `+` preserves string identity (`u + ""` keeps `UserId` and cannot adopt `Title`); refined string `+` erases to unnamed `string`. Identity-erased expressions (`Cents * Cents`, `Cents / Cents`, `Cents / 2`, `Cents % Cents`, `Duration * Duration`, `Duration / Duration`, `NonEmpty + ""`, and unannotated locals bound to them) cannot implicitly adopt any untagged or refined identity without an explicit constructor (`Int(...)`, `Meters(...)`, etc.). Two different identities are an error (`type-mismatch/007`). Foreign sealed arithmetic is rejected. The emitter prints the operator of the base type, with `$int` around the result for a body of `int` | [check_binary.ts](../src/core/check_binary.ts), [check_expr.ts](../src/core/check_expr.ts), [expr.ts](../src/core/emit/expr.ts), [validate/expr.ts](../src/core/validate/expr.ts) |
| Schema cost of tagging | `schemaStruct` builds a structural record schema. A `tagged type Left` has a generated tag, so its `Schema<Left>` needs a schema for that identity. For a structural union, write the members inline with a discriminator field. | [fixtures/emit/schema-optional-union.eff](../fixtures/emit/schema-optional-union.eff) |
| `retry` form | The second argument must be a literal record with at least one of `times`, `schedule`, and `while`, each at most once, written as `name: value`. An unknown key, including the retired source option `until`, gives `type-mismatch/010`. A repeated key, an empty record, and a value that is not a record give the same diagnostic. `{ times: N }` alone lowers to `retry`. Every other record lowers to `retry-with-schedule`. Version 13 IR payloads with `until` remain valid. | 2026-10-16-phase-a, 2026-10-27-effect-surface |
| `retry` options | `times` is a finite nonnegative safe integer literal. `schedule` is a `RetrySchedule<E>` whose error type `E` accepts every job failure (otherwise `type-mismatch/003`). Any other value in `schedule` gives `type-mismatch/010`. `while` takes one parameter of the job failure type and returns `boolean`. A `true` result permits another attempt within the schedule and count limits. The callback can be pure or effectful. Its failures and requirements join the call. Defects and interruption are not retried. `while` stays a reserved word for names (`syntax/007`); only a record label can use it. The ordinary name and record field `until` remain valid. | 2026-10-27-effect-surface |
| Choosing retry options | Use `times` for a fixed literal retry count. `times: 2` permits up to three attempts. Use `while` for a predicate on the latest failure. Use `schedule` for a computed limit, a delay, or a rule that uses the attempt number. Add `times` when a schedule needs a fixed cap. The schedule checks the failure before the cap applies. | 2026-12-07-one-way-language-design, OW6, [Retry option tests](../tests/retry_options_slow_test.ts) |
| Replayability markers | A `service` method can carry one contextual modifier, `readonly` or `idempotent`, before its name. A second modifier on the same line gives `syntax/009`. `idempotent(): ...` stays a method with that name, and a binding can have the name `idempotent`. `readonly` keeps its target-name restriction (`declaration/002`). [Safe retries](#safe-retries) and [Safe races and concurrent jobs](#safe-races-and-concurrent-jobs) use the markers. | [parse.ts](../src/core/parse.ts), [tests/retry_safety_test.ts](../tests/retry_safety_test.ts) |
| Architecture rules and design matrix | `effektive.json` accepts an optional `nominalBrands: true` flag and an optional `architecture` array of rules over module globs. `effektive check --matrix` shows the design matrix. See [Architecture rules and design matrix](#architecture-rules-and-design-matrix). | [project_config.ts](../src/core/project_config.ts), [ambient_effects.ts](../src/core/ambient_effects.ts), [service_bounds.ts](../src/core/service_bounds.ts), [architecture_matrix.ts](../src/core/architecture_matrix.ts), [tests/axiomatic_architecture_test.ts](../tests/axiomatic_architecture_test.ts), [tests/wave7b_parse_boundary_test.ts](../tests/wave7b_parse_boundary_test.ts), [tests/e2e/cli_architecture_slow_test.ts](../tests/e2e/cli_architecture_slow_test.ts) |
| References and races | `Ref<A>` is invariant. Every Ref compiles to a `SynchronizedRef`. `updateRef` accepts a pure or an effectful callback in direct form. With an effectful callback, the call takes the failures and requirements of the callback, updates of one Ref stay atomic, and a failed callback leaves the value unchanged. `race(jobs)` runs directly in effect mode. Job result types must be compatible. In an array literal without spreads, the compiler suspends expressions that produce ordinary values. Other array arguments must contain `Effect` values. The call returns the first success, interrupts the other jobs, and waits for their cleanup. If every job fails with a typed failure, the result fails with their union. `race(jobs)` requires a compile-time refinement proof that `len(jobs) > 0` (`type:effect/NonEmptyJobs`, `type-mismatch/013` otherwise), verified independently by the validator, and emits guardless `Effect.raceAll(...)`. The IR validator and emitter still accept the legacy two-arg `race` node. [Safe races and concurrent jobs](#safe-races-and-concurrent-jobs) gives the rules for service methods and `Ref` writes. | effect-4-gap-audit, coverage map, [check_expr.ts](../src/core/check_expr.ts), [documented_defaults_test.ts](../tests/documented_defaults_test.ts), [tests/builtin_refinements_validation_test.ts](../tests/builtin_refinements_validation_test.ts), [tests/wave4a_soundness_test.ts](../tests/wave4a_soundness_test.ts) |
| Retry schedules | `RetrySchedule<E>` uses a pure callback from declared error and one-based attempt to `Option<Duration>`. `retrySchedule(step)` proves non-negative delays (`d >= 0ms`, `type:effect/NonNegDuration`, `type-mismatch/013` otherwise) statically across inline arrow bodies (seeding `attempt >= 1` with positive-constant `*`/`+` non-negativity reduction) and non-inline function values returning `Option<D>` where `D` entails `d >= 0ms` (such as `type Delay = Duration where (d) => d >= 0ms`), verified independently by the validator; `$schedule` emits no runtime `RangeError` delay guard. `retry(job, { schedule: policy })` preserves job channels. | effect-4-gap-audit, [check_refinements.ts](../src/core/check_refinements.ts), [validate/refinements.ts](../src/core/validate/refinements.ts), [tests/wave4a_soundness_test.ts](../tests/wave4a_soundness_test.ts) |
| Source Layers | `layer(Service, body)` accepts a direct service method record or an implicitly suspended acquisition block/expression returning that record without a `() ~>` thunk, and checks exact method shape and acquisition channels (excluding `Scope` from the resulting `Layer` because Effect's `Layer.effect` supplies and closes the layer acquisition scope). The final record takes the method shapes of the service, so method parameters need no annotations. Method implementations may capture upstream services (lifted into the resulting `Layer` requirements via `Effect.context`/`Effect.provideContext`), may not require `Scope` or self-provided methods (`type-mismatch/010`), and checked `readonly`/`idempotent` port methods reject incompatible upstream capabilities (`requirement-contract/003`). `mergeLayers(a, b, ...)` merges 2 or more disjoint layers (`mergeLayers(a, b)` or N-ary); overlapping services are a type error. The host entry supplies a layer to a job with `Effect.provide`, and to another layer with `Layer.provide` or `Layer.provideMerge`. Source has no supplying form: a call of `provide` gives `unknown-name/005`. | [check_builtins/layer.ts](../src/core/check_builtins/layer.ts), [validate/families/layer.ts](../src/core/validate/families/layer.ts), [emit/families/layer.ts](../src/core/emit/families/layer.ts), [tests/axiomatic_architecture_test.ts](../tests/axiomatic_architecture_test.ts), [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| Layer merge grouping | A flat `mergeLayers(a, b, c)` groups the operands from the left, as in `mergeLayers(mergeLayers(a, b), c)`. Use the flat form for independent layers with this grouping. Right nesting can change the order of interruption and release after an acquisition failure. Keep an explicit group when cleanup depends on it. A merge keeps each acquisition requirement, even if another operand provides its service. | 2026-12-07-one-way-language-design, OW6 |
| Broken declarations | Checked for side tables; their body diagnostics are suppressed until the syntax is fixed | [check_project.ts](../src/core/check_project.ts) |
| Effect type order | Sorted identity order everywhere, including the hover text of `hoverAt` in `src/core/typescript.ts` | [types.ts](../src/core/types.ts) |

### Architecture rules and design matrix

`effektive.json` accepts an optional top-level `nominalBrands: true` flag and an optional `architecture` array of rules. A rule has the shape `{ from, pure?, allowServices?, forbidServices?, forbidScope?, forbidClock?, forbidRandom?, forbidDeclassify?, writtenContracts?, forbidRedundantGuards?, forbidUnknownInput?, forbidSchemaDecode?, checkedExports?, readonlyServices?, requireSafeIntArithmetic? }`.

Every matching rule applies. A rule checks the exported declarations in the matching modules. The keys `requireSafeIntArithmetic`, `forbidRedundantGuards`, and `checkedExports` have their own scope, which the table gives.

| Key | What it refuses or changes | Code |
| --- | --- | --- |
| `nominalBrands: true` (top level) | Emits zero-cost phantom `unique symbol` TypeScript brands via `$nominal` on unsealed untagged data-only nominal types, and preserves `.make`. So TypeScript callers cannot swap distinct newtypes like `UserId` and `OrderId`. The default `false` keeps cast-free erased output. | none |
| `from` | A glob over module names that selects the modules of the rule. | none |
| `pure: true` | Refuses an exported declaration that performs effects, fails, or requires services. | `requirement-contract/004` |
| `allowServices` | Refuses a required service that no pattern in the list allows. | `requirement-contract/004` |
| `forbidServices` | Refuses a required service that a pattern in the list matches. | `requirement-contract/004` |
| `forbidScope: true` | Refuses an exported declaration that requires `Scope`. | `requirement-contract/004` |
| `forbidClock: true` | Refuses a use of the runtime `Clock`. Tracks it transitively across modules. | `requirement-contract/004` |
| `forbidRandom: true` | Refuses a use of the runtime `Random`. Tracks it transitively across modules. | `requirement-contract/004` |
| `forbidDeclassify: true` | Refuses `declassify`. Tracks it transitively across modules. | `requirement-contract/004` |
| `forbidSchemaDecode: true` | Refuses `schemaDecode`. Tracks it transitively across modules. | `requirement-contract/004` |
| `forbidUnknownInput: true` | Refuses an exported function that accepts `unknown`, directly or nested in data positions. | `requirement-contract/004` |
| `writtenContracts: true` | Requires each exported function in a matching module to write its `fails` clause. | `requirement-contract/004` |
| `readonlyServices: true` | Refuses an exported declaration that requires a service method without the `readonly` marker. | `requirement-contract/004` |
| `forbidRedundantGuards: true` | Checks `if` branch guards. Refuses a guard that the refined types and facts in scope already prove or contradict. | `refinement/001` |
| `requireSafeIntArithmetic: true` | Checks all declarations. Reports each integer `+`, `-`, or `*` that the compiler cannot prove safe. | `refinement/002` |
| `checkedExports: true` | Adds checked entry validation (`errors: "all"`, `onExcessProperty: "error"`, `$freeze`) to parameters of exported effectful (`~>`) functions. It applies to each explicitly-annotated, schema-derivable, non-foreign-sealed parameter. | none |

`now`, `sleep`, `timeout`, and a `retry` with a `schedule` use the runtime `Clock`. A `retry` with only `times` or `while` never waits, so it does not.

Service patterns use `"*"` or `"<module-glob>#<service-or-*>"`. A pattern that names a method, such as `"m#Store.save"`, is a configuration error.

The `readonlyServices` rule ignores `Scope`. It trusts the `readonly` marker: the compiler does not verify that a host adapter only reads.

For `requireSafeIntArithmetic`, unary minus is outside the rule. The proof needs bounds on the operands, so `n + 0` and `n * 1` also need bounds.

The reports of `pure`, `allowServices`, `forbidServices`, `forbidScope`, and `readonlyServices` on a function add `contractOrigins` related locations. The `Clock`, `Random`, `declassify`, and `schemaDecode` rules mark the source locations of each use.

`schemaDecode(s, input, { errors: "all" })` and checked entry validation collect all schema issues in one pass. In a `where` declaration, `where (x) => ... "message"` sets the error text of the emitted `Schema.makeFilter`. An empty message gives `declaration/018`.

`analyzeArchitectureMatrix` and `effektive check --matrix` classify exported FR × DP dependencies as `uncoupled`, `decoupled`, or `coupled`. A functional requirement (FR) is one exported function. A design parameter (DP) is one required service or `Scope`. The matrix uses replayability and ambient columns (`R`/`I`/`W`/`S`/`C`/`N`/`D`).

### Safe retries

The markers of a `service` method are promises of its implementation. The checker does not verify a host adapter. For a source `layer`, it verifies the rules in "Marked methods of a source layer". `readonly` promises that a call has no observable effect. `idempotent` promises law R: a call that fails with an error that `retry` repeats, followed by a successful call with equal arguments, has the effect of one successful call. It does not promise that two successful calls have the effect of one call. A method without a marker is not safe to repeat.

`retry` refuses three kinds of job with `requirement-contract/003`. The report shows the related source locations.

The first kind requires a method without a marker, or an unscoped `Scope` (`forkScoped` outside `scoped(...)`). This rule also reads the `while` callback.

The second kind writes an outer `Ref` with `setRef` or `updateRef`. An outer `Ref` is a `Ref` that `makeRef` did not create inside the job. This rule also reads the `while` callback. `getRef`, `log`, `now`, `random`, `randomInt`, `sleep`, `timeout`, and a write to a `Ref` of the job stay legal.

The third kind can fail after an `idempotent` call succeeds, because the next attempt runs that call again. The repair is one `retry` for each call. The checker reads the job in evaluation order:

| Code in the job | Rule |
| --- | --- |
| Loop, concurrent `all`, or forked child | Refused when it holds both such a call and a failure. |
| `try` | Legal when it handles each later failure. |
| `finally` | Refused when the block makes such a call after a failure. A block that makes the call only when the outcome is `Success` is legal. |
| `timeout` | Refused when the limit can pass after a call succeeds, because a later operation can wait. One call as the last operation is legal, because the limit cannot pass after its success. |
| `using` | The acquisition and the release do not count as such calls, because the release returns the resource. The checker cannot tell a resource from another write, so write no business data there. The body of the block counts. |

The third rule does not read the `while` callback of the same `retry`. Law R needs equal arguments, and the checker does not compare the arguments of two attempts.

### Safe races and concurrent jobs

`race(jobs)` cancels each job that loses. So each job can call only `readonly` methods. It cannot require an unscoped `Scope` or write an outer `Ref`. Law R does not cover a cancelled call beside a successful call, so `idempotent` is not sufficient. The report is `requirement-contract/003`.

`all`, `map`, and `filterMap` with a `concurrency` other than `1` refuse `setRef` on an outer `Ref` (`requirement-contract/003`). Two jobs can read the same old value, and then one write is lost. Use `updateRef`, which is atomic, or create the `Ref` inside the job. `map` has this rule for arrays and for a `Stream`.

### Marked methods of a source layer

`retry` and `race` trust the marker of a method. So the checker verifies the marked methods of a source `layer` and reports `requirement-contract/003`.

A `readonly` method can call only `readonly` methods and cannot write a captured `Ref`. An `idempotent` method can call only `readonly` and `idempotent` methods. It cannot fail after an `idempotent` call succeeds, because a `retry` of the method then runs that call again. The table in "Safe retries" applies to its body. The repair is to do the work that can fail first, or to handle the failure.

These rules do not read a `timeout` around a call of the method. The limit can pass after a write in the method succeeds, and then a `retry` around the `timeout` repeats that write.

### How the checker finds a write

The rules for `retry`, `race`, concurrent jobs, and `layer` methods follow a name to the code that it holds. The name can be a function, a stored `defer` value, a field of a literal record, or an imported function. The rules also read the callbacks of a stream and of a sink when the stream runs. They ignore parentheses. A function or a job that never runs has no effect on the result.

A function or an `Effect` value from a parameter, a call result, or a data structure has only the effects of its type. The type does not show a `Ref` write or a failure after a success, so the rules accept such a job. A `Ref` from a call result counts as outer.

The checker reads the source ([code_runs.ts](../src/core/code_runs.ts), [replay_rules.ts](../src/core/replay_rules.ts)). The validator reads the IR with separate code and reports `validation/003` ([validate/replay.ts](../src/core/validate/replay.ts)). In the IR, an imported function has only the effects of its type. The markers entered the IR in version 11 (`MethodDecl.replayability`) and do not change the emitted TypeScript. The tables of accepted and refused programs are in [tests/replay_rules_test.ts](../tests/replay_rules_test.ts) and [tests/retry_safety_test.ts](../tests/retry_safety_test.ts).

## Modules and exports

### Projects and names

| Rule | Choice | Evidence |
| --- | --- | --- |
| Namespace | One namespace per module for types, errors, services, constants, and imports | [resolve.ts](../src/core/resolve.ts) |
| Service import | `import { Users } from "./users-service.eff"` binds an exported service, as it binds a type, an error, or a value. An import names a thing and grants nothing: the `with` clause of each export grants the service methods. A retired header `imports Users from "./users-service.eff"` gives `syntax/021`, and its fix writes `import { Users }`. A missing path, a missing export, or a path that does not end in `.eff` is a diagnostic | [parse.ts](../src/core/parse.ts), [resolve.ts](../src/core/resolve.ts), [project.ts](../src/core/project.ts) |
| Export service clause | An exported function states its active requirements in `with`. This includes local service methods and `Scope` that the function needs from its caller. An omitted clause means an empty set. A missing entry gives `requirement-contract/001`. Deferred inputs and results keep their own requirements. Architecture rules also inspect requirements in produced values and track values transferred from inputs. A local or private function infers its omitted clause. | [check_expr.ts](../src/core/check_expr.ts), [requirement_provenance.ts](../src/core/requirement_provenance.ts), [service_imports_test.ts](../tests/service_imports_test.ts) |
| Written requirement lists | Write qualified methods such as `Store.read` in `with` and in type requirement slots. `Scope` names the reserved capability. `never` writes an empty set. A bare service gives `requirement-contract/005`. The Layer provision slot takes whole services. | [resolve.ts](../src/core/resolve.ts), [editor_actions.ts](../src/core/editor_actions.ts) |
| Prelude names | Neither modules nor locals may declare them, except the names that the `PRELUDE` table in `src/core/resolve.ts` marks `shadowable`. An existing binding with such a name shadows the builtin. `run` is one of them. Modules also may not declare builtin type names. `Effect<...>` is parsed as a type application without reserving `Effect` as a value name | 2026-10-16-phase-a |
| Builtins that require direct calls | The `noPipeline` check gives `type-mismatch/010` for a pipeline stage. The `PRELUDE` table in `src/core/resolve.ts` marks each builtin `shadowable` or not. A source binding can shadow a shadowable builtin. The builtins `retry`, `timeout`, `uninterruptible`, `repeat`, `defer`, `layer`, `mergeLayers`, `takeSink`, `transduceStream`, `race`, `makeRef`, `getRef`, `setRef`, `updateRef`, `unfold`, `sinkForEach`, `bufferStream`, `now`, `log`, `random`, `randomInt`, `sleep`, and all 16 `schema*` builtins (constructors, combinators, and runners `schemaDecode`, `schemaEncode`, `schemaMake`) are call-only (`noPipeline`). `None` is a value, not a call. `runStream` is call-only and not shadowable (`declaration/002`) | [resolve.ts](../src/core/resolve.ts), [check_expr.ts](../src/core/check_expr.ts) |
| Ordinary function pipeline stages | If an ordinary function stage passes the call checks, the compiler marks the stage name with `type-mismatch/015`. The message is "write a direct call for this function stage". This rule covers imported functions, module constants, local functions, and callback parameters. It also covers a shadowable builtin name when resolution selects an ordinary function. Replace `x \|> f(a)` with `f(x, a)`. If this rewrite changes evaluation order, bind `x` at the pipeline position before the call. Add an explicit refined type if inference widens the binding | [check_expr.ts](../src/core/check_expr.ts), [tests/e2e/cli_slow_test.ts](../tests/e2e/cli_slow_test.ts) |
| Qualified service pipeline stages | If a stage resolves to a service method and passes the call checks, the compiler marks the stage name with `type-mismatch/015`. The message is "write a direct call for this service stage". This rule retires bare stages and stages with arguments. Invalid or unresolved stages keep their existing diagnostics. Replace `x \|> Service.method(a)` with a source binding at that position, such as `const value = x`, followed by `Service.method(value, a)`. Keep the binding in the same branch or job. An inline call can look up a missing host service before it evaluates `x`, which can reorder defects. Add an explicit refined type if inference widens the binding. | [check_expr.ts](../src/core/check_expr.ts), [tests/e2e/cli_slow_test.ts](../tests/e2e/cli_slow_test.ts) |
| Identity constructor pipeline stages | If an identity constructor stage passes the call checks, the compiler marks the stage name with `type-mismatch/015`. The message is "write a direct call for this constructor stage". Replace `x \|> Target` with `Target(x)`. To preserve the operand's original type context, bind `x` at that position before the call. Add an explicit refinement type if inference widens the binding. | [check_expr.ts](../src/core/check_expr.ts), [CLI scenario](../fixtures/e2e/cli/identity-constructor-migration/receipt.json) |
| Retired builtin stages | `Some`, `div`, `trunc`, `floor`, `round`, `ceil`, `text`, `len`, `at`, `sort`, `retrySchedule`, `map`, `filter`, `fold`, `fail`, `all`, `run`, `scoped`, and `forkScoped` require direct calls. If the stage passes the call checks, the compiler reports `type-mismatch/015` at the builtin name. Pass the pipeline input as the first argument. Use a local binding to keep the original evaluation point or type context when necessary. Add an explicit type if a binding would lose checked input evidence. | [resolve.ts](../src/core/resolve.ts), [CLI scenario](../fixtures/e2e/cli/emit-eval-order/receipt.json) |
| Target names | Neither modules nor locals may declare `undefined`, `Number`, `RangeError`, `SchemaError`, `SchemaIssue`, `TimeoutError`, `Scope`, `Defect`, `ReadonlyArray`, `Math`, `Error`, `String`, `globalThis`, `TypeError`, `BigInt`, `any`, `bigint`, `object`, `symbol`, `as`, `infer`, `keyof`, `readonly`, or `unique` (`declaration/002`), because the generated TypeScript or reserved Effect contract names need them. Fields and service methods may use them. Decision D20 of 2026-10-17 lists eight of them. The set gained `Math`, `Error`, `String`, `globalThis`, `TypeError`, and `BigInt` on 2026-11-02, `as`, `infer`, `keyof`, `readonly`, and `unique` on 2026-11-23, and `Scope` on 2026-12-03; `src/core/resolve.ts` holds the current list | [architecture.md](architecture.md), [resolve.ts](../src/core/resolve.ts) |
| Shared scopes | A block after a parameter list, pattern, or handler shares its scope, so a redeclaration is `declaration/001` | [resolve.ts](../src/core/resolve.ts) |
| Early outer use | A block that uses an outer name and later binds the same name is `declaration/004` | [resolve.ts](../src/core/resolve.ts) |
| Own initializer | A local `const x = x` is `unknown-name/001`. A module-level `const x = x` is an initialization cycle, `module/004` | [resolve.ts](../src/core/resolve.ts), [check_project.ts](../src/core/check_project.ts) |
| Module paths | Only letters, digits, `_`, `.`, `-`, and `/` | [project.ts](../src/core/project.ts) |

The canonical Users consumer imports `Users` and lists methods in `with` clauses. `getUser` needs
`Users.find`. `rename` needs `Users.find | Users.save`. `displayName` needs
`Users.find`, and `activeNames` needs `Users.all`.

The following two modules forward an input computation inside a record.
The consumer lists only `Allowed.publish`. The input already carries `Users.read`.

```eff
// services.eff
export type Int = int
export service Users { read(): Int }
export service Allowed {
  publish(input: { job: Effect<Int, never, Users.read> }): void
}
```

```eff
// main.eff
import { Allowed, Int, Users } from "./services.eff"
export const forward = (
  input: { job: Effect<Int, never, Users.read> }
): void with Allowed.publish ~> Allowed.publish({ job: input.job })
```

Replacing `input.job` with `defer(Users.read())` creates a local computation.
The ordinary check accepts both versions. An `architecture` rule counts `Users.read` as a requirement of `forward` only in the `defer` version.
A local computation retains a requirement even when an input names the same capability.

## Effects and contracts

### Collections and traversal

| Rule | Choice | Evidence |
| --- | --- | --- |
| Collection literals | Brackets write a list. `[1, 2]` infers an array. An expected tuple type checks each position and the length. `[]` needs an expected array or tuple type. A heterogeneous list without context gives `type-mismatch/012`. The parser accepts trailing commas | 2026-10-17-spec-amendment-collections |
| Choosing a collection | Use an array for an eager sequence with one element type. Use a tuple when positions and length define the contract. Use a Stream when production follows demand. | 2026-12-07-one-way-language-design, OW8 |
| Unified `map` | `map(itemsOrStream, callback, options?)` handles arrays (pure or effectful, with optional `{ concurrency: N }` or `{ concurrency: "unbounded" }`) and `Stream` values (pure `Stream.map` when pure and unconfigured, or concurrent `Stream.mapEffect` with optional `{ concurrency }`). `traverse` and `mapEffect` are removed from the prelude | [collections.ts](../src/core/check_builtins/collections.ts), [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| Concurrent `map` | With `{ concurrency: N }` (positive safe integer `N`) or `{ concurrency: "unbounded" }`, `map` runs callbacks concurrently, preserves input order, interrupts active siblings on typed failure, and awaits scoped finalizers before surfacing failure or interruption. Calling `map` on an array with `options` runs in effect execution mode even when the callback is pure | [collections.ts](../src/core/check_builtins/collections.ts), 2026-10-17-bounded-traversal-design |
| Choosing a work schedule | Use a block for ordered steps, `all` for independent jobs, and `map` for the same operation on each element. | 2026-12-07-one-way-language-design, OW8 |
| Migration of traversal stages | Keep the collection at its original evaluation point. An inline call can read an array before the Effect runs. Bind the array inside the Effect when the old stage read it there. For Stream `map` inside `runStream`, keep any local binding inside the Stream argument. Use an inline call if an effectful binding would lose a guard proof and the inline call preserves evaluation order. | 2026-12-07-one-way-language-design, OW3, [CLI receipt](../fixtures/e2e/cli/emit-eval-order/receipt.json) |
| Effectful callbacks | `map`, `filter`, and `fold` take a pure or effectful callback in a direct call. With a pure callback (and no concurrency options for `map`), the call is pure and compiles to the array method. With an effectful callback, the call has effect mode and takes the failures and requirements of the callback. Sequential callbacks run one after another, left to right, and the first typed failure stops the call. The results are `B[]` for `map`, `A[]` for `filter`, and the accumulator type for `fold`. `filter` and `fold` take no concurrency options. An exported function must declare the failures and requirements of an effectful callback. The checker reports `execution-mode/001` for an impure callback of `sort`, `retrySchedule`, or `schemaRecursive` | 2026-10-17-spec-amendment-collections, [check_expr.ts](../src/core/check_expr.ts) |
| Choosing traversal | Use `map` to transform elements, `filter` to select elements, and `fold` to reduce a collection to one value. Combining operations in a fold can change which effects run before a failure. | 2026-12-07-one-way-language-design, OW8 |

### Effect values

| Rule | Choice | Evidence |
| --- | --- | --- |
| `Effect<A, E, R>` | An Effect value stores a computation. `A` is the result type, `E` the typed failures, and `R` the service method requirements. An empty channel may be omitted or written as `never` | 2026-10-17-effect-value-design |
| Choosing a direct call or `run` | Call an effectful function directly to run it at the call site. Use `defer(expr)` to make an `Effect` value for later execution. Use `run(value)` to execute an `Effect` value from a binding, parameter, or return value. | 2026-12-07-one-way-language-design, OW6 |
| `defer` | `defer(expr)` builds an `Effect<A, E, R>` and postpones evaluation of `expr`. Construction is pure with empty active sets. Each run evaluates `expr` again with result type `A`, failures `E`, and requirements `R`. When a binding evaluates an argument before `defer`, each run uses the captured value. | [check_builtins/effect.ts](../src/core/check_builtins/effect.ts), [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| `run` | `run(value)` evaluates `value` first and then executes the `Effect` it receives. Both steps contribute failures and requirements to the caller's contract. The call has effect mode even when both sets are empty. A source binding named `run` shadows the prelude operation. | 2026-10-17-effect-value-design |
| `all` | `all(effects, options?)` runs a tuple, a record, or an array of `Effect` values or implicitly suspended non-`Effect` expressions. The result keeps the shape of the input. The failures and requirements of the items join the contract. The optional literal concurrency record accepts a positive safe integer or `"unbounded"`. A heterogeneous bracket literal needs a contextual tuple type, such as a typed binding | effect-4-gap-audit, draft 0.5, [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| Core 1 value forms | Core 1 also has `Ref<A>` state, direct `race` over an array, `Schema<D,E,RD,RE,M>` values, `RetrySchedule<E>`, and source-defined `Layer<Services,E,R>` values. General Effect operators, general stream operators, and ecosystem packages still need host adapters | effect-4-gap-audit, coverage map |

## Collections

The rules for collection literals and the callbacks of `map`, `filter`, and `fold` are in the section on effects and contracts, under "Collections and traversal".

## Scopes and resources

### Scoped child fibers

| Rule | Choice | Evidence |
| --- | --- | --- |
| forkScoped | `forkScoped(job)` starts an `Effect` value or implicitly suspended expression in the current scope. It returns `void` in source and gives no child handle. The runtime registers child interruption with that scope. | 2026-10-18-scope-ownership-contract, [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| forkScoped job channels | The job of `forkScoped` must have no typed failures. The checker rejects a job with typed failures. `forkScoped` returns no join handle and no child-result channel. | 2026-10-18-scope-ownership-contract |
| scoped | `scoped(job)` runs an `Effect` value or implicitly suspended expression in a local scope and closes that scope after the job completes. | 2026-10-18-scope-ownership-contract, [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| Child lifetime | A child that `forkScoped` starts can outlive its spawning fiber. It lives until its scope closes. | 2026-10-18-scope-ownership-contract |
| Reserved Scope requirement | A job can have the reserved requirement `cap:effect/Scope`, written `Scope` in `with` clauses and `Effect`/`Stream`/`Sink`/`Layer` requirement clauses (`provides Scope` stays invalid). The program discharges it through `scoped` (and `layer` acquisition discharges it via `Layer.effect`). (`using` brackets its resource via `Effect.acquireUseRelease` without introducing `Scope`, but does not discharge a `Scope` required inside its clauses.) | 2026-10-18-scope-ownership-contract, [resolve.ts](../src/core/resolve.ts), [check_builtins/scope.ts](../src/core/check_builtins/scope.ts), [check_builtins/layer.ts](../src/core/check_builtins/layer.ts) |

### using

| Rule | Choice | Evidence |
| --- | --- | --- |
| Signature | `using (r = acquire) { use } finally { release }` composes a scoped resource through three clauses. The acquire clause takes no arguments. The use and release clauses each see the acquired handle `r`. | 2026-10-17-scoped-resource-design |
| Handle kinds | Acquisition returns an operation record. An operation record has only required function fields. Each field has data-only parameters and a data-only result. An operation cannot require `Scope`, because a child that it starts with `forkScoped` can use the resource after the release. A child that the use block starts stays legal, because it cannot capture the handle. The checker does not find a child of the acquire clause that uses the resource. | 2026-10-17-scoped-resource-design, effect-4-gap-audit, 2026-10-17 update |
| Operation record use | The program may use an operation record only as the direct receiver of a field call, such as `file.read()`. It cannot read a field as a value. The call must be directly in the use or the release block: a call inside a function, a nested `using`, or a suspended job such as `retry`, `timeout`, or `all` gives `type-mismatch/010`. Put the `retry` or the `timeout` around the full `using` expression. | 2026-10-17-scoped-resource-design |
| Handle escape | The checker rejects a handle that is returned, assigned, put in a record or array, captured by another closure, or passed as an argument outside the permitted forms. | 2026-10-17-scoped-resource-design |
| Data-only results | The use result and every operation result must be data only. Data only means no function, Effect, Layer, `unknown`, nested operation record, Stream, Sink, RetrySchedule, Ref, Schema, or scope, also inside records, arrays, tuples, options, unions, errors, data types, and brands. The release result must be `void`. | 2026-10-17-scoped-resource-design, [types.ts](../src/core/types.ts) |
| Release timing | The generated Effect runs release after success, typed failure, defect, or interruption. | 2026-10-17-scoped-resource-design |
| Release outcome | `using (r = acquire()) { ... } finally (outcome) { ... }` binds the outcome of the use block as a second name. The binding follows the outcome rules below. Without the binding the release sees only the handle. | 2026-10-27-effect-surface |
| using channels | The result forces effect mode. Failures and requirements are the union of the acquire, use, and release invocation failures and requirements (including any `Scope` required inside those clauses; `using` itself introduces no `Scope`). A release failure keeps its own typed channel. The backend uses `Effect.acquireUseRelease`. | 2026-10-17-scoped-resource-design, [check_builtins/scope.ts](../src/core/check_builtins/scope.ts) |

## Streams and sinks

### Stream construction and demand

| Rule | Choice | Evidence |
| --- | --- | --- |
| Stream type | `Stream<A, E, R>` holds a deferred producer. Omitted `E` and `R` default to `never`. | 2026-10-17-stream-design, [type_lower.ts](../src/core/type_lower.ts) |
| Deferred production | Construction of a Stream does not run production. Production starts at consumption. | 2026-10-17-stream-design |
| unfold | `unfold(seed, callback)` creates a pull stream. The inline callback returns an Option of a pair of element and next state. | 2026-10-17-stream-design |
| `map` on a `Stream` without options | Calling `map(stream, callback)` with a pure callback (empty failure and requirement sets) and no options record compiles to the pure `Stream.map`. The result element type may differ from the source element type. `map` combines the source and callback deferred channels. | [collections.ts](../src/core/check_builtins/collections.ts), [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| `map` on a `Stream` concurrency | `map(stream, callback, options?)` accepts `{ concurrency: N }` with a positive safe integer literal `N`, or `{ concurrency: "unbounded" }`. A dynamic bound gives `type-mismatch/010`. Any `concurrency` option or effectful callback emits `Stream.mapEffect`. Output order stays the input order. | [collections.ts](../src/core/check_builtins/collections.ts), draft 0.28 |
| bufferStream | `bufferStream(stream, { capacity: N })` adds suspending backpressure. The emitter passes `strategy: "suspend"`. N is a positive safe integer literal; a dynamic capacity gives `type-mismatch/010`. | effect-4-gap-audit, 2026-10-17 update on `bufferStream`, [emit/expr.ts](../src/core/emit/expr.ts) |

### Error handling and retry

| Rule | Choice | Evidence |
| --- | --- | --- |
| Suspended job expressions | Write the job expression directly in `retry`, `repeat`, `timeout`, or `uninterruptible`. Each call suspends that expression. To execute a stored `Effect` in these calls, use `run(job)` as the operand. When the operand is a bare `Effect` value, the suspended expression returns that value. | 2026-12-07-one-way-language-design, OW6 |
| `Effect` values as arguments | `all`, `race`, `scoped`, and `forkScoped` accept a compatible `Effect` value directly in a job position. Ordinary function calls evaluate their arguments before the call. A parameter of type `Effect` requires an `Effect` value. Use `defer(expr)` to supply a computation to that parameter. | [Effect values](#effect-values), [Scopes and resources](#scopes-and-resources) |
| Factory timing | An `Effect` factory is a function that returns an `Effect` value. The time limit in `timeout(run(makeJob()), limit)` covers both the factory and the returned job. If the caller binds the result of `makeJob()` first, the factory runs before the timeout starts. A factory inside a `retry` job must meet the replay rules. To prepare the job once, bind the factory result before `retry`. In `repeat(run(makeJob()), options)`, every job run calls the factory. | 2026-12-07-one-way-language-design, OW6 |
| timeout | `timeout(job, durationMs)` suspends its expression operand directly (no `() ~>` thunk) and takes a `Duration`, for example `5s`. It runs the job with a time limit and has the job result type. Its failures are the job failures plus the reserved error `TimeoutError`. Its requirements are those of the job. Direct call syntax only (`type-mismatch/010` on pipeline). When the limit passes, the runtime interrupts the job, completes its finalizers, then raises `TimeoutError`. | 2026-10-27-effect-surface, [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| uninterruptible | `uninterruptible(job)` suspends its expression operand directly (no `() ~>` thunk) and keeps the job result type, failures and requirements. Direct call syntax only (`type-mismatch/010` on pipeline). An interruption request, such as a `timeout` limit or a `race` loser, waits until the job ends. The job then completes and the interrupter discards its result. | 2026-10-27-effect-surface, [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| repeat | `repeat(job)` suspends its expression operand directly (no `() ~>` thunk) and runs it again after each success, without end. Its result type is `never`. Its failures and requirements are those of the job. It ends only by a typed failure, a defect or an interruption, so a caller stops it with `race`, `timeout` or a fiber. Direct call syntax only (`type-mismatch/010` on pipeline). | 2026-10-27-effect-surface, [documented_defaults_test.ts](../tests/documented_defaults_test.ts) |
| repeat options | `repeat(job, options)` takes a literal record with at least one of `times` and `while`, with the diagnostics of `retry`. A `schedule` or retired `until` key gives `type-mismatch/010`. `while` takes one parameter of the job success type and returns `boolean`. A `true` result permits repetition within the count limit. The callback can be effectful. Its failures and requirements join the call. `times` is a nonnegative safe integer literal and counts the repetitions after the first run. The call returns the last success value. A typed failure stops repetition and propagates. | 2026-10-27-effect-surface |
| Choosing `repeat` or a block | Use `repeat` to run the same job again. For one run without a predicate, call an effectful function directly. Use a block for distinct steps. Pass the block to `repeat` to run the full sequence again. A call to `repeat` is effectful even when its job is pure. | 2026-12-07-one-way-language-design, OW6 |
| Repeat predicate order | When both options are present, `repeat` checks `while` before the count limit. After a successful job, an effectful `while` callback can fail even with `times: 0`. | 2026-12-07-one-way-language-design, OW6 |
| now | `now()` takes no argument and returns an `Instant`, the current time in milliseconds. It has effect mode, no failures and no requirements. It reads the `Clock` of the runtime, so `TestClock` controls it. `now` is shadowable. It lowers to the IR kind `now` and emits `Clock.currentTimeMillis`. | 2026-10-27-second-effect-selection |
| log | `log(message)` and `log(message, options)` take a string message (a `string` or a string identity) and return `void`. `log` has effect mode. The evaluated arguments supply the failures and requirements. `options` is a literal record with the optional keys `level` and `fields`. `level` is one of the string literals `"trace"`, `"debug"`, `"info"`, `"warn"`, `"error"` and `"fatal"`, and the default is `"info"`. `fields` is a record literal whose values are data (the `value` data rule). The runtime evaluates the message before the fields and evaluates the fields in source order. A non-literal or unknown level, an unknown key, a repeated key, an empty options record and a non-data field are `type-mismatch/010`. A non-string message gives a type mismatch. The pipeline form is rejected. The host alone sets the minimum level (`References.MinimumLogLevel`) and the logger. The runtime checks the minimum level after argument evaluation. `log` is shadowable. The compiler lowers the call to the IR kind `log`. The emitter supplies the selected level to `Effect.logWithLevel` and wraps the entry in `Effect.annotateLogs(entry, fields)` when fields are present. | 2026-10-27-second-effect-selection |
| Choosing log options | Use `log(message)` for the default `info` level. For structured fields at `info`, use `log(message, { fields: { orderId: id } })`. Set `level` for another severity. If the call has an options record, supply `level`, `fields`, or both. | 2026-12-07-one-way-language-design, OW6 |
| random | `random()` takes no argument and returns a `number` in [0, 1). It has effect mode, no failures and no requirements. It reads the `Random` reference of the runtime, so `Random.withSeed` makes it deterministic. `random` is shadowable. It lowers to the IR kind `random` and emits `Random.next`. | 2026-10-27-second-effect-selection |
| randomInt | `randomInt(min, max)` takes two `int` values and returns an `int` with `min <= n < max`. It has effect mode, no failures and no requirements. `randomInt` is shadowable. It requires a compile-time refinement proof that `min < max` (`type:effect/OrderedBounds`, `type-mismatch/013` otherwise), verified independently by the validator. It lowers to the IR kind `random-int` and emits guardless `Random.nextIntBetween(min, max, { halfOpen: true })`. | 2026-10-27-second-effect-selection, [tests/builtin_refinements_validation_test.ts](../tests/builtin_refinements_validation_test.ts) |
| sleep | `sleep(durationMs)` takes a `Duration`, waits, and returns `void`. It has effect mode, no failures and no requirements. | 2026-10-27-effect-surface |
| Non-negative duration | `timeout(job, durationMs)`, `sleep(durationMs)`, and `retrySchedule(step)` require a compile-time refinement proof that every delay satisfies `d >= 0ms` (`type:effect/NonNegDuration`, `type-mismatch/013` otherwise), verified independently by the validator, and emit guardless `Effect.timeout`, `Effect.sleep`, and `$schedule` with no runtime `RangeError` delay check. | 2026-10-27-effect-surface, [tests/builtin_refinements_validation_test.ts](../tests/builtin_refinements_validation_test.ts), [tests/wave4a_soundness_test.ts](../tests/wave4a_soundness_test.ts) |
| TimeoutError | `TimeoutError` is a reserved error that maps to `Cause.TimeoutError`. Source can name it in `fails` clauses and `catch` arms. Source cannot construct it. | 2026-10-27-effect-surface |

### Terminal consumers

| Rule | Choice | Evidence |
| --- | --- | --- |
| sinkForEach | `sinkForEach(callback)` takes an inline one-parameter arrow. A callback that is not an inline arrow gives `type-mismatch/010`. An input without a type annotation takes the stream element type when the call is the whole sink argument of `runStream` or `transduceStream`. Elsewhere, the input remains `unknown` unless its body supplies a concrete requirement. A later incompatible stream application gives `type-mismatch/003`. The callback result must be `void`. The result is `Sink<I, void, E, R>` with the callback channels and no leftover. Direct calls to `unfold` also use inline arrows. Default sequential pull demand has no prefetch; each sink completion permits the next pull. | 2026-10-17-stream-design |
| runStream signature | `runStream(source: Stream<A,E1,R1>, sink: Sink<I,O,E2,R2,L>): O`. The checker requires `A` assignable to `I`. It imposes no leftover and input compatibility constraint. | 2026-10-18-sink-leftover-contract |
| runStream execution | `runStream` performs one sink run, discards leftover values, and closes the producer without running its remaining continuation. It exposes no resumable stream or continuation handle. | 2026-10-18-sink-leftover-contract |
| runStream channels | `runStream` activates both deferred channel sets together with the construction effects. It always runs in effect mode. Leftovers add a value type, not a failure or requirement. | 2026-10-18-sink-leftover-contract |

### Sinks and leftovers

| Rule | Choice | Evidence |
| --- | --- | --- |
| Sink type | `Sink<Input, Output, Errors = never, Requirements = never, Leftover = never>`. The leftover type is the fifth argument. All existing argument positions and defaults keep their meaning. | 2026-10-18-sink-leftover-contract |
| Sink annotation | `Sink<Int, Int[]>` means no leftovers and cannot annotate a constructor that produces leftovers. To write a fifth argument, write both channel placeholders explicitly. | 2026-10-18-sink-leftover-contract |
| Sink aliases | Sink aliases are runtime-only and have no derived Schema. | 2026-10-18-sink-leftover-contract |
| Sink variance | Sink compatibility is contravariant in input. It is covariant in output, failures, requirements, and leftovers. A no-leftover sink fits a type that permits leftovers. The reverse is invalid. | 2026-10-18-sink-leftover-contract |
| Sink target mapping | Source `Sink<I,O,E,R,L>` maps to target `Sink.Sink<O,I,L,E,R>`. Host assertions must preserve all five positions. | 2026-10-18-sink-leftover-contract |
| Sink value restrictions | Sink values keep the existing value transport restrictions. Returning or storing a Sink does not authorize capture of a resource handle. | 2026-10-18-sink-leftover-contract |
| takeSink signature | `takeSink(count): Sink<I, I[], never, never, I>`. It is a builtin rule, not a user-defined generic function. It collects `count` elements per run. It is pure with empty active channels. | 2026-10-18-sink-leftover-contract |
| takeSink count | `count` must be a positive safe integer literal. The checker rejects zero, negative, fractional, dynamic, and non-finite counts. The source adds no runtime count error. | 2026-10-18-sink-leftover-contract |
| takeSink input type | The input type `I` comes from an expected Sink type: a binding annotation, a function result, or a parameter position. An inline `transduceStream` or `runStream` call also supplies its source element type as an input hint. | 2026-10-18-sink-leftover-contract, [check_expr.ts](../src/core/check_expr.ts) |
| takeSink without context | An uncontextualized `const pairs = takeSink(2)` needs a type annotation. The source has no explicit generic call syntax. | 2026-10-18-sink-leftover-contract |
| takeSink independent sink | The input hint does not force an independently typed sink to have exactly that input or an array output. | 2026-10-18-sink-leftover-contract |
| takeSink run state | `takeSink` allocates a fresh array for each sink invocation. Runs do not share a partially filled array. | 2026-10-18-sink-leftover-contract |
| Leftover replay | A sink can read a chunk beyond its stopping point. The leftovers it returns become the first input to the next sink invocation, before a new upstream pull. | 2026-10-18-sink-leftover-contract |
| Zero-progress host sinks | A typed host sink can finish without consuming input or can return all input as leftovers. Types do not guarantee progress or termination. The compiler adds no progress check, typed error, or output dropping. The host sink and its caller bound the consumption. | 2026-10-18-sink-leftover-contract |

### Synchronous transduction

| Rule | Choice | Evidence |
| --- | --- | --- |
| transduceStream signature | `transduceStream(source: Stream<A,E1,R1>, sink: Sink<I,O,E2,R2,L>): Stream<O,E1\|E2,R1\|R2>`. The output `O` can differ from both input types. | 2026-10-18-sink-leftover-contract |
| transduceStream typing | The checker requires `A` assignable to `I`. It also requires `L` assignable to `I`, because each leftover is an input to another sink run. `L` need not be assignable to `A`. | 2026-10-18-sink-leftover-contract |
| transduceStream construction | Construction evaluates the source and sink expressions once, left to right. It does not pull the source, run a sink transform, or acquire required services. | 2026-10-18-sink-leftover-contract |
| transduceStream demand | Each terminal consumption creates fresh upstream state. Each requested output invokes the reusable sink transform anew. The same sink value works across separate consumptions. | 2026-10-18-sink-leftover-contract |
| transduceStream concurrency | Synchronous transduction adds no producer fiber, queue, or read-ahead task. It imposes no new chunking on the source. Upstream operations can still buffer or run concurrently. It adds no memory bound. | 2026-10-18-sink-leftover-contract |
| transduceStream completion with takeSink(2) | Source `[1,2,3,4,5]` gives `[[1,2],[3,4],[5]]`. Source `[1,2,3,4]` gives `[[1,2],[3,4],[]]`. Source `[]` gives `[[]]`. | 2026-10-18-sink-leftover-contract |
| transduceStream final empty result | Exact-sized input can need a fresh sink run to find upstream completion. That run emits an empty result. The consumer does not filter it. An arbitrary sink decides its own completion result. | 2026-10-18-sink-leftover-contract |
| transduceStream channels | `transduceStream` keeps construction effects active. The resulting Stream stores the source and sink failure and requirement unions as deferred. | 2026-10-18-sink-leftover-contract |
| transduceStream services | Service requirements stay deferred until consumption. They use the bindings of that execution. The runtime does not capture them when it constructs the Sink or Stream. | 2026-10-18-sink-leftover-contract |
| transduceStream failure | Results already emitted stay observable before a later typed failure. After a typed source failure, the sink finishes, and the runtime then exposes the pending failure on the next demand. | 2026-10-18-sink-leftover-contract |
| transduceStream failure example | With `takeSink(2)`, a source that yields `1,2,3` and then fails emits `[1,2]`, then `[3]`, then the source failure. | 2026-10-18-sink-leftover-contract |
| transduceStream sink failure and defects | A sink failure emits no invented result for its incomplete run. A defect emits no incomplete batch. Defects and interruption stay distinct from typed failures. Interruption does not force a final partial batch. | 2026-10-18-sink-leftover-contract |
| transduceStream sink finish failure | A sink can fail while it finishes. The runtime keeps the target behavior and does not combine every cause. | 2026-10-18-sink-leftover-contract |
| transduceStream resource scope | The runtime passes its enclosing consumption scope into each sink transform. Finalizers registered there stay until the whole consumption ends. A sink that needs release before its own result must bracket that resource inside its transform. | 2026-10-18-sink-leftover-contract |
| transduceStream resource limits | Repeated scope registrations can retain resources through a long-lived stream. The source type does not promise bounded retention. Downstream failure and interruption wait for yielding sink finalizers and for cleanup of an active upstream pull. | 2026-10-18-sink-leftover-contract |

### Sink IR

| Rule | Choice | Evidence |
| --- | --- | --- |
| Sink IR leftover field | The IR Sink type has an optional `leftover: Type` field. Absence means `never`. Default no-leftover payloads omit it. The change kept the IR version. | 2026-10-18-sink-leftover-contract |
| Sink IR normalization | Interning, compatibility, independent validation, and emission treat an absent leftover field the same as `never`. Input, output, and leftover types all take part in graph walks, depth checks, serialization, and printing. | 2026-10-18-sink-leftover-contract |
| take-sink and transduce-stream nodes | The `take-sink` node carries the checked positive literal count. The `transduce-stream` node has explicit stream and sink operands. Closed annotations give the constructor input type. | 2026-10-18-sink-leftover-contract |
| Sink validator | The independent validator checks count, result and leftover shape, input and replay compatibility, execution mode, and channel equations. It rejects omitted or forged leftover annotations on a producing constructor. `sink-for-each` keeps leftover `never`. | 2026-10-18-sink-leftover-contract |
| Sink emission | The emitter uses `Sink.take<I>(count)` and explicit `Stream.transduce` type arguments that keep the sink's wider input `I`. Construction keeps argument order. `runStream` accepts any leftover channel and does not erase its operand's target type. | 2026-10-18-sink-leftover-contract |

## Schema

### Schema type and runners

| Rule | Choice | Evidence |
| --- | --- | --- |
| Schema type | `Schema<D, E = D, RD = never, RE = never, M = D>` is a reusable, deferred Schema value. D is the decoded type, E the encoded type, RD the decode services, RE the encode services, and M the make input. Existing four-argument Schemas keep M = D. | 2026-10-19-schema-constructor-metadata-contract |
| No typed parse failure | Neither direction has a typed failure parameter. Parsing fails with the reserved error `SchemaError`. Source code can catch it and read its message. Source cannot construct a `SchemaError`. | 2026-10-18-schema-composition-recursion-contract |
| Data-only Schema | A Schema value cannot hold functions, Layers, scopes, or other deferred source values as decoded or encoded data. M must also be data-only. | 2026-10-18-schema-composition-recursion-contract |
| Runner signatures | `schemaDecode(schema: Schema<D,E,RD,RE>, input: unknown): D fails SchemaError with RD` and `schemaEncode(schema: Schema<D,E,RD,RE>, value: D): E fails SchemaError with RE`. `schemaDecode` also takes the literal options record `{ errors: "all" }` as a third argument. It then reports every Schema issue. Without the options, it reports the first issue. Another record gives `type-mismatch/010`. `schemaEncode` takes two arguments and checks that the value fits D. Each runner keeps its own service channel. | 2026-10-18-schema-composition-recursion-contract, [CLI receipt](../fixtures/e2e/cli/schema-runner-arity/receipt.json) |
| Runner migration | A former one-argument call gives `type-mismatch/004`. Bind `const codec: Schema<T> = schema()` with the previously selected type `T`. Pass `codec` as the first argument. If the type is private, its owner can export the Schema or a decoder. Decode sealed data in its owner. | [Migration guide](migration.md#schema-runners) |
| Recovery boundary | A checked inferred entry can reject before the function body. Put `schemaDecode(codec, input)` inside `try` when the body must recover from invalid wire data. | 2026-12-07-one-way-language-design, OW7 |
| Deferred execution | A runner parses only when its Effect runs. Constructing a Schema runs no callback and resolves no service. A runner keeps the effects of its arguments. Repeated runs reuse the Schema value and share no mutable parse state. | 2026-10-18-schema-composition-recursion-contract |
| Failure and defects | Validation failures, `None` from a transformation, and transformation issues are typed `SchemaError` failures with the issue tree intact. A defect stays a defect. Interruption stays interruption. | 2026-10-18-schema-composition-recursion-contract |

### Schema composition

| Rule | Choice | Evidence |
| --- | --- | --- |
| schema() | `schema(): Schema<T,T>` needs an expected `Schema<T,T>` type and derives an identity Schema from a data-only type. It requires D equal to E and no services. The checker rejects an empty call without an expected type. `schema()` also rejects a changed make input. | 2026-10-18-schema-composition-recursion-contract |
| schemaArray | `schemaArray(Schema<A,B,RD,RE>): Schema<A[],B[],RD,RE>` keeps both directions and their requirements. | 2026-10-18-schema-composition-recursion-contract |
| schemaStruct | `schemaStruct({ field: Schema<A,B,RD,RE>, ... })` builds a record Schema. It evaluates each field expression once, in source order. It unions the requirements of each direction separately. | 2026-10-18-schema-composition-recursion-contract |
| Choosing a Schema | Use `schema()` when the declared type defines the data shape, validation rules, and field order you need. Compose a Schema for a field transformation, different decode and encode rules, or a different field order. | 2026-12-07-one-way-language-design, OW7 |
| Field order and transformations | For the same `Schema<Item>` type, putting `quantity` before `sku` in `schemaStruct` can change the order of the decoded and encoded keys. If both fields fail validation, the first issue can move from `sku` to `quantity`. A field transformation can decode `"legacy"` as `"current"` and encode `"current"` as `"legacy"` under that same type. | 2026-12-07-one-way-language-design, OW7 |
| schemaTransform types | `schemaTransform(source, target, decode, encode)` takes `Schema<A,E,RD1,RE1>` and `Schema<B,C,RD2,RE2>`. The result is `Schema<B,E,RD1 \| RD2 \| RD3,RE1 \| RE2 \| RE3>`. RD3 and RE3 are the requirements of the callbacks. | 2026-10-18-schema-composition-recursion-contract |
| schemaTransform callbacks | The decode callback is inline, takes `A`, and returns `Option<C>`. The encode callback is inline, takes `C`, and returns `Option<A>`. Callbacks can run effects and use services. The target validates the intermediate value against `C` on decode. The source validates the callback result against `A` on encode. | 2026-10-18-schema-composition-recursion-contract |
| schemaTransform rejection | `None` becomes `SchemaIssue.InvalidValue` with a fixed message. `Some` proceeds. Per direction, a callback can instead return `T fails SchemaIssue`. The runner then passes that exact issue tree to the target. No other typed callback failure converts to a Schema issue. | 2026-10-18-schema-optional-union-issues-contract |
| Choosing a rejection | In `schemaTransform`, return `None` for standard rejection. It supplies an `InvalidValue` issue with the message `schema transformation rejected`. Fail with `SchemaIssue` when the rejection needs a custom message or path. An untagged union can try another eligible branch after either rejection. A defect or interruption stops the union. In `schemaOptionalTransform`, `None` omits the field. | 2026-12-07-one-way-language-design, OW7 |
| Out of scope | The first slice excludes user generics, mutual recursion, arbitrary `SchemaIssue` construction, arbitrary package imports, and ecosystem object builders. It also excludes arbitrary Schema AST construction and package builder interoperability. | 2026-10-18-schema-composition-recursion-contract |

### Optional keys and field descriptors

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaOptionalKey | `schemaOptionalKey(Schema<D,E,RD,RE>): SchemaOptional<D,E,RD,RE>`. In `schemaStruct` it gives `{ optional?: D }` decoded and `{ optional?: E }` encoded. The field expression runs once, in source order. | 2026-10-18-schema-optional-union-issues-contract |
| Exact optionality | A missing property stays missing in both directions. It is not `None`, `null`, or `undefined`. A present property runs the field Schema and must validate, also when its value is explicit `undefined`. A required `Option<T>` field stays distinct from an optional key. | 2026-10-18-schema-optional-union-issues-contract |
| Descriptor use | `SchemaOptional` works only as a `schemaStruct` field. It is not a runnable Schema and not decoded or encoded data. | 2026-10-18-schema-optional-union-issues-contract |
| Descriptor meanings | `SchemaOptional` describes a field optional in both directions. `SchemaEncodedOptional` describes a required decoded field with an exact optional encoded key. `SchemaDecodedOptional` describes an exact optional decoded field with a required encoded key. All three descriptor types work only as `schemaStruct` fields. | 2026-10-19-schema-constructor-fields-contract |

### Tagged unions

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaUnion tagged form | `schemaUnion([branch1, branch2, ...])` takes at least two ordinary Schema branches. The tagged form is a special case of the general union. In the tagged form, every branch has the same required discriminant key with one string literal, equal in D and E and different from every other branch. Only the tagged form guards recursion. The result is the union of D, E, RD, and RE. | 2026-10-18-schema-optional-union-issues-contract, 2026-10-19-schema-general-union-contract |
| Tag dispatch | The runtime selects the branch by the tag before it runs any field transformation. A missing or unknown tag fails with `SchemaError`. A failure inside the selected branch stays that failure, and no other branch runs. | 2026-10-18-schema-optional-union-issues-contract |

### Authored Schema issues

| Rule | Choice | Evidence |
| --- | --- | --- |
| SchemaIssue type | `SchemaIssue` is an opaque source failure type that maps to the target `SchemaIssue.Issue`. It differs from `SchemaError`. A callback may fail with `SchemaIssue`. A runner fails with `SchemaError`. | 2026-10-18-schema-optional-union-issues-contract |
| Issue restrictions | `SchemaIssue` cannot be a Schema data type or a catchable runner error. | 2026-10-18-schema-optional-union-issues-contract |
| SchemaIssue matching | A catch or match on `SchemaIssue` uses `SchemaIssue.isIssue`, because the target issue family has several runtime tags. A mixed catch handler dispatches only the original failure. Errors raised by a handler are not caught by another handler in that clause. | 2026-10-19-schema-constructor-contract |

### Self-recursive data aliases and schemaRecursive

| Rule | Choice | Evidence |
| --- | --- | --- |
| Array guard | The checker accepts a single local alias that refers to itself only beneath an array inside a data-only record, such as `type Tree = { value: Int, children: Tree[] }`. The empty array is the finite base case. | 2026-10-18-schema-composition-recursion-contract |
| Optional and tagged guards | A self reference beneath an optional record field is also accepted, as in `type Node = { next?: Node }`. A self reference beneath one tagged union variant is accepted when another variant has no self reference. Unions beneath an established guard keep it. | 2026-10-18-schema-optional-union-issues-contract |
| Rejected cycles | The checker rejects `type Loop = Loop`, required direct fields such as `type Loop = { next: Loop }`, mutually recursive aliases, recursive errors, aliases through functions or deferred types, and unions with no terminal variant. It reports `declaration/007`. A cycle that has a tagged record follows the rule "Tagged record recursion". A cycle of untagged identities follows the alias rules. | 2026-10-18-schema-composition-recursion-contract |
| Recursive comparison | The checker compares a recursive alias by its declared identity. Nonrecursive aliases keep their compatibility rules. The guard covers finite data only. It does not cover cyclic JavaScript object graphs or give a stack bound. | 2026-10-18-schema-composition-recursion-contract |
| schemaRecursive | `schemaRecursive((self: Schema<D,E,RD,RE,M>) => Schema<D,E,RD,RE,M>)` takes a pure inline callback. E and M default to D. The `self` parameter is a lazy reference, not an execution. The body runs once. Each parse follows `self` only where it reaches a guard. | 2026-10-18-schema-composition-recursion-contract, 2026-10-19-schema-recursive-wire-contract |
| schemaRecursive body | The body root is a `schemaStruct` or a `schemaUnion` call. A self reference sits beneath an array, an optional key, or a tagged union with a self-free terminal branch inside that root. The checker rejects a self reference as the immediate result or as a required direct field. | 2026-10-18-schema-optional-union-issues-contract |

### Type-side constructor schemaMake

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaMake signature | `schemaMake(Schema<D,E,RD,RE,M>, M) : D fails SchemaIssue` is a shadowable, call-only builtin. It validates the type side and returns the structured `SchemaIssue` directly. | 2026-10-19-schema-constructor-contract |
| schemaMake inputs | The checker rejects field descriptors, unknown inputs, encoded values that do not fit D, incomplete records, and extra options. Make options, skipped validation, and the synchronous throwing and Option constructor methods are not exposed. | 2026-10-19-schema-constructor-contract |
| schemaMake services | `schemaMake` runs neither the wire decoder nor the encoder. It needs neither RD nor RE. Active failures and services of its two arguments still propagate. The Schema and the input evaluate once each, in source order. | 2026-10-19-schema-constructor-contract |
| schemaMake defects | A defect stays a defect. `schemaMake` does not turn it into `SchemaIssue`. | 2026-10-19-schema-constructor-contract |
| Source factory defaults | An ordinary source factory supplies explicit defaults and then calls `schemaMake`. Present values skip the default. Exact source input types reject explicit undefined. Null stays present and is validated against D. Source optional reads keep null and map undefined to `None`. | 2026-10-19-schema-constructor-contract |
| Choosing a default | Use a constructor default for an omitted make input. Use a wire default to supply a value during decode. Keep a source factory when application policy chooses the value. A present wire value skips a missing-key default and still validates. | 2026-12-07-one-way-language-design, OW7 |
| Nested factory path | Native nested constructor metadata adds the parent path to a child factory failure automatically. | 2026-10-19-schema-constructor-contract |

### Constructor defaults and make input M

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaConstructorDefault | `schemaConstructorDefault(Schema<D,E,RD,RE,M>, () -> M [fails SchemaIssue]) : SchemaConstructorDefault<D,E,RD,RE,M>` is shadowable and call-only. The callback is inline with zero arguments. It may be pure or effectful, uses no services, and fails with nothing or exactly `SchemaIssue`. | 2026-10-19-schema-constructor-metadata-contract |
| M type | M is the make input, distinct from D and E. M compatibility is invariant, so assignment to a four-argument Schema annotation cannot discard a changed M. Equivalent aliases for M and D stay compatible. The constructor-default flag is also invariant. | 2026-10-19-schema-constructor-metadata-contract |
| Default callback result | A nested default can return an incomplete make-input record such as `{}`. The callback can capture a `Ref` or an Effect with no service requirements. It runs fresh at each use. | 2026-10-19-schema-constructor-metadata-contract |
| Default runtime | A missing or raw undefined input runs the callback, then constructs and validates its M. A present value skips the default. Null stays present, also when a wire adapter treats null as missing. Defaults run only during construction, never during wire decoding or encoding. Nested validation attaches full field paths. The constructor rejects null when the wrapped M excludes null. | 2026-10-19-schema-constructor-metadata-contract |
| Default descriptor use | The default descriptor works as a struct field, as the input of a unary field adapter, or as the required source of `schemaOptionalFromRequired`. It leaves D, E, and both service directions unchanged. It lets the struct make input omit the field. It cannot run as a Schema, be a union or array member, or be wrapped twice. | 2026-10-19-schema-constructor-metadata-contract, 2026-10-19-schema-constructor-order-contract |
| Failure and cleanup | Defects and interruption keep their channels. Interruption waits for cleanup of running defaults. | 2026-10-19-schema-constructor-metadata-contract |
| Argument evaluation | The Schema argument of `schemaConstructorDefault` evaluates once at construction. Each default use runs the deferred callback. | 2026-10-19-schema-constructor-metadata-contract |
| Host replay | Host calls to `makeEffect` of an emitted Schema keep native replay identity: repeating one raw constructor effect may update its earlier result object. Source functions get no new object-identity guarantee. | 2026-10-19-schema-constructor-metadata-contract |

### Make input propagation through composition

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaStruct M | The struct M holds each field M. Constructor-default fields and decoded-optional fields may be absent. An ordinary field stays required in M even if its nested M has defaults. Wrapping the whole nested Schema with `schemaConstructorDefault` makes the outer field optional. | 2026-10-19-schema-constructor-metadata-contract |
| schemaArray and schemaUnion M | `schemaArray` gives an array of the element M. `schemaUnion` gives the union of the branch M types in native branch order. | 2026-10-19-schema-constructor-metadata-contract |
| schemaOptionalKey M | `schemaOptionalKey` keeps the wrapped M. The containing struct makes the field optional. | 2026-10-19-schema-constructor-metadata-contract |
| schemaTransform M | `schemaTransform` takes the M of the target Schema. Source wire transformations do not run during make. | 2026-10-19-schema-constructor-metadata-contract |

### Optional adapter extension

| Rule | Choice | Evidence |
| --- | --- | --- |
| Adapter inputs | The optional adapters accept ordinary Schemas with a distinct M. The three field descriptor types accept M as a fifth argument. D, E, presence flags, directional services, callback contracts, and encoding strategies keep their meanings. | 2026-10-19-schema-constructor-optional-contract |
| Wrapped M adapters | `schemaNullToMissingKey` keeps the wrapped M and is optional in the struct M. `schemaDefaultKey` with any `on` value keeps the wrapped M and is required in the struct M, unless the wrapped Schema carries a constructor default. A constructor default makes the field optional in the struct M. | 2026-10-19-schema-constructor-optional-contract |
| Transformation adapters M | `schemaOptionalTransform` and `schemaOptionalFromRequired` take the M of the decoded target and are optional in the struct M. The M of the source does not enter the result. A required encoded field can stay optional during construction when the decoded target is optional. | 2026-10-19-schema-constructor-optional-contract |
| Wire defaults in make | A wire default never supplies a missing constructor field. A present partial nested M still runs its nested defaults. No wire default or optional getter runs during `schemaMake`. Make needs neither decode nor encode services. | 2026-10-19-schema-constructor-optional-contract |
| Default callback types | A decoding-default callback returns complete D. An encoded-default callback returns complete E. Neither accepts a partial M. | 2026-10-19-schema-constructor-optional-contract |

### Recursive constructor rule

| Rule | Choice | Evidence |
| --- | --- | --- |
| Recursive M alias | A separate recursive M is an ordinary data alias with its own array, optional-key, or tagged terminal guard. D and M may differ in field presence. A required `children` array in D may be optional in M when the body supplies a default of `[]`. | 2026-10-19-schema-constructor-recursive-contract |
| Recursive runtime | `schemaMake` fills defaults freshly at each absent field and skips them for present values. Wire decode needs the complete E shape and wire encode needs the complete D shape, unless a wire adapter supplies a default. Both keep their directional services. Make needs no wire service. Failures keep `SchemaIssue` paths of field names and array indices. | 2026-10-19-schema-constructor-recursive-contract, 2026-10-19-schema-recursive-wire-contract |
| Recursive limits | A finite data guard does not prove that user default effects end. It also does not cover defaults that keep generating constructor input. Cyclic runtime objects, mutual recursion, constructor options, and arbitrary AST access are outside the contract. | 2026-10-19-schema-constructor-recursive-contract |

### Field-default extension

| Rule | Choice | Evidence |
| --- | --- | --- |
| Accepted inputs | `schemaConstructorDefault` accepts an ordinary Schema or one existing field descriptor that has no constructor default. It keeps the decoded and encoded presence flags, D, E, M, and directional services. | 2026-10-19-schema-constructor-fields-contract |
| Result types | Schema gives `SchemaConstructorDefault`. `SchemaOptional` gives `SchemaOptionalConstructorDefault`. `SchemaEncodedOptional` gives `SchemaEncodedOptionalConstructorDefault`. `SchemaDecodedOptional` gives `SchemaDecodedOptionalConstructorDefault`. All four take `<D,E=D,RD=never,RE=never,M=D>`. | 2026-10-19-schema-constructor-fields-contract |
| Invariance | All flags and D, E, and M are invariant. A constructor-default flag cannot be discarded, even when the field was already optional during construction. The three presence flags stay mutually exclusive. | 2026-10-19-schema-constructor-fields-contract |
| Struct presence | The containing struct makes the field optional in its M. D and E keep their field presence. An optional decoded field stays optional in D. A required decoded field with a decoding default stays required in D, while its encoded key and make key can both be optional. | 2026-10-19-schema-constructor-fields-contract |
| Separate defaults | Construction skips decoding defaults and wire getters. Decoding and encoding skip constructor defaults. For a field with both, a missing make input gives the constructor default and a missing wire field gives the decoding default. | 2026-10-19-schema-constructor-fields-contract |
| Field-default limits | The Option adapter still needs complete `Option<D>` contents, and a default does not make it `Option<M>`. Descriptor runners and duplicate defaults are errors. The recursive guard can pass through the wrapper and its argument, but default callbacks cannot capture `self`. Constructor options and arbitrary AST access are outside this slice. | 2026-10-19-schema-constructor-fields-contract |

### Adapter-order rule

| Rule | Choice | Evidence |
| --- | --- | --- |
| Unary adapters after defaults | The unary field builders accept `SchemaConstructorDefault` as well as ordinary Schemas. They still reject a descriptor that already has an optionality flag. | 2026-10-19-schema-constructor-order-contract |
| Bridge inputs | The optional bridges also accept `SchemaOptionalConstructorDefault` in either existing optional position. The required source of `schemaOptionalFromRequired` may be a `SchemaConstructorDefault`. Every result keeps its D, E, presence, service, and make-input rules. | 2026-10-19-schema-constructor-order-contract |
| Retained defaults | `schemaOptionalKey`, `schemaNullToMissingKey`, and `schemaDefaultKey` with any `on` value keep the constructor default of the input. The combined descriptor names express it. | 2026-10-19-schema-constructor-order-contract |
| Bridge target defaults | `schemaOptionalTransform` and `schemaOptionalFromRequired` take the constructor default only from the target. The root default of the source does not become a default of the result. If only the source has a default, a missing make input stays absent when the target is optional. | 2026-10-19-schema-constructor-order-contract |
| Option adapter reset | `schemaOptionFromOptionalKey` gives required `Option<D>` make input and no root default. A missing field fails construction, even if the source had a default. `Some` must hold complete D. A new default may be attached after this reset. It validates the contents without running nested constructor defaults. | 2026-10-19-schema-constructor-order-contract |
| Order independence | With a constructor default and a wire default, both orders give the same wire-default behavior. A missing make input gives the constructor default, and a missing wire field gives the wire default. Wire and constructor defaults stay independent. | 2026-10-19-schema-constructor-order-contract |
| Choosing adapter order | When both orders preserve field presence and default behavior, put `schemaConstructorDefault` inside `schemaDefaultKey`. An optional adapter can select a target constructor default or remove a source default. | 2026-12-07-one-way-language-design, OW7 |
| Adapter-order errors | Assignment stays invariant in all flags and D, E, and M. An annotation cannot silently discard a default. The checker rejects a second default when the preceding adapter retains the original, and rejects incompatible input presence and descriptor runners. Further descriptor presence rewrites are outside this slice. | 2026-10-19-schema-constructor-order-contract |

### Schema defaults: missing key (schemaDefaultKey)

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaDefaultKey signature | `schemaDefaultKey(Schema<D,E,RD,RE>, () -> D [fails SchemaIssue \| SchemaError] [with RDefault], { on?, encodingStrategy? }?) : SchemaEncodedOptional<D,E,RD \| RDefault,RE>`. The brackets show optional clauses, not source syntax. | 2026-10-19-schema-default-encoding-contract, 2026-10-19-schema-encoded-default-contract |
| Constructor form | The callback is inline and takes no arguments. The result is a struct-only field descriptor, not a runnable Schema. The checker tracks decoded and encoded optionality separately. | 2026-10-19-schema-optional-transform-defaults-contract |
| Default `on` value | The option `on` is `"missing"` by default. A call without `on` defaults only an absent key. The values `"null"` and `"encoded"` select the variants below. The old names `schemaDefaultNullKey` and `schemaDefaultEncodedKey` no longer exist. Write `schemaDefaultKey(schema, callback, { on: "null" })` or `{ on: "encoded" }` instead. | 2026-10-19-schema-encoded-default-contract |
| Missing-key decode | The runtime calls the default callback once for each decode where the key is absent. A present value never calls it. Present `undefined` fails. | 2026-10-19-schema-optional-transform-defaults-contract |
| Default value type | The callback returns the decoded type D and bypasses the wrapped decoding transform. Default services join only RD. | 2026-10-19-schema-default-encoding-contract |
| Failure channel of a default | The callback may be pure or effectful. It declares no typed failure, exactly `SchemaIssue`, or exactly `SchemaError`. The checker rejects a callback that declares both. The runner converts `SchemaIssue` to `SchemaError` with the field path. An existing `SchemaError` passes unchanged. | 2026-10-19-schema-effectful-optional-contract |
| Fresh default per decode | The runtime defers the callback with `Effect.sync` or `Effect.suspend`. Each decode gets a fresh invocation, also when the same effect runs again. | 2026-10-19-schema-effectful-optional-contract |
| Defects and interruption in defaults | Defects keep their channel. Interruption waits for the cleanup of the callback. Neither becomes a typed `SchemaError`. | 2026-10-19-schema-effectful-optional-contract |
| Old pure forms | A pure callback with no failure and no services stays valid. The two-argument form stays valid. | 2026-10-19-schema-effectful-optional-contract |

### Default options and encoding strategy

| Rule | Choice | Evidence |
| --- | --- | --- |
| Options record | The options argument is an inline record with one or two fields. Allowed fields are `on` and `encodingStrategy`. Each value is a string literal. The checker rejects an empty record, named records, dynamic values, spreads, shorthand fields, duplicate keys, and extra fields. | 2026-10-19-schema-default-encoding-contract, 2026-10-19-schema-encoded-default-contract |
| `encodingStrategy` values | `encodingStrategy` is `"passthrough"` or `"omit"`. A call without `encodingStrategy` selects passthrough, with or without an options record. | 2026-10-19-schema-default-encoding-contract |
| Choosing default options | Omit `on: "missing"` and `encodingStrategy: "passthrough"` in `schemaDefaultKey`. When both settings have their defaults, omit the entire options argument. For a null default with passthrough encoding, write `{ on: "null" }`. | 2026-12-07-one-way-language-design, OW7 |
| Passthrough encoding | The encoder runs the wrapped encoder and writes its E value. This includes values equal to the default. | 2026-10-19-schema-default-encoding-contract |
| Omit encoding | The encoder omits every valid decoded value, not only the default. It does not evaluate the default and does not compare values. It skips the wrapped encoder and its services. | 2026-10-19-schema-default-encoding-contract |
| Static RE under omit | The static RE requirement stays in the type under omit, although the runtime skips the encoder. | 2026-10-19-schema-default-encoding-contract |
| Validation before omit | A present invalid decoded value fails validation at the field path before omission. Source `schemaEncode` always requires the full decoded record. | 2026-10-19-schema-default-encoding-contract |
| Decoding is strategy-independent | The encoding strategy does not change decoding. The default never runs during encoding. | 2026-10-19-schema-default-encoding-contract |

### Defaults for a missing or null key (on: "null")

| Rule | Choice | Evidence |
| --- | --- | --- |
| Signature | `schemaDefaultKey(Schema<D,E,RD,RE>, () -> D [fails ...] [with RDefault], { on: "null", encodingStrategy? }) : SchemaEncodedOptional<D,unknown,RD \| RDefault,RE>`. The wire encoded field type is `unknown` so JSON `null` stays confined to the wire codec. | 2026-10-19-schema-null-default-contract, [check_builtins/schema.ts](../src/core/check_builtins/schema.ts) |
| Non-nullable wrapped Schema | The wrapped Schema's encoded type E must not already be `unknown` (wire-nullable). | [check_builtins/schema.ts](../src/core/check_builtins/schema.ts), [validate/families/schema.ts](../src/core/validate/families/schema.ts) |
| Field presence | The decoded field is required with type D. The encoded field is exact optional with wire type `unknown` (admitting `null` at runtime). | 2026-10-19-schema-null-default-contract |
| Decode cases | An absent key or a present `null` runs a fresh default. A present valid E runs the wrapped decoder and skips the default. Present `undefined` or invalid E fails with `SchemaError` and skips the default. | 2026-10-19-schema-null-default-contract |
| Default value and services | The default is a decoded value. It bypasses the wrapped transformation and validates against D. Default services join only RD. A missing or null key skips the wrapped decoder at runtime but keeps its static RD. | 2026-10-19-schema-null-default-contract |
| Encoding | Passthrough encoding runs the wrapped encoder and writes E. Omit encoding drops every valid decoded value and skips the wrapped encoder. Encoding never writes `null`. | 2026-10-19-schema-null-default-contract |

### Defaults for an encoded value (on: "encoded")

| Rule | Choice | Evidence |
| --- | --- | --- |
| Signature | `schemaDefaultKey(Schema<D,E,RD,RE>, () -> E [fails SchemaIssue \| SchemaError] [with RDefault], { on: "encoded", encodingStrategy? }) : SchemaEncodedOptional<D,E,RD \| RDefault,RE>`. The callback returns the encoded type E. | 2026-10-19-schema-encoded-default-contract |
| Decode | A missing key runs a fresh callback, validates the E result, and runs the wrapped decoder to produce D. A present valid E skips the default and runs the same decoder. | 2026-10-19-schema-encoded-default-contract |
| Present invalid input | Present invalid E and explicit `undefined` fail without calling the default. Present `null` skips the default. It decodes if the wrapped Schema accepts wire `null` (for example `schemaNullable`) and fails otherwise. | 2026-10-19-schema-encoded-default-contract |
| Services and failures | Default services join RD with the wrapped decoder services. Default and decoder issues become `SchemaError` at the field path. Defects keep their channel. Cancellation waits for cleanup in either stage. | 2026-10-19-schema-encoded-default-contract |
| Encoding | Encoding requires only RE and never evaluates the default. Passthrough runs the wrapped encoder, validates E, and writes the field. | 2026-10-19-schema-encoded-default-contract |
| Omit keeps encoder work | Omit runs the wrapped encoder and validates its E, then discards the result and omits the field. Encoder calls, services, typed failures, defects, and interruption stay observable. This differs from `on: "missing"` and `on: "null"`. | 2026-10-19-schema-encoded-default-contract |

### Optional field bridges

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaOptionFromOptionalKey | `schemaOptionFromOptionalKey(Schema<D,E,RD,RE>) : SchemaEncodedOptional<Option<D>,E,RD,RE>`. A missing encoded key becomes a present `None`. A present valid value becomes `Some(decoded)`. | 2026-10-19-schema-optional-transform-defaults-contract |
| Option encoding | Encoding `None` omits the key. Encoding `Some` runs the field encoding Schema. Present `undefined` fails unless the wrapped Schema accepts it. | 2026-10-19-schema-optional-transform-defaults-contract |
| Skipped transformation | A missing key and `None` skip the wrapped transformation and its services. The static type keeps the decode and encode requirements. | 2026-10-19-schema-optional-transform-defaults-contract |
| Nullable with Option | `schemaOptionFromOptionalKey(schemaNullable(s))` maps a missing key to `None`, a present `null` to `Some(None)`, and a present valid value to `Some(Some(decoded))`. Encoding reverses this distinction. | [check_builtins/schema.ts](../src/core/check_builtins/schema.ts), [schema-nullable-optional.eff](../fixtures/emit/schema-nullable-optional.eff) |
| Constructor form | `schemaNullable`, `schemaOptionFromOptionalKey`, `schemaOptionalTransform`, and `schemaOptionalFromRequired` are call-only and shadowable. A descriptor cannot be used as a Schema runner. | 2026-10-19-schema-optional-transform-defaults-contract, 2026-10-19-schema-required-optional-contract |

### Optional transformations and effectful getters

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaOptionalTransform signature | `schemaOptionalTransform(SchemaOptional<S,E,RSD,RSE>, SchemaOptional<T,U,RTD,RTE>, (Option<S>) -> Option<U> [fails SchemaIssue] [with RDec], (Option<U>) -> Option<S> [fails SchemaIssue] [with REnc]) : SchemaOptional<T,E,RSD \| RTD \| RDec,RSE \| RTE \| REnc>`. | 2026-10-19-schema-effectful-optional-contract |
| Operand rules | Both Schema operands are exact optional descriptors. Both callbacks are inline. The checker rejects forged descriptors, callback types, and failure channels. | 2026-10-19-schema-optional-transform-defaults-contract |
| Getter calls | `None` means a missing key. A callback runs for both missing and present keys. The source field Schema checks a present key before the decode callback. | 2026-10-19-schema-effectful-optional-contract |
| Getter results | The decode callback returns `None` to omit the decoded key or `Some(U)` to validate and emit the target field. Encoding applies the inverse callback from `Option<U>` to `Option<S>`. | 2026-10-19-schema-optional-transform-defaults-contract |
| Directional services | Getter callbacks may be effectful. Decode and encode callbacks add requirements only to their own direction. Source and target field Schemas add their own directional requirements. | 2026-10-19-schema-effectful-optional-contract |
| Getter failures | A getter declares no typed failure or exactly `SchemaIssue`. The checker rejects mixed, unrelated, or forged failures. The runner wraps an authored issue as `SchemaError` with the field path. Defects and interruption keep their causes. | 2026-10-19-schema-effectful-optional-contract |
| Outside this slice | Other typed callback failures are not supported. The runner does not translate them. Constructor defaults for these builders follow the adapter-order rule. | 2026-10-19-schema-effectful-optional-contract, 2026-10-19-schema-constructor-order-contract |

### Required encoded to optional decoded (schemaOptionalFromRequired)

| Rule | Choice | Evidence |
| --- | --- | --- |
| Signature | `schemaOptionalFromRequired(Schema<S,E,RSD,RSE>, SchemaOptional<T,U,RTD,RTE>, (S) -> Option<U> [fails SchemaIssue] [with RDec], (Option<U>) -> S [fails SchemaIssue] [with REnc]) : SchemaDecodedOptional<T,E,RSD \| RTD \| RDec,RSE \| RTE \| REnc>`. | 2026-10-19-schema-required-optional-contract |
| Descriptor | The result is a struct-field descriptor with an exact optional decoded key and a required encoded key. It is not valid as an array element, Schema runner, or Schema value. | 2026-10-19-schema-required-optional-contract |
| Missing encoded key | Decoding fails with `SchemaIssue.InvalidValue` if the encoded key is absent. The runner reports `SchemaError` at the field path. The callback and its services do not run. | 2026-10-19-schema-required-optional-contract |
| Decode | The source Schema validates a present key first. The callback gets decoded S. It returns `Some(U)` to emit the decoded field or `None` to omit it. Present `undefined` stays invalid when the source Schema rejects it. | 2026-10-19-schema-required-optional-contract |
| Encode | The callback gets `None` for a missing decoded key and `Some(U)` for a present key. It returns a required S. Encoding always writes the key on success. | 2026-10-19-schema-required-optional-contract |
| Callbacks | Callbacks are inline, pure or effectful, with no typed failure or exactly `SchemaIssue`. Authored issues keep their paths. Defects and interruption keep their causes. Services join only their own direction. | 2026-10-19-schema-required-optional-contract |
| Construction | Constructing the descriptor does no decoding and no service work. A guarded builder is required: the checker does not accept an unguarded required-to-optional builder with a required encoded type. | 2026-10-19-schema-required-optional-contract |
| Permissive form | `schemaOptionalTransform(schemaOptionalKey(source), target, ...)` expresses the form that accepts a missing key, with an exact optional encoded type. | 2026-10-19-schema-required-optional-contract |

### Wire nullability and schemaNullable

| Rule | Choice | Evidence |
| --- | --- | --- |
| Domain `null` retired | `null` is rejected in domain expressions, types, and patterns with `syntax/020`. Domain code represents absence exclusively with `Option<T>` (`Some(v)` / `None`), and wire `null` is confined to Schema codecs. | [parse.ts](../src/core/parse.ts), [diagnostics.ts](../src/core/diagnostics.ts), [tests/validate_nullable_bind_test.ts](../tests/validate_nullable_bind_test.ts) |
| `schemaNullable` | `schemaNullable(Schema<D,E,RD,RE>) : Schema<Option<D>,unknown,RD,RE>` bridges wire `null` to `Option<D>`, emitting Effect 4's `Schema.OptionFromNullOr(...)`. Decoding maps wire `null` to `None` and valid `E` to `Some(D)`; encoding maps `None` to wire `null` and `Some(D)` to `E`. Present `undefined` fails with `SchemaError`. The wrapped Schema's encoded type `E` must not already be `unknown` (wire-nullable). | [check_builtins/schema.ts](../src/core/check_builtins/schema.ts), [emit/families/schema.ts](../src/core/emit/families/schema.ts), [validate/families/schema.ts](../src/core/validate/families/schema.ts) |
| Exact optional nullable field | `schemaStruct({ name: schemaOptionalKey(schemaNullable(text)) })` keeps missing keys distinct from wire `null`: a missing key stays omitted on the decoded record, a present `null` decodes to `None`, and a present valid text decodes to `Some(decoded)`. Present `undefined` fails with `SchemaError` at the field path. | [schema-nullable-optional.eff](../fixtures/emit/schema-nullable-optional.eff) |
| `schemaNullToMissingKey` | `schemaNullToMissingKey(Schema<D,E,RD,RE>) : SchemaOptional<D,unknown,RD,RE>`. The wrapped Schema's encoded type `E` must not already be `unknown`. The result is a struct-only descriptor. | [check_builtins/schema.ts](../src/core/check_builtins/schema.ts), [validate/families/schema.ts](../src/core/validate/families/schema.ts) |
| Null-to-missing behavior | A missing or `null` encoded key decodes to an absent key. A present `E` decodes through the wrapped Schema. Encoding an absent key omits it. Encoding a present `D` runs the wrapped encoder and never writes `null`. Explicit `undefined` fails. | 2026-10-19-schema-nullable-optional-contract |
| Services under null | Decode and encode services stay separate. They include the wrapped branch even when a missing or `null` value skips it. | 2026-10-19-schema-nullable-optional-contract |

### General unions

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaUnion form | `schemaUnion([branch1, branch2, ...])` accepts an inline list of at least two ordinary Schema values. The constructor is call-only and shadowable. | 2026-10-19-schema-general-union-contract |
| Branch types | Branches may have unlike data types, overlapping record shapes, duplicate types, or transformed data. A struct-only field descriptor is not a valid branch. The tagged-record union is a special case. | 2026-10-19-schema-general-union-contract |
| Result type | The result is `Schema<D_1 \| ... \| D_n,E_1 \| ... \| E_n,union RD_i,union RE_i>`. The static requirements include every branch, even if a run stops early. | 2026-10-19-schema-general-union-contract |
| Rejected forms | The checker rejects fewer than two branches, a non-list argument, non-Schema branches, field descriptors, and forged union annotations. | 2026-10-19-schema-general-union-contract |
| Evaluation order | Branch expressions evaluate once, in source order. Construction does not decode, encode, or resolve a service. The emitted union keeps the source branch order. | 2026-10-19-schema-general-union-contract |
| Ordered backtracking | For untagged branches, the runtime tries candidates in source order. It returns the first successful decode or encode. A typed `SchemaIssue` from one candidate lets a later candidate succeed. If none succeeds, the runner fails with `SchemaError`. | 2026-10-19-schema-general-union-contract |
| Overlapping records | Branch order is observable. A shorter record Schema can drop fields before a later, longer record Schema runs. | 2026-10-19-schema-general-union-contract |
| Defects and interruption | Defects and interruption are not candidate failures. No other branch recovers them. | 2026-10-19-schema-general-union-contract |

### Recursive Schema with separate wire types

| Rule | Choice | Evidence |
| --- | --- | --- |
| schemaRecursive signature | `schemaRecursive((self: Schema<D,E,RD,RE,M>): Schema<D,E,RD,RE,M> => body) : Schema<D,E,RD,RE,M>`. The builder is pure and inline. | 2026-10-19-schema-recursive-wire-contract |
| Separate D, E, and M | D and E may be distinct data aliases. M keeps its own data-only shape and defaults to D. The body must fit the expected Schema on all axes. A four-argument or abbreviated annotation cannot replace E or M. | 2026-10-19-schema-recursive-wire-contract |
| Self reference | Every self reference carries the same full signature: D, E, M, and directional services. | 2026-10-19-schema-recursive-wire-contract |
| Finite guard | A self-recursive data alias needs an array, an optional key, or a tagged union with a terminal branch. Each of D, E, and M obeys the guard independently. | 2026-10-19-schema-recursive-wire-contract |
| Tagged guard | The tagged guard needs the same distinct literal discriminator on decoded and encoded branches, plus a self-free terminal branch. Transformed or renamed discriminators are not supported. | 2026-10-19-schema-recursive-wire-contract |
| Untagged union guard | An untagged union does not supply a guard. Trying the self Schema as an immediate member would recurse without consuming input. The checker rejects it. | 2026-10-19-schema-general-union-contract |
| Self-use restrictions | The body root is `schemaStruct` or `schemaUnion`. A tagged root union with a self-free terminal branch guards the self references inside its other branches. An untagged root union supplies no guard, so each self reference beneath it needs an array, optional-key, or null-to-missing-key guard. Self-bearing paths use the structural builders, constructor-default wrappers, and the adapters listed under Recursive field adapters. Defaults cannot capture self. Constructor wrappers do not create a guard. Self-free leaf transformations stay allowed. | 2026-10-19-schema-recursive-wire-contract, 2026-10-19-schema-recursive-adapters-contract |
| Wire behavior | Wire decoding needs the complete E shape unless a wire adapter supplies a default. Constructors consume M and run no wire transformation. Nested issues keep field and array-index paths. Defects stay defects. Interruption waits for nested cleanup. | 2026-10-19-schema-recursive-wire-contract |

### Recursive field adapters

| Rule | Choice | Evidence |
| --- | --- | --- |
| Adapter paths | Self may occur in these wrapped Schema arguments: `schemaNullToMissingKey`, `schemaDefaultKey` (all `on` values), `schemaOptionalTransform` (source and target), and `schemaOptionalFromRequired` (source and target). These add to the array, optional-key, struct, union, and constructor-default paths. | 2026-10-19-schema-recursive-adapters-contract |
| Guards from adapters | Only `schemaNullToMissingKey` supplies a guard (an optional key on both sides). The other adapters supply none. | 2026-10-19-schema-recursive-adapters-contract |
| No self capture | Default, getter, and option callbacks cannot capture self, also in a discarded local or nested closure. Binding identity decides a capture, so an unrelated local named `self` is allowed. A default callback may return a finite partial M and capture other values or effects. Expressions without `self` stay ordinary checked leaves. | 2026-10-19-schema-recursive-adapters-contract |
| Builtin calls only | Source calls must resolve to the builtin. A shadowed function name gives no structural proof. Constructor-default wrappers stay transparent and their callbacks stay self-free. | 2026-10-19-schema-recursive-adapters-contract |
| Unions beneath a guard | A union beneath an existing array, optional-key, or terminal-tagged guard carries that guard through every member. An exact optional wire field such as `next?: WireNode \| null` is valid. An unguarded nested union is invalid. | 2026-10-19-schema-recursive-adapters-contract |
| Outside the subset | Not supported: recursive Option data, bare nullable recursive aliases, mutual recursion, callbacks as recursive guards, and arbitrary self-bearing transformations. These limits are for aliases. A tagged record follows the rule "Tagged record recursion". Ordinary self-bearing `schemaTransform` is excluded. | 2026-10-19-schema-recursive-adapters-contract |

## Diagnostics

The [diagnostic registry](../src/core/diagnostics.ts) owns the codes and their meanings.
Do not reuse a retired code. The retired codes are `syntax/012`, `syntax/013`, `syntax/015`, `syntax/016`, `declaration/008`, `declaration/011`, `declaration/014`, `declaration/016`, `declaration/019`, `requirement-contract/002`, and `host-boundary/001`.

### Diagnostic code census

The table lists every registered code once. The registry in `src/core/diagnostics.ts` holds the condition text of each code. A test in `tests/diagnostics_test.ts` keeps the table equal to the registry.

| Code | Rule | Repair |
| --- | --- | --- |
| `syntax/001` | [Lexer and parser](#lexer-and-parser) | Delete the character, or replace it with a character that the language uses. |
| `syntax/002` | [Lexer and parser](#lexer-and-parser) | Write the closing quote on the line of the opening quote. |
| `syntax/003` | [Lexer and parser](#lexer-and-parser) | Replace the escape sequence or the raw control character with a JSON escape sequence. |
| `syntax/004` | [Lexer and parser](#lexer-and-parser) | Write the closing `*/` before the end of the file. |
| `syntax/005` | [Lexer and parser](#lexer-and-parser) | Write a finite number, or a duration that is at most the largest safe integer in milliseconds. |
| `syntax/006` | [Lexer and parser](#lexer-and-parser) | Remove the leading zero or the unknown suffix, and write a valid number or duration literal. |
| `syntax/007` | [Lexer and parser](#lexer-and-parser) | Rename the identifier so that it is not a reserved JavaScript word. |
| `syntax/008` | [Lexer and parser](#lexer-and-parser) | Add the token or the construct that the message names. |
| `syntax/009` | [Lexer and parser](#lexer-and-parser) | Remove the token that cannot continue the construct, or reduce the nesting depth. |
| `syntax/010` | [Lexer and parser](#lexer-and-parser) | Remove the unary `+`. Write a block item that starts with `-` as `(-x)`. |
| `syntax/011` | [Lexer and parser](#lexer-and-parser) | Rewrite the pattern as a flat form that the language supports. |
| `syntax/014` | [Lexer and parser](#lexer-and-parser) | Keep one spread in the record expression, and write it first. |
| `unknown-name/001` | [Projects and names](#projects-and-names) | Declare the name, import it, or correct its spelling. |
| `unknown-name/002` | [Projects and names](#projects-and-names) | Export the declaration from its module, or import a name that the module exports. |
| `unknown-name/003` | [Projects and names](#projects-and-names) | Call a method that the service declares, or add the method to the service. |
| `unknown-name/004` | [Projects and names](#projects-and-names) | Use a name of the kind that the position needs, and call a builtin directly. |
| `unknown-name/005` | [Projects and names](#projects-and-names) | Export the layer, and supply it in the host entry with `Effect.provide`. |
| `syntax/017` | [Concise source forms](#concise-source-forms) | Put parentheses around the arrow parameter. |
| `syntax/018` | [Explicit record fields](#explicit-record-fields) | Write a field name and its value, as in `id: id`. |
| `syntax/019` | [Explicit record fields](#explicit-record-fields) | Bind the record once and read each selected field in order. |
| `syntax/020` | [Concise source forms](#concise-source-forms) | Use `Option<T>` (`Some`/`None`) with an exhaustive `match` in domain code and `schemaNullable(...)` at wire boundaries. |
| `syntax/021` | [Projects and names](#projects-and-names) | Write `import { S } from "p"`, and list the service methods in the `with` clause of each export. |
| `type-mismatch/001` | [Declarations and types](#declarations-and-types) | Write the number of type arguments that the type takes, or none. |
| `type-mismatch/002` | [Declarations and types](#declarations-and-types) | Remove `void` from the record field, array element, or tuple element. |
| `type-mismatch/003` | [Declarations and types](#declarations-and-types) | Change the value, or the expected type, so that the value fits. |
| `type-mismatch/004` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Pass the number of arguments that the callee declares. |
| `type-mismatch/005` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Give each field of the record type once, and name only fields that it declares. |
| `type-mismatch/006` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Read a field that the record type declares, from a value that is a record. |
| `type-mismatch/007` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Give the operator an operand of the type that it needs, and use a boolean condition. |
| `type-mismatch/008` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Call a function, and call each service method that you use. |
| `type-mismatch/009` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Give every branch a result type that fits one common type. |
| `type-mismatch/010` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Pass the prelude function or constructor an argument of the kind that it accepts. |
| `type-mismatch/011` | [Inferred inputs and refinements](#inferred-inputs-and-refinements) | Annotate the callback parameter with a concrete type. |
| `type-mismatch/012` | [Collections and traversal](#collections-and-traversal) | Give the bracket literal an expected type, and use compatible element types. |
| `type-mismatch/013` | [Inferred inputs and refinements](#inferred-inputs-and-refinements) | Prove the predicate before the use, or convert the value to its plain body type. |
| `type-mismatch/014` | [Inferred inputs and refinements](#inferred-inputs-and-refinements) | Use the inferred input with one type, or annotate the input. |
| `type-mismatch/015` | [Projects and names](#projects-and-names) | Write a direct call for the function, service method, identity constructor, or builtin. For a service method, evaluate the pipeline input in a local binding first. |
| `type-mismatch/016` | [Inferred inputs and refinements](#inferred-inputs-and-refinements) | Omit the `unknown` annotation for the checked entry input. |
| `failure-contract/001` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Add the listed errors to the `fails` clause, or handle them in the body. |
| `failure-contract/002` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Remove the handler, or handle an error that the protected block can fail with. |
| `failure-contract/003` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Keep one handler for the error in the catch clause. |
| `failure-contract/004` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Remove the member that is not an error from the alias in the `fails` clause. |
| `requirement-contract/001` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Add the listed service methods to the `with` clause, or remove their use. |
| `requirement-contract/003` | [Safe retries](#safe-retries) | Mark the method `readonly` or `idempotent` only if its adapter keeps that guarantee. Else move the call or outer `Ref` write out of `retry`, out of `race`, or out of the `readonly`/`idempotent` `layer` method. Give each call its own `retry`. |
| `requirement-contract/004` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Change the export so that it follows the `architecture` rule, or change the rule. |
| `requirement-contract/005` | [Projects and names](#projects-and-names) | List the current methods of the service. Use `never` when the resulting requirement set is empty. |
| `execution-mode/001` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Make the callback pure, with no failures and no requirements. |
| `execution-mode/002` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Give the module constant a pure initializer, or write a function. |
| `execution-mode/003` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Annotate the parameters and the result of the recursive function, or remove the self-call. |
| `execution-mode/004` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Split the recursive group, or annotate its functions so that the modes settle. |
| `execution-mode/005` | [Declarations and types](#declarations-and-types) | Remove the failure or requirement row from the `=>` function type, or write `~>`. |
| `execution-mode/006` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Write `~>` for a function that runs effects. |
| `execution-mode/007` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Write `=>` for a function that runs no effect. |
| `pattern/001` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Add an arm for each missing value, or add a final wildcard arm. |
| `pattern/002` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Remove the arm that never runs, or move it before the arm that covers it. |
| `pattern/003` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Use a constructor, a literal, or a tag that belongs to the type of the subject. |
| `pattern/004` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Rewrite the pattern in a form that the subject type supports. |
| `pattern/005` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Put the subject in an `if` condition. Put the `true` arm in the then branch and the `false` arm in `else`. |
| `declaration/001` | [Projects and names](#projects-and-names) | Rename one of the declarations or bindings. |
| `declaration/002` | [Projects and names](#projects-and-names) | Rename the declaration so that it does not use a reserved name. |
| `declaration/003` | [Projects and names](#projects-and-names) | Name a service in the `provides` clause, and not a method. |
| `declaration/004` | [Projects and names](#projects-and-names) | Rename the block binding, or move it before the first use of the outer name. |
| `declaration/005` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Write a result annotation on the exported function. |
| `declaration/006` | [Expressions, modes, and contracts](#expressions-modes-and-contracts) | Write a type annotation on the exported constant. |
| `declaration/007` | [Declarations and types](#declarations-and-types) | Break the cycle with a tagged record, an `Option`, an array, or an optional field. |
| `declaration/009` | [Declarations and types](#declarations-and-types) | Rename the `_tag` field. |
| `declaration/010` | [Declarations and types](#declarations-and-types) | Rename or remove one of the fields that share a name. |
| `declaration/012` | [Declarations and types](#declarations-and-types) | Flatten the type declaration to at most 128 levels. |
| `declaration/013` | [Declarations and types](#declarations-and-types) | Declare a named type for the primitive, and use that name here. |
| `declaration/015` | [Declarations and types](#declarations-and-types) | Remove the function or deferred type from the field, or use an untagged record. |
| `declaration/017` | [Declarations and types](#declarations-and-types) | Remove `sealed` or `secret`, or give the type a valid data-only body with identity. |
| `declaration/018` | [Inferred inputs and refinements](#inferred-inputs-and-refinements) | Use a supported predicate on a type with identity. |
| `declaration/020` | [Lexer and parser](#lexer-and-parser) | Remove the empty `else` branch. Move any comments before removing it. |
| `declaration/021` | [Declarations and types](#declarations-and-types) | Use `tagged type` on a record declaration. |
| `declaration/022` | [Declarations and types](#declarations-and-types) | Mark the named records with `tagged type`. For a structural wire union, write the records inline with their own discriminator. |
| `declaration/023` | [Inferred inputs and refinements](#inferred-inputs-and-refinements) | Relax or correct the `where` predicate so that at least one value satisfies all constraints. |
| `module/001` | [Projects and names](#projects-and-names) | Correct the import specifier or project entry, and give each file one module name. |
| `module/002` | [Projects and names](#projects-and-names) | Create the file or correct the path. |
| `module/003` | [Projects and names](#projects-and-names) | Remove one import to break the cycle between the modules. |
| `module/004` | [Projects and names](#projects-and-names) | Remove one dependency to break the cycle between the module constants. |
| `module/005` | [Projects and names](#projects-and-names) | Remove the import, or change the first matching project import rule. |
| `module/006` | [Projects and names](#projects-and-names) | Delete the `.effi` file. Import a layer in the host entry and supply it with `Effect.provide`. |
| `module/007` | [Projects and names](#projects-and-names) | Replace the `host:` import with an import of a `.eff` module. |
| `module/008` | [Projects and names](#projects-and-names) | Delete the `host` key from `effektive.json`. |
| `sealed/001` | [Declarations and types](#declarations-and-types) | Construct the value in the declaring module, and import an exported constructor function. |
| `sealed/002` | [Declarations and types](#declarations-and-types) | Update the record in the declaring module, and export a function for the update. |
| `sealed/003` | [Declarations and types](#declarations-and-types) | Do the arithmetic in the declaring module, and export a function for it. |
| `sealed/004` | [Declarations and types](#declarations-and-types) | Derive the Schema in the declaring module, and export it. |
| `secret/001` | [Declarations and types](#declarations-and-types) | Keep secret values out of logs, errors, wire encodings, and `unknown`; call `declassify(...)` only inside an authorized adapter. |
| `lifecycle/001` | [Declarations and types](#declarations-and-types) | Declare at least one `initial` state, reference only local `tagged type` states belonging to at most one lifecycle, remove duplicates, and keep `terminal` states without outgoing edges. |
| `lifecycle/002` | [Declarations and types](#declarations-and-types) | Add a transition path from an `initial` state to this state, or remove the unreachable state from the lifecycle. |
| `lifecycle/003` | [Declarations and types](#declarations-and-types) | Add a transition path from this state to a `terminal` state, or declare this state as `terminal`. |
| `lifecycle/004` | [Declarations and types](#declarations-and-types) | Fix the contradictory `where` or field refinement predicates on the state so at least one valid value satisfies them. |
| `lifecycle/005` | [Declarations and types](#declarations-and-types) | Narrow or accept a declared predecessor state before constructing this state, declare the transition in the `lifecycle`, or decode from an external boundary with `schemaDecode`. |
| `refinement/001` | [Inferred inputs and refinements](#inferred-inputs-and-refinements) | Remove the redundant or impossible `if` guard and keep only the reachable branch. |
| `refinement/002` | [Inferred inputs and refinements](#inferred-inputs-and-refinements) | Where the compiler cannot prove safe arithmetic, bound the operands with a refined type or a guard. |
| `validation/001` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |
| `validation/002` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |
| `validation/003` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |
| `validation/004` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |
| `validation/005` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |
| `validation/006` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |
| `validation/007` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |
| `validation/008` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |
| `validation/009` | [Independent validator](#independent-validator) | Report a compiler defect with the source that produced the IR. |

### Independent validator

| Rule | Choice | Evidence |
| --- | --- | --- |
| One fault, one diagnostic | After a disagreement the validator continues with the recomputed value; for an unknown identity it continues with the recorded value | [validate/expr.ts](../src/core/validate/expr.ts) |
| Exact nodes | The recorded type equals the recomputed type for every node that is not listed as contextual below, including reference, get, update, error, nominal, call, perform, fail, retry, binary, `defer`, `run`, `race`, and the non-`ensure` scope, stream, sink, `Ref`, `Layer`, and `Schema` nodes | [validate/expr.ts](../src/core/validate/expr.ts) |
| Contextual nodes | For a literal, `None`, `Some`, record, array, tuple, closure, block, `if`, `match`, `catch`, and `ensure`, the parts must fit the recorded type | [validate/expr.ts](../src/core/validate/expr.ts), [validate/families/scope.ts](../src/core/validate/families/scope.ts) |
| Type equality | Strict structural equality after unfolding transparent aliases; union order does not matter and identity names must match | [validate/typing.ts](../src/core/validate/typing.ts) |
| Record fields | Field order does not matter. The checker compares fields in order, which is safe because the type table interns every record with its fields sorted by name | [validate/typing.ts](../src/core/validate/typing.ts), [types.ts](../src/core/types.ts) |
| Effect sets | Comparison ignores order and duplicates; an unsorted or duplicated set gives only `validation/008`. This includes Schema decode and encode requirement sets | [validate/sets.ts](../src/core/validate/sets.ts), [validate/type_checks.ts](../src/core/validate/type_checks.ts) |
| Closures | The type sets contain the body sets; the mode is effect when a set is nonempty or the body is effect | [validate/expr.ts](../src/core/validate/expr.ts) |
| Function contracts | An inferred contract equals the body sets; a written contract contains them, also on an exported function | [validate/expr.ts](../src/core/validate/expr.ts) |
| Identities | `<kind>:<module>#<name>` for declarations and `cap:<module>#<Service>.<method>` for capabilities | 2026-10-16-phase-a |
| Builtins | A builtin reference is valid only as a callee; the prelude import has a fixed shape | 2026-10-16-phase-a |
| Area of a branch fault | A `catch` branch is Recovery; an `if` or `match` branch is Types | [validate/expr.ts](../src/core/validate/expr.ts) |
| Not checked | Constant initialization order stays with the checker (match exhaustiveness and unreachable arms are checked by the validator) | [validate/expr.ts](../src/core/validate/expr.ts) |
| Payload spans | A span in an import payload is checked only when the caller supplies its source text | [validate/serialization.ts](../src/core/validate/serialization.ts) |
| Unexpected shape | An exception inside a check gives `validation/008` and the next check runs. An exception while the validator builds its world ends the run with that one diagnostic | [validate/index.ts](../src/core/validate/index.ts) |

## Lowering, emission, and tooling

These rules concern the stages after checking. They do not change what a program means.

### Lowering

| Rule | Choice | Evidence |
| --- | --- | --- |
| Error construction | The argument must be a record literal without a spread (`type-mismatch/010`), because the IR `error` node lists its fields. A piped value is never a literal, so `x |> E` is also `type-mismatch/010` | [check_expr.ts](../src/core/check_expr.ts) |
| Effects of a bound operand | A binding records the effects of its operand. The direct call records the effects of running the job or of the other arguments. The block records their union | [lower_stage_effects_test.ts](../tests/lower_stage_effects_test.ts), [services_property_test.ts](../tests/services_property_test.ts) |
| Prelude value names | `$builtin/<name>/<hash>`, the text after `#` in the id | 2026-10-16-phase-a |
| Declaration order in IR | Source order by span start | [api.md, Using the lowering](api.md#using-the-lowering) |

### Emission

| Rule | Choice | Evidence |
| --- | --- | --- |
| Pure-to-effect lift | A pure function fits an effect function type only directly in a value position; the emitter wraps it there. Nested in a record, array, option, tuple, union, Effect value, result, or parameter, the execution must match | [emit_lift_slot_test.ts](../tests/emit_lift_slot_test.ts) |
| Pure job of `retry` or `defer` | The emitter lifts it as in a value position: `Effect.suspend(() => Effect.succeed(x))` | 2026-10-16-phase-a |
| Hoisting | Trivial pure children stay inline: `null`, literals, references, `None`, closures, and a record, array, tuple, error, update, field read, construction of a type with identity, or `Some` whose parts are trivial | [expr.ts](../src/core/emit/expr.ts) |
| Service method parameters | Named `a`, `b`, `c`, and `a26` onward past `z`, in emitted service shapes, because the IR has no parameter names | [types.ts](../src/core/emit/types.ts) |
| Reached declarations | Declarations that an exported signature reaches are exported in TypeScript, even when the source keeps them private | 2026-10-16-phase-a |
| Tagged record output | A tagged record prints as `export const User = Schema.TaggedStruct("<module>#<Name>", { fields })` and `export type User = typeof User.Type`. The tag has the same form as an error tag. An optional field uses `Schema.optionalKey`. Construction prints `User.make(value)`. `make` validates its input at run time | 2026-10-23-nominal-data-types, [decls.ts](../src/core/emit/decls.ts) |
| Identity erasure output | An open untagged type with identity prints as a `type` alias with the same body prints. This holds for a record body too. It has no `Schema.brand` and no brand token. Construction prints the value alone. An operator with such a result type prints as for the base type. A `sealed` type emits an unexported `unique symbol` phantom brand and `$sealed<typeof $<Name>Brand>()` (with `readonly make: never`) at zero runtime cost | [decls.ts](../src/core/emit/decls.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts) |
| Tagged record copy | Construction of a tagged record prints `$untagged<T>(value)` for each argument that is not a record literal. The helper copies the own fields, except `_tag`, into an object with no prototype. `make` throws when its input has the `_tag` of another tagged record, and widening prints no code. So a widened value keeps its `_tag` at run time, and the copy removes it | 2026-10-23-nominal-keyword, [fields.ts](../src/core/emit/fields.ts), [expr.ts](../src/core/emit/expr.ts) |
| Recursive group output | Every declaration of a recursive group prints in an explicit form. A tagged record gives `interface T`, `interface TEncoded`, and a `TaggedStruct`. Each reference to the group in a schema is `Schema.suspend((): Schema.Codec<T, TEncoded> => T)`. An alias of the group gives `type L`, `type LEncoded`, and `const L: Schema.Codec<L, LEncoded>`. The order of the members does not matter | 2026-10-23-nominal-data-types, [decls.ts](../src/core/emit/decls.ts), [types.ts](../src/core/emit/types.ts) |
| Tagged record values at run time | Each tagged record value carries `_tag`, and so does its encoded form. JSON without the tag fails to decode. To read such JSON, decode into an untagged record type with the same fields, then call the constructor. `Schema` encode and decode of an untagged schema drop the `_tag` of a widened value. Host TypeScript builds tagged records with `X.make` | 2026-10-23-nominal-data-types, 2026-10-23-nominal-keyword |
| Value outside its type in a match | When the last arm of a `match` is not `_`, the emitted chain tests that arm too. A value outside the type, which only unsound host code can supply, calls `$unmatched`. It throws `TypeError: a match received a value outside its type`, which is a defect inside Effect code. A match whose last arm is `_` sends such a value to that arm | 2026-10-23-host-boundary-checks, [expr.ts](../src/core/emit/expr.ts) |
| Invalid Boolean condition | `if` evaluates its condition once. Only `true` and `false` select branches. Any other host value throws `TypeError: a match received a value outside its type`. Inside Effect execution, this throw is a defect. The shared message preserves the defect of a migrated Boolean match. | [expr.ts](../src/core/emit/expr.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts) |
| Service call checks | The emitted code checks each checkable data result of a service method, and each source-defined failure, at run time. A mismatch is a `TypeError` defect. The check covers every implementation of the service. See [Service call checks](#service-call-checks). | 2026-10-23-host-boundary-checks, 2026-12-08-1624-refactor-services-and-host-boundary-plan, [decls.ts](../src/core/emit/decls.ts), [expr.ts](../src/core/emit/expr.ts), [fields.ts](../src/core/emit/fields.ts), [helper_declarations.ts](../src/core/emit/helper_declarations.ts) |
| Generated header | Each generated file starts with `// Generated from <path> by the Effektive compiler. Do not edit.`, where `<path>` is the root-relative `.eff` source | [emit.ts](../src/core/emit/emit.ts) |
| Proved `$int` elision | Integer `+`, `-`, `*`, and unary `-` (lowered as `0 - x`) optionally prove `type:effect/SafeInt` (`[-9007199254740991, 9007199254740991]`, plus non-negative or safe-zero constant checks on `*` so `-0` cannot occur) strictly from existing facts in scope under a 256-step budget cap. When a `SafeInt` certificate is present and independently verified by the validator, the emitter elides `$int(...)`; unproved, overflow-risk, or `-0`-risk integer arithmetic retains `$int(...)` | [check_refinements.ts](../src/core/check_refinements.ts), [validate/refinements.ts](../src/core/validate/refinements.ts), [emit/expr.ts](../src/core/emit/expr.ts), [tests/wave4b_soundness_test.ts](../tests/wave4b_soundness_test.ts) |

### Service call checks

Each service method call whose result is checkable data checks that result at run time. Checkable data is any non-`void`, non-`never`, non-`unknown` data type without deferred or host-owned positions. It includes primitives, `int`, `Duration`, `Instant`, `Option`, records, unions, arrays, tuples, and `sealed`, refined, and tagged types.

Each call that declares source-defined `fails` errors checks the failure channel with `Effect.mapError`. The checks apply to every implementation of the service: a host layer, a source layer, or a test layer.

The emitter maps the call through one check constant for each method, such as `Effect.map(Rows.use(($s) => $s.get(key, 1)), Rows$get)`. A result `Stream` of checkable data maps each element through the check. The check constants come after the type declarations and before the functions, so a schema exists when its constant runs.

The check decodes the value one time via `Schema.toType`, which ignores undeclared accessors and strips excess properties. The program gets only the decoded value, so a second read of a host getter cannot change it. The check also deep-clones and freezes mutable JS containers via `$freeze`, so retained host aliases cannot mutate validated values. Checked entries also pass decoded arguments through `$freeze`.

A failure throws `TypeError: host value of S.m does not match its type: <issue>`, which is a defect. For a typed failure, the message names `S.m error`. An `Option` result must be a real `Option` value. An optional field that is present with the value `undefined` fails.

These positions stay trusted: `Sink`, Effect values, functions, `Ref`, and `void`/`never`/`unknown` results. Reserved target errors without a source schema stay trusted too. So do the arguments that host code passes to source callbacks.

### Spans and formatting

| Rule | Choice | Evidence |
| --- | --- | --- |
| Position outside every record | Not mapped. The header, the imports, the helpers (including `$unmatched` and `$hostCheck`), the service check constants, and the blank lines lie outside every record. A position inside a declaration maps to that declaration at worst | [api.md, Using the span table and the source map](api.md#using-the-span-table-and-the-source-map) |
| Nested records | The innermost record wins. Of two records with one range, the record that closed first (the inner one) wins. Empty records are dropped | [spans.ts](../src/core/emit/spans.ts) |
| Positions in the API | `offsetOfGenerated` takes a one-based line and column in UTF-16 units, as `tsc` and the diagnostic format do, and returns a zero-based offset. `mapOffset` takes a zero-based offset | [api.md, Using the span table and the source map](api.md#using-the-span-table-and-the-source-map) |
| Source map targets | A generated position maps to the start of the source span of its innermost record, not to a range | [sourcemap.ts](../src/core/emit/sourcemap.ts) |
| Source map segments | One segment at each record start, each record end, and each generated line start. Consecutive segments with one target merge. An unmapped part after a mapped part gets a one-field segment | [sourcemap.ts](../src/core/emit/sourcemap.ts) |
| Source map fields | `names` is empty. `sources` are paths relative to the map. A missing source text is an error value | [sourcemap.ts](../src/core/emit/sourcemap.ts) |
| Source map comment | The emitted text ends with the line `//# sourceMappingURL=<file>.map`, for example `users.ts.map`, so that the written `.ts.map` file takes effect | [api.md, Using the span table and the source map](api.md#using-the-span-table-and-the-source-map) |
| Other `tsc` errors | No code is registered. The mapper returns `source` (the innermost source span, probably an emitter defect) or `generated` (no span table, or outside every record). The tool prints both as `TS<number>` | [api.md, Using the TypeScript error mapping](api.md#using-the-typescript-error-mapping) |
| Output of `deno check` | The parser keeps the first line of each message and the first location of each diagnostic. Lines after the location, such as notes about related declarations, are dropped | [tsc.ts](../src/core/emit/tsc.ts) |
| Layout of an arrow chain | One line when it fits. Else the heads stay on the first line and the body moves down. Else the chain moves below `=` and the body moves down again. When the heads do not fit below the `=` either, each head gets a line of its own | [emit_test.ts](../tests/emit_test.ts) |
| Layout of a selector call | When the body of the selector arrow moves down, the arguments of the call get one more indent level | [conditional-chains.eff](../fixtures/emit/forms/conditional-chains.eff) |
| Function type parameters | A broken parameter list of a function type ends with a comma | [users.ts](../fixtures/golden/users.ts) |
| Layout of a binary run | A chain of one precedence level, such as `a && b && c` or `a + b + c`, is one unit. The operator ends the line. A break comes only where the next operand with its operator does not fit | [emit_test.ts](../tests/emit_test.ts) |
| Indent of a binary run | The lines after the first sit one level deeper. The body of an arrow and an element of an array add no level. A parenthesized operand breaks one level deeper than the line where it starts | [forms.eff](../fixtures/emit/forms/forms.eff) |
| Binary run in a conditional test | The lines of a broken first test sit two levels deeper than the line of the test, so one level deeper than `?`. As the body of an arrow they sit one level deeper. A later link of a chain follows the else-if rule below | [conditional-chains.eff](../fixtures/emit/forms/conditional-chains.eff) |
| Int arithmetic | Each `$int` call has one argument. The argument list breaks first. The operation inside the argument breaks after that | [forms.eff](../fixtures/emit/forms/forms.eff) |
| Layout of an else-if chain | A match with several arms prints `a ? x : b ? y : z`. A conditional in the else branch joins the chain. Every `?` and `:` of the chain sits at one indent level. The test of a later link sits two levels deeper than its `:` line | [emit_test.ts](../tests/emit_test.ts) |
| Last arrow argument with a moved body | When the body of the last argument arrow moves down, the closing parenthesis moves down with it | [api.md, Using the emitter](api.md#using-the-emitter) |
| Head with a broken parameter list | When a head cannot fit on a line, each head after the first starts a line at the indent of the chain. The first head stays after the `=`. The body stays on the last head line when it fits, else it moves down one level | [emit_test.ts](../tests/emit_test.ts) |
| Chain as a call argument | The call hugs a chain only when the heads fit on the line of the call. Else the arguments break, and the heads align as in a declaration | [forms.eff](../fixtures/emit/forms/forms.eff) |
| Long names and strings | Seven forms reach the fixed point when a name, a module path, or a string is long. A selector test of a match arm that is longer than 80 columns breaks after `===`, and the string sits two levels deeper than the test. When a test after the first does not fit on its own line, `deno fmt` joins the earlier links and the left side of the test on the first line. It does so only when that line fits in 80 columns. The printer joins at most one test, and not after a link with a hard line. An `if` chain follows the same rule for a comparison of two operands. A `&&` run does not join. When the first test of a flush `if` breaks, a comparison puts its right side two levels deeper, and a `&&` run one level. `Schema.Literal(` puts a long string on a line of its own. A schema type alias moves `typeof X.Type` one level down. `Schema.TaggedStruct(` puts the tag and the field object on lines of their own when the call does not fit. A service class breaks before `extends` as an error class does, and its tag string breaks like an argument. The body of a `Service.use` arrow moves down with the closing parenthesis. A `catchTags` handler moves below its key when the head `"key": (e) =>` does not fit | [api.md, Using the emitter](api.md#using-the-emitter) |
| Extreme identifiers | `TaggedError` and service type arguments wrap when their heads do not fit. Initializers and arrows move below `=` when their openings do not fit. A broken field or parameter list can move a value below its label. Member calls break before a dot when their heads do not fit; qualified Schema calls can also break at the earlier dot. Optional reads use the ordinary call-argument layout. The regression checks 274 generated modules at wrapping boundaries, strict target types, runtime results, evaluation once and mapped source tokens. Identifier lengths alone do not determine the breaks; indentation, export prefixes and surrounding expressions also count | 2026-10-20-extreme-identifier-formatting |

### Program and CLI

| Rule | Choice | Evidence |
| --- | --- | --- |
| Check memo key | The key holds the module text, its path, the project configuration, the analysis diagnostics of its file, and the interface hash of each reached module. Every key holds the configuration, so a change of `effektive.json` rechecks all modules | [api.md, Using the program](api.md#using-the-program) |
| Lowering key | The hash of the full interface payload of each reached module, spans included. IR imports carry the spans of foreign declarations | [api.md, Using the program](api.md#using-the-program) |
| Span-only change | When only the lowering key changes, the module is not checked again. The program builds its interface again from the reused declarations, and it lowers the module again | [api.md, Using the program](api.md#using-the-program) |
| Signature without an interface | A module whose interface is an error value uses a hash of its own key as signature | [db.ts](../src/core/db.ts) |
| Reached module not yet checked | In an import cycle, a reached module that comes later in the order counts as absent, as in `checkAnalysis` | [db.ts](../src/core/db.ts) |
| Intern table | Shared `TypeTable` interned storage across revisions, with per-revision forked alias and error definition maps so later edits do not mutate retained revisions. The memory growth is measurement M4 | [api.md, Using the program](api.md#using-the-program), [architecture.md](architecture.md) |
| Rechecked list | It names every module that was checked again, in topological order | [api.md, Using the program](api.md#using-the-program) |
| Lazy queries | IR is cached on the memo entry; emitted text, span table, and source map are computed on first use and cached separately in `TypeScriptOutputs` | [api.md, Using the program](api.md#using-the-program) |
| Config error in the program | `update` returns the error value and starts no revision. The files stay changed, and a later fix returns to the old memo | [db.ts](../src/core/db.ts) |
| Modules of a project | Every `.eff` file under the root. The walk skips directories that start with `.` and `node_modules`. | [api.md, Using the command line](api.md#using-the-command-line) |
| Exit codes | 0 without diagnostics, 1 with a diagnostic or a failed build step, 2 for a usage or configuration error, or for a project file that cannot be read, 3 for an internal error. A missing `effektive.json` is a configuration error | [api.md, Using the command line](api.md#using-the-command-line) |
| Help | `--help`, `-h`, or `help` prints the usage on stdout and exits 0 | [api.md, Using the command line](api.md#using-the-command-line) |
| Output line | `path:line:column: error code: message`. A message with several lines prints as one line. A related location prints as a `path:line:column: note: message` line after its diagnostic line | 2026-10-16-phase-a |
| Sort order | Path, then line, then column, then code, then message. With `--tsc`, the `deno check` lines follow these lines as a separate group | [format.ts](../src/cli/format.ts) |
| Summary line | The tool prints `N modules, M diagnostics` to stderr, with singular nouns for 1. N counts the checked modules. A build that changed files on disk adds `, wrote K files`. A `check --fix` run adds `, fixed K locations in M files` if it repairs parameter parentheses, record fields, whole-service requirement lists, or `unknown` annotations. A run that only fixes functions reports `, fixed K functions in M files` | [main.ts](../src/cli/main.ts) |
| Written files | The tool writes a file only when its text differs from the file on disk | [api.md, Using the command line](api.md#using-the-command-line) |
| Lowering or emit failure | A failure that is not a diagnostic of the module prints `error: ...` on stderr and gives exit code 1 | [outputs.ts](../src/host/outputs.ts) |
| `--tsc` after an error | The tool skips `deno check` when the build has a diagnostic or a failure, because the set of written files is incomplete | [api.md, Using the command line](api.md#using-the-command-line) |
| `--tsc` files | The files that this build produced, written or unchanged | [api.md, Using the command line](api.md#using-the-command-line) |
| `--tsc` configuration | The tool writes a generated `deno.json` and the pinned lockfile to a temporary directory, passes `--lock=` with that lockfile, and removes both after the run. The project directory gets no new file. The configuration and the lockfile are in api.md | [api.md, Using the command line](api.md#using-the-command-line) |
| `--audit-host` | `effektive check [root] --audit-host` runs a zero-dependency lexical scan over hand-written host `.ts`/`.tsx`/`.mts`/`.cts` files under `root` (skipping generated modules that are paired with `.eff` sources or whose first line is the complete generated header, `.d.ts`/`.d.mts`/`.d.cts`, `node_modules`, directories whose names start with `.`, and symlinks), reporting `host-audit/001` for `as any`, `as never`, `as unknown as <T>` (including `(x as unknown) as <T>`), and non-`.tsx` `<any>`/`<never>` assertions (while permitting safe `expr as unknown` widening) and `host-audit/002` for `@ts-ignore`, `@ts-expect-error`, and `@ts-nocheck` comment directives. Supports `--pretty`, prints `host audit: N files scanned, M findings` to stderr, and exits `1` when findings exist | [host_audit.ts](../src/cli/host_audit.ts), [main.ts](../src/cli/main.ts), [tests/wave4b_soundness_test.ts](../tests/wave4b_soundness_test.ts), [CLI scenario](../fixtures/e2e/cli/total-indexing-and-host-audit/receipt.json) |
| `--tsc` without a parsed diagnostic | If `deno check` exits nonzero and prints no diagnostic, the tool prints a note and exits 1 | [api.md, Using the command line](api.md#using-the-command-line) |
| Permissions of the task | `--allow-read --allow-write --allow-run=deno`. The tool needs no environment access | [deno.json](../deno.json) |
| Task directory | `deno task` runs in the repository root, so the default root `.` is the repository. Users pass a root | [api.md, Using the command line](api.md#using-the-command-line) |
| Watch events | The real source debounces events for 100 ms. It keeps source and `effektive.json` paths. It also yields an empty batch every second, so a missed event is caught by a rescan | [api.md, Using the command line](api.md#using-the-command-line) |
| Watch rebuild | Each batch rereads the root and gives the program the files that changed. A batch with no change prints nothing | [api.md, Using the command line](api.md#using-the-command-line) |
| Watch output | `rechecked: <modules>` and the summary go to stderr. Diagnostics go to stdout. Only a changed file starts a build | 2026-10-16-phase-a |
| Internal error | An unexpected throw prints `effektive: internal error: <message>` on stderr and gives exit code 3 | [api.md, Using the command line](api.md#using-the-command-line) |
| Watch errors | A broken project file at start gives exit code 2. A broken project file later prints an error and the loop goes on | [api.md, Using the command line](api.md#using-the-command-line) |
| Watch and `--tsc` | `watch --tsc` runs `deno check` after each build without errors | [cli_test.ts](../tests/cli_test.ts) |
| Public API | `src/core/frontend.ts` re-exports the IR types with `export type *`, and `src/core/mod.ts` re-exports `frontend.ts`. The explicit `Diagnostic` of the core wins over the one in `ir.ts` | [frontend.ts](../src/core/frontend.ts) |
| Error path in messages | A malformed `effektive.json` is named `effektive.json`, as `parseConfig` reports it. A missing or unreadable one is named with the root | [project.ts](../src/core/project.ts) |

## Explicit record fields

Each explicit record field has a name and a value, as in `{ id: id }`. The
CLI and editor offer an edit for a shorthand field.

To migrate a destructuring declaration, give the initializer one fresh local
name. Keep any annotation on that declaration. Read each selected field in the
original order, including a field whose local remains unused.

```eff
type Revision = "draft" | "published"
type Id = int
type Article = { id: Id, revision: "draft" | "published" }

const revisionOf = (load: () => Article): Revision => {
  const article = load()
  const id = article.id
  const revision: Revision = article.revision
  revision
}
```

An unannotated local can widen a raw literal field. Use a named type with the
field's original literals if a later expression needs the precise type.

## Concise source forms

Every arrow has a parenthesized parameter list, including `(user) => user.name`.
An unannotated parameter can take its type from context.
This rule also applies to refinement predicates and effectful callbacks.
A match arm uses a pattern before its arrow.

Use an exhaustive `match` on `Option<T>` for an absence fallback:
`match option { Some(value) => value, None => fallback }`.
The match evaluates the subject once, runs the fallback only for `None`, and
propagates any typed failure in the subject. Source `null` and `??` give
`syntax/020`; decode wire `null` values into `Option<T>` with `schemaNullable`.

During migration, add a result annotation to the binding that holds a `match`
when inference needs the result type. This can preserve checked input inference
for an unannotated parameter in the fallback.

`using (job = openJob()) { job.execute() } finally { job.close() }` is an
expression with three clauses: acquire, use, and release. `finally` is
mandatory; no close method is inferred. Acquisition accepts the arrow-body
grammar, including a block. The resource binding is visible only in the use and
finalization blocks; use-block locals are unavailable to finalization. The
expression returns the use result; finalization returns void. All failures and
requirements remain in the enclosing contract, and empty-channel execution
remains effectful. Acquisition shape, data-only results, and handle escape
restrictions are unchanged. Each region is an implicit callback, so nested
resource expressions cannot capture outer resource handles. Ordinary function
calls named `using` remain valid; only the binding syntax selects this form.


## Inferred inputs and refinements

[Input contracts](inferred-input-contracts.md) define the inference and validation rules.
Exported results remain explicit. The compiler infers each export's failure set.
An export closes its omitted service set as empty, so it lists each service method that it needs.
An exported inferred input with a concrete contract adds `SchemaError` to the inferred failure set. A written `fails` clause must list `SchemaError`.
The entry checks raw input before the body when its Effect executes.
Local functions enforce their inferred contracts statically.

A `where` predicate restricts a type with identity, including stacked refinements over any non-secret nominal identity, tagged record, or closed unit (such as `type PositiveCents = Cents where (c) => c > 0`, `type NonZeroRate = Rate where (x) => x !== 0`, `type Discount = { kind: "percent" | "fixed", amount: int } where (d) => d.amount > 0 && (d.kind !== "percent" || d.amount <= 100)`, `type ShortName = NonEmptyName where (s) => len(s) <= 40`, or `type ShortDelay = NonNegDelay where (d) => d <= 5000ms`), and supports integer difference constraints, exact IEEE-754 finite `number` ordering constraints (`real-difference`, emitting `Schema.Finite` and `Number.isFinite(...)` guards), `Duration` literals, `len(x)` facts, and string-literal or boolean equality (`equals-literal`, including bare boolean paths). Transparent non-literal union aliases and `secret` bases cannot be refined (`declaration/018`). Every non-lifecycle refined declaration is checked for satisfiability against its stacked base refinements, required field refinements, closed string-literal/boolean domains, and implicit `len >= 0` bounds (`declaration/023`; lifecycle states report `lifecycle/004`).
Refinement propagation tracks relational `len` bounds through `len(x)` (`>= 0`), `map`/`sort` (exact length preservation), `filter`/`filterMap` (`0 <= len(result) <= len(xs)`), and list spreads (`[x, ...xs]` exact length `k + len(xs)` and multi-spread lower bounds `len(spread) + k` and `>= k`), extracts provable conjuncts from `&&` conditions in positive branches without polluting `else`/`||`, narrows discrete string-literal and boolean branch/match facts (`if (d.kind === "percent")`, `if (r.active)`, `if (!r.active)`, `match d.kind`), reduces monotone `+`, `-`, and `*` scalar bounds (proving e.g. `Positive + Positive`, `Positive * Positive`, `NonZero * NonZero`, and `p * 2`), bounds integer `a % b` and `div(a, b)` when the facts give the divisor a range on one side of zero (the result of `%` has the sign of `a`, is at most `a` in magnitude, and is below the largest magnitude of `b`; the result of `div` is between the truncated quotients of the range ends; neither exceeds an `a` that is not negative; a range comes from a literal, or from a refinement or guard that compares one name, field, or `len` with a constant), proves non-empty arrays for `race`, `first`, `last`, and `reduce1`, and proves non-negative delays for `retrySchedule`. Under `architecture` `forbidRedundantGuards: true`, `if` guards already guaranteed or contradicted by refined types and facts in scope report `refinement/001`.
Arithmetic, constructors, updates, and builtin/operator preconditions (`div`, integer `%`, float `/` including `Duration / Duration` via `type:effect/NonZeroNumber`, `Duration / int`, `sleep`, `timeout`, `randomInt`, `race`, `retrySchedule`, `first`, `last`, `reduce1`, and `get`) must prove the full effective predicate chain (including all stacked base predicates) without changing identity. Integer `+`, `-`, `*`, unary `-`, and bounded `round`/`floor`/`ceil`/`trunc` also optionally prove `SafeInt` from facts in scope to elide runtime `$int(...)` overflow wrappers.
The checker records certificates. The independent validator reconstructs each obligation and checks its certificate.
Solver exhaustion blocks the obligation. Historical refinement measurement notes in git history record the selected work limits.
