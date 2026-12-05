import { i18n } from '@lingui/core'
import { messages as enMessages } from './locales/en/messages.po'
import { messages as frMessages } from './locales/fr/messages.po'
import { messages as esMessages } from './locales/es/messages.po'
import { messages as deMessages } from './locales/de/messages.po'
import { messages as ptBRMessages } from './locales/pt-BR/messages.po'
import { messages as jaMessages } from './locales/ja/messages.po'
import { messages as zhCNMessages } from './locales/zh-CN/messages.po'
import { messages as zhTWMessages } from './locales/zh-TW/messages.po'
import { messages as koMessages } from './locales/ko/messages.po'

export const SUPPORTED_LOCALES = [
  'en',
  'fr',
  'es',
  'de',
  'pt-BR',
  'ja',
  'zh-CN',
  'zh-TW',
  'ko',
] as const
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]
export const LOCALE_STORAGE_KEY = 'vexel:locale'

i18n.load({
  en: enMessages,
  fr: frMessages,
  es: esMessages,
  de: deMessages,
  'pt-BR': ptBRMessages,
  ja: jaMessages,
  'zh-CN': zhCNMessages,
  'zh-TW': zhTWMessages,
  ko: koMessages,
})

/**
 * BUG-32 (M0.3): locale matching follows SCRIPT, not two-letter prefix
 * shortcuts. `zh-TW`/`zh-HK`/`zh-Hant` users were force-fed Simplified
 * Chinese (the wrong script); a full Traditional catalog now exists. `pt-*`
 * falls back by script to pt-BR (same Latin script, same language) until the
 * M173 localization platform adds a dedicated pt-PT catalog.
 */
export function normalizeLocale(raw: string | null | undefined): SupportedLocale | null {
  if (!raw || raw === 'auto') return null
  const l = raw.toLowerCase().replace('_', '-')
  if (l.startsWith('fr')) return 'fr'
  if (l.startsWith('es')) return 'es'
  if (l.startsWith('de')) return 'de'
  if (l.startsWith('pt')) return 'pt-BR'
  if (l.startsWith('ja')) return 'ja'
  if (l.startsWith('zh')) {
    if (/-hant|-tw|-hk|-mo\b/.test(l)) return 'zh-TW'
    return 'zh-CN'
  }
  if (l.startsWith('ko')) return 'ko'
  if (l.startsWith('en')) return 'en'
  return null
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

export function setLocale(locale: SupportedLocale): void {
  if (i18n.locale !== locale) {
    i18n.activate(locale)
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
export { i18n }
