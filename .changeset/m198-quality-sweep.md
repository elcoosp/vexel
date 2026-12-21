---
'@vexel/testkit': minor
---

M198 — Final quality sweep: every gate, one fail-closed pass. The
testkit gains the sweep harness (`quality-sweep/sweep.ts`): the declared
gate inventory verified against the REAL package.json scripts and the
REAL workflow wiring (a gate that lost its CI step fails, never passes
by absence), the M28 OS × browser matrix parsed from the real ci-matrix
job with the portable suite legs and the 24-locale RTL floor (ROADMAP §5
P5), the residual triage over the M0 ledger through the ONE exported
`parseLedger` (now widened to see parenthetical status cells — the
stale `partial (…)`/`deferred (…)` rows it silently dropped) with the
`vexel-quality-waivers@1` registry fail-closed in both drift directions,
the budgets freeze leg (every perf scenario's median + origin, the
generated bundle doc, the perf-lab baselines) and the evidence-freshness
leg over the committed review artifacts. The CLI
(`scripts/quality-sweep.ts`, `pnpm quality:sweep`) spawns every measured
gate as `pnpm <script>` exactly as CI does and commits the
deterministic report (`vexel-quality-sweep-report@1`,
docs/audits/quality-sweep-report.md, byte-pinned by the unit suite);
external-pending rows (manual exploratory sessions, the store
screenshot refresh) surface loudly, never simulated passes. The M0
ledger's fifteen stale S0/S1/S2 deferrals are closed with real
citations (M10/M11/M18/M24/M27/M29/M31/M34/M50/M59/M22/M28 artifacts);
the gate runs in CI after the M191 legal gate.
