/**
 * M38 (milestones/M38.md) — contextual tips.
 *
 * M38.md scope line pinned here (quoted verbatim):
 *   "Contextual tips (max 1 per session, dismissible, never in streaming)."
 *
 * The controller is PURE (no DOM, no i18n): the surface in
 * `features/onboarding.ts` renders the pill it decides on. Streaming is
 * sampled at call time through the injected `isStreaming` probe so a tip
 * can never pop while the answer is still streaming in.
 */
import { describe, expect, it } from 'vitest'
import { TIP_IDS, createTipController } from '../../src/features/tips'

describe('M38 — tips: max 1 per session', () => {
  it('shows the first tip and no other tip afterwards', () => {
    const tips = createTipController()
    expect(tips.maybeTip('save-code')).toBe('shown')
    expect(tips.active).toBe('save-code')
    expect(tips.maybeTip('palette-open')).toBe('suppressed-shown')
    expect(tips.maybeTip('save-code')).toBe('suppressed-shown')
    expect(tips.active).toBe('save-code')
  })

  it('a dismissed pill dismisses and the session cap stands', () => {
    const tips = createTipController()
    expect(tips.maybeTip('export-thread')).toBe('shown')
    expect(tips.dismiss()).toBe(true)
    expect(tips.active).toBeNull()
    expect(tips.dismissed).toBe(true)
    expect(tips.maybeTip('export-thread')).toBe('suppressed-shown')
    expect(tips.dismiss()).toBe(false)
  })

  it('unknown tip ids are refused (the catalog is the source of truth)', () => {
    const tips = createTipController()
    expect(tips.maybeTip('not-a-tip')).toBe('suppressed-shown')
    expect(tips.active).toBeNull()
  })

  it('the catalog exposes stable tip ids', () => {
    expect([...TIP_IDS]).toEqual(['save-code', 'palette-open', 'export-thread'])
  })
})

describe('M38 — tips: never in streaming', () => {
  it('a streaming page suppresses the tip without spending the session cap', () => {
    let streaming = true
    const tips = createTipController({ isStreaming: () => streaming })
    expect(tips.maybeTip('save-code')).toBe('suppressed-streaming')
    expect(tips.shownThisSession).toBe(false)
    streaming = false
    expect(tips.maybeTip('save-code')).toBe('shown')
    expect(tips.shownThisSession).toBe(true)
  })

  it('the default controller (no streaming probe) still shows', () => {
    const tips = createTipController()
    expect(tips.maybeTip('palette-open')).toBe('shown')
  })
})
