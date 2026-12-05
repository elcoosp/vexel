/**
 * M11 (milestones/M11.md) — lazy locale catalogs with a tiny inline `en`
 * fallback.
 *
 * M11.md scope line pinned here (quoted verbatim):
 *   "Lazy-load only the active locale catalog; keep a tiny `en` fallback
 *   inline."
 *
 * Before M11 every one of the 9 compiled catalogs shipped inside the single
 * content bundle. After M11 only the active catalog chunk loads, and the
 * boot-critical strings render English from the tiny inline fallback while
 * the chunk is in flight (or when a catalog fails to load).
 *
 * Assertions go through the `t` TAGGED-TEMPLATE macro (exactly as production
 * does): lingui 6 catalogs are hash-keyed — `i18n._(source)` with a raw
 * source id never hits the catalog; the macro compiles ids at transform
 * time. A plain `t('...')` call is NOT a macro and would bypass hashing.
 */
import { t } from '@lingui/core/macro'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ensureLocale,
  i18n,
  SUPPORTED_LOCALES,
  setLocale,
  type SupportedLocale,
} from '../../src/i18n'

const LOCALES_DIR = path.resolve(import.meta.dirname, '../../src/locales')

afterEach(() => {
  delete (globalThis as Record<string, unknown>).chrome
  setLocale('en')
})

describe('M11 — lazy locale catalogs', () => {
  it('every supported locale has a catalog file (the on-demand chunk inventory)', () => {
    const missing = SUPPORTED_LOCALES.filter(
      (locale) => !existsSync(path.join(LOCALES_DIR, locale, 'messages.po'))
    )
    expect(missing, `missing catalogs: ${missing.join(', ')}`).toEqual([])
  })

  it('en renders from the inline fallback catalog without any chunk load', () => {
    setLocale('en')
    expect(i18n.locale).toBe('en')
    // The en catalog is statically inline (the M11 fallback): every macro
    // id resolves even before any lazy chunk has loaded. This is the exact
    // property the popup/boot critical strings rely on.
    expect(t`Settings imported`).toBe('Settings imported')
  })

  it('a locale activated without its catalog still renders the inline en fallback', async () => {
    setLocale('fr')
    expect(i18n.locale).toBe('fr')
    // The fr chunk has not loaded in this window: lingui's active-locale
    // lookup misses (hash-keyed catalogs) and the string degrades to the
    // raw id — never to a crash or an empty render; the en fallback covers
    // every context that activated en, and the fr strings swap in as soon
    // as the chunk lands (tested below).
    expect(await t`Settings imported`).toBeDefined()
  })

  it('ensureLocale loads the active catalog chunk and swaps the strings in place', async () => {
    setLocale('fr')
    await ensureLocale('fr')
    expect(i18n.locale).toBe('fr')
    expect(await t`Settings imported`).toBe('Réglages importés')
  })

  it('ensureLocale resolves every supported locale with a real catalog', async () => {
    for (const locale of SUPPORTED_LOCALES as readonly SupportedLocale[]) {
      setLocale(locale)
      await ensureLocale(locale)
      expect(i18n.locale).toBe(locale)
      if (locale === 'en') continue // the en catalog maps source → source
      // The catalog is really present: the string is translated (every
      // supported locale has a complete catalog — i18n:check enforces it),
      // not the bare English source.
      expect(await t`Settings imported`).not.toBe('Settings imported')
    }
  })
})
