// Laws of type depth, type printing, and identity strings. The first four tests
// cover depth: the height of a chain of each wrapped form, the limit of
// `declaration/012` in a checked program, the bound of the validator in forged
// IR, and a comparison of chains of depth 255 to 1000. The fifth covers nested pairs
// whose comparison is exponential without a memo. The sixth and seventh cover
// the qualified and short names in printed lists. The eighth covers the identity
// helpers. A law holds on the listed seeds. It is not proved.

import { assertEquals } from "@std/assert";
import type { CapabilityId, ErrorId, Type, TypeId } from "../src/core/ir.ts";
import {
  SCHEMA_ERROR_ID,
  SCHEMA_ISSUE_ID,
  TIMEOUT_ERROR_ID,
} from "../src/core/ir.ts";
import {
  capabilityId,
  capabilityOfService,
  declarationId,
  methodOfCapability,
  moduleOfId,
  nameOfId,
  serviceOfCapability,
} from "../src/core/ids.ts";
import { typeFromIr } from "../src/core/type_ir.ts";
import { effectText, showType, showTypes } from "../src/core/type_show.ts";
import { TypeDepthMemo, TypeTable } from "../src/core/types.ts";
import { fits } from "../src/core/validate/typing.ts";
import { MAX_DEPTH } from "../src/core/validate/type_children.ts";
import { makeRandom } from "../scripts/lib.ts";
import { checkModule, forgedModule } from "./helpers.ts";
import {
  checkerFits,
  type Definitions,
  generateNestedPair,
  type Generator,
  INT,
  named,
  pick,
  sidesOf,
  WRAP_FORMS,
  wrapChain,
  type WrapForm,
} from "./support/type_gen.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34];

/** The limit of `declaration/012`, in levels. */
const DECLARED_LIMIT = 128;

function generatorOf(seed: number): Generator {
  return {
    random: makeRandom(seed),
    names: [],
    bodies: new Map(),
    scratch: TypeTable(),
  };
}

/** The height of a type: 1 plus the tallest child, counted without any memo. */
function naiveHeight(type: Type): number {
  const found: Type[] = [];
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (typeof value === "object" && value !== null) {
      if ("kind" in value) found.push(value as Type);
      else Object.values(value).forEach(collect);
    }
  };
  Object.values(type).forEach(collect);
  return 1 + Math.max(0, ...found.map(naiveHeight));
}

// ------------------------------------------------------------------- height

const HEIGHTS = [1, 2, 3, 127, 128, 129, 512, 1535, 1536, 1537, 1538, 2100];
const TABLE_HEIGHTS = [1, 2, 3, 127, 128, 129, 512, 1000, 1500];

Deno.test("type depth: the table measures the height of a chain of each form", () => {
  let steps = 0;
  for (const form of WRAP_FORMS) {
    for (const height of TABLE_HEIGHTS) {
      const where = `${form} height ${height}`;
      const type = wrapChain(form, height, INT);
      assertEquals(naiveHeight(type), height, `${where}: naive height`);
      const table = TypeTable();
      const ref = typeFromIr(table, type);
      const memo = TypeDepthMemo();
      assertEquals(table.exceedsDepth(ref, height, memo), false, where);
      assertEquals(table.exceedsDepth(ref, height - 1, memo), true, where);
      steps = steps + 1;
    }
  }
  assertEquals(steps, 90);
});

// ---------------------------------------------------------- the checker limit

/** The source of `height` levels of `form`. `leaf` closes the chain, and `slot` fills each other slot. */
function sourceChain(
  form: WrapForm,
  height: number,
  leaf: string,
  slot: string,
): string {
  let text = leaf;
  for (let level = 1; level < height; level = level + 1) {
    text = sourceWrap(form, text, slot);
  }
  return text;
}

function sourceWrap(form: WrapForm, inner: string, slot: string): string {
  switch (form) {
    case "array":
      return `${inner}[]`;
    case "option":
      return `Option<${inner}>`;
    case "ref":
      return `Ref<${inner}>`;
    case "stream":
      return `Stream<${inner}>`;
    case "effect":
      return `Effect<${inner}>`;
    case "record":
      return `{ a: ${inner} }`;
    case "tuple":
      return `[${inner}, ${slot}]`;
    case "schema":
      return `Schema<${inner}>`;
    case "sink":
      return `Sink<${inner}, ${slot}>`;
    case "function":
      throw new Error("a function type has no source chain in this test");
  }
}

// A `Schema` of a `Schema` is a type error (`type-mismatch/010`), and a function type has no source chain here.
const SOURCE_FORMS = WRAP_FORMS.filter((form) =>
  form !== "function" && form !== "schema"
);
const SOURCE_HEIGHTS = [2, 3, 127, 128, 129, 200];

Deno.test("type depth: a program gives declaration/012 above 128 levels and never type-mismatch/003", () => {
  const counts = { programs: 0, deep: 0, shallow: 0 };
  for (const form of SOURCE_FORMS) {
    for (const height of SOURCE_HEIGHTS) {
      const where = `${form} height ${height}`;
      // `Deep` is checked by the limit. `widen` compares two chains of the same height
      // through an identity and its transparent alias, outside any alias body.
      const text = [
        "export type Count = int",
        "export type Whole = Count",
        `export type Deep = ${sourceChain(form, height, "int", "int")}`,
        `export const widen = (x: ${
          sourceChain(form, height, "Count", "Count")
        }): ${sourceChain(form, height, "Whole", "Whole")} => x`,
        "",
      ].join("\n");
      const expected = height > DECLARED_LIMIT ? ["declaration/012"] : [];
      assertEquals(
        checkModule(text).diagnostics.map((d) => d.code),
        expected,
        where,
      );
      counts.programs = counts.programs + 1;
      if (height > DECLARED_LIMIT) counts.deep = counts.deep + 1;
      else counts.shallow = counts.shallow + 1;
    }
  }
  assertEquals(counts, { programs: 48, deep: 16, shallow: 32 });
});

// --------------------------------------------------------- the validator bound

const BASE = "export type Base = int\nexport type A = Base\n";
const BOUND = "type nesting exceeds 1536 levels";

Deno.test("type depth: the validator gives one depth report above 1536 wrapper levels and no throw", () => {
  const counts = { forged: 0, reported: 0, clean: 0 };
  for (const form of WRAP_FORMS) {
    for (const height of HEIGHTS) {
      const where = `${form} height ${height}`;
      const found = forgedModule(BASE, (ir) => {
        const declaration = ir.declarations.find((d) => d.name === "A");
        if (declaration?.kind !== "type") throw new Error("no type A");
        if (declaration.definition.kind !== "alias") {
          throw new Error("no alias");
        }
        (declaration.definition as { type: Type }).type = wrapChain(
          form,
          height,
          INT,
        );
      });
      const depthReports = found.filter((line) => line.endsWith(BOUND));
      assertEquals(depthReports.length, height - 1 > MAX_DEPTH ? 1 : 0, where);
      counts.forged = counts.forged + 1;
      if (depthReports.length > 0) counts.reported = counts.reported + 1;
      else counts.clean = counts.clean + 1;
    }
  }
  assertEquals(counts, { forged: 120, reported: 20, clean: 100 });
});

// ------------------------------------------------------- a comparison in depth

const COMPARE_DEFINITIONS: Definitions = {
  types: [
    {
      id: "type:owner#Count",
      definition: { kind: "nominal", base: INT },
    },
    {
      id: "type:owner#Whole",
      definition: { kind: "alias", type: named("type:owner#Count") },
    },
  ],
  errors: [],
};

Deno.test("type depth: a chain fits its alias form at depths past the old cap of 256", () => {
  const sides = sidesOf(COMPARE_DEFINITIONS);
  let compared = 0;
  for (const form of WRAP_FORMS) {
    for (const height of [255, 256, 257, 300, 640, 1000]) {
      const where = `${form} height ${height}`;
      const source = wrapChain(form, height, named("type:owner#Count"));
      const target = wrapChain(form, height, named("type:owner#Whole"));
      assertEquals(
        checkerFits(sides, source, target),
        true,
        `${where}: checker`,
      );
      assertEquals(
        fits(sides.env, source, target),
        true,
        `${where}: validator`,
      );
      compared = compared + 1;
    }
  }
  assertEquals(compared, 60);
});

// -------------------------------------------------------- nested pair, no memo

Deno.test("type depth: nested pairs of depth 2 to 40 give one answer in both implementations, in time", () => {
  const counts = { steps: 0, fit: 0, notFit: 0 };
  const sides = sidesOf({
    types: [{
      id: "type:owner#Whole",
      definition: { kind: "alias", type: INT },
    }],
    errors: [],
  });
  const start = performance.now();
  for (const seed of SEEDS) {
    const g = generatorOf(seed);
    for (let depth = 2; depth <= 40; depth = depth + 1) {
      const where = `seed ${seed} depth ${depth}`;
      const pair = generateNestedPair(g, depth);
      assertEquals(
        checkerFits(sides, pair.source, pair.target),
        pair.expected,
        `${where}: checker`,
      );
      assertEquals(
        fits(sides.env, pair.source, pair.target),
        pair.expected,
        `${where}: validator`,
      );
      counts.steps = counts.steps + 1;
      if (pair.expected) counts.fit = counts.fit + 1;
      else counts.notFit = counts.notFit + 1;
      const elapsed = performance.now() - start;
      assertEquals(elapsed < 1000, true, `${where}: ${elapsed} ms is too slow`);
    }
  }
  assertEquals(counts, { steps: 312, fit: 103, notFit: 209 });
});

// ------------------------------------------------------------ printed lists

const MODULES = ["a", "b", "c", "d"];
const NAMES = ["E", "F", "G"];
const SERVICES = ["S", "T"];

interface IdSet {
  readonly errors: readonly ErrorId[];
  readonly types: readonly TypeId[];
  readonly capabilities: readonly CapabilityId[];
}

/** Distinct error, type, and capability ids with short names that often collide. */
function generateIdSet(g: Generator): IdSet {
  const errors = new Set<ErrorId>();
  const forced = pick(g, NAMES);
  errors.add(`error:a#${forced}`);
  errors.add(`error:b#${forced}`);
  for (let index = 0; index < 3; index = index + 1) {
    if (g.random() < 0.7) {
      errors.add(`error:${pick(g, MODULES)}#${pick(g, NAMES)}`);
    }
  }
  const types = new Set<TypeId>();
  for (let index = 0; index < 3; index = index + 1) {
    if (g.random() < 0.7) {
      types.add(`type:${pick(g, MODULES)}#${pick(g, NAMES)}`);
    }
  }
  const capabilities = new Set<CapabilityId>();
  for (let index = 0; index < 4; index = index + 1) {
    if (g.random() < 0.6) {
      capabilities.add(`cap:${pick(g, MODULES)}#${pick(g, SERVICES)}.run`);
    }
  }
  return {
    errors: [...errors],
    types: [...types],
    capabilities: [...capabilities],
  };
}

/** The part after the `#`. */
function declared(id: string): string {
  return id.slice(id.indexOf("#") + 1);
}

/** The module between the first `:` and the `#`. */
function moduleOf(id: string): string {
  return id.slice(id.indexOf(":") + 1, id.indexOf("#"));
}

Deno.test("type printing: a list of ids qualifies each id whose short name another printed id shares", () => {
  const counts = { steps: 0, qualified: 0, short: 0, crossKind: 0 };
  for (const seed of SEEDS) {
    const g = generatorOf(seed);
    for (let step = 0; step < 36; step = step + 1) {
      const where = `seed ${seed} step ${step}`;
      const ids = generateIdSet(g);
      const sortedErrors = [...ids.errors].sort();
      const sortedCaps = [...ids.capabilities].sort();
      const firstErrors = sortedErrors.filter((_id, index) => index % 2 === 0);
      const secondErrors = sortedErrors.filter((_id, index) => index % 2 === 1);
      const firstCaps = sortedCaps.filter((_id, index) => index % 2 === 0);
      const secondCaps = sortedCaps.filter((_id, index) => index % 2 === 1);
      const first: Type = {
        kind: "effect",
        result: { kind: "tuple", elements: ids.types.map(named) },
        effects: { failures: firstErrors, requirements: firstCaps },
      };
      const second: Type = {
        kind: "stream",
        element: INT,
        effects: { failures: secondErrors, requirements: secondCaps },
      };
      const table = TypeTable();
      const texts = showTypes(table, [
        typeFromIr(table, first),
        typeFromIr(table, second),
      ]);
      const everyId = [...ids.errors, ...ids.types, ...ids.capabilities];
      const text = (id: string): string =>
        everyId.filter((other) => declared(other) === declared(id)).length > 1
          ? `${moduleOf(id)}#${declared(id)}`
          : declared(id);
      const list = (items: readonly string[]): string =>
        items.map(text).join(" | ") || "never";
      assertEquals(
        texts,
        [
          `Effect<[${ids.types.map(text).join(", ")}], ${list(firstErrors)}, ${
            list(firstCaps)
          }>`,
          `Stream<int, ${list(secondErrors)}, ${list(secondCaps)}>`,
        ],
        where,
      );
      counts.steps = counts.steps + 1;
      for (const id of everyId) {
        if (text(id) === declared(id)) counts.short = counts.short + 1;
        else counts.qualified = counts.qualified + 1;
      }
      const errorNames = ids.errors.map(declared);
      if (ids.types.some((id) => errorNames.includes(declared(id)))) {
        counts.crossKind = counts.crossKind + 1;
      }
    }
  }
  assertEquals(counts, {
    steps: 288,
    qualified: 1760,
    short: 512,
    crossKind: 241,
  });
});

const RESERVED: readonly (readonly [ErrorId, string])[] = [
  [SCHEMA_ERROR_ID, "SchemaError"],
  [SCHEMA_ISSUE_ID, "SchemaIssue"],
  [TIMEOUT_ERROR_ID, "TimeoutError"],
];

Deno.test("type printing: showType and effectText print the short source name of each reserved identity", () => {
  for (const [id, name] of RESERVED) {
    const table = TypeTable();
    assertEquals(showType(table, typeFromIr(table, named(id))), name, id);
    assertEquals(effectText([id], []), ` fails ${name}`, id);
    assertEquals(effectText([], [id]), ` with ${name}`, id);
  }
  const counts = { steps: 0, reserved: 0, declared: 0 };
  for (const seed of SEEDS) {
    const g = generatorOf(seed);
    for (let step = 0; step < 36; step = step + 1) {
      const where = `seed ${seed} step ${step}`;
      const reserved = RESERVED.filter(() => g.random() < 0.6);
      const candidates: ErrorId[] = [
        `error:a#${pick(g, NAMES)}`,
        `error:b#${pick(g, ["H", "I"])}`,
      ];
      const own = candidates.filter(() => g.random() < 0.6);
      const failures: ErrorId[] = [...reserved.map(([id]) => id), ...own]
        .sort();
      const shorts = (id: string): string =>
        RESERVED.find(([reservedId]) => reservedId === id)?.[1] ??
          declared(id);
      const names = failures.map(shorts).join(" | ");
      assertEquals(
        effectText(failures, []),
        names === "" ? "" : ` fails ${names}`,
        where,
      );
      const table = TypeTable();
      const effect: Type = {
        kind: "effect",
        result: INT,
        effects: { failures, requirements: [] },
      };
      assertEquals(
        showType(table, typeFromIr(table, effect)),
        `Effect<int, ${names || "never"}, never>`,
        where,
      );
      counts.steps = counts.steps + 1;
      counts.reserved = counts.reserved + reserved.length;
      counts.declared = counts.declared + own.length;
    }
  }
  assertEquals(counts, { steps: 288, reserved: 510, declared: 352 });
});

// ------------------------------------------------------------- identity strings

/** A name of 1 to 4 characters from `alphabet`. */
function nameFrom(g: Generator, alphabet: readonly string[]): string {
  const length = 1 + Math.floor(g.random() * 4);
  return Array.from({ length }, () => pick(g, alphabet)).join("");
}

// A module has no `#`, a declaration or service name has no `.`, and a method
// name has any of the four characters. `moduleOfId` stops at the first `#`
// (src/core/ids.ts:164), and `nameOfId` and `serviceOfCapability` stop at the
// first `.` after it (ids.ts:176 and ids.ts:197).
const MODULE_CHARS = ["a", "b", ".", "/", ":"];
const NAME_CHARS = ["a", "b", "#", "/", ":"];
const METHOD_CHARS = ["a", "b", "#", ".", "/", ":"];
const PIECES = ["a", ":", "#", ".", "/", "cap:", "type:"];

/** The oracles for malformed text, as patterns of the first `:`, `#`, and `.`. */
function moduleOracle(text: string): string | undefined {
  return /^[^:#]*:([^#]*)#/s.exec(text)?.[1];
}
function nameOracle(text: string): string | undefined {
  return /^[^#]*#([^.]*)/s.exec(text)?.[1];
}
function serviceOracle(text: string): string | undefined {
  const found = /^([^#]*#[^.]*)\./s.exec(text)?.[1];
  return found === undefined ? undefined : `service:${found.slice(4)}`;
}
function methodOracle(text: string): string | undefined {
  return /^[^#]*#[^.]*\.(.*)$/s.exec(text)?.[1];
}

Deno.test("identity strings: each helper gives back its part of a built id, and undefined for malformed text", () => {
  const counts = {
    built: 0,
    malformed: 0,
    module: 0,
    name: 0,
    service: 0,
    method: 0,
  };
  for (const seed of SEEDS) {
    const g = generatorOf(seed);
    for (let step = 0; step < 60; step = step + 1) {
      const where = `seed ${seed} step ${step}`;
      const module = nameFrom(g, MODULE_CHARS);
      const service = nameFrom(g, NAME_CHARS);
      const method = nameFrom(g, METHOD_CHARS);
      const capability = capabilityId(module, service, method);
      const label = `${where}: ${capability}`;
      assertEquals(moduleOfId(capability), module, label);
      assertEquals(nameOfId(capability), service, label);
      assertEquals(methodOfCapability(capability), method, label);
      assertEquals(
        serviceOfCapability(capability),
        declarationId("service", module, service),
        label,
      );
      assertEquals(
        capabilityOfService(declarationId("service", module, service), method),
        capability,
        label,
      );
      for (const prefix of ["type", "error", "service", "value"] as const) {
        const id = declarationId(prefix, module, service);
        assertEquals(moduleOfId(id), module, `${where}: ${id}`);
        assertEquals(nameOfId(id), service, `${where}: ${id}`);
      }
      counts.built = counts.built + 1;

      const malformed = Array.from(
        { length: Math.floor(g.random() * 7) },
        () => pick(g, PIECES),
      ).join("");
      const text = `${where}: ${JSON.stringify(malformed)}`;
      assertEquals(moduleOfId(malformed), moduleOracle(malformed), text);
      assertEquals(nameOfId(malformed), nameOracle(malformed), text);
      assertEquals(
        serviceOfCapability(malformed as CapabilityId),
        serviceOracle(malformed),
        text,
      );
      assertEquals(
        methodOfCapability(malformed as CapabilityId),
        methodOracle(malformed),
        text,
      );
      counts.malformed = counts.malformed + 1;
      if (moduleOracle(malformed) !== undefined) {
        counts.module = counts.module + 1;
      }
      if (nameOracle(malformed) !== undefined) counts.name = counts.name + 1;
      if (serviceOracle(malformed) !== undefined) {
        counts.service = counts.service + 1;
      }
      if (methodOracle(malformed) !== undefined) {
        counts.method = counts.method + 1;
      }
    }
  }
  assertEquals(counts, {
    built: 480,
    malformed: 480,
    module: 83,
    name: 175,
    service: 40,
    method: 40,
  });
});
