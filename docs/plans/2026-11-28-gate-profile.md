# Gate profile (GS1)

Measured on 2026-11-28 at `b68abe33`, one run of each phase, with background ledger agents active. The phases of `deno task check` run one after the other.

| Phase | Wall time | Note |
| --- | --- | --- |
| `deno fmt --check` | 0.04 s | Probably served from the formatter cache. A cold run needs a measurement. |
| `deno lint` | 10.31 s | Includes the Light FP plugin. |
| `deno check` (all four globs) | 5.07 s | Probably warm. A cold run needs a measurement. |
| `deno task test` | 9.98 s | 3,514 tests, 42.12 s user time. |
| `deno task test:slow` | 81.98 s | 397.28 s user time. A fresh `DENO_DIR` for each run. |
| Sum | about 107 s | |

The slow suite is 76% of the gate. Its longest test cases take 10-17 s each: `application_slow_test.ts` (17 s), `axiomatic_hexagonal_slow_test.ts` (16 s), `emit_concurrency_slow_test.ts` (15 s), `emit_host_slow_test.ts` (14 s), and `emit_effectful_operands_slow_test.ts` (14 s).

A 100x cut means about 1 s for the whole gate. A single `deno` subprocess start is a large part of 1 s, and the slow suite starts many. So 100x is probably not reachable without fewer tests. That inference needs the per-subprocess cost as evidence.

## Candidates to measure

GS-01: run the four phases in parallel. The lower bound is the slow suite.
GS-02: the slow suite starts with an empty `DENO_DIR`. Measure the suite with a warm `DENO_DIR` that holds the npm and JSR packages but no per-path entries.
GS-03: count the `deno` subprocesses of the slow suite and their mean time. Batch the `deno check` calls of one test file into one subprocess where the test asserts per-file results.
GS-04: profile the lint phase by plugin rule.
