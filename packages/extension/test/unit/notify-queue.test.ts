/**
 * M33 (milestones/M33.md) — the notification queue core.
 *
 * ROADMAP.md §P2, M33 acceptance criterion pinned here (quoted verbatim):
 *   "Errors are never auto-dismissed within 8 s."
 *
 * Plus the scope line this file pins:
 *   "`notify({kind, title, detail, actions, ttl})` API; kinds:
 *   info/success/warning/error/progress." and "Queue with stacking, dedupe
 *   by key, pause on hover/focus, error TTL >= 8 s or sticky."
 *
 * The queue is pure logic (injectable clock — the DOM host is a thin shell
 * over it, the AGENTS.md "boring, testable core" principle).
 */
import { describe, expect, it } from 'vitest'
import { NotificationQueue, type QueueClock } from '../../src/features/notify'

/** Deterministic manual clock: tests advance time explicitly. */
function fakeClock(): QueueClock & { advance(ms: number): void; pendingTimers(): number } {
  let time = 1_700_000_000_000
  let nextHandle = 1
  const timers: Array<{ due: number; fn: () => void; handle: number; cancelled: boolean }> = []
  return {
    now: () => time,
    schedule(fn: () => void, ms: number) {
      const handle = nextHandle++
      timers.push({ due: time + ms, fn, handle, cancelled: false })
      return handle
    },
    cancel(handle: unknown) {
      const timer = timers.find((t) => t.handle === handle)
      if (timer) timer.cancelled = true
    },
    advance(ms: number) {
      time += ms
      for (const timer of [...timers].sort((a, b) => a.due - b.due)) {
        if (!timer.cancelled && timer.due <= time) {
          timer.cancelled = true
          timer.fn()
        }
      }
    },
    pendingTimers: () => timers.filter((t) => !t.cancelled).length,
  }
}

describe('M33 — notify({kind, ...}) API with the five kinds', () => {
  it('accepts info/success/warning/error/progress', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    const kinds = ['info', 'success', 'warning', 'error', 'progress'] as const
    for (const kind of kinds) {
      const item = queue.push({ kind, title: 'T (' + kind + ')' })
      expect(item.kind).toBe(kind)
    }
    expect(queue.pending()).toHaveLength(5)
  })

  it('rejects kinds outside the five-kind vocabulary', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    expect(() => queue.push({ kind: 'bogus' as unknown as 'info', title: 'T' })).toThrow(/kind/)
  })
})

describe('M33 acceptance — errors are never auto-dismissed within 8 s', () => {
  it('errors default to a ttl of at least 8000 ms', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    const item = queue.push({ kind: 'error', title: 'Save failed' })
    expect(item.ttlMs).toBeGreaterThanOrEqual(8000)
  })

  it('an explicit shorter error ttl is clamped up to 8000 ms', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    const item = queue.push({ kind: 'error', title: 'Save failed', ttlMs: 3000 })
    expect(item.ttlMs).toBe(8000)
  })

  it('an error is still pending at 7.9 s and gone after its ttl', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    queue.push({ kind: 'error', title: 'Save failed' })
    clock.advance(7900)
    expect(queue.pending()).toHaveLength(1)
    clock.advance(200)
    expect(queue.pending()).toHaveLength(0)
  })
})

describe('M33 — queue defaults, stacking and dedupe', () => {
  it('info/success default to the 2.9 s surface contract, warning to 6 s', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    expect(queue.push({ kind: 'info', title: 'i' }).ttlMs).toBe(2900)
    expect(queue.push({ kind: 'success', title: 's' }).ttlMs).toBe(2900)
    expect(queue.push({ kind: 'warning', title: 'w' }).ttlMs).toBe(6000)
  })

  it('progress notifications are sticky (no auto-dismiss timer)', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    const item = queue.push({ kind: 'progress', title: 'Packing…' })
    expect(item.ttlMs).toBe(0)
    clock.advance(60_000)
    expect(queue.pending()).toHaveLength(1)
  })

  it('different keys stack (no more one-toast-replaces-the-error)', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    queue.push({ kind: 'success', title: 'Saved', key: 'save' })
    queue.push({ kind: 'error', title: 'Lint failed', key: 'lint' })
    expect(queue.pending()).toHaveLength(2)
  })

  it('dedupe by key replaces the pending item and its timer', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    queue.push({ kind: 'progress', title: 'Packing…', key: 'pack' })
    const updated = queue.push({ kind: 'progress', title: 'Packing 2 files…', key: 'pack' })
    expect(queue.pending()).toHaveLength(1)
    expect(queue.pending()[0]?.id).toBe(updated.id)
    expect(queue.pending()[0]?.title).toBe('Packing 2 files…')
  })
})

describe('M33 — pause on hover/focus freezes the remaining time', () => {
  it('nothing expires while paused; time resumes after resume()', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    queue.push({ kind: 'info', title: 'i' })
    queue.pause()
    clock.advance(60_000)
    expect(queue.pending()).toHaveLength(1)
    queue.resume()
    clock.advance(2900)
    expect(queue.pending()).toHaveLength(0)
  })
})

describe('M33 — progress lifecycle: update, complete, fail', () => {
  it('complete(progress) resolves to a success with the normal ttl', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    const handle = queue.push({ kind: 'progress', title: 'Packing…', key: 'pack' })
    queue.complete(handle.id, { title: 'Packed 3 files' })
    const item = queue.pending()[0]
    expect(item?.kind).toBe('success')
    expect(item?.title).toBe('Packed 3 files')
    expect(item?.ttlMs).toBe(2900)
  })

  it('fail(progress) resolves to an error that lives at least 8 s', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    const handle = queue.push({ kind: 'progress', title: 'Packing…', key: 'pack' })
    queue.fail(handle.id, 'Folder vanished')
    const item = queue.pending()[0]
    expect(item?.kind).toBe('error')
    expect(item?.detail).toBe('Folder vanished')
    expect(item?.ttlMs).toBeGreaterThanOrEqual(8000)
  })
})

describe('M33 — history: last 50 with timestamps', () => {
  it('records every push with its timestamp, capped at 50, newest first', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    for (let i = 0; i < 60; i++) {
      queue.push({ kind: 'info', title: 'n' + String(i) })
      clock.advance(1)
    }
    const history = queue.history()
    expect(history).toHaveLength(50)
    expect(history[0]?.title).toBe('n59')
    expect(history[49]?.title).toBe('n10')
    expect(history[0]!.at).toBeGreaterThanOrEqual(history[49]!.at)
  })

  it('progress completions update the record (one history row per key)', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    const handle = queue.push({ kind: 'progress', title: 'Saving…', key: 'save' })
    queue.complete(handle.id, { title: 'Saved x.ts' })
    const history = queue.history()
    expect(history).toHaveLength(1)
    expect(history[0]?.title).toBe('Saved x.ts')
    expect(history[0]?.kind).toBe('success')
  })
})

describe('M33 — expiry notifications for the host shell', () => {
  it('onExpire fires once per expired item with the payload', () => {
    const clock = fakeClock()
    const queue = new NotificationQueue({ clock })
    const expired: string[] = []
    queue.onExpire((item) => expired.push(item.title))
    queue.push({ kind: 'info', title: 'i' })
    clock.advance(2900)
    expect(expired).toEqual(['i'])
    clock.advance(10_000)
    expect(expired).toEqual(['i'])
  })
})
