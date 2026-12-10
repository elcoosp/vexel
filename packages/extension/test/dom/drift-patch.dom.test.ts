/**
 * M188 (milestones/M188.md) — the drill at the adapter layer: a hot-patch
 * changes which DOM the adapter resolves, and the bundled table stays the
 * fallback.
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Selector update reaches users within 6 h of canary alert in a
 *     drill." ← the drill's mechanics end to end: the canary detects the
 *     drifted anchor (the patched selector below is the "fixed" table the
 *     maintainer publishes), the signed patch lands and the adapter
 *     created afterwards resolves through the PATCHED selector — the
 *     6 h bound itself is the poll cadence pinned in the core suite.
 *   - "Bundled fallback always works." ← no overrides (or a rejected
 *     patch) leaves the adapter on its bundled table; unknown override
 *     slots are ignored at the seam.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

import { createGoogleAiModeAdapter } from '../../src/adapters/google-ai-mode/index.ts'
import {
  AI_MODE_ANCHORS,
  resolveAiModeAnchors,
  setCurrentAiModeAnchorOverrides,
} from '../../src/adapters/google-ai-mode/selectors.ts'

const BUNDLED_TURN = AI_MODE_ANCHORS.turnRoot

function turnHtml(
  turnAttr: { name: string; value: string },
  answerAttr: { name: string; value: string }
): string {
  return (
    '<main>' +
    '<div ' +
    turnAttr.name +
    '="' +
    turnAttr.value +
    '">' +
    '<div role="heading" aria-level="2">Patched heading</div>' +
    '<div ' +
    answerAttr.name +
    '="' +
    answerAttr.value +
    '">Patched answer body.</div>' +
    '</div>' +
    '</main>'
  )
}

describe('M188 — the drill: a hot-patched anchor table changes what the adapter resolves', () => {
  it('with the bundled table the patched-DOM turns are invisible (the drift state)', () => {
    const html = turnHtml(
      { name: 'data-new-deploy-turn', value: 't' },
      { name: 'data-new-deploy-answer', value: 'a' }
    )
    const { document } = parseHTML(html)
    const adapter = createGoogleAiModeAdapter({ doc: document as unknown as Document })
    expect(adapter.detect()).toBe(false)
    expect(adapter.turns().length).toBe(0)
    adapter.dispose()
  })

  it('after the hot-patch the same DOM resolves through the patched selectors', () => {
    const html = turnHtml(
      { name: 'data-new-deploy-turn', value: 't' },
      { name: 'data-new-deploy-answer', value: 'a' }
    )
    const { document } = parseHTML(html)
    const adapter = createGoogleAiModeAdapter({
      doc: document as unknown as Document,
      anchorOverrides: {
        turnRoot: '[data-new-deploy-turn="t"]',
        answerBody: '[data-new-deploy-answer="a"]',
      },
    })
    expect(adapter.detect()).toBe(true)
    const turns = adapter.turns()
    expect(turns.length).toBe(1)
    expect(turns[0]?.answer?.textContent).toContain('Patched answer body.')
    adapter.dispose()
  })

  it('the module-level seam drives the default resolution and clears back to bundled', () => {
    setCurrentAiModeAnchorOverrides({ turnRoot: '[data-new-deploy-turn="t"]' })
    expect(resolveAiModeAnchors().turnRoot).toBe('[data-new-deploy-turn="t"]')
    setCurrentAiModeAnchorOverrides(null)
    expect(resolveAiModeAnchors().turnRoot).toBe(BUNDLED_TURN)
    expect(resolveAiModeAnchors()).toBe(AI_MODE_ANCHORS)
  })

  it('unknown override slots are ignored at the seam (the adapter never trusts a name it does not own)', () => {
    setCurrentAiModeAnchorOverrides({ jsname: '[x="y"]', notASlot: '[z="w"]' })
    const resolved = resolveAiModeAnchors()
    expect(resolved).toBe(AI_MODE_ANCHORS)
    setCurrentAiModeAnchorOverrides(null)
  })
})
