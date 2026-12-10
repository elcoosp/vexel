/**
 * M160 (milestones/M160.md) — the Copilot adapter.
 *
 * ROADMAP.md §14 pins the milestone:
 *   "| [M160](milestones/M160.md) | Adapters: Copilot, Mistral, DeepSeek,
 *    Grok and a generic heuristic fallback | SITE | L | [M155] | v3.0.0 |
 *    2030 Q1 |"
 * Acceptance criteria pinned here (quoted verbatim from milestones/M160.md):
 *   - "Each adapter passes its subset of conformance." → the copilot
 *     adapter runs the whole M155 rule set over the generated copilot
 *     fixture corpus (packages/testkit/fixtures) with the verdict green
 *     and the ≥ 0.9 health band.
 *   - "New origins require explicit permission." → the copilot host is
 *     NOT dispatchable without the origin ledger grant: the registry
 *     dispatch itself answers copilot for its host, but the loader gate
 *     and the M160 site-access ledger decide whether the module ever
 *     boots there (pinned in site-access.test.ts and
 *     loader-activation.test.ts).
 * Scope pinned here (quoted verbatim):
 *   - "Adapters for 4 additional sites with minimal feature sets." → the
 *     composer + turns + code-card seams only; the optional M41/M49 seams
 *     stay absent so the capability flags infer honestly (attachments no,
 *     code model no, history no — the minimal set the task asks for).
 *   - "ToS reviews." → tracked in the PR body as an external human gate;
 *     this suite pins the code-verifiable criteria.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import { conformanceVerdict, runConformance } from '../../src/adapters/v2/conformance.ts'
import { standardHealth, toV2 } from '../../src/adapters/v2/contract.ts'
import { createCopilotAdapter, detectCopilotFromUrl } from '../../src/adapters/copilot/index.ts'
import { createAdapterForPage, detectAdapterFromUrl } from '../../src/adapters/registry.ts'

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../../..', 'packages/testkit/fixtures')

const COPILOT_FIXTURES = ['copilot-basic-2-turn.html', 'copilot-code-answer.html']

function fixtureDoc(name: string): Document {
  return parseHTML(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')).document
}

// ---------------------------------------------------------------------------
// AC — "Each adapter passes its subset of conformance."
// ---------------------------------------------------------------------------

describe('M160 — the copilot adapter passes the conformance suite', () => {
  for (const file of COPILOT_FIXTURES) {
    it(`conformance verdict green over ${file}`, () => {
      const doc = fixtureDoc(file)
      const raw = createCopilotAdapter({ doc })
      expect(raw.id).toBe('copilot')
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
      const projected = standardHealth(toV2(raw), rawHealth)
      expect(projected.band, file).toBe('healthy')
      expect(projected.score, file).toBeGreaterThanOrEqual(0.9)
    })
  }
})

// ---------------------------------------------------------------------------
// The minimal feature set — the M7 contract over the generated corpus
// ---------------------------------------------------------------------------

describe('M160 — copilot adapter contract over the fixture corpus', () => {
  it('detects the copilot host from the URL, exact host only', () => {
    expect(detectCopilotFromUrl('https://copilot.microsoft.com/')).toBe(true)
    expect(detectCopilotFromUrl('https://copilot.microsoft.com/chats/abc')).toBe(true)
    expect(detectCopilotFromUrl('https://copilot.example.com/chats/abc')).toBe(false)
    expect(detectCopilotFromUrl('https://microsoft.com/copilot')).toBe(false)
    expect(detectCopilotFromUrl('')).toBe(false)
    expect(detectCopilotFromUrl('not a url')).toBe(false)
  })

  it('maps the conversation shape: one container per exchange, oldest first', () => {
    const doc = fixtureDoc('copilot-basic-2-turn.html')
    const adapter = createCopilotAdapter({ doc })
    const turns = adapter.turns()
    expect(turns).toHaveLength(2)
    expect(turns[0]?.user?.textContent).toContain('Compare Bun and Node')
    expect(turns[1]?.answer?.textContent).toContain('Bun ships builtin types')
    expect(turns.every((turn) => turn.complete)).toBe(true)
  })

  it('resolves the composer and the structural submit affordance', () => {
    const doc = fixtureDoc('copilot-basic-2-turn.html')
    const adapter = createCopilotAdapter({ doc })
    expect(adapter.composer().value).not.toBeNull()
    expect(adapter.composer().confidence).toBe('primary')
    expect(adapter.submitButton().value).not.toBeNull()
  })

  it('surfaces code cards with the language tag', () => {
    const doc = fixtureDoc('copilot-code-answer.html')
    const adapter = createCopilotAdapter({ doc })
    const cards = adapter.codeCards()
    expect(cards).toHaveLength(1)
    expect(cards[0]?.lang).toBe('python')
  })

  it('degrades to missing on a stripped page (never throws — the M7 rule)', () => {
    const doc = parseHTML('<!doctype html><html><body><p>empty</p></body></html>').document
    const adapter = createCopilotAdapter({ doc })
    expect(adapter.composer().value).toBeNull()
    expect(adapter.composer().confidence).toBe('missing')
    expect(adapter.submitButton().value).toBeNull()
    expect(adapter.turns()).toEqual([])
    expect(adapter.isStreaming()).toBe(false)
    expect(() => adapter.dispose()).not.toThrow()
  })

  it('keeps the minimal capability set honest through the v2 inference', () => {
    const doc = fixtureDoc('copilot-basic-2-turn.html')
    const adapter = createCopilotAdapter({ doc })
    const v2 = toV2(adapter)
    expect(v2.meta.capabilities.composer).toBe(true)
    expect(v2.meta.capabilities.attachments).toBe(false)
    expect(v2.meta.capabilities['code-model']).toBe(false)
    expect(v2.meta.capabilities.history).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// The registry dispatch — the host table (AC: "New origins require explicit
// permission." pins the LOADER/site-access layer; the table itself is the
// canonical dispatch rule the loader mirrors).
// ---------------------------------------------------------------------------

describe('M160 — the registry dispatches the copilot adapter for its host', () => {
  it('dispatches copilot for copilot.microsoft.com, nothing for lookalikes', () => {
    expect(detectAdapterFromUrl('https://copilot.microsoft.com/')).toBe('copilot')
    expect(detectAdapterFromUrl('https://copilot.microsoft.com/chats/abc')).toBe('copilot')
    expect(detectAdapterFromUrl('https://not-copilot.microsoft.com/')).toBeNull()
  })

  it('constructs the copilot adapter through the awaited registry path', async () => {
    const doc = fixtureDoc('copilot-basic-2-turn.html')
    const resolved = await createAdapterForPage({ href: 'https://copilot.microsoft.com/', doc })
    expect(resolved?.id).toBe('copilot')
  })
})
