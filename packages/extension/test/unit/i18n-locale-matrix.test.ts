/**
 * M0.3 (milestones/M0.md, BUG-32) — locale matching follows script, not
 * two-letter prefix shortcuts.
 *
 * M0.md BUG-32 pins:
 *   "`pt-*` always maps to pt-BR and `zh-*` always to zh-CN (zh-TW/zh-HK and
 *    pt-PT users get the wrong script/variant)."
 *   → "Add zh-TW and pt-PT or fall back by script; test matrix."
 *
 * M0's decision record: a full zh-TW (Traditional) catalog was added —
 * script mismatch is not acceptable for Chinese; pt-PT fell back by script
 * to pt-BR (same Latin script, same language) until M173 adds a dedicated
 * pt-PT catalog.
 *
 * M173 (milestones/M173.md, "Add locales: … pt-PT …") ships the dedicated
 * pt-PT catalog, so the pt branch of the matrix is upgraded: `pt-PT` is
 * first-class, every other `pt-*` variant keeps the Latin-script pt-BR
 * fallback. The Chinese script rules are unchanged.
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

  it('M173 upgrade: pt-PT is first-class; other pt variants keep pt-BR', () => {
    expect(normalizeLocale('pt-PT')).toBe('pt-PT')
    expect(normalizeLocale('pt-BR')).toBe('pt-BR')
    expect(normalizeLocale('pt-AO')).toBe('pt-BR')
    expect(normalizeLocale('pt')).toBe('pt-BR')
  })

  it('the M173 platform locales resolve to their own catalogs', () => {
    expect(normalizeLocale('it-IT')).toBe('it')
    expect(normalizeLocale('ru_RU')).toBe('ru')
    expect(normalizeLocale('tr')).toBe('tr')
    expect(normalizeLocale('nl')).toBe('nl')
    expect(normalizeLocale('pl')).toBe('pl')
    expect(normalizeLocale('id')).toBe('id')
    expect(normalizeLocale('vi-VN')).toBe('vi')
    expect(normalizeLocale('th')).toBe('th')
    expect(normalizeLocale('ar-EG')).toBe('ar')
    expect(normalizeLocale('he')).toBe('he')
    expect(normalizeLocale('iw')).toBe('he')
    expect(normalizeLocale('hi')).toBe('hi')
    expect(normalizeLocale('uk')).toBe('uk')
    expect(normalizeLocale('sv')).toBe('sv')
    expect(normalizeLocale('cs')).toBe('cs')
  })

  it('supports zh-TW as a first-class locale with a complete catalog', () => {
    expect(SUPPORTED_LOCALES).toContain('zh-TW')
    expect(LOCALE_STORAGE_KEY).toBe('vexel:locale')
  })

  it('carries the M173 platform: at least 24 supported locales', () => {
    expect(SUPPORTED_LOCALES.length).toBeGreaterThanOrEqual(24)
  })

  it('still rejects unknown locales and the auto sentinel', () => {
    expect(normalizeLocale('auto')).toBeNull()
    expect(normalizeLocale(null)).toBeNull()
    expect(normalizeLocale('')).toBeNull()
    expect(normalizeLocale('klingon')).toBeNull()
    expect(normalizeLocale('nb-NO')).toBeNull()
  })
})
