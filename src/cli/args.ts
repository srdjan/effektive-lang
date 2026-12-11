// @light-fp adapter
// The command line: `effektive check|build|watch|interface|diff [root] [flags]`.

import type { Result } from "../core/mod.ts";

export type ProjectCommand =
  | {
    readonly kind: "check";
    readonly root: string;
    readonly fix: boolean;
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
  };

export type DiffCommand = {
  readonly kind: "diff";
  readonly before: string;
  readonly after: string;
  readonly failOnMajor: boolean;
};

export type Command = { readonly kind: "help" } | ProjectCommand | DiffCommand;

export const USAGE = [
  "usage: effektive <command> [root] [flags]",
  "",
  "commands:",
  "  check [root] [--fix] [--matrix] [--pretty] [--audit-host]",
  "                                        print diagnostics; --fix repairs arrows, record fields, requirement lists, and `unknown` annotations and writes missing contracts; --matrix prints the Axiomatic Design matrix; --pretty prints source excerpts and hints; --audit-host checks hand-written host TypeScript files for FFI type escapes",
  "  build [root] [--tsc] [--pretty]       also write <module>.ts and <module>.ts.map",
  "  watch [root] [--tsc] [--pretty]       build, then rebuild when a source changes",
  "  interface [root]                      print the canonical JSON contract interface snapshot",
  "  diff <before> [after] [--fail-on-major]",
  "                                        compare two projects or interface snapshots and classify SemVer changes",
  "",
  "root is the project directory with effektive.json. The default is the current directory.",
  "exit codes: 0 no diagnostics, 1 at least one diagnostic or breaking diff, 2 usage or configuration error, 3 internal error",
  "",
].join("\n");

/** The flag that adds the `deno check` stage to `build` and `watch`. */
const TSC_FLAG = "--tsc";
const PRETTY_FLAG = "--pretty";
const AUDIT_HOST_FLAG = "--audit-host";

const FLAGS: Readonly<Record<string, readonly string[]>> = {
  check: ["--fix", "--matrix", PRETTY_FLAG, AUDIT_HOST_FLAG],
  build: [TSC_FLAG, PRETTY_FLAG],
  watch: [TSC_FLAG, PRETTY_FLAG],
  interface: [],
  diff: ["--fail-on-major"],
};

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
  if (
    name !== "check" && name !== "build" && name !== "watch" &&
    name !== "interface" && name !== "diff"
  ) {
    return fail(`unknown command \`${name}\``);
  }
  const allowed = FLAGS[name];
  const flags = new Set<string>();
  const positional: string[] = [];
  for (const arg of rest) {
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
      },
    };
  }
  if (positional.length > 1) {
    return fail(`too many arguments: \`${positional.join(" ")}\``);
  }
  const root = positional[0] ?? ".";
  switch (name) {
    case "check":
      return {
        ok: true,
        value: {
          kind: "check",
          root,
          fix: flags.has("--fix"),
          matrix: flags.has("--matrix"),
          pretty: flags.has(PRETTY_FLAG),
          auditHost: flags.has(AUDIT_HOST_FLAG),
        },
      };
    case "interface":
      return { ok: true, value: { kind: "interface", root } };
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
