/**
 * M0.3 (milestones/M0.md, BUG-09) — pruned turns must survive export/TOC.
 *
 * M0.md BUG-09 pins:
 *   "Pruned turns keep only a comment node. `extractTurns()` looks for the
 *   user/answer elements **inside** each turn, so **TOC, "Copy clean thread"
 *   and Markdown export silently omit pruned turns** on any thread >12 turns."
 *   → "Restore pruned turns before extraction, or keep a text index of pruned
 *   turns. Test: 30-turn fixture exports 30 turns."
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { initDomBooster, pruneOldTurnsNow } from '../../src/features/dom-booster'
import { copyCleanThread } from '../../src/features/thread-tools'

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

describe('M0.3 BUG-09 — export restores pruned turns and re-prunes afterwards', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
    document.body.innerHTML = Array.from({ length: 14 }, (_, i) => buildTurn(i + 1)).join('')
  })

  it('exports all turns even after True DOM Pruning detached the old ones', async () => {
    const dispose = initDomBooster()
    const turns = Array.from(document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]'))
    expect(turns.length).toBe(14)
    for (const turn of turns) {
      turn.getBoundingClientRect = () =>
        ({ bottom: -1200, top: -1420, height: 220, width: 500 }) as DOMRect
    }

    pruneOldTurnsNow()
    const pruned = turns.slice(0, -8)
    for (const turn of pruned) {
      expect(turn.dataset.vexelPruned).toBe('1')
      expect((turn.textContent || '').trim()).toBe('')
    }

    let captured = ''
    // Node's global navigator has no clipboard — install one.
    ;(
      globalThis as unknown as {
        navigator: { clipboard: { writeText: (t: string) => Promise<void> } }
      }
    ).navigator.clipboard = {
      writeText: async (t) => {
        captured = t
      },
    }
    const ok = await copyCleanThread(() => {})
    expect(ok).toBe(true)

    // 14 turns × (user + assistant) = 28 blocks — pruned ones included.
    expect(captured).toContain('> 28 blocks exported via Vexel')
    expect(captured).toContain('Question 1 about vite config')
    expect(captured).toContain('Answer 1 with details')
    expect(captured).toContain('Question 6 about vite config')

    // Extraction re-prunes: the export path leaves the page as it found it.
    for (const turn of pruned) {
      expect(turn.dataset.vexelPruned).toBe('1')
      expect((turn.textContent || '').trim()).toBe('')
    }
    expect((turns[13].textContent || '').trim()).toContain('Question 14')
    dispose()
  })

  it('pruning stays a no-op for short threads', () => {
    document.body.innerHTML = buildTurn(1) + buildTurn(2)
    const dispose = initDomBooster()
    for (const turn of Array.from(
      document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]')
    )) {
      turn.getBoundingClientRect = () =>
        ({ bottom: -1200, top: -1420, height: 220, width: 500 }) as DOMRect
    }
    pruneOldTurnsNow()
    for (const turn of Array.from(
      document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]')
    )) {
      expect(turn.dataset.vexelPruned).toBeUndefined()
    }
    dispose()
  })
})

describe('M0.3 BUG-09 budget — 30-turn export stays fast with pruning active', () => {
  it('extracts 30 turns (60 blocks) in under 25 ms p95', async () => {
    const dispose = initDomBooster()
    document.body.innerHTML = Array.from({ length: 30 }, (_, i) => buildTurn(i + 1)).join('')
    const turns = Array.from(document.querySelectorAll<HTMLElement>('[data-scope-id="turn"]'))
    for (const turn of turns) {
      turn.getBoundingClientRect = () =>
        ({ bottom: -1200, top: -1420, height: 220, width: 500 }) as DOMRect
    }
    pruneOldTurnsNow()

    let captured = ''
    // Node's global navigator has no clipboard — install one.
    ;(
      globalThis as unknown as {
        navigator: { clipboard: { writeText: (t: string) => Promise<void> } }
      }
    ).navigator.clipboard = {
      writeText: async (t) => {
        captured = t
      },
    }
    const samples: number[] = []
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now()
      await copyCleanThread(() => {})
      samples.push(performance.now() - t0)
    }
    samples.sort((a, b) => a - b)
    const p95 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))]
    // M25: the coverage gate instruments every branch — the tolerance scales
    // with that overhead; the uninstrumented budget stays 25 ms p95.
    expect(p95).toBeLessThan(process.env['VITEST_COVERAGE'] ? 80 : 25)
    expect(captured).toContain('> 60 blocks exported via Vexel')
    dispose()
  })
})
