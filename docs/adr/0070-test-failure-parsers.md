# ADR 0070 — Test-runner parsers: one schema, shape-routed readers

* Status: accepted (M79)
* Date: recorded at implementation

## Context

M79 (milestones/M79.md) wants structured failures from vitest, jest, pytest, cargo and go runs. Reporters differ per runner AND per version; human output is what teams actually have when no reporter was configured; and the parsed failures must ride the M78 payload path (workspace snippets, budget) without a second composer.

## Decision

1. **One normalized `TestFailure` schema** (`id`, runner, name, file, line, message, durationMs). `id` is `runner:name@file:line` — stable within one summary, the selection key for the summary UI.
2. **Shape-routed readers**: detection classifies the output (jest/vitest JSON, pytest JSON report, JUnit XML, libtest JSON, `go test -json`, per-runner human shapes); a detected runner then routes by SHAPE — JSON-ish bytes to the structured reader, human output to that runner's fallback regex table. A runner marker in prose never feeds `JSON.parse`.
3. **Variance tolerated by construction**: counts come from what was seen when the summary block is missing, empty failure messages are absent (not `''`), BOM/CRLF ndjson is normalized, `started` events do not count toward cargo totals, and truncated/non-test output answers an honest empty summary (never a throw, never a fabricated runner).
4. **Lines are reported as the runner reports them** (jest/pytest emit 0-based locations; go/cargo 1-based) — provenance stays truthful; display layers label, not shift.
5. **Reporter planning is a pure argv transform** (`planReporterArgv`): runner detection through pnpm/npx/yarn prefixes, per-runner reporter flags (vitest/jest/pytest file reporters name `.vexel/reports/…`; cargo appends `-- --format json` around the passthrough; go inserts `-json` after `test`). A command template gains structured output without hand-editing config.
6. **Select-to-attach rides the M78 path**: `buildFailureContext` composes ONLY the selected failures, resolves snippets from the failure location AND `file:line` references inside the message through the same policy-checked reader seam, and meters against the budget (snippet context shrinks first; the failure list is never dropped).

## Consequences

- Parse cost scales with the stream, not the tree (benched: 600-test corpora ≤ 3 ms p95 per runner; the 30-failure compose ≤ 1 ms p95).
- Reporter-format drift is contained: each reader is a function over bytes with its own corpus; the fallback tables keep the feature alive when a reporter changes shape.
