// The declarations of the generated helpers of a module: `$int`, `$rem`, `$div`,
// `$round`, `$at`, `$sort`, `$schedule`, `$unmatched`, `$Int`, `$hostCheck`, and
// `$outcome`.
// Each one reads the name of its helper from the module state, so the call
// registers the name and its imports.
import {
  braces,
  type Doc,
  group,
  hard,
  ifBreak,
  indent,
  join,
  line,
  soft,
} from "./doc.ts";
import type { ModuleState } from "./module_state.ts";
/** `const $int = ...` */
export function intFunctionDeclaration(scope: ModuleState): Doc {
  const name = scope.intFunction();
  return [
    `const ${name} = (value: number): number => `,
    braces([
      'if (!Number.isSafeInteger(value)) throw new RangeError("int overflow");',
      "return value + 0;",
    ]),
    ";",
  ];
}
/** `const $rem = ...`: the remainder of an `int`, which gives no `-0` and no `NaN`. */
export function remainderDeclaration(scope: ModuleState): Doc {
  const name = scope.remainder();
  return group(
    [
      `const ${name} = (left: number, right: number): number =>`,
      indent([line, "left % right + 0;"]),
    ],
    undefined,
    undefined,
  );
}
/** `const $div = ...`: the quotient of two `int` values, truncated toward zero and exact. */
export function divideDeclaration(scope: ModuleState): Doc {
  const name = scope.divide();
  return group(
    [
      `const ${name} = (left: number, right: number): number =>`,
      indent([line, "Number(BigInt(left) / BigInt(right));"]),
    ],
    undefined,
    undefined,
  );
}
/** `const $round = ...`: `Math.round` with the half rounded away from zero and no `-0`. */
export function roundDeclaration(scope: ModuleState): Doc {
  const name = scope.round();
  return [
    `const ${name} = (value: number): number => `,
    braces([
      "if (value < 0) return -Math.round(-value) + 0;",
      "return Math.round(value) + 0;",
    ]),
    ";",
  ];
}
/** `const $tryInt = ...`: `Some` of a safe integer (normalizing `-0`), else `None`. */
export function tryIntDeclaration(scope: ModuleState): Doc {
  const name = scope.tryInt();
  const option = scope.effect("Option");
  return [
    `const ${name} = (value: number): ${option}.Option<number> => `,
    braces([
      `return Number.isSafeInteger(value) ? ${option}.some(value + 0) : ${option}.none();`,
    ]),
    ";",
  ];
}
/** `const $parse = ...`: synchronous Schema.is parse into `Option<S["Type"]>`. */
export function parseDeclaration(scope: ModuleState): Doc {
  const name = scope.parse();
  const option = scope.effect("Option");
  const schema = scope.effect("Schema");
  return [
    `const ${name} = <S extends ${schema}.Top>(`,
    indent([hard, "schema: S,", hard, "value: unknown,"]),
    hard,
    `): ${option}.Option<S["Type"]> =>`,
    indent([
      hard,
      `${schema}.is(schema)(value) ? ${option}.some(value) : ${option}.none();`,
    ]),
  ];
}
/** `const $at = ...`: `Some` of the element at an index in range, else `None`. An element can be `null`. */
export function atDeclaration(scope: ModuleState): Doc {
  const name = scope.at();
  const option = scope.effect("Option");
  return [
    `const ${name} = <T>(xs: ReadonlyArray<T>, i: number): ${option}.Option<T> => `,
    braces([
      `return i >= 0 && i < xs.length ? ${option}.some(xs[i]!) : ${option}.none();`,
    ]),
    ";",
  ];
}
/** `const $last = ...`: the last element of a statically non-empty array. */
export function lastDeclaration(scope: ModuleState): Doc {
  const name = scope.last();
  return group(
    [
      `const ${name} = <T>(xs: ReadonlyArray<T>): T =>`,
      indent([line, "xs[xs.length - 1]!;"]),
    ],
    undefined,
    undefined,
  );
}
/** `const $filterMap = ...`: maps elements to `Option<B>` and keeps `Some` payloads. */
export function filterMapDeclaration(scope: ModuleState): Doc {
  const name = scope.filterMap();
  const option = scope.effect("Option");
  return [
    `const ${name} = <A, B>(`,
    indent([
      hard,
      "xs: ReadonlyArray<A>,",
      hard,
      `f: (x: A) => ${option}.Option<B>,`,
    ]),
    hard,
    "): B[] => ",
    braces([
      "const out: B[] = [];",
      [
        "for (const x of xs) ",
        braces([
          "const item = f(x);",
          `if (${option}.isSome(item)) out.push(item.value);`,
        ]),
      ],
      "return out;",
    ]),
    ";",
  ];
}
/** `const $filterMapEffect = ...`: effectful `filterMap` with optional concurrency. */
export function filterMapEffectDeclaration(scope: ModuleState): Doc {
  const name = scope.filterMapEffect();
  const effect = scope.effect("Effect");
  const option = scope.effect("Option");
  return [
    `const ${name} = <A, B, E, R>(`,
    indent([
      hard,
      "xs: ReadonlyArray<A>,",
      hard,
      `f: (x: A) => ${effect}.Effect<${option}.Option<B>, E, R>,`,
      hard,
      'options?: { readonly concurrency: number | "unbounded" },',
    ]),
    hard,
    `): ${effect}.Effect<B[], E, R> =>`,
    indent([
      hard,
      `${effect}.map(`,
      indent([
        hard,
        "options === undefined",
        indent([
          hard,
          `? ${effect}.forEach(xs, f)`,
          hard,
          `: ${effect}.forEach(xs, f, options),`,
        ]),
        hard,
        "(items) => ",
        braces([
          "const out: B[] = [];",
          [
            "for (const item of items) ",
            braces([`if (${option}.isSome(item)) out.push(item.value);`]),
          ],
          "return out;",
        ]),
        ",",
      ]),
      hard,
      ");",
    ]),
  ];
}
/** `const $reduce1 = ...`: effectful left reduction over a statically non-empty array. */
export function reduce1EffectDeclaration(scope: ModuleState): Doc {
  const name = scope.reduce1Effect();
  const effect = scope.effect("Effect");
  return [
    `const ${name} = <A, E, R>(`,
    indent([
      hard,
      "xs: ReadonlyArray<A>,",
      hard,
      `f: (acc: A, item: A) => ${effect}.Effect<A, E, R>,`,
    ]),
    hard,
    `): ${effect}.Effect<A, E, R> =>`,
    indent([hard, `${effect}.reduce(xs.slice(1), () => xs[0]!, f);`]),
  ];
}
/**
 * `function $sort`: a stable copy of an array in ascending order of the element or of
 * its key, which is a number or a string. NaN sorts after every number, and two NaN are equal.
 */
export function sortDeclaration(scope: ModuleState): Doc {
  const name = scope.sort();
  return [
    `function ${name}<T extends number | string>(xs: ReadonlyArray<T>): T[];`,
    hard,
    `function ${name}<T, K extends number | string>(`,
    indent([hard, "xs: ReadonlyArray<T>,", hard, "key: (x: T) => K,"]),
    hard,
    "): T[];",
    hard,
    `function ${name}<T, K extends number | string>(`,
    indent([hard, "xs: ReadonlyArray<T>,", hard, "key?: (x: T) => K,"]),
    hard,
    "): T[] ",
    braces([
      [
        "const compare = (x: K, y: K): number => ",
        braces([
          "if (x < y) return -1;",
          "if (x > y) return 1;",
          "if (x === y || (x !== x && y !== y)) return 0;",
          "return x !== x ? 1 : -1;",
        ]),
        ";",
      ],
      [
        "if (key === undefined) ",
        braces([
          "return [...xs].sort(compare as unknown as (a: T, b: T) => number);",
        ]),
      ],
      "const pairs = xs.map((value) => [value, key(value)] as const);",
      "pairs.sort((a, b) => compare(a[1], b[1]));",
      "return pairs.map((pair) => pair[0]);",
    ]),
  ];
}
/**
 * `const $schedule = ...`: the retry schedule of a step. The step gives a
 * compile-time proved non-negative delay of an attempt, or `None` to stop.
 */
export function scheduleDeclaration(scope: ModuleState): Doc {
  const name = scope.schedule();
  const schedule = scope.effect("Schedule");
  const effect = scope.effect("Effect");
  const option = scope.effect("Option");
  const cause = scope.effect("Cause");
  const duration = scope.effect("Duration");
  return [
    `const ${name} = <E>(`,
    indent([
      hard,
      `step: (error: E, attempt: number) => ${option}.Option<number>,`,
    ]),
    hard,
    `): ${schedule}.Schedule<number, E> =>`,
    indent([
      hard,
      `${schedule}.fromStepWithMetadata<E, number, never, never, never, never>(`,
      indent([
        hard,
        `${effect}.succeed((meta: ${schedule}.InputMetadata<E>) => `,
        braces([
          "const delay = step(meta.input, meta.attempt);",
          `if (${option}.isNone(delay)) return ${cause}.done(meta.attempt);`,
          `return ${effect}.succeed([meta.attempt, ${duration}.millis(delay.value)]);`,
        ]),
        "),",
      ]),
      hard,
      ");",
    ]),
  ];
}
const OUTSIDE_MATCH_TYPE =
  'throw new TypeError("a match received a value outside its type");';

/** `const $unmatched = ...` */
export function unmatchedDeclaration(scope: ModuleState): Doc {
  const name = scope.unmatched();
  return [
    `const ${name} = (_value: never): never => `,
    braces([OUTSIDE_MATCH_TYPE]),
    ";",
  ];
}
/** Checks a condition and preserves the defect of the retired match form. */
export function booleanConditionDeclaration(scope: ModuleState): Doc {
  return [
    `const ${scope.booleanCondition()} = (value: boolean): boolean => `,
    braces([
      "if (value === true || value === false) return value;",
      OUTSIDE_MATCH_TYPE,
    ]),
    ";",
  ];
}
/** `const $Int = Schema.Finite.check(...)`, the `Int` schema of the book. */
export function intSchemaDeclaration(scope: ModuleState): Doc {
  const name = scope.intSchemaName();
  const schema = scope.effect("Schema");
  const filter: Doc = group(
    [
      `${schema}.makeFilter(`,
      indent([
        soft,
        '(value) => Number.isSafeInteger(value) || "expected a safe integer"',
      ]),
      ifBreak(",", undefined),
      soft,
      ")",
    ],
    undefined,
    undefined,
  );
  return [
    `const ${name} = ${schema}.Finite.check(`,
    group(
      [
        indent([soft, filter]),
        ifBreak(",", undefined),
        soft,
      ],
      undefined,
      undefined,
    ),
    ");",
  ];
}
/** `const $sealed = ...`: attaches an unexported unique-symbol brand to a sealed Schema. */
export function sealedDeclaration(scope: ModuleState): Doc {
  const name = scope.sealed();
  const schema = scope.effect("Schema");
  return join(hard, [
    `const ${name} = <B extends symbol>() =>`,
    `<S extends ${schema}.Top>(`,
    "  schema: S,",
    "):",
    `  & ${schema}.Codec<`,
    '    S["Type"] & { readonly [K in B]: never },',
    '    S["Encoded"],',
    '    S["DecodingServices"],',
    '    S["EncodingServices"]',
    "  >",
    "  & { readonly make: never } => schema as never;",
  ]);
}
/** `const $nominal = ...`: attaches an unexported unique-symbol brand to a nominal Schema while preserving `.make`. */
export function nominalDeclaration(scope: ModuleState): Doc {
  const name = scope.nominal();
  const schema = scope.effect("Schema");
  return join(hard, [
    `const ${name} = <B extends symbol>() =>`,
    `<S extends ${schema}.Top>(`,
    "  schema: S,",
    "):",
    `  & ${schema}.Codec<`,
    '    S["Type"] & { readonly [K in B]: never },',
    '    S["Encoded"],',
    '    S["DecodingServices"],',
    '    S["EncodingServices"]',
    "  >",
    "  & {",
    "    readonly make: (",
    '      input: S["Type"],',
    '    ) => S["Type"] & { readonly [K in B]: never };',
    "  } => schema as never;",
  ]);
}
/** `const $freeze = ...`: deep-clones and freezes mutable JS containers at the host boundary. */
export function freezeDeclaration(scope: ModuleState): Doc {
  const name = scope.freeze();
  const option = scope.effect("Option");
  return [
    `const ${name} = <T>(value: T): T => `,
    braces([
      'if (value === null || typeof value !== "object") return value;',
      "const seen = new globalThis.WeakMap<object, unknown>();",
      [
        "const visit = (item: unknown): unknown => ",
        braces([
          'if (item === null || typeof item !== "object") return item;',
          "const prior = seen.get(item);",
          "if (prior !== undefined) return prior;",
          [
            "if (globalThis.Array.isArray(item)) ",
            braces([
              "const copy: unknown[] = [];",
              "seen.set(item, copy);",
              "for (let i = 0; i < item.length; i++) copy[i] = visit(item[i]);",
              "return globalThis.Object.freeze(copy);",
            ]),
          ],
          [
            `if (${option}.isOption(item)) `,
            braces([
              `if (!${option}.isSome(item)) return item;`,
              `return globalThis.Object.freeze(${option}.some(visit(item.value)));`,
            ]),
          ],
          "const proto: unknown = globalThis.Object.getPrototypeOf(item);",
          [
            "if (proto !== globalThis.Object.prototype && proto !== null) ",
            braces(["return item;"]),
          ],
          "const copy: object = globalThis.Object.create(proto);",
          "seen.set(item, copy);",
          [
            "for (const key of globalThis.Object.keys(item)) ",
            braces([
              [
                "globalThis.Object.defineProperty(copy, key, ",
                braces([
                  "value: visit(globalThis.Reflect.get(item, key)),",
                  "enumerable: true,",
                ]),
                ");",
              ],
            ]),
          ],
          "return globalThis.Object.freeze(copy);",
        ]),
        ";",
      ],
      "return visit(value) as T;",
    ]),
    ";",
  ];
}
/** `const $hostCheck = ...`: the synchronous check of a service call result or error. */
export function hostCheckDeclaration(scope: ModuleState): Doc {
  const name = scope.hostCheck();
  const freeze = scope.freeze();
  const schema = scope.effect("Schema");
  const exit = scope.effect("Exit");
  const cause = scope.effect("Cause");
  return [
    `const ${name} = <T>(`,
    indent([
      hard,
      `schema: ${schema}.Top & { readonly Type: T },`,
      hard,
      "label: string,",
      hard,
      "adapt: (value: unknown) => unknown = (value) => value,",
    ]),
    hard,
    ") => ",
    braces([
      `const decode = ${schema}.decodeUnknownExit(${schema}.toType(schema));`,
      [
        "return (value: T): T => ",
        braces([
          "const exit = decode(adapt(value));",
          `if (${exit}.isSuccess(exit)) return ${freeze}(exit.value) as T;`,
          `const failure = ${cause}.squash(exit.cause);`,
          [
            "const issue = failure instanceof Error",
            indent([
              hard,
              '? failure.message.replace(/\\s*\\n\\s*/g, " ")',
              hard,
              ': "unknown issue";',
            ]),
          ],
          [
            "throw new TypeError(",
            indent([
              hard,
              "`host value of ${label} does not match its type: ${issue}`,",
            ]),
            hard,
            ");",
          ],
        ]),
        ";",
      ],
    ]),
    ";",
  ];
}
/**
 * `const $checkedError = ...`: an error class whose check also decodes the
 * fields of the instance. The class check alone accepts a changed instance.
 */
export function checkedErrorDeclaration(scope: ModuleState): Doc {
  const name = scope.checkedError();
  const supplied = scope.fieldHelper("suppliedFields");
  const schema = scope.effect("Schema");
  const exit = scope.effect("Exit");
  const cause = scope.effect("Cause");
  return [
    `const ${name} = <`,
    indent([
      hard,
      `S extends ${schema}.Top & {`,
      indent([
        hard,
        "readonly Type: object;",
        hard,
        "readonly identifier: string;",
        hard,
        `readonly fields: ${schema}.Struct.Fields;`,
      ]),
      hard,
      "},",
    ]),
    hard,
    ">(error: S) => ",
    braces([
      [
        `const decode = ${schema}.decodeUnknownExit(`,
        indent([hard, `${schema}.toType(${schema}.Struct(error.fields)),`]),
        hard,
        ");",
      ],
      [
        `return error.check(${schema}.makeFilter((value: S["Type"]) => `,
        braces([
          `const supplied: unknown = globalThis.Reflect.get(value, ${supplied});`,
          [
            "const names = globalThis.Object.keys(error.fields).filter((key) =>",
            indent([
              hard,
              "globalThis.Object.hasOwn(value, key) &&",
              hard,
              '(key === "_tag" || !(supplied instanceof globalThis.Set) ||',
              indent([hard, "supplied.has(key))"]),
            ]),
            hard,
            ");",
          ],
          "// The copy has no prototype: an absent field is not read from `Error`.",
          [
            "const own: object = globalThis.Object.assign(",
            indent([
              hard,
              "globalThis.Object.create(null),",
              hard,
              "globalThis.Object.fromEntries(",
              indent([
                hard,
                "names.map((key) => [key, globalThis.Reflect.get(value, key)]),",
              ]),
              hard,
              "),",
            ]),
            hard,
            ");",
          ],
          "const exit = decode(own);",
          `if (${exit}.isSuccess(exit)) return true;`,
          `const failure = ${cause}.squash(exit.cause);`,
          `return ${schema}.isSchemaError(failure) ? failure.issue : false;`,
        ]),
        // The identifier keeps the class name in the message of a wrong class.
        ", { identifier: error.identifier }));",
      ],
    ]),
    ";",
  ];
}
export type EmittedText = string;
/** The message of a defect value. The Defect arm of `catch` uses the same rule. */
export function defectMessage(value: EmittedText): EmittedText {
  return `${value} instanceof Error ? ${value}.message : String(${value})`;
}
export function outcomeDeclaration(scope: ModuleState): Doc {
  const names = scope.outcome();
  const exit = scope.effect("Exit");
  return join(hard, [
    `type ${names.type}<A, E> =`,
    '  | { readonly _tag: "Success"; readonly success: A }',
    "  | ([E] extends [never] ? never",
    '    : { readonly _tag: "Failure"; readonly failure: E })',
    '  | { readonly _tag: "Defect"; readonly message: string }',
    '  | { readonly _tag: "Interrupted" };',
    `function ${names.make}<A, E>(exit: ${exit}.Exit<A, E>): ${names.type}<A, E> {`,
    '  if (exit._tag === "Success") return { _tag: "Success", success: exit.value };',
    "  let defect: { readonly value: unknown } | undefined;",
    "  for (const reason of exit.cause.reasons) {",
    '    if (reason._tag === "Fail") {',
    `      return { _tag: "Failure", failure: reason.error } as ${names.type}<A, E>;`,
    "    }",
    '    if (reason._tag === "Die") defect ??= { value: reason.defect };',
    "  }",
    '  if (defect === undefined) return { _tag: "Interrupted" };',
    "  const value = defect.value;",
    "  return {",
    '    _tag: "Defect",',
    `    message: ${defectMessage("value")},`,
    "  };",
    "}",
  ]);
}
