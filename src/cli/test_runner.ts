// @light-fp adapter
// `effektive test`: synthesize a deterministic Effect 4.1.2 TestClock / Random
// / Arbitrary replay harness for a checked project and run it offline in an
// isolated temporary directory (or emit it via `--emit <path>`).

import {
  emitModuleWithOptions,
  formatReplayReport,
  generateReplayHarness,
  type ModuleIR,
  parseReplayReport,
  type Revision,
} from "../core/mod.ts";
import type { CheckedProject } from "../core/mod.ts";
import type { HostIo } from "../host/io.ts";
import { containedProjectPath } from "../host/workspace.ts";
import { tscConfig, tscLock } from "./tsc.ts";

const HARNESS_ENTRY = "__effektive_replay_harness.ts";

export interface TestRunOptions {
  readonly seed: number;
  readonly samples: number;
  readonly emit: string | undefined;
  readonly json: boolean;
  readonly paths: boolean;
}

const EXIT_OK = 0;
const EXIT_DIAGNOSTICS = 1;
const EXIT_USAGE = 2;
const EXIT_INTERNAL = 3;

function stripLeadingDotSlash(path: string): string {
  let cleaned = path;
  while (cleaned.startsWith("./")) cleaned = cleaned.slice(2);
  return cleaned;
}

function modulePrefixForEmit(emitRelative: string): string {
  const parts = emitRelative.split("/");
  const depth = parts.length - 1;
  if (depth <= 0) return ".";
  return Array.from({ length: depth }, () => "..").join("/");
}

/**
 * Generates and runs (or emits) the deterministic replay harness for `revision`.
 * Assumes `revision` already passed static typechecking with zero diagnostics.
 */
export async function runReplayTest(
  io: HostIo,
  root: string,
  revision: Revision,
  options: TestRunOptions,
): Promise<number> {
  const checkedModules = new Map<
    string,
    NonNullable<ReturnType<Revision["checkedModule"]>>
  >();
  const irModules = new Map<string, ModuleIR>();
  const emittedFiles: Record<string, string> = {};

  for (const name of revision.moduleNames()) {
    const checked = revision.checkedModule(name);
    const lowered = revision.lowered(name);
    if (checked === undefined || lowered === undefined || !lowered.ok) {
      io.stderr(`effektive: cannot lower module \`${name}\` for replay test\n`);
      return EXIT_INTERNAL;
    }
    checkedModules.set(name, checked);
    irModules.set(name, lowered.value);
    if (options.emit === undefined) {
      const emitted = emitModuleWithOptions(
        lowered.value,
        revision.config.nominalBrands ? { nominalBrands: true } : {},
      );
      if (!emitted.ok) {
        io.stderr(
          `effektive: cannot emit module \`${name}\`: ${emitted.error.message}\n`,
        );
        return EXIT_INTERNAL;
      }
      emittedFiles[`${name}.ts`] = emitted.value.text;
    }
  }

  const checkedView: Pick<CheckedProject, "modules"> = {
    modules: checkedModules,
  };

  const harnessOptions = {
    seed: options.seed,
    samples: options.samples,
    paths: options.paths,
    modulePrefix: ".",
  };

  if (options.emit !== undefined) {
    if (options.emit === "-") {
      const harness = generateReplayHarness(
        checkedView,
        irModules,
        harnessOptions,
      );
      io.stdout(`${harness.code}\n`);
      return EXIT_OK;
    }
    const cleanRelative = stripLeadingDotSlash(options.emit);
    const target = containedProjectPath(io.fs, root, cleanRelative);
    if (!target.ok) {
      io.stderr(
        `effektive: cannot write ${options.emit}: ${target.error.message}\n`,
      );
      return EXIT_USAGE;
    }
    const harness = generateReplayHarness(checkedView, irModules, {
      ...harnessOptions,
      modulePrefix: modulePrefixForEmit(cleanRelative),
    });
    const written = io.fs.writeText(target.value, `${harness.code}\n`);
    if (!written.ok) {
      io.stderr(
        `effektive: cannot write ${options.emit}: ${written.error.message}\n`,
      );
      return EXIT_INTERNAL;
    }
    io.stderr(
      `wrote replay harness to ${options.emit} (${harness.runnableCount} runnable, ${harness.skippedCount} skipped)\n`,
    );
    return EXIT_OK;
  }

  if (io.denoRun === undefined) {
    io.stderr(
      "effektive: replay execution is not available in this host environment\n",
    );
    return EXIT_INTERNAL;
  }

  const harness = generateReplayHarness(
    checkedView,
    irModules,
    harnessOptions,
  );
  emittedFiles[HARNESS_ENTRY] = `${harness.code}\n`;

  const run = await io.denoRun({
    files: emittedFiles,
    entry: HARNESS_ENTRY,
    config: tscConfig(),
    lock: tscLock(),
  });
  if (!run.ok) {
    io.stderr(`effektive: cannot run replay harness: ${run.error.message}\n`);
    return EXIT_INTERNAL;
  }
  if (run.value.code !== 0) {
    const detail = run.value.stderr.trim() || run.value.stdout.trim() ||
      `exit code ${run.value.code}`;
    io.stderr(`effektive: replay harness crashed:\n${detail}\n`);
    return EXIT_INTERNAL;
  }

  const parsed = parseReplayReport(run.value.stdout);
  if (!parsed.ok) {
    io.stderr(`effektive: ${parsed.error}\n`);
    return EXIT_INTERNAL;
  }

  if (options.json) {
    io.stdout(`${JSON.stringify(parsed.value, null, 2)}\n`);
  } else {
    io.stdout(formatReplayReport(parsed.value));
  }
  return parsed.value.failed === 0 ? EXIT_OK : EXIT_DIAGNOSTICS;
}
