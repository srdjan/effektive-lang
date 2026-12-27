// End-to-end scenarios of the command-line tool. Each test runs the real CLI on
// a copy of a project and compares the receipt with the committed receipt.json
// in fixtures/e2e/cli/<name>/. `deno task e2e:update` rewrites the receipts.

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { denoIo } from "../../src/host/deno_io.ts";
import { tscConfig, tscLock } from "../../src/cli/tsc.ts";
import { assertReceipt, runScenario } from "../support/e2e.ts";
import { runApplication } from "../support/e2e_applications.ts";
import { withWatch } from "../support/e2e_cli.ts";
import { deno } from "../process_helpers.ts";

Deno.test("cli check reports a repeated field in a record type", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "duplicate-field-record" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assert(
        step.stdout.split("\n").includes(
          "main.eff:1:22: error declaration/010: the record type already has a field named `a`",
        ),
        step.stdout,
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check compares each arrow with the inferred mode", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "arrow-mode-diagnostics" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "m.eff:6:66: error execution-mode/006: the function runs effects, so its arrow must be `~>`\n" +
          "m.eff:6:69: note: can fail with `Missing` here\n" +
          "m.eff:6:69: note: requires `Store.find` here\n" +
          "m.eff:7:35: error execution-mode/007: the function runs no effect, so its arrow must be `=>`\n" +
          "m.eff:8:29: error execution-mode/006: the function runs effects, so its arrow must be `~>`\n" +
          "m.eff:8:32: note: runs an effect here\n",
      );
      assertEquals(step.stderr, "1 module, 3 diagnostics\n");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check requires parentheses on arrow parameters", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "parenthesized-arrow-parameters" },
    async (project) => {
      const legacy = await project.cli(["check", "legacy"]);
      assertEquals(legacy.exit, 1);
      assertEquals(
        legacy.stdout,
        "main.eff:2:24: error syntax/017: put parentheses around the arrow parameter: `(n)`\n" +
          "main.eff:3:50: error syntax/017: put parentheses around the arrow parameter: `(n)`\n" +
          "main.eff:8:11: error syntax/017: put parentheses around the arrow parameter: `(n)`\n",
      );
      const fixed = await project.cli(["check", "legacy", "--fix"]);
      assertEquals(fixed.exit, 0, fixed.stdout + fixed.stderr);
      assertEquals(
        Deno.readTextFileSync(`${project.root}/legacy/main.eff`),
        Deno.readTextFileSync(`${project.root}/canonical/main.eff`),
      );
      assertEquals(
        fixed.stderr,
        "1 module, 0 diagnostics, fixed 3 locations in 1 file\n",
      );
      const canonical = await project.cli(["build", "canonical", "--tsc"]);
      assertEquals(canonical.exit, 0);
      assertEquals(
        canonical.stderr,
        "1 module, 0 diagnostics, wrote 2 files\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check rejects an effectful callback for a parameter of a => function type", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "pure-callback-rejects-effect" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "m.eff:6:51: error type-mismatch/003: argument 1 has type (Id) ~> Id with Clock.now, but (Id) => Id is expected\n",
      );
      assertEquals(step.stderr, "1 module, 1 diagnostic\n");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli requires explicit record fields and ordered field reads", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "explicit-record-fields" },
    async (project) => {
      const legacy = await project.cli(["check", "legacy"]);
      assertEquals(legacy.exit, 1);
      assertEquals(
        legacy.stdout,
        "records.eff:6:9: error syntax/019: bind the record once and read each field in order\n" +
          "records.eff:8:5: error syntax/018: write the record field as `total: total`\n",
      );
      const fixed = await project.cli(["check", "legacy", "--fix"]);
      assertEquals(fixed.exit, 1);
      assertEquals(
        fixed.stdout,
        "records.eff:6:9: error syntax/019: bind the record once and read each field in order\n",
      );
      assertEquals(
        fixed.stderr,
        "1 module, 1 diagnostic, fixed 1 location in 1 file\n",
      );
      assertEquals(
        Deno.readTextFileSync(`${project.root}/legacy/records.eff`).split(
          "\n",
        )[7],
        "  { total: total, first: previous }",
      );
      const canonical = await project.cli(["build", "canonical", "--tsc"]);
      assertEquals(canonical.exit, 0, canonical.stdout + canonical.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        result: { total: 5, first: 3 },
        events: ["load", "revision", "audit", "id"],
        state: "ready",
        block: 11,
      }]);

      const deep = "type Int = int\nconst n: Int = 1\nconst f = " +
        "(".repeat(255) + "{ n }" + ")".repeat(255) + "\n";
      await project.edit("legacy/records.eff", deep);
      const atLimit = await project.cli(["check", "legacy", "--fix"]);
      assertEquals(atLimit.exit, 1);
      assertEquals(
        atLimit.stdout,
        "records.eff:3:268: error syntax/009: reduce nesting before writing the record field as `n: n`\n",
      );
      assertEquals(atLimit.stderr, "1 module, 1 diagnostic\n");
      assertEquals(
        Deno.readTextFileSync(`${project.root}/legacy/records.eff`),
        deep,
      );
      const belowLimit = "type Int = int\nconst n: Int = 1\nconst f = " +
        "(".repeat(254) + "{ n }" + ")".repeat(254) + "\n";
      await project.edit("legacy/records.eff", belowLimit);
      const repaired = await project.cli(["check", "legacy", "--fix"]);
      assertEquals(repaired.exit, 0, repaired.stdout);
      assertEquals(
        repaired.stderr,
        "1 module, 0 diagnostics, fixed 1 location in 1 file\n",
      );

      await project.edit(
        "legacy/records.eff",
        "type Int = int\n" +
          "const count = (n: Int): Int => n\n" +
          "const source = { amount: 4 }\n" +
          "const good: Int = 7\n" +
          "const callField = { fixed: 0, count(123), good }\n" +
          "const memberField = { fixed: 0, source.amount }\n" +
          "const reserved = { fixed: 0, class, while }\n",
      );
      const mixed = await project.cli(["check", "legacy", "--fix"]);
      assertEquals(mixed.exit, 1);
      assertEquals(
        Deno.readTextFileSync(`${project.root}/legacy/records.eff`),
        "type Int = int\n" +
          "const count = (n: Int): Int => n\n" +
          "const source = { amount: 4 }\n" +
          "const good: Int = 7\n" +
          "const callField = { fixed: 0, count(123), good: good }\n" +
          "const memberField = { fixed: 0, source.amount }\n" +
          "const reserved = { fixed: 0, class, while }\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check accepts the order lifecycle application", async () => {
  const receipt = await runScenario(
    {
      surface: "cli",
      name: "check-clean-application",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 0);
      assertEquals(step.stdout, "");
      assertEquals(step.stderr, "2 modules, 0 diagnostics\n");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli requires an omitted empty else for a void guard", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "omitted-void-else" },
    async (project) => {
      await project.edit(
        "legacy.eff",
        "type Bool = boolean\nerror Stop = {}\n" +
          "const pure = (active: Bool): void => if (active) {} else {}\n" +
          "const stopped = (active: Bool): void fails Stop ~> if (active) { fail(Stop({})) } else {}\n" +
          "const nested = (a: Bool, b: Bool): void => if (a) {} else if (b) {} else { /* keep this comment */ }\n",
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1);
      assertEquals(
        legacy.stdout,
        "legacy.eff:3:58: error declaration/020: omit the empty `else` branch\n" +
          "legacy.eff:4:88: error declaration/020: omit the empty `else` branch\n" +
          "legacy.eff:5:74: error declaration/020: omit the empty `else` branch\n",
      );
      await project.remove("legacy.eff");
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        enabled: { events: ["condition", "act"], returnsVoid: true },
        disabled: { events: ["condition"], returnsVoid: true },
        failure: "guards#Stop",
        skippedFailureReturnsVoid: true,
        present: 7,
        absentReturnsVoid: true,
      }]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli requires an explicit match for absence fallback", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "explicit-absence-fallback" },
    async (project) => {
      await project.edit(
        "legacy.eff",
        "type MaybeInt = Option<int>\n" +
          "const option = () => Some(0) ?? 9\n" +
          "const nullable = (value: MaybeInt) => value ?? 9\n",
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1, legacy.stdout + legacy.stderr);
      assertEquals(
        legacy.stdout,
        "legacy.eff:2:30: error syntax/020: write an exhaustive `match` for the fallback\n" +
          "legacy.eff:3:45: error syntax/020: write an exhaustive `match` for the fallback\n",
      );
      await project.remove("legacy.eff");
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        optionPresent: { result: 0, events: ["subject"] },
        optionAbsent: { result: 9, events: ["subject", "fallback"] },
        failedSubject: { result: "fallback#Stop", events: ["subject"] },
        checkedPresent: 4,
        checkedAbsent: 8,
        invalidInput: "SchemaError",
      }]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli requires an if and rejects invalid Boolean conditions at run time", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "strict-boolean-if" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      const defect = "TypeError: a match received a value outside its type";
      assertEquals(run.lines, [{
        direct: ["on", "off"],
        invalid: defect,
        invalidFalsy: defect,
        invalidLogicalResult: defect,
        strictComparison: "off",
        optional: "absent",
        on: { result: "on", events: ["read", "on"] },
        off: { result: "off", events: ["read", "off"] },
        defect: {
          result:
            "host value of Flags.read does not match its type: Expected boolean",
          events: ["read"],
        },
      }]);

      await project.edit(
        "legacy.eff",
        "type Flag = boolean\n" +
          "const choose = (flag: Flag) => match flag { true => 1, false => 0 }\n" +
          "const reverse = (flag: Flag) => match flag { false => 0, true => 1 }\n",
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1);
      assertEquals(
        legacy.stdout,
        "legacy.eff:2:32: error pattern/005: write an `if` for this Boolean decision\n" +
          "legacy.eff:3:33: error pattern/005: write an `if` for this Boolean decision\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli requires direct calls for ordinary function stages", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "ordinary-function-direct-call" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      await project.edit(
        "legacy.eff",
        'import { Int, step } from "./shared.eff"\n' +
          "type Fn = (value: Int) => Int\n" +
          "const imported = () => 1 |> step\n" +
          "const use = (callback: Fn) => 1 |> callback\n" +
          "const nested = () => {\n" +
          "  const local = (value: Int): Int => value\n" +
          "  1 |> local\n" +
          "}\n" +
          "const text = (value: Int): Int => value\n" +
          "const shadowed = () => 1 |> text\n" +
          "const keep = (_values: Int[]): Effect<Int>[] => [defer(1)]\n" +
          "const chained = () ~> run(defer([1])) |> keep |> all\n",
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1, legacy.stdout + legacy.stderr);
      const message =
        "error type-mismatch/015: write a direct call for this function stage\n";
      assertEquals(
        legacy.stdout,
        "legacy.eff:3:29: " + message +
          "legacy.eff:4:36: " + message +
          "legacy.eff:7:8: " + message +
          "legacy.eff:10:29: " + message +
          "legacy.eff:12:42: " + message,
      );

      await project.edit(
        "legacy.eff",
        'import { step } from "./shared.eff"\n' +
          'const badArgument = () => "x" |> step\n' +
          "const missing = () => 1 |> absent\n",
      );
      const invalid = await project.cli(["check", "."]);
      assertEquals(invalid.exit, 1, invalid.stdout + invalid.stderr);
      assertEquals(
        invalid.stdout,
        "legacy.eff:2:27: error type-mismatch/003: argument 1 has type string, but Int is expected\n" +
          "legacy.eff:3:28: error unknown-name/001: unknown name `absent`\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check lists the diagnostics of every module in path and line order", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "check-sorted-diagnostics" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "a.eff:3:26: error type-mismatch/004: the function takes 1 argument, but 2 are given\n" +
          "a.eff:5:28: error type-mismatch/004: the function takes 1 argument, but 0 are given\n" +
          "b.eff:3:24: error type-mismatch/004: the function takes 1 argument, but 2 are given\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check --fix writes the missing contract and a second check accepts it", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "check-fix-writes-contracts" },
    async (project) => {
      // One check reports a missing contract entry and the wrong arrow.
      const found = await project.cli(["check", "."]);
      assertEquals(found.exit, 1);
      assertEquals(
        found.stdout.split("\n").flatMap((line) => {
          const hit = line.match(/^b\.eff:(\d+):\d+: error ([^:]+):/);
          return hit === null ? [] : [`${hit[1]} ${hit[2]}`];
        }),
        [
          "8 execution-mode/006",
          "8 requirement-contract/001",
          "12 execution-mode/006",
          "12 failure-contract/001",
        ],
        found.stdout,
      );

      const fix = await project.cli(["check", "--fix", "."]);
      assertEquals(fix.exit, 0);
      assert(
        Deno.readTextFileSync(`${project.root}/a.eff`).split("\n").includes(
          "export const load = (id: Id): Id with Store.find ~> Store.find(id)",
        ),
      );
      const again = await project.cli(["check", "."]);
      assertEquals(again.exit, 0);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check --fix repairs the safe functions and keeps a function whose repair is harmful", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "check-fix-keeps-harmful-repair" },
    async (project) => {
      const fix = await project.cli(["check", "--fix", "."]);
      assertEquals(fix.exit, 1);
      // `held` is passed where a pure parameter is expected, so its repair breaks the caller.
      assertEquals(
        fix.stderr,
        "2 modules, 1 diagnostic, fixed 3 functions in 2 files\n",
      );
      assert(
        Deno.readTextFileSync(`${project.root}/a.eff`).includes(
          "export const held = (): Int ~> DB.read()\n",
        ),
      );
      assertEquals(
        Deno.readTextFileSync(`${project.root}/b.eff`),
        'import { DB, Int, one } from "./a.eff"\n' +
          "export const two = (): Int with DB.read ~> one()\n" +
          "export const three = (): Int with DB.read ~> DB.read()\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli build --tsc writes a TypeScript file for each module of the application", async () => {
  const receipt = await runScenario(
    {
      surface: "cli",
      name: "build-tsc-application",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      const step = await project.cli(["build", ".", "--tsc"]);
      assertEquals(step.exit, 0);
      assertEquals(Object.keys(step.files).includes("orders.ts"), true);
      assertEquals(Object.keys(step.files).includes("contracts.ts"), true);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check exits 2 and names an effektive.json that is not an object or is missing", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "config-error-exit-2" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 2);
      assertEquals(
        step.stderr,
        "effektive: effektive.json is not a valid project file: the top level must be an object\n",
      );
      const file = await project.cli(["check", "effektive.json"]);
      assertEquals(file.exit, 2);
      assertEquals(
        file.stderr,
        "effektive: the root effektive.json is a file; pass the project directory that holds effektive.json\n",
      );
      await project.remove("effektive.json");
      const missing = await project.cli(["check", "."]);
      assertEquals(missing.exit, 2);
      assertEquals(
        missing.stderr,
        "effektive: effektive.json does not exist; create it with the content `{}`\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check refuses a resource operation that starts a child, and the repaired program works before the release", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "using-refuses-forked-child" },
    async (project) => {
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      assertEquals(
        bad.stdout,
        "app.eff:9:17: error type-mismatch/010: operation write cannot require `Scope`, because a child that it starts can use the resource after the release\n" +
          "app.eff:29:13: error type-mismatch/010: a scoped operation cannot be called inside a function, a nested `using`, or a suspended job such as `retry`, `timeout`, or `all`; call it directly in this block\n",
      );

      const app = Deno.readTextFileSync(`${project.root}/app.eff`);
      await project.edit(
        "app.eff",
        app.replace(
          "forkScoped({ sleep(1ms); Lines.write(id) })",
          "{ sleep(1ms); Lines.write(id) }",
        ).replace("timeout(line.write(), 1s)", "line.write()"),
      );
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      // The compiler before this rule accepted `save` and ran open, close, write.
      assertEquals(run.lines, [{
        save: ["open", "write", "close"],
        saveWithHeartbeat: ["open", "write", "close"],
      }]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli watch rebuilds the application after a source edit and ends on SIGTERM", async () => {
  const receipt = await runScenario(
    {
      surface: "cli",
      name: "watch-rebuilds-after-edit",
      source: "applications/order-lifecycle",
    },
    async (project) => {
      const exit = await withWatch(project, ["watch", "."], async (watch) => {
        const first = await watch.build(/^\d+ modules?, /);
        assertEquals(
          first.line,
          "2 modules, 0 diagnostics, wrote 4 files",
        );
        assertEquals(first.written, [
          "contracts.ts",
          "contracts.ts.map",
          "orders.ts",
          "orders.ts.map",
        ]);
        await watch.waitFor(/^watching /);
        await project.edit(
          "orders.eff",
          Deno.readTextFileSync(`${project.root}/orders.eff`) +
            "\nexport const stateAgain = (order: Order): StateName =>\n  stateOf(order)\n",
        );
        const second = await watch.build(/^\d+ modules?, /);
        assertEquals(
          second.line,
          "2 modules, 0 diagnostics, wrote 2 files",
        );
        assertEquals(second.written, ["orders.ts", "orders.ts.map"]);
      });
      assertEquals(exit, { code: 143, signal: "SIGTERM" });
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli watch writes the outputs of a directory when its nested effektive.json disappears", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "watch-nested-project" },
    async (project) => {
      const exit = await withWatch(project, ["watch", "."], async (watch) => {
        const first = await watch.build(/^\d+ modules?, /);
        assertEquals(first.written, ["main.ts", "main.ts.map"]);
        await watch.waitFor(/^watching /);

        // No source changes: only the owner of `inner/` changes.
        await project.remove("inner/effektive.json");
        const released = await watch.build(/^\d+ modules?, /);
        assertEquals(released.written, ["inner/m.ts", "inner/m.ts.map"]);

        await project.edit("inner/effektive.json", "{}\n");
        const taken = await watch.build(/^\d+ modules?, /);
        assertEquals(taken.written, []);
        await project.edit(
          "inner/m.eff",
          "type Count = int\nexport const two = (): Count => 3\n",
        );
        const edited = await watch.build(/^\d+ modules?, /);
        assertEquals(edited.written, []);
      });
      assertEquals(exit, { code: 143, signal: "SIGTERM" });
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli watch reports and clears a forbidden clock use through an intermediate module", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "watch-transitive-clock" },
    async (project) => {
      const original = Deno.readTextFileSync(`${project.root}/helper.eff`);
      const exit = await withWatch(project, ["watch", "."], async (watch) => {
        const initial = await watch.build(/^\d+ modules?, /);
        assertEquals(initial.line, "3 modules, 0 diagnostics, wrote 6 files");
        await watch.waitFor(/^watching /);

        await project.edit(
          "helper.eff",
          original.replace('log("ok")', "sleep(1ms)"),
        );
        const forbidden = await watch.build(/^\d+ modules?, /);
        assertEquals(forbidden.line, "3 modules, 1 diagnostic, wrote 2 files");

        await project.edit("helper.eff", original);
        const repaired = await watch.build(/^\d+ modules?, /);
        assertEquals(repaired.line, "3 modules, 0 diagnostics, wrote 2 files");
      });
      assertEquals(exit, { code: 143, signal: "SIGTERM" });
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check reports exact contract origins without blaming uninvoked closures, and attaches retry callback notes", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "contract-origins-and-retry-notes" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "m.eff:12:3: error requirement-contract/001: the body requires S.op, which the `with` clause does not list\n" +
          "m.eff:12:26: note: requires `S.op` here\n" +
          "m.eff:15:3: error requirement-contract/001: the body requires S.op, which the `with` clause does not list\n" +
          "m.eff:15:18: note: requires `S.op` here\n" +
          "m.eff:18:28: error requirement-contract/003: `retry` cannot replay S.unsafe, which is not declared `readonly` or `idempotent`\n" +
          "m.eff:18:35: note: requires `S.unsafe` here\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check --fix repairs a missing written clause even when an architecture rule reports requirement-contract/004", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "check-fix-with-architecture-rule" },
    async (project) => {
      const fix = await project.cli(["check", "--fix", "."]);
      assertEquals(fix.exit, 1);
      assert(
        Deno.readTextFileSync(`${project.root}/m.eff`).split("\n").includes(
          "export const f = (): Int with S.op ~> S.op()",
        ),
        Deno.readTextFileSync(`${project.root}/m.eff`),
      );
      assertEquals(
        fix.stdout,
        "m.eff:7:14: error requirement-contract/004: `f` has no `fails` clause, which the `architecture` rule for `m` requires: write `fails never`\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check handles at provenance, branching layers, and deep tagged records", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "checker-edge-cases" },
    async (project) => {
      const step = await project.cli(["check", "."]);
      assertEquals(step.exit, 1);
      assertEquals(
        step.stdout,
        "deep.eff:3:20: error declaration/012: the type `DeepTag` is nested deeper than 128 levels, counting the levels inside its aliases\n" +
          "ok.eff:17:3: error type-mismatch/003: the function body has type Layer<Repo, never, Pool.query>, but Layer<Repo, never, never> is expected\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli compiled try defers protected evaluation and finally runs after the body", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "protected-evaluation" },
    async (project) => {
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.result, {
        standalone: { first: 0, second: 0 },
        withCleanup: { first: 0, second: 0 },
        bodyDefect: { first: "int overflow", second: "int overflow" },
        finalizerDefect: { first: "int overflow", second: "int overflow" },
      });
      assertEquals(run.twins, {
        standalone: [[], [], []],
        withCleanup: [[], ["done"], ["done"]],
        bodyDefect: [[], ["done"], ["done"]],
        finalizerDefect: [[], ["started", "finalizer"], [
          "started",
          "finalizer",
        ]],
      });
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli checks retired builtin and service stages and preserves evaluation order", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "emit-eval-order" },
    async (project) => {
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        foldOrder: "int overflow",
        foldLog: [],
        filterOrder: "int overflow",
        filterLog: [],
        foldInlined: { value: 6, events: ["init", "step", "read"] },
        foldBound: { value: 6, events: ["read", "init", "step"] },
        mapInlined: {
          beforeRun: ["read", "project"],
          first: [10, 20],
          second: [10, 20],
          events: ["read", "project"],
        },
        mapBound: {
          beforeRun: [],
          first: [10, 20],
          second: [20, 30],
          events: ["read", "project", "read", "project"],
        },
        filterInlined: {
          beforeRun: ["keep", "read"],
          failure: "m#Rejected",
          events: ["keep", "read", "item:1", "item:2"],
        },
        filterBound: {
          beforeRun: [],
          failure: "m#Rejected",
          events: ["read", "keep", "item:1", "item:2"],
        },
        streamInlined: {
          beforeRun: 1,
          first: [2, 3],
          second: [2, 3],
          reads: 1,
        },
        streamBound: { beforeRun: 1, first: [2, 3], second: [2, 3], reads: 1 },
        streamOuterBinding: {
          beforeRun: 0,
          first: [2, 3],
          second: [3, 4],
          reads: 2,
        },
        boundService: { value: 9, events: ["left", "argument", "stage"] },
        boundFailure: { value: "m#Rejected", events: ["left"] },
        boundDefect: "int overflow",
        inlinedDefect: "Service not found: m#Output",
        runInlined: { beforeRun: 1, first: 1, second: 1, reads: 1 },
        runBound: { beforeRun: 0, first: 1, second: 2, reads: 2 },
        failInlined: {
          beforeRun: 1,
          tag: "m#AttemptFault",
          first: 1,
          second: 1,
          reads: 1,
        },
        failBound: {
          beforeRun: 0,
          tag: "m#AttemptFault",
          first: 1,
          second: 2,
          reads: 2,
        },
        raceOrder: {
          value: 7,
          events: [
            "init:left",
            "init:right",
            "run:left",
            "run:right",
            "close:left",
          ],
        },
        raceRejected: {
          value: "m#Rejected",
          events: ["init:left", "init:right"],
        },
      }]);

      await project.edit(
        "legacy.eff",
        'import { Bool, Input, Int, Output } from "./m.eff"\n' +
          "const bare = (v: Bool): Int with Input.read ~> v |> Input.read\n" +
          "const empty = (v: Bool): Int with Input.read ~> v |> Input.read()\n" +
          "const args = (v: Bool): Int with Input.read | Input.extra | Output.choose ~>\n" +
          "  Input.read(v) |> Output.choose(Input.extra())\n" +
          "const legacyRace = (): Int ~> race(1, 2)\n",
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1, legacy.stdout + legacy.stderr);
      const message =
        "error type-mismatch/015: write a direct call for this service stage\n";
      assertEquals(
        legacy.stdout,
        "legacy.eff:2:53: " + message +
          "legacy.eff:3:54: " + message +
          "legacy.eff:5:20: " + message +
          "legacy.eff:6:31: error type-mismatch/004: `race` takes one array of jobs. Use `race([left, right])` for two jobs\n",
      );

      await project.edit(
        "legacy.eff",
        'import { Bool, Input, Int } from "./m.eff"\n' +
          "const wrongType = (): Int with Input.read ~> 1 |> Input.read\n" +
          "const wrongArity = (v: Bool): Int with Input.read ~> v |> Input.read(false)\n" +
          "const missing = () => 1 |> Input.missing\n" +
          "const member = () => Input.read\n" +
          "const builtin = () => schemaDecode\n" +
          "const missingStage = () => 1 |>",
      );
      const invalid = await project.cli(["check", "."]);
      assertEquals(invalid.exit, 1, invalid.stdout + invalid.stderr);
      assertEquals(
        invalid.stdout,
        "legacy.eff:2:46: error type-mismatch/003: argument 1 has type int, but Bool is expected\n" +
          "legacy.eff:3:59: error type-mismatch/004: the function takes 1 argument, but 2 are given\n" +
          "legacy.eff:4:34: error unknown-name/003: service `Input` has no method named `missing`\n" +
          "legacy.eff:5:22: error type-mismatch/008: the service method `Input.read` can only be called\n" +
          "legacy.eff:6:23: error unknown-name/004: the builtin `schemaDecode` can only be called\n" +
          "legacy.eff:7:32: error syntax/008: write a direct call in place of this pipeline\n",
      );

      await project.edit(
        "legacy.eff",
        `type Int = int
error Stop = {}
const policy = (error: Stop, attempt: Int): Option<Duration> => None
const quotient = () => 4 |> div(2)
const truncated = () => 4 |> trunc
const down = () => 4 |> floor
const rounded = () => 4 |> round
const up = () => 4 |> ceil
const shown = () => 4 |> text
const size = () => "x" |> len
const first = () => [4] |> at(0)
const ordered = () => [4] |> sort
const option = () => 4 |> Some
const schedule = () => policy |> retrySchedule
const mapped = () => [4] |> map((n) => n)
const filtered = () => [4] |> filter((n) => true)
const folded = () => [4] |> fold(0, (sum, n) => sum + n)
const concurrent = () ~> [4] |> map((n) => n, { concurrency: 2 })
const streamed = (source: Stream<Int>): Stream<Int> => source |> map((n) => n)
const failed = () ~> Stop({}) |> fail
const collected = () ~> [defer(4)] |> all({ concurrency: 2 })
const executed = () ~> defer(4) |> run
const scopedJob = () ~> defer(4) |> scoped
const forked = () ~> scoped(defer(4) |> forkScoped)
`,
      );
      const builtins = await project.cli(["check", "."]);
      assertEquals(builtins.exit, 1, builtins.stdout + builtins.stderr);
      assertEquals(
        builtins.stdout,
        "legacy.eff:4:29: error type-mismatch/015: write a direct call for the builtin `div`\n" +
          "legacy.eff:5:30: error type-mismatch/015: write a direct call for the builtin `trunc`\n" +
          "legacy.eff:6:25: error type-mismatch/015: write a direct call for the builtin `floor`\n" +
          "legacy.eff:7:28: error type-mismatch/015: write a direct call for the builtin `round`\n" +
          "legacy.eff:8:23: error type-mismatch/015: write a direct call for the builtin `ceil`\n" +
          "legacy.eff:9:26: error type-mismatch/015: write a direct call for the builtin `text`\n" +
          "legacy.eff:10:27: error type-mismatch/015: write a direct call for the builtin `len`\n" +
          "legacy.eff:11:28: error type-mismatch/015: write a direct call for the builtin `at`\n" +
          "legacy.eff:12:30: error type-mismatch/015: write a direct call for the builtin `sort`\n" +
          "legacy.eff:13:27: error type-mismatch/015: write a direct call for the builtin `Some`\n" +
          "legacy.eff:14:34: error type-mismatch/015: write a direct call for the builtin `retrySchedule`\n" +
          "legacy.eff:15:29: error type-mismatch/015: write a direct call for the builtin `map`\n" +
          "legacy.eff:16:31: error type-mismatch/015: write a direct call for the builtin `filter`\n" +
          "legacy.eff:17:29: error type-mismatch/015: write a direct call for the builtin `fold`\n" +
          "legacy.eff:18:33: error type-mismatch/015: write a direct call for the builtin `map`\n" +
          "legacy.eff:19:66: error type-mismatch/015: write a direct call for the builtin `map`\n" +
          "legacy.eff:20:34: error type-mismatch/015: write a direct call for the builtin `fail`\n" +
          "legacy.eff:21:39: error type-mismatch/015: write a direct call for the builtin `all`\n" +
          "legacy.eff:22:36: error type-mismatch/015: write a direct call for the builtin `run`\n" +
          "legacy.eff:23:37: error type-mismatch/015: write a direct call for the builtin `scoped`\n" +
          "legacy.eff:24:41: error type-mismatch/015: write a direct call for the builtin `forkScoped`\n",
      );

      await project.edit(
        "legacy.eff",
        `import { Int, S } from "./m.eff"
type Positive = int where (n) => n > 0
type Row = { n: Int }
const read = (): Int[] with S.log ~> { S.log(1); [1] }
const piped = (row: Row): Positive with S.log ~>
  if (row.n > 0) { read() |> fold(Positive(row.n), (acc, item) => acc) } else { Positive(1) }
const inlined = (row: Row): Positive with S.log ~>
  if (row.n > 0) { fold(read(), Positive(row.n), (acc, item) => acc) } else { Positive(1) }
const captured = (row: Row): Positive with S.log ~>
  if (row.n > 0) {
    const values = read()
    fold(values, Positive(row.n), (acc, item) => acc)
  } else { Positive(1) }
`,
      );
      const refinement = await project.cli(["check", "."]);
      assertEquals(refinement.exit, 1, refinement.stdout + refinement.stderr);
      assertEquals(
        refinement.stdout,
        "legacy.eff:6:30: error type-mismatch/015: write a direct call for the builtin `fold`\n" +
          "legacy.eff:12:27: error type-mismatch/013: the value of Positive does not prove the required refinement Positive\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli constructor migration preserves refinement proofs and wire tags", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "identity-constructor-migration" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.mts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        stored: { _tag: "m#Stored", id: "p1" },
        called: { _tag: "m#Pin", id: "p1" },
        bound: { _tag: "m#Pin", id: "p1" },
        calledWire: { _tag: "m#Pin", id: "p1" },
        boundWire: { _tag: "m#Pin", id: "p1" },
        calledProof: [2, 1],
        boundProof: [2, 1],
        contextual: [],
      }]);

      await project.edit(
        "legacy.eff",
        'import { Pin, Positive, Stored } from "./m.eff"\n' +
          "const tagged = (stored: Stored): Pin => stored |> Pin\n" +
          "const untagged = (): Positive => 1 |> Positive()\n",
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1, legacy.stdout + legacy.stderr);
      const message =
        "error type-mismatch/015: write a direct call for this constructor stage\n";
      assertEquals(
        legacy.stdout,
        "legacy.eff:2:51: " + message + "legacy.eff:3:39: " + message,
      );

      await project.edit(
        "legacy.eff",
        'import { Entity, Id, Positive, Queue, Secret, Stored } from "./m.eff"\n' +
          "const empty = (): Queue => [] |> Queue\n" +
          "const wrongType = () => false |> Id\n" +
          "const wrongArity = () => 1 |> Positive(2)\n" +
          'const foreign = () => "s" |> Secret\n' +
          "const alias = (stored: Stored) => stored |> Entity\n",
      );
      const invalid = await project.cli(["check", "."]);
      assertEquals(invalid.exit, 1, invalid.stdout + invalid.stderr);
      assertEquals(
        invalid.stdout,
        "legacy.eff:2:28: error type-mismatch/012: an empty list needs an expected array or tuple type\n" +
          "legacy.eff:3:25: error type-mismatch/003: the value of Id has type boolean, but string is expected\n" +
          "legacy.eff:4:31: error type-mismatch/004: the type with identity `Positive` takes one argument, but 2 are given\n" +
          "legacy.eff:5:30: error sealed/001: only the declaring module can construct the sealed type `Secret`\n" +
          "legacy.eff:6:45: error type-mismatch/010: `Entity` has no identity; only a type with identity is a constructor\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli requires explicit identity schemas for schema runners", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "schema-runner-arity" },
    async (project) => {
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      assertEquals(
        build.stderr,
        "1 module, 0 diagnostics, wrote 2 files\n",
      );
      const run = await runApplication(project, "main.mts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        decoded: { name: "Ada" },
        encoded: { name: "Ada" },
      }]);

      await project.edit(
        "legacy.eff",
        `import { User } from "./m.eff"
export const decodeLegacy = (raw: unknown): User fails SchemaError ~> schemaDecode(raw)
export const encodeLegacy = (user: User): User fails SchemaError ~> schemaEncode(user)
`,
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1, legacy.stdout + legacy.stderr);
      assertEquals(
        legacy.stdout,
        "legacy.eff:2:71: error type-mismatch/004: `schemaDecode` takes 2 arguments, but 1 is given\n" +
          "legacy.eff:3:69: error type-mismatch/004: `schemaEncode` takes 2 arguments, but 1 is given\n",
      );
      assertEquals(legacy.stderr, "2 modules, 2 diagnostics\n");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check --fix and build --tsc support reserved Scope in with and Effect requirement clauses under writtenContracts", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "written-contracts-scope" },
    async (project) => {
      const fix = await project.cli(["check", "--fix", "."]);
      assertEquals(fix.exit, 0, fix.stdout + fix.stderr);
      assert(
        Deno.readTextFileSync(`${project.root}/m.eff`).includes(
          "export const missingScope = (): void fails never with Scope | Audit.log ~> {",
        ),
        Deno.readTextFileSync(`${project.root}/m.eff`),
      );
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);
      const declarations = `type Count = int
service Store {
  read(): Count
  write(): void
}
service Empty {}
`;
      await project.edit(
        "methods.eff",
        declarations +
          `export type Pending = Effect<Count, never, Store | Scope>
export const inspect = (layerValue: Layer<Store, never, Empty | Store | Scope>): void => {}
export const load = (): Count with Store ~> Store.read()
export const quiet = (): Count with Empty => 1
`,
      );
      const legacy = await project.cli(["check", "."]);
      assertEquals(legacy.exit, 1, legacy.stdout + legacy.stderr);
      assertEquals(
        legacy.stdout,
        "methods.eff:7:44: error requirement-contract/005: write the required methods of service `Store`\n" +
          "methods.eff:8:57: error requirement-contract/005: write the required methods of service `Empty`\n" +
          "methods.eff:8:65: error requirement-contract/005: write the required methods of service `Store`\n" +
          "methods.eff:9:36: error requirement-contract/005: write the required methods of service `Store`\n" +
          "methods.eff:10:37: error requirement-contract/005: write the required methods of service `Empty`\n",
      );
      const expanded = await project.cli(["check", "--fix", "."]);
      assertEquals(expanded.exit, 0, expanded.stdout + expanded.stderr);
      assertEquals(
        expanded.stderr,
        "3 modules, 0 diagnostics, fixed 4 locations in 1 file\n",
      );
      const fixedText = declarations +
        `export type Pending = Effect<Count, never, Store.read | Store.write | Scope>
export const inspect = (layerValue: Layer<Store, never, Store.read | Store.write | Scope>): void => {}
export const load = (): Count with Store.read | Store.write ~> Store.read()
export const quiet = (): Count with never => 1
`;
      assertEquals(
        Deno.readTextFileSync(`${project.root}/methods.eff`),
        fixedText,
      );
      const repeated = await project.cli(["check", "--fix", "."]);
      assertEquals(repeated.exit, 0, repeated.stdout + repeated.stderr);
      assertEquals(repeated.files, {});
      const strict = await project.cli(["build", ".", "--tsc"]);
      assertEquals(strict.exit, 0, strict.stdout + strict.stderr);

      await project.edit(
        "methods.eff",
        fixedText.replace("  write(): void", "  write(): void\n  reset(): void")
          .replace("~> Store.read()", "~> { Store.reset(); Store.read() }"),
      );
      const drift = await project.cli(["check", "."]);
      assertEquals(drift.exit, 1);
      assertEquals(
        drift.stdout,
        "methods.eff:10:64: error requirement-contract/001: the body requires Store.reset, which the `with` clause does not list\n" +
          "methods.eff:10:66: note: requires `Store.reset` here\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check --matrix keeps the Scope column without coupling independent exports on Scope", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "matrix-scope-uncoupled" },
    async (project) => {
      const step = await project.cli(["check", ".", "--matrix"]);
      assertEquals(step.exit, 0, step.stdout + step.stderr);
      assertEquals(
        step.stdout,
        "Axiomatic Design Matrix (uncoupled): 2 exports, 3 dependencies\n" +
          "FR      Mode    Scope  ports#A  ports#B\n" +
          "m#jobA  effect  S      W        .\n" +
          "m#jobB  effect  S      .        W\n" +
          "legend: R=readonly  I=idempotent  W=write  S=Scope  C=Clock  N=Random  D=Declassify  .=none\n",
      );
      await project.edit(
        "m.eff",
        'import { A, Int } from "./ports.eff"\n' +
          "export const jobA = (n: Int): void with A.writeA | Scope ~> { forkScoped(A.writeA(n)) }\n" +
          "export const jobB = (n: Int): void with A.writeA | Scope ~> { forkScoped(A.writeA(n)) }\n",
      );
      const shared = await project.cli(["check", ".", "--matrix"]);
      assertEquals(shared.exit, 0, shared.stdout + shared.stderr);
      assertEquals(
        shared.stdout,
        "Axiomatic Design Matrix (coupled): 2 exports, 2 dependencies\n" +
          "FR      Mode    Scope  ports#A\n" +
          "m#jobA  effect  S      W\n" +
          "m#jobB  effect  S      W\n" +
          "legend: R=readonly  I=idempotent  W=write  S=Scope  C=Clock  N=Random  D=Declassify  .=none\n" +
          "coupled pairs:\n" +
          "  m#jobA <-> m#jobB on ports#A\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check --fix writes the right arrow and a second run changes nothing", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "check-fix-writes-arrows" },
    async (project) => {
      const fix = await project.cli(["check", "--fix", "."]);
      assertEquals(fix.exit, 0);
      assertEquals(fix.stdout, "");
      assertEquals(
        fix.stderr,
        "1 module, 0 diagnostics, fixed 3 functions in 1 file\n",
      );
      assertEquals(
        Deno.readTextFileSync(`${project.root}/m.eff`),
        "export type Id = string\n" +
          "export error Missing = { id: Id }\n" +
          "export service Store {\n" +
          "  find(id: Id): Id fails Missing\n" +
          "}\n" +
          "export const lookup = (id: Id): Id fails Missing with Store.find ~> Store.find(id)\n" +
          "export const label = (id: Id): Id => id\n" +
          "export const load = (id: Id): Id with Store.find ~> Store.find(id)\n",
      );
      const again = await project.cli(["check", "."]);
      assertEquals(again.exit, 0);
      assertEquals(again.stdout, "");
      assertEquals(again.stderr, "1 module, 0 diagnostics\n");
      const second = await project.cli(["check", "--fix", "."]);
      assertEquals(second.exit, 0);
      assertEquals(second.stdout, "");
      assertEquals(second.stderr, "1 module, 0 diagnostics\n");
      assertEquals(second.files, {});
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check rejects outer Ref writes in retry and accepts retry-local Ref writes", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "retry-outer-ref-write" },
    async (project) => {
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      assertEquals(
        bad.stdout,
        "m.eff:4:3: error requirement-contract/003: `retry` cannot write an outer `Ref`; create the `Ref` inside `retry` or move the write outside `retry`\n" +
          "m.eff:5:5: note: writes an outer `Ref` here\n" +
          "m.eff:6:5: note: writes an outer `Ref` here\n" +
          "m.eff:11:3: error requirement-contract/003: `retry` cannot write an outer `Ref`; create the `Ref` inside `retry` or move the write outside `retry`\n" +
          "m.eff:12:16: note: writes an outer `Ref` here\n" +
          "m.eff:12:41: note: writes an outer `Ref` here\n",
      );
      await project.edit(
        "m.eff",
        "export type Int = int\n\n" +
          "export const ok = (count: Ref<Int>): Int ~>\n" +
          "  retry({\n" +
          "    const local = makeRef(getRef(count))\n" +
          "    setRef(local, 1)\n" +
          "    updateRef(local, (n) => n + 1)\n" +
          "    all([defer(setRef(local, 2)), defer(setRef(local, 3))])\n" +
          "    getRef(local)\n" +
          "  }, { times: 2 })\n",
      );
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      assertEquals(built.stderr, "1 module, 0 diagnostics, wrote 2 files\n");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check follows a name, a timeout, and a finalizer to a repeated or lost write, and the repaired program runs each write once", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-rules-through-names" },
    async (project) => {
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      const repeats =
        "`retry` can repeat Billing.charge after it succeeds, because the attempt can still fail; give each call its own `retry`";
      assertEquals(
        bad.stdout,
        `app.eff:4:3: error requirement-contract/003: ${repeats}\n` +
          "app.eff:5:5: note: can succeed here\n" +
          "app.eff:4:9: note: can end with `TimeoutError` after that here\n" +
          `app.eff:10:3: error requirement-contract/003: ${repeats}\n` +
          "app.eff:10:9: note: can succeed and then fail in this call\n" +
          `app.eff:14:3: error requirement-contract/003: ${repeats}\n` +
          "app.eff:13:21: note: can succeed and then fail in this call\n" +
          `app.eff:18:3: error requirement-contract/003: ${repeats}\n` +
          "app.eff:19:5: note: can fail here\n" +
          "app.eff:21:5: note: can succeed after that here\n" +
          "app.eff:26:3: error requirement-contract/003: `retry` cannot write an outer `Ref`; create the `Ref` inside `retry` or move the write outside `retry`\n" +
          "app.eff:29:32: note: writes an outer `Ref` here\n" +
          "app.eff:38:3: error requirement-contract/003: concurrent `all` cannot use `setRef` on an outer `Ref`; use atomic `updateRef` or create the `Ref` inside the branch\n" +
          "app.eff:38:8: note: uses `setRef` on an outer `Ref` here; use atomic `updateRef` instead\n" +
          "app.eff:38:26: note: uses `setRef` on an outer `Ref` here; use atomic `updateRef` instead\n" +
          "app.eff:44:3: error requirement-contract/003: `race` cannot write an outer `Ref`; create the `Ref` inside the raced branch or move the write outside `race`\n" +
          "app.eff:46:7: note: writes an outer `Ref` here\n" +
          "app.eff:58:12: error requirement-contract/003: `layer` method Meter.value is declared `readonly` and cannot write an outer `Ref`\n" +
          "app.eff:59:7: note: writes an outer `Ref` here\n",
      );

      const app = Deno.readTextFileSync(`${project.root}/app.eff`);
      const repairs: readonly (readonly [string, string])[] = [
        [
          "  retry(timeout({\n    Billing.charge(1)\n    Billing.settle()\n  }, 20ms), { times: 2 })",
          "{\n  retry(Billing.charge(1), { times: 2 })\n  retry(timeout(Billing.settle(), 20ms), { times: 2 })\n}",
        ],
        [
          "  retry(chargeAndAudit(1), { times: 2 })\n\nexport const stored",
          "{\n  retry(Billing.charge(1), { times: 2 })\n  retry(Billing.audit(), { times: 2 })\n}\n\nexport const stored",
        ],
        [
          "  const job = defer(chargeAndAudit(1))\n  retry(run(job), { times: 2 })",
          "  const job = defer(Billing.audit())\n  Billing.charge(1)\n  retry(run(job), { times: 2 })",
        ],
        [
          "  retry(try {\n    Billing.audit()\n  } finally {\n    Billing.charge(1)\n  }, { times: 2 })",
          '  retry(try {\n    Billing.audit()\n  } finally (outcome) {\n    if (outcome._tag === "Success") { Billing.charge(1) }\n  }, { times: 2 })',
        ],
        [
          "  retry({\n    runStream(\n      unfold(",
          "  {\n    runStream(\n      unfold(",
        ],
        [
          "    Billing.audit()\n  }, { times: 2 })\n  getRef(seen)",
          "    retry(Billing.audit(), { times: 2 })\n  }\n  getRef(seen)",
        ],
        [
          "all([increment(count), increment(count)], { concurrency: 2 })",
          "all([updateRef(count, (n) => n + 1), updateRef(count, (n) => n + 1)], { concurrency: 2 })",
        ],
        [
          "  const count = makeRef(0)\n  race(([\n    defer({\n      setRef(count, 42)\n      sleep(1s)\n      1\n    }),\n    defer(2),\n  ]))\n  getRef(count)",
          "  race(([\n    {\n      const count = makeRef(0)\n      setRef(count, 42)\n      sleep(1s)\n      getRef(count)\n    },\n    2,\n  ]))",
        ],
        [
          "      updateRef(reads, (n) => n + 1)\n",
          "",
        ],
      ];
      const repaired = repairs.reduce((text, [from, to]) => {
        assert(text.includes(from), from);
        return text.replace(from, to);
      }, app).replace("chargeAndAudit, increment, ", "");
      await project.edit("app.eff", repaired);
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      // The compiler before this rule accepted the first program. It printed 2
      // charges in each of the first four rows, and 2, 1, and 42 in the others.
      assertEquals(run.lines, [{
        limited: { result: 7, charges: 1 },
        called: { result: 7, charges: 1 },
        stored: { result: 7, charges: 1 },
        finished: { result: 7, charges: 1 },
        streamed: { result: 1, charges: 0 },
        counted: 2,
        raced: 2,
      }]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check refuses an idempotent layer method that can fail after its write, and the repaired layer writes once", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "idempotent-layer-method" },
    async (project) => {
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      assertEquals(
        bad.stdout,
        "app.eff:17:9: error requirement-contract/003: `layer` method Repo.save is declared `idempotent` and cannot fail after Store.put succeeds; do the work that can fail before that call, or handle its failure\n" +
          "app.eff:18:19: note: can succeed here\n" +
          "app.eff:19:5: note: can fail after that here\n",
      );
      const app = Deno.readTextFileSync(`${project.root}/app.eff`);
      const body = "    const saved = Store.put(n)\n    Audit.read(saved)\n";
      assert(app.includes(body));
      await project.edit(
        "app.eff",
        app.replace(body, "    Audit.read(n)\n    Store.put(n)\n"),
      );
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      // The compiler before this rule accepted the first layer, which wrote twice.
      assertEquals(run.lines, [{ result: 7, puts: 1, audits: 2 }]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check refuses a retry that can repeat a successful write and accepts one retry per call", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "retry-repeated-success" },
    async (project) => {
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      assertEquals(
        bad.stdout,
        "m.eff:14:3: error requirement-contract/003: `retry` can repeat Store.save after it succeeds, because the attempt can still fail; give each call its own `retry`\n" +
          "m.eff:15:21: note: can succeed here\n" +
          "m.eff:16:5: note: can fail after that here\n",
      );
      await project.edit(
        "m.eff",
        "export type Text = string\n" +
          "export type Order = { sku: Text }\n" +
          "export error StoreFailure = { message: string }\n\n" +
          "export service Store {\n" +
          "  idempotent save(order: Order): Text fails StoreFailure\n" +
          "}\n\n" +
          "export service Ack {\n" +
          "  readonly read(sku: Text): void fails StoreFailure\n" +
          "}\n\n" +
          "export const record = (order: Order): Text fails StoreFailure with Store.save | Ack.read ~> {\n" +
          "  const receipt = retry(Store.save(order), { times: 1 })\n" +
          "  retry(Ack.read(order.sku), { times: 1 })\n" +
          "  receipt\n" +
          "}\n",
      );
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      assertEquals(built.stderr, "1 module, 0 diagnostics, wrote 2 files\n");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli interface and diff classify PATCH, MINOR, and MAJOR contract changes", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "contract-diff-semver" },
    async (project) => {
      const snap = await project.cli(["interface", "."]);
      assertEquals(snap.exit, 0, snap.stdout + snap.stderr);
      assert(snap.stdout.includes('"version": 1'));
      await project.edit("baseline.json", snap.stdout);

      // 1. Body-only comment/reorder refactor -> PATCH
      const initial = Deno.readTextFileSync(`${project.root}/api.eff`);
      await project.edit(
        "api.eff",
        `// body-only comment\n${
          initial.replace("text(n)", "{ const out = text(n); out }")
        }`,
      );
      const patch = await project.cli([
        "diff",
        "baseline.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(patch.exit, 0, patch.stdout + patch.stderr);
      assertEquals(
        patch.stdout,
        "Contract diff: PATCH (no public contract changes)\n",
      );

      // 2. Compatible additions & strengthenings -> MINOR
      await project.edit(
        "api.eff",
        initial
          .replace(
            "export sealed type NonNeg = int where (n) => n >= 0",
            "export sealed type NonNeg = int where (n) => n > 0",
          )
          .replace(
            "export const format = (n: Int): Text => text(n)",
            "export const format = (n: Int): Text => text(n)\nexport const extra = (): Int => 2",
          ),
      );
      const minor = await project.cli([
        "diff",
        "baseline.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(minor.exit, 0, minor.stdout + minor.stderr);
      assert(
        minor.stdout.startsWith(
          "Contract diff: MINOR (0 breaking, 2 compatible)\n",
        ),
      );
      assert(
        minor.stdout.includes(
          "MINOR  type NonNeg: strengthened refinement on sealed type",
        ),
      );
      assert(minor.stdout.includes("MINOR  value extra: added export"));

      // A stronger marker binds each implementation of the method, so it breaks.
      await project.edit(
        "api.eff",
        initial.replace(
          "  save(id: Text): void",
          "  idempotent save(id: Text): void",
        ),
      );
      const stronger = await project.cli([
        "diff",
        "baseline.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(stronger.exit, 1, stronger.stdout + stronger.stderr);
      assertEquals(
        stronger.stdout,
        "Contract diff: MAJOR (1 breaking, 0 compatible)\n\n" +
          "module api:\n" +
          "  MAJOR  service Store: strengthened replayability of method `save` from non-idempotent write to idempotent; each host Layer must now obey the `idempotent` rule, and a source `layer` can stop compiling\n",
      );

      // 3. Breaking changes (inferred failure growth, pure->effect, weakened replayability, sealed open type) -> MAJOR
      await project.edit(
        "api.eff",
        initial
          .replace(
            "export type Positive = int where (n) => n > 0",
            "export sealed type Positive = int where (n) => n > 0",
          )
          .replace(
            "  readonly find(id: Text): Text fails Missing",
            "  find(id: Text): Text fails Missing",
          )
          .replace(
            "export const format = (n: Int): Text => text(n)",
            "export const format = (n: Int): Text ~> { sleep(0ms); text(n) }",
          )
          .replace(
            "export const load = (id: Text): Text with Store.find ~>\n  Store.find(id)",
            "export const load = (id: Text): Text with Store.find | Store.save ~> {\n  Store.save(id)\n  if (len(id) === 0) { fail(RateLimited({ message: id })) }\n  Store.find(id)\n}",
          ),
      );
      const majorReport = await project.cli(["diff", "baseline.json", "."]);
      assertEquals(
        majorReport.exit,
        0,
        majorReport.stdout + majorReport.stderr,
      );
      assert(majorReport.stdout.startsWith("Contract diff: MAJOR ("));
      assert(
        majorReport.stdout.includes(
          "MAJOR  service Store: weakened replayability of method `find`",
        ),
      );
      assert(
        majorReport.stdout.includes(
          "MAJOR  type Positive: sealed previously open type",
        ),
      );
      assert(
        majorReport.stdout.includes(
          "MAJOR  value format: changed from pure (`=>`) to effect (`~>`)",
        ),
      );
      assert(
        majorReport.stdout.includes(
          "MAJOR  value load: added failure `RateLimited`",
        ),
      );
      assert(
        majorReport.stdout.includes(
          "MAJOR  value load: added requirement `Store.save`",
        ),
      );

      const majorGate = await project.cli([
        "diff",
        "baseline.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(majorGate.exit, 1);
      assertEquals(majorGate.stdout, majorReport.stdout);

      // 4. Invalid snapshot file -> usage error exit 2
      await project.edit("broken.json", "{not json");
      const badJson = await project.cli(["diff", "broken.json", "."]);
      assertEquals(badJson.exit, 2);
      assert(badJson.stderr.includes("not valid JSON"));

      await project.edit("wrong-ver.json", '{"version": 99, "modules": {}}');
      const badVer = await project.cli(["diff", "wrong-ver.json", "."]);
      assertEquals(badVer.exit, 2);
      assert(badVer.stderr.includes("version 1 project interface"));

      // 5. Missing path -> usage error exit 2
      const missing = await project.cli(["diff", "no-such-file.json", "."]);
      assertEquals(missing.exit, 2);
      assert(missing.stderr.includes("does not exist"));

      // 6. Broad SemVer matrix: parameter widening, result narrowing, effect->pure,
      //    removed failure/requirement, unsealing, module/type/error/service additions & removals,
      //    refinement weakening/open strengthening/equivalent predicate, and directory-vs-directory diff
      await project.edit("extra.eff", "export type Extra = string\n");
      const addedMod = await project.cli([
        "diff",
        "baseline.json",
        ".",
      ]);
      assertEquals(addedMod.exit, 0);
      assert(addedMod.stdout.includes("MINOR  added exported module"));

      const snapWithExtra = await project.cli(["interface", "."]);
      assertEquals(snapWithExtra.exit, 0);
      await project.edit("with-extra.json", snapWithExtra.stdout);

      await project.edit(
        "api.eff",
        "export type Int = int\n" +
          "export type Num = number\n" +
          "export type Text = string\n" +
          "export type NonNeg = int where (n) => n >= 0 && n <= 100\n" +
          "export type Positive = int where (n) => n >= 0\n" +
          "export type Active = { id: Text }\n" +
          "export tagged type Closed = { id: Text, note: Text }\n" +
          "export type State = Active\n" +
          "export error Missing = { id: Text, detail: Text }\n" +
          "export error AddedErr = { code: Int }\n" +
          "export service Store {\n" +
          "  readonly find(id: Text): Int\n" +
          "  ping(): void\n" +
          "}\n" +
          "export service ExtraSvc {\n" +
          "  readonly ok(): Int\n" +
          "}\n" +
          'export const version: Text = "1"\n' +
          "export const format = (n: Int, extra: Int): Text => text(n + extra)\n" +
          "export const checkedEntry = (input: { n: Positive }): Positive => input.n\n" +
          "export const load = (id: Text): Text => id\n",
      );
      const broad = await project.cli(["diff", "baseline.json", "."]);
      assertEquals(broad.exit, 0, broad.stdout + broad.stderr);
      assert(
        broad.stdout.includes(
          "MINOR  type NonNeg: unsealed previously sealed type",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  type NonNeg: strengthened refinement on open type",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  type Positive: weakened refinement predicate",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  type Active: changed tagged record representation",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes("MAJOR  type Closed: changed base type"),
        broad.stdout,
      );
      assert(
        broad.stdout.includes("MAJOR  type State: changed alias definition"),
        broad.stdout,
      );
      assert(
        broad.stdout.includes("MAJOR  error Missing: changed error fields"),
        broad.stdout,
      );
      assert(
        broad.stdout.includes("MINOR  error AddedErr: added exported error"),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  error RateLimited: removed exported error",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes("MAJOR  service Store: removed method `save`"),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  service Store: added method `ping` (breaks Layer adapters)",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  service Store: changed signature of method `find`",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MINOR  service ExtraSvc: added exported service",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  value version: changed type incompatibly",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  value format: changed parameter count from 1 to 2",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MAJOR  value checkedEntry: stopped validating raw input at parameter 1",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MINOR  value load: changed from effect (`~>`) to pure (`=>`); a TypeScript caller that runs the result as an Effect stops compiling\n",
        ),
        broad.stdout,
      );
      assert(
        broad.stdout.includes("MINOR  value load: removed failure `Missing`"),
        broad.stdout,
      );
      assert(
        broad.stdout.includes(
          "MINOR  value load: removed requirement `Store.find`",
        ),
        broad.stdout,
      );

      // 7. Contravariant parameter widening & covariant result narrowing (MINOR), plus directory-vs-directory diff
      await project.edit("v1/effektive.json", "{}\n");
      await project.edit(
        "v1/m.eff",
        "export type Text = string\n" +
          "export tagged type A = { id: Text }\n" +
          "export tagged type B = { id: Text }\n" +
          "export type AB = A | B\n" +
          "export const accept = (x: A): AB => x\n" +
          "export const acceptOpt = (x: Option<A>): Option<AB> => match x { Some(v) => Some(v), None => None }\n" +
          "export const acceptArr = (x: A[]): AB[] => x\n" +
          "export const acceptTup = (x: [A]): [AB] => x\n" +
          "export const acceptEff = (x: Effect<A>): Effect<AB> => x\n" +
          "export const acceptFn = (f: (x: AB) => A): (x: A) => AB => f\n" +
          "export const raw = (x: { a: Text }): Text => x.a\n",
      );
      await project.edit("v2/effektive.json", "{}\n");
      await project.edit(
        "v2/m.eff",
        "export type Text = string\n" +
          "export tagged type A = { id: Text }\n" +
          "export tagged type B = { id: Text }\n" +
          "export type AB = A | B\n" +
          "export const accept = (x: AB): A => match x { A(v) => v, B(v) => A({ id: v.id }) }\n" +
          "export const acceptOpt = (x: Option<AB>): Option<A> => match x { Some(v) => Some(accept(v)), None => None }\n" +
          "export const acceptArr = (x: AB[]): A[] => map(x, (v) => accept(v))\n" +
          'export const acceptTup = (x: [AB]): [A] => [A({ id: "x" })]\n' +
          "export const acceptEff = (x: Effect<AB>): Effect<A> => defer(accept(run(x)))\n" +
          "export const acceptFn = (f: (x: A) => AB): (x: AB) => A => (v: AB) => accept(f(accept(v)))\n" +
          "export const raw = (x): Text ~> x.a\n",
      );
      const dirDiff = await project.cli(["diff", "v1", "v2"]);
      assertEquals(dirDiff.exit, 0, dirDiff.stdout + dirDiff.stderr);
      assert(
        dirDiff.stdout.includes(
          "MINOR  value accept: widened parameter 1 type",
        ),
        dirDiff.stdout,
      );
      assert(
        dirDiff.stdout.includes("MINOR  value accept: narrowed result type"),
        dirDiff.stdout,
      );
      assert(
        dirDiff.stdout.includes(
          "MINOR  value acceptOpt: widened parameter 1 type",
        ),
        dirDiff.stdout,
      );
      assert(
        dirDiff.stdout.includes(
          "MINOR  value acceptArr: widened parameter 1 type",
        ),
        dirDiff.stdout,
      );
      assert(
        dirDiff.stdout.includes(
          "MINOR  value acceptTup: widened parameter 1 type",
        ),
        dirDiff.stdout,
      );
      assert(
        dirDiff.stdout.includes(
          "MINOR  value acceptEff: widened parameter 1 type",
        ),
        dirDiff.stdout,
      );
      assert(
        dirDiff.stdout.includes(
          "MINOR  value acceptFn: widened parameter 1 type",
        ),
        dirDiff.stdout,
      );
      assert(
        dirDiff.stdout.includes(
          "MINOR  value raw: added entry input validation at parameter 1",
        ),
        dirDiff.stdout,
      );

      // 8. Removed module, removed value/type/service, added type, alias<->nominal, and incomparable predicates
      const removedMod = await project.cli([
        "diff",
        "with-extra.json",
        "baseline.json",
      ]);
      assertEquals(removedMod.exit, 0);
      assert(removedMod.stdout.includes("MAJOR  removed exported module"));

      await project.edit(
        "v1/m.eff",
        "export type Int = int\n" +
          "export type Text = string\n" +
          "export type Gone = string\n" +
          "export type Shift = int where (n) => n > 5\n" +
          "export type Equiv = int where (n) => n >= 1\n" +
          "export type KindChange = Text\n" +
          "export service OldSvc { ok(): Int }\n" +
          "export const goneVal: Int = 1\n",
      );
      await project.edit(
        "v2/m.eff",
        "export type Int = int\n" +
          "export type Text = string\n" +
          "export type Fresh = string\n" +
          "export type Shift = int where (n) => n < 0\n" +
          "export type Equiv = int where (n) => n > 0\n" +
          "export type KindChange = string\n",
      );
      const removals = await project.cli(["diff", "v1", "v2"]);
      assertEquals(removals.exit, 0, removals.stdout + removals.stderr);
      assert(
        removals.stdout.includes("MAJOR  value goneVal: removed export"),
        removals.stdout,
      );
      assert(
        removals.stdout.includes("MAJOR  type Gone: removed exported type"),
        removals.stdout,
      );
      assert(
        removals.stdout.includes("MINOR  type Fresh: added exported type"),
        removals.stdout,
      );
      assert(
        removals.stdout.includes(
          "MAJOR  type Shift: changed refinement predicate",
        ),
        removals.stdout,
      );
      assert(!removals.stdout.includes("Equiv"), removals.stdout);
      assert(
        removals.stdout.includes(
          "MAJOR  type KindChange: changed type identity kind",
        ),
        removals.stdout,
      );
      assert(
        removals.stdout.includes(
          "MAJOR  service OldSvc: removed exported service",
        ),
        removals.stdout,
      );

      // 9. Project with diagnostics exits 1 on `interface` and `diff`
      await project.edit("v2/m.eff", "export const broken = (): Int => nope\n");
      const brokenIface = await project.cli(["interface", "v2"]);
      assertEquals(brokenIface.exit, 1);
      const brokenDiff = await project.cli(["diff", "v1", "v2"]);
      assertEquals(brokenDiff.exit, 1);

      // 10. A change of a declaration that an export reaches but does not export
      for (const root of ["r1", "r2", "q1", "q2"]) {
        await project.edit(`${root}/effektive.json`, "{}\n");
      }
      const reached = (dep: string, m: string) => [
        `export type Int = int\n` +
        `type Part = { ${dep}: Int }\n` +
        `export type Shared = { part: Part }\n` +
        `export const one = (): Shared => { part: { ${dep}: 1 } }\n`,
        'import { one, Shared } from "./dep.eff"\n' +
        "export type Int = int\n" +
        "export const two = (): Shared => one()\n" +
        m,
      ];
      const [depBefore, mBefore] = reached(
        "count",
        "type Detail = { count: Int }\n" +
          "export const report = (): Detail => { count: 1 }\n" +
          "type Inner = { count: Int }\n" +
          "type Outer = { inner: Inner }\n" +
          "export const nested = (): Outer => { inner: { count: 1 } }\n" +
          "type Grown = { count: Int }\n" +
          "export const grown = (): Grown => { count: 1 }\n" +
          "type Pct = int where (p) => p >= 0 && p <= 100\n" +
          "export const half = (p: Pct): Int => 1\n" +
          "error Down = { code: Int }\n" +
          "export const down = (): Int fails Down ~> fail(Down({ code: 1 }))\n" +
          "service Port { readonly read(): Int }\n" +
          "export const ask = (): Int with Port.read ~> Port.read()\n" +
          "export type Shown = { count: Int }\n" +
          "export const shown = (): Shown => { count: 1 }\n" +
          "type Alias = Int\n" +
          "export const size = (): Alias => 1\n" +
          "type Old = { id: Int }\n" +
          "export const swap = (): Old => { id: 1 }\n",
      );
      const [depAfter, mAfter] = reached(
        "amount",
        "type Detail = { amount: Int }\n" +
          "export const report = (): Detail => { amount: 1 }\n" +
          "type Inner = { amount: Int }\n" +
          "type Outer = { inner: Inner }\n" +
          "export const nested = (): Outer => { inner: { amount: 1 } }\n" +
          "type Grown = { count: Int, note: Int }\n" +
          "export const grown = (): Grown => { count: 1, note: 2 }\n" +
          "type Pct = int where (p) => p >= 0 && p <= 10\n" +
          "export const half = (p: Pct): Int => 1\n" +
          "error Down = { reason: Int }\n" +
          "export const down = (): Int fails Down ~> fail(Down({ reason: 1 }))\n" +
          "service Port { readonly read(): Option<Int> }\n" +
          "export const ask = (): Int with Port.read ~> match (Port.read()) { Some(v) => v, None => 0 }\n" +
          "type Shown = { count: Int }\n" +
          "export const shown = (): Shown => { count: 1 }\n" +
          "type Alias = Int\n" +
          "export const size = (): Int => 1\n" +
          "type New = { id: Int }\n" +
          "export const swap = (): New => { id: 1 }\n",
      );
      await project.edit("r1/dep.eff", depBefore);
      await project.edit("r1/m.eff", mBefore);
      await project.edit("r2/dep.eff", depAfter);
      await project.edit("r2/m.eff", mAfter);
      const reachedReport =
        "Contract diff: MAJOR (9 breaking, 1 compatible)\n\n" +
        "module dep:\n" +
        "  MAJOR  type Part: changed base type\n\n" +
        "module m:\n" +
        "  MAJOR  error Down: changed error fields\n" +
        "  MAJOR  service Port: changed signature of method `read`\n" +
        "  MAJOR  type Detail: changed base type\n" +
        "  MAJOR  type Grown: changed base type\n" +
        "  MAJOR  type Inner: changed base type\n" +
        "  MAJOR  type Pct: strengthened refinement on open type\n" +
        "  MAJOR  type Shown: removed exported type\n" +
        "  MAJOR  value swap: changed result type incompatibly\n" +
        "  MINOR  value size: narrowed result type\n";
      const fromDirs = await project.cli([
        "diff",
        "r1",
        "r2",
        "--fail-on-major",
      ]);
      assertEquals(fromDirs.exit, 1, fromDirs.stdout + fromDirs.stderr);
      assertEquals(fromDirs.stdout, reachedReport);
      for (const root of ["r1", "r2"]) {
        const saved = await project.cli(["interface", root]);
        assertEquals(saved.exit, 0, saved.stdout + saved.stderr);
        await project.edit(`${root}.json`, saved.stdout);
      }
      const fromSnapshots = await project.cli([
        "diff",
        "r1.json",
        "r2.json",
        "--fail-on-major",
      ]);
      assertEquals(fromSnapshots.exit, 1);
      assertEquals(fromSnapshots.stdout, reachedReport);

      // A private type that no export reaches is not part of the contract.
      for (const [root, field] of [["q1", "count"], ["q2", "amount"]]) {
        await project.edit(
          `${root}/m.eff`,
          "export type Int = int\n" +
            `type Hidden = { ${field}: Int }\n` +
            `const h = (): Hidden => { ${field}: 1 }\n` +
            `export const report = (): Int => h().${field}\n`,
        );
      }
      const unreached = await project.cli([
        "diff",
        "q1",
        "q2",
        "--fail-on-major",
      ]);
      assertEquals(unreached.exit, 0, unreached.stdout + unreached.stderr);
      assertEquals(
        unreached.stdout,
        "Contract diff: PATCH (no public contract changes)\n",
      );

      // 11. An unchanged source `layer` stops compiling under the new marker.
      const port = (marker: string) =>
        `export service Read { ${marker} get(): void }\n`;
      await project.edit("ro/effektive.json", "{}\n");
      await project.edit("ro/m.eff", port("idempotent"));
      const oldPort = await project.cli(["interface", "ro"]);
      assertEquals(oldPort.exit, 0, oldPort.stdout + oldPort.stderr);
      await project.edit("ro.json", oldPort.stdout);
      await project.edit(
        "ro/c.eff",
        'import { Read } from "./m.eff"\n' +
          "export service Back { idempotent get(): void }\n" +
          "export const live: Layer<Read, never, Back.get> =\n" +
          "  layer(Read, { get: () ~> Back.get() })\n",
      );
      const compiles = await project.cli(["check", "ro"]);
      assertEquals(compiles.exit, 0, compiles.stdout + compiles.stderr);
      await project.edit("ro/m.eff", port("readonly"));
      const refused = await project.cli(["check", "ro"]);
      assertEquals(refused.exit, 1, refused.stdout + refused.stderr);
      assert(
        refused.stdout.includes(
          "requirement-contract/003: `layer` method Read.get is declared `readonly` and cannot call Back.get, which is not declared `readonly`",
        ),
        refused.stdout,
      );
      await project.remove("ro/c.eff");
      const marked = await project.cli([
        "diff",
        "ro.json",
        "ro",
        "--fail-on-major",
      ]);
      assertEquals(marked.exit, 1, marked.stdout + marked.stderr);
      assertEquals(
        marked.stdout,
        "Contract diff: MAJOR (1 breaking, 0 compatible)\n\n" +
          "module m:\n" +
          "  MAJOR  service Read: strengthened replayability of method `get` from idempotent to readonly; each host Layer must now obey the `readonly` rule, and a source `layer` can stop compiling\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check --pretty renders source excerpts, typo suggestions, refinement hints, and related notes", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "pretty-diagnostics-and-hints" },
    async (project) => {
      const pretty = await project.cli(["check", ".", "--pretty"]);
      assertEquals(pretty.exit, 1);
      assert(
        pretty.stdout.includes("-- ERROR [unknown-name/002] "),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("Hint: did you mean `BookId`?"),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("-- ERROR [unknown-name/003] "),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("Hint: did you mean `find`?"),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("-- ERROR [type-mismatch/006] "),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("-- ERROR [type-mismatch/005] "),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("Hint: did you mean `title`?"),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("-- ERROR [unknown-name/001] "),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("Hint: did you mean `count`?"),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("-- ERROR [type-mismatch/013] "),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("Hint: value contradicts `value > 0`"),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes(
          "Hint: cannot prove `value > 0` from facts in scope; guard with `if` or narrow the input type",
        ),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("-- ERROR [requirement-contract/003] "),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes(
          "Note: writes an outer `Ref` here (app.eff:16:5)",
        ),
        pretty.stdout,
      );
      assert(
        pretty.stdout.includes("16 |     setRef(count, 1)"),
        pretty.stdout,
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli proves builtin refinement preconditions at compile time and emits guardless code", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "builtin-refinement-proofs" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const emitted = Deno.readTextFileSync(`${project.root}/app.ts`);
      assert(!emitted.includes("division by zero"), emitted);
      assert(!emitted.includes("negative duration"), emitted);
      assert(!emitted.includes("race of no jobs"), emitted);
      assert(
        !emitted.includes("randomInt needs max greater than min"),
        emitted,
      );

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        safeDiv: -3,
        directDiv: 4,
        guardedRem: [-1, 0],
        matchedDiv: [3, 0],
        scaleDuration: [333, 0],
        napOk: 1,
        napNeg: 0,
        timedVal: 7,
        rolled: 2,
        pairVal: 1,
        manyEmpty: 0,
        manyOne: 9,
        bounded: [50, 0, 9, 0, 6],
      }]);

      await project.edit(
        "invalid.eff",
        [
          "type Int = int",
          "export const zeroDiv = (a: Int): Int => div(a, 0)",
          "export const unguardedRem = (a: Int, b: Int): Int => a % b",
          "export const unguardedDurDiv = (d: Duration, n: Int): Duration => d / n",
          "export const negSleep = (): void ~> sleep(0ms - 1ms)",
          "export const unguardedTimeout = (d: Duration): Int fails TimeoutError ~> timeout(1, d)",
          "export const equalRange = (): Int ~> randomInt(5, 5)",
          "export const emptyRace = (): Int ~> race([])",
          "export const unguardedRace = (jobs: Effect<Int, never, never>[]): Int ~> race(jobs)",
          "type Pct = int where (n) => n >= 0 && n <= 100",
          "export const signedRem = (n: Int): Pct => Pct(n % 7)",
          "",
        ].join("\n"),
      );
      const invalid = await project.cli(["check", ".", "--pretty"]);
      assertEquals(invalid.exit, 1);
      for (
        const expected of [
          "NonZeroInt",
          "NonNegDuration",
          "OrderedBounds",
          "NonEmptyJobs",
          "Hint: value contradicts `value < 0 || value > 0`",
          "Hint: value contradicts `value >= 0`",
          "Hint: value contradicts `min < max`",
          "Hint: value contradicts `len(value) > 0`",
        ]
      ) {
        assert(
          invalid.stdout.includes(expected),
          `${expected}\n${invalid.stdout}`,
        );
      }
      // `n % 7` of a plain `int` can be negative, so it stays refused.
      const refused = await project.cli(["check", "."]);
      assert(
        refused.stdout.split("\n").some((line) =>
          /^invalid\.eff:11:\d+: error type-mismatch\/013:/.test(line)
        ),
        refused.stdout,
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli gives a record literal at a refined tagged type its tag", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "refined-tagged-literal" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      const order = (id: string) => ({ _tag: "app#Order", id: id });
      assertEquals(run.lines, [{
        make: order("a"),
        constant: order("b"),
        inField: order("c"),
        inList: [order("d")],
        inSome: order("e"),
        inCall: "f",
        inUnion: order("g"),
      }]);

      // A literal at a union names its variant, also when the variant is refined.
      const app = Deno.readTextFileSync(`${project.root}/app.eff`);
      await project.edit(
        "app.eff",
        app.replace('=> Verified({ id: "g" })', '=> ({ id: "g" })'),
      );
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      assertEquals(
        bad.stdout,
        "app.eff:15:38: error type-mismatch/003: a record literal does not pick a variant; write `Refund({ ... })` or `Verified({ ... })`\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli builds TypeScript that compiles and runs with nominalBrands", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "nominal-brands-compile" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        parsed: {
          _id: "Option",
          _tag: "Some",
          value: { price: 4, name: "tea" },
        },
        total: 7,
        choose: [1, 2],
        adder: 6,
        sorted: [1, 2, 3],
        large: [5],
        lengths: [6],
        isSmall: true,
        prices: [1, 2],
        withTax: { price: 1, tax: 2 },
        counted: 1,
        patient: 3,
      }]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli enforces sealed TS brands, checked service results and errors, and host anti-aliasing", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "host-boundary-soundness" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      const contracts = Deno.readTextFileSync(`${project.root}/contracts.ts`);
      assert(
        contracts.includes("declare const $TokenIdBrand: unique symbol;"),
        contracts,
      );
      assert(
        contracts.includes("declare const $ReceiptBrand: unique symbol;"),
        contracts,
      );
      assert(
        contracts.includes("declare const $TreeBrand: unique symbol;"),
        contracts,
      );

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines.length, 1);
      const output = run.lines[0] as Record<string, unknown>;
      assertEquals(output.sealed, { token: 5, receipt: "paid", treeSize: 1 });
      assert(
        typeof output.badCountDefect === "string" &&
          output.badCountDefect.startsWith(
            "host value of Vault.count does not match its type: ",
          ),
        String(output.badCountDefect),
      );
      assert(
        typeof output.badErrorDefect === "string" &&
          output.badErrorDefect.startsWith(
            "host value of Vault.load error does not match its type: ",
          ),
        String(output.badErrorDefect),
      );
      assertEquals(output.loadIsolated, { first: 10, tag: "orig" });
      assertEquals(output.entryIsolated, { total: 2, first: 7 });
      // A host value that changes gives a checked snapshot or the defect.
      assertEquals(output.validThenInvalid, 10);
      assert(
        String(output.invalidThenValid).startsWith(
          "host value of Vault.load does not match its type: ",
        ),
        String(output.invalidThenValid),
      );

      // A changed field of a typed error is a defect, on both failure paths.
      const changedError = output.changedError as Record<string, unknown>;
      for (
        const [path, label] of [
          ["direct", "Ledger.balance error"],
          ["streamed", "Ledger.history error"],
        ]
      ) {
        assert(
          String(changedError[path]).startsWith(
            `host value of ${label} does not match its type: `,
          ),
          `${path}: ${changedError[path]}`,
        );
      }
      // A valid typed error keeps its instance, class, and tag.
      const kept = { same: true, instance: true, tag: "contracts#Short" };
      assertEquals(output.validError, {
        direct: 5,
        streamed: 5,
        passed: kept,
        passedStream: kept,
      });

      const checkForgery = async (
        file: string,
        source: string,
        expect: string,
      ) => {
        await project.edit(file, source);
        const checked = await new Deno.Command(Deno.execPath(), {
          args: ["check", file],
          cwd: project.root,
          stdout: "piped",
          stderr: "piped",
        }).output();
        const stderr = new TextDecoder().decode(checked.stderr);
        assert(checked.code !== 0, `${file} unexpectedly passed deno check`);
        assert(stderr.includes(expect), `${file}: ${stderr}`);
      };
      await checkForgery(
        "forge-raw-int.ts",
        'import { readToken } from "./contracts.ts";\nreadToken(5);\n',
        "$TokenIdBrand",
      );
      await checkForgery(
        "forge-make-token.ts",
        'import { TokenId, readToken } from "./contracts.ts";\nreadToken(TokenId.make(5));\n',
        "not callable",
      );
      await checkForgery(
        "forge-make-receipt.ts",
        'import { Receipt, makeToken, readReceipt } from "./contracts.ts";\nreadReceipt(Receipt.make({ id: makeToken(1), label: "x" }));\n',
        "not callable",
      );
      await checkForgery(
        "forge-make-tree.ts",
        'import { Tree, treeSize } from "./contracts.ts";\ntreeSize(Tree.make({ kids: [] }));\n',
        "not callable",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli compiles schemaNullable and structural Equal.equals and rejects domain null and non-data equality", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "schema-nullable-and-equality" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      const emitted = Deno.readTextFileSync(`${project.root}/domain.ts`);
      assert(emitted.includes("Schema.OptionFromNullOr"), emitted);
      assert(emitted.includes("Equal.equals"), emitted);

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        decodedNullIsNone: true,
        decodedNullHasNick: false,
        decodedSomeName: "Ada",
        decodedSomeNick: "A",
        encodedNull: { name: null },
        encodedSome: { name: "Ada", nick: "A" },
        recSameKeyOrder: true,
        recDiff: true,
        shapeSame: true,
        shapeDiff: false,
        optSame: true,
        optNone: true,
        optMixed: false,
        listSame: true,
        listDiff: false,
        tupleSame: true,
        tupleDiff: false,
        errSame: true,
        errDiff: false,
      }]);

      await project.edit(
        "bad.eff",
        'import { Circle, Flag, Int, Square } from "./domain.eff"\n' +
          "type Nil = null\n" +
          "export const badShape = (a: Circle, b: Square): Flag => a === b\n" +
          "export const badUnknown = (a: unknown, b: unknown): Flag => a === b\n" +
          "export const badFn = (f: (x: Int) => Int, g: (x: Int) => Int): Flag => f === g\n",
      );
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      assert(bad.stdout.includes("syntax/020"), bad.stdout);
      assert(
        bad.stdout.includes("type-mismatch/007") &&
          bad.stdout.includes("Circle and Square") &&
          bad.stdout.includes("unknown and unknown") &&
          bad.stdout.includes("(Int) => Int and (Int) => Int"),
        bad.stdout,
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli preserves identity on string+, blocks identity-erased adoption, and enforces forbidClock/forbidRandom and matrix C/N columns", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "identity-erosion-and-ambient-rules" },
    async (project) => {
      const matrix = await project.cli(["check", ".", "--matrix"]);
      assertEquals(matrix.exit, 0, matrix.stdout + matrix.stderr);
      assertEquals(
        matrix.stdout,
        "Axiomatic Design Matrix (uncoupled): 8 exports, 3 dependencies\n" +
          "FR                           Mode    Random  ports#Clock  Clock\n" +
          "deterministic#area           pure    .       .            .\n" +
          "deterministic#prefixId       pure    .       .            .\n" +
          "app#nextRoll                 effect  N       .            .\n" +
          "app#portTime                 effect  .       R            .\n" +
          "app#systemTime               effect  .       .            C\n" +
          "deterministic#fromUserClock  effect  .       R            .\n" +
          "helpers#readRuntimeClock     effect  .       .            C\n" +
          "helpers#rollDie              effect  N       .            .\n" +
          "legend: R=readonly  I=idempotent  W=write  S=Scope  C=Clock  N=Random  D=Declassify  .=none\n",
      );

      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        prefixId: "usr_42",
        area: 42,
        fixed: 1_700_000_000_000,
        port: 1_700_000_000_000,
        systemTimeIsPositiveInt: true,
        rollInRange: true,
      }]);

      await project.edit(
        "bad_identity.eff",
        'import { Cents, Meters, Title, UserId } from "./ports.eff"\n' +
          'export const leakId = (u: UserId): Title => u + ""\n' +
          "export const erasedMul = (a: Cents, b: Cents): Meters => a * b\n" +
          "export const erasedLocal = (a: Cents, b: Cents): Cents => {\n" +
          "  const p = a * b\n" +
          "  p\n" +
          "}\n",
      );
      const badId = await project.cli(["check", "."]);
      assertEquals(badId.exit, 1);
      assert(
        badId.stdout.includes(
          "the function body has type UserId, but Title is expected",
        ) &&
          badId.stdout.includes("construct `Meters(...)` explicitly") &&
          badId.stdout.includes("construct `Cents(...)` explicitly"),
        badId.stdout,
      );
      await project.remove("bad_identity.eff");

      await project.edit(
        "deterministic.eff",
        'import { Clock, Int, Meters, UserId } from "./ports.eff"\n' +
          'import { readRuntimeClock, rollDie } from "./helpers.eff"\n' +
          'export const prefixId = (id: UserId): UserId => "usr_" + id\n' +
          "export const area = (w: Meters, h: Meters): Meters => Meters(w * h)\n" +
          "export const fromUserClock = (): Instant with Clock.tick ~> Clock.tick()\n" +
          "export const badClock = (): Instant ~> readRuntimeClock()\n" +
          "export const badRandom = (): Int ~> rollDie()\n",
      );
      const badAmbient = await project.cli(["check", ".", "--pretty"]);
      assertEquals(badAmbient.exit, 1);
      assert(
        badAmbient.stdout.includes("requirement-contract/004") &&
          badAmbient.stdout.includes("`badClock` uses runtime `Clock`") &&
          badAmbient.stdout.includes("`badRandom` uses runtime `Random`"),
        badAmbient.stdout,
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli proves race/concurrency safety, relational len, non-negative retrySchedule, and ambient Clock/Random diffs", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "concurrency-and-refinement-proofs" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      const emitted = Deno.readTextFileSync(`${project.root}/app.ts`);
      assert(emitted.includes("const $schedule ="), emitted);
      assert(!emitted.includes("negative retry delay"), emitted);
      const schedStart = emitted.indexOf("const $schedule =");
      const schedEnd = emitted.indexOf(";\n\n", schedStart);
      assert(
        !emitted.slice(schedStart, schedEnd).includes("RangeError"),
        emitted.slice(schedStart, schedEnd),
      );

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        retried: 99,
        reads: 2,
        racedIsValid: true,
        mappedInList: true,
        prepended: [1, 2, 3],
        filtered: [2, 5],
        summed: 10,
        combined: 30,
      }]);

      // Reject unsafe race, concurrent setRef, and negative retrySchedule delay
      await project.edit(
        "bad.eff",
        'import { Int, Transient } from "./app.eff"\n' +
          "service UnsafeWriter { write(): Int }\n" +
          "export const badRaceSvc = (): Int with UnsafeWriter.write ~>\n" +
          "  race([UnsafeWriter.write(), 2])\n" +
          "export const badRaceRef = (r: Ref<Int>): Int ~>\n" +
          "  race([{ setRef(r, 1); 1 }, 2])\n" +
          "export const badAllRef = (r: Ref<Int>): [Int, Int] ~>\n" +
          "  all([{ setRef(r, 1); 1 }, 2], { concurrency: 2 })\n" +
          "export const badMapRef = (xs: Int[], r: Ref<Int>): Int[] ~>\n" +
          '  map(xs, (x) ~> { setRef(r, x); x }, { concurrency: "unbounded" })\n' +
          "export const badSched = (): RetrySchedule<Transient> =>\n" +
          "  retrySchedule((e: Transient, attempt: Int) => Some(0ms - 1ms))\n",
      );
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      assert(
        bad.stdout.includes("requirement-contract/003") &&
          bad.stdout.includes("type-mismatch/013"),
        bad.stdout,
      );
      await project.remove("bad.eff");

      // Ambient Clock/Random additions classify as MAJOR in `effektive diff`
      const snap = await project.cli(["interface", "."]);
      assertEquals(snap.exit, 0, snap.stdout + snap.stderr);
      await project.edit("baseline.json", snap.stdout);

      const currentApp = Deno.readTextFileSync(`${project.root}/app.eff`);
      await project.edit(
        "app.eff",
        currentApp.replace(
          "export const allConcurrent = (): Int ~> {\n",
          "export const allConcurrent = (): Int ~> {\n  const _t = now()\n  const _n = randomInt(0, 5)\n",
        ),
      );
      const diff = await project.cli([
        "diff",
        "baseline.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(diff.exit, 1, diff.stdout + diff.stderr);
      assert(
        diff.stdout.includes("Contract diff: MAJOR") &&
          diff.stdout.includes("added ambient Clock dependency") &&
          diff.stdout.includes("added ambient Random dependency"),
        diff.stdout,
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli proves total get indexing, tryInt, safe-int elision, and --audit-host FFI checks", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "total-indexing-and-host-audit" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      const emitted = Deno.readTextFileSync(`${project.root}/app.ts`);
      assert(emitted.includes("xs[0]!"), emitted);
      assert(emitted.includes("xs[i]!"), emitted);
      assert(!emitted.includes("$at("), emitted);
      assert(emitted.includes("const $tryInt ="), emitted);
      assert(emitted.includes("? a + b : 0"), emitted);
      assert(emitted.includes("=> a * b;"), emitted);
      assert(emitted.includes("$int(a + b)"), emitted);

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        payloadOk: true,
        head: 10,
        pickValid: 30,
        pickOut: 0,
        trySafe: 42,
        negZeroNormalized: true,
        tryFracNone: true,
        tryNaNNone: true,
        tryInfNone: true,
        tryBigNone: true,
        boundedSum: 100,
        scaled: 120,
        rawAdd: 15,
      }]);

      // Clean host passes `--audit-host` (safe `as unknown` is permitted).
      const cleanAudit = await project.cli(["check", ".", "--audit-host"]);
      assertEquals(cleanAudit.exit, 0, cleanAudit.stdout + cleanAudit.stderr);
      assert(
        cleanAudit.stderr.includes("host audit: 1 file scanned, 0 findings"),
        cleanAudit.stderr,
      );

      // Unsafe host escapes fail `--audit-host --pretty`.
      await project.edit(
        "bad_host.ts",
        "// @ts-ignore\n" +
          "export const bypass = (x: unknown) => x as any;\n" +
          "export const dbl = (y: string) => (y as unknown) as number;\n",
      );
      const dirtyAudit = await project.cli([
        "check",
        ".",
        "--audit-host",
        "--pretty",
      ]);
      assertEquals(dirtyAudit.exit, 1, dirtyAudit.stdout + dirtyAudit.stderr);
      assert(
        dirtyAudit.stdout.includes("host-audit/001") &&
          dirtyAudit.stdout.includes("host-audit/002"),
        dirtyAudit.stdout,
      );
      assert(
        dirtyAudit.stderr.includes("host audit: 2 files scanned, 3 findings"),
        dirtyAudit.stderr,
      );
      await project.remove("bad_host.ts");

      // Only the complete generated header exempts a file. The audit reads the
      // same directories as the compiler: `dist/` but no dot directory.
      const unsafe = "export const bypass = (x: unknown) => x as any;\n";
      await project.edit(
        "notes.ts",
        `// Generated from my notes, edited by hand.\n${unsafe}`,
      );
      await project.edit(
        "stale.ts",
        "// Generated from old.eff by the Effektive compiler. Do not edit.\n" +
          unsafe,
      );
      await project.edit("dist/host.ts", unsafe);
      await project.edit(".cache/host.ts", unsafe);
      const ownership = await project.cli(["check", ".", "--audit-host"]);
      assertEquals(ownership.exit, 1, ownership.stdout + ownership.stderr);
      assertEquals(
        ownership.stdout.trimEnd().split("\n").map((line) =>
          line.split(" ")[0]
        ),
        ["dist/host.ts:1:41:", "notes.ts:2:41:"],
      );
      assert(
        ownership.stderr.includes("host audit: 3 files scanned, 2 findings"),
        ownership.stderr,
      );
      for (
        const path of ["notes.ts", "stale.ts", "dist/host.ts", ".cache/host.ts"]
      ) await project.remove(path);

      // Unguarded `get` and unit-typed `tryInt` fail `check`.
      await project.edit(
        "bad.eff",
        'import { Int } from "./app.eff"\n' +
          "export const badGet = (xs: Int[], i: Int): Int => get(xs, i)\n" +
          "export const badTryInt = (): Option<Int> => tryInt(5ms)\n",
      );
      const bad = await project.cli(["check", "."]);
      assertEquals(bad.exit, 1);
      assert(
        bad.stdout.includes("type-mismatch/013") &&
          bad.stdout.includes("type-mismatch/003"),
        bad.stdout,
      );
      await project.remove("bad.eff");
    },
  );
  assertReceipt(receipt);
});

Deno.test("e2e cli: secret non-interference, Redacted runtime, forbidDeclassify, matrix D, and diff", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "secret-non-interference" },
    async (project) => {
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      const authEmitted = Deno.readTextFileSync(`${project.root}/auth.ts`);
      assert(authEmitted.includes("Schema.RedactedFromValue("), authEmitted);
      assert(authEmitted.includes("Redacted.make<string>"), authEmitted);
      assert(authEmitted.includes("Redacted.value("), authEmitted);

      const ran = await runApplication(project, "main.ts");
      assertEquals(ran.exit, 0, ran.stderr);
      assertEquals(ran.lines, [{
        apiKeyString: "<redacted>",
        apiKeyJson: '"<redacted>"',
        roleString: "<redacted>",
        tenant: "acme",
        emptyRejected: true,
        authorized: true,
        rotatedRedacted: "<redacted>",
        rogueRejected: true,
        header: "Bearer sk-live-999",
      }]);

      const matrix = await project.cli(["check", ".", "--matrix"]);
      assertEquals(matrix.exit, 0, matrix.stdout + matrix.stderr);
      assert(
        matrix.stdout.includes("Declassify") &&
          matrix.stdout.includes("auth#authHeader") &&
          matrix.stdout.includes("D=Declassify"),
        matrix.stdout,
      );

      // Save baseline interface snapshot, then add `declassify` to an exported fn -> MAJOR
      const baseSnap = await project.cli(["interface", "."]);
      assertEquals(baseSnap.exit, 0, baseSnap.stdout + baseSnap.stderr);
      await project.edit("base.json", baseSnap.stdout);
      const origAuth = await Deno.readTextFile(`${project.root}/auth.eff`);
      await project.edit(
        "auth.eff",
        `${
          origAuth.replace(
            'export const issueKey = (): ApiKey => ApiKey("sk-live-999")',
            'export const issueKey = (): ApiKey => { const k = ApiKey("sk-live-999"); const raw = declassify(k); if (len(raw) > 0) { ApiKey(raw) } else { k } }',
          )
        }`,
      );
      const diffRes = await project.cli([
        "diff",
        "base.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(diffRes.exit, 1, diffRes.stdout + diffRes.stderr);
      assert(
        diffRes.stdout.includes("added secret declassification"),
        diffRes.stdout,
      );
      await project.edit("auth.eff", origAuth);
      await project.remove("base.json");

      // Direct secret sinks, foreign sealed declassify, and transitive forbidDeclassify fail check.
      await project.edit(
        "leak.eff",
        'import { ApiKey, AuthRequest, requestSchema, Text } from "./auth.eff"\n' +
          "error BadErr = { k: ApiKey }\n" +
          'const badLog = (k: ApiKey): void ~> log("k", { fields: { k: k } })\n' +
          "const badEnc = (r: AuthRequest): AuthRequest fails SchemaError ~> schemaEncode(requestSchema, r)\n" +
          "const badDec = (k: ApiKey): AuthRequest fails SchemaError ~> schemaDecode(requestSchema, k)\n" +
          "const badSeal = (k: ApiKey): Text => declassify(k)\n",
      );
      const leakCheck = await project.cli(["check", "."]);
      assertEquals(leakCheck.exit, 1, leakCheck.stdout + leakCheck.stderr);
      assert(
        leakCheck.stdout.includes("secret/001") &&
          leakCheck.stdout.includes("sealed/001"),
        leakCheck.stdout,
      );
      await project.remove("leak.eff");

      const origApp = await Deno.readTextFile(`${project.root}/app.eff`);
      await project.edit(
        "app.eff",
        origApp.replace("Vault", "authHeader, Text, Vault") +
          "\nexport const sneaky = (k: ApiKey): Text => authHeader(k)\n",
      );
      const archCheck = await project.cli(["check", "."]);
      assertEquals(archCheck.exit, 1, archCheck.stdout + archCheck.stderr);
      assert(
        archCheck.stdout.includes("requirement-contract/004") &&
          archCheck.stdout.includes("declassify"),
        archCheck.stdout,
      );
      await project.edit("app.eff", origApp);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli enforces verified lifecycle state machines end to end", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "lifecycle-workflow" },
    async (project) => {
      const build = await project.cli(["build", ".", "--tsc"]);
      assertEquals(build.exit, 0, build.stdout + build.stderr);

      const emittedOrders = await Deno.readTextFile(
        `${project.root}/orders.ts`,
      );
      assert(
        !emittedOrders.includes("OrderFlow"),
        "lifecycle must emit zero runtime code or imports",
      );

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        shippedTag: "contracts#Shipped",
        adjustedTotal: 750,
        tracking: "trk-42",
        cancelledTag: "contracts#Cancelled",
        cancelShippedFailed: true,
        decodedTag: "contracts#Paid",
      }]);

      // Contract diff: removing a transition is MAJOR, adding one is MINOR.
      const baseSnap = await project.cli(["interface", "."]);
      assertEquals(baseSnap.exit, 0, baseSnap.stdout + baseSnap.stderr);
      await project.edit("base.json", baseSnap.stdout);
      const origContracts = await Deno.readTextFile(
        `${project.root}/contracts.eff`,
      );
      await project.edit(
        "contracts.eff",
        origContracts.replace(
          "Pending -> Paid | Cancelled",
          "Pending -> Paid | Shipped | Cancelled",
        ),
      );
      const minorDiff = await project.cli([
        "diff",
        "base.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(minorDiff.exit, 0, minorDiff.stdout + minorDiff.stderr);
      assert(
        minorDiff.stdout.includes("MINOR") &&
          minorDiff.stdout.includes("Pending -> Shipped"),
        minorDiff.stdout,
      );

      await project.edit(
        "contracts.eff",
        origContracts.replace(
          "Paid -> Paid | Shipped | Cancelled",
          "Paid -> Paid | Shipped",
        ),
      );
      const origOrders = await Deno.readTextFile(`${project.root}/orders.eff`);
      await project.edit(
        "orders.eff",
        origOrders.replace(
          "Paid(p) => Cancelled({ id: p.id, reason: reason }),",
          "Paid(p) => fail(InvalidTransition({ id: p.id })),",
        ),
      );
      const majorDiff = await project.cli([
        "diff",
        "base.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(majorDiff.exit, 1, majorDiff.stdout + majorDiff.stderr);
      assert(
        majorDiff.stdout.includes("MAJOR") &&
          majorDiff.stdout.includes("removed transition `Paid -> Cancelled`"),
        majorDiff.stdout,
      );
      await project.edit("contracts.eff", origContracts);
      await project.edit("orders.eff", origOrders);

      // A state that the lifecycle newly governs is MINOR when the type is new,
      // and MAJOR when a caller could already construct it.
      const refunded = "export tagged type Refunded = { id: OrderId }\n";
      await project.edit("contracts.eff", origContracts + refunded);
      const ungoverned = await project.cli(["interface", "."]);
      assertEquals(ungoverned.exit, 0, ungoverned.stdout + ungoverned.stderr);
      await project.edit("ungoverned.json", ungoverned.stdout);
      await project.edit(
        "contracts.eff",
        origContracts.replace(
          "Paid -> Paid | Shipped | Cancelled",
          "Paid -> Paid | Shipped | Cancelled | Refunded\n  Refunded -> Cancelled",
        ) + refunded,
      );
      const newState = await project.cli([
        "diff",
        "base.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(newState.exit, 0, newState.stdout + newState.stderr);
      assert(
        newState.stdout.startsWith("Contract diff: MINOR ") &&
          newState.stdout.includes("added transition `Paid -> Refunded`"),
        newState.stdout,
      );
      const governed = await project.cli([
        "diff",
        "ungoverned.json",
        ".",
        "--fail-on-major",
      ]);
      assertEquals(governed.exit, 1, governed.stdout + governed.stderr);
      assert(
        governed.stdout.split("\n").includes(
          "  MAJOR  lifecycle OrderFlow: added existing state(s) to lifecycle",
        ),
        governed.stdout,
      );
      await project.remove("ungoverned.json");
      await project.edit("contracts.eff", origContracts);
      await project.remove("base.json");

      // Illegal transitions, in-place terminal update, and schemaMake forge fail check.
      await project.edit(
        "bad.eff",
        'import { Order, OrderId, Paid, Pending, Shipped, Text } from "./contracts.eff"\n' +
          "const paidSchema: Schema<Paid> = schema()\n" +
          "const badForge = (id: OrderId, receipt: Text): Paid => Paid({ id: id, total: 10, receipt: receipt })\n" +
          "const badJump = (s: Shipped, receipt: Text): Paid => Paid({ id: s.id, total: 10, receipt: receipt })\n" +
          'const badUpdate = (s: Shipped): Shipped => ({ ...s, tracking: "x" })\n' +
          "const badMake = (id: OrderId, receipt: Text): Paid ~> schemaMake(paidSchema, { id: id, total: 10, receipt: receipt })\n" +
          'const badUnnarrowed = (o: Order): Shipped => Shipped({ id: "1", receipt: "r", tracking: "t" })\n',
      );
      const badCheck = await project.cli(["check", "."]);
      assertEquals(badCheck.exit, 1, badCheck.stdout + badCheck.stderr);
      assert(
        badCheck.stdout.includes("lifecycle/005") &&
          badCheck.stdout.includes("`Shipped` cannot transition to `Paid`") &&
          badCheck.stdout.includes(
            "without a `Shipped -> Shipped` transition",
          ) &&
          badCheck.stdout.includes("without narrowing to a predecessor state"),
        badCheck.stdout,
      );
      await project.remove("bad.eff");

      // A refinement of a state keeps the transition rule of the state. A record
      // that only contains a state, and a declared self-transition, stay legal.
      await project.edit(
        "refined.eff",
        'import { OrderId, Paid, Shipped, Text } from "./contracts.eff"\n' +
          "type Tracked = Shipped where (s) => len(s.tracking) > 0\n" +
          "type Short = Tracked where (s) => len(s.tracking) < 8\n" +
          "type Large = Paid where (p) => p.total > 100\n" +
          'const once = (s: Tracked): Tracked => ({ ...s, tracking: "x" })\n' +
          'const twice = (s: Short): Short => ({ ...s, tracking: "x" })\n' +
          'const forge = (id: OrderId, r: Text): Tracked => ({ id: id, receipt: r, tracking: "t" })\n' +
          "const grow = (p: Large): Large => ({ ...p, total: 200 })\n" +
          "const shrink = (p: Large): Large => ({ ...p, total: 1 })\n" +
          "const relabel = (w: { order: Shipped, note: Text }): { order: Shipped, note: Text } =>\n" +
          '  ({ ...w, note: "seen" })\n',
      );
      const refined = await project.cli(["check", "."]);
      assertEquals(refined.exit, 1, refined.stdout + refined.stderr);
      assertEquals(
        refined.stdout.split("\n").flatMap((line) => {
          const found = line.match(/^refined\.eff:(\d+):\d+: error ([^:]+):/);
          return found === null ? [] : [`${found[1]} ${found[2]}`];
        }),
        [
          "5 lifecycle/005",
          "6 lifecycle/005",
          "7 lifecycle/005",
          "9 type-mismatch/013",
        ],
        refined.stdout,
      );
      await project.remove("refined.eff");
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli test runs deterministic TestClock/Random/Arbitrary replay end to end", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-harness" },
    async (project) => {
      const human = await project.cli([
        "test",
        ".",
        "--seed",
        "42",
        "--samples",
        "6",
      ]);
      assertEquals(human.exit, 0, human.stdout + human.stderr);
      assert(
        human.stdout.includes(
          "PASS  workflow#waitDayAndRoll (effect, Clock, Random) — 6 samples, replay OK, virtual 24h 0m 0s",
        ),
        human.stdout,
      );
      assert(
        human.stdout.includes("PASS  workflow#activateWithLookup (effect)"),
        human.stdout,
      );
      assert(
        human.stdout.includes("PASS  workflow#checkSpan (effect)"),
        human.stdout,
      );
      assert(
        human.stdout.includes("PASS  workflow#purePort (pure)"),
        human.stdout,
      );
      assert(
        human.stdout.includes(
          "Summary: 4 passed, 0 failed, 0 skipped (seed 42)",
        ),
        human.stdout,
      );

      // JSON output is bit-for-bit identical across repeated runs with the same seed.
      const json1 = await project.cli([
        "test",
        ".",
        "--seed",
        "42",
        "--samples",
        "6",
        "--json",
      ]);
      const json2 = await project.cli([
        "test",
        ".",
        "--seed",
        "42",
        "--samples",
        "6",
        "--json",
      ]);
      assertEquals(json1.exit, 0, json1.stderr);
      assertEquals(json2.exit, 0, json2.stderr);
      assertEquals(json1.stdout, json2.stdout);
      const report = JSON.parse(json1.stdout);
      assertEquals(report.passed, 4);
      assertEquals(report.failed, 0);
      assertEquals(report.skipped, 0);
      const dayEntry = report.results.find((r: { name: string }) =>
        r.name === "waitDayAndRoll"
      );
      assertEquals(dayEntry.maxVirtualMs, 86_400_000);
      assertEquals(dayEntry.replayed, true);
      assertEquals(dayEntry.ambient, { clock: true, random: true });

      // `--emit` generates a standalone harness that passes strict `deno check`.
      const built = await project.cli(["build", ".", "--tsc"]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const emitted = await project.cli([
        "test",
        ".",
        "--seed",
        "42",
        "--samples",
        "4",
        "--emit",
        "replay_check.ts",
      ]);
      assertEquals(emitted.exit, 0, emitted.stdout + emitted.stderr);
      const tsc = await denoIo().denoCheck({
        cwd: project.root,
        config: tscConfig(),
        lock: tscLock(),
        files: ["replay_check.ts"],
      });
      assert(tsc.ok, tsc.ok ? "" : tsc.error.message);
      assertEquals(tsc.value.code, 0, tsc.value.stderr);
      await project.remove("replay_check.ts");

      // A runtime defect (safe integer overflow) fails with a reproducible seed.
      const origWorkflow = await Deno.readTextFile(
        `${project.root}/workflow.eff`,
      );
      await project.edit(
        "workflow.eff",
        `${origWorkflow}\nexport const badOverflow = (n: Int): Int => Int(n * 1000000000000000)\n`,
      );
      const defectRun = await project.cli([
        "test",
        ".",
        "--seed",
        "1",
        "--samples",
        "6",
      ]);
      assertEquals(defectRun.exit, 1, defectRun.stdout + defectRun.stderr);
      assert(
        defectRun.stdout.includes("FAIL  workflow#badOverflow (pure)") &&
          defectRun.stdout.includes("int overflow") &&
          defectRun.stdout.includes("reproduce with: --seed "),
        defectRun.stdout,
      );
      await project.edit("workflow.eff", origWorkflow);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli verifies Wave A stacked refinements, satisfiability, redundant guards, and monotone proofs end to end", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "wave7a-soundness" },
    async (project) => {
      const built = await project.cli(["build", "--tsc", "."]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        combined: 15,
        split: 2,
        product: 400,
        joined: [0, 7, 8, 9],
        clamped: 100,
        sealedPos: 25,
        rejectedZero: true,
        rejectedTooLarge: true,
      }]);

      // `effektive test` generates valid samples for stacked refined types and monotone exports.
      const tested = await project.cli([
        "test",
        ".",
        "--seed",
        "7",
        "--samples",
        "5",
      ]);
      assertEquals(tested.exit, 0, tested.stdout + tested.stderr);
      assert(
        tested.stdout.includes(
          "Summary: 6 passed, 0 failed, 0 skipped (seed 7)",
        ),
        tested.stdout,
      );

      // Unsatisfiable stacked refinement (`declaration/023`) and redundant guard (`refinement/001`) fail check.
      const origDomain = await Deno.readTextFile(`${project.root}/domain.eff`);
      await project.edit(
        "domain.eff",
        `${origDomain}\n` +
          "export type ImpossibleStacked = PositiveCents where (c) => c <= 0\n" +
          "export const redundant = (p: PositiveCents): PositiveCents =>\n" +
          "  if (p > 0) { p } else { PositiveCents(NonNegCents(Cents(1))) }\n",
      );
      const badCheck = await project.cli(["check", "."]);
      assertEquals(badCheck.exit, 1, badCheck.stdout + badCheck.stderr);
      assert(
        badCheck.stdout.includes("declaration/023") &&
          badCheck.stdout.includes("refinement/001") &&
          badCheck.stdout.includes("else branch is unreachable"),
        badCheck.stdout,
      );
      await project.edit("domain.eff", origDomain);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli verifies Wave B parse, filterMap, first/last/reduce1, multi-error decode, architecture rules, and nominalBrands end to end", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "wave7b-boundary" },
    async (project) => {
      const built = await project.cli(["build", "--tsc", "."]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      // Strict `deno check` accepts valid branded host code in main.ts.
      const validCheck = await deno(project.root, ["check", "main.ts"]);
      assertEquals(
        validCheck.code,
        0,
        validCheck.stdout + validCheck.stderr,
      );

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        user: "u_42",
        validPorts: [80, 443],
        goodEp: { host: "example.com", port: 443 },
        badEpNone: true,
        goodRangeOk: true,
        badRangeNone: true,
        goodKeyOk: true,
        badKeyNone: true,
        bounds: { first: 80, last: 443, max: 8080 },
        allErrorsBoth: true,
        checkedExportsBoth: true,
        checkedOk: 8443,
      }]);

      // Verify nominalBrands: true causes TypeScript to reject swapping OrderId for UserId.
      const origMain = await Deno.readTextFile(`${project.root}/main.ts`);
      await project.edit(
        "main.ts",
        `import { describeUser, OrderId } from "./domain.ts";\n` +
          `const oid = OrderId.make("o_1");\n` +
          `console.log(describeUser(oid));\n`,
      );
      const swapCheck = await deno(project.root, ["check", "main.ts"]);
      assertEquals(swapCheck.code, 1, swapCheck.stdout + swapCheck.stderr);
      assert(
        (swapCheck.stdout + swapCheck.stderr).includes("OrderId") &&
          (swapCheck.stdout + swapCheck.stderr).includes("UserId"),
        swapCheck.stdout + swapCheck.stderr,
      );
      await project.edit("main.ts", origMain);

      // `effektive test` runs cleanly with nominalBrands and checkedExports enabled.
      const tested = await project.cli([
        "test",
        ".",
        "--seed",
        "7",
        "--samples",
        "5",
      ]);
      assertEquals(tested.exit, 0, tested.stdout + tested.stderr);
      assert(
        tested.stdout.includes("0 failed"),
        tested.stdout,
      );

      // Verify architecture rules forbidUnknownInput and forbidSchemaDecode on domain.eff.
      const origDomain = await Deno.readTextFile(`${project.root}/domain.eff`);
      await project.edit(
        "domain.eff",
        `${origDomain}\n` +
          "export const rawLeak = (raw: unknown): Int => 1\n" +
          "const ps: Schema<Port> = schema()\n" +
          "export const decodeLeak = (n: Int): Port fails SchemaError ~> schemaDecode(ps, n)\n",
      );
      const badCheck = await project.cli(["check", "."]);
      assertEquals(badCheck.exit, 1, badCheck.stdout + badCheck.stderr);
      assert(
        badCheck.stdout.includes("requirement-contract/004") &&
          badCheck.stdout.includes("accepts `unknown`") &&
          badCheck.stdout.includes("calls `schemaDecode`"),
        badCheck.stdout,
      );
      await project.edit("domain.eff", origDomain);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli compiled rounding detects overflow at floating-point bounds", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "rounding-overflow" },
    async (project) => {
      const built = await project.cli(["build", "--tsc", "."]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);
      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      const limits = [
        "RangeError: int overflow",
        "RangeError: int overflow",
        9007199254740990,
        -9007199254740990,
      ];
      assertEquals(run.lines, [{
        rounding: [limits, limits, limits, limits],
        product: "RangeError: int overflow",
        quotient: "RangeError: int overflow",
        pair: "RangeError: int overflow",
      }]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli verifies Wave C finite floats, non-zero division, bounded rounding, and tag/boolean where predicates end to end", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "wave7c-floats-tags" },
    async (project) => {
      const built = await project.cli(["build", "--tsc", "."]);
      assertEquals(built.exit, 0, built.stdout + built.stderr);

      // Verify bounded rounding elides `$int(...)` in emitted TypeScript.
      const domainTs = await Deno.readTextFile(`${project.root}/domain.ts`);
      assert(
        domainTs.includes("Schema.Finite") &&
          domainTs.includes(
            "export const probabilityToPercent = (p: UnitInterval): Int => $round(p * 100);",
          ) &&
          !domainTs.includes("$int($round("),
        domainTs,
      );

      // Strict `deno check` accepts main.ts against emitted domain.ts.
      const validCheck = await deno(project.root, ["check", "main.ts"]);
      assertEquals(
        validCheck.code,
        0,
        validCheck.stdout + validCheck.stderr,
      );

      const run = await runApplication(project, "main.ts");
      assertEquals(run.exit, 0, run.stderr);
      assertEquals(run.lines, [{
        finiteRejectsBad: true,
        okRate: 0.25,
        zeroOptNone: true,
        nonZeroOptSome: true,
        inv: 0.25,
        zeroIsUnit: true,
        zeroIsFactor: false,
        oneIsFactor: true,
        pct: 38,
        pctApplied: 500,
        fixedApplied: 500,
        badPctRejected: true,
        activeRetries: 3,
        inactiveRetries: 0,
        badRetryRejected: true,
      }]);

      // `effektive test` generates valid finite floats and tag-coupled Discount / RetryConfig records deterministically.
      const tested = await project.cli([
        "test",
        ".",
        "--seed",
        "7",
        "--samples",
        "8",
      ]);
      assertEquals(tested.exit, 0, tested.stdout + tested.stderr);
      assert(
        tested.stdout.includes("0 failed") &&
          tested.stdout.includes("8 passed"),
        tested.stdout,
      );

      // Unguarded float division and uninhabited tag/float predicates fail `effektive check`.
      const origDomain = await Deno.readTextFile(`${project.root}/domain.eff`);
      await project.edit(
        "domain.eff",
        `${origDomain}\n` +
          "export const unguardedDiv = (x: Rate): Rate => Rate(1 / x)\n" +
          'export type ImpossibleTag = { kind: "percent" | "fixed" } where (d) => d.kind === "percent" && d.kind === "fixed"\n' +
          "export type ImpossibleFloat = number where (x) => x > 1 && x <= 1\n",
      );
      const badCheck = await project.cli(["check", "."]);
      assertEquals(badCheck.exit, 1, badCheck.stdout + badCheck.stderr);
      assert(
        badCheck.stdout.includes("type-mismatch/013") &&
          badCheck.stdout.includes("declaration/023"),
        badCheck.stdout,
      );
      await project.edit("domain.eff", origDomain);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check rejects an architecture service pattern that names a method", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "architecture-service-pattern" },
    async (project) => {
      const method = await project.cli(["check", "."]);
      assertEquals(method.exit, 2, method.stdout + method.stderr);
      assertEquals(
        method.stderr,
        "effektive: effektive.json is not a valid project file: architecture entry 1 has an invalid `forbidServices` pattern `m#Store.save`\n",
      );
      await project.edit(
        "effektive.json",
        '{ "architecture": [{ "from": "m", "forbidServices": ["m#Store"] }] }\n',
      );
      const service = await project.cli(["check", "."]);
      assertEquals(service.exit, 1, service.stdout + service.stderr);
      assert(
        service.stdout.startsWith(
          "m.eff:8:14: error requirement-contract/004: `query` requires `Store.load`, `Store.save`, which the `architecture` rule for `m` forbids\n",
        ),
        service.stdout,
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli test keeps the generated results of each readonly method apart", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-method-cache" },
    async (project) => {
      const run = await project.cli(["test", "."]);
      assertEquals(run.exit, 0, run.stdout + run.stderr);
      assertEquals(
        run.stdout,
        "Deterministic replay (seed 1, 12 samples/export):\n" +
          "  PASS  m#report (effect) — 12 samples, replay OK\n\n" +
          "Summary: 1 passed, 0 failed, 0 skipped (seed 1)\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli test prints flags that reproduce the failure", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-reproduce-command" },
    async (project) => {
      const failure = "  FAIL  m#bump (pure) — defect: int overflow\n" +
        "        reproduce with: --seed 1 --samples 2  input: [100]\n";
      const first = await project.cli(["test", "."]);
      assertEquals(first.exit, 1, first.stdout + first.stderr);
      assert(first.stdout.includes(failure), first.stdout);
      const again = await project.cli([
        "test",
        ".",
        "--seed",
        "1",
        "--samples",
        "2",
      ]);
      assertEquals(again.exit, 1, again.stdout + again.stderr);
      assert(again.stdout.includes(failure), again.stdout);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli test runs modules whose names differ only in punctuation", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-module-names" },
    async (project) => {
      const run = await project.cli(["test", "."]);
      assertEquals(run.exit, 0, run.stdout + run.stderr);
      assertEquals(
        run.stdout,
        "Deterministic replay (seed 1, 12 samples/export):\n" +
          "  PASS  a-b#size (pure) — 12 samples, replay OK\n" +
          "  PASS  a_b#size (pure) — 12 samples, replay OK\n\n" +
          "Summary: 2 passed, 0 failed, 0 skipped (seed 1)\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli test skips an export only for a service method that it requires", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-required-methods" },
    async (project) => {
      const run = await project.cli(["test", "."]);
      assertEquals(run.exit, 0, run.stdout + run.stderr);
      assertEquals(
        run.stdout,
        "Deterministic replay (seed 1, 12 samples/export):\n" +
          "  SKIP  m#opened (effect) — skipped: service method `Store.open` returns non-data type\n" +
          "  PASS  m#size (effect) — 12 samples, replay OK\n\n" +
          "Summary: 1 passed, 0 failed, 1 skipped (seed 1)\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli test runs an export that requires a private service", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "replay-private-service" },
    async (project) => {
      const run = await project.cli(["test", "."]);
      assertEquals(run.exit, 0, run.stdout + run.stderr);
      assertEquals(
        run.stdout,
        "Deterministic replay (seed 1, 12 samples/export):\n" +
          "  PASS  m#size (effect) — 12 samples, replay OK\n\n" +
          "Summary: 1 passed, 0 failed, 0 skipped (seed 1)\n",
      );
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli check tells that a `return` must be removed", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "return-hint" },
    async (project) => {
      const run = await project.cli(["check", ".", "--pretty"]);
      assertEquals(run.exit, 1, run.stdout + run.stderr);
      const hints = run.stdout.split("-- ERROR ").slice(1).map((block) => {
        const lines = block.split("\n");
        const header = lines[0].replace(/ -+ /, " ");
        return `${header} ${lines.find((line) => line.startsWith("Hint: "))}`;
      });
      const remove =
        "Hint: remove `return`: the last expression of a block gives its result";
      const repair =
        "Hint: Add the token or the construct that the message names.";
      assertEquals(hints, [
        `[syntax/007] m.eff:5:3 ${remove}`,
        `[unknown-name/001] m.eff:5:3 ${remove}`,
        `[syntax/008] m.eff:5:10 ${repair}`,
        `[syntax/007] m.eff:10:5 ${remove}`,
        `[unknown-name/001] m.eff:10:5 ${remove}`,
        `[syntax/008] m.eff:10:12 ${repair}`,
        "[syntax/007] m.eff:16:9 Hint: Rename the identifier so that it is not a reserved JavaScript word.",
        "[unknown-name/001] m.eff:20:48 Hint: did you mean `retry`?",
      ]);
    },
  );
  assertReceipt(receipt);
});

Deno.test("cli --version and -V print the version of deno.json", async () => {
  const repository = new URL("../../", import.meta.url);
  const { version } = JSON.parse(
    Deno.readTextFileSync(new URL("deno.json", repository)),
  );
  const receipt = await runScenario(
    { surface: "cli", name: "version-flag" },
    async (project) => {
      for (const flag of ["--version", "-V"]) {
        // Not `project.cli`: a receipt that holds the number breaks at each release.
        const run = await deno(project.root, [
          "run",
          "--quiet",
          "--config",
          fromFileUrl(new URL("deno.json", repository)),
          fromFileUrl(new URL("src/cli/main.ts", repository)),
          flag,
        ]);
        assertEquals(run.code, 0, run.stderr);
        assertEquals(run.stdout, `effektive ${version}\n`);
        project.record({
          kind: "cli-version",
          argv: [flag],
          exit: run.code,
          stdout: run.stdout.replace(version, "<version>"),
          stderr: run.stderr,
        });
      }
    },
  );
  assertReceipt(receipt);
});
