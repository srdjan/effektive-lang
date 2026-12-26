# Effektive

**Direct calls. Effect types.**

Effektive is a small functional language that compiles to TypeScript for Effect 4.
You write application logic with direct function calls. The compiler checks each
exported function's result and required service operations. It infers the expected failures.

[Tutorial](docs/tutorial.md) · [Specification](https://effektive.timok.deno.net/effektive-spec.html) ·
[Playground](#playground) · [Project status](docs/status.md)

```eff
export type BookId = string
export type Title = string
export type Book = { id: BookId, title: Title }

export error BookMissing = { id: BookId }
export error StoreDown = { message: string }

export service Shelf {
  find(id: BookId): Option<Book> fails StoreDown
}

export const findBook = (id: BookId): Book with Shelf.find ~>
  match Shelf.find(id) {
    Some(book) => book,
    None => fail(BookMissing({ id: id }))
  }
```

`findBook` returns a `Book` and requires only `Shelf.find`. The compiler infers
that it can fail with `BookMissing` or `StoreDown`. The match runs the fallback
only when the service returns `None`. The compiler rejects
undeclared service operations. A written `fails` clause rejects any other failure.

The arrow `~>` marks a function that runs effects. The arrow `=>` marks a pure function.
The compiler infers the mode of each function body and rejects a wrong arrow.

## Features

| Capability            | What it gives you                                                                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inferred contracts    | Exports name their result and infer failures. Each export lists its service methods in a `with` clause. Private functions infer omitted clauses.                                        |
| Architecture & replay | Module `imports` and `architecture` rules enforce purity and dependency bounds; `effektive check --matrix` checks coupling; `readonly`/`idempotent` modifiers guard `retry` and layers. |
| Domain types          | `BookId` and `Title` have separate identities even though both contain strings, with optional `where` refinement predicates checked at construction.                                    |
| Effect arrow          | `~>` marks a function that runs effects, and `=>` marks a pure function. The compiler checks each arrow, `check --fix` repairs it, and the editor marks effectful functions.            |
| Effect runtime        | Concurrency, unified `map`, streams, layers, and auto-scoped `using` compile to Effect 4. The host entry supplies TypeScript layers.                                                    |
| Editor support        | The language server supplies diagnostics, navigation, rename, completion, and quick fixes. VS Code previews generated TypeScript.                                                       |

## Requirements

The project needs Deno 2.9.9 or a later 2.9 version. Generated TypeScript targets Effect 4.1.2.
Building the VS Code extension also requires Node 20 or later with npm.

## Installation

Clone the repository and enter the checkout:

```sh
git clone https://github.com/srdjan/effektive-lang.git
cd effektive-lang
```

The commands below run directly from the checkout.
[Installation instructions](docs/installation.md) cover the standalone command-line
tool and the VS Code extension.

## Usage

Check the example project, then build its TypeScript:

```sh
deno task effektive check fixtures/tutorial
deno task effektive build fixtures/tutorial --tsc
```

`--tsc` checks the generated TypeScript. The first target check needs network
access to download dependencies.

To test each export with generated inputs and service failures, run
`deno task effektive test fixtures/tutorial --paths`.

```mermaid
flowchart LR
  A["Effektive source"] --> B["Checked contracts"]
  B --> C["TypeScript + source maps"]
  C --> D["Effect 4 runtime"]
```

`build` writes `.ts` and `.ts.map` files beside the source files. For automatic
rebuilds, run `deno task effektive watch fixtures/tutorial`.

The [tutorial](docs/tutorial.md) extends the example into a library application
with typed failures and resource cleanup. It includes the TypeScript host that
supplies services and runs the generated program.

### Playground

Start the local browser playground:

```sh
deno task playground:serve
```

Open <http://127.0.0.1:8790> to edit source and inspect diagnostics and generated
TypeScript. Each file keeps its edits and undo history until you reload.
See the [playground guide](docs/api.md#playground) for keyboard controls and
mobile layout.

## Documentation

| Start here                                                             | Read next                                                                                |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Tutorial](docs/tutorial.md)                                           | Build and run an application.                                                            |
| [Axiomatic + Hexagonal tutorial](docs/axiomatic-hexagonal-tutorial.md) | Combine Axiomatic Design, Hexagonal Ports, Scoped Resources, and Structured Concurrency. |
| [Language rules](docs/language-rules.md)                               | Learn the implemented syntax and contracts.                                              |
| [Migration guide](docs/migration.md)                                   | Update source to the current language forms.                                             |
| [Tool reference](docs/api.md)                                          | Use the command-line tool, editor, and playground.                                       |
| [Architecture](docs/architecture.md)                                   | Follow the compiler pipeline and independent validation.                                 |
| [Development guide](docs/development.md)                               | Find the check commands, release steps, and fixture conventions.                         |
| [Changelog](CHANGELOG.md)                                              | Review changes between versions.                                                         |

The [canonical specification](https://effektive.timok.deno.net/effektive-spec.html)
governs the language. Its source is in `../effektive/public/effektive-spec.html`.

## Status

The repository includes the compiler, command-line tool, language server,
VS Code extension, and browser playground. The
[project status](docs/status.md) records application checks, remaining gaps,
and release acceptance limits.

## Contributing

Read [AGENTS.md](AGENTS.md) for repository rules. Run the complete check before
each commit:

```sh
deno task check
```

The check runs formatting, lint, type checking, and all tests. It needs network
access, npm, and `unzip`. For the fast tests alone, run `deno task test`.

## License

[MIT](LICENSE) - Copyright 2026 Srdjan Strbanovic.
