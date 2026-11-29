// @light-fp adapter
// A driver that applies seeded editor events to the language server harness:
// open, change, and close of documents, disk writes and deletes with watched
// file events, saves, creation and deletion of `effektive.json` files in nested
// directories, and generated-text subscriptions. The driver keeps the open
// documents, so a test can compare the server with a model. Each draw comes
// from the `Random` of the caller, in a fixed order, so one seed gives one
// event sequence.

import { relativeSpecifier } from "../../src/core/paths.ts";
import type { GeneratedTypeScriptResult } from "../../src/lsp/protocol.ts";
import {
  didChangeFull,
  didClose,
  didOpen,
  type Harness,
  makeHarness,
  notification,
  request,
  uriOf,
  watched,
} from "../lsp_helpers.ts";
import {
  type Random,
  randomBelow,
  randomChance,
  randomPick,
} from "./random_values.ts";

/** The root of the generated world. Its `effektive.json` starts present. */
export const WORLD_ROOT = "/work/p";

/** A flat world has one project directory. A nested world has two more below it. */
export type WorldFlavour = "flat" | "nested";

export interface WorldOptions {
  readonly flavour: WorldFlavour;
  /** True when the sequence holds `didSave` events. */
  readonly saves: boolean;
  /** True when the sequence holds `effektive/generatedTypeScript` requests. */
  readonly subscribes: boolean;
}

/** The text and version of one open document. */
export interface OpenDoc {
  version: number;
  text: string;
}

/** The result of one generated event. */
export interface StepRecord {
  /** The kind of the event, for a failure message. */
  readonly label: string;
  /** The module and the answer, when the event was a subscription request. */
  readonly subscribed?: {
    readonly uri: string;
    readonly result: GeneratedTypeScriptResult | null;
  };
}

const FLAT_PATHS: readonly string[] = [
  "m0.eff",
  "m1.eff",
  "d/m2.eff",
  "d/m3.eff",
];
const NESTED_PATHS: readonly string[] = [
  "m0.eff",
  "a/m1.eff",
  "a/m2.eff",
  "a/b/m3.eff",
  "a/b/m4.eff",
];
const NESTED_CONFIG_DIRS: readonly string[] = ["", "a", "a/b"];

type EventKind =
  | "open"
  | "change"
  | "close"
  | "diskWrite"
  | "diskDelete"
  | "save"
  | "config"
  | "subscribe";

const FLAT_WEIGHTS: readonly (readonly [EventKind, number])[] = [
  ["open", 3],
  ["change", 3],
  ["close", 2],
  ["diskWrite", 2],
  ["diskDelete", 1],
  ["save", 3],
];
const NESTED_WEIGHTS: readonly (readonly [EventKind, number])[] = [
  ["open", 3],
  ["change", 2],
  ["close", 2],
  ["diskWrite", 1],
  ["diskDelete", 1],
  ["config", 3],
  ["subscribe", 2],
];

/** The variant draws: a module that imports another is mostly the call variant. */
const VARIANT_DRAWS: readonly number[] = [0, 1, 2, 2, 3, 4, 4, 4];

/**
 * The text of module `index` in one of five variants: two good literals, a type
 * mismatch, a syntax error, and a call of the module that it imports (a good
 * literal when it imports none).
 */
export function moduleText(
  index: number,
  paths: readonly string[],
  imports: readonly (number | undefined)[],
  variant: number,
): string {
  const head = "export type Text = string\n";
  const name = `v${index}`;
  const target = imports[index];
  switch (variant) {
    case 0:
      return `${head}export const ${name} = (): Text => "a"\n`;
    case 1:
      return `${head}export const ${name} = (): Text => "b"\n`;
    case 2:
      return `${head}export const ${name} = (): Text => 1\n`;
    case 3:
      return `${head}export const ${name} = (\n`;
    default:
      if (target === undefined) {
        return `${head}export const ${name} = (): Text => "c"\n`;
      }
      return `import { v${target} } from ${
        JSON.stringify(relativeSpecifier(paths[index], paths[target]))
      }\n${head}export const ${name} = (): Text => Text(v${target}())\n`;
  }
}

function pickWeighted(
  random: Random,
  weights: readonly (readonly [EventKind, number])[],
): EventKind {
  let total = 0;
  for (const [, weight] of weights) total += weight;
  let draw = randomBelow(random, total);
  for (const [kind, weight] of weights) {
    if (draw < weight) return kind;
    draw -= weight;
  }
  return weights[0][0];
}

export class World {
  readonly h: Harness;
  readonly paths: readonly string[];
  readonly imports: readonly (number | undefined)[];
  readonly configDirs: readonly string[];
  /** The directories that a config event can name. The root comes twice. */
  readonly configChoices: readonly string[];
  /** The open documents, by root-relative path. */
  readonly open = new Map<string, OpenDoc>();
  #nextId = 1;

  constructor(
    private readonly random: Random,
    private readonly options: WorldOptions,
  ) {
    this.paths = options.flavour === "flat" ? FLAT_PATHS : NESTED_PATHS;
    this.configDirs = options.flavour === "flat" ? [""] : NESTED_CONFIG_DIRS;
    this.configChoices = options.flavour === "flat"
      ? [""]
      : ["", "", "a", "a/b"];
    this.imports = this.paths.map((_, index) =>
      index < this.paths.length - 1 && randomChance(random, 0.6)
        ? index + 1 + randomBelow(random, this.paths.length - 1 - index)
        : undefined
    );
    const files: Record<string, string> = {
      [`${WORLD_ROOT}/effektive.json`]: "{}",
    };
    this.paths.forEach((path, index) => {
      if (randomChance(random, 0.9)) {
        files[`${WORLD_ROOT}/${path}`] = this.variantText(index);
      }
    });
    if (options.flavour === "nested") {
      for (const dir of ["a", "a/b"]) {
        if (randomChance(random, 0.5)) {
          files[`${WORLD_ROOT}/${dir}/effektive.json`] = "{}";
        }
      }
    }
    this.h = makeHarness({ files });
    this.h.start();
    this.#open(randomBelow(random, this.paths.length));
  }

  /** The absolute path of a root-relative path. */
  abs(path: string): string {
    return `${WORLD_ROOT}/${path}`;
  }

  /** The URI of a root-relative path. */
  uri(path: string): string {
    return uriOf(this.abs(path));
  }

  /** True when the module is open, or its file is on disk. */
  isLive(absolute: string): boolean {
    const path = absolute.slice(WORLD_ROOT.length + 1);
    return this.open.has(path) || this.h.files.has(absolute);
  }

  /**
   * The directory of the nearest `effektive.json` on disk at or above `dir`,
   * or undefined. `dir` is the absolute path of a directory.
   */
  configRootAbove(dir: string): string | undefined {
    for (let at = dir; at.length >= WORLD_ROOT.length;) {
      if (this.h.files.has(`${at}/effektive.json`)) return at;
      const slash = at.lastIndexOf("/");
      if (slash < 0) break;
      at = at.slice(0, slash);
    }
    return undefined;
  }

  /** The module texts: disk files laid under the open documents. */
  texts(): Map<string, string> {
    const texts = new Map<string, string>();
    for (const path of this.paths) {
      const text = this.h.files.get(this.abs(path));
      if (text !== undefined) texts.set(path, text);
    }
    for (const [path, doc] of this.open) texts.set(path, doc.text);
    return texts;
  }

  variantText(index: number): string {
    return moduleText(
      index,
      this.paths,
      this.imports,
      randomPick(this.random, VARIANT_DRAWS),
    );
  }

  #open(index: number): void {
    const path = this.paths[index];
    const text = this.h.files.get(this.abs(path)) ??
      this.variantText(index);
    this.open.set(path, { version: 1, text });
    this.h.deliver(didOpen(this.uri(path), 1, text));
  }

  /** Generates and delivers one event. */
  step(): StepRecord {
    const { random, h } = this;
    const weights = this.options.flavour === "flat"
      ? FLAT_WEIGHTS.filter(([kind]) => kind !== "save" || this.options.saves)
      : NESTED_WEIGHTS.filter(([kind]) =>
        kind !== "subscribe" || this.options.subscribes
      );
    const kind = pickWeighted(random, weights);
    const index = randomBelow(random, this.paths.length);
    const path = this.paths[index];
    const uri = this.uri(path);
    const doc = this.open.get(path);
    switch (kind) {
      case "open":
        if (doc === undefined) {
          this.#open(index);
          return { label: `open ${path}` };
        }
        break;
      case "change":
        if (doc !== undefined) {
          doc.version += 1;
          doc.text = this.variantText(index);
          h.deliver(didChangeFull(uri, doc.version, doc.text));
          return { label: `change ${path}` };
        }
        break;
      case "close":
        if (doc !== undefined) {
          this.open.delete(path);
          h.deliver(didClose(uri));
          return { label: `close ${path}` };
        }
        break;
      case "diskDelete":
        if (h.files.has(this.abs(path))) {
          h.files.delete(this.abs(path));
          h.deliver(watched({ uri, type: 3 }));
          return { label: `disk delete ${path}` };
        }
        break;
      case "save":
        h.deliver(
          notification("textDocument/didSave", { textDocument: { uri } }),
        );
        return { label: `save ${path}` };
      case "config": {
        const dir = randomPick(random, this.configChoices);
        const configPath = dir === ""
          ? "effektive.json"
          : `${dir}/effektive.json`;
        const configAbs = this.abs(configPath);
        const configUri = this.uri(configPath);
        if (!h.files.has(configAbs)) {
          if (randomChance(random, 0.25)) {
            h.deliver(watched({ uri: configUri, type: 2 }));
            return { label: `touch absent ${configPath}` };
          }
          h.files.set(configAbs, "{}");
          h.deliver(watched({ uri: configUri, type: 1 }));
          return { label: `create ${configPath}` };
        }
        const draw = random();
        if (draw < 0.6) {
          h.files.delete(configAbs);
          h.deliver(watched({ uri: configUri, type: 3 }));
          return { label: `delete ${configPath}` };
        }
        if (draw < 0.8) {
          h.deliver(watched({ uri: configUri, type: 3 }));
          return { label: `delete event only ${configPath}` };
        }
        h.deliver(watched({ uri: configUri, type: 2 }));
        return { label: `touch ${configPath}` };
      }
      case "subscribe": {
        const id = this.#nextId++;
        h.deliver(
          request(id, "effektive/generatedTypeScript", {
            textDocument: { uri },
          }),
        );
        const response = h.responses(id)[0];
        const result = (response as { result?: unknown }).result;
        return {
          label: `subscribe ${path}`,
          subscribed: {
            uri,
            result: result === null || result === undefined
              ? null
              : result as GeneratedTypeScriptResult,
          },
        };
      }
      case "diskWrite":
        break;
    }
    const existed = h.files.has(this.abs(path));
    h.files.set(this.abs(path), this.variantText(index));
    h.deliver(watched({ uri, type: existed ? 2 : 1 }));
    return { label: `disk write ${path}` };
  }
}
