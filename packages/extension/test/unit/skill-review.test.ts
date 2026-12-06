/**
 * M23 (milestones/M23.md) — the review-dialog model builder (pure part of
 * the extension's skill-review surface).
 *
 * Acceptance criterion pinned: "Review dialog: rendered SKILL.md, file tree,
 * diff on update, warnings … from a rule list." The DOM assembly is thin;
 * the model contract (normalization + critical-first warning order) is what
 * the dialog and the palette row both consume, so it is pinned here.
 */
import { describe, expect, it } from 'vitest'
import { buildReviewModel, warningColor } from '../../src/features/skill-review'

const WARNINGS = [
  {
    rule: 'url-present',
    severity: 'info',
    path: 'SKILL.md',
    line: 9,
    excerpt: 'https://docs.example.com',
    message: 'URL',
  },
  {
    rule: 'pipe-to-shell',
    severity: 'critical',
    path: 'SKILL.md',
    line: 5,
    excerpt: 'curl … | sh',
    message: 'pipe',
  },
  {
    rule: 'shell-command',
    severity: 'warn',
    path: 'SKILL.md',
    line: 4,
    excerpt: 'rm -rf /tmp',
    message: 'shell',
  },
] as const

describe('M23 — buildReviewModel', () => {
  it('sorts warnings critical-first so the worst hit is on top', () => {
    const model = buildReviewModel({ id: 'tidy', warnings: WARNINGS })
    expect(model.warnings.map((w) => w.severity)).toEqual(['critical', 'warn', 'info'])
    expect(model.warnings[0]!.rule).toBe('pipe-to-shell')
  })

  it('defaults a missing repo/commit/content to safe review-dialog values', () => {
    const model = buildReviewModel({ id: 'tidy' })
    expect(model).toMatchObject({
      id: 'tidy',
      name: 'tidy',
      repo: '',
      commit: '',
      quarantined: true, // fail closed: no verdict = quarantined
      files: [],
      mainContent: '',
      warnings: [],
    })
  })

  it('keeps explicit fields (install payload → dialog model)', () => {
    const model = buildReviewModel({
      id: 'tidy',
      name: 'tidy',
      repo: 'owner/repo',
      commit: 'a'.repeat(40),
      quarantined: true,
      files: ['SKILL.md'],
      mainContent: '---\nname: tidy\n---\nBe tidy.',
      warnings: [...WARNINGS],
    })
    expect(model.repo).toBe('owner/repo')
    expect(model.files).toEqual(['SKILL.md'])
    expect(model.mainContent).toContain('Be tidy.')
  })

  it('maps severities to distinct badge colors', () => {
    expect(warningColor('critical')).not.toBe(warningColor('warn'))
    expect(warningColor('warn')).not.toBe(warningColor('info'))
  })
})
