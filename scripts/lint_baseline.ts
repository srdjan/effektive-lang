// @light-fp adapter -- runs deno lint and reads the baseline file
// Fails when a file has more reports of a rule than the baseline records.
// After you remove reports, record the lower counts: deno task lint --write
const BASELINE = "scripts/lint_baseline.json";

type Counts = Record<string, Record<string, number>>;

type Report = {
  readonly errors: readonly unknown[];
  readonly diagnostics: readonly {
    readonly filename: string;
    readonly code: string;
    readonly message: string;
    readonly range: { readonly start: { readonly line: number } };
  }[];
};

const { stdout } = await new Deno.Command("deno", {
  args: ["lint", "--json"],
  stderr: "inherit",
}).output();
const report: Report = JSON.parse(new TextDecoder().decode(stdout));
const root = `${Deno.cwd()}/`;
const found = report.diagnostics.map((item) => ({
  file: item.filename.replace("file://", "").replace(root, ""),
  line: item.range.start.line,
  rule: item.code,
  message: item.message,
}));

const current: Counts = {};
for (const { file, rule } of found) {
  const rules = current[file] ??= {};
  rules[rule] = (rules[rule] ?? 0) + 1;
}

if (Deno.args.includes("--write")) {
  const sorted = Object.entries(current).toSorted(([a], [b]) => a < b ? -1 : 1);
  await Deno.writeTextFile(
    BASELINE,
    JSON.stringify(Object.fromEntries(sorted), null, 2) + "\n",
  );
}

const baseline: Counts = JSON.parse(await Deno.readTextFile(BASELINE));
const countOf = (counts: Counts, file: string, rule: string): number =>
  counts[file]?.[rule] ?? 0;
const raised = found.filter(({ file, rule }) =>
  countOf(current, file, rule) > countOf(baseline, file, rule)
);
for (const { file, line, rule, message } of raised) {
  const now = countOf(current, file, rule);
  const allowed = countOf(baseline, file, rule);
  console.error(
    `${file}:${line} ${rule} (${now}, baseline ${allowed}): ${message}`,
  );
}
for (const error of report.errors) console.error(error);
console.log(`${found.length} reports, ${raised.length} over the baseline.`);
Deno.exit(raised.length + report.errors.length === 0 ? 0 : 1);
