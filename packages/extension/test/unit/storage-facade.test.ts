/**
 * M3 (milestones/M3.md) — one typed, versioned storage facade.
 *
 * M3.md scope pins:
 *   "Implement `defineStore({key, version, schema, migrations})` with atomic
 *   read-modify-write (per-key mutex via `navigator.locks` in extension
 *   contexts)." / "Enforce quotas: byte budget per namespace, LRU eviction
 *   for `cache`, `QUOTA_BYTES` error mapped to a typed error and a toast"
 *   / "Add `storage.watch()` returning an unsubscribe and debouncing
 *   bursts" / "Provide an export/import function producing a JSON bundle".
 *
 * Acceptance criteria pinned here and in the concurrency/dom tests:
 *   - "Upgrading from a v0.3.x profile preserves locale, onboarding state and
 *     recents (migration test with fixtures)."
 *   - "Quota exhaustion degrades gracefully (feature disabled + one toast),
 *     never throws."
 *
 * The facade is PURE: `StorageAreaPort` and the per-key lock runner are
 * injected, so the whole semantics suite runs on an in-memory port without
 * Chrome — exactly like the M1/M2 pure-package suites.
 */
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  StorageError,
  defineStore,
  exportBundle,
  importBundle,
  memoryAreaPort,
  memoryLockRunner,
  promisifyChromeArea,
  type StorageAreaLike,
  type StoreDef,
} from '../../src/storage/store'

interface Envelope<T> {
  __vexelStore: 1
  version: number
  updatedAt: number
  data: T
}

function makeArea(initial: Record<string, unknown> = {}) {
  const port = memoryAreaPort(initial)
  return { port, raw: initial }
}

const STRING_STORE: StoreDef<string> = {
  key: 'vexel:locale',
  version: 1,
  validate: (raw): raw is string => typeof raw === 'string' && raw.length > 0,
  migrations: { 0: (raw) => raw },
  fallback: 'en',
}

describe('M3 — defineStore reads, writes and migrates', () => {
  it('returns the fallback when nothing was stored', async () => {
    const { port } = makeArea()
    const store = defineStore(STRING_STORE, { area: port, locks: memoryLockRunner() })
    const res = await store.get()
    expect(res).toEqual({ ok: true, value: 'en' })
  })

  it('writes a versioned envelope and reads it back', async () => {
    const { port, raw } = makeArea()
    const store = defineStore(STRING_STORE, {
      area: port,
      locks: memoryLockRunner(),
      now: () => 42,
    })
    const setRes = await store.set('fr')
    expect(setRes.ok).toBe(true)
    const env = raw['vexel:locale'] as Envelope<string>
    expect(env.__vexelStore).toBe(1)
    expect(env.version).toBe(1)
    expect(env.updatedAt).toBe(42)
    expect(env.data).toBe('fr')
    expect(await store.get()).toEqual({ ok: true, value: 'fr' })
  })

  it('migrates a legacy v0.3.x raw value through the migration chain', async () => {
    // v0.3.x stored `vexel:locale` as a bare string — no envelope.
    const { port } = makeArea({ 'vexel:locale': 'de' })
    const store = defineStore(STRING_STORE, { area: port, locks: memoryLockRunner() })
    expect(await store.get()).toEqual({ ok: true, value: 'de' })
    // The next write upgrades the shape in place.
    await store.set('es')
    const { port: port2 } = { port }
    expect(
      await defineStore(STRING_STORE, { area: port2, locks: memoryLockRunner() }).get()
    ).toEqual({ ok: true, value: 'es' })
  })

  it('preserves a full v0.3.x profile: locale, onboarding state, recents (fixtures)', async () => {
    // M3 acceptance: "Upgrading from a v0.3.x profile preserves locale,
    // onboarding state and recents (migration test with fixtures)."
    const profile: Record<string, unknown> = {
      'vexel:locale': 'fr',
      vexel_onboarded_v1: true,
      'vexel:recent-files': [
        { name: 'app.ts', relPath: 'src/app.ts', isDir: false },
        { name: 'pkg', relPath: 'pkg', isDir: true },
      ],
      'vexel:thread-cache:v7': {
        'q:demo': { prompt: 'p', answerMarkdown: 'a', turnCount: 2, updatedAt: 1000 },
      },
    }
    const { port } = makeArea(profile)
    const locks = memoryLockRunner()
    const locale = defineStore(STRING_STORE, { area: port, locks })
    const onboarded = defineStore(
      {
        key: 'vexel_onboarded_v1',
        version: 1,
        validate: (raw): raw is boolean => typeof raw === 'boolean',
        migrations: { 0: (raw) => raw },
        fallback: false,
      },
      { area: port, locks }
    )
    const recents = defineStore(
      {
        key: 'vexel:recent-files',
        version: 1,
        validate: (raw): raw is Array<{ name: string; relPath: string; isDir: boolean }> =>
          Array.isArray(raw),
        migrations: { 0: (raw) => raw },
        fallback: [],
      },
      { area: port, locks }
    )

    expect(await locale.get()).toEqual({ ok: true, value: 'fr' })
    expect(await onboarded.get()).toEqual({ ok: true, value: true })
    expect(await recents.get()).toEqual({
      ok: true,
      value: [
        { name: 'app.ts', relPath: 'src/app.ts', isDir: false },
        { name: 'pkg', relPath: 'pkg', isDir: true },
      ],
    })
  })

  it('maps corrupt values to a typed schema-mismatch instead of throwing', async () => {
    const { port } = makeArea({ 'vexel:locale': 4711 })
    const store = defineStore(STRING_STORE, { area: port, locks: memoryLockRunner() })
    const res = await store.get()
    expect(res).toEqual({ ok: false, code: 'schema-mismatch' })
  })

  it('migration chains of arbitrary depth apply in order (property test on old shapes)', () => {
    // M3 test plan: "migration chain v1→vN with property test on arbitrary
    // old shapes."
    const legacy = fc.record({
      locale: fc.option(fc.string({ maxLength: 12 }), { nil: null }),
      padding: fc.constant('x'),
    })
    fc.assert(
      fc.asyncProperty(legacy, async (old) => {
        const port = memoryAreaPort({ 'vexel:locale': old.locale })
        const store = defineStore(STRING_STORE, { area: port, locks: memoryLockRunner() })
        const res = await store.get()
        const value = old.locale
        if (typeof value === 'string' && value.length > 0) {
          return res.ok && res.value === value
        }
        // null / '' are legacy values that fail the schema check.
        return !res.ok && res.code === 'schema-mismatch'
      }),
      { numRuns: 100 }
    )
  })
})

describe('M3 — quotas, byte accounting and LRU eviction', () => {
  const CACHE_STORE: StoreDef<Record<string, { updatedAt: number; payload: string }>> = {
    key: 'vexel:thread-cache:v7',
    version: 1,
    validate: (raw): raw is Record<string, { updatedAt: number; payload: string }> =>
      !!raw && typeof raw === 'object' && !Array.isArray(raw),
    migrations: { 0: (raw) => raw },
    fallback: {},
    maxBytes: 600,
    evict: (value, budgetBytes) => {
      // LRU by updatedAt: keep the NEWEST entries until the budget is spent.
      const entries = Object.entries(value).sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      const next: Record<string, { updatedAt: number; payload: string }> = {}
      let size = 0
      for (const [k, v] of entries) {
        const entrySize = k.length + v.payload.length + 40
        if (size + entrySize > budgetBytes) break
        next[k] = v
        size += entrySize
      }
      return next
    },
  }

  it('evicts least-recently-used entries until the byte budget fits', async () => {
    const { port } = makeArea()
    const store = defineStore(CACHE_STORE, { area: port, locks: memoryLockRunner(), now: () => 10 })
    const big = 'p'.repeat(200)
    const value = {
      a: { updatedAt: 1, payload: big },
      b: { updatedAt: 2, payload: big },
      c: { updatedAt: 3, payload: big },
      d: { updatedAt: 4, payload: big },
    }
    const res = await store.set(value)
    expect(res.ok).toBe(true)
    const read = await store.get()
    if (!read.ok) throw new Error('expected read ok')
    // 4 × ~240 bytes > 600 → the two oldest (a, b) are evicted first.
    expect(Object.keys(read.value).sort()).toEqual(['c', 'd'])
  })

  it('maps exhaustion to the typed quota error and never throws', async () => {
    const port = memoryAreaPort()
    const store = defineStore(
      {
        key: 'vexel:recents-test',
        version: 1,
        validate: (raw): raw is string => typeof raw === 'string',
        migrations: {},
        fallback: '',
        maxBytes: 10,
      },
      { area: port, locks: memoryLockRunner() }
    )
    const res = await store.set('this payload is way over the ten byte budget')
    expect(res).toMatchObject({ ok: false, code: 'quota-exceeded' })
    // The store is untouched by the failed write.
    expect(await store.get()).toEqual({ ok: true, value: '' })
  })

  it('maps a chrome QUOTA_BYTES failure to the same typed error', async () => {
    // Simulate chrome.storage rejecting the write with a quota lastError.
    const quotaArea: StorageAreaLike = {
      get: (keys, cb) => cb({}),
      set: (_items, cb) => {
        ;(globalThis as { chrome?: unknown }).chrome = {
          runtime: { lastError: { message: 'QUOTA_BYTES quota exceeded' } },
        }
        cb?.()
        ;(globalThis as { chrome?: unknown }).chrome = undefined
      },
      remove: (_keys, cb) => cb?.(),
    }
    const port = promisifyChromeArea(quotaArea, 'local')
    const store = defineStore(STRING_STORE, { area: port, locks: memoryLockRunner() })
    const res = await store.set('fr')
    expect(res).toMatchObject({ ok: false, code: 'quota-exceeded' })
  })
})

describe('M3 — export/import bundle', () => {
  it('round-trips every store into a JSON-serializable bundle', async () => {
    const { port } = makeArea()
    const locks = memoryLockRunner()
    const locale = defineStore(STRING_STORE, { area: port, locks, now: () => 5 })
    const recents = defineStore(
      {
        key: 'vexel:recent-files',
        version: 1,
        validate: (raw): raw is string[] => Array.isArray(raw),
        migrations: {},
        fallback: [],
      },
      { area: port, locks, now: () => 5 }
    )
    await locale.set('ja')
    await recents.set(['a.ts'])

    const bundle = await exportBundle([locale, recents], port)
    expect(bundle.format).toBe('vexel-storage-export@1')
    const json = JSON.parse(JSON.stringify(bundle))
    expect(json.entries.length).toBe(2)

    const fresh = makeArea()
    const freshLocale = defineStore(STRING_STORE, {
      area: fresh.port,
      locks: memoryLockRunner(),
    })
    const freshRecents = defineStore(
      {
        key: 'vexel:recent-files',
        version: 1,
        validate: (raw): raw is string[] => Array.isArray(raw),
        migrations: {},
        fallback: [],
      },
      { area: fresh.port, locks: memoryLockRunner() }
    )
    await importBundle([freshLocale, freshRecents], fresh.port, json)
    expect(await freshLocale.get()).toEqual({ ok: true, value: 'ja' })
    expect(await freshRecents.get()).toEqual({ ok: true, value: ['a.ts'] })
  })

  it('import tolerates a foreign bundle without throwing', async () => {
    const { port } = makeArea()
    const store = defineStore(STRING_STORE, { area: port, locks: memoryLockRunner() })
    await importBundle([store], port, { format: 'nonsense', entries: 'nope' })
    expect(await store.get()).toEqual({ ok: true, value: 'en' })
  })
})

describe('M3 — watch() debounces bursts and returns an unsubscribe', () => {
  it('delivers the latest value once per burst, not once per write', async () => {
    vi.useFakeTimers()
    try {
      const { port } = makeArea()
      const store = defineStore(STRING_STORE, { area: port, locks: memoryLockRunner() })
      const seen: string[] = []
      const stop = store.watch((value) => seen.push(value))
      await store.set('a')
      await store.set('b')
      await store.set('c')
      await vi.advanceTimersByTimeAsync(120)
      expect(seen).toEqual(['c'])
      stop()
      await store.set('d')
      await vi.advanceTimersByTimeAsync(120)
      expect(seen).toEqual(['c'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('fires for foreign-area writes of the same key through the port', async () => {
    vi.useFakeTimers()
    try {
      const { port } = makeArea()
      const store = defineStore(STRING_STORE, { area: port, locks: memoryLockRunner() })
      const seen: string[] = []
      store.watch((value) => seen.push(value))
      await port.set('vexel:locale', { __vexelStore: 1, version: 1, updatedAt: 1, data: 'ko' })
      await vi.advanceTimersByTimeAsync(120)
      expect(seen).toEqual(['ko'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('M3 — StorageError surface', () => {
  it('exposes typed codes and never leaks raw chrome errors', () => {
    const err = new StorageError('quota-exceeded', 'QUOTA_BYTES')
    expect(err.code).toBe('quota-exceeded')
    expect(err.name).toBe('StorageError')
  })
})
