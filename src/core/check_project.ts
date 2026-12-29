import {
  emptyMap,
  emptySet,
  mapFrom,
  reverseIndices,
  stackValues,
} from "./runtime.ts";
// The project driver. For each module, in topological order, it runs
// the declaration checker, checks every body, solves the execution modes,
// reports the initialization cycles, and builds the module interface with the
// modes. The finished interface goes to the modules that import it.
//
// Body checking order. The module-local reference graph over functions and
// constants gives strongly connected components, callees first. A component of
// one declaration without a self reference is checked once. A recursive component
// starts its pending modes at `pure` and iterates (modes.ts). The diagnostics of
// the iteration are held, and only the last round's diagnostics are published.
import type { Analysis } from "./analyze.ts";
import type { ModuleResolution } from "./resolve.ts";
import { analyzeProject } from "./analyze.ts";
import {
  checkedInputFlags,
  type ConstantSignature,
  type FunctionSignature,
  isPendingMode,
  type ModuleDeclarations,
  signatureType,
  type SolvedLookup,
  type TypeGraph,
  type ValueSignature,
} from "./signatures.ts";
import { arrowDiagnostics } from "./arrow_modes.ts";
import {
  type CodeInput,
  type CodeSummary,
  summarizeCode,
} from "./code_runs.ts";
import { replayDiagnostics } from "./replay_rules.ts";
import { checkModuleDeclarationsWithOptions } from "./check_declarations.ts";
import {
  checkConstantBody,
  checkFunctionBody,
  type ConstantRun,
  type FunctionRun,
} from "./check_expr.ts";
import { inferFunctionInputs, withInferredInputs } from "./infer_inputs.ts";
import type { BodyEnv, ProofBudget } from "./body_env.ts";
import { newProofBudget } from "./check_refinements.ts";
import {
  type Diagnostic,
  makeDiagnostic,
  normalizeDiagnostics,
} from "./diagnostics.ts";
import { type ModuleName, serviceOfCapability } from "./ids.ts";
import {
  type AmbientSummary,
  ambientSummaryOf,
  type AmbientUsage,
  analyzeModuleAmbient,
} from "./ambient_effects.ts";
import { architectureRuleDiagnostics } from "./service_bounds.ts";
import { isCycle, stronglyConnectedComponents } from "./graph.ts";
import { arrowBody, initOf, kidsOf } from "./syntax_queries.ts";
import { checkInitialization, referenceEdges } from "./initialization.ts";
import {
  buildInterface,
  buildTypeGraph,
  type InterfaceError,
  type ModuleInterface,
  reachableModules,
} from "./interface.ts";
import type {
  CapabilityId,
  MethodDecl,
  Type as IrType,
  ValueId,
} from "./ir.ts";
import {
  recursiveAnnotationDiagnostic,
  type Solved,
  solveModeGroup,
  unsettledGroupDiagnostic,
} from "./modes.ts";
import type { ModuleInfo, ProjectRoot } from "./project.ts";
import {
  type ConfigError,
  matchingArchitectureRules,
  type ProjectConfig,
} from "./project_config.ts";
import type { Result, SourceHost } from "./source.ts";
import type { NodeId, SyntaxTree } from "./syntax.ts";
import type { BodyTable } from "./tables.ts";
import { dataOnly, type TypeRef, TypeTable } from "./types.ts";
import { functionTypeFromIr, typeFromIr } from "./type_ir.ts";
type EntryPaths = readonly string[];
export type FunctionBody = Omit<FunctionRun, "diagnostics"> & {
  readonly kind: "function";
  readonly signature: FunctionSignature;
  /** The body expression of the arrow, or undefined when the source is broken. */
  readonly bodyNode: NodeId | undefined;
};
export type ConstantBody = {
  readonly kind: "constant";
  readonly signature: ConstantSignature;
  readonly initNode: NodeId | undefined;
  readonly table: BodyTable;
  readonly type: TypeRef;
};
type ModuleBodies = {
  /** In source order. */
  readonly functions: ReadonlyMap<ValueId, FunctionBody>;
  /** In source order. */
  readonly constants: ReadonlyMap<ValueId, ConstantBody>;
  /** The mode and the effect sets of every function, in source order. */
  readonly solved: ReadonlyMap<ValueId, Solved>;
  /** Body, mode, and initialization diagnostics of the module, sorted. */
  readonly diagnostics: readonly Diagnostic[];
};
export type CheckedModule = {
  readonly module: string;
  /** The root-relative path, which diagnostic spans use as their source. */
  readonly path: string;
  readonly tree: SyntaxTree;
  readonly declarations: ModuleDeclarations;
  readonly functions: ReadonlyMap<ValueId, FunctionBody>;
  readonly constants: ReadonlyMap<ValueId, ConstantBody>;
  /** The mode and the effect sets of every function, in source order. */
  readonly solved: ReadonlyMap<ValueId, Solved>;
  /** Direct and transitive runtime `Clock` / `Random` uses in this module. */
  readonly ambient: ReadonlyMap<ValueId, AmbientUsage>;
  /** What a run of each function or stored job in this module can do. */
  readonly code: ReadonlyMap<ValueId, CodeSummary>;
  /** An error value only when the mode map lacks an entry, which cannot happen after body checking. */
  readonly interface: Result<ModuleInterface, InterfaceError>;
  /** The interface hash, when the interface exists. */
  readonly hash: string | undefined;
  /** Declaration and body diagnostics of this module, sorted. */
  readonly diagnostics: readonly Diagnostic[];
};
export type CheckedProject = {
  readonly analysis: Analysis;
  /** The one intern table of the project. */
  readonly table: TypeTable;
  /** Per module, in topological order. */
  readonly modules: ReadonlyMap<string, CheckedModule>;
  /** All diagnostics of the project, sorted and without duplicates. */
  readonly diagnostics: readonly Diagnostic[];
  /**
   * The modules that cannot be lowered, each with the number of project
   * diagnostics that block it. A module is blocked when a project diagnostic
   * names its file, when its own diagnostics are not empty, or when it belongs
   * to an import cycle.
   */
  readonly blocked: ReadonlyMap<string, number>;
};
type EntryInfo = {
  readonly broken: boolean;
  readonly references: readonly ValueId[];
};
type FunctionEntry = EntryInfo & {
  readonly kind: "function";
  readonly signature: FunctionSignature;
  /** The body expression of the arrow, or undefined when the source is broken. */
  readonly bodyNode: NodeId | undefined;
};
type ConstantEntry = EntryInfo & {
  readonly kind: "constant";
  readonly signature: ConstantSignature;
  readonly initNode: NodeId | undefined;
};
type Entry = FunctionEntry | ConstantEntry;
type CheckArguments = {
  readonly info: ModuleInfo;
  readonly resolution: ModuleResolution;
  readonly declarations: ModuleDeclarations & {
    readonly values: ReadonlyMap<ValueId, ValueSignature>;
  };
  readonly proofBudget: ProofBudget;
  /** The interfaces of the modules that this module reaches. */
  readonly interfaces: ReadonlyMap<string, ModuleInterface>;
  /** When true, reject `if` guards already guaranteed or contradicted by facts in scope. */
  readonly forbidRedundantGuards?: true;
  /** When true, reject integer arithmetic without a safety proof. */
  readonly requireSafeIntArithmetic?: true;
};
type Run = {
  readonly kind: "function";
  readonly entry: FunctionEntry;
  readonly run: FunctionRun;
} | {
  readonly kind: "constant";
  readonly entry: ConstantEntry;
  readonly run: ConstantRun;
};
function collectEntries(args: CheckArguments): Entry[] {
  const info = args.info;
  const resolution = args.resolution;
  const declarations = args.declarations;
  const tree = info.tree;
  const targets = resolution.targets;
  let local = emptySet<ValueId>();
  for (const signature of declarations.values.values()) {
    local = local.add(signature.id);
  }
  const entries: Entry[] = [];
  for (const signature of declarations.values.values()) {
    const initNode = initOf(tree, signature.node, signature.nameNode);
    let references = emptySet<ValueId>();
    if (initNode !== undefined) {
      const pending = [initNode];
      for (const node of stackValues(pending)) {
        const target = targets.get(node);
        if (target?.kind === "value" && local.has(target.id)) {
          references = references.add(target.id);
        }
        const children = kidsOf(tree, node);
        for (const index of reverseIndices(children.length)) {
          const child = children[index];
          if (child !== undefined) {
            pending[pending.length] = child;
          }
        }
      }
    }
    const common = {
      broken: info.index.byName.get(signature.name)?.broken ?? false,
      references: [...references],
    };
    entries[entries.length] = signature.kind === "function"
      ? {
        ...common,
        kind: "function",
        signature: signature,
        bodyNode: initNode === undefined
          ? undefined
          : arrowBody(tree, initNode),
      }
      : {
        ...common,
        kind: "constant",
        signature: signature,
        initNode: initNode,
      };
  }
  return entries;
}
/**
 * The value environment of one module and the results that its bodies publish.
 * `publish` and `settle` are the only writers of the maps.
 */
interface ModuleValues {
  /** The environment of a body check, with `view` as the state of other functions. */
  readonly environment: (view: SolvedLookup) => BodyEnv;
  /** Records the final run of a declaration and publishes its diagnostics. */
  readonly publish: (run: Run, recursive: boolean) => ModuleValues;
  /** Records the state that a recursive group settled on. */
  readonly settle: (solved: ReadonlyMap<ValueId, Solved>) => ModuleValues;
  /** The state published so far. The map is live, so later writes show in it. */
  readonly settled: () => SolvedLookup;
  /** The published bodies, in the order of publication. */
  readonly bodies: () => {
    readonly functions: ReadonlyMap<ValueId, FunctionBody>;
    readonly constants: ReadonlyMap<ValueId, ConstantBody>;
  };
}
/**
 * The values of one module. A function without a written result and a
 * constant without a type read their type from the results that `publish`
 * stores later. A function with a written result reads its mode and open sets
 * from the state that `publish` and `settle` store. The callee-first component order makes that read safe.
 * `diagnostics` receives the diagnostics of each published run.
 */
function moduleValues(
  args: CheckArguments,
  diagnostics: Diagnostic[],
): ModuleValues {
  const declarations = args.declarations;
  const table = declarations.env.table;
  // An imported value type interns on its first read. A module reads few of
  // the values of the modules that it reaches, and the table interns by
  // structure, so a second read returns the same ref.
  let importedTypes = emptyMap<ValueId, IrType>();
  for (const iface of args.interfaces.values()) {
    for (const value of iface.payload.values) {
      importedTypes = importedTypes.set(value.id, value.type);
    }
  }
  let methodTypes = emptyMap<CapabilityId, TypeRef>();
  function methodType(capability: CapabilityId): TypeRef {
    const cached = methodTypes.get(capability);
    if (cached !== undefined) {
      return cached;
    }
    let ref = declarations.methodTypes.get(capability);
    if (ref === undefined) {
      const method = methodOf(declarations, capability);
      ref = method === undefined
        ? table.error
        : functionTypeFromIr(table, method.type);
    }
    methodTypes = methodTypes.set(capability, ref);
    return ref;
  }
  let solved = emptyMap<ValueId, Solved>();
  let inferred = emptyMap<ValueId, TypeRef>();
  let constantTypes = emptyMap<ValueId, TypeRef>();
  let functions = emptyMap<ValueId, FunctionBody>();
  let constants = emptyMap<ValueId, ConstantBody>();
  function values(view: SolvedLookup): (id: ValueId) => TypeRef {
    function value(id: ValueId): TypeRef {
      const signature: ValueSignature | undefined = declarations.values.get(id);
      if (signature === undefined) {
        const type = importedTypes.get(id);
        return type === undefined ? table.error : typeFromIr(table, type);
      }
      if (signature.kind === "function") {
        if (!signature.written.result) {
          return inferred.get(id) ?? table.error;
        }
        const type = signatureType(table, signature, view);
        return type.ok ? type.value.ref : table.error;
      }
      return signature.type?.ref ?? constantTypes.get(id) ?? table.error;
    }
    return value;
  }
  function environment(view: SolvedLookup): BodyEnv {
    const base: BodyEnv = {
      env: declarations.env,
      values: values(view),
      methodType: methodType,
      proofBudget: args.proofBudget,
    };
    let benv: BodyEnv = base;
    if (args.forbidRedundantGuards !== undefined) {
      benv = { ...benv, forbidRedundantGuards: true };
    }
    if (args.requireSafeIntArithmetic !== undefined) {
      benv = { ...benv, requireSafeIntArithmetic: true };
    }
    return benv;
  }
  function publish(run: Run, recursive: boolean): ModuleValues {
    if (!run.entry.broken) {
      for (const diagnostic of run.run.diagnostics) {
        diagnostics[diagnostics.length] = diagnostic;
      }
    }
    if (run.kind === "function") {
      const signature = run.entry.signature;
      const bodyNode = run.entry.bodyNode;
      const result = run.run;
      solved = solved.set(signature.id, {
        mode: result.mode,
        failures: result.failures,
        requirements: result.requirements,
      });
      if (!signature.written.result && !recursive) {
        inferred = inferred.set(signature.id, result.type);
      }
      functions = functions.set(signature.id, {
        kind: "function",
        signature: signature,
        bodyNode: bodyNode,
        body: result.body,
        result: result.result,
        failures: result.failures,
        requirements: result.requirements,
        mode: result.mode,
        table: result.table,
        type: result.type,
      });
    } else {
      const signature = run.entry.signature;
      const initNode = run.entry.initNode;
      constantTypes = constantTypes.set(signature.id, run.run.type);
      constants = constants.set(signature.id, {
        kind: "constant",
        signature: signature,
        initNode: initNode,
        table: run.run.table,
        type: run.run.type,
      });
    }
    return moduleValuesSelf;
  }
  function settle(state: ReadonlyMap<ValueId, Solved>): ModuleValues {
    for (const binding of state) {
      const id = binding[0];
      const entry = binding[1];
      solved = solved.set(id, entry);
    }
    return moduleValuesSelf;
  }
  function settled(): SolvedLookup {
    return solved;
  }
  function bodies(): {
    readonly functions: ReadonlyMap<ValueId, FunctionBody>;
    readonly constants: ReadonlyMap<ValueId, ConstantBody>;
  } {
    return { functions: functions, constants: constants };
  }
  const moduleValuesSelf: ModuleValues = {
    environment: environment,
    publish: publish,
    settle: settle,
    settled: settled,
    bodies: bodies,
  };
  return moduleValuesSelf;
}
/**
 * Checks every entry, callee first, and publishes each run into `values`. A
 * recursive component runs through the mode solver. The execution mode
 * diagnostics go to `diagnostics` in the order of the components.
 */
function scheduleRuns(
  entries: readonly Entry[],
  edges: readonly (readonly number[])[],
  initialValues: ModuleValues,
  signatures: Map<ValueId, ValueSignature>,
  diagnostics: Diagnostic[],
): ModuleValues {
  function runEntry(entry: Entry, benv: BodyEnv): Run {
    return entry.kind === "function"
      ? {
        kind: "function",
        entry: entry,
        run: checkFunctionBody(benv, entry.signature, entry.bodyNode),
      }
      : {
        kind: "constant",
        entry: entry,
        run: checkConstantBody(benv, entry.signature, entry.initNode),
      };
  }
  let values = initialValues;
  const solved = values.settled();
  for (const component of stronglyConnectedComponents(entries.length, edges)) {
    let members = component.map((i) => entries[i]);
    const recursive = isCycle(component, edges);
    if (!recursive) {
      const entry = members[0];
      if (
        entry.kind === "function" &&
        entry.signature.parameters.some((parameter) => parameter.inferred)
      ) {
        const benv = values.environment(solved);
        const inference = inferFunctionInputs(
          benv,
          entry.signature,
          entry.bodyNode,
        );
        const signature = withInferredInputs(
          entry.signature,
          inference,
          benv.env.table,
        );
        const finalized: FunctionEntry = { ...entry, signature: signature };
        members = [finalized];
        signatures = signatures.set(signature.id, signature);
        if (!entry.broken) {
          for (const diagnostic of inference.diagnostics) {
            diagnostics[diagnostics.length] = diagnostic;
          }
        }
      }
      values = values.publish(
        runEntry(members[0], values.environment(solved)),
        false,
      );
      continue;
    }
    for (const member of members) {
      const signature = member.signature;
      if (
        signature.kind === "function" &&
        (!signature.written.result ||
          signature.parameters.some((parameter) => parameter.inferred))
      ) {
        diagnostics[diagnostics.length] = recursiveAnnotationDiagnostic(
          signature.name,
          signature.nameSpan,
        );
      }
    }
    const pending: ValueId[] = [];
    for (const member of members) {
      const signature = member.signature;
      if (signature.kind === "function" && isPendingMode(signature)) {
        pending[pending.length] = signature.id;
      }
    }
    const solution = solveModeGroup(pending, (assumed) => {
      // Solver assumptions overlay settled state without publishing into it.
      const benv = values.environment({
        get: (id) => assumed.get(id) ?? solved.get(id),
      });
      const runs = members.map((entry) => runEntry(entry, benv));
      let computed = emptyMap<ValueId, Solved>();
      for (const run of runs) {
        if (run.kind === "function") {
          computed = computed.set(run.entry.signature.id, {
            mode: run.run.mode,
            failures: run.run.failures,
            requirements: run.run.requirements,
          });
        }
      }
      return { results: runs, computed: computed };
    }, undefined);
    values = values.settle(solution.solved);
    if (!solution.settled) {
      const first = members[0].signature;
      diagnostics[diagnostics.length] = unsettledGroupDiagnostic(
        first.name,
        first.nameSpan,
      );
    }
    for (const run of solution.results) {
      values = values.publish(run, true);
    }
  }
  return values;
}
function methodOf(
  declarations: ModuleDeclarations,
  capability: CapabilityId,
): MethodDecl | undefined {
  const service = serviceOfCapability(capability);
  return service === undefined
    ? undefined
    : declarations.env.services.get(service)?.methods.find((method) =>
      method.id === capability
    );
}

function checkModuleBodies(
  args: CheckArguments,
  signatures: Map<ValueId, ValueSignature>,
): ModuleBodies {
  const entries = collectEntries(args);
  const edges = referenceEdges(entries.map((entry) => ({
    id: entry.signature.id,
    references: entry.references,
  })));
  // The component diagnostics come first, then the initialization cycles,
  // because `normalizeDiagnostics` resolves exact duplicates in push order.
  const diagnostics: Diagnostic[] = [];
  let values = moduleValues(args, diagnostics);
  values = scheduleRuns(
    entries,
    edges,
    values,
    signatures,
    diagnostics,
  );
  const initialization = checkInitialization(entries.map((entry) => ({
    id: entry.signature.id,
    kind: entry.signature.kind,
    references: entry.references,
    nameSpan: entry.signature.nameSpan,
  })));
  for (const diagnostic of initialization) {
    diagnostics[diagnostics.length] = diagnostic;
  }
  // Source order for the maps, whatever order the components ran in.
  const bodies = values.bodies();
  const functions = bodies.functions;
  const constants = bodies.constants;
  let orderedFunctions = emptyMap<ValueId, FunctionBody>();
  let orderedConstants = emptyMap<ValueId, ConstantBody>();
  let orderedSolved = emptyMap<ValueId, Solved>();
  for (const entry of entries) {
    const id = entry.signature.id;
    const fn = functions.get(id);
    if (fn !== undefined) {
      orderedFunctions = orderedFunctions.set(id, fn);
      orderedSolved = orderedSolved.set(id, {
        mode: fn.mode,
        failures: fn.failures,
        requirements: fn.requirements,
      });
    }
    const constant = constants.get(id);
    if (constant !== undefined) {
      orderedConstants = orderedConstants.set(id, constant);
    }
  }
  return {
    functions: orderedFunctions,
    constants: orderedConstants,
    solved: orderedSolved,
    diagnostics: normalizeDiagnostics(diagnostics),
  };
}
/** What an importer reads about the exported bodies of a module, beyond their types. */
export type ExportedBodies = {
  readonly ambient: ReadonlyMap<ValueId, AmbientSummary>;
  readonly code: ReadonlyMap<ValueId, CodeSummary>;
};
/** What a module sees of the modules that it reaches, among those that are checked so far. */
type ReachedModules = ExportedBodies & {
  readonly reached: readonly string[];
  readonly graphs: ReadonlyMap<string, TypeGraph>;
  readonly interfaces: ReadonlyMap<string, ModuleInterface>;
};
/** The reached modules of `name`, with the type graphs and the interfaces that exist for them. */
export function reachedModules(
  analysis: Analysis,
  name: ModuleName,
  graphs: ReadonlyMap<string, TypeGraph>,
  interfaces: ReadonlyMap<string, ModuleInterface>,
  bodies: ReadonlyMap<string, ExportedBodies>,
): ReachedModules {
  const reached = reachableModules(analysis, name);
  let importedGraphs = emptyMap<string, TypeGraph>();
  let visible = emptyMap<string, ModuleInterface>();
  let importedAmbient = emptyMap<ValueId, AmbientSummary>();
  let importedCode = emptyMap<ValueId, CodeSummary>();
  for (const other of reached) {
    const graph = graphs.get(other);
    if (graph !== undefined) {
      importedGraphs = importedGraphs.set(other, graph);
    }
    const iface = interfaces.get(other);
    if (iface !== undefined) {
      visible = visible.set(other, iface);
    }
    const summary = bodies.get(other);
    for (const entry of summary?.ambient ?? []) {
      importedAmbient = importedAmbient.set(entry[0], entry[1]);
    }
    for (const entry of summary?.code ?? []) {
      importedCode = importedCode.set(entry[0], entry[1]);
    }
  }
  return {
    reached: reached,
    graphs: importedGraphs,
    interfaces: visible,
    ambient: importedAmbient,
    code: importedCode,
  };
}
/** The result of the check of one module: its checked form and its type graph. */
export type ModuleStep = {
  readonly checked: CheckedModule;
  readonly graph: TypeGraph;
};
/** Joins a module without its interface to the interface and its hash, which leaves out source spans. */
function withInterface(
  checked: Omit<CheckedModule, "interface" | "hash">,
  graph: TypeGraph,
  built: Result<ModuleInterface, InterfaceError>,
): ModuleStep {
  return {
    graph: graph,
    checked: {
      ...checked,
      interface: built,
      hash: built.ok ? built.value.hash : undefined,
    },
  };
}
/**
 * Builds the interface of a checked module again from its declarations and
 * solved modes. The reached modules moved their spans, so the interface payload
 * carries new spans. The module is not checked again.
 */
function refreshInterface(
  previous: ModuleStep,
  seen: ReachedModules,
): ModuleStep {
  const declarations = previous.checked.declarations;
  const solved = previous.checked.solved;
  const built = buildInterface(
    declarations,
    solved,
    seen.graphs,
    previous.graph,
  );
  return withInterface(previous.checked, previous.graph, built);
}
/**
 * Checks one module: its declarations, its type graph, its bodies, and its
 * interface. `driveProject` calls this step for each module that its policy
 * checks. `checkAnalysis` and `Program` both run `driveProject`, so a check
 * from scratch and a revision of the program give the same result.
 */
export function checkModuleStep(
  info: ModuleInfo,
  resolution: ModuleResolution,
  name: ModuleName,
  table: TypeTable,
  seen: ReachedModules,
  proofBudget: ProofBudget | undefined,
  config: ProjectConfig | undefined,
): ModuleStep {
  const activeProofBudget = proofBudget ?? newProofBudget();
  const matchingRules = config === undefined
    ? []
    : matchingArchitectureRules(config, name);
  const checkedExports = matchingRules.some((rule) =>
    rule.checkedExports !== undefined
  );
  const checkedDeclarations = checkModuleDeclarationsWithOptions(
    info,
    resolution,
    name,
    table,
    seen.graphs,
    checkedExports,
  );
  // A revision owns its finalized signatures. Never mutate a reused revision.
  const signatures = mapFrom(checkedDeclarations.values);
  const declarations: CheckArguments["declarations"] = {
    ...checkedDeclarations,
    values: signatures,
  };
  const forbidRedundantGuards = matchingRules.some((rule) =>
    rule.forbidRedundantGuards !== undefined
  );
  const requireSafeIntArithmetic = matchingRules.some((rule) =>
    rule.requireSafeIntArithmetic !== undefined
  );
  let bodyArgs: CheckArguments = {
    info: info,
    resolution: resolution,
    declarations: declarations,
    proofBudget: activeProofBudget,
    interfaces: seen.interfaces,
  };
  if (forbidRedundantGuards) {
    bodyArgs = { ...bodyArgs, forbidRedundantGuards: true };
  }
  if (requireSafeIntArithmetic) {
    bodyArgs = { ...bodyArgs, requireSafeIntArithmetic: true };
  }
  const bodies = checkModuleBodies(bodyArgs, signatures);
  const ambient = analyzeModuleAmbient({
    tree: info.tree,
    resolution: resolution,
    declarations: [
      ...[...bodies.functions.values()].map((fn) => ({
        id: fn.signature.id,
        exported: fn.signature.exported,
        root: fn.bodyNode,
        table: fn.table,
      })),
      ...[...bodies.constants.values()].map((constant) => ({
        id: constant.signature.id,
        exported: constant.signature.exported,
        root: constant.initNode,
        table: constant.table,
      })),
    ],
    imported: seen.ambient,
  });
  const archDiagnostics = config === undefined
    ? []
    : architectureRuleDiagnostics({
      module: name,
      rules: matchingRules,
      info: info,
      resolution: resolution,
      table: declarations.env.table,
      functions: bodies.functions.values(),
      constants: bodies.constants.values(),
      solved: bodies.solved,
      ambient: ambient,
      services: declarations.env.services,
    });
  const codeInput: CodeInput = {
    tree: info.tree,
    targets: resolution.targets,
    types: declarations.env.table,
    methodOf: (capability) => methodOf(declarations, capability),
    declarations: [
      ...[...bodies.functions.values()].map((fn) => ({
        id: fn.signature.id,
        parameters: fn.signature.parameters.flatMap((parameter) =>
          parameter.id === undefined ? [] : [parameter.id]
        ),
        root: fn.bodyNode,
        table: fn.table,
      })),
      ...[...bodies.constants.values()].map((constant) => ({
        id: constant.signature.id,
        parameters: undefined,
        root: constant.initNode,
        table: constant.table,
      })),
    ],
    imported: seen.code,
  };
  const code = summarizeCode(codeInput);
  const replay = replayDiagnostics({
    ...codeInput,
    summaries: code,
    services: declarations.env.services,
  });
  const graph = buildTypeGraph(declarations, bodies.solved);
  const checkedDiagnostics = [
    ...declarations.diagnostics,
    ...bodies.diagnostics,
    ...replay,
    ...archDiagnostics,
  ];
  const existing = [
    ...info.parseDiagnostics,
    ...resolution.diagnostics,
    ...checkedDiagnostics,
  ];
  const arrows = arrowDiagnostics({
    tree: info.tree,
    types: declarations.env.table,
    functions: bodies.functions.values(),
    constants: bodies.constants.values(),
    existing: existing,
    broken: (valueName) => info.index.byName.get(valueName)?.broken ?? false,
  });
  const inputs = inputAnnotationDiagnostics(
    bodies.functions.values(),
    declarations.env.table,
    [...existing, ...arrows],
  );
  return withInterface(
    {
      module: name,
      path: info.path,
      tree: info.tree,
      declarations: declarations,
      functions: bodies.functions,
      constants: bodies.constants,
      solved: bodies.solved,
      ambient: ambient,
      code: code,
      diagnostics: normalizeDiagnostics([
        ...checkedDiagnostics,
        ...arrows,
        ...inputs,
      ]),
    },
    graph,
    buildInterface(declarations, bodies.solved, seen.graphs, graph),
  );
}

/** Require omission only when an otherwise valid function generates the entry check. */
function inputAnnotationDiagnostics(
  functions: Iterable<FunctionBody>,
  table: TypeTable,
  existing: readonly Diagnostic[],
): Diagnostic[] {
  return [...functions].flatMap((fn) => {
    const signature = fn.signature;
    if (
      !signature.parameters.some((parameter) =>
        parameter.omittableUnknown !== undefined
      ) ||
      existing.some((diagnostic) =>
        diagnostic.span.source === signature.span.source &&
        diagnostic.span.start >= signature.span.start &&
        diagnostic.span.end <= signature.span.end
      )
    ) return [];
    const checked = checkedInputFlags(signature, table);
    return signature.parameters.flatMap((parameter, index) =>
      checked[index] && parameter.omittableUnknown !== undefined &&
        dataOnly(table, parameter.type.ref, "entry", false)
        ? [makeDiagnostic(
          "type-mismatch/016",
          "omit the `unknown` annotation for this checked entry input",
          parameter.omittableUnknown,
        )]
        : []
    );
  });
}
/** What the cache policy decides for one module. */
export type ModuleDecision =
  /** Check the module again. */
  | {
    readonly kind: "check";
  }
  /** Use the step of an earlier check as it is. */
  | {
    readonly kind: "reuse";
    readonly step: ModuleStep;
  }
  /** Use the earlier check, and build only the interface again. */
  | {
    readonly kind: "refresh";
    readonly step: ModuleStep;
  };
/**
 * The cache decisions of one project run. The driver does not know where the
 * policy keeps its steps. A decision type `D` lets the policy carry its own
 * data from `decide` to `settled` of the same module.
 */
export interface ModulePolicy<D extends ModuleDecision = ModuleDecision> {
  /** Called before each module, with the modules that it reaches among those done. */
  readonly decide: (
    name: ModuleName,
    info: ModuleInfo,
    seen: ReachedModules,
  ) => D;
  /** Called after each module with its result, decision, and exported bodies. */
  readonly settled: (
    name: ModuleName,
    step: ModuleStep,
    decision: D,
    bodies: ExportedBodies,
  ) => ModulePolicy<D>;
}
const CHECK_EVERY_MODULE: ModulePolicy = {
  decide: () => ({ kind: "check" }),
  settled: () => CHECK_EVERY_MODULE,
};
/**
 * Runs the modules of an analyzed project in topological order. A module sees
 * the finished interfaces of the modules that it reaches, with their modes.
 * `policy` decides for each module whether to check it, to reuse an earlier
 * step, or to build only its interface again.
 */
export function driveProject<D extends ModuleDecision>(
  analysis: Analysis,
  table: TypeTable,
  initialPolicy: ModulePolicy<D>,
): CheckedProject {
  let policy = initialPolicy;
  let graphs = emptyMap<string, TypeGraph>();
  let interfaces = emptyMap<string, ModuleInterface>();
  let bodies = emptyMap<string, ExportedBodies>();
  let modules = emptyMap<string, CheckedModule>();
  const diagnostics: Diagnostic[] = [...analysis.diagnostics];
  for (const name of analysis.project.order) {
    const info = analysis.project.modules.get(name);
    const resolution = analysis.resolutions.get(name);
    if (info === undefined || resolution === undefined) {
      continue;
    }
    const seen = reachedModules(
      analysis,
      name,
      graphs,
      interfaces,
      bodies,
    );
    const decision = policy.decide(name, info, seen);
    let step: ModuleStep;
    if (decision.kind === "check") {
      step = checkModuleStep(
        info,
        resolution,
        name,
        table,
        seen,
        undefined,
        analysis.project.config,
      );
    } else if (decision.kind === "refresh") {
      step = refreshInterface(decision.step, seen);
    } else {
      step = decision.step;
    }
    graphs = graphs.set(name, step.graph);
    if (step.checked.interface.ok) {
      interfaces = interfaces.set(name, step.checked.interface.value);
    }
    let exportedValues = emptySet<ValueId>();
    for (const entry of step.checked.declarations.values.values()) {
      if (entry.exported) exportedValues = exportedValues.add(entry.id);
    }
    const exported: ExportedBodies = {
      ambient: ambientSummaryOf(step.checked.ambient, exportedValues),
      code: mapFrom(
        [...step.checked.code].filter((entry) => exportedValues.has(entry[0])),
      ),
    };
    policy = policy.settled(name, step, decision, exported);
    bodies = bodies.set(name, exported);
    for (const diagnostic of step.checked.diagnostics) {
      diagnostics[diagnostics.length] = diagnostic;
    }
    modules = modules.set(name, step.checked);
  }
  const sorted = normalizeDiagnostics(diagnostics);
  return {
    analysis: analysis,
    table: table,
    modules: modules,
    diagnostics: sorted,
    blocked: blockedModules(analysis, modules, sorted),
  };
}
/** The modules that cannot be lowered: those with a diagnostic or in an import cycle. */
function blockedModules(
  analysis: Analysis,
  modules: ReadonlyMap<string, CheckedModule>,
  diagnostics: readonly Diagnostic[],
): Map<string, number> {
  let named = emptyMap<string, number>();
  for (const diagnostic of diagnostics) {
    const source = diagnostic.span.source;
    named = named.set(source, (named.get(source) ?? 0) + 1);
  }
  const cyclic = analysis.project.cyclic;
  let blocked = emptyMap<string, number>();
  for (const binding of modules) {
    const name = binding[0];
    const checked = binding[1];
    const count = Math.max(
      named.get(checked.path) ?? 0,
      checked.diagnostics.length,
      cyclic.has(name) ? 1 : 0,
    );
    if (count > 0) {
      blocked = blocked.set(name, count);
    }
  }
  return blocked;
}
export function checkAnalysis(analysis: Analysis): CheckedProject {
  return driveProject(analysis, TypeTable(), CHECK_EVERY_MODULE);
}
/**
 * Loads a project from the entry files (root-relative paths), resolves it, and
 * checks every module. A missing or malformed project file is an error value.
 * Every other problem is a diagnostic in the result.
 */
export function checkProject(
  host: SourceHost,
  root: ProjectRoot,
  entries: EntryPaths,
): Result<CheckedProject, ConfigError> {
  const analysis = analyzeProject(host, root, entries, undefined);
  if (!analysis.ok) {
    return analysis;
  }
  return { ok: true, value: checkAnalysis(analysis.value) };
}
