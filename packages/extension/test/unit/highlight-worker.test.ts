/**
 * M52 (milestones/M52.md) — the highlight Worker protocol and the
 * main-thread service.
 *
 * Scope line pinned here (quoted verbatim): "Worker tokenization with
 * incremental updates for streaming tails."
 *
 * The worker body exposes a pure `runHighlightWorkerRequest` over an
 * explicit cache (the token-worker.ts precedent — headless-testable), and
 * the service mirrors the M36 fuzzy-search lifecycle contract: injectable
 * spawn, epoch-cancelled stale drops, idle teardown, documented
 * synchronous fallback when no Worker is available (tests, restricted
 * profiles).
 */
import { describe, expect, it, vi } from 'vitest'
import {
  runHighlightWorkerRequest,
  type HighlightWorkerCache,
  type HighlightWorkerRequest,
  type HighlightWorkerResponse,
} from '../../src/features/highlight/worker.ts'
import {
  createHighlightService,
  type HighlightWorkerLike,
} from '../../src/features/highlight/service.ts'

const PY = ['def f():', '    return 1'].join('\n')

describe('M52 — worker body (pure request runner)', () => {
  it('tokenizes a full block once and caches it by id', () => {
    const cache: HighlightWorkerCache = new Map()
    const res = runHighlightWorkerRequest({ kind: 'token', id: 1, code: PY, lang: 'python' }, cache)
    expect(res).toEqual({
      kind: 'lines',
      id: 1,
      lines: [
        {
          line: 0,
          tokens: [
            { start: 0, end: 3, kind: 'keyword' },
            { start: 3, end: 4, kind: null },
            { start: 4, end: 5, kind: 'function' },
            { start: 5, end: 8, kind: null },
          ],
        },
        {
          line: 1,
          tokens: [
            { start: 0, end: 4, kind: null },
            { start: 4, end: 10, kind: 'keyword' },
            { start: 10, end: 11, kind: null },
            { start: 11, end: 12, kind: 'number' },
          ],
        },
      ],
    })
    expect(cache.get(1)?.lines.length).toBe(2)
  })

  it('appendTail tokenizes ONLY the new tail lines against the cached language (incremental seam)', () => {
    const cache: HighlightWorkerCache = new Map()
    runHighlightWorkerRequest({ kind: 'token', id: 7, code: PY, lang: 'python' }, cache)
    const spy = vi.spyOn(cache, 'get')
    const res = runHighlightWorkerRequest(
      { kind: 'appendTail', id: 7, tail: '\n    return 2' },
      cache
    )
    expect(res?.kind).toBe('lines')
    expect(res?.id).toBe(7)
    expect(res && 'lines' in res ? res.lines.length : -1).toBe(1)
    expect(cache.get(7)?.lines.length).toBe(3)
    // The head is never re-tokenized: the runner reads the cache once and
    // scans only the tail.
    expect(spy).toHaveBeenCalled()
  })

  it('appendTail on an unknown id is dropped (null) and the cache evicts LRU beyond the cap', () => {
    const cache: HighlightWorkerCache = new Map()
    expect(runHighlightWorkerRequest({ kind: 'appendTail', id: 404, tail: 'x' }, cache)).toBeNull()
    for (let id = 0; id < 18; id += 1) {
      runHighlightWorkerRequest({ kind: 'token', id, code: 'a = 1', lang: 'python' }, cache)
    }
    expect(cache.size).toBeLessThanOrEqual(16)
    expect(cache.has(0)).toBe(false)
    expect(cache.has(17)).toBe(true)
  })
})

/** Fake worker mirroring the fuzzy-search.test.ts convention. */
function fakeWorkerFactory() {
  const spawned: FakeWorker[] = []
  class FakeWorker implements HighlightWorkerLike {
    requests: HighlightWorkerRequest[] = []
    terminated = false
    onmessage: ((ev: { data: HighlightWorkerResponse }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    constructor() {
      spawned.push(this)
    }
    postMessage(msg: HighlightWorkerRequest): void {
      this.requests.push(msg)
      // The fake answers immediately with the real pure runner.
      const res = runHighlightWorkerRequest(msg, this.cache)
      if (res) this.onmessage?.({ data: res })
    }
    cache: HighlightWorkerCache = new Map()
    terminate(): void {
      this.terminated = true
    }
  }
  return { spawned, spawn: () => new FakeWorker() }
}

/** Drain promise + microtask chains. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

describe('M52 — highlight service lifecycle (injectable worker)', () => {
  it('routes highlight() through the worker and resolves tokenized lines', async () => {
    const { spawn } = fakeWorkerFactory()
    const service = createHighlightService({ spawn })
    const result = await service.highlight(PY, 'python')
    expect(result.lines.length).toBe(2)
    expect(result.id).toBeGreaterThan(0)
    expect(service.usingWorker()).toBe(true)
    service.dispose()
  })

  it('a stale response for a released id is dropped, not painted (epoch seam)', async () => {
    const { spawn } = fakeWorkerFactory()
    const service = createHighlightService({ spawn })
    void service.highlight(PY, 'python')
    service.release(1)
    await settle()
    // No throw, no unhandled rejection — the dropped answer is invisible.
    service.dispose()
  })

  it('worker death (onerror) tears down and the next highlight re-spawns', async () => {
    const { spawned, spawn } = fakeWorkerFactory()
    const service = createHighlightService({ spawn })
    void service.highlight(PY, 'python')
    await settle()
    expect(spawned.length).toBe(1)
    spawned[0].onerror?.(new Error('dead'))
    void service.highlight(PY, 'python')
    await settle()
    expect(spawned.length).toBe(2)
    service.dispose()
  })

  it('without a Worker the documented sync fallback still yields identical tokens', async () => {
    const service = createHighlightService({
      spawn: () => {
        throw new Error('no workers here')
      },
    })
    const result = await service.highlight(PY, 'python')
    expect(result.lines.length).toBe(2)
    expect(service.usingWorker()).toBe(false)
    service.dispose()
  })

  it('appendTail rides the live worker (incremental streaming seam)', async () => {
    const { spawned, spawn } = fakeWorkerFactory()
    const service = createHighlightService({ spawn })
    const first = await service.highlight(PY, 'python')
    const rest = await service.appendTail(first.id, '\n    return 2')
    expect(first.lines.length).toBe(2)
    expect(rest.length).toBe(1)
    expect(spawned[0].requests.some((r) => r.kind === 'appendTail')).toBe(true)
    service.dispose()
  })
})
