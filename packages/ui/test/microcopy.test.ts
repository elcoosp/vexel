/**
 * M182 (milestones/M182.md) — the microcopy lint (the pure half; unit
 * project).
 *
 * Acceptance criterion pinned here, quoted verbatim from
 * milestones/M182.md:
 *   - "Microcopy reviewed in all locales." → the copy lint: rules that
 *     hold across locales (length budgets, placeholders, brand-voice
 *     swaps, helper terminal punctuation where the script has sentence
 *     punctuation) plus latin-script rules (sentence case, no trailing
 *     period on buttons) — script-aware, not anglocentric. Labels ride
 *     the caller's lingui catalogs (24 locales); the lint is the review
 *     tooling over any locale's copy.
 *
 * Scope items under test (M182.md §Scope — tasks):
 *   - "Microcopy review across locales." → microcopy.ts: the reviewed
 *     rule table (MICROCOPY_RULES ids), the per-kind length budgets
 *     (MICROCOPY_KIND_BUDGETS), the brand voice swap table (BRAND_VOICE)
 *     and lintMicrocopy.
 *   - "Design principles and brand guidelines." → BRAND_VOICE is the
 *     vocabulary data; docs/design-language.md restates the code.
 *
 * The DOM half (icons sprite + state illustrations) lives in
 * test/components/design-language.test.ts (ui-dom project).
 */
import { describe, expect, it } from 'vitest'
import {
  BRAND_VOICE,
  MICROCOPY_KIND_BUDGETS,
  MICROCOPY_RULES,
  lintMicrocopy,
  type MicrocopyEntry,
} from '../src/microcopy.ts'

describe('M182 — microcopy review across locales (the copy lint)', () => {
  const entry = (over: Partial<MicrocopyEntry>): MicrocopyEntry => ({
    id: 'test.entry',
    text: 'Save to workspace',
    kind: 'button',
    locale: 'en',
    ...over,
  })

  it('the reviewed rule table is pinned', () => {
    expect(MICROCOPY_RULES.map((r) => r.id).sort()).toEqual(
      [
        'sentence-case',
        'no-trailing-period',
        'terminal-period',
        'no-jargon',
        'length-budget',
        'no-placeholder',
      ].sort()
    )
  })

  it('the per-kind budgets are pinned', () => {
    expect(MICROCOPY_KIND_BUDGETS).toEqual({ button: 24, label: 32, title: 48, helper: 80 })
  })

  it('clean latin copy lints clean across kinds', () => {
    const entries: MicrocopyEntry[] = [
      entry({ id: 'btn.save', text: 'Save to workspace', kind: 'button' }),
      entry({ id: 'label.status', text: 'Repair status', kind: 'label' }),
      entry({ id: 'title.library', text: 'Thread library', kind: 'title' }),
      entry({
        id: 'helper.dedupe',
        text: 'Duplicate threads are merged by content hash.',
        kind: 'helper',
      }),
    ]
    expect(lintMicrocopy(entries)).toEqual([])
  })

  it('a trailing period on a button violates (buttons are not sentences)', () => {
    const violations = lintMicrocopy([entry({ text: 'Save changes.' })])
    expect(violations).toHaveLength(1)
    expect(violations[0]).toMatchObject({ rule: 'no-trailing-period', id: 'test.entry' })
  })

  it('helper text without a terminal period violates (helpers are sentences)', () => {
    const violations = lintMicrocopy([entry({ kind: 'helper', text: 'Duplicates merge by hash' })])
    expect(violations.map((v) => v.rule)).toContain('terminal-period')
  })

  it('over-budget copy violates with the measured length', () => {
    const violations = lintMicrocopy([
      entry({ kind: 'button', text: 'Save all pending changes to the workspace' }),
    ])
    expect(violations).toHaveLength(1)
    expect(violations[0]?.rule).toBe('length-budget')
  })

  it('placeholders are rejected in every locale', () => {
    for (const locale of ['en', 'ja', 'ar', 'de']) {
      const violations = lintMicrocopy([entry({ locale, text: 'TODO translate' })])
      expect(
        violations.map((v) => v.rule),
        locale
      ).toContain('no-placeholder')
    }
  })

  it('brand-voice jargon violates with the plain-word swap', () => {
    const violations = lintMicrocopy([
      entry({ kind: 'helper', text: 'Utilize the index to search faster.' }),
    ])
    const jargon = violations.find((v) => v.rule === 'no-jargon')
    expect(jargon).toBeDefined()
    expect(jargon?.detail).toContain('say "use"')
  })

  it('case rules are script-aware: CJK and RTL copy skip latin-only rules', () => {
    // No case, no latin terminal period — budgets/placeholders still hold.
    expect(
      lintMicrocopy([
        entry({ locale: 'ja', kind: 'button', text: '保存する' }),
        entry({ locale: 'ar', kind: 'helper', text: 'لا توجد نتائج' }),
      ])
    ).toEqual([])
  })

  it('multiple violations on one entry all surface', () => {
    const violations = lintMicrocopy([entry({ kind: 'button', text: 'Utilize this TODO.' })])
    expect(new Set(violations.map((v) => v.rule))).toEqual(
      new Set(['no-jargon', 'no-placeholder', 'no-trailing-period'])
    )
  })
})

describe('M182 — the brand voice is data (docs/design-language.md restates it)', () => {
  it('every swap maps a jargon term to a plain-word replacement', () => {
    for (const [term, replacement] of Object.entries(BRAND_VOICE)) {
      expect(term, term).not.toEqual(replacement)
      expect(replacement.length, term).toBeLessThanOrEqual(term.length)
    }
  })
})
