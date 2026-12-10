/**
 * M156 (milestones/M156.md) — the Gemini web app adapter.
 *
 * ROADMAP.md §14 pins the milestone:
 *   "| [M156](milestones/M156.md) | Adapter: Gemini web app | SITE | L |
 *    [M155] | v3.0.0 | 2030 Q1 |"
 * Acceptance criteria pinned here (quoted verbatim from milestones/M156.md):
 *   - "Conformance suite green." → the gemini adapter runs the whole M155
 *     rule set over the gemini fixture corpus (packages/testkit/fixtures)
 *     with the verdict green, the honest capability inference and the
 *     ≥ 0.9 health band.
 *   - "Feature matrix published." → the docs/adapters.md matrix row is
 *     pinned against buildAdapterFeatureMatrix (docs-match-code).
 * Scope pinned here (quoted verbatim):
 *   - "Fixtures and canary for Gemini pages." → the gemini fixtures carry
 *     sidecars whose `adapter` field dispatches the canary corpus sweep to
 *     the gemini adapter (M8 contract, multi-adapter).
 *   - "Adapter implementation with ResponseModel." → the adapter serves
 *     responseModel() over the M49 builder with the gemini adapter id.
 *   - "ToS review sign-off (M96 process)." → tracked in the PR body as an
 *     external human gate; this suite only pins the code-verifiable
 *     criteria above.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import { conformanceVerdict, runConformance } from '../../src/adapters/v2/conformance.ts'
import { standardHealth, toV2 } from '../../src/adapters/v2/contract.ts'
import { createGeminiAdapter, detectGeminiFromUrl } from '../../src/adapters/gemini/index.ts'
import { createAdapterForPage, detectAdapterFromUrl } from '../../src/adapters/registry.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

const GEMINI_FIXTURES = [
  'gemini-basic-2-turn.html',
  'gemini-streaming-turn.html',
  'gemini-code-answer.html',
]

function fixtureDoc(name: string): Document {
  return parseHTML(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')).document
}

// ---------------------------------------------------------------------------
// AC — "Conformance suite green."
// ---------------------------------------------------------------------------

describe('M156 — the gemini adapter passes the conformance suite', () => {
  for (const file of GEMINI_FIXTURES) {
    it(`conformance verdict green over ${file}`, () => {
      const doc = fixtureDoc(file)
      const raw = createGeminiAdapter({ doc })
      expect(raw.id).toBe('gemini')
      // Prime the anchor ledger (the M7 "queries run so far" contract)
      // before the suite reads it, exactly like the google-ai-mode suite.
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
      const health = standardHealth(toV2(raw), rawHealth)
      expect(health.score).toBeGreaterThanOrEqual(0.9)
      expect(health.band, file).toBe('healthy')
      expect(health.adapter).toBe('gemini')
      raw.dispose()
    })
  }

  it('infers the capability flags honestly from the v1 contract', () => {
    const raw = createGeminiAdapter({ doc: fixtureDoc('gemini-basic-2-turn.html') })
    const v2 = toV2(raw)
    expect(v2.meta.capabilities).toEqual({
      composer: true,
      attachments: true,
      streaming: true,
      'code-model': true,
      history: false,
    })
    raw.dispose()
  })
})

// ---------------------------------------------------------------------------
// Scope — "Adapter implementation with ResponseModel."
// ---------------------------------------------------------------------------

describe('M156 — gemini adapter behavior over the fixture corpus', () => {
  it('detects gemini pages by URL and structurally', () => {
    expect(detectGeminiFromUrl('https://gemini.google.com/app')).toBe(true)
    expect(detectGeminiFromUrl('https://gemini.google.com/u/1/app')).toBe(true)
    expect(detectGeminiFromUrl('https://www.google.com/search?udm=50&q=x')).toBe(false)
    expect(detectGeminiFromUrl('https://business.gemini.example.com/app')).toBe(false)
    expect(detectGeminiFromUrl('')).toBe(false)

    const doc = fixtureDoc('gemini-basic-2-turn.html')
    const adapter = createGeminiAdapter({ doc })
    // Structural probe (fixtures carry no URL context).
    expect(adapter.detect()).toBe(true)
    const empty = parseHTML('<!doctype html><html><body><p>plain page</p></body></html>').document
    expect(createGeminiAdapter({ doc: empty }).detect()).toBe(false)
  })

  it('resolves turns oldest first with user/answer handles and completion', () => {
    const doc = fixtureDoc('gemini-basic-2-turn.html')
    const adapter = createGeminiAdapter({ doc })
    const turns = adapter.turns()
    expect(turns.length).toBe(2)
    expect(turns[0]?.user?.textContent).toContain('quicksort in Python')
    expect(turns[0]?.answer?.textContent).toContain('quicksort implementation')
    expect(turns[1]?.user?.textContent).toContain('iterative')
    expect(turns.every((turn) => turn.complete)).toBe(true)
    // The quiesced state machine reads complete for every finished turn.
    expect(turns.map((turn) => adapter.turnState(turn))).toEqual(['complete', 'complete'])
    expect(adapter.health().adapter).toBe('gemini')
    adapter.dispose()
  })

  it('classifies an in-flight last turn as streaming (affordance corroboration)', () => {
    const doc = fixtureDoc('gemini-streaming-turn.html')
    const adapter = createGeminiAdapter({ doc })
    const turns = adapter.turns()
    expect(turns.length).toBe(2)
    expect(turns[0]?.complete).toBe(true)
    expect(turns[1]?.complete).toBe(false)
    // Quiesced tracker + the composer hosting the transient stop control.
    expect(adapter.turnState(turns[1]!)).toBe('streaming')
    expect(adapter.composerAffordance().value).toBe('stop')
    expect(adapter.isStreaming()).toBe(true)
    adapter.dispose()
  })

  it('resolves composer, submit button, code cards and the response model', () => {
    const doc = fixtureDoc('gemini-code-answer.html')
    const adapter = createGeminiAdapter({ doc })
    const composer = adapter.composer()
    expect(composer.confidence).toBe('primary')
    expect(composer.value?.getAttribute('contenteditable')).toBe('true')
    const submit = adapter.submitButton()
    expect(submit.confidence).toBe('primary')
    const cards = adapter.codeCards()
    expect(cards.length).toBe(3)
    expect(cards.map((card) => card.lang)).toEqual(['python', 'typescript', 'json'])
    expect(cards.every((card) => card.pre !== null && card.code !== null)).toBe(true)
    const model = adapter.responseModel()
    expect(model.adapter).toBe('gemini')
    expect(model.turns.length).toBe(1)
    expect(model.turns[0]?.blocks.filter((block) => block.kind === 'code').length).toBe(3)
    expect(model.coverage.codeBlocks).toBe(3)
    adapter.dispose()
  })
})

// ---------------------------------------------------------------------------
// Scope — the multi-adapter registry seam (boot wiring).
// ---------------------------------------------------------------------------

describe('M156 — the adapter registry dispatches gemini.google.com to the gemini adapter', () => {
  it('maps hosts to adapter ids', () => {
    expect(detectAdapterFromUrl('https://gemini.google.com/app')).toBe('gemini')
    expect(detectAdapterFromUrl('https://gemini.google.com/u/1/app')).toBe('gemini')
    expect(detectAdapterFromUrl('https://www.google.com/search?udm=50&q=pack')).toBe(
      'google-ai-mode'
    )
    expect(detectAdapterFromUrl('https://www.google.com/search?q=plain')).toBe(null)
    expect(detectAdapterFromUrl('https://example.com/chat')).toBe(null)
  })

  it('constructs the right adapter per host', async () => {
    // M158/M159: the lazy-chunk adapters make the dispatch answer
    // `SiteAdapter | Promise<SiteAdapter>`; await normalizes both.
    const gemini = await createAdapterForPage({
      href: 'https://gemini.google.com/app',
      doc: fixtureDoc('gemini-basic-2-turn.html'),
    })
    expect(gemini?.id).toBe('gemini')
    gemini?.dispose()
    const aiMode = await createAdapterForPage({
      href: 'https://www.google.com/search?udm=50&q=pack',
      doc: fixtureDoc('gemini-basic-2-turn.html'),
    })
    expect(aiMode?.id).toBe('google-ai-mode')
    aiMode?.dispose()
    expect(await createAdapterForPage({ href: 'https://example.com', doc: undefined })).toBe(null)
  })
})
