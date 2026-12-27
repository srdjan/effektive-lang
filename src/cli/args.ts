// @light-fp adapter
// The command line: `effektive check|build|watch|interface|diff|test [root] [flags]`,
// `effektive --help`, and `effektive --version`.

import type { Result } from "../core/mod.ts";

export type ProjectCommand =
  | {
    readonly kind: "check";
    readonly root: string;
    readonly fix: boolean;
    readonly json: boolean;
    readonly matrix: boolean;
    readonly pretty: boolean;
    readonly auditHost: boolean;
  }
  | {
    readonly kind: "build";
    readonly root: string;
    readonly tsc: boolean;
    readonly pretty: boolean;
  }
  | {
    readonly kind: "watch";
    readonly root: string;
    readonly tsc: boolean;
    readonly pretty: boolean;
  }
  | {
    readonly kind: "interface";
    readonly root: string;
  }
  | {
    readonly kind: "test";
    readonly root: string;
    readonly seed: number;
    readonly samples: number;
    readonly emit: string | undefined;
    readonly json: boolean;
    readonly paths: boolean;
    readonly caseFile: string | undefined;
  };

export type DiffCommand = {
  readonly kind: "diff";
  readonly before: string;
  readonly after: string;
  readonly failOnMajor: boolean;
  readonly host: boolean;
};

export type Command =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | ProjectCommand
  | DiffCommand;

export const USAGE = [
  "usage: effektive <command> [root] [flags]",
  "",
  "commands:",
  "  check [root] [--fix] [--json] [--matrix] [--pretty] [--audit-host]",
  "                                        print diagnostics; --fix repairs arrows, record fields, requirement lists, and `unknown` annotations and writes missing contracts; --json prints the diagnostics as one JSON object; --matrix prints the Axiomatic Design matrix; --pretty prints source excerpts and hints; --audit-host checks hand-written host TypeScript files for FFI type escapes",
  "  build [root] [--tsc] [--pretty]       also write <module>.ts and <module>.ts.map",
  "  watch [root] [--tsc] [--pretty]       build, then rebuild when a source changes",
  "  interface [root]                      print the canonical JSON contract interface snapshot",
  "  diff <before> [after] [--fail-on-major] [--host]",
  "                                        compare two projects or interface snapshots and classify SemVer changes; --host also reports as MAJOR a change that stops a TypeScript caller of the generated files",
  "  test [root] [--seed <N>] [--samples <N>] [--paths] [--emit <path>] [--case <file>] [--json]",
  "                                        run deterministic TestClock/Random/Arbitrary replay tests for exported functions; --paths also runs each service failure and decoded inputs; --case runs one export with the JSON arguments of a file",
  "  --version, -V                         print the version",
  "",
  "root is the project directory with effektive.json. The default is the current directory.",
  "exit codes: 0 no diagnostics, 1 at least one diagnostic, failing test, or breaking diff, 2 usage or configuration error, 3 internal error",
  "",
].join("\n");

/** The flag that adds the `deno check` stage to `build` and `watch`. */
const TSC_FLAG = "--tsc";
const PRETTY_FLAG = "--pretty";
const AUDIT_HOST_FLAG = "--audit-host";
const SEED_FLAG = "--seed";
const SAMPLES_FLAG = "--samples";
const EMIT_FLAG = "--emit";
const JSON_FLAG = "--json";
const PATHS_FLAG = "--paths";
const CASE_FLAG = "--case";

const DEFAULT_TEST_SEED = 1;
const DEFAULT_TEST_SAMPLES = 12;

const FLAGS: Readonly<Record<string, readonly string[]>> = {
  check: ["--fix", JSON_FLAG, "--matrix", PRETTY_FLAG, AUDIT_HOST_FLAG],
  build: [TSC_FLAG, PRETTY_FLAG],
  watch: [TSC_FLAG, PRETTY_FLAG],
  interface: [],
  diff: ["--fail-on-major", "--host"],
  test: [JSON_FLAG, PATHS_FLAG],
};

function parseWholeNumber(text: string): number | undefined {
  if (text.length === 0 || !/^\d+$/.test(text)) return undefined;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/** Parses the arguments. An error value holds the message for the user. */
export function parseArgs(args: readonly string[]): Result<Command, string> {
  const fail = (message: string): Result<Command, string> => ({
    ok: false,
    error: message,
  });
  if (args.length === 0) return fail("missing command");
  const [name, ...rest] = args;
  if (name === "--help" || name === "-h" || name === "help") {
    return { ok: true, value: { kind: "help" } };
  }
  if (name === "--version" || name === "-V") {
    return { ok: true, value: { kind: "version" } };
  }
  if (
    name !== "check" && name !== "build" && name !== "watch" &&
    name !== "interface" && name !== "diff" && name !== "test"
  ) {
    return fail(`unknown command \`${name}\``);
  }
  const allowed = FLAGS[name];
  const flags = new Set<string>();
  const positional: string[] = [];
  let seed = DEFAULT_TEST_SEED;
  let samples: number | undefined;
  let emit: string | undefined;
  let caseFile: string | undefined;

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (name === "test") {
      const valueFlag = (flag: string): string | undefined | null => {
        if (arg === flag) {
          const next = rest[i + 1];
          if (next === undefined) return null;
          i++;
          return next;
        }
        if (arg.startsWith(`${flag}=`)) {
          return arg.slice(flag.length + 1);
        }
        return undefined;
      };
      const seedRaw = valueFlag(SEED_FLAG);
      if (seedRaw !== undefined) {
        if (seedRaw === null || seedRaw.length === 0) {
          return fail("`--seed` requires a non-negative integer");
        }
        const parsed = parseWholeNumber(seedRaw);
        if (parsed === undefined) {
          return fail(
            `invalid \`--seed\` value \`${seedRaw}\`: expected a non-negative integer`,
          );
        }
        seed = parsed;
        continue;
      }
      const samplesRaw = valueFlag(SAMPLES_FLAG);
      if (samplesRaw !== undefined) {
        if (samplesRaw === null || samplesRaw.length === 0) {
          return fail("`--samples` requires a positive integer");
        }
        const parsed = parseWholeNumber(samplesRaw);
        if (parsed === undefined || parsed < 1) {
          return fail(
            `invalid \`--samples\` value \`${samplesRaw}\`: expected a positive integer`,
          );
        }
        samples = parsed;
        continue;
      }
      const emitRaw = valueFlag(EMIT_FLAG);
      if (emitRaw !== undefined) {
        if (emitRaw === null || emitRaw.length === 0) {
          return fail("`--emit` requires a file path or `-`");
        }
        emit = emitRaw;
        continue;
      }
      const caseRaw = valueFlag(CASE_FLAG);
      if (caseRaw !== undefined) {
        if (caseRaw === null || caseRaw.length === 0) {
          return fail("`--case` requires a file path");
        }
        caseFile = caseRaw;
        continue;
      }
    }
    if (arg.startsWith("-") && arg.length > 1) {
      if (!allowed.includes(arg)) {
        return fail(`unknown flag \`${arg}\` for \`${name}\``);
      }
      flags.add(arg);
    } else {
      positional.push(arg);
    }
  }
  if (name === "diff") {
    if (positional.length === 0) {
      return fail("`diff` needs a baseline project directory or snapshot file");
    }
    if (positional.length > 2) {
      return fail(`too many arguments: \`${positional.join(" ")}\``);
    }
    return {
      ok: true,
      value: {
        kind: "diff",
        before: positional[0]!,
        after: positional[1] ?? ".",
        failOnMajor: flags.has("--fail-on-major"),
        host: flags.has("--host"),
      },
    };
  }
  if (positional.length > 1) {
    return fail(`too many arguments: \`${positional.join(" ")}\``);
  }
  const root = positional[0] ?? ".";
  if (name === "check" && flags.has(JSON_FLAG)) {
    // Each of these flags writes its own text to stdout.
    const other = [PRETTY_FLAG, "--matrix", AUDIT_HOST_FLAG].find((flag) =>
      flags.has(flag)
    );
    if (other !== undefined) {
      return fail(`\`${JSON_FLAG}\` cannot be combined with \`${other}\``);
    }
  }
  switch (name) {
    case "check":
      return {
        ok: true,
        value: {
          kind: "check",
          root,
          fix: flags.has("--fix"),
          json: flags.has(JSON_FLAG),
          matrix: flags.has("--matrix"),
          pretty: flags.has(PRETTY_FLAG),
          auditHost: flags.has(AUDIT_HOST_FLAG),
        },
      };
    case "interface":
      return { ok: true, value: { kind: "interface", root } };
    case "test": {
      if (caseFile !== undefined) {
        const conflict = [
          flags.has(PATHS_FLAG) ? PATHS_FLAG : undefined,
          samples === undefined ? undefined : SAMPLES_FLAG,
          emit === undefined ? undefined : EMIT_FLAG,
        ].find((flag) => flag !== undefined);
        if (conflict !== undefined) {
          return fail(
            `\`${CASE_FLAG}\` cannot be combined with \`${conflict}\``,
          );
        }
      }
      return {
        ok: true,
        value: {
          kind: "test",
          root,
          seed,
          samples: samples ?? DEFAULT_TEST_SAMPLES,
          emit,
          json: flags.has(JSON_FLAG),
          paths: flags.has(PATHS_FLAG),
          caseFile,
        },
      };
    }
    case "build":
    case "watch":
      return {
        ok: true,
        value: {
          kind: name,
          root,
          tsc: flags.has(TSC_FLAG),
          pretty: flags.has(PRETTY_FLAG),
        },
      };
  }
}
