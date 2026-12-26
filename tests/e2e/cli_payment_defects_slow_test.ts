// Six payment defects, each written once in Effektive and once in strict
// Effect TypeScript. The test states what each side refuses, so a public
// comparison of the two can rely on it.

import { assertEquals } from "@std/assert";
import {
  assertReceipt,
  type Project,
  runProcess,
  runScenario,
} from "../support/e2e.ts";

const DEADLINE_MS = 120_000;

/** The exit code of `deno check` for the TypeScript version of one defect. */
async function typeCheck(project: Project, name: string): Promise<number> {
  const path = `typescript/${name}.ts`;
  const result = await runProcess(
    { args: ["check", "--quiet", path], cwd: project.root },
    DEADLINE_MS,
    `deno check ${path}`,
  );
  project.record({ kind: "typescript", path, exit: result.exit });
  return result.exit;
}

/** The file and the diagnostic code of each error in the output of `effektive check`. */
function refusals(stdout: string): readonly string[] {
  return stdout.split("\n").filter((line) => line.includes(": error "))
    .map((line) => line.replace(/^(\S+?):.*?: error (\S+):.*$/, "$1 $2"));
}

Deno.test("cli check refuses six payment defects, and strict Effect TypeScript refuses one of them", async () => {
  const receipt = await runScenario(
    { surface: "cli", name: "payment-defects" },
    async (project) => {
      const defects = await project.cli(["check", "."]);
      assertEquals(defects.exit, 1, defects.stderr);
      assertEquals(refusals(defects.stdout), [
        "audit.eff requirement-contract/004",
        "hidden.eff requirement-contract/001",
        "race.eff requirement-contract/003",
        "retry.eff requirement-contract/003",
        "save.eff requirement-contract/003",
        "ship.eff lifecycle/005",
      ]);

      assertEquals(
        {
          audit: await typeCheck(project, "audit"),
          hidden: await typeCheck(project, "hidden"),
          race: await typeCheck(project, "race"),
          retry: await typeCheck(project, "retry"),
          save: await typeCheck(project, "save"),
          ship: await typeCheck(project, "ship"),
        },
        { audit: 0, hidden: 1, race: 0, retry: 0, save: 0, ship: 0 },
      );

      // `idempotent` covers a repeated call on one gateway. It does not cover a
      // cancelled charge on one gateway beside a successful charge on another.
      const contracts = await Deno.readTextFile(
        `${project.root}/contracts.eff`,
      );
      await project.edit(
        "contracts.eff",
        contracts.replaceAll("  charge(", "  idempotent charge("),
      );
      const idempotent = await project.cli(["check", "."]);
      assertEquals(idempotent.exit, 1, idempotent.stderr);
      assertEquals(refusals(idempotent.stdout), [
        "audit.eff requirement-contract/004",
        "hidden.eff requirement-contract/001",
        "race.eff requirement-contract/003",
        "save.eff requirement-contract/003",
        "ship.eff lifecycle/005",
      ]);

      // The repaired programs pass, so the refusals name the defects and not the forms.
      await project.edit(
        "audit.eff",
        `import { OrderId } from "./contracts.eff"

export const audit = (order: OrderId): void ~>
  log("charged order " + order)
`,
      );
      await project.edit(
        "hidden.eff",
        `import { Cents, Gateway, OrderId, Paid } from "./contracts.eff"

export const pay = (order: OrderId, cents: Cents): Paid with Gateway.charge ~>
  Gateway.charge(order, cents)
`,
      );
      await project.edit(
        "race.eff",
        `import { BackupGateway, Cents, Gateway, OrderId } from "./contracts.eff"

export const fastestFee = (order: OrderId): Cents with BackupGateway.fee | Gateway.fee ~>
  race([Gateway.fee(order), BackupGateway.fee(order)])
`,
      );
      await project.edit(
        "save.eff",
        `import { Ledger, Mail, Paid } from "./contracts.eff"

export const record = (order: Paid): void with Ledger.save | Mail.send ~> {
  retry(Ledger.save(order), { times: 3 })
  retry(Mail.send(order.id), { times: 3 })
}
`,
      );
      await project.edit(
        "ship.eff",
        `import { Paid, Shipped, TrackingId } from "./contracts.eff"

export const ship = (order: Paid, tracking: TrackingId): Shipped =>
  Shipped({ id: order.id, tracking: tracking })
`,
      );
      const repaired = await project.cli(["check", "."]);
      assertEquals(repaired.exit, 0, repaired.stdout + repaired.stderr);
    },
  );
  assertReceipt(receipt);
});
