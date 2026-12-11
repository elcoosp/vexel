/**
 * M192 (milestones/M192.md) — the community governance engine (RED first).
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "GOVERNANCE.md and decision rules."
 *   - "RFC template and process with timelines."
 *   - "Good-first-issue curation and mentoring guide."
 *   - "Code of conduct and enforcement."
 *   - "Maintainer onboarding docs."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "First RFC completed through the process." → RFC-0001
 *     (docs/governance/rfc/rfc-0001-adopt-community-governance.md) parses
 *     through the same engine the process publishes and validates OK —
 *     the dry-run record IS the completed first RFC (the "Dry-run RFC"
 *     item of the milestone's test plan).
 *   - "New contributor can ship a fix in < 1 day using docs." → the
 *     ONBOARDING_STEPS trial path is complete, each step names a doc
 *     that exists in the repo, and a good-first-issue fixture passes the
 *     curation checklist (the "Contributor trial" item of the test plan).
 *   - "Roles documented." → the ladder vocabulary is the single source:
 *     cumulative permissions, the canPerform decision table and the
 *     nextRole walk are pinned here and docs-match-pinned against the
 *     committed ladder page (the "Docs checks" item of the test plan).
 *
 * The engine is PURE and dependency-free: statuses, transitions,
 * timeline constants, roles and grants are exported data; validators
 * answer structured verdicts and never throw; renders are deterministic
 * (same corpus → same bytes). No network, no GitHub client.
 */
import { readFileSync, existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ONBOARDING_STEPS,
  LADDER_ROLES,
  canPerform,
  grantsFor,
  nextRole,
  validateGoodFirstIssue,
} from '../src/governance/ladder.ts'
import {
  RFC_LAST_CALL_DAYS,
  RFC_REVIEW_DAYS,
  RFC_STATUSES,
  RFC_TRANSITIONS,
  parseRfcFrontmatter,
  renderRfcStatusBoard,
  rfcRecordFromDoc,
  validateRfc,
  validateTransition,
  type RfcRecord,
} from '../src/governance/rfc.ts'

const REPO_ROOT = new URL('../../../', import.meta.url)

const RFC_0001_PATH = 'docs/governance/rfc/rfc-0001-adopt-community-governance.md'

/** RFC-0001's published timeline (the dry-run record's frontmatter). */
const RFC_0001 = {
  proposed: Date.UTC(2029, 6, 1),
  review: Date.UTC(2029, 6, 1),
  lastCall: Date.UTC(2029, 6, 10),
  decided: Date.UTC(2029, 6, 17),
}

const DAY = 86_400_000

/** A compliant accepted record with RFC-0001's timeline shape. */
function acceptedRecord(): RfcRecord {
  return {
    id: 'rfc-0001',
    title: 'Adopt the community governance model',
    status: 'accepted',
    authors: ['elcoosp'],
    shepherd: 'elcoosp',
    proposedAt: RFC_0001.proposed,
    history: [
      { status: 'draft', at: RFC_0001.proposed },
      { status: 'review', at: RFC_0001.review, by: 'elcoosp' },
      { status: 'last-call', at: RFC_0001.lastCall, by: 'elcoosp' },
      { status: 'accepted', at: RFC_0001.decided, by: 'elcoosp', byRole: 'maintainer' },
    ],
  }
}

describe('M192 RFC lifecycle ("RFC template and process with timelines.")', () => {
  it('publishes the six-status vocabulary and the allowed transition table', () => {
    expect(RFC_STATUSES).toEqual([
      'draft',
      'review',
      'last-call',
      'accepted',
      'rejected',
      'withdrawn',
    ])
    expect(validateTransition('draft', 'review')).toBe(true)
    expect(validateTransition('review', 'last-call')).toBe(true)
    expect(validateTransition('last-call', 'accepted')).toBe(true)
    expect(validateTransition('last-call', 'rejected')).toBe(true)
    expect(validateTransition('review', 'withdrawn')).toBe(true)
    expect(validateTransition('draft', 'accepted')).toBe(false)
    expect(validateTransition('accepted', 'review')).toBe(false)
    expect(validateTransition('rejected', 'last-call')).toBe(false)
    expect(Object.keys(RFC_TRANSITIONS).length).toBeGreaterThan(0)
  })

  it('publishes the process timelines: ≥ 7 review days, ≥ 5 last-call days', () => {
    expect(RFC_REVIEW_DAYS).toBe(7)
    expect(RFC_LAST_CALL_DAYS).toBe(5)
  })

  it('validates the compliant record with zero violations', () => {
    const verdict = validateRfc(acceptedRecord())
    expect(verdict.ok).toBe(true)
    expect(verdict.violations).toEqual([])
  })

  it('flags every dishonesty shape: bad id, skipped stage, short dwell, non-maintainer decision', () => {
    const badId = validateRfc({ ...acceptedRecord(), id: 'RFC 1' })
    expect(badId.ok).toBe(false)
    expect(badId.violations.some((v) => v.code === 'id-format')).toBe(true)

    const skipped = validateRfc({
      ...acceptedRecord(),
      history: [
        { status: 'draft', at: RFC_0001.proposed },
        { status: 'accepted', at: RFC_0001.decided, by: 'elcoosp', byRole: 'maintainer' },
      ],
    })
    expect(skipped.ok).toBe(false)
    expect(skipped.violations.some((v) => v.code === 'transition')).toBe(true)

    const shortDwell = validateRfc({
      ...acceptedRecord(),
      history: [
        { status: 'draft', at: RFC_0001.proposed },
        { status: 'review', at: RFC_0001.review, by: 'elcoosp' },
        { status: 'last-call', at: RFC_0001.review + DAY, by: 'elcoosp' },
        { status: 'accepted', at: RFC_0001.decided, by: 'elcoosp', byRole: 'maintainer' },
      ],
    })
    expect(shortDwell.ok).toBe(false)
    expect(shortDwell.violations.some((v) => v.code === 'timeline')).toBe(true)

    const byOutsider = validateRfc({
      ...acceptedRecord(),
      history: [
        { status: 'draft', at: RFC_0001.proposed },
        { status: 'review', at: RFC_0001.review, by: 'elcoosp' },
        { status: 'last-call', at: RFC_0001.lastCall, by: 'elcoosp' },
        { status: 'accepted', at: RFC_0001.decided, by: 'drive-by', byRole: 'contributor' },
      ],
    })
    expect(byOutsider.ok).toBe(false)
    expect(byOutsider.violations.some((v) => v.code === 'decision-authority')).toBe(true)
  })

  it('never throws on a malformed record', () => {
    const verdict = validateRfc({
      id: 'rfc-bad',
      title: '',
      status: 'draft',
      authors: [],
      proposedAt: Number.NaN,
      history: [{ status: 'accepted', at: -1 }],
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.violations.length).toBeGreaterThan(0)
  })
})

describe('M192 RFC-0001 ("First RFC completed through the process." / dry-run)', () => {
  const markdown = readFileSync(new URL(RFC_0001_PATH, REPO_ROOT), 'utf8')

  it('parses the template frontmatter and builds a record that validates OK', () => {
    const parsed = parseRfcFrontmatter(markdown)
    expect(parsed.frontmatter['id']).toBe('rfc-0001')
    expect(parsed.frontmatter['status']).toBe('accepted')
    const record = rfcRecordFromDoc(markdown)
    expect(record.status).toBe('accepted')
    const verdict = validateRfc(record)
    expect(verdict.ok).toBe(true)
    expect(verdict.violations).toEqual([])
  })

  it('respects the published timelines it documents', () => {
    const record = rfcRecordFromDoc(markdown)
    const review = record.history.find((event) => event.status === 'review')!
    const lastCall = record.history.find((event) => event.status === 'last-call')!
    const decided = record.history.find((event) => event.status === 'accepted')!
    expect(lastCall.at - review.at).toBeGreaterThanOrEqual(RFC_REVIEW_DAYS * DAY)
    expect(decided.at - lastCall.at).toBeGreaterThanOrEqual(RFC_LAST_CALL_DAYS * DAY)
  })
})

describe('M192 status board (deterministic render)', () => {
  it('renders one row per RFC in id order, deterministic across runs', () => {
    const accepted = acceptedRecord()
    const rejected: RfcRecord = {
      ...acceptedRecord(),
      id: 'rfc-0002',
      title: 'Second proposal',
      status: 'rejected',
      history: [
        { status: 'draft', at: RFC_0001.proposed },
        { status: 'review', at: RFC_0001.review, by: 'elcoosp' },
        { status: 'last-call', at: RFC_0001.lastCall, by: 'elcoosp' },
        { status: 'rejected', at: RFC_0001.decided, by: 'elcoosp', byRole: 'lead' },
      ],
    }
    const records: RfcRecord[] = [accepted, rejected]
    const board = renderRfcStatusBoard(records)
    expect(board).toContain('# RFC status board')
    expect(board).toContain('rfc-0001')
    expect(board).toContain('rfc-0002')
    expect(board.indexOf('rfc-0001')).toBeLessThan(board.indexOf('rfc-0002'))
    expect(board).not.toContain('undefined')
    expect(board).not.toContain('NaN')
    expect(board).toBe(renderRfcStatusBoard([...records].reverse()))
  })
})

describe('M192 contribution ladder ("Roles documented.")', () => {
  it('documents five rungs whose cumulative grants only grow', () => {
    expect(LADDER_ROLES).toEqual(['observer', 'contributor', 'regular', 'maintainer', 'lead'])
    for (let i = 1; i < LADDER_ROLES.length; i++) {
      const lower = grantsFor(LADDER_ROLES[i - 1]!)
      const higher = grantsFor(LADDER_ROLES[i]!)
      for (const grant of lower) expect(higher.has(grant)).toBe(true)
      expect(higher.size).toBeGreaterThan(lower.size)
    }
  })

  it('gates the sensitive actions: merge/accept/release need a maintainer, governance needs the lead', () => {
    expect(canPerform('maintainer', 'merge')).toBe(true)
    expect(canPerform('maintainer', 'rfc-accept')).toBe(true)
    expect(canPerform('regular', 'merge')).toBe(false)
    expect(canPerform('regular', 'rfc-accept')).toBe(false)
    expect(canPerform('lead', 'governance-change')).toBe(true)
    expect(canPerform('maintainer', 'governance-change')).toBe(false)
  })

  it('walks the ladder one rung at a time and stops at lead', () => {
    expect(nextRole('observer')).toBe('contributor')
    expect(nextRole('contributor')).toBe('regular')
    expect(nextRole('regular')).toBe('maintainer')
    expect(nextRole('maintainer')).toBe('lead')
    expect(nextRole('lead')).toBeNull()
  })
})

describe('M192 good-first-issue curation ("Good-first-issue curation and mentoring guide.")', () => {
  it('accepts a curated issue with scope label, steps, mentor and the ≤ 1 day estimate', () => {
    const verdict = validateGoodFirstIssue({
      id: 'gfi-1',
      title: 'Fix the docs typo in the runbook',
      scopeLabel: 'docs',
      hasSteps: true,
      mentor: 'elcoosp',
      estimateDays: 1,
    })
    expect(verdict.ok).toBe(true)
    expect(verdict.missing).toEqual([])
  })

  it('names exactly what is missing (the honest empty set, never silent)', () => {
    const verdict = validateGoodFirstIssue({
      id: 'gfi-2',
      title: 'Something vague',
      scopeLabel: 'docs',
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.missing).toContain('hasSteps')
    expect(verdict.missing).toContain('mentor')
    expect(verdict.missing).toContain('estimateDays')
  })

  it('rejects a scope label outside the triage vocabulary and estimates over one day', () => {
    const scope = validateGoodFirstIssue({
      id: 'gfi-3',
      title: 't',
      scopeLabel: 'not-a-label',
      hasSteps: true,
      mentor: 'm',
      estimateDays: 1,
    })
    expect(scope.ok).toBe(false)
    expect(scope.missing).toContain('scopeLabel')
    const estimate = validateGoodFirstIssue({
      id: 'gfi-4',
      title: 't',
      scopeLabel: 'docs',
      hasSteps: true,
      mentor: 'm',
      estimateDays: 2,
    })
    expect(estimate.ok).toBe(false)
    expect(estimate.missing).toContain('estimateDays')
  })
})

describe('M192 contributor trial ("New contributor can ship a fix in < 1 day using docs.")', () => {
  it('ships a complete step path where every referenced doc exists in the repo', () => {
    expect(ONBOARDING_STEPS.length).toBeGreaterThanOrEqual(6)
    for (const step of ONBOARDING_STEPS) {
      expect(step.id.length).toBeGreaterThan(0)
      expect(existsSync(new URL(step.doc, REPO_ROOT))).toBe(true)
    }
    const ids = ONBOARDING_STEPS.map((step) => step.id)
    expect(new Set(ids).size).toBe(ids.length)
    // the path starts at the code of conduct and ends at a merged fix
    expect(ONBOARDING_STEPS[0]!.id).toBe('read-coc')
    expect(ONBOARDING_STEPS[ONBOARDING_STEPS.length - 1]!.id).toBe('merged')
  })
})
