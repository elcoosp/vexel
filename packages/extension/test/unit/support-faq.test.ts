/**
 * M193 (milestones/M193.md) — the searchable local FAQ (RED first).
 *
 * Scope task 3 (quoted verbatim): "FAQ with search and Doctor links."
 *
 * The FAQ is a LOCAL corpus (shipped with the extension, no network) and
 * every entry that addresses a checkable failure carries a Doctor link —
 * the id of a real `doctor.ts` check (`DoctorCheckId`), so a suggestion
 * always names a check the Doctor page can actually run. The search is
 * deterministic: weighted token overlap over keywords/title/body with a
 * scope bonus, stable tie-break by entry order, zero-overlap queries
 * answer NOTHING (an honest empty result, never a filler hit).
 *
 * Test plan (milestone): "Workflow tests." — the suggestion workflow the
 * error viewer drives (`faqForGroup`) pins the scope/signature routing.
 */
import { describe, expect, it } from 'vitest'
import {
  DOCTOR_CHECK_IDS,
  FAQ_ENTRIES,
  faqForGroup,
  searchFaq,
  type FaqEntry,
} from '../../src/features/support-faq.ts'

describe('M193 FAQ corpus (every Doctor link names a real doctor.ts check)', () => {
  it('ships a non-empty corpus with unique stable ids', () => {
    expect(FAQ_ENTRIES.length).toBeGreaterThanOrEqual(8)
    const ids = FAQ_ENTRIES.map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/)
  })

  it('carries only real Doctor check ids (the link cannot 404 inside the product)', () => {
    for (const entry of FAQ_ENTRIES) {
      if (entry.doctorCheck !== undefined) {
        expect(DOCTOR_CHECK_IDS).toContain(entry.doctorCheck)
      }
    }
  })

  it('covers the surfaces the Doctor checks and the M171 scopes name', () => {
    const scopes = new Set(FAQ_ENTRIES.flatMap((entry) => entry.scopes))
    for (const scope of ['bridge', 'fs', 'storage', 'repair', 'paste', 'adapter']) {
      expect(scopes.has(scope)).toBe(true)
    }
  })
})

describe('M193 searchFaq ("FAQ with search")', () => {
  it('ranks a keyword hit first and deterministically', () => {
    const hits = searchFaq('bridge unreachable pairing')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]!.entry.scopes).toContain('bridge')
    const again = searchFaq('bridge unreachable pairing')
    expect(hits.map((hit) => hit.entry.id)).toEqual(again.map((hit) => hit.entry.id))
  })

  it('answers nothing for a zero-overlap query (no filler hits)', () => {
    expect(searchFaq('zzzqqq unrelatedwaffle')).toEqual([])
  })

  it('honours the limit', () => {
    const hits = searchFaq('bridge folder storage repair paste', { limit: 2 })
    expect(hits.length).toBe(2)
  })
})

describe('M193 faqForGroup (the error-viewer suggestion workflow)', () => {
  it('routes an error group by scope, name and message tokens', () => {
    const hit = faqForGroup({
      signature: 'TypeError|at renderTurn (src/f.ts:N)|render failed',
      count: 3,
      firstAt: 0,
      lastAt: 0,
      sample: {
        name: 'TypeError',
        message: 'repair fence render failed',
        stack: '',
        scope: 'repair',
        capturedAt: 0,
      },
    })
    expect(hit.length).toBeGreaterThan(0)
    expect(hit[0]!.entry.scopes).toContain('repair')
  })

  it('prefers scoped entries over generic ones for the same token', () => {
    const scoped = faqForGroup({
      signature: 's',
      count: 1,
      firstAt: 0,
      lastAt: 0,
      sample: {
        name: 'Error',
        message: 'quota exceeded',
        stack: '',
        scope: 'storage',
        capturedAt: 0,
      },
    })
    expect(scoped[0]!.entry.doctorCheck).toBe('storage.quota')
  })

  it('answers honestly empty for a scope and message no entry covers', () => {
    const hits = faqForGroup({
      signature: 's',
      count: 1,
      firstAt: 0,
      lastAt: 0,
      sample: {
        name: 'Zzz',
        message: 'zzzqqq unrelatedwaffle',
        stack: '',
        scope: 'nope',
        capturedAt: 0,
      },
    })
    expect(hits).toEqual([])
  })
})

describe('M193 FAQ determinism contract', () => {
  it('every entry has non-empty title, body, keywords and scopes', () => {
    for (const entry of FAQ_ENTRIES as readonly FaqEntry[]) {
      expect(entry.title.length).toBeGreaterThan(0)
      expect(entry.body.length).toBeGreaterThan(0)
      expect(entry.keywords.length).toBeGreaterThan(0)
      expect(entry.scopes.length).toBeGreaterThan(0)
    }
  })
})
