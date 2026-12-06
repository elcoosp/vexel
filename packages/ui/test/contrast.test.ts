/**
 * M29 (milestones/M29.md) — acceptance criterion pinned (quoted from the
 * milestone): "Contrast tests pass for every token pair."
 * Quality bar: "≥ 4.5:1 text, ≥ 3:1 UI" (light/dark/high-contrast).
 *
 * The pairs enumerated here are the compositions the CSS actually produces:
 * text roles on the surfaces they are written on, borders on their
 * backgrounds, accent-on-surface for both icon/UI and text use. The pair
 * table lives in the palette module (`CONTRAST_PAIRS`) so the CSS, the
 * generated tokens and the test can never disagree.
 */
import { describe, expect, it } from 'vitest'
import { CONTRAST_PAIRS, THEMES, paletteFor } from '../src/palette.ts'
import { contrastRatio, parseColor } from '../src/theme.ts'

describe('M29 — every theme, every token pair meets the contrast bar', () => {
  it('exposes exactly the three planned themes', () => {
    expect([...THEMES]).toEqual(['light', 'dark', 'high-contrast'])
  })

  it.each(['light', 'dark', 'high-contrast'] as const)(
    '%s: all text pairs ≥ 4.5:1 and UI pairs ≥ 3:1',
    (theme) => {
      const palette = paletteFor(theme)
      const failures: string[] = []
      for (const pair of CONTRAST_PAIRS) {
        const fg = palette[pair.foreground]
        const bg = palette[pair.background]
        const ratio = contrastOf(fg, bg)
        if (ratio < pair.min) {
          failures.push(
            `${pair.foreground} on ${pair.background}: ${ratio.toFixed(2)} < ${String(pair.min)}`
          )
        }
      }
      expect(failures, failures.join('; ')).toEqual([])
    }
  )

  it('every theme paints onSurface/surface/accent (the semantic names M29 pins)', () => {
    for (const theme of THEMES) {
      const palette = paletteFor(theme)
      for (const role of ['surface', 'onSurface', 'accent'] as const) {
        expect(palette[role], `${theme}.${role}`).toMatch(/^#|rgb/)
      }
    }
  })
})

/** WCAG ratio over the palette's raw color strings. */
function contrastOf(fg: string, bg: string): number {
  return contrastRatio(parseColor(fg), parseColor(bg))
}
