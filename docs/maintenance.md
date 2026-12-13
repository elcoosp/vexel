# Maintenance plan — LTS, deprecations, runbooks and rotation (M196)

This page is the published operations policy (M196,
milestones/M196.md). The committed bytes are pinned docs-match-code by
`packages/extension/test/unit/m196-maintenance-doc.test.ts` against the
live engine in `packages/testkit/src/maintenance/` — edit the modules
first, then update this page. The community half of the contract (roles,
RFC process, conduct) lives in [`GOVERNANCE.md`](../GOVERNANCE.md) and
`docs/governance/`.

The engine is relative on purpose: support windows are computed from
each line's release date, never from invented calendar dates, so the
policy table below cannot go stale the way a hardcoded quarter list
would.

## Support tiers

| Tier | Window | After EOL | EOL-soon warning |
|---|---|---|---|
| `stable` | 6 months from the line release | nothing — upgrade | 30 days |
| `lts` | 12 months from the line release | security patches only | 30 days |

The latest minor line is `stable` (6 months, nothing after EOL — the
store auto-updates, so the upgrade path is the answer). The previous
minor line is promoted to `lts` (12 months, security-only after EOL —
the channel for users pinned by policy or by store review lag).
`supportStatus(releasedAt, tier, asOf)` answers `supported` /
`eol-soon` / `eol` plus the security-patch eligibility per line; the
unit suite pins the three verdicts and the LTS security-only rule.

## Deprecation policy

**The floor: 90 days minimum notice** (`MIN_DEPRECATION_NOTICE_DAYS`) —
the same window `SECURITY.md` grants reporters, so both halves of the
project's trust commitments share one number. A deprecation announced
today cannot remove its feature before the floor elapses; a record
granting less is rejected by `validateDeprecation` (`notice-floor`).

| Record | Feature | Status | Removal | Replaced by | Migration |
|---|---|---|---|---|---|
| `dep-legacy-http-bridge` | `packages/bridge` (the loopback HTTP transport) | deprecated (v2.0.0, M104) | earliest 2029-04-01 (the v2.2.0 sunset) | the companion Native Messaging transport (`packages/protocol/src/companion.ts` seam) | `docs/companion/bridge-migration.md` |
| `dep-ui-tokens-legacy-constants` | `packages/extension/src/features/ui-tokens.ts` | deprecated | earliest 2029-09-30 | `@vexel/ui` generated tokens (`packages/ui/src/tokens.css` via `scripts/generate-tokens.ts`) | `docs/design-tokens.md` |

Two statuses: `deprecated` (announced, with `deprecatedAt`,
`removalEarliest` and the granted `noticeDays`) and `scheduled` (planned
with a release target and a plan citation). The bridge retirement was
announced in code at v2.0.0 (M104): every bridge response carries the
`Deprecation`/`Sunset`/`Link` timeline headers and the startup log warns
(`packages/bridge/src/v2/deprecation.ts`); the transport serves until the
2029-04-01 sunset — the "keep legacy path for two minors" mitigation —
and migrates via `vexel-companion migrate-from-bridge`
(`docs/companion/bridge-migration.md`). Nothing stays `scheduled` after
the flip. `dueForRemoval` answers honestly and never for a scheduled
record. The registry holds real entries only — each cites its own
documented state (AGENTS.md §1 documents `ui-tokens.ts` as "Legacy TS
design-token constants … deleted when the last surface CSS role leaves").

## Dependency bot and review rotation

The dependency bot is configured and pinned (M22): Renovate runs
alongside Dependabot with `rangeStrategy: pin`, a `minimumReleaseAge`
soak of 3 days, dev minor+patch updates grouped into one PR, and
security alerts labeled for triage (`.github/renovate.json` + the
Dependabot config).

The review rotation rides the M192 grants, not ad-hoc assignments:

- Every PR needs one maintainer review (`merge` grant) before landing;
  a maintainer's own PR needs a second maintainer.
- Release-cut PRs (version bumps, store archives) additionally need the
  release owner per `AGENTS.md` §7.
- Security-labeled bot PRs skip the 3-day soak only with an explicit
  maintainer decision recorded in the PR.

## Incident runbooks and drills

| Runbook | Doc | Window | Last drill | Outcome |
|---|---|---|---|---|
| `dom-drift` | `docs/runbooks/dom-drift.md` | 90 days | 2029-07-18 | pass |
| `supply-chain-alert` | `docs/runbooks/supply-chain.md` | 180 days | 2029-07-19 | pass |
| `key-rotation` | `docs/runbooks/key-rotation.md` | 180 days | 2029-07-20 | pass |

Drills are recorded, not remembered: `DRILL_RECORDS` in
`packages/testkit/src/maintenance/runbooks.ts` holds each execution
(date, outcome, artifact command) and `checkDrillFreshness` answers a
typed violation (`missing-drill` / `stale-drill` with the overdue days)
when a runbook ages past its window — the CI digest surfaces it, and
the drill command is in the record, so re-running it is copy-paste.

## Rotation procedures

- `drift-patch-signing-key` — trigger: key compromise, suspected
  compromise, or the scheduled rotation window; dual window 14 days;
  5 steps, every step carries verification + rollback.

The procedure is executable: `simulateRotation` runs its steps over
injected ports (generate / verify / store / retire) and asserts the
real invariants — during the dual window BOTH keys verify, after
retirement the old key does not. No secrets are involved; the same
invariants the M188 fail-closed verify port enforces are the ones the
simulation checks. The full procedure is documented in
[`docs/runbooks/key-rotation.md`](runbooks/key-rotation.md).

## Bus factor

| Area | Owners | De-risked by | The backup path |
|---|---|---|---|
| core + protocol (packages/core, packages/protocol) | elcoosp | `AGENTS.md §1 package map`, `ADR 0002`, `ADR 0003`, `docs/companion-protocol.md` | The package map + ADRs walk a new maintainer through the pure-core seams; M192 maintainer onboarding pairs the first release cut. |
| extension features (packages/extension/src/features) | elcoosp | `AGENTS.md §1 feature map`, `docs/shortcuts.md`, `docs/settings.md` | Every feature is a registry entry with a kill switch and a docs-match pin — the registry table is the onboarding checklist. |
| bridge + supply chain (packages/bridge, scripts/supply-*) | elcoosp | `docs/bridge-api.md`, `ADR 0015`, `docs/security/threat-model.md`, `docs/runbooks/supply-chain.md` | The hardened-runner and pairing ADRs plus the supply-chain runbook; the M15 pairing ceremony is documented step-by-step. |
| release + store operations | elcoosp | `AGENTS.md §5 packaging`, `AGENTS.md §7 release sequence`, `docs/runbooks/key-rotation.md` | The 5-step release sequence is scripted and reproducible (M22 byte-identity gate); key rotation is a tested procedure. |

One maintainer carries several areas today — the honest statement, not
a fiction. Each row documents the seam that de-risks it: the package
map, the ADR set and the runbooks ARE the second maintainer's
onboarding, and the M192 ladder defines how a second maintainer is
confirmed.

## The digest

`renderMaintenanceDigest({ now })` renders this page's facts — tiers,
deprecation table, runbook freshness, rotation procedures, bus factor —
deterministically; `node examples/maintenance-plan.mts` walks it
end-to-end (including one simulated rotation and one deliberately
stale-drill verdict).
