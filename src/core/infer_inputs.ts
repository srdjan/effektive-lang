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
  type Evidence,
  InputContractResolver,
  NO_EVIDENCE,
  type Origin,
  typeEvidence,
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
type UnitClass = "instant" | "duration";
type RuleClass = UnitClass | "integral";
type OperandClass = RuleClass | "other" | "unknown";
type ArithmeticRule = {
  readonly operator: ArithmeticOperator;
  readonly left: RuleClass;
  readonly right: RuleClass;
  readonly result: UnitClass;
};
type ArithmeticPlan = {
  readonly left: Evidence;
  readonly right: Evidence;
};
/** The arithmetic mixes that involve an Instant or a Duration and give one. */
const ARITHMETIC_RULES: readonly ArithmeticRule[] = [
  { operator: "+", left: "instant", right: "duration", result: "instant" },
  { operator: "+", left: "duration", right: "instant", result: "instant" },
  { operator: "-", left: "instant", right: "duration", result: "instant" },
  { operator: "-", left: "instant", right: "instant", result: "duration" },
  { operator: "+", left: "duration", right: "duration", result: "duration" },
  { operator: "-", left: "duration", right: "duration", result: "duration" },
  { operator: "*", left: "duration", right: "integral", result: "duration" },
  { operator: "*", left: "integral", right: "duration", result: "duration" },
  { operator: "/", left: "duration", right: "integral", result: "duration" },
];
const NO_DEMAND: ArithmeticPlan = { left: NO_EVIDENCE, right: NO_EVIDENCE };
/** The first evidence unless it is none, else the second. */
function evidenceOr(first: Evidence, second: Evidence): Evidence {
  return first.kind === "none" ? second : first;
}
/** The type of known or unknown evidence, and undefined for none. */
function evidenceRef(evidence: Evidence): TypeRef | undefined {
  return evidence.kind === "none" ? undefined : evidence.type;
}
const UNIT_IDS: Readonly<Record<UnitClass, TypeId>> = {
  instant: INSTANT_ID,
  duration: DURATION_ID,
};
function isUnitClass(operandClass: OperandClass): boolean {
  return operandClass === "instant" || operandClass === "duration";
}
function ruleAdmits(ruleClass: RuleClass, known: OperandClass): boolean {
  return known === "unknown" || known === "other" || known === ruleClass;
}
function admittedRules(
  rules: readonly ArithmeticRule[],
  left: OperandClass,
  right: OperandClass,
): readonly ArithmeticRule[] {
  return rules.filter((rule) =>
    ruleAdmits(rule.left, left) && ruleAdmits(rule.right, right)
  );
}
function commonClass(classes: readonly RuleClass[]): RuleClass | undefined {
  const first = classes[0];
  return classes.every((operandClass) => operandClass === first)
    ? first
    : undefined;
}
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
    engine = engine.visit(bodyNode, typeEvidence(benv.env.table, result));
  }
  return engine.finish();
}
type InputEngine = {
  readonly finish: () => InputInference;
  readonly visit: (node: NodeId, expected: Evidence) => InputEngine;
};
type InputEngineResult = {
  readonly engine: InputEngine;
  readonly type: Evidence;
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
  function inputEngineTyped(type: TypeRef | undefined): Evidence {
    return typeEvidence(inputEngineTable, type);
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
  function inputEngineVisit(node: NodeId, expected: Evidence): InputEngine {
    return inputEngineInfer(node, expected).engine;
  }
  function inputEngineInfer(
    node: NodeId,
    expected: Evidence,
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
    expected: Evidence,
  ): Evidence {
    const kind = kindOf(inputEngineTree, node);
    switch (kind) {
      case SyntaxKind.NameExpr:
      case SyntaxKind.Name:
        return inputEngineNameType(inputEngineTargets.get(node));
      case SyntaxKind.ParenExpr: {
        const inner = kidsOf(inputEngineTree, node)[0];
        return inner === undefined
          ? NO_EVIDENCE
          : inputEngineInfer(inner, expected).type;
      }
      case SyntaxKind.FieldExpr:
        return inputEngineField(node, expected);
      case SyntaxKind.CallExpr:
        return inputEngineCall(node, expected);
      case SyntaxKind.PipeExpr:
        return inputEnginePipe(node, expected);
      case SyntaxKind.BinaryExpr:
        return inputEngineBinary(node, expected);
      case SyntaxKind.UnaryExpr:
        return inputEngineUnary(node, expected);
      case SyntaxKind.OptionFallbackExpr:
        return inputEngineOptionFallback(node, expected);
      case SyntaxKind.Block:
        return inputEngineBlock(node, expected);
      case SyntaxKind.IfExpr:
        return inputEngineIfExpr(node, expected);
      case SyntaxKind.MatchExpr:
        return inputEngineMatchExpr(node, expected);
      case SyntaxKind.TryExpr:
        return inputEngineTryExpr(node, expected);
      case SyntaxKind.UsingExpr:
        return inputEngineUsingExpr(node, expected);
      case SyntaxKind.ArrowExpr:
        return inputEngineArrow(node, expected);
      case SyntaxKind.RecordExpr:
        return inputEngineRecord(node, expected);
      case SyntaxKind.ListExpr:
        return inputEngineList(node, expected);
      case SyntaxKind.LiteralExpr:
        return inputEngineLiteralType(node);
      case SyntaxKind.Error:
      case SyntaxKind.ArgList:
      case SyntaxKind.PipeStage:
      case SyntaxKind.RecordField:
      case SyntaxKind.ShorthandField:
      case SyntaxKind.SpreadField:
      case SyntaxKind.SpreadElement:
      case SyntaxKind.MatchArm:
      case SyntaxKind.CatchClause:
      case SyntaxKind.Handler:
      case SyntaxKind.FinallyClause:
      case SyntaxKind.ResourceAcquire:
      case SyntaxKind.ResourceUse:
      case SyntaxKind.ResourceRelease: {
        for (const child of kidsOf(inputEngineTree, node)) {
          inputEngineSelf = inputEngineVisit(child, NO_EVIDENCE);
        }
        return NO_EVIDENCE;
      }
      case SyntaxKind.Token:
      case SyntaxKind.Missing:
      case SyntaxKind.Module:
      case SyntaxKind.ImportDecl:
      case SyntaxKind.TypeDecl:
      case SyntaxKind.RefinementClause:
      case SyntaxKind.ErrorDecl:
      case SyntaxKind.ServiceDecl:
      case SyntaxKind.ServiceMethod:
      case SyntaxKind.ProviderDecl:
      case SyntaxKind.ConstDecl:
      case SyntaxKind.ParamList:
      case SyntaxKind.Param:
      case SyntaxKind.FailsClause:
      case SyntaxKind.WithClause:
      case SyntaxKind.ProvidesClause:
      case SyntaxKind.QualifiedName:
      case SyntaxKind.NamedType:
      case SyntaxKind.EffectType:
      case SyntaxKind.StreamType:
      case SyntaxKind.SinkType:
      case SyntaxKind.SchemaType:
      case SyntaxKind.LayerType:
      case SyntaxKind.TypeArgs:
      case SyntaxKind.LiteralType:
      case SyntaxKind.RecordType:
      case SyntaxKind.FieldType:
      case SyntaxKind.TupleType:
      case SyntaxKind.ArrayType:
      case SyntaxKind.UnionType:
      case SyntaxKind.FunctionType:
      case SyntaxKind.ParenType:
      case SyntaxKind.WildcardPattern:
      case SyntaxKind.LiteralPattern:
      case SyntaxKind.NamePattern:
      case SyntaxKind.CtorPattern:
      case SyntaxKind.RecordPattern:
      case SyntaxKind.PatternField:
      case SyntaxKind.SpreadPattern:
      case SyntaxKind.RecordBinding:
      case SyntaxKind.BindingField:
      case SyntaxKind.ShorthandBinding:
        return NO_EVIDENCE;
      default: {
        const unreachable: never = kind;
        return unreachable;
      }
    }
  }
  function inputEngineLiteralType(node: NodeId): Evidence {
    if (isDurationLiteral(inputEngineTree, node)) {
      return inputEngineTyped(inputEngineTable.named(DURATION_ID));
    }
    const value = literalOf(inputEngineTree, node);
    if (value === undefined) {
      return NO_EVIDENCE;
    }
    if (value === null) {
      return inputEngineTyped(inputEngineTable.literal(null));
    }
    if (typeof value === "string") {
      return inputEngineTyped(inputEngineTable.string);
    }
    if (typeof value === "boolean") {
      return inputEngineTyped(inputEngineTable.boolean);
    }
    return inputEngineTyped(
      literalFitsPrimitive(value, "int")
        ? inputEngineTable.int
        : inputEngineTable.number,
    );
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
  function inputEngineKnownType(node: NodeId): Evidence {
    const inner = unparen(inputEngineTree, node);
    switch (kindOf(inputEngineTree, inner)) {
      case SyntaxKind.LiteralExpr:
        return inputEngineLiteralType(inner);
      case SyntaxKind.NameExpr:
      case SyntaxKind.Name: {
        const named = inputEngineNameType(inputEngineTargets.get(inner));
        return named.kind === "known" ? named : inputEngineOriginType(inner);
      }
      case SyntaxKind.FieldExpr: {
        const parts = memberAccessParts(inputEngineTree, inner);
        const name = parts.member === undefined
          ? undefined
          : nameTextOf(inputEngineTree, parts.member);
        if (parts.base !== undefined && name !== undefined) {
          const fromBase = inputEngineResolver.fieldType(
            inputEngineKnownType(parts.base),
            name,
          );
          if (fromBase.kind === "known") {
            return fromBase;
          }
        }
        return inputEngineOriginType(inner);
      }
      case SyntaxKind.CallExpr: {
        const callee = kidsOf(inputEngineTree, inner)[0];
        if (callee === undefined) {
          return NO_EVIDENCE;
        }
        const target = inputEngineTargets.get(callee);
        if (target?.kind === "type" || target?.kind === "error") {
          return inputEngineTyped(inputEngineTable.named(target.id));
        }
        const calleeType = target === undefined
          ? inputEngineKnownType(callee)
          : inputEngineNameType(target);
        return inputEngineCallableEvidence(callee, calleeType)?.result ??
          NO_EVIDENCE;
      }
      case SyntaxKind.PipeExpr: {
        const stage = pipeParts(inputEngineTree, inner).stage;
        const callee = stage === undefined
          ? undefined
          : stageParts(inputEngineTree, stage).callee;
        const target = callee === undefined
          ? undefined
          : inputEngineTargets.get(callee);
        if (target?.kind === "type" || target?.kind === "error") {
          return inputEngineTyped(inputEngineTable.named(target.id));
        }
        return callee === undefined
          ? NO_EVIDENCE
          : inputEngineCallableEvidence(callee, inputEngineNameType(target))
            ?.result ?? NO_EVIDENCE;
      }
      case SyntaxKind.BinaryExpr: {
        const operator = operatorOf(inputEngineTree, inner);
        if (!isArithmeticOperator(operator)) {
          return NO_EVIDENCE;
        }
        const operands = kidsOf(inputEngineTree, inner);
        return operands[0] === undefined || operands[1] === undefined
          ? NO_EVIDENCE
          : inputEngineArithmeticResult(
            operator,
            inputEngineKnownType(operands[0]),
            inputEngineKnownType(operands[1]),
          );
      }
      default:
        return NO_EVIDENCE;
    }
  }
  /** The known type of the input path that `node` reads, if any. */
  function inputEngineOriginType(node: NodeId): Evidence {
    const origin = inputEngineOriginOf(node);
    return origin === undefined
      ? NO_EVIDENCE
      : inputEngineResolver.knownType(origin);
  }
  function inputEngineNameType(target: Target | undefined): Evidence {
    if (target?.kind === "local") {
      return inputEngineTyped(inputEngineLocalTypes.get(target.id));
    }
    if (target?.kind === "value" || target?.kind === "provider") {
      return inputEngineTyped(inputEngineBenv.values(target.id));
    }
    if (target?.kind === "cap") {
      return inputEngineTyped(inputEngineBenv.methodType(target.id));
    }
    return NO_EVIDENCE;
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
    type: Evidence,
  ): CallableEvidence | undefined {
    const evidence = inputEngineResolver.callableEvidence(type) ??
      inputEngineEvidenceOf(node);
    return evidence?.kind === "callable" ? evidence : undefined;
  }
  function inputEngineField(node: NodeId, expected: Evidence): Evidence {
    const parts = memberAccessParts(inputEngineTree, node);
    const base = parts.base;
    const member = parts.member;
    const name = member === undefined
      ? undefined
      : nameTextOf(inputEngineTree, member);
    if (base === undefined || name === undefined) {
      return expected;
    }
    const baseType = inputEngineInfer(base, NO_EVIDENCE).type;
    return evidenceOr(inputEngineResolver.fieldType(baseType, name), expected);
  }
  function inputEngineExpectedArgument(
    fn: CallableEvidence,
    index: number,
  ): Evidence {
    return fn.checked !== undefined && fn.checked[index]
      ? inputEngineTyped(inputEngineTable.unknown)
      : fn.parameters.at(index) ?? NO_EVIDENCE;
  }
  function inputEngineConstructorInput(
    id: Extract<Target, {
      kind: "type";
    }>["id"],
    argument: NodeId,
  ): Evidence {
    const record = inputEngineTable.taggedRecordOf(id);
    return inputEngineTyped(
      record === undefined &&
        inputEngineTable.predicateOf(id) !== undefined &&
        inputEngineOriginOf(argument) !== undefined
        ? inputEngineTable.named(id)
        : record ?? inputEngineTable.identityBaseOf(id),
    );
  }
  function inputEngineVisitArguments(
    args: readonly NodeId[],
    expectedAt: (index: number, argument: NodeId) => Evidence,
  ): InputEngine {
    for (const [index, argument] of args.entries()) {
      inputEngineSelf = inputEngineVisit(argument, expectedAt(index, argument));
    }
    return inputEngineSelf;
  }
  /** Applies the callee to its arguments. A pipe puts its left side first. */
  function inputEngineApply(
    callee: NodeId | undefined,
    target: Target | undefined,
    calleeType: Evidence,
    args: readonly NodeId[],
    expected: Evidence,
  ): Evidence {
    if (target?.kind === "type") {
      inputEngineSelf = inputEngineVisitArguments(
        args,
        (index, argument) =>
          index === 0
            ? inputEngineConstructorInput(target.id, argument)
            : NO_EVIDENCE,
      );
      return inputEngineTyped(inputEngineTable.named(target.id));
    }
    if (target?.kind === "error") {
      const type = inputEngineTyped(inputEngineTable.errorRecordOf(target.id));
      inputEngineSelf = inputEngineVisitArguments(
        args,
        (index) => index === 0 ? type : NO_EVIDENCE,
      );
      return inputEngineTyped(inputEngineTable.named(target.id));
    }
    if (optionConstructorOf(target) === "some") {
      const element = inputEngineTyped(
        inputEngineTable.optionElementOf(evidenceRef(expected)),
      );
      const inferred = args[0] === undefined
        ? NO_EVIDENCE
        : inputEngineInfer(args[0], element).type;
      inputEngineSelf = inputEngineVisitArguments(
        args.slice(1),
        () => NO_EVIDENCE,
      );
      return inputEngineTyped(inputEngineTable.option(
        evidenceRef(evidenceOr(element, inferred)) ?? inputEngineTable.unknown,
      ));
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
    inputEngineSelf = inputEngineVisitArguments(args, () => NO_EVIDENCE);
    return NO_EVIDENCE;
  }
  function inputEngineCall(node: NodeId, expected: Evidence): Evidence {
    const callee = kidsOf(inputEngineTree, node)[0];
    if (callee === undefined) {
      return NO_EVIDENCE;
    }
    const target = inputEngineTargets.get(callee);
    const calleeType = target === undefined
      ? inputEngineInfer(callee, NO_EVIDENCE).type
      : inputEngineNameType(target);
    return inputEngineApply(
      callee,
      target,
      calleeType,
      argNodes(inputEngineTree, node),
      expected,
    );
  }
  function inputEnginePipe(node: NodeId, expected: Evidence): Evidence {
    const pipe = pipeParts(inputEngineTree, node);
    const left = pipe.left;
    const stage = pipe.stage;
    if (left === undefined || stage === undefined) {
      return NO_EVIDENCE;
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
  function inputEngineOperandClass(evidence: Evidence): OperandClass {
    if (evidence.kind !== "known") {
      return "unknown";
    }
    const type = evidence.type;
    const node = inputEngineTable.node(
      inputEngineTable.unfoldTransparent(type),
    );
    if (node.kind === "named" && node.id === INSTANT_ID) {
      return "instant";
    }
    if (node.kind === "named" && node.id === DURATION_ID) {
      return "duration";
    }
    return inputEngineTable.isAssignableIn(
        inputEngineBenv.env.module,
        type,
        inputEngineTable.int,
      )
      ? "integral"
      : "other";
  }
  function inputEngineClassType(
    operandClass: RuleClass | undefined,
  ): Evidence {
    if (operandClass === undefined) {
      return NO_EVIDENCE;
    }
    return inputEngineTyped(
      operandClass === "integral"
        ? inputEngineTable.int
        : inputEngineTable.named(UNIT_IDS[operandClass]),
    );
  }
  /**
   * The demand on each operand. The first source that applies wins: the
   * admitted rules that give the expected unit, if any; the admitted rules,
   * if one operand is an Instant; the rules that give the expected unit.
   */
  function inputEngineArithmeticPlan(
    operator: ArithmeticOperator,
    expected: Evidence,
    leftType: Evidence,
    rightType: Evidence,
  ): ArithmeticPlan {
    const left = inputEngineOperandClass(leftType);
    const right = inputEngineOperandClass(rightType);
    const base = expected.kind === "known"
      ? inputEngineTyped(inputEngineUnrefined(expected.type))
      : NO_EVIDENCE;
    const target = inputEngineOperandClass(base);
    const rules = ARITHMETIC_RULES.filter((rule) => rule.operator === operator);
    const admitted = admittedRules(rules, left, right);
    const fits = admitted.filter((rule) => rule.result === target);
    if (fits.length > 0) {
      return inputEnginePlanOf(fits);
    }
    if (left === "instant" || right === "instant") {
      return inputEnginePlanOf(admitted);
    }
    if (isUnitClass(target)) {
      return inputEnginePlanOf(rules.filter((rule) => rule.result === target));
    }
    return target === "unknown" || isUnitClass(left) || isUnitClass(right)
      ? NO_DEMAND
      : { left: base, right: base };
  }
  function inputEnginePlanOf(
    candidates: readonly ArithmeticRule[],
  ): ArithmeticPlan {
    return {
      left: inputEngineClassType(commonClass(candidates.map((r) => r.left))),
      right: inputEngineClassType(commonClass(candidates.map((r) => r.right))),
    };
  }
  function inputEngineArithmeticResult(
    operator: ArithmeticOperator,
    leftType: Evidence,
    rightType: Evidence,
  ): Evidence {
    const left = inputEngineOperandClass(leftType);
    const right = inputEngineOperandClass(rightType);
    return inputEngineClassType(
      ARITHMETIC_RULES.find((rule) =>
        rule.operator === operator && rule.left === left && rule.right === right
      )?.result,
    );
  }
  function inputEngineBinary(node: NodeId, expected: Evidence): Evidence {
    const operands = kidsOf(inputEngineTree, node);
    const operator = operatorOf(inputEngineTree, node);
    if (!isArithmeticOperator(operator)) {
      for (const operand of operands) {
        inputEngineSelf = inputEngineVisit(operand, NO_EVIDENCE);
      }
      return inputEngineTyped(inputEngineTable.boolean);
    }
    const left = operands[0];
    const right = operands[1];
    if (left === undefined || right === undefined) {
      if (left !== undefined) {
        inputEngineSelf = inputEngineVisit(left, NO_EVIDENCE);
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
    const leftInferred = evidenceOr(
      inputEngineInfer(left, initial.left).type,
      leftKnown,
    );
    const refined = initial.right.kind === "none" &&
        inputEngineOperandClass(leftInferred) !==
          inputEngineOperandClass(leftKnown)
      ? inputEngineArithmeticPlan(operator, expected, leftInferred, rightKnown)
      : initial;
    const rightInferred = evidenceOr(
      inputEngineInfer(right, refined.right).type,
      rightKnown,
    );
    return expected.kind !== "none"
      ? expected
      : inputEngineArithmeticResult(operator, leftInferred, rightInferred);
  }
  function inputEngineUnary(node: NodeId, expected: Evidence): Evidence {
    const operator = unaryOperatorOf(inputEngineTree, node)?.operator;
    let contextual: Evidence = NO_EVIDENCE;
    if (operator === "-" && expected.kind === "known") {
      const base = inputEngineTyped(inputEngineUnrefined(expected.type));
      if (!isUnitClass(inputEngineOperandClass(base))) {
        contextual = base;
      }
    }
    for (const operand of kidsOf(inputEngineTree, node)) {
      inputEngineSelf = inputEngineVisit(operand, contextual);
    }
    if (operator === "!") {
      return inputEngineTyped(inputEngineTable.boolean);
    }
    return evidenceOr(contextual, expected);
  }
  function inputEngineOptionFallback(
    node: NodeId,
    expected: Evidence,
  ): Evidence {
    const operands = kidsOf(inputEngineTree, node);
    const left = operands[0];
    const right = operands[1];
    const leftType = left === undefined
      ? NO_EVIDENCE
      : inputEngineInfer(left, NO_EVIDENCE).type;
    let element: Evidence = NO_EVIDENCE;
    if (leftType.kind === "known") {
      const domain = domainOf(inputEngineTable, leftType.type);
      if (domain.kind === "option") {
        element = inputEngineTyped(domain.element);
      } else if (domain.kind === "nullable") {
        element = inputEngineTyped(domain.rest);
      }
    }
    const fallbackExpected = evidenceOr(
      expected,
      element.kind === "known" ? element : NO_EVIDENCE,
    );
    const rightType = right === undefined
      ? NO_EVIDENCE
      : inputEngineInfer(right, fallbackExpected).type;
    return evidenceOr(expected, evidenceOr(element, rightType));
  }
  function inputEngineBlock(node: NodeId, expected: Evidence): Evidence {
    const items = kidsOf(inputEngineTree, node);
    let type: Evidence = NO_EVIDENCE;
    for (const [index, item] of items.entries()) {
      if (kindOf(inputEngineTree, item) === SyntaxKind.ConstDecl) {
        inputEngineSelf = inputEngineBinding(item);
        continue;
      }
      type = inputEngineInfer(
        item,
        index === items.length - 1 ? expected : NO_EVIDENCE,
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
      ? NO_EVIDENCE
      : inputEngineTyped(inputEngineLowerer.lower(typeNode).ref);
    const inferred = init === undefined
      ? NO_EVIDENCE
      : inputEngineInfer(init, annotation).type;
    const type = evidenceOr(annotation, inferred);
    if (id === undefined) {
      return inputEngineSelf;
    }
    if (type.kind !== "none") {
      inputEngineLocalTypes = inputEngineLocalTypes.set(id, type.type);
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
      ? NO_EVIDENCE
      : inputEngineTyped(inputEngineLowerer.lower(typeNode).ref);
    const inferred = init === undefined
      ? NO_EVIDENCE
      : inputEngineInfer(init, annotation).type;
    const type = evidenceOr(annotation, inferred);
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
          NO_EVIDENCE,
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
      if (fieldType.kind !== "none") {
        inputEngineLocalTypes = inputEngineLocalTypes.set(id, fieldType.type);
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
  function inputEngineIfExpr(node: NodeId, expected: Evidence): Evidence {
    const parts = kidsOf(inputEngineTree, node);
    if (parts[0] !== undefined) {
      inputEngineSelf = inputEngineVisit(
        parts[0],
        inputEngineTyped(inputEngineTable.boolean),
      );
    }
    let type: Evidence = NO_EVIDENCE;
    for (const branch of parts.slice(1)) {
      type = evidenceOr(inputEngineInfer(branch, expected).type, type);
    }
    return evidenceOr(expected, type);
  }
  function inputEngineMatchExpr(node: NodeId, expected: Evidence): Evidence {
    const parts = kidsOf(inputEngineTree, node);
    const subject = parts.find((part) =>
      kindOf(inputEngineTree, part) !== SyntaxKind.MatchArm
    );
    if (subject !== undefined) {
      inputEngineSelf = inputEngineVisit(subject, NO_EVIDENCE);
    }
    let type: Evidence = NO_EVIDENCE;
    for (
      const arm of parts.filter((part) =>
        kindOf(inputEngineTree, part) === SyntaxKind.MatchArm
      )
    ) {
      const body = kidsOf(inputEngineTree, arm).at(-1);
      if (body !== undefined) {
        type = evidenceOr(inputEngineInfer(body, expected).type, type);
      }
    }
    return evidenceOr(expected, type);
  }
  function inputEngineTryExpr(node: NodeId, expected: Evidence): Evidence {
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
      ? NO_EVIDENCE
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
          type = evidenceOr(inputEngineInfer(handlerBody, expected).type, type);
        }
      }
    }
    if (finallyNode !== undefined) {
      for (const child of kidsOf(inputEngineTree, finallyNode)) {
        if (kindOf(inputEngineTree, child) === SyntaxKind.Name) {
          continue;
        }
        inputEngineSelf = inputEngineVisit(child, NO_EVIDENCE);
      }
    }
    return evidenceOr(expected, type);
  }
  function inputEngineUsingExpr(node: NodeId, expected: Evidence): Evidence {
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
    let resourceType: Evidence = NO_EVIDENCE;
    let resourceEvidence: ExpressionEvidence | undefined;
    if (acquire !== undefined) {
      for (const child of kidsOf(inputEngineTree, acquire)) {
        resourceType = evidenceOr(
          inputEngineInfer(child, NO_EVIDENCE).type,
          resourceType,
        );
        resourceEvidence = inputEngineEvidenceOf(child) ?? resourceEvidence;
      }
    }
    const target = nameNode === undefined
      ? undefined
      : inputEngineTargets.get(nameNode);
    if (target?.kind === "local") {
      if (resourceType.kind !== "none") {
        inputEngineLocalTypes = inputEngineLocalTypes.set(
          target.id,
          resourceType.type,
        );
      }
      if (resourceEvidence !== undefined) {
        inputEngineLocalEvidence = inputEngineLocalEvidence.set(
          target.id,
          resourceEvidence,
        );
      }
    }
    let resultType: Evidence = NO_EVIDENCE;
    if (use !== undefined) {
      for (const child of kidsOf(inputEngineTree, use)) {
        resultType = evidenceOr(
          inputEngineInfer(child, expected).type,
          resultType,
        );
      }
    }
    if (release !== undefined) {
      for (const child of kidsOf(inputEngineTree, release)) {
        if (kindOf(inputEngineTree, child) === SyntaxKind.Name) {
          continue;
        }
        inputEngineSelf = inputEngineVisit(child, NO_EVIDENCE);
      }
    }
    return evidenceOr(expected, resultType);
  }
  function inputEngineArrow(node: NodeId, expected: Evidence): Evidence {
    const fn = inputEngineResolver.callableEvidence(expected);
    const header = functionParts(inputEngineTree, node);
    const params = paramNodes(inputEngineTree, header.paramList);
    const parameterEvidence: Evidence[] = [];
    for (const [index, param] of params.entries()) {
      const parts = paramParts(inputEngineTree, param);
      const nameNode = parts.name;
      const typeNode = parts.type;
      const target = nameNode === undefined
        ? undefined
        : inputEngineTargets.get(nameNode);
      const id = target?.kind === "local" ? target.id : undefined;
      const inheritedType = fn?.parameters.at(index) ?? NO_EVIDENCE;
      const type = typeNode === undefined
        ? evidenceRef(inheritedType) ?? inputEngineTable.unknown
        : inputEngineLowerer.lower(typeNode).ref;
      parameterEvidence[parameterEvidence.length] = typeNode === undefined
        ? inheritedType
        : inputEngineTyped(type);
      if (id !== undefined) {
        inputEngineLocalTypes = inputEngineLocalTypes.set(id, type);
      }
    }
    const resultNode = header.result;
    const result = resultNode === undefined
      ? fn?.result ?? NO_EVIDENCE
      : inputEngineTyped(inputEngineLowerer.lower(resultNode).ref);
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
  function inputEngineRecord(node: NodeId, expected: Evidence): Evidence {
    let targetFields = inputEngineResolver.recordFields(expected);
    let baseType: Evidence = NO_EVIDENCE;
    let evidence = emptyMap<string, ExpressionEvidence>();
    const fields = kidsOf(inputEngineTree, node);
    for (const [index, field] of fields.entries()) {
      if (kindOf(inputEngineTree, field) === SyntaxKind.SpreadField) {
        const spreadNode = kidsOf(inputEngineTree, field)[0];
        if (spreadNode !== undefined) {
          const spreadExpected = index === 0 && targetFields !== undefined
            ? expected
            : NO_EVIDENCE;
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
        ? inputEngineTyped(
          targetFields?.find((entry) => entry.name === label)?.type,
        )
        : NO_EVIDENCE;
      const valueType = inputEngineInfer(value, fieldType).type;
      const fieldEvidence = inputEngineResolver.callableEvidence(
        evidenceOr(fieldType, valueType),
      ) ??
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
    return evidenceOr(expected, baseType);
  }
  function inputEngineList(node: NodeId, expected: Evidence): Evidence {
    const target = expected.kind === "known"
      ? inputEngineTable.node(inputEngineTable.unfold(expected.type))
      : undefined;
    let spreadExpected: Evidence = NO_EVIDENCE;
    if (expected.kind !== "none" && target?.kind === "array") {
      const unrefined = inputEngineUnrefined(expected.type);
      const sealed = inputEngineTable.sealedRootOf(unrefined);
      const foreignSealed = sealed !== undefined &&
        !inputEngineTable.ownsSealed(inputEngineBenv.env.module, sealed);
      spreadExpected = foreignSealed ||
          inputEngineTable.node(inputEngineTable.unfold(unrefined)).kind !==
            "array"
        ? inputEngineTyped(inputEngineTable.array(target.element))
        : inputEngineTyped(unrefined);
    }
    const elements = kidsOf(inputEngineTree, node);
    for (const [index, element] of elements.entries()) {
      if (kindOf(inputEngineTree, element) === SyntaxKind.SpreadElement) {
        const spreadNode = kidsOf(inputEngineTree, element)[0];
        if (spreadNode !== undefined) {
          inputEngineSelf = inputEngineVisit(spreadNode, spreadExpected);
        }
        continue;
      }
      let elementType: Evidence = NO_EVIDENCE;
      if (target?.kind === "array") {
        elementType = inputEngineTyped(target.element);
      } else if (target?.kind === "tuple") {
        elementType = inputEngineTyped(target.elements[index]);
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
