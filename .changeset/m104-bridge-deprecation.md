---
'@vexel/bridge': minor
'@vexel/companion': minor
'@vexel/testkit': minor
---

M104 — release v2.0.0: workflow engine GA, legacy bridge deprecated. The
bridge deprecation timeline (`packages/bridge/src/v2/deprecation.ts`) is
announced in code: every HTTP response carries `Deprecation: v2.0.0`,
`Sunset: 2029-04-01` and a `Link` to the migration doc (v2 routes, legacy
aliases and preflights alike), and the startup log warns with the sunset
date — the transport keeps serving until v2.2.0, the M104 "keep legacy
path for two minors" mitigation, and nothing is removed; the M196
deprecation registry flips `dep-legacy-http-bridge` from `scheduled` to
`deprecated` with the 90-day notice floor intact (`docs/maintenance.md`
row updated); the migration tool
(`packages/companion/src/bridge-migration.ts`,
`vexel-companion migrate-from-bridge [--apply]`) plans and applies the
bridge→companion move over injected fs ports — the SHARED
`workspaces.json` registry verified (never auto-trusted; the trust
decision stays a user action), the M0.1/M15 state files ARCHIVED under
`<state>/legacy/` (kept, never deleted — the rollback path), and the
shared skills root decided against the M88 v2 layout (keep-v2 /
migrate-layout / keep-quarantined / refused); the apply journal is fully
reversible and the rollback drill restores the pre-migration bytes
("Rollback drill passes"); the upgrade matrix
(`packages/testkit/src/bridge-migration/migration-matrix.ts`) runs the
REAL planner over the historical bridge-era fixture profiles — empty
machine, M0.1-paired, M15-paired-with-skills, hostile entries — one typed
row per (profile, section), pinning "Migration succeeds on the fixture
profiles"; `docs/companion/bridge-migration.md` publishes the timeline,
the migration steps, the drill and the post-release monitoring checklist;
the migration bench pins the 50-skill plan at ≤ 5 ms p95.
