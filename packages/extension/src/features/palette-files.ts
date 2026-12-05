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

export function clearRecentFilesStorage(): void {
  recentCache = []
  try {
    void getVexelStores().recents.recentFiles.set([])
  } catch {
    // PAT-04 (M5): best-effort clear — the in-memory list is already empty.
  }
}
