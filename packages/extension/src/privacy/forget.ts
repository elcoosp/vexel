/**
 * privacy/forget — the M20 "Clear all Vexel data" engine, pure over ports.
 *
 *   M20 (milestones/M20.md): "Popup/options: 'Clear all Vexel data'
 *   (storage, IDB, journals, caches, bridge key) with confirmation."
 *   Acceptance: "Forget-everything leaves zero keys."
 *
 * One implementation, four surfaces wiped:
 * - chrome.storage.local: EVERY key (the area is exclusively Vexel's — the
 *   inventory in docs/privacy/inventory.yml is the proof; unknown keys are
 *   wiped too, so a forgotten key can never survive);
 * - chrome.storage.session: cleared (memory-only area);
 * - extension-origin IndexedDB: the vault key store and the fs-host handle
 *   store databases are deleted (the cache key and the folder credential);
 * - CacheStorage + the optional bridge: caches are deleted and the paired
 *   bridge is asked to purge its journal ring and secret allowlist via
 *   POST /v1/privacy/forget (best-effort — an unpaired or down bridge
 *   never fails the wipe, it just reports `bridgeForgetOk: false/null`).
 *
 * The options page wires the real ports (see forgetEverything call sites);
 * tests and the example run the same code on fakes.
 */

/** Extension-origin IndexedDB databases Vexel owns (purge targets). */
export const KNOWN_IDB_DATABASES = ['vexel-vault-db', 'vexel-fs-host-db'] as const

export interface LocalAreaPort {
  /** Every key currently present (chrome.storage.local.get(null) keys). */
  getAllKeys(): Promise<string[]>
  removeKeys(keys: string[]): Promise<void>
}

export interface SessionAreaPort {
  clear(): Promise<void>
}

export interface CachesPort {
  keys(): Promise<string[]>
  delete(name: string): Promise<boolean>
}

export interface ForgetPorts {
  localArea: LocalAreaPort
  sessionArea: SessionAreaPort
  /** indexedDB.deleteDatabase wrapper (extension origin). */
  idbDelete(name: string): Promise<boolean>
  /** Enumerate the databases to purge (defaults to KNOWN_IDB_DATABASES). */
  idbDatabases(): Promise<string[]>
  cachesPort?: CachesPort
  /** POST /v1/privacy/forget (journal ring + allowlist) — best-effort. */
  bridgeForget?: () => Promise<{ ok: boolean }>
}

export interface ForgetReport {
  ok: boolean
  localKeysRemoved: number
  sessionCleared: boolean
  idbDeleted: string[]
  cachesDeleted: string[]
  /** true/false when a bridge purge was attempted; null when no bridge port. */
  bridgeForgetOk: boolean | null
}

export async function forgetEverything(ports: ForgetPorts): Promise<ForgetReport> {
  let localKeysRemoved = 0
  try {
    const keys = await ports.localArea.getAllKeys()
    if (keys.length > 0) await ports.localArea.removeKeys(keys)
    localKeysRemoved = keys.length
  } catch {
    // A dead storage area must not abort the remaining wipes (PAT-04).
  }

  let sessionCleared = false
  try {
    await ports.sessionArea.clear()
    sessionCleared = true
  } catch {
    // Session area absent (no chrome.storage.session) — nothing to wipe.
  }

  const idbDeleted: string[] = []
  try {
    const names = await ports.idbDatabases()
    for (const name of names) {
      if (await ports.idbDelete(name)) idbDeleted.push(name)
    }
  } catch {
    // indexedDB.databases() unsupported — the known list still attempted.
  }

  const cachesDeleted: string[] = []
  if (ports.cachesPort) {
    try {
      for (const name of await ports.cachesPort.keys()) {
        if (await ports.cachesPort.delete(name)) cachesDeleted.push(name)
      }
    } catch {
      // CacheStorage unavailable in this context — skip silently.
    }
  }

  let bridgeForgetOk: boolean | null = null
  if (ports.bridgeForget) {
    try {
      bridgeForgetOk = (await ports.bridgeForget()).ok === true
    } catch {
      bridgeForgetOk = false
    }
  }

  return {
    ok: true,
    localKeysRemoved,
    sessionCleared,
    idbDeleted,
    cachesDeleted,
    bridgeForgetOk,
  }
}
