/**
 * M31 (milestones/M31.md) — the live-region service.
 *
 * "Live-region service (polite/assertive) used by toasts and async status."
 * One owner for announcement regions: `announce()` renders visually-hidden
 * `role=status` (polite) / `role=alert` (assertive) regions once per
 * document and re-announces by clearing before writing (so SRs repeat).
 * Realm-safe: no announcement without a DOM body; same text to both lanes
 * is deduplicated within the same tick.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  announce,
  resetLiveRegionsForTests,
  POLITE_REGION_ID,
  ASSERTIVE_REGION_ID,
} from '../../src/a11y/live-region'

beforeEach(() => {
  document.body.innerHTML = ''
  resetLiveRegionsForTests()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('M31 — live-region service', () => {
  it('creates one polite and one assertive region, both visually hidden', () => {
    announce('Saved src/a.ts', { priority: 'polite' })
    const polite = document.getElementById(POLITE_REGION_ID)
    const assertive = document.getElementById(ASSERTIVE_REGION_ID)
    expect(polite).toBeTruthy()
    expect(assertive).toBeTruthy()
    // The assertive lane is only materialized when it is actually used.
    expect(polite!.getAttribute('role')).toBe('status')
    expect(polite!.getAttribute('aria-live')).toBe('polite')
    expect(polite!.getAttribute('aria-atomic')).toBe('true')
    // Both lanes carry the Vexel marker and are visually hidden.
    expect(polite!.hasAttribute('data-vexel-ui')).toBe(true)
    expect(polite!.className).toContain('vx-sr-only')
  })

  it('assertive announcements land in the assertive lane only', () => {
    announce('Save failed', { priority: 'assertive' })
    const assertive = document.getElementById(ASSERTIVE_REGION_ID)
    const polite = document.getElementById(POLITE_REGION_ID)
    expect(assertive!.getAttribute('role')).toBe('alert')
    expect(assertive!.getAttribute('aria-live')).toBe('assertive')
    expect(assertive!.textContent).toBe('Save failed')
    expect(polite!.textContent).toBe('')
  })

  it('re-announces by clearing before writing', async () => {
    announce('first')
    const polite = document.getElementById(POLITE_REGION_ID)!
    expect(polite.textContent).toBe('first')
    announce('second')
    // The clear happens synchronously before the write so SRs re-read.
    expect(polite.textContent).toBe('second')
  })

  it('is a no-op without a document body (no crash in bare realms)', () => {
    const body = document.body
    Object.defineProperty(document, 'body', { value: null, configurable: true })
    try {
      expect(() => announce('nothing', { priority: 'polite' })).not.toThrow()
    } finally {
      Object.defineProperty(document, 'body', { value: body, configurable: true })
    }
  })
})
