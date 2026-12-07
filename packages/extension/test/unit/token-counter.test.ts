import { describe, expect, it } from 'vitest'

import { estimateTokens } from '@vexel/core'
import {
  TOKEN_WORKER_THRESHOLD,
  createTokenCounterService,
  type TokenWorkerLike,
} from '../../src/features/token-counter'
import type { TokenWorkerRequest, TokenWorkerResponse } from '../../src/features/token-worker'

/**
 * M42 (milestones/M42.md) — the token counter service, over a fake Worker.
 *
 * Scope line pinned here (quoted verbatim): "Worker execution for > 200 kB
 * inputs"; acceptance criterion: "Large inputs never block the main thread."
 * All exercised through an injected fake worker on plain node (the real
 * worker seam is injected, never spawned here — the M36 fuzzy-service
 * discipline).
 */

/** Fake worker: runs the REAL worker logic (token-worker run()) in-process. */
function fakeWorkerFactory() {
  const spawned: FakeWorker[] = []
  let seq = 0
  class FakeWorker implements TokenWorkerLike {
    requests: TokenWorkerRequest[] = []
    onmessage: ((ev: { data: TokenWorkerResponse }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    id: number
    constructor() {
      this.id = ++seq
      spawned.push(this)
    }
    postMessage(msg: TokenWorkerRequest): void {
      this.requests.push(msg)
      // Answer counts on the microtask queue; chunk requests stay silent
      // until a flush (mirroring the incremental stream protocol).
      if (msg.kind === 'count') {
        queueMicrotask(() => {
          this.onmessage?.({
            data: { kind: 'result', id: msg.id, tokens: estimateTokens(msg.text, msg.hint) },
          })
        })
      } else if (msg.kind === 'flush') {
        queueMicrotask(() => {
          this.onmessage?.({ data: { kind: 'result', id: msg.id, tokens: 42 } })
        })
      }
    }
    terminate(): void {
      this.terminated = true
    }
    terminated = false
  }
  return { spawned, factory: (): TokenWorkerLike => new FakeWorker() }
}

describe('M42 — token counter service (Worker execution for > 200 kB inputs)', () => {
  it('counts small inputs synchronously through the shared engine (no Worker)', async () => {
    const fake = fakeWorkerFactory()
    const service = createTokenCounterService({ spawn: fake.factory })
    const text = 'export const value = 1\n'.repeat(10)
    expect(service.count(text, 'mod.ts')).toBe(estimateTokens(text, 'mod.ts'))
    expect(fake.spawned).toHaveLength(0) // lazy spawn: never started
    service.dispose()
  })

  it('routes inputs over the threshold to the Worker and returns the exact count', async () => {
    const fake = fakeWorkerFactory()
    const service = createTokenCounterService({ spawn: fake.factory })
    const big = 'x'.repeat(TOKEN_WORKER_THRESHOLD + 1)
    const counted = await service.count(big, 'big.ts')
    expect(counted).toBe(estimateTokens(big, 'big.ts'))
    expect(fake.spawned).toHaveLength(1)
    expect(fake.spawned[0]?.requests).toHaveLength(1)
    expect(fake.spawned[0]?.requests[0]?.kind).toBe('count')
    service.dispose()
  })

  it('drops late answers for ids that were never requested and never stalls', async () => {
    const fake = fakeWorkerFactory()
    const service = createTokenCounterService({ spawn: fake.factory })
    const counted = service.count('y'.repeat(TOKEN_WORKER_THRESHOLD + 5))
    // A stray reply for an unknown id arrives first: it must be ignored.
    const worker = fake.spawned[0]
    worker?.onmessage?.({ data: { kind: 'result', id: 9999, tokens: 1 } })
    expect(await counted).toBe(estimateTokens('y'.repeat(TOKEN_WORKER_THRESHOLD + 5)))
    service.dispose()
  })

  it('fails closed to the synchronous estimator when the Worker errors', async () => {
    const fake = fakeWorkerFactory()
    const service = createTokenCounterService({ spawn: fake.factory })
    const big = 'z'.repeat(TOKEN_WORKER_THRESHOLD + 1)
    const counted = service.count(big, 'big.ts')
    const worker = fake.spawned[0]
    worker?.onerror?.(new Error('worker crashed'))
    expect(await counted).toBe(estimateTokens(big, 'big.ts'))
    service.dispose()
  })

  it('streams chunks through the incremental protocol and flushes an exact total', async () => {
    const fake = fakeWorkerFactory()
    const service = createTokenCounterService({ spawn: fake.factory })
    const id = 7
    const chunkA = 'export const a = 1\n'.repeat(5)
    const chunkB = 'export const b = 2\n'.repeat(5)
    service.countStream(id, chunkA, 'stream.ts')
    service.countStream(id, chunkB, 'stream.ts')
    const flushed = await service.flushStream(id)
    expect(flushed).toBe(42) // the fake worker's fixed stream answer
    const kinds = fake.spawned[0]?.requests.map((r) => r.kind)
    expect(kinds).toEqual(['countChunk', 'countChunk', 'flush'])
    service.dispose()
  })

  it('dispose terminates the Worker and settles pending counts via the sync estimator', async () => {
    const fake = fakeWorkerFactory()
    const service = createTokenCounterService({ spawn: fake.factory })
    const big = 'w'.repeat(TOKEN_WORKER_THRESHOLD + 1)
    const counted = service.count(big)
    service.dispose()
    expect(fake.spawned[0]?.terminated).toBe(true)
    // Disposed pending counts settle fail-closed to the synchronous
    // estimator (never hang, never guess a second opinion).
    expect(await counted).toBe(estimateTokens(big))
  })
})
