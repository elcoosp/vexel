/**
 * M182 (milestones/M182.md) — Design language v2: iconography and state
 * illustrations (the DOM half; runs in the ui-dom project).
 *
 * Acceptance criterion pinned here, quoted verbatim from
 * milestones/M182.md:
 *   - "Consistent iconography across surfaces." → ONE icon catalog in
 *     @vexel/ui (moved verbatim from the extension's features/icons.ts —
 *     the five consumers now import the single source through the shim),
 *     one sprite document with one <symbol> per icon, and the audit that
 *     proves symbol/shape parity with the per-icon builder.
 *
 * Scope items under test (M182.md §Scope — tasks):
 *   - "Icon set consolidation (single sprite, tree-shaken)." → icons.ts:
 *     the catalog (17 Lucide shapes), iconSprite() (one display:none
 *     <svg> with a <symbol id="vx-icon-*"> per icon), iconUse(name)
 *     referencing it (features stop inlining shapes), mountIconSprite
 *     (idempotent per document), and auditIconSprite (one symbol per
 *     icon, same shape count as the builder — the consistency AC as
 *     code). The @vexel/ui package is sideEffects:false; the sprite path
 *     is the tree-shaken render.
 *   - "Empty/error/success state illustrations." → state-illustrations.ts:
 *     the three-state catalog drawn from the SAME design vocabulary
 *     (24×24 line-art, stroke = currentColor so the M29 token roles
 *     decide the color), caller-supplied localized labels (role="img" +
 *     aria-label when labeled, aria-hidden decorative otherwise) — i18n
 *     stays with the caller per the components' label convention, so the
 *     labels extract through the extension's lingui catalogs like every
 *     other user-facing string.
 *
 * The pure microcopy half lives in test/microcopy.test.ts (unit project).
 */
import { describe, expect, it } from 'vitest'
import {
  ICON_NAMES,
  auditIconSprite,
  createIcon,
  iconSprite,
  iconUse,
  mountIconSprite,
} from '../../src/icons.ts'
import { STATE_ILLUSTRATION_IDS, createStateIllustration } from '../../src/state-illustrations.ts'

describe('M182 — icon set consolidation (single sprite, tree-shaken)', () => {
  it('the catalog is the single source: every consumer-facing name has shapes', () => {
    // The 17 inventoried Lucide icons (moved verbatim from
    // packages/extension/src/features/icons.ts — the pre-M182 home).
    expect(ICON_NAMES).toHaveLength(17)
    for (const name of ICON_NAMES) {
      expect(createIcon(name).tagName.toLowerCase()).toBe('svg')
    }
  })

  it('the sprite carries exactly one <symbol> per icon with the same shapes', () => {
    const sprite = iconSprite()
    const symbols = [...sprite.querySelectorAll('symbol')]
    expect(symbols).toHaveLength(ICON_NAMES.length)
    const audit = auditIconSprite()
    expect(audit.ok).toBe(true)
    expect(audit.issues).toEqual([])
  })

  it('iconUse references the shared sprite by id (no shape duplication)', () => {
    const use = iconUse('check', 14)
    const ref = use.querySelector('use')?.getAttribute('href')
    expect(ref).toBe('#vx-icon-check')
    // The reference resolves against the sprite's symbol ids.
    const sprite = iconSprite()
    expect(sprite.querySelector(ref!)).toBeTruthy()
  })

  it('mountIconSprite is idempotent — one sprite per document', () => {
    const host = document.createElement('div')
    mountIconSprite(host)
    mountIconSprite(host)
    expect(host.querySelectorAll('[data-vexel-icon-sprite]')).toHaveLength(1)
  })

  it('createIcon keeps the builder contract (stroke defaults to currentColor)', () => {
    const icon = createIcon('copy', 13)
    expect(icon.getAttribute('stroke')).toBe('currentColor')
    expect(icon.getAttribute('viewBox')).toBe('0 0 24 24')
  })

  it('unknown icon names fail fast, never render an empty svg', () => {
    expect(() => createIcon('not-an-icon' as never)).toThrow(/not-an-icon/)
  })
})

describe('M182 — empty/error/success state illustrations', () => {
  it('the catalog is exactly the three reviewed states', () => {
    expect([...STATE_ILLUSTRATION_IDS].sort()).toEqual(['empty', 'error', 'success'].sort())
  })

  it('a labeled illustration is role=img with the caller-supplied label', () => {
    const illo = createStateIllustration('empty', { label: 'No saved threads yet' })
    expect(illo.getAttribute('role')).toBe('img')
    expect(illo.getAttribute('aria-label')).toBe('No saved threads yet')
  })

  it('an unlabeled illustration is decorative (aria-hidden), never a silent img', () => {
    const illo = createStateIllustration('error')
    expect(illo.getAttribute('aria-hidden')).toBe('true')
    expect(illo.getAttribute('role')).toBeNull()
  })

  it('strokes ride currentColor so the M29 token roles decide the color', () => {
    for (const id of STATE_ILLUSTRATION_IDS) {
      const illo = createStateIllustration(id)
      expect(illo.getAttribute('stroke'), id).toBe('currentColor')
    }
  })

  it('unknown illustration ids fail fast', () => {
    expect(() => createStateIllustration('loading' as never)).toThrow(/loading/)
  })
})
