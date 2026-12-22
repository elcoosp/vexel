---
'@vexel/testkit': minor
---

M199 — v4.0 release candidate: soak, dogfood, staged rollout drills,
recorded go/no-go. The testkit gains the release-candidate harness
(`release-candidate/`): the 72 h soak over the REAL extension wiring —
the M3 store aggregate, the M4 settings controller, the M186 backup
mirror — on a deterministic session clock (288 session ticks, a
corruption → heal round every tick, an M5 diagnostics bundle review
every 12 h at hours 0–72: bridge section dropped, path canary purged,
crash counters carried), with the crash-loop (≥ 3 consecutive epochs)
and data-loss (written ≠ read-back after the heal) detectors armed and
the planted-bug controls proving both fire (the crash-loop injector,
the sabotaged mirror). The timed drills extend the M64 legs to six over
the real wiring (kill-switch flip/restore/emergency-stop, pristine
restore round-trip, corrupt-bundle rejection, backup-mirror heal) and
measure the run against the plan's 30-minute budget ("Rollback drill
completes < 30 min"). The rollout ladder widens to the plan-pinned
1% → 100% (five stages), aborts when the kill switch is not armed and
holds every promotion while the soak or the drills are red. The dogfood
kit covers every `features.*` kill switch in the REAL settings schema
and routes issues through the M193 triage seams (`classifyIssue`,
`issueFingerprint`, `dedupeIssues`); the maintainer/volunteer sign-off
and the 72 h wall-clock soak review are external-pending rows —
surfaced, never simulated. The final go/no-go review
(`scripts/release-candidate.ts`, `pnpm rc:review`) aggregates soak +
drills + ladder + kit + the M12 upgrade matrix (15 rows over the
released v0.3.x eras) + the committed M198 sweep evidence parsed from
the real tree and the M28 version source, and records the decision in
the deterministic report (`vexel-release-candidate@1`,
docs/releases/rc-go-no-go.md, byte-pinned by the unit suite; no
wall-clock — the drill duration lives in the CI logs). The gate runs in
CI after the M198 quality sweep.
