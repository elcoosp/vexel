/**
 * fs-host/page-purge — the M21 one-time migration that deletes the LEGACY
 * page-origin handle databases.
 *
 *   M21 (milestones/M21.md): "Migration: purge old `vexel-fs-db` and
 *   `vexel-local-fs` databases from google.com origin on first run."
 *   Acceptance criterion: "Old page-origin data is purged."
 *
 * Before M21 the content script stored the picked FileSystemDirectoryHandle
 * in the page origin (google.com's IndexedDB — SEC-10). M21 moves the handle
 * to the extension origin (fs-host document); this migration deletes the
 * leaked databases on the first boot afterwards. DELETE-only: it never opens
 * or reads a database, so the "no IndexedDB usage in content scripts" guard
 * stays honest — removing a leaked store is not using one. The purge flag
 * lives in chrome.storage.local (extension origin, content-script readable).
 */

/** The one-time flag key (inventoried in docs/privacy/inventory.yml). */
export const PAGE_FS_PURGE_FLAG = 'vexel:page-fs-purge-done'

/** The legacy page-origin database names (pre-M21 SEC-10 stop-gap stores). */
export const LEGACY_PAGE_DB_NAMES = ['vexel-fs-db', 'vexel-local-fs'] as const

export interface PagePurgePorts {
  getFlag(): Promise<boolean>
  setFlag(): Promise<void>
}

function deleteDatabase(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(name)
      req.onsuccess = () => resolve(true)
      req.onerror = () => resolve(false)
      req.onblocked = () => resolve(false)
    } catch {
      resolve(false)
    }
  })
}

/**
 * Purge the legacy page-origin databases once. Best-effort by design: a
 * failed deletion still records the flag (a wedged boot is worse than a
 * legacy database surviving one more session; the next update retries are
 * unnecessary because the data is inert once the handle store moved).
 */
export async function purgePageFsDatabases(ports: PagePurgePorts): Promise<boolean> {
  try {
    if (await ports.getFlag()) return false
  } catch {
    // A dead storage area must not stop the boot — treat as not-purged.
  }
  const idb = (globalThis as unknown as { indexedDB?: { deleteDatabase(name: string): unknown } })
    .indexedDB
  if (idb) {
    for (const name of LEGACY_PAGE_DB_NAMES) {
      try {
        await deleteDatabase(name)
      } catch {
        // Individual failures are swallowed — the flag still records.
      }
    }
  }
  try {
    await ports.setFlag()
  } catch {
    // Storage unavailable: the purge ran, the flag will retry next boot.
  }
  return true
}
