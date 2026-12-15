/**
 * M154 (milestones/M154.md) — the viewport engine, DOM half of
 * `responsive.ts`.
 *
 * Scope pinned here (quoted verbatim): "Responsive layout rules and
 * breakpoints in the component library." / "Virtual keyboard handling." /
 * "Feature gating where APIs unavailable."
 *
 * The engine is DOM-agnostic by injection (the M29 apply.ts pattern): the
 * tests below drive a fake document + fake matchMedia + a fake
 * visualViewport and pin the publication contract — the tier/density/
 * motion attributes on `documentElement`, the live refresh on pointer/
 * motion/size changes, the keyboard inset var gated on visualViewport
 * presence, and the dispose that unsubscribes everything.
 */
import { describe, expect, it } from 'vitest'

import { initPageViewport, type ThemeMediaQuery } from '../src/apply.ts'

interface FakeMqSpec {
  matches: boolean
  listeners: Set<(event: { matches: boolean }) => void>
}

function fakeDoc() {
  const attrs = new Map<string, string>()
  const styles = new Map<string, string>()
  const documentElement = {
    setAttribute(name: string, value: string): void {
      attrs.set(name, value)
    },
    style: {
      setProperty(name: string, value: string): void {
        styles.set(name, value)
      },
    },
  }
  const doc = { documentElement } as unknown as Document
  return { doc, attrs, styles }
}

function fakeMatchMedia(specs: Record<string, FakeMqSpec>) {
  return (query: string): ThemeMediaQuery | undefined => {
    const spec = specs[query]
    if (!spec) return undefined
    return {
      get matches() {
        return spec.matches
      },
      addEventListener(_type: 'change', listener: (event: { matches: boolean }) => void): void {
        spec.listeners.add(listener)
      },
      removeEventListener(_type: 'change', listener: (event: { matches: boolean }) => void): void {
        spec.listeners.delete(listener)
      },
    }
  }
}

const COARSE = '(pointer: coarse)'
const REDUCED = '(prefers-reduced-motion: reduce)'

describe('M154 — initPageViewport: attribute publication', () => {
  it('publishes tier/density/motion for a 360px coarse phone (the acceptance floor)', () => {
    const { doc, attrs } = fakeDoc()
    const engine = initPageViewport({
      doc,
      matchMedia: fakeMatchMedia({ [COARSE]: { matches: true, listeners: new Set() } }),
      size: { width: () => 360, hasVisualViewport: true },
    })
    expect(attrs.get('data-vexel-tier')).toBe('compact')
    expect(attrs.get('data-vexel-density')).toBe('touch')
    expect(attrs.get('data-vexel-motion')).toBe('full')
    expect(engine.current.tier).toBe('compact')
    expect(engine.current.railEdgeSwipe).toBe(true)
    engine.dispose()
  })

  it('publishes the wide/pointer desktop plan and the reduced-motion level', () => {
    const { doc, attrs } = fakeDoc()
    const engine = initPageViewport({
      doc,
      matchMedia: fakeMatchMedia({
        [COARSE]: { matches: false, listeners: new Set() },
        [REDUCED]: { matches: true, listeners: new Set() },
      }),
      size: { width: () => 1440, hasVisualViewport: false },
    })
    expect(attrs.get('data-vexel-tier')).toBe('wide')
    expect(attrs.get('data-vexel-density')).toBe('pointer')
    expect(attrs.get('data-vexel-motion')).toBe('reduced')
    expect(engine.current.keyboardTracking).toBe(false)
    engine.dispose()
  })

  it('refreshes live on pointer and motion media changes (no reload)', () => {
    const { doc, attrs } = fakeDoc()
    const specs = {
      [COARSE]: { matches: false, listeners: new Set<(e: { matches: boolean }) => void>() },
      [REDUCED]: { matches: false, listeners: new Set<(e: { matches: boolean }) => void>() },
    }
    const engine = initPageViewport({
      doc,
      matchMedia: fakeMatchMedia(specs),
      size: { width: () => 1280, hasVisualViewport: true },
    })
    expect(attrs.get('data-vexel-density')).toBe('pointer')
    specs[COARSE].matches = true
    for (const listener of specs[COARSE].listeners) listener({ matches: true })
    expect(attrs.get('data-vexel-density')).toBe('touch')
    expect(attrs.get('data-vexel-tier')).toBe('wide') // density is not width-scoped
    specs[REDUCED].matches = true
    for (const listener of specs[REDUCED].listeners) listener({ matches: true })
    expect(attrs.get('data-vexel-motion')).toBe('reduced')
    engine.dispose()
  })

  it('refreshes on viewport resize (visualViewport stream)', () => {
    const { doc, attrs } = fakeDoc()
    let width = 360
    let resizeCb: (() => void) | undefined
    const engine = initPageViewport({
      doc,
      matchMedia: fakeMatchMedia({ [COARSE]: { matches: true, listeners: new Set() } }),
      size: {
        width: () => width,
        hasVisualViewport: true,
        onResize(cb: () => void) {
          resizeCb = cb
          return () => {
            resizeCb = undefined
          }
        },
      },
    })
    expect(attrs.get('data-vexel-tier')).toBe('compact')
    width = 800
    resizeCb?.()
    expect(attrs.get('data-vexel-tier')).toBe('regular')
    expect(engine.current.railMode).toBe('docked')
    engine.dispose()
  })
})

describe('M154 — initPageViewport: cheap refresh', () => {
  it('writes no attributes when a resize refresh resolves to the same plan', () => {
    let sets = 0
    const attrs = new Map<string, string>()
    const documentElement = {
      setAttribute(name: string, value: string): void {
        sets++
        attrs.set(name, value)
      },
      style: {
        setProperty(): void {},
      },
    }
    const doc = { documentElement } as unknown as Document
    let resizeCb: (() => void) | undefined
    const engine = initPageViewport({
      doc,
      matchMedia: fakeMatchMedia({ [COARSE]: { matches: false, listeners: new Set() } }),
      size: {
        width: () => 1280,
        hasVisualViewport: true,
        onResize(cb: () => void) {
          resizeCb = cb
          return () => {
            resizeCb = undefined
          }
        },
      },
    })
    const afterInit = sets
    expect(afterInit).toBeGreaterThan(0)
    // A resize storm at the same width must not re-stamp <html> (each
    // write invalidates style across the page and every shadow tree).
    resizeCb?.()
    resizeCb?.()
    resizeCb?.()
    expect(sets).toBe(afterInit)
    engine.dispose()
  })
})

describe('M154 — initPageViewport: virtual keyboard handling', () => {
  it('publishes --vx-keyboard-inset while tracking and resets on close', () => {
    const { doc, styles } = fakeDoc()
    const engine = initPageViewport({
      doc,
      matchMedia: fakeMatchMedia({ [COARSE]: { matches: true, listeners: new Set() } }),
      size: { width: () => 360, hasVisualViewport: true },
    })
    expect(engine.applyKeyboardViewport({ viewportHeight: 800, keyboardHeight: 300 })).toBe(300)
    expect(styles.get('--vx-keyboard-inset')).toBe('300px')
    expect(engine.applyKeyboardViewport({ viewportHeight: 800, keyboardHeight: 0 })).toBe(0)
    expect(styles.get('--vx-keyboard-inset')).toBe('0px')
    engine.dispose()
  })

  it('answers 0 without visualViewport — the feature gate (no invented inset)', () => {
    const { doc, styles } = fakeDoc()
    const engine = initPageViewport({
      doc,
      matchMedia: fakeMatchMedia({}),
      size: { width: () => 1280, hasVisualViewport: false },
    })
    expect(engine.applyKeyboardViewport({ viewportHeight: 800, keyboardHeight: 300 })).toBe(0)
    expect(styles.has('--vx-keyboard-inset')).toBe(false)
    engine.dispose()
  })

  it('dispose unsubscribes every listener (the leak harness discipline)', () => {
    const { doc } = fakeDoc()
    const specs = {
      [COARSE]: { matches: false, listeners: new Set<(e: { matches: boolean }) => void>() },
      [REDUCED]: { matches: false, listeners: new Set<(e: { matches: boolean }) => void>() },
    }
    let resizeCb: (() => void) | undefined
    const engine = initPageViewport({
      doc,
      matchMedia: fakeMatchMedia(specs),
      size: {
        width: () => 800,
        hasVisualViewport: true,
        onResize(cb: () => void) {
          resizeCb = cb
          return () => {
            resizeCb = undefined
          }
        },
      },
    })
    engine.dispose()
    expect(specs[COARSE].listeners.size).toBe(0)
    expect(specs[REDUCED].listeners.size).toBe(0)
    expect(resizeCb).toBeUndefined()
  })
})
