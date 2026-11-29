---
title: Read the dprint source of the version that the Deno binary embeds
date: 2026-11-28
category: workflow-issues
module: src/core/emit/doc.ts
problem_type: workflow_issue
component: emitter
severity: medium
applies_when:
  - "A printer change must make the emitted TypeScript a deno fmt fixed point (D12)"
  - "An agent reads dprint-plugin-typescript source to find a layout rule"
tags: [emitter, layout, deno-fmt, dprint, version]
---

# Read the dprint source of the version that the Deno binary embeds

## Context

Decision D12 requires that `deno fmt` leaves the emitted TypeScript unchanged.
The printer fixes F15 to F21 copy layout rules from dprint-plugin-typescript,
the formatter that `deno fmt` runs. The F21 work first read a copy of
`generate.rs` from a newer dprint version. That copy has
`newLineIfMultiLineCurriedArrow` and `get_curried_arrow_start`, and the
embedded version has neither. Its curried-arrow rules and line citations did
not match `deno fmt`, and the analysis had to start again.

## Guidance

Find the embedded versions in the binary itself:

```sh
strings "$(command -v deno)" | grep -oE 'dprint-(plugin-typescript|core)-[0-9]+\.[0-9]+\.[0-9]+' | sort -u
```

On Deno 2.9.8, the version that AGENTS.md names, this prints
`dprint-core-0.67.4` and `dprint-plugin-typescript-0.96.1`. Get the crate
source of exactly these versions, for example from the crates.io archive. Do
not use the GitHub main branch or a copy of unknown version.

Cite a rule by its function name, such as `gen_assignment_like_with_token`,
`gen_curried_arrow`, `gen_arrow_body`, or `gen_type_parameters` in the
`generate.rs` file of the crate. Line numbers move between versions.

Treat the source as a hypothesis. Confirm each rule with `deno fmt
--no-config` on small plain TypeScript files at the width boundary, one
character on each side. Then run the generated layout forms of
`tests/support/emit_layout_programs.ts` over the full name range. A rule that
only the source supports is not evidence.

## Applicability

When the project moves to a new Deno version, run the `strings` command again
before any printer work. The embedded dprint version can change with each
Deno release.
