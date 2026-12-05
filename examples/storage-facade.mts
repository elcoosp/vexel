/**
 * M3 example — the versioned storage facade with an in-memory port.
 *
 * The same `defineStore` seam powers the extension's chrome.storage areas
 * (settings, recents, cache, secrets-ref, session namespaces); here it runs
 * on an in-memory port to show the whole contract: legacy v0.3.x migration,
 * atomic read-modify-write under the per-key lock, byte budget with LRU
 * eviction, typed quota errors, and the export bundle.
 *
 * Run: node examples/storage-facade.mts
 */
import {
  defineStore,
  exportBundle,
  importBundle,
  memoryAreaPort,
  memoryLockRunner,
  type StoreDef,
} from '../packages/extension/src/storage/store.ts'

interface RecentEntry {
  name: string
  relPath: string
  isDir: boolean
}

const RECENTS: StoreDef<RecentEntry[]> = {
  key: 'vexel:recent-files',
  version: 1,
  validate: (raw): raw is RecentEntry[] =>
    Array.isArray(raw) &&
    raw.every(
      (e) =>
        !!e && typeof e === 'object' && typeof e.name === 'string' && typeof e.relPath === 'string'
    ),
  migrations: { 0: (raw) => (Array.isArray(raw) ? raw : []) },
  fallback: [],
  maxBytes: 2048,
}

const area = memoryAreaPort({
  // A v0.3.x profile stored this key as a bare array — no envelope.
  'vexel:recent-files': [{ name: 'app.ts', relPath: 'src/app.ts', isDir: false }],
})

const store = defineStore(RECENTS, { area, locks: memoryLockRunner(), now: () => 42 })

// 1. The legacy raw value is migrated forward and returned.
const initial = await store.get()
console.log('migrated from v0.3.x profile:', initial)

// 2. Atomic read-modify-write under the per-key lock.
await store.update((current) => [
  { name: 'main.rs', relPath: 'src/main.rs', isDir: false },
  ...current,
])
console.log('after update:', await store.get())

// 3. Byte budget: writes beyond the budget are refused with a typed error,
//    never a throw (here the evict hook is absent, so it degrades).
const oversized = await store.set(
  Array.from({ length: 200 }, (_, i) => ({
    name: 'huge' + i + '.bin',
    relPath: 'blob/' + i,
    isDir: false,
  }))
)
console.log('oversized write result:', oversized)

// 4. Export / import bundle (M63 will consume this).
const bundle = await exportBundle([store], area)
console.log('bundle:', JSON.stringify(bundle))
const fresh = memoryAreaPort()
const freshStore = defineStore(RECENTS, { area: fresh, locks: memoryLockRunner() })
await importBundle([freshStore], fresh, JSON.parse(JSON.stringify(bundle)))
console.log('restored into a fresh profile:', await freshStore.get())
