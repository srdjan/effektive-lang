import { emptyMap, emptySet, indices, mapFrom, setFrom } from "../runtime.ts";
import { needsFieldAdapter, sensitiveField, taggedFields } from "./fields.ts";
// Declarations and their order, and the export rule.
import type {
  ConstantDecl,
  Declaration,
  DeclarationId,
  ErrorDecl,
  Field,
  FunctionDecl,
  ModuleIR,
  ServiceDecl,
  Type,
  TypeDecl,
  ValueId,
} from "../ir.ts";
import { isCycle, stronglyConnectedComponents } from "../graph.ts";
import { containsNamed } from "../recursion_guard.ts";
import { declarationReferencedIds } from "../referenced_ids.ts";
import {
  alt,
  assignment,
  braces,
  bracketed,
  callWith,
  type Doc,
  fill,
  group,
  type GroupId,
  hard,
  hasHardLine,
  hugCall,
  ifBreak,
  ifBroke,
  ifFits,
  indent,
  line,
  property,
  soft,
} from "./doc.ts";
import {
  callArguments,
  emitted,
  flush,
  plainEmitted,
  PREC,
} from "./emitted.ts";
import { ExprEmitter } from "./expr.ts";
import { internal } from "./failure.ts";
import type { ModuleState } from "./module_state.ts";
import { tokenOfId } from "../ids.ts";
import {
  methodOfCapability,
  nameOfId,
  serviceOfCapability,
} from "./identity.ts";
import {
  encodedTypeAlias,
  encodedTypeDoc,
  parameterDoc,
  resultAnnotationDoc,
  schemaChainDoc,
  schemaDoc,
  schemaFieldDocs,
  typeAlias,
  typeArguments,
  typeDoc,
} from "./types.ts";
import { valueReferences } from "./walk.ts";
import type { Predicate, Term } from "../predicates.ts";
import { compareText } from "../util.ts";
const LINE_WIDTH = 80;
// ------------------------------------------------------------------ references
/** The walk adds only type, error, and service identities, so each one is a `DeclarationId`. */
function referencedDeclarations(declaration: Declaration): Set<DeclarationId> {
  return declarationReferencedIds(declaration, emptySet<DeclarationId>());
}
/** Source exports plus every declaration that the interface of an export reaches. */
function exportedIds(ir: ModuleIR): Set<DeclarationId> {
  const byId = mapFrom<DeclarationId, Declaration>(
    ir.declarations.map((d) => [d.id, d]),
  );
  let seen = emptySet<DeclarationId>();
  function visit(id: DeclarationId): Set<DeclarationId> {
    if (seen.has(id)) {
      return seen;
    }
    const declaration = byId.get(id);
    if (declaration === undefined) {
      return seen;
    }
    seen = seen.add(id);
    for (const next of referencedDeclarations(declaration)) {
      seen = visit(next);
    }
    return seen;
  }
  for (const id of ir.exports) {
    seen = visit(id);
  }
  return seen;
}
// ------------------------------------------------------------------ recursion
/**
 * The recursive groups that contain a data type, keyed by each member. A group
 * is a strongly connected component of the type-level references. Every member
 * of a group is emitted in the explicit form, and every reference between the
 * members is suspended, so the order of the members does not matter.
 */
function recursiveGroups(
  ir: ModuleIR,
): ReadonlyMap<DeclarationId, ReadonlySet<DeclarationId>> {
  const group = ir.declarations.filter(isTypeLevel);
  const index = mapFrom<DeclarationId, number>(group.map((d, n) => [d.id, n]));
  const edges = group.map((d) =>
    [...referencedDeclarations(d)].flatMap((id) => {
      const target = index.get(id);
      return target === undefined ? [] : [target];
    })
  );
  let groups = emptyMap<DeclarationId, ReadonlySet<DeclarationId>>();
  for (const members of stronglyConnectedComponents(group.length, edges)) {
    const declarations = members.map((n) => group[n]);
    const cycle = isCycle(members, edges);
    const hasData = declarations.some((d) =>
      d.kind === "type" && taggedFields(d) !== undefined
    );
    if (!cycle || !hasData) {
      continue;
    }
    const ids = setFrom(declarations.map((d) => d.id));
    for (const id of ids) {
      groups = groups.set(id, ids);
    }
  }
  return groups;
}
// ------------------------------------------------------------------ order
type TypeLevel = TypeDecl | ErrorDecl | ServiceDecl;
/**
 * The type annotation and initializer of a recursive declaration. The codec
 * type stays beside the colon when its text up to `opening` fits there. Else
 * it moves below the colon, and `deno fmt` indents the initializer with it.
 */
function codecHead(codec: Doc, opening: string, init: Doc): Doc {
  return ifFits([": ", opening], [": ", codec, " = ", init], [
    ":",
    indent([hard, codec, " = ", init]),
  ]);
}
function isTypeLevel(d: Declaration): d is TypeLevel {
  return d.kind === "type" || d.kind === "error" || d.kind === "service";
}
/** Dependencies before users. Source order decides everything else. */
export function orderTypeLevel(ir: ModuleIR): TypeLevel[] {
  const group = ir.declarations.filter(isTypeLevel);
  const byId = mapFrom<DeclarationId, TypeLevel>(group.map((d) => [d.id, d]));
  const ordered: TypeLevel[] = [];
  let state = emptyMap<DeclarationId, "active" | "done">();
  function visit(
    declaration: TypeLevel,
  ): Map<DeclarationId, "active" | "done"> {
    if (state.has(declaration.id)) {
      return state;
    }
    state = state.set(declaration.id, "active");
    const dependencies = [...referencedDeclarations(declaration)]
      .flatMap((id) => {
        const dependency = byId.get(id);
        return dependency === undefined ? [] : [dependency];
      })
      .sort((a, b) => a.span.start - b.span.start);
    for (const dependency of dependencies) {
      state = visit(dependency);
    }
    state = state.set(declaration.id, "done");
    ordered[ordered.length] = declaration;
    return state;
  }
  for (const declaration of group) {
    state = visit(declaration);
  }
  return ordered;
}
/** Constants in the order of their eager dependencies. */
export function orderConstants(ir: ModuleIR): ConstantDecl[] {
  const constants = ir.declarations.filter((d): d is ConstantDecl =>
    d.kind === "constant"
  );
  let values = emptyMap<ValueId, FunctionDecl | ConstantDecl>();
  for (const d of ir.declarations) {
    if (d.kind === "function" || d.kind === "constant") {
      values = values.set(d.id, d);
    }
  }
  let referencesMemo = emptyMap<ValueId, readonly ValueId[]>();
  function referencesOf(
    target: FunctionDecl | ConstantDecl,
  ): readonly ValueId[] {
    let known = referencesMemo.get(target.id);
    if (known === undefined) {
      known = valueReferences(target);
      referencesMemo = referencesMemo.set(target.id, known);
    }
    return known;
  }
  function eagerDependencies(constant: ConstantDecl): ConstantDecl[] {
    let found = emptyMap<ValueId, ConstantDecl>();
    let expanded = emptySet<ValueId>();
    let frontier = referencesOf(constant);
    // A round that adds references expands a new function, so the rounds end
    // within one more than the number of values.
    for (const _round of indices(values.size + 1)) {
      if (frontier.length === 0) break;
      const next: ValueId[] = [];
      for (const id of frontier) {
        const target = values.get(id);
        if (target === undefined || expanded.has(id)) {
          continue;
        }
        expanded = expanded.add(id);
        if (target.kind === "constant") {
          found = found.set(id, target);
        } else {
          for (const reference of referencesOf(target)) {
            next[next.length] = reference;
          }
        }
      }
      frontier = next;
    }
    return [...found.values()].sort((a, b) => a.span.start - b.span.start);
  }
  const ordered: ConstantDecl[] = [];
  let state = emptyMap<ValueId, "active" | "done">();
  function visit(
    constant: ConstantDecl,
  ): Map<ValueId, "active" | "done"> {
    const known = state.get(constant.id);
    if (known === "done") {
      return state;
    }
    if (known === "active") {
      return internal(`the constant ${constant.name} depends on itself`);
    }
    state = state.set(constant.id, "active");
    for (const dependency of eagerDependencies(constant)) {
      if (dependency.id !== constant.id) {
        state = visit(dependency);
      }
    }
    state = state.set(constant.id, "done");
    ordered[ordered.length] = constant;
    return state;
  }
  for (const constant of constants) {
    state = visit(constant);
  }
  return ordered;
}
// ------------------------------------------------------------------ printing
/**
 * The parameter list of a function declaration, and the result type when
 * `result` is `"always"` or when the result is written. The emitter passes
 * `"contract"`. Hover passes `"always"`, because it shows the inferred result.
 */
export function functionHeaderDoc(
  scope: ModuleState,
  d: FunctionDecl,
  result: "contract" | "always",
): Doc {
  const parameters = bracketed(
    "(",
    ")",
    d.parameters.map((p, i) => {
      const checked = d.type.checked;
      const isChecked = checked === undefined ? false : checked[i];
      return isChecked
        ? property(p.name, "unknown")
        : parameterDoc(scope, p.name, p.type);
    }),
    false,
  );
  if (result === "contract" && !d.written.result) {
    return parameters;
  }
  return [parameters, resultAnnotationDoc(scope, d.type)];
}
export function constantTypeDoc(scope: ModuleState, d: ConstantDecl): Doc {
  return typeDoc(scope, d.type, undefined);
}
export type DeclarationEmitter = {
  readonly declaration: (declaration: Declaration) => Doc;
  readonly serviceChecks: () => Doc[];
};
export function DeclarationEmitter(scope: ModuleState): DeclarationEmitter {
  const declarationEmitterGroups = recursiveGroups(scope.ir);
  const declarationEmitterExported = exportedIds(scope.ir);
  let declarationEmitterScope = scope;
  const declarationEmitterExpr = ExprEmitter(scope);
  function declarationEmitterExportKeyword(id: DeclarationId): string {
    return declarationEmitterExported.has(id) ? "export " : "";
  }
  function declarationEmitterDeclaration(declaration: Declaration): Doc {
    declarationEmitterScope = declarationEmitterScope.resetTemporaries();
    if (declaration.kind === "type") {
      return declarationEmitterTypeDeclaration(declaration);
    }
    if (declaration.kind === "error") {
      return declarationEmitterErrorDeclaration(declaration);
    }
    if (declaration.kind === "service") {
      return declarationEmitterServiceDeclaration(declaration);
    }
    if (declaration.kind === "lifecycle") {
      return "";
    }
    if (declaration.kind === "function") {
      return declarationEmitterFunctionDeclaration(declaration);
    }
    return declarationEmitterConstantDeclaration(declaration);
  }
  function declarationEmitterTypeDeclaration(d: TypeDecl): Doc {
    const keyword = declarationEmitterExportKeyword(d.id);
    const grouped = declarationEmitterGroups.get(d.id);
    const fields = taggedFields(d);
    if (fields !== undefined && grouped !== undefined) {
      return declarationEmitterRecursiveData(d, fields, grouped);
    }
    if (
      d.definition.kind === "alias" &&
      (grouped !== undefined ||
        ((d.definition.type.kind === "record" ||
          d.definition.type.kind === "union") &&
          containsNamed(d.definition.type, d.id)))
    ) {
      const recursive = grouped ?? setFrom([d.id]);
      const type = d.definition.type;
      const schema = declarationEmitterScope.effect("Schema");
      const mirror = declarationEmitterScope.encodedMirrorName(d.id);
      const refined = declarationEmitterRefinedSchema(
        d,
        (after) =>
          schemaChainDoc(declarationEmitterScope, type, recursive, after),
      );
      if (declarationEmitterScope.isLocalSealed(d.id)) {
        const brand = declarationEmitterScope.sealedBrand(d.id);
        const raw = declarationEmitterScope.sealedSchema(d.id);
        const seal = declarationEmitterScope.sealed();
        const bodyType = typeDoc(declarationEmitterScope, type, undefined);
        const needsParens = type.kind === "function" || type.kind === "union";
        const baseDoc: Doc = needsParens ? ["(", bodyType, ")"] : bodyType;
        return [
          `declare const ${brand}: unique symbol;`,
          hard,
          keyword,
          "type ",
          d.name,
          " = ",
          baseDoc,
          " & {",
          indent([hard, `readonly [${brand}]: never;`]),
          hard,
          "};",
          hard,
          encodedTypeAlias(
            [keyword, "type ", mirror],
            declarationEmitterScope,
            type,
            recursive,
          ),
          ";",
          hard,
          assignment(`const ${raw}`, refined, undefined),
          ";",
          hard,
          assignment(
            [keyword, "const ", d.name],
            `${seal}<typeof ${brand}>()(${raw})`,
            undefined,
          ),
          ";",
        ];
      }
      return [
        typeAlias([keyword, "type ", d.name], declarationEmitterScope, type),
        ";",
        hard,
        encodedTypeAlias(
          [keyword, "type ", mirror],
          declarationEmitterScope,
          type,
          recursive,
        ),
        ";",
        hard,
        keyword,
        "const ",
        d.name,
        codecHead(
          [`${schema}.Codec`, typeArguments([d.name, mirror])],
          `${schema}.Codec<`,
          refined,
        ),
        ";",
      ];
    }
    if (
      d.definition.kind === "alias" && declarationEmitterScope.isTypeOnly(d.id)
    ) {
      if (declarationEmitterScope.isLocalSealed(d.id)) {
        const brand = declarationEmitterScope.sealedBrand(d.id);
        const bodyType = typeDoc(
          declarationEmitterScope,
          d.definition.type,
          undefined,
        );
        const needsParens = d.definition.type.kind === "function" ||
          d.definition.type.kind === "union";
        const baseDoc: Doc = needsParens ? ["(", bodyType, ")"] : bodyType;
        return [
          `declare const ${brand}: unique symbol;`,
          hard,
          keyword,
          "type ",
          d.name,
          " = ",
          baseDoc,
          " & {",
          indent([hard, `readonly [${brand}]: never;`]),
          hard,
          "};",
        ];
      }
      return [
        typeAlias(
          [keyword, "type ", d.name],
          declarationEmitterScope,
          d.definition.type,
        ),
        ";",
      ];
    }
    const schema = declarationEmitterScope.effect("Schema");
    const isSealed = declarationEmitterScope.isLocalSealed(d.id);
    const isSecret = declarationEmitterScope.isSecret(d.id);
    let value: (after: Doc) => Doc;
    if (fields !== undefined) {
      value = (after) => [
        `${schema}.TaggedStruct`,
        declarationEmitterTagArguments(d.id, fields, undefined),
        after,
      ];
    } else if (d.definition.kind === "alias") {
      const type = d.definition.type;
      value = (after) =>
        schemaChainDoc(declarationEmitterScope, type, undefined, after);
    } else {
      return internal(`the nominal type ${d.name} has no emitted form`);
    }
    const refinedExpr = declarationEmitterRefinedSchema(d, value);
    const schemaExpr: Doc = isSecret
      ? [
        `${schema}.RedactedFromValue`,
        callArguments([plainEmitted(refinedExpr)]),
      ]
      : refinedExpr;
    if (isSealed) {
      const brand = declarationEmitterScope.sealedBrand(d.id);
      const seal = declarationEmitterScope.sealed();
      if (fields !== undefined) {
        const raw = declarationEmitterScope.sealedSchema(d.id);
        return [
          `declare const ${brand}: unique symbol;`,
          hard,
          assignment(`const ${raw}`, schemaExpr, undefined),
          ";",
          hard,
          assignment(
            [keyword, "const ", d.name],
            `${seal}<typeof ${brand}>()(${raw})`,
            undefined,
          ),
          ";",
          hard,
          group(
            [
              keyword,
              "type ",
              d.name,
              " =",
              indent([line, `typeof ${d.name}.Type`]),
            ],
            undefined,
            undefined,
          ),
          ";",
        ];
      }
      return [
        `declare const ${brand}: unique symbol;`,
        hard,
        assignment(
          [keyword, "const ", d.name],
          [
            `${seal}<typeof ${brand}>()`,
            callArguments([plainEmitted(schemaExpr)]),
          ],
          undefined,
        ),
        ";",
        hard,
        group(
          [
            keyword,
            "type ",
            d.name,
            " =",
            indent([line, `typeof ${d.name}.Type`]),
          ],
          undefined,
          undefined,
        ),
        ";",
      ];
    }
    if (declarationEmitterScope.isLocalNominalBranded(d.id)) {
      const brand = declarationEmitterScope.sealedBrand(d.id);
      const nominal = declarationEmitterScope.nominal();
      return [
        `declare const ${brand}: unique symbol;`,
        hard,
        assignment(
          [keyword, "const ", d.name],
          [
            `${nominal}<typeof ${brand}>()`,
            callArguments([plainEmitted(schemaExpr)]),
          ],
          undefined,
        ),
        ";",
        hard,
        group(
          [
            keyword,
            "type ",
            d.name,
            " =",
            indent([line, `typeof ${d.name}.Type`]),
          ],
          undefined,
          undefined,
        ),
        ";",
      ];
    }
    return [
      assignment(
        [keyword, "const ", d.name],
        schemaExpr,
        undefined,
      ),
      ";",
      hard,
      group(
        [
          keyword,
          "type ",
          d.name,
          " =",
          indent([line, `typeof ${d.name}.Type`]),
        ],
        undefined,
        undefined,
      ),
      ";",
    ];
  }
  /** The schema of a declaration, with its predicate as `.check(...)`. `chain(after)` is the schema followed by `after`. */
  function declarationEmitterRefinedSchema(
    d: TypeDecl,
    chain: (after: Doc) => Doc,
  ): Doc {
    const value = chain("");
    if (d.predicate === undefined) {
      return value;
    }
    const schema = declarationEmitterScope.effect("Schema");
    const input = declarationEmitterScope.temp();
    const body = fill(
      [
        [finiteWrappedPredicateDoc(d.predicate, input), " ||"],
        line,
        JSON.stringify(d.predicateMessage ?? `expected ${d.name}`),
      ],
      0,
    );
    const bodyGroup: GroupId = {};
    const arrow = emitted(
      [`(${input}) =>`, group(indent([line, body]), false, bodyGroup)],
      PREC.yield,
      { huggable: true, bodyGroup: bodyGroup },
    );
    const filter = plainEmitted([
      `${schema}.makeFilter`,
      callArguments([arrow]),
    ]);
    const checkCall = callArguments([filter]);
    const inline = chain([".check", checkCall]);
    const dot = typeof value === "string" ? value.indexOf(".") : -1;
    const broken: Doc = typeof value === "string" && dot > 0
      ? ifFits(
        value.slice(0, dot),
        [
          value.slice(0, dot),
          indent([hard, value.slice(dot), ".check", checkCall]),
        ],
        inline,
      )
      : ifFits(value, [value, indent([hard, ".check", checkCall])], inline);
    return ifFits(
      [value, ".check", group(checkCall, true, undefined)],
      inline,
      broken,
    );
  }
  function declarationEmitterRecursiveData(
    d: TypeDecl,
    fields: readonly Field[],
    recursive: ReadonlySet<DeclarationId>,
  ): Doc {
    const keyword = declarationEmitterExportKeyword(d.id);
    const schema = declarationEmitterScope.effect("Schema");
    const tag = ["readonly _tag: ", JSON.stringify(tokenOfId(d.id)), ";"];
    function members(print: (type: Type) => Doc): Doc[] {
      return fields.map((f) => [
        "readonly ",
        f.name,
        f.optional ? "?" : "",
        ": ",
        print(f.type),
        ";",
      ]);
    }
    const mirror = declarationEmitterScope.encodedMirrorName(d.id);
    const isSealed = declarationEmitterScope.isLocalSealed(d.id);
    const schemaExpr = declarationEmitterRefinedSchema(d, (after) => [
      `${schema}.TaggedStruct`,
      declarationEmitterTagArguments(d.id, fields, recursive),
      after,
    ]);
    if (isSealed) {
      const brand = declarationEmitterScope.sealedBrand(d.id);
      const raw = declarationEmitterScope.sealedSchema(d.id);
      const seal = declarationEmitterScope.sealed();
      return [
        `declare const ${brand}: unique symbol;`,
        hard,
        keyword,
        "interface ",
        d.name,
        " ",
        braces([
          tag,
          ...members((t) => typeDoc(declarationEmitterScope, t, undefined)),
          `readonly [${brand}]: never;`,
        ]),
        hard,
        keyword,
        "interface ",
        mirror,
        " ",
        braces([
          tag,
          ...members((t) =>
            encodedTypeDoc(declarationEmitterScope, t, recursive)
          ),
        ]),
        hard,
        assignment(`const ${raw}`, schemaExpr, undefined),
        ";",
        hard,
        assignment(
          [keyword, "const ", d.name],
          `${seal}<typeof ${brand}>()(${raw})`,
          undefined,
        ),
        ";",
      ];
    }
    return [
      keyword,
      "interface ",
      d.name,
      " ",
      braces([
        tag,
        ...members((t) => typeDoc(declarationEmitterScope, t, undefined)),
      ]),
      hard,
      keyword,
      "interface ",
      mirror,
      " ",
      braces([
        tag,
        ...members((t) =>
          encodedTypeDoc(declarationEmitterScope, t, recursive)
        ),
      ]),
      hard,
      assignment(
        [keyword, "const ", d.name],
        schemaExpr,
        undefined,
      ),
      ";",
    ];
  }
  function declarationEmitterTagArguments(
    id: DeclarationId,
    declared: readonly Field[],
    recursive: ReadonlySet<DeclarationId> | undefined,
  ): Doc {
    const fields = schemaFieldDocs(
      declarationEmitterScope,
      declared,
      recursive,
    );
    const object: Doc = bracketed("{", "}", fields, true);
    return group(
      [
        "(",
        indent([soft, JSON.stringify(tokenOfId(id)), ",", line, object]),
        ifBreak(",", undefined),
        soft,
        ")",
      ],
      undefined,
      undefined,
    );
  }
  function declarationEmitterErrorDeclaration(d: ErrorDecl): Doc {
    const schema = declarationEmitterScope.effect("Schema");
    const args = declarationEmitterTagArguments(d.id, d.fields, undefined);
    const keyword = declarationEmitterExportKeyword(d.id);
    const heritage: Doc = [
      `${schema}.TaggedError`,
      typeArguments([d.name]),
      "()",
    ];
    let body: Doc = " {}";
    if (
      d.fields.some((f) =>
        (f.optional && sensitiveField(f.name)) || f.name === "__proto__"
      )
    ) {
      const presence = declarationEmitterScope.fieldHelper("suppliedFields");
      const shape: Type = { kind: "record", fields: d.fields };
      body = [
        " ",
        braces([[
          "constructor(fields: ",
          typeDoc(declarationEmitterScope, shape, undefined),
          d.fields.every((f) => f.optional)
            ? [
              " = ",
              declarationEmitterScope.fieldHelper("record"),
              "<",
              typeDoc(declarationEmitterScope, shape, undefined),
              ">({})",
            ]
            : "",
          ") ",
          braces([
            [
              "super(",
              declarationEmitterScope.fieldHelper("record"),
              "<",
              typeDoc(declarationEmitterScope, shape, undefined),
              ">(fields));",
            ],
            "globalThis.Object.setPrototypeOf(this, new.target.prototype);",
            ...d.fields.filter((f) => sensitiveField(f.name)).map((f) =>
              `if (globalThis.Object.hasOwn(fields, ${
                JSON.stringify(f.name)
              })) globalThis.Object.defineProperty(this, ${
                JSON.stringify(f.name)
              }, { value: fields.${f.name}, enumerable: true, configurable: true, writable: true });`
            ),
            `globalThis.Object.defineProperty(this, ${presence}, { value: new globalThis.Set(globalThis.Object.keys(fields)) });`,
          ]),
        ]]),
      ];
    }
    // `deno fmt` moves `extends` to its own line when the first line is too wide.
    if (
      `${keyword}class ${d.name} extends ${schema}.TaggedError<${d.name}>()(`
        .length > LINE_WIDTH
    ) {
      return [
        `${keyword}class ${d.name}`,
        indent([hard, "extends ", heritage, args, body]),
      ];
    }
    return [`${keyword}class ${d.name} extends `, heritage, args, body];
  }
  function declarationEmitterServiceDeclaration(d: ServiceDecl): Doc {
    const context = declarationEmitterScope.effect("Context");
    const methods = d.methods.map((m) => [
      property(
        ["readonly ", m.name],
        typeDoc(declarationEmitterScope, m.type, undefined),
      ),
      ";",
    ]);
    const members: Doc = braces(methods);
    const keyword = declarationEmitterExportKeyword(d.id);
    const argumentsDoc: Doc =
      `  extends ${context}.Service<${d.name}, {`.length > LINE_WIDTH
        ? typeArguments([d.name, members])
        : ["<", d.name, ", ", members, ">"];
    const heritage: Doc = [
      "extends ",
      `${context}.Service`,
      argumentsDoc,
      callWith("()", JSON.stringify(tokenOfId(d.id))),
      " {}",
    ];
    // `deno fmt` moves `extends` to its own line when the first line is too wide.
    const opening = methods.length === 0 ? "{}>()(" : "{";
    const first =
      `${keyword}class ${d.name} extends ${context}.Service<${d.name}, ${opening}`;
    if (first.length > LINE_WIDTH) {
      return [`${keyword}class ${d.name}`, indent([hard, heritage])];
    }
    return [`${keyword}class ${d.name} `, heritage];
  }
  function declarationEmitterFunctionDeclaration(d: FunctionDecl): Doc {
    const header = functionHeaderDoc(declarationEmitterScope, d, "contract");
    const prefix: Doc = [
      declarationEmitterExportKeyword(d.id),
      "const ",
      d.name,
    ];
    if (
      d.type.execution === "pure" && d.body.kind === "block" &&
      d.body.steps.length > 0
    ) {
      const statements = declarationEmitterExpr.blockStatements(
        d.body,
        false,
        d.type.result,
      );
      return [
        assignment(
          prefix,
          declarationEmitterExpr.arrowBlock(header, statements),
          undefined,
        ),
        ";",
      ];
    }
    const body = d.type.execution === "effect"
      ? declarationEmitterExpr.asEffect(d.body, d.type.result)
      : declarationEmitterExpr.fit(d.body, d.type.result, "pure");
    if (d.type.checked?.some(Boolean)) {
      const effect = declarationEmitterScope.effect("Effect");
      const schema = declarationEmitterScope.effect("Schema");
      const argumentsDoc: Doc[] = [];
      const statements: Doc[] = [];
      const decodeOptions = emitted(
        bracketed(
          "{",
          "}",
          ['errors: "all"', 'onExcessProperty: "error"'],
          true,
        ),
        PREC.member,
        { huggable: true },
      );
      for (const parameterEntry of d.parameters.entries()) {
        const index = parameterEntry[0];
        const parameter = parameterEntry[1];
        if (d.type.checked[index]) {
          const decoded = declarationEmitterScope.temp();
          const input = declarationEmitterExpr.adaptedInput(
            plainEmitted(parameter.name),
            parameter.type,
            "encoded",
          );
          const toType = plainEmitted(
            callWith(
              `${schema}.toType`,
              schemaDoc(declarationEmitterScope, parameter.type, undefined),
            ),
          );
          statements[statements.length] = [
            "const ",
            decoded,
            " = yield* ",
            `${schema}.decodeUnknownEffect`,
            callArguments([toType, decodeOptions]),
            callArguments([input]),
            ";",
          ];
          argumentsDoc[argumentsDoc.length] =
            `${declarationEmitterScope.freeze()}(${decoded})`;
        } else {
          argumentsDoc[argumentsDoc.length] = parameter.name;
        }
      }
      const typedHeader = functionHeaderDoc(declarationEmitterScope, {
        ...d,
        type: { ...d.type, checked: d.parameters.map(() => false) },
      }, "always");
      const bodyDoc = flush(body);
      const argsDoc = bracketed("(", ")", argumentsDoc, false);
      const bodyGroup: GroupId = {};
      const brokenBody = group(indent([hard, bodyDoc]), true, bodyGroup);
      const fallbackBody = hasHardLine(bodyDoc) ? brokenBody : ifFits(
        [" ", bodyDoc, ")", group(argsDoc, true, undefined)],
        [" ", bodyDoc],
        brokenBody,
      );
      const inlineOptions: Doc[] = hasHardLine(bodyDoc) ? [] : [
        [typedHeader, " => ", bodyDoc, ")", argsDoc],
        [typedHeader, " => ", bodyDoc, ")", group(argsDoc, true, undefined)],
      ];
      statements[statements.length] = [
        "return yield* ((",
        alt([
          ...inlineOptions,
          [typedHeader, " =>", indent([hard, bodyDoc]), ")", indent(argsDoc)],
          [
            typedHeader,
            " =>",
            fallbackBody,
            ")",
            ifBroke(bodyGroup, indent(argsDoc), argsDoc),
          ],
        ]),
        ");",
      ];
      const checkedBody = plainEmitted([
        `${effect}.gen(function* () `,
        braces(statements),
        ")",
      ]);
      return [
        declarationEmitterExpr.arrowDeclaration(prefix, header, checkedBody),
        ";",
      ];
    }
    return [declarationEmitterExpr.arrowDeclaration(prefix, header, body), ";"];
  }
  function declarationEmitterConstantDeclaration(d: ConstantDecl): Doc {
    const value = declarationEmitterExpr.fit(d.value, d.type, "pure");
    return declarationEmitterExpr.binding(
      [declarationEmitterExportKeyword(d.id), "const ", d.name],
      d.type,
      value,
    );
  }
  /** The schema of one error class, or of a union of error classes, with a check of the fields. */
  function declarationEmitterErrorCheckSchema(type: Type): Doc {
    const members = type.kind === "union" ? type.members : [type];
    const checked = members.map((member) =>
      callWith(
        declarationEmitterScope.checkedError(),
        schemaDoc(declarationEmitterScope, member, undefined),
      )
    );
    return checked.length === 1 ? checked[0] : hugCall(
      declarationEmitterScope.effect("Schema"),
      "Union",
      "[",
      "]",
      checked,
      false,
      undefined,
    );
  }
  /** One check constant for each service method result or error that a call of this module checks. */
  function declarationEmitterServiceChecks(): Doc[] {
    const result: Doc[] = [];
    for (const check of declarationEmitterScope.serviceChecks()) {
      const baseLabel = `${nameOfId(serviceOfCapability(check.capability))}.${
        methodOfCapability(check.capability)
      }`;
      const label = check.kind === "result" ? baseLabel : `${baseLabel} error`;
      result[result.length] = [
        assignment(`const ${check.name}`, [
          declarationEmitterScope.hostCheck(),
          bracketed("(", ")", [
            check.kind === "result"
              ? schemaDoc(declarationEmitterScope, check.type, undefined)
              : declarationEmitterErrorCheckSchema(check.type),
            JSON.stringify(label),
            // A missing optional field named as on `Object.prototype` needs a copy without a prototype.
            ...(needsFieldAdapter(declarationEmitterScope, check.type)
              ? [declarationEmitterScope.fieldAdapter(check.type)]
              : []),
          ], false),
        ], undefined),
        ";",
      ];
    }
    return result;
  }
  return {
    declaration: declarationEmitterDeclaration,
    serviceChecks: declarationEmitterServiceChecks,
  };
}
/** True when `predicateDoc` already wraps the predicate in outer parentheses. */
function isParenthesizedPredicate(predicate: Predicate): boolean {
  if (
    predicate.kind === "difference" ||
    predicate.kind === "real-difference" ||
    predicate.kind === "equals-literal"
  ) return true;
  if (predicate.kind === "and" || predicate.kind === "or") {
    if (predicate.operands.length === 1) {
      return isParenthesizedPredicate(predicate.operands[0]);
    }
    return predicate.operands.length > 1;
  }
  return false;
}
function pathAccessDoc(input: string, parts: readonly string[]): Doc {
  if (parts.length === 0) return input;
  const path: Doc[] = [input];
  for (const part of parts) {
    path[path.length] = group(
      ["[", indent([soft, JSON.stringify(part)]), soft, "]"],
      undefined,
      undefined,
    );
  }
  return path;
}
function rawTermDoc(value: Term, input: string): Doc {
  if (value.kind === "zero") return "0";
  if (value.kind === "input") return input;
  const access = pathAccessDoc(input, value.path);
  return value.kind === "length" ? [access, ".length"] : access;
}
function negateFiniteNumberDoc(value: string): string {
  const numeric = Number(value);
  return numeric === 0 ? "0" : String(-numeric);
}
function termKeyDoc(term: Term): string {
  if (term.kind === "zero") return "z";
  if (term.kind === "input") return "i";
  if (term.kind === "field") return `f${JSON.stringify(term.path)}`;
  return `l${JSON.stringify(term.path)}`;
}
function collectRealTerms(
  predicate: Predicate,
  out: Map<string, Term>,
): Map<string, Term> {
  let result = out;
  if (predicate.kind === "real-difference") {
    if (predicate.left.kind !== "zero") {
      result = result.set(termKeyDoc(predicate.left), predicate.left);
    }
    if (predicate.right.kind !== "zero") {
      result = result.set(termKeyDoc(predicate.right), predicate.right);
    }
    return result;
  }
  if (predicate.kind === "not") {
    return collectRealTerms(predicate.operand, result);
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    for (const op of predicate.operands) {
      result = collectRealTerms(op, result);
    }
  }
  return result;
}
function finiteWrappedPredicateDoc(predicate: Predicate, input: string): Doc {
  const realTerms = collectRealTerms(predicate, emptyMap<string, Term>());
  if (realTerms.size === 0) {
    return predicateDoc(predicate, input);
  }
  const sortedKeys = [...realTerms.keys()].sort(compareText);
  const items: Doc[] = [];
  for (const key of sortedKeys) {
    const term = realTerms.get(key);
    if (term === undefined) continue;
    items[items.length] = callWith("Number.isFinite", rawTermDoc(term, input));
  }
  items[items.length] = predicateDoc(predicate, input);
  const parts: Doc[] = [];
  for (const entry of items.entries()) {
    const index = entry[0];
    const item = entry[1];
    if (index > 0) parts[parts.length] = line;
    parts[parts.length] = index < items.length - 1 ? [item, " &&"] : item;
  }
  return ["(", fill(parts, 1), ")"];
}
/** Emits exact integer, finite-number, and discrete literal comparisons after the schema establishes each field type. */
function predicateDoc(predicate: Predicate, input: string): Doc {
  function term(value: Term): Doc {
    if (value.kind === "zero") {
      return "0n";
    }
    if (value.kind === "input") {
      return callWith("BigInt", input);
    }
    // Each path part is an element access whose key moves to its own line when
    // it is too wide.
    const path: Doc[] = [input];
    for (const part of value.path) {
      path[path.length] = group(
        ["[", indent([soft, JSON.stringify(part)]), soft, "]"],
        undefined,
        undefined,
      );
    }
    if (value.kind === "length") path[path.length] = ".length";
    return callWith("BigInt", path);
  }
  if (predicate.kind === "constant") return String(predicate.value);
  if (predicate.kind === "not") {
    const inner = predicateDoc(predicate.operand, input);
    return isParenthesizedPredicate(predicate.operand)
      ? ["!", inner]
      : ["!(", inner, ")"];
  }
  if (predicate.kind === "and" || predicate.kind === "or") {
    if (predicate.operands.length === 0) {
      return String(predicate.kind === "and");
    }
    if (predicate.operands.length === 1) {
      return predicateDoc(predicate.operands[0], input);
    }
    const operator = predicate.kind === "and" ? " &&" : " ||";
    const parts: Doc[] = [];
    for (const entry of predicate.operands.entries()) {
      const index = entry[0];
      const operand = entry[1];
      if (index > 0) {
        parts[parts.length] = line;
      }
      parts[parts.length] = index < predicate.operands.length - 1
        ? [predicateDoc(operand, input), operator]
        : predicateDoc(operand, input);
    }
    return ["(", fill(parts, 1), ")"];
  }
  if (predicate.kind === "equals-literal") {
    return [
      "(",
      fill(
        [
          [pathAccessDoc(input, predicate.path), " ==="],
          line,
          JSON.stringify(predicate.value),
        ],
        1,
      ),
      ")",
    ];
  }
  if (predicate.kind === "real-difference") {
    if (predicate.right.kind === "zero") {
      const op = predicate.strict ? " <" : " <=";
      return [
        "(",
        fill(
          [[rawTermDoc(predicate.left, input), op], line, predicate.maximum],
          1,
        ),
        ")",
      ];
    }
    if (predicate.left.kind === "zero") {
      const op = predicate.strict ? " >" : " >=";
      return [
        "(",
        fill(
          [
            [rawTermDoc(predicate.right, input), op],
            line,
            negateFiniteNumberDoc(predicate.maximum),
          ],
          1,
        ),
        ")",
      ];
    }
    const op = predicate.strict ? " <" : " <=";
    return [
      "(",
      fill(
        [
          [rawTermDoc(predicate.left, input), op],
          line,
          rawTermDoc(predicate.right, input),
        ],
        1,
      ),
      ")",
    ];
  }
  const difference = group(
    [
      indent(indent(term(predicate.left))),
      " -",
      indent(indent([line, term(predicate.right)])),
    ],
    undefined,
    undefined,
  );
  return [
    "(",
    fill([[difference, " <="], line, `${predicate.maximum}n`], 1),
    ")",
  ];
}
