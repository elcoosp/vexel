/**
 * M28 (milestones/M28.md) — "Add `i18n:check`, link checker, size-limit,
 * perf gate, security harness, docs-match-code to required checks."
 *
 * These tests pin the offline link checker: relative links must resolve to
 * real files, anchors must resolve to GitHub-style heading slugs, fenced
 * code blocks are ignored, and the committed tree itself must come back
 * clean (the check runs as a required CI job from M28 on).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkRelativeLinks, headingSlug } from '../src/check-links.ts'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')

describe('M28 — headingSlug (GitHub anchor semantics)', () => {
  it('lowercases, strips punctuation and joins words with hyphens', () => {
    expect(headingSlug('Phase 1 — Foundation & Trust (M1–M28)')).toBe(
      'phase-1--foundation--trust-m1m28'
    )
  })
})

describe('M28 — checkRelativeLinks (fixture repo)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-links-'))
  let fixture: string

  beforeAll(() => {
    fixture = path.join(tmp, 'repo')
    fs.mkdirSync(path.join(fixture, 'docs'), { recursive: true })
    fs.writeFileSync(
      path.join(fixture, 'README.md'),
      [
        '# Fixture',
        '',
        '- [good](docs/guide.md)',
        '- [missing](docs/nope.md)',
        '- [bad anchor](docs/guide.md#wrong-anchor)',
        '- [self anchor](#missing-section)',
        '- [self anchor ok](#fixture)',
        '- [external](https://github.com/elcoosp/vexel) is ignored',
        '- [in fence below stays ignored]',
        '```',
        '[fake](docs/also-nope.md)',
        '```',
      ].join('\n')
    )
    fs.writeFileSync(
      path.join(fixture, 'docs/guide.md'),
      ['# Guide', '', '## Usage', '', 'body'].join('\n')
    )
    // The checker walks these roots; give it a README to scan.
    fs.mkdirSync(path.join(fixture, 'milestones'), { recursive: true })
    fs.writeFileSync(path.join(fixture, 'milestones/M0.md'), '# M0\n[back](../README.md)\n')
  })

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('reports missing targets and missing anchors with file + reason', () => {
    const violations = checkRelativeLinks(fixture)
    const byLink = new Map(violations.map((v) => [v.link, v]))
    expect(byLink.get('docs/nope.md')?.reason).toBe('target file does not exist')
    expect(byLink.get('docs/nope.md')?.file).toBe('README.md')
    expect(byLink.get('docs/guide.md#wrong-anchor')?.reason).toBe('anchor not found in target file')
    expect(byLink.get('#missing-section')?.reason).toBe('anchor not found in the same file')
    expect(byLink.size).toBe(3)
  })

  it('ignores absolute URLs and fenced-code links (no false positives)', () => {
    const violations = checkRelativeLinks(fixture)
    const offenders = violations.filter(
      (v) => v.link.includes('github.com') || v.link === 'docs/also-nope.md'
    )
    expect(offenders).toEqual([])
  })
})

describe('M28 — the committed tree passes the link check', () => {
  it('zero broken relative links across README/docs/milestones/examples', () => {
    expect(checkRelativeLinks(REPO_ROOT)).toEqual([])
  })
})
