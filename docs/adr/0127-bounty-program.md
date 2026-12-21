# ADR 0127 — The bug-bounty program: GitHub private reporting as the intake, the threat-model severity table as the SLA source

- **Status:** Accepted (M189)
- **Date:** 2026-12-21
- **Milestones:** [M189](../../milestones/M189.md) — External security audit #2 and bug bounty
- **Deciders:** agent execution per ROADMAP §4.1 (vendor selection and
  signature remain §4.1.7 human decisions)

## Context

M189 asks to launch a bug bounty with a clear scope and safe harbor and
to commission a second external audit. The repository already routes
every vulnerability report through GitHub's private vulnerability
reporting (SECURITY.md, since M13), triages against the STRIDE model and
the threat-model §6 severity table (S0 ≤ 72 h, S1 ≤ 14 d), and has run a
hash-chained audit log (M75) over every capability-gated action since
v1.2. A third-party bounty broker would add a new trust boundary — an
intake that holds reports the threat model does not model — for a
local-first product whose threat surface is deliberately small; it would
also split the triage state (the M193 triage machinery, the M101
remediation tracker, the M75 audit chain) across systems.

## Decision

1. **The bounty runs on GitHub Private Vulnerability Reporting** — the
   channel SECURITY.md has used since M13. No broker, no new intake.
   The program rules, rewards and safe harbor are published at
   `docs/security/bounty.md`; SECURITY.md routes reporters to it.
2. **The severity vocabulary is the threat-model §6 table, verbatim** —
   `severityFor()` in `packages/testkit/src/security/bounty-triage.ts`
   maps the §6 definition classes onto reports (an unclassifiable
   report is triaged S2, never best-effort), and the SLA stamps come
   from the same table. There is no second severity scale to keep in
   sync.
3. **The disclosure clock is SECURITY.md's 90-day coordinated window** —
   `DISCLOSURE_DAYS` pins the number the policy already publishes; the
   drill stamps every closed row's disclosure date from it.
4. **Triage reuses the M193 duplicate seam** (`dedupeIssues`) — a
   re-reported vulnerability is the same duplicate problem a backlog
   has; reporters of collapsed duplicates share the reward.
5. **The drill is fail-closed and rides the real harness** — every drill
   run re-executes `runSecurityHarness()`; an open S0/S1 row in the
   triaged corpus flips the closure leg and the verdict, so a committed
   green report cannot coexist with an open high/critical finding.

## Consequences

- One intake, one severity scale, one clock: the triage state a
  maintainer reads is the state the reporter sees; nothing to reconcile.
- The external vendor's findings (audit #2, M189's commissioning step)
  will land in the SAME tracker (pen-test-readiness §4) with the tester's
  severity — if the tester's scale diverges from §6, the mapping lands
  in this ADR as an amendment, not in a parallel system.
- Rewards are paid through GitHub Sponsors or an equivalent channel
  after the disclosure window closes; the reward table in bounty.md is
  the published commitment.
- Changing the intake channel later would orphan published pointers
  (SECURITY.md, bounty.md, this ADR) and the 90-day clock semantics —
  the decision is expensive to reverse, which is why it is recorded.
