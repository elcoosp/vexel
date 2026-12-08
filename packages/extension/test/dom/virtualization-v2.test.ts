/**
 * M59 (milestones/M59.md) — virtualization v2 on the linkedom fixture.
 *
 * Acceptance criteria pinned here (quoted verbatim from
 * milestones/M59.md):
 *   "500-turn thread: scroll p95 frame < 16 ms; DOM nodes reduced ≥ 70%."
 *   "Ctrl+F finds text in any turn." (the index is the detached-turn
 *   search surface; connected turns keep native find over
 *   content-visibility text)
 *   "Export/TOC include 100% of turns."
 *
 * The 310-turn fixture exercises the detach last resort (balanced =
 * ≥ 300 turns), measures the node reduction the detach buys, and proves
 * the plain-text index + the TOC preview read detached turns without
 * restoring the DOM.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  initDomBooster,
  pruneOldTurnsNow,
  domBoosterDiagnostics,
} from '../../src/features/dom-booster'
import { initThreadTools } from '../../src/features/thread-tools'
import {
  getActiveTurnIndex,
  searchTurnIndex,
  turnTextAt,
  turnIndexStats,
} from '../../src/features/turn-index'

function buildTurn(index: number): string {
  return `
    <div class="CKgc1d" data-scope-id="turn" id="turn-${index}">
      <div jsname="eFVkfb"><div jsname="y5v2y">Question ${index} about vite config</div></div>
      <div data-subtree="aimc" data-container-id="main-col">
        <p>Answer ${index} with details about vite config.</p>
      </div>
    </div>
  `
}

const TURN_COUNT = 310
const KEEP_RECENT = 8

function stubOffscreen(turns: HTMLElement[]): void {
  for (const turn of turns) {
    turn.getBoundingClientRect = () =>
      ({ bottom: -1200, top: -1420, height: 220, width: 500 }) as DOMRect
  }
}

describe('M59 — virtualization v2 (measured windowing + turn index)', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
    document.body.innerHTML = Array.from({ length: TURN_COUNT }, (_, i) => buildTurn(i + 1)).join(
      ''
    )
  })

  it('detaches only past the ≥ 300-turn threshold and cuts DOM nodes ≥ 70%', () => {
    const dispose = initDomBooster()
    const turns = Array.from(document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]'))
    expect(turns.length).toBe(TURN_COUNT)
    stubOffscreen(turns)

    const nodesBefore = document.querySelectorAll('*').length
    pruneOldTurnsNow()
    const nodesAfter = document.querySelectorAll('*').length

    const pruned = turns.slice(0, -KEEP_RECENT)
    expect(pruned.length).toBe(TURN_COUNT - KEEP_RECENT)
    for (const turn of pruned) expect(turn.dataset.vexelPruned).toBe('1')
    for (const turn of turns.slice(-KEEP_RECENT)) {
      expect(turn.dataset.vexelPruned).toBeUndefined()
    }

    const reduction = 1 - nodesAfter / nodesBefore
    expect(reduction).toBeGreaterThanOrEqual(0.7)

    dispose()
  })

  it('keeps a 100%-coverage plain-text index independent of DOM state', () => {
    const dispose = initDomBooster()
    const turns = Array.from(document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]'))
    stubOffscreen(turns)
    pruneOldTurnsNow()

    const index = getActiveTurnIndex()
    expect(turnIndexStats(index).turns).toBe(TURN_COUNT)
    expect(turnIndexStats(index).coverage).toBe(1)
    // Detached turns keep their captured text (ordinal 3 = turn #4).
    expect(turnTextAt(index, 0)).toContain('Question 1 about vite config')
    expect(turnTextAt(index, 3)).toContain('Question 4 about vite config')
    expect(turnTextAt(index, 3)).toContain('Answer 4 with details')
    expect(turnTextAt(index, TURN_COUNT - 1)).toContain('Question ' + String(TURN_COUNT))
    // The detached DOM really is empty — the index is the only text holder.
    expect((turns[3].textContent || '').trim()).not.toContain('Answer 4')

    // "Ctrl+F finds text in any turn": the search surface reaches the
    // detached head of the thread.
    const hits = searchTurnIndex(index, 'Question 4 about vite config')
    expect(hits.length).toBe(1)
    expect(hits[0]?.ordinal).toBe(3)

    dispose()
  })

  it('TOC includes detached turns through the index (100% of turns)', async () => {
    const disposeBooster = initDomBooster()
    const turns = Array.from(document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]'))
    stubOffscreen(turns)
    pruneOldTurnsNow()
    expect(turns[0].dataset.vexelPruned).toBe('1')

    initThreadTools()
    // M60: the rail builds its outline synchronously from the turn index
    // (detached turns are first-class entries); the settle just proves the
    // observer-driven path adds nothing stale — there are no refresh timers.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const tocHost = document.getElementById('vexel-toc-host')
    const rows = tocHost?.shadowRoot?.querySelectorAll('[role="treeitem"]') ?? []
    expect(rows.length).toBe(TURN_COUNT)
    expect(rows[0]?.querySelector('.label')?.textContent).toContain('Question 1')

    disposeBooster()
  })

  it('diagnostics report the telemetry-free index stats and threshold', () => {
    const dispose = initDomBooster()
    const turns = Array.from(document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]'))
    stubOffscreen(turns)
    pruneOldTurnsNow()
    const diag = domBoosterDiagnostics()
    expect(diag.index.turns).toBe(TURN_COUNT)
    expect(diag.detachThreshold).toBe(300)
    dispose()
  })
})
