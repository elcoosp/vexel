# ADR 0062 — The maintenance plan: relative support windows, a real-only deprecation registry, and a tested rotation (M196)

- Status: accepted (M196, milestones/M196.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: M196 window; recorded in the repo at the M196 milestone PR

## Context

M196 asks for the LTS definition, the deprecation policy with minimum
notice, the dependency bot + review rotation, incident runbooks with
drills, and bus-factor + key/secret rotation documentation. Operations
policies rot in two specific ways: a hardcoded calendar (support dates
that go stale the quarter after they ship) and a registry that lists
aspirations as facts (deprecations that never happened, drills that
never ran). Both failure modes were observed in this repo's own M0
audit ("docs drifting from code").

## Decision

1. **Support windows are relative, not calendrical.**
   `SUPPORT_TIERS` (`packages/testkit/src/maintenance/lts.ts`) holds
   per-tier windows (stable 6 months, lts 12, security-only after EOL,
   30-day `eol-soon` warning); `supportStatus(releasedAt, tier, asOf)`
   computes the verdict from the line's release date. No invented
   calendar dates anywhere in the policy.
2. **The deprecation registry holds real entries only, in two honest
   statuses.** `deprecated` records carry `deprecatedAt`,
   `removalEarliest` and the granted `noticeDays` (≥ the published
   90-day floor — the same number `SECURITY.md` grants reporters);
   `scheduled` records carry a release target and a plan citation (the
   legacy bridge cites ROADMAP M104 / v2.0.0) and NEVER answer
   `dueForRemoval`. The second entry is `ui-tokens.ts`, whose pending
   removal is already documented by the module itself. (Resolution, M29:
   the last 19 surface styles moved onto the generated `--vx-*` variables,
   `ui-tokens.ts` was deleted and the record retired from the registry —
   it had nothing left to deprecate.)
3. **Runbooks reference real seams; drills are records, not memories.**
   The registry has three runbooks (dom-drift over the M188 channel and
   chaos harness, supply-chain-alert over the M22 gates, key-rotation
   over the M188 signing key), each with a freshness window and a drill
   command. `DRILL_RECORDS` holds the executed passes (date, outcome,
   artifact) and `checkDrillFreshness` answers typed
   `missing-drill`/`stale-drill` violations — the digest surfaces them,
   never hides them.
4. **The rotation procedure is executable, so it is tested.** The
   drift-patch signing-key rotation (generate → dual window → flip →
   observe → retire) is a data table with verification + rollback on
   every step, and `simulateRotation` runs it over injected ports
   (generate/verify/store/retire) asserting the real invariants: both
   keys verify during the 14-day dual window, the old key verifies
   after nothing once retired. No secrets, no hardware — the ports
   model the accepted-key set, the same membership semantics the M188
   fail-closed verify port enforces.
5. **Bus factor is stated honestly.** One maintainer carries several
   areas today; `BUS_FACTOR_TABLE` documents each area's de-risking
   seams (package map, ADRs, runbooks, the M192 ladder) instead of
   inventing maintainers.

## Consequences

- `docs/maintenance.md` and the two new runbook pages
  (`docs/runbooks/supply-chain.md`, `docs/runbooks/key-rotation.md`)
  are pinned docs-match-code by
  `packages/extension/test/unit/m196-maintenance-doc.test.ts`; the
  engine is pinned by `packages/testkit/test/maintenance.test.ts`.
- A stale drill fails the digest — re-running the drill command from
  the record is the fix, and the record makes that copy-paste.
- The review rotation is defined by the M192 grants (one maintainer
  review to merge, a second for the release cut) rather than a parallel
  role model; the dependency-bot facts (pin, 3-day soak, security
  labels) are parsed from the committed renovate.json by the test.
