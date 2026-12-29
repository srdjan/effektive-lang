// Validation of the Schema builtins: the Schema constructors and the make, decode, and encode
// operations. The table of the constructors sits here.

import { AREA, type ValidationPath } from "../report.ts";
import { isTrue } from "../guards.ts";
import { emptyMap, setFrom } from "../../runtime.ts";
import {
  type Expr,
  type FunctionType,
  SCHEMA_ERROR_ID,
  SCHEMA_ISSUE_ID,
  type Type,
} from "../../ir.ts";
import { exprChildren } from "../expr_walk.ts";
import {
  governedLifecycleStatesIn,
  hasLifecycleWitness,
} from "../lifecycle_checks.ts";
import {
  combine,
  effectOf,
  invocationOf,
  isQuiet,
  QUIET,
  sortedUnique,
} from "../sets.ts";
import {
  asFunction,
  containsSecret,
  dataOnly,
  fits,
  foreignSealedOf,
  same,
  unfold,
} from "../typing.ts";
import { flagCore, type ValidatorCore } from "./context.ts";
import { type Comp, derivedResult, type Out } from "../results.ts";

type SchemaExpr = Extract<Expr, { readonly kind: "schema" }>;

type SchemaOp = SchemaExpr["op"];

type SchemaType = Extract<Type, { readonly kind: "schema" }>;

type DefaultKeyOp = Extract<
  SchemaOp,
  "default-key" | "default-null-key" | "default-encoded-key"
>;

const DEFAULT_KEY_NAMES: Readonly<Record<DefaultKeyOp, string>> = {
  "default-key": "schemaDefaultKey",
  "default-null-key": "schemaDefaultNullKey",
  "default-encoded-key": "schemaDefaultEncodedKey",
};

type SchemaCall = {
  readonly e: SchemaExpr;
  readonly path: string;
  readonly args: readonly Out[];
};

/**
 * How a Schema operation passes the self reference of a recursive Schema body.
 * - none: the operation cannot hold the reference.
 * - default: argument 0 holds it, and the later arguments must not.
 * - optional: arguments 0 and 1 hold it, and the callbacks after them must not.
 * - guarding: every argument holds it, and the operation guards the recursion.
 * - passing: every argument holds it, and the guard state passes through.
 */
type SchemaRecursion = "none" | "default" | "optional" | "guarding" | "passing";

type SchemaRow = {
  readonly run: (c: ValidatorCore, call: SchemaCall) => Comp;
  /** The input Schema may carry a constructor default. */
  readonly acceptsDefault: boolean;
  readonly recursion: SchemaRecursion;
};

/** The function has no failure outside `allowed`, and at most one failure. */
function failsOnly(fn: FunctionType, allowed: readonly string[]): boolean {
  const failures = fn.effects.failures;
  return failures.length === 0 ||
    (failures.length === 1 && allowed.includes(failures[0]));
}

function validSchemaCallback(fn: FunctionType | undefined): boolean {
  return fn !== undefined && failsOnly(fn, [SCHEMA_ISSUE_ID]) &&
    (fn.execution !== "pure" ||
      (fn.effects.failures.length === 0 &&
        fn.effects.requirements.length === 0));
}

/** The requirement sets of a Schema made from a source, a target, and two callbacks. */
function directionalRequirements(
  source: SchemaType,
  target: SchemaType,
  decode: FunctionType,
  encode: FunctionType,
): Pick<SchemaType, "decodeRequirements" | "encodeRequirements"> {
  return {
    decodeRequirements: sortedUnique([
      ...source.decodeRequirements,
      ...target.decodeRequirements,
      ...decode.effects.requirements,
    ]),
    encodeRequirements: sortedUnique([
      ...source.encodeRequirements,
      ...target.encodeRequirements,
      ...encode.effects.requirements,
    ]),
  };
}

function transformMetadata(
  source: SchemaType,
  target: SchemaType,
  decode: FunctionType,
  encode: FunctionType,
  inheritDefault: boolean,
): Pick<
  SchemaType,
  | "decodeRequirements"
  | "encodeRequirements"
  | "constructorDefault"
  | "makeInput"
> {
  const requirements = directionalRequirements(source, target, decode, encode);
  const hasDefault = inheritDefault && isTrue(target.constructorDefault);
  if (hasDefault && target.makeInput !== undefined) {
    return {
      decodeRequirements: requirements.decodeRequirements,
      encodeRequirements: requirements.encodeRequirements,
      constructorDefault: true,
      makeInput: target.makeInput,
    };
  }
  if (hasDefault) {
    return {
      decodeRequirements: requirements.decodeRequirements,
      encodeRequirements: requirements.encodeRequirements,
      constructorDefault: true,
    };
  }
  if (target.makeInput !== undefined) {
    return {
      decodeRequirements: requirements.decodeRequirements,
      encodeRequirements: requirements.encodeRequirements,
      makeInput: target.makeInput,
    };
  }
  return requirements;
}

function checkCallbackInputAuthority(
  c: ValidatorCore,
  call: SchemaCall,
  source: SchemaType,
  target: SchemaType,
): ValidatorCore {
  if (
    foreignSealedOf(c.env, source.decoded) !== undefined &&
    foreignSealedOf(c.env, target.decoded) === undefined
  ) {
    c = flagCore(
      c,
      AREA.types,
      call.path,
      "a foreign module cannot pass a sealed type to a schema transformation callback",
      call.e.span,
    );
  }
  return c;
}

/**
 * One row for each Schema operation. A new operation is a compile error
 * until it has a row. The columns are the handler, whether `schemaOf`
 * accepts an input with a constructor default, and the role of the
 * operation in a recursive Schema body.
 */
const schemaRows: Readonly<Record<SchemaOp, SchemaRow>> = {
  "identity": {
    run: (c, call) => schemaIdentity(c, call),
    acceptsDefault: false,
    recursion: "none",
  },
  "array": {
    run: (c, call) => schemaArray(c, call),
    acceptsDefault: false,
    recursion: "guarding",
  },
  "struct": {
    run: (c, call) => schemaStruct(c, call),
    acceptsDefault: false,
    recursion: "passing",
  },
  "optional-key": {
    run: (c, call) => schemaOptionalKey(c, call),
    acceptsDefault: true,
    recursion: "guarding",
  },
  "nullable": {
    run: (c, call) => schemaNullable(c, call),
    acceptsDefault: false,
    recursion: "none",
  },
  "null-to-missing-key": {
    run: (c, call) => schemaNullToMissingKey(c, call),
    acceptsDefault: true,
    recursion: "guarding",
  },
  "option-from-optional-key": {
    run: (c, call) => schemaOptionFromOptionalKey(c, call),
    acceptsDefault: true,
    recursion: "none",
  },
  "default-key": {
    run: (c, call) => schemaDefaultKey(c, call, "default-key"),
    acceptsDefault: true,
    recursion: "default",
  },
  "constructor-default": {
    run: (c, call) => schemaConstructorDefault(c, call),
    acceptsDefault: false,
    recursion: "default",
  },
  "default-null-key": {
    run: (c, call) => schemaDefaultKey(c, call, "default-null-key"),
    acceptsDefault: true,
    recursion: "default",
  },
  "default-encoded-key": {
    run: (c, call) => schemaDefaultKey(c, call, "default-encoded-key"),
    acceptsDefault: true,
    recursion: "default",
  },
  "optional-transform": {
    run: (c, call) => schemaOptionalTransform(c, call),
    acceptsDefault: false,
    recursion: "optional",
  },
  "optional-from-required": {
    run: (c, call) => schemaOptionalFromRequired(c, call),
    acceptsDefault: true,
    recursion: "optional",
  },
  "union": {
    run: (c, call) => schemaUnion(c, call),
    acceptsDefault: false,
    recursion: "passing",
  },
  "transform": {
    run: (c, call) => schemaTransform(c, call),
    acceptsDefault: false,
    recursion: "none",
  },
  "recursive": {
    run: (c, call) => schemaRecursive(c, call),
    acceptsDefault: false,
    recursion: "none",
  },
};

/**
 * The validator reads IR that can be forged, so an operation can lie
 * outside the type. The table is read only for an operation that it names.
 */
function isSchemaOp(op: string): op is SchemaOp {
  return Object.hasOwn(schemaRows, op);
}

export function schema(
  c: ValidatorCore,
  e: SchemaExpr,
  path: ValidationPath,
): Comp {
  const call: SchemaCall = {
    e: e,
    path: path,
    args: e.arguments.map((arg, i) => c.check(arg, `${path}.arguments[${i}]`)),
  };
  if (!isSchemaOp(e.op)) {
    return schemaBad(c, call, "unknown schema constructor");
  }
  const result = schemaRows[e.op].run(c, call);
  const recorded = unfold(c.env, e.type);
  if (
    recorded.kind === "schema" &&
    foreignSealedOf(c.env, recorded.decoded) !== undefined
  ) {
    c = flagCore(
      c,
      AREA.types,
      path,
      "a foreign module cannot derive a Schema that decodes to a sealed type",
      e.span,
    );
  }
  return result;
}

/** The Schema that the operation accepts as input, or undefined. */
function schemaOf(
  c: ValidatorCore,
  call: SchemaCall,
  type: Type,
): SchemaType | undefined {
  const found = unfold(c.env, type);
  const e = call.e;
  return found.kind === "schema" &&
      (e.op === "constructor-default" || (!isTrue(found.optionalKey) &&
        !isTrue(found.encodedOptionalKey) &&
        !isTrue(found.decodedOptionalKey))) &&
      (schemaRows[e.op].acceptsDefault ||
        !isTrue(found.constructorDefault)) &&
      // An equivalent make input is not a change. The checker has the same test
      // in `changedMakeInput`.
      (found.makeInput === undefined ||
        (fits(c.env, found.makeInput, found.decoded) &&
          fits(c.env, found.decoded, found.makeInput)) ||
        // Only "identity" is left out of the make-input operations.
        e.op !== "identity")
    ? found
    : undefined;
}

function schemaArg(
  c: ValidatorCore,
  call: SchemaCall,
  index: number,
): SchemaType | undefined {
  const arg = call.args[index];
  return arg === undefined ? undefined : schemaOf(c, call, arg.type);
}

function optionalArg(
  c: ValidatorCore,
  call: SchemaCall,
  index: number,
): SchemaType | undefined {
  const arg = call.args[index];
  if (arg === undefined) return undefined;
  const found = unfold(c.env, arg.type);
  return found.kind === "schema" && isTrue(found.optionalKey) &&
      !isTrue(found.encodedOptionalKey) &&
      !isTrue(found.decodedOptionalKey)
    ? found
    : undefined;
}

function functionArg(
  c: ValidatorCore,
  call: SchemaCall,
  index: number,
): FunctionType | undefined {
  const arg = call.args[index];
  return arg === undefined ? undefined : asFunction(c.env, arg.type);
}

function typeArg(
  c: ValidatorCore,
  call: SchemaCall,
  index: number,
): Type | undefined {
  const arg = call.args[index];
  return arg === undefined ? undefined : unfold(c.env, arg.type);
}

function closureArg(
  call: SchemaCall,
  index: number,
): boolean {
  return call.e.arguments[index]?.kind === "closure";
}

function schemaBad(c: ValidatorCore, call: SchemaCall, message: string): Comp {
  c = flagCore(c, AREA.types, call.path, message, call.e.span);
  return c.poison();
}

function schemaResult(call: SchemaCall, type: Type): Comp {
  return derivedResult(type, combine(call.args));
}

function schemaIdentity(c: ValidatorCore, call: SchemaCall): Comp {
  const hint = schemaOf(c, call, call.e.type);
  if (
    call.args.length !== 0 || hint === undefined ||
    !same(c.env, hint.decoded, hint.encoded) ||
    hint.decodeRequirements.length || hint.encodeRequirements.length ||
    !dataOnly(c.env, hint.decoded, "value")
  ) {
    return schemaBad(
      c,
      call,
      "schema() needs an identity data Schema with no services",
    );
  }
  // `hint` is the unfolded type. The recorded type keeps the name of a named
  // Schema, as the checker does.
  return derivedResult(call.e.type, QUIET);
}

function schemaConstructorDefault(c: ValidatorCore, call: SchemaCall): Comp {
  const source = schemaArg(c, call, 0);
  const fn = functionArg(c, call, 1);
  if (
    call.args.length !== 2 || source === undefined || fn === undefined ||
    !closureArg(call, 1) ||
    fn.parameters.length !== 0 || fn.effects.requirements.length !== 0 ||
    !failsOnly(fn, [SCHEMA_ISSUE_ID]) ||
    (fn.execution === "pure" && fn.effects.failures.length !== 0) ||
    !fits(c.env, fn.result, source.makeInput ?? source.decoded)
  ) {
    return schemaBad(
      c,
      call,
      "schemaConstructorDefault needs an inline make-input callback with no services and only SchemaIssue failure",
    );
  }
  return schemaResult(call, { ...source, constructorDefault: true });
}

function schemaArray(c: ValidatorCore, call: SchemaCall): Comp {
  const input = schemaArg(c, call, 0);
  if (call.args.length !== 1 || input === undefined) {
    return schemaBad(c, call, "schemaArray needs one Schema");
  }
  return schemaResult(call, {
    kind: "schema",
    decoded: { kind: "array", element: input.decoded },
    encoded: { kind: "array", element: input.encoded },
    makeInput: {
      kind: "array",
      element: input.makeInput ?? input.decoded,
    },
    decodeRequirements: input.decodeRequirements,
    encodeRequirements: input.encodeRequirements,
  });
}

function isNullableEncoded(env: ValidatorCore["env"], type: Type): boolean {
  const unfolded = unfold(env, type);
  return unfolded.kind === "primitive" && unfolded.name === "unknown";
}

function schemaNullable(c: ValidatorCore, call: SchemaCall): Comp {
  const input = schemaArg(c, call, 0);
  if (
    call.args.length !== 1 || input === undefined ||
    isNullableEncoded(c.env, input.encoded)
  ) {
    return schemaBad(
      c,
      call,
      "schemaNullable needs one ordinary Schema with a non-nullable encoded type",
    );
  }
  return schemaResult(call, {
    kind: "schema",
    decoded: { kind: "option", element: input.decoded },
    encoded: { kind: "primitive", name: "unknown" },
    decodeRequirements: input.decodeRequirements,
    encodeRequirements: input.encodeRequirements,
  });
}

function schemaNullToMissingKey(c: ValidatorCore, call: SchemaCall): Comp {
  const input = schemaArg(c, call, 0);
  if (
    call.args.length !== 1 || input === undefined ||
    isNullableEncoded(c.env, input.encoded)
  ) {
    return schemaBad(
      c,
      call,
      "schemaNullToMissingKey needs one ordinary Schema with a non-nullable encoded type",
    );
  }
  return schemaResult(call, {
    ...input,
    encoded: { kind: "primitive", name: "unknown" },
    optionalKey: true,
  });
}

function schemaOptionalKey(c: ValidatorCore, call: SchemaCall): Comp {
  const input = schemaArg(c, call, 0);
  if (call.args.length !== 1 || input === undefined) {
    return schemaBad(c, call, "schemaOptionalKey needs one ordinary Schema");
  }
  return schemaResult(call, { ...input, optionalKey: true });
}

function schemaOptionFromOptionalKey(c: ValidatorCore, call: SchemaCall): Comp {
  const input = schemaArg(c, call, 0);
  if (call.args.length !== 1 || input === undefined) {
    return schemaBad(
      c,
      call,
      "schemaOptionFromOptionalKey needs one ordinary Schema",
    );
  }
  const plain: SchemaType = {
    kind: "schema",
    decoded: input.decoded,
    encoded: input.encoded,
    decodeRequirements: input.decodeRequirements,
    encodeRequirements: input.encodeRequirements,
  };
  return schemaResult(call, {
    ...plain,
    decoded: { kind: "option", element: input.decoded },
    makeInput: { kind: "option", element: input.decoded },
    encodedOptionalKey: true,
  });
}

function schemaDefaultKey(
  c: ValidatorCore,
  call: SchemaCall,
  op: DefaultKeyOp,
): Comp {
  const name = DEFAULT_KEY_NAMES[op];
  const direction = op === "default-encoded-key" ? "encoded" : "decoded";
  const input = schemaArg(c, call, 0);
  const fallback = functionArg(c, call, 1);
  const validFailure = fallback !== undefined &&
    failsOnly(fallback, [SCHEMA_ISSUE_ID, SCHEMA_ERROR_ID]);
  const options = call.e.arguments[2];
  if (options !== undefined) {
    const field = options.kind === "record" && options.fields.length === 1
      ? options.fields[0]
      : undefined;
    if (
      field?.name !== "encodingStrategy" ||
      field.value.kind !== "literal" ||
      (field.value.value !== "omit" && field.value.value !== "passthrough")
    ) {
      return schemaBad(
        c,
        call,
        `${name} options need one literal "omit" or "passthrough" encodingStrategy`,
      );
    }
  }
  if (
    (call.args.length !== 2 && call.args.length !== 3) ||
    input === undefined || fallback === undefined ||
    !closureArg(call, 1) ||
    fallback.parameters.length !== 0 ||
    !validFailure ||
    (fallback.execution === "pure" &&
      (fallback.effects.failures.length !== 0 ||
        fallback.effects.requirements.length !== 0)) ||
    !fits(c.env, fallback.result, input[direction])
  ) {
    return schemaBad(
      c,
      call,
      `${name} needs a callback returning the ${direction} field type with only SchemaIssue or SchemaError failure`,
    );
  }
  if (
    op === "default-null-key" &&
    isNullableEncoded(c.env, input.encoded)
  ) {
    return schemaBad(
      c,
      call,
      `${name} needs a non-nullable encoded field type`,
    );
  }
  return schemaResult(call, {
    ...input,
    encoded: op === "default-null-key"
      ? { kind: "primitive", name: "unknown" }
      : input.encoded,
    encodedOptionalKey: true,
    decodeRequirements: sortedUnique([
      ...input.decodeRequirements,
      ...fallback.effects.requirements,
    ]),
  });
}

function schemaStruct(c: ValidatorCore, call: SchemaCall): Comp {
  const record = typeArg(c, call, 0);
  if (
    call.args.length !== 1 || record?.kind !== "record" ||
    record.fields.some((field) => field.optional)
  ) return schemaBad(c, call, "schemaStruct needs required Schema fields");
  const fields = record.fields.flatMap((field) => {
    const schema = unfold(c.env, field.type);
    return schema.kind === "schema" ? [{ field: field, schema: schema }] : [];
  });
  if (fields.length !== record.fields.length) {
    return schemaBad(
      c,
      call,
      "schemaStruct field is not a Schema or optional descriptor",
    );
  }
  return schemaResult(call, {
    kind: "schema",
    decoded: {
      kind: "record",
      fields: fields.map((item) => ({
        name: item.field.name,
        optional: isTrue(item.schema.optionalKey) ||
          isTrue(item.schema.decodedOptionalKey),
        type: item.schema.decoded,
      })),
    },
    encoded: {
      kind: "record",
      fields: fields.map((item) => ({
        name: item.field.name,
        optional: isTrue(item.schema.optionalKey) ||
          isTrue(item.schema.encodedOptionalKey),
        type: item.schema.encoded,
      })),
    },
    makeInput: {
      kind: "record",
      fields: fields.map((item) => ({
        name: item.field.name,
        type: item.schema.makeInput ?? item.schema.decoded,
        optional: isTrue(item.schema.optionalKey) ||
          isTrue(item.schema.decodedOptionalKey) ||
          isTrue(item.schema.constructorDefault),
      })),
    },
    decodeRequirements: sortedUnique(
      fields.flatMap((item) => item.schema.decodeRequirements),
    ),
    encodeRequirements: sortedUnique(
      fields.flatMap((item) => item.schema.encodeRequirements),
    ),
  });
}

function schemaUnion(c: ValidatorCore, call: SchemaCall): Comp {
  const list = call.e.arguments[0];
  const tuple = typeArg(c, call, 0);
  if (
    call.args.length !== 1 || list?.kind !== "tuple" ||
    tuple?.kind !== "tuple" || tuple.elements.length < 2
  ) {
    return schemaBad(c, call, "schemaUnion needs an inline tuple of branches");
  }
  const branches = tuple.elements.map((element) => schemaOf(c, call, element));
  if (branches.some((branch) => branch === undefined)) {
    return schemaBad(
      c,
      call,
      "schemaUnion branches must be ordinary Schema values",
    );
  }
  const schemas = branches.filter((branch) => branch !== undefined);
  return schemaResult(call, {
    kind: "schema",
    decoded: { kind: "union", members: schemas.map((s) => s.decoded) },
    encoded: { kind: "union", members: schemas.map((s) => s.encoded) },
    makeInput: {
      kind: "union",
      members: schemas.map((s) => s.makeInput ?? s.decoded),
    },
    decodeRequirements: sortedUnique(
      schemas.flatMap((s) => s.decodeRequirements),
    ),
    encodeRequirements: sortedUnique(
      schemas.flatMap((s) => s.encodeRequirements),
    ),
  });
}

function schemaOptionalFromRequired(c: ValidatorCore, call: SchemaCall): Comp {
  const source = schemaArg(c, call, 0);
  const target = optionalArg(c, call, 1);
  const decode = functionArg(c, call, 2);
  const encode = functionArg(c, call, 3);
  if (
    call.args.length !== 4 || source === undefined || target === undefined ||
    !validSchemaCallback(decode) || !validSchemaCallback(encode) ||
    decode?.parameters.length !== 1 || encode?.parameters.length !== 1 ||
    !fits(c.env, source.decoded, decode.parameters[0]) ||
    !fits(
      c.env,
      { kind: "option", element: target.encoded },
      encode.parameters[0],
    ) ||
    !fits(c.env, decode.result, {
      kind: "option",
      element: target.encoded,
    }) ||
    !fits(c.env, encode.result, source.decoded) ||
    !closureArg(call, 2) ||
    !closureArg(call, 3)
  ) {
    return schemaBad(
      c,
      call,
      "schemaOptionalFromRequired needs required-to-optional callbacks with only SchemaIssue failure",
    );
  }
  c = checkCallbackInputAuthority(c, call, source, target);
  return schemaResult(call, {
    ...transformMetadata(source, target, decode, encode, true),
    kind: "schema",
    decoded: target.decoded,
    encoded: source.encoded,
    decodedOptionalKey: true,
  });
}

function schemaOptionalTransform(c: ValidatorCore, call: SchemaCall): Comp {
  const source = optionalArg(c, call, 0);
  const target = optionalArg(c, call, 1);
  const decode = functionArg(c, call, 2);
  const encode = functionArg(c, call, 3);
  if (
    call.args.length !== 4 || source === undefined || target === undefined ||
    !validSchemaCallback(decode) || !validSchemaCallback(encode) ||
    decode?.parameters.length !== 1 || encode?.parameters.length !== 1 ||
    !fits(
      c.env,
      { kind: "option", element: source.decoded },
      decode.parameters[0],
    ) ||
    !fits(
      c.env,
      { kind: "option", element: target.encoded },
      encode.parameters[0],
    ) ||
    !fits(c.env, decode.result, {
      kind: "option",
      element: target.encoded,
    }) ||
    !fits(c.env, encode.result, {
      kind: "option",
      element: source.decoded,
    }) ||
    !closureArg(call, 2) ||
    !closureArg(call, 3)
  ) {
    return schemaBad(
      c,
      call,
      "schemaOptionalTransform needs directional Option callbacks with only SchemaIssue failure",
    );
  }
  c = checkCallbackInputAuthority(c, call, source, target);
  return schemaResult(call, {
    ...transformMetadata(source, target, decode, encode, true),
    kind: "schema",
    decoded: target.decoded,
    encoded: source.encoded,
    optionalKey: true,
  });
}

function schemaRecursive(c: ValidatorCore, call: SchemaCall): Comp {
  // `hint` is the unfolded type. The callback and the result use the recorded
  // type, which keeps the name of a named Schema, as the checker does.
  const expected = call.e.type;
  const hint = schemaOf(c, call, expected);
  const fn = functionArg(c, call, 0);
  if (
    call.args.length !== 1 || hint === undefined || fn === undefined ||
    fn.parameters.length !== 1 ||
    !fits(c.env, expected, fn.parameters[0]) ||
    !fits(c.env, fn.result, expected) || !isQuiet(invocationOf(fn)) ||
    !dataOnly(c.env, hint.decoded, "value") ||
    !dataOnly(c.env, hint.encoded, "wire-value") ||
    !dataOnly(c.env, hint.makeInput ?? hint.decoded, "value") ||
    !guardedSchemaBody(c, call.e.arguments[0])
  ) {
    return schemaBad(
      c,
      call,
      "schemaRecursive needs a pure body from self to the expected data Schema",
    );
  }
  return schemaResult(call, expected);
}

function schemaTransform(c: ValidatorCore, call: SchemaCall): Comp {
  const source = schemaArg(c, call, 0);
  const target = schemaArg(c, call, 1);
  const decode = functionArg(c, call, 2);
  const encode = functionArg(c, call, 3);
  function callbackResult(
    fn: NonNullable<typeof decode>,
    value: Type,
  ): boolean {
    if (fn.effects.failures.length === 0) {
      return fits(c.env, fn.result, {
        kind: "option",
        element: value,
      });
    }
    return fn.effects.failures.length === 1 &&
      fn.effects.failures[0] === SCHEMA_ISSUE_ID &&
      fits(c.env, fn.result, value);
  }
  if (
    call.args.length !== 4 || source === undefined || target === undefined ||
    decode === undefined || encode === undefined ||
    decode.parameters.length !== 1 || encode.parameters.length !== 1 ||
    !fits(c.env, source.decoded, decode.parameters[0]) ||
    !fits(c.env, target.encoded, encode.parameters[0]) ||
    !callbackResult(decode, target.encoded) ||
    !callbackResult(encode, source.decoded) ||
    !closureArg(call, 2) ||
    !closureArg(call, 3)
  ) {
    return schemaBad(
      c,
      call,
      "schemaTransform callback types or failure channels do not match",
    );
  }
  c = checkCallbackInputAuthority(c, call, source, target);
  return schemaResult(call, {
    ...transformMetadata(source, target, decode, encode, false),
    kind: "schema",
    decoded: target.decoded,
    encoded: source.encoded,
  });
}

function guardedSchemaBody(
  c: ValidatorCore,
  callback: Expr | undefined,
): boolean {
  if (
    callback?.kind !== "closure" || callback.parameters.length !== 1 ||
    callback.body.kind !== "schema" ||
    (callback.body.op !== "struct" && callback.body.op !== "union")
  ) return false;
  const self = callback.parameters[0].id;
  function containsSelf(value: Expr): boolean {
    return (value.kind === "reference" && value.target === self) ||
      exprChildren(value).some(containsSelf);
  }
  const branches = callback.body.op === "union" &&
      callback.body.arguments[0]?.kind === "tuple"
    ? callback.body.arguments[0].elements
    : undefined;
  const tagMaps = (branches ?? []).map((branch) => {
    const schema = unfold(c.env, branch.type);
    const decoded = schema.kind === "schema"
      ? unfold(c.env, schema.decoded)
      : undefined;
    const encoded = schema.kind === "schema"
      ? unfold(c.env, schema.encoded)
      : undefined;
    let candidates = emptyMap<string, string>();
    if (decoded?.kind !== "record" || encoded?.kind !== "record") {
      return candidates;
    }
    for (const field of decoded.fields) {
      if (field.optional) continue;
      const other = encoded.fields.find((item) => item.name === field.name);
      if (other === undefined || other.optional) continue;
      const left = unfold(c.env, field.type);
      const right = unfold(c.env, other.type);
      if (
        left.kind === "literal" && right.kind === "literal" &&
        typeof left.value === "string" && left.value === right.value
      ) candidates = candidates.set(field.name, left.value);
    }
    return candidates;
  });
  const tagged = tagMaps.length >= 2 &&
    [...tagMaps[0].keys()].some((name) => {
      const values = tagMaps.map((candidate) => candidate.get(name));
      return values.every((value) => value !== undefined) &&
        setFrom(values).size === values.length;
    });
  const finiteChoice = branches !== undefined && tagged &&
    branches.some((branch) => !containsSelf(branch));
  let found = false;
  function visit(value: Expr, guarded: boolean): boolean {
    if (!containsSelf(value)) return true;
    if (value.kind === "reference") {
      found = true;
      return guarded;
    }
    if (value.kind === "record") {
      return value.fields.every((field) => visit(field.value, guarded));
    }
    if (value.kind === "schema") {
      const role = isSchemaOp(value.op)
        ? schemaRows[value.op].recursion
        : "none";
      if (role === "default") {
        return value.arguments.length >= 2 &&
          value.arguments.slice(1).every((argument) =>
            !containsSelf(argument)
          ) &&
          visit(value.arguments[0], guarded);
      }
      if (role === "optional") {
        return value.arguments.length === 4 &&
          value.arguments.slice(2).every((argument) =>
            !containsSelf(argument)
          ) &&
          value.arguments.slice(0, 2).every((argument) =>
            visit(argument, guarded)
          );
      }
      if (role === "guarding") {
        return value.arguments.every((argument) => visit(argument, true));
      }
      if (role === "passing") {
        return value.arguments.every((argument) => visit(argument, guarded));
      }
      return false;
    }
    if (value.kind === "tuple") {
      return value.elements.every((element) => visit(element, guarded));
    }
    return false;
  }
  return visit(callback.body, finiteChoice) && found;
}

export function schemaOperation(
  c: ValidatorCore,
  e: Extract<
    Expr,
    { kind: "schema-decode" | "schema-encode" | "schema-make" }
  >,
  path: ValidationPath,
): Comp {
  const schema = c.check(e.schema, `${path}.schema`);
  const input = c.check(e.input, `${path}.input`);
  const type = unfold(c.env, schema.type);
  if (
    type.kind !== "schema" || isTrue(type.constructorDefault) ||
    (e.kind === "schema-make" &&
      (isTrue(type.optionalKey) || isTrue(type.encodedOptionalKey) ||
        isTrue(type.decodedOptionalKey)))
  ) {
    c = flagCore(
      c,
      AREA.types,
      path,
      "schema runner needs an ordinary Schema value",
      e.span,
    );
    return c.poison();
  }
  if (
    e.kind !== "schema-encode" &&
    foreignSealedOf(c.env, type.decoded) !== undefined
  ) {
    c = flagCore(
      c,
      AREA.types,
      path,
      "a foreign module cannot decode or make a sealed type",
      e.span,
    );
  }
  if (e.kind === "schema-decode" && containsSecret(c.env, input.type)) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.input`,
      "schemaDecode input cannot hold a secret type",
      e.input.span,
    );
  }
  if (
    e.kind === "schema-decode" && e.allErrors !== undefined &&
    typeof e.allErrors !== "boolean"
  ) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.allErrors`,
      "schemaDecode allErrors must be true when present",
      e.span,
    );
  }
  if (e.kind === "schema-make") {
    const decodedStates = governedLifecycleStatesIn(
      c.env,
      c.ctx.world.lifecyclesByState,
      type.decoded,
    );
    if (decodedStates.size > 0) {
      const inputStates = governedLifecycleStatesIn(
        c.env,
        c.ctx.world.lifecyclesByState,
        input.type,
      );
      for (const stateId of decodedStates) {
        if (inputStates.has(stateId)) continue;
        const lc = c.ctx.world.lifecyclesByState.get(stateId);
        if (
          lc !== undefined &&
          !hasLifecycleWitness(c.env, lc, stateId, c.activeLocals())
        ) {
          c = flagCore(
            c,
            AREA.types,
            path,
            `schemaMake constructing lifecycle state ${stateId} requires a declared predecessor state in scope`,
            e.span,
          );
        }
      }
    }
  }
  if (
    e.kind === "schema-encode" &&
    (containsSecret(c.env, type.decoded) ||
      containsSecret(c.env, type.encoded) ||
      containsSecret(c.env, input.type))
  ) {
    c = flagCore(
      c,
      AREA.types,
      path,
      "schemaEncode cannot serialize a secret type",
      e.span,
    );
  }
  if (
    e.kind !== "schema-decode" &&
    !c.accepts(
      e.input,
      input.type,
      e.kind === "schema-make" ? type.makeInput ?? type.decoded : type.decoded,
      `${path}.input`,
    )
  ) {
    c = flagCore(
      c,
      AREA.types,
      `${path}.input`,
      `${
        e.kind === "schema-make" ? "schemaMake" : "schemaEncode"
      } input does not fit decoded type`,
      e.input.span,
    );
  }
  let requirements = type.encodeRequirements;
  if (e.kind === "schema-make") requirements = [];
  else if (e.kind === "schema-decode") {
    requirements = type.decodeRequirements;
  }
  return derivedResult(
    e.kind === "schema-encode" ? type.encoded : type.decoded,
    combine([
      schema,
      input,
      effectOf(
        [e.kind === "schema-make" ? SCHEMA_ISSUE_ID : SCHEMA_ERROR_ID],
        requirements,
      ),
    ]),
  );
}
