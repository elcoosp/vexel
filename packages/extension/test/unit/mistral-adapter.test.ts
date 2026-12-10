/**
 * M160 (milestones/M160.md) — the Mistral adapter.
 *
 * ROADMAP.md §14 pins the milestone (see the copilot suite for the verbatim
 * ROADMAP row). Acceptance criteria pinned here (quoted verbatim from
 * milestones/M160.md):
 *   - "Each adapter passes its subset of conformance." → the whole M155
 *     rule set over the generated mistral fixture corpus, verdict green,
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
import { createMistralAdapter, detectMistralFromUrl } from '../../src/adapters/mistral/index.ts'
import { createAdapterForPage, detectAdapterFromUrl } from '../../src/adapters/registry.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

const MISTRAL_FIXTURES = ['mistral-basic-2-turn.html', 'mistral-code-answer.html']

function fixtureDoc(name: string): Document {
  return parseHTML(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')).document
}

describe('M160 — the mistral adapter passes the conformance suite', () => {
  for (const file of MISTRAL_FIXTURES) {
    it(`conformance verdict green over ${file}`, () => {
      const doc = fixtureDoc(file)
      const raw = createMistralAdapter({ doc })
      expect(raw.id).toBe('mistral')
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

describe('M160 — mistral adapter contract over the fixture corpus', () => {
  it('detects the mistral host from the URL, exact host only', () => {
    expect(detectMistralFromUrl('https://chat.mistral.ai/chat')).toBe(true)
    expect(detectMistralFromUrl('https://chat.mistral.ai/')).toBe(true)
    expect(detectMistralFromUrl('https://mistral.ai/')).toBe(false)
    expect(detectMistralFromUrl('https://chat.mistral.example.com/chat')).toBe(false)
    expect(detectMistralFromUrl('')).toBe(false)
    expect(detectMistralFromUrl('not a url')).toBe(false)
  })

  it('maps the conversation shape: one container per exchange, oldest first', () => {
    const doc = fixtureDoc('mistral-basic-2-turn.html')
    const adapter = createMistralAdapter({ doc })
    const turns = adapter.turns()
    expect(turns).toHaveLength(2)
    expect(turns[0]?.user?.textContent).toContain('Compare Bun and Node')
    expect(turns[1]?.answer?.textContent).toContain('Bun ships builtin types')
    expect(turns.every((turn) => turn.complete)).toBe(true)
  })

  it('resolves the composer and the structural submit affordance', () => {
    const doc = fixtureDoc('mistral-basic-2-turn.html')
    const adapter = createMistralAdapter({ doc })
    expect(adapter.composer().value).not.toBeNull()
    expect(adapter.composer().confidence).toBe('primary')
    expect(adapter.submitButton().value).not.toBeNull()
  })

  it('surfaces code cards with the language tag', () => {
    const doc = fixtureDoc('mistral-code-answer.html')
    const adapter = createMistralAdapter({ doc })
    const cards = adapter.codeCards()
    expect(cards).toHaveLength(1)
    expect(cards[0]?.lang).toBe('ts')
  })

  it('degrades to missing on a stripped page (never throws — the M7 rule)', () => {
    const doc = parseHTML('<!doctype html><html><body><p>empty</p></body></html>').document
    const adapter = createMistralAdapter({ doc })
    expect(adapter.composer().value).toBeNull()
    expect(adapter.composer().confidence).toBe('missing')
    expect(adapter.submitButton().value).toBeNull()
    expect(adapter.turns()).toEqual([])
    expect(adapter.isStreaming()).toBe(false)
    expect(() => adapter.dispose()).not.toThrow()
  })

  it('keeps the minimal capability set honest through the v2 inference', () => {
    const doc = fixtureDoc('mistral-basic-2-turn.html')
    const adapter = createMistralAdapter({ doc })
    const v2 = toV2(adapter)
    expect(v2.meta.capabilities.composer).toBe(true)
    expect(v2.meta.capabilities.attachments).toBe(false)
    expect(v2.meta.capabilities['code-model']).toBe(false)
    expect(v2.meta.capabilities.history).toBe(false)
  })
})

describe('M160 — the registry dispatches the mistral adapter for its host', () => {
  it('dispatches mistral for chat.mistral.ai, nothing for lookalikes', () => {
    expect(detectAdapterFromUrl('https://chat.mistral.ai/chat')).toBe('mistral')
    expect(detectAdapterFromUrl('https://mistral.ai/')).toBeNull()
  })

  it('constructs the mistral adapter through the awaited registry path', async () => {
    const doc = fixtureDoc('mistral-basic-2-turn.html')
    const resolved = await createAdapterForPage({ href: 'https://chat.mistral.ai/chat', doc })
    expect(resolved?.id).toBe('mistral')
  })
})
