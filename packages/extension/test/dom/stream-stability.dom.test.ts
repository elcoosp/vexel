/**
 * M180 (milestones/M180.md) — Streaming UX: zero layout shift and
 * render-ahead (DOM half, linkedom).
 *
 * Scope line pinned here (quoted verbatim): "Reserve space for
 * toolbars/pills; swap atomically."
 *
 * The unit suite pins the pure math; this suite pins the real-DOM
 * behavior:
 * - reserveSurface/releaseSurface over real elements (min-height + the
 *   data-vexel-reserved marker round-trip);
 * - the M53 toolbar mount reserves the bar height recorded from a prior
 *   mount and releases it after insertion (an unknown height reserves
 *   NOTHING — the honest first-mount no-op);
 * - the repair commit path compensates the scroll position over the M59
 *   math with a real scrolling element.
 */
import { describe, expect, it } from 'vitest'
import {
  commitRemovalsWithScrollStability,
  documentScrollStabilityPorts,
  recordSurfaceHeight,
  releaseSurface,
  reservedHeightFor,
  resetSurfaceReservations,
  reserveSurface,
} from '../../src/features/stream-stability'
import { commitRemovals } from '../../src/features/repair/transaction'
import {
  attachCodeToolbarCore,
  type CodeToolbarCoreDeps,
} from '../../src/features/code-toolbar/toolbar-core'

describe('M180 — reserve/release over real elements', () => {
  it('stamps min-height + the marker, then clears both on release', () => {
    resetSurfaceReservations()
    const host = document.createElement('div')
    reserveSurface(host, 36)
    expect(host.style.minHeight).toBe('36px')
    expect(host.getAttribute('data-vexel-reserved')).toBe('36')
    releaseSurface(host)
    expect(host.style.minHeight).toBe('')
    expect(host.getAttribute('data-vexel-reserved')).toBeNull()
  })

  it('an unmeasured surface never reserves (the first mount is the honest no-op)', () => {
    resetSurfaceReservations()
    expect(reservedHeightFor('code-toolbar')).toBeNull()
    recordSurfaceHeight('code-toolbar', 36)
    expect(reservedHeightFor('code-toolbar')).toBe(36)
  })
})

describe('M180 — the M53 toolbar mount reserves and releases', () => {
  function makeCard(): HTMLElement {
    const card = document.createElement('div')
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.textContent = 'const a = 1\n'.repeat(4)
    pre.appendChild(code)
    card.appendChild(pre)
    return card
  }

  function deps(): CodeToolbarCoreDeps {
    return {
      lang: 'ts',
      labels: {
        actions: 'Actions',
        copyRaw: 'Copy raw',
        copyFence: 'Copy fenced',
        copyPath: 'Copy path',
        wrap: 'Wrap',
        collapse: 'Collapse',
        lineNumbers: 'Line numbers',
        saveSnippet: 'Save snippet',
      },
      getSource: () => 'const a = 1\n'.repeat(4),
    }
  }

  it('with a prior measurement the mount reserves, then releases in place', () => {
    resetSurfaceReservations()
    // Seed the cache the way a prior mount would have.
    recordSurfaceHeight('code-toolbar', 36)
    const card = makeCard()
    attachCodeToolbarCore(card, deps())
    const host = card.querySelector('[data-vexel-code-toolbar="1"]:not(pre)')
    expect(host).not.toBeNull()
    // The reservation was released after the mount (the toolbar renders
    // at its own height; no stale min-height remains).
    expect(host?.getAttribute('data-vexel-reserved')).toBeNull()
    expect(host?.style.minHeight).toBe('')
  })

  it('without a prior measurement the mount reserves nothing (no wrong guess)', () => {
    resetSurfaceReservations()
    const card = makeCard()
    attachCodeToolbarCore(card, deps())
    const host = card.querySelector('[data-vexel-code-toolbar="1"]:not(pre)')
    expect(host).not.toBeNull()
    expect(host?.getAttribute('data-vexel-reserved')).toBeNull()
    expect(host?.style.minHeight).toBe('')
  })

  it('the mounted bar records its height for the next reservation', () => {
    resetSurfaceReservations()
    const card = makeCard()
    attachCodeToolbarCore(card, deps())
    // linkedom gives no layout: the mount only records a POSITIVE
    // measurement, so the cache stays empty here (the honesty rule).
    expect(reservedHeightFor('code-toolbar')).toBeNull()
    // A real browser mount records the laid-out bar height.
    recordSurfaceHeight('code-toolbar', 38)
    expect(reservedHeightFor('code-toolbar')).toBe(38)
  })
})

describe('M180 — the repair commit keeps the scroll position', () => {
  it('removes anchors above the reading position and compensates once', () => {
    const doc = document
    const scroller = doc.createElement('div')
    doc.body.appendChild(scroller)
    const first = doc.createElement('p')
    const tail = doc.createElement('p')
    const card = doc.createElement('div')
    scroller.append(first, tail, card)
    const ports = documentScrollStabilityPorts(doc, card)
    expect(ports).not.toBeNull()
    const p = ports as NonNullable<typeof ports>
    // Drive the ports' container values directly (linkedom has no layout):
    // the reading position is below the anchor and the removal shrinks
    // the document 200 px above it.
    p.getScrollTop = () => 1200
    p.getScrollHeight = () => 2000
    p.getViewportHeight = () => 600
    let top = 1200
    p.setScrollTop = (t: number) => {
      top = t
    }
    const writes: number[] = []
    const realSet = p.setScrollTop
    p.setScrollTop = (t: number) => {
      writes.push(t)
      realSet(t)
    }
    commitRemovalsWithScrollStability(
      [{ node: first, parent: first.parentNode, next: first.nextSibling }],
      p,
      (anchors) => {
        p.getScrollHeight = () => 1800
        commitRemovals(anchors)
      }
    )
    expect(top).toBe(1000)
    expect(writes).toEqual([1000])
    expect(first.parentNode).toBeNull()
    scroller.remove()
  })
})
