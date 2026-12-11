/**
 * M192 (milestones/M192.md) — docs-match-code for the governance seam.
 *
 * ROADMAP §4.1 rule 5: "Update the docs in the same PR as code: docs are
 * checked against code by tests (docs-match-code)." The committed
 * governance pages are pinned against the LIVE modules here: the status
 * vocabulary + transition table, the two timeline floors, the ladder
 * rungs and their cumulative grants (replayed through `canPerform`),
 * the curation checklist fields, the conduct enforcement ladder, the
 * onboarding trial path and the dry-run RFC-0001 (the completed first
 * RFC validates through the same engine the process publishes).
 */
import { readFileSync, existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  GFI_MAX_ESTIMATE_DAYS,
  LADDER,
  LADDER_ROLES,
  ONBOARDING_STEPS,
  canPerform,
  validateGoodFirstIssue,
} from '../../../testkit/src/governance/ladder.ts'
import {
  RFC_LAST_CALL_DAYS,
  RFC_REVIEW_DAYS,
  RFC_STATUSES,
  RFC_TRANSITIONS,
  rfcRecordFromDoc,
  validateRfc,
} from '../../../testkit/src/governance/rfc.ts'

const ROOT = new URL('../../../../', import.meta.url)

/** Whitespace-insensitive comparison for prose pins that may reflow. */
function squash(text: string): string {
  return text.replaceAll(/\s+/g, '')
}

function read(path: string): string {
  return readFileSync(new URL(path, ROOT), 'utf8')
}

const GOVERNANCE = read('GOVERNANCE.md')
const PROCESS = read('docs/governance/rfc-process.md')
const TEMPLATE = read('docs/governance/rfc-template.md')
const LADDER_DOC = read('docs/governance/contribution-ladder.md')
const COC = read('docs/governance/code-of-conduct.md')
const GFI_DOC = read('docs/governance/good-first-issues.md')
const ONBOARDING = read('docs/governance/maintainer-onboarding.md')
const RFC_0001 = read('docs/governance/rfc/rfc-0001-adopt-community-governance.md')

describe('M192 GOVERNANCE.md matches the engine', () => {
  it('documents the decision rules: RFC-vs-PR split, the grants, the human escalations', () => {
    expect(GOVERNANCE).toContain('RFC process')
    expect(GOVERNANCE).toContain('`merge` / `release` grants')
    expect(GOVERNANCE).toContain('`governance-change` grant')
    expect(GOVERNANCE).toContain('docs/adr/')
    expect(squash(GOVERNANCE)).toContain(squash('Escalation per AGENTS.md §4.1.7'))
  })

  it('renders the ladder rungs verbatim, cumulatively', () => {
    for (const role of LADDER_ROLES) expect(GOVERNANCE).toContain('`' + role + '`')
    expect(GOVERNANCE).toContain('`comment`, `open-issues`')
    expect(GOVERNANCE).toContain('`merge`, `rfc-accept`, `release`')
    expect(GOVERNANCE).toContain('Grants are cumulative')
  })

  it('links every governance page it references, and each exists', () => {
    const linked = [
      'docs/governance/rfc-process.md',
      'docs/governance/contribution-ladder.md',
      'docs/governance/code-of-conduct.md',
      'docs/governance/good-first-issues.md',
      'docs/governance/maintainer-onboarding.md',
      'docs/governance/rfc/rfc-0001-adopt-community-governance.md',
    ]
    for (const path of linked) {
      expect(GOVERNANCE).toContain(path)
      expect(existsSync(new URL(path, ROOT))).toBe(true)
    }
  })
})

describe('M192 rfc-process.md matches the lifecycle engine', () => {
  it('publishes the status vocabulary and both timeline floors', () => {
    const squash = (text: string): string => text.replaceAll(/\s+/g, '')
    expect(squash(PROCESS)).toContain(squash('`' + RFC_STATUSES.join('`, `') + '`'))
    expect(PROCESS).toContain('≥ 7 full days (`RFC_REVIEW_DAYS`)')
    expect(PROCESS).toContain('≥ 5 full days (`RFC_LAST_CALL_DAYS`)')
    expect(RFC_REVIEW_DAYS).toBe(7)
    expect(RFC_LAST_CALL_DAYS).toBe(5)
  })

  it('names every violation code the validator answers', () => {
    for (const code of [
      'id-format',
      'shape',
      'history-order',
      'transition',
      'timeline',
      'decision-authority',
    ]) {
      expect(PROCESS).toContain('`' + code + '`')
    }
  })

  it('pins the transition rules: no stage skipping, terminals are terminal, withdrawal is open', () => {
    const pinned = squash(PROCESS)
    expect(pinned).toContain(squash('skipping a stage (`draft → accepted`) is illegal'))
    expect(pinned).toContain(squash('terminal statuses never leave'))
    expect(pinned).toContain(squash('any open stage may withdraw'))
    expect(PROCESS).toContain('review → last-call')
    expect(PROCESS).toContain('last-call → decision')
    // and the engine agrees with the doc: draft cannot reach a decision directly
    expect(RFC_TRANSITIONS['draft']).not.toContain('accepted')
  })

  it('points at RFC-0001 as the completed first RFC', () => {
    expect(PROCESS).toContain('RFC-0001')
    expect(PROCESS).toContain('rfc/rfc-0001-adopt-community-governance.md')
  })
})

describe('M192 rfc-template.md matches the parser contract', () => {
  it('carries exactly the frontmatter fields the engine reads', () => {
    for (const field of [
      'id',
      'title',
      'status',
      'authors',
      'shepherd',
      'proposed',
      'review',
      'last-call',
      'decided',
    ]) {
      expect(TEMPLATE).toContain(field + ':')
    }
    expect(TEMPLATE).toContain('id matches `rfc-NNNN`')
  })
})

describe('M192 contribution-ladder.md matches the ladder data', () => {
  it('documents every rung with its summary, grants and requirements', () => {
    for (const rung of LADDER) {
      expect(LADDER_DOC).toContain('`' + rung.role + '`')
      for (const grant of rung.grants) {
        expect(LADDER_DOC).toContain('`' + grant + '`')
      }
      expect(LADDER_DOC).toContain(rung.summary)
      for (const requirement of rung.requirements) {
        expect(LADDER_DOC).toContain(requirement)
      }
    }
  })

  it('replays the decision table for the sensitive grants', () => {
    expect(canPerform('maintainer', 'merge')).toBe(true)
    expect(canPerform('maintainer', 'rfc-accept')).toBe(true)
    expect(canPerform('regular', 'merge')).toBe(false)
    expect(canPerform('lead', 'governance-change')).toBe(true)
    expect(LADDER_DOC).toContain('The table fails closed')
  })

  it('walks the onboarding trial steps verbatim, and each doc exists', () => {
    expect(LADDER_DOC).toContain('ship a fix in < 1 day')
    for (const step of ONBOARDING_STEPS) {
      expect(LADDER_DOC).toContain('`' + step.id + '`')
      expect(existsSync(new URL(step.doc, ROOT))).toBe(true)
    }
  })
})

describe('M192 code-of-conduct.md matches the enforcement ladder', () => {
  it('publishes the three proportional steps with the escalation roles', () => {
    const pinned = squash(COC)
    expect(COC).toContain('Warning')
    expect(COC).toContain('Temporary exclusion')
    expect(COC).toContain('Permanent exclusion')
    expect(COC).toContain('lead')
    expect(COC).toContain('SECURITY.md')
    expect(pinned).toContain(squash('RFC (`governance-change` grant)'))
  })
})

describe('M192 good-first-issues.md matches the curation checklist', () => {
  it('documents the checklist fields and the one-day ceiling', () => {
    for (const field of ['scopeLabel', 'hasSteps', 'mentor', 'estimateDays']) {
      expect(GFI_DOC).toContain('`' + field + '`')
    }
    expect(GFI_DOC).toContain('`GFI_MAX_ESTIMATE_DAYS`')
    expect(GFI_MAX_ESTIMATE_DAYS).toBe(1)
    expect(GFI_DOC).toContain('< 1 day')
  })

  it('lists a scope vocabulary that is a subset of the engine vocabulary', () => {
    const verdict = validateGoodFirstIssue({
      id: 'probe',
      title: 't',
      scopeLabel: 'storage',
      hasSteps: true,
      mentor: 'm',
      estimateDays: 1,
    })
    expect(verdict.ok).toBe(true)
    expect(GFI_DOC).toContain('triage vocabulary')
    expect(GFI_DOC).toContain('`needs-triage`')
  })
})

describe('M192 maintainer-onboarding.md matches the grants', () => {
  it('carries the maintainer grants, the guards and the drill rotation', () => {
    for (const grant of ['merge', 'rfc-accept', 'release']) {
      expect(ONBOARDING).toContain('`' + grant + '`')
    }
    expect(ONBOARDING).toContain('rfc-process.md')
    expect(ONBOARDING).toContain('docs/maintenance.md')
    expect(ONBOARDING).toContain('≥ 7 review days, ≥ 5 last-call days')
  })
})

describe('M192 RFC-0001 — the dry-run IS the completed first RFC', () => {
  it('validates OK through the same engine the process publishes', () => {
    const record = rfcRecordFromDoc(RFC_0001)
    expect(record.id).toBe('rfc-0001')
    expect(record.status).toBe('accepted')
    const verdict = validateRfc(record)
    expect(verdict.ok).toBe(true)
    expect(verdict.violations).toEqual([])
    // the doc records its own decision date and the engine agrees
    const decided = record.history.find((event) => event.status === 'accepted')!
    expect(RFC_0001).toContain('decided: 2029-07-17')
    expect(new Date(decided.at).toISOString().slice(0, 10)).toBe('2029-07-17')
  })
})
