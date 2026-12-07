/**
 * M36 (milestones/M36.md) — the fuzzy search service (main-thread seam).
 *
 * "Matching in a Worker with cancellable queries" + "Frecency model
 * (exponential decay) persisted in storage" + risk note "Mitigation: lazy
 * start on first `@`, keep warm 30 s."
 *
 * Responsibilities, all injectable for unit tests (no real Worker, no real
 * chrome.storage):
 * - own the Worker lifecycle: spawn lazily on first search/record, re-seed
 *   from the accumulated browse snapshot + persisted ledger, terminate
 *   after the keep-warm idle window;
 * - cancellation: a new search supersedes outstanding ones (they resolve
 *   empty) and late worker answers for dead ids are dropped — the M36
 *   acceptance criterion "Cancellation prevents stale results";
 * - persistence: the frecency ledger mirrors into the M3 facade store
 *   (`vexel:search-frecency:v1`, PRIV-01 inventoried) on every record.
 *
 * The palette's files source (palette/providers.ts) ranks through this
 * service and falls back to the authoritative bridge walk when the index
 * is cold or too thin.
 */
import { decayFrecency, recordFrecencyUse, type FrecencyRecords } from '@vexel/core'
import { getVexelStores } from '../storage/namespaces.ts'
import type { BrowseEntry } from './palette-ui.ts'
import type {
  FuzzyHit,
  FuzzySeedEntry,
  FuzzyWorkerRequest,
  FuzzyWorkerResponse,
} from './fuzzy-worker.ts'

export interface FuzzyWorkerLike {
  postMessage(msg: FuzzyWorkerRequest): void
  terminate(): void
  onmessage: ((ev: { data: FuzzyWorkerResponse }) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export type SpawnWorker = () => FuzzyWorkerLike

export function spawnFuzzyWorker(): FuzzyWorkerLike {
  const worker = new Worker(new URL('./fuzzy-worker.ts', import.meta.url), { type: 'module' })
  return worker as unknown as FuzzyWorkerLike
}

export interface FuzzySearchServiceDeps {
  spawn?: SpawnWorker
  now?: () => number
  /** Keep-warm idle window (M36: "keep warm 30 s"). */
  warmMs?: number
  persist?: (records: FrecencyRecords) => Promise<unknown> | unknown
  hydrate?: () => Promise<FrecencyRecords>
  /** Snapshot cap: how many browse entries the service remembers. */
  snapshotCap?: number
}

export interface PendingFuzzySearch {
  result: Promise<FuzzyHit[]>
  cancel(): void
}

export interface FuzzySearchService {
  /** Feed browse results into the index snapshot (incremental, deduped). */
  seed(entries: BrowseEntry[]): void
  /** Cancellable ranked search; superseded searches resolve empty. */
  search(query: string, limit?: number): PendingFuzzySearch
  /** Record one use: worker ledger + persisted mirror. */
  recordUse(relPath: string): void
  ready(): boolean
  /** The workspace label to reuse for index-backed answers. */
  noteRootLabel(label: string): void
  rootLabel(): string
  dispose(): void
}

/** Idle teardown default (M36 risk note). */
const DEFAULT_WARM_MS = 30_000
const DEFAULT_SNAPSHOT_CAP = 4000

export function createFuzzySearchService(deps: FuzzySearchServiceDeps = {}): FuzzySearchService {
  const now = deps.now ?? (() => Date.now())
  const warmMs = deps.warmMs ?? DEFAULT_WARM_MS
  const snapshotCap = deps.snapshotCap ?? DEFAULT_SNAPSHOT_CAP
  const spawn = deps.spawn ?? spawnFuzzyWorker

  let worker: FuzzyWorkerLike | null = null
  let seq = 0
  const pending = new Map<number, (hits: FuzzyHit[]) => void>()
  let ledger: FrecencyRecords = {}
  const snapshot = new Map<string, FuzzySeedEntry>()
  let rootLabelValue = ''
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let hydrating: Promise<void> | null = null

  function persist(records: FrecencyRecords): void {
    const sink = deps.persist
    if (sink) {
      void sink(records)
      return
    }
    try {
      void getVexelStores()
        .recents.searchFrecency.set(records)
        .then((res) => {
          if (!res.ok) {
            // Quota/schema failures degrade: the in-memory ledger stays
            // authoritative for this session, nothing throws (PAT-04/M5).
            console.warn('[Vexel] Fuzzy frecency not persisted:', res.code)
          }
        })
    } catch {
      // Storage may be unavailable (tests, restricted profiles).
    }
  }

  function hydrateLedger(): Promise<void> {
    if (hydrating) return hydrating
    const load = deps.hydrate
    hydrating = Promise.resolve()
      .then(async (): Promise<FrecencyRecords> => {
        if (load) return await load()
        const res = await getVexelStores()
          .recents.searchFrecency.get()
          .catch(() => null)
        return res && res.ok ? res.value : {}
      })
      .then((records) => {
        ledger = records
      })
      .catch(() => {
        // Hydration failures degrade to the empty ledger (M3 convention).
      })
    return hydrating
  }

  function scheduleIdle(): void {
    if (idleTimer !== null) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      teardownWorker()
    }, warmMs)
  }

  function teardownWorker(): void {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    for (const resolve of pending.values()) resolve([])
    pending.clear()
    worker?.terminate()
    worker = null
  }

  function ensureWorker(): void {
    if (worker) return
    worker = spawn()
    worker.onmessage = (ev) => {
      const msg = ev.data
      if (msg.kind === 'results') {
        const resolve = pending.get(msg.id)
        // Cancellation seam: dead ids are dropped, never painted (M36 AC).
        if (resolve) {
          pending.delete(msg.id)
          resolve(msg.hits)
        }
      }
    }
    worker.onerror = () => {
      teardownWorker()
    }
    void hydrateLedger().then(() => {
      if (!worker) return
      worker.postMessage({ kind: 'seed', entries: [...snapshot.values()] })
      worker.postMessage({ kind: 'hydrate', records: ledger })
    })
    scheduleIdle()
  }

  return {
    seed(entries: BrowseEntry[]): void {
      const fresh: FuzzySeedEntry[] = []
      for (const entry of entries) {
        if (snapshot.has(entry.relPath)) continue
        const seeded = { relPath: entry.relPath, name: entry.name, isDir: entry.isDir }
        snapshot.set(entry.relPath, seeded)
        fresh.push(seeded)
      }
      // Bound the snapshot: newest additions stay, oldest paths drop.
      while (snapshot.size > snapshotCap) {
        const oldest = snapshot.keys().next().value
        if (oldest === undefined) break
        snapshot.delete(oldest)
      }
      // A live worker learns incrementally; a cold one replays the whole
      // snapshot on spawn (ensureWorker).
      if (worker && fresh.length > 0) worker.postMessage({ kind: 'seed', entries: fresh })
    },
    search(query: string, limit = 40): PendingFuzzySearch {
      const id = ++seq
      // Supersede outstanding searches — they resolve empty at once, and
      // their late worker answers drop because their ids left `pending`.
      for (const [other, resolveOld] of pending) {
        pending.delete(other)
        resolveOld([])
      }
      ensureWorker()
      let resolveSearch: ((hits: FuzzyHit[]) => void) | null = null
      const promise = new Promise<FuzzyHit[]>((resolve) => {
        resolveSearch = resolve
        pending.set(id, resolve)
        worker!.postMessage({ kind: 'search', id, query, limit, now: now() })
      })
      scheduleIdle()
      return {
        result: promise,
        cancel: () => {
          if (pending.delete(id)) resolveSearch?.([])
        },
      }
    },
    recordUse(relPath: string): void {
      const stamp = now()
      ledger = recordFrecencyUse(ledger, relPath, stamp)
      // The persisted mirror renormalizes (exponential decay) on every write.
      persist(decayForPersist(ledger, stamp))
      if (worker) {
        worker.postMessage({ kind: 'record', path: relPath, now: stamp })
        scheduleIdle()
      }
    },
    ready(): boolean {
      return worker !== null
    },
    noteRootLabel(label: string): void {
      rootLabelValue = label
    },
    rootLabel(): string {
      return rootLabelValue
    },
    dispose(): void {
      teardownWorker()
    },
  }
}

/**
 * Map worker hits (ranges on relPath) to palette rows: ranges shift into
 * name-relative space so the row title can render the highlight.
 */
export function hitToBrowseEntry(hit: FuzzyHit): BrowseEntry {
  const nameOffset = hit.relPath.length - hit.name.length
  const inName = hit.ranges.filter((r) => r.start >= nameOffset && nameOffset >= 0)
  const ranges = inName.map((r) => ({
    start: r.start - nameOffset,
    end: Math.min(r.end - nameOffset, hit.name.length),
  }))
  return {
    name: hit.name,
    relPath: hit.relPath,
    isDir: hit.isDir,
    ranges: ranges.length > 0 ? ranges : undefined,
  }
}

/** The decay+persist step the service runs before writing the ledger. */
export function decayForPersist(records: FrecencyRecords, now: number): FrecencyRecords {
  return decayFrecency(records, now)
}
