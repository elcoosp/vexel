# Bug bounty program (M189)

> Milestone [M189](../../milestones/M189.md), scope task **"Bounty program
> platform and rules."** The reporting channel is SECURITY.md; the triage
> machinery this program funds is pinned by
> [packages/testkit/test/security-bounty.test.ts](../../packages/testkit/test/security-bounty.test.ts)
> and rehearsed by `node scripts/bounty-drill.ts`
> ([the committed drill report](../releases/bounty-drill.md)). The severity
> vocabulary is the threat model's
> [§6 table](threat-model.md#6-severity-slas-m13md-scope); the engagement
> that seeds the first external reports is scoped in
> [audit2-scope.md](audit2-scope.md).

## Platform

The program runs on **GitHub Private Vulnerability Reporting** — the same
channel [SECURITY.md](../../SECURITY.md) routes every report through. No
third-party broker is involved: Vexel is local-first with no
Vexel-operated server, so a second intake would add a trust boundary the
threat model does not carry. Reports arrive as private issues, are triaged
against the §6 table, and every capability-gated action during
reproduction is attributable through the M75 hash-chained audit log.

## Scope

In scope: the surfaces the pen-test engagement scopes — S-1 through S-9 in
[pen-test-readiness.md §1](pen-test-readiness.md#1-scope) (companion
daemon, capability/trust enforcement, safe-write pipeline, command
execution + sandbox, git/patch pipeline, skill installs, HTTP bridge,
extension wiring, MCP client/server) plus the plugin runtime and store
(M141/M144, `packages/core/src/plugin-runtime.ts`, the signed drift
channel M188).

Out of scope:

- the AI providers' own pages (Vexel sends only what the user addresses
  to their assistant);
- third-party formatters the bridge invokes (`oxfmt`, `ruff`, `rustfmt`,
  …) — report upstream, then file here if Vexel should pin or avoid a
  version;
- the store-listing surfaces and the docs-site build;
- volume scanning, automated bulk probing, or any probing of third-party
  sites with the extension installed.

## Rewards

| Severity (§6) | Definition (abbreviated) | Reward (USD) |
|---|---|---|
| S0 | Data loss, workspace escape, secret exfiltration, RCE, auth bypass on the bridge | 3,000 – 7,500 |
| S1 | Privacy regression, egress violation, CSRF-class issue on extension pages | 750 – 2,500 |
| S2 | Hardening gap with no demonstrated exploit path | 100 – 500 |
| S3 | Defense-in-depth improvement | credit + swag |

Rewards are set by impact at triage, not by the reporter's estimate; a
quality bonus (clear repro, PoC, regression suggestion) can lift a row one
step. Payments go through GitHub Sponsors or an equivalent channel once
the disclosure window closes.

## Triage process and SLAs

1. **Acknowledgement** within 2 business days (SECURITY.md).
2. **Classification** against the threat-model §6 table — the same
   mapping `severityFor()` implements (S0: workspace escape, secret
   exfiltration, RCE, auth bypass, data loss; S1: privacy regression,
   egress violation, CSRF-class; S2: hardening gap; S3:
   defense-in-depth). An unclassifiable report is triaged as S2 so it
   can never silently ride the best-effort class.
3. **Patch SLA** — S0 ≤ 72 h, S1 ≤ 14 d, S2 ≤ 60 d, S3 best effort.
   Every fix starts as a failing harness probe (SECURITY.md process).
4. **Duplicate handling** — re-reports are collapsed with the same
   dedupe machinery the M193 issue triage uses (`dedupeIssues`);
   reporters of collapsed duplicates share the reward.
5. **Disclosure** — coordinated, **90 days** after the fix ships (or at
   the reporter's preference), crediting the reporter unless they ask
   not to.

## Safe harbour

The [SECURITY.md safe harbour](../../SECURITY.md#safe-harbour) applies
unchanged to bounty research: good-faith probing of your own Vexel
installation is a contribution, not an attack. Stay inside the in-scope
surfaces above; never touch third-party accounts, data or service
availability.

## Program state

- Policy, scope, rewards and SLAs: **published** (this file, SECURITY.md,
  the threat model, the drill machinery).
- Platform: **live** on the repository's private vulnerability reporting.
- The 90-day SLA calendar itself starts with the first external report —
  the engagement that generates them is the human-gated commissioning
  step recorded in [audit2-scope.md](audit2-scope.md) (ROADMAP §4.1.7
  reserves vendor selection and contract signature to a human).
