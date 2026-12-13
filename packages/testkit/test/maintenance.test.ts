/**
 * M196 (milestones/M196.md) — the maintenance-plan engine (RED first).
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "LTS definition and support windows."
 *   - "Deprecation policy with minimum notice."
 *   - "Dependency bot configuration and review rotation."
 *   - "Incident runbooks and drills."
 *   - "Bus-factor documentation and key/secret rotation procedures."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Runbook drills completed." → every runbook in the registry has a
 *     recorded drill inside its freshness window (the "Drill records"
 *     item of the test plan) — `checkDrillFreshness` answers zero
 *     violations at the recorded dates, and names stale runbooks
 *     honestly when a drill ages out.
 *   - "Policies published." → the support-tier windows, the 90-day
 *     deprecation floor and the dependency-bot configuration are
 *     exported constants the docs-match test pins against
 *     `docs/maintenance.md` (the "Docs checks" item).
 *   - "Rotation procedures tested." → the drift-patch signing-key
 *     rotation procedure carries verification + rollback on every step
 *     and `simulateRotation` executes it over injected ports to a
 *     retired old key (the "Policy review" item).
 *
 * The engine is PURE and dependency-free: policy windows, deprecation
 * records, runbooks and drills are exported data; validators answer
 * structured verdicts and never throw; renders are deterministic. The
 * support model is relative (windows from each line's release date) —
 * no invented calendar dates.
 */
import { describe, expect, it } from 'vitest'
import {
  BUS_FACTOR_TABLE,
  DEPRECATIONS,
  MIN_DEPRECATION_NOTICE_DAYS,
  RENDER_BUS_FACTOR_TABLE,
  SUPPORT_TIERS,
  dueForRemoval,
  supportHorizon,
  supportStatus,
  validateDeprecation,
} from '../src/maintenance/lts.ts'
import {
  ROTATION_PROCEDURES,
  RUNBOOKS,
  checkDrillFreshness,
  latestDrill,
  renderMaintenanceDigest,
  simulateRotation,
  validateRotationProcedure,
} from '../src/maintenance/runbooks.ts'

const DAY = 86_400_000

/** The registry's recorded drill dates (keep in sync with DRILL_RECORDS). */
const DRILL_NOW = Date.UTC(2029, 6, 20)

describe('M196 LTS windows ("LTS definition and support windows.")', () => {
  it('publishes the two tiers with their windows and the EOL-soon threshold', () => {
    expect(Object.keys(SUPPORT_TIERS).sort()).toEqual(['lts', 'stable'])
    expect(SUPPORT_TIERS['stable']!.windowMonths).toBe(6)
    expect(SUPPORT_TIERS['lts']!.windowMonths).toBe(12)
    expect(SUPPORT_TIERS['stable']!.securityOnlyAfterEol).toBe(false)
    expect(SUPPORT_TIERS['lts']!.securityOnlyAfterEol).toBe(true)
  })

  it('computes the horizon from the line release date (relative, no invented calendar)', () => {
    const releasedAt = Date.UTC(2026, 5, 1)
    const horizon = supportHorizon(releasedAt, 'lts')
    expect(horizon).toBe(releasedAt + 12 * 30 * DAY)
  })

  it('answers supported / eol-soon / eol from the same horizon', () => {
    const releasedAt = Date.UTC(2029, 0, 1)
    expect(supportStatus(releasedAt, 'stable', releasedAt + 10 * DAY).status).toBe('supported')
    const soon = supportStatus(releasedAt, 'stable', releasedAt + 6 * 30 * DAY - 15 * DAY)
    expect(soon.status).toBe('eol-soon')
    const over = supportStatus(releasedAt, 'stable', releasedAt + 7 * 30 * DAY)
    expect(over.status).toBe('eol')
    expect(supportStatus(releasedAt, 'lts', releasedAt + 7 * 30 * DAY).status).toBe('supported')
  })

  it('keeps the LTS line eligible for security-only fixes after its window', () => {
    const releasedAt = Date.UTC(2029, 0, 1)
    const after = supportStatus(releasedAt, 'lts', releasedAt + 13 * 30 * DAY)
    expect(after.status).toBe('eol')
    expect(after.securityPatchEligible).toBe(true)
    const stableOver = supportStatus(releasedAt, 'stable', releasedAt + 13 * 30 * DAY)
    expect(stableOver.securityPatchEligible).toBe(false)
  })
})

describe('M196 deprecation policy ("Deprecation policy with minimum notice.")', () => {
  it('publishes the 90-day minimum notice floor', () => {
    expect(MIN_DEPRECATION_NOTICE_DAYS).toBe(90)
  })

  it('validates the registry entries with zero violations', () => {
    for (const record of DEPRECATIONS) {
      const verdict = validateDeprecation(record)
      expect(verdict.violations, record.id).toEqual([])
      expect(verdict.ok).toBe(true)
    }
  })

  it('flags a notice shorter than the floor and an impossible removal date', () => {
    const shortNotice = validateDeprecation({
      id: 'dep-probe',
      feature: 'src/features/probe.ts',
      kind: 'deprecated',
      deprecatedIn: 'v0.3.0',
      deprecatedAt: Date.UTC(2029, 0, 1),
      removalEarliest: Date.UTC(2029, 2, 1), // 59 days — under the floor
      replacedBy: 'the replacement seam',
      migration: 'docs/maintenance.md',
      noticeDays: 59,
    })
    expect(shortNotice.ok).toBe(false)
    expect(shortNotice.violations.some((v) => v.code === 'notice-floor')).toBe(true)
    expect(shortNotice.violations.some((v) => v.code === 'removal-date')).toBe(true)
  })

  it('requires a milestone citation for scheduled (not yet shipped) deprecations', () => {
    const uncited = validateDeprecation({
      id: 'dep-probe-2',
      feature: 'src/features/probe-2.ts',
      kind: 'scheduled',
      scheduledFor: 'v2.0.0',
      replacedBy: 'the replacement seam',
      migration: 'docs/maintenance.md',
    })
    expect(uncited.ok).toBe(false)
    expect(uncited.violations.some((v) => v.code === 'citation')).toBe(true)
    // M104: the bridge retirement is announced in code now — the registry
    // carries it as `deprecated` (its notice floor is pinned by the M104
    // upgrade-matrix test); nothing stays `scheduled` after the flip.
    const scheduled = DEPRECATIONS.find((record) => record.kind === 'scheduled')
    expect(scheduled).toBeUndefined()
  })

  it('answers dueForRemoval honestly (deprecated past removal, scheduled never)', () => {
    const past = dueForRemoval(
      {
        id: 'd',
        feature: 'f',
        kind: 'deprecated',
        deprecatedAt: Date.UTC(2029, 0, 1),
        removalEarliest: Date.UTC(2029, 3, 1),
        replacedBy: 'r',
        migration: 'm',
        noticeDays: 90,
      },
      Date.UTC(2029, 4, 1)
    )
    expect(past).toBe(true)
    const scheduled = dueForRemoval(
      {
        id: 's',
        feature: 'f',
        kind: 'scheduled',
        scheduledFor: 'v2.0.0',
        replacedBy: 'r',
        migration: 'm',
        citation: 'M104',
      },
      Date.UTC(2029, 4, 1)
    )
    expect(scheduled).toBe(false)
  })
})

describe('M196 runbooks and drills ("Incident runbooks and drills.")', () => {
  it('registers runbooks over real seams, each with a freshness window', () => {
    const ids = RUNBOOKS.map((runbook) => runbook.id)
    expect(ids).toContain('dom-drift')
    expect(ids).toContain('supply-chain-alert')
    expect(ids).toContain('key-rotation')
    for (const runbook of RUNBOOKS) {
      expect(runbook.doc).toMatch(/^docs\/runbooks\//)
      expect(runbook.drillEveryDays).toBeGreaterThan(0)
      expect(runbook.ownerRole).toBe('maintainer')
    }
  })

  it('has a recorded drill inside every window ("Runbook drills completed.")', () => {
    const verdict = checkDrillFreshness({ now: DRILL_NOW })
    expect(verdict.ok).toBe(true)
    expect(verdict.violations).toEqual([])
  })

  it('names a runbook honestly once its drill ages out', () => {
    const stale = checkDrillFreshness({ now: DRILL_NOW + 400 * DAY })
    expect(stale.ok).toBe(false)
    expect(stale.violations.length).toBe(RUNBOOKS.length)
    expect(stale.violations[0]!.code).toBe('stale-drill')
  })

  it('answers the latest drill per runbook (the audit trail head)', () => {
    for (const runbook of RUNBOOKS) {
      const latest = latestDrill(runbook.id)
      expect(latest).toBeDefined()
      expect(latest!.runbook).toBe(runbook.id)
      expect(['pass', 'fail-fixed']).toContain(latest!.outcome)
    }
  })
})

describe('M196 rotation procedures ("key/secret rotation procedures." / "Rotation procedures tested.")', () => {
  it('registers the drift-patch key rotation with verification + rollback on every step', () => {
    const procedure = ROTATION_PROCEDURES.find((p) => p.id === 'drift-patch-signing-key')
    expect(procedure).toBeDefined()
    expect(procedure!.steps.length).toBeGreaterThanOrEqual(4)
    const verdict = validateRotationProcedure(procedure!)
    expect(verdict.ok).toBe(true)
    expect(verdict.violations).toEqual([])
  })

  it('refuses a procedure whose steps miss verification or rollback', () => {
    const verdict = validateRotationProcedure({
      id: 'bad-proc',
      trigger: 'compromise',
      windowDays: 14,
      steps: [{ id: 'step-1', action: 'generate a new key' }],
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.violations.some((v) => v.code === 'step-shape')).toBe(true)
  })

  it('simulates the rotation over injected ports to a retired old key', () => {
    const procedure = ROTATION_PROCEDURES.find((p) => p.id === 'drift-patch-signing-key')!
    // the stateful accepted-key set the ports share: store admits,
    // retire removes, verify answers membership — the dual-window and
    // post-retirement invariants fall out of the SAME state.
    const accepted = new Set<string>(['stale-key'])
    const ledger = simulateRotation(procedure, {
      generateKeyPair: (keyId) => ({ keyId, algorithm: 'Ed25519' as const }),
      verify: (keyId, payload) => accepted.has(keyId) && payload.length > 0,
      store: (keyId) => {
        accepted.add(keyId)
        return keyId
      },
      retire: (keyId) => accepted.delete(keyId),
    })
    expect(ledger.completed).toBe(true)
    expect(ledger.oldKeyRetired).toBe(true)
    expect(ledger.dualVerifyHeld).toBe(true)
    expect(ledger.entries.length).toBe(procedure.steps.length)
  })
})

describe('M196 bus factor ("Bus-factor documentation.")', () => {
  it('documents every covered area with owners and a backup seam', () => {
    expect(BUS_FACTOR_TABLE.length).toBeGreaterThanOrEqual(3)
    for (const row of BUS_FACTOR_TABLE) {
      expect(row.area.length).toBeGreaterThan(0)
      expect(row.owners.length).toBeGreaterThan(0)
      expect(row.backup.length).toBeGreaterThan(0)
    }
    const rendered = RENDER_BUS_FACTOR_TABLE()
    expect(rendered).toContain('Area')
    expect(rendered).not.toContain('undefined')
    expect(rendered).toBe(RENDER_BUS_FACTOR_TABLE())
  })
})

describe('M196 the maintenance digest ("Policies published.")', () => {
  it('renders the full policy dashboard deterministically', () => {
    const digest = renderMaintenanceDigest({ now: DRILL_NOW })
    expect(digest).toContain('# Vexel maintenance digest')
    expect(digest).toContain('stable')
    expect(digest).toContain('90 days')
    expect(digest).toContain('dom-drift')
    expect(digest).toContain('drift-patch-signing-key')
    expect(digest).not.toContain('undefined')
    expect(digest).not.toContain('NaN')
    expect(digest).toBe(renderMaintenanceDigest({ now: DRILL_NOW }))
  })
})
