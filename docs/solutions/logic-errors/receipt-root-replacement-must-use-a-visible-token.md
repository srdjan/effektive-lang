---
title: Receipt root replacement must use a visible token, not a dot
date: 2026-12-02
category: logic-errors
module: tests/support/e2e.ts
problem_type: logic_error
component: testing_framework
symptoms:
  - "A command-line output with the temporary path inside a file name, such as host<tmp>effi, became host.effi, and the scenario passed"
  - "A temporary path with a space gave a %20 URI in a language server message, which the replacement missed, so the receipt held a random path"
root_cause: logic_error
resolution_type: test_fix
severity: medium
tags: [e2e, receipt, normalization, temporary-path, file-url, percent-encoding, false-pass]
---

# Receipt root replacement must use a visible token, not a dot

## Problem

An end-to-end scenario runs in a temporary directory, so its receipt must not
hold that path. The first harness replaced each temporary root with `.`. A
review (ETV1, finding ETR-A1) showed that this replacement can turn wrong
output into the expected output.

## Symptoms

- Codex astra made the command-line tool print `host` + the temporary path +
  `effi` instead of `host.effi`. The replacement gave `host.effi`, and the
  pilot scenario passed.
- A later review (ETR-A2-9) ran the language server with a `TMPDIR` that holds
  a space. The server sent `file://` URIs with `%20`. The plain path did not
  match them, so the receipt held a random temporary path and failed.

## What Didn't Work

- Replacing with `.`: the dot is a normal character of file names and
  relative paths, so the replacement can produce a valid-looking text.
- Replacing only the plain path and its real path: a URI encodes the path
  differently, as `file-url-pathname-is-not-a-file-path.md` describes.

## Solution

`tests/support/e2e.ts` replaces each root with the token `<root>`, the
longest root first. The roots are the temporary path, its real path (on macOS
`/var/...` is a suffix of `/private/var/...`), and the `toFileUrl(root).pathname`
form of each one. With the token, the malformed output gives
`host<root>effi:1:29: ...`, and the scenario fails.

## Why This Works

A replacement must not create text that the product could also print. `<root>`
cannot occur in a valid file name or diagnostic of this project, so each
replaced position stays visible in the receipt and in a failure message.
Longest first stops a short root from cutting a longer one. The encoded form
covers each surface that prints URIs.

## Prevention

- Keep the token `<root>` in `scrub`. Do not change it to `.` or to an empty
  string, even to make a receipt look like a relative path.
- When a new surface prints paths in another encoding, add that form of each
  root to the roots set.
- Fault check for a change of `scrub`: make the product print the temporary
  path inside a file name, and confirm that a scenario fails.

## Related Issues

- `docs/solutions/logic-errors/file-url-pathname-is-not-a-file-path.md`
- The ETV1 and ETV2 review records of the 2026-12-02 end-to-end plan (in git
  history after the plan closes).
