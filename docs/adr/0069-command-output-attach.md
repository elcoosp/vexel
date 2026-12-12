# ADR 0069 — Command output attach: compose, don't forward

* Status: accepted (M78)
* Date: recorded at implementation

## Context

M78 (milestones/M78.md) wants failed command output attached to the composer intelligently — trimmed, snippet-backed, secret-safe, budget-metered — instead of forwarding raw streams. The M76 wire already carries the full bounded output; the question is where the intelligence lives.

## Decision

1. **The composer is pure and core-side** (`core/command-output.ts`): the extension preview (`features/command-attach.ts` + its surface) renders the plan, and the payload is regenerated through the same planner on every Fix-this edit — the UI never hand-edits the attach text.
2. **Compose, never forward**: the payload is a fixed markdown template (header / Error output / Source context / Workspace diff / Unresolved references / Instruction). Section strings are English payload spec (the M47 rule); only UI copy rides Lingui.
3. **Error lines are the invariant**: the conservative rule table (banners, glyphs, assert/error/panic vocabulary, `E_*` codes; a `0 failed` summary is explicitly green) survives trimming verbatim in every budget outcome. Budget shrink order is filler → snippet context → workspace diff; a payload that still cannot fit reports `withinBudget: false` honestly.
4. **The workspace reader is an injected seam** bound to the M16/M21 policy-checked transport; core never touches the filesystem and rejects absolute / `..` / drive paths before consulting it. Unresolvable references are listed, never fabricated.
5. **Secrets ride the M18 engine over the composed payload** (output, snippets and diff all pass through it): `redact` default, `block` refuses with no content in the decision, `warn` reports, `off` is an explicit user choice.
6. **The attach budget is caller-supplied** (`COMMAND_ATTACH_BUDGET_TOKENS = 4000` when no settings seam is at hand — a fraction of the 60000 context default); the meter is information, the composer budget stays in settings.

## Consequences

- One deterministic compose per input (benched: plan path ≤ 5 ms p95 over a 400-line corpus; the error scan is computed once and the shrink loop reuses it).
- Parsers for structured test-runner output land in M79 on the same payload path; the template grows a structured-source section rather than a new transport.
