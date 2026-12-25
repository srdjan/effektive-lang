// Local release artifacts. ZIP entries use a fixed DOS date and sorted names,
// so identical source and locked dependencies produce identical VSIX bytes.
import { join, resolve } from "@std/path";
import { errorMessage } from "../src/core/mod.ts";
import { MINIMUM_DENO_VERSION, SUPPORTED_DENO } from "./check_agent_rules.ts";
import { prettyJson, ROOT, runProcess } from "./lib.ts";

export { MINIMUM_DENO_VERSION, SUPPORTED_DENO };
const encoder = new TextEncoder();

/** The release version. `deno.json` is its only source. */
export function releaseVersion(denoJson: string): string {
  const version: unknown = JSON.parse(denoJson).version;
  if (typeof version !== "string") {
    throw new Error("deno.json has no string version");
  }
  return version;
}

/** The extension manifest with the release version written into it. */
export function releaseManifest(packageJson: string, version: string): string {
  return prettyJson({ ...JSON.parse(packageJson), version });
}

async function command(
  name: string,
  args: string[],
  cwd = ROOT,
): Promise<void> {
  const result = await runProcess(name, args, {
    cwd,
    env: { NO_COLOR: "1" },
  });
  if (!result.success) {
    throw new Error(`${name} ${args.join(" ")} failed:\n${result.stderr}`);
  }
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface Entry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** Strict weak ordering comparator for deterministic ZIP entry names. */
export function compareEntryName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Prepends the Deno version guard as the first static ESM import so that it
 * evaluates before any hoisted static `import` statements in the bundle, while
 * keeping the bundle a single offline-runnable file and preserving
 * `import.meta.main`.
 */
export function guardBundle(bundled: string): string {
  const check = `if (!${SUPPORTED_DENO}.test(Deno.version.deno)) {\n` +
    `  console.error("Effektive requires Deno ${MINIMUM_DENO_VERSION} or a later 2.9 version; found " + Deno.version.deno + ".");\n` +
    `  Deno.exit(2);\n` +
    `}\n`;
  const guardImport = `import "data:application/javascript,${
    encodeURIComponent(check)
  }";\n`;
  if (bundled.startsWith("#!")) {
    const newline = bundled.indexOf("\n");
    return newline === -1
      ? `${bundled}\n${guardImport}`
      : `${bundled.slice(0, newline + 1)}${guardImport}${
        bundled.slice(newline + 1)
      }`;
  }
  return guardImport + bundled;
}

/** Uncompressed ZIP: no platform archiver, timestamp, or compression-version dependency. */
function archive(entries: readonly Entry[]): Uint8Array {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  let centralSize = 0;
  for (
    const entry of [...entries].sort((a, b) => compareEntryName(a.name, b.name))
  ) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.bytes);
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x800, true);
    view.setUint16(12, 33, true); // 1980-01-01, 00:00:00
    view.setUint32(14, crc, true);
    view.setUint32(18, entry.bytes.length, true);
    view.setUint32(22, entry.bytes.length, true);
    view.setUint16(26, name.length, true);
    header.set(name, 30);
    local.push(header, entry.bytes);
    const directory = new Uint8Array(46 + name.length);
    const index = new DataView(directory.buffer);
    index.setUint32(0, 0x02014b50, true);
    index.setUint16(4, 20, true);
    index.setUint16(6, 20, true);
    directory.set(header.subarray(6, 28), 8);
    index.setUint32(42, offset, true);
    directory.set(name, 46);
    central.push(directory);
    offset += header.length + entry.bytes.length;
    centralSize += directory.length;
  }
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, offset, true);
  const output = new Uint8Array(offset + centralSize + end.length);
  let position = 0;
  for (const bytes of [...local, ...central, end]) {
    output.set(bytes, position);
    position += bytes.length;
  }
  return output;
}

function collect(directory: string, prefix: string): Entry[] {
  const entries: Entry[] = [];
  for (const entry of Deno.readDirSync(directory)) {
    if (entry.name === ".bin" || entry.name === ".package-lock.json") continue;
    const path = join(directory, entry.name);
    const name = `${prefix}/${entry.name}`;
    if (entry.isDirectory) entries.push(...collect(path, name));
    else if (entry.isFile) {
      entries.push({ name, bytes: Deno.readFileSync(path) });
    } else throw new Error(`Unexpected packaging input: ${path}`);
  }
  return entries;
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll(
    "<",
    "&lt;",
  );
}

/** Build the standalone CLI and complete extension, without publishing either. */
export async function packageRelease(
  outputDirectory: string,
): Promise<string[]> {
  if (!SUPPORTED_DENO.test(Deno.version.deno)) {
    throw new Error(
      `Packaging requires Deno ${MINIMUM_DENO_VERSION} or a later 2.9 version; found ${Deno.version.deno}.`,
    );
  }
  const out = resolve(outputDirectory);
  const extension = join(ROOT, "editors", "vscode");
  await command(
    "npm",
    ["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
    extension,
  );
  Deno.mkdirSync(out, { recursive: true });
  const cli = join(out, "effektive.js");
  const server = join(out, "effektive-lsp.js");
  for (
    const [entry, target] of [["src/cli/main.ts", cli], [
      "src/lsp/main.ts",
      server,
    ]]
  ) {
    await command("deno", [
      "bundle",
      "--frozen-lockfile",
      "--platform",
      "deno",
      "--format",
      "esm",
      "--packages",
      "bundle",
      "-o",
      target,
      entry,
    ]);
    const bundled = Deno.readTextFileSync(target);
    Deno.writeTextFileSync(target, guardBundle(bundled));
  }
  const version = releaseVersion(
    Deno.readTextFileSync(join(ROOT, "deno.json")),
  );
  const packageJson = releaseManifest(
    Deno.readTextFileSync(join(extension, "package.json")),
    version,
  );
  const pkg = JSON.parse(packageJson);
  const entries: Entry[] = [{
    name: "extension/package.json",
    bytes: encoder.encode(packageJson),
  }];
  for (
    const name of [
      "extension.js",
      "language-configuration.json",
      "README.md",
    ]
  ) {
    entries.push({
      name: `extension/${name}`,
      bytes: Deno.readFileSync(join(extension, name)),
    });
  }
  entries.push(...collect(join(extension, "syntaxes"), "extension/syntaxes"));
  entries.push(
    ...collect(join(extension, "node_modules"), "extension/node_modules"),
  );
  entries.push({
    name: "extension/LICENSE",
    bytes: Deno.readFileSync(join(ROOT, "LICENSE")),
  });
  entries.push({
    name: "extension/server/effektive-lsp.js",
    bytes: Deno.readFileSync(server),
  });
  const manifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata><Identity Language="en-US" Id="${xml(pkg.name)}" Version="${
    xml(pkg.version)
  }" Publisher="${xml(pkg.publisher)}"/><DisplayName>${
    xml(pkg.displayName)
  }</DisplayName><Description xml:space="preserve">${
    xml(pkg.description)
  }</Description><Tags>effektive,language</Tags><Categories>Programming Languages</Categories><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${
    xml(pkg.engines.vscode)
  }"/><Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/></Properties></Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>
  <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/></Assets>
</PackageManifest>
`;
  entries.push({
    name: "extension.vsixmanifest",
    bytes: encoder.encode(manifest),
  });
  entries.push({
    name: "[Content_Types].xml",
    bytes: encoder.encode(
      '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="md" ContentType="text/markdown"/><Default Extension="vsixmanifest" ContentType="text/xml"/><Default Extension="xml" ContentType="text/xml"/><Default Extension="txt" ContentType="text/plain"/></Types>',
    ),
  });
  const vsix = join(out, "effektive-vscode.vsix");
  Deno.writeFileSync(vsix, archive(entries));
  return [cli, server, vsix];
}

if (import.meta.main) {
  try {
    for (
      const path of await packageRelease(Deno.args[0] ?? join(ROOT, "dist"))
    ) console.log(path);
  } catch (error) {
    console.error(errorMessage(error));
    Deno.exit(1);
  }
}
