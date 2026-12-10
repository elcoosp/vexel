/**
 * M160 (milestones/M160.md) — the Grok adapter.
 *
 * ROADMAP.md §14 pins the milestone (see the copilot suite for the verbatim
 * ROADMAP row). Acceptance criteria pinned here (quoted verbatim from
 * milestones/M160.md):
 *   - "Each adapter passes its subset of conformance." → the whole M155
 *     rule set over the generated grok fixture corpus, verdict green,
 *     ≥ 0.9 health band.
 * Scope pinned here (quoted verbatim):
 *   - "Adapters for 4 additional sites with minimal feature sets." → the
 *     composer + turns + code-card seams only; the optional M41/M49 seams
 *     stay absent so the capability flags infer honestly.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import { conformanceVerdict, runConformance } from '../../src/adapters/v2/conformance.ts'
import { standardHealth, toV2 } from '../../src/adapters/v2/contract.ts'
import { createGrokAdapter, detectGrokFromUrl } from '../../src/adapters/grok/index.ts'
import { createAdapterForPage, detectAdapterFromUrl } from '../../src/adapters/registry.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

const GROK_FIXTURES = ['grok-basic-2-turn.html', 'grok-code-answer.html']

function fixtureDoc(name: string): Document {
  return parseHTML(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')).document
}

describe('M160 — the grok adapter passes the conformance suite', () => {
  for (const file of GROK_FIXTURES) {
    it(`conformance verdict green over ${file}`, () => {
      const doc = fixtureDoc(file)
      const raw = createGrokAdapter({ doc })
      expect(raw.id).toBe('grok')
      raw.composer()
      raw.submitButton()
      raw.turns()
      raw.isStreaming()
      const rawHealth = raw.health()
      const report = runConformance(toV2(raw))
      const failing = report.rules.filter((rule) => rule.status === 'fail')
      expect(
        failing.map((rule) => rule.rule + ': ' + rule.detail),
        file
      ).toEqual([])
      expect(conformanceVerdict(report).passed, file).toBe(true)
      const projected = standardHealth(toV2(raw), rawHealth)
      expect(projected.band, file).toBe('healthy')
      expect(projected.score, file).toBeGreaterThanOrEqual(0.9)
    })
  }
})

describe('M160 — grok adapter contract over the fixture corpus', () => {
  it('detects the grok host from the URL, exact host only', () => {
    expect(detectGrokFromUrl('https://grok.com/')).toBe(true)
    expect(detectGrokFromUrl('https://grok.com/chat/abc')).toBe(true)
    expect(detectGrokFromUrl('https://x.com/grok')).toBe(false)
    expect(detectGrokFromUrl('https://grok.example.com/chat/abc')).toBe(false)
    expect(detectGrokFromUrl('')).toBe(false)
    expect(detectGrokFromUrl('not a url')).toBe(false)
  })

  it('maps the conversation shape: one container per exchange, oldest first', () => {
    const doc = fixtureDoc('grok-basic-2-turn.html')
    const adapter = createGrokAdapter({ doc })
    const turns = adapter.turns()
    expect(turns).toHaveLength(2)
    expect(turns[0]?.user?.textContent).toContain('Compare Bun and Node')
    expect(turns[1]?.answer?.textContent).toContain('Bun ships builtin types')
    expect(turns.every((turn) => turn.complete)).toBe(true)
  })

  it('resolves the composer and the structural submit affordance', () => {
    const doc = fixtureDoc('grok-basic-2-turn.html')
    const adapter = createGrokAdapter({ doc })
    expect(adapter.composer().value).not.toBeNull()
    expect(adapter.composer().confidence).toBe('primary')
    expect(adapter.submitButton().value).not.toBeNull()
  })

  it('surfaces code cards with the language tag', () => {
    const doc = fixtureDoc('grok-code-answer.html')
    const adapter = createGrokAdapter({ doc })
    const cards = adapter.codeCards()
    expect(cards).toHaveLength(1)
    expect(cards[0]?.lang).toBe('go')
  })

  it('degrades to missing on a stripped page (never throws — the M7 rule)', () => {
    const doc = parseHTML('<!doctype html><html><body><p>empty</p></body></html>').document
    const adapter = createGrokAdapter({ doc })
    expect(adapter.composer().value).toBeNull()
    expect(adapter.composer().confidence).toBe('missing')
    expect(adapter.submitButton().value).toBeNull()
    expect(adapter.turns()).toEqual([])
    expect(adapter.isStreaming()).toBe(false)
    expect(() => adapter.dispose()).not.toThrow()
  })

  it('keeps the minimal capability set honest through the v2 inference', () => {
    const doc = fixtureDoc('grok-basic-2-turn.html')
    const adapter = createGrokAdapter({ doc })
    const v2 = toV2(adapter)
    expect(v2.meta.capabilities.composer).toBe(true)
    expect(v2.meta.capabilities.attachments).toBe(false)
    expect(v2.meta.capabilities['code-model']).toBe(false)
    expect(v2.meta.capabilities.history).toBe(false)
  })
})

describe('M160 — the registry dispatches the grok adapter for its host', () => {
  it('dispatches grok for grok.com, nothing for lookalikes', () => {
    expect(detectAdapterFromUrl('https://grok.com/chat/abc')).toBe('grok')
    expect(detectAdapterFromUrl('https://x.com/grok')).toBeNull()
  })

  it('constructs the grok adapter through the awaited registry path', async () => {
    const doc = fixtureDoc('grok-basic-2-turn.html')
    const resolved = await createAdapterForPage({ href: 'https://grok.com/chat/abc', doc })
    expect(resolved?.id).toBe('grok')
  })
})
