/**
 * Recent-files memory shared by the palette and the save drawer.
 *
 * PRIV-02 (M0.2): recents live in `chrome.storage.local` ONLY — the
 * previous page-origin `localStorage` writes were readable by the host
 * page (SEC-10) and duplicated the popup's storage in another origin.
 * A small in-memory mirror keeps `loadRecentFiles()` synchronous for the
 * existing call sites; `initRecentFilesCache()` hydrates it once per
 * context and re-syncs on cross-context changes.
 */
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
    try {
      chrome.storage?.local?.get([RECENT_FILES_KEY], (items) => {
        recentCache = parseEntries(items?.[RECENT_FILES_KEY])
        resolve()
      })
      chrome.storage?.onChanged?.addListener((changes, areaName) => {
        if (areaName === 'local' && RECENT_FILES_KEY in changes) {
          recentCache = parseEntries(changes[RECENT_FILES_KEY]?.newValue)
        }
      })
    } catch {
      recentCache = recentCache ?? []
      resolve()
    }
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
    void chrome.storage?.local?.set({ [RECENT_FILES_KEY]: next })
  } catch {}
}

export function clearRecentFilesStorage(): void {
  recentCache = []
  try {
    void chrome.storage?.local?.remove(RECENT_FILES_KEY)
  } catch {}
}
