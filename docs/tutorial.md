# Tutorial: build a small library application

This tutorial shows how to write an Effektive application and run it as Effect-TS. You build a book lending service in two source modules. Then you supply the services from TypeScript and run the program.

The complete project is in [fixtures/tutorial/](../fixtures/tutorial/). Tests check the code blocks against that project, reproduce the Step 7 diagnostic, and build and run the completed program.

## Before you start

You need Deno 2.9.9 or a later 2.9 version. The generated TypeScript uses Effect 4.1.2. The first `--tsc` build downloads Effect from npm, so it needs network access once.

Run all shell commands from the repository root in the same shell. The commands use `deno task effektive`. If you installed the command-line tool (see [installation.md](installation.md)), use `effektive` in place of `deno task effektive`.

## Step 1: create the project

A project is a directory with an `effektive.json` file. Create a temporary directory for your work and print its path:

```sh
tutorial_dir=$(mktemp -d)
echo "$tutorial_dir"
```

Create all tutorial files in this directory. Keep the shell open so later commands can use `$tutorial_dir`. The completed project will contain:

```text
effektive.json
deno.json
library.eff
loans.eff
main.ts
```

Create `$tutorial_dir/effektive.json`. This project needs no settings:

```json
{}
```

The generated modules are ordinary TypeScript files that import `effect`. Create `$tutorial_dir/deno.json` to map `effect` to a fixed version. The compiler emits code for strict type checking, so keep the strict options:

```json
{
  "imports": {
    "effect": "npm:effect@4.1.2"
  },
  "compilerOptions": {
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "noUncheckedIndexedAccess": true
  }
}
```

## Step 2: declare the domain

Create `library.eff`. Start with the types:

```eff
export type Title = string
export type Count = int

export type BookId = string

export type Book = {
  id: BookId,
  title: Title,
  copies: Count
}
```

A `type` declaration gives a name to a type. The names `string`, `int`, `number`, and `boolean` can occur only inside a `type` or `error` declaration. A parameter or a field uses a declared name, such as `Title` or `Count`. Thus each value in a contract has a domain name.

A `type` over a primitive is a new type with its own identity. A `BookId` does not fit another type over `string`. A `BookId` still fits where a `string` is necessary.

Next, declare the errors and the service:

```eff
export error BookMissing = { id: BookId }
export error NoCopies = { id: BookId }
export error StoreDown = { message: string }

export service Shelf {
  find(id: BookId): Option<Book> fails StoreDown
  all(): Book[] fails StoreDown
  save(book: Book): void fails StoreDown
}
```

An `error` is a typed failure with fields. A `service` lists operations that the host supplies at run time. Each operation gives its own failures with `fails`. The source code calls a service operation, but it does not implement the operation.

## Step 3: write a pure function

Add a function that returns the titles of the books with copies:

```eff
export const inStock = (books: Book[]): Title[] => {
  const available = filter(books, (book) => book.copies > 0)
  map(available, (book) => book.title)
}
```

The arrow `=>` marks a pure function. The body of `inStock` runs no effect, so its arrow is `=>`. The compiler infers the mode of each body and checks the arrow that you write.

`filter` takes the collection first and a callback that tests each book second. `map` takes that filtered collection and a callback that returns each title.
Use `fold` when the function combines the elements into one result.

`filter`, `map`, and `fold` accept pure or effectful callbacks. An effectful callback uses the arrow `~>`. The call runs the callback once per element, in input order by default. The first typed failure stops the call. The enclosing function takes the failures and services of the callback.

The callback `(book) => book.copies > 0` has one parameter. The compiler gets the type of `book` from `filter`.

An exported function must write its result type. It can omit a parameter type. The compiler then infers the input requirements from the body and checks the input when the function runs. That check adds `SchemaError` to the inferred failures. This tutorial writes each parameter type. [Inferred input contracts](inferred-input-contracts.md) gives the rule.

## Step 4: call a service

Add a function that finds a book or fails:

```eff
export const findBook = (id: BookId): Book with Shelf.find ~>
  match Shelf.find(id) {
    Some(book) => book,
    None => fail(BookMissing({ id: id }))
  }
```

The arrow `~>` marks a function that runs effects. `findBook` calls the service operation `Shelf.find` and can fail, so its arrow is `~>`. A `=>` on this body gives `execution-mode/006`, and a `~>` on a pure body gives `execution-mode/007`.

The contract has three parts. The result is `Book`. The failure set holds every error that the function can raise.
The `with` clause of an exported function lists every service operation that the function needs. An omitted clause means none.

The compiler infers the failure set from the body, so `findBook` has no `fails` clause. Its failure set is `BookMissing | StoreDown`.
A `fails` clause is optional. When you write one, the compiler checks that the body raises no other error.

A larger project can keep `Shelf` in a separate contract module. The consumer writes `import { Shelf } from "./shelf-service.eff"`, as for any other name.

An import grants no service operation. The `with` clause of each export authorizes the operations that the export uses. The compiler reports an operation that the clause omits with `requirement-contract/001`. A local function that is not exported has its clause inferred.

`Shelf.find` returns an `Option<Book>`. The `Some` arm returns the book. The `None` arm runs only when the service returns `None`. That arm fails with `BookMissing`.

## Step 5: recover from an error

Add a function that gives a default title when the book is missing:

```eff
export const titleOf = (id: BookId): Title with Shelf.all | Shelf.find | Shelf.save ~>
  try {
    findBook(id).title
  } catch {
    BookMissing(missing) => "Unknown"
  }
```

The `catch` block handles `BookMissing`, so `BookMissing` is not in the failure set of `titleOf`. `StoreDown` has no handler, so it stays in the set.

## Step 6: use a local helper

Add a helper that is not exported, and a function that uses it:

```eff
const takeCopy = (book: Book) ~> {
  const id = book.id
  const copies = book.copies
  if (copies <= 0) { fail(NoCopies({ id: id })) }
  { ...book, copies: copies - 1 }
}

export const lend = (id: BookId): Book with Shelf.find | Shelf.save ~> {
  const lent = takeCopy(findBook(id))
  Shelf.save(lent)
  lent
}
```

`takeCopy` is not exported, so it needs no result type and no `with` clause. The compiler infers that it returns a `Book` and can fail with `NoCopies`. It can fail, so its arrow is `~>`. Each function that calls it also uses `~>`.

`Count = int` permits negative values, so the guard rejects both zero and negative inventory. An `if` guard can omit `else` when its body returns `void` (including failing branches such as `fail(...)`).

Each field read has its own local name. For example, `const left = book.copies` binds the field `copies` to `left`.

`{ ...book, copies: copies - 1 }` makes a copy of `book` with a new `copies` value. The last expression of a block is its result.

## Step 7: read a contract error

The compiler compares each `with` clause with its body. To see this check, remove `Shelf.save` from the `with` clause of `lend`, and check the project:

```sh
deno task effektive check "$tutorial_dir"
```

The compiler reports the operation that the clause does not list. The note line gives the position of the call that needs it:

```text
library.eff:47:59: error requirement-contract/001: the body requires Shelf.save, which the `with` clause does not list
library.eff:49:3: note: requires `Shelf.save` here
1 module, 1 diagnostic
```

Put `Shelf.save` back before you continue.

The compiler also compares each arrow with its body. Change the `~>` of `lend` to `=>` and check again. The compiler reports `execution-mode/006` on the arrow, with a note at each call that runs an effect. The editor offers the quick fix "Write `~>`", and `deno task effektive check "$tutorial_dir" --fix` replaces the arrow. Restore `~>` if you test this.

## Step 8: manage a resource

Create a second module, `loans.eff`. It records each loan in a ledger. The ledger must close after each write, also when the write fails:

```eff
import { Book, BookId, BookMissing, NoCopies, StoreDown, Shelf, lend } from "./library.eff"

export type Line = string
export type LedgerId = int

export service Ledger {
  open(): LedgerId
  write(id: LedgerId, line: Line): void
  close(id: LedgerId): void
}
```

An `import` names each declaration that the module uses from another module. Only exported declarations can be imported.

Next, add the function that writes to the ledger:

```eff
const record = (book: Book) ~>
  using (ledger = {
      const id = Ledger.open()
      {
        write: () ~> Ledger.write(id, Line(book.title)),
        close: () ~> Ledger.close(id)
      }
    }) {
    ledger.write()
  } finally {
    ledger.close()
  }
```

A `using` expression has three parts:

1. The acquisition after `=` opens the ledger. It returns a record of operations.
2. The block after `)` uses the resource. The value of this block is the value of the `using` expression.
3. Once acquisition succeeds, the `finally` block releases the resource when the use block succeeds, fails, or is interrupted. If acquisition fails, neither the use block nor the `finally` block runs.

Each function in the record calls a service operation, so each has the arrow `~>`. The function `record` has `~>` too, because `using` runs effects.

The name `ledger` is visible only in the use block and in the `finally` block. The compiler does not let the resource escape: the code cannot return it, store it, or give it to another function. The `finally` block is necessary, and the compiler does not infer a close operation.

Last, add the exported function:

```eff
export const checkout = (id: BookId): Book with Shelf.all | Shelf.find | Shelf.save | Ledger.close | Ledger.open | Ledger.write ~> {
  const book = lend(id)
  record(book)
  book
}
```

Each method in `with` is part of the export's written requirement bound. The compiler infers the failure set of `checkout` from `lend` and `record`.

## Step 9: build the project

Build the project:

```sh
deno task effektive build "$tutorial_dir" --tsc
```

The build writes `library.ts` and `loans.ts` next to the sources, each with a source map. `--tsc` runs `deno check` on the generated TypeScript.

The generated code is ordinary Effect-TS. For example, `findBook` becomes a function that returns `Effect.Effect<Book, BookMissing | StoreDown, Shelf>`. The failure set becomes the error channel, and the `with` clause becomes the requirement channel. `Shelf` becomes a `Context.Service` class, and each error becomes a `Schema.TaggedError` class.

## Step 10: supply the services and run

The source code does not implement `Shelf` or `Ledger`. The host supplies them as Effect layers. Create `main.ts` next to the sources. Start with the imports and an in-memory shelf:

```ts
import { Effect, Layer, Option } from "effect";
import { type Book, BookId, Shelf } from "./library.ts";
import { checkout, Ledger } from "./loans.ts";

const books = new Map<string, Book>([
  ["b1", { id: BookId.make("b1"), title: "Dune", copies: 2 }],
  ["b2", { id: BookId.make("b2"), title: "Emma", copies: 0 }],
]);

const ShelfInMemory = Layer.succeed(Shelf)({
  find: (id) => Effect.sync(() => Option.fromNullishOr(books.get(id))),
  all: () => Effect.sync(() => [...books.values()]),
  save: (book) =>
    Effect.sync(() => {
      books.set(book.id, book);
    }),
});
```

`BookId.make` makes a `BookId` from a `string`. The generated TypeScript gives a type with identity no brand, so TypeScript also accepts a plain `string` there. Only the Effektive checker keeps `BookId` apart from other strings. [Pass values from TypeScript](installation.md#pass-values-from-typescript) tells which values the generated files check.

Next, add a ledger that keeps its lines in an array:

```ts
const lines: string[] = [];

const LedgerInMemory = Layer.succeed(Ledger)({
  open: () => Effect.succeed(1),
  write: (_id, line) =>
    Effect.sync(() => {
      lines.push(`lent ${line}`);
    }),
  close: () =>
    Effect.sync(() => {
      lines.push("closed");
    }),
});
```

Last, run two checkouts. The second book has no copies, so the program handles `NoCopies`:

```ts
const program = Effect.gen(function* () {
  const dune = yield* checkout(BookId.make("b1"));
  const emma = yield* checkout(BookId.make("b2")).pipe(
    Effect.map((book) => book.title),
    Effect.catchTag(
      "library#NoCopies",
      (error) => Effect.succeed(`no copies of ${error.id}`),
    ),
  );
  return { dune: dune.copies, emma, lines };
});

const report = await Effect.runPromise(
  program.pipe(Effect.provide(Layer.merge(ShelfInMemory, LedgerInMemory))),
);
console.log(JSON.stringify(report));
```

The tag of a generated error is `<module>#<Name>`, so the tag of `NoCopies` is `library#NoCopies`.

Type-check `main.ts`, then run the program. The earlier build's `--tsc` checks the generated modules; it does not check this standalone host entry point:

```sh
deno check --config "$tutorial_dir/deno.json" "$tutorial_dir/main.ts"
deno run --config "$tutorial_dir/deno.json" "$tutorial_dir/main.ts"
```

The output is:

```text
{"dune":1,"emma":"no copies of b2","lines":["lent Dune","closed"]}
```

The first checkout takes one copy of Dune and writes one ledger line. Then the ledger closes. The second checkout fails with `NoCopies` before it opens the ledger.

This run demonstrates cleanup after a successful write. `Ledger` declares no typed failures, and this host implementation always succeeds. The `using` cleanup guarantee also covers failures and interruptions during use, but this run does not exercise them.

## Step 11: test the exports

`test` runs each export with generated inputs. A generated service returns generated results. Add `--paths` to also run the service failures:

```sh
deno task effektive test "$tutorial_dir" --paths
```

The output is:

```text
Deterministic replay (seed 1, 12 samples/export):
  PASS  library#findBook (effect) — 12 samples, 8 expected fails, replay OK
        Shelf.find fails StoreDown: occurred in 12 samples
  PASS  library#inStock (pure) — 12 samples, replay OK
  PASS  library#lend (effect) — 12 samples, 9 expected fails, replay OK
        Shelf.find fails StoreDown: occurred in 12 samples
        Shelf.save fails StoreDown: occurred in 3 samples
  PASS  library#titleOf (effect) — 12 samples, replay OK
        Shelf.find fails StoreDown: occurred in 12 samples
        Shelf.all fails StoreDown: did not occur
        Shelf.save fails StoreDown: did not occur
  PASS  loans#checkout (effect) — 12 samples, 9 expected fails, replay OK
        Shelf.find fails StoreDown: occurred in 12 samples
        Shelf.all fails StoreDown: did not occur
        Shelf.save fails StoreDown: occurred in 3 samples

Summary: 5 passed, 0 failed, 0 skipped (seed 1)
```

An expected fail is a failure that the export declares. With `--paths`, each method in the requirements fails with each error in its `fails` clause. `Ledger` methods declare no failure, so they have no line.

`occurred in 3 samples` means that three samples called `save`. The other samples failed before that call. `did not occur` means that no sample called the method. `titleOf` lists `Shelf.all` and `Shelf.save` in `with`, but its body does not call them.

## Work in an editor

`watch` builds the project again after each change to a source file:

```sh
deno task effektive watch "$tutorial_dir" --tsc
```

The VS Code extension shows diagnostics, hover, references, rename, completion, and quick fixes for contracts. It writes the generated files when you save. [editor.md](editor.md) describes the language server and editor features, [api.md](api.md#vs-code-client) describes the VS Code client, and [installation.md](installation.md) tells how to install it.

## Next steps

- [axiomatic-hexagonal-tutorial.md](axiomatic-hexagonal-tutorial.md) applies Axiomatic Design and Hexagonal Architecture to build a verified, concurrent quote creation workflow ([fixtures/axiomatic-hexagonal/](../fixtures/axiomatic-hexagonal/)).
- [language-rules.md](language-rules.md) gives each language rule that the compiler uses.
- [fixtures/examples/](../fixtures/examples/) shows a service in a `.eff` file and its TypeScript layer in `users-live.ts`. A host entry supplies a layer with `Effect.provide`.
- [fixtures/applications/](../fixtures/applications/) has larger applications with streams, schedules, Schema decoding, and retries.
- [api.md](api.md) describes the command-line tool, the language server, and the playground.
