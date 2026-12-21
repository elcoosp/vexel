/**
 * M186 (milestones/M186.md) — the status-UX read side: the reader every
 * status surface shares and the indicator state it maps to.
 *
 * Plan scope lines pinned here (quoted verbatim):
 *   "Status UX consistent across surfaces."
 *   "Failure injection tests."
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Every failure mode in the matrix has tested behavior."
 *   - "No uncaught errors in failure runs."
 *
 * The monitor publishes the snapshot under `vexel:resilience-status`; the
 * doctor (M38 page), the popup health line (M5) and the diagnostics bundle
 * (M5) must all ANSWER FROM THAT ONE RECORD — these tests pin the reader
 * (validated, hostile-storage-proof) and the pure state mapping the popup
 * indicator and the doctor finding share. The round-trip case publishes a
 * real snapshot through createBridgeResilienceMonitor first, so the read
 * seam is exercised exactly as the background writes it.
 */
import { describe, expect, it } from 'vitest'
import { memoryAreaPort, type StorageAreaPort } from '../../src/storage/store.ts'
import {
  createBridgeResilienceMonitor,
  readResilienceSnapshot,
  resilienceSurfaceState,
  RESILIENCE_STATUS_KEY,
  type ResilienceSnapshotRecord,
} from '../../src/background/resilience-net.ts'

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

/** A published record shaped exactly like the monitor writes it. */
function storedRecord(overrides?: Partial<ResilienceSnapshotRecord>): ResilienceSnapshotRecord {
  return {
    state: 'waiting',
    attempts: 3,
    lastProbeAt: 1_000,
    recoveredAt: null,
    dependency: 'bridge',
    updatedAt: 1_100,
    resync: null,
    ...overrides,
  }
}

/** A storage area whose every read throws (the failure-injection area). */
function hostileArea(): StorageAreaPort {
  return {
    get: async () => {
      throw new Error('storage host gone')
    },
    set: async () => {},
  } as StorageAreaPort
}

describe('M186 — readResilienceSnapshot (the one status source)', () => {
  it('round-trips a record the monitor really published', async () => {
    const area = memoryAreaPort()
    const monitor = createBridgeResilienceMonitor({
      area,
      probe: async () => false,
      timer: () => () => {},
    })
    monitor.start()
    await settle()
    const read = await readResilienceSnapshot(area)
    expect(read).not.toBeNull()
    expect(read?.dependency).toBe('bridge')
    // A failing first probe with no timer advance leaves the controller
    // in the backoff wait — exactly what the surfaces must show.
    expect(read?.state).toBe('waiting')
    monitor.stop()
  })

  it('answers the stored record verbatim (state, attempts, resync)', async () => {
    const area = memoryAreaPort()
    await area.set(RESILIENCE_STATUS_KEY, storedRecord({ resync: { ok: true, version: 3 } }))
    const read = await readResilienceSnapshot(area)
    expect(read).toEqual(storedRecord({ resync: { ok: true, version: 3 } }))
  })

  it('reads null when nothing was published yet (fresh profile)', async () => {
    expect(await readResilienceSnapshot(memoryAreaPort())).toBeNull()
  })

  it('failure injection: every corrupt shape reads as null, never throws', async () => {
    const shapes: unknown[] = [
      null,
      undefined,
      7,
      'probing',
      [],
      ['waiting'],
      { state: 'waiting' }, // attempts missing
      { state: 'nope', attempts: 1 }, // unknown state
      { attempts: 2 }, // state missing
      storedRecord({ attempts: 1.5 }), // non-integer attempts
      storedRecord({ dependency: 'fs' }), // wrong dependency
      storedRecord({ resync: { ok: 'yes' } }), // resync not {ok: boolean}
    ]
    for (const shape of shapes) {
      const area = memoryAreaPort()
      await area.set(RESILIENCE_STATUS_KEY, shape as Record<string, unknown>)
      expect(await readResilienceSnapshot(area), JSON.stringify(shape)).toBeNull()
    }
  })

  it('failure injection: a hostile storage area reads as null without throwing', async () => {
    const read = await readResilienceSnapshot(hostileArea())
    expect(read).toBeNull()
  })
})

describe('M186 — resilienceSurfaceState (the shared indicator mapping)', () => {
  it('maps every reconnect state onto exactly one surface level', () => {
    expect(resilienceSurfaceState(null)).toEqual({ level: 'normal', attempts: 0, resyncOk: null })
    expect(resilienceSurfaceState(storedRecord({ state: 'idle' }))).toEqual({
      level: 'normal',
      attempts: 3,
      resyncOk: null,
    })
    expect(resilienceSurfaceState(storedRecord({ state: 'probing' })).level).toBe('reconnecting')
    expect(resilienceSurfaceState(storedRecord({ state: 'waiting' })).level).toBe('reconnecting')
    expect(resilienceSurfaceState(storedRecord({ state: 'given-up' })).level).toBe('given-up')
  })

  it('recovered counts as reconnected only after real failures', () => {
    expect(resilienceSurfaceState(storedRecord({ state: 'recovered', attempts: 5 }))).toEqual({
      level: 'recovered',
      attempts: 5,
      resyncOk: null,
    })
    // Never-failed steady monitoring is just "normal" — no recovery story.
    expect(resilienceSurfaceState(storedRecord({ state: 'recovered', attempts: 0 })).level).toBe(
      'normal'
    )
  })

  it('carries the resync outcome so surfaces can explain a failed resync', () => {
    expect(resilienceSurfaceState(storedRecord({ resync: { ok: false } })).resyncOk).toBe(false)
    expect(resilienceSurfaceState(storedRecord({ resync: { ok: true } })).resyncOk).toBe(true)
  })
})
