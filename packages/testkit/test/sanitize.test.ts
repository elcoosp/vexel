/**
 * M8 (milestones/M8.md) — sanitizer + sidecar acceptance tests.
 *
 * Acceptance criteria pinned (quoted from the milestone):
 * - "The capture tool is deterministic (same page → same fixture bytes)."
 * - "snapshots the AI Mode page (outerHTML with text replaced by
 *    length-preserving lorem, attributes kept)"
 * - Unit: "sanitizer keeps structure, removes text and PII (canary strings)."
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loremOfLength, sanitizeHtml } from '../src/sanitize.ts'
import {
  SidecarValidationError,
  readSidecar,
  serializeSidecar,
  sidecarPathFor,
  validateSidecar,
  writeSidecar,
  type FixtureSidecar,
} from '../src/sidecar.ts'

const SAMPLE = [
  '<!doctype html><html lang="en"><head><title>Thread</title></head><body>',
  '<form role="search"><div data-xid="plate"><textarea>Ask me something</textarea>',
  '<a href="https://www.example.com/profile">profile link</a></div></form>',
  '<div class="wrap"><p>Answer text with a 4-digit number 2026 and plain prose.</p>',
  '<pre><code class="language-python">print(42)</code></pre></div>',
  '</body></html>',
].join('')

describe('M8 — sanitizeHtml', () => {
  it('is deterministic: same page → same fixture bytes', () => {
    expect(sanitizeHtml(SAMPLE)).toBe(sanitizeHtml(SAMPLE))
  })

  it('is idempotent: sanitize(sanitize(x)) === sanitize(x)', () => {
    const once = sanitizeHtml(SAMPLE)
    expect(sanitizeHtml(once)).toBe(once)
  })

  it('replaces text with length-preserving lorem and keeps structure', () => {
    const out = sanitizeHtml(SAMPLE)
    expect(out).toContain('<pre><code')
    expect(out).toContain('language-python')
    expect(out).not.toContain('Answer text')
    expect(out).not.toContain('Ask me something')
    expect(out).not.toContain('profile link')
    // Structure survives: same element count per kind.
    const count = (html: string, re: RegExp): number => (html.match(re) ?? []).length
    expect(count(out, /<p>/g)).toBe(count(SAMPLE, /<p>/g))
    expect(count(out, /<pre>/g)).toBe(count(SAMPLE, /<pre>/g))
    expect(count(out, /<textarea/g)).toBe(count(SAMPLE, /<textarea/g))
  })

  it('preserves text-node lengths exactly (lorem has the same char count)', () => {
    expect(loremOfLength(17).length).toBe(17)
    expect(loremOfLength(0)).toBe('')
    // And on a fixed-size text node through the pipeline.
    const html = '<html><body><p>' + 'x'.repeat(123) + '</p></body></html>'
    const out = sanitizeHtml(html)
    const inner = out.slice(out.indexOf('<p>') + 3, out.indexOf('</p>'))
    expect(inner.length).toBe(123)
  })

  it('keeps attribute names and values, neutralizing absolute URLs only', () => {
    const out = sanitizeHtml(SAMPLE)
    expect(out).toContain('data-xid="plate"')
    expect(out).toContain('class="wrap"')
    expect(out).not.toContain('https://')
    expect(out).toContain('href="#removed"')
  })

  it('keeps whitespace-only text nodes (formatting survives)', () => {
    const html = '<html><body><p>a</p>\n  <p>b</p></body></html>'
    const out = sanitizeHtml(html)
    expect(out).toContain('\n  ')
  })
})

const GOOD_SIDECAR: FixtureSidecar = {
  fixture: 'basic-2-turn-en.html',
  scenario: 'basic-2-turn-en',
  kind: 'basic',
  lang: 'en',
  viewport: 'desktop',
  theme: 'light',
  source: 'generated',
  expected: {
    turnCount: 2,
    codeCardCount: 1,
    completeTurnCount: 2,
    streamingTurnCount: 0,
    codeLangs: ['python'],
    detectAiMode: true,
    minHealthScore: 1,
  },
}

describe('M8 — sidecar format (ADR 0005)', () => {
  it('serializes deterministically (stable bytes, sorted codeLangs, trailing newline)', () => {
    const shuffled: FixtureSidecar = {
      ...GOOD_SIDECAR,
      expected: { ...GOOD_SIDECAR.expected, codeLangs: ['zsh', 'python'] },
    }
    const a = serializeSidecar(shuffled)
    const b = serializeSidecar({
      ...shuffled,
      expected: { ...shuffled.expected, codeLangs: ['python', 'zsh'] },
    })
    expect(a).toBe(b)
    expect(a.endsWith('\n')).toBe(true)
    // codeLangs are serialized sorted regardless of input order.
    const parsed = JSON.parse(a) as FixtureSidecar
    expect(parsed.expected.codeLangs).toEqual(['python', 'zsh'])
  })

  it('round-trips through the file system', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m8-sidecar-'))
    try {
      const p = path.join(dir, 'x.sidecar.json')
      writeSidecar(p, GOOD_SIDECAR)
      expect(readSidecar(p)).toEqual(GOOD_SIDECAR)
      expect(sidecarPathFor(path.join(dir, 'x.html'))).toBe(p)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects malformed sidecars with precise messages', () => {
    expect(() => validateSidecar(null)).toThrow(SidecarValidationError)
    expect(() => validateSidecar({ ...GOOD_SIDECAR, viewport: 'tablet' })).toThrow(/viewport/)
    expect(() => validateSidecar({ ...GOOD_SIDECAR, theme: 'solarized' })).toThrow(/theme/)
    expect(() =>
      validateSidecar({ ...GOOD_SIDECAR, expected: { ...GOOD_SIDECAR.expected, turnCount: -1 } })
    ).toThrow(/turnCount/)
    expect(() =>
      validateSidecar({
        ...GOOD_SIDECAR,
        expected: { ...GOOD_SIDECAR.expected, minHealthScore: 1.5 },
      })
    ).toThrow(/minHealthScore/)
    expect(() =>
      validateSidecar({
        ...GOOD_SIDECAR,
        expected: { ...GOOD_SIDECAR.expected, detectAiMode: 'yes' },
      })
    ).toThrow(/detectAiMode/)
  })
})
