// The project configuration: the `effektive.json` reader, its validation, and the glob
// patterns of the import rules. The module loader in `project.ts` uses it.
import type { ModuleName } from "./ids.ts";
import type { ServiceId } from "./ir.ts";
import { isIdentifier } from "./lex.ts";
import { emptyMap } from "./runtime.ts";
import { type Diagnostic, makeDiagnostic } from "./diagnostics.ts";
import { isSourcePath, joinPath, type PathText } from "./paths.ts";
import {
  parseJson,
  type Result,
  type SourceHost,
  type SourceText,
  type Span,
} from "./source.ts";
import { errorMessage, isRecord, type Text } from "./util.ts";
export const CONFIG_FILE = "effektive.json";
type ImportRuleConfig = {
  /** Glob over root-relative module names, without `.eff`. */
  readonly from: string;
  /** Module-name globs. */
  readonly allow: readonly string[];
};
export type ArchitectureRuleConfig = {
  /** Glob over root-relative module names, without `.eff`. */
  readonly from: string;
  /** Require every exported declaration in matching modules to be pure with empty channels. */
  readonly pure?: true;
  /** Service patterns `<module-glob>#<service-or-*>` or `*` allowed for matching modules. */
  readonly allowServices?: readonly string[];
  /** Service patterns `<module-glob>#<service-or-*>` or `*` forbidden for matching modules. */
  readonly forbidServices?: readonly string[];
  /** Reject any exported declaration in matching modules that requires `Scope`. */
  readonly forbidScope?: true;
  /** Reject any exported declaration in matching modules that uses runtime `Clock` (`now`, `sleep`, `timeout`, `retry` with a `schedule`). */
  readonly forbidClock?: true;
  /** Reject any exported declaration in matching modules that uses runtime `Random` (`random`, `randomInt`). */
  readonly forbidRandom?: true;
  /** Reject any exported declaration in matching modules that calls `declassify` directly or transitively. */
  readonly forbidDeclassify?: true;
  /** Require every exported function in matching modules to write its `fails` clause. */
  readonly writtenContracts?: true;
  /** Reject `if` guards already guaranteed or contradicted by refined types and facts in scope. */
  readonly forbidRedundantGuards?: true;
  /** Reject exported functions whose parameters accept `unknown` (raw unparsed data). */
  readonly forbidUnknownInput?: true;
  /** Reject exported declarations that call `schemaDecode` directly or transitively. */
  readonly forbidSchemaDecode?: true;
  /** Apply checked entry validation to every explicitly-annotated data parameter of exported effectful functions. */
  readonly checkedExports?: true;
  /** Reject exported declarations in matching modules that require a service method without the `readonly` marker. */
  readonly readonlyServices?: true;
  /** Reject integer `+`, `-`, and `*` that the compiler cannot prove safe. */
  readonly requireSafeIntArithmetic?: true;
};
export type ProjectConfig = {
  /** The first matching rule controls a module. No rules leave imports unrestricted. */
  readonly imports?: readonly ImportRuleConfig[];
  /** Architectural constraints enforced across matching module globs. */
  readonly architecture?: readonly ArchitectureRuleConfig[];
  /** Emit phantom unique-symbol TypeScript brands on unsealed untagged nominal types. */
  readonly nominalBrands?: true;
};
type ConfigKey = string;
type ImportPermission = boolean;
type ImportTarget = string;
/** The cache key of a configuration. It lists every field, so a new field must be added here. */
export function configKey(config: ProjectConfig): ConfigKey {
  return JSON.stringify([
    config.imports?.map((rule) => [rule.from, ...rule.allow]) ?? null,
    config.architecture?.map((rule) => [
      rule.from,
      rule.pure ?? false,
      rule.allowServices ?? null,
      rule.forbidServices ?? null,
      rule.forbidScope ?? false,
      rule.forbidClock ?? false,
      rule.forbidRandom ?? false,
      rule.forbidDeclassify ?? false,
      rule.writtenContracts ?? false,
      rule.forbidRedundantGuards ?? false,
      rule.forbidUnknownInput ?? false,
      rule.forbidSchemaDecode ?? false,
      rule.checkedExports ?? false,
      rule.readonlyServices ?? false,
      rule.requireSafeIntArithmetic ?? false,
    ]) ?? null,
    config.nominalBrands ?? false,
  ]);
}
export type ConfigError = {
  readonly tag: "missing";
  readonly path: string;
} | {
  readonly tag: "unreadable";
  readonly path: string;
  readonly message: string;
} | {
  readonly tag: "malformed-json";
  readonly path: string;
  readonly message: string;
} | {
  readonly tag: "invalid-shape";
  readonly path: string;
  readonly message: string;
};
export function describeConfigError(error: ConfigError): Text {
  {
    const kind_1 = error.tag;
    if (kind_1 === "missing") {
      return `${error.path} does not exist; create it with the content \`{}\``;
    } else if (kind_1 === "unreadable") {
      return `${error.path} cannot be read: ${error.message}`;
    } else if (kind_1 === "malformed-json") {
      return `${error.path} is not valid JSON: ${error.message}`;
    } else if (kind_1 === "invalid-shape") {
      return `${error.path} is not a valid project file: ${error.message}`;
    }
    const unreachable: never = error;
    return unreachable;
  }
}
/** The span of the quoted key `"name"` at or after `from`, or an empty span at 0. */
function keySpan(text: string, name: string, from: number): Span {
  const quoted = JSON.stringify(name);
  const at = text.indexOf(quoted, from);
  return at === -1
    ? { source: CONFIG_FILE, start: 0, end: 0 }
    : { source: CONFIG_FILE, start: at, end: at + quoted.length };
}
const TOP_KEYS: readonly string[] = [
  "imports",
  "architecture",
  "nominalBrands",
];
const IMPORT_RULE_KEYS: readonly string[] = ["from", "allow"];
const ARCHITECTURE_RULE_KEYS: readonly string[] = [
  "from",
  "pure",
  "allowServices",
  "forbidServices",
  "forbidScope",
  "forbidClock",
  "forbidRandom",
  "forbidDeclassify",
  "writtenContracts",
  "forbidRedundantGuards",
  "forbidUnknownInput",
  "forbidSchemaDecode",
  "checkedExports",
  "readonlyServices",
  "requireSafeIntArithmetic",
];
const MODULE_SEGMENT_CHARACTERS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-";
export function validModuleSegment(part: string): boolean {
  for (const character of part) {
    if (!MODULE_SEGMENT_CHARACTERS.includes(character)) {
      return false;
    }
  }
  return part.length > 0;
}
function validModulePattern(pattern: string): boolean {
  const parts = pattern.split("/");
  if (
    parts.some((part) =>
      part === "" || part === "." || part === ".." ||
      (part.includes("*") && part !== "*" && part !== "**") ||
      (part !== "*" && part !== "**" && !validModuleSegment(part))
    )
  ) {
    return false;
  }
  const last = parts[parts.length - 1];
  return !isSourcePath(last);
}
function modulePatternMatches(pattern: string, module: string): boolean {
  const patterns = pattern.split("/");
  const parts = module.split("/");
  let memo = emptyMap<string, boolean>();
  function matches(patternIndex: number, partIndex: number): boolean {
    const key = `${patternIndex}:${partIndex}`;
    const known = memo.get(key);
    if (known !== undefined) {
      return known;
    }
    let result: boolean;
    if (patternIndex === patterns.length) {
      result = partIndex === parts.length;
    } else if (patterns[patternIndex] === "**") {
      result = matches(patternIndex + 1, partIndex) ||
        (partIndex < parts.length && matches(patternIndex, partIndex + 1));
    } else {
      result = partIndex < parts.length &&
        (patterns[patternIndex] === "*" ||
          patterns[patternIndex] === parts[partIndex]) &&
        matches(patternIndex + 1, partIndex + 1);
    }
    memo = memo.set(key, result);
    return result;
  }
  return matches(0, 0);
}
function validServicePattern(pattern: string): boolean {
  if (pattern === "*") return true;
  const hash = pattern.indexOf("#");
  if (hash <= 0 || hash !== pattern.lastIndexOf("#")) return false;
  const modPattern = pattern.slice(0, hash);
  const servicePart = pattern.slice(hash + 1);
  if (!validModulePattern(modPattern)) return false;
  return servicePart === "*" || isIdentifier(servicePart);
}
export function servicePatternMatches(
  pattern: string,
  serviceId: ServiceId,
): boolean {
  if (pattern === "*") return true;
  const raw = serviceId.startsWith("service:")
    ? serviceId.slice("service:".length)
    : serviceId;
  const idHash = raw.indexOf("#");
  const patternHash = pattern.indexOf("#");
  if (idHash <= 0 || patternHash <= 0) return false;
  const modName = raw.slice(0, idHash);
  const svcName = raw.slice(idHash + 1);
  const modPattern = pattern.slice(0, patternHash);
  const svcPattern = pattern.slice(patternHash + 1);
  return modulePatternMatches(modPattern, modName) &&
    (svcPattern === "*" || svcPattern === svcName);
}
export function matchingArchitectureRules(
  config: ProjectConfig,
  source: ModuleName,
): readonly ArchitectureRuleConfig[] {
  return config.architecture?.filter((rule) =>
    modulePatternMatches(rule.from, source)
  ) ?? [];
}
export function importAllowed(
  config: ProjectConfig,
  source: ModuleName,
  target: ImportTarget,
): ImportPermission {
  const rule = config.imports?.find((candidate) =>
    modulePatternMatches(candidate.from, source)
  );
  return rule === undefined ||
    rule.allow.some((pattern) => modulePatternMatches(pattern, target));
}
type ConfigResult = {
  readonly config: ProjectConfig;
  readonly diagnostics: readonly Diagnostic[];
};
/** Parses the text of `effektive.json`. Unknown keys give diagnostics. */
export function parseConfig(
  text: SourceText,
): Result<ConfigResult, ConfigError> {
  const parsed = parseJson(text);
  if (!parsed.ok) {
    return {
      ok: false,
      error: {
        tag: "malformed-json",
        path: CONFIG_FILE,
        message: errorMessage(parsed.error),
      },
    };
  }
  const data = parsed.value;
  function invalid(message: string): Result<ConfigResult, ConfigError> {
    return {
      ok: false,
      error: { tag: "invalid-shape", path: CONFIG_FILE, message: message },
    };
  }
  if (!isRecord(data)) {
    return invalid("the top level must be an object");
  }
  const diagnostics: Diagnostic[] = [];
  for (const key of Object.keys(data)) {
    if (key === "host") {
      diagnostics[diagnostics.length] = makeDiagnostic(
        "module/008",
        `the \`host\` key in ${CONFIG_FILE} is removed: import the layer in the host entry and supply it with \`Effect.provide\``,
        keySpan(text, key, 0),
      );
    } else if (!TOP_KEYS.includes(key)) {
      diagnostics[diagnostics.length] = makeDiagnostic(
        "module/001",
        `unknown key \`${key}\` in ${CONFIG_FILE}`,
        keySpan(text, key, 0),
      );
    }
  }
  const importsData = data["imports"];
  let imports: readonly ImportRuleConfig[] | undefined;
  if (importsData !== undefined) {
    if (!Array.isArray(importsData)) {
      return invalid("`imports` must be an array");
    }
    const rules: ImportRuleConfig[] = [];
    let ruleStart = keySpan(text, "imports", 0).start;
    for (const indexed of importsData.entries()) {
      const i = indexed[0];
      const entry = indexed[1];
      if (!isRecord(entry)) {
        return invalid(`imports entry ${i + 1} must be an object`);
      }
      const from = entry["from"];
      const allow = entry["allow"];
      if (typeof from !== "string") {
        return invalid(`imports entry ${i + 1} needs a string \`from\``);
      }
      if (!validModulePattern(from)) {
        return invalid(
          `imports entry ${i + 1} has an invalid \`from\` pattern \`${from}\``,
        );
      }
      if (
        !Array.isArray(allow) ||
        !allow.every((value) => typeof value === "string")
      ) {
        return invalid(`imports entry ${i + 1} needs a string array \`allow\``);
      }
      for (const pattern of allow) {
        if (!validModulePattern(pattern)) {
          return invalid(
            `imports entry ${
              i + 1
            } has an invalid \`allow\` pattern \`${pattern}\``,
          );
        }
      }
      const entryStart = keySpan(text, "from", ruleStart).start;
      for (const field of Object.keys(entry)) {
        if (!IMPORT_RULE_KEYS.includes(field)) {
          diagnostics[diagnostics.length] = makeDiagnostic(
            "module/001",
            `unknown key \`${field}\` in imports entry ${i + 1}`,
            keySpan(text, field, entryStart),
          );
        }
      }
      ruleStart = entryStart + 1;
      rules[rules.length] = { from: from, allow: allow };
    }
    imports = rules;
  }
  const architectureData = data["architecture"];
  let architecture: readonly ArchitectureRuleConfig[] | undefined;
  if (architectureData !== undefined) {
    if (!Array.isArray(architectureData)) {
      return invalid("`architecture` must be an array");
    }
    const rules: ArchitectureRuleConfig[] = [];
    let ruleStart = keySpan(text, "architecture", 0).start;
    for (const [i, entry] of architectureData.entries()) {
      if (!isRecord(entry)) {
        return invalid(`architecture entry ${i + 1} must be an object`);
      }
      const from = entry["from"];
      if (typeof from !== "string") {
        return invalid(`architecture entry ${i + 1} needs a string \`from\``);
      }
      if (!validModulePattern(from)) {
        return invalid(
          `architecture entry ${
            i + 1
          } has an invalid \`from\` pattern \`${from}\``,
        );
      }
      const pure = entry["pure"];
      if (pure !== undefined && typeof pure !== "boolean") {
        return invalid(`architecture entry ${i + 1} \`pure\` must be boolean`);
      }
      const forbidScope = entry["forbidScope"];
      if (forbidScope !== undefined && typeof forbidScope !== "boolean") {
        return invalid(
          `architecture entry ${i + 1} \`forbidScope\` must be boolean`,
        );
      }
      const forbidClock = entry["forbidClock"];
      if (forbidClock !== undefined && typeof forbidClock !== "boolean") {
        return invalid(
          `architecture entry ${i + 1} \`forbidClock\` must be boolean`,
        );
      }
      const forbidRandom = entry["forbidRandom"];
      if (forbidRandom !== undefined && typeof forbidRandom !== "boolean") {
        return invalid(
          `architecture entry ${i + 1} \`forbidRandom\` must be boolean`,
        );
      }
      const forbidDeclassify = entry["forbidDeclassify"];
      if (
        forbidDeclassify !== undefined && typeof forbidDeclassify !== "boolean"
      ) {
        return invalid(
          `architecture entry ${i + 1} \`forbidDeclassify\` must be boolean`,
        );
      }
      const writtenContracts = entry["writtenContracts"];
      if (
        writtenContracts !== undefined && typeof writtenContracts !== "boolean"
      ) {
        return invalid(
          `architecture entry ${i + 1} \`writtenContracts\` must be boolean`,
        );
      }
      const forbidRedundantGuards = entry["forbidRedundantGuards"];
      if (
        forbidRedundantGuards !== undefined &&
        typeof forbidRedundantGuards !== "boolean"
      ) {
        return invalid(
          `architecture entry ${
            i + 1
          } \`forbidRedundantGuards\` must be boolean`,
        );
      }
      const forbidUnknownInput = entry["forbidUnknownInput"];
      if (
        forbidUnknownInput !== undefined &&
        typeof forbidUnknownInput !== "boolean"
      ) {
        return invalid(
          `architecture entry ${i + 1} \`forbidUnknownInput\` must be boolean`,
        );
      }
      const forbidSchemaDecode = entry["forbidSchemaDecode"];
      if (
        forbidSchemaDecode !== undefined &&
        typeof forbidSchemaDecode !== "boolean"
      ) {
        return invalid(
          `architecture entry ${i + 1} \`forbidSchemaDecode\` must be boolean`,
        );
      }
      const checkedExports = entry["checkedExports"];
      if (
        checkedExports !== undefined &&
        typeof checkedExports !== "boolean"
      ) {
        return invalid(
          `architecture entry ${i + 1} \`checkedExports\` must be boolean`,
        );
      }
      const readonlyServices = entry["readonlyServices"];
      if (
        readonlyServices !== undefined &&
        typeof readonlyServices !== "boolean"
      ) {
        return invalid(
          `architecture entry ${i + 1} \`readonlyServices\` must be boolean`,
        );
      }
      const requireSafeIntArithmetic = entry["requireSafeIntArithmetic"];
      if (
        requireSafeIntArithmetic !== undefined &&
        typeof requireSafeIntArithmetic !== "boolean"
      ) {
        return invalid(
          `architecture entry ${
            i + 1
          } \`requireSafeIntArithmetic\` must be boolean`,
        );
      }
      const parseServiceList = (
        field: "allowServices" | "forbidServices",
      ): Result<readonly string[] | undefined, string> => {
        const value = entry[field];
        if (value === undefined) return { ok: true, value: undefined };
        if (
          !Array.isArray(value) ||
          !value.every((item) => typeof item === "string")
        ) {
          return {
            ok: false,
            error: `architecture entry ${
              i + 1
            } needs a string array \`${field}\``,
          };
        }
        for (const pattern of value) {
          if (!validServicePattern(pattern)) {
            return {
              ok: false,
              error: `architecture entry ${
                i + 1
              } has an invalid \`${field}\` pattern \`${pattern}\``,
            };
          }
        }
        return { ok: true, value: value };
      };
      const allowServices = parseServiceList("allowServices");
      if (!allowServices.ok) return invalid(allowServices.error);
      const forbidServices = parseServiceList("forbidServices");
      if (!forbidServices.ok) return invalid(forbidServices.error);
      const entryStart = keySpan(text, "from", ruleStart).start;
      for (const field of Object.keys(entry)) {
        if (!ARCHITECTURE_RULE_KEYS.includes(field)) {
          diagnostics[diagnostics.length] = makeDiagnostic(
            "module/001",
            `unknown key \`${field}\` in architecture entry ${i + 1}`,
            keySpan(text, field, entryStart),
          );
        }
      }
      ruleStart = entryStart + 1;
      let built: ArchitectureRuleConfig = { from: from };
      if (pure) built = { ...built, pure: true };
      if (allowServices.value !== undefined) {
        built = { ...built, allowServices: allowServices.value };
      }
      if (forbidServices.value !== undefined) {
        built = { ...built, forbidServices: forbidServices.value };
      }
      if (forbidScope) built = { ...built, forbidScope: true };
      if (forbidClock) built = { ...built, forbidClock: true };
      if (forbidRandom) built = { ...built, forbidRandom: true };
      if (forbidDeclassify) built = { ...built, forbidDeclassify: true };
      if (writtenContracts) built = { ...built, writtenContracts: true };
      if (forbidRedundantGuards) {
        built = { ...built, forbidRedundantGuards: true };
      }
      if (forbidUnknownInput) {
        built = { ...built, forbidUnknownInput: true };
      }
      if (forbidSchemaDecode) {
        built = { ...built, forbidSchemaDecode: true };
      }
      if (checkedExports) {
        built = { ...built, checkedExports: true };
      }
      if (readonlyServices) {
        built = { ...built, readonlyServices: true };
      }
      if (requireSafeIntArithmetic) {
        built = { ...built, requireSafeIntArithmetic: true };
      }
      rules[rules.length] = built;
    }
    architecture = rules;
  }
  const nominalBrandsData = data["nominalBrands"];
  if (
    nominalBrandsData !== undefined && typeof nominalBrandsData !== "boolean"
  ) {
    return invalid("`nominalBrands` must be boolean");
  }
  let config: ProjectConfig = {};
  if (imports !== undefined) config = { ...config, imports: imports };
  if (architecture !== undefined) {
    config = { ...config, architecture: architecture };
  }
  if (nominalBrandsData) {
    config = { ...config, nominalBrands: true };
  }
  return { ok: true, value: { config: config, diagnostics: diagnostics } };
}
/** Reads and parses `effektive.json` in the project root. */
export function readConfig(
  host: SourceHost,
  root: PathText,
): Result<ConfigResult, ConfigError> {
  const path = joinPath(root, CONFIG_FILE);
  const read = host.readText(path);
  if (!read.ok) {
    return {
      ok: false,
      error: read.error.tag === "not-found"
        ? { tag: "missing", path: path }
        : { tag: "unreadable", path: path, message: read.error.message },
    };
  }
  return parseConfig(read.value);
}
