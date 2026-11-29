// Laws BP2-43.L1 to L4 over project publishing and generated texts, on the
// language server harness with its in-memory file system. A seeded driver
// (`tests/support/lsp_project_gen.ts`) sends open, change, close, disk, save,
// config, and subscription events. Each law is tested on seeds and not proved.
//
// L1: after each event, the published diagnostics (the last list of each URI)
//     equal the diagnostics of a fresh compile of the model text, the program
//     text equals the model text, and a second flush sends nothing. After each
//     save, the generated files equal those of a CLI build that the test runs
//     step by step on the same disk texts.
// L2: a publish without a version is sent only for a list that differs from the
//     list that the client has, so `[]` goes out once for each clearing and
//     never for a file without a list. The `published` map holds no empty list.
// L3: over create, change, and delete events of config files in nested trees,
//     no save error (log type 1) is sent, each path has at most one publisher
//     and its owner publishes it, and each generated notification names a
//     live module.
// L4: over subscriptions and nested project removal, the generated
//     notifications equal a model of the client state, and a subscription ends
//     exactly when its module has no covering project after a removal or the
//     module is no longer live.

import { assert, assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { Program } from "../src/core/frontend.ts";
import { stepOutput, TypeScriptOutputs } from "../src/core/typescript.ts";
import { main } from "../src/cli/main.ts";
import { memoryIo } from "../src/host/memory_io.ts";
import { rangeConverter } from "../src/lsp/positions.ts";
import type { ProjectState } from "../src/lsp/projects.ts";
import type { PublishDiagnosticsParams } from "../src/lsp/protocol.ts";
import { World, WORLD_ROOT } from "./support/lsp_project_gen.ts";

const SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];

interface Item {
  readonly range: unknown;
  readonly code: unknown;
  readonly message: unknown;
}

/** The client state: the last list that the client received for each URI. */
type ClientLists = Map<string, readonly Item[]>;

function items(
  diagnostics: PublishDiagnosticsParams["diagnostics"],
): Item[] {
  return diagnostics.map((d) => ({
    range: d.range,
    code: d.code,
    message: d.message,
  }));
}

/** The lists of a fresh compile of the model text, by root-relative path. */
function freshLists(world: World): Map<string, Item[]> {
  const texts = world.texts();
  const set = new Map(texts);
  set.set("effektive.json", "{}");
  const updated = Program(WORLD_ROOT).update({ set });
  assert(updated.ok);
  const revision = updated.value;
  const used = revision.sourceTexts();
  const rangeOf = rangeConverter((path) =>
    used.get(path) ?? texts.get(path) ?? ""
  );
  const lists = new Map<string, Item[]>();
  for (const d of revision.diagnostics) {
    const list = lists.get(d.span.source) ?? [];
    list.push({
      range: rangeOf(d.span),
      code: d.code,
      message: d.message,
    });
    lists.set(d.span.source, list);
  }
  return lists;
}

function seedOf(seed: number, label: string, at: number): string {
  return `seed ${seed}, step ${at} (${label})`;
}

// ---- L1 ---------------------------------------------------------------------

const GENERATED_HEADER = "// Generated from";

/** The generated files of a map of full paths, by full path. */
function generatedOutputs(
  files: ReadonlyMap<string, string>,
): Map<string, string> {
  return new Map(
    [...files].filter(([path, text]) =>
      path.endsWith(".ts.map") ||
      (path.endsWith(".ts") && text.startsWith(GENERATED_HEADER))
    ),
  );
}

/**
 * One CLI build over the disk sources and the outputs that the earlier builds
 * left. A build keeps the output of a module that it holds, as a save does.
 * The model then removes the outputs of a module whose source is gone, as a
 * save round does.
 */
async function cliBuild(
  world: World,
  carried: Map<string, string>,
): Promise<Map<string, string>> {
  const files: Record<string, string> = {};
  for (const [path, text] of world.h.files) {
    if (path.endsWith(".eff") || path.endsWith("effektive.json")) {
      files[path] = text;
    }
  }
  for (const [path, text] of carried) files[path] = text;
  const memory = memoryIo(files);
  await main(["build", WORLD_ROOT], memory.io);
  const built = generatedOutputs(memory.files);
  for (const path of [...built.keys()]) {
    const source = path.replace(/\.ts(\.map)?$/, ".eff");
    if (!world.h.files.has(source)) built.delete(path);
  }
  return built;
}

Deno.test("BP2-43.L1: published lists equal a fresh compile, a second flush sends nothing, and saves equal a CLI build", async () => {
  const counts = {
    steps: 0,
    comparisons: 0,
    nonEmptyLists: 0,
    saves: 0,
    heldByImport: 0,
    builtFiles: 0,
  };
  for (const seed of SEEDS) {
    const world = new World(makeRandom(seed), {
      flavour: "flat",
      saves: true,
      subscribes: false,
    });
    const { h } = world;
    const client: ClientLists = new Map();
    let carried = new Map<string, string>();
    for (const p of h.published()) client.set(p.uri, items(p.diagnostics));
    for (let at = 0; at < 30; at++) {
      h.clearSent();
      const { label } = world.step();
      const where = seedOf(seed, label, at);
      counts.steps++;
      counts.heldByImport += h.logs().filter((l) =>
        l.type === 3 && l.message.includes(" imports ")
      ).length;
      for (const p of h.published()) client.set(p.uri, items(p.diagnostics));
      const fresh = freshLists(world);
      for (const path of world.paths) {
        const expected = fresh.get(path) ?? [];
        assertEquals(
          client.get(world.uri(path)) ?? [],
          expected,
          `${where}: ${path}`,
        );
        counts.comparisons++;
        if (expected.length > 0) counts.nonEmptyLists++;
      }
      const [project] = h.server.projects.projects();
      assert(project !== undefined, `${where}: no project`);
      assertEquals(
        project.current,
        new Map([...world.texts(), ["effektive.json", "{}"]]),
        `${where}: program text`,
      );
      h.clearSent();
      h.deliver();
      h.server.projects.flushDirty();
      assertEquals(h.sent, [], `${where}: second flush`);
      if (label.startsWith("save ")) {
        counts.saves++;
        carried = await cliBuild(world, carried);
        assertEquals(
          generatedOutputs(h.files),
          new Map(carried),
          `${where}: outputs`,
        );
        counts.builtFiles += carried.size;
      }
    }
  }
  assertEquals(counts, {
    steps: 240,
    comparisons: 960,
    nonEmptyLists: 295,
    saves: 51,
    heldByImport: 5,
    builtFiles: 246,
  });
});

// ---- L2 ---------------------------------------------------------------------

const SEEDS_L2: readonly number[] = [31, 32, 33, 34, 35, 36, 37, 38];

Deno.test("BP2-43.L2: a publish without a version differs from the client list, and the published map holds no empty list", () => {
  const counts = {
    steps: 0,
    versionedPublishes: 0,
    unversionedPublishes: 0,
    clearings: 0,
    removedProjects: 0,
  };
  for (const seed of SEEDS_L2) {
    const world = new World(makeRandom(seed), {
      flavour: "nested",
      saves: false,
      subscribes: false,
    });
    const { h } = world;
    const client = new Map<string, string>();
    for (const p of h.published()) {
      client.set(p.uri, JSON.stringify(p.diagnostics));
    }
    for (let at = 0; at < 100; at++) {
      h.clearSent();
      const before = h.server.projects.projects().length;
      const { label } = world.step();
      const where = seedOf(seed, label, at);
      counts.steps++;
      if (h.server.projects.projects().length < before) {
        counts.removedProjects++;
      }
      for (const p of h.published()) {
        const had = client.get(p.uri) ?? "[]";
        const list = JSON.stringify(p.diagnostics);
        if (p.version === undefined) {
          counts.unversionedPublishes++;
          assert(list !== had, `${where}: ${p.uri} sent ${list} again`);
          if (p.diagnostics.length === 0) counts.clearings++;
        } else {
          counts.versionedPublishes++;
        }
        client.set(p.uri, list);
      }
      for (const project of h.server.projects.projects()) {
        for (const [path, entry] of project.published) {
          assert(entry.json !== "[]", `${where}: ${path} holds an empty list`);
        }
      }
    }
  }
  assertEquals(counts, {
    steps: 800,
    versionedPublishes: 221,
    unversionedPublishes: 225,
    clearings: 123,
    removedProjects: 32,
  });
});

// ---- L3 ---------------------------------------------------------------------

const SEEDS_L3: readonly number[] = [11, 12, 13, 14, 15, 16, 17, 18];

Deno.test("BP2-43.L3: config events send no save error, each path has one owner publisher, and notifications name live modules", () => {
  const counts = {
    steps: 0,
    configEvents: 0,
    deletedWithProject: 0,
    publishedPaths: 0,
    publishes: 0,
    generatedNotifications: 0,
    orphanLogs: 0,
    relogs: 0,
  };
  for (const seed of SEEDS_L3) {
    const world = new World(makeRandom(seed), {
      flavour: "nested",
      saves: false,
      subscribes: true,
    });
    const { h } = world;
    const logged = new Set<string>();
    const everLogged = new Set<string>();
    for (let at = 0; at < 100; at++) {
      h.clearSent();
      const before = h.server.projects.projects();
      const roots = new Set(before.map((p) => p.root));
      const { label } = world.step();
      const where = seedOf(seed, label, at);
      counts.steps++;
      if (/^(create|delete|touch)/.test(label)) counts.configEvents++;
      if (label.startsWith("delete ")) {
        const dir = label.slice(7).replace(/\/?effektive\.json$/, "");
        const root = dir === "" ? WORLD_ROOT : `${WORLD_ROOT}/${dir}`;
        if (roots.has(root)) counts.deletedWithProject++;
      }
      assertEquals(
        h.logs().filter((l) => l.type === 1),
        [],
        `${where}: save error`,
      );
      const logUris = h.logs().filter((l) =>
        l.type === 3 && l.message.includes(" is not in an Effektive project")
      ).map((l) => l.message.split(" is not in")[0]);
      const openedUri = label.startsWith("open ")
        ? world.uri(label.slice("open ".length))
        : undefined;
      const found = openedUri === undefined
        ? undefined
        : h.server.projects.lookup(openedUri);
      const orphaned = openedUri !== undefined &&
        found?.project.open.has(found.path) !== true;
      assertEquals(
        logUris,
        orphaned && !logged.has(openedUri) ? [openedUri] : [],
        `${where}: orphan log`,
      );
      for (const uri of logUris) {
        if (everLogged.has(uri)) counts.relogs++;
        logged.add(uri);
        everLogged.add(uri);
        counts.orphanLogs++;
      }
      const after = h.server.projects.projects();
      for (const uri of [...logged]) {
        const absolute = decodeURIComponent(uri.slice("file://".length));
        const found = h.server.projects.lookup(uri);
        const attached = found?.project.open.has(found.path) === true;
        const gone = before.some((p) =>
          !after.includes(p) && absolute.startsWith(`${p.root}/`)
        );
        if (attached || gone) logged.delete(uri);
      }
      const publishers = new Map<string, string>();
      for (const project of h.server.projects.projects()) {
        for (const path of project.published.keys()) {
          const absolute = `${project.root}/${path}`;
          assertEquals(
            publishers.get(absolute),
            undefined,
            `${where}: ${absolute} has two publishers`,
          );
          publishers.set(absolute, project.root);
          counts.publishedPaths++;
          const parts = path.split("/").slice(0, -1);
          for (let n = 1; n <= parts.length; n++) {
            const dir = `${project.root}/${parts.slice(0, n).join("/")}`;
            assert(
              !h.files.has(`${dir}/effektive.json`),
              `${where}: ${project.root} publishes ${path} under ${dir}`,
            );
          }
        }
      }
      for (const p of h.published()) {
        counts.publishes++;
        if (p.diagnostics.length > 0 && p.uri.endsWith(".eff")) {
          assert(
            world.isLive(decodeURIComponent(p.uri.slice("file://".length))),
            `${where}: ${p.uri} is not a live module`,
          );
        }
      }
      for (const params of h.notifications("effektive/generatedChanged")) {
        const { uri } = params as { uri: string };
        counts.generatedNotifications++;
        assert(
          world.isLive(decodeURIComponent(uri.slice("file://".length))),
          `${where}: ${uri} is not a live module`,
        );
      }
    }
  }
  assertEquals(counts, {
    steps: 800,
    configEvents: 169,
    deletedWithProject: 47,
    publishedPaths: 1541,
    publishes: 333,
    generatedNotifications: 82,
    orphanLogs: 15,
    relogs: 2,
  });
});

// ---- L4 ---------------------------------------------------------------------

const SEEDS_L4: readonly number[] = [21, 22, 23, 24, 25, 26, 27, 28];

interface Subscription {
  lastGood: string | undefined;
  received: { readonly text: string; readonly stale: boolean } | undefined;
}

/** The text and stale flag that a client gets for a module now, as the tracker keeps them. */
function currentResult(
  project: ProjectState,
  path: string,
  sub: Subscription,
): { readonly text: string; readonly stale: boolean } | null {
  const revision = project.lastGood;
  if (revision === undefined) return null;
  const name = revision.moduleInfoAt(path)?.name;
  const step = stepOutput(
    sub.lastGood,
    name === undefined
      ? undefined
      : new TypeScriptOutputs().emitted(revision, name),
  );
  sub.lastGood = step.lastGood;
  return step.output;
}

Deno.test("BP2-43.L4: generated notifications equal a model of the client state, and a subscription ends with its last covering project", () => {
  const counts = {
    steps: 0,
    subscriptions: 0,
    notifications: 0,
    droppedWithProject: 0,
    droppedAsGone: 0,
    survivedRemoval: 0,
  };
  for (const seed of SEEDS_L4) {
    const world = new World(makeRandom(seed), {
      flavour: "nested",
      saves: false,
      subscribes: true,
    });
    const { h } = world;
    const projects = () => h.server.projects.projects();
    const subs = new Map<string, Subscription>();
    let numbers = new Map<ProjectState, number | undefined>(
      projects().map((p) => [p, p.lastGood?.number]),
    );
    let covered = new Set<string>();
    for (let at = 0; at < 100; at++) {
      h.clearSent();
      const before = projects();
      const { label, subscribed } = world.step();
      const where = seedOf(seed, label, at);
      counts.steps++;
      const expected: string[] = [];
      if (subscribed !== undefined) {
        counts.subscriptions++;
        const sub = subs.get(subscribed.uri) ??
          { lastGood: undefined, received: undefined };
        subs.set(subscribed.uri, sub);
        const found = h.server.projects.lookup(subscribed.uri);
        const result = found === undefined
          ? null
          : currentResult(found.project, found.path, sub);
        if (result !== null) sub.received = result;
        assertEquals(subscribed.result, result, `${where}: response`);
      } else {
        const now = new Set(
          [...subs.keys()].filter((key) =>
            h.server.projects.lookup(key) !== undefined
          ),
        );
        const removed = before.filter((p) => !projects().includes(p));
        for (const key of [...subs.keys()]) {
          if (covered.has(key) && !now.has(key)) {
            subs.delete(key);
            counts.droppedWithProject++;
          } else if (
            removed.length > 0 && now.has(key) &&
            removed.some((p) => decodeURIComponent(key).includes(p.root))
          ) {
            counts.survivedRemoval++;
          }
        }
        for (const project of projects()) {
          if (project.lastGood?.number === numbers.get(project)) continue;
          for (const [key, sub] of [...subs]) {
            const found = h.server.projects.lookup(key);
            if (found === undefined || found.project !== project) continue;
            if (!world.isLive(`${project.root}/${found.path}`)) {
              subs.delete(key);
              counts.droppedAsGone++;
              continue;
            }
            const result = currentResult(project, found.path, sub);
            if (
              result === null ||
              (sub.received?.text === result.text &&
                sub.received.stale === result.stale)
            ) continue;
            sub.received = result;
            expected.push(key);
          }
        }
      }
      assertEquals(
        h.notifications("effektive/generatedChanged").map((p) =>
          (p as { uri: string }).uri
        ).sort(),
        expected.sort(),
        `${where}: notifications`,
      );
      counts.notifications += expected.length;
      numbers = new Map(projects().map((p) => [p, p.lastGood?.number]));
      covered = new Set(
        [...subs.keys()].filter((key) =>
          h.server.projects.lookup(key) !== undefined
        ),
      );
    }
  }
  assertEquals(counts, {
    steps: 800,
    subscriptions: 114,
    notifications: 116,
    droppedWithProject: 6,
    droppedAsGone: 19,
    survivedRemoval: 66,
  });
});
