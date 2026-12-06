/**
 * M29 (milestones/M29.md) — "Design tokens as CSS variables and theme
 * engine (light, dark, high-contrast)".
 *
 * Test plan pinned (quoted from the milestone): "Unit: contrast
 * calculation." / "DOM: theme change propagation."
 *
 * These tests pin the pure half of the theme engine: WCAG 2.2 relative
 * luminance and contrast ratio math against formula-independent anchors,
 * color parsing for the shapes the engine meets in practice, and the
 * theme-resolution policy (user preference → forced-colors → page luminance
 * heuristic → prefers-color-scheme).
 */
import { describe, expect, it } from 'vitest'
import {
  contrastRatio,
  estimatePageLuminance,
  parseColor,
  relativeLuminance,
  resolveTheme,
  type ResolveThemeInput,
} from '../src/theme.ts'

describe('M29 — WCAG 2.2 relative luminance', () => {
  it('anchors white, black and the classic AA-boundary gray', () => {
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1.0, 5)
    expect(relativeLuminance('#000000')).toBeCloseTo(0.0, 5)
    // #767676 is the well-known gray whose contrast on white is ~4.54:1.
    expect(relativeLuminance('#767676')).toBeGreaterThan(0.17)
    expect(relativeLuminance('#767676')).toBeLessThan(0.19)
  })

  it('accepts rgb()/rgba() and returns the same value as the hex form', () => {
    expect(relativeLuminance('rgb(26, 115, 232)')).toBeCloseTo(relativeLuminance('#1a73e8'), 8)
    expect(relativeLuminance('rgba(255, 255, 255, 0.98)')).toBeCloseTo(1.0, 5)
  })
})

describe('M29 — contrast ratio', () => {
  it('is 21:1 for black on white (WCAG maximum)', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 2)
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 2)
  })

  it('reproduces the published 4.54:1 for #767676 on white', () => {
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 1)
  })

  it('is symmetric and never below 1', () => {
    const a = parseColor('#1a73e8')
    const b = parseColor('#f1f3f4')
    expect(contrastRatio(a, b)).toBe(contrastRatio(b, a))
    expect(contrastRatio(a, b)).toBeGreaterThanOrEqual(1)
  })
})

describe('M29 — parseColor', () => {
  it('parses hex, rgb() and rgba() shapes', () => {
    expect(parseColor('#1a73e8')).toEqual({ r: 26, g: 115, b: 232 })
    expect(parseColor('rgb(26,115,232)')).toEqual({ r: 26, g: 115, b: 232 })
    expect(parseColor('rgba(255, 255, 255, 0.98)')).toEqual({ r: 255, g: 255, b: 255 })
  })

  it('throws on shapes it cannot parse (fail closed)', () => {
    expect(() => parseColor('not-a-color')).toThrow(/color/)
    expect(() => parseColor('rgb(999, 0, 0)')).toThrow(/color/)
  })
})

describe('M29 — estimatePageLuminance (multi-sample heuristic)', () => {
  it('rates a light page as light and a dark page as dark', () => {
    const light = estimatePageLuminance([
      'rgb(255,255,255)',
      'rgb(248,249,250)',
      'rgb(255,255,255)',
    ])
    expect(light).toBeGreaterThan(0.6)
    const dark = estimatePageLuminance(['rgb(32,33,36)', 'rgb(29,30,32)'])
    expect(dark).toBeLessThan(0.3)
  })

  it('is the mean of the sample luminances (gradient-safe, per the milestone risk note)', () => {
    const one = estimatePageLuminance(['rgb(0,0,0)'])
    const two = estimatePageLuminance(['rgb(0,0,0)', 'rgb(255,255,255)'])
    expect(one).toBeCloseTo(0, 5)
    expect(two).toBeCloseTo(0.5, 5)
  })
})

describe('M29 — resolveTheme policy', () => {
  const base: ResolveThemeInput = {
    preference: 'system',
    prefersDark: false,
    pageLuminance: 0.9,
    forcedColors: false,
  }

  it('explicit user preference always wins (settings override)', () => {
    for (const preference of ['light', 'dark', 'high-contrast'] as const) {
      expect(resolveTheme({ ...base, preference })).toBe(preference)
    }
    expect(resolveTheme({ ...base, preference: 'dark', prefersDark: false })).toBe('dark')
  })

  it('forced-colors always answers high-contrast', () => {
    expect(resolveTheme({ ...base, forcedColors: true })).toBe('high-contrast')
    expect(resolveTheme({ ...base, preference: 'light', forcedColors: true })).toBe('high-contrast')
  })

  it('system mode follows prefers-color-scheme when the page is neutral', () => {
    const neutral: ResolveThemeInput = { ...base, pageLuminance: 0.5 }
    expect(resolveTheme(neutral)).toBe('light')
    expect(resolveTheme({ ...neutral, prefersDark: true })).toBe('dark')
  })

  it('system mode matches a confidently-lit host page over the OS scheme', () => {
    // A light AI Mode page with a dark OS stays light (the host page is the
    // surface Vexel sits on); the reverse holds for a dark host.
    expect(resolveTheme(base)).toBe('light')
    expect(resolveTheme({ ...base, prefersDark: true, pageLuminance: 0.9 })).toBe('light')
    expect(resolveTheme({ ...base, pageLuminance: 0.1 })).toBe('dark')
    expect(resolveTheme({ ...base, prefersDark: false, pageLuminance: 0.1 })).toBe('dark')
  })
})
