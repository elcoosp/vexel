/**
 * M158 (milestones/M158.md) — the Claude adapter.
 *
 * ROADMAP.md §14 pins the milestone:
 *   "| [M158](milestones/M158.md) | Adapter: Claude | SITE | L |
 *    [M155] | v3.0.0 | 2030 Q1 |"
 * Acceptance criteria pinned here (quoted verbatim from milestones/M158.md):
 *   - "Conformance suite green." → the claude adapter runs the whole M155
 *     rule set over the claude fixture corpus (packages/testkit/fixtures)
 *     with the verdict green, the honest capability inference and the
 *     ≥ 0.9 health band.
 *   - "Matrix published." → the docs/adapters.md matrix row is pinned
 *     against buildAdapterFeatureMatrix (docs-match-code).
 * Scope pinned here (quoted verbatim):
 *   - "Fixtures/canary." → the claude fixtures carry sidecars whose
 *     `adapter` field dispatches the canary corpus sweep to the claude
 *     adapter (M8 contract, multi-adapter — ADR 0055).
 *   - "Adapter implementation." → every v1 seam implemented (composer,
 *     submitButton, turns, codeCards, attachments, the M9 state machine,
 *     the M49 ResponseModel), so the capability flags infer honestly.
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
import { createClaudeAdapter, detectClaudeFromUrl } from '../../src/adapters/claude/index.ts'
import { createAdapterForPage, detectAdapterFromUrl } from '../../src/adapters/registry.ts'
import { createGeminiAdapter } from '../../src/adapters/gemini/index.ts'
import { createChatGptAdapter } from '../../src/adapters/chatgpt/index.ts'
import { createGoogleAiModeAdapter } from '../../src/adapters/google-ai-mode/index.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

const CLAUDE_FIXTURES = [
  'claude-basic-2-turn.html',
  'claude-streaming-turn.html',
  'claude-code-answer.html',
]

function fixtureDoc(name: string): Document {
  return parseHTML(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')).document
}

// ---------------------------------------------------------------------------
// AC — "Conformance suite green."
// ---------------------------------------------------------------------------

describe('M158 — the claude adapter passes the conformance suite', () => {
  for (const file of CLAUDE_FIXTURES) {
    it(`conformance verdict green over ${file}`, () => {
      const doc = fixtureDoc(file)
      const raw = createClaudeAdapter({ doc })
      expect(raw.id).toBe('claude')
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
      expect(health.adapter).toBe('claude')
      raw.dispose()
    })
  }

  it('infers the capability flags honestly from the v1 contract', () => {
    const raw = createClaudeAdapter({ doc: fixtureDoc('claude-basic-2-turn.html') })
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
// Scope — "Adapter implementation."
// ---------------------------------------------------------------------------

describe('M158 — claude adapter behavior over the fixture corpus', () => {
  it('detects claude pages by URL and structurally', () => {
    expect(detectClaudeFromUrl('https://claude.ai/')).toBe(true)
    expect(detectClaudeFromUrl('https://claude.ai/chat/abc123')).toBe(true)
    expect(detectClaudeFromUrl('https://chatgpt.com/')).toBe(false)
    expect(detectClaudeFromUrl('https://claude.example.com/chat')).toBe(false)
    expect(detectClaudeFromUrl('')).toBe(false)

    const doc = fixtureDoc('claude-basic-2-turn.html')
    const adapter = createClaudeAdapter({ doc })
    // Structural probe (fixtures carry no URL context).
    expect(adapter.detect()).toBe(true)
    const empty = parseHTML('<!doctype html><html><body><p>plain page</p></body></html>').document
    expect(createClaudeAdapter({ doc: empty }).detect()).toBe(false)
  })

  it('resolves turns oldest first with user/answer handles and completion', () => {
    const doc = fixtureDoc('claude-basic-2-turn.html')
    const adapter = createClaudeAdapter({ doc })
    const turns = adapter.turns()
    expect(turns.length).toBe(2)
    expect(turns[0]?.user?.textContent).toContain('quicksort in Python')
    expect(turns[0]?.answer?.textContent).toContain('quicksort implementation')
    expect(turns[1]?.user?.textContent).toContain('iterative')
    expect(turns.every((turn) => turn.complete)).toBe(true)
    // The quiesced state machine reads complete for every finished turn.
    expect(turns.map((turn) => adapter.turnState(turn))).toEqual(['complete', 'complete'])
    expect(adapter.health().adapter).toBe('claude')
    adapter.dispose()
  })

  it('classifies an in-flight last turn as streaming (stop-button corroboration)', () => {
    const doc = fixtureDoc('claude-streaming-turn.html')
    const adapter = createClaudeAdapter({ doc })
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
    const doc = fixtureDoc('claude-code-answer.html')
    const adapter = createClaudeAdapter({ doc })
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
    expect(model.adapter).toBe('claude')
    expect(model.turns.length).toBe(1)
    expect(model.turns[0]?.blocks.filter((block) => block.kind === 'code').length).toBe(3)
    expect(model.coverage.codeBlocks).toBe(3)
    adapter.dispose()
  })

  it('lists composer attachments through the composer form scope', () => {
    const doc = parseHTML(
      `<!doctype html><html><body><main><form>
        <div class="ProseMirror" contenteditable="true"></div>
        <div role="listitem" title="notes.txt"><button></button></div>
        <input type="file" />
      </form></main></body></html>`
    ).document
    const adapter = createClaudeAdapter({ doc })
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

describe('M158 — the registry dispatches claude.ai to the claude adapter', () => {
  it('maps hosts to adapter ids', () => {
    expect(detectAdapterFromUrl('https://claude.ai/')).toBe('claude')
    expect(detectAdapterFromUrl('https://claude.ai/chat/abc123')).toBe('claude')
    expect(detectAdapterFromUrl('https://chatgpt.com/')).toBe('chatgpt')
    expect(detectAdapterFromUrl('https://gemini.google.com/app')).toBe('gemini')
    expect(detectAdapterFromUrl('https://example.com/chat')).toBe(null)
  })

  it('constructs the right adapter per host', async () => {
    // M158/M159: the lazy-chunk adapters make the dispatch answer
    // `SiteAdapter | Promise<SiteAdapter>`; await normalizes both.
    const claude = await createAdapterForPage({
      href: 'https://claude.ai/chat/abc123',
      doc: fixtureDoc('claude-basic-2-turn.html'),
    })
    expect(claude?.id).toBe('claude')
    claude?.dispose()
  })
})

// ---------------------------------------------------------------------------
// AC — "Matrix published." (docs-match-code, M155 generator)
// ---------------------------------------------------------------------------

describe('M158 — the claude adapter joins the generated feature matrix', () => {
  it('renders one row per adapter including claude, pinned against the docs', () => {
    const doc = fixtureDoc('claude-basic-2-turn.html')
    const rows = buildAdapterFeatureMatrix([
      toV2(createGoogleAiModeAdapter({ doc })),
      toV2(createGeminiAdapter({ doc })),
      toV2(createChatGptAdapter({ doc })),
      toV2(createClaudeAdapter({ doc })),
    ])
    expect(rows.map((row) => row.id)).toEqual(['google-ai-mode', 'gemini', 'chatgpt', 'claude'])
    const claudeRow = rows[3]
    expect(claudeRow?.capabilities).toEqual({
      composer: true,
      attachments: true,
      streaming: true,
      'code-model': true,
      history: false,
    })

    const docsPath = path.resolve(import.meta.dirname, '../../../..', 'docs/adapters.md')
    const docs = readFileSync(docsPath, 'utf8')
    // The claude matrix row exists in the committed docs (byte-wise).
    expect(docs).toContain('| `claude` | yes | yes | yes | yes | no |')
  })
})
