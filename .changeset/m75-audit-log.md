---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/extension': minor
---

M75 — Audit log and activity timeline: the pure hash-chained entry schema in core (SHA-256 over canonical JSON, genesis-anchored chain, M18-redacted free text, JSONL round trip, retention planner), the companion append-only store (audit.jsonl 0600, size-based rotation, restart resume, corruption fail-closed, 100k in-memory viewer index), the audit.{tail,export,verify,retention} wire methods riding the `policy` capability, per-audited-method recording with outcome + duration on the service host, and the options-page timeline viewer with filters, per-thread grouping, the windowed render (viewer filters 100k entries smoothly) and the verify/export commands.
