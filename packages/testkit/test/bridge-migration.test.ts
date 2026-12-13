/**
 * M104 (milestones/M104.md) — the upgrade matrix for stored data.
 *
 * M104.md scope lines pinned here (quoted verbatim):
 *   "Upgrade matrix for stored data."
 *
 * ROADMAP.md §5 P3 acceptance criterion pinned here (quoted verbatim):
 *   - "Migration succeeds on the fixture profiles."
 *
 * The harness (src/bridge-migration/) runs the REAL
 * `planBridgeMigration` over the historical bridge-era fixture profiles —
 * an empty machine, a paired M0.1-era machine, an M15-paired machine with
 * skills, a hostile-entry profile — and reports one typed row per
 * (profile, section). Never throws; failures are rows. The M196 registry
 * flip is pinned here too: `dep-legacy-http-bridge` is `deprecated` now,
 * with the 90-day notice floor intact.
 */
import { describe, expect, it } from 'vitest'
import {
  BRIDGE_MIGRATION_PROFILES,
  runBridgeMigrationMatrix,
} from '../src/bridge-migration/migration-matrix.ts'
import { DEPRECATIONS, MIN_DEPRECATION_NOTICE_DAYS } from '../src/maintenance/lts.ts'

describe('M104 upgrade matrix ("Upgrade matrix for stored data." / "Migration succeeds on the fixture profiles.")', () => {
  it('runs the real planner over every historical fixture profile', () => {
    expect(BRIDGE_MIGRATION_PROFILES.map((p) => p.id)).toEqual([
      'empty-machine',
      'm01-paired',
      'm15-paired-with-skills',
      'hostile-entries',
    ])
    const report = runBridgeMigrationMatrix()
    expect(report.rows.length).toBeGreaterThanOrEqual(BRIDGE_MIGRATION_PROFILES.length)
    for (const row of report.rows) {
      expect(row.ok, `${row.profile}:${row.section} → ${row.error ?? ''}`).toBe(true)
    }
    expect(report.failed).toBe(0)
  })

  it('keeps the hostile profile honest: hostile entries are refused rows, not crashes', () => {
    const report = runBridgeMigrationMatrix()
    const hostile = report.rows.filter((row) => row.profile === 'hostile-entries')
    expect(hostile.length).toBeGreaterThan(0)
    const skillsRow = hostile.find((row) => row.section === 'skills')
    expect(skillsRow?.detail).toContain('refused')
  })

  it('flips the M196 registry: the bridge is deprecated with the notice floor intact', () => {
    const bridge = DEPRECATIONS.find((record) => record.id === 'dep-legacy-http-bridge')
    expect(bridge?.kind).toBe('deprecated')
    if (bridge?.kind === 'deprecated') {
      expect(bridge.noticeDays).toBeGreaterThanOrEqual(MIN_DEPRECATION_NOTICE_DAYS)
      expect(bridge.migration).toBe('docs/companion/bridge-migration.md')
      expect(typeof bridge.removalEarliest).toBe('number')
      expect(bridge.removalEarliest! - bridge.deprecatedAt!).toBeGreaterThanOrEqual(
        MIN_DEPRECATION_NOTICE_DAYS * 24 * 60 * 60 * 1000
      )
    }
    expect(bridge?.citation).toBe('M104')
  })
})
