# API and editors

This file describes the public interfaces of the core library, the command-line
tool, the language server, the VS Code client, and the playground.
[Development](development.md) gives the task commands.

## Source and types

The [architecture](architecture.md#pipeline) identifies each compiler stage and its owner.
The TypeScript entry points provide the current signatures and return types.

```sh
deno doc src/core/frontend.ts src/core/typescript.ts
```

## Using the parser

`parse(source, text)` returns the syntax tree and the diagnostics. The
`source` value is the path that diagnostic spans carry.

`printTree(tree)` prints the tree back to text. The result equals the input for
every input, including input with errors. Positions count UTF-16 code units, and
an end position is exclusive.

## Using the front end

`analyzeProject(host, root, entries, parseFile)` loads a project, resolves every
name, and returns all diagnostics. The `host` value reads files. The `root`
value is the project directory. The `entries` value is a list of root-relative
paths. The `parseFile` value replaces the parser for memoization, and
`undefined` selects the default parser.

The function reads `effektive.json` in the root. A missing or malformed file
gives an error value, not an exception. The function follows imports from the
entry files. Relative imports must end in `.eff`.

An optional `imports` array restricts direct imports. Each rule contains `from` and `allow` patterns.
Patterns match normalized module names without `.eff`. A standalone `*` matches one path segment; `**` matches zero or more. Wildcards occupy a complete segment.
The first matching `from` rule controls the module. An unmatched module remains unrestricted.
A forbidden edge reports `module/005` on the import specifier.
An optional `architecture` array holds rules for exported contracts. The [language reference](language-rules.md#expressions-modes-and-contracts) describes them.
Configuration and import edits update these diagnostics through the existing `Program` and language server paths.

The result holds the project, one resolution table for each module, and the
sorted diagnostics. The project holds the parse trees, the module graph, and the
topological order. A resolution table maps a syntax node id to its target. The
target is a declaration identity, a local identity, a prelude builtin, or a
builtin type.

A diagnostic span names its file by the root-relative path, for example
`users.eff`.

## Using the declaration checker

`checkModuleDeclarations(info, resolution, module, table, imported)` checks the
declarations of one module. The `info` and `resolution` values are the module
information and the resolution table of that module, from `analyzeProject`.
The `table` value is the shared type table. The `imported` value maps each
reached module to its type graph. The project drivers `checkProject` and
`Program` call it for each module in topological order, through
`checkModuleStep` in `src/core/check_project.ts`.

The result holds the declarations, the signatures, and the sorted declaration
diagnostics of the module. `checkProject` returns one shared type table and one
entry for each module. Each entry holds the declarations, the interface, and the
sorted diagnostics of the module.

A function with a nonempty `fails` or `with` set always has effect mode. A
function with empty sets needs an entry in the mode map, because its body
decides the mode. The body checker supplies the map. Without an entry,
`buildInterface` gives an error value. The declaration diagnostics do not depend
on the map.

Rule R1: a primitive type can occur only inside a type or error
declaration. Each `string`, `int`, `number`, `boolean`, or literal type node
elsewhere gives `declaration/013`.

A module interface holds `exports`, `values`, `types`, `errors`, and `services`.
It also holds each declaration that an export reaches, private or from another
module. Part A3b builds interfaces with `buildInterface` after it knows the
modes. The hash covers the content without source spans.

## Using the body checker

`checkProject(host, root, entries)` loads and resolves a project, then checks
every module in topological order. It returns an error value only for a bad
project file. Every other problem is a diagnostic. `checkAnalysis(analysis)`
does the same for an analysis that exists already.

For each module, the result holds `declarations`, `functions`, `constants`,
`solved`, `interface`, `hash`, and `diagnostics`. A module sees
the finished interfaces of the modules that it imports. These interfaces carry
the computed execution modes. The `solved` map holds the invocation mode and
solved effect sets of every function.

Each function and constant has a body table. The table maps a syntax node id to
`{ type, failures, requirements, mode }`. The failure and requirement sets are
sorted. The table maps each local identity to its type.

The table also maps a node id to a fact that lowering needs. A call node has a
fact such as `call`, `perform`, `error-construction`, `identity-construction`,
`some`, `fail`, `retry`, or `builtin`. The type `NodeFact` in `src/core/tables.ts` lists every kind. A
`builtin` fact carries the closed function type of a builtin instance: a
collection operation, `div`, a rounding builtin, `text`, `len`, `at`, or `sort`. A
bracket literal has a fact that selects array or tuple IR. A field read, an
arrow, a block binding, a pattern, and a catch handler have facts too.

A `type` declaration has identity unless its body is a union with a non-literal
member or a bare name. A record identity that a union alias of its module lists
is a tagged record. A field read and a record update see through a record
identity, and an update keeps the identity. `sealed` on a transparent alias gives
`declaration/017`.

The fact `identity-construction` holds the type id of a type with identity.
A constructor call and a record literal at a tagged record both set it.
Lowering gives the IR node `nominal`. A constructor pattern for a
tagged record has a `tagged` pattern fact, and a match over tagged records and
errors uses a tagged domain.

A module constant needs a pure initializer with empty sets. A dependency cycle
that holds a constant, directly or through functions, gives `module/004`.

`sourceHoverAt(revision, path, offset)` returns source contract text for the innermost checked node at
an offset. A function name gives its signature, for example
`getUser(id: UserId): User fails StoreUnavailable | UserMissing with Users.find`.
Any other node gives its type and its sets. Sets print in sorted identity order.

The synchronous `signatureHelpAt(revision, path, offset)` query returns the innermost ordinary call contract and its active parameter.
Checked parameters show raw input and the validated contract.
The language server exposes the query as `textDocument/signatureHelp`.

A declaration with a syntax error is checked, but its body diagnostics are not
published. The parser has reported the syntax error already. This rule prevents
cascades from a half-parsed body.

## Using the lowering

`lowerModule(checked, module)` returns the typed IR of one module, as a
`Result`. The `checked` value comes from `checkProject`. The function returns an
error value that names the module in four cases. The cases are an unknown
module, a diagnostic, a missing imported interface, and an internal fault.

`lowerProject(checked)` does this for every `.eff` module. Pass the result to
`emitProject` to get each generated module.

The IR has a `version`. The type `ModuleIR` in `src/core/ir.ts` holds the
present number. A type declaration has the definition kind `alias` or `nominal`. A `nominal` definition has a `base` type. The flag `tagged` marks
a tagged record, and its base is a record. An expression has the node
`nominal` for a construction of a type with identity, and a match arm has the
pattern kind `nominal`. The IR has no `unbrand` node, because a value of a type
with identity fits its body. The emitter prints a `TaggedStruct` for a tagged
definition. It prints any other type with identity as an alias of its body. The
alias has a brand only when the type is `sealed` or when `nominalBrands` is on. A
`secret` type gives a `Redacted` value.

The IR holds the declarations in source order, the sorted export identities, and
one `Import` for each import declaration. The `module` of an `Import` is the
module name of the imported module. A module that uses `map`, `filter`, `fold`,
`all`, `div`, `trunc`, `floor`, `round`, `ceil`, `text`, `len`, `at`, `sort`,
or lowered `concat` / `traverse` instances has one more `Import` with the module
`effektive:prelude`.

Each distinct closed instance of a builtin gets the identity
`value:<module>#$builtin/<name>/<hash>`. The hash is the first 12 hex digits of
the SHA-256 of the canonical JSON of the closed function type.

The parser recognizes retired pipelines for migration diagnostics. A module
with pipeline diagnostics gets the `diagnostics` lowering error. The validator
accepts the `generated: true` marker on bindings.

`serializeModule(ir)` returns the canonical JSON text: sorted object keys,
two-space indentation, and a trailing newline. It returns an error value when an
effect set is not sorted and unique or when a number literal is not finite.

## Using the validator

`validateModule(ir, sources)` returns the validation diagnostics of one module.
The `sources` value maps each source identifier to its text. An empty list means
that the module is valid. The diagnostics are sorted and carry the IR path of
the node, for example `declarations[2].body.arguments[0]`.

`validateProject(project, lowered)` validates each module in the map that
`lowerProject` returns. It reads the source texts from the parse trees of the
project. A module that did not lower has no entry in the result. The validator
is a test oracle. No entry point (`frontend.ts`, `typescript.ts`, or `mod.ts`)
exports `validateProject`, and no product path loads it. Tests import it from
`src/core/validate_project.ts`. The commands
`check`, `build`, and `watch`, the language server, and the playground do not
run it. The test `tests/core_boundary_slow_test.ts` checks this with the module
graph of each product entry point.

Each lowered map key must equal the recorded IR module name. A mismatch reports `validation/001`.
For each import, `validateProject` also compares the import payload with the
producer module in the same call. It compares the exports, the bindings, the
type definitions, the errors, the services, the value types, and the flags
inside them. It ignores spans. A difference reports `validation/009` with the
import, the producer, and the first differing part. The prelude import and an import whose producer is not in the call are skipped.
The comparison does not call the checker.
Non-prelude import payloads cannot declare identities owned by the consumer module. Payloads can retain supporting types from other modules.

The validator recomputes types, failure sets, requirement sets, and execution
modes from the children of each node, with the equations of the spec. It
compares the result with the recorded annotation. After a disagreement it
continues with the recomputed value, so one fault gives one diagnostic. It
reimplements type compatibility and does not call the checker. A test checks
that `src/core/validate/` imports only contract types (including type-only
`predicates.ts`), `source.ts`, `diagnostics.ts`, `runtime.ts`, and its own files.

Each code names a validation area. `validation/001` is Identity, `002` is Types,
`003` is Contracts, `004` is Execution, `005` is Recovery, `006` is Control,
`007` is Initialization, `008` is Serialization, and `009` is Import binding.
Only `validateProject` reports `009`. The registry in
`src/core/diagnostics.ts` describes each code.

A forged IR fixture is a lowered example IR with one change.
`buildFixtures()` in `scripts/validate_fixtures.ts` builds each fixture in
memory from the current lowering. It names the expected code, the IR path, and
the source files of each fixture. No file holds them.

## Using the emitter

`emitModule(ir)` returns the TypeScript text of one module, as a `Result`. The
function reads only the IR. It writes no file.

The result holds `module`, `path`, `text`, and `spans`. The
`path` is the generated file next to the source, for example `users.ts`. The
`spans` list holds the generated range of each printed declaration and
expression, with its source span. Part A6b builds the span table and the source
map from it.

`emitProject(lowered)` emits every module of the map that
`lowerProject` returns. A module that did not lower gives a `lowering` error
value. An emission failure is an error value with the tag `internal`. It marks
a violated invariant, and no source program reaches it.

An import of another module becomes a relative `.ts` specifier. When a
service method returns a tagged record value, each call of the method maps its
result through a check constant, such as
`Effect.map(Users.use(($s) => $s.find(id)), Users$find)`. This holds for every
implementation of the service.

The emitter adds `export` to each declaration that the source exports and to
each declaration that an exported interface reaches. It never renames a source
name. It gives its own names, such as `$t0`, `$int`, and `Option$1`, only when
no source name is taken.

The printer has one fixed style, and `deno fmt` leaves its output unchanged for
the golden files and the emitter test programs (decision D12). Two slow tests
check this: one runs `deno fmt --check` on `fixtures/golden/`, and one runs it
on the emitted programs of `fixtures/emit/forms/`. The printer breaks a long
binary expression and an arrow chain with a broken head as `deno fmt` does.

The module `long-names.eff` in a deep directory of `fixtures/emit/forms/` has
long names and long strings. It covers seven forms that `deno fmt` rewrote: a
selector test of a `match` arm, a `Schema.Literal`, a tagged struct, a type
alias, and a service header. Two more forms are a `Service.use` arrow and a
`catchTags` key. All seven reach the fixed point. The extreme-identifier
regression also checks the six formerly excluded forms: error type arguments,
struct fields, function names, member accesses, service bindings, and parameter
annotations. It covers 274 generated modules at wrapping boundaries, including
optional fields and Schema constructors. The checks verify formatting, strict TypeScript,
execution, evaluation once, and source mappings. The ledger in
`docs/language-rules.md` records the layout rules.

The module `conditional-chains.eff` in `fixtures/emit/forms/` has `match` and
`if` chains with a long test after the first. Then `deno fmt` joins the earlier
links on the first line when that line fits. The module also has the cases where
the join does not happen.

The slow tests copy a fixture project to a temporary directory and build there.
They check the emitted code with `deno check` under `effect@4.1.2` with strict
settings. They run the emitted code with `deno run`. They need the npm package
in the Deno cache, so the first run needs network access.

To change the output on purpose, edit the emitter and run
`deno task golden:update`. Then read the diff of `fixtures/golden/`.

## Using the span table and the source map

`buildSpanTable(emitted)` returns the span table of one emitted module. The
table holds the generated ranges with their source spans, nested from the
outside in.

`offsetOfGenerated(table, line, column)` returns the zero-based offset of a
generated position, or `undefined`. The line and the column are one-based, in
UTF-16 units. `mapOffset(table, offset)` returns the source span of an offset,
or `undefined`. The innermost record that contains the offset wins. An offset
outside every record has no span. The header and the imports are outside every record.

`buildSourceMap(table, sourceTexts)` returns a version 3 source map as
a `Result`. The `sourceTexts` value maps each source path to its text.
`serializeSourceMap(map)` returns the text of the `.ts.map` file. The emitted
`.ts` text ends with the line `//# sourceMappingURL=<file>.map`, so a written
`.ts.map` file takes effect. `encodeVlq` is the base64 VLQ coding. The package
has no map decoder: the tests read a map with `tests/support/source_map_decoder.ts`.

## Using the TypeScript error mapping

`parseDenoCheck(text, root)` reads the text that `deno check` prints. It returns
the TypeScript diagnostics, each with a root-relative file, a one-based line and
column, the TypeScript code, the message, and the detail lines. Lines that belong to no diagnostic
go to `other`.

`mapTscDiagnostic(diagnostic, tables)` maps one diagnostic. The `tables` value
maps each generated path, such as `main.ts`, to its span table. The result has
one of two tags:

| Tag         | Meaning                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `source`    | The position lies inside a printed node. The result has the innermost source span. This probably means a defect of the emitter.        |
| `generated` | The file has no span table, or the position lies outside every record. The result keeps the generated position.                         |

A host entry is TypeScript outside the generated files. The tool does not check
it. The project runs `deno check` on its own host entry.

## Using the program

`Program(root)` holds the state of one project across revisions.
`program.update({ set, remove })` applies file changes and starts a revision.
The `set` value maps root-relative paths to texts. The `remove` value lists
deleted paths.

`Program(undefined)` selects the default root. `program.update(undefined)` starts an unchanged revision.
`program.counts()` returns the current parse, check, and lowering counts.

The program reads its files only from these calls, so it needs no `SourceHost`.
Every `.eff` file in the set is an entry. The call returns a `Result`. A missing
or invalid `effektive.json` is an error value, and no revision starts.

A `Revision` answers frontend queries for each module name: `checkedModule` and
`lowered`. `TypeScriptOutputs` separately answers `emitted(revision, name)`,
`spanTable(revision, name)`, and `sourceMap(revision, name)`. The revision also holds `diagnostics`,
`interfaceHash`, and `rechecked`. The `rechecked` list names the modules that
this revision checked again, in topological order.

A `Revision` also answers read-only queries for the editor and the adapters, so
a caller needs no access to the project or the checker state. The readonly properties
`root`, `config`, `types`, and `analysisDiagnostics` give the project root, the
project configuration, the read-only type table (`TypeReader`), and the
diagnostics of the analysis. `moduleInfos()` lists the module infos in discovery
order, and `moduleNames()` lists the names in topological order.
`moduleInfo(name)`, `moduleInfoAt(path)`, `checkedModuleAt(path)`,
`resolution(name)`, `imports(name)`, and `declEntry(id)` look up one item.

The IR, the emitted text, the span table, and the source map are computed on
first use. A module that is not checked again and not lowered again returns the
same objects as in the revision before.

The program has three memos. The parse memo keeps the syntax tree of a file
whose text is equal. The check memo keeps a checked module when its key is
equal. The lowering memo keeps the IR when the lowering key is equal.
The output cache uses the reused lowering-result object as a weak key, keeping
text and maps reusable without retaining old revisions.

The check key includes the module text, path, project configuration, and
analysis diagnostics for that file. It also includes the interface hashes and
exported ambient effects of the modules it reaches. A function can pass an
ambient effect to a caller even when its own module has no architecture rule.
For example, adding `sleep(1ms)` to a helper can cause a `forbidClock` diagnostic
in an indirect caller without changing the helper's signature.

The program calls the same per-module steps as `checkAnalysis`, in the same
order. The test `tests/db_test.ts` compares incremental and fresh checks after
each edit in a sequence. The CLI watch scenario in
`tests/e2e/cli_slow_test.ts` checks that the indirect Clock diagnostic appears
after an edit and clears after the repair.

The lowering key holds the hash of the full interface payload of each reached
module. The IR import of a module carries source spans of the imported
declarations. An edit that only moves such a declaration keeps the interface
hash, so the importer is not checked again. The program builds the interface of
the importer again and lowers the importer again.

All revisions share append-only interned storage, so reused modules keep valid type references.
Each successful update forks the alias and error-record definition maps before checking.
The revision retains that table for editor queries and lazy lowering.
An earlier revision therefore keeps its original definitions even when its first output query follows a later edit.

A reused checked module keeps its original object and `declarations.env.table` from its last check.
`Revision.types` gives the definition view for the current revision.
`TypeReader.size()` counts all nodes in shared storage, including nodes that later revisions or delayed lowering add.
Tables have no parent link or revision-history collection.
Cached modules and caller-retained objects can keep earlier definition maps alive.
Measurement M4 records memory over edits; it does not establish a byte bound.

`src/core/mod.ts` re-exports the program and the pipeline functions. It also
re-exports the span table and source map builders, the `deno check` parser and
mapper, and the diagnostic types with `describeCode`. The IR types are in the
list too. No entry point exports `parse`, `printTree`,
`analyzeProject`, `checkAnalysis`, `checkModuleDeclarations`, `buildInterface`,
or `validateModule`. The package keeps each in its source module only.

## Using the command line

Run `deno task effektive <command> [root] [flags]` from the repository root. The
task runs in the repository directory, so pass an explicit root, for example
`fixtures/examples`. The default root is the current directory.

| Command                                       | What it does                                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `deno task effektive check [root]`            | Prints the diagnostics of the project. Add `--pretty` to print source excerpts, carets, inline related notes, and repair/typo hints. |
| `deno task effektive check [root] --fix`      | Adds the missing entries to the written `fails` and `with` clauses of functions. Adds parentheses around a bare arrow parameter. Writes an explicit value for a shorthand record field. Lists the methods of a bare service in a `with` clause. Removes an `unknown` annotation that `type-mismatch/016` reports. Replaces each wrong arrow: `=>` on a function that runs effects becomes `~>`, and `~>` on a function that runs no effect becomes `=>`. Writes the changed `.eff` files, then prints the remaining diagnostics. It writes no `.ts` file. It writes only names that the module can see, and it adds no import. |
| `deno task effektive check [root] --json`     | Prints the diagnostics of the project as one JSON object, and nothing else on stdout. See [JSON diagnostics](#json-diagnostics). `--fix` is allowed. `--pretty`, `--matrix`, and `--audit-host` are a usage error. |
| `deno task effektive check [root] --matrix`   | Checks the project and, when no diagnostic is reported, prints the checked-contract Axiomatic Design FR × DP coupling matrix. |
| `deno task effektive check [root] --audit-host` | Audits hand-written host TypeScript files in the project for FFI type escapes (`as any`, `as never`, `as unknown as`, `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`). |
| `deno task effektive build [root] [--pretty]`  | Also writes `<module>.ts` and `<module>.ts.map` next to each source for each module that no error blocks. |
| `deno task effektive build [root] --tsc`      | Also runs `deno check` over the written files, and maps each error to the source.    |
| `deno task effektive watch [root] [--tsc] [--pretty]` | Builds once, then builds again after each change of a source file, and after a change of the files that a nested project owns. It prints the modules that it checked. |
| `deno task effektive --version` or `-V`       | Prints `effektive <version>`, the version of `deno.json`, and exits 0.                                    |
| `deno task effektive interface [root]`        | Checks the project and prints its canonical span-free JSON contract interface snapshot to stdout.         |
| `deno task effektive diff <before> [after] [--fail-on-major] [--host]` | Compares two project directories or JSON interface snapshots and classifies every exported contract change as `PATCH`, `MINOR`, or `MAJOR`. With `--fail-on-major`, exits 1 on any `MAJOR` breaking change. `--host` also reports as `MAJOR` the [TypeScript caller changes](#typescript-caller-changes). |
| `deno task effektive test [root] [--seed <N>] [--samples <N>] [--paths] [--emit <path>] [--case <file>] [--json]` | Generates and runs an isolated, offline Effect 4.1.2 deterministic replay harness over all exported functions using virtual `TestClock`, seeded `Random.withSeed`, `Arbitrary.schema` (with tight interval/length bounds from IR `where` predicates), and deterministic `readonly`-memoized service stubs. Verifies zero defects, closed declared `fails` tags, `Schema.is` conformance, and bit-for-bit replay determinism (`Equal.equals` + identical virtual elapsed milliseconds). `--emit <path>` (or `-` for stdout) writes the standalone TypeScript harness without executing it; `--json` outputs the machine-readable report. Exits `1` if any export fails, printing the `--seed` and `--samples` flags that reproduce the failure and the failing input. A passing export whose samples all gave a declared failure prints `no sample succeeded`. `--paths` adds cases after the samples. Each required service method fails with each error in its `fails` clause. After 1000 failures in one run, the service recovers. A failure case that reaches the clock limit is a note, not a failed export. `--paths` reports `not generated` for an error without a project declaration or with a non-data field. If the body decodes an `unknown` parameter with one schema type, `--paths` also draws inputs from the encoded type. The printed flags of an added case include `--paths`. |

`test --case <file>` runs one export with the arguments of a JSON file, such as
`{ "export": "m#run", "arguments": [{ "n": 1 }] }`. The command reads the path
from the current directory, and uses the generated services and `--seed`. A
parameter of type `unknown` accepts each JSON value, and another argument must
match the type of its parameter. An argument that holds an `Option` value or a
secret value never matches. `--case` works with `--json`, but not with `--paths`,
`--samples`, or `--emit`. A file, export, or argument count that the command
cannot use is a usage error.

`diff` also compares each type, error, and service that an export reaches but does not export, in the module that declares
it. Such a change has the level of the same change on an exported declaration, and a declaration that only one side reaches
is not an addition or a removal. A lifecycle that starts to govern a state that existed before is `MAJOR`.

A change of the replayability marker of a service method is `MAJOR` in both directions. A weaker marker breaks a caller
that retries or races the method. After a stronger marker, a source `layer` can stop compiling, and each host Layer must
obey the rule of the new marker.

A change from effect (`~>`) to pure (`=>`) is `MINOR` without `--host`. Its summary says that a TypeScript caller that
runs the result as an Effect stops compiling.

The root is the project directory with `effektive.json`. The modules are the
`.eff` files under the root, found by a recursive walk. The walk skips
directories whose names start with `.` and directories named `node_modules`. The walk reads a directory once. It
skips a link to a directory that it already visited, and a link to a directory
outside the root.

The tool resolves the project root before it checks containment. A symbolic link
that aliases the project root is supported. Source and configuration file links
can resolve only inside that canonical root. An external or dangling file link
causes a read error. Internal file links remain supported.

The `build` command writes a module only when the module has no error and every
module that it imports, directly or through other imports, is also written. The generated file of a module with an
error is not written, so no written file imports a missing file. In an import
cycle, one error stops every module of the cycle. The `watch` command leaves the
last written file of a stopped module on disk. When a module leaves the project,
for example after a rename, `watch` removes its `<module>.ts` and the map. It prints `removed: <path>` on stderr for each
file. It removes the `.ts` file only when its first line is the emitter header
of that source file, by the rule in the next paragraph. It removes the map only
together with the `.ts` file. The `build` command never removes a file.

An existing `.ts` file blocks the write when its first line is not the emitter
header of the same source file. The tool then writes neither file and reports
`error: cannot write <path>: the file exists and is not generated from <source>. Move or delete it.`
The header names the source relative to the project root that wrote it. A
header from another root names the same file when the absolute source path ends
with `/` and the header path. For example, after a user adds
`sub/effektive.json`, the project in `sub/` replaces `sub/x.ts` whose header
names `sub/x.eff`.

The tool checks both `.ts` and `.ts.map` targets before it writes either file.
Root-relative target paths use `/` separators and reject backslashes.
Each target rejects empty, `.`, and `..` lexical components. Each existing
component must resolve inside the canonical project root. A dangling symbolic
link causes a refusal.

The tool applies the same checks before it reads or
removes a stale target. Internal directory links and a project-root alias remain
supported.

These checks do not isolate hard links. They cannot prevent concurrent filesystem
replacement.

A directory under the root that holds its own `effektive.json` is a nested
project. The walk still reads its `.eff` files, so the outer project checks them
and prints their diagnostics. But `build` and `watch` of the outer project do
not write or remove the outputs of those modules, as the language server does.
Build the nested project from its own root. When a nested `effektive.json`
disappears, `watch` builds again and writes those outputs.

A diagnostic prints as `path:line:column: error code: message`. The path is
relative to the root. The line and the column are one-based, and the column
counts UTF-16 code units. The tool sorts the diagnostic lines by path,
position, and code.

A diagnostic can have related locations, such as the first declaration of a
duplicate name. The tool prints one note line for each related location,
directly after its diagnostic line, as `path:line:column: note: message`. The
note lines keep the order of the related locations. They do not join the sort.
The summary counts diagnostics, not note lines.

The message is one line. Stdout holds only diagnostics and their note lines,
except for `--help` (usage), `--version`, `check --matrix` (the design matrix
when no diagnostic is reported), `interface` (canonical JSON contract snapshot),
and `diff` (SemVer contract diff report). With `--pretty`, diagnostics render across
multiple lines with source excerpts, span carets, inline related notes, and
specific `Hint:` lines (or code-level repairs from `repairCode`). A summary line
and all other messages go to stderr.

The exit code is 0 when there is no diagnostic. It is 1 when there is at least
one diagnostic or a build step fails. It is 2 for a usage or configuration
error. It is 3 for an internal error, which is an unexpected throw. The tool
prints one `effektive: internal error: <message>` line to stderr for it. A
failed build step is a failed write, or a `deno check` that cannot run or that
fails with no diagnostic. A usage error is a missing or unknown command, an
unknown flag, an extra argument, a missing root directory, or a root that is a
file. A configuration error is a missing or invalid `effektive.json`, or a read
error in the root.

`build` writes a module only when it has no error. A module with an error keeps
its last good `.ts` and `.ts.map` files. The tool writes a file only when its
text changes.

`--tsc` runs `deno check` with a generated configuration. The configuration sets
strict mode, `exactOptionalPropertyTypes`, and `noUncheckedIndexedAccess`. It
maps `effect` and `@effect/platform-node` to their pinned 4.1.2 packages. The
tool writes the configuration and the pinned lockfile `src/cli/target_lock.json`
to a temporary directory and removes both after the run. It passes `--lock=` with
that lockfile, so the transitive packages stay at fixed versions. The project
directory gets no new file. The lockfile covers only this check, so a
project needs its own lockfile for its own `deno run`.

The `fixtures/host-adapter-files/` project shows a typed adapter for
`effect/FileSystem`. `files.eff` declares the `Files.read` operation and the
`FileReadError` error. `files-live.ts` is a host layer that imports the generated
`files.ts`. It validates the path, maps package failures to that error, and
supplies the Node file system layer. The slow CLI test runs a successful read
and both missing and invalid paths. Other ecosystem packages still need
adapters with their own declared contracts.

The tool skips `deno check` when the build has an error. A source error prints
at the `.eff` position. A generated error prints at the generated position.
Both use the code `TS<number>`.

A line that belongs to no diagnostic goes to stderr. Any `deno check` diagnostic
gives exit code 1.

`watch` reads the root again after each batch of file events and every second as
a fallback when the platform does not deliver events. It gives the program the
files that changed. When no file changed, it prints nothing. A batch joins the
events that arrive within 100 milliseconds of the previous event.

After each build, `watch` prints `rechecked: <modules>` to stderr, then the
diagnostics. A broken `effektive.json` prints an error, and the loop goes on. At
start, a broken `effektive.json` gives exit code 2. With `--tsc`, `watch` runs
`deno check` only after a change to the Effektive sources. Additions, removals and polling scans follow the
same rule. Source or project-configuration errors continue to prevent target
checking. The loop takes its event source as a parameter, so a fast test drives
it with a fake source.

`main(args, io)` in `src/cli/main.ts` returns the exit code. The `io` value
gives the stdout and stderr writers, the file system, the `deno check` runner,
and the watch source. The fast tests in `tests/cli_test.ts` run `main` with
in-memory doubles from `tests/cli_helpers.ts`. The slow tests in
`tests/cli_slow_test.ts` run the real tool.

### TypeScript caller changes

`diff --host` reports these three changes as `MAJOR`. A strict TypeScript caller of the generated files does not compile after
each of them:

1. A function changes from effect (`~>`) to pure (`=>`). A caller that runs the result as an Effect stops compiling.
2. A function loses a failure. A caller that handles the tag, for example with `Effect.catchTag`, stops compiling.
3. The project turns on `nominalBrands`. A caller that passes a plain value for a branded type stops compiling.

These three classes are the whole scope. `--host` is not a full TypeScript analysis. The interface snapshot records
`nominalBrands` only when it is on. A snapshot from an older version does not hold the setting, so `--host` treats it as off.

### JSON diagnostics

`check --json` writes one object to stdout. Stderr and the exit codes are the same as for `check`.

```json
{
  "diagnostics": [{
    "code": "requirement-contract/001",
    "message": "the body requires S.op, which the `with` clause does not list",
    "path": "a.eff",
    "line": 8,
    "column": 3,
    "endLine": 8,
    "endColumn": 9,
    "hint": "Add the listed service methods to the `with` clause, or remove their use.",
    "related": [{
      "path": "a.eff",
      "line": 8,
      "column": 3,
      "endLine": 8,
      "endColumn": 9,
      "message": "requires `S.op` here"
    }]
  }]
}
```

The diagnostics have the order of the text output. `hint` is the text that `--pretty` prints after `Hint:`. A path is relative to
the root. Lines and columns are one-based, and a column counts UTF-16 code units. `endLine` and `endColumn` give the position
after the last character. A project without diagnostics gives `{"diagnostics": []}`.

## Language server

The language server is in `src/lsp/`. It wraps `Program` from the core. Run
`deno task lsp` from the repository root to start it. The task runs
`deno run --allow-read --allow-write src/lsp/main.ts`.

The server talks to its client over standard input and output. A message is a
frame: a `Content-Length: <n>` header line, an empty line, and a JSON body of
`n` bytes. The server writes only frames to stdout. It writes log text to stderr
or sends `window/logMessage`.

The `exit` notification ends the process. End of input ends it too. The exit
code is 0 after `shutdown` and 1 without it.

### Capabilities

The server announces `positionEncoding: "utf-16"`. It supports these features.

- Incremental text sync. A change event without a range replaces the whole text.
- Diagnostics. The server publishes `textDocument/publishDiagnostics` after each
  compile. The `code` field holds the code of the diagnostic, for example
  `failure-contract/001`. The `source` field is `effektive`.
- Hover. The text has the source contract of the node. On the name of a function
  or constant, it also has the backend type, which is the TypeScript signature
  that the emitter prints. When the module has errors, the backend line says
  that it is not available. On a function name, the contract reads
  `name(params) => Result` for a pure function and
  `name(params) ~> Result fails ... with ...` for an effect function.
- Definition. The server resolves types, errors, services, values,
  service methods, and local bindings. A builtin, a builtin type, and a field have no definition.
- Document symbols. The result lists the declarations of the file in source
  order, with service methods as children. A file with syntax errors still has a
  symbol for each declaration whose name parsed.
- References. Declarations, imports and uses share resolver identities across
  the project, including local bindings and service-method capabilities. The
  request honors `context.includeDeclaration`.
- Rename. Prepare-rename identifies source-origin symbols. Rename returns
  versioned `documentChanges`, rejects invalid names, capture and conflicts, and
  re-resolves edits before returning them. Builtin names and structural
  fields cannot be renamed. Generated TypeScript is rebuilt through save/build.
- Completion. Visible locals, module/imported names, applicable builtins/types,
  record fields and service methods respect scope, context, shadowing and
  partially typed names. The trigger character is `.`. There are no automatic
  imports.
- Signature help. The server answers `textDocument/signatureHelp` for ordinary
  calls, with the trigger characters `(` and `,`. The result has the checked
  contract of the callee and the active parameter.
- Full semantic tokens. A fixed legend includes declaration and readonly
  modifiers; lexical fallback covers broken regions. There are no delta tokens.
- Contract quick fixes. Missing entries of a written `fails` clause and of a
  written or closed `with` clause come from checked body effects. An omitted
  `fails` clause is inferred, so no fix adds one. A fix adds missing service methods
  to a written `with` clause (or inserts a `with` clause on an export whose
  omitted set is closed). Reliable written inline contracts receive validated
  source edits that preserve existing entries. Diagnostic prose is not parsed.
- Repair quick fixes. They replace a wrong arrow, add parentheses around a bare
  arrow parameter, expand a shorthand record field, rewrite a retired `imports`
  header, write the methods of a bare service in a requirement list
  (`requirement-contract/005`), and omit an `unknown` annotation
  (`type-mismatch/016`) whose span holds no comment.
- Clause actions. A code action of the kind `refactor.rewrite` writes the
  inferred failure set of a function as a `fails` clause. The action writes
  `never` for an empty set. Contract quick fixes have the kind `quickfix`. A request
  with `context.only` gets only the kinds that it names.
- Inlay hints. A function with an inferred parameter type shows `: <type>` after
  the parameter name, and a function with an inferred, non-empty `fails` or
  `with` set shows the inferred part, as the hover prints it, before the arrow. For an export, the failure hint appears after the result type and
  before a written `with` clause. Inline arrows and functions with errors have
  no hint. An architecture diagnostic (`requirement-contract/004`) does not
  remove a hint, because the checker computes it from complete inferred sets.

Diagnostics follow a fixed order. The server publishes the open documents of the
project first, sorted by path. An open document gets a message when the compile
used a new version of it or when its list changed. The server then publishes
each closed file whose list changed. A file with an unchanged list and no new
version gets no message.

### Custom methods

The names are in `src/lsp/protocol.ts`. Each request takes the params
`{ textDocument: { uri } }`. The URI selects the project, as for every other
request.

| Method                          | Kind         | Result                                                                                                                                                                                                       |
| ------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `effektive/generatedTypeScript` | Request      | `{ text, stale }` or `null`. The text is the emitted module. When the module has errors, the text is the last good output and `stale` is true. The result is `null` if it never emitted.                     |
| `effektive/generatedChanged`    | Notification | The params are `{ uri }`, the URI of the `.eff` source. The first `effektive/generatedTypeScript` request for a module subscribes it. The server sends this message when its text or its stale flag changes. |
| `effektive/closeGenerated`      | Notification | The params are `{ uri }`. The client sends it when the user closes the generated view of a module. The server then stops sending `effektive/generatedChanged` for that module. |
| `effektive/stats`               | Request      | `{ revision, rechecked, counts, delta, typeTableSize, memory }`, or `null` for a document with no project. |

In the `effektive/stats` result, `rechecked` lists the modules that the last
compile checked again. The `counts` value holds the cumulative query counts
`parses`, `checks`, `lowerings`, and `emits`. The `delta` value holds
`interfaceChanged` and `modeChanged`, the modules whose interface hash or mode
map changed in the last compile. The `typeTableSize` value counts interned type
nodes. The `memory` value holds `rss` and `heapUsed` in bytes. Neither metric
establishes a memory bound.

### Options

The client passes `initializationOptions` with the `initialize` request. Both
options are optional.

| Option        | Default | Meaning                                                                                            |
| ------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `debounceMs`  | `0`     | A finite number of at least 0. The delay in milliseconds before the server compiles after an edit. |
| `writeOnSave` | `true`  | A boolean. When true, a save writes the `.ts` and `.ts.map` files that `build` would write.        |

A missing or invalid value takes the default. The server logs an invalid value.
A request on a project with unsaved changes compiles first, so an answer never
comes from an old revision.

### Projects, save, and configuration errors

A project is a directory with an `effektive.json` file. When a document opens,
the server walks up from its directory to the nearest `effektive.json`. It keeps
one `Program` for each project root. A document with no project gets no
diagnostics, and its requests return `null`.

A project reads every file under its root, also the files of a nested project.
It publishes the diagnostics of a closed file only when it owns the file: no
directory between the root and the file holds its own `effektive.json`. So a
closed file of a nested project gets no diagnostics until a file of that
project opens. An open document is always published by its own project.

An open document overrides the disk text of its path. When the document closes,
the server reads the disk text again. Out-of-order document changes are ignored.
Rename and code-action edits are withheld if the project configuration is
invalid or any loaded source text differs from the current overlay or disk. Open
documents receive their current version in each workspace edit; closed documents
use a null version. The client sends `workspace/didChangeWatchedFiles` for
changes on disk. The server ignores such an event for an open document, because
the editor owns that text.

After a watched-file event for any `effektive.json`, the server searches the
nearest project of each open document again. When it finds a different project,
the document moves there with its text and version. An open document that has
no project yet joins the project that the search finds, also with its text and
version. When it finds no project for a document of a project, the document
stays in that project, and the project shows the diagnostic for a missing
`effektive.json`. A project that lost its `effektive.json` and keeps no
open document is removed. The server clears the diagnostics that the project
published. Each project also clears the diagnostics that it published for a
file that it no longer owns. Each project that owns such a file then publishes
its own diagnostics for it.

A save round starts on `textDocument/didSave` of an `.eff` file, and
on a watched-file event for the `effektive.json` of a project, because the
client sends no `didSave` for that file. This includes a project that the event
creates. The server does nothing when `writeOnSave` is false. `writeOnSave`
comes from the initialization options, so a change takes effect after a restart
of the server.

The round uses disk texts only. Unsaved text of an open document never reaches
a generated file. On the first round, the server creates a second `Program`
for disk texts. It reads the whole project on every round. If the inputs
are unchanged, it reuses the last disk result and still checks the generated
files. It writes the modules that `build` would write. A module must have no
errors, and its imported `.eff` modules must also be writable. The server
writes a file when the generated text differs from the file on disk or the file
is missing. This lets an unchanged save repair a deleted or partly written
output.

A module with an error keeps its last good `.ts` and `.ts.map` files, as `build`
does. When a module left the project since an earlier round of the session, the
round removes its files, as `watch` does. A project writes and removes only the
outputs of modules that have no nearer `effektive.json`. The round logs each
written and removed path at type 4 and each module that it holds back, with the
reason, once at type 3. A read, write, or configuration error goes to
`window/logMessage` at type 1. A concurrent `effektive watch` or `build` on the
same project can interleave its writes with the round.

When `effektive.json` is missing or invalid, the server publishes one diagnostic
on `effektive.json`, at line 0 and character 0. It keeps the last good revision
for hover, definition, symbols, and generated text. It keeps the published
diagnostics of the other files. The next good update clears the configuration
diagnostic. Before the first good revision, hover, definition, and generated
text return `null`. Document symbols parse the file on its own, and
`effektive/stats` returns revision 0.

### Known limits

- The server has no cancellation inside the core. `Program.update` runs as one
  synchronous call, and the server handles one message at a time (the 2026-10-16
  language server plan in git history records the rationale).
- Nested projects have partial support. Each open document belongs to its
  nearest project, and only the owning project publishes the diagnostics of a
  closed file. The disk walk of an outer project also reads the files of an
  inner project, so one file can belong to two programs. A
  save round of the outer project does not write or remove the outputs of the
  inner project. The `build` and `watch` commands follow the same rule.
- A generated `.ts` file has no go-to-definition into the `.eff` source.
- Rename edits Effektive source references only; it does not rename
  TypeScript host code. Completion does not add imports, semantic tokens have no
  delta mode, and quick fixes target reliable written inline function contracts
  only. See [editor queries](editor.md).

## VS Code client

The client is in `editors/vscode/`. It is plain JavaScript. The packaged VSIX
includes the bundled language server and client runtime dependencies, and
requires Deno 2.9.9 or a later 2.9 version. It starts the bundled server by default, adds syntax
highlighting, and adds the command `Effektive: Show Generated TypeScript`. See
[local installation](installation.md) for artifact builds and installation; its
README lists settings and development overrides.

For development, run `npm ci` once in `editors/vscode`, set
`effektive.server.repository` to the checkout, and start VS Code with the
extension and example files. Replace `<repo>` with the path of this repository.

```sh
code --extensionDevelopmentPath=<repo>/editors/vscode <repo>/fixtures/examples
```

Fast client tests check settings, grammar, methods, and startup failures. The
portable installation slow test checks reproducible archives and offline startup
outside the checkout. `deno task test:vscode` separately installs the VSIX into
isolated VS Code directories and exercises editor providers, generated output,
save, recovery, and restart. Automated evidence and manual acceptance remain
separate.

## Playground

The playground is a static page in `playground/`. It runs the compiler in the
browser. Edit an example to see diagnostics and generated TypeScript. Hover
over a name to see its contract and backend type. If a module has errors, the
TypeScript pane keeps any previous successful output and identifies it as stale.
The page does not run the generated code. File switches preserve edits and
undo history. A reload discards them.

Run `deno task playground:serve` and open `http://127.0.0.1:8790/`. The task
builds the page first. `deno task playground:build [outDir]` only writes the
files. The default output directory is `playground/dist/`, which git ignores.
The build removes the output directory first, so it refuses every directory of
the repository except `playground/dist/`.

The build uses `deno bundle` with the CodeMirror 6 packages that `deno.json`
pins. Highlighting uses the compiler's tokens. Comments and valid line breaks
in a refinement do not prevent the page from highlighting `where`.

The status bar shows the cursor position, the contract at the cursor, and the
compile time. From 720 pixels, it also compares the source with its current
generated TypeScript by counting code characters. Whitespace and whole-line
comments do not count.

Below 720 pixels, use the bottom tabs to switch between Source, Problems, and
TypeScript. The status bar reserves two lines for the contract, which keeps the
editor height steady when the contract changes. When a contract is visible,
press Tab from the source editor to focus it. Scroll to read a longer contract.
From 720 pixels, the source and TypeScript panes sit side by side. The Problems
panel appears below them when there are diagnostics. From 1024 pixels, the file
tabs sit in a left sidebar. The URL hash selects a file, such as `#users.eff`.
Use browser Back to return to an earlier file selection.

Fast tests cover the compile facade, the highlighter, and the page model
without a browser. The slow test `tests/playground_build_slow_test.ts` runs
the build. Run `deno task test:browser` for the headless Chromium scenarios.
They check diagnostics, recovery, hover, keyboard focus, refinement
highlighting, layout, and file history. See [testing](testing.md#end-to-end-scenarios)
for the evidence and its limits.

Historical API migration notes between earlier versions of the frontend,
TypeScript, and IR APIs are preserved in git history (see also
[CHANGELOG.md](../CHANGELOG.md)).
