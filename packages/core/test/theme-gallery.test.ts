/**
 * M145 (milestones/M145.md) — "Theme gallery within the store."
 *
 * The gallery rides the store's trust disciplines (the M144 template):
 * a signed static index, a fixed-order automated review and the
 * automation-AND-human decision. The acceptance criterion quoted here
 * is the milestone's first one:
 *
 *   "Invalid-contrast themes cannot be published."
 *
 * — pinned by the `contrast` check blocking the publish review (the
 * contrast report itself is the @vexel/ui validator's, passed in as
 * caller evidence — packages/core imports no @vexel/ui).
 */
import { describe, expect, it } from 'vitest'
import {
  THEME_GALLERY_INDEX_SCHEMA,
  parseThemeGalleryEntry,
  parseThemeGalleryIndex,
  planGalleryDecision,
  planGalleryInstall,
  reviewThemePublication,
  signThemeGalleryIndex,
  verifyThemeGalleryIndex,
  type ThemeGalleryEntry,
  type ThemeGalleryIndexV1,
} from '../src/theme-gallery.ts'

function validEntry(overrides: Partial<ThemeGalleryEntry> = {}): ThemeGalleryEntry {
  return {
    id: 'warm-paper',
    version: '1.0.0',
    themeHash: 'a'.repeat(64),
    author: 'ada@example.test',
    license: 'MIT',
    summary: 'A warm paper-toned light theme.',
    rating: { average: 4.5, count: 12 },
    review: 'approved',
    ...overrides,
  }
}

function validIndex(overrides: Partial<ThemeGalleryIndexV1> = {}): ThemeGalleryIndexV1 {
  return {
    schema: THEME_GALLERY_INDEX_SCHEMA,
    revision: 7,
    generatedAt: 1_700_000_000_000,
    entries: [validEntry()],
    ...overrides,
  }
}

describe('M145 — the vexel.theme-gallery/v1 index parses fail-closed', () => {
  it('accepts a valid index and its entries', () => {
    const parsed = parseThemeGalleryIndex(validIndex())
    expect(parsed.ok).toBe(true)
    const entry = parseThemeGalleryEntry(validEntry())
    expect(entry.ok).toBe(true)
  })

  it('one named violation per rule (schema, revision, entries, entry fields)', () => {
    expect(
      parseThemeGalleryIndex(
        validIndex({ schema: 'vexel.theme-gallery/v2' as unknown as ThemeGalleryIndexV1['schema'] })
      ).ok
    ).toBe(false)
    expect(parseThemeGalleryIndex(validIndex({ revision: 0 })).ok).toBe(false)
    expect(
      parseThemeGalleryIndex(validIndex({ entries: [validEntry({ themeHash: 'xyz' })] })).ok
    ).toBe(false)
    expect(
      parseThemeGalleryIndex(validIndex({ entries: [validEntry({ id: 'Warm Paper' })] })).ok
    ).toBe(false)
  })

  it('rating bounds and review vocabulary are enforced', () => {
    expect(
      parseThemeGalleryIndex(
        validIndex({ entries: [validEntry({ rating: { average: 5.5, count: 1 } })] })
      ).ok
    ).toBe(false)
    expect(
      parseThemeGalleryIndex(
        validIndex({
          entries: [validEntry({ review: 'auto-ok' as unknown as ThemeGalleryEntry['review'] })],
        })
      ).ok
    ).toBe(false)
  })
})

describe('M145 — the gallery index signature (store discipline)', () => {
  const keys = [
    { keyId: 'gallery-2029', material: new TextEncoder().encode('gallery-key-material-1') },
    { keyId: 'gallery-2030', material: new TextEncoder().encode('gallery-key-material-2') },
  ]

  it('sign + verify round-trips and rotates keys', async () => {
    const indexSrc = JSON.stringify(validIndex())
    const signed = await signThemeGalleryIndex(indexSrc, keys[0]!)
    const verdict = await verifyThemeGalleryIndex(indexSrc, signed, keys)
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.keyId).toBe('gallery-2029')
  })

  it('byte drift answers INDEX_MISMATCH before the HMAC is checked', async () => {
    const indexSrc = JSON.stringify(validIndex())
    const signed = await signThemeGalleryIndex(indexSrc, keys[0]!)
    const tampered = indexSrc.replace('4.5', '5.0')
    const verdict = await verifyThemeGalleryIndex(tampered, signed, keys)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.reason).toBe('INDEX_MISMATCH')
  })

  it('unknown keys and foreign algorithms are named', async () => {
    const indexSrc = JSON.stringify(validIndex())
    const signed = await signThemeGalleryIndex(indexSrc, keys[0]!)
    const stranger = [{ keyId: 'nope', material: new TextEncoder().encode('x') }]
    expect((await verifyThemeGalleryIndex(indexSrc, signed, stranger)).ok).toBe(false)
    const badAlgo = { ...signed, algorithm: 'md5' }
    expect((await verifyThemeGalleryIndex(indexSrc, badAlgo, keys)).ok).toBe(false)
  })
})

describe('M145 — publish review (ACCEPTANCE: invalid contrast cannot be published)', () => {
  /** The evidence shape the caller assembles from the @vexel/ui SDK. */
  function evidence(overrides: {
    parseOk?: boolean
    contrastOk?: boolean
    cssOk?: boolean
    personal?: boolean
    license?: string
    author?: string
  }) {
    return {
      theme: {
        id: 'warm-paper',
        version: '1.0.0',
        personal: overrides.personal ?? false,
      },
      parse: { ok: overrides.parseOk ?? true },
      contrast: { ok: overrides.contrastOk ?? true, publishable: overrides.contrastOk ?? true },
      css: { ok: overrides.cssOk ?? true },
      license: overrides.license ?? 'MIT',
      author: overrides.author ?? 'ada@example.test',
    }
  }

  it('a compliant, contrast-clean theme passes every named check', () => {
    const report = reviewThemePublication(evidence({}))
    expect(report.ok).toBe(true)
    expect(report.checks.map((c) => c.id)).toEqual([
      'parse',
      'personal',
      'contrast',
      'css',
      'license',
      'author',
    ])
  })

  it('a low-contrast theme is blocked by the contrast check (named, first failure)', () => {
    const report = reviewThemePublication(evidence({ contrastOk: false }))
    expect(report.ok).toBe(false)
    expect(report.blocked).toBe('contrast')
    const contrast = report.checks.find((c) => c.id === 'contrast')
    expect(contrast?.ok).toBe(false)
  })

  it('a personal theme is never publishable — the gallery distributes shared themes', () => {
    const report = reviewThemePublication(evidence({ personal: true }))
    expect(report.ok).toBe(false)
    expect(report.blocked).toBe('personal')
  })

  it('later checks never mask the first failure', () => {
    const report = reviewThemePublication(evidence({ parseOk: false, cssOk: false }))
    expect(report.blocked).toBe('parse')
  })

  it('the publish decision needs automation AND the human approve', () => {
    const report = reviewThemePublication(evidence({}))
    expect(planGalleryDecision({ report, humanReview: null }).decision).toBe('pending')
    expect(planGalleryDecision({ report, humanReview: 'reject' }).decision).toBe('rejected')
    const approved = planGalleryDecision({ report, humanReview: 'approve' })
    expect(approved.decision).toBe('approved')
    const failed = reviewThemePublication(evidence({ contrastOk: false }))
    expect(planGalleryDecision({ report: failed, humanReview: 'approve' }).decision).toBe(
      'rejected'
    )
  })
})

describe('M145 — the install decision', () => {
  it('an approved entry with a matching hash installs', () => {
    const entry = validEntry()
    const plan = planGalleryInstall({ entry, themeHash: 'a'.repeat(64) })
    expect(plan.ok).toBe(true)
  })

  it('pending/rejected entries and hash mismatches refuse with named reasons', () => {
    expect(
      planGalleryInstall({ entry: validEntry({ review: 'pending' }), themeHash: 'a'.repeat(64) })
    ).toEqual({ ok: false, reason: 'review' })
    expect(
      planGalleryInstall({ entry: validEntry({ review: 'rejected' }), themeHash: 'a'.repeat(64) })
    ).toEqual({ ok: false, reason: 'review' })
    expect(planGalleryInstall({ entry: validEntry(), themeHash: 'b'.repeat(64) })).toEqual({
      ok: false,
      reason: 'hash-mismatch',
    })
  })
})
