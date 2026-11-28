// The link-aware memory file system of `tests/support/file_trees.ts` against
// the real file system `denoFs`, in a temporary directory. Each seeded tree and
// each operation sequence gives equal results on both. This validates the
// double before other tests rely on it.

import { assertEquals } from "@std/assert";
import { makeRandom } from "../scripts/lib.ts";
import { denoFs } from "../src/host/deno_io.ts";
import {
  applyFsOperation,
  type FsOutcome,
  linkedMemoryFs,
  materializeTree,
  randomFileTree,
  randomFsOperations,
} from "./support/file_trees.ts";

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34] as const;
const SEQUENCES_PER_SEED = 30;
const OPERATIONS_PER_SEQUENCE = 30;

type Tally = Record<string, number>;

Deno.test("BP2-05.L1: the memory file system equals denoFs for each operation", () => {
  const tally: Tally = {};
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    for (let sequence = 0; sequence < SEQUENCES_PER_SEED; sequence++) {
      const tree = randomFileTree(random);
      const operations = randomFsOperations(
        random,
        OPERATIONS_PER_SEQUENCE,
        tree,
      );
      const root = Deno.realPathSync(Deno.makeTempDirSync());
      try {
        materializeTree(denoFs, tree, root);
        const memory = linkedMemoryFs(tree);
        operations.forEach((operation, step) => {
          const expected: FsOutcome = applyFsOperation(
            denoFs,
            operation,
            root,
            root,
          );
          const actual = applyFsOperation(memory, operation, "", "/mem");
          assertEquals(
            actual,
            expected,
            `seed ${seed} sequence ${sequence} step ${step} ${
              JSON.stringify(operation)
            } tree ${JSON.stringify([...tree.links])}`,
          );
          const detail = expected.tag === "ok" &&
              (operation.tag === "kind" || operation.tag === "entryKind")
            ? ` ${expected.value}`
            : "";
          const key = `${operation.tag} ${expected.tag}${detail}`;
          tally[key] = (tally[key] ?? 0) + 1;
        });
      } finally {
        Deno.removeSync(root, { recursive: true });
      }
    }
  }
  assertEquals(Object.fromEntries(Object.entries(tally).sort()), {
    "absolute failed": 436,
    "absolute ok": 518,
    "entryKind failed": 58,
    "entryKind ok missing": 443,
    "entryKind ok other": 412,
    "entryKind ok symlink": 114,
    "kind ok directory": 387,
    "kind ok file": 155,
    "kind ok missing": 519,
    "list failed": 677,
    "list ok": 373,
    "readText failed": 832,
    "readText ok": 195,
    "remove failed": 267,
    "remove ok": 787,
    "writeText failed": 406,
    "writeText ok": 621,
  });
});
