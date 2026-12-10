/**
 * M159 (milestones/M159.md) — the Perplexity adapter.
 *
 * ROADMAP.md §14 pins the milestone:
 *   "| [M159](milestones/M159.md) | Adapter: Perplexity | SITE | M |
 *    [M155] | v3.0.0 | 2030 Q1 |"
 * Acceptance criteria pinned here (quoted verbatim from milestones/M159.md):
 *   - "Conformance suite green." → the perplexity adapter runs the whole
 *     M155 rule set over the perplexity fixture corpus
 *     (packages/testkit/fixtures) with the verdict green, the honest
 *     capability inference and the ≥ 0.9 health band.
 *   - "Citation panel works." → the adapter's M49 ResponseModel surfaces
 *     Perplexity's citation DOM as ordered citation blocks (text + href)
 *     — the exact payload the M121 citations panel consumes — pinned here
 *     over the citations fixture.
 * Scope pinned here (quoted verbatim):
 *   - "Fixtures/canary." → the perplexity fixtures carry sidecars whose
 *     `adapter` field dispatches the canary corpus sweep to the
 *     perplexity adapter (M8 contract, multi-adapter — ADR 0055).
 *   - "Adapter with citation blocks." → every v1 seam implemented
 *     (composer, submitButton, turns, codeCards, attachments, the M9
 *     state machine, the M49 ResponseModel with the citation walk), so
 *     the capability flags infer honestly.
 *   - "ToS review." → tracked in the PR body as an external human gate;
 *     this suite pins the code-verifiable criteria.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import { conformanceVerdict, runConformance } from '../../src/adapters/v2/conformance.ts'
import { standardHealth, toV2 } from '../../src/adapters/v2/contract.ts'
import { buildAdapterFeatureMatrix } from '../../src/adapters/v2/matrix.ts'
import {
  createPerplexityAdapter,
  detectPerplexityFromUrl,
} from '../../src/adapters/perplexity/index.ts'
import { createAdapterForPage, detectAdapterFromUrl } from '../../src/adapters/registry.ts'
import { createGeminiAdapter } from '../../src/adapters/gemini/index.ts'
import { createChatGptAdapter } from '../../src/adapters/chatgpt/index.ts'
import { createClaudeAdapter } from '../../src/adapters/claude/index.ts'
import { createGoogleAiModeAdapter } from '../../src/adapters/google-ai-mode/index.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

const PERPLEXITY_FIXTURES = [
  'perplexity-basic-2-turn.html',
  'perplexity-streaming-turn.html',
  'perplexity-citations-answer.html',
]

function fixtureDoc(name: string): Document {
  return parseHTML(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')).document
}

// ---------------------------------------------------------------------------
// AC — "Conformance suite green."
// ---------------------------------------------------------------------------

describe('M159 — the perplexity adapter passes the conformance suite', () => {
  for (const file of PERPLEXITY_FIXTURES) {
    it(`conformance verdict green over ${file}`, () => {
      const doc = fixtureDoc(file)
      const raw = createPerplexityAdapter({ doc })
      expect(raw.id).toBe('perplexity')
      // Prime the anchor ledger (the M7 "queries run so far" contract)
      // before the suite reads it, exactly like the other site suites.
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
      expect(health.adapter).toBe('perplexity')
      raw.dispose()
    })
  }

  it('infers the capability flags honestly from the v1 contract', () => {
    const raw = createPerplexityAdapter({ doc: fixtureDoc('perplexity-basic-2-turn.html') })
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
// Scope — "Adapter with citation blocks."
// ---------------------------------------------------------------------------

describe('M159 — perplexity adapter behavior over the fixture corpus', () => {
  it('detects perplexity pages by URL and structurally', () => {
    expect(detectPerplexityFromUrl('https://perplexity.ai/')).toBe(true)
    expect(detectPerplexityFromUrl('https://perplexity.ai/search?q=vite')).toBe(true)
    expect(detectPerplexityFromUrl('https://claude.ai/')).toBe(false)
    expect(detectPerplexityFromUrl('https://perplexity.example.com/search')).toBe(false)
    expect(detectPerplexityFromUrl('')).toBe(false)

    const doc = fixtureDoc('perplexity-basic-2-turn.html')
    const adapter = createPerplexityAdapter({ doc })
    // Structural probe (fixtures carry no URL context).
    expect(adapter.detect()).toBe(true)
    const empty = parseHTML('<!doctype html><html><body><p>plain page</p></body></html>').document
    expect(createPerplexityAdapter({ doc: empty }).detect()).toBe(false)
  })

  it('resolves turns oldest first with user/answer handles and completion', () => {
    const doc = fixtureDoc('perplexity-basic-2-turn.html')
    const adapter = createPerplexityAdapter({ doc })
    const turns = adapter.turns()
    expect(turns.length).toBe(2)
    expect(turns[0]?.user?.textContent).toContain('Compare Bun and Node')
    expect(turns[0]?.answer?.textContent).toContain('startup times differ')
    expect(turns[1]?.user?.textContent).toContain('types')
    expect(turns.every((turn) => turn.complete)).toBe(true)
    // The quiesced state machine reads complete for every finished turn.
    expect(turns.map((turn) => adapter.turnState(turn))).toEqual(['complete', 'complete'])
    expect(adapter.health().adapter).toBe('perplexity')
    adapter.dispose()
  })

  it('classifies an in-flight last turn as streaming (stop-button corroboration)', () => {
    const doc = fixtureDoc('perplexity-streaming-turn.html')
    const adapter = createPerplexityAdapter({ doc })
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
    const doc = fixtureDoc('perplexity-citations-answer.html')
    const adapter = createPerplexityAdapter({ doc })
    const composer = adapter.composer()
    expect(composer.confidence).toBe('primary')
    expect(composer.value?.getAttribute('contenteditable')).toBe('true')
    const submit = adapter.submitButton()
    expect(submit.confidence).toBe('primary')
    const cards = adapter.codeCards()
    expect(cards.length).toBe(1)
    expect(cards.map((card) => card.lang)).toEqual(['python'])
    expect(cards.every((card) => card.pre !== null && card.code !== null)).toBe(true)
    const model = adapter.responseModel()
    expect(model.adapter).toBe('perplexity')
    expect(model.turns.length).toBe(1)
    expect(model.turns[0]?.blocks.filter((block) => block.kind === 'code').length).toBe(1)
    expect(model.coverage.codeBlocks).toBe(1)
    adapter.dispose()
  })
})

// ---------------------------------------------------------------------------
// AC — "Citation panel works." (the M121 panel consumes these blocks)
// ---------------------------------------------------------------------------

describe('M159 — perplexity citations flow through the response model', () => {
  it('surfaces the answer citation list as ordered citation blocks with hrefs', () => {
    const doc = fixtureDoc('perplexity-citations-answer.html')
    const adapter = createPerplexityAdapter({ doc })
    const model = adapter.responseModel()
    const citations = model.turns[0]?.blocks.filter((block) => block.kind === 'citation') ?? []
    expect(citations.length).toBe(4)
    // Ordered, text+href paired — the payload the M121 citations panel
    // renders (dedupe/groups ride there, not in the adapter).
    expect(citations.map((block) => block.text)).toEqual([
      'Perplexity docs',
      'Vite guide',
      'Node releases',
      'Bun benchmarks',
    ])
    expect(citations.map((block) => block.href)).toEqual([
      '/source/perplexity-docs',
      '/source/vite-guide',
      '/source/node-releases',
      '/source/bun-benchmarks',
    ])
    // Every citation is honestly `reconstructed` (no page-side payload).
    expect(citations.every((block) => block.provenance === 'reconstructed')).toBe(true)
    adapter.dispose()
  })

  it('keeps plain lists as list blocks (citation rule needs links)', () => {
    const doc = parseHTML(
      `<!doctype html><html><body><div data-testid="thread-item">
        <div data-testid="thread-item-answer"><div role="list">
          <div role="listitem">plain bullet one</div>
          <div role="listitem">plain bullet two</div>
        </div></div>
      </div></body></html>`
    ).document
    const adapter = createPerplexityAdapter({ doc })
    const model = adapter.responseModel()
    const kinds = model.turns[0]?.blocks.map((block) => block.kind) ?? []
    expect(kinds).toEqual(['list'])
    adapter.dispose()
  })
})

// ---------------------------------------------------------------------------
// Scope — the registry entry (the M156/ADR 0055 dispatch table).
// ---------------------------------------------------------------------------

describe('M159 — the registry dispatches perplexity.ai to the perplexity adapter', () => {
  it('maps hosts to adapter ids', () => {
    expect(detectAdapterFromUrl('https://perplexity.ai/')).toBe('perplexity')
    expect(detectAdapterFromUrl('https://perplexity.ai/search?q=vite')).toBe('perplexity')
    expect(detectAdapterFromUrl('https://claude.ai/')).toBe('claude')
    expect(detectAdapterFromUrl('https://chatgpt.com/')).toBe('chatgpt')
    expect(detectAdapterFromUrl('https://example.com/chat')).toBe(null)
  })

  it('constructs the right adapter per host', async () => {
    // M158/M159: the lazy-chunk adapters make the dispatch answer
    // `SiteAdapter | Promise<SiteAdapter>`; await normalizes both.
    const perplexity = await createAdapterForPage({
      href: 'https://perplexity.ai/search?q=vite',
      doc: fixtureDoc('perplexity-basic-2-turn.html'),
    })
    expect(perplexity?.id).toBe('perplexity')
    perplexity?.dispose()
  })
})

// ---------------------------------------------------------------------------
// Scope — the generated feature matrix (docs-match-code, M155 generator).
// ---------------------------------------------------------------------------

describe('M159 — the perplexity adapter joins the generated feature matrix', () => {
  it('renders one row per adapter including perplexity, pinned against the docs', () => {
    const doc = fixtureDoc('perplexity-basic-2-turn.html')
    const rows = buildAdapterFeatureMatrix([
      toV2(createGoogleAiModeAdapter({ doc })),
      toV2(createGeminiAdapter({ doc })),
      toV2(createChatGptAdapter({ doc })),
      toV2(createClaudeAdapter({ doc })),
      toV2(createPerplexityAdapter({ doc })),
    ])
    expect(rows.map((row) => row.id)).toEqual([
      'google-ai-mode',
      'gemini',
      'chatgpt',
      'claude',
      'perplexity',
    ])
    const perplexityRow = rows[4]
    expect(perplexityRow?.capabilities).toEqual({
      composer: true,
      attachments: true,
      streaming: true,
      'code-model': true,
      history: false,
    })

    const docsPath = path.resolve(import.meta.dirname, '../../../..', 'docs/adapters.md')
    const docs = readFileSync(docsPath, 'utf8')
    // The perplexity matrix row exists in the committed docs (byte-wise).
    expect(docs).toContain('| `perplexity` | yes | yes | yes | yes | no |')
  })
})
