// Emission of the Schema builtins: Schema operations, make, decode, and encode.
import type { Expr, Type } from "../../ir.ts";
import { SCHEMA_ERROR_ID, SCHEMA_ISSUE_ID } from "../../ir.ts";
import {
  alt,
  assignment,
  braces,
  bracketed,
  callWith,
  type Doc,
  group,
  type GroupId,
  hard,
  ifBreak,
  ifFits,
  indent,
  line,
  member,
  soft,
  spansLines,
  through,
} from "../doc.ts";
import {
  at,
  callArguments,
  type Emitted,
  emitted,
  free,
  type Kid,
  plainEmitted,
  PREC,
} from "../emitted.ts";
import { internal } from "../failure.ts";
import { resolvedAs } from "../type_query.ts";
import type { ExprOf, LeafOf } from "../shape.ts";
import {
  hasSchemaMetadata,
  parameterDoc,
  schemaDoc,
  schemaViewArgument,
  typeDoc,
  withoutConstructorDefaultArgument,
} from "../types.ts";
import type { ExprCore } from "./context.ts";
type SchemaStructuralKind = "schema";
type SchemaLeafKind = LeafOf<"schema-make" | "schema-decode" | "schema-encode">;
/** The `Schema` member that wraps one argument, for each operation that only wraps it. */
const SINGLE_ARGUMENT_NAMES = {
  "array": "Array",
  "struct": "Struct",
  "optional-key": "optionalKey",
  "nullable": "OptionFromNullOr",
  "option-from-optional-key": "OptionFromOptionalKey",
  "union": "Union",
} as const;
export function schemaStructural(
  c: ExprCore,
  e: ExprOf<SchemaStructuralKind>,
  kid: Kid,
): Emitted {
  const schema = c.scope.effect("Schema");
  const args = e.arguments;
  const resultType = c.scope.resolve(e.type);
  function withSchemaView(value: Emitted): Emitted {
    return resultType.kind === "schema" && hasSchemaMetadata(resultType)
      ? plainEmitted([
        `${schema}.make`,
        schemaViewArgument(c.scope, resultType),
        callArguments([plainEmitted([at(value, PREC.member), ".ast"])]),
      ])
      : value;
  }
  if (e.op === "constructor-default") {
    const sourceType = resolvedAs(
      c.scope,
      args[0].type,
      "schema",
      "constructor default needs a Schema",
    );
    const made: Doc = [
      `${schema}.make`,
      withoutConstructorDefaultArgument(c.scope, sourceType),
      callArguments([
        plainEmitted([at(kid(args[0], undefined), PREC.member), ".ast"]),
      ]),
    ];
    const withDefault = plainEmitted([
      `${schema}.withConstructorDefault`,
      callArguments([deferredCall(c, args[1])]),
    ]);
    return withSchemaView(
      plainEmitted(member(made, "pipe", callArguments([withDefault]))),
    );
  }
  if (e.op === "identity") {
    const type = resolvedAs(
      c.scope,
      e.type,
      "schema",
      "schema identity has wrong type",
    );
    const inner = schemaDoc(c.scope, type.decoded, undefined);
    return plainEmitted(
      c.scope.containsSecret(type.decoded)
        ? inner
        : callWith(`${schema}.toType`, inner),
    );
  }
  if (
    e.op === "array" || e.op === "struct" || e.op === "optional-key" ||
    e.op === "nullable" || e.op === "option-from-optional-key" ||
    e.op === "union"
  ) {
    return withSchemaView(plainEmitted([
      `${schema}.${SINGLE_ARGUMENT_NAMES[e.op]}`,
      callArguments([kid(args[0], undefined)]),
    ]));
  }
  if (e.op === "null-to-missing-key") {
    const getter = c.scope.effect("SchemaGetter");
    const option = c.scope.effect("Option");
    const source = c.scope.temp();
    const value = c.scope.temp();
    const present = plainEmitted([
      `${option}.filter`,
      callArguments([expressionArrow(c, value, `${value} !== null`)]),
    ]);
    const decodeTo = plainEmitted([
      `${schema}.decodeTo`,
      callArguments([
        plainEmitted(`${schema}.optionalKey(${schema}.toType(${source}))`),
        c.objectLiteral([
          [
            "decode: ",
            `${getter}.transformOptional`,
            callArguments([present]),
          ],
          [
            "encode: ",
            `${getter}.transformOptional`,
            callArguments([expressionArrow(c, value, value)]),
          ],
        ], []),
      ]),
    ]);
    return withSchemaView(
      nullKeyAdapter(
        c,
        source,
        args[0].type,
        decodeTo,
        kid(args[0], undefined),
      ),
    );
  }
  if (
    e.op === "default-key" || e.op === "default-null-key" ||
    e.op === "default-encoded-key"
  ) {
    const effect = c.scope.effect("Effect");
    const callback = args[1].type;
    const issueFailure = schemaIssueMode(args, 1);
    const deferred = deferredCall(c, args[1]);
    const issue = c.scope.temp();
    const mapIssue = (body: string): Emitted =>
      plainEmitted([
        `${effect}.mapError`,
        callArguments([
          deferred,
          expressionArrow(c, issue, body),
        ]),
      ]);
    const defaultValue = issueFailure
      ? mapIssue(`new ${schema}.SchemaError(${issue})`)
      : deferred;
    if (e.op === "default-null-key") {
      const getter = c.scope.effect("SchemaGetter");
      const option = c.scope.effect("Option");
      const source = c.scope.temp();
      const value = c.scope.temp();
      const issueDefault = callback.kind === "function" &&
          callback.effects.failures.includes(SCHEMA_ERROR_ID)
        ? mapIssue(`${issue}.issue`)
        : deferred;
      const options = args[2];
      const omit = options?.kind === "record" &&
        options.fields[0].value.kind === "literal" &&
        options.fields[0].value.value === "omit";
      const present = plainEmitted([
        `${option}.filter`,
        callArguments([
          plainEmitted(value),
          expressionArrow(c, value, `${value} !== null`),
        ]),
      ]);
      const result = c.conditional(
        plainEmitted(`${option}.isSome(${issue})`),
        plainEmitted(`${effect}.succeed(${issue})`),
        plainEmitted([
          `${effect}.map`,
          callArguments([issueDefault, plainEmitted(`${option}.some`)]),
        ]),
      );
      const decode = c.arrowOf([value], {
        kind: "block",
        statements: [
          [assignment(["const ", issue], free(present), undefined), ";"],
          ["return ", free(result), ";"],
        ],
      });
      const decodeTo = plainEmitted([
        `${schema}.decodeTo`,
        callArguments([
          plainEmitted(`${schema}.toType(${source})`),
          c.objectLiteral([
            [
              "decode: ",
              `${getter}.transformOptionalEffect`,
              callArguments([decode]),
            ],
            [`encode: ${getter}.${omit ? "omit" : "passthrough"}()`],
          ], []),
        ]),
      ]);
      return withSchemaView(
        nullKeyAdapter(
          c,
          source,
          args[0].type,
          decodeTo,
          kid(args[0], undefined),
        ),
      );
    }
    const name = e.op === "default-encoded-key"
      ? "withDecodingDefaultKey"
      : "withDecodingDefaultTypeKey";
    const options = args[2] === undefined ? [] : [kid(args[2], undefined)];
    const withDefault = plainEmitted([
      `${schema}.${name}`,
      callArguments([defaultValue, ...options]),
    ]);
    return withSchemaView(plainEmitted(member(
      at(kid(args[0], undefined), PREC.member),
      "pipe",
      callArguments([withDefault]),
    )));
  }
  if (e.op === "optional-transform") {
    const getter = c.scope.effect("SchemaGetter");
    const decode = c.pure(args[2], undefined);
    const encode = c.pure(args[3], undefined);
    return withSchemaView(decodedPipe(
      c,
      kid(args[0], undefined),
      kid(args[1], undefined),
      [
        [
          "decode: ",
          `${getter}.${schemaGetterName(args, 2)}`,
          callArguments([decode]),
        ],
        [
          "encode: ",
          `${getter}.${schemaGetterName(args, 3)}`,
          callArguments([encode]),
        ],
      ],
    ));
  }
  if (e.op === "optional-from-required") {
    const getter = c.scope.effect("SchemaGetter");
    const effect = c.scope.effect("Effect");
    const option = c.scope.effect("Option");
    const issue = c.scope.effect("SchemaIssue");
    const decode = c.pure(args[2], undefined);
    const encode = c.pure(args[3], undefined);
    const encodeEffectful = isEffectfulCallback(args[3].type);
    const decodeValue = c.scope.temp();
    const encodeValue = c.scope.temp();
    const missing = plainEmitted([
      `new ${issue}.InvalidValue`,
      callArguments([
        c.objectLiteral(['message: "required encoded key is missing"'], []),
      ]),
    ]);
    const decoded = c.conditional(
      plainEmitted(`${option}.isSome(${decodeValue})`),
      effectThunk(
        c,
        isEffectfulCallback(args[2].type),
        plainEmitted(
          c.called(
            decode,
            callArguments([
              plainEmitted(`${decodeValue}.value`),
            ]),
          ),
        ),
      ),
      plainEmitted([`${effect}.fail`, callArguments([missing])]),
    );
    const encoded = plainEmitted(
      c.called(encode, callArguments([plainEmitted(encodeValue)])),
    );
    const encodeResult = encodeEffectful
      ? plainEmitted([
        `${effect}.map`,
        callArguments([
          effectThunk(c, true, encoded),
          plainEmitted(`${option}.some`),
        ]),
      ])
      : plainEmitted([`${option}.some`, callArguments([encoded])]);
    return withSchemaView(decodedPipe(
      c,
      kid(args[0], undefined),
      kid(args[1], undefined),
      [
        [
          "decode: ",
          `${getter}.transformOptionalEffect`,
          callArguments([
            c.arrowOf([decodeValue], { kind: "expr", body: decoded }),
          ]),
        ],
        [
          "encode: ",
          `${getter}.${
            encodeEffectful ? "transformOptionalEffect" : "transformOptional"
          }`,
          callArguments([
            c.arrowOf([encodeValue], { kind: "expr", body: encodeResult }),
          ]),
        ],
      ],
    ));
  }
  if (e.op === "recursive") {
    const body = c.scope.temp();
    const self = c.scope.temp();
    const callback = c.pure(args[0], undefined);
    // The checker makes the callback body a `schemaStruct` or a `schemaUnion` call.
    const root = args[0].kind === "closure" ? args[0].body : undefined;
    const opening = root?.kind === "schema" && root.op === "union"
      ? ".Union(["
      : ".Struct({";
    const type = typeDoc(c.scope, e.type, undefined);
    // `deno fmt` hugs the arrow of `suspend`, and moves its body and the `)` down together.
    const bodyGroup: GroupId = {};
    const suspended = callArguments([
      emitted(
        ["() =>", group(indent([line, body]), false, bodyGroup)],
        PREC.member,
        { huggable: true, bodyGroup: bodyGroup },
      ),
    ]);
    return plainEmitted([
      "(() => ",
      braces([
        ["let ", body, ": ", type, ";"],
        [
          assignment(
            ["const ", self, ": ", type],
            member(schema, "suspend", suspended),
            undefined,
          ),
          ";",
        ],
        [recursiveAssignment(body, callback, self, [schema, opening]), ";"],
        ["return ", self, ";"],
      ]),
      ")()",
    ]);
  }
  if (e.op === "transform") {
    const source = kid(args[0], undefined);
    const target = kid(args[1], undefined);
    const decode = c.pure(args[2], undefined);
    const encode = c.pure(args[3], undefined);
    const transformation = c.scope.effect("SchemaTransformation");
    const issue = c.scope.effect("SchemaIssue");
    const effect = c.scope.effect("Effect");
    const option = c.scope.effect("Option");
    const value = c.scope.temp();
    const result = c.scope.temp();
    const names: ConversionNames = {
      value: value,
      result: result,
      effect: effect,
      option: option,
      issue: issue,
    };
    const conversions = bracketed("{", "}", [
      ["decode: ", schemaConversion(decode, args, 2, names)],
      ["encode: ", schemaConversion(encode, args, 3, names)],
    ], true);
    const transformed = [
      `${transformation}.transformEffect`,
      callArguments([emitted(conversions, PREC.member, { huggable: true })]),
    ];
    const decodeTo = [
      `${schema}.decodeTo`,
      callArguments([target, plainEmitted(transformed)]),
    ];
    return withSchemaView(plainEmitted(member(
      at(source, PREC.member),
      "pipe",
      callArguments([plainEmitted(decodeTo)]),
    )));
  }
  const missing: never = e.op;
  return internal(`unhandled Schema operation ${missing}`);
}
export function schemaLeaf(
  c: ExprCore,
  e: ExprOf<SchemaLeafKind>,
  children: readonly Emitted[],
): Emitted {
  if (e.kind === "schema-make") {
    return plainEmitted(member(
      at(children[0], PREC.member),
      "makeEffect",
      callArguments([
        c.adaptedInput(children[1], e.input.type, "make"),
      ]),
    ));
  }
  const schema = c.scope.effect("Schema");
  const schemaType = c.scope.resolve(e.schema.type);
  let inputType = e.input.type;
  if (schemaType.kind === "schema") {
    inputType = e.kind === "schema-decode"
      ? schemaType.encoded
      : schemaType.decoded;
  }
  const input = c.adaptedInput(
    children[1],
    inputType,
    e.kind === "schema-decode" ? "encoded" : "decoded",
  );
  const decodeArgs: Emitted[] = e.kind === "schema-decode" && e.allErrors
    ? [
      children[0],
      emitted(bracketed("{", "}", ['errors: "all"'], true), PREC.member, {
        huggable: true,
      }),
    ]
    : [children[0]];
  return plainEmitted(
    member(
      schema,
      e.kind === "schema-decode" ? "decodeUnknownEffect" : "encodeEffect",
      [callArguments(decodeArgs), callArguments([input])],
    ),
  );
}
/** `Effect.sync(() => (callback)())`, or `Effect.suspend` for an effectful callback. */
function deferredCall(c: ExprCore, callback: Expr): Emitted {
  const fallback = c.pure(callback, undefined);
  return effectThunk(
    c,
    isEffectfulCallback(callback.type),
    plainEmitted([at(fallback, PREC.member), "()"]),
  );
}
/** `Effect.sync(() => body)`, or `Effect.suspend(() => body)` when `effectful`. */
function effectThunk(c: ExprCore, effectful: boolean, body: Emitted): Emitted {
  const effect = c.scope.effect("Effect");
  return plainEmitted([
    `${effect}.${effectful ? "suspend" : "sync"}`,
    callArguments([c.arrowOf([], { kind: "expr", body: body })]),
  ]);
}
/** `(parameter) => body`, with a body of plain text. */
function expressionArrow(
  c: ExprCore,
  parameter: string,
  body: string,
): Emitted {
  return c.arrowOf([parameter], { kind: "expr", body: plainEmitted(body) });
}
/** `source.pipe(Schema.decodeTo(target, { ...fields }))`. */
function decodedPipe(
  c: ExprCore,
  source: Emitted,
  target: Emitted,
  fields: readonly Doc[],
): Emitted {
  const decodeTo = plainEmitted([
    `${c.scope.effect("Schema")}.decodeTo`,
    callArguments([target, c.objectLiteral(fields, [])]),
  ]);
  return plainEmitted(
    member(at(source, PREC.member), "pipe", callArguments([decodeTo])),
  );
}
/**
 * `((source: T) => Schema.optionalKey(Schema.NullOr(source)).pipe(decodeTo))(input)`,
 * the adapter of a null key.
 */
function nullKeyAdapter(
  c: ExprCore,
  source: string,
  type: Type,
  decodeTo: Emitted,
  input: Emitted,
): Emitted {
  const schema = c.scope.effect("Schema");
  const body = member(
    `${schema}.optionalKey(${schema}.NullOr(${source}))`,
    "pipe",
    callArguments([decodeTo]),
  );
  const adapter = c.arrowOf([parameterDoc(c.scope, source, type)], {
    kind: "expr",
    body: plainEmitted(body),
  });
  return plainEmitted(c.called(adapter, callArguments([input])));
}
/**
 * True for a function type that runs as an effect. Unlike `isEffectfulFunction`,
 * it does not resolve aliases.
 */
function isEffectfulCallback(type: Type): boolean {
  return type.kind === "function" && type.execution === "effect";
}

function schemaGetterName(
  args: readonly Expr[],
  index: number,
): "transformOptionalEffect" | "transformOptional" {
  return isEffectfulCallback(args[index].type)
    ? "transformOptionalEffect"
    : "transformOptional";
}

function schemaIssueMode(args: readonly Expr[], index: number): boolean {
  const type = args[index].type;
  return type.kind === "function" &&
    type.effects.failures.includes(SCHEMA_ISSUE_ID);
}

/** The identifiers that the two conversions of a `transform` share. */
type ConversionNames = {
  readonly value: string;
  readonly result: string;
  readonly effect: string;
  readonly option: string;
  readonly issue: string;
};
/**
 * `body = (callback)(self)`. `deno fmt` keeps a call that fits on one line
 * beside the `=`, and also a callback whose arrow head does not fit there.
 * Else, when the arrow body fits on the line below the head up to `)(`, the
 * call moves below the `=`, and `self` takes a line of its own when it does
 * not fit. A longer arrow body breaks, and the call stays beside the `=` only
 * when `opening`, the first line of the arrow body, fits beside the arrow
 * (F60). A fit test stops at the first hard line, so an arrow body that always
 * spans lines skips the one-line tests.
 */
function recursiveAssignment(
  body: string,
  callback: Emitted,
  self: string,
  opening: Doc,
): Doc {
  const value: Doc = [at(callback, PREC.member), "(", self, ")"];
  const beside = assignment(body, value, undefined);
  const chain = callback.chain;
  if (
    chain === undefined || chain.heads.length !== 1 ||
    chain.tail.kind !== "expr"
  ) return beside;
  const head: Doc = [body, " = (", chain.heads[0].doc, " =>"];
  const below: Doc = [
    body,
    " =",
    indent([
      hard,
      at(callback, PREC.member),
      indent(callArguments([plainEmitted(self)])),
    ]),
  ];
  const broken = ifFits([head, " ", opening], beside, below);
  if (spansLines(chain.tail.body.doc)) return ifFits(head, broken, beside);
  return ifFits(
    [body, " = ", group(value, undefined, undefined), ";"],
    beside,
    ifFits(
      head,
      ifFits(
        indent(indent([through, chain.tail.body.doc, ")("])),
        below,
        broken,
      ),
      beside,
    ),
  );
}
/** An arrow whose body moves below the `=>` when the body does not fit beside it. */
function arrowBody(parameter: string, body: Doc): Doc {
  return [parameter, " =>", group(indent([line, body]), undefined, undefined)];
}
/**
 * The failure `Effect.fail(new SchemaIssue.InvalidValue({ message }, value))`.
 * `deno fmt` keeps the object argument beside `(` and the last argument after it.
 */
function rejection(names: ConversionNames, value: string): Doc {
  const message = bracketed("{", "}", [
    ['message: "schema transformation rejected"'],
  ], true);
  const expanded = group(
    [
      "(",
      indent([soft, message, ",", line, value]),
      ifBreak(",", undefined),
      soft,
      ")",
    ],
    true,
    undefined,
  );
  const invalid: Doc = [
    `new ${names.issue}.InvalidValue`,
    alt([
      ["(", message, ", ", value, ")"],
      ["(", group(message, true, undefined), ", ", value, ")"],
      expanded,
    ]),
  ];
  return [`${names.effect}.fail`, callArguments([plainEmitted(invalid)])];
}
/**
 * `Option.isSome(result) ? Effect.succeed(result.value) : failure`. `deno fmt`
 * keeps the test and the consequent on the line of the alternate, and breaks
 * inside the alternate, when that line fits and the alternate does not fit on
 * a line of its own after a `:`. Else it puts `?` and `:` on lines of their own.
 */
function acceptance(
  names: ConversionNames,
  value: string,
  result: string,
): Doc {
  const failure = rejection(names, value);
  const test: Doc = [`${names.option}.isSome(`, result, ")"];
  const consequent: Doc = [`${names.effect}.succeed(`, result, ".value)"];
  const together: Doc = [test, " ? ", consequent, " : ", failure];
  const apart: Doc = [
    test,
    indent([line, "? ", consequent, line, ": ", failure]),
  ];
  const decision = ifFits(
    indent([through, ": ", failure, ","]),
    apart,
    ifFits(
      [test, " ? ", consequent, " : ", `${names.effect}.fail(`],
      together,
      apart,
    ),
  );
  return group(ifBreak(decision, together), undefined, undefined);
}
function schemaConversion(
  callback: Emitted,
  args: readonly Expr[],
  index: number,
  names: ConversionNames,
): Doc {
  const value = names.value;
  const result = names.result;
  const call: Doc = [at(callback, PREC.member), "(", value, ")"];
  if (schemaIssueMode(args, index)) {
    return arrowBody(`(${value})`, call);
  }
  const effectful = isEffectfulCallback(args[index].type);
  const source: Doc = effectful ? call : [
    `${names.effect}.succeed`,
    callArguments([plainEmitted(call)]),
  ];
  const next = arrowBody(`(${result})`, acceptance(names, value, result));
  return arrowBody(`(${value})`, [
    `${names.effect}.flatMap`,
    callArguments([plainEmitted(source), plainEmitted(next)]),
  ]);
}
