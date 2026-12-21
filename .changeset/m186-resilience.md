---
'@vexel/extension': minor
---

M186 — offline-first resilience and self-healing. The shared primitives
live in `@vexel/core`: the degradation matrix (one row per dependency
failure — bridge unreachable/legacy, network offline, storage quota/corrupt,
adapter drift, catalog chunk failed — one cell per capability, `status`
never blocked, technical-English behavior strings for logs and reports),
the deterministic capped exponential backoff schedule, and the reconnect
controller (probe → backoff → resync-exactly-once-on-recovery → steady
monitor, bounded attempts, and nothing ever throws: a throwing probe or
listener is a contained failure). The extension wires them in: the
background bridge monitor probes `/v1/health` through the doctor's seam,
resyncs the typed `bridge.health` round-trip once per recovery and
publishes the snapshot under `vexel:resilience-status` (PRIV-01 inventory
updated) so the doctor, the popup mirror and diagnostics answer from one
status source; `defineResilientStore` wraps the M3 facade with a mirror
backup so a corrupted store recovers from its last-known-good envelope
through the same migration chain ("corrupted store recovers without data
loss when backups exist") and reports its heal verdict. The status side is
now wired end-to-end: `readResilienceSnapshot`/`resilienceSurfaceState`
are the validated reader every surface shares — the doctor renders the
`bridge.reconnect` check (reconnecting warn, given-up → the start-bridge
fix, recovery ok with the resync outcome), the popup health line tells the
reconnect/recovery story with localized copy, and the diagnostics bundle
carries the snapshot verbatim under `resilience.bridge` — one status
source across surfaces, hostile storage and ports always contained.
Bench: matrix lookups ≤ 0.02 ms p95, the backoff climb ≤ 0.005 ms p95,
controller construction + snapshot ≤ 0.05 ms p95.
