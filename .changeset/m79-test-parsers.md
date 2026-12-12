---
'@vexel/core': minor
'@vexel/extension': minor
---

M79 (ROADMAP §P3): test-runner parsers — the normalized `TestFailure` schema over vitest/jest JSON, pytest JSON reports, JUnit XML, cargo libtest JSON and `go test -json` (plus per-runner fallback regex readers for human output), shape-routed detection that tolerates version variance (sparse fields, BOM/CRLF, truncated streams), the pure `planReporterArgv` transform that configures reporters automatically from a command template's argv, and the select-to-attach summary model whose payload rides the M78 composer (only the selected failures, workspace-checked snippets, budget-metered).
