import { assert, assertEquals, assertThrows } from "@std/assert";
import { type Doc, render } from "../src/core/emit/doc.ts";
import {
  fieldHelperDeclarations,
  needsFieldAdapter,
  taggedFields,
} from "../src/core/emit/fields.ts";
import { isInvariantFailure } from "../src/core/source.ts";
import { ModuleState } from "../src/core/emit/module_state.ts";
import {
  methodOfCapability,
  moduleOfId,
  nameOfId,
  serviceOfCapability,
} from "../src/core/emit/identity.ts";
import { resolvedAs } from "../src/core/emit/type_query.ts";
import type {
  CapabilityId,
  Declaration,
  Field,
  ModuleIR,
  Type,
  TypeDecl,
} from "../src/core/ir.ts";

const ir: ModuleIR = {
  format: "light-functional-ir",
  version: 16,
  module: "main",
  sources: ["main.eff"],
  imports: [],
  declarations: [],
  exports: [],
};

Deno.test("finish gives the effect imports sorted, and an alias that is in use stays readable", () => {
  const scope = ModuleState(ir, new Set(), new Set());
  assertEquals(scope.effect("Schema"), "Schema");
  assertEquals(scope.effect("Effect"), "Effect");
  assertEquals(scope.finish(), [{
    specifier: "effect",
    names: [
      { exported: "Effect", local: "Effect", typeOnly: false },
      { exported: "Schema", local: "Schema", typeOnly: false },
    ],
  }]);
  assertEquals(scope.effect("Effect"), "Effect");
});

Deno.test("a module without allocation finishes with no import", () => {
  assertEquals(ModuleState(ir, new Set(), new Set()).finish(), []);
});

Deno.test("an allocation after finish is an internal failure", () => {
  const scope = ModuleState(ir, new Set(), new Set());
  scope.finish();
  const streamError = assertThrows(() => scope.effect("Stream"));
  assert(isInvariantFailure(streamError, "emit"));
  assertEquals(
    streamError.message,
    "the name Stream is allocated after the imports are final",
  );
  const functionError = assertThrows(() => scope.intFunction());
  assert(isInvariantFailure(functionError, "emit"));
  assertEquals(
    functionError.message,
    "the name $int is allocated after the imports are final",
  );
  const temporaryError = assertThrows(() => scope.temp());
  assert(isInvariantFailure(temporaryError, "emit"));
  assertEquals(
    temporaryError.message,
    "a temporary is allocated after the imports are final",
  );
});

const FIELD_SPAN = { source: "main.eff", start: 0, end: 0 };
const FIELD_INT: Type = { kind: "primitive", name: "int" };
const fieldNamed = (name: string): Type => ({
  kind: "named",
  id: `type:main#${name}`,
});
const makeField = (name: string, type: Type): Field => ({
  name,
  type,
  optional: false,
});
const makeAlias = (name: string, type: Type): TypeDecl => ({
  kind: "type",
  id: `type:main#${name}`,
  name,
  definition: { kind: "alias", type },
  span: FIELD_SPAN,
});
const HIDDEN_FIELD = makeField("__proto__", FIELD_INT);
const HIDDEN_DECL = makeAlias("Hidden", {
  kind: "record",
  fields: [HIDDEN_FIELD],
});
const scopeWithDecls = (declarations: readonly Declaration[]) => {
  const moduleIr: ModuleIR = {
    format: "light-functional-ir",
    version: 16,
    module: "main",
    sources: ["main.eff"],
    imports: [],
    declarations,
    exports: [],
  };
  return ModuleState(moduleIr, new Set(), new Set());
};

const renderDoc = (doc: Doc) => render(doc, undefined).text;
function adapterText(
  declarations: readonly Declaration[],
  type: Type,
): string {
  const scope = scopeWithDecls(declarations);
  scope.fieldAdapter(type);
  const top = fieldHelperDeclarations(scope).map(renderDoc).find((text) =>
    text.startsWith("function $fields(")
  );
  assert(top !== undefined, "the top adapter is missing");
  return top;
}

Deno.test("taggedFields gives the fields of a tagged nominal record only", () => {
  const base: Type = { kind: "record", fields: [makeField("kind", FIELD_INT)] };
  const decl = (definition: TypeDecl["definition"]): TypeDecl => ({
    ...makeAlias("T", FIELD_INT),
    definition,
  });
  const forged = (definition: object) =>
    decl(definition as TypeDecl["definition"]);
  assertEquals(taggedFields(decl({ kind: "nominal", base, tagged: true })), [
    makeField("kind", FIELD_INT),
  ]);
  assertEquals(taggedFields(decl({ kind: "nominal", base })), undefined);
  assertEquals(
    taggedFields(forged({ kind: "nominal", base, tagged: false })),
    undefined,
  );
  assertEquals(
    taggedFields(forged({ kind: "alias", type: FIELD_INT, tagged: true })),
    undefined,
  );
});

Deno.test("needsFieldAdapter answers for each kind of named type and each leaf", () => {
  const cyclicPlain = makeAlias("Plain", {
    kind: "record",
    fields: [
      makeField("next", { kind: "option", element: fieldNamed("Plain") }),
    ],
  });
  const cyclicHidden = makeAlias("Loop", {
    kind: "record",
    fields: [
      makeField("next", { kind: "option", element: fieldNamed("Loop") }),
      HIDDEN_FIELD,
    ],
  });
  const error: Declaration = {
    kind: "error",
    id: "error:main#Boom",
    name: "Boom",
    fields: [HIDDEN_FIELD],
    span: FIELD_SPAN,
  };
  const scope = scopeWithDecls([HIDDEN_DECL, cyclicPlain, cyclicHidden, error]);
  assertEquals(needsFieldAdapter(scope, fieldNamed("Hidden")), true);
  assertEquals(needsFieldAdapter(scope, fieldNamed("Plain")), false);
  assertEquals(needsFieldAdapter(scope, fieldNamed("Loop")), true);
  assertEquals(
    needsFieldAdapter(scope, { kind: "named", id: "error:main#Boom" }),
    false,
  );
  assertEquals(needsFieldAdapter(scope, fieldNamed("Missing")), false);
  assertEquals(needsFieldAdapter(scope, { kind: "literal", value: 1 }), false);
  assertEquals(needsFieldAdapter(scope, FIELD_INT), false);
  assertEquals(
    needsFieldAdapter(scope, { kind: "record", fields: [HIDDEN_FIELD] }),
    true,
  );
  assertEquals(
    needsFieldAdapter(scope, {
      kind: "record",
      fields: [makeField("toString", FIELD_INT)],
    }),
    true,
  );
  assertEquals(
    needsFieldAdapter(scope, {
      kind: "record",
      fields: [makeField("ok", FIELD_INT)],
    }),
    false,
  );
});

const HIDDEN_REF = fieldNamed("Hidden");
const makeRecordType = (fields: Field[]): Type => ({ kind: "record", fields });
const makeLiteralType = (value: string): Type => ({ kind: "literal", value });
const BOOM_DECL: Declaration = {
  kind: "error",
  id: "error:main#Boom",
  name: "Boom",
  fields: [],
  span: FIELD_SPAN,
};
const IS_RECORD_GUARD = `  if (
    typeof value !== "object" || value === null ||
    globalThis.Array.isArray(value)
  ) return value;`;

Deno.test("an adapter body follows the kind of its type", () => {
  const declarations = [HIDDEN_DECL, BOOM_DECL];
  const cases: readonly (readonly [string, Type, string])[] = [
    [
      "a named type adapts its definition",
      HIDDEN_REF,
      `function $fields(value: unknown): unknown {
  return $fields$1(value);
}`,
    ],
    [
      "a named error keeps its value",
      { kind: "named", id: "error:main#Boom" },
      `function $fields(value: unknown): unknown {
  return value;
}`,
    ],
    [
      "an unknown name keeps its value",
      fieldNamed("Missing"),
      `function $fields(value: unknown): unknown {
  return value;
}`,
    ],
    [
      "an option maps its element",
      { kind: "option", element: HIDDEN_REF },
      `function $fields(value: unknown): unknown {
  return Option.isOption(value)
    ? Option.map(value, (item) => $fields$1(item))
    : value;
}`,
    ],
    [
      "an array maps its element",
      { kind: "array", element: HIDDEN_REF },
      `function $fields(value: unknown): unknown {
  return globalThis.Array.isArray(value)
    ? value.map((item) => $fields$1(item))
    : value;
}`,
    ],
    [
      "a tuple switches on the index",
      { kind: "tuple", elements: [FIELD_INT, HIDDEN_REF] },
      `function $fields(value: unknown): unknown {
  return globalThis.Array.isArray(value)
    ? value.map((item, index) => {
      switch (index) {
        case 0:
          return item;
        case 1:
          return $fields$1(item);
        default:
          return item;
      }
    })
    : value;
}`,
    ],
    [
      "a leaf keeps its value",
      FIELD_INT,
      `function $fields(value: unknown): unknown {
  return value;
}`,
    ],
    [
      "a record redefines each field that needs an adapter",
      makeRecordType([
        makeField("a", HIDDEN_REF),
        makeField("b", FIELD_INT),
      ]),
      `function $fields(value: unknown): unknown {
${IS_RECORD_GUARD}
  const out = $record<{ [key: string]: unknown }>(value);
  if (globalThis.Object.hasOwn(out, "a")) {
    globalThis.Object.defineProperty(out, "a", {
      value: $fields$1(out["a"]),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return out;
}`,
    ],
    [
      "a record field name of 39 characters puts the hasOwn call on a line of its own",
      makeRecordType([
        makeField("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", HIDDEN_REF),
      ]),
      `function $fields(value: unknown): unknown {
${IS_RECORD_GUARD}
  const out = $record<{ [key: string]: unknown }>(value);
  if (
    globalThis.Object.hasOwn(out, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
  ) {
    globalThis.Object.defineProperty(
      out,
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      {
        value: $fields$1(out["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]),
        enumerable: true,
        configurable: true,
        writable: true,
      },
    );
  }
  return out;
}`,
    ],
    [
      "a record field name of 44 characters breaks the hasOwn arguments",
      makeRecordType([
        makeField("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", HIDDEN_REF),
      ]),
      `function $fields(value: unknown): unknown {
${IS_RECORD_GUARD}
  const out = $record<{ [key: string]: unknown }>(value);
  if (
    globalThis.Object.hasOwn(
      out,
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    )
  ) {
    globalThis.Object.defineProperty(
      out,
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      {
        value: $fields$1(out["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]),
        enumerable: true,
        configurable: true,
        writable: true,
      },
    );
  }
  return out;
}`,
    ],
    [
      "a union with no tag adapts its members in sequence",
      { kind: "union", members: [HIDDEN_REF, FIELD_INT] },
      `function $fields(value: unknown): unknown {
  return $fields$1(value);
}`,
    ],
    [
      "a union of tagged records selects the branch by tag",
      {
        kind: "union",
        members: [
          makeRecordType([
            makeField("n", FIELD_INT),
            makeField("kind", makeLiteralType("a")),
            HIDDEN_FIELD,
          ]),
          makeRecordType([
            makeField("kind", makeLiteralType("b")),
            makeField("x", HIDDEN_REF),
          ]),
        ],
      },
      `function $fields(value: unknown): unknown {
  if (
    typeof value === "object" && value !== null &&
    globalThis.Reflect.get(value, "kind") === "a"
  ) return $fields$1(value);
  if (
    typeof value === "object" && value !== null &&
    globalThis.Reflect.get(value, "kind") === "b"
  ) return $fields$2(value);
  return value;
}`,
    ],
    [
      "a union with one untagged member adapts in sequence",
      {
        kind: "union",
        members: [
          makeRecordType([
            makeField("kind", makeLiteralType("a")),
            HIDDEN_FIELD,
          ]),
          HIDDEN_REF,
        ],
      },
      `function $fields(value: unknown): unknown {
  return $fields$2($fields$1(value));
}`,
    ],
  ];
  for (const [label, type, expected] of cases) {
    assertEquals(adapterText(declarations, type), expected, label);
  }
});

Deno.test("the emitter identity helpers turn a malformed identity into an internal failure", () => {
  assertEquals(moduleOfId("type:users#User"), "users");
  assertEquals(nameOfId("type:users#User"), "User");
  assertEquals(
    serviceOfCapability("cap:users#Users.get"),
    "service:users#Users",
  );
  assertEquals(methodOfCapability("cap:users#Users.get"), "get");
  const cases: readonly [() => unknown, string][] = [
    [() => moduleOfId("bad"), "malformed identity bad"],
    [() => nameOfId("bad"), "malformed identity bad"],
    [
      () => serviceOfCapability("cap:bad" as CapabilityId),
      "malformed capability cap:bad",
    ],
    [
      () => methodOfCapability("cap:bad" as CapabilityId),
      "malformed capability cap:bad",
    ],
  ];
  for (const [run, message] of cases) {
    const error = assertThrows(run);
    assert(isInvariantFailure(error, "emit"));
    assertEquals(error.message, message);
  }
});

Deno.test("resolvedAs returns a resolved type of the kind and fails on another kind", () => {
  const record: Type = { kind: "record", fields: [] };
  const scope = { resolve: (_type: Type): Type => record };
  assertEquals(
    resolvedAs(scope, FIELD_INT, "record", "a record is expected"),
    record,
  );
  const error = assertThrows(() =>
    resolvedAs(scope, FIELD_INT, "array", "an array is expected")
  );
  assert(isInvariantFailure(error, "emit"));
  assertEquals(error.message, "an array is expected");
});
