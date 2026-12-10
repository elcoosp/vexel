---
'@vexel/testkit': minor
---

M187 — chaos and fuzz testing for DOM drift and failures: the seeded chaos harness (`packages/testkit/src/chaos/`) mutates the committed fixture corpus (adapter-derived anchor drop/rename, node remove/reorder/duplicate, mid-stream truncation, junk injection, turn removal), injects event delay/duplication and companion kill/restart faults over the M186 reconnect controller, and asserts six invariants (no data loss, no crash, graceful degradation, honest health, typed repair verdicts, typed degradation) across the real consumer chain — 1,000 seeded runs per unit pass (~0.5 s), a 240-run `pnpm chaos` smoke, the 1,000-run `pnpm chaos:nightly` budget with artifact upload, and a bench pinning the per-run cost.
