// Prelude payloads are untrusted. Identity validation and call classification
// intentionally read different fields, including when those fields disagree.

import { assert, assertEquals } from "@std/assert";
import { checkProject, lowerProject, memoryHost } from "../src/core/mod.ts";
import type { FunctionType, Import, ModuleIR, Type } from "../src/core/ir.ts";
import { validateModule } from "../src/core/validate/index.ts";
import { checkModule } from "./helpers.ts";

const SOURCE = `type Int = int
const probe = () => map([1], (n) => n + 1)
`;
const SOURCES = new Map([["m.eff", SOURCE]]);

function lower(source: string): ModuleIR {
  const checked = checkModule(source);
  assertEquals(checked.diagnostics, []);
  const lowered = lowerProject(checked).get("m");
  assert(lowered?.ok);
  assertEquals(validateModule(lowered.value, new Map([["m.eff", source]])), []);
  return lowered.value;
}

function forgedName(id: string, name: unknown): ModuleIR {
  const ir = lower(SOURCE);
  const old = ir.imports[0].values[0].id;
  const renamed = JSON.parse(
    JSON.stringify(ir),
    (_key, value) => value === old ? id : value,
  ) as ModuleIR;
  const probe = renamed.declarations.find((d) =>
    d.kind === "function" && d.name === "probe"
  );
  assert(probe?.kind === "function" && probe.body.kind === "call");
  const call = probe.body;
  const callback = call.arguments[1];
  assert(callback.kind === "closure" && callback.type.kind === "function");
  return {
    ...renamed,
    imports: renamed.imports.map((imp) => ({
      ...imp,
      values: imp.values.map((v) => ({ ...v, name: name as string })),
    })),
    declarations: renamed.declarations.map((d) =>
      d === probe
        ? {
          ...probe,
          body: {
            ...call,
            arguments: [call.arguments[0], {
              ...callback,
              type: { ...callback.type, execution: "effect" },
            }],
          },
        }
        : d
    ),
  };
}

Deno.test("malformed builtin ids retain callback rules from the recorded name", () => {
  const identity =
    "imports[0].values[0].id: a builtin identity has the form value:m#$builtin/<name>/<hash>, recorded value:m#bad";
  const mode =
    "declarations[1].body.arguments[1].type.execution: expected pure, recorded effect";
  const purity =
    "declarations[1].body.arguments[1]: a builtin callback is pure with empty failure and requirement sets";
  const fit =
    "declarations[1].body.arguments[1]: the argument has type (int) => int [effect], which does not fit the parameter (int) => int [pure]";
  for (const name of ["$builtin/mystery/abc", "x//y"]) {
    const diagnostics = validateModule(
      forgedName("value:m#bad", name),
      SOURCES,
    );
    assertEquals(diagnostics.map((d) => [d.code, d.message]), [
      ["validation/001", identity],
      ["validation/004", mode],
      ["validation/004", purity],
    ], name);
  }
  for (const name of ["map", "filter", "traverse"]) {
    assertEquals(
      validateModule(forgedName("value:m#bad", `$builtin/${name}/abc`), SOURCES)
        .map((d) => [d.code, d.message]).slice(0, 2),
      [
        ["validation/001", identity],
        [
          "validation/003",
          `declarations[1].body: ${name} must invoke the callback with its declared failures and requirements`,
        ],
      ],
      name,
    );
  }
  assertEquals(
    validateModule(forgedName("value:m#bad", "map"), SOURCES).map((
      d,
    ) => [d.code, d.message]),
    [
      ["validation/001", identity],
      ["validation/002", fit],
      ["validation/004", mode],
    ],
  );
});

Deno.test("non-string builtin names report an unexpected shape", () => {
  for (const name of [12, {}, []]) {
    const diagnostics = validateModule(
      forgedName("value:m#bad", name),
      SOURCES,
    );
    const shape = diagnostics.filter((d) => d.code === "validation/008");
    assertEquals(shape.length, 1);
    assert(
      shape[0].message.includes("unexpected shape"),
      shape[0].message,
    );
  }
});

Deno.test("builtin import payloads pin shape errors for every builtin name", () => {
  const int: Type = { kind: "primitive", name: "int" };
  const bool: Type = { kind: "primitive", name: "boolean" };
  const array: Type = { kind: "array", element: int };
  const quiet = { failures: [], requirements: [] };
  const unary: FunctionType = {
    kind: "function",
    parameters: [int],
    result: int,
    execution: "pure",
    effects: quiet,
  };
  const base: FunctionType = {
    ...unary,
    parameters: [array, unary],
    result: array,
  };
  const cases: readonly [string, string, Type, string, string][] = [
    [
      "map",
      "() => map([1], (n) => n + 1)",
      { ...base, parameters: [] },
      "validation/002",
      "the builtin map has an invalid parameter count 0",
    ],
    [
      "filter",
      "() => filter([1], (n) => n > 0)",
      { ...base, parameters: [array, { ...unary, result: int }] },
      "validation/002",
      "the builtin filter returns the array type with a boolean predicate",
    ],
    [
      "fold",
      "() => fold([1], 0, (sum, n) => sum + n)",
      {
        ...base,
        parameters: [array, int, {
          ...unary,
          parameters: [int, int],
          result: bool,
        }],
        result: int,
      },
      "validation/002",
      "the builtin fold does not keep one accumulator type",
    ],
    [
      "all",
      "() ~> all([defer(() => 1)], { concurrency: 2 })",
      { ...base, execution: "effect", parameters: [int] },
      "validation/002",
      "the builtin all takes a tuple, record, or array of Effects",
    ],
    [
      "traverse",
      "() ~> map([1], (n) => n + 1, { concurrency: 2 })",
      { ...base, execution: "effect" },
      "validation/003",
      "traverse invokes an effect callback and carries its failures and requirements",
    ],
    [
      "all",
      "() ~> all([defer(() => 1)], { concurrency: 2 })",
      {
        ...base,
        execution: "effect",
        parameters: [{
          kind: "array",
          element: { kind: "effect", result: int, effects: quiet },
        }, bool],
      },
      "validation/002",
      "the builtin all requires a concurrency options record",
    ],
    [
      "all",
      "() ~> all([defer(() => 1)], { concurrency: 2 })",
      {
        ...base,
        execution: "effect",
        parameters: [{
          kind: "record",
          fields: [{
            name: "a",
            type: { kind: "effect", result: int, effects: quiet },
            optional: true,
          }],
        }, { kind: "record", fields: [] }],
      },
      "validation/002",
      "the builtin all requires every record field to be present",
    ],
    [
      "all",
      "() ~> all([defer(() => 1)], { concurrency: 2 })",
      { ...base, execution: "effect", parameters: [array] },
      "validation/002",
      "the builtin all requires an Effect at every position",
    ],
    [
      "map",
      "() => map([1], (n) => n + 1)",
      { ...base, parameters: [int, unary] },
      "validation/002",
      "the builtin map takes an array as its first parameter",
    ],
    [
      "map",
      "() => map([1], (n) => n + 1)",
      { ...base, parameters: [array, int] },
      "validation/002",
      "the builtin map takes a function as its last parameter",
    ],
    [
      "traverse",
      "() ~> map([1], (n) => n + 1, { concurrency: 2 })",
      {
        ...base,
        execution: "effect",
        parameters: [array, { ...unary, execution: "effect" }, bool],
      },
      "validation/002",
      "the builtin traverse requires a concurrency options record as its third parameter",
    ],
  ];
  for (const [name, expression, type, code, message] of cases) {
    const source = `const probe = ${expression}\n`;
    const ir = lower(source);
    const imp = ir.imports[0];
    assert(imp.values[0].id.includes(`/${name}/`));
    const forged = {
      ...ir,
      imports: [{ ...imp, values: [{ ...imp.values[0], type }] }],
    };
    const diagnostics = validateModule(forged, new Map([["m.eff", source]]));
    assert(
      diagnostics.some((d) =>
        d.code === code && d.message === `imports[0].values[0].type: ${message}`
      ),
      JSON.stringify(diagnostics),
    );
  }
});

function forgedSpecialization(
  source: string,
  rewrite: (type: FunctionType) => FunctionType,
): readonly [string, string][] {
  const ir = lower(source);
  const imp = ir.imports[0];
  const type = imp.values[0].type;
  assert(type.kind === "function");
  const forged = {
    ...ir,
    imports: [{ ...imp, values: [{ ...imp.values[0], type: rewrite(type) }] }],
  };
  return validateModule(forged, new Map([["m.eff", source]])).map((
    d,
  ) => [d.code, d.message]);
}

Deno.test("an effectful callback specialization recorded pure is rejected for map, filter and fold", () => {
  const head =
    "type Int = int\ntype Flag = boolean\nservice S {\n  a(n: Int): Int\n  b(n: Int): Flag\n}\n";
  const pure = (fn: FunctionType): FunctionType => ({
    ...fn,
    execution: "pure",
    effects: { failures: [], requirements: [] },
    parameters: fn.parameters.map((p) =>
      p.kind === "function"
        ? {
          ...p,
          execution: "pure",
          effects: { failures: [], requirements: [] },
        }
        : p
    ),
  });
  for (
    const [name, result, expression] of [
      ["map", "Int[]", "map(xs, (n) ~> S.a(n))"],
      ["filter", "Int[]", "filter(xs, (n) ~> S.b(n))"],
      ["fold", "Int", "fold(xs, 0, (t, n) ~> t + S.a(n))"],
    ]
  ) {
    const source =
      `${head}const probe = (xs: Int[]): ${result} with S.a | S.b ~> ${expression}\n`;
    const diagnostics = forgedSpecialization(source, pure);
    assert(
      diagnostics.some(([code, message]) =>
        code === "validation/003" &&
        message ===
          `declarations[3].body: ${name} must invoke the callback with its declared failures and requirements`
      ),
      `${name}: ${JSON.stringify(diagnostics)}`,
    );
  }
});

Deno.test("a pure callback specialization recorded effectful is rejected for map, filter and fold", () => {
  const effect = (fn: FunctionType): FunctionType => ({
    ...fn,
    execution: "effect",
  });
  for (
    const [name, expression] of [
      ["map", "map(xs, (n) => n + 1)"],
      ["filter", "filter(xs, (n) => n > 0)"],
      ["fold", "fold(xs, 0, (t, n) => t + n)"],
    ]
  ) {
    const source =
      `type Int = int\nconst probe = (xs: Int[]) => ${expression}\n`;
    const diagnostics = forgedSpecialization(source, effect);
    assert(
      diagnostics.some(([code, message]) =>
        code === "validation/003" &&
        message ===
          `imports[0].values[0].type: ${name} invokes its callback and carries its failures and requirements`
      ),
      `${name}: ${JSON.stringify(diagnostics)}`,
    );
  }
});

Deno.test("a genuine effectful map, filter and fold validate with no diagnostic", () => {
  const source = `type Int = int
type Flag = boolean
error Stop = { at: int }
service S {
  a(n: Int): Int fails Stop
  b(n: Int): Flag
}
const m = (xs: Int[]): Int[] fails Stop with S.a ~> map(xs, (n) ~> S.a(n))
const f = (xs: Int[]): Int[] with S.b ~> xs |> filter((n) ~> S.b(n))
const g = (xs: Int[]): Int fails Stop with S.a ~> fold(xs, 0, (t, n) ~> t + S.a(n))
`;
  lower(source);
});

const UPDATE_REF_SOURCE = `type Int = int
error Stop = { at: int }
service S { step(n: Int): Int fails Stop }
const probe = (r: Ref<Int>): void fails Stop with S.step ~> updateRef(r, (n) ~> S.step(n))
`;

function forgedUpdateRef(
  source: string,
  forge: (body: ModuleIR["declarations"][number]) => unknown,
): readonly [string, string][] {
  const ir = lower(source);
  const index = ir.declarations.findIndex((d) =>
    d.kind === "function" && d.name === "probe"
  );
  const forged = {
    ...ir,
    declarations: ir.declarations.map((d, i) => i === index ? forge(d) : d),
  } as ModuleIR;
  return validateModule(forged, new Map([["m.eff", source]])).map((d) => [
    d.code,
    d.message,
  ]);
}

Deno.test("a genuine pure and effectful updateRef validate with no diagnostic", () => {
  lower(UPDATE_REF_SOURCE);
  lower(
    "type Int = int\nconst probe = (r: Ref<Int>): void ~> updateRef(r, (n) => n + 1)\n",
  );
});

Deno.test("an updateRef call that omits the callback failures is rejected", () => {
  const diagnostics = forgedUpdateRef(UPDATE_REF_SOURCE, (d) => {
    assert(d.kind === "function" && d.body.kind === "update-ref");
    return {
      ...d,
      body: { ...d.body, effects: { failures: [], requirements: [] } },
    };
  });
  assertEquals(diagnostics, [
    [
      "validation/003",
      "declarations[3].body.effects.failures: expected [error:m#Stop], recorded []",
    ],
    [
      "validation/003",
      "declarations[3].body.effects.requirements: expected [cap:m#S.step], recorded []",
    ],
  ]);
});

Deno.test("an updateRef call recorded pure with an effectful callback is rejected", () => {
  const diagnostics = forgedUpdateRef(UPDATE_REF_SOURCE, (d) => {
    assert(d.kind === "function" && d.body.kind === "update-ref");
    return {
      ...d,
      body: {
        ...d.body,
        execution: "pure",
        effects: { failures: [], requirements: [] },
      },
    };
  });
  assertEquals(diagnostics, [
    [
      "validation/003",
      "declarations[3].body.effects.failures: expected [error:m#Stop], recorded []",
    ],
    [
      "validation/003",
      "declarations[3].body.effects.requirements: expected [cap:m#S.step], recorded []",
    ],
    [
      "validation/004",
      "declarations[3].body.execution: expected effect, recorded pure",
    ],
  ]);
});

const CHECK_FILES: Record<string, string> = {
  "effektive.json": JSON.stringify({
    host: { files: { interface: "./host.effi", module: "./host.ts" } },
  }),
  "host.effi": `export opaque type Handle
export type Text = string
export service Files {
  open(): Handle
  read(borrow handle: Handle): Text
}
`,
  "m.eff": `import { Handle, Text, Files } from "host:files"
type Int = int
type Box = { count: Int }
error Failed = { count: Int }
type Boxed = Box | Failed
type Jobs = [Effect<Int>, Effect<Int>]
const jobs: Jobs = [defer(1), defer(2)]
const doubled = (xs: Int[]): Int[] => map(xs, (n) => n + 1)
const kept = (xs: Int[]): Int[] => filter(xs, (n) => n > 1)
const both = (): [Int, Int] ~> all(jobs)
`,
};

const CHECK_INT: Type = { kind: "named", id: "type:m#Int" };
const CHECK_STRING: Type = { kind: "primitive", name: "string" };

const checkLowered = (() => {
  const checked = checkProject(memoryHost(CHECK_FILES), "", ["m.eff"]);
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(checked.value.diagnostics, []);
  const result = lowerProject(checked.value).get("m");
  assert(result?.ok === true, JSON.stringify(result));
  return result.value;
})();

function forgedCheck(change: (ir: ModuleIR) => void): string[] {
  const ir = structuredClone(checkLowered);
  change(ir);
  return validateModule(ir, new Map(Object.entries(CHECK_FILES))).map((d) =>
    `${d.code} ${d.message}`
  );
}

function importOf(ir: ModuleIR, module: string): Import {
  const found = ir.imports.find((i) => i.module === module);
  assert(found !== undefined, module);
  return found;
}

function builtinOf(ir: ModuleIR, name: string) {
  const found = importOf(ir, "effektive:prelude").values.find((v) =>
    v.name.startsWith(`$builtin/${name}/`)
  );
  assert(found?.type.kind === "function", name);
  return found.type;
}

function declaredInCheck(ir: ModuleIR, name: string) {
  const found = ir.declarations.find((d) => d.name === name);
  assert(found !== undefined, name);
  return found;
}

Deno.test("the unchanged check program validates", () => {
  assertEquals(forgedCheck(() => {}), []);
});

Deno.test("a service borrow parameter of a named type that is not opaque is rejected", () => {
  assertEquals(
    forgedCheck((ir) => {
      const method = importOf(ir, "host:files").services[0].methods[1];
      Object.assign(method.type.parameters, [
        { kind: "named", id: "type:host#Text" },
      ]);
    }),
    [
      "validation/002 imports[0].services[0].methods[1].borrows[0]: a borrow parameter needs an opaque type",
    ],
  );
});

Deno.test("an opaque type with an alias definition is rejected", () => {
  assertEquals(
    forgedCheck((ir) => {
      Object.assign(importOf(ir, "host:files").types[0], {
        definition: {
          kind: "alias",
          type: { kind: "named", id: "type:host#Text" },
        },
      });
    }),
    [
      "validation/002 imports[0].types[0].definition: an opaque type needs an unknown nominal base",
    ],
  );
});

Deno.test("a transparent alias wrapping a primitive body is rejected", () => {
  assertEquals(
    forgedCheck((ir) => {
      const text = importOf(ir, "host:files").types.find((t) =>
        t.name === "Text"
      );
      Object.assign(text!, {
        definition: { kind: "alias", type: CHECK_STRING },
      });
    }),
    [
      "validation/002 imports[0].types[1].definition: a transparent alias cannot wrap a body with identity",
    ],
  );
});

Deno.test("an opaque type with a nominal string base is rejected", () => {
  assertEquals(
    forgedCheck((ir) => {
      Object.assign(importOf(ir, "host:files").types[0], {
        definition: { kind: "nominal", base: CHECK_STRING },
      });
    }),
    [
      "validation/002 imports[0].types[0].definition: an opaque type needs an unknown nominal base",
    ],
  );
});

Deno.test("the builtin all must carry the failures of its Effects", () => {
  assertEquals(
    forgedCheck((ir) => {
      Object.assign(builtinOf(ir, "all").effects, {
        failures: ["error:m#Failed"],
      });
    }),
    [
      "validation/002 imports[1].values[0].type: the builtin all must carry the failures and requirements of every Effect",
      "validation/003 declarations[8].type.effects.failures: an inferred contract equals the body: expected [error:m#Failed], recorded []",
      "validation/003 declarations[8].body.effects.failures: expected [error:m#Failed], recorded []",
    ],
  );
});

Deno.test("the builtin all must run as an Effect", () => {
  assertEquals(
    forgedCheck((ir) => {
      Object.assign(builtinOf(ir, "all"), { execution: "pure" });
    }),
    [
      "validation/002 imports[1].values[0].type: the builtin all must carry the failures and requirements of every Effect",
      "validation/004 declarations[8].type.execution: expected pure, recorded effect",
      "validation/004 declarations[8].body.execution: expected pure, recorded effect",
    ],
  );
});

Deno.test("the builtin map rejects a callback with two parameters", () => {
  assertEquals(
    forgedCheck((ir) => {
      const callback = builtinOf(ir, "map").parameters[1];
      assert(callback.kind === "function");
      Object.assign(callback.parameters, [CHECK_INT, CHECK_INT]);
    }),
    [
      "validation/002 imports[1].values[2].type: the builtin map passes the callback an element that is not the element type",
      "validation/002 declarations[6].body.arguments[1]: the argument has type (type:m#Int) => type:m#Int [pure], which does not fit the parameter (type:m#Int, type:m#Int) => type:m#Int [pure]",
    ],
  );
});

Deno.test("the builtin map must return an array of the callback result", () => {
  assertEquals(
    forgedCheck((ir) => {
      Object.assign(builtinOf(ir, "map"), {
        result: { kind: "array", element: CHECK_STRING },
      });
    }),
    [
      "validation/002 imports[1].values[2].type: the builtin map returns an array of the callback result",
      "validation/002 declarations[6].body.type: expected string[], recorded type:m#Int[]",
      "validation/002 declarations[6].body: the body type string[] does not fit the declared result type:m#Int[]",
    ],
  );
});

Deno.test("the builtin filter rejects a callback that does not return a boolean", () => {
  assertEquals(
    forgedCheck((ir) => {
      const callback = builtinOf(ir, "filter").parameters[1];
      assert(callback.kind === "function");
      Object.assign(callback, { result: CHECK_INT });
    }),
    [
      "validation/002 imports[1].values[1].type: the builtin filter returns the array type with a boolean predicate",
      "validation/002 declarations[7].body.arguments[1]: the argument has type (type:m#Int) => boolean [pure], which does not fit the parameter (type:m#Int) => type:m#Int [pure]",
    ],
  );
});

Deno.test("an import payload id that starts with a colon claims this module's identity", () => {
  assertEquals(
    forgedCheck((ir) => {
      Object.assign(importOf(ir, "host:files").types[1], { id: ":m#Text" });
    }),
    [
      "validation/001 imports[0].types[1].id: an import payload cannot claim this module's identity :m#Text",
      "validation/001 imports[0].services[0].methods[1].type.result: the type type:host#Text is not declared",
      "validation/001 imports[0].exports[2]: the module host:files exports type:host#Text, which its payload does not declare",
    ],
  );
});

Deno.test("the prelude import with only a binding is rejected", () => {
  assertEquals(
    forgedCheck((ir) => {
      const prelude = importOf(ir, "effektive:prelude");
      const map = prelude.values.find((v) =>
        v.name.startsWith("$builtin/map/")
      );
      assert(map !== undefined);
      Object.assign(prelude.bindings, [{ name: "x", target: map.id }]);
    }),
    [
      "validation/001 imports[1]: the prelude import has no bindings, types, errors, or services",
    ],
  );
});

function nestedArray(levels: number, leaf: Type): Type {
  let type = leaf;
  for (let i = 0; i < levels; i++) type = { kind: "array", element: type };
  return type;
}

function deferredFields(type: Type): string[] {
  return forgedCheck((ir) => {
    const box = declaredInCheck(ir, "Box");
    assert(box.kind === "type" && box.definition.kind === "nominal");
    assert(box.definition.base.kind === "record");
    Object.assign(box.definition.base.fields[0], { type });
  }).filter((line) => line.includes("has a function or deferred type"));
}

const DEFERRED_FIELD_DIAG =
  "validation/002 declarations[1].definition.base.fields[0].type: the field count has a function or deferred type, which a tagged record or error declaration cannot hold";

Deno.test("a function below the depth bound makes a tagged field deferred", () => {
  const fn: Type = {
    kind: "function",
    execution: "pure",
    parameters: [],
    result: { kind: "primitive", name: "int" },
    effects: { failures: [], requirements: [] },
  };
  assertEquals(deferredFields(nestedArray(1537, fn)), [DEFERRED_FIELD_DIAG]);
});

Deno.test("a data type below the depth bound does not make a tagged field deferred", () => {
  assertEquals(deferredFields(nestedArray(1538, CHECK_INT)), []);
});

Deno.test("the builtin filter must return the array type of its input", () => {
  assertEquals(
    forgedCheck((ir) => {
      Object.assign(builtinOf(ir, "filter"), {
        result: { kind: "array", element: CHECK_STRING },
      });
    }),
    [
      "validation/002 imports[1].values[1].type: the builtin filter returns the array type with a boolean predicate",
      "validation/002 declarations[7].body.type: expected string[], recorded type:m#Int[]",
      "validation/002 declarations[7].body: the body type string[] does not fit the declared result type:m#Int[]",
    ],
  );
});

Deno.test("the prelude import with only a service is rejected", () => {
  assertEquals(
    forgedCheck((ir) => {
      const service = importOf(ir, "host:files").services[0];
      Object.assign(importOf(ir, "effektive:prelude").services, [service]);
    }),
    [
      "validation/001 imports[1]: the prelude import has no bindings, types, errors, or services",
    ],
  );
});
