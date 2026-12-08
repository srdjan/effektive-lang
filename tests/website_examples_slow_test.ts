// Slow test of the website examples. The sibling repository
// `../effektive/public/effektive-examples/` holds the examples that the website
// publishes. `fixtures/website-examples.json` lists each check unit: a project
// directory or a single file with its configuration and companion files. The
// test copies each unit into a temporary directory, runs `check` and then
// `build --tsc` through the CLI, and compares the diagnostics with the manifest.
// It never writes into the website copy. It is ignored when the sibling is absent.
//
// The test also checks the Effektive code panels of the website pages that the
// manifest key `panels` names. A unit is every panel with one `data-check` id,
// after the panels of its `data-check-requires` ids. A `// name.eff` line starts
// a file; a panel without one continues the file before it, or goes to the file
// that `files` names. A file with a prelude starts with the imports of the full
// example file, and the import statements of its panels become blanks.

import { assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { copyDirectory } from "./helpers.ts";
import { deno, type Run } from "./process_helpers.ts";
import { withTempDir } from "../scripts/lib.ts";

const REPOSITORY = fromFileUrl(new URL("../", import.meta.url));
const EXAMPLES = new URL(
  "../../effektive/public/effektive-examples/",
  import.meta.url,
);
const MANIFEST = new URL("../fixtures/website-examples.json", import.meta.url);

/** One check unit of the manifest. `diagnostics` holds the exact `check` diagnostic lines. */
interface Unit {
  readonly path: string;
  readonly kind: "project" | "file";
  readonly configuration?: unknown;
  readonly companions?: readonly string[];
  readonly diagnostics: readonly string[];
}

function examplesExist(): boolean {
  try {
    return Deno.statSync(EXAMPLES).isDirectory;
  } catch {
    return false;
  }
}

function effektive(args: readonly string[]): Promise<Run> {
  return deno(REPOSITORY, ["task", "effektive", ...args]);
}

/** The diagnostic lines of a run: every line that holds ` error ` or ` warning `. */
function diagnosticLines(run: Run): readonly string[] {
  return (run.stdout + run.stderr)
    .split("\n")
    .filter((line) => / (error|warning) /.test(line));
}

/** Copies the unit into `dir` and returns the directory that holds the project. */
function stage(unit: Unit, dir: string): string {
  if (unit.kind === "project") {
    copyDirectory(new URL(`${unit.path}/`, EXAMPLES), `${dir}/project`);
    return `${dir}/project`;
  }
  const project = `${dir}/project`;
  Deno.mkdirSync(project);
  Deno.writeTextFileSync(
    `${project}/effektive.json`,
    JSON.stringify(unit.configuration),
  );
  for (const name of [unit.path, ...(unit.companions ?? [])]) {
    const target = `${project}/${name}`;
    Deno.mkdirSync(target.slice(0, target.lastIndexOf("/")), {
      recursive: true,
    });
    Deno.copyFileSync(new URL(name, EXAMPLES), target);
  }
  return project;
}

if (!examplesExist()) {
  console.warn("website examples ignored: ../effektive/public is absent");
}

function isUnit(value: unknown): value is Unit {
  if (typeof value !== "object" || value === null) return false;
  const unit: Record<string, unknown> = { ...value };
  return typeof unit.path === "string" &&
    (unit.kind === "project" || unit.kind === "file") &&
    Array.isArray(unit.diagnostics) &&
    unit.diagnostics.every((line) => typeof line === "string") &&
    (unit.companions === undefined ||
      (Array.isArray(unit.companions) &&
        unit.companions.every((name) => typeof name === "string")));
}

/** The units of the manifest. A malformed manifest throws, so the test file fails at load. */
function readUnits(): readonly Unit[] {
  const manifest: unknown = JSON.parse(Deno.readTextFileSync(MANIFEST));
  const units: unknown = typeof manifest === "object" && manifest !== null &&
      "units" in manifest
    ? manifest.units
    : undefined;
  if (!Array.isArray(units) || !units.every(isUnit)) {
    throw new Error(`${MANIFEST.pathname} is not a list of units`);
  }
  return units;
}

const UNITS: readonly Unit[] = examplesExist() ? readUnits() : [];

Deno.test({
  name:
    "website examples: the manifest lists every example project and source file",
  ignore: !examplesExist(),
  fn: () => {
    const found: string[] = [];
    for (const entry of Deno.readDirSync(EXAMPLES)) {
      if (entry.isFile && entry.name.endsWith(".eff")) found.push(entry.name);
      if (entry.isDirectory && entry.name !== "host") found.push(entry.name);
    }
    assertEquals(found.sort(), UNITS.map((unit) => unit.path).sort());
  },
});

for (const unit of UNITS) {
  Deno.test({
    name:
      `website example ${unit.path} gives its listed diagnostics and builds`,
    fn: async () => {
      await withTempDir("eff-website-", async (dir) => {
        const project = stage(unit, dir);
        const checked = await effektive(["check", project]);
        assertEquals(
          diagnosticLines(checked),
          unit.diagnostics,
          checked.stderr,
        );
        assertEquals(checked.code, unit.diagnostics.length === 0 ? 0 : 1);
        if (unit.diagnostics.length > 0) return;
        const built = await effektive(["build", project, "--tsc"]);
        assertEquals(built.code, 0, built.stdout + built.stderr);
      });
    },
  });
}

const PAGES = new URL("../../effektive/public/", import.meta.url);

/** The manifest key `panels`. `diagnostics` holds the exact `check` diagnostic lines of a unit. */
interface Panels {
  readonly pages: Readonly<Record<string, readonly string[]>>;
  readonly configuration: unknown;
  readonly companions: readonly string[];
  readonly files: Readonly<Record<string, string>>;
  readonly preludes: Readonly<Record<string, string>>;
  readonly diagnostics: Readonly<Record<string, readonly string[]>>;
}

/** One code panel: its `data-check` id, its required ids, and its source text. */
interface Panel {
  readonly id: string;
  readonly requires: readonly string[];
  readonly code: string;
}

const isRecordOf = (
  value: unknown,
  item: (entry: unknown) => boolean,
): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value) &&
  Object.values(value).every(item);
const isString = (value: unknown): boolean => typeof value === "string";
const isStrings = (value: unknown): boolean =>
  Array.isArray(value) && value.every(isString);

function isPanels(value: unknown): value is Panels {
  if (typeof value !== "object" || value === null) return false;
  const panels: Record<string, unknown> = { ...value };
  return isRecordOf(panels.pages, isStrings) && isStrings(panels.companions) &&
    isRecordOf(panels.files, isString) &&
    isRecordOf(panels.preludes, isString) &&
    isRecordOf(panels.diagnostics, isStrings);
}

function readPanels(): Panels {
  const manifest: unknown = JSON.parse(Deno.readTextFileSync(MANIFEST));
  const panels: unknown = typeof manifest === "object" && manifest !== null &&
      "panels" in manifest
    ? manifest.panels
    : undefined;
  if (!isPanels(panels)) {
    throw new Error(`${MANIFEST.pathname} has no valid panels`);
  }
  return panels;
}

const unescapeHtml = (text: string): string =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"').replace(
      /&#x([0-9a-f]+);/gi,
      (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)),
    ).replace(
      /&#(\d+);/g,
      (_, code: string) => String.fromCodePoint(Number(code)),
    ).replaceAll("&amp;", "&");

/** The Effektive panels of a page, in page order. */
function pagePanels(page: string): readonly Panel[] {
  const html = Deno.readTextFileSync(new URL(page, PAGES));
  const panels: Panel[] = [];
  for (const figure of html.matchAll(/<figure([^>]*)>([\s\S]*?)<\/figure>/g)) {
    const id = /data-check="([^"]*)"/.exec(figure[1])?.[1];
    const code = /<code class="language-effektive">([\s\S]*?)<\/code>/.exec(
      figure[2],
    );
    if (id === undefined || code === null) continue;
    const requires = /data-check-requires="([^"]*)"/.exec(figure[1])?.[1];
    panels.push({
      id,
      requires: requires === undefined ? [] : requires.split(" "),
      code: unescapeHtml(code[1]),
    });
  }
  return panels;
}

const FILE_HEADER = /^\/\/ ([\w./-]+\.effi?)\s*$/;

/** Replaces each import statement with blanks of the same length, so line numbers stay. */
const blankImports = (text: string): string =>
  text.replace(
    /^imports? [\s\S]*? from "[^"]*"/gm,
    (statement) => statement.replace(/[^\n]/g, " "),
  );

/** The source files of a unit: `ids` in order, each with all its panels. */
function unitFiles(
  panels: readonly Panel[],
  ids: readonly string[],
  manifest: Panels,
): Map<string, string> {
  const files = new Map<string, string>();
  let current = "main.eff";
  for (const panel of ids.flatMap((id) => panels.filter((p) => p.id === id))) {
    current = manifest.files[panel.id] ?? current;
    const pieces: { name: string; text: string }[] = [];
    for (const line of panel.code.split("\n")) {
      current = FILE_HEADER.exec(line)?.[1] ?? current;
      const last = pieces.at(-1);
      if (last?.name === current) last.text += line + "\n";
      else pieces.push({ name: current, text: line + "\n" });
    }
    for (const { name, text } of pieces) {
      const prelude = manifest.preludes[name];
      files.set(
        name,
        (files.get(name) ?? prelude ?? "") +
          (prelude === undefined ? text : blankImports(text)),
      );
    }
  }
  return files;
}

const PANELS: Panels | undefined = examplesExist() ? readPanels() : undefined;
const ALL_PANELS: readonly Panel[] = PANELS === undefined
  ? []
  : Object.keys(PANELS.pages).flatMap(pagePanels);

Deno.test({
  name: "website panels: the manifest lists the panel ids of every page",
  ignore: PANELS === undefined,
  fn: () => {
    for (const [page, ids] of Object.entries(PANELS!.pages)) {
      assertEquals([...new Set(pagePanels(page).map((p) => p.id))], ids);
    }
  },
});

for (const id of Object.values(PANELS?.pages ?? {}).flat()) {
  Deno.test({
    name: `website panel ${id} gives its listed diagnostics`,
    fn: async () => {
      const manifest = PANELS!;
      const requires = ALL_PANELS.filter((p) => p.id === id).flatMap((p) =>
        p.requires
      );
      await withTempDir("eff-panel-", async (dir) => {
        Deno.writeTextFileSync(
          `${dir}/effektive.json`,
          JSON.stringify(manifest.configuration),
        );
        for (const name of manifest.companions) {
          Deno.mkdirSync(`${dir}/${name}`.replace(/\/[^/]*$/, ""), {
            recursive: true,
          });
          Deno.copyFileSync(new URL(name, EXAMPLES), `${dir}/${name}`);
        }
        const files = unitFiles(
          ALL_PANELS,
          [...new Set(requires), id],
          manifest,
        );
        for (const [name, text] of files) {
          Deno.writeTextFileSync(`${dir}/${name}`, text);
        }
        const checked = await effektive(["check", dir]);
        const expected = manifest.diagnostics[id] ?? [];
        assertEquals(
          diagnosticLines(checked),
          expected,
          [...files].map(([name, text]) => `// ${name}\n${text}`).join("\n"),
        );
        assertEquals(checked.code, expected.length === 0 ? 0 : 1);
      });
    },
  });
}
