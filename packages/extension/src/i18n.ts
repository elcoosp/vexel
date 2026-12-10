import { i18n } from '@lingui/core'
import {
  applyPseudoLocale,
  isRtlLocale,
  PSEUDO_LOCALE,
  RTL_LOCALES,
  VEXEL_LOCALES,
  dirForLocale,
  resolveSupportedLocale,
} from '@vexel/core'
import { messages as enMessages } from './locales/en/messages.po'

export const SUPPORTED_LOCALES = VEXEL_LOCALES
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]
export const LOCALE_STORAGE_KEY = 'vexel:locale'
export {
  PSEUDO_LOCALE,
  VEXEL_LOCALES,
  RTL_LOCALES,
  isRtlLocale,
  dirForLocale as localeDirAttribute,
}

/**
 * M11 (milestones/M11.md): "Lazy-load only the active locale catalog; keep
 * a tiny `en` fallback inline." Pre-M11 all nine compiled catalogs shipped
 * inside the single content bundle. Now the `en` catalog — the fallback
 * locale — is the ONLY statically loaded catalog, and the other eight load
 * as on-demand chunks (the glob below).
 *
 * Why the fallback is the full en catalog and not a hand-picked string map:
 * lingui 6 catalogs are hash-keyed and the `t` macros compile to hash ids at
 * build time, so a source-keyed partial fallback can never be looked up. The
 * en catalog is the smallest honest fallback that renders every boot- and
 * popup-critical string correctly while (or instead of) any other catalog.
 */
i18n.load('en', enMessages)

/**
 * The lazy catalog chunks: every supported locale's compiled catalog, one
 * dynamic `import()` per locale file (Vite emits one chunk per entry). A
 * locale activated before its chunk resolves renders the inline `en`
 * catalog's English until `ensureLocale` swaps the real strings in.
 */
const CATALOG_LOADERS = import.meta.glob('./locales/*/messages.po') as Record<
  string,
  () => Promise<{ messages: Record<string, string> }>
>

const loadedCatalogs = new Set<SupportedLocale>(['en'])

/**
 * Load the catalog chunk for `locale` (once) and re-activate so the strings
 * render. Safe to call repeatedly; `en` is already inline, so it activates
 * synchronously. A failed chunk load resolves too — the inline `en` catalog
 * keeps rendering instead of wedgeing the boot path.
 */
export async function ensureLocale(locale: SupportedLocale): Promise<void> {
  if (loadedCatalogs.has(locale)) {
    i18n.activate(locale)
    return
  }
  const loader = CATALOG_LOADERS[`./locales/${locale}/messages.po`]
  if (loader) {
    try {
      const mod = await loader()
      if (mod?.messages) i18n.load(locale, mod.messages)
    } catch {
      // Chunk load failure (offline tab, extension reload): keep the inline
      // en fallback rendering rather than rejecting into feature boots.
    }
  }
  loadedCatalogs.add(locale)
  i18n.activate(locale)
}

/**
 * BUG-32 (M0.3), upgraded by M173: locale matching follows SCRIPT, not
 * two-letter prefix shortcuts, and the whole chain/variant matrix lives in
 * `@vexel/core`'s `resolveLocaleChain` so the popup, the settings engine and
 * the docs generator answer identically. `zh-TW`/`zh-HK`/`zh-Hant` users
 * never render the Simplified catalog; `pt-PT` is first-class since M173
 * ships its dedicated catalog; every other `pt-*` variant keeps the
 * Latin-script pt-BR fallback; `iw` maps onto `he`.
 */
export function normalizeLocale(raw: string | null | undefined): SupportedLocale | null {
  if (!raw || raw === 'auto') return null
  const resolved = resolveSupportedLocale(raw)
  return (SUPPORTED_LOCALES as readonly string[]).includes(resolved ?? '')
    ? (resolved as SupportedLocale)
    : null
}

export function detectBrowserLocale(): SupportedLocale {
  const uiLang =
    (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.()) ||
    (typeof navigator !== 'undefined' && navigator.language) ||
    'en'
  return normalizeLocale(uiLang) ?? 'en'
}

/**
 * PRIV-02 (M0.2): the locale override lives in `chrome.storage.local` ONLY.
 * The page-origin `localStorage` is readable by the host page's own scripts
 * (SEC-10) and existed in three divergent places; the popup writes the
 * override to chrome.storage and every context picks it up through
 * `initLocaleSync` — content scripts with a synchronous browser-locale
 * default, corrected asynchronously when the stored override resolves.
 */
export function detectLocale(): SupportedLocale {
  return detectBrowserLocale()
}

/**
 * Activate `locale` synchronously (tests and callers read `i18n.locale`
 * immediately) and kick off the catalog chunk load in the background —
 * until it resolves the inline `en` fallback catalog renders (for `en`
 * itself the catalog is already inline, so the activation is final).
 */
export function setLocale(locale: SupportedLocale): void {
  if (i18n.locale !== locale) {
    i18n.activate(locale)
  }
  void ensureLocale(locale)
  applyDocumentDirection(locale)
}

/**
 * M173: `dir` follows the active locale on the extension-owned documents
 * (popup, options, fs-host window, devtools page — every context whose
 * origin protocol is `*-extension:`). Content-script contexts share the
 * HOST page document, which must never be touched (M0 discipline), so they
 * skip the document flip; Vexel's Shadow-DOM UI takes `dir` per host via
 * `localeDirAttribute` instead, and the logical properties inside the
 * shadow roots follow it.
 */
function applyDocumentDirection(locale: SupportedLocale): void {
  try {
    if (typeof document !== 'undefined' && location.protocol.endsWith('-extension:')) {
      applyLocaleDirection(locale, document)
    }
  } catch {
    // PAT-04 (M5): exotic contexts without location/document are fine —
    // the locale itself already activated above.
  }
}

export function initLocaleSync(onChange?: (locale: SupportedLocale) => void): void {
  const applyOverride = (raw: unknown) => {
    const norm = typeof raw === 'string' ? normalizeLocale(raw) : null
    const resolved = norm ?? detectBrowserLocale()
    setLocale(resolved)
    onChange?.(resolved)
  }

  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      chrome.storage.local.get(LOCALE_STORAGE_KEY, (items) => {
        if (items && LOCALE_STORAGE_KEY in items) {
          applyOverride(items[LOCALE_STORAGE_KEY])
        }
      })
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged?.addListener) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && changes[LOCALE_STORAGE_KEY]) {
          applyOverride(changes[LOCALE_STORAGE_KEY].newValue)
        }
      })
    }
  } catch {
    // PAT-04 (M5): chrome.storage may be absent (non-extension contexts);
    // the synchronous browser-locale default already applied above.
  }
}

setLocale(detectLocale())

/**
 * M173 (milestones/M173.md): "RTL layout in all components via logical
 * properties." The extension-owned documents (popup, options, fs-host
 * window) get `dir` set from the active locale so RTL locales flip by
 * construction; Vexel's Shadow-DOM hosts take the attribute through
 * `localeDirAttribute`. The host PAGE document is never touched — content
 * UI rides the data-vexel-ui wrapper + shadow boundary (M0 discipline), and
 * logical properties inside the shadow roots follow the host's `dir`.
 */
export function applyLocaleDirection(locale: string, doc: Document): void {
  try {
    doc.documentElement.setAttribute('dir', dirForLocale(locale))
  } catch {
    // PAT-04 (M5): a detached/absent document must never wedge locale sync.
  }
}

/**
 * Activate the QA pseudo-locale (M173): a runtime transform of the source
 * catalog — every literal run diacritized, padded and bracket-wrapped, ICU
 * structure untouched. Hard-coded strings (never wrapped) and cramped
 * layouts (everything grows ~40%) become visible in every surface. Not part
 * of SUPPORTED_LOCALES and never persisted — it is a QA tool.
 */
export function enablePseudoLocale(): void {
  i18n.load(PSEUDO_LOCALE, applyPseudoLocale(enMessages as Record<string, string>))
  i18n.activate(PSEUDO_LOCALE)
}

export { i18n }
