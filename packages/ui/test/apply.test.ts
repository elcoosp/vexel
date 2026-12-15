/**
 * M29 (milestones/M29.md) — "DOM: theme change propagation" (test plan).
 *
 * These tests drive `initPageTheme` in a linkedom document with injected
 * matchMedia/preference/luminance sources and pin the seam contract:
 * the resolved theme lands as `data-vexel-theme` on <html>, OS scheme
 * changes propagate live through the matchMedia listener (no reload),
 * forced-colors answers high-contrast, and the shared tokens stylesheet is
 * adopted into the document and shadow roots exactly once (constructable
 * sheet when the view supports it, `<style data-vexel-theme-sheet>`
 * fallback otherwise — linkedom exercises the fallback; Chromium the
 * constructable path).
 */
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adoptVexelTheme, initPageTheme, type ThemeMediaQuery } from '../src/apply.ts'
import type { ThemePreference } from '../src/theme.ts'

interface FakeMq extends ThemeMediaQuery {
  fire(matches: boolean): void
}

let preference: ThemePreference
let luminance: number
let darkMatches: FakeMq
let forcedMatches: FakeMq
let doc: ReturnType<typeof parseHTML>['document']

function fakeMq(initial: boolean): FakeMq {
  const listeners: ((event: { matches: boolean }) => void)[] = []
  return {
    matches: initial,
    fire(matches: boolean): void {
      this.matches = matches
      for (const listener of listeners) listener({ matches })
    },
    addEventListener(_type, listener): void {
      listeners.push(listener)
    },
    removeEventListener(_type, listener): void {
      const i = listeners.indexOf(listener)
      if (i >= 0) listeners.splice(i, 1)
    },
  }
}

beforeEach(() => {
  doc = parseHTML('<html><body><main></main></body></html>').document
  preference = 'system'
  luminance = 0.9
  darkMatches = fakeMq(false)
  forcedMatches = fakeMq(false)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const engine = () =>
  initPageTheme({
    doc,
    matchMedia: (q) =>
      q.includes('forced-colors')
        ? forcedMatches
        : q.includes('prefers-color-scheme')
          ? darkMatches
          : undefined,
    preference: () => preference,
    readPageLuminance: () => luminance,
  })

describe('M29 — initPageTheme publishes the theme on the document element', () => {
  it('system + light page answers light; dark page answers dark', () => {
    expect(engine().current).toBe('light')
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('light')
    luminance = 0.1
    expect(engine().refresh()).toBe('dark')
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('dark')
  })

  it('the explicit settings preference wins over the page (live via settings)', () => {
    const e = engine()
    preference = 'dark'
    e.refresh()
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('dark')
    preference = 'light'
    e.refresh()
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('light')
  })

  it('forced-colors always answers high-contrast', () => {
    forcedMatches.fire(true)
    expect(engine().current).toBe('high-contrast')
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('high-contrast')
  })

  it('an OS scheme change propagates live (no reload)', () => {
    engine()
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('light')
    luminance = 0.5 // neutral page: the OS scheme decides
    darkMatches.fire(true)
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('dark')
    darkMatches.fire(false)
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('light')
  })

  it('dispose() detaches the OS listener', () => {
    const e = engine()
    e.dispose()
    luminance = 0.5
    darkMatches.fire(true)
    expect(doc.documentElement.getAttribute('data-vexel-theme')).toBe('light')
  })
})

describe('M29 — the shared tokens stylesheet (one parse, every root)', () => {
  it('is adopted into the document (fallback <style> on this view)', () => {
    engine()
    expect(doc.querySelector('style[data-vexel-theme-sheet]')).not.toBeNull()
    const sheet = doc.querySelector('style[data-vexel-theme-sheet]')
    expect(sheet?.textContent).toContain('--vx-surface:')
    expect(sheet?.textContent).toContain("[data-vexel-theme='dark']")
  })

  it('never duplicates the fallback <style> on repeated refresh/adopt', () => {
    const e = engine()
    e.refresh()
    e.refresh()
    expect(doc.querySelectorAll('style[data-vexel-theme-sheet]').length).toBe(1)
    const host = doc.createElement('div')
    const shadow = host.attachShadow({ mode: 'open' })
    adoptVexelTheme(shadow)
    adoptVexelTheme(shadow)
    e.adopt(shadow)
    expect(shadow.querySelectorAll('style[data-vexel-theme-sheet]').length).toBe(1)
  })

  it('does not sample page luminance for an explicit preference (no style flush)', () => {
    preference = 'dark'
    let samples = 0
    initPageTheme({
      doc,
      matchMedia: () => undefined,
      preference: () => preference,
      readPageLuminance: () => {
        samples++
        return 0.9
      },
    })
    expect(samples).toBe(0)
  })

  it('adopts into shadow roots via adoptVexelTheme (single shared sheet)', () => {
    engine()
    const host = doc.createElement('div')
    const shadow = host.attachShadow({ mode: 'open' })
    adoptVexelTheme(shadow)
    const sheet = shadow.querySelector('style[data-vexel-theme-sheet]')
    expect(sheet).not.toBeNull()
    expect(sheet?.textContent).toContain('--vx-accent:')
    // The fallback injects the same generated text the document got.
    expect(sheet?.textContent).toBe(doc.querySelector('style[data-vexel-theme-sheet]')?.textContent)
  })
})
