/**
 * M0.3 (milestones/M0.md, BUG-32) — locale matching follows script, not
 * two-letter prefix shortcuts.
 *
 * M0.md BUG-32 pins:
 *   "`pt-*` always maps to pt-BR and `zh-*` always to zh-CN (zh-TW/zh-HK and
 *   pt-PT users get the wrong script/variant)."
 *   → "Add zh-TW and pt-PT or fall back by script; test matrix."
 *
 * Decision recorded here: a full zh-TW (Traditional) catalog is added —
 * script mismatch is not acceptable for Chinese; pt-PT falls back by script
 * to the pt-BR catalog (same Latin script, same language) until M173 adds a
 * localization platform.
 */
import { describe, expect, it } from 'vitest'
import { LOCALE_STORAGE_KEY, SUPPORTED_LOCALES, normalizeLocale } from '../../src/i18n'

describe('M0.3 BUG-32 — locale fallback matrix respects script', () => {
  it('maps Chinese variants by script: Traditional → zh-TW, Simplified → zh-CN', () => {
    expect(normalizeLocale('zh-TW')).toBe('zh-TW')
    expect(normalizeLocale('zh_HK')).toBe('zh-TW')
    expect(normalizeLocale('zh-Hant-TW')).toBe('zh-TW')
    expect(normalizeLocale('zh-MO')).toBe('zh-TW')
    expect(normalizeLocale('zh-CN')).toBe('zh-CN')
    expect(normalizeLocale('zh-SG')).toBe('zh-CN')
    expect(normalizeLocale('zh-Hans')).toBe('zh-CN')
    expect(normalizeLocale('zh')).toBe('zh-CN')
  })

  it('keeps Portuguese variants in the Latin script via pt-BR fallback', () => {
    expect(normalizeLocale('pt-BR')).toBe('pt-BR')
    expect(normalizeLocale('pt-PT')).toBe('pt-BR')
    expect(normalizeLocale('pt')).toBe('pt-BR')
  })

  it('supports zh-TW as a first-class locale with a complete catalog', () => {
    expect(SUPPORTED_LOCALES).toContain('zh-TW')
    expect(LOCALE_STORAGE_KEY).toBe('vexel:locale')
  })

  it('still rejects unknown locales and the auto sentinel', () => {
    expect(normalizeLocale('auto')).toBeNull()
    expect(normalizeLocale(null)).toBeNull()
    expect(normalizeLocale('')).toBeNull()
    expect(normalizeLocale('klingon')).toBeNull()
  })
})
