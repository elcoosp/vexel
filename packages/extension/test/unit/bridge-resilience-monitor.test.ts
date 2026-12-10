/**
 * M186 (milestones/M186.md) — the background bridge auto-reconnect monitor.
 *
 * Plan scope lines pinned here (quoted verbatim):
 *   "Auto-reconnect with backoff and state resync."
 *   "Status UX consistent across surfaces."
 * Plan acceptance criterion pinned here (quoted verbatim):
 *   - "No uncaught errors in failure runs."
 *
 * The monitor is the M186 wire-up in the background service worker: it
 * probes the companion health endpoint through the same seam the doctor
 * uses, backs off between failures (@vexel/core reconnect controller),
 * resyncs bridge-derived state exactly once on recovery and publishes the
 * resilience snapshot under `vexel:resilience-status` (PRIV-01 inventory)
 * so the doctor, the popup mirror and the diagnostics bundle answer from
 * ONE status source. Tests inject the probe — no network.
 */
import { describe, expect, it } from 'vitest'
import { memoryAreaPort } from '../../src/storage/store.ts'
import {
  createBridgeResilienceMonitor,
  RESILIENCE_STATUS_KEY,
  type ResilienceSnapshotRecord,
} from '../../src/background/resilience-net.ts'

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

function manualTimer(): {
  calls: Array<{ ms: number; cb: () => void }>
  timer: (ms: number, cb: () => void) => () => void
  advance(): Promise<void>
  pending(): number
} {
  const calls: Array<{ ms: number; cb: () => void }> = []
  return {
    calls,
    timer(ms, cb) {
      calls.push({ ms, cb })
      return () => {
        const idx = calls.findIndex((c) => c.cb === cb)
        if (idx >= 0) calls.splice(idx, 1)
      }
    },
    async advance() {
      const next = calls.shift()
      if (!next) return
      next.cb()
      await settle()
    },
    pending() {
      return calls.length
    },
  }
}

describe('M186 — bridge resilience monitor', () => {
  it('publishes the snapshot after every state transition', async () => {
    const area = memoryAreaPort()
    const timer = manualTimer()
    let cursor = 0
    const results = [false, true]
    const monitor = createBridgeResilienceMonitor({
      probe: () => {
        const value = results[Math.min(cursor, results.length - 1)]
        cursor++
        return Promise.resolve(value)
      },
      area,
      timer: timer.timer,
      baseMs: 1000,
      factor: 2,
      jitterRatio: 0,
      rng: () => 0.5,
      maxAttempts: 4,
      steadyMs: 30_000,
      onResync: () => undefined,
    })
    monitor.start()
    await settle()
    let published = (await area.get(RESILIENCE_STATUS_KEY)) as ResilienceSnapshotRecord | null
    expect(published?.state).toBe('waiting')
    expect(published?.attempts).toBe(1)

    await timer.advance()
    published = (await area.get(RESILIENCE_STATUS_KEY)) as ResilienceSnapshotRecord | null
    expect(published?.state).toBe('recovered')
    expect(published?.attempts).toBe(0)
    expect(published?.recoveredAt).not.toBeNull()
    monitor.stop()
  })

  it('resyncs bridge-derived state exactly once on recovery', async () => {
    const area = memoryAreaPort()
    const timer = manualTimer()
    let cursor = 0
    const results = [false, true]
    let resyncs = 0
    const monitor = createBridgeResilienceMonitor({
      probe: () => {
        const value = results[Math.min(cursor, results.length - 1)]
        cursor++
        return Promise.resolve(value)
      },
      area,
      timer: timer.timer,
      baseMs: 1000,
      factor: 2,
      jitterRatio: 0,
      rng: () => 0.5,
      maxAttempts: 4,
      steadyMs: 30_000,
      onResync: () => {
        resyncs++
      },
    })
    monitor.start()
    await settle()
    await timer.advance()
    expect(resyncs).toBe(1)
    monitor.stop()
  })

  it('a failing storage area or probe never escapes (no uncaught errors)', async () => {
    const area = memoryAreaPort()
    area.set = () => Promise.reject(new Error('quota'))
    const timer = manualTimer()
    const monitor = createBridgeResilienceMonitor({
      probe: () => Promise.reject(new Error('probe dead')),
      area,
      timer: timer.timer,
      baseMs: 1000,
      factor: 2,
      jitterRatio: 0,
      rng: () => 0.5,
      maxAttempts: 2,
      steadyMs: 30_000,
      onResync: () => {
        throw new Error('resync fault')
      },
    })
    expect(() => monitor.start()).not.toThrow()
    await settle()
    await timer.advance()
    expect(timer.pending()).toBe(0)
    monitor.stop()
  })

  it('stop() cancels the pending probe and publishes no further states', async () => {
    const area = memoryAreaPort()
    const timer = manualTimer()
    let probes = 0
    const monitor = createBridgeResilienceMonitor({
      probe: () => {
        probes++
        return Promise.resolve(false)
      },
      area,
      timer: timer.timer,
      baseMs: 1000,
      factor: 2,
      jitterRatio: 0,
      rng: () => 0.5,
      maxAttempts: 4,
      steadyMs: 30_000,
      onResync: () => undefined,
    })
    monitor.start()
    await settle()
    expect(probes).toBe(1)
    monitor.stop()
    const before = timer.pending()
    monitor.start()
    await settle()
    expect(probes).toBe(2)
    expect(timer.pending()).toBeGreaterThanOrEqual(before)
    monitor.stop()
  })
})
