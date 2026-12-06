/**
 * M29 (milestones/M29.md) — the pure half of the theme engine.
 *
 * "Theme detection: read computed page background luminance and
 * `prefers-color-scheme`; user override in settings; update live on
 * change." WCAG 2.2 relative luminance / contrast ratio math and the
 * resolution policy live here so they are unit-testable without a DOM;
 * the DOM half (matchMedia + settings wiring + adoptedStyleSheets) is
 * `apply.ts`. Resolution policy, in priority order:
 *   1. forced-colors (user agent accessibility override) → 'high-contrast'
 *   2. explicit settings preference ('light' | 'dark' | 'high-contrast')
 *   3. 'system': a confidently-lit host page wins (Vexel sits on the page;
 *      luminance ≥ 0.6 → light, ≤ 0.3 → dark), otherwise the OS
 *      prefers-color-scheme answers.
 */

export interface Rgb {
  r: number
  g: number
  b: number
}

/** Parse the CSS color shapes the engine meets: #hex, rgb(), rgba(). */
export function parseColor(input: string): Rgb {
  const value = input.trim().toLowerCase()
  const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})$/.exec(value)
  if (hex) {
    const body =
      hex[1].length === 3
        ? hex[1]
            .split('')
            .map((c) => c + c)
            .join('')
        : hex[1]
    return {
      r: parseInt(body.slice(0, 2), 16),
      g: parseInt(body.slice(2, 4), 16),
      b: parseInt(body.slice(4, 6), 16),
    }
  }
  const fn = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[\d.]+)?\s*\)$/.exec(value)
  if (fn) {
    const r = Number(fn[1])
    const g = Number(fn[2])
    const b = Number(fn[3])
    if (r <= 255 && g <= 255 && b <= 255) return { r, g, b }
  }
  throw new Error('cannot parse color "' + input + '"')
}

/** WCAG 2.2 relative luminance of a hex/rgb()/rgba() color string. */
export function relativeLuminance(color: string): number {
  const { r, g, b } = parseColor(color)
  const channel = (v: number): number => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** WCAG 2.2 contrast ratio (1..21), symmetric in its arguments. */
export function contrastRatio(a: string | Rgb, b: string | Rgb): number {
  const la = typeof a === 'string' ? relativeLuminance(a) : luminanceOf(a)
  const lb = typeof b === 'string' ? relativeLuminance(b) : luminanceOf(b)
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

function luminanceOf(rgb: Rgb): number {
  const channel = (v: number): number => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

/**
 * Mean luminance over multiple background samples — the milestone's risk
 * note ("luminance detection misjudges gradients → sample multiple points").
 * Throws when a sample is unparseable so callers can fall back to the OS
 * scheme instead of guessing.
 */
export function estimatePageLuminance(samples: readonly string[]): number {
  if (samples.length === 0) throw new Error('page luminance needs at least one sample color')
  let sum = 0
  for (const sample of samples) sum += relativeLuminance(sample)
  return sum / samples.length
}

export type ThemePreference = 'system' | 'light' | 'dark' | 'high-contrast'

export interface ResolveThemeInput {
  preference: ThemePreference
  /** prefers-color-scheme: dark (OS setting). */
  prefersDark: boolean
  /** Mean page background luminance (0..1); ignored below the thresholds. */
  pageLuminance: number
  /** forced-colors: active (user agent accessibility override). */
  forcedColors: boolean
}

export type ResolvedTheme = 'light' | 'dark' | 'high-contrast'

/** Light when the host page is confidently light (and the reverse). */
const LIGHT_PAGE = 0.6
const DARK_PAGE = 0.3

/** Resolve the active theme per the documented priority policy. */
export function resolveTheme(input: ResolveThemeInput): ResolvedTheme {
  if (input.forcedColors) return 'high-contrast'
  if (input.preference === 'light' || input.preference === 'dark') return input.preference
  if (input.preference === 'high-contrast') return 'high-contrast'
  if (input.pageLuminance >= LIGHT_PAGE) return 'light'
  if (input.pageLuminance <= DARK_PAGE) return 'dark'
  return input.prefersDark ? 'dark' : 'light'
}
