import { emptySet, setFrom } from "../runtime.ts";
// Property semantics at the JavaScript boundary. Adapters follow declared data
// shapes only: they do not traverse arbitrary host objects or deferred values.
import { tokenOfId } from "../ids.ts";
import type { DeclarationId, ErrorId, Field, Type, TypeDecl } from "../ir.ts";
import { isClosedUnitId } from "../ir.ts";
import { childTypes, isDeferredKind } from "../type_kinds.ts";
import {
  braces,
  bracketed,
  callWith,
  type Doc,
  group,
  hard,
  indent,
  join,
  line,
  soft,
} from "./doc.ts";
import { callArguments, emitted, plainEmitted, PREC } from "./emitted.ts";
import type { ExprScope, TypeLookup } from "./module_state.ts";
type FieldName = Field["name"];
type FieldCheck = boolean;
export function fieldKey(name: FieldName): FieldName {
  return name === "__proto__" ? '["__proto__"]' : name;
}
export function prototypeField(name: FieldName): FieldCheck {
  return Object.hasOwn(Object.prototype, name);
}
export function sensitiveField(name: FieldName): FieldCheck {
  return Object.hasOwn(Object.prototype, name) ||
    ["message", "name", "stack"].includes(name);
}
/** The fields of a nominal type over a record, which lowers to a tagged record. Other declarations give undefined. */
export function taggedFields(d: TypeDecl): readonly Field[] | undefined {
  return d.definition.kind === "nominal" &&
      typeof d.definition.tagged === "boolean" && d.definition.tagged &&
      d.definition.base.kind === "record"
    ? d.definition.base.fields
    : undefined;
}
function isCheckableData(
  scope: TypeLookup,
  type: Type,
  seen: Set<DeclarationId>,
): boolean {
  if (isDeferredKind(type)) {
    return false;
  }
  if (type.kind === "primitive" || type.kind === "literal") return true;
  if (type.kind === "named") {
    if (isClosedUnitId(type.id)) return true;
    if (seen.has(type.id)) return true;
    seen = seen.add(type.id);
    const declaration = scope.typeLevelDeclaration(type.id);
    if (declaration === undefined || declaration.kind === "service") {
      return false;
    }
    if (declaration.kind === "error") return true;
    return declaration.definition.kind === "alias"
      ? isCheckableData(scope, declaration.definition.type, seen)
      : isCheckableData(scope, declaration.definition.base, seen);
  }
  return childTypes(type).every((t) => isCheckableData(scope, t, seen));
}
/**
 * The type that a service method result must match at each call: the result,
 * or the element of a result stream. It is undefined for unit/never/unknown
 * results or when the result holds a deferred/host-owned position.
 */
export function serviceResultCheck(
  scope: TypeLookup,
  result: Type,
): { readonly type: Type; readonly stream: boolean } | undefined {
  const resolved = scope.resolve(result);
  const stream = resolved.kind === "stream";
  const type = resolved.kind === "stream" ? resolved.element : result;
  const top = scope.resolve(type);
  if (
    top.kind === "primitive" &&
    (top.name === "unit" || top.name === "never" || top.name === "unknown")
  ) {
    return undefined;
  }
  return isCheckableData(scope, type, emptySet<DeclarationId>())
    ? { type: type, stream: stream }
    : undefined;
}
/**
 * The type that a service method failure must match at each call. It is
 * undefined when the method declares no failures or includes a reserved target
 * error without a source Schema declaration.
 */
export function serviceErrorCheck(
  scope: TypeLookup,
  failures: readonly ErrorId[],
): Type | undefined {
  if (failures.length === 0) return undefined;
  const members: Type[] = [];
  for (const id of failures) {
    const declaration = scope.typeLevelDeclaration(id);
    if (declaration?.kind !== "error") return undefined;
    members[members.length] = { kind: "named", id: id };
  }
  return members.length === 1
    ? members[0]
    : { kind: "union", members: members };
}
/** The type that a type declaration stands for: the alias target or the nominal base. */
function definitionType(d: TypeDecl): Type {
  return d.definition.kind === "alias" ? d.definition.type : d.definition.base;
}
export function needsFieldAdapter(scope: TypeLookup, type: Type): FieldCheck {
  return needsFieldAdapterIn(scope, type, emptySet<string>());
}
function needsFieldAdapterIn(
  scope: TypeLookup,
  type: Type,
  seen: ReadonlySet<string>,
): boolean {
  if (type.kind === "named") {
    if (seen.has(type.id)) {
      return false;
    }
    const next = setFrom(seen).add(type.id);
    const declaration = scope.typeLevelDeclaration(type.id);
    if (declaration?.kind === "error") {
      return false;
    }
    return declaration?.kind === "type" &&
      needsFieldAdapterIn(scope, definitionType(declaration), next);
  }
  if (type.kind === "record") {
    return type.fields.some((f) =>
      prototypeField(f.name) || needsFieldAdapterIn(scope, f.type, seen)
    );
  }
  if (type.kind === "option" || type.kind === "array") {
    return needsFieldAdapterIn(scope, type.element, seen);
  }
  if (type.kind === "tuple") {
    return type.elements.some((t) => needsFieldAdapterIn(scope, t, seen));
  }
  if (type.kind === "union") {
    return type.members.some((t) => needsFieldAdapterIn(scope, t, seen));
  }
  if (
    type.kind === "primitive" || type.kind === "literal" ||
    isDeferredKind(type)
  ) {
    return false;
  }
  const unreachable: never = type;
  return unreachable;
}
function memberRecordFields(
  scope: TypeLookup,
  member: Type,
): readonly Field[] | undefined {
  const resolved = scope.resolve(member);
  if (resolved.kind === "named") {
    const decl = scope.typeLevelDeclaration(resolved.id);
    const tagged = decl?.kind === "type" ? taggedFields(decl) : undefined;
    if (tagged !== undefined && decl?.kind === "type") {
      return [
        {
          name: "_tag",
          type: { kind: "literal", value: tokenOfId(decl.id) },
          optional: false,
        },
        ...tagged,
      ];
    }
    return undefined;
  }
  return resolved.kind === "record" ? resolved.fields : undefined;
}
function uniqueLiteralTag(
  memberFields: readonly (readonly Field[])[],
  index: number,
): Field | undefined {
  return memberFields[index].find((f) => {
    if (f.optional || f.type.kind !== "literal") return false;
    const literalValue = f.type.value;
    return memberFields.every((other, j) => {
      if (j === index) return true;
      const candidate = other.find((field) => field.name === f.name);
      return candidate !== undefined && !candidate.optional &&
        candidate.type.kind === "literal" &&
        candidate.type.value !== literalValue;
    });
  });
}
function adapterBody(scope: ExprScope, type: Type): Doc[] {
  function apply(child: Type, value: Doc): Doc {
    return needsFieldAdapter(scope, child)
      ? callWith(scope.fieldAdapter(child), value)
      : value;
  }
  if (type.kind === "named") {
    const d = scope.typeLevelDeclaration(type.id);
    if (d?.kind === "type") {
      return [["return ", apply(definitionType(d), "value"), ";"]];
    }
    // Any other named type keeps its value. Compiler-derived error schemas are
    // nominal identity schemas: never clone their instances, because class
    // validation and recovery rely on that identity.
    return ["return value;"];
  }
  if (type.kind === "option") {
    const option = scope.effect("Option");
    return [group(
      [
        `return ${option}.isOption(value)`,
        indent([
          line,
          `? ${option}.map(value, (item) => `,
          apply(type.element, "item"),
          ")",
          line,
          ": value;",
        ]),
      ],
      undefined,
      undefined,
    )];
  }
  if (type.kind === "array") {
    return [group(
      [
        "return globalThis.Array.isArray(value)",
        indent([
          line,
          "? value.map((item) => ",
          apply(type.element, "item"),
          ")",
          line,
          ": value;",
        ]),
      ],
      undefined,
      undefined,
    )];
  }
  if (type.kind === "tuple") {
    const cases: Doc[] = [
      ...type.elements.map((t, i) => [
        `case ${i}:`,
        indent([hard, "return ", apply(t, "item"), ";"]),
      ]),
      ["default:", indent([hard, "return item;"])],
    ];
    return [[
      "return globalThis.Array.isArray(value)",
      indent([
        hard,
        "? value.map((item, index) => ",
        braces([["switch (index) ", braces(cases)]]),
        ")",
        hard,
        ": value;",
      ]),
    ]];
  }
  if (type.kind === "union") {
    // Discriminated records select their unique declared branch; other members
    // adapt only their own fields, preserving unrelated data sequentially.
    const resolvedMembers = type.members.map((m) =>
      memberRecordFields(scope, m)
    );
    const branches = resolvedMembers.every((fs): fs is readonly Field[] =>
        fs !== undefined
      )
      ? type.members.map((member, index): Doc | undefined => {
        const tag = uniqueLiteralTag(resolvedMembers, index);
        if (tag?.type.kind !== "literal") {
          return undefined;
        }
        const tagTest: Doc = group(
          [
            `globalThis.Reflect.get(value, ${JSON.stringify(tag.name)}) ===`,
            indent([line, JSON.stringify(tag.type.value)]),
          ],
          undefined,
          undefined,
        );
        return [
          "if (",
          indent([
            hard,
            'typeof value === "object" && value !== null &&',
            hard,
            tagTest,
          ]),
          hard,
          ") return ",
          apply(member, "value"),
          ";",
        ];
      })
      : [];
    if (branches.length === type.members.length && branches.every(Boolean)) {
      return [
        ...branches.filter((b): b is Doc => b !== undefined),
        "return value;",
      ];
    }
    return [[
      "return ",
      type.members.reduce<Doc>((v, t) => apply(t, v), "value"),
      ";",
    ]];
  }
  if (type.kind !== "record") {
    return ["return value;"];
  }
  const record = scope.fieldHelper("record");
  const transformations: Doc[] = type.fields.filter((f) =>
    needsFieldAdapter(scope, f.type)
  )
    .map((f) => {
      const key = JSON.stringify(f.name);
      const slot = group(
        ["out[", indent([soft, key]), soft, "]"],
        undefined,
        undefined,
      );
      const descriptor = emitted(
        braces([
          ["value: ", apply(f.type, slot), ","],
          "enumerable: true,",
          "configurable: true,",
          "writable: true,",
        ]),
        PREC.member,
        { huggable: true },
      );
      return [
        "if ",
        group(
          [
            "(",
            indent([
              soft,
              "globalThis.Object.hasOwn",
              callArguments([plainEmitted("out"), plainEmitted(key)]),
            ]),
            soft,
            ")",
          ],
          undefined,
          undefined,
        ),
        " ",
        braces([[
          "globalThis.Object.defineProperty",
          callArguments([
            plainEmitted("out"),
            plainEmitted(key),
            descriptor,
          ]),
          ";",
        ]]),
      ];
    });
  return [
    [
      "if (",
      indent([
        hard,
        'typeof value !== "object" || value === null ||',
        hard,
        "globalThis.Array.isArray(value)",
      ]),
      hard,
      ") return value;",
    ],
    `const out = ${record}<{ [key: string]: unknown }>(value);`,
    ...transformations,
    "return out;",
  ];
}
/** Emit only the helpers requested by this module, allocating dependencies first. */
export function fieldHelperDeclarations(scope: ExprScope): Doc[] {
  const adapters: Doc[] = [];
  for (const adapter of scope.fieldAdapters()) {
    const name = adapter.name;
    const type = adapter.type;
    adapters[adapters.length] = [
      `function ${name}(value: unknown): unknown `,
      braces(adapterBody(scope, type)),
    ];
  }
  const optional = scope.fieldHelpers.get("optionalField");
  const presence = optional === undefined
    ? scope.fieldHelpers.get("suppliedFields")
    : scope.fieldHelper("suppliedFields");
  const helpers: Doc[] = [];
  if (presence !== undefined) {
    helpers[helpers.length] = [
      `const ${presence} = `,
      callWith("globalThis.Symbol.for", '"effektive/source-fields"'),
      ";",
    ];
  }
  const untagged = scope.fieldHelpers.get("untagged");
  if (untagged !== undefined) {
    helpers[helpers.length] = join(hard, [
      "// A data value carries `_tag`. The copy leaves it out and has no prototype.",
      [
        `const ${untagged} = <T>(value: object): T =>`,
        indent([
          hard,
          "globalThis.Object.assign(",
          indent([
            hard,
            "globalThis.Object.create(null),",
            hard,
            "globalThis.Object.fromEntries(",
            indent([
              hard,
              'globalThis.Object.entries(value).filter(([key]) => key !== "_tag"),',
            ]),
            hard,
            "),",
          ]),
          hard,
          ");",
        ]),
      ],
    ]);
  }
  const record = scope.fieldHelpers.get("record");
  if (record !== undefined) {
    helpers[helpers.length] = join(hard, [
      "// Source checking establishes T; this boundary supplies JavaScript own-field semantics.",
      [
        `const ${record} = <T>`,
        bracketed(
          "(",
          ")",
          ["value: unknown", "adapt?: (value: unknown) => unknown"],
          false,
        ),
        ": T => ",
        braces([
          "let output: unknown;",
          "if (adapt !== undefined) output = adapt(value);",
          [
            "else ",
            braces([
              "const descriptors = globalThis.Object.getOwnPropertyDescriptors(value);",
              [
                "for (const key of globalThis.Reflect.ownKeys(descriptors)) ",
                braces([
                  "globalThis.Reflect.get(descriptors, key).configurable = true;",
                ]),
              ],
              [
                "output = globalThis.Object.defineProperties(",
                indent([
                  hard,
                  "globalThis.Object.create(null),",
                  hard,
                  "descriptors,",
                ]),
                hard,
                ");",
              ],
            ]),
          ],
          "return output as T;",
        ]),
        ";",
      ],
    ]);
  }
  if (optional !== undefined) {
    const option = scope.effect("Option");
    helpers[helpers.length] = [
      `const ${optional} = <T>`,
      bracketed("(", ")", ["value: object", "key: string"], false),
      `: ${option}.Option<T> => `,
      braces([
        `const supplied: unknown = globalThis.Reflect.get(value, ${presence});`,
        [
          "return globalThis.Object.hasOwn(value, key) &&",
          indent(indent([
            hard,
            "(!(supplied instanceof globalThis.Set) || supplied.has(key))",
          ])),
          indent([
            hard,
            `? ${option}.some<T>(globalThis.Reflect.get(value, key))`,
            hard,
            `: ${option}.none();`,
          ]),
        ],
      ]),
      ";",
    ];
  }
  return [...helpers, ...adapters];
}
