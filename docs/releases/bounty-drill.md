# Bounty triage drill (M189)

> Deterministic rehearsal report of the M189 triage machinery: intake →
> severity (threat-model §6 SLAs) → dedupe (the M193 `dedupeIssues`
> seam) → SLA/disclosure stamps (the 90-day disclosure policy) →
> closure → the M13 security-harness baseline. Re-run with
> `node scripts/bounty-drill.ts` (`--write-docs` re-renders this file).

- Drill clock (rehearsal): 2031-01-15T00:00:00.000Z
- Verdict: **pass** — 7 report(s) → 6 triage row(s), open S0/S1: 0

## Legs

| Leg | Verdict | Detail |
|---|---|---|
| intake-severity | pass | classified 7/7 rehearsal reports as expected |
| dedupe | pass | reports: 7, rows: 6, re-reports collapsed: 1 |
| sla-clock | pass | 6 row(s) stamped; disclosure due = fix shipped + 90 days |
| closure | pass | open S0/S1 rows: 0 of 6 |
| harness-baseline | pass | probes replayed: 27, failures: 0 |

## Triage rows

| ID | Severity | SLA due | Disclosure due | Re-reports | Status |
|---|---|---|---|---|---|
| R-1 | S0 | 2030-12-19T00:00:00.000Z | 2031-03-26T00:00:00.000Z | 1 | closed |
| R-2 | S0 | 2030-12-27T00:00:00.000Z | 2031-04-03T00:00:00.000Z | 0 | closed |
| R-3 | S1 | 2031-01-11T00:00:00.000Z | 2031-04-05T00:00:00.000Z | 0 | closed |
| R-4 | S1 | 2031-01-15T00:00:00.000Z | 2031-04-09T00:00:00.000Z | 0 | closed |
| R-5 | S2 | 2031-03-07T00:00:00.000Z | 2031-04-12T00:00:00.000Z | 0 | closed |
| R-6 | S3 | — | 2031-04-14T00:00:00.000Z | 0 | closed |

Disclosure policy: coordinated, 90 days after the fix ships (SECURITY.md) — every closed row's disclosure date above honours it.
