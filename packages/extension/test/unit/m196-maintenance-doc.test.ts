/**
 * M196 (milestones/M196.md) — docs-match-code for the maintenance seam.
 *
 * ROADMAP §4.1 rule 5: "Update the docs in the same PR as code: docs are
 * checked against code by tests (docs-match-code)." The committed
 * policy pages are pinned against the LIVE modules here: the support
 * tiers and the EOL-soon threshold, the 90-day deprecation floor and
 * the registry (migration paths exist, the scheduled bridge retirement
 * cites M104), the runbook registry (docs exist, windows match the
 * published table), the recorded drills (fresh at the recorded dates,
   honestly stale once aged), the rotation procedure (verification +
 * rollback on every step, the simulation completes to a retired key),
 * the bus-factor rows and the dependency-bot configuration (parsed
 * from the committed renovate.json).
 */
import { readFileSync, existsSync } from 'node:fs'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import {
  BUS_FACTOR_TABLE,
  DEPRECATIONS,
  MIN_DEPRECATION_NOTICE_DAYS,
  SUPPORT_TIERS,
  dueForRemoval,
  supportStatus,
} from '../../../testkit/src/maintenance/lts.ts'
import {
  DRILL_RECORDS,
  ROTATION_PROCEDURES,
  RUNBOOKS,
  checkDrillFreshness,
  simulateRotation,
  validateRotationProcedure,
} from '../../../testkit/src/maintenance/runbooks.ts'

const ROOT = new URL('../../../../', import.meta.url)

function read(path: string): string {
  return readFileSync(new URL(path, ROOT), 'utf8')
}

const DOC = read('docs/maintenance.md')
const SUPPLY = read('docs/runbooks/supply-chain.md')
const KEYROT = read('docs/runbooks/key-rotation.md')
const DOM_DRIFT = read('docs/runbooks/dom-drift.md')

/** The drill dates the docs publish (keep in sync with DRILL_RECORDS). */
const DRILL_NOW = Date.UTC(2029, 6, 20)

describe('M196 docs/maintenance.md matches the policy engine', () => {
  it('publishes the support tiers with their windows and EOL rules', () => {
    expect(DOC).toContain('90 days minimum notice')
    expect(MIN_DEPRECATION_NOTICE_DAYS).toBe(90)
    expect(DOC).toContain(
      '| `stable` | 6 months from the line release | nothing — upgrade | 30 days |'
    )
    expect(DOC).toContain(
      '| `lts` | 12 months from the line release | security patches only | 30 days |'
    )
    expect(SUPPORT_TIERS['stable']!.windowMonths).toBe(6)
    expect(SUPPORT_TIERS['lts']!.windowMonths).toBe(12)
    expect(SUPPORT_TIERS['lts']!.securityOnlyAfterEol).toBe(true)
    expect(SUPPORT_TIERS['stable']!.securityOnlyAfterEol).toBe(false)
  })

  it('pins the deprecation registry: every entry rendered, migration docs exist', () => {
    for (const record of DEPRECATIONS) {
      expect(DOC).toContain('`' + record.id + '`')
      expect(existsSync(new URL(record.migration, ROOT))).toBe(true)
    }
    expect(DOC).toContain('dep-legacy-http-bridge')
    // M104: the bridge retirement was announced in code — the row flipped
    // from scheduled to deprecated with the 90-day notice floor intact.
    expect(DOC).toContain('deprecated (v2.0.0, M104)')
    // M29: the ui-tokens deprecation RESOLVED — the last 19 surfaces moved
    // onto the generated --vx-* tokens and the file was deleted, so both
    // the registry record and the published row are gone.
    expect(DOC).not.toContain('dep-ui-tokens-legacy-constants')
    expect(DOC).not.toContain('features/ui-tokens.ts')
    expect(DOC).toContain('docs/design-tokens.md')
    expect(DOC).toContain('dueForRemoval')
    // the notice floor held: removal opens exactly 90 days after the
    // announcement (2029-01-01 → the 2029-04-01 v2.2.0 sunset)
    const bridge = DEPRECATIONS.find((record) => record.id === 'dep-legacy-http-bridge')!
    expect(bridge.kind).toBe('deprecated')
    expect(bridge.kind === 'deprecated' ? bridge.removalEarliest! - bridge.deprecatedAt! : 0).toBe(
      MIN_DEPRECATION_NOTICE_DAYS * 24 * 60 * 60 * 1000
    )
    expect(dueForRemoval(bridge, Date.UTC(2029, 2, 31))).toBe(false)
    expect(dueForRemoval(bridge, Date.UTC(2029, 3, 2))).toBe(true)
  })

  it('pins the three verdicts of supportStatus the docs describe', () => {
    const releasedAt = Date.UTC(2029, 0, 1)
    expect(supportStatus(releasedAt, 'stable', releasedAt + 10 * 86_400_000).status).toBe(
      'supported'
    )
    expect(supportStatus(releasedAt, 'stable', releasedAt + 7 * 30 * 86_400_000).status).toBe('eol')
    const ltsOver = supportStatus(releasedAt, 'lts', releasedAt + 13 * 30 * 86_400_000)
    expect(ltsOver.status).toBe('eol')
    expect(ltsOver.securityPatchEligible).toBe(true)
  })

  it('documents the dependency bot configuration from the committed renovate.json', () => {
    const renovate = parse(readFileSync(new URL('renovate.json', ROOT), 'utf8')) as {
      rangeStrategy?: string
      minimumReleaseAge?: string
      vulnerabilityAlerts?: { labels?: string[] }
    }
    expect(renovate.rangeStrategy).toBe('pin')
    expect(renovate.minimumReleaseAge).toBe('3 days')
    expect(renovate.vulnerabilityAlerts?.labels).toContain('security')
    expect(DOC).toContain('`rangeStrategy: pin`')
    expect(DOC).toContain('3 days')
    expect(DOC).toContain('labeled for triage')
  })

  it('pins the review rotation to the M192 grants', () => {
    expect(DOC).toContain('Every PR needs one maintainer review')
    expect(DOC).toContain('second maintainer')
    expect(DOC).toContain('M192 grants')
  })
})

describe('M196 runbook docs match the registry', () => {
  it('registers real seams with existing docs and matching windows', () => {
    const ids = RUNBOOKS.map((runbook) => runbook.id)
    for (const runbook of RUNBOOKS) {
      expect(ids).toContain(runbook.id)
      expect(existsSync(new URL(runbook.doc, ROOT))).toBe(true)
      expect(DOC).toContain('`' + runbook.id + '`')
      expect(DOC).toContain(String(runbook.drillEveryDays) + ' days')
    }
    expect(DOC).toContain('docs/runbooks/dom-drift.md')
    expect(DOM_DRIFT.length).toBeGreaterThan(0)
  })

  it('has recorded drills fresh at the published dates ("Runbook drills completed.")', () => {
    expect(DRILL_RECORDS.length).toBe(RUNBOOKS.length)
    const verdict = checkDrillFreshness({ now: DRILL_NOW })
    expect(verdict.ok).toBe(true)
    expect(verdict.violations).toEqual([])
    for (const runbook of RUNBOOKS) {
      const latest = DRILL_RECORDS.find((drill) => drill.runbook === runbook.id)
      expect(latest).toBeDefined()
      expect(DOC).toContain(new Date(latest!.at).toISOString().slice(0, 10))
    }
  })

  it('names the drill commands the docs publish', () => {
    expect(DOC).toContain('node examples/maintenance-plan.mts')
    expect(SUPPLY).toContain('pnpm supply:check && pnpm sbom')
    expect(KEYROT).toContain('node examples/maintenance-plan.mts')
  })
})

describe('M196 docs/runbooks/supply-chain.md matches the M22 gates', () => {
  it('answers the incident through the real gates, fail-closed', () => {
    expect(SUPPLY).toContain('pnpm why')
    expect(SUPPLY).toContain('pnpm audit --prod')
    expect(SUPPLY).toContain('pnpm release:verify')
    expect(SUPPLY).toContain('SECURITY.md')
    expect(SUPPLY).toContain('fail-fixed')
    expect(SUPPLY).toContain('24 h')
  })
})

describe('M196 docs/runbooks/key-rotation.md matches the procedure', () => {
  it('publishes the procedure verbatim: every step, verification + rollback', () => {
    const procedure = ROTATION_PROCEDURES.find((entry) => entry.id === 'drift-patch-signing-key')!
    expect(KEYROT).toContain('drift-patch-signing-key')
    expect(KEYROT).toContain('14 days')
    for (const step of procedure.steps) {
      expect(KEYROT).toContain('`' + step.id + '`')
      expect(KEYROT).toContain(step.action ?? '')
      expect(KEYROT).toContain(step.verification ?? '')
      expect(KEYROT).toContain(step.rollback ?? '')
    }
    expect(validateRotationProcedure(procedure).ok).toBe(true)
  })

  it('documents the dual-window invariants the simulation asserts', () => {
    expect(KEYROT.replaceAll(/\s+/g, '')).toContain('BOTHthenewandtheoldkeyverify')
    expect(KEYROT).toContain('no longer verifies')
    expect(KEYROT).toContain('fail-closed')
    // and the simulation holds them over the membership-semantic ports
    const procedure = ROTATION_PROCEDURES.find((entry) => entry.id === 'drift-patch-signing-key')!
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
    expect(ledger.dualVerifyHeld).toBe(true)
    expect(ledger.oldKeyRetired).toBe(true)
  })
})

describe('M196 docs/maintenance.md carries the bus-factor table verbatim', () => {
  it('renders every area, owner and backup seam', () => {
    for (const row of BUS_FACTOR_TABLE) {
      expect(DOC).toContain(row.area)
      for (const owner of row.owners) expect(DOC).toContain(owner)
      expect(DOC).toContain(row.backup)
    }
    expect(DOC).toContain('the second maintainer')
  })
})
