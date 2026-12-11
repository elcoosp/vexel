/**
 * M193 (milestones/M193.md) — docs-match-code for the support seam.
 *
 * ROADMAP §4.1 rule 5: "Update the docs in the same PR as code: docs are
 * checked against code by tests (docs-match-code)." The committed
 * docs/support.md facts are pinned against the LIVE modules here: the
 * envelope format tag, the DOM allowlist + caps, the error-group cap,
 * the bundle byte budget, the FAQ corpus (ids, doctor checks, suggestion
 * limit), the triage label vocabulary, the SLA table and the issue
 * template's Area options (a subset of the vocabulary, parsed from the
 * committed YAML).
 */
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import {
  MAX_REPRO_BUNDLE_BYTES,
  MAX_REPRO_ERRORS,
  MAX_REPRO_OUTLINE_BYTES,
  MAX_REPRO_OUTLINE_NODES,
  REPRO_FORMAT,
} from '../../src/features/repro-bundle.ts'
import {
  DOCTOR_CHECK_IDS,
  FAQ_ENTRIES,
  FAQ_SUGGESTION_LIMIT,
} from '../../src/features/support-faq.ts'
import {
  SLA_HOURS,
  TRIAGE_LABELS,
  dedupeReduction,
  issueFingerprint,
} from '../../../testkit/src/support/triage.ts'

const DOC = readFileSync(new URL('../../../../docs/support.md', import.meta.url), 'utf8')

interface IssueTemplate {
  body: Array<{
    type: string
    attributes?: { label?: string; options?: string[] }
    items?: string[]
  }>
}

const TEMPLATE = parse(
  readFileSync(
    new URL('../../../../.github/ISSUE_TEMPLATE/bug-report.yml', import.meta.url),
    'utf8'
  )
) as IssueTemplate

describe('M193 docs/support.md matches code', () => {
  it('pins the envelope format, caps and budgets', () => {
    expect(DOC).toContain('`' + REPRO_FORMAT + '`')
    expect(DOC).toContain('caps 400 nodes / 8 000 bytes')
    expect(String(MAX_REPRO_OUTLINE_NODES)).toBe('400')
    expect(String(MAX_REPRO_OUTLINE_BYTES)).toBe('8000')
    expect(DOC).toContain('loudest 10 groups')
    expect(String(MAX_REPRO_ERRORS)).toBe('10')
    expect(DOC).toContain('64 000 bytes')
    expect(String(MAX_REPRO_BUNDLE_BYTES)).toBe('64000')
  })

  it('pins the DOM attribute allowlist', () => {
    expect(DOC).toContain('`role`, `aria-hidden`, `aria-expanded`, `data-vexel-ui`, `data-act`')
  })

  it('pins the FAQ corpus facts (size, ids, doctor checks, suggestion limit)', () => {
    expect(DOC).toContain('10-entry FAQ corpus')
    expect(String(FAQ_ENTRIES.length)).toBe('10')
    for (const entry of FAQ_ENTRIES) {
      if (entry.doctorCheck !== undefined) {
        expect(DOC).toContain(entry.id)
        expect(DOCTOR_CHECK_IDS).toContain(entry.doctorCheck)
      }
    }
    expect(DOC).toContain('keywords (×3), title (×2) and body (×1) with a scope bonus')
    expect(String(FAQ_SUGGESTION_LIMIT)).toBe('3')
    expect(DOC).toContain('top-3 suggestions')
  })

  it('pins the doctor check ids verbatim', () => {
    expect(DOC.replaceAll(/[\s]+/g, '')).toContain(
      DOCTOR_CHECK_IDS.map((id) => '`' + id + '`')
        .join(',')
        .replaceAll(/[\s]+/g, '')
    )
  })

  it('pins the triage vocabulary, SLA table and reduction bar', () => {
    const squash = (text: string): string => text.replaceAll(/[\s`]+/g, '')
    expect(squash(DOC)).toContain(squash('(' + TRIAGE_LABELS.join(' ') + ')'))
    expect(DOC).toContain('`critical` 24 h')
    expect(DOC).toContain('`high` 72 h')
    expect(DOC).toContain('`normal` 168 h')
    expect(SLA_HOURS['critical']).toBe(24)
    expect(SLA_HOURS['high']).toBe(72)
    expect(SLA_HOURS['normal']).toBe(168)
    expect(DOC).toContain('`dedupeReduction ≥ 0.5`')
    expect(dedupeReduction).toBeTypeOf('function')
  })

  it('pins the fingerprint normalization the docs describe', () => {
    expect(DOC).toContain('quoted strings and digits normalize away')
    // a literal "N" in a title and a digit-normalized N are the same token
    expect(issueFingerprint({ id: 'a', title: 'fail at turn N', createdAt: 0 })).toBe(
      issueFingerprint({ id: 'b', title: 'fail at turn 47', createdAt: 0 })
    )
    expect(issueFingerprint({ id: 'a', title: 'fail with "boom"', createdAt: 0 })).toBe(
      issueFingerprint({ id: 'b', title: 'fail with "boom"', createdAt: 0 })
    )
  })

  it('pins the issue template: the Area options are a vocabulary subset, the bundle field exists', () => {
    const area = TEMPLATE.body.find((node) => node.attributes?.label === 'Area')
    expect(area).toBeDefined()
    const options = (area?.attributes?.options ?? []).map((option) => option.split(' ')[0]!.trim())
    expect(options.length).toBeGreaterThan(0)
    for (const option of options) {
      expect(TRIAGE_LABELS).toContain(option)
    }
    expect(DOC).toContain('subset of the engine vocabulary')
    const bundleField = TEMPLATE.body.find((node) =>
      node.attributes?.label?.startsWith('Repro bundle')
    )
    expect(bundleField).toBeDefined()
    expect(DOC).toContain('the **Repro bundle** field asks')
  })

  it('pins the privacy exclusion list', () => {
    expect(DOC).toContain('the bridge pairing/token state (dropped wholesale)')
    expect(DOC).toContain('scrubbed to')
  })
})
