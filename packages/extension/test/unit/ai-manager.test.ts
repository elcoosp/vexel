/**
 * ai-manager — the M105 background-side manager over injected ports.
 *
 * The pure decision tables are pinned in ai-capability.test.ts; this suite
 * pins the MANAGER wiring: the port seams degrade instead of throwing, the
 * bundled engine is auto-registered, the consent gates ride the wire, the
 * fallback run path executes over a (fake) Worker with the real protocol
 * manager, and the idle unload disposes the engine instance.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createAiManager,
  createEngineWorkerManager,
  globalThisNativeAiPort,
  type AiManagerPorts,
  type AiSettingsEnv,
  type EngineWorkerLike,
  type NativeAiPort,
} from '../../src/features/ai-manager'
import {
  runExtractiveEngine,
  type EngineReply,
  type EngineRequest,
} from '../../src/features/ai-engine'

const ENV: AiSettingsEnv = { enabled: true, allowFallbackEngine: true, idleUnloadSeconds: 120 }

function makePorts(overrides?: Partial<AiManagerPorts>): AiManagerPorts {
  const records: Record<string, never> = {}
  const store = new Map<string, unknown>()
  return {
    native: () => null,
    storageEstimate: async () => ({ usage: 1024, quota: 1024 * 1024 * 100 }),
    battery: async () => null,
    saveData: () => false,
    loadRecords: async () => (store.get('records') as Record<string, never>) ?? {},
    saveRecords: async (next) => {
      store.set('records', next)
      void records
      return true
    },
    ...overrides,
  }
}

/** A fake Worker that answers with the REAL engine (in-process). */
function fakeEngineWorker(): EngineWorkerLike {
  const listeners: Array<(ev: MessageEvent<unknown>) => void> = []
  return {
    postMessage(msg) {
      const { id, req } = msg as { id: number; req: EngineRequest }
      const reply: EngineReply = runExtractiveEngine(req)
      setTimeout(() => {
        for (const listener of listeners) listener({ data: { id, reply } } as MessageEvent)
      }, 0)
    },
    terminate() {
      /* fake */
    },
    addEventListener(_type, cb) {
      listeners.push(cb)
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('M105 manager — capability matrix over ports', () => {
  it('answers unavailable when the context exposes no native surface', async () => {
    const manager = createAiManager(makePorts({ engineWorkerFactory: () => fakeEngineWorker() }))
    const caps = await manager.capabilities(ENV)
    expect(caps.apis).toHaveLength(4)
    for (const cap of caps.apis) expect(cap.state).toBe('unavailable')
    expect(caps.fallback).toBe(true)
    // The summarize task still degrades to the bundled engine.
    const outcome = await manager.run({ task: 'summarize', input: 'One. Two. Three.' }, ENV)
    expect(outcome).toMatchObject({ outcome: 'done', engine: 'extractive' })
  })

  it('fail-soft: a missing engine worker degrades the run instead of throwing', async () => {
    const manager = createAiManager(makePorts())
    const outcome = await manager.run({ task: 'summarize', input: 'One. Two.' }, ENV)
    expect(outcome).toEqual({ outcome: 'degraded', reason: 'no-capability' })
  })

  it('probes the native port and folds the fallback allow-flag', async () => {
    const native: NativeAiPort = {
      availability: async (api) => (api === 'summarizer' ? 'available' : 'unavailable'),
      run: async () => 'native summary',
    }
    const manager = createAiManager(makePorts({ native: () => native }))
    const caps = await manager.capabilities(ENV)
    expect(caps.apis.find((c) => c.api === 'summarizer')).toMatchObject({
      state: 'available',
      engine: 'native',
    })
    const off = await manager.capabilities({ ...ENV, allowFallbackEngine: false })
    expect(off.fallback).toBe(false)
    // With the fallback disallowed and only the summarizer present, the
    // write task (unavailable native) degrades instead of throwing.
    const outcome = await manager.run(
      { task: 'write', input: 'hello' },
      {
        ...ENV,
        allowFallbackEngine: false,
      }
    )
    expect(outcome).toEqual({ outcome: 'degraded', reason: 'no-capability' })
  })
})

describe('M105 manager — the model store and the consent wire', () => {
  it('auto-registers the bundled engine and surfaces the storage estimate', async () => {
    const manager = createAiManager(makePorts())
    const res = await manager.models()
    expect(res.models.some((m) => m.id === 'engine:extractive')).toBe(true)
    expect(res.usage).toEqual({ usage: 1024, quota: 1024 * 1024 * 100 })
  })

  it('enforces both download gates on the wire and persists the state', async () => {
    const manager = createAiManager(makePorts())
    // The bundled engine ships ready by construction — a download is a
    // no-op the pure table refuses.
    expect(
      await manager.download('engine:extractive', { consent: true, sizeDisplayed: true })
    ).toEqual({ ok: false, reason: 'already-ready' })
    expect(await manager.remove('engine:extractive')).toEqual({ ok: false })
    // A registered NATIVE model goes through BOTH gates.
    const seeded = createAiManager(
      makePorts({
        loadRecords: async () => ({
          'native:summarizer': {
            id: 'native:summarizer',
            kind: 'native',
            api: 'summarizer',
            label: 'Built-in Summarizer model',
            state: 'registered',
            bytes: null,
            sha256: null,
            updatedAt: 0,
          },
        }),
        saveRecords: async () => true,
      })
    )
    expect(
      await seeded.download('native:summarizer', { consent: false, sizeDisplayed: true })
    ).toEqual({ ok: false, reason: 'consent-required' })
    expect(
      await seeded.download('native:summarizer', { consent: true, sizeDisplayed: false })
    ).toEqual({ ok: false, reason: 'size-must-be-shown' })
    expect(
      await seeded.download('native:summarizer', { consent: true, sizeDisplayed: true })
    ).toEqual({ ok: true, state: 'ready' })
    // Unknown ids are refused.
    expect(
      await manager.download('native:nope', { consent: true, sizeDisplayed: true })
    ).toMatchObject({ ok: false })
  })

  it('native records remove and verify as browser-managed; engine verifies', async () => {
    const manager = createAiManager(makePorts())
    expect(await manager.verify('engine:extractive')).toEqual({ verdict: 'verified' })
    const seeded = createAiManager(
      makePorts({
        loadRecords: async () => ({
          'native:summarizer': {
            id: 'native:summarizer',
            kind: 'native',
            api: 'summarizer',
            label: 'Built-in Summarizer model',
            state: 'ready',
            bytes: null,
            sha256: null,
            updatedAt: 0,
          },
        }),
        saveRecords: async () => true,
      })
    )
    expect(await seeded.verify('native:summarizer')).toEqual({ verdict: 'browser-managed' })
    expect(await seeded.remove('native:summarizer')).toEqual({ ok: true })
  })
})

describe('M105 manager — the fallback run path (real protocol, fake Worker)', () => {
  it('runs the bundled engine through the Worker protocol manager', async () => {
    const manager = createAiManager(makePorts({ engineWorkerFactory: () => fakeEngineWorker() }))
    const outcome = await manager.run(
      { task: 'summarize', input: 'A short first sentence. A second sentence.' },
      ENV
    )
    expect(outcome).toMatchObject({ outcome: 'done', engine: 'extractive' })
    if (outcome.outcome === 'done') expect(outcome.text.length).toBeGreaterThan(0)
    manager.disposeEngines()
  })

  it('a worker that never answers degrades within the deadline, never hangs', async () => {
    vi.useFakeTimers()
    const silent: EngineWorkerLike = {
      postMessage: () => undefined,
      terminate: () => undefined,
      addEventListener: () => undefined,
    }
    const manager = createAiManager(makePorts({ engineWorkerFactory: () => silent }))
    const promise = manager.run({ task: 'summarize', input: 'hello', timeoutMs: 1000 }, ENV)
    const asserted = promise.then((outcome) => {
      expect(outcome).toEqual({ outcome: 'degraded', reason: 'no-capability' })
    })
    await vi.runAllTimersAsync()
    await asserted
    manager.disposeEngines()
  })

  it('respects the opt-in at the manager level too', async () => {
    const manager = createAiManager(makePorts())
    const outcome = await manager.run(
      { task: 'summarize', input: 'hello' },
      { ...ENV, enabled: false }
    )
    expect(outcome).toEqual({ outcome: 'degraded', reason: 'disabled' })
  })
})

describe('M105 manager — the native port adapter and idle unload', () => {
  it('the production port probes defensively on a bare globalThis', async () => {
    const port = globalThisNativeAiPort()
    expect(await port.availability('summarizer')).toBe('unavailable')
    await expect(
      port.run('summarizer', 'x', { signal: new AbortController().signal, streaming: false })
    ).rejects.toThrow()
  })

  it('idle unload terminates the worker after the idle window, never mid-run', async () => {
    vi.useFakeTimers()
    let terminated = 0
    const factory = (): EngineWorkerLike => {
      const listeners: Array<(ev: MessageEvent<unknown>) => void> = []
      return {
        postMessage(msg) {
          const { id, req } = msg as { id: number; req: EngineRequest }
          setTimeout(() => {
            for (const listener of listeners)
              listener({ data: { id, reply: runExtractiveEngine(req) } } as MessageEvent)
          }, 0)
        },
        terminate() {
          terminated += 1
        },
        addEventListener(_type, cb) {
          listeners.push(cb)
        },
      }
    }
    // Default clock (fake Date.now advances with the timers).
    const manager = createEngineWorkerManager(factory, 60_000)
    const promise = manager.run({ task: 'summarize', input: 'hello' }, 5000)
    await vi.advanceTimersByTimeAsync(0)
    await promise
    // The reply flushed; the unload timer is armed but has not fired.
    expect(terminated).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(terminated).toBe(1)
    // Unload is not destructive: the next run transparently restarts a
    // fresh worker (and its own idle timer, which runAllTimersAsync also
    // fires — two terminates total).
    const second = manager.run({ task: 'summarize', input: 'hello' }, 5000)
    await vi.runAllTimersAsync()
    await second
    expect(terminated).toBe(2)
  })
})
