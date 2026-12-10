/**
 * M173 (milestones/M173.md) — the localization platform: locale inventory,
 * fallback chains, variant detection, RTL, pseudo-locale and ICU plural
 * validation, as shared pure logic.
 *
 * Pinned scope lines (quoted verbatim):
 *   "Locale fallback chain and variant detection fixes."
 *   "Pseudo-locale and long-string tests; ICU plural validation."
 *   "RTL layout in all components via logical properties."
 *
 * BUG-32 discipline (M0.md): matching follows SCRIPT, never a two-letter
 * prefix shortcut — `zh-Hant*`/`zh-TW`/`zh-HK`/`zh-MO` must never render the
 * Simplified catalog and `pt-PT` must not ride the pt-BR catalog once the
 * dedicated one ships. Everything here is dependency-free and DOM-free: the
 * extension's Lingui runtime, the popup switcher and the docs generator all
 * answer through this module so the inventory has exactly one source.
 */

/**
 * The shipped locale inventory — 24 catalogs (M173 acceptance: "≥ 24
 * locales ≥ 95% translated"). Order is the popup/settings listing order:
 * the M0-era locales first, then the M173 additions in roadmap order.
 */
export const VEXEL_LOCALES = [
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
] as const

/** Locales whose script is right-to-left (M173: "RTL layout"). */
export const RTL_LOCALES = ['ar', 'he'] as const

/**
 * The QA pseudo-locale: a runtime transform of the source catalog that
 * inflates strings and wraps literal runs so hard-coded strings (they never
 * get wrapped) and cramped layouts (everything grows) are visible in every
 * surface. Never shipped as a catalog — it is generated, not translated.
 */
export const PSEUDO_LOCALE = 'x-vexel-pseudo'

/** The neutral fallback locale — the last link of every chain. */
export const FALLBACK_LOCALE = 'en'

/**
 * CLDR cardinal plural categories per supported locale, baked as a literal
 * table (core stays dependency-free). The `locale.test.ts` cross-check
 * re-derives every row through `Intl.PluralRules`, so the table cannot rot
 * away from the runtime's actual behavior.
 */
const PLURAL_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  en: ['one', 'other'],
  fr: ['one', 'many', 'other'],
  es: ['one', 'many', 'other'],
  de: ['one', 'other'],
  'pt-BR': ['one', 'many', 'other'],
  ja: ['other'],
  'zh-CN': ['other'],
  'zh-TW': ['other'],
  ko: ['other'],
  it: ['one', 'many', 'other'],
  ru: ['one', 'few', 'many', 'other'],
  tr: ['one', 'other'],
  nl: ['one', 'other'],
  pl: ['one', 'few', 'many', 'other'],
  id: ['other'],
  vi: ['other'],
  th: ['other'],
  ar: ['zero', 'one', 'two', 'few', 'many', 'other'],
  he: ['one', 'two', 'other'],
  hi: ['one', 'other'],
  uk: ['one', 'few', 'many', 'other'],
  sv: ['one', 'other'],
  cs: ['one', 'few', 'many', 'other'],
  'pt-PT': ['one', 'many', 'other'],
}

/** The cardinal categories `locale` can select at runtime. */
export function pluralCategories(locale: string): readonly string[] {
  return PLURAL_CATEGORIES[locale] ?? ['other']
}

/**
 * Canonicalize a raw BCP 47-ish tag: `zh_Hant_TW` → `zh-Hant-TW`, `PT-pt`
 * → `pt-PT`, `es_419` → `es-419`. Returns null for empty/invalid input.
 * Language lowercase, script Titlecase, region uppercase; subtags beyond
 * region (variants/extensions) are dropped — the catalogs never differ on
 * them.
 */
export function normalizeBcp47Tag(raw: string | null | undefined): string | null {
  if (!raw) return null
  const parts = raw
    .trim()
    .replace(/_/g, '-')
    .split('-')
    .filter((part) => part.length > 0)
  if (parts.length === 0) return null
  const lang = parts[0].toLowerCase()
  if (!/^[a-z]{2,3}$/.test(lang)) return null
  const out = [lang]
  if (parts.length > 1 && /^[a-z]{4}$/i.test(parts[1])) {
    const script = parts[1].toLowerCase()
    out.push(script[0].toUpperCase() + script.slice(1))
    if (parts.length > 2) out.push(...normalizeRegionParts(parts.slice(2)))
  } else if (parts.length > 1) {
    out.push(...normalizeRegionParts(parts.slice(1)))
  }
  return out.join('-')
}

function normalizeRegionParts(parts: string[]): string[] {
  const region = parts[0]
  if (/^\d{3}$/.test(region)) return [region]
  if (/^[a-z]{2}$/i.test(region)) return [region.toUpperCase()]
  return []
}

/**
 * The first Vexel catalog a raw tag resolves to (script-aware — BUG-32), or
 * null when no catalog applies (the caller falls back to `en`).
 */
function firstSupportedLocale(raw: string | null | undefined): string | null {
  const tag = normalizeBcp47Tag(raw)
  if (!tag) return null
  const { lang, script, region } = splitTag(tag)
  if (lang === 'zh') {
    // Script discipline: Traditional script (or TW/HK/MO regions) never
    // renders the Simplified catalog.
    if (script === 'Hant' || region === 'TW' || region === 'HK' || region === 'MO') return 'zh-TW'
    return 'zh-CN'
  }
  if (lang === 'pt') {
    // M173: the dedicated pt-PT catalog is first-class; the remaining
    // pt variants keep the Latin-script pt-BR fallback (M0's decision).
    if (region === 'PT') return 'pt-PT'
    return 'pt-BR'
  }
  if (lang === 'iw') return 'he' // legacy Hebrew code (Chrome reports iw)
  if (tagIn(VEXEL_LOCALES, tag)) return tag
  if (tagIn(VEXEL_LOCALES, lang)) return lang
  return null
}

/** lang, the 4-letter script subtag (if any) and the region subtag (if any). */
function splitTag(tag: string): { lang: string; script?: string; region?: string } {
  const parts = tag.split('-')
  if (parts.length > 1 && /^[A-Z][a-z]{3}$/.test(parts[1])) {
    return { lang: parts[0], script: parts[1], region: parts[2] }
  }
  return { lang: parts[0], region: parts[1] }
}

function tagIn(locales: readonly string[], tag: string): boolean {
  return (locales as readonly string[]).includes(tag)
}

/**
 * The fallback chain for a raw locale tag: the resolved catalog first, then
 * its variant fallbacks, always ending with `en`. Unsupported languages
 * answer the pure `en` chain — never a wrong-language catalog.
 */
export function resolveLocaleChain(raw: string | null | undefined): readonly string[] {
  const first = firstSupportedLocale(raw)
  if (!first) return [FALLBACK_LOCALE]
  if (first === 'pt-PT') return ['pt-PT', 'pt-BR', FALLBACK_LOCALE]
  if (first === FALLBACK_LOCALE) return [FALLBACK_LOCALE]
  return [first, FALLBACK_LOCALE]
}

/**
 * The catalog a raw tag resolves to, or null when no catalog applies —
 * callers that need a "no override" answer (settings normalization) use
 * this instead of reading the chain's head, so an unsupported language
 * never masquerades as the `en` fallback.
 */
export function resolveSupportedLocale(raw: string | null | undefined): string | null {
  return firstSupportedLocale(raw)
}

/**
 * Pick the best catalog for a preference list (`navigator.languages` /
 * `chrome.i18n.getAcceptLanguages`): the first preference that resolves to
 * a supported catalog wins; unsupported preferences are skipped (an `nb`
 * user must not pin `en` over their second preference `es`).
 */
export function detectBestLocale(preferred: readonly (string | null | undefined)[]): string {
  for (const tag of preferred) {
    const resolved = firstSupportedLocale(tag)
    if (resolved) return resolved
  }
  return FALLBACK_LOCALE
}

/** `true` when `locale`'s script is right-to-left. */
export function isRtlLocale(locale: string): boolean {
  const lang = (normalizeBcp47Tag(locale) ?? locale).split('-')[0]
  return (RTL_LOCALES as readonly string[]).includes(lang)
}

/** The `dir` attribute value for a locale's surfaces. */
export function dirForLocale(locale: string): 'rtl' | 'ltr' {
  return isRtlLocale(locale) ? 'rtl' : 'ltr'
}

/* ------------------------------------------------------------------ */
/* Pseudo-locale                                                        */
/* ------------------------------------------------------------------ */

const DIACRITICS: Readonly<Record<string, string>> = {
  a: 'á',
  b: 'ƀ',
  c: 'ç',
  d: 'đ',
  e: 'é',
  f: 'ƒ',
  g: 'ğ',
  h: 'ĥ',
  i: 'í',
  j: 'ĵ',
  k: 'ķ',
  l: 'ĺ',
  m: 'ɱ',
  n: 'ñ',
  o: 'ö',
  p: 'þ',
  q: 'ɋ',
  r: 'ř',
  s: 'š',
  t: 'ŧ',
  u: 'ü',
  v: 'ѵ',
  w: 'ŵ',
  x: '×',
  y: 'ý',
  z: 'ž',
  A: 'Á',
  B: 'Ɓ',
  C: 'Ç',
  D: 'Đ',
  E: 'É',
  F: 'Ƒ',
  G: 'Ğ',
  H: 'Ĥ',
  I: 'Í',
  J: 'Ĵ',
  K: 'Ķ',
  L: 'Ĺ',
  M: 'Ḿ',
  N: 'Ñ',
  O: 'Ö',
  P: 'Þ',
  Q: 'Ɋ',
  R: 'Ř',
  S: 'Š',
  T: 'Ŧ',
  U: 'Ü',
  V: 'Ѷ',
  W: 'Ŵ',
  X: '×',
  Y: 'Ý',
  Z: 'Ž',
}

function inflateText(run: string): string {
  if (!/\p{L}/u.test(run)) return run
  let body = ''
  for (const ch of run) body += DIACRITICS[ch] ?? ch
  // Pad by ~1/3 of the run so layouts meet the long-string probe; the
  // `!` marker and brackets make unwrapped (hard-coded) text obvious.
  const pad = 'ö'.repeat(Math.max(2, Math.round(run.length / 3)))
  return `[${body}${pad}!]`
}

function matchBrace(s: string, open: number): number {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * Transform one message: ICU structure (placeholders, selectors, category
 * keywords and the `#` counter) survives byte-identical; literal text runs
 * are diacritized, padded and bracket-wrapped.
 */
export function transformPseudoLocaleText(input: string): string {
  let out = ''
  let run = ''
  const flush = (): void => {
    out += inflateText(run)
    run = ''
  }
  let i = 0
  while (i < input.length) {
    const ch = input[i]
    if (ch === '{') {
      flush()
      const close = matchBrace(input, i)
      if (close === -1) {
        // Unbalanced input passes through — the ICU validator flags it.
        out += inflateText(input.slice(i))
        return out
      }
      out += transformIcuArg(input.slice(i + 1, close))
      i = close + 1
      continue
    }
    run += ch
    i++
  }
  flush()
  return out
}

function transformIcuArg(inner: string): string {
  // head[0] carries the original spacing/comma of the argument head
  // (`0, plural,`), so the transformed message keeps the source skeleton.
  const head = inner.match(/^([\w$]+)\s*(?:,\s*([\w]+)\s*,)?/)
  if (head && head[2]) {
    const selector = head[2]
    if (
      selector === 'plural' ||
      selector === 'select' ||
      selector === 'selectordinal' ||
      selector === 'ordinal'
    ) {
      return `{${head[0]}${transformIcuOptions(inner.slice(head[0].length))}}`
    }
  }
  // Simple placeholder or unrecognized structure: verbatim.
  return `{${inner}}`
}

function transformIcuOptions(rest: string): string {
  let out = ''
  let i = 0
  while (i < rest.length) {
    const ch = rest[i]
    if (ch === '{') {
      const close = matchBrace(rest, i)
      if (close === -1) return out + rest.slice(i)
      // Option body: recurse — nested args stay verbatim, text inflates.
      out += `{${transformIcuBody(rest.slice(i + 1, close))}}`
      i = close + 1
      continue
    }
    // Category keywords (`one`, `other`, `=1`…) and separators: verbatim.
    out += ch
    i++
  }
  return out
}

function transformIcuBody(body: string): string {
  let out = ''
  let run = ''
  let i = 0
  while (i < body.length) {
    const ch = body[i]
    if (ch === '{') {
      flushIcuRun()
      const close = matchBrace(body, i)
      if (close === -1) return out + body.slice(i)
      out += transformIcuArg(body.slice(i + 1, close))
      i = close + 1
      continue
    }
    if (ch === '#') {
      flushIcuRun()
      out += '#'
      i++
      continue
    }
    run += ch
    i++
  }
  flushIcuRun()
  return out

  function flushIcuRun(): void {
    // Only inflate the letter-bearing part; whitespace around the `#`
    // counter and category boundaries stays where it is.
    if (/\p{L}/u.test(run)) {
      const before = run.match(/^\s*/)?.[0] ?? ''
      const after = run.match(/\s*$/)?.[0] ?? ''
      out += before + inflateText(run.slice(before.length, run.length - after.length)) + after
    } else {
      out += run
    }
    run = ''
  }
}

/** Apply the pseudo-locale transform to a whole message catalog. */
export function applyPseudoLocale(messages: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of Object.keys(messages)) out[key] = transformPseudoLocaleText(messages[key])
  return out
}

/* ------------------------------------------------------------------ */
/* ICU validation                                                       */
/* ------------------------------------------------------------------ */

export type IcuFinding = {
  code:
    | 'unbalanced-braces'
    | 'dropped-placeholder'
    | 'skeleton-mismatch'
    | 'missing-plural-category'
    | 'unknown-plural-category'
  msgid: string
  detail: string
}

const PLACEHOLDER_HEAD = /\{([\w$]+)\s*(?:,\s*(\w+))?/g
const CATEGORY_USE = /(?:^|[{,\s])(zero|one|two|few|many|other)\s*\{/g

/**
 * Validate one catalog's messages against the source catalog for `locale`:
 * balanced braces, every source placeholder present, plural/select
 * skeletons paired with the source, and every cardinal category the locale
 * can select present in plural-bearing translations (missing categories
 * crash `MessageFormat` at runtime when that category hits; fabricated
 * categories are flagged so catalogs stay CLDR-clean).
 */
export function validateIcuMessages(
  locale: string,
  messages: Record<string, string>,
  source: Record<string, string>
): IcuFinding[] {
  const findings: IcuFinding[] = []
  const required = pluralCategories(locale)
  for (const msgid of Object.keys(source)) {
    const translated = messages[msgid]
    if (!translated || translated.trim() === '') continue // coverage's domain
    if (!balancedBraces(translated)) {
      findings.push({ code: 'unbalanced-braces', msgid, detail: 'braces do not balance' })
      continue
    }
    const wanted = placeholders(source[msgid])
    const got = placeholders(translated)
    for (const token of wanted) {
      if (!got.includes(token)) {
        findings.push({ code: 'dropped-placeholder', msgid, detail: `{${token}} missing` })
      }
    }
    for (const skeleton of ['plural,', 'select,', 'selectordinal,', 'ordinal,']) {
      const inSource = source[msgid]?.includes(skeleton) ?? false
      const inTranslated = translated.includes(skeleton)
      if (inSource !== inTranslated) {
        findings.push({ code: 'skeleton-mismatch', msgid, detail: skeleton })
        break
      }
    }
    if (translated.includes('plural,') || translated.includes('selectordinal,')) {
      const present = new Set<string>()
      for (const match of translated.matchAll(CATEGORY_USE)) present.add(match[1])
      for (const category of required) {
        if (!present.has(category)) {
          findings.push({ code: 'missing-plural-category', msgid, detail: category })
        }
      }
      for (const category of present) {
        if (!required.includes(category)) {
          findings.push({ code: 'unknown-plural-category', msgid, detail: category })
        }
      }
    }
  }
  return findings
}

function balancedBraces(s: string): boolean {
  let depth = 0
  for (const ch of s) {
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth < 0) return false
    }
  }
  return depth === 0
}

function placeholders(msg: string | undefined): string[] {
  if (!msg) return []
  const tokens: string[] = []
  for (const match of msg.matchAll(PLACEHOLDER_HEAD)) tokens.push(match[1])
  return tokens
}
