/**
 * M33 (milestones/M33.md) — the background notification history ring.
 *
 * Scope line pinned here (quoted verbatim):
 *   "History drawer (last 50) accessible from the popup and a shortcut."
 *
 * The popup reads the ring over the typed RPC wire (`notify.history`); the
 * content surface records into it (`notify.push`). The ring itself is pure
 * logic — session-scoped, no storage keys added (the M20 privacy inventory
 * stays untouched).
 */
import { describe, expect, it } from 'vitest'
import { createNotifyHistory } from '../../src/background/notify-history'

describe('M33 — the background notify history ring', () => {
  it('records pushes capped at 50, newest first, with timestamps', () => {
    const ring = createNotifyHistory(50)
    for (let i = 0; i < 55; i++) {
      ring.push({ kind: 'info', title: 'n' + String(i), at: 1000 + i })
    }
    const history = ring.list()
    expect(history).toHaveLength(50)
    expect(history[0]?.title).toBe('n54')
    expect(history[0]?.at).toBe(1054)
    expect(history[49]?.title).toBe('n5')
  })

  it('clamps oversized titles/details and drops unknown fields', () => {
    const ring = createNotifyHistory(50)
    ring.push({ kind: 'error', title: 'x'.repeat(500), detail: 'y'.repeat(500), at: 5 })
    const entry = ring.list()[0]
    expect(entry?.title.length).toBeLessThanOrEqual(300)
    expect(entry?.detail?.length).toBeLessThanOrEqual(500)
    expect(Object.keys(entry ?? {}).sort()).toEqual(['at', 'detail', 'kind', 'title'])
  })

  it('clear() empties the ring (popup "clear" affordance stays honest)', () => {
    const ring = createNotifyHistory(50)
    ring.push({ kind: 'info', title: 'i', at: 1 })
    ring.clear()
    expect(ring.list()).toHaveLength(0)
  })
})
