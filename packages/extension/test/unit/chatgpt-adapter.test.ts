/**
 * M157 (milestones/M157.md) — the ChatGPT adapter.
 *
 * ROADMAP.md §14 pins the milestone:
 *   "| [M157](milestones/M157.md) | Adapter: ChatGPT | SITE | L |
 *    [M155] | v3.0.0 | 2030 Q1 |"
 * Acceptance criteria pinned here (quoted verbatim from milestones/M157.md):
 *   - "Conformance suite green." → the chatgpt adapter runs the whole M155
 *     rule set over the chatgpt fixture corpus (packages/testkit/fixtures)
 *     with the verdict green, the honest capability inference and the
 *     ≥ 0.9 health band.
 *   - "Documented feature matrix." → the docs/adapters.md matrix row is
 *     pinned against buildAdapterFeatureMatrix (docs-match-code).
 * Scope pinned here (quoted verbatim):
 *   - "Fixtures/canary." → the chatgpt fixtures carry sidecars whose
 *     `adapter` field dispatches the canary corpus sweep to the chatgpt
 *     adapter (M8 contract, multi-adapter — ADR 0055).
 *   - "Adapter with composer, attachments, turns, code blocks." → every
 *     v1 seam implemented (composer, submitButton, turns, codeCards,
 *     attachments, the M9 state machine, the M49 ResponseModel), so the
 *     capability flags infer honestly.
 *   - "ToS review sign-off." → tracked in the PR body as an external
 *     human gate; this suite pins the code-verifiable criteria.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import { conformanceVerdict, runConformance } from '../../src/adapters/v2/conformance.ts'
import { standardHealth, toV2 } from '../../src/adapters/v2/contract.ts'
import { createChatGptAdapter, detectChatGptFromUrl } from '../../src/adapters/chatgpt/index.ts'
import { createAdapterForPage, detectAdapterFromUrl } from '../../src/adapters/registry.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

const CHATGPT_FIXTURES = [
  'chatgpt-basic-2-turn.html',
  'chatgpt-streaming-turn.html',
  'chatgpt-code-answer.html',
]

function fixtureDoc(name: string): Document {
  return parseHTML(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')).document
}

// ---------------------------------------------------------------------------
// AC — "Conformance suite green."
// ---------------------------------------------------------------------------

describe('M157 — the chatgpt adapter passes the conformance suite', () => {
  for (const file of CHATGPT_FIXTURES) {
    it(`conformance verdict green over ${file}`, () => {
      const doc = fixtureDoc(file)
      const raw = createChatGptAdapter({ doc })
      expect(raw.id).toBe('chatgpt')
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
      expect(health.adapter).toBe('chatgpt')
      raw.dispose()
    })
  }

  it('infers the capability flags honestly from the v1 contract', () => {
    const raw = createChatGptAdapter({ doc: fixtureDoc('chatgpt-basic-2-turn.html') })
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
// Scope — "Adapter with composer, attachments, turns, code blocks."
// ---------------------------------------------------------------------------

describe('M157 — chatgpt adapter behavior over the fixture corpus', () => {
  it('detects chatgpt pages by URL and structurally', () => {
    expect(detectChatGptFromUrl('https://chatgpt.com/')).toBe(true)
    expect(detectChatGptFromUrl('https://chatgpt.com/c/abc123')).toBe(true)
    expect(detectChatGptFromUrl('https://chat.openai.com/')).toBe(true)
    expect(detectChatGptFromUrl('https://gemini.google.com/app')).toBe(false)
    expect(detectChatGptFromUrl('https://chatgpt.example.com/')).toBe(false)
    expect(detectChatGptFromUrl('')).toBe(false)

    const doc = fixtureDoc('chatgpt-basic-2-turn.html')
    const adapter = createChatGptAdapter({ doc })
    // Structural probe (fixtures carry no URL context).
    expect(adapter.detect()).toBe(true)
    const empty = parseHTML('<!doctype html><html><body><p>plain page</p></body></html>').document
    expect(createChatGptAdapter({ doc: empty }).detect()).toBe(false)
  })

  it('resolves turns oldest first with user/answer handles and completion', () => {
    const doc = fixtureDoc('chatgpt-basic-2-turn.html')
    const adapter = createChatGptAdapter({ doc })
    const turns = adapter.turns()
    expect(turns.length).toBe(2)
    expect(turns[0]?.user?.textContent).toContain('quicksort in Python')
    expect(turns[0]?.answer?.textContent).toContain('quicksort implementation')
    expect(turns[1]?.user?.textContent).toContain('iterative')
    expect(turns.every((turn) => turn.complete)).toBe(true)
    // The quiesced state machine reads complete for every finished turn.
    expect(turns.map((turn) => adapter.turnState(turn))).toEqual(['complete', 'complete'])
    expect(adapter.health().adapter).toBe('chatgpt')
    adapter.dispose()
  })

  it('classifies an in-flight last turn as streaming (stop-button corroboration)', () => {
    const doc = fixtureDoc('chatgpt-streaming-turn.html')
    const adapter = createChatGptAdapter({ doc })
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
    const doc = fixtureDoc('chatgpt-code-answer.html')
    const adapter = createChatGptAdapter({ doc })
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
    expect(model.adapter).toBe('chatgpt')
    expect(model.turns.length).toBe(1)
    expect(model.turns[0]?.blocks.filter((block) => block.kind === 'code').length).toBe(3)
    expect(model.coverage.codeBlocks).toBe(3)
    adapter.dispose()
  })

  it('lists composer attachments through the composer form scope', () => {
    const doc = parseHTML(
      `<!doctype html><html><body><main><form>
        <div id="prompt-textarea" contenteditable="true"></div>
        <div role="listitem" title="notes.txt"><button></button></div>
        <input type="file" />
      </form></main></body></html>`
    ).document
    const adapter = createChatGptAdapter({ doc })
    const items = adapter.attachments()
    // The chip resolves with its name and the remove affordance; the file
    // input without selected files contributes nothing (one truth: only
    // real files list — the input-backed seam is pinned by the
    // google-ai-mode attachment suite).
    expect(items.length).toBe(1)
    expect(items[0]?.name).toBe('notes.txt')
    expect(items[0]?.removeControl).not.toBeNull()
    expect(items[0]?.file).toBeNull()
    adapter.dispose()
  })
})

// ---------------------------------------------------------------------------
// Scope — the registry entry (the M156/ADR 0055 dispatch table).
// ---------------------------------------------------------------------------

describe('M157 — the registry dispatches chatgpt.com to the chatgpt adapter', () => {
  it('maps hosts to adapter ids', () => {
    expect(detectAdapterFromUrl('https://chatgpt.com/')).toBe('chatgpt')
    expect(detectAdapterFromUrl('https://chatgpt.com/c/abc123')).toBe('chatgpt')
    expect(detectAdapterFromUrl('https://chat.openai.com/')).toBe('chatgpt')
    expect(detectAdapterFromUrl('https://gemini.google.com/app')).toBe('gemini')
    expect(detectAdapterFromUrl('https://example.com/chat')).toBe(null)
  })

  it('constructs the right adapter per host', async () => {
    // M158/M159: the lazy-chunk adapters make the dispatch answer
    // `SiteAdapter | Promise<SiteAdapter>`; await normalizes both.
    const chatgpt = await createAdapterForPage({
      href: 'https://chatgpt.com/c/abc123',
      doc: fixtureDoc('chatgpt-basic-2-turn.html'),
    })
    expect(chatgpt?.id).toBe('chatgpt')
    chatgpt?.dispose()
  })
})
