/**
 * M173 (milestones/M173.md) — the localization platform: fallback chains,
 * variant detection, RTL, pseudo-locale, ICU plural validation.
 *
 * Pinned acceptance criteria and scope lines (quoted verbatim from
 * milestones/M173.md):
 *   "Locale fallback chain and variant detection fixes."      → this file
 *   "Pseudo-locale and long-string tests; ICU plural validation." → here
 *   "RTL layout in all components via logical properties."    → isRtlLocale
 *                                                               + the dom
 *                                                               CSS guard
 *   "Variant detection correct on a matrix."                  → chain matrix
 * BUG-32 discipline (M0.md): "`pt-*` always maps to pt-BR and `zh-*` always
 * to zh-CN (zh-TW/zh-HK and pt-PT users get the wrong script/variant)" —
 * matching follows SCRIPT, never a two-letter prefix shortcut. M173 adds a
 * dedicated pt-PT catalog, so `pt-PT` becomes first-class and the other
 * `pt-*` variants keep the pt-BR Latin-script fallback.
 */
import { describe, expect, it } from 'vitest'
import {
  PSEUDO_LOCALE,
  RTL_LOCALES,
  VEXEL_LOCALES,
  applyPseudoLocale,
  detectBestLocale,
  isRtlLocale,
  normalizeBcp47Tag,
  pluralCategories,
  resolveLocaleChain,
  transformPseudoLocaleText,
  validateIcuMessages,
} from '../src/locale.ts'

describe('M173 — locale inventory (≥ 24 locales per the roadmap P5 exit bar)', () => {
  it('supports at least 24 locales', () => {
    expect(VEXEL_LOCALES.length).toBeGreaterThanOrEqual(24)
  })

  it('includes every locale M173 names', () => {
    // "Add locales: it, ru, tr, nl, pl, id, vi, th, ar, he, hi, uk, sv, cs,
    // zh-TW, pt-PT and more."
    for (const locale of [
      'en',
      'fr',
      'es',
      'de',
      'pt-BR',
      'ja',
      'zh-CN',
      'zh-TW',
      'ko',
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
      expect(VEXEL_LOCALES, `missing plan locale ${locale}`).toContain(locale)
    }
  })

  it('never duplicates a locale tag and keeps canonical BCP47 casing', () => {
    expect(new Set(VEXEL_LOCALES).size).toBe(VEXEL_LOCALES.length)
    for (const locale of VEXEL_LOCALES) {
      expect(locale).toMatch(/^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2}|-\d{3})?$/)
    }
  })
})

describe('M173 — variant detection matrix (BUG-32 discipline, script before prefix)', () => {
  it('resolves Chinese variants by script: Traditional → zh-TW, Simplified → zh-CN', () => {
    expect(resolveLocaleChain('zh-TW')).toEqual(['zh-TW', 'en'])
    expect(resolveLocaleChain('zh_HK')).toEqual(['zh-TW', 'en'])
    expect(resolveLocaleChain('zh-Hant-TW')).toEqual(['zh-TW', 'en'])
    expect(resolveLocaleChain('zh-MO')).toEqual(['zh-TW', 'en'])
    expect(resolveLocaleChain('zh-CN')).toEqual(['zh-CN', 'en'])
    expect(resolveLocaleChain('zh-SG')).toEqual(['zh-CN', 'en'])
    expect(resolveLocaleChain('zh-Hans')).toEqual(['zh-CN', 'en'])
    expect(resolveLocaleChain('zh')).toEqual(['zh-CN', 'en'])
  })

  it('makes pt-PT first-class while the other pt variants keep the Latin-script fallback', () => {
    expect(resolveLocaleChain('pt-PT')).toEqual(['pt-PT', 'pt-BR', 'en'])
    expect(resolveLocaleChain('pt-BR')).toEqual(['pt-BR', 'en'])
    expect(resolveLocaleChain('pt-AO')).toEqual(['pt-BR', 'en'])
    expect(resolveLocaleChain('pt')).toEqual(['pt-BR', 'en'])
  })

  it('resolves regional variants of single-catalog languages', () => {
    expect(resolveLocaleChain('fr-CA')).toEqual(['fr', 'en'])
    expect(resolveLocaleChain('es-419')).toEqual(['es', 'en'])
    expect(resolveLocaleChain('es-MX')).toEqual(['es', 'en'])
    expect(resolveLocaleChain('de-AT')).toEqual(['de', 'en'])
    expect(resolveLocaleChain('uk-UA')).toEqual(['uk', 'en'])
    expect(resolveLocaleChain('ar-EG')).toEqual(['ar', 'en'])
    expect(resolveLocaleChain('he-IL')).toEqual(['he', 'en'])
  })

  it('maps the legacy Hebrew code iw onto he (Chrome reports iw)', () => {
    expect(resolveLocaleChain('iw')).toEqual(['he', 'en'])
    expect(resolveLocaleChain('iw-IL')).toEqual(['he', 'en'])
  })

  it('degrades unsupported languages to en, never to a wrong-language catalog', () => {
    expect(resolveLocaleChain('nb-NO')).toEqual(['en'])
    expect(resolveLocaleChain('sr-Latn-RS')).toEqual(['en'])
    expect(resolveLocaleChain('klingon')).toEqual(['en'])
    expect(resolveLocaleChain('')).toEqual(['en'])
    expect(resolveLocaleChain('auto')).toEqual(['en'])
  })

  it('normalizes raw tags before matching (underscore, case)', () => {
    expect(normalizeBcp47Tag('zh_Hant_TW')).toBe('zh-Hant-TW')
    expect(normalizeBcp47Tag('PT-pt')).toBe('pt-PT')
    expect(normalizeBcp47Tag('EN')).toBe('en')
    expect(normalizeBcp47Tag('es_419')).toBe('es-419')
    expect(normalizeBcp47Tag('')).toBeNull()
    expect(normalizeBcp47Tag(null)).toBeNull()
  })

  it('detectBestLocale walks the preference list and answers en last', () => {
    expect(detectBestLocale(['nb-NO', 'es-419', 'fr'])).toBe('es')
    expect(detectBestLocale(['zh-HK', 'pt-PT'])).toBe('zh-TW')
    expect(detectBestLocale(['pt', 'ru'])).toBe('pt-BR')
    expect(detectBestLocale(['klingon', ''])).toBe('en')
    expect(detectBestLocale([])).toBe('en')
  })
})

describe('M173 — RTL inventory (logical-properties work targets these locales)', () => {
  it('marks the RTL locales and answers false for every other supported locale', () => {
    expect(RTL_LOCALES).toEqual(['ar', 'he'])
    expect(isRtlLocale('ar')).toBe(true)
    expect(isRtlLocale('he')).toBe(true)
    expect(isRtlLocale('ar-EG')).toBe(true)
    for (const locale of VEXEL_LOCALES) {
      if (!(RTL_LOCALES as readonly string[]).includes(locale)) {
        expect(isRtlLocale(locale)).toBe(false)
      }
    }
  })
})

describe('M173 — ICU plural validation (CLDR cardinal categories per locale)', () => {
  it('publishes the CLDR cardinal category table for every supported locale', () => {
    expect(pluralCategories('en')).toEqual(['one', 'other'])
    expect(pluralCategories('de')).toEqual(['one', 'other'])
    expect(pluralCategories('fr')).toEqual(['one', 'many', 'other'])
    expect(pluralCategories('es')).toEqual(['one', 'many', 'other'])
    expect(pluralCategories('it')).toEqual(['one', 'many', 'other'])
    expect(pluralCategories('pt-BR')).toEqual(['one', 'many', 'other'])
    expect(pluralCategories('pt-PT')).toEqual(['one', 'many', 'other'])
    expect(pluralCategories('ru')).toEqual(['one', 'few', 'many', 'other'])
    expect(pluralCategories('uk')).toEqual(['one', 'few', 'many', 'other'])
    expect(pluralCategories('pl')).toEqual(['one', 'few', 'many', 'other'])
    expect(pluralCategories('cs')).toEqual(['one', 'few', 'many', 'other'])
    expect(pluralCategories('he')).toEqual(['one', 'two', 'other'])
    expect(pluralCategories('hi')).toEqual(['one', 'other'])
    expect(pluralCategories('ar')).toEqual(['zero', 'one', 'two', 'few', 'many', 'other'])
    expect(pluralCategories('ja')).toEqual(['other'])
    expect(pluralCategories('zh-CN')).toEqual(['other'])
    expect(pluralCategories('zh-TW')).toEqual(['other'])
    expect(pluralCategories('ko')).toEqual(['other'])
    expect(pluralCategories('tr')).toEqual(['one', 'other'])
    expect(pluralCategories('nl')).toEqual(['one', 'other'])
    expect(pluralCategories('sv')).toEqual(['one', 'other'])
    expect(pluralCategories('id')).toEqual(['other'])
    expect(pluralCategories('vi')).toEqual(['other'])
    expect(pluralCategories('th')).toEqual(['other'])
  })

  it('the baked table matches the runtime Intl.PluralRules category set', () => {
    for (const locale of VEXEL_LOCALES) {
      const pr = new Intl.PluralRules(locale)
      const observed = new Set<string>()
      for (const n of [
        0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 15, 21, 100, 101, 102, 103, 1e6, 0.5, 1.5, 2.5,
      ]) {
        observed.add(pr.select(n))
      }
      for (const category of pluralCategories(locale)) {
        // The baked table may only contain categories the runtime can select.
        expect(observed, `${locale} category ${category} never selected`).toContain(category)
      }
    }
  })

  it('accepts well-formed translations and reports nothing', () => {
    const source = {
      one: '{0, plural, one {# item} other {# items}}',
      two: '{0} attachments',
      three: 'plain text',
    }
    const de = {
      one: '{0, plural, one {# Element} other {# Elemente}}',
      two: '{0} Anhänge',
      three: 'einfacher Text',
    }
    expect(validateIcuMessages('de', de, source)).toEqual([])
  })

  it('requires every CLDR category the locale can select', () => {
    const source = { msg: '{0, plural, one {# item} other {# items}}' }
    const broken = { msg: '{0, plural, one {# Element} other {# Elemente}}' }
    const findings = validateIcuMessages('cs', broken, source)
    // cs selects one/few/many/other — the missing categories are findings.
    const missing = findings.filter((f) => f.code === 'missing-plural-category')
    expect(missing.map((f) => f.detail)).toEqual(expect.arrayContaining(['few', 'many']))
  })

  it('flags fabricated categories and keeps other mandatory', () => {
    const source = { msg: '{0, plural, one {# item} other {# items}}' }
    const fabricated = {
      msg: '{0, plural, zero {# Element} one {# Element} few {# Elemente} other {# Elemente}}',
    }
    const findings = validateIcuMessages('de', fabricated, source)
    expect(findings.some((f) => f.code === 'unknown-plural-category')).toBe(true)

    const noOther = { msg: '{0, plural, one {# item}}' }
    const findings2 = validateIcuMessages('en', noOther, source)
    expect(findings2.some((f) => f.code === 'missing-plural-category')).toBe(true)
  })

  it('flags unbalanced braces and dropped placeholders', () => {
    const source = { msg: '{0} files' }
    expect(validateIcuMessages('de', { msg: '{0} Dateien' }, source).map((f) => f.code)).toEqual([])
    expect(validateIcuMessages('de', { msg: '{0 Dateien' }, source).map((f) => f.code)).toContain(
      'unbalanced-braces'
    )
    expect(validateIcuMessages('de', { msg: 'Dateien' }, source).map((f) => f.code)).toContain(
      'dropped-placeholder'
    )
  })

  it('keeps plural skeletons structurally paired with the source', () => {
    const source = { msg: '{0, plural, one {# item} other {# items}}' }
    // The translation lost the plural skeleton entirely.
    const findings = validateIcuMessages('de', { msg: 'Elemente: {0}' }, source)
    expect(findings.some((f) => f.code === 'skeleton-mismatch')).toBe(true)
  })
})

describe('M173 — pseudo-locale (catches hard-coded strings and layout overflow)', () => {
  it('has a dedicated pseudo-locale tag outside the real locale inventory', () => {
    expect(PSEUDO_LOCALE).toBe('x-vexel-pseudo')
    expect(VEXEL_LOCALES).not.toContain(PSEUDO_LOCALE)
  })

  it('inflates literal text but never touches ICU placeholders', () => {
    const out = transformPseudoLocaleText('{0} files selected')
    expect(out).toContain('{0}')
    expect(out.length).toBeGreaterThan('{0} files selected'.length)
    // The placeholder position is preserved and the literal run is wrapped.
    expect(out.startsWith('{0}')).toBe(true)
    expect(out.endsWith(']')).toBe(true)
  })

  it('keeps ICU skeletons byte-identical across the transform', () => {
    const msg = '{0, plural, one {# item} other {# items}} and {1}'
    const out = transformPseudoLocaleText(msg)
    // The brace skeleton — every {, } and tag word — survives untouched.
    const skeleton = (s: string) => s.replace(/[^{}]/g, '')
    expect(skeleton(out)).toBe(skeleton(msg))
    expect(out).toContain('{0, plural,')
    expect(out).toContain('{1}')
    // The '#' counter inside plural is special and must survive verbatim.
    expect(out).toContain('#')
  })

  it('leaves pure-placeholder messages structurally unchanged', () => {
    const out = transformPseudoLocaleText('{0}')
    expect(out).toBe('{0}')
  })

  it('is deterministic', () => {
    const msg = 'Save changes before closing the tab'
    expect(transformPseudoLocaleText(msg)).toBe(transformPseudoLocaleText(msg))
  })

  it('the catalog-level transform covers every string and inflates long ones', () => {
    const source = {
      a: 'Settings imported',
      b: '{0} attachments',
      c: '{0, plural, one {# item} other {# items}}',
      d: '',
    }
    const pseudo = applyPseudoLocale(source)
    expect(Object.keys(pseudo)).toEqual(Object.keys(source))
    // Long-string test: ASCII prose inflates by at least 40% (layout probe),
    // placeholder-only strings do not explode.
    expect(pseudo.a!.length).toBeGreaterThanOrEqual(Math.floor(source.a.length * 1.4))
    expect(pseudo.b!.length).toBeLessThanOrEqual(source.b.length * 3)
    // ICU stays valid under the pseudo transform.
    expect(validateIcuMessages('en', pseudo, source)).toEqual([])
  })
})
