// Diagnostics are data. Each code has one entry in the registry below.
// A part registers only the codes that it emits.

import { compareSpans, type Span } from "./source.ts";
import { emptySet } from "./runtime.ts";
import { compareText } from "./util.ts";

type Category =
  | "syntax"
  | "unknown-name"
  | "type-mismatch"
  | "failure-contract"
  | "requirement-contract"
  | "execution-mode"
  | "pattern"
  | "declaration"
  | "module"
  | "sealed"
  | "secret"
  | "lifecycle"
  | "refinement"
  | "validation";

export type Severity = "error";

/**
 * The registry. A code is `<category>/<three digits>`. The category is the
 * part before the slash.
 */
export const DIAGNOSTIC_CODES = {
  "syntax/001": {
    description:
      "The source contains a character that the language does not use.",
    repair:
      "Delete the character, or replace it with a character that the language uses.",
  },
  "syntax/002": {
    description: "A string literal has no closing quote on its line.",
    repair: "Write the closing quote on the line of the opening quote.",
  },
  "syntax/003": {
    description:
      "A string literal contains an escape sequence or a raw control character that JSON does not allow.",
    repair:
      "Replace the escape sequence or the raw control character with a JSON escape sequence.",
  },
  "syntax/004": {
    description:
      "A block comment has no closing marker before the end of the file.",
    repair: "Write the closing `*/` before the end of the file.",
  },
  "syntax/005": {
    description:
      "A number literal is not a finite value, or a duration literal exceeds the largest safe integer in milliseconds.",
    repair:
      "Write a finite number, or a duration that is at most the largest safe integer in milliseconds.",
  },
  "syntax/006": {
    description: "A number literal is malformed.",
    repair:
      "Remove the leading zero or the unknown suffix, and write a valid number or duration literal.",
  },
  "syntax/007": {
    description: "A reserved JavaScript word is used as an identifier.",
    repair:
      "Rename the identifier so that it is not a reserved JavaScript word.",
  },
  "syntax/008": {
    description:
      "The parser expected a token or a construct that is not present.",
    repair: "Add the token or the construct that the message names.",
  },
  "syntax/009": {
    description:
      "The parser found a token that cannot start or continue a construct.",
    repair:
      "Remove the token that cannot continue the construct, or reduce the nesting depth.",
  },
  "syntax/010": {
    description:
      "A unary `+` is used, or a block item after the first starts with `-`. The unary operators are `-` and `!`.",
    repair:
      "Remove the unary `+`. Write a block item that starts with `-` as `(-x)`.",
  },
  "syntax/011": {
    description: "A pattern is not one of the supported flat forms.",
    repair: "Rewrite the pattern as a flat form that the language supports.",
  },
  "syntax/014": {
    description:
      "A record expression has a spread that is not the first and only spread.",
    repair: "Keep one spread in the record expression, and write it first.",
  },
  "unknown-name/001": {
    description:
      "A name in an expression, a type, or a clause has no declaration or binding in scope.",
    repair: "Declare the name, import it, or correct its spelling.",
  },
  "unknown-name/002": {
    description:
      "An import names a declaration that the module does not have, or one that it does not export.",
    repair:
      "Export the declaration from its module, or import a name that the module exports.",
  },
  "unknown-name/003": {
    description: "A service has no method with the given name.",
    repair:
      "Call a method that the service declares, or add the method to the service.",
  },
  "unknown-name/004": {
    description:
      "A name resolves to a declaration of the wrong kind for its position, or a builtin appears outside a call.",
    repair:
      "Use a name of the kind that the position needs, and call a builtin directly.",
  },
  "unknown-name/005": {
    description: "An expression calls the removed builtin `provide`.",
    repair:
      "Export the layer, and supply it in the host entry with `Effect.provide`.",
  },
  "syntax/017": {
    description: "A parameter of an arrow has no parentheses.",
    repair: "Put parentheses around the arrow parameter.",
  },
  "syntax/018": {
    description: "A record field has no explicit value.",
    repair: "Write a field name and its value, as in `id: id`.",
  },
  "syntax/019": {
    description: "A local binding destructures a record.",
    repair: "Bind the record once and read each selected field in order.",
  },
  "syntax/020": {
    description:
      "Source uses the retired `??` operator or `null` outside Schema wire codecs.",
    repair:
      "Use `Option<T>` (`Some`/`None`) with an exhaustive `match` in domain code and `schemaNullable(...)` at wire boundaries.",
  },
  "syntax/021": {
    description: "An import uses the retired header form `imports S from`.",
    repair:
      'Write `import { S } from "p"`, and list the service methods in the `with` clause of each export.',
  },
  "type-mismatch/001": {
    description:
      "A type has the wrong number of type arguments, or a name that takes no type arguments has some.",
    repair: "Write the number of type arguments that the type takes, or none.",
  },
  "type-mismatch/002": {
    description:
      "void appears as a record field, an array element, or a tuple element.",
    repair:
      "Remove `void` from the record field, array element, or tuple element.",
  },
  "type-mismatch/003": {
    description:
      "A value has a type that does not fit the type that its context expects: an argument, a result, a binding annotation, a field, or a branch.",
    repair: "Change the value, or the expected type, so that the value fits.",
  },
  "type-mismatch/004": {
    description:
      "A call, a constructor, or a prelude function gets the wrong number of arguments.",
    repair: "Pass the number of arguments that the callee declares.",
  },
  "type-mismatch/005": {
    description:
      "A record construction or update has a missing, duplicate, or unknown field, or an update has a base that is not a record.",
    repair:
      "Give each field of the record type once, and name only fields that it declares.",
  },
  "type-mismatch/006": {
    description:
      "A field read names a field that the record type does not have, or reads a field of a value that is not a record.",
    repair:
      "Read a field that the record type declares, from a value that is a record.",
  },
  "type-mismatch/007": {
    description:
      "An operator or a condition gets an operand of the wrong type. Conditions must be boolean.",
    repair:
      "Give the operator an operand of the type that it needs, and use a boolean condition.",
  },
  "type-mismatch/008": {
    description:
      "A call names a value that is not a function, or a service method appears where it is not called.",
    repair: "Call a function, and call each service method that you use.",
  },
  "type-mismatch/009": {
    description:
      "The branches of an if, a match, or a try have no common result type.",
    repair: "Give every branch a result type that fits one common type.",
  },
  "type-mismatch/010": {
    description:
      "A prelude function or constructor gets an argument that it does not accept: fail, retry, an identity constructor, or a collection builtin.",
    repair:
      "Pass the prelude function or constructor an argument of the kind that it accepts.",
  },
  "type-mismatch/011": {
    description:
      "A callback parameter has no concrete type and its element type cannot be inferred.",
    repair: "Annotate the callback parameter with a concrete type.",
  },
  "type-mismatch/012": {
    description:
      "A bracket literal lacks an expected type for an empty list or has incompatible element types or tuple length.",
    repair:
      "Give the bracket literal an expected type, and use compatible element types.",
  },
  "type-mismatch/013": {
    description:
      "A value does not prove the required refinement, or the bounded solver cannot decide its obligation.",
    repair:
      "Prove the predicate before the use, or convert the value to its plain body type.",
  },
  "type-mismatch/014": {
    description:
      "Uses of one inferred input require conflicting types or identities.",
    repair: "Use the inferred input with one type, or annotate the input.",
  },
  "type-mismatch/015": {
    description:
      "A pipeline stage calls an ordinary function, service method, identity constructor, or builtin with a retired stage.",
    repair:
      "Write a direct call for the function, service method, identity constructor, or builtin. For a service method, evaluate the pipeline input in a local binding first.",
  },
  "type-mismatch/016": {
    description:
      "A checked entry input writes `unknown` where omission gives the same validation.",
    repair: "Omit the `unknown` annotation for the checked entry input.",
  },
  "failure-contract/001": {
    description:
      "The body of a function with a closed `fails` set can fail with errors that the set does not list. A written `fails` clause or a binding type annotation closes the failure set; an omitted clause on an export is inferred.",
    repair:
      "Add the listed errors to the `fails` clause, or handle them in the body.",
  },
  "failure-contract/002": {
    description:
      "A catch handler names an error that the protected block cannot fail with.",
    repair:
      "Remove the handler, or handle an error that the protected block can fail with.",
  },
  "failure-contract/003": {
    description: "A catch clause has two handlers for the same error.",
    repair: "Keep one handler for the error in the catch clause.",
  },
  "failure-contract/004": {
    description:
      "A fails clause names a type alias with a member that is not an error.",
    repair:
      "Remove the member that is not an error from the alias in the `fails` clause.",
  },
  "requirement-contract/001": {
    description:
      "The body of a function with a closed `with` set needs service methods that the set does not list. A written clause, a binding type, and an export with no `with` clause close the set.",
    repair:
      "Add the listed service methods to the `with` clause, or remove their use.",
  },
  "requirement-contract/003": {
    description:
      "A `retry` body or callback, a `race` job, or a `readonly`/`idempotent` `layer` method requires a capability that does not satisfy its replayability rule, requires an unscoped `Scope`, or writes an outer `Ref`. A `race` job can call only `readonly` methods. A `retry` body also reports this code when a failure can follow a successful `idempotent` call.",
    repair:
      "Mark the method `readonly` or `idempotent` only if its adapter keeps that guarantee. Else move the call or outer `Ref` write out of `retry`, out of `race`, or out of the `readonly`/`idempotent` `layer` method. Give each call its own `retry`.",
  },
  "requirement-contract/004": {
    description:
      "An exported declaration violates an `architecture` rule in effektive.json (purity, allowed/forbidden services, forbidden Scope/Clock/Random/Declassify, or written contracts).",
    repair:
      "Change the export so that it follows the `architecture` rule, or change the rule.",
  },
  "requirement-contract/005": {
    description:
      "A requirement list names a whole service. List its methods explicitly to keep the requirement set fixed when the service changes.",
    repair:
      "List the current methods of the service. Use `never` when the resulting requirement set is empty.",
  },
  "execution-mode/001": {
    description:
      "A callback of `sort`, `retrySchedule`, or `schemaRecursive` is not pure, or has failures or requirements.",
    repair: "Make the callback pure, with no failures and no requirements.",
  },
  "execution-mode/002": {
    description:
      "A module constant has an initializer that is not pure or has nonempty failure or requirement sets.",
    repair: "Give the module constant a pure initializer, or write a function.",
  },
  "execution-mode/003": {
    description:
      "A function calls itself, directly or through other functions, without a parameter and result annotation, or a block-level function refers to itself.",
    repair:
      "Annotate the parameters and the result of the recursive function, or remove the self-call.",
  },
  "execution-mode/004": {
    description:
      "The execution modes and effect sets of a recursive group did not settle within the round cap.",
    repair:
      "Split the recursive group, or annotate its functions so that the modes settle.",
  },
  "execution-mode/005": {
    description: "A pure function type declares a failure or requirement row.",
    repair:
      "Remove the failure or requirement row from the `=>` function type, or write `~>`.",
  },
  "execution-mode/006": {
    description:
      "An arrow expression is written `=>`, and its body has effect mode.",
    repair: "Write `~>` for a function that runs effects.",
  },
  "execution-mode/007": {
    description: "An arrow expression is written `~>`, and its body is pure.",
    repair: "Write `=>` for a function that runs no effect.",
  },
  "pattern/001": {
    description:
      "A match does not cover every value of its subject. Unbounded primitives need a final wildcard arm.",
    repair: "Add an arm for each missing value, or add a final wildcard arm.",
  },
  "pattern/002": {
    description:
      "A match arm can never run, because an earlier arm or a wildcard already matches its values.",
    repair:
      "Remove the arm that never runs, or move it before the arm that covers it.",
  },
  "pattern/003": {
    description:
      "A pattern names a constructor, a literal, or a tag that does not belong to the type of the subject.",
    repair:
      "Use a constructor, a literal, or a tag that belongs to the type of the subject.",
  },
  "pattern/004": {
    description:
      "A pattern is malformed for its use, or the subject has a type that version 0 cannot match.",
    repair: "Rewrite the pattern in a form that the subject type supports.",
  },
  "pattern/005": {
    description: "An exhaustive Boolean match enumerates true and false.",
    repair:
      "Put the subject in an `if` condition. Put the `true` arm in the then branch and the `false` arm in `else`.",
  },
  "declaration/001": {
    description:
      "Two declarations or bindings use the same name in one namespace or scope.",
    repair: "Rename one of the declarations or bindings.",
  },
  "declaration/002": {
    description:
      "A declaration or binding uses a name that the prelude, the builtin types, or the generated TypeScript reserve.",
    repair: "Rename the declaration so that it does not use a reserved name.",
  },
  "declaration/003": {
    description:
      "A layer type names a service method or a non-service in its provides set.",
    repair: "Name a service in the `provides` clause, and not a method.",
  },
  "declaration/004": {
    description:
      "A block binding has the name of an outer binding that the block already used before the binding.",
    repair:
      "Rename the block binding, or move it before the first use of the outer name.",
  },
  "declaration/005": {
    description:
      "An exported function lacks a result annotation, and no binding type annotation supplies it.",
    repair: "Write a result annotation on the exported function.",
  },
  "declaration/006": {
    description:
      "An exported constant that is not a function has no binding type annotation.",
    repair: "Write a type annotation on the exported constant.",
  },
  "declaration/007": {
    description:
      "A type definition refers to itself, directly or through other aliases, types with identity, or errors.",
    repair:
      "Break the cycle with a tagged record, an `Option`, an array, or an optional field.",
  },
  "declaration/009": {
    description:
      "A tagged record or an error declaration has a field named _tag, which generated tags reserve. A union alias of its module tags a record.",
    repair: "Rename the `_tag` field.",
  },
  "declaration/010": {
    description: "A record type has two fields with the same name.",
    repair: "Rename or remove one of the fields that share a name.",
  },
  "declaration/012": {
    description:
      "A type declaration is nested deeper than 128 levels, counting the levels inside its aliases.",
    repair: "Flatten the type declaration to at most 128 levels.",
  },
  "declaration/013": {
    description:
      "A primitive type (string, int, number, boolean, or a literal type) appears outside the body of a type or error declaration.",
    repair: "Declare a named type for the primitive, and use that name here.",
  },
  "declaration/015": {
    description:
      "A tagged record or an error declaration has a field whose type contains a function or deferred type (Effect, Stream, Sink, RetrySchedule, Ref, Schema, layer, or scope), directly or through an alias. The emitter has no schema for such a type.",
    repair:
      "Remove the function or deferred type from the field, or use an untagged record.",
  },
  "declaration/017": {
    description:
      "A sealed or secret declaration has an invalid body or modifier combination: only a data-only type with identity can be secret (not tagged, transparent alias, union, or non-data), and only a type with identity can be sealed.",
    repair:
      "Remove `sealed` or `secret`, or give the type a valid data-only body with identity.",
  },
  "declaration/018": {
    description:
      "A refinement uses an unsupported predicate or applies to a type without identity.",
    repair: "Use a supported predicate on a type with identity.",
  },
  "declaration/020": {
    description:
      "An empty else branch is written when the then branch returns void or never.",
    repair:
      "Remove the empty `else` branch. Move any comments before removing it.",
  },
  "declaration/021": {
    description: "A `tagged type` declaration needs a record identity.",
    repair: "Use `tagged type` on a record declaration.",
  },
  "declaration/022": {
    description:
      "A union lists local record identities that need explicit `tagged type` declarations.",
    repair:
      "Mark the named records with `tagged type`. For a structural wire union, write the records inline with their own discriminator.",
  },
  "declaration/023": {
    description:
      "A refinement predicate is unsatisfiable when combined with its base type, field refinements, and non-negative length bounds, so no value can inhabit the type.",
    repair:
      "Relax or correct the `where` predicate so that at least one value satisfies all constraints.",
  },
  "refinement/001": {
    description:
      "A branch guard is already guaranteed or contradicted by the refined types and facts in scope under `forbidRedundantGuards`.",
    repair:
      "Remove the redundant or impossible `if` guard and keep only the reachable branch.",
  },
  "refinement/002": {
    description:
      "The compiler cannot prove safe integer arithmetic for a `+`, `-`, or `*` under `requireSafeIntArithmetic`.",
    repair:
      "Where the compiler cannot prove safe arithmetic, bound the operands with a refined type or a guard.",
  },
  "module/001": {
    description:
      "A module reference is not valid: the import specifier or a project file entry breaks the module rules, or two files share one module name.",
    repair:
      "Correct the import specifier or project entry, and give each file one module name.",
  },
  "module/002": {
    description:
      "An import names a file that does not exist or cannot be read.",
    repair: "Create the file or correct the path.",
  },
  "module/003": {
    description: "Modules import each other in a cycle.",
    repair: "Remove one import to break the cycle between the modules.",
  },
  "module/004": {
    description:
      "Module constants depend on each other in a cycle, directly or through functions, so the module cannot initialize.",
    repair:
      "Remove one dependency to break the cycle between the module constants.",
  },
  "module/005": {
    description:
      "A direct import is not allowed by the first matching project import rule.",
    repair:
      "Remove the import, or change the first matching project import rule.",
  },
  "module/006": {
    description:
      "The project holds a `.effi` host interface file. The language removed this file kind.",
    repair:
      "Delete the `.effi` file. Import a layer in the host entry and supply it with `Effect.provide`.",
  },
  "module/007": {
    description: "An import uses the removed `host:` specifier.",
    repair: "Replace the `host:` import with an import of a `.eff` module.",
  },
  "module/008": {
    description:
      "The project file `effektive.json` has the removed `host` registry key.",
    repair: "Delete the `host` key from `effektive.json`.",
  },
  "sealed/001": {
    description:
      "A module constructs a sealed type that another module declares.",
    repair:
      "Construct the value in the declaring module, and import an exported constructor function.",
  },
  "sealed/002": {
    description:
      "A record update retains a sealed type outside its declaring module.",
    repair:
      "Update the record in the declaring module, and export a function for the update.",
  },
  "sealed/003": {
    description: "Arithmetic uses a sealed type outside its declaring module.",
    repair:
      "Do the arithmetic in the declaring module, and export a function for it.",
  },
  "sealed/004": {
    description:
      "A module derives or executes a Schema that produces a foreign sealed type.",
    repair: "Derive the Schema in the declaring module, and export it.",
  },
  "secret/001": {
    description:
      "A value containing a `secret` type flows into a forbidden sink (an `error` field, `log`, `schemaEncode`, or `unknown`).",
    repair:
      "Keep secret values out of logs, errors, wire encodings, and `unknown`; call `declassify(...)` only inside an authorized adapter.",
  },
  "lifecycle/001": {
    description:
      "A `lifecycle` declaration is malformed: it lacks an `initial` state, names a non-local or non-tagged state, reuses a state owned by another lifecycle, duplicates an entry or transition, or gives a `terminal` state outgoing transitions.",
    repair:
      "Declare at least one `initial` state, reference only local `tagged type` states belonging to at most one lifecycle, remove duplicates, and keep `terminal` states without outgoing edges.",
  },
  "lifecycle/002": {
    description:
      "A state declared in a `lifecycle` is unreachable from every `initial` state.",
    repair:
      "Add a transition path from an `initial` state to this state, or remove the unreachable state from the lifecycle.",
  },
  "lifecycle/003": {
    description:
      "A non-terminal `lifecycle` state is a dead end or cannot reach any `terminal` state.",
    repair:
      "Add a transition path from this state to a `terminal` state, or declare this state as `terminal`.",
  },
  "lifecycle/004": {
    description:
      "A `lifecycle` state has an unsatisfiable `where` invariant (including its field refinements), so no value of that state can ever exist.",
    repair:
      "Fix the contradictory `where` or field refinement predicates on the state so at least one valid value satisfies them.",
  },
  "lifecycle/005": {
    description:
      "Code constructs or updates a non-initial `lifecycle` state without a statically valid predecessor state in lexical scope.",
    repair:
      "Narrow or accept a declared predecessor state before constructing this state, declare the transition in the `lifecycle`, or decode from an external boundary with `schemaDecode`.",
  },
  "validation/001": {
    description:
      "Identity: a reference, a capability, an import, an export, a type name, or a declaration identity does not resolve in its scope, or an identity is declared twice.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
  "validation/002": {
    description:
      "Types: a recorded type differs from the type that the validator recomputes, or an argument, a field, a branch, a pattern, or a function result does not fit its type.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
  "validation/003": {
    description:
      "Contracts: a recorded failure set or requirement set differs from the recomputed set, or a function body exceeds the sets that its signature declares.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
  "validation/004": {
    description:
      "Execution: a recorded execution mode differs from the recomputed mode, or a builtin callback is not pure with empty sets.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
  "validation/005": {
    description:
      "Recovery: a catch handler names a tag that the protected block cannot fail with, a tag has two handlers, or the branches of a catch have no common type.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
  "validation/006": {
    description:
      "Control: a retry job is not a zero-argument function, a retry count is not a finite nonnegative safe integer, or a `layer` call has no declared service.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
  "validation/007": {
    description:
      "Initialization: a module constant has an initializer that is not pure or that has nonempty failure or requirement sets.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
  "validation/008": {
    description:
      "Serialization: an effect set is not sorted and unique, a literal is not finite, a span names a source that is not supplied or lies outside its text, or the IR has an unexpected shape.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
  "validation/009": {
    description:
      "Import binding: an import payload differs from the export of its producer module in the same validation call, in an identity, a type definition, an effect set, a predicate, an execution mode, a flag, or a service contract.",
    repair: "Report a compiler defect with the source that produced the IR.",
  },
} as const;

export type DiagnosticCode = keyof typeof DIAGNOSTIC_CODES;
export type DiagnosticText = string;

export type RelatedSpan = {
  readonly span: Span;
  readonly message: string;
};

export type Diagnostic = {
  readonly code: DiagnosticCode;
  readonly category: Category;
  readonly severity: Severity;
  readonly message: string;
  readonly span: Span;
  readonly related?: readonly RelatedSpan[];
  readonly hint?: string;
};

type DiagnosticCodes = readonly DiagnosticCode[];

export function registeredCodes(): DiagnosticCodes {
  return Object.keys(DIAGNOSTIC_CODES) as DiagnosticCodes;
}

export function categoryOf(code: DiagnosticCode): Category {
  // The cast is sound: each key of DIAGNOSTIC_CODES starts with `${Category}/`.
  // `tests/diagnostics_test.ts` checks it.
  return code.slice(0, code.indexOf("/")) as Category;
}

export function describeCode(code: DiagnosticCode): DiagnosticText {
  return DIAGNOSTIC_CODES[code].description;
}

export function repairCode(code: DiagnosticCode): DiagnosticText {
  return DIAGNOSTIC_CODES[code].repair;
}

function buildDiagnostic(
  code: DiagnosticCode,
  message: DiagnosticText,
  span: Span,
  related: readonly RelatedSpan[] | undefined,
  hint: DiagnosticText | undefined,
): Diagnostic {
  const base = {
    code: code,
    category: categoryOf(code),
    severity: "error" as const,
    message: message,
    span: span,
  };
  const withRelated = related === undefined || related.length === 0
    ? base
    : { ...base, related: related };
  return hint === undefined || hint === ""
    ? withRelated
    : { ...withRelated, hint: hint };
}

export function makeDiagnostic(
  code: DiagnosticCode,
  message: DiagnosticText,
  span: Span,
): Diagnostic {
  return buildDiagnostic(code, message, span, undefined, undefined);
}

export function makeDiagnosticWithHint(
  code: DiagnosticCode,
  message: DiagnosticText,
  span: Span,
  hint: DiagnosticText | undefined,
): Diagnostic {
  return buildDiagnostic(code, message, span, undefined, hint);
}

export function makeDiagnosticWithRelated(
  code: DiagnosticCode,
  message: DiagnosticText,
  span: Span,
  related: readonly RelatedSpan[] | undefined,
): Diagnostic {
  return buildDiagnostic(code, message, span, related, undefined);
}

/** Sorts by span, then code, then message. The input is not changed. */
export function sortDiagnostics(
  diagnostics: readonly Diagnostic[],
): Diagnostic[] {
  return [...diagnostics].sort((a, b) =>
    compareSpans(a.span, b.span) || compareText(a.code, b.code) ||
    compareText(a.message, b.message)
  );
}

/** Removes diagnostics with equal code, span, and message. Keeps the first of each. */
export function dedupeDiagnostics(
  diagnostics: readonly Diagnostic[],
): Diagnostic[] {
  let seen = emptySet<string>();
  const result: Diagnostic[] = [];
  for (const d of diagnostics) {
    const key =
      `${d.code}\u0000${d.span.source}\u0000${d.span.start}\u0000${d.span.end}\u0000${d.message}`;
    if (seen.has(key)) continue;
    seen = seen.add(key);
    result[result.length] = d;
  }
  return result;
}

/** Sort and dedupe. Publish diagnostics in this form. */
export function normalizeDiagnostics(
  diagnostics: readonly Diagnostic[],
): Diagnostic[] {
  return dedupeDiagnostics(sortDiagnostics(diagnostics));
}
