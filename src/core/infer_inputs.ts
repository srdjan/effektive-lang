import { deleteMapEntry, emptyMap, indices, setFrom } from "./runtime.ts";
import { isTypeId } from "./ids.ts";
import type {
  FunctionSignature,
  ParameterSignature,
  TypeEnv,
} from "./signatures.ts";
import { TypeLowerer } from "./type_lower.ts";
import { type Diagnostic, makeDiagnostic } from "./diagnostics.ts";
import type { BodyEnv } from "./body_env.ts";
import { DURATION_ID, INSTANT_ID, type LocalId, type TypeId } from "./ir.ts";
import {
  type CallableEvidence,
  InputContractResolver,
  type Origin,
} from "./infer_contracts.ts";
import { domainOf } from "./patterns.ts";
import { optionConstructorOf, type Target } from "./resolve.ts";
import {
  argNodes,
  type ArithmeticOperator,
  arrowBody,
  functionParts,
  initOf,
  isArithmeticOperator,
  isDurationLiteral,
  isTypeKind,
  kidsOf,
  literalOf,
  memberAccessParts,
  nameTextOf,
  operatorOf,
  paramNodes,
  paramParts,
  pipeParts,
  stageParts,
  unaryOperatorOf,
  unparen,
} from "./syntax_queries.ts";
import { kindOf, type NodeId, nodeSpan, SyntaxKind } from "./syntax.ts";
import { showType } from "./type_show.ts";
import { typeToIr } from "./type_ir.ts";
import { literalFitsPrimitive, type TypeRef, type TypeTable } from "./types.ts";
type InputInference = {
  readonly types: readonly TypeRef[];
  readonly diagnostics: readonly Diagnostic[];
};
type RecordEvidence = {
  readonly kind: "record";
  readonly fields: ReadonlyMap<string, ExpressionEvidence>;
};
type ExpressionEvidence = CallableEvidence | RecordEvidence;
/** Infers the body-driven types of one function's inferred parameters. */
export function inferFunctionInputs(
  benv: BodyEnv,
  signature: FunctionSignature,
  bodyNode: NodeId | undefined,
): InputInference {
  const roots = signature.parameters.map((parameter) => ({
    id: parameter.id,
    name: parameter.name,
    inferred: parameter.inferred,
    type: parameter.type.ref,
  }));
  return inferArrowInputs(
    benv,
    roots,
    bodyNode,
    signature.result?.ref,
    undefined,
  );
}
type InputParameter = {
  readonly id: LocalId | undefined;
  readonly name: string;
  readonly inferred: boolean;
  readonly type: TypeRef;
};
/** Infers omitted arrow parameters before the ordinary body checker checks the arrow. */
export function inferArrowInputs(
  benv: BodyEnv,
  parameters: readonly InputParameter[],
  bodyNode: NodeId | undefined,
  result: TypeRef | undefined,
  outerLocals: ReadonlyMap<LocalId, TypeRef> | undefined,
): InputInference {
  let engine = InputEngine(benv, parameters, outerLocals);
  if (bodyNode !== undefined) {
    engine = engine.visit(bodyNode, result);
  }
  return engine.finish();
}
type InputEngine = {
  readonly finish: () => InputInference;
  readonly visit: (
    node: NodeId,
    expected: TypeRef | undefined,
  ) => InputEngine;
};
type InputEngineResult = {
  readonly engine: InputEngine;
  readonly type: TypeRef | undefined;
};
function InputEngine(
  benv: BodyEnv,
  parameters: readonly InputParameter[],
  outerLocals: ReadonlyMap<LocalId, TypeRef> | undefined,
): InputEngine {
  let inputEngineSelf: InputEngine;
  const inputEngineParameters = parameters;
  const inputEngineBenv = benv;
  const inputEngineTree: TypeEnv["tree"] = benv.env.tree;
  const inputEngineTable: TypeTable = benv.env.table;
  const inputEngineTargets: TypeEnv["targets"] = benv.env.targets;
  let inputEngineResolver: InputContractResolver;
  let inputEngineLocalTypes = emptyMap<LocalId, TypeRef>();
  let inputEngineExpressionEvidence = emptyMap<NodeId, ExpressionEvidence>();
  let inputEngineLocalEvidence = emptyMap<LocalId, ExpressionEvidence>();
  const inputEngineLowerer: TypeLowerer = TypeLowerer(benv.env, []);
  inputEngineResolver = InputContractResolver(
    inputEngineTable,
    benv.env.module,
    parameters.flatMap((parameter) =>
      parameter.inferred && parameter.id !== undefined
        ? [{ id: parameter.id, name: parameter.name }]
        : []
    ),
  );
  for (const entry of outerLocals ?? emptyMap()) {
    const id = entry[0];
    const type = entry[1];
    inputEngineLocalTypes = inputEngineLocalTypes.set(id, type);
  }
  for (const parameter of parameters) {
    if (parameter.id === undefined) {
      continue;
    }
    inputEngineLocalTypes = inputEngineLocalTypes.set(
      parameter.id,
      parameter.type,
    );
  }
  function inputEngineFinish(): InputInference {
    const resolution = inputEngineResolver.finish(inputEngineParameters);
    const diagnostics = resolution.issues.map((issue) => {
      if (issue.kind === "unresolved-call") {
        return makeDiagnostic(
          "type-mismatch/011",
          `the parameter \`${issue.rootName}\` needs a type annotation because its callback type cannot be inferred`,
          nodeSpan(inputEngineTree, issue.node),
        );
      }
      const texts = [
        ...setFrom(
          issue.candidates.map((candidate) =>
            showType(inputEngineTable, candidate)
          ),
        ),
      ];
      return makeDiagnostic(
        "type-mismatch/014",
        `the inferred input \`${issue.rootName}\` has conflicting requirements at \`${
          [issue.rootName, ...issue.path].join(".")
        }\`: ${texts.join(" and ")}`,
        nodeSpan(inputEngineTree, issue.node),
      );
    });
    return { types: resolution.types, diagnostics: diagnostics };
  }
  function inputEngineOriginOf(node: NodeId): Origin | undefined {
    const kind = kindOf(inputEngineTree, node);
    if (kind === SyntaxKind.ParenExpr) {
      const inner = kidsOf(inputEngineTree, node)[0];
      return inner === undefined ? undefined : inputEngineOriginOf(inner);
    }
    if (
      kind === SyntaxKind.NameExpr || kind === SyntaxKind.Name ||
      kind === SyntaxKind.QualifiedName
    ) {
      const target = inputEngineTargets.get(node);
      return target?.kind === "local"
        ? inputEngineResolver.origin(target.id)
        : undefined;
    }
    if (kind !== SyntaxKind.FieldExpr) {
      return undefined;
    }
    const parts = memberAccessParts(inputEngineTree, node);
    const base = parts.base;
    const member = parts.member;
    const origin = base === undefined ? undefined : inputEngineOriginOf(base);
    const name = member === undefined
      ? undefined
      : nameTextOf(inputEngineTree, member);
    return origin === undefined || name === undefined
      ? undefined
      : { root: origin.root, path: [...origin.path, name] };
  }
  function inputEngineVisit(
    node: NodeId,
    expected: TypeRef | undefined,
  ): InputEngine {
    return inputEngineInfer(node, expected).engine;
  }
  function inputEngineInfer(
    node: NodeId,
    expected: TypeRef | undefined,
  ): InputEngineResult {
    const origin = inputEngineOriginOf(node);
    if (origin !== undefined) {
      inputEngineResolver = inputEngineResolver.demand(origin, expected, node);
    }
    const type = inputEngineInferKind(node, expected);
    return { engine: inputEngineSelf, type: type };
  }
  function inputEngineInferKind(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const kind = kindOf(inputEngineTree, node);
    if (kind === SyntaxKind.NameExpr || kind === SyntaxKind.Name) {
      return inputEngineNameType(inputEngineTargets.get(node));
    }
    if (kind === SyntaxKind.ParenExpr) {
      const inner = kidsOf(inputEngineTree, node)[0];
      return inner === undefined
        ? undefined
        : inputEngineInfer(inner, expected).type;
    }
    if (kind === SyntaxKind.FieldExpr) {
      return inputEngineField(node, expected);
    }
    if (kind === SyntaxKind.CallExpr) {
      return inputEngineCall(node, expected);
    }
    if (kind === SyntaxKind.PipeExpr) {
      return inputEnginePipe(node, expected);
    }
    if (kind === SyntaxKind.BinaryExpr) {
      return inputEngineBinary(node, expected);
    }
    if (kind === SyntaxKind.UnaryExpr) {
      return inputEngineUnary(node, expected);
    }
    if (kind === SyntaxKind.OptionFallbackExpr) {
      return inputEngineOptionFallback(node, expected);
    }
    if (kind === SyntaxKind.Block) {
      return inputEngineBlock(node, expected);
    }
    if (kind === SyntaxKind.IfExpr) {
      return inputEngineIfExpr(node, expected);
    }
    if (kind === SyntaxKind.MatchExpr) {
      return inputEngineMatchExpr(node, expected);
    }
    if (kind === SyntaxKind.TryExpr) {
      return inputEngineTryExpr(node, expected);
    }
    if (kind === SyntaxKind.UsingExpr) {
      return inputEngineUsingExpr(node, expected);
    }
    if (kind === SyntaxKind.ArrowExpr) {
      return inputEngineArrow(node, expected);
    }
    if (kind === SyntaxKind.RecordExpr) {
      return inputEngineRecord(node, expected);
    }
    if (kind === SyntaxKind.ListExpr) {
      return inputEngineList(node, expected);
    }
    if (kind === SyntaxKind.LiteralExpr) {
      return inputEngineLiteralType(node);
    }
    if (
      kind === SyntaxKind.Error ||
      kind === SyntaxKind.ArgList ||
      kind === SyntaxKind.PipeStage ||
      kind === SyntaxKind.RecordField ||
      kind === SyntaxKind.ShorthandField ||
      kind === SyntaxKind.SpreadField ||
      kind === SyntaxKind.SpreadElement ||
      kind === SyntaxKind.MatchArm ||
      kind === SyntaxKind.CatchClause ||
      kind === SyntaxKind.Handler ||
      kind === SyntaxKind.FinallyClause ||
      kind === SyntaxKind.ResourceAcquire ||
      kind === SyntaxKind.ResourceUse ||
      kind === SyntaxKind.ResourceRelease
    ) {
      for (const child of kidsOf(inputEngineTree, node)) {
        inputEngineSelf = inputEngineVisit(child, undefined);
      }
      return undefined;
    }
    if (
      kind === SyntaxKind.Token ||
      kind === SyntaxKind.Missing ||
      kind === SyntaxKind.Module ||
      kind === SyntaxKind.ImportDecl ||
      kind === SyntaxKind.TypeDecl ||
      kind === SyntaxKind.RefinementClause ||
      kind === SyntaxKind.ErrorDecl ||
      kind === SyntaxKind.ServiceDecl ||
      kind === SyntaxKind.ServiceMethod ||
      kind === SyntaxKind.ProviderDecl ||
      kind === SyntaxKind.ConstDecl ||
      kind === SyntaxKind.ParamList ||
      kind === SyntaxKind.Param ||
      kind === SyntaxKind.FailsClause ||
      kind === SyntaxKind.WithClause ||
      kind === SyntaxKind.ProvidesClause ||
      kind === SyntaxKind.QualifiedName ||
      kind === SyntaxKind.NamedType ||
      kind === SyntaxKind.EffectType ||
      kind === SyntaxKind.StreamType ||
      kind === SyntaxKind.SinkType ||
      kind === SyntaxKind.SchemaType ||
      kind === SyntaxKind.LayerType ||
      kind === SyntaxKind.TypeArgs ||
      kind === SyntaxKind.LiteralType ||
      kind === SyntaxKind.RecordType ||
      kind === SyntaxKind.FieldType ||
      kind === SyntaxKind.TupleType ||
      kind === SyntaxKind.ArrayType ||
      kind === SyntaxKind.UnionType ||
      kind === SyntaxKind.FunctionType ||
      kind === SyntaxKind.ParenType ||
      kind === SyntaxKind.WildcardPattern ||
      kind === SyntaxKind.LiteralPattern ||
      kind === SyntaxKind.NamePattern ||
      kind === SyntaxKind.CtorPattern ||
      kind === SyntaxKind.RecordPattern ||
      kind === SyntaxKind.PatternField ||
      kind === SyntaxKind.SpreadPattern ||
      kind === SyntaxKind.RecordBinding ||
      kind === SyntaxKind.BindingField ||
      kind === SyntaxKind.ShorthandBinding
    ) {
      return undefined;
    }
    const unreachable: never = kind;
    return unreachable;
  }
  function inputEngineLiteralType(node: NodeId): TypeRef | undefined {
    if (isDurationLiteral(inputEngineTree, node)) {
      return inputEngineTable.named(DURATION_ID);
    }
    const value = literalOf(inputEngineTree, node);
    if (value === undefined) {
      return undefined;
    }
    if (value === null) {
      return inputEngineTable.literal(null);
    }
    if (typeof value === "string") {
      return inputEngineTable.string;
    }
    if (typeof value === "boolean") {
      return inputEngineTable.boolean;
    }
    return literalFitsPrimitive(value, "int")
      ? inputEngineTable.int
      : inputEngineTable.number;
  }
  function inputEngineUnrefined(type: TypeRef): TypeRef {
    let current = type;
    for (const _step of indices(inputEngineTable.size() + 1)) {
      const unfolded = inputEngineTable.unfoldTransparent(current);
      const node = inputEngineTable.node(unfolded);
      if (node.kind !== "named" || !isTypeId(node.id)) {
        return current;
      }
      if (inputEngineTable.predicateOf(node.id) === undefined) {
        return current;
      }
      const base = inputEngineTable.identityBaseOf(node.id);
      if (base === undefined) {
        return current;
      }
      current = base;
    }
    return current;
  }
  function inputEngineIsUnit(
    type: TypeRef | undefined,
    unit: TypeId,
  ): boolean {
    if (!inputEngineResolver.isConcrete(type)) {
      return false;
    }
    const node = inputEngineTable.node(
      inputEngineTable.unfoldTransparent(type),
    );
    return node.kind === "named" && node.id === unit;
  }
  function inputEngineIsIntegral(type: TypeRef | undefined): boolean {
    if (
      !inputEngineResolver.isConcrete(type) ||
      inputEngineIsUnit(type, DURATION_ID) ||
      inputEngineIsUnit(type, INSTANT_ID)
    ) {
      return false;
    }
    return inputEngineTable.isAssignableIn(
      inputEngineBenv.env.module,
      type,
      inputEngineTable.int,
    );
  }
  function inputEngineKnownType(node: NodeId): TypeRef | undefined {
    const inner = unparen(inputEngineTree, node);
    const kind = kindOf(inputEngineTree, inner);
    if (kind === SyntaxKind.LiteralExpr) {
      return inputEngineLiteralType(inner);
    }
    if (kind === SyntaxKind.NameExpr || kind === SyntaxKind.Name) {
      const named = inputEngineNameType(inputEngineTargets.get(inner));
      if (inputEngineResolver.isConcrete(named)) {
        return named;
      }
      const origin = inputEngineOriginOf(inner);
      return origin === undefined
        ? undefined
        : inputEngineResolver.knownType(origin);
    }
    if (kind === SyntaxKind.FieldExpr) {
      const parts = memberAccessParts(inputEngineTree, inner);
      const name = parts.member === undefined
        ? undefined
        : nameTextOf(inputEngineTree, parts.member);
      if (parts.base !== undefined && name !== undefined) {
        const fromBase = inputEngineResolver.fieldType(
          inputEngineKnownType(parts.base),
          name,
        );
        if (inputEngineResolver.isConcrete(fromBase)) {
          return fromBase;
        }
      }
      const origin = inputEngineOriginOf(inner);
      return origin === undefined
        ? undefined
        : inputEngineResolver.knownType(origin);
    }
    if (kind === SyntaxKind.CallExpr) {
      const callee = kidsOf(inputEngineTree, inner)[0];
      if (callee === undefined) {
        return undefined;
      }
      const target = inputEngineTargets.get(callee);
      if (target?.kind === "type" || target?.kind === "error") {
        return inputEngineTable.named(target.id);
      }
      const calleeType = target === undefined
        ? inputEngineKnownType(callee)
        : inputEngineNameType(target);
      return inputEngineCallableEvidence(callee, calleeType)?.result;
    }
    if (kind === SyntaxKind.PipeExpr) {
      const stage = pipeParts(inputEngineTree, inner).stage;
      const callee = stage === undefined
        ? undefined
        : stageParts(inputEngineTree, stage).callee;
      const target = callee === undefined
        ? undefined
        : inputEngineTargets.get(callee);
      if (target?.kind === "type" || target?.kind === "error") {
        return inputEngineTable.named(target.id);
      }
      return callee === undefined
        ? undefined
        : inputEngineCallableEvidence(callee, inputEngineNameType(target))
          ?.result;
    }
    if (kind === SyntaxKind.BinaryExpr) {
      const operator = operatorOf(inputEngineTree, inner);
      if (!isArithmeticOperator(operator)) {
        return undefined;
      }
      const operands = kidsOf(inputEngineTree, inner);
      return operands[0] === undefined || operands[1] === undefined
        ? undefined
        : inputEngineArithmeticResult(
          operator,
          inputEngineKnownType(operands[0]),
          inputEngineKnownType(operands[1]),
        );
    }
    return undefined;
  }
  function inputEngineNameType(
    target: Target | undefined,
  ): TypeRef | undefined {
    if (target?.kind === "local") {
      return inputEngineLocalTypes.get(target.id);
    }
    if (target?.kind === "value" || target?.kind === "provider") {
      return inputEngineBenv.values(target.id);
    }
    if (target?.kind === "cap") {
      return inputEngineBenv.methodType(target.id);
    }
    return undefined;
  }
  function inputEngineEvidenceOf(node: NodeId): ExpressionEvidence | undefined {
    const recorded = inputEngineExpressionEvidence.get(node);
    if (recorded !== undefined) {
      return recorded;
    }
    const bare = unparen(inputEngineTree, node);
    if (bare !== node) {
      return inputEngineEvidenceOf(bare);
    }
    const kind = kindOf(inputEngineTree, node);
    if (
      kind === SyntaxKind.NameExpr || kind === SyntaxKind.Name ||
      kind === SyntaxKind.QualifiedName
    ) {
      const target = inputEngineTargets.get(node);
      return target?.kind === "local"
        ? inputEngineLocalEvidence.get(target.id)
        : undefined;
    }
    if (kind !== SyntaxKind.FieldExpr) {
      return undefined;
    }
    const parts = memberAccessParts(inputEngineTree, node);
    const base = parts.base;
    const member = parts.member;
    const name = member === undefined
      ? undefined
      : nameTextOf(inputEngineTree, member);
    const evidence = base === undefined
      ? undefined
      : inputEngineEvidenceOf(base);
    return evidence?.kind === "record" && name !== undefined
      ? evidence.fields.get(name)
      : undefined;
  }
  function inputEngineCallableEvidence(
    node: NodeId,
    type: TypeRef | undefined,
  ): CallableEvidence | undefined {
    const evidence = inputEngineResolver.callableEvidence(type) ??
      inputEngineEvidenceOf(node);
    return evidence?.kind === "callable" ? evidence : undefined;
  }
  function inputEngineField(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const parts = memberAccessParts(inputEngineTree, node);
    const base = parts.base;
    const member = parts.member;
    const name = member === undefined
      ? undefined
      : nameTextOf(inputEngineTree, member);
    if (base === undefined || name === undefined) {
      return expected;
    }
    const baseType = inputEngineInfer(base, undefined).type;
    return inputEngineResolver.fieldType(baseType, name) ?? expected;
  }
  function inputEngineExpectedArgument(
    fn: CallableEvidence,
    index: number,
  ): TypeRef | undefined {
    return fn.checked !== undefined && fn.checked[index]
      ? inputEngineTable.unknown
      : fn.parameters[index];
  }
  function inputEngineConstructorInput(
    id: Extract<Target, {
      kind: "type";
    }>["id"],
    argument: NodeId,
  ): TypeRef | undefined {
    const record = inputEngineTable.taggedRecordOf(id);
    return record === undefined &&
        inputEngineTable.predicateOf(id) !== undefined &&
        inputEngineOriginOf(argument) !== undefined
      ? inputEngineTable.named(id)
      : record ?? inputEngineTable.identityBaseOf(id);
  }
  function inputEngineVisitArguments(
    args: readonly NodeId[],
    expectedAt: (index: number, argument: NodeId) => TypeRef | undefined,
  ): InputEngine {
    for (const index of args.keys()) {
      const argument = args[index];
      if (argument === undefined) {
        continue;
      }
      inputEngineSelf = inputEngineVisit(argument, expectedAt(index, argument));
    }
    return inputEngineSelf;
  }
  /** Applies the callee to its arguments. A pipe puts its left side first. */
  function inputEngineApply(
    callee: NodeId | undefined,
    target: Target | undefined,
    calleeType: TypeRef | undefined,
    args: readonly NodeId[],
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    if (target?.kind === "type") {
      inputEngineSelf = inputEngineVisitArguments(
        args,
        (index, argument) =>
          index === 0
            ? inputEngineConstructorInput(target.id, argument)
            : undefined,
      );
      return inputEngineTable.named(target.id);
    }
    if (target?.kind === "error") {
      const type = inputEngineTable.errorRecordOf(target.id);
      inputEngineSelf = inputEngineVisitArguments(
        args,
        (index) => index === 0 ? type : undefined,
      );
      return inputEngineTable.named(target.id);
    }
    if (optionConstructorOf(target) === "some") {
      const element = inputEngineTable.optionElementOf(expected);
      const inferred = args[0] === undefined
        ? undefined
        : inputEngineInfer(args[0], element).type;
      inputEngineSelf = inputEngineVisitArguments(
        args.slice(1),
        () => undefined,
      );
      return inputEngineTable.option(
        element ?? inferred ?? inputEngineTable.unknown,
      );
    }
    const fn = callee === undefined
      ? undefined
      : inputEngineCallableEvidence(callee, calleeType);
    if (fn !== undefined) {
      inputEngineSelf = inputEngineVisitArguments(
        args,
        (index) => inputEngineExpectedArgument(fn, index),
      );
      return fn.result;
    }
    const origin = callee === undefined
      ? undefined
      : inputEngineOriginOf(callee);
    if (callee !== undefined && origin !== undefined) {
      inputEngineResolver = inputEngineResolver.defer(
        origin,
        callee,
        (evidence) => {
          inputEngineSelf = inputEngineVisitArguments(
            args,
            (index) => inputEngineExpectedArgument(evidence, index),
          );
          return true;
        },
      );
    }
    inputEngineSelf = inputEngineVisitArguments(args, () => undefined);
    return undefined;
  }
  function inputEngineCall(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const callee = kidsOf(inputEngineTree, node)[0];
    if (callee === undefined) {
      return undefined;
    }
    const target = inputEngineTargets.get(callee);
    const calleeType = target === undefined
      ? inputEngineInfer(callee, undefined).type
      : inputEngineNameType(target);
    return inputEngineApply(
      callee,
      target,
      calleeType,
      argNodes(inputEngineTree, node),
      expected,
    );
  }
  function inputEnginePipe(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const pipe = pipeParts(inputEngineTree, node);
    const left = pipe.left;
    const stage = pipe.stage;
    if (left === undefined || stage === undefined) {
      return undefined;
    }
    const stageNode = stageParts(inputEngineTree, stage);
    const callee = stageNode.callee;
    const target = callee === undefined
      ? undefined
      : inputEngineTargets.get(callee);
    return inputEngineApply(
      callee,
      target,
      inputEngineNameType(target),
      [left, ...stageNode.args],
      expected,
    );
  }
  function inputEngineArithmeticPlan(
    operator: ArithmeticOperator,
    expected: TypeRef | undefined,
    leftType: TypeRef | undefined,
    rightType: TypeRef | undefined,
  ): {
    readonly left: TypeRef | undefined;
    readonly right: TypeRef | undefined;
  } {
    const concrete = inputEngineResolver.isConcrete(expected)
      ? inputEngineUnrefined(expected)
      : undefined;
    const duration = inputEngineTable.named(DURATION_ID);
    const instant = inputEngineTable.named(INSTANT_ID);
    const leftInstant = inputEngineIsUnit(leftType, INSTANT_ID);
    const rightInstant = inputEngineIsUnit(rightType, INSTANT_ID);
    const expInstant = inputEngineIsUnit(concrete, INSTANT_ID);
    const leftDuration = inputEngineIsUnit(leftType, DURATION_ID);
    const rightDuration = inputEngineIsUnit(rightType, DURATION_ID);
    const expDuration = inputEngineIsUnit(concrete, DURATION_ID);
    if (leftInstant || rightInstant || expInstant) {
      if (operator === "+") {
        if (leftInstant || rightDuration) {
          return { left: instant, right: duration };
        }
        if (rightInstant || leftDuration) {
          return { left: duration, right: instant };
        }
        return { left: undefined, right: undefined };
      }
      if (operator === "-") {
        if (expInstant) {
          return { left: instant, right: duration };
        }
        if (expDuration || rightInstant) {
          return { left: instant, right: instant };
        }
        if (leftInstant && rightDuration) {
          return { left: instant, right: duration };
        }
        return { left: undefined, right: undefined };
      }
      return { left: undefined, right: undefined };
    }
    if (leftDuration || rightDuration || expDuration) {
      if (operator === "+") {
        return expDuration
          ? { left: duration, right: duration }
          : { left: undefined, right: undefined };
      }
      if (operator === "-") {
        return expDuration && (leftDuration || rightDuration)
          ? { left: duration, right: duration }
          : { left: undefined, right: undefined };
      }
      if (operator === "*") {
        if (!expDuration) {
          return { left: undefined, right: undefined };
        }
        if (leftDuration) {
          return { left: duration, right: inputEngineTable.int };
        }
        if (rightDuration) {
          return { left: inputEngineTable.int, right: duration };
        }
        if (inputEngineIsIntegral(leftType)) {
          return { left: undefined, right: duration };
        }
        if (inputEngineIsIntegral(rightType)) {
          return { left: duration, right: undefined };
        }
        return { left: undefined, right: undefined };
      }
      if (operator === "/") {
        return expDuration
          ? { left: duration, right: inputEngineTable.int }
          : { left: undefined, right: undefined };
      }
      return { left: undefined, right: undefined };
    }
    return { left: concrete, right: concrete };
  }
  function inputEngineArithmeticResult(
    operator: ArithmeticOperator,
    leftType: TypeRef | undefined,
    rightType: TypeRef | undefined,
  ): TypeRef | undefined {
    const duration = inputEngineTable.named(DURATION_ID);
    const instant = inputEngineTable.named(INSTANT_ID);
    const leftInstant = inputEngineIsUnit(leftType, INSTANT_ID);
    const rightInstant = inputEngineIsUnit(rightType, INSTANT_ID);
    const leftDuration = inputEngineIsUnit(leftType, DURATION_ID);
    const rightDuration = inputEngineIsUnit(rightType, DURATION_ID);
    if (leftInstant || rightInstant) {
      if (operator === "-" && leftInstant && rightInstant) {
        return duration;
      }
      if (
        (operator === "+" &&
          ((leftInstant && rightDuration) || (leftDuration && rightInstant))) ||
        (operator === "-" && leftInstant && rightDuration)
      ) {
        return instant;
      }
      return undefined;
    }
    if (leftDuration || rightDuration) {
      if (
        (operator === "+" || operator === "-") && leftDuration && rightDuration
      ) {
        return duration;
      }
      if (
        operator === "*" &&
        ((leftDuration && inputEngineIsIntegral(rightType)) ||
          (inputEngineIsIntegral(leftType) && rightDuration))
      ) {
        return duration;
      }
      if (
        operator === "/" && leftDuration && inputEngineIsIntegral(rightType)
      ) {
        return duration;
      }
      return undefined;
    }
    return undefined;
  }
  function inputEngineBinary(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const operands = kidsOf(inputEngineTree, node);
    const operator = operatorOf(inputEngineTree, node);
    if (!isArithmeticOperator(operator)) {
      for (const operand of operands) {
        inputEngineSelf = inputEngineVisit(operand, undefined);
      }
      return inputEngineTable.boolean;
    }
    const left = operands[0];
    const right = operands[1];
    if (left === undefined || right === undefined) {
      if (left !== undefined) {
        inputEngineSelf = inputEngineVisit(left, undefined);
      }
      return expected;
    }
    const leftKnown = inputEngineKnownType(left);
    const rightKnown = inputEngineKnownType(right);
    const initial = inputEngineArithmeticPlan(
      operator,
      expected,
      leftKnown,
      rightKnown,
    );
    const leftInferred = inputEngineInfer(left, initial.left).type ?? leftKnown;
    const refined = initial.right === undefined && leftInferred !== leftKnown
      ? inputEngineArithmeticPlan(operator, expected, leftInferred, rightKnown)
      : initial;
    const rightInferred = inputEngineInfer(right, refined.right).type ??
      rightKnown;
    return expected ??
      inputEngineArithmeticResult(operator, leftInferred, rightInferred);
  }
  function inputEngineUnary(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const operator = unaryOperatorOf(inputEngineTree, node)?.operator;
    let contextual: TypeRef | undefined;
    if (operator === "-" && inputEngineResolver.isConcrete(expected)) {
      const base = inputEngineUnrefined(expected);
      if (
        !inputEngineIsUnit(base, DURATION_ID) &&
        !inputEngineIsUnit(base, INSTANT_ID)
      ) {
        contextual = base;
      }
    }
    for (const operand of kidsOf(inputEngineTree, node)) {
      inputEngineSelf = inputEngineVisit(operand, contextual);
    }
    if (operator === "!") {
      return inputEngineTable.boolean;
    }
    return contextual ?? expected;
  }
  function inputEngineOptionFallback(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const operands = kidsOf(inputEngineTree, node);
    const left = operands[0];
    const right = operands[1];
    const leftType = left === undefined
      ? undefined
      : inputEngineInfer(left, undefined).type;
    let element: TypeRef | undefined;
    if (inputEngineResolver.isConcrete(leftType)) {
      const domain = domainOf(inputEngineTable, leftType);
      if (domain.kind === "option") {
        element = domain.element;
      } else if (domain.kind === "nullable") {
        element = domain.rest;
      }
    }
    const fallbackExpected = expected ??
      (inputEngineResolver.isConcrete(element) ? element : undefined);
    const rightType = right === undefined
      ? undefined
      : inputEngineInfer(right, fallbackExpected).type;
    return expected ?? element ?? rightType;
  }
  function inputEngineBlock(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const items = kidsOf(inputEngineTree, node);
    let type: TypeRef | undefined;
    for (const index of items.keys()) {
      const item = items[index];
      if (item === undefined) {
        continue;
      }
      if (kindOf(inputEngineTree, item) === SyntaxKind.ConstDecl) {
        inputEngineSelf = inputEngineBinding(item);
        continue;
      }
      type = inputEngineInfer(
        item,
        index === items.length - 1 ? expected : undefined,
      ).type;
    }
    return type;
  }
  function inputEngineBinding(node: NodeId): InputEngine {
    const parts = kidsOf(inputEngineTree, node);
    const recordNode = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.RecordBinding
    );
    if (recordNode !== undefined) {
      return inputEngineRecordBinding(node, recordNode, parts);
    }
    const nameNode = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.Name
    );
    const typeNode = parts.find((part) =>
      isTypeKind(kindOf(inputEngineTree, part))
    );
    const init = initOf(inputEngineTree, node, nameNode);
    const target = nameNode === undefined
      ? undefined
      : inputEngineTargets.get(nameNode);
    const id = target?.kind === "local" ? target.id : undefined;
    const annotation = typeNode === undefined
      ? undefined
      : inputEngineLowerer.lower(typeNode).ref;
    const inferred = init === undefined
      ? undefined
      : inputEngineInfer(init, annotation).type;
    const type = annotation ?? inferred;
    if (id === undefined) {
      return inputEngineSelf;
    }
    if (type !== undefined) {
      inputEngineLocalTypes = inputEngineLocalTypes.set(id, type);
    }
    const evidence = inputEngineResolver.callableEvidence(annotation) ??
      (init === undefined ? undefined : inputEngineEvidenceOf(init));
    if (evidence !== undefined) {
      inputEngineLocalEvidence = inputEngineLocalEvidence.set(id, evidence);
    }
    if (init !== undefined) {
      const origin = inputEngineOriginOf(init);
      if (origin !== undefined) {
        inputEngineResolver = inputEngineResolver.setOrigin(id, origin);
      }
    }
    return inputEngineSelf;
  }
  function inputEngineRecordBinding(
    node: NodeId,
    recordNode: NodeId,
    parts: readonly NodeId[],
  ): InputEngine {
    const typeNode = parts.find((part) =>
      isTypeKind(kindOf(inputEngineTree, part))
    );
    const init = initOf(inputEngineTree, node, recordNode);
    const annotation = typeNode === undefined
      ? undefined
      : inputEngineLowerer.lower(typeNode).ref;
    const inferred = init === undefined
      ? undefined
      : inputEngineInfer(init, annotation).type;
    const type = annotation ?? inferred;
    const initOrigin = init === undefined
      ? undefined
      : inputEngineOriginOf(init);
    const initEvidence = init === undefined
      ? undefined
      : inputEngineEvidenceOf(init);
    for (const field of kidsOf(inputEngineTree, recordNode)) {
      const fieldKind = kindOf(inputEngineTree, field);
      if (
        fieldKind !== SyntaxKind.ShorthandBinding &&
        fieldKind !== SyntaxKind.BindingField
      ) {
        continue;
      }
      const names = kidsOf(inputEngineTree, field).filter((part) =>
        kindOf(inputEngineTree, part) === SyntaxKind.Name
      );
      const labelNode = names[0];
      const localNode = names.at(-1);
      const label = labelNode === undefined
        ? undefined
        : nameTextOf(inputEngineTree, labelNode);
      if (label === undefined || labelNode === undefined) {
        continue;
      }
      const fieldOrigin = initOrigin === undefined
        ? undefined
        : { root: initOrigin.root, path: [...initOrigin.path, label] };
      if (fieldOrigin !== undefined) {
        inputEngineResolver = inputEngineResolver.demand(
          fieldOrigin,
          undefined,
          labelNode,
        );
      }
      const target = localNode === undefined
        ? undefined
        : inputEngineTargets.get(localNode);
      const id = target?.kind === "local" ? target.id : undefined;
      if (id === undefined) {
        continue;
      }
      const fieldType = inputEngineResolver.fieldType(type, label);
      if (fieldType !== undefined) {
        inputEngineLocalTypes = inputEngineLocalTypes.set(id, fieldType);
      }
      const fieldEvidence = inputEngineResolver.callableEvidence(fieldType) ??
        (initEvidence?.kind === "record"
          ? initEvidence.fields.get(label)
          : undefined);
      if (fieldEvidence !== undefined) {
        inputEngineLocalEvidence = inputEngineLocalEvidence.set(
          id,
          fieldEvidence,
        );
      }
      if (fieldOrigin !== undefined) {
        inputEngineResolver = inputEngineResolver.setOrigin(id, fieldOrigin);
      }
    }
    return inputEngineSelf;
  }
  function inputEngineIfExpr(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const parts = kidsOf(inputEngineTree, node);
    if (parts[0] !== undefined) {
      inputEngineSelf = inputEngineVisit(parts[0], inputEngineTable.boolean);
    }
    let type: TypeRef | undefined;
    for (const branch of parts.slice(1)) {
      type = inputEngineInfer(branch, expected).type ?? type;
    }
    return expected ?? type;
  }
  function inputEngineMatchExpr(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const parts = kidsOf(inputEngineTree, node);
    const subject = parts.find((part) =>
      kindOf(inputEngineTree, part) !== SyntaxKind.MatchArm
    );
    if (subject !== undefined) {
      inputEngineSelf = inputEngineVisit(subject, undefined);
    }
    let type: TypeRef | undefined;
    for (
      const arm of parts.filter((part) =>
        kindOf(inputEngineTree, part) === SyntaxKind.MatchArm
      )
    ) {
      const body = kidsOf(inputEngineTree, arm).at(-1);
      if (body !== undefined) {
        type = inputEngineInfer(body, expected).type ?? type;
      }
    }
    return expected ?? type;
  }
  function inputEngineTryExpr(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const parts = kidsOf(inputEngineTree, node);
    const bodyNode = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.Block
    );
    const catchNode = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.CatchClause
    );
    const finallyNode = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.FinallyClause
    );
    let type = bodyNode === undefined
      ? undefined
      : inputEngineInfer(bodyNode, expected).type;
    if (catchNode !== undefined) {
      for (
        const handler of kidsOf(inputEngineTree, catchNode).filter((part) =>
          kindOf(inputEngineTree, part) === SyntaxKind.Handler
        )
      ) {
        const handlerParts = kidsOf(inputEngineTree, handler);
        const nameNodes = handlerParts.filter((part) =>
          kindOf(inputEngineTree, part) === SyntaxKind.Name
        );
        const errorNode = nameNodes[0];
        const bindingNode = nameNodes[1];
        const handlerBody = handlerParts
          .filter((part) => kindOf(inputEngineTree, part) !== SyntaxKind.Name)
          .pop();
        const isDefect = errorNode !== undefined &&
          inputEngineBenv.env.defectArms.has(errorNode);
        const errorTarget = errorNode === undefined || isDefect
          ? undefined
          : inputEngineTargets.get(errorNode);
        const bindingTarget = bindingNode === undefined
          ? undefined
          : inputEngineTargets.get(bindingNode);
        if (bindingTarget?.kind === "local") {
          let bindingType: TypeRef | undefined;
          if (isDefect) {
            bindingType = inputEngineTable.record([
              {
                name: "message",
                type: inputEngineTable.string,
                optional: false,
              },
            ]);
          } else if (errorTarget?.kind === "error") {
            bindingType = inputEngineTable.named(errorTarget.id);
          }
          if (bindingType !== undefined) {
            inputEngineLocalTypes = inputEngineLocalTypes.set(
              bindingTarget.id,
              bindingType,
            );
          }
        }
        if (handlerBody !== undefined) {
          type = inputEngineInfer(handlerBody, expected).type ?? type;
        }
      }
    }
    if (finallyNode !== undefined) {
      for (const child of kidsOf(inputEngineTree, finallyNode)) {
        if (kindOf(inputEngineTree, child) === SyntaxKind.Name) {
          continue;
        }
        inputEngineSelf = inputEngineVisit(child, undefined);
      }
    }
    return expected ?? type;
  }
  function inputEngineUsingExpr(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const parts = kidsOf(inputEngineTree, node);
    const nameNode = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.Name
    );
    const acquire = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.ResourceAcquire
    );
    const use = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.ResourceUse
    );
    const release = parts.find((part) =>
      kindOf(inputEngineTree, part) === SyntaxKind.ResourceRelease
    );
    let resourceType: TypeRef | undefined;
    let resourceEvidence: ExpressionEvidence | undefined;
    if (acquire !== undefined) {
      for (const child of kidsOf(inputEngineTree, acquire)) {
        resourceType = inputEngineInfer(child, undefined).type ?? resourceType;
        resourceEvidence = inputEngineEvidenceOf(child) ?? resourceEvidence;
      }
    }
    const target = nameNode === undefined
      ? undefined
      : inputEngineTargets.get(nameNode);
    if (target?.kind === "local") {
      if (resourceType !== undefined) {
        inputEngineLocalTypes = inputEngineLocalTypes.set(
          target.id,
          resourceType,
        );
      }
      if (resourceEvidence !== undefined) {
        inputEngineLocalEvidence = inputEngineLocalEvidence.set(
          target.id,
          resourceEvidence,
        );
      }
    }
    let resultType: TypeRef | undefined;
    if (use !== undefined) {
      for (const child of kidsOf(inputEngineTree, use)) {
        resultType = inputEngineInfer(child, expected).type ?? resultType;
      }
    }
    if (release !== undefined) {
      for (const child of kidsOf(inputEngineTree, release)) {
        if (kindOf(inputEngineTree, child) === SyntaxKind.Name) {
          continue;
        }
        inputEngineSelf = inputEngineVisit(child, undefined);
      }
    }
    return expected ?? resultType;
  }
  function inputEngineArrow(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const fn = inputEngineResolver.callableEvidence(expected);
    const header = functionParts(inputEngineTree, node);
    const params = paramNodes(inputEngineTree, header.paramList);
    const parameterEvidence: (TypeRef | undefined)[] = [];
    for (const index of params.keys()) {
      const param = params[index];
      if (param === undefined) {
        continue;
      }
      const parts = paramParts(inputEngineTree, param);
      const nameNode = parts.name;
      const typeNode = parts.type;
      const target = nameNode === undefined
        ? undefined
        : inputEngineTargets.get(nameNode);
      const id = target?.kind === "local" ? target.id : undefined;
      const type = typeNode === undefined
        ? fn?.parameters[index] ?? inputEngineTable.unknown
        : inputEngineLowerer.lower(typeNode).ref;
      parameterEvidence[parameterEvidence.length] = typeNode === undefined
        ? fn?.parameters[index]
        : type;
      if (id !== undefined) {
        inputEngineLocalTypes = inputEngineLocalTypes.set(id, type);
      }
    }
    const resultNode = header.result;
    const result = resultNode === undefined
      ? fn?.result
      : inputEngineLowerer.lower(resultNode).ref;
    inputEngineExpressionEvidence = inputEngineExpressionEvidence.set(node, {
      kind: "callable",
      parameters: parameterEvidence,
      result: result,
      checked: fn?.checked,
    });
    const body = arrowBody(inputEngineTree, node);
    if (body !== undefined) {
      inputEngineSelf = inputEngineVisit(body, result);
    }
    return expected;
  }
  function inputEngineRecord(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    let targetFields = inputEngineResolver.recordFields(expected);
    let baseType: TypeRef | undefined;
    let evidence = emptyMap<string, ExpressionEvidence>();
    const fields = kidsOf(inputEngineTree, node);
    for (const index of fields.keys()) {
      const field = fields[index];
      if (field === undefined) {
        continue;
      }
      if (kindOf(inputEngineTree, field) === SyntaxKind.SpreadField) {
        const spreadNode = kidsOf(inputEngineTree, field)[0];
        if (spreadNode !== undefined) {
          const spreadExpected = index === 0 && targetFields !== undefined
            ? expected
            : undefined;
          const inferredBase = inputEngineInfer(spreadNode, spreadExpected)
            .type;
          if (index === 0) {
            baseType = inferredBase;
            if (targetFields === undefined) {
              targetFields = inputEngineResolver.recordFields(inferredBase);
            }
            const baseEvidence = inputEngineEvidenceOf(spreadNode);
            if (baseEvidence?.kind === "record") {
              for (const entry of baseEvidence.fields) {
                evidence = evidence.set(entry[0], entry[1]);
              }
            }
          }
        }
        continue;
      }
      const pieces = kidsOf(inputEngineTree, field);
      const labelNode = pieces.find((piece) =>
        kindOf(inputEngineTree, piece) === SyntaxKind.Name
      );
      const label = labelNode === undefined
        ? undefined
        : nameTextOf(inputEngineTree, labelNode);
      const value = pieces.at(-1);
      if (value === undefined) {
        continue;
      }
      const fieldType = label !== undefined
        ? targetFields?.find((entry) => entry.name === label)?.type
        : undefined;
      const valueType = inputEngineInfer(value, fieldType).type;
      const fieldEvidence =
        inputEngineResolver.callableEvidence(fieldType ?? valueType) ??
          inputEngineEvidenceOf(value);
      if (label !== undefined) {
        if (fieldEvidence !== undefined) {
          evidence = evidence.set(label, fieldEvidence);
        } else {
          evidence = deleteMapEntry(evidence, label).map;
        }
      }
    }
    if (evidence.size > 0) {
      inputEngineExpressionEvidence = inputEngineExpressionEvidence.set(node, {
        kind: "record",
        fields: evidence,
      });
    }
    return expected ?? baseType;
  }
  function inputEngineList(
    node: NodeId,
    expected: TypeRef | undefined,
  ): TypeRef | undefined {
    const target = inputEngineResolver.isConcrete(expected)
      ? inputEngineTable.node(inputEngineTable.unfold(expected))
      : undefined;
    let spreadExpected: TypeRef | undefined;
    if (expected !== undefined && target?.kind === "array") {
      const unrefined = inputEngineUnrefined(expected);
      const sealed = inputEngineTable.sealedRootOf(unrefined);
      const foreignSealed = sealed !== undefined &&
        !inputEngineTable.ownsSealed(inputEngineBenv.env.module, sealed);
      spreadExpected = foreignSealed ||
          inputEngineTable.node(inputEngineTable.unfold(unrefined)).kind !==
            "array"
        ? inputEngineTable.array(target.element)
        : unrefined;
    }
    const elements = kidsOf(inputEngineTree, node);
    for (const index of elements.keys()) {
      const element = elements[index];
      if (element === undefined) {
        continue;
      }
      if (kindOf(inputEngineTree, element) === SyntaxKind.SpreadElement) {
        const spreadNode = kidsOf(inputEngineTree, element)[0];
        if (spreadNode !== undefined) {
          inputEngineSelf = inputEngineVisit(spreadNode, spreadExpected);
        }
        continue;
      }
      let elementType: TypeRef | undefined;
      if (target?.kind === "array") {
        elementType = target.element;
      } else if (target?.kind === "tuple") {
        elementType = target.elements[index];
      }
      inputEngineSelf = inputEngineVisit(element, elementType);
    }
    return expected;
  }
  inputEngineSelf = { finish: inputEngineFinish, visit: inputEngineVisit };
  return inputEngineSelf;
}
/** Returns a signature copy with finalized inferred parameter contracts. */
export function withInferredInputs(
  signature: FunctionSignature,
  inference: InputInference,
  table: TypeTable,
): FunctionSignature {
  return {
    ...signature,
    parameters: signature.parameters.map(
      (parameter, index): ParameterSignature => {
        const ref = inference.types[index] ?? parameter.type.ref;
        return parameter.inferred && parameter.type.ref !== ref
          ? { ...parameter, type: { ref: ref, ir: typeToIr(table, ref) } }
          : parameter;
      },
    ),
  };
}
