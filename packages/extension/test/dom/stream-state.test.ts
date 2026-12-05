/**
 * M0.3 (milestones/M0.md, BUG-08) — streaming detection is locale-independent.
 *
 * M0.md BUG-08 pins:
 *   ""Is the answer still streaming?" is detected via
 *   `button[aria-label*="Stop"/"Arrêter"/"Interrompre"]`. In every other
 *   locale this is **always false**, so cards are finalized
 *   (`data-vexel-repaired-final`) mid-stream, and the 900 ms interval scans
 *   during streaming."
 *   → "Locale-independent detector in the adapter (structure/ARIA state,
 *   `data-complete`, MutationObserver quiescence). Test with de/es/ja
 *   fixtures (full M9)."
 *
 * The detector is a MutationObserver-quiescence tracker: the page is
 * "streaming" while it is still mutating; aria-label TEXT is never read.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createStreamStateTracker } from '../../src/features/stream-state'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('M0.3 BUG-08 — stream-state tracker', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('reports streaming while the page is mutating, idle once it quiesces', async () => {
    let now = 1_000
    const tracker = createStreamStateTracker(document, { quiesceMs: 1_500, now: () => now })

    tracker.markActivity()
    expect(tracker.isStreaming()).toBe(true)

    now += 1_000
    expect(tracker.isStreaming()).toBe(true)

    now += 600
    expect(tracker.isStreaming()).toBe(false)
    tracker.dispose()
  })

  it('a Japanese stop button label never influences the detector', async () => {
    let now = 2_000
    document.body.innerHTML = `<button aria-label="生成を停止">Stop-ish</button>`
    const tracker = createStreamStateTracker(document, { quiesceMs: 1_500, now: () => now })

    // No mutation for 2 s in any locale → not streaming (old code returned
    // false here for non-EN/FR locales and finalized cards mid-stream; the
    // detector must agree without reading the label).
    await wait(20)
    now += 2_000
    expect(tracker.isStreaming()).toBe(false)
    tracker.dispose()
  })

  it('DOM mutations mark activity through the observer', async () => {
    let now = 3_000
    const tracker = createStreamStateTracker(document, { quiesceMs: 1_500, now: () => now })
    await wait(20)
    const p = document.createElement('p')
    p.textContent = 'streaming chunk'
    document.body.appendChild(p)
    await wait(20)
    expect(tracker.isStreaming()).toBe(true)
    tracker.dispose()
  })

  it('code-repair no longer reads localized stop-button aria-labels', () => {
    // Guard tests match code, not comments — strip comments first.
    const src = fs
      .readFileSync(path.resolve(import.meta.dirname, '../../src/features/code-repair.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
      .join('\n')
    expect(src).not.toMatch(/aria-label\*=\s*"Stop"/)
    expect(src).not.toMatch(/Arrêter/)
    expect(src).not.toMatch(/Interrompre/)
  })
})

describe('M9 — adaptive quiescence window (250–600 ms)', () => {
  it('stays within the pinned quiesceMs when one is injected (M0.3 contract)', () => {
    let now = 1_000
    const tracker = createStreamStateTracker(document, { quiesceMs: 1_500, now: () => now })
    tracker.markActivity()
    expect(tracker.windowMs()).toBe(1_500)
    now += 1_400
    expect(tracker.isStreaming()).toBe(true)
    now += 200
    expect(tracker.isStreaming()).toBe(false)
    tracker.dispose()
  })

  it('a tight chunk cadence keeps the window at the 250 ms floor', () => {
    let now = 5_000
    const tracker = createStreamStateTracker(document, { now: () => now })
    for (const gap of [80, 90, 80, 100, 90]) {
      now += gap
      tracker.markActivity()
    }
    expect(tracker.windowMs()).toBe(250)
    now += 240
    expect(tracker.isStreaming()).toBe(true)
    now += 20
    expect(tracker.isStreaming()).toBe(false)
    tracker.dispose()
  })

  it('a sparse cadence stretches the window toward the 600 ms ceiling', () => {
    let now = 5_000
    const tracker = createStreamStateTracker(document, { now: () => now })
    for (const gap of [380, 420, 400, 360, 440]) {
      now += gap
      tracker.markActivity()
    }
    // median ≈ 400 ms → 2 × median clamped to the ceiling
    expect(tracker.windowMs()).toBe(600)
    now += 550
    expect(tracker.isStreaming()).toBe(true)
    now += 60
    expect(tracker.isStreaming()).toBe(false)
    tracker.dispose()
  })

  it('before any cadence is learned the window is the conservative ceiling', () => {
    let now = 5_000
    const tracker = createStreamStateTracker(document, { now: () => now })
    tracker.markActivity()
    expect(tracker.windowMs()).toBe(600)
    now += 590
    expect(tracker.isStreaming()).toBe(true)
    now += 20
    expect(tracker.isStreaming()).toBe(false)
    tracker.dispose()
  })

  it('DOM mutations feed the cadence through the observer', async () => {
    let now = 7_000
    const tracker = createStreamStateTracker(document, { now: () => now })
    await wait(20)
    for (let i = 0; i < 5; i++) {
      const p = document.createElement('p')
      p.textContent = 'chunk ' + i
      document.body.appendChild(p)
      await wait(8)
      now += 90
      tracker.markActivity()
    }
    expect(tracker.isStreaming()).toBe(true)
    tracker.dispose()
  })
})
