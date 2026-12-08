/**
 * M53 (milestones/M53.md) — the per-language toolbar preferences.
 *
 * Scope line pinned here (quoted verbatim): "Wrap/collapse/line numbers
 * persisted per language." The prefs module is the pure half: language
 * isolation, immutable patches, a bounded language map (the storage
 * facade's byte budgets — the M3 convention), defaults that never
 * surprise (nothing collapsed, nothing wrapped). The persistence seam is
 * injected: the M53 store (`vexel:code-toolbar-prefs:v1`) is wired by the
 * repair feature, unit tests use plain maps.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TOOLBAR_PREFS,
  LANGUAGE_CAP,
  patchPrefs,
  prefsForLanguage,
  type ToolbarPrefsMap,
} from '../../src/features/code-toolbar/prefs.ts'

describe('M53 — per-language toolbar prefs', () => {
  it('defaults: nothing wrapped, nothing collapsed, no line numbers', () => {
    expect(DEFAULT_TOOLBAR_PREFS).toEqual({ wrap: false, collapse: false, lineNumbers: false })
    expect(prefsForLanguage({}, 'python')).toEqual(DEFAULT_TOOLBAR_PREFS)
    expect(prefsForLanguage(undefined, 'rust')).toEqual(DEFAULT_TOOLBAR_PREFS)
  })

  it('prefs are per-language: python wrap never leaks into rust', () => {
    const map = patchPrefs({}, 'python', { wrap: true })
    expect(prefsForLanguage(map, 'python').wrap).toBe(true)
    expect(prefsForLanguage(map, 'rust').wrap).toBe(false)
  })

  it('patchPrefs is immutable and preserves untouched languages', () => {
    const first = patchPrefs({}, 'python', { wrap: true })
    const second = patchPrefs(first, 'go', { lineNumbers: true })
    expect(second).not.toBe(first)
    expect(first).toEqual({ python: { wrap: true, collapse: false, lineNumbers: false } })
    expect(prefsForLanguage(second, 'python').wrap).toBe(true)
    expect(prefsForLanguage(second, 'go').lineNumbers).toBe(true)
    // Unknown languages resolve to defaults first (no partial objects).
    expect(patchPrefs({}, 'ts', { collapse: true }).ts).toEqual({
      wrap: false,
      collapse: true,
      lineNumbers: false,
    })
  })

  it('the language map is bounded: the oldest language drops beyond the cap', () => {
    let map: ToolbarPrefsMap = {}
    for (let i = 0; i < LANGUAGE_CAP + 4; i += 1) {
      map = patchPrefs(map, 'lang' + String(i), { wrap: true })
    }
    expect(Object.keys(map).length).toBe(LANGUAGE_CAP)
    expect(map['lang0']).toBeUndefined()
    expect(map['lang' + String(LANGUAGE_CAP + 3)]).toBeDefined()
  })

  it('same language patch replaces in place (no duplicate keys, order kept)', () => {
    let map = patchPrefs({}, 'python', { wrap: true })
    map = patchPrefs(map, 'go', { collapse: true })
    map = patchPrefs(map, 'python', { wrap: false })
    expect(Object.keys(map)).toEqual(['python', 'go'])
    expect(prefsForLanguage(map, 'python').wrap).toBe(false)
  })
})
