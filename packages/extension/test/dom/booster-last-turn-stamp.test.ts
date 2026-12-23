/**
 * M59 (milestones/M59.md, virtualization v2) — the last-turn exemption flag
 * must actually be stamped.
 *
 * The virtualization CSS (dom-booster.ts) exempts the last turn from
 * `content-visibility` through the selector-table anchors:
 *   selectors.ts:54  turnLast: '[data-scope-id="turn"][data-last-turn="true"]'
 *   selectors.ts:59  turnLastFlag: '[data-last-turn="true"]'
 * The `:nth-last-of-type(-n+3)` clause alone misses the real last turn once
 * Vexel's own UI hosts trail the turns as same-tag siblings, so the flag the
 * selector table declares must be stamped by the feature itself — on the
 * boot index, on every streamed-in render-complete and after each prune
 * pass — and un-stamped on dispose (M6 feature-owned DOM state).
 *
 * Reproducing test first (M59 protocol: "Bug fixes always start from a
 * reproducing test"): it fails against the pre-stamp booster, where the
 * declared `turnLast` anchor resolved nothing and the last turn stayed
 * virtualized behind its trailing Vexel-UI siblings.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { initDomBooster, pruneOldTurnsNow } from '../../src/features/dom-booster'

const FLAG = 'data-last-turn'

const lastFlaggedTurn = (): HTMLElement | null => document.querySelector(`[${FLAG}="true"]`)

describe('M59 — the last-turn exemption flag is Vexel-stamped, not assumed', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
    // Five turns trailed by Vexel's own UI hosts as same-tag siblings: the
    // `:nth-last-of-type(-n+3)` CSS clause cannot reach the real last turn
    // from here — only the stamped flag can.
    document.body.innerHTML = `
      <div data-scope-id="turn"><div jsname="eFVkfb">Turn 1</div></div>
      <div data-scope-id="turn"><div jsname="eFVkfb">Turn 2</div></div>
      <div data-scope-id="turn"><div jsname="eFVkfb">Turn 3</div></div>
      <div data-scope-id="turn"><div jsname="eFVkfb">Turn 4</div></div>
      <div data-scope-id="turn" id="real-last"><div jsname="eFVkfb">Turn 5</div></div>
      <div data-vexel-ui="true" id="vexel-trailing-1"><span>palette host</span></div>
      <div data-vexel-ui="true" id="vexel-trailing-2"><span>toast host</span></div>
    `
  })

  it('stamps the real last turn at boot even with trailing Vexel UI siblings', () => {
    const dispose = initDomBooster()
    const flagged = lastFlaggedTurn()
    expect(flagged).not.toBeNull()
    expect(flagged?.id).toBe('real-last')
    // Exactly one stamped turn — the flag is an exemption marker, not a
    // decoration every turn may carry.
    expect(document.querySelectorAll(`[${FLAG}="true"]`).length).toBe(1)
    dispose()
  })

  it('moves the flag when a new turn streams in (render-complete)', () => {
    const dispose = initDomBooster()
    expect(lastFlaggedTurn()?.id).toBe('real-last')

    const streamedIn = document.createElement('div')
    streamedIn.setAttribute('data-scope-id', 'turn')
    streamedIn.setAttribute('id', 'streamed-last')
    streamedIn.innerHTML = '<div jsname="eFVkfb">Turn 6</div>'
    document.body.insertBefore(streamedIn, document.getElementById('vexel-trailing-1'))
    document.dispatchEvent(new Event('aimRenderComplete'))

    expect(lastFlaggedTurn()?.id).toBe('streamed-last')
    expect(document.querySelectorAll(`[${FLAG}="true"]`).length).toBe(1)
    dispose()
  })

  it('re-stamps after a prune pass shrinks the visible tail', () => {
    const dispose = initDomBooster()
    expect(lastFlaggedTurn()?.id).toBe('real-last')

    // The prune pass re-indexes the live thread through the same seam the
    // export/TOC path drives on demand (BUG-09 re-prune): when the flagged
    // last turn leaves the DOM, the flag must move to the new last turn,
    // never stay behind on the removed node.
    document.getElementById('real-last')?.remove()
    expect(() => pruneOldTurnsNow()).not.toThrow()
    const flagged = lastFlaggedTurn()
    expect(flagged).not.toBeNull()
    // The fixture's remaining last turn is Turn 4 — flagged by position, so
    // give the assertion a stable handle.
    const remainingTurns = Array.from(document.querySelectorAll('[data-scope-id="turn"]'))
    expect(flagged).toBe(remainingTurns[remainingTurns.length - 1])
    dispose()
  })

  it('un-stamps on dispose — the flag is feature-owned DOM state (M6)', () => {
    const dispose = initDomBooster()
    expect(lastFlaggedTurn()).not.toBeNull()
    dispose()
    expect(document.querySelectorAll(`[${FLAG}="true"]`).length).toBe(0)
  })

  it('does not re-stamp after dispose — the deferred prune timer is disposed (M6)', async () => {
    const dispose = initDomBooster()
    expect(lastFlaggedTurn()?.id).toBe('real-last')
    // A render-complete racing the teardown schedules the 400 ms deferred
    // prune pass; dispose must clear it — a post-dispose re-index would
    // re-stamp the flag on feature-owned DOM state that no feature owns.
    document.dispatchEvent(new Event('aimRenderComplete'))
    dispose()
    await new Promise((r) => setTimeout(r, 450))
    expect(document.querySelectorAll(`[${FLAG}="true"]`).length).toBe(0)
  })
})
