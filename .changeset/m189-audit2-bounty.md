---
'@vexel/testkit': minor
---

M189 — External audit #2 readiness and the bug-bounty program:
`@vexel/testkit` gains the bounty triage engine
(`src/security/bounty-triage.ts`) — severity classification against the
threat-model §6 definition classes, the §6 patch-SLA stamps (S0 72 h,
S1 14 d, S2 60 d, S3 best effort), the 90-day coordinated-disclosure
clock from SECURITY.md, and triage rows that dedupe re-reports through
the M193 `dedupeIssues` seam. The M189 drill
(`scripts/bounty-drill.ts`) runs intake → dedupe → stamps → closure →
the M13 security-harness baseline and renders the deterministic report
committed at `docs/releases/bounty-drill.md`. The program is published
(`docs/security/bounty.md`, SECURITY.md section) on GitHub Private
Vulnerability Reporting; the engagement scope and vendor matrix land in
`docs/security/audit2-scope.md` with the §4.1.7 human gate recorded, and
the summary report in `docs/audits/audit2-report.md`.
