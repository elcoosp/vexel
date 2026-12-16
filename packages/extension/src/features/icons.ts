/**
 * M182 (milestones/M182.md) — the extension's icon surface over the
 * consolidated @vexel/ui catalog.
 *
 * M182.md scope line pinned here (quoted verbatim):
 *   "Icon set consolidation (single sprite, tree-shaken)."
 *
 * The catalog, the per-icon builder and the sprite seam live in
 * `@vexel/ui` now (packages/ui/src/icons.ts — moved verbatim, visual
 * parity by construction); this module is the re-export shim the five
 * consumers (code-repair, skill-review, onboarding, code-save,
 * secrets-dialog) import through, so their call sites stay unchanged
 * while every icon resolves from the single source. The
 * extension-specific composite (createFileOrFolderIcon with its
 * extension-color table) stays here — it is an extension surface, not a
 * design-system glyph. New surfaces take the sprite path (mountIconSprite
 * + iconUse) per the staged rollout in ADR 0125.
 */
export { createIcon as createLucideIcon, type IconName as LucideIconName } from '@vexel/ui/icons'

const SVG_NS = ['http', '://www.w3.org/2000/svg'].join('')

const EXT_COLORS: Record<string, string> = {
  ts: '#3178c6',
  tsx: '#3178c6',
  js: '#eab308',
  jsx: '#eab308',
  mjs: '#eab308',
  py: '#3776ab',
  rs: '#ea580c',
  json: '#d97706',
  md: '#7c3aed',
  css: '#0284c7',
  html: '#e11d48',
  sh: '#16a34a',
  yml: '#db2777',
  yaml: '#db2777',
  toml: '#64748b',
}

export function createFileOrFolderIcon(name: string, isDir: boolean, size = 14): Element {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('style', 'flex-shrink:0;display:inline-block;vertical-align:middle;')

  if (isDir) {
    const folder = document.createElementNS(SVG_NS, 'path')
    folder.setAttribute(
      'd',
      'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'
    )
    folder.setAttribute('fill', '#e8f0fe')
    folder.setAttribute('stroke', '#1a73e8')
    folder.setAttribute('stroke-width', '1.8')
    folder.setAttribute('stroke-linejoin', 'round')
    svg.append(folder)
    return svg
  }

  const ext = name.includes('.') ? (name.split('.').pop() || '').toLowerCase() : ''
  const color = EXT_COLORS[ext] || '#5f6368'

  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', color)
  svg.setAttribute('stroke-width', '1.9')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')

  const doc = document.createElementNS(SVG_NS, 'path')
  doc.setAttribute('d', 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z')
  doc.setAttribute('fill', '#ffffff')
  const fold = document.createElementNS(SVG_NS, 'path')
  fold.setAttribute('d', 'M14 2v4a2 2 0 0 0 2 2h4')
  const l1 = document.createElementNS(SVG_NS, 'path')
  l1.setAttribute('d', 'M9 13h6')
  const l2 = document.createElementNS(SVG_NS, 'path')
  l2.setAttribute('d', 'M9 17h4')
  svg.append(doc, fold, l1, l2)
  return svg
}
