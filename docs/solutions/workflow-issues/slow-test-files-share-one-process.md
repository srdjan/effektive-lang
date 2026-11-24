---
title: Slow test files share one process, so a folder prefix with the process ID is not private to one file
date: 2026-11-17
category: workflow-issues
module: scripts/test_slow.ts
problem_type: test_failure
component: testing_framework
symptoms:
  - "`deno task check` fails temporary-folder leftover checks in one slow test file with `Values are not equal` on two lists of folder names"
  - "Each slow test file passes when it runs alone"
root_cause: test_isolation
resolution_type: test_fix
severity: medium
tags: [slow-suite, test-slow, deno-test-parallel, deno-pid, temporary-folder, leftover-check, lsp, test-isolation]
---

# Slow test files share one process, so a folder prefix with the process ID is not private to one file

## Problem

Temporary-folder leftover checks in one slow test file assumed that only that file made temporary workspaces with a `Deno.pid`-based prefix in its process. A unit of the fresh-eyes follow-up added a second slow test file that created workspaces with the same prefix. In the full gate, the two files ran at the same time in one process, and the leftover checks failed.

## Symptoms

- On 2026-11-17, `deno task check` failed 3 of 340 slow tests with `Values are not equal` on lists of temporary folder names.
- The list after the run had two names with the same `Deno.pid` prefix where only one was expected.
- Each slow test file passed alone, while running both together with `--parallel` failed 3 of 11 tests.

## What Didn't Work

The executor of the unit ran each new slow test file alone, and each passed. The mutation tool also runs one test file with `--tests`. Neither run puts two slow files in one process, so neither showed the problem. Only `deno task test:slow`, which `deno task check` runs, puts all slow files together.

## Solution

Moving the colliding test into the same slow test file fixed the race: within one file, tests run sequentially, so each leftover check sees only the folders of its own test. After the move, the parallel pair passed 11 of 11, and the full gate passed all 340 slow tests.

## Why This Works

`scripts/test_slow.ts` passes `--parallel` to `deno test`. With `--parallel`, Deno runs all test files in one process. A probe on Deno 2.9.8 measured this: three test files that print `Deno.pid` printed the same number. The failure agrees: the folders from the other file had the process ID of the checking test.

When a shared workspace helper builds `TEMP_PREFIX` from `Deno.pid` and a leftover check lists every folder with that prefix in the system temporary folder, a concurrent run in another slow test file of the same suite run changes that list. In one file, no other test can overlap a check.

## Prevention

- In a slow test, do not treat a name that holds `Deno.pid` as private to one test file. Keep all tests that share such a prefix in one file, or check only a unique name that one test alone can make.
- Before you land a new `*_slow_test.ts` file, run it with `--parallel` together with the slow files that it can affect. As an alternative, run `deno task test:slow`. A run of one file alone does not show interference between files.

## Related Issues

- [Measure the whole slow suite before you add concurrency inside a slow test](measure-the-whole-slow-suite-before-adding-concurrency.md) describes the same `--parallel` run of the slow suite from the side of its wall time.
- The 2026-11-16 fresh-eyes follow-up plan (units FWU9 and FWU10, in git history) records the failure and the move.
