/**
 * M35 (milestones/M35.md) — the attached-context chip ledger.
 *
 * "Inline chips in composer showing attached context with remove button
 *  (composer-safe)." The ledger is pure and keyed by the composer element
 * (WeakMap — no page-origin storage, PRIV-02); the view renders the bar
 * OUTSIDE the editable region, anchored to the composer plate.
 */
import { describe, expect, it } from 'vitest'
import { createChipLedger } from '../../src/features/palette/chips'

describe('M35 — chip ledger (composer-safe, keyed by element)', () => {
  it('adds chips per composer and lists them in order', () => {
    const ledger = createChipLedger()
    const composerA = {} as HTMLElement
    const composerB = {} as HTMLElement
    const chip = ledger.add(composerA, { kind: 'file', label: 'config.ts', relPath: 'config.ts' })
    expect(chip.id).toMatch(/^chip-/)
    ledger.add(composerA, { kind: 'skill', label: 'review-pr' })
    ledger.add(composerB, { kind: 'pack', label: 'myrepo-pack.md' })
    expect(ledger.list(composerA).map((c) => c.label)).toEqual(['config.ts', 'review-pr'])
    expect(ledger.list(composerB).map((c) => c.label)).toEqual(['myrepo-pack.md'])
    // Unrelated composers stay isolated.
    expect(ledger.list({} as HTMLElement)).toEqual([])
  })

  it('remove deletes exactly one chip (the remove button seam)', () => {
    const ledger = createChipLedger()
    const composer = {} as HTMLElement
    const a = ledger.add(composer, { kind: 'file', label: 'a.ts', relPath: 'a.ts' })
    ledger.add(composer, { kind: 'file', label: 'b.ts', relPath: 'b.ts' })
    expect(ledger.remove(composer, a.id)).toBe(true)
    expect(ledger.list(composer).map((c) => c.label)).toEqual(['b.ts'])
    expect(ledger.remove(composer, a.id)).toBe(false)
  })

  it('the same relPath replaces its chip instead of duplicating', () => {
    const ledger = createChipLedger()
    const composer = {} as HTMLElement
    ledger.add(composer, { kind: 'file', label: 'config.ts', relPath: 'config.ts' })
    ledger.add(composer, { kind: 'file', label: 'config.ts', relPath: 'config.ts' })
    expect(ledger.list(composer)).toHaveLength(1)
  })

  it('caps the per-composer ledger at 20 chips (composer-safe growth bound)', () => {
    const ledger = createChipLedger()
    const composer = {} as HTMLElement
    for (let i = 0; i < 30; i++) {
      ledger.add(composer, { kind: 'file', label: 'f' + i + '.ts', relPath: 'f' + i + '.ts' })
    }
    expect(ledger.list(composer)).toHaveLength(20)
    expect(ledger.list(composer)[0].label).toBe('f10.ts')
  })
})
