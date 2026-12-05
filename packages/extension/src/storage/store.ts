/**
 * M3 (milestones/M3.md) — the versioned storage facade.
 *
 *   "Provide a single typed storage facade (`storage.get/set/watch/migrate`)
 *   over `chrome.storage.local|sync|session`, with schema versions and
 *   forward migrations" / "Implement `defineStore({key, version, schema,
 *   migrations})` with atomic read-modify-write (per-key mutex via
 *   `navigator.locks` in extension contexts)."
 *
 * Design (ADR 0004):
 * - PURE core: every Chrome-specific capability enters through the
 *   `StorageAreaPort` + `KeyLockRunner` ports, so the whole semantics suite
 *   runs on an in-memory port (mirrors the M1/M2 zero-dependency packages).
 * - Values are stored as versioned envelopes `{__vexelStore, version,
 *   updatedAt, data}`. A raw value without an envelope is treated as legacy
 *   "version 0" and pulled through the store's forward migration chain —
 *   this is what upgrades a v0.3.x profile in place.
 * - Every API returns a `StorageResult`; quota exhaustion is the typed
 *   `quota-exceeded` error, never a throw (M3 acceptance: "degrades
 *   gracefully … never throws").
 * - `watch()` debounces bursts (storage.onChanged storms during streaming)
 *   and returns an unsubscribe.
 */

export type StorageErrorCode = 'quota-exceeded' | 'schema-mismatch' | 'storage-unavailable'

export class StorageError extends Error {
  readonly code: StorageErrorCode
  constructor(code: StorageErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'StorageError'
    this.code = code
  }
}

export type StorageResult<T> = { ok: true; value: T } | { ok: false; code: StorageErrorCode }

const ok = <T>(value: T): StorageResult<T> => ({ ok: true, value })
const fail = <T>(code: StorageErrorCode): StorageResult<T> => ({ ok: false, code })

/**
 * The minimal async port a storage area must expose. `promisifyChromeArea`
 * builds one from the callback-shaped `chrome.storage.*` API; tests build
 * ones from `Map`s.
 */
export interface StorageAreaPort {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  /** Subscribe to cross-context changes; returns an unsubscribe. */
  onChange?(cb: (key: string) => void): () => void
}

/** Per-key exclusive lock runner (atomic read-modify-write). */
export type KeyLockRunner = <T>(key: string, fn: () => Promise<T>) => Promise<T>

export interface StoreDef<T> {
  key: string
  /** Target envelope version; raw values are legacy version 0. */
  version: number
  /** Schema check for the CURRENT version; a false verdict is a typed error. */
  validate: (raw: unknown) => raw is T
  /** migrations[N] upgrades version N → N+1 (N = 0 is the legacy raw shape). */
  migrations: Partial<Record<number, (raw: unknown) => unknown>>
  /** Synchronous default (M3 risk: "features must tolerate late settings"). */
  fallback: T
  /** Per-namespace byte budget for the serialized envelope. */
  maxBytes?: number
  /**
   * Last-resort shrink hook (LRU eviction for the cache namespace) applied
   * before a write is refused with `quota-exceeded`.
   */
  evict?: (value: T, budgetBytes: number) => T
}

export interface VersionedStore<T> {
  readonly def: StoreDef<T>
  get(): Promise<StorageResult<T>>
  set(value: T): Promise<StorageResult<null>>
  /** Atomic read-modify-write under the per-key lock. */
  update(fn: (current: T) => T): Promise<StorageResult<T>>
  /** Debounced change subscription; returns an unsubscribe. */
  watch(cb: (value: T) => void): () => void
}

interface EnvelopeShape {
  __vexelStore: 1
  version: number
  updatedAt: number
  data: unknown
}

function isEnvelope(raw: unknown): raw is EnvelopeShape {
  return (
    !!raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).__vexelStore === 1 &&
    typeof (raw as Record<string, unknown>).version === 'number'
  )
}

export interface StorePorts {
  area: StorageAreaPort
  locks: KeyLockRunner
  now?: () => number
}

const DEFAULT_DEBOUNCE_MS = 50

export function defineStore<T>(def: StoreDef<T>, ports: StorePorts): VersionedStore<T> {
  const { area, locks } = ports
  const now = ports.now ?? (() => Date.now())

  async function readRaw(): Promise<unknown> {
    try {
      return await area.get(def.key)
    } catch {
      throw new StorageError('storage-unavailable')
    }
  }

  async function migrate(raw: unknown): Promise<StorageResult<T>> {
    // `undefined` means the key is absent; a stored `null` is a real legacy
    // value and must flow through the migration chain / schema check.
    if (raw === undefined) return ok(def.fallback)
    let version: number
    let value: unknown
    if (isEnvelope(raw)) {
      version = raw.version
      value = raw.data
    } else {
      version = 0
      value = raw
    }
    while (version < def.version) {
      const migrateStep = def.migrations[version]
      if (!migrateStep) return fail('schema-mismatch')
      try {
        value = migrateStep(value)
      } catch {
        return fail('schema-mismatch')
      }
      version += 1
    }
    if (version !== def.version || !def.validate(value)) return fail('schema-mismatch')
    return ok(value)
  }

  function envelopeFor(value: T): { envelope: EnvelopeShape; bytes: number } {
    const envelope: EnvelopeShape = {
      __vexelStore: 1,
      version: def.version,
      updatedAt: now(),
      data: value,
    }
    const bytes = new TextEncoder().encode(JSON.stringify(envelope)).length
    return { envelope, bytes }
  }

  async function write(value: T): Promise<StorageResult<null>> {
    let payload = value
    if (def.maxBytes !== undefined) {
      let bytes = envelopeFor(payload).bytes
      if (bytes > def.maxBytes && def.evict) {
        payload = def.evict(payload, def.maxBytes)
        bytes = envelopeFor(payload).bytes
      }
      if (bytes > def.maxBytes) return fail('quota-exceeded')
    }
    const { envelope } = envelopeFor(payload)
    try {
      await area.set(def.key, envelope)
      return ok(null)
    } catch (err) {
      return fail(err instanceof StorageError ? err.code : 'storage-unavailable')
    }
  }

  return {
    def,
    async get() {
      try {
        return await migrate(await readRaw())
      } catch (err) {
        return fail(err instanceof StorageError ? err.code : 'storage-unavailable')
      }
    },

    async set(value) {
      return locks(def.key, () => write(value))
    },

    async update(fn) {
      return locks(def.key, async () => {
        let current = def.fallback
        try {
          const res = await migrate(await readRaw())
          if (res.ok) current = res.value
        } catch {
          current = def.fallback
        }
        let next: T
        try {
          next = fn(current)
        } catch {
          return fail('schema-mismatch')
        }
        if (!def.validate(next)) return fail('schema-mismatch')
        const written = await write(next)
        if (!written.ok) return written
        return ok(next)
      })
    },

    watch(cb) {
      if (!area.onChange) return () => undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      const unsubscribe = area.onChange((key) => {
        if (key !== def.key) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = undefined
          void this.get().then((res) => {
            if (res.ok) cb(res.value)
          })
        }, DEFAULT_DEBOUNCE_MS)
      })
      return () => {
        if (timer) clearTimeout(timer)
        unsubscribe()
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Ports: in-memory (tests / examples) and Chrome adapters
// ---------------------------------------------------------------------------

export function memoryAreaPort(initial: Record<string, unknown> = {}): StorageAreaPort {
  // Reads and writes go through the caller's object so tests can inspect
  // exactly what was stored.
  const store = initial as Record<string, unknown>
  const listeners = new Set<(key: string) => void>()
  return {
    async get(key) {
      return store[key]
    },
    async set(key, value) {
      store[key] = value
      for (const listener of listeners) listener(key)
    },
    async remove(key) {
      delete store[key]
      for (const listener of listeners) listener(key)
    },
    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }
}

function createKeyLockRunner(): KeyLockRunner {
  const chains = new Map<string, Promise<unknown>>()
  return async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const previous = chains.get(key) ?? Promise.resolve()
    const run = previous.then(fn, fn)
    chains.set(
      key,
      run.then(
        () => undefined,
        () => undefined
      )
    )
    return run
  }
}

/** Fresh in-process lock domain (tests / examples). */
export function memoryLockRunner(): KeyLockRunner {
  return createKeyLockRunner()
}

/**
 * One shared lock domain — simulates what `navigator.locks` gives two tabs
 * on the same origin (the M3 concurrency test pins the no-lost-update
 * guarantee against exactly this).
 */
const SHARED_LOCK_DOMAIN = createKeyLockRunner()
export function sharedKeyLockRunner(): KeyLockRunner {
  return SHARED_LOCK_DOMAIN
}

/**
 * The production lock runner: `navigator.locks` (Web Locks API) when the
 * context provides it — cross-tab exclusive by origin — with an in-process
 * chain as the fallback (node/test environments).
 */
export function defaultLockRunner(): KeyLockRunner {
  const locks = (
    globalThis as unknown as {
      navigator?: { locks?: { request: (name: string, cb: () => Promise<void>) => Promise<void> } }
    }
  ).navigator?.locks
  if (!locks?.request) return createKeyLockRunner()
  return async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    let result!: T
    await locks.request('vexel-store:' + key, async () => {
      result = await fn()
    })
    return result
  }
}

/**
 * Adapt the callback-shaped `chrome.storage.*` API to a `StorageAreaPort`.
 * Quota failures surface as `chrome.runtime.lastError` in the set callback —
 * they are mapped to the typed `quota-exceeded` error here, so no caller
 * ever sees a raw chrome error.
 */
export function promisifyChromeArea(area: StorageAreaLike, areaName: string): StorageAreaPort {
  return {
    async get(key) {
      return new Promise((resolve, reject) => {
        try {
          area.get(key, (items) => {
            const err = (
              globalThis as unknown as {
                chrome?: { runtime?: { lastError?: { message?: string } | null } }
              }
            ).chrome?.runtime?.lastError
            if (err) return reject(new StorageError('storage-unavailable', err.message))
            resolve(items?.[key])
          })
        } catch (err) {
          reject(new StorageError('storage-unavailable', String(err)))
        }
      })
    },
    async set(key, value) {
      return new Promise((resolve, reject) => {
        try {
          area.set({ [key]: value }, () => {
            const err = (
              globalThis as unknown as {
                chrome?: { runtime?: { lastError?: { message?: string } | null } }
              }
            ).chrome?.runtime?.lastError
            if (err) {
              const code = /quota/i.test(err.message ?? '')
                ? 'quota-exceeded'
                : 'storage-unavailable'
              return reject(new StorageError(code, err.message))
            }
            resolve()
          })
        } catch (err) {
          reject(new StorageError('storage-unavailable', String(err)))
        }
      })
    },
    async remove(key) {
      return new Promise((resolve, reject) => {
        try {
          area.remove(key, () => {
            const err = (
              globalThis as unknown as {
                chrome?: { runtime?: { lastError?: { message?: string } | null } }
              }
            ).chrome?.runtime?.lastError
            if (err) return reject(new StorageError('storage-unavailable', err.message))
            resolve()
          })
        } catch (err) {
          reject(new StorageError('storage-unavailable', String(err)))
        }
      })
    },
    onChange(cb) {
      try {
        const chromeApi = (
          globalThis as unknown as {
            chrome?: {
              storage?: {
                onChanged?: {
                  addListener: (
                    fn: (changes: Record<string, unknown>, area: string) => void
                  ) => void
                  removeListener: (
                    fn: (changes: Record<string, unknown>, area: string) => void
                  ) => void
                }
              }
            }
          }
        ).chrome?.storage?.onChanged
        if (!chromeApi) return () => undefined
        const listener = (changes: Record<string, unknown>, changedArea: string) => {
          if (changedArea !== areaName) return
          for (const key of Object.keys(changes)) cb(key)
        }
        chromeApi.addListener(listener)
        return () => chromeApi.removeListener(listener)
      } catch {
        return () => undefined
      }
    },
  }
}

/** The callback-shaped slice of chrome.storage a port adapter needs. */
export interface StorageAreaLike {
  get(keys: string | string[] | null, cb: (items: Record<string, unknown>) => void): void
  set(items: Record<string, unknown>, cb?: () => void): void
  remove(keys: string | string[], cb?: () => void): void
}

// ---------------------------------------------------------------------------
// Export / import bundle (M3 scope: "Provide an export/import function
// producing a JSON bundle (used later by M63)")
// ---------------------------------------------------------------------------

export interface StorageBundleEntry {
  key: string
  value: unknown
}

export interface StorageBundle {
  format: 'vexel-storage-export@1'
  exportedAt: number
  entries: StorageBundleEntry[]
}

export async function exportBundle<T>(
  stores: Array<VersionedStore<T>>,
  area: StorageAreaPort,
  now: () => number = () => Date.now()
): Promise<StorageBundle> {
  const entries: StorageBundleEntry[] = []
  for (const store of stores) {
    try {
      entries.push({ key: store.def.key, value: await area.get(store.def.key) })
    } catch {
      // An unreadable key is skipped, not fatal — exports are best-effort.
    }
  }
  return { format: 'vexel-storage-export@1', exportedAt: now(), entries }
}

export async function importBundle<T>(
  stores: Array<VersionedStore<T>>,
  area: StorageAreaPort,
  bundle: unknown
): Promise<number> {
  const parsed = bundle as StorageBundle | null
  if (!parsed || parsed.format !== 'vexel-storage-export@1' || !Array.isArray(parsed.entries)) {
    return 0
  }
  const keys = new Set(stores.map((store) => store.def.key))
  let applied = 0
  for (const entry of parsed.entries) {
    if (!entry || typeof entry.key !== 'string' || !keys.has(entry.key)) continue
    try {
      await area.set(entry.key, entry.value)
      applied++
    } catch {
      // A quota failure on one key must not abort the rest of the import.
    }
  }
  return applied
}
