/**
 * M173 (milestones/M173.md) — ICU plural validation over the REAL catalogs.
 *
 * Pinned scope line (quoted verbatim):
 *   "Pseudo-locale and long-string tests; ICU plural validation."
 *
 * Every shipped catalog is validated against @vexel/core's ICU validator:
 * balanced braces, placeholders the source uses are present, plural
 * skeletons pair with the source and carry EVERY cardinal category the
 * locale can select at runtime (CLDR table baked in core, cross-checked
 * against Intl.PluralRules in core's locale.test.ts). This is what lets a
 * ru user hit "few"/"many" or an ar user hit "zero" without a runtime
 * format error. The SOURCE .po files are parsed directly — compiled
 * catalogs carry generated message functions, not raw ICU strings.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateIcuMessages } from '@vexel/core'
import { SUPPORTED_LOCALES } from '../../src/i18n'

const LOCALES_DIR = path.resolve(import.meta.dirname, '../../src/locales')

/** Minimal natural-key .po parser (msgid → msgstr), enough for validation. */
function parsePo(locale: string): Record<string, string> {
  const raw = fs.readFileSync(path.join(LOCALES_DIR, locale, 'messages.po'), 'utf8')
  const out: Array<[string, string]> = []
  const lines = raw.split('\n')
  let id = ''
  let str = ''
  let inStr = false
  for (const line of lines) {
    if (line.startsWith('msgid "')) {
      if (inStr) out.push([id, str])
      id = line.slice(7, -1)
      str = ''
      inStr = false
      continue
    }
    if (line.startsWith('msgstr "')) {
      str = line.slice(8, -1)
      inStr = true
      continue
    }
    if (line.startsWith('"') && inStr) str += line.trim()
  }
  if (inStr) out.push([id, str])
  const unescape = (s: string): string =>
    s.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  return Object.fromEntries(out.map(([k, v]) => [unescape(k), unescape(v)]))
}

describe('M173 — ICU validation over every shipped catalog', () => {
  it('all catalogs pass brace/placeholder/skeleton/plural-category validation', () => {
    const en = parsePo('en')
    const failures: string[] = []
    for (const locale of SUPPORTED_LOCALES) {
      if (locale === 'en') continue
      const catalog = parsePo(locale)
      for (const finding of validateIcuMessages(locale, catalog, en)) {
        failures.push(`${locale} [${finding.code}] ${finding.msgid}: ${finding.detail}`)
      }
    }
    expect(failures, failures.join('\n')).toEqual([])
  })

  it('plural-bearing messages exist in every locale with full category sets', () => {
    // Sanity: the fixture really exercises the plural path (3 plural
    // messages in the source catalog — M173 upgrades fr/es/pt-BR to their
    // full CLDR category sets and bakes ar's six forms).
    let pluralSources = 0
    for (const value of Object.values(parsePo('en'))) {
      if (value.includes('plural,')) pluralSources++
    }
    expect(pluralSources).toBe(3)
    // Each non-English catalog answers the same plural skeletons with all
    // the categories its locale can select — sampled through the validator.
    for (const locale of ['fr', 'es', 'pt-BR', 'ru', 'ar', 'he', 'ja']) {
      const catalog = parsePo(locale)
      const en = parsePo('en')
      const pluralFindings = validateIcuMessages(locale, catalog, en).filter(
        (f) => f.code === 'missing-plural-category' || f.code === 'unknown-plural-category'
      )
      expect(pluralFindings, `${locale} plural categories broken`).toEqual([])
    }
  })
})
