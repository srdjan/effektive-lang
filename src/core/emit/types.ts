import { fieldKey } from "./fields.ts";
// The type printer and the schema printer.
//
// `typeDoc` prints a TypeScript type. `schemaDoc` prints the Effect Schema
// value of a type that has no function or provider inside.
import type {
  CapabilityId,
  Effects,
  ErrorId,
  Field,
  FunctionType,
  Type,
} from "../ir.ts";
import { isClosedUnitId, SCOPE_CAPABILITY } from "../ir.ts";
import { isDeferredKind } from "../type_kinds.ts";
import {
  alt,
  assignment,
  bracketed,
  callWith,
  type Doc,
  group,
  type GroupId,
  hard,
  hugCall,
  ifBreak,
  ifBroke,
  ifFits,
  ifFitsFlat,
  indent,
  join,
  type LayoutBreak,
  line,
  member,
  property,
  soft,
} from "./doc.ts";
import { internal } from "./failure.ts";
import { servicesOf } from "./identity.ts";
import { trueFlag } from "../util.ts";
import type { EmitNames } from "./module_state.ts";
function literalText(value: string | number | boolean | null): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}
/** Parameter names of function types: `a`, `b`, `c`, ... */
export type ParameterIndex = number;
export type ParameterName = string;
export function parameterName(index: ParameterIndex): ParameterName {
  return index < 26 ? String.fromCharCode(97 + index) : `a${index}`;
}
/** Type arguments: one line when they fit, else one for each line. */
export function typeArguments(args: readonly Doc[]): Doc {
  return group(
    [
      "<",
      indent([soft, join([",", line], args)]),
      soft,
      ">",
    ],
    undefined,
    undefined,
  );
}
/**
 * The type argument of a one-argument type. `deno fmt` keeps a record type
 * beside the brackets. It breaks the brackets around any other type that does
 * not fit with its `trail`, the text after the type on its line. A type that
 * fits stays on one line, even when the text after the trail does not fit
 * (F68). The break is a printer choice, not a group, so the parameters of a
 * signature still break first. A binding, a parameter, and a tuple element
 * give a trail. Every other place keeps the brackets closed.
 */
function singleArgument(
  scope: EmitNames,
  element: Type,
  inner: Doc,
  trail: TypeTrail | undefined,
): Doc {
  const beside: Doc = ["<", inner, ">"];
  if (element.kind === "record" || trail === undefined) {
    return beside;
  }
  return ifFitsFlat(
    [beside, trail],
    beside,
    ["<", indent([soft, bracketedType(scope, element, inner)]), soft, ">"],
  );
}
/**
 * A type on lines of its own inside brackets. `deno fmt` puts each member of a
 * union that does not fit there on a line of its own after a bar.
 */
function bracketedType(scope: EmitNames, type: Type, doc: Doc): Doc {
  return type.kind === "union"
    ? argumentUnion(typeUnionMembers(scope, type))
    : doc;
}
/**
 * The type argument of a one-argument type that is a field type of a record.
 * `deno fmt` keeps a record type beside the brackets. It breaks the brackets
 * around any other type that does not fit, after the field label.
 */
function fieldArgument(element: Type, inner: Doc): Doc {
  return element.kind === "record" ? ["<", inner, ">"] : typeArguments([inner]);
}
/**
 * The type argument of a call such as `Option.some<...>(`. `deno fmt` keeps a
 * record type beside the brackets. It puts any other type that does not fit on
 * lines of its own (PH23).
 */
export function callTypeArgument(scope: EmitNames, element: Type): Doc {
  return fieldArgument(
    element,
    bracketedType(scope, element, typeDoc(scope, element, "")),
  );
}
/** The field type of a record: an array or option breaks its brackets. */
function fieldTypeDoc(scope: EmitNames, type: Type): Doc {
  if (type.kind === "array") {
    return [
      "ReadonlyArray",
      fieldArgument(
        type.element,
        bracketedType(scope, type.element, fieldTypeDoc(scope, type.element)),
      ),
    ];
  }
  if (type.kind === "option") {
    return [
      `${scope.effect("Option")}.Option`,
      fieldArgument(
        type.element,
        bracketedType(scope, type.element, fieldTypeDoc(scope, type.element)),
      ),
    ];
  }
  return typeDoc(scope, type, undefined);
}
/**
 * A result type that is not a function. An array or option breaks its brackets
 * when it does not fit. After parameters, it breaks only when the parameter
 * list breaks first. A lookahead measures the last option of an `alt`, so the
 * parameter list measures the closed brackets.
 */
function resultValueTypeDoc(
  scope: EmitNames,
  type: Type,
  afterParameters: boolean,
): Doc {
  if (!afterParameters) {
    return fieldTypeDoc(scope, type);
  }
  if (
    (type.kind !== "array" && type.kind !== "option") ||
    type.element.kind === "record"
  ) {
    return typeDoc(scope, type, undefined);
  }
  const name = type.kind === "array"
    ? "ReadonlyArray"
    : `${scope.effect("Option")}.Option`;
  const beside: Doc = ["<", typeDoc(scope, type.element, undefined), ">"];
  const broken = group(
    [
      "<",
      indent([
        soft,
        bracketedType(scope, type.element, fieldTypeDoc(scope, type.element)),
      ]),
      soft,
      ">",
    ],
    true,
    undefined,
  );
  return [name, alt([beside, broken, beside])];
}
export type BracketsBreak = boolean;
/** True when the printed type can break the brackets of a one-argument type. */
export function bracketsBreak(type: Type): BracketsBreak {
  if (type.kind === "array" || type.kind === "option" || type.kind === "ref") {
    return type.element.kind !== "record";
  }
  return false;
}
function unionDoc(members: readonly Doc[]): Doc {
  return join(" | ", members);
}
/**
 * A union that is a type argument. It stays on one line when it fits. Else
 * each member takes a line after a leading bar, at the indentation of the
 * argument, as `deno fmt` prints it. One member is no union and has no bar.
 */
function argumentUnion(members: readonly Doc[]): Doc {
  if (members.length === 1) {
    return members[0];
  }
  return group(
    [ifBreak("| ", undefined), join([line, "| "], members)],
    undefined,
    undefined,
  );
}
/**
 * A union after a label, such as `=`, `:`, or `=>`. The caller writes the label
 * without a trailing space. The union stays beside the label when it fits. Else
 * `deno fmt` puts each member on a line of its own after a bar, one level
 * deeper than the label.
 */
export function labelUnion(members: readonly Doc[]): Doc {
  return group(
    indent([line, ifBreak("| ", undefined), join([line, "| "], members)]),
    undefined,
    undefined,
  );
}
type UnionType = Extract<Type, {
  readonly kind: "union";
}>;
/** The printed members of a union type. A function or union member needs parentheses. */
function typeUnionMembers(
  scope: EmitNames,
  type: UnionType,
): readonly Doc[] {
  return type.members.map((m) => {
    const inner = typeDoc(scope, m, undefined);
    // A function or union member needs parentheses inside a union.
    return m.kind === "function" || m.kind === "union"
      ? ["(", inner, ")"]
      : inner;
  });
}
function encodedUnionMembers(
  scope: EmitNames,
  type: UnionType,
  recursive: MaybeRecursiveTypes,
): readonly Doc[] {
  return type.members.map((m) => encodedTypeDoc(scope, m, recursive));
}
/** `prefix = type` of a type alias, without the semicolon. */
export function typeAlias(prefix: Doc, scope: EmitNames, type: Type): Doc {
  const schema = metadataSchema(type);
  if (schema !== undefined) {
    return schemaLabelDoc(scope, [prefix, " ="], schema, (typed) => typed);
  }
  return type.kind === "union"
    ? [prefix, " =", labelUnion(typeUnionMembers(scope, type))]
    : assignment(prefix, typeDoc(scope, type, undefined), undefined);
}
/** `prefix = type` of the encoded mirror of a type alias, without the semicolon. */
export function encodedTypeAlias(
  prefix: Doc,
  scope: EmitNames,
  type: Type,
  recursive: MaybeRecursiveTypes,
): Doc {
  return type.kind === "union"
    ? [prefix, " =", labelUnion(encodedUnionMembers(scope, type, recursive))]
    : assignment(
      prefix,
      encodedTypeDoc(scope, type, recursive),
      undefined,
    );
}
function failureUnion(
  scope: EmitNames,
  failures: readonly ErrorId[],
): Doc | undefined {
  if (failures.length === 0) {
    return undefined;
  }
  return argumentUnion(failures.map((id) => scope.nameOf(id)));
}
export function requirementUnion(
  scope: EmitNames,
  capabilities: readonly CapabilityId[],
): Doc | undefined {
  const services = servicesOf(capabilities);
  const names: Doc[] = services.map((id) => scope.nameOf(id));
  if (capabilities.includes(SCOPE_CAPABILITY)) {
    names[names.length] = `${scope.effect("Scope")}.Scope`;
  }
  return names.length === 0 ? undefined : argumentUnion(names);
}
/** The failure and requirement type arguments of an effect set, `never` when empty. */
export function channelTypeArguments(
  scope: EmitNames,
  effects: Effects,
): readonly Doc[] {
  return [
    failureUnion(scope, effects.failures) ?? "never",
    requirementUnion(scope, effects.requirements) ?? "never",
  ];
}
/**
 * `Effect.Effect<R, E, Rq>` with the trailing `never` arguments left out. The
 * failure and requirement sets are already in sorted identity order.
 */
export function effectTypeDoc(
  scope: EmitNames,
  result: Doc,
  effects: Effects,
): Doc {
  const args = deferredArguments(scope, [result], effects);
  const effect = scope.effect("Effect");
  return [`${effect}.Effect`, args];
}
function deferredArguments(
  scope: EmitNames,
  results: readonly Doc[],
  effects: Effects,
): Doc {
  const failures = failureUnion(scope, effects.failures);
  const requirements = requirementUnion(scope, effects.requirements);
  const args: Doc[] = [...results];
  if (failures !== undefined || requirements !== undefined) {
    args[args.length] = failures ?? "never";
  }
  if (requirements !== undefined) {
    args[args.length] = requirements;
  }
  return typeArguments(args);
}
/**
 * `(a: A) => R`. `deno fmt` moves the result below the arrow when its first line
 * does not fit, but only after a list that encloses it breaks. The arrow stays
 * when the function or its function result has parameters, because `deno fmt`
 * breaks those parameters first. `arrowBreaks` is false for the result of a
 * function with parameters.
 */
function functionTypeDoc(
  scope: EmitNames,
  type: FunctionType,
  arrowBreaks: LayoutBreak,
): Doc {
  const checked = type.checked;
  const parameters = type.parameters.map((p, i) => {
    if (checked !== undefined && checked[i]) {
      return property(parameterName(i), "unknown");
    }
    return p.kind === "union"
      ? [parameterName(i), ":", labelUnion(typeUnionMembers(scope, p))]
      : parameterDoc(scope, parameterName(i), p);
  });
  const returns = resultTypeDoc(scope, type, arrowBreaks);
  const head = bracketed("(", ")", parameters, false);
  const curried = type.result.kind === "function" &&
    type.execution !== "effect" && type.result.parameters.length > 0;
  if (
    parameters.length > 0 && type.execution !== "effect" &&
    type.result.kind === "union"
  ) {
    // The parameters break first. The union takes a line for each member when
    // it still does not fit after the arrow.
    const members = typeUnionMembers(scope, type.result);
    const id: GroupId = {};
    return [
      group(
        [
          "(",
          indent([soft, join([",", line], parameters)]),
          ifBreak(",", undefined),
          soft,
          ")",
        ],
        undefined,
        id,
      ),
      ifBroke(id, [" =>", labelUnion(members)], [" => ", unionDoc(members)]),
    ];
  }
  if (!arrowBreaks || parameters.length > 0 || curried) {
    return [head, " => ", returns];
  }
  if (type.execution !== "effect" && type.result.kind === "union") {
    return [head, " =>", labelUnion(typeUnionMembers(scope, type.result))];
  }
  return [
    head,
    " =>",
    // An `alt` measures the text after the type, as ` =` in a typed `const`.
    alt([
      [" ", returns],
      [" ", group(returns, true, undefined)],
      indent([hard, returns]),
    ]),
  ];
}
/**
 * The result type of `type`. A function result keeps its arrow when `type` has
 * parameters, because `deno fmt` breaks those parameters first.
 */
export function resultTypeDoc(
  scope: EmitNames,
  type: FunctionType,
  arrowBreaks: LayoutBreak,
): Doc {
  const result = type.result.kind === "function" && type.execution !== "effect"
    ? functionTypeDoc(
      scope,
      type.result,
      arrowBreaks && type.parameters.length === 0,
    )
    : resultValueTypeDoc(scope, type.result, type.parameters.length > 0);
  if (type.execution !== "effect") {
    return result;
  }
  return effectTypeDoc(
    scope,
    type.result.kind === "union"
      ? argumentUnion(typeUnionMembers(scope, type.result))
      : result,
    type.effects,
  );
}
/**
 * True when a Schema carries make-input or optionality metadata. The printed type
 * then needs the metadata intersection, and an emitted value needs `Schema.make`.
 */
export function hasSchemaMetadata(
  type: Extract<Type, {
    readonly kind: "schema";
  }>,
): SchemaMetadataPresence {
  return type.makeInput !== undefined || trueFlag(type.constructorDefault) ||
    trueFlag(type.optionalKey) || trueFlag(type.encodedOptionalKey) ||
    trueFlag(type.decodedOptionalKey);
}
export type SchemaMetadataPresence = boolean;
export type SchemaType = Extract<Type, {
  readonly kind: "schema";
}>;
function schemaCodecDoc(scope: EmitNames, type: SchemaType): Doc {
  const argument = (t: Type): Doc =>
    bracketedType(scope, t, typeDoc(scope, t, ","));
  return [
    `${scope.effect("Schema")}.Codec`,
    typeArguments([
      argument(type.decoded),
      argument(type.encoded),
      requirementUnion(scope, type.decodeRequirements) ?? "never",
      requirementUnion(scope, type.encodeRequirements) ?? "never",
    ]),
  ];
}
/** A record type of `fields`: one line when it fits, else one field for each line. */
function objectTypeDoc(fields: readonly Doc[], forced: LayoutBreak): Doc {
  return group(
    [
      "{",
      indent([line, join([";", line], fields)]),
      ifBreak(";", undefined),
      line,
      "}",
    ],
    forced,
    undefined,
  );
}
/** The metadata record that a Schema type with metadata intersects with its codec. */
function metadataObject(
  scope: EmitNames,
  type: SchemaType,
  forced: LayoutBreak,
): Doc {
  const optionality = (
    key: boolean | undefined,
    side: boolean | undefined,
  ): string => trueFlag(key) || trueFlag(side) ? "optional" : "required";
  return objectTypeDoc([
    makeInputMember(scope, type),
    property(
      'readonly "~type.optionality"',
      `"${optionality(type.optionalKey, type.decodedOptionalKey)}"`,
    ),
    property(
      'readonly "~encoded.optionality"',
      `"${optionality(type.optionalKey, type.encodedOptionalKey)}"`,
    ),
    property(
      'readonly "~type.constructor.default"',
      `"${trueFlag(type.constructorDefault) ? "with-default" : "no-default"}"`,
    ),
  ], forced);
}
/** The make input member of a metadata record. */
function makeInputMember(scope: EmitNames, type: SchemaType): Doc {
  return property(
    'readonly "~type.make.in"',
    typeDoc(scope, type.makeInput ?? type.decoded, ";"),
  );
}
/**
 * `label type`, where `label` ends with `:` or ` =` and `type` is a Schema
 * type with metadata, and the text that `after` adds to that prefix. The record hugs the codec, as in
 * `Codec<...> & {`, when that first line fits. Else each member takes a line
 * that starts with `&`, and the text after the type keeps the indentation of
 * the members, as `deno fmt` does.
 */
export function schemaLabelDoc(
  scope: EmitNames,
  label: Doc,
  type: SchemaType,
  after: (prefix: Doc) => Doc,
): Doc {
  const codec = schemaCodecDoc(scope, type);
  return ifFits(
    [label, " ", codec, " & {"],
    after([label, " ", codec, " & ", metadataObject(scope, type, true)]),
    [
      label,
      indent([
        hard,
        "& ",
        codec,
        hard,
        "& ",
        after(metadataObject(scope, type, false)),
      ]),
    ],
  );
}
/** `name: type` for a parameter, with the layout of `schemaLabelDoc` for a Schema type with metadata. */
export function parameterDoc(
  scope: EmitNames,
  name: string,
  type: Type,
): Doc {
  const schema = metadataSchema(type);
  return schema === undefined
    ? property(name, typeDoc(scope, type, ","))
    : schemaLabelDoc(scope, [name, ":"], schema, (prefix) => prefix);
}
/** The Schema type with metadata that a result type or a type alias is, or undefined. */
function metadataSchema(type: Type): SchemaType | undefined {
  return type.kind === "schema" && hasSchemaMetadata(type) ? type : undefined;
}
/** The colon and result type of a function declaration. */
export function resultAnnotationDoc(
  scope: EmitNames,
  type: FunctionType,
): Doc {
  const schema = type.execution === "effect"
    ? undefined
    : metadataSchema(type.result);
  return schema === undefined
    ? [": ", resultTypeDoc(scope, type, true)]
    : schemaLabelDoc(scope, ":", schema, (prefix) => prefix);
}
/**
 * The type argument of `Schema.make` for a Schema type with metadata. The
 * parenthesized intersection sits on its own lines. It hugs its record when
 * the first line fits, as `deno fmt` does.
 */
export function schemaViewArgument(scope: EmitNames, type: SchemaType): Doc {
  const codec = schemaCodecDoc(scope, type);
  return [
    "<",
    indent([
      hard,
      ifFits(
        ["(", codec, " & {"],
        ["(", codec, " & ", metadataObject(scope, type, true), ")"],
        [
          "(",
          indent([
            hard,
            "& ",
            codec,
            hard,
            "& ",
            metadataObject(scope, type, false),
          ]),
          hard,
          ")",
        ],
      ),
    ]),
    hard,
    ">",
  ];
}
/**
 * The type argument of `Schema.make` that removes the constructor default of
 * `source`: the codec of `source`, its make input, and
 * `WithoutConstructorDefault`, one for each line.
 */
export function withoutConstructorDefaultArgument(
  scope: EmitNames,
  source: SchemaType,
): Doc {
  const first: Doc = hasSchemaMetadata(source)
    ? [
      "(",
      ifFits(
        // `deno fmt` hugs a parenthesized member only 4 columns earlier.
        [schemaCodecDoc(scope, source), " & {    "],
        [
          schemaCodecDoc(scope, source),
          " & ",
          metadataObject(scope, source, true),
        ],
        [
          indent([
            hard,
            "& ",
            schemaCodecDoc(scope, source),
            hard,
            "& ",
            metadataObject(scope, source, false),
          ]),
          hard,
        ],
      ),
      ")",
    ]
    : schemaCodecDoc(scope, source);
  const schema = scope.effect("Schema");
  return [
    "<",
    indent([
      hard,
      "(",
      indent([
        hard,
        "& ",
        first,
        hard,
        "& ",
        objectTypeDoc([makeInputMember(scope, source)], false),
        hard,
        `& ${schema}.WithoutConstructorDefault`,
      ]),
      hard,
      ")",
    ]),
    hard,
    ">",
  ];
}
/** The readonly record type that prints each field type with `print`. */
function recordTypeDoc(
  type: Extract<Type, {
    readonly kind: "record";
  }>,
  print: (type: Type) => Doc,
  members: (type: UnionType) => readonly Doc[],
): Doc {
  if (type.fields.length === 0) {
    return "{}";
  }
  const fields = type.fields.map((f) => {
    const label = ["readonly ", f.name, f.optional ? "?" : ""];
    return f.type.kind === "union"
      ? [label, ":", labelUnion(members(f.type))]
      : property(label, print(f.type));
  });
  return group(
    [
      "{",
      indent([line, join([";", line], fields)]),
      ifBreak(";", undefined),
      line,
      "}",
    ],
    undefined,
    undefined,
  );
}
/** The readonly tuple type that prints each element type with `print`. */
function tupleTypeDoc(
  type: Extract<Type, {
    readonly kind: "tuple";
  }>,
  print: (type: Type) => Doc,
): Doc {
  return bracketed("readonly [", "]", type.elements.map(print), false);
}
/** The text that follows a type on its line, such as ` =` or `,`. */
export type TypeTrail = string;
/**
 * A type. With a `trail`, a one-argument type breaks its brackets when it
 * does not fit with the trail. An inner type ends its line inside the broken
 * brackets, so it gets an empty trail.
 */
export function typeDoc(
  scope: EmitNames,
  type: Type,
  trail: TypeTrail | undefined,
): Doc {
  const inner = trail === undefined ? undefined : "";
  if (type.kind === "primitive") {
    if (type.name === "int") return "number";
    if (type.name === "unit") return "void";
    return type.name;
  }
  if (type.kind === "literal") {
    return literalText(type.value);
  }
  if (type.kind === "named") {
    return scope.nameOf(type.id);
  }
  if (type.kind === "array") {
    return [
      "ReadonlyArray",
      singleArgument(
        scope,
        type.element,
        typeDoc(scope, type.element, inner),
        trail,
      ),
    ];
  }
  if (type.kind === "tuple") {
    return tupleTypeDoc(
      type,
      (t) => bracketedType(scope, t, typeDoc(scope, t, ",")),
    );
  }
  if (type.kind === "option") {
    const option = scope.effect("Option");
    return [
      `${option}.Option`,
      singleArgument(
        scope,
        type.element,
        typeDoc(scope, type.element, inner),
        trail,
      ),
    ];
  }
  if (type.kind === "ref") {
    return [
      `${scope.effect("SynchronizedRef")}.SynchronizedRef`,
      singleArgument(
        scope,
        type.element,
        typeDoc(scope, type.element, inner),
        trail,
      ),
    ];
  }
  if (type.kind === "retry-schedule") {
    return [
      `${scope.effect("Schedule")}.Schedule`,
      typeArguments(["number", typeDoc(scope, type.error, undefined)]),
    ];
  }
  if (type.kind === "schema") {
    return hasSchemaMetadata(type)
      ? [schemaCodecDoc(scope, type), " & ", metadataObject(scope, type, true)]
      : schemaCodecDoc(scope, type);
  }
  if (type.kind === "record") {
    return recordTypeDoc(
      type,
      (t) => fieldTypeDoc(scope, t),
      (u) => typeUnionMembers(scope, u),
    );
  }
  if (type.kind === "union") {
    return unionDoc(typeUnionMembers(scope, type));
  }
  if (type.kind === "function") {
    return functionTypeDoc(scope, type, true);
  }
  if (type.kind === "effect") {
    return effectTypeDoc(
      scope,
      typeDoc(scope, type.result, undefined),
      type.effects,
    );
  }
  if (type.kind === "stream") {
    return [
      `${scope.effect("Stream")}.Stream`,
      deferredArguments(
        scope,
        [
          bracketedType(
            scope,
            type.element,
            typeDoc(scope, type.element, undefined),
          ),
        ],
        type.effects,
      ),
    ];
  }
  if (type.kind === "sink") {
    return [
      `${scope.effect("Sink")}.Sink`,
      typeArguments([
        typeDoc(scope, type.result, undefined),
        typeDoc(scope, type.input, undefined),
        type.leftover === undefined
          ? "never"
          : typeDoc(scope, type.leftover, undefined),
        ...channelTypeArguments(scope, type.effects),
      ]),
    ];
  }
  if (type.kind === "provider") {
    // `Layer.Layer<S1 | S2, E, Rq>`.
    const services = servicesOf(type.provides).map((id) => scope.nameOf(id));
    return [
      `${scope.effect("Layer")}.Layer`,
      deferredArguments(
        scope,
        [argumentUnion(services)],
        type.acquisition.effects,
      ),
    ];
  }
  return internal("unreachable type");
}
// ------------------------------------------------------------------ schemas
function schemaOfLiterals(
  scope: EmitNames,
  values: readonly (string | number | boolean | null)[],
): Doc {
  const schema = scope.effect("Schema");
  if (values.includes(null)) {
    const nonNull = values.filter((value) => value !== null);
    return nonNull.length === 0 ? `${schema}.Null` : hugCall(
      schema,
      "Union",
      "[",
      "]",
      [schemaOfLiterals(scope, nonNull), `${schema}.Null`],
      false,
      undefined,
    );
  }
  if (values.length === 1) {
    return member(
      schema,
      "Literal",
      callWith("", literalText(values[0])),
    );
  }
  return hugCall(
    schema,
    "Literals",
    "[",
    "]",
    values.map(literalText),
    false,
    undefined,
  );
}
type RecursiveTypes = ReadonlySet<string>;
type MaybeRecursiveTypes = RecursiveTypes | undefined;
/**
 * The TypeScript type that a type has after `schemaDoc` encodes it: a type with
 * identity becomes its base, an error becomes its Schema encoding, and each name of the
 * recursive group becomes its generated mirror type. The type has no function in it.
 */
export function encodedTypeDoc(
  scope: EmitNames,
  type: Type,
  recursive: MaybeRecursiveTypes,
): Doc {
  if (isDeferredKind(type)) {
    return internal("a deferred or function type has no schema");
  }
  if (type.kind === "primitive" || type.kind === "literal") {
    return typeDoc(scope, type, undefined);
  }
  if (type.kind === "named") {
    if (isClosedUnitId(type.id)) {
      return "number";
    }
    return recursive !== undefined && recursive.has(type.id)
      ? scope.encodedMirrorName(type.id)
      : [
        `${scope.effect("Schema")}.Codec.Encoded`,
        typeArguments([["typeof ", scope.nameOf(type.id)]]),
      ];
  }
  if (type.kind === "array") {
    return [
      "ReadonlyArray",
      fieldArgument(
        type.element,
        encodedTypeDoc(scope, type.element, recursive),
      ),
    ];
  }
  if (type.kind === "tuple") {
    return tupleTypeDoc(type, (t) => encodedTypeDoc(scope, t, recursive));
  }
  if (type.kind === "option") {
    return [
      `${scope.effect("Option")}.Option`,
      fieldArgument(
        type.element,
        encodedTypeDoc(scope, type.element, recursive),
      ),
    ];
  }
  if (type.kind === "record") {
    return recordTypeDoc(
      type,
      (t) => encodedTypeDoc(scope, t, recursive),
      (u) => encodedUnionMembers(scope, u, recursive),
    );
  }
  if (type.kind === "union") {
    return unionDoc(encodedUnionMembers(scope, type, recursive));
  }
  return internal("unreachable encoded type");
}
/** The `name: schema` entries of a struct. An optional field uses `optionalKey`. */
export function schemaFieldDocs(
  scope: EmitNames,
  fields: readonly Field[],
  recursive: MaybeRecursiveTypes,
): Doc[] {
  const schema = scope.effect("Schema");
  return fields.map((f) => {
    const inner = schemaDoc(scope, f.type, recursive);
    return property(
      fieldKey(f.name),
      f.optional ? member(schema, "optionalKey", callWith("", inner)) : inner,
    );
  });
}
/**
 * `schemaDoc` followed by `after`, a member chain such as `.check(...)`. A
 * record puts `after` inside the indent of a head that breaks before `.Struct`.
 */
export function schemaChainDoc(
  scope: EmitNames,
  type: Type,
  recursive: MaybeRecursiveTypes,
  after: Doc,
): Doc {
  if (type.kind === "record") {
    return hugCall(
      scope.effect("Schema"),
      "Struct",
      "{",
      "}",
      schemaFieldDocs(scope, type.fields, recursive),
      true,
      after,
    );
  }
  const schema = schemaDoc(scope, type, recursive);
  return after === "" ? schema : [schema, after];
}
/**
 * `Schema.suspend((): Schema.Codec<T, E> => T)`. `deno fmt` breaks at the last
 * break point before the end of the line: in the arrow, after `suspend(`, or
 * before `.suspend` (F63).
 */
function suspendDoc(schema: string, name: string, encoded: string): Doc {
  const codec = typeArguments([name, encoded]);
  const call: Doc = [
    `.suspend((): ${schema}.Codec`,
    codec,
    ifFits(
      [" => ", name, "),"],
      [" => ", name],
      [" =>", indent([hard, name]), hard],
    ),
    ")",
  ];
  return ifFits(
    `${schema}.suspend((): ${schema}.Codec<`,
    [schema, call],
    ifFits(
      `${schema}.suspend(`,
      [
        `${schema}.suspend(`,
        indent([hard, `(): ${schema}.Codec`, codec, " => ", name, ","]),
        hard,
        ")",
      ],
      [schema, indent([hard, call])],
    ),
  );
}
/** The Effect Schema value of a type. The type has no function or provider in it. */
export function schemaDoc(
  scope: EmitNames,
  type: Type,
  recursive: MaybeRecursiveTypes,
): Doc {
  const schema = scope.effect("Schema");
  if (isDeferredKind(type)) {
    return internal("a deferred or function type has no schema");
  }
  if (type.kind === "primitive") {
    if (type.name === "string") {
      return `${schema}.String`;
    }
    if (type.name === "boolean") {
      return `${schema}.Boolean`;
    }
    if (type.name === "number") {
      return `${schema}.Number`;
    }
    if (type.name === "int") {
      return scope.intSchemaName();
    }
    if (type.name === "unit") {
      return `${schema}.Void`;
    }
    if (type.name === "never") {
      return `${schema}.Never`;
    }
    if (type.name === "unknown") {
      return `${schema}.Unknown`;
    }
    return internal("unreachable primitive");
  }
  if (type.kind === "literal") {
    return schemaOfLiterals(scope, [type.value]);
  }
  if (type.kind === "named") {
    if (isClosedUnitId(type.id)) {
      return scope.intSchemaName();
    }
    return recursive !== undefined && recursive.has(type.id)
      ? suspendDoc(
        schema,
        scope.nameOf(type.id),
        scope.encodedMirrorName(type.id),
      )
      : scope.nameOf(type.id);
  }
  if (type.kind === "array") {
    return member(
      schema,
      "Array",
      callWith("", schemaDoc(scope, type.element, recursive)),
    );
  }
  if (type.kind === "tuple") {
    return hugCall(
      schema,
      "Tuple",
      "[",
      "]",
      type.elements.map((t) => schemaDoc(scope, t, recursive)),
      false,
      undefined,
    );
  }
  if (type.kind === "option") {
    return member(
      schema,
      "Option",
      callWith("", schemaDoc(scope, type.element, recursive)),
    );
  }
  if (type.kind === "record") {
    return hugCall(
      schema,
      "Struct",
      "{",
      "}",
      schemaFieldDocs(scope, type.fields, recursive),
      true,
      undefined,
    );
  }
  if (type.kind === "union") {
    const literals = type.members.flatMap((m) =>
      m.kind === "literal" ? [m.value] : []
    );
    if (literals.length === type.members.length) {
      return schemaOfLiterals(scope, literals);
    }
    return hugCall(
      schema,
      "Union",
      "[",
      "]",
      type.members.map((m) => schemaDoc(scope, m, recursive)),
      false,
      undefined,
    );
  }
  return internal("unreachable schema type");
}
