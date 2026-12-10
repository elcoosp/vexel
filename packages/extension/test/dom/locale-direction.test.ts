/**
 * M173 (milestones/M173.md) — RTL wiring and the logical-properties guard.
 *
 * Pinned acceptance criterion (quoted verbatim):
 *   "≥ 24 locales ≥ 95% translated; RTL visual tests pass."
 * Scope line (quoted verbatim):
 *   "RTL layout in all components via logical properties."
 *
 * Two layers:
 *  1. The direction seam — applyLocaleDirection sets `dir` on the
 *     extension-owned documents (popup, options, fs-host window) and
 *     localeDirAttribute answers the attribute for Vexel's Shadow-DOM
 *     hosts. The host PAGE document is never touched (M0 discipline:
 *     Vexel UI rides data-vexel-ui wrappers and shadow boundaries).
 *  2. The CSS guard — Vexel's shipped component CSS (extension surfaces +
 *     @vexel/ui) contains no physical margin/padding/inset/border
 *     left/right declarations; logical properties flip automatically under
 *     dir="rtl", physical ones would not.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyLocaleDirection, localeDirAttribute } from '../../src/i18n'

describe('M173 — direction seam', () => {
  it('localeDirAttribute answers rtl exactly for the RTL locales', () => {
    expect(localeDirAttribute('ar')).toBe('rtl')
    expect(localeDirAttribute('he')).toBe('rtl')
    expect(localeDirAttribute('de')).toBe('ltr')
    expect(localeDirAttribute('ja')).toBe('ltr')
    expect(localeDirAttribute('ar-EG')).toBe('rtl')
  })

  it('applyLocaleDirection sets dir on the extension-owned document only', () => {
    applyLocaleDirection('ar', document)
    expect(document.documentElement.getAttribute('dir')).toBe('rtl')
    applyLocaleDirection('de', document)
    expect(document.documentElement.getAttribute('dir')).toBe('ltr')
    applyLocaleDirection('he', document)
    expect(document.documentElement.getAttribute('dir')).toBe('rtl')
  })

  it('shadow hosts get the attribute through localeDirAttribute', () => {
    const host = document.createElement('div')
    host.setAttribute('dir', localeDirAttribute('ar'))
    expect(host.getAttribute('dir')).toBe('rtl')
    host.setAttribute('dir', localeDirAttribute('ja'))
    expect(host.getAttribute('dir')).toBe('ltr')
  })
})

describe('M173 — shipped CSS uses logical properties (RTL flips by construction)', () => {
  const CSS_ROOTS = [
    path.resolve(import.meta.dirname, '../../src'),
    path.resolve(import.meta.dirname, '../../../ui/src'),
  ]
  const PHYSICAL = /(?<![-\w])(margin|padding|inset|border)-(left|right)(-\w+)?\s*:/g

  it('no physical left/right box properties in component CSS strings', () => {
    const offenders: string[] = []
    const scan = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'locales') continue
          scan(full)
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8')
          for (const match of text.matchAll(PHYSICAL)) {
            offenders.push(`${path.relative(process.cwd(), full)}: ${match[0].trim()}`)
          }
        }
      }
    }
    for (const root of CSS_ROOTS) scan(root)
    expect(offenders, offenders.join('\n')).toEqual([])
  })
})
