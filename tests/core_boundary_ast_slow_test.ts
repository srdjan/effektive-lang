// Guard the core and its entry points with the pinned TypeScript parser.
// TypeScript reads environment variables at import time, so this file runs in
// the slow suite. Walk the source tree so the guard also works without git.

import { assertEquals } from "@std/assert";
import ts from "typescript";

const ROOT = new URL("../", import.meta.url);

function sourceOf(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

function relativeSpecifier(specifier: string): boolean {
  return specifier.startsWith("./") || specifier.startsWith("../");
}

/** The module expression of a static, dynamic, or type-only import or export. */
function moduleExpression(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return node.argument.literal;
  }
  if (ts.isCallExpression(node)) {
    const target = node.expression;
    if (
      target.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(target) && target.text === "require")
    ) return node.arguments[0] ?? target;
  }
  return undefined;
}

function unwrap(expression: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isNonNullExpression(expression) || ts.isSatisfiesExpression(expression)
  ) return unwrap(expression.expression);
  return expression;
}

function hostUse(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) {
    const parent = node.parent;
    if (
      (ts.isPropertyAccessExpression(parent) ||
        ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) ||
        ts.isMethodSignature(parent)) &&
      parent.name === node
    ) return undefined;
    switch (node.text) {
      case "Deno":
      case "console":
        return `${node.text}.`;
      case "setTimeout":
      case "setInterval":
      case "globalThis":
        return node.text;
      case "fetch":
        return "fetch(";
    }
  }
  if (
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
  ) {
    const base = unwrap(node.expression);
    if (!ts.isIdentifier(base)) return undefined;
    const key = ts.isPropertyAccessExpression(node) ? node.name.text : (
      ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined
    );
    const member = `${base.text}.${key}`;
    if (["Date.now", "Math.random", "performance.now"].includes(member)) {
      return member;
    }
  }
  return undefined;
}

interface Scan {
  readonly specifiers: readonly string[];
  readonly violations: readonly string[];
}

function scanSource(path: string, text: string): Scan {
  const source = sourceOf(path, text);
  const specifiers: string[] = [];
  const violations = new Set<string>();
  function visit(node: ts.Node): void {
    const imported = moduleExpression(node);
    if (imported !== undefined) {
      if (ts.isStringLiteralLike(imported)) {
        specifiers.push(imported.text);
        if (!relativeSpecifier(imported.text)) {
          violations.add(`${path} imports non-relative "${imported.text}"`);
        }
      } else {
        const line =
          source.getLineAndCharacterOfPosition(imported.getStart()).line + 1;
        violations.add(`${path}:${line} imports a non-literal module`);
      }
    }
    const host = hostUse(node);
    if (host !== undefined) {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line +
        1;
      violations.add(`${path}:${line} uses ${host}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { specifiers, violations: [...violations] };
}

function violationsOf(path: string, text: string): readonly string[] {
  return scanSource(path, text).violations;
}

async function sourceFiles(directory: string, found: string[]): Promise<void> {
  for await (const entry of Deno.readDir(new URL(directory, ROOT))) {
    const path = `${directory}${entry.name}`;
    if (entry.isDirectory) await sourceFiles(`${path}/`, found);
    else if (entry.isFile && path.endsWith(".ts")) found.push(path);
  }
}

Deno.test("src/core uses no host API, no global API, and no non-relative import", async () => {
  const files: string[] = [];
  await sourceFiles("src/core/", files);
  files.sort();
  // Guard against a walk that finds nothing and so proves nothing.
  assertEquals(files.length > 20, true, `only ${files.length} files`);
  const violations: string[] = [];
  for (const path of files) {
    const text = await Deno.readTextFile(new URL(path, ROOT));
    violations.push(...violationsOf(path, text));
  }
  assertEquals(violations, []);
});

Deno.test("the boundary scan reports each forbidden name and each non-relative import", () => {
  const names = [
    "Deno.readTextFile(p)",
    "console.log(1)",
    "Date.now()",
    "Math.random()",
    "performance.now()",
    "setTimeout(f, 1)",
    "setInterval(f, 1)",
    "fetch(url)",
    "globalThis.x",
  ];
  for (const name of names) {
    assertEquals(
      violationsOf("a.ts", `const x = ${name};`).length,
      1,
      name,
    );
  }
  for (
    const line of [
      'import { a } from "@std/assert";',
      'import "npm:left-pad";',
      'export { b } from "node:fs";',
      'const m = await import("jsr:@std/path");',
    ]
  ) {
    assertEquals(violationsOf("a.ts", line).length, 1, line);
  }
  assertEquals(
    violationsOf(
      "a.ts",
      'import { a } from "./a.ts";\nexport * from "../b.ts";',
    ),
    [],
  );
});

Deno.test("the boundary scan skips comments, string literals, templates, and regular expressions", () => {
  const text = [
    "// Deno.readTextFile is only named here",
    "/* console.log\n globalThis */",
    'const a = "Deno.x and fetch(y)";',
    "const b = 'it\\'s Date.now()';",
    "const c = `emits .await then Math.random() ${1 + 1} done`;",
    'const d = /"|setTimeout/g;',
    "const e = x.fetch(1) / 2 / 3;",
    "const f = 10 / 2; const g = 'ok';",
  ].join("\n");
  assertEquals(violationsOf("a.ts", text), []);
  // Code inside `${...}` still counts, even when it has braces of its own.
  const nested = "const h = `a ${ {k: 1}.k + Date.now() } b`;";
  assertEquals(violationsOf("a.ts", nested).length, 1);
  // A violation after a literal on the same line still counts.
  assertEquals(
    violationsOf("a.ts", 'const i = "x"; console.log(i);').length,
    1,
  );
});

Deno.test("the boundary scan recognizes commented host access", () => {
  assertEquals(
    violationsOf("a.ts", "Deno /* note */ .readTextFile(path);"),
    ["a.ts:1 uses Deno."],
  );
});

Deno.test("the boundary scan recognizes external import assignments", () => {
  assertEquals(
    violationsOf("a.ts", 'import fs = require("node:fs");'),
    ['a.ts imports non-relative "node:fs"'],
  );
});

Deno.test("the boundary scan ignores returned regular expressions", () => {
  assertEquals(
    violationsOf("a.ts", "function f() { return /setTimeout/; }"),
    [],
  );
});

Deno.test("the boundary scan ignores host names used as type members", () => {
  assertEquals(
    violationsOf(
      "a.ts",
      "type Reader = { fetch: () => string; Deno: string; console(): string };",
    ),
    [],
  );
});

Deno.test("the boundary scan finds nested and indirect syntax", () => {
  assertEquals(
    violationsOf(
      "a.ts",
      [
        "function f() {",
        '  const time = `now: ${(Date)["now"]()}`;',
        "  return () => import(specifier);",
        "}",
        'type Source = import("node:fs").Dir;',
      ].join("\n"),
    ),
    [
      "a.ts:2 uses Date.now",
      "a.ts:3 imports a non-literal module",
      'a.ts imports non-relative "node:fs"',
    ],
  );
});

Deno.test("the frontend and source queries cannot reach TypeScript output or host adapters", async () => {
  const visited = new Set<string>();
  async function visit(file: URL): Promise<void> {
    if (visited.has(file.href)) return;
    visited.add(file.href);
    assertEquals(
      /\/(?:emit|host)\/|\/typescript\.ts$/.test(file.pathname),
      false,
      file.pathname,
    );
    const { specifiers } = scanSource(
      file.pathname,
      await Deno.readTextFile(file),
    );
    for (const specifier of specifiers) await visit(new URL(specifier, file));
  }
  await visit(new URL("src/core/frontend.ts", ROOT));
  assertEquals(visited.size > 30, true);
  const files: string[] = [];
  await sourceFiles("src/core/", files);
  for (const path of files.filter((p) => /\/editor[^/]*\.ts$/.test(p))) {
    for (
      const specifier of scanSource(
        path,
        await Deno.readTextFile(new URL(path, ROOT)),
      )
        .specifiers
    ) {
      assertEquals(
        /emit\/|typescript\.ts|mod\.ts/.test(specifier),
        false,
        `${path}: ${specifier}`,
      );
    }
  }
});

Deno.test("host, CLI, LSP and playground adapters use public core entry points", async () => {
  const files: string[] = [];
  for (
    const directory of ["src/host/", "src/cli/", "src/lsp/", "playground/src/"]
  ) await sourceFiles(directory, files);
  const core = new URL("src/core/", ROOT).href;
  let checked = 0;
  for (const path of files) {
    const file = new URL(path, ROOT);
    for (
      const specifier of scanSource(path, await Deno.readTextFile(file))
        .specifiers
    ) {
      const imported = new URL(specifier, file).href;
      if (!imported.startsWith(core)) continue;
      checked++;
      assertEquals(
        /^(?:frontend|typescript|mod)\.ts$/.test(imported.slice(core.length)),
        true,
        `${path}: ${specifier}`,
      );
    }
  }
  assertEquals(checked > 20, true);
});

// Ratchet: a test imports a name from an entry point when an entry point exports
// it. Only a name that no entry point exports may come from a private module.

/** The modules whose imports are always allowed: the entry points and the three justified private ones. */
const ALLOWED_MODULES: ReadonlySet<string> = new Set([
  "frontend.ts",
  "typescript.ts",
  "mod.ts",
  "ir.ts",
  "validate/index.ts",
  "validate_project.ts",
]);

/** The names declared or listed by an entry point file, in file order. */
function entryNamesOf(text: string): string[] {
  const names: string[] = [];
  for (const node of sourceOf("entry.ts", text).statements) {
    if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        names.push(...clause.elements.map((element) => element.name.text));
      }
      continue;
    }
    const exported = ts.canHaveModifiers(node) &&
      ts.getModifiers(node)?.some((item) =>
        item.kind === ts.SyntaxKind.ExportKeyword
      );
    if (!exported) continue;
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          names.push(declaration.name.text);
        }
      }
    } else if (
      ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node)
    ) {
      if (node.name !== undefined) names.push(node.name.text);
    }
  }
  return names;
}

function privateImportsOf(
  path: string,
  text: string,
  entry: ReadonlySet<string>,
): string[] {
  const found: string[] = [];
  const file = new URL(path, ROOT);
  const core = new URL("src/core/", ROOT).href;
  for (const node of sourceOf(path, text).statements) {
    if (
      !ts.isImportDeclaration(node) ||
      !ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      continue;
    }
    const specifier = node.moduleSpecifier.text;
    if (!relativeSpecifier(specifier)) continue;
    const resolved = new URL(specifier, file).href;
    if (!resolved.startsWith(core)) continue;
    const module = resolved.slice(core.length);
    if (ALLOWED_MODULES.has(module)) continue;
    const bindings = node.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const item of bindings.elements) {
      const name = (item.propertyName ?? item.name).text;
      if (entry.has(name)) found.push(`${path} imports ${name} from ${module}`);
    }
  }
  return found;
}

Deno.test("no test imports an entry-point name from a private core module", async () => {
  const entry = new Set<string>();
  for (const file of ["src/core/frontend.ts", "src/core/typescript.ts"]) {
    for (
      const name of entryNamesOf(
        await Deno.readTextFile(new URL(file, ROOT)),
      )
    ) entry.add(name);
  }
  // Guard against a scan that finds nothing and so proves nothing.
  assertEquals(entry.has("Program") && entry.has("TypeScriptOutputs"), true);
  const files: string[] = [];
  await sourceFiles("tests/", files);
  files.sort();
  assertEquals(files.length > 100, true, `only ${files.length} files`);
  const violations: string[] = [];
  for (const path of files) {
    const text = await Deno.readTextFile(new URL(path, ROOT));
    violations.push(...privateImportsOf(path, text, entry));
  }
  assertEquals(violations, []);
});

Deno.test("the private-import scan reports an entry name from a private module and no other import", () => {
  assertEquals(
    entryNamesOf([
      'export { Program, Revision as Rev } from "./db.ts";',
      'export type { A, B } from "./a.ts";',
      "export {",
      "  lex,",
      "  type Token as Tok,",
      '} from "./lex.ts";',
      "export type {",
      "  C,",
      '} from "./c.ts";',
      'export type * from "./ir.ts";',
      "export function f() {}",
      "export class K {}",
      "export interface I {}",
      "export type T = number;",
      "export const c = 1;",
    ].join("\n")),
    ["Program", "Rev", "A", "B", "lex", "Tok", "C", "f", "K", "I", "T", "c"],
  );
  const entry = new Set(["Program", "Revision", "Token", "lex"]);
  const scan = (path: string, text: string) =>
    privateImportsOf(path, text, entry);
  assertEquals(
    scan("tests/a_test.ts", 'import { Program } from "../src/core/db.ts";'),
    ["tests/a_test.ts imports Program from db.ts"],
  );
  assertEquals(
    scan(
      "tests/a_test.ts",
      'import { Revision as R } from "../src/core/db.ts";',
    ),
    ["tests/a_test.ts imports Revision from db.ts"],
  );
  assertEquals(
    scan(
      "tests/a_test.ts",
      'import { type Token, other } from "../src/core/lex.ts";',
    ),
    ["tests/a_test.ts imports Token from lex.ts"],
  );
  assertEquals(
    scan("tests/a_test.ts", 'import type { Token } from "../src/core/lex.ts";'),
    ["tests/a_test.ts imports Token from lex.ts"],
  );
  assertEquals(
    scan(
      "tests/a_test.ts",
      ["import {", "  other,", "  lex,", '} from "../src/core/lex.ts";'].join(
        "\n",
      ),
    ),
    ["tests/a_test.ts imports lex from lex.ts"],
  );
  assertEquals(
    scan(
      "tests/a_test.ts",
      'import { Program } from "../src/core/validate/typing.ts";',
    ),
    ["tests/a_test.ts imports Program from validate/typing.ts"],
  );
  assertEquals(
    scan(
      "tests/sub/a_test.ts",
      'import { lex } from "../../src/core/source.ts";',
    ),
    ["tests/sub/a_test.ts imports lex from source.ts"],
  );
  assertEquals(
    scan(
      "tests/a_test.ts",
      [
        'import { other } from "../src/core/lex.ts";',
        'import { Program } from "../src/core/frontend.ts";',
        'import { lex } from "../src/core/typescript.ts";',
        'import { Program as P } from "../src/core/mod.ts";',
        'import type { Program } from "../src/core/ir.ts";',
        'import { Program } from "../src/core/validate/index.ts";',
        'import { Program } from "../scripts/x.ts";',
        'import { Program } from "@std/assert";',
      ].join("\n"),
    ),
    [],
  );
});
