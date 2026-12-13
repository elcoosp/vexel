# Bridge deprecation and migration to the companion (M104)

v2.0.0 announces the retirement of the legacy loopback HTTP bridge
(`packages/bridge`) and hands its role to the Native-Messaging companion
(`packages/companion`). This page is the migration path the runtime
warnings point at: the timeline the transport itself announces, the
`vexel-companion migrate-from-bridge` tool, the rollback drill, and the
post-release monitoring checklist.

## The timeline (announced by the transport, in code)

The facts live in `packages/bridge/src/v2/deprecation.ts` and in the M196
deprecation registry (`dep-legacy-http-bridge`, pinned by
`packages/testkit/test/bridge-migration.test.ts`):

| Fact | Value |
|---|---|
| Announced | v2.0.0 (ROADMAP M104) |
| Sunset (stops serving) | 2029-04-01, the v2.2.0 release |
| Notice granted | 90 days minimum (`MIN_DEPRECATION_NOTICE_DAYS`) |
| Replaced by | the companion Native Messaging transport |
| Migration tool | `vexel-companion migrate-from-bridge` |

The mitigation the plan fixes — "keep legacy path for two minors and
provide revert instructions" — is the sunset above: nothing is removed at
v2.0.0. From v2.0.0 on:

- **every HTTP response** carries `Deprecation: v2.0.0`, `Sunset:
  2029-04-01` and `Link: <docs/companion/bridge-migration.md>;
  rel="deprecation"` (v2 routes, legacy aliases and preflights alike);
- **the startup log** prints the warning line with the sunset date and
  this page's path, so an operator who never saw the headers sees the
  banner;
- the **extension doctor** (`bridge.reachable` / `bridge.current`)
  already surfaces companion-vs-bridge state; after migrating, the
  companion checks (`companion.registration`, `companion.version`) take
  over and every companion doctor failure links its decision tree
  (`docs/companion/troubleshooting.md`).

## Migrating (the tool)

```console
$ vexel-companion migrate-from-bridge          # dry-run: the plan, nothing written
$ vexel-companion migrate-from-bridge --apply  # execute the reversible steps
```

The tool is a pure planner over your real state (dry-run by default) and
an applied journal of reversible moves with `--apply`:

1. **Workspaces are verified, never re-created and never auto-trusted.**
   Both transports consume the same `~/.config/vexel/workspaces.json`
   registry (M16), so migration verifies it parses and reports the count.
   The workspace **trust decision stays yours** — the companion starts
   every workspace untrusted and the first write or command asks, exactly
   as before.
2. **Bridge-era state files are archived, never deleted.**
   `bridge.json` (the M0.1 credential) and `bridge-auth.json` (the M15
   paired keys) move to `<companion state dir>/legacy/`. Native Messaging
   binds the channel by browser-enforced manifest, so no secret is needed
   on the companion path; the archives exist so nothing is lost and the
   rollback is a file move. Paths for your OS: `docs/companion/install-os.md`.
3. **Skills are decided against the M88 v2 layout, in the shared root.**
   The skills root is shared (`~/.agents/skills`): already-v2 entries are
   kept (`keep-v2`), legacy flat files are moved to
   `skills/<name>/SKILL.md` (`migrate-layout`), born-quarantined M23
   receipts stay quarantined (`keep-quarantined` — review is a user
   action), and hostile entry names are refused (the path-safety refusal,
   never overridable). The M88 CLI remains available for deeper legacy
   layouts: `vexel-companion skills migrate <dir> [--apply]`.

Overrides for non-default layouts: `--config-dir`, `--bridge-state-dir`,
`--skills-dir` (each also honours the `VEXEL_*` environment variable).

## The rollback drill

The applied journal records the exact bytes of every moved file. Reversing
it restores the pre-migration state — "Rollback drill passes":

- restore each archived file from `<state dir>/legacy/` back to its
  bridge-era location, and each `migrate-layout` skill back to its flat
  path;
- re-run `vexel-companion migrate-from-bridge` afterwards: a clean
  machine answers `workspaces.count` with `0` archive entries and the
  plan you expect;
- the bridge itself never stopped serving during the drill — the sunset
  date, not the migration, retires it.

The unit suite pins the drill over the real filesystem
(`packages/companion/test/bridge-migration.unit.test.ts`) and the fixture
matrix pins the profiles (`packages/testkit/test/bridge-migration.test.ts`).

## Upgrade matrix for stored data

`packages/testkit/src/bridge-migration/migration-matrix.ts` runs the REAL
planner over the historical bridge-era profiles — an empty machine, the
M0.1 credential-only era, the M15 paired-and-skilled era, and the hostile
entry profile — one typed row per (profile, section), never throwing.
"Migration succeeds on the fixture profiles" is that matrix staying
green.

## Post-release monitoring checklist (local diagnostics)

For maintainers tracking the v2.0.0 rollout with volunteer diagnostics —
all local, no telemetry:

1. **Doctor** — ask reporters for `vexel-companion doctor --json` (and
   the extension doctor section): the `companion.*` findings replace the
   `bridge.*` ones on migrated machines; a `bridge.reachable` failure on
   a migrated machine is expected, not a defect.
2. **Deprecation headers** — `curl -i` any bridge endpoint and confirm
   the `Sunset` header matches this page; a missing header is a build bug.
3. **Crash journal** — `vexel-companion logs --lines 200 --kind daemon`
   after the migration window; archive moves are journal-visible and the
   journals grow only from real crashes.
4. **Audit chain** — the options-page activity timeline (or
   `audit.verify` surfaces) after the first post-migration write: the
   chain must verify with the migrated workspaces' first trust decisions.
5. **Sunset watch** — the removal can only proceed past 2029-04-01 with
   the `dueForRemoval` verdict true in the M196 registry and the notice
   floor intact; re-check both before cutting v2.2.0.
