// Property test of the emitted layout against `deno fmt`. One law, tested on
// seeds and not proved.
//
// L1: for each seed, one program of each of 28 forms (error, struct, function,
//     member, service, parameter, brand, and schema names of 30 to 110
//     characters, match arms and `if` chains with strings of 30 to 110
//     characters, local closures, closure chains in call arguments, a
//     pipeline temporary, a refined type, a checked entry, sensitive-field
//     helpers, record fields that hold an option, a tuple, and a literal
//     union, a recursive record type, and a local closure of one head) is
//     checked, lowered, validated, and emitted. `deno fmt` runs
//     once on a scratch directory that holds each emitted file of the seed, and
//     leaves the text of each file unchanged. Each span record lies inside the
//     emitted text and the source. Each use of a long identifier in the emitted
//     text maps to a nonempty source range, or to no range. The test does not
//     check that the range holds the identifier, because a field name in an
//     inferred type maps to the expression of that type.

import { assert, assertEquals } from "@std/assert";
import { makeRandom, withTempDir } from "../scripts/lib.ts";
import { checkProject, memoryHost } from "../src/core/frontend.ts";
import {
  buildSpanTable,
  emitProject,
  mapOffset,
} from "../src/core/typescript.ts";
import { assertValidProject } from "./helpers.ts";
import { deno } from "./process_helpers.ts";
import { layoutPrograms, MIN_NAME } from "./support/emit_layout_programs.ts";

const SEEDS = [1, 2, 3, 4] as const;
const ROUNDS = 2;
const LONG_IDENTIFIER = new RegExp(`[A-Za-z_$]{${MIN_NAME},}`, "g");

Deno.test("BP2-35.L1: emitted text is a deno fmt fixed point and its mappings stay valid", async () => {
  let modules = 0;
  let mapped = 0;
  let unmapped = 0;
  for (const seed of SEEDS) {
    const random = makeRandom(seed);
    const cases = Array.from(
      { length: ROUNDS },
      (_, round) =>
        layoutPrograms(random).map((program) => ({
          ...program,
          module: `${program.kind}-${round}`,
        })),
    ).flat();
    const files: Record<string, string> = { "effektive.json": "{}" };
    for (const c of cases) files[`${c.module}.eff`] = c.source;
    const checked = checkProject(
      memoryHost(files),
      "",
      cases.map((c) => `${c.module}.eff`),
    );
    assert(checked.ok, `seed ${seed}: ${JSON.stringify(checked)}`);
    const lowered = assertValidProject(checked.value);
    const emitted = emitProject(lowered, {
      config: checked.value.analysis.project.config,
    });
    await withTempDir("effektive-layout-", async (dir) => {
      for (const c of cases) {
        const result = emitted.get(c.module);
        assert(
          result?.ok,
          `seed ${seed}, ${c.module}: ${JSON.stringify(result)}`,
        );
        Deno.writeTextFileSync(
          `${dir}/${result.value.path}`,
          result.value.text,
        );
      }
      const run = await deno(dir, [
        "fmt",
        ...cases.map((c) => `${c.module}.ts`),
      ]);
      assertEquals(
        run.code,
        0,
        `seed ${seed}: deno fmt failed:\n${run.stderr}`,
      );
      for (const c of cases) {
        const result = emitted.get(c.module);
        assert(result?.ok);
        const generated = result.value;
        const label = `seed ${seed}, ${c.module}`;
        assertEquals(
          Deno.readTextFileSync(`${dir}/${generated.path}`),
          generated.text,
          `${label}: deno fmt changed the emitted text`,
        );
        modules++;
        for (const record of generated.spans) {
          assert(
            0 <= record.start && record.start <= record.end &&
              record.end <= generated.text.length,
            `${label}: span record ${record.start}-${record.end} is outside the text`,
          );
          assert(
            0 <= record.span.start && record.span.start <= record.span.end &&
              record.span.end <= c.source.length,
            `${label}: source span ${record.span.start}-${record.span.end} is outside the source`,
          );
        }
        const table = buildSpanTable(generated, undefined);
        for (const identifier of new Set(c.source.match(LONG_IDENTIFIER))) {
          for (
            let offset = generated.text.indexOf(identifier);
            offset >= 0;
            offset = generated.text.indexOf(identifier, offset + 1)
          ) {
            const span = mapOffset(table, offset);
            if (span === undefined) {
              unmapped++;
              continue;
            }
            assert(
              0 <= span.start && span.start < span.end &&
                span.end <= c.source.length,
              `${label}: ${identifier} at ${offset} maps to ${span.start}-${span.end}`,
            );
            mapped++;
          }
        }
      }
    });
  }
  assertEquals([modules, mapped, unmapped], [224, 1168, 24]);
});
