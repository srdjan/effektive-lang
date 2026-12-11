# Inferred input contracts

An omitted parameter type can come from a function binding or from the body.
On a module-level arrow, a written `unknown` can also start body inference.
If an export checks that input on entry and omission starts from the same type, omit the annotation.
`type-mismatch/016` identifies the annotation to remove.
The editor and `check --fix` remove the annotation when the edit preserves comments.

A raw decoder input can use `unknown`. A nested arrow can infer an omitted type from context or its body.
A written `unknown` on a nested arrow keeps the raw type.

```effektive
export type Positive = int where (n) => n > 0
const charge = (amount: Positive): Positive => amount
export const submit = (input): Positive ~> charge(input.amount)
```

The body contract of `input` is `{ amount: Positive }`.
The exported function accepts raw input and validates that contract when its Effect executes.
Application code needs no schema value or decoding call.
The compiler adds `SchemaError` to the inferred failure set of `submit`.

A checked inferred entry runs validation before the function body. For recovery in the body, use an explicit `schemaDecode(codec, input)` inside `try`.

Known call parameters, constructors, local annotations, expected function types, and explicit results supply requirements.
Required paths form nested closed records. Simple constant aliases retain their input paths.
Local inference keeps each written binding annotation while its initializer collects input requirements.
Requirements from separate branches combine into one closed record.
Conflicting requirements report both uses. Operators alone do not select numeric types or identities.
Unconstrained parameters remain `unknown`.
Recursive inferred parameters and unresolved callback elements need concrete annotations.
A declaration without a body defaults omitted parameter types to `unknown`.
Host adapters return unrefined data to checked source entries.

An annotated local arrow retains callable evidence for an inferred argument.

```effektive
type Int = int
const read = (input): Int => {
  const fn = (n: Int): Int => n
  fn(input)
}
```

A local binding annotation establishes a callback contract even when the annotation follows the call.

```effektive
type Int = int
const read = (input): Int => {
  const fn: (n: Int) => Int = input
  input(1)
}
```

A recovered callback contract can add requirements to another inferred argument.
Parentheses, local aliases, and record fields retain partial callable evidence.
Invocation arguments cannot invent a callback signature.

Local functions use inferred contracts statically and generate no entry checks.
An export states its result type. An omitted export `with` clause means an empty set of active requirements. An omitted `fails` clause infers the failures.
A private function infers its omitted `with` clause. Deferred inputs and results keep their own requirements.
An exported function with an inferred input and no `fails` clause infers `SchemaError`.
A written `fails` clause on such a function must list `SchemaError`.
Deferred types and foreign sealed types need concrete annotations or a source-owned decoder.

Unknown components can enter checked parameters. Known components must remain statically compatible.
Known invalid literals and incompatible identities remain compile errors.
Fully typed values must prove required predicates.
Within checked records, unknown predicate inputs defer their record predicate to entry validation.
Concrete predicate inputs retain static obligations despite unrelated unknown fields.
Raw field types survive lowering. Contextual optional fields retain their existing omission rules.
Checked-entry capability survives aliases, function values, interfaces, and imports.
A conversion can discard the capability but cannot create it.
Calls to checked entries do not narrow the input contracts of forwarding functions.

Checks execute in parameter order before the body. Argument expressions keep their order and execute once.
Closed records reject missing and extra fields. Checks apply no coercions, defaults, or user transformations.
The backend uses `Schema.toType` with Effect Schema decoding.
Existing explicit Schema operations remain available.

## Concrete predicates

A contextual `where` clause applies to a type with identity, including tagged records.
Transparent alias predicates, generics, and abstract predicates remain unsupported.
Predicates support `&&`, `||`, integer comparisons, required field paths, and `len` for strings or arrays.
String lengths count UTF-16 code units.
Integer addition and subtraction must normalize to difference constraints, such as `x - y <= k`.
Predicate arithmetic uses exact mathematical integers. Ordinary arithmetic retains safe-integer checks.
Integer proof facts use only integer types and integer lengths. A `number` value cannot establish an integer fact.
Floating-point predicates and arbitrary calls remain unsupported.

Constructors, implicit adoption, arithmetic, and record updates must prove each required predicate.
The compiler retains identity distinctions and sealed ownership.
The checker uses scoped facts from `if`, `match`, `&&`, and `||`.
A record literal that fits several union members takes a member with no predicate when one fits.
Otherwise it needs the proof of the member that it takes, as for a direct result.
Two branches that establish the same `||` fact in a different operand order or grouping agree at the join.
The solver returns `proved`, `disproved`, or `unknown`. Exhaustion returns `unknown` and rejects the affected obligation.
Historical refinement measurement notes in git history record the selected query and compiler-update limits.

## Compiler and editor contracts

IR version 13 (as versions 6 to 12 before it) carries predicates, finalized parameter types, checked flags, entry validation, and proof certificates.
Existing IR can contain pipeline bindings with `generated: true`. The validator excludes these captures from the source assumptions in certificates.
The validator still checks each capture initializer against its binding contract.
The validator independently reconstructs obligations and checks Boolean splits and contradiction witnesses.
The validator also checks entry validation against body parameter contracts.
Interfaces and hashes include finalized contracts and predicates.
Source text supplies assumptions and body requirements.
Compiler APIs remain synchronous.

Hover, parameter hints, and signature help show inferred body requirements.
Signature help identifies raw checked input as `unknown -> Contract`.
Failure quick fixes preserve entry checks. The annotation fix removes `unknown` when omission gives the same checked entry contract.

The validator cannot detect consistent contract erasure without a separate trusted contract source.
Checked entries and `$hostCheck` service boundaries deep-clone and freeze decoded mutable JS containers (`Array`, plain/null-prototype objects, and `Option` payloads) via `$freeze`, isolating validated values from later mutations through retained host aliases. Direct calls to pure typed exports without entry validation remain trusted at the host TypeScript type level.
