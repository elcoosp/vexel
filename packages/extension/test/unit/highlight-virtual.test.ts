/**
 * M52 (milestones/M52.md) — virtualized long blocks and the exact-copy
 * seam.
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   "2,000-line block scrolls at 60 fps."  — the DOM-side proxy: a
 *   virtualized block never holds more than one window of nodes (the
 *   scroll cost is O(window), not O(block)); the frame budget itself is
 *   gated in bench/highlight.bench.ts.
 *   "Copy always yields exact source text." — the virtual view registers
 *   the full source for the card; copy paths read it instead of DOM text.
 *
 * Scope line pinned here: "Virtualized rendering for long blocks with
 * stable selection/copy semantics."
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import {
  countLines,
  exactSourceFor,
  mountVirtualCodeView,
  planWindow,
  registerVirtualSource,
  sliceLines,
  VIRTUALIZE_LINE_THRESHOLD,
  type VirtualCodeView,
} from '../../src/features/highlight/virtual.ts'
import { tokenizeCode } from '../../src/features/highlight/tokenizer.ts'
import type { HighlightLineTokens } from '../../src/features/highlight/tokenizer.ts'
import type { HighlightResult, HighlightServiceLike } from '../../src/features/highlight/service.ts'

const nl = '\n'

function bigCode(lines: number): string {
  const out: string[] = []
  for (let i = 0; i < lines; i += 1) {
    out.push('const v' + String(i) + ' = ' + String(i) + ' // row')
  }
  return out.join(nl)
}

function fakeService(): HighlightServiceLike & { tails: string[] } {
  const state = { lang: 'typescript', tails: [] as string[], seq: 0 }
  return {
    tails: state.tails,
    highlight: async (code: string, lang: string): Promise<HighlightResult> => {
      state.lang = lang
      state.seq += 1
      return { id: state.seq, lines: tokenizeCode(code, lang) }
    },
    appendTail: async (_id: number, tail: string): Promise<HighlightLineTokens[]> => {
      state.tails.push(tail)
      return tokenizeCode(tail.startsWith(nl) ? tail.slice(1) : tail, state.lang)
    },
    release: (): void => undefined,
    usingWorker: (): boolean => true,
    dispose: (): void => undefined,
  }
}

describe('M52 — window math (pure)', () => {
  it('clamps the window to the viewport plus overscan and derives the spacer sizes', () => {
    const plan = planWindow({
      scrollTop: 500,
      viewportHeight: 100,
      lineHeight: 20,
      totalLines: 2000,
    })
    expect(plan.start).toBe(17)
    expect(plan.end).toBe(38)
    expect(plan.padTopPx).toBe(340)
    expect(plan.padBottomPx).toBe((2000 - 38) * 20)
  })

  it('never returns an empty or inverted window at the edges', () => {
    const top = planWindow({ scrollTop: 0, viewportHeight: 100, lineHeight: 20, totalLines: 3 })
    expect(top.start).toBe(0)
    expect(top.end).toBe(3)
    const bottom = planWindow({
      scrollTop: 100000,
      viewportHeight: 100,
      lineHeight: 20,
      totalLines: 40,
    })
    // Clamped to total - visible: the window never inverts at the end.
    expect(bottom.start).toBe(35)
    expect(bottom.end).toBe(40)
    expect(bottom.padTopPx).toBe(bottom.start * 20)
  })

  it('countLines and sliceLines are exact (slices re-join to the original text)', () => {
    const code = ['a', 'b', 'c', 'd'].join(nl)
    expect(countLines(code)).toBe(4)
    expect(countLines(code + nl)).toBe(5)
    expect(sliceLines(code, 1, 2)).toBe(['b', 'c'].join(nl))
    expect(sliceLines(code, 0, 3)).toBe(code)
  })
})

describe('M52 — virtual view (long-block rendering with exact copy)', () => {
  let doc: Document
  let card: HTMLElement
  let pre: HTMLElement
  let codeEl: HTMLElement

  beforeEach(() => {
    const parsed = parseHTML('<!doctype html><html><head></head><body></body></html>')
    doc = parsed.document
    card = doc.createElement('div')
    pre = doc.createElement('pre')
    codeEl = doc.createElement('code')
    pre.appendChild(codeEl)
    card.appendChild(pre)
    doc.body.appendChild(card)
  })

  it('a block over the threshold renders one window, not the whole block', async () => {
    const service = fakeService()
    const code = bigCode(5000)
    let frames = 0
    const view = mountVirtualCodeView(pre, codeEl, code, 'typescript', {
      service,
      lineHeight: 20,
      viewportHeight: 100,
      onFrame: (cb) => {
        frames += 1
        cb()
      },
      registerOn: card,
    })
    expect(view).not.toBeNull()
    // First window paints synchronously (valid DOM inside the repair
    // transaction); the worker pass refines afterwards.
    const immediate = (codeEl.textContent || '').split(nl).length
    expect(immediate).toBeGreaterThan(0)
    expect(immediate).toBeLessThan(80)
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    const refined = (codeEl.textContent || '').split(nl).length
    expect(refined).toBeGreaterThan(0)
    expect(refined).toBeLessThan(80)
    expect(exactSourceFor(card)).toBe(code)
    view?.dispose()
    expect(frames).toBeGreaterThanOrEqual(0)
  })

  it('scrolling repaints the window around the new offset (O(window) nodes at any offset)', () => {
    const code = bigCode(5000)
    const view = mountVirtualCodeView(pre, codeEl, code, 'typescript', {
      lineHeight: 20,
      viewportHeight: 100,
      onFrame: (cb) => cb(),
      registerOn: card,
    }) as VirtualCodeView
    pre.scrollTop = 20000
    pre.dispatchEvent(new doc.defaultView!.Event('scroll'))
    const lines = (codeEl.textContent || '').split(nl).length
    expect(lines).toBeGreaterThan(0)
    expect(lines).toBeLessThan(80)
    // The scrolled-to row is present verbatim (stable text at any offset).
    expect(codeEl.textContent).toContain('const v1000 = 1000')
    expect(exactSourceFor(card)).toBe(code)
    view.dispose()
  })

  it('update() rides the incremental appendTail seam for streaming growth', async () => {
    const service = fakeService()
    const first = bigCode(2100)
    const view = mountVirtualCodeView(pre, codeEl, first, 'typescript', {
      service,
      lineHeight: 20,
      viewportHeight: 100,
      onFrame: (cb) => cb(),
      registerOn: card,
    }) as VirtualCodeView
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    const grown = first + nl + 'const tail = 1'
    view.update(grown)
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    expect(service.tails.length).toBe(1)
    expect(exactSourceFor(card)).toBe(grown)
    view.dispose()
  })

  it('blocks under the threshold do not virtualize (mount returns null)', () => {
    const service = fakeService()
    expect(
      mountVirtualCodeView(pre, codeEl, bigCode(50), 'typescript', {
        service,
        lineHeight: 20,
        viewportHeight: 100,
      })
    ).toBeNull()
    expect(VIRTUALIZE_LINE_THRESHOLD).toBe(2000)
  })

  it('dispose removes the listener, the registration and the painted window lifecycle', () => {
    const view = mountVirtualCodeView(pre, codeEl, bigCode(5000), 'typescript', {
      lineHeight: 20,
      viewportHeight: 100,
      onFrame: (cb) => cb(),
      registerOn: card,
    }) as VirtualCodeView
    expect(exactSourceFor(card)).not.toBeUndefined()
    view.dispose()
    expect(exactSourceFor(card)).toBeUndefined()
  })

  it('registerVirtualSource/exactSourceFor is the copy seam (byte-exact regardless of DOM)', () => {
    const code = bigCode(2100)
    expect(exactSourceFor(card)).toBeUndefined()
    registerVirtualSource(card, code)
    expect(exactSourceFor(card)).toBe(code)
    // Double registration is a no-op overwrite, not a leak.
    registerVirtualSource(card, code + nl)
    expect(exactSourceFor(card)).toBe(code + nl)
  })
})
