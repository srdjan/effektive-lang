# Gate profile (GS1)

Measured on 2026-11-29 at `a3ec740d`, on a quiet machine with 18 CPUs. Each phase ran 3 times, one phase at a time, with warm caches. The phases of `deno task check` run one after the other. The scratch scripts are in `~/.claude/scratch/gs1/`.

| Phase | Wall time (3 runs) | Note |
| --- | --- | --- |
| `deno fmt --check` | 0.02-0.03 s | Served from the formatter cache. |
| `deno lint` | 5.79-6.03 s | The Light FP plugin takes 5.5 s. Without it, the lint takes 0.20 s. |
| `deno check` (all four globs) | 0.05 s | Served from the type check cache. A change checks again only the modules that it affects. |
| `deno task test` | 7.61-7.72 s | |
| `deno task test:slow` | 49.91-51.90 s | A fresh `DENO_DIR` for each run. |
| Sum | about 64 s | |

The numbers of 2026-11-28 (about 107 s) were measured with background agents active, so they are not comparable.

## Slow suite

The slow suite is 78% of the gate. It uses about 390 s of user time, so on 18 CPUs it cannot take less than about 22 s. `cli_slow_test.ts` takes 38 s inside the suite, but 13.75 s alone. So CPU contention sets the wall time, not one long file.

| `DENO_DIR` of the slow suite | Wall | User | System |
| --- | --- | --- | --- |
| Fresh | 49.59 s | 391.66 s | 114.51 s |
| Warm, the second run on one directory | 32.98 s | 385.24 s | 37.22 s |
| Fresh, with only `npm`, `remote`, `dl`, and `gen/https` of a warm one | 34.58 s | 381.60 s | 36.75 s |

The package directories give almost all of the gain. The per-path entries, which grow on each run, are not necessary for it.

## Results

GS-02 is done. `scripts/test_slow.ts` keeps the package directories in `effektive-slow-deno-packages` in the temporary directory. Each run moves them into its fresh `DENO_DIR` and moves them back after. A store of another user is not used. With an empty store the suite took 50.90 s, and with a full store 35.49 s. Both runs passed 391 tests. The cost: a run with a full store does not download the packages, so it does not show a package that the registry no longer serves.

## Candidates not done

Decision D8 of 2026-11-29 stops the gate-speed work after GS-02. These three candidates are not done.

GS-01: run the lint and the fast suite beside the slow suite. The slow suite already uses all 18 CPUs, so the gain needs a measurement. Extra load makes the watch slow test fail, so this candidate has a known risk.

GS-03: count the `deno` subprocesses of the slow suite and their CPU time. This needs an instrumented copy of `tests/process_helpers.ts`, because the tests start `Deno.execPath()` directly.

GS-04: the Light FP plugin takes 5.5 s on 577 files. `deno lint` keeps no cache of plugin results. The plugin is in the external package `@srdjan/light-fp-lint`, so a speed-up is work in that package.

A 100x cut means about 0.6 s for the gate. The slow suite alone needs about 385 s of CPU time, which is at least 21 s on 18 CPUs. So 100x is not reachable without fewer tests.
