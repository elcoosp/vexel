import { afterEach, describe, expect, it } from 'vitest'
import {
  detectBrowserLocale,
  detectLocale,
  i18n,
  initLocaleSync,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  setLocale,
} from '../../src/i18n'

describe('i18n browser auto-detection & live sync', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).chrome
    setLocale('en')
  })

  it('normalizes browser language tags to supported locales with English fallback', () => {
    expect(normalizeLocale('fr-FR')).toBe('fr')
    expect(normalizeLocale('pt-PT')).toBe('pt-PT') // M173: the dedicated pt-PT catalog is first-class
    // BUG-32 (M0.3): Traditional Chinese users get the Traditional catalog,
    // not the Simplified one — the old mapping encoded the defect.
    expect(normalizeLocale('zh-TW')).toBe('zh-TW')
    expect(normalizeLocale('zh-HK')).toBe('zh-TW')
    expect(normalizeLocale('zh-CN')).toBe('zh-CN')
    expect(normalizeLocale('ko-KR')).toBe('ko')
    expect(normalizeLocale('auto')).toBeNull()
    expect(normalizeLocale('sv-SE')).toBe('sv') // M173: sv is a shipped locale

    ;(globalThis as Record<string, unknown>).chrome = {
      i18n: { getUILanguage: () => 'ja-JP' },
    }
    expect(detectBrowserLocale()).toBe('ja')
    expect(detectLocale()).toBe('ja')
  })

  it('hot-swaps active locale when chrome.storage.local changes without page reload', () => {
    let listener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null =
      null
    ;(globalThis as Record<string, unknown>).chrome = {
      i18n: { getUILanguage: () => 'en-US' },
      storage: {
        local: {
          get: (_key: string, cb: (items: Record<string, unknown>) => void) => cb({}),
        },
        onChanged: {
          addListener: (fn: typeof listener) => {
            listener = fn
          },
        },
      },
    }

    const seen: string[] = []
    initLocaleSync((loc) => seen.push(loc))
    expect(i18n.locale).toBe('en')

    listener?.({ [LOCALE_STORAGE_KEY]: { newValue: 'fr' } }, 'local')
    expect(i18n.locale).toBe('fr')
    expect(seen).toEqual(['fr'])

    listener?.({ [LOCALE_STORAGE_KEY]: { newValue: undefined } }, 'local')
    expect(i18n.locale).toBe('en')
    expect(seen).toEqual(['fr', 'en'])
  })

  it('PRIV-02: hydrates the stored override from chrome.storage.local and never touches page storage', () => {
    // detectLocale has no synchronous page-storage branch left: without a
    // stored override it is exactly the browser locale (PRIV-02).
    expect(detectLocale()).toBe(detectBrowserLocale())

    let listener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null =
      null
    const store: Record<string, unknown> = { [LOCALE_STORAGE_KEY]: 'de' }
    ;(globalThis as Record<string, unknown>).chrome = {
      i18n: { getUILanguage: () => 'en-US' },
      storage: {
        local: {
          get: (keys: string | string[], cb: (items: Record<string, unknown>) => void) => {
            const want = Array.isArray(keys) ? keys : [keys]
            const out: Record<string, unknown> = {}
            for (const k of want) if (k in store) out[k] = store[k]
            cb(out)
          },
        },
        onChanged: {
          addListener: (fn: typeof listener) => {
            listener = fn
          },
        },
      },
    }
    const seen: string[] = []
    initLocaleSync((loc) => seen.push(loc))
    // The stored override is applied asynchronously and wins over the
    // browser locale.
    expect(seen).toEqual(['de'])
    expect(i18n.locale).toBe('de')
    expect(listener).not.toBeNull()
  })
})
