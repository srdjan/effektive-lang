// @light-fp adapter
// The command line: `effektive check|build|watch [root] [flags]`.

import type { Result } from "../core/mod.ts";

export type ProjectCommand =
  | {
    readonly kind: "check";
    readonly root: string;
    readonly fix: boolean;
    readonly matrix: boolean;
  }
  | {
    readonly kind: "build";
    readonly root: string;
    readonly tsc: boolean;
  }
  | {
    readonly kind: "watch";
    readonly root: string;
    readonly tsc: boolean;
  };

export type Command = { readonly kind: "help" } | ProjectCommand;

export const USAGE = [
  "usage: effektive <command> [root] [flags]",
  "",
  "commands:",
  "  check [root] [--fix] [--matrix]       print diagnostics; --fix repairs arrows, record fields, requirement lists, and `unknown` annotations and writes missing contracts; --matrix prints the Axiomatic Design matrix",
  "  build [root] [--tsc]                  also write <module>.ts and <module>.ts.map",
  "  watch [root] [--tsc]                  build, then rebuild when a source changes",
  "",
  "root is the project directory with effektive.json. The default is the current directory.",
  "exit codes: 0 no diagnostics, 1 at least one diagnostic, 2 usage or configuration error, 3 internal error",
  "",
].join("\n");

/** The flag that adds the `deno check` stage to `build` and `watch`. */
const TSC_FLAG = "--tsc";

const FLAGS: Readonly<Record<string, readonly string[]>> = {
  check: ["--fix", "--matrix"],
  build: [TSC_FLAG],
  watch: [TSC_FLAG],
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
  if (name !== "check" && name !== "build" && name !== "watch") {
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
        },
      };
    case "build":
    case "watch":
      return {
        ok: true,
        value: { kind: name, root, tsc: flags.has(TSC_FLAG) },
      };
  }
}
