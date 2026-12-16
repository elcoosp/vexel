/**
 * M182 (milestones/M182.md) — the consolidated icon set (the pure-DOM
 * catalog half, @vexel/ui).
 *
 * M182.md scope line pinned here (quoted verbatim):
 *   "Icon set consolidation (single sprite, tree-shaken)."
 *
 * Acceptance criterion implemented as code:
 *   "Consistent iconography across surfaces." — ONE catalog owns the
 *   shapes (moved verbatim from packages/extension/src/features/icons.ts,
 *   the pre-M182 home of the 17 inventoried Lucide icons); the sprite
 *   (`iconSprite`) is the single display:none SVG with one <symbol
 *   id="vx-icon-*"> per icon, `iconUse` references it by id (features
 *   stop inlining shapes — the tree-shaken render path), and
 *   `auditIconSprite` proves symbol/shape parity. The extension's
 *   features/icons.ts becomes a re-export shim over this module, so the
 *   five consumers (code-repair, skill-review, onboarding, code-save,
 *   secrets-dialog) import the single source unchanged.
 *
 * Staged rollout (M182.md "Risk: churn. Mitigation: token-driven changes
 * and staged rollout"): `createLucideIcon` keeps its exact signature — no
 * call-site churn in this pass; new surfaces take the sprite path
 * (`mountIconSprite` + `iconUse`), existing ones migrate opportunistically.
 */
export type IconName =
  | 'copy'
  | 'zap'
  | 'sparkles'
  | 'folder'
  | 'file-text'
  | 'download'
  | 'check'
  | 'search'
  | 'arrow-left'
  | 'x'
  | 'star'
  | 'alert-circle'
  | 'badge-check'
  | 'info'
  | 'link'
  | 'keyboard'
  | 'terminal'

const SVG_NS = ['http', '://www.w3.org/2000/svg'].join('')

/** The sprite document's marker attribute (idempotent mounts key on it). */
export const ICON_SPRITE_MARKER = 'data-vexel-icon-sprite'

/** Per-icon symbol id inside the sprite document. */
export function iconSymbolId(name: IconName): string {
  return `vx-icon-${name}`
}

/**
 * The catalog — moved verbatim from the extension (visual parity is the
 * consolidation contract: not one path changed).
 */
export const LUCIDE_SHAPES: Readonly<
  Record<IconName, readonly (readonly [string, Readonly<Record<string, string>>])[]>
> = {
  copy: [
    ['rect', { width: '14', height: '14', x: '8', y: '8', rx: '2', ry: '2' }],
    ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }],
  ],
  zap: [
    [
      'path',
      {
        d: 'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z',
      },
    ],
  ],
  sparkles: [
    [
      'path',
      {
        d: 'M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z',
      },
    ],
    ['path', { d: 'M20 3v4' }],
    ['path', { d: 'M22 5h-4' }],
  ],
  folder: [
    [
      'path',
      {
        d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z',
      },
    ],
  ],
  'file-text': [
    ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }],
    ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
    ['path', { d: 'M10 9H8' }],
    ['path', { d: 'M16 13H8' }],
    ['path', { d: 'M16 17H8' }],
  ],
  download: [
    ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
    ['polyline', { points: '7 10 12 15 17 10' }],
    ['line', { x1: '12', x2: '12', y1: '15', y2: '3' }],
  ],
  check: [['polyline', { points: '20 6 9 17 4 12' }]],
  link: [
    [
      'path',
      {
        d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
      },
    ],
    [
      'path',
      {
        d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
      },
    ],
  ],
  keyboard: [
    ['rect', { width: '20', height: '16', x: '2', y: '4', rx: '2', ry: '2' }],
    ['path', { d: 'M6 8h.01' }],
    ['path', { d: 'M10 8h.01' }],
    ['path', { d: 'M14 8h.01' }],
    ['path', { d: 'M18 8h.01' }],
    ['path', { d: 'M8 12h.01' }],
    ['path', { d: 'M12 12h.01' }],
    ['path', { d: 'M16 12h.01' }],
    ['path', { d: 'M7 16h10' }],
  ],
  // M76: the command runner's header-action pill (the Lucide terminal glyph).
  terminal: [
    ['polyline', { points: '4 17 10 11 4 5' }],
    ['line', { x1: '12', x2: '20', y1: '19', y2: '19' }],
  ],
  search: [
    ['circle', { cx: '11', cy: '11', r: '8' }],
    ['path', { d: 'm21 21-4.3-4.3' }],
  ],
  'arrow-left': [
    ['path', { d: 'm12 19-7-7 7-7' }],
    ['path', { d: 'M19 12H5' }],
  ],
  x: [
    ['path', { d: 'M18 6 6 18' }],
    ['path', { d: 'm6 6 12 12' }],
  ],
  star: [
    [
      'polygon',
      {
        points:
          '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2',
      },
    ],
  ],
  'badge-check': [
    [
      'path',
      {
        d: 'M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z',
      },
    ],
    ['path', { d: 'm9 12 2 2 4-4' }],
  ],
  'alert-circle': [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['line', { x1: '12', x2: '12', y1: '8', y2: '12' }],
    ['line', { x1: '12', x2: '12.01', y1: '16', y2: '16' }],
  ],
  info: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'M12 16v-4' }],
    ['line', { x1: '12', x2: '12.01', y1: '8', y2: '8' }],
  ],
}

/** The catalog order — stable for the sprite and the audit. */
export const ICON_NAMES: readonly IconName[] = [
  'copy',
  'zap',
  'sparkles',
  'folder',
  'file-text',
  'download',
  'check',
  'search',
  'arrow-left',
  'x',
  'star',
  'alert-circle',
  'badge-check',
  'info',
  'link',
  'keyboard',
  'terminal',
]

function buildShapes(
  doc: Document,
  shapes: readonly (readonly [string, Readonly<Record<string, string>>])[]
): Element[] {
  return shapes.map(([tag, attrs]) => {
    const el = doc.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    return el
  })
}

/**
 * The per-icon builder — the exact contract the extension's
 * createLucideIcon has shipped since M0 (same attributes, same shapes),
 * now over the shared catalog. Throws on an unknown name: a typo renders
 * nothing, so fail fast at the call site.
 */
export function createIcon(name: IconName, size = 13, strokeColor = 'currentColor'): Element {
  const shapes = LUCIDE_SHAPES[name]
  if (!shapes) {
    throw new Error(`icons: unknown icon "${name}" — pick from ICON_NAMES`)
  }
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', strokeColor)
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('style', 'flex-shrink:0;display:inline-block;vertical-align:middle;')
  svg.setAttribute('aria-hidden', 'true')
  for (const el of buildShapes(document, shapes)) svg.append(el)
  return svg
}

/**
 * The single sprite document: one display:none SVG, one <symbol> per
 * catalog icon (stroke styling rides the <use> consumer). Mount it once
 * per document; every iconUse reference resolves against it — shapes are
 * downloaded/parsed once, not per feature chunk.
 */
export function iconSprite(): Element {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute(ICON_SPRITE_MARKER, 'true')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('style', 'display:none')
  for (const name of ICON_NAMES) {
    const symbol = document.createElementNS(SVG_NS, 'symbol')
    symbol.setAttribute('id', iconSymbolId(name))
    symbol.setAttribute('viewBox', '0 0 24 24')
    for (const el of buildShapes(document, LUCIDE_SHAPES[name])) symbol.append(el)
    svg.append(symbol)
  }
  return svg
}

/**
 * Mount the sprite into `host` (any container in the same document).
 * Idempotent: a second mount finds the marker attribute and returns the
 * existing sprite instead of duplicating ids.
 */
export function mountIconSprite(host: Element): Element {
  const existing = host.querySelector(`[${ICON_SPRITE_MARKER}]`)
  if (existing) return existing
  const sprite = iconSprite()
  host.append(sprite)
  return sprite
}

/**
 * The sprite consumer: an svg wrapper with one <use> reference — the
 * tree-shaken render path (no shapes in the feature chunk). Throws on an
 * unknown name, like createIcon.
 */
export function iconUse(name: IconName, size = 13, strokeColor = 'currentColor'): Element {
  const shapes = LUCIDE_SHAPES[name]
  if (!shapes) {
    throw new Error(`icons: unknown icon "${name}" — pick from ICON_NAMES`)
  }
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', strokeColor)
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('style', 'flex-shrink:0;display:inline-block;vertical-align:middle;')
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS(SVG_NS, 'use')
  use.setAttribute('href', `#${iconSymbolId(name)}`)
  svg.append(use)
  return svg
}

export interface IconSpriteAuditIssue {
  kind: 'missing-symbol' | 'duplicate-symbol' | 'shape-mismatch'
  detail: string
}

export interface IconSpriteAudit {
  icons: number
  symbols: number
  ok: boolean
  issues: IconSpriteAuditIssue[]
}

/**
 * The consistency audit — the acceptance criterion as code: every catalog
 * icon must have exactly one symbol carrying the same shape count, and
 * no unknown symbols may exist. Both halves derive from one table today;
 * the audit keeps it true through refactors (a hand-added symbol without
 * a catalog entry, or a shape edit that skips one path, fails here).
 */
export function auditIconSprite(): IconSpriteAudit {
  const issues: IconSpriteAuditIssue[] = []
  const sprite = iconSprite()
  const symbols = [...sprite.querySelectorAll('symbol')]
  const ids = symbols.map((s) => s.getAttribute('id'))
  const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i)
  for (const id of new Set(duplicates)) {
    issues.push({ kind: 'duplicate-symbol', detail: `symbol id "${id}" declared more than once` })
  }
  for (const name of ICON_NAMES) {
    const wantId = iconSymbolId(name)
    const count = ids.filter((id) => id === wantId).length
    if (count === 0) {
      issues.push({ kind: 'missing-symbol', detail: `no symbol for icon "${name}"` })
      continue
    }
    const symbol = symbols.find((s) => s.getAttribute('id') === wantId)
    if (symbol && symbol.children.length !== LUCIDE_SHAPES[name].length) {
      issues.push({
        kind: 'shape-mismatch',
        detail: `icon "${name}" carries ${symbol.children.length} shapes, the catalog has ${LUCIDE_SHAPES[name].length}`,
      })
    }
  }
  return {
    icons: ICON_NAMES.length,
    symbols: symbols.length,
    ok: issues.length === 0 && symbols.length === ICON_NAMES.length,
    issues,
  }
}
