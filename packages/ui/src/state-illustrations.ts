/**
 * M182 (milestones/M182.md) — the empty/error/success state
 * illustrations (@vexel/ui).
 *
 * M182.md scope line pinned here (quoted verbatim):
 *   "Empty/error/success state illustrations."
 *
 * The catalog draws from the SAME design vocabulary as the icon set
 * (icons.ts): 24×24 line-art, stroke-width 2, round caps/joins, and
 * stroke = currentColor so the M29 semantic token roles decide the color
 * per surface (never a hardcoded hex — the brand is the token layer).
 * Shapes reuse the catalog where an illustration shares a glyph (the
 * empty state's folder, the success state's badge-check) and extend it
 * where the state needs its own figure (the error state's alert
 * triangle).
 *
 * Accessibility contract (the M31/M182 a11y bar): a caller-supplied
 * label makes the illustration `role="img"` with `aria-label` — labels
 * are localized by the CALLER through the extension's lingui catalogs,
 * the same convention the components use; without a label the
 * illustration is decorative (`aria-hidden`), never a silent img.
 */
import { LUCIDE_SHAPES, type IconName } from './icons.ts'

const SVG_NS = ['http', '://www.w3.org/2000/svg'].join('')

export const STATE_ILLUSTRATION_IDS = ['empty', 'error', 'success'] as const

export type StateIllustrationId = (typeof STATE_ILLUSTRATION_IDS)[number]

type Shape = readonly [string, Readonly<Record<string, string>>]

/** Shapes shared with the icon catalog, referenced by name (no copies). */
const CATALOG_GLYPHS: Readonly<Record<string, readonly Shape[]>> = {
  folder: LUCIDE_SHAPES['folder' satisfies IconName],
  'badge-check': LUCIDE_SHAPES['badge-check' satisfies IconName],
  'file-text': LUCIDE_SHAPES['file-text' satisfies IconName],
}

/**
 * The three state figures. The empty state is a folder over two content
 * dashes (nothing to show); the error state is the alert triangle with
 * its exclamation line; the success state is the badge-check verbatim
 * from the catalog.
 */
const STATE_SHAPES: Readonly<Record<StateIllustrationId, readonly Shape[]>> = {
  empty: [...CATALOG_GLYPHS.folder, ['path', { d: 'M8 13h8' }], ['path', { d: 'M8 17h5' }]],
  error: [
    ['path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z' }],
    ['line', { x1: '12', y1: '9', x2: '12', y2: '13' }],
    ['line', { x1: '12', y1: '17', x2: '12.01', y2: '17' }],
  ],
  success: CATALOG_GLYPHS['badge-check'],
}

export interface StateIllustrationOptions {
  /**
   * The caller-localized accessible name. Present → role="img" +
   * aria-label; absent → the illustration is decorative (aria-hidden).
   */
  label?: string
  /** Rendered width/height in px (default 40 — illustrations, not icons). */
  size?: number
}

/**
 * Build one state illustration. Throws on an unknown id: a state typo
 * renders nothing, so fail fast at the call site.
 */
export function createStateIllustration(
  id: StateIllustrationId,
  opts: StateIllustrationOptions = {}
): Element {
  const shapes = STATE_SHAPES[id]
  if (!shapes) {
    throw new Error(
      `state-illustrations: unknown illustration "${id}" — pick from STATE_ILLUSTRATION_IDS`
    )
  }
  const size = opts.size ?? 40
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  // The brand decision: color rides the caller's token scope (the M29
  // semantic roles), never a hardcoded hex.
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('style', 'flex-shrink:0;display:block;')
  if (opts.label) {
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', opts.label)
  } else {
    svg.setAttribute('aria-hidden', 'true')
  }
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    svg.append(el)
  }
  return svg
}
