// Emission of the layer builtins: a source layer, vertical layer provision, and provide.
import type { CapabilityId, Expr, Type } from "../../ir.ts";
import { braces, bracketed, type Doc } from "../doc.ts";
import {
  at,
  callArguments,
  type Emitted,
  emitted,
  free,
  plainEmitted,
  PREC,
} from "../emitted.ts";
import { fieldKey } from "../fields.ts";
import { internal } from "../failure.ts";
import {
  type ExprOf,
  hoistedOperands,
  isStableValue,
  type LeafOf,
} from "../shape.ts";
import { parameterDoc, requirementUnion } from "../types.ts";
import type { ExprCore } from "./context.ts";

type LayerStructuralKind = "layer" | "provide-layer";
type LayerLeafKind = LeafOf<"provide">;

export function layerStructural(
  c: ExprCore,
  e: ExprOf<"layer">,
): Emitted {
  const declaration = c.scope.typeLevelDeclaration(e.service);
  const acquire = c.functionTypeOf(e.acquire.type);
  const implementation = acquire === undefined
    ? undefined
    : c.scope.resolve(acquire.result);
  if (declaration?.kind !== "service" || implementation?.kind !== "record") {
    return internal("a source layer needs a checked service implementation");
  }
  const effect = c.scope.effect("Effect");
  const layer = c.scope.effect("Layer");
  const methodSources = declaration.methods.map((method) => {
    const field = implementation.fields.find((f) => f.name === method.name);
    const source = field === undefined
      ? undefined
      : c.scope.resolve(field.type);
    return { method: method, source: source };
  });
  for (const entry of methodSources) {
    if (entry.source?.kind !== "function") {
      return internal(
        `the layer method ${entry.method.name} is not a function`,
      );
    }
  }
  const methodReqs: CapabilityId[] = [];
  for (const entry of methodSources) {
    if (entry.source?.kind !== "function") continue;
    for (const req of entry.source.effects.requirements) {
      if (!methodReqs.includes(req)) {
        methodReqs[methodReqs.length] = req;
      }
    }
  }
  const ctx = methodReqs.length > 0 ? c.scope.temp() : undefined;
  const instance = c.scope.temp();
  const fields: Doc[] = methodSources.map((entry) => {
    const method = entry.method;
    const source = entry.source;
    if (source?.kind !== "function") {
      return internal(`the layer method ${method.name} is not a function`);
    }
    const names = method.type.parameters.map(() => c.scope.temp());
    const parameters = bracketed(
      "(",
      ")",
      names.map((name, i) =>
        parameterDoc(c.scope, name, method.type.parameters[i])
      ),
      false,
    );
    const invoke = plainEmitted([
      instance,
      ".",
      method.name,
      callArguments(
        names.map((name) => plainEmitted(name)),
      ),
    ]);
    let body: Emitted;
    if (source.execution === "pure") {
      body = plainEmitted([`${effect}.succeed`, callArguments([invoke])]);
    } else if (ctx !== undefined && source.effects.requirements.length > 0) {
      body = plainEmitted([
        `${effect}.provideContext`,
        callArguments([invoke, plainEmitted(ctx)]),
      ]);
    } else {
      body = invoke;
    }
    return [fieldKey(method.name), ": ", c.arrow(parameters, body, undefined)];
  });
  const assembled = c.objectLiteral(fields, []);
  if (ctx !== undefined) {
    const reqType = requirementUnion(c.scope, methodReqs) ?? "never";
    const gen = plainEmitted([
      `${effect}.gen(function* () `,
      braces([
        [`const ${ctx} = yield* ${effect}.context<`, reqType, ">();"],
        [
          `const ${instance} = yield* `,
          free(c.suspended(e.acquire, undefined)),
          ";",
        ],
        ["return ", free(assembled), ";"],
      ]),
      ")",
    ]);
    return plainEmitted([
      `${layer}.effect`,
      callArguments([
        plainEmitted(c.scope.nameOf(e.service)),
        gen,
      ]),
    ]);
  }
  const mapped = plainEmitted([
    `${effect}.map`,
    callArguments([
      c.suspended(e.acquire, undefined),
      plainEmitted(c.arrow(`(${instance})`, assembled, undefined)),
    ]),
  ]);
  return plainEmitted([
    `${layer}.effect`,
    callArguments([
      plainEmitted(c.scope.nameOf(e.service)),
      mapped,
    ]),
  ]);
}

export function provideLayerStructural(
  c: ExprCore,
  e: ExprOf<Extract<LayerStructuralKind, "provide-layer">>,
  mode: "pure" | "gen",
  kid: (expr: Expr, expected: Type | undefined) => Emitted,
): Emitted {
  const layer = c.scope.effect("Layer");
  if (!isStableValue(e.provider) && !isStableValue(e.target)) {
    const providerName = c.scope.temp();
    const targetName = c.scope.temp();
    const effectful = mode === "gen" &&
      (e.provider.execution === "effect" || e.target.execution === "effect");
    const emitOperand = effectful
      ? (operand: Expr) => kid(operand, undefined)
      : (operand: Expr) => c.pure(operand, undefined);
    const statements: Doc[] = [
      [`const ${providerName} = `, free(emitOperand(e.provider)), ";"],
      [`const ${targetName} = `, free(emitOperand(e.target)), ";"],
      [
        "return ",
        `${layer}.provide`,
        callArguments([
          plainEmitted(targetName),
          plainEmitted(providerName),
        ]),
        ";",
      ],
    ];
    if (effectful) {
      const effect = c.scope.effect("Effect");
      const gen = plainEmitted([
        `${effect}.gen(function* () `,
        braces(statements),
        ")",
      ]);
      return emitted(
        ["yield* ", at(gen, PREC.conditional)],
        PREC.yield,
        undefined,
      );
    }
    return plainEmitted(["(() => ", braces(statements), ")()"]);
  }
  return plainEmitted([
    `${layer}.provide`,
    callArguments([kid(e.target, undefined), kid(e.provider, undefined)]),
  ]);
}

export function layerLeaf(
  c: ExprCore,
  e: ExprOf<LayerLeafKind>,
  children: readonly Emitted[],
): Emitted {
  const effect = c.scope.effect("Effect");
  const operands = hoistedOperands([e.provider, e.job], children);
  const provider = operands[0];
  const hoisted = operands[1];
  const job = c.suspended(e.job, hoisted);
  return plainEmitted([
    `${effect}.provide`,
    callArguments([job, provider ?? c.pure(e.provider, undefined)]),
  ]);
}
