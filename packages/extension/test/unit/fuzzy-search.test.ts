/**
 * M36 (milestones/M36.md) — the fuzzy search service and its provider seam.
 *
 * Pinned acceptance criterion (quoted verbatim): "Cancellation prevents
 * stale results." Also pinned: "Frecency model (exponential decay)
 * persisted in storage" and the risk note "Mitigation: lazy start on first
 * `@`, keep warm 30 s" — all exercised through a fake worker on plain node
 * (the real worker seam is injected, never spawned here).
 */
import { describe, expect, it, vi } from 'vitest'
import { createFuzzyFilesSource } from '../../src/features/palette/providers.ts'
import {
  createFuzzySearchService,
  decayForPersist,
  hitToBrowseEntry,
  type FuzzyWorkerLike,
} from '../../src/features/fuzzy-search.ts'
import type { BrowseEntry } from '../../src/features/palette-ui.ts'
import type {
  FuzzyHit,
  FuzzyWorkerRequest,
  FuzzyWorkerResponse,
} from '../../src/features/fuzzy-worker.ts'

/** Fake worker: records requests; searches answered manually or on reply. */
function fakeWorkerFactory() {
  const spawned: FakeWorker[] = []
  class FakeWorker implements FuzzyWorkerLike {
    requests: FuzzyWorkerRequest[] = []
    terminated = false
    onmessage: ((ev: { data: FuzzyWorkerResponse }) => void) | null = null
    onerror: ((ev: unknown) => void) | null = null
    constructor() {
      spawned.push(this)
    }
    postMessage(msg: FuzzyWorkerRequest): void {
      this.requests.push(msg)
    }
    terminate(): void {
      this.terminated = true
    }
    /** Answer the latest search request (manual pump). */
    respond(hits: FuzzyHit[]): void {
      const search = [...this.requests].reverse().find((r) => r.kind === 'search')
      if (!search || search.kind !== 'search') throw new Error('no pending search')
      this.onmessage?.({ data: { kind: 'results', id: search.id, hits } })
    }
    lastSeed(): Array<{ relPath: string }> {
      const seeds = this.requests.filter((r) => r.kind === 'seed') as Array<{
        kind: 'seed'
        entries: Array<{ relPath: string }>
      }>
      return seeds.flatMap((s) => s.entries)
    }
  }
  return {
    spawned,
    spawn: () => new FakeWorker(),
  }
}

const HIT = (
  relPath: string,
  name: string,
  ranges: Array<{ start: number; end: number }>
): FuzzyHit => ({
  relPath,
  name,
  isDir: false,
  score: 100,
  ranges,
})

/** Drain the service's hydrate → seed-replay microtask chain. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

describe('M36 — fuzzy search service lifecycle', () => {
  it('lazy start on the first query; the warm worker is reused, not respawned', () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    expect(service.ready()).toBe(false)
    void service.search('config').result
    expect(service.ready()).toBe(true)
    expect(fake.spawned.length).toBe(1)
    void service.search('loader').result
    expect(fake.spawned.length).toBe(1)
  })

  it('keep-warm teardown terminates the worker; the next search respawns and replays the seed', async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeWorkerFactory()
      const service = createFuzzySearchService({
        spawn: fake.spawn,
        warmMs: 30_000,
        hydrate: async () => ({}),
      })
      service.seed([
        { name: 'loader.ts', relPath: 'src/config/loader.ts', isDir: false },
        { name: 'env.ts', relPath: 'src/config/env.ts', isDir: false },
      ])
      expect(service.ready()).toBe(false)
      void service.search('config').result
      await flushMicrotasks() // hydrate → seed replay reaches the worker
      expect(fake.spawned[0]!.lastSeed().map((e) => e.relPath)).toEqual([
        'src/config/loader.ts',
        'src/config/env.ts',
      ])
      vi.advanceTimersByTime(30_000)
      expect(fake.spawned[0]!.terminated).toBe(true)
      expect(service.ready()).toBe(false)
      void service.search('config').result
      await flushMicrotasks()
      expect(fake.spawned.length).toBe(2)
      // The respawn replays the snapshot: the fresh worker sees the seed.
      expect(fake.spawned[1]!.lastSeed().map((e) => e.relPath)).toEqual([
        'src/config/loader.ts',
        'src/config/env.ts',
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('CANCELLATION AC: a newer search supersedes the older one — it resolves empty and its late answer is dropped', async () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    const first = service.search('config')
    const firstPromise = first.result
    void service.search('loader')
    // The superseded search resolves empty immediately...
    await expect(firstPromise).resolves.toEqual([])
    // ...and its late worker answer can never repaint (id no longer pending).
    fake.spawned[0]!.respond([HIT('src/config/loader.ts', 'loader.ts', [{ start: 0, end: 8 }])])
    await expect(firstPromise).resolves.toEqual([])
  })

  it('cancel() resolves empty; the answer for the cancelled id is dropped', async () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    const req = service.search('config')
    const promise = req.result
    req.cancel()
    await expect(promise).resolves.toEqual([])
    fake.spawned[0]!.respond([HIT('src/config/loader.ts', 'loader.ts', [{ start: 0, end: 8 }])])
    await expect(promise).resolves.toEqual([])
  })

  it('the live search receives its worker answer', async () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    const req = service.search('config')
    const promise = req.result
    fake.spawned[0]!.respond([HIT('src/config/loader.ts', 'loader.ts', [{ start: 0, end: 8 }])])
    const hits = await promise
    expect(hits.map((h) => h.relPath)).toEqual(['src/config/loader.ts'])
  })

  it('dispose resolves pending searches empty and tears the worker down', async () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    const promise = service.search('config').result
    service.dispose()
    await expect(promise).resolves.toEqual([])
    expect(service.ready()).toBe(false)
  })
})

describe('M36 — frecency ledger persistence', () => {
  it('recordUse persists the decayed ledger and mirrors it into the worker', () => {
    const fake = fakeWorkerFactory()
    const persisted: Array<Record<string, { hits: number; lastUsed: number }>> = []
    const service = createFuzzySearchService({
      spawn: fake.spawn,
      now: () => 1000,
      persist: (records) => {
        persisted.push(records)
      },
    })
    void service.search('warm').result // spawn the worker (lazy start)
    service.recordUse('src/config/loader.ts')
    service.recordUse('src/config/loader.ts')
    expect(persisted.length).toBe(2)
    expect(persisted[1]!['src/config/loader.ts']).toEqual({ hits: 2, lastUsed: 1000 })
    const records = fake.spawned[0]!.requests.filter((r) => r.kind === 'record')
    expect(records.length).toBe(2)
  })

  it('decayForPersist renormalizes hits by the exponential half-life', () => {
    const DAY = 24 * 60 * 60 * 1000
    const decayed = decayForPersist({ 'a.ts': { hits: 8, lastUsed: 0 } }, 7 * DAY)
    expect(decayed['a.ts']).toEqual({ hits: 4, lastUsed: 7 * DAY })
  })
})

describe('M36 — hit → row mapping', () => {
  it('shifts ranges into name space and drops directory-segment matches', () => {
    const entry = hitToBrowseEntry(
      HIT('src/config/loader.ts', 'loader.ts', [
        { start: 0, end: 3 },
        { start: 11, end: 17 },
      ])
    )
    expect(entry.ranges).toEqual([{ start: 0, end: 6 }])
    expect(entry.name).toBe('loader.ts')
    expect(entry.relPath).toBe('src/config/loader.ts')
  })

  it('rows without basename matches carry no ranges', () => {
    const entry = hitToBrowseEntry(HIT('config/README.md', 'README.md', [{ start: 0, end: 6 }]))
    expect(entry.ranges).toBeUndefined()
  })
})

describe('M36 — the fuzzy files source seam', () => {
  const ENTRIES: BrowseEntry[] = [
    { name: 'loader.ts', relPath: 'src/config/loader.ts', isDir: false },
    { name: 'env.ts', relPath: 'src/config/env.ts', isDir: false },
  ]

  function innerSource(result: BrowseEntry[], calls: string[] = []) {
    let epoch = 0
    return {
      calls,
      source: {
        browse(dir: string, query: string) {
          calls.push(`${dir}:${query}`)
          const mine = ++epoch
          return {
            epoch: mine,
            result: Promise.resolve({
              epoch: mine,
              result: { ok: true, dir, rootLabel: 'vexel', zeroServer: false, entries: result },
            }),
          }
        },
        isCurrent: (e: number) => e === epoch,
      },
    }
  }

  it('warm index + enough hits answer WITHOUT the bridge, carrying highlight ranges', async () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    const inner = innerSource(ENTRIES)
    const source = createFuzzyFilesSource(inner.source, service, { minResults: 1 })
    void service.search('warm').result // spawn the worker
    const pending = source.browse('src/config', 'loader')
    fake.spawned[0]!.respond([HIT('src/config/loader.ts', 'loader.ts', [{ start: 11, end: 17 }])])
    const res = await pending.result
    expect(inner.calls).toEqual([]) // the authoritative walk never ran
    expect(res.result.ok).toBe(true)
    if (!res.result.ok) return
    expect(res.result.rootLabel).toBe('') // never noted yet
    expect(res.result.entries[0]!.ranges).toEqual([{ start: 0, end: 6 }])
    expect(res.result.entries[0]!.name).toBe('loader.ts')
  })

  it('cold/thin index falls back to the authoritative walk and feeds the index', async () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    const inner = innerSource(ENTRIES)
    const source = createFuzzyFilesSource(inner.source, service, { minResults: 8 })
    void service.search('warm').result // ready, but the fake answers empty
    const pending = source.browse('src/config', 'loader')
    fake.spawned[0]!.respond([]) // thin answer → the walk fallback runs
    const res = await pending.result
    expect(inner.calls).toEqual(['src/config:loader'])
    expect(res.result.ok).toBe(true)
    if (!res.result.ok) return
    expect(res.result.entries.length).toBe(2)
    expect(res.result.rootLabel).toBe('vexel')
    expect(service.rootLabel()).toBe('vexel')
    // The walk result seeded the index for the next query.
    expect(fake.spawned[0]!.lastSeed().map((e) => e.relPath)).toEqual([
      'src/config/loader.ts',
      'src/config/env.ts',
    ])
  })

  it('empty queries always take the authoritative walk (directory listings)', async () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    const inner = innerSource(ENTRIES)
    const source = createFuzzyFilesSource(inner.source, service)
    void service.search('warm').result
    await source.browse('', '').result
    expect(inner.calls).toEqual([':'])
  })

  it('a cold service skips the worker entirely (lazy start on the first query)', async () => {
    const fake = fakeWorkerFactory()
    const service = createFuzzySearchService({ spawn: fake.spawn })
    const inner = innerSource(ENTRIES)
    const source = createFuzzyFilesSource(inner.source, service)
    await source.browse('src', 'loader').result
    expect(inner.calls).toEqual(['src:loader'])
    expect(service.ready()).toBe(false)
    expect(fake.spawned.length).toBe(0)
  })
})
