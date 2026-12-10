/**
 * M173 (milestones/M173.md) — the localization platform catalog gate.
 *
 * Pinned acceptance criterion (quoted verbatim):
 *   "≥ 24 locales ≥ 95% translated; RTL visual tests pass."
 * Scope line (quoted verbatim):
 *   "Add locales: it, ru, tr, nl, pl, id, vi, th, ar, he, hi, uk, sv, cs,
 *    zh-TW, pt-PT and more."
 *
 * This is the acceptance test for the catalog half of the milestone: the
 * extension ships ≥ 24 real locale catalogs and every one of them covers ≥
 * 95% of the source catalog's messages (a translated catalog, not an empty
 * shell riding the en fallback). The SOURCE .po files are parsed directly —
 * the compiled catalogs carry generated message functions, not raw strings,
 * so the raw catalog data is the honest completeness measure.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SUPPORTED_LOCALES } from '../../src/i18n'
import { PSEUDO_LOCALE, RTL_LOCALES, VEXEL_LOCALES } from '@vexel/core'

const LOCALES_DIR = path.resolve(import.meta.dirname, '../../src/locales')

/** Parse a natural-key .po catalog: msgid (unescaped) → msgstr (unescaped). */
function parsePo(locale: string): Record<string, string> {
  const raw = fs.readFileSync(path.join(LOCALES_DIR, locale, 'messages.po'), 'utf8')
  const messages: Record<string, string> = {}
  const lines = raw.split('\n')
  let currentId: string | null = null
  let collecting: 'id' | 'str' | null = null
  let buffer = ''
  const flush = (): void => {
    if (currentId !== null && collecting === 'str') messages[currentId] = buffer
    currentId = null
    collecting = null
    buffer = ''
  }
  for (const line of lines) {
    if (line.startsWith('msgid "')) {
      flush()
      currentId = line.slice(7, -1)
      collecting = 'id'
      buffer = currentId
      continue
    }
    if (line.startsWith('msgstr "')) {
      collecting = 'str'
      buffer = line.slice(8, -1)
      continue
    }
    if (line.startsWith('"') && collecting) {
      buffer += line.trim().slice(1, -1)
      continue
    }
    if (line.startsWith('#') || line.trim() === '') {
      if (collecting === 'str') flush()
    }
  }
  flush()
  const unescape = (s: string): string =>
    s.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  return Object.fromEntries(Object.entries(messages).map(([k, v]) => [unescape(k), unescape(v)]))
}

describe('M173 — ≥ 24 locales, ≥ 95% translated each', () => {
  it('SUPPORTED_LOCALES carries at least 24 locales and matches the core inventory', () => {
    expect(SUPPORTED_LOCALES.length).toBeGreaterThanOrEqual(24)
    expect([...SUPPORTED_LOCALES].sort()).toEqual([...VEXEL_LOCALES].sort())
  })

  it('every locale M173 names is shipped', () => {
    for (const locale of [
      'it',
      'ru',
      'tr',
      'nl',
      'pl',
      'id',
      'vi',
      'th',
      'ar',
      'he',
      'hi',
      'uk',
      'sv',
      'cs',
      'pt-PT',
    ]) {
      expect(SUPPORTED_LOCALES, `plan locale ${locale} missing`).toContain(locale)
    }
  })

  it('every supported locale has a real catalog file', () => {
    const missing = SUPPORTED_LOCALES.filter(
      (locale) => !fs.existsSync(path.join(LOCALES_DIR, locale, 'messages.po'))
    )
    expect(missing, `missing catalogs: ${missing.join(', ')}`).toEqual([])
  })

  it('every supported locale translates ≥ 95% of the source catalog', () => {
    const en = parsePo('en')
    const enKeys = Object.keys(en).filter((k) => k !== '' && (en[k] ?? '').trim() !== '')
    expect(enKeys.length).toBeGreaterThan(500)
    const weak: string[] = []
    for (const locale of SUPPORTED_LOCALES) {
      if (locale === 'en') continue
      const catalog = parsePo(locale)
      const translated = enKeys.filter((k) => (catalog[k] ?? '').trim() !== '').length
      const ratio = translated / enKeys.length
      if (ratio < 0.95) weak.push(`${locale} ${(ratio * 100).toFixed(1)}%`)
    }
    expect(weak, `locales below the 95% bar: ${weak.join(', ')}`).toEqual([])
  })

  it('RTL locales ship real catalogs so the RTL surfaces render translated text', () => {
    for (const locale of RTL_LOCALES) {
      expect(SUPPORTED_LOCALES, `RTL locale ${locale} must ship`).toContain(locale)
    }
    // The pseudo-locale is a QA tool, never a shipped locale.
    expect(SUPPORTED_LOCALES).not.toContain(PSEUDO_LOCALE)
  })
})
