// Tests for the project file, module identity, the module graph, and cycles.

import { assert, assertEquals } from "@std/assert";
import { type Analysis, analyzeProject } from "../src/core/analyze.ts";
import { checkAnalysis } from "../src/core/check_project.ts";
import {
  checkProject,
  describeConfigError,
  joinPath,
  lowerProject,
  memoryHost,
  Program,
  type Project,
  type ProjectConfig,
} from "../src/core/frontend.ts";
import { main } from "../src/cli/main.ts";
import { memoryIo } from "./cli_helpers.ts";
import { loadProject } from "../src/core/project.ts";
import { importAllowed, parseConfig } from "../src/core/project_config.ts";
import { moduleNameOf, normalizeRelative } from "../src/core/paths.ts";
import { diskHost, listEffFiles } from "./helpers.ts";

function load(
  files: Record<string, string>,
  entries: readonly string[],
  root = "",
): Project {
  const result = loadProject(memoryHost(files), root, entries, undefined);
  assert(result.ok, JSON.stringify(result));
  return result.value;
}

function messages(project: Project): string[] {
  return project.diagnostics.map((d) =>
    `${d.span.source} ${d.code} ${d.message}`
  );
}

Deno.test("module names drop the extension and keep the path", () => {
  assertEquals(moduleNameOf("users.eff"), "users");
  assertEquals(moduleNameOf("example/log.eff"), "example/log");
  assertEquals(moduleNameOf("host/providers.effi"), "host/providers");
});

Deno.test("paths normalize against the root", () => {
  assertEquals(normalizeRelative("./a/../b.eff"), "b.eff");
  assertEquals(normalizeRelative("a//b.eff"), "a/b.eff");
  assertEquals(normalizeRelative("../x.eff"), undefined);
  assertEquals(normalizeRelative("/abs.eff"), undefined);
  assertEquals(normalizeRelative(""), undefined);
  assertEquals(joinPath("", "a.eff"), "a.eff");
  assertEquals(joinPath("p/", "a.eff"), "p/a.eff");
});

Deno.test("a missing effektive.json is an error value", () => {
  const result = loadProject(memoryHost({}), "proj", [], undefined);
  assert(!result.ok);
  assertEquals(result.error, { tag: "missing", path: "proj/effektive.json" });
  assertEquals(
    describeConfigError(result.error),
    "proj/effektive.json does not exist",
  );
});

Deno.test("a malformed effektive.json is an error value", () => {
  const result = parseConfig("{ not json");
  assert(!result.ok);
  assertEquals(result.error.tag, "malformed-json");
});

Deno.test("an effektive.json with the wrong shape is an error value", () => {
  for (
    const text of [
      "[]",
      '{"host": 3}',
      '{"host": {"a": 3}}',
      '{"host": {"a": {"interface": 1, "module": "./x.ts"}}}',
      '{"host": {"a": {"interface": "./a.effi"}}}',
    ]
  ) {
    const result = parseConfig(text);
    assert(!result.ok, text);
    assertEquals(result.error.tag, "invalid-shape", text);
  }
});

Deno.test("unknown keys in effektive.json are module diagnostics on the key", () => {
  const text = `{
  "extra": 1,
  "host": {
    "p": { "interface": "./p.effi", "module": "./p.ts", "colour": "red" }
  }
}`;
  const result = parseConfig(text);
  assert(result.ok);
  assertEquals(result.value.config.host.get("p"), {
    interfacePath: "p.effi",
    modulePath: "p.ts",
  });
  const found = result.value.diagnostics.map((d) => ({
    code: d.code,
    key: text.slice(d.span.start, d.span.end),
    source: d.span.source,
  }));
  assertEquals(found, [
    { code: "module/001", key: '"extra"', source: "effektive.json" },
    { code: "module/001", key: '"colour"', source: "effektive.json" },
  ]);
});

Deno.test("a host interface must be an .effi path inside the root", () => {
  const result = parseConfig(
    '{"host": {"a": {"interface": "../a.effi", "module": "./a.ts"}, "b": {"interface": "./b.eff", "module": "./b.ts"}}}',
  );
  assert(result.ok);
  assertEquals(result.value.config.host.size, 0);
  assertEquals(result.value.diagnostics.length, 2);
});

Deno.test("the examples form a graph with the service contract before its consumers", () => {
  const entries = listEffFiles("examples");
  assertEquals(entries, [
    "collections.eff",
    "log.eff",
    "main.eff",
    "pay.eff",
    "users-service.eff",
    "users.eff",
  ]);
  const result = loadProject(diskHost(), "examples", entries, undefined);
  assert(result.ok);
  const project = result.value;
  assertEquals(messages(project), []);
  assertEquals([...project.modules.keys()].sort(), [
    "collections",
    "host/providers",
    "log",
    "main",
    "pay",
    "users",
    "users-service",
  ]);
  const order = project.order;
  assertEquals(order.length, 7);
  assert(order.indexOf("users-service") < order.indexOf("users"));
  assert(order.indexOf("users") < order.indexOf("main"));
  assert(order.indexOf("host/providers") < order.indexOf("main"));
  assert(order.indexOf("users-service") < order.indexOf("host/providers"));
  assertEquals(project.graph.get("main"), [
    "host/providers",
    "users",
    "users-service",
  ]);
  assertEquals(project.graph.get("host/providers"), ["users-service"]);
  assertEquals(project.graph.get("users"), ["users-service"]);
  assertEquals(project.graph.get("users-service"), []);
});

Deno.test("the host import links to the interface file and keeps the import string", () => {
  const result = loadProject(diskHost(), "examples", ["main.eff"], undefined);
  assert(result.ok);
  const main = result.value.modules.get("main")!;
  assertEquals(
    main.links.map((l) => [l.target, l.label, l.isHost]),
    [
      ["users", "users", false],
      ["users-service", "users-service", false],
      ["host/providers", "host:providers", true],
    ],
  );
  assertEquals(result.value.modules.get("host/providers")!.tree.mode, "effi");
  assertEquals(
    result.value.modules.get("host/providers")!.path,
    "host/providers.effi",
  );
});

Deno.test("discovery follows imports from the entry files", () => {
  const project = load({
    "effektive.json": "{}",
    "a.eff": 'import { b } from "./sub/b.eff"\nexport const a = (): int => 1\n',
    "sub/b.eff":
      'import { c } from "../c.eff"\nexport const b = (): int => 1\n',
    "c.eff": "export const c = (): int => 1\n",
    "unused.eff": "export const u = (): int => 1\n",
  }, ["a.eff"]);
  assertEquals(messages(project), []);
  assertEquals(project.order, ["c", "sub/b", "a"]);
  assert(!project.modules.has("unused"));
});

Deno.test("the order does not depend on the entry order", () => {
  const files = {
    "effektive.json": "{}",
    "a.eff": 'import { b } from "./b.eff"\nexport const a = (): int => 1\n',
    "b.eff": "export const b = (): int => 1\n",
  };
  assertEquals(load(files, ["a.eff", "b.eff"]).order, ["b", "a"]);
  assertEquals(load(files, ["b.eff", "a.eff"]).order, ["b", "a"]);
});

Deno.test("an import cycle gives one diagnostic on an import in the cycle", () => {
  const project = load({
    "effektive.json": "{}",
    "a.eff": 'import { b } from "./b.eff"\nexport const a = (): int => 1\n',
    "b.eff": 'import { c } from "./c.eff"\nexport const b = (): int => 1\n',
    "c.eff": 'import { a } from "./a.eff"\nexport const c = (): int => 1\n',
    "d.eff": 'import { a } from "./a.eff"\nexport const d = (): int => 1\n',
  }, ["d.eff"]);
  assertEquals(messages(project), [
    "a.eff module/003 import cycle: a -> b -> c -> a",
  ]);
  assertEquals(project.diagnostics[0].span.start, 18);
  assertEquals(project.order.length, 4);
  assertEquals(project.order[3], "d");
});

Deno.test("a module that imports itself is a cycle", () => {
  const project = load({
    "effektive.json": "{}",
    "a.eff": 'import { a } from "./a.eff"\nexport const a = (): int => 1\n',
  }, ["a.eff"]);
  assertEquals(messages(project), ["a.eff module/003 a imports itself"]);
});

Deno.test("two separate cycles give two diagnostics", () => {
  const project = load({
    "effektive.json": "{}",
    "a.eff": 'import { b } from "./b.eff"\nexport const a = (): int => 1\n',
    "b.eff": 'import { a } from "./a.eff"\nexport const b = (): int => 1\n',
    "c.eff": 'import { d } from "./d.eff"\nexport const c = (): int => 1\n',
    "d.eff": 'import { c } from "./c.eff"\nexport const d = (): int => 1\n',
  }, ["a.eff", "c.eff"]);
  assertEquals(project.diagnostics.map((d) => d.code), [
    "module/003",
    "module/003",
  ]);
});

Deno.test("import problems are module diagnostics on the specifier", () => {
  const files = {
    "effektive.json":
      '{"host": {"known": {"interface": "./k.effi", "module": "./k.ts"}}}',
    "dir/main.eff": [
      'import { a } from "./lib"',
      'import { b } from "pkg"',
      'import { c } from "../../up.eff"',
      'import { d } from "./gone.eff"',
      'import { e } from "host:nothing"',
      'import { f } from "host:known"',
      "",
    ].join("\n"),
  };
  const project = load(files, ["dir/main.eff"]);
  assertEquals(
    project.diagnostics.map((d) => d.code),
    [
      "module/001",
      "module/001",
      "module/001",
      "module/002",
      "module/002",
      "module/002",
    ],
  );
  const text = files["dir/main.eff"];
  for (const d of project.diagnostics) {
    assert(text.slice(d.span.start, d.span.end).startsWith('"'));
    assertEquals(d.span.source, "dir/main.eff");
  }
});

Deno.test("a relative import resolves against the importing file", () => {
  const project = load({
    "effektive.json": "{}",
    "a/b/main.eff":
      'import { x } from "../../top.eff"\nexport const m = (): int => 1\n',
    "top.eff": "export const x = (): int => 1\n",
  }, ["a/b/main.eff"]);
  assertEquals(messages(project), []);
  assertEquals(project.order, ["top", "a/b/main"]);
});

Deno.test("a root path is joined to the paths that the host reads", () => {
  const project = load(
    {
      "proj/effektive.json": "{}",
      "proj/a.eff": "export const a = (): int => 1\n",
    },
    ["a.eff"],
    "proj",
  );
  assertEquals(messages(project), []);
  assertEquals([...project.modules.keys()], ["a"]);
});

Deno.test("an entry that cannot be read is a module diagnostic", () => {
  const project = load({ "effektive.json": "{}" }, [
    "gone.eff",
    "../x.eff",
    "notes.txt",
  ]);
  assertEquals(project.diagnostics.map((d) => d.code).sort(), [
    "module/001",
    "module/001",
    "module/002",
  ]);
});

Deno.test("two files with one module name conflict", () => {
  const project = load({
    "effektive.json":
      '{"host": {"h": {"interface": "./m.effi", "module": "./m.ts"}}}',
    "main.eff":
      'import { x } from "./m.eff"\nimport { y } from "host:h"\nexport const a = (): int => 1\n',
    "m.eff": "export const x = (): int => 1\n",
    "m.effi": "",
  }, ["main.eff"]);
  assertEquals(project.diagnostics.map((d) => d.code), ["module/001"]);
});

Deno.test("a module path with special characters is a module diagnostic", () => {
  const files = {
    "effektive.json": "{}",
    "main.eff": 'import { a } from "./a#b.eff"\n',
    "a#b.eff": "export const a: int = 1\n",
  };
  const project = load(files, ["main.eff"]);
  assertEquals(project.diagnostics.map((d) => d.code), ["module/001"]);
  assert(project.diagnostics[0].message.includes("a#b.eff"));
  assertEquals(project.modules.has("a#b"), false);
});

Deno.test("a chain of 10000 modules links without overflowing the stack", () => {
  const count = 10_000;
  const files: Record<string, string> = { "effektive.json": "{}" };
  for (let i = 0; i < count; i++) {
    const body = "export const v = (): int => 1\n";
    files[`m${i}.eff`] = i + 1 < count
      ? `import { v } from "./m${i + 1}.eff"\n${body}`
      : body;
  }
  const project = load(files, ["m0.eff"]);
  assertEquals(project.diagnostics.length, 0);
  assertEquals(project.order.length, count);
  assertEquals(project.order[0], `m${count - 1}`);
  assertEquals(project.order[count - 1], "m0");
});

Deno.test("an imports entry that is not an object is an error value", () => {
  const result = parseConfig('{"imports":[1]}');
  assert(!result.ok);
  assertEquals(result.error, {
    tag: "invalid-shape",
    path: "effektive.json",
    message: "imports entry 1 must be an object",
  });
});

function configDiagnostics(text: string) {
  const result = parseConfig(text);
  assert(result.ok, text);
  return result.value.diagnostics.map((d) => ({
    code: d.code,
    message: d.message,
    key: text.slice(d.span.start, d.span.end),
  }));
}

Deno.test("an unknown imports key is a module diagnostic on the key", () => {
  assertEquals(
    configDiagnostics(
      '{"imports":[{"from":"a/**","allow":["b/**"],"extra":1}]}',
    ),
    [{
      code: "module/001",
      message: "unknown key `extra` in imports entry 1",
      key: '"extra"',
    }],
  );
});

Deno.test("a host module outside the project root is a module diagnostic", () => {
  assertEquals(
    configDiagnostics(
      '{"host":{"p":{"interface":"./p.effi","module":"../x.ts"}}}',
    ),
    [{
      code: "module/001",
      message:
        "the module of host entry `p` must be a path inside the project root",
      key: '"module"',
    }],
  );
});

function configOf(text: string): ProjectConfig {
  const result = parseConfig(text);
  assert(result.ok, text);
  return result.value.config;
}

function fromPatternError(pattern: string): unknown {
  const result = parseConfig(
    JSON.stringify({ imports: [{ from: pattern, allow: [] }] }),
  );
  return result.ok ? "accepted" : result.error;
}

function invalidFromPattern(pattern: string) {
  return {
    tag: "invalid-shape",
    path: "effektive.json",
    message: `imports entry 1 has an invalid \`from\` pattern \`${pattern}\``,
  };
}

Deno.test("an empty from pattern is invalid", () => {
  assertEquals(fromPatternError(""), invalidFromPattern(""));
});

Deno.test("a from pattern with a dot part is invalid", () => {
  assertEquals(fromPatternError("./a"), invalidFromPattern("./a"));
});

Deno.test("a from pattern with a dot-dot part is invalid", () => {
  assertEquals(fromPatternError("../a"), invalidFromPattern("../a"));
});

Deno.test("a from pattern with a part outside the name characters is invalid", () => {
  assertEquals(fromPatternError("a@b"), invalidFromPattern("a@b"));
});

Deno.test("a double-star pattern does not match a module that its tail cannot reach", () => {
  const config = configOf(
    '{"imports":[{"from":"**/x","allow":["only"]}]}',
  );
  assertEquals(importAllowed(config, "y", "other"), true);
  assertEquals(importAllowed(config, "y/x", "other"), false);
  assertEquals(importAllowed(config, "y/x", "only"), true);
});

function checkedMessagesOf(files: Record<string, string>): string[] {
  const checked = checkProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    Object.keys(files),
  );
  if (!checked.ok) throw new Error(JSON.stringify(checked.error));
  return checked.value.diagnostics.map((d) => `${d.code} ${d.message}`);
}

function analysisOf(files: Record<string, string>): Analysis {
  const analyzed = analyzeProject(
    memoryHost({ "effektive.json": "{}", ...files }),
    "",
    Object.keys(files),
    undefined,
  );
  if (!analyzed.ok) throw new Error(JSON.stringify(analyzed.error));
  return analyzed.value;
}

const TWO_DRIVER_MODULES = {
  "a.eff": "const one = 1\n",
  "b.eff": "const two = 2\n",
};

Deno.test("a recursive function without a result annotation has an error type for its callers", () => {
  assertEquals(
    checkedMessagesOf({
      "m.eff": `type Int = int
const countdown = (n: Int) => {
  const rest = countdown(n - 1)
  "done"
}
const g = (): Int => countdown(1)
`,
    }),
    [
      "execution-mode/003 `countdown` is recursive, so it needs explicit parameter and result annotations",
    ],
  );
});

Deno.test("the driver skips a module that has no resolution", () => {
  const analysis = analysisOf(TWO_DRIVER_MODULES);
  const forged: Analysis = {
    ...analysis,
    resolutions: new Map(
      [...analysis.resolutions].filter(([name]) => name !== "b"),
    ),
  };
  assertEquals([...checkAnalysis(forged).modules.keys()], ["a"]);
});

Deno.test("the driver skips a module that has no module record", () => {
  const analysis = analysisOf(TWO_DRIVER_MODULES);
  const forged: Analysis = {
    ...analysis,
    project: {
      ...analysis.project,
      modules: new Map(
        [...analysis.project.modules].filter(([name]) => name !== "b"),
      ),
    },
  };
  assertEquals([...checkAnalysis(forged).modules.keys()], ["a"]);
});

Deno.test("B16: every module in an import cycle is blocked from lowering", () => {
  const files = {
    "effektive.json": "{}",
    "b.eff":
      'import { c } from "./c.eff"\nexport type I = int\nexport const b = (): I => 1\n',
    "c.eff": 'import { b, I } from "./b.eff"\nexport const c = (): I => b()\n',
  };
  const checked = checkProject(memoryHost(files), "", ["b.eff", "c.eff"]);
  assert(checked.ok, JSON.stringify(checked));
  assertEquals(
    checked.value.diagnostics.map((d) => d.code),
    ["module/003"],
  );
  assert(checked.value.blocked.has("b"), "b should be blocked");
  assert(checked.value.blocked.has("c"), "c should be blocked");

  const lowered = lowerProject(checked.value);
  assertEquals(lowered.get("b")?.ok, false);
  assertEquals(lowered.get("c")?.ok, false);

  const updated = Program("").update({ set: new Map(Object.entries(files)) });
  assert(updated.ok);
  assertEquals(updated.value.lowered("b")?.ok, false);
  assertEquals(updated.value.lowered("c")?.ok, false);
});

Deno.test("B16: 3-module cycle and self-cycle block all cycle members while healthy modules lower", async () => {
  const files = {
    "effektive.json": "{}",
    "a.eff":
      'import { b } from "./b.eff"\nexport type I = int\nexport const a = (): I => 1\n',
    "b.eff":
      'import { c } from "./c.eff"\nexport type I = int\nexport const b = (): I => 1\n',
    "c.eff": 'import { a, I } from "./a.eff"\nexport const c = (): I => a()\n',
    "self.eff":
      'import { x } from "./self.eff"\ntype I = int\nexport const x = (): I => 1\n',
    "ok.eff": "type I = int\nexport const ok = (): I => 1\n",
  };
  const checked = checkProject(
    memoryHost(files),
    "",
    ["a.eff", "b.eff", "c.eff", "self.eff", "ok.eff"],
  );
  assert(checked.ok, JSON.stringify(checked));
  for (const name of ["a", "b", "c", "self"]) {
    assert(checked.value.blocked.has(name), `${name} should be blocked`);
  }
  assert(!checked.value.blocked.has("ok"), "ok should not be blocked");

  const lowered = lowerProject(checked.value);
  for (const name of ["a", "b", "c", "self"]) {
    assertEquals(lowered.get(name)?.ok, false, name);
  }
  assertEquals(lowered.get("ok")?.ok, true);

  const root = "/proj";
  const m = memoryIo(
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => [`${root}/${path}`, text]),
    ),
  );
  const code = await main(["build", root], m.io);
  assertEquals(code, 1);
  const outputs = [...m.files.keys()]
    .map((path) => path.slice(root.length + 1))
    .filter((path) => path.endsWith(".ts") || path.endsWith(".ts.map"))
    .sort();
  assertEquals(outputs, ["ok.ts", "ok.ts.map"]);
});
