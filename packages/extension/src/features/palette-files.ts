/**
 * Recent-files memory shared by the palette and the save drawer.
 *
 * PRIV-02 (M0.2): recents live in extension storage ONLY — the previous
 * page-origin `localStorage` writes were readable by the host page (SEC-10)
 * and duplicated the popup's storage in another origin.
 *
 * M3 (milestones/M3.md): recents flow through the versioned storage facade —
 * per-key locked writes, quota failures degrade to a no-op (never throw),
 * and the legacy v0.3.x raw array is migrated to the versioned envelope on
 * first read. The key name is unchanged (PRIV-01 inventory).
 *
 * A small in-memory mirror keeps `loadRecentFiles()` synchronous for the
 * existing call sites; `initRecentFilesCache()` hydrates it once per
 * context and re-syncs on cross-context changes through the facade's
 * debounced `watch()`.
 */
import { getVexelStores } from '../storage/namespaces'

export interface RecentFileEntry {
  name: string
  relPath: string
  isDir: boolean
  /** M35 frecency counters (additive; legacy entries default to one hit). */
  hits?: number
  lastUsed?: number
}
export const RECENT_FILES_KEY = 'vexel:recent-files'
export const RECENT_FILES_MAX = 5

let recentCache: RecentFileEntry[] | null = null
let hydrating: Promise<void> | null = null

function parseEntries(raw: unknown): RecentFileEntry[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (e): e is RecentFileEntry =>
        !!e &&
        typeof e === 'object' &&
        typeof (e as RecentFileEntry).name === 'string' &&
        typeof (e as RecentFileEntry).relPath === 'string'
    )
    .slice(0, RECENT_FILES_MAX)
}

export function initRecentFilesCache(): Promise<void> {
  if (hydrating) return hydrating
  hydrating = new Promise((resolve) => {
    const store = getVexelStores().recents.recentFiles
    void store
      .get()
      .then((res) => {
        if (res.ok) recentCache = parseEntries(res.value)
        resolve()
      })
      .catch(() => {
        recentCache = recentCache ?? []
        resolve()
      })
    // Cross-context sync through the facade's debounced watch.
    store.watch((value) => {
      recentCache = parseEntries(value)
    })
  })
  return hydrating
}

export function loadRecentFiles(): RecentFileEntry[] {
  return recentCache ? [...recentCache] : []
}

export function saveRecentFiles(entries: RecentFileEntry[]): void {
  const next = entries.slice(0, RECENT_FILES_MAX)
  recentCache = next
  try {
    void getVexelStores()
      .recents.recentFiles.set(next)
      .then((res) => {
        if (!res.ok) {
          // Quota/schema failures degrade: the in-memory mirror stays
          // authoritative for this session, nothing throws.
          console.warn('[Vexel] Recent files not persisted:', res.code)
        }
      })
  } catch {
    // PAT-04 (M5): storage may be unavailable (tests, restricted profiles);
    // the in-memory mirror stays authoritative for this session.
  }
}

/**
 * M35 (milestones/M35.md): "Frecency-ordered recents from chrome.storage."
 * Classic frecency: hits dominate, recent use breaks ties, age decays the
 * score (1.5-power decay keeps the ordering stable across a session). Pure — the
 * machine keeps its recency-first behavior; the persistence layer applies
 * this on save.
 */
const HALF_LIFE_DAYS = 7

function frecencyScore(e: RecentFileEntry, now: number): number {
  const hits = Math.max(1, e.hits ?? 1)
  const last = e.lastUsed ?? now
  const ageDays = Math.max(0, (now - last) / (24 * 60 * 60 * 1000))
  return hits / Math.pow(1 + ageDays / HALF_LIFE_DAYS, 1.5)
}

export function orderRecentsByFrecency(entries: RecentFileEntry[], now: number): RecentFileEntry[] {
  return entries
    .map((e, i) => ({ e, i, score: frecencyScore(e, now) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.e)
}

/** Record one use: bump hits/lastUsed (existing) or prepend a fresh entry. */
export function bumpRecentEntry(
  entries: RecentFileEntry[],
  relPath: string,
  now: number
): { entries: RecentFileEntry[]; bumped: boolean } {
  const idx = entries.findIndex((e) => e.relPath === relPath)
  if (idx === -1) {
    return {
      entries: [{ name: relPath, relPath, isDir: false, hits: 1, lastUsed: now }, ...entries],
      bumped: false,
    }
  }
  const next = [...entries]
  const old = next[idx]
  next[idx] = { ...old, hits: (old.hits ?? 1) + 1, lastUsed: now }
  return { entries: next, bumped: true }
}

export function clearRecentFilesStorage(): void {
  recentCache = []
  try {
    void getVexelStores().recents.recentFiles.set([])
  } catch {
    // PAT-04 (M5): best-effort clear — the in-memory list is already empty.
  }
}
