// @light-fp adapter -- Public package facade with no compiler algorithms.
// The public API of the core. This file is a list of re-exports. The core is
// synchronous and does no I/O: it reads files only through `SourceHost`.

// The program with module cutoff.
export { diffFiles, Program, Revision, revisionDelta } from "./db.ts";
export type { ProgramChanges, RevisionDelta } from "./db.ts";
export type { TypeReader, TypeRef } from "./types.ts";

// The editor queries.
export { occurrenceAt, referencesAt } from "./editor_index.ts";
export {
  applySourceEdits,
  prepareRenameAt,
  renameAt,
  reviseWithEdits,
} from "./editor_rename.ts";
export { completionsAt } from "./editor_completion.ts";
export {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  semanticClassifications,
} from "./editor_tokens.ts";
export { definitionAt, documentSymbols, sourceHoverAt } from "./editor.ts";
export type { EditorSymbol, EditorSymbolKind } from "./editor.ts";
export { signatureHelpAt } from "./editor_signature.ts";

// The pipeline functions.
export { checkProject } from "./check_project.ts";
export type { CheckedProject } from "./check_project.ts";
export {
  analyzeArchitectureMatrix,
  formatArchitectureMatrix,
} from "./architecture_matrix.ts";
export type {
  ArchitectureMatrix,
  CapabilityAccess,
  CoupledPair,
  MatrixClassification,
  MatrixRow,
} from "./architecture_matrix.ts";
export {
  buildProjectInterface,
  diffProjectInterfaces,
  formatContractDiff,
  INTERFACE_SNAPSHOT_VERSION,
  parseProjectInterface,
  serializeProjectInterface,
} from "./contract_diff.ts";
export type {
  ChangeKind,
  ChangeLevel,
  ContractChange,
  ContractDiff,
  ContractErrorDecl,
  ContractMethodDecl,
  ContractPayload,
  ContractServiceDecl,
  ContractTypeDecl,
  ContractValueDecl,
  ModuleContract,
  ProjectInterface,
  SemVerBump,
} from "./contract_diff.ts";
export {
  formatReplayReport,
  generateReplayHarness,
  parseReplayReport,
} from "./replay_harness.ts";
export type {
  GeneratedReplayHarness,
  ReplayExportResult,
  ReplayHarnessOptions,
  ReplayReport,
} from "./replay_harness.ts";
export { lowerModule, lowerProject } from "./lower.ts";
export type { LowerError } from "./lower.ts";
export { serializeModule } from "./serialize.ts";
// The project file and the source host.
export { CONFIG_FILE, describeConfigError } from "./project_config.ts";
export {
  generatedHeader,
  generatedPathOf,
  generatedSourceOf,
  isRetiredInterfacePath,
  isSourcePath,
  joinPath,
  sourceMapPathOf,
} from "./paths.ts";
export type { Project } from "./project.ts";
export type { ConfigError, ProjectConfig } from "./project_config.ts";
export {
  caught,
  lineIndexOf,
  lineStarts,
  memoryHost,
  positionOf,
} from "./source.ts";
export type { ReadError, Result, SourceEdit, SourceHost } from "./source.ts";
export { compareText, errorMessage, isRecord } from "./util.ts";
export { sha256Hex } from "./sha256.ts";

// Diagnostics.
export {
  categoryOf,
  describeCode,
  makeDiagnostic,
  makeDiagnosticWithHint,
  makeDiagnosticWithRelated,
  normalizeDiagnostics,
  registeredCodes,
  repairCode,
} from "./diagnostics.ts";
export type { Diagnostic, DiagnosticCode, Severity } from "./diagnostics.ts";

// Deterministic native operations for shared host schemas.
export {
  decodeUriComponent,
  emptyMap,
  emptySet,
  hasProperty,
  indices,
  mapFrom,
  reverseIndices,
  timeValue as parseTimestamp,
} from "./runtime.ts";

// The lexer and the prelude names, for the highlighter of the playground.
export {
  contextualWordsOf,
  isFromKeyword,
  isKeywordKind,
  KEYWORDS,
  lex,
  OPERATOR_KINDS,
  TokenKind,
  tokenKind,
  TriviaKind,
} from "./lex.ts";
export { BUILTIN_TYPE_NAMES, PRELUDE_NAMES } from "./resolve.ts";

// The IR types.
export type * from "./ir.ts";
export { isClosedUnitId } from "./ir.ts";

export { inlayHintsAt } from "./editor_hints.ts";
export {
  arrowActionsAt,
  clauseActionsAt,
  contractActionsAt,
  repairActionsAt,
} from "./editor_actions.ts";
