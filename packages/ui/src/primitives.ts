/**
 * M29 (milestones/M29.md) — the non-color design primitives: type scale
 * (font families), radius and elevation.
 *
 * M29 scope box 1: "Define token set (color roles, spacing, radius,
 * elevation, type scale, motion durations) in `packages/ui/tokens.css` with
 * semantic names (`--vx-surface`, `--vx-on-surface`, `--vx-accent`)." The
 * color roles live in `palette.ts`, motion in `motion.ts` (M32), layout in
 * `responsive.ts` (M154) — this module owns the rest of the named set. It
 * replaces the legacy `packages/extension/src/features/ui-tokens.ts`
 * constants (the M29 deletion box, tracked as
 * `dep-ui-tokens-legacy-constants` in the M196 registry): same shipped
 * values, so the 19-surface migration onto `var(--vx-…)` is mechanical,
 * now generated into `tokens.css` like the colors (one parse, three
 * themes, shadow-tree arms).
 *
 * Spacing deliberately stays per-surface `px`: the surfaces' padding/gap
 * values share no scale (1–20 px, irregular — measured across the migration
 * set), so a "spacing token" here would be an unused constant, not a
 * measured design decision. Revisit with M30's component audits if a scale
 * emerges.
 */

/** The UI font stacks (the legacy UI_FONT_SANS / UI_FONT_MONO values). */
export const FONT_SANS =
  "'Google Sans', -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif"

export const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'

/** Corner radii (the legacy UI_RADII values), `--vx-radius-<kebab>`. */
export const RADII = {
  pill: '999px',
  panel: '22px',
  card: '16px',
  row: '11px',
  chip: '8px',
} as const

/** Elevation shadows (the legacy UI_SHADOWS values), `--vx-shadow-<kebab>`. */
export const SHADOWS = {
  popover: '0 20px 48px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.06)',
  floating: '0 12px 32px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.05)',
  subtle: '0 1px 2px rgba(60, 64, 67, 0.06)',
} as const

export type RadiusName = keyof typeof RADII
export type ShadowName = keyof typeof SHADOWS
