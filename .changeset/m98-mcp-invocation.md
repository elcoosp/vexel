---
'@vexel/extension': minor
'@vexel/core': minor
---

M98 — MCP tools as user-invoked context (no autonomous loops). The
palette's `@mcp:<server>/<tool>` reference grammar and the
schema-driven argument-form planner live in core (fail-closed, bounded at
16 fields / 32 enum options, unsupported types as a validated JSON field);
the extension gains the user-invoked runner (palette "MCP" header pill +
save-drawer "Tools" button) over the M97 companion surface: server select,
tool catalog rows with the honest risk labels, per-tool argument forms, and
a review pane that renders size/token estimate/findings BEFORE anything is
inserted. The secret gate is the M18 single decision with `redact` as the
default (tool output is untrusted text) and `block` returning empty content;
truncation happens after the scan and counts the marker into the ceiling.
Insert as attachment or inline always starts with the provenance header
`### MCP tool result: <server>/<tool> · <ISO> · <duration> ms ·
user-invoked` (names flattened so tool output cannot forge header lines).
Frequent invocations persist as a bounded metadata-only ledger
(`vexel:mcp-invocations:v1`, 24 entries, coldest eviction — ids/counts/
timestamps only). Failures classify honestly (grant denials final,
transport/timeout retryable) with a bounded 500 ms → 1 s → 2 s ladder the
caller must press; `McpPort` exposes exactly three user-initiated calls.
Bench: ref grammar 0.0022 ms p95, form plan 0.0033 ms p95, 10 kB preview
(incl. M18 scan + tokens) 0.1472 ms p95, compose 0.1777 ms p95, ledger pass
0.0022 ms p95.
