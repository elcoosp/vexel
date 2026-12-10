/**
 * M186 (milestones/M186.md) — self-repair of corrupted stores from backups.
 *
 * Plan scope line pinned here (quoted verbatim):
 *   "Self-repair of corrupted settings/stores from backups."
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Corrupted store recovers without data loss when backups exist."
 *   - "No uncaught errors in failure runs."
 *
 * A wrapper over the M3 versioned facade (ADR 0004): every successful read
 * or write mirrors the raw envelope under `<key>:vexel-backup`, and a
 * corrupted primary read (`schema-mismatch` / `storage-unavailable`)
 * restores the last-known-good envelope through the SAME migration chain
 * (the backup raw value is copied onto the primary key and re-read by the
 * inner store) before the caller ever sees a wrong "fresh fallback".
 * Without a usable backup the typed fallback answers and the heal verdict
 * says so — `healVerdict()` is the status seam the doctor and the
 * diagnostics bundle read. Nothing here throws: every port failure
 * degrades into the typed result path the M3 facade already established.
 */
import type { StorageAreaPort, StoreDef, VersionedStore } from './store.ts'

/** The mirror key suffix (PRIV-01 inventory: one key per resilient store). */
export const RESILIENT_BACKUP_SUFFIX = ':vexel-backup'

export type HealVerdict = 'pristine' | 'recovered-from-backup' | 'fallback-active'

export interface ResilientStorePorts {
  area: StorageAreaPort
  now?: () => number
}

export interface ResilientStore<T> extends VersionedStore<T> {
  /** How the last corrupt-read recovery ended (status seam). */
  healVerdict(): HealVerdict
  /** Drop the mirror (support flows; the next good read rebuilds it). */
  discardBackup(): Promise<void>
}

export function defineResilientStore<T>(
  store: VersionedStore<T>,
  ports: ResilientStorePorts
): ResilientStore<T> {
  const def: StoreDef<T> = store.def
  const backupKey = def.key + RESILIENT_BACKUP_SUFFIX

  let verdict: HealVerdict = 'pristine'

  /** Mirror the current primary raw value into the backup (best-effort). */
  async function mirror(): Promise<void> {
    try {
      const raw = await ports.area.get(def.key)
      if (raw !== undefined) await ports.area.set(backupKey, raw)
    } catch {
      // A failing mirror must never fail the write that produced it.
    }
  }

  return {
    def,
    async get() {
      const read = await store.get()
      if (read.ok) {
        verdict = 'pristine'
        void mirror()
        return read
      }
      if (read.code !== 'schema-mismatch' && read.code !== 'storage-unavailable') {
        return read
      }
      // Corrupt or unreadable primary: try the last-known-good mirror.
      let backupRaw: unknown
      try {
        backupRaw = await ports.area.get(backupKey)
      } catch {
        backupRaw = undefined
      }
      if (backupRaw === undefined) {
        verdict = 'fallback-active'
        return { ok: true, value: def.fallback }
      }
      try {
        // Restore through the SAME migration chain: copy the raw backup
        // onto the primary key and let the inner store migrate + validate.
        await ports.area.set(def.key, backupRaw)
        const healed = await store.get()
        if (healed.ok) {
          verdict = 'recovered-from-backup'
          void mirror()
          return healed
        }
      } catch {
        // Restore failures degrade to the fallback below.
      }
      verdict = 'fallback-active'
      return { ok: true, value: def.fallback }
    },

    async set(value) {
      const write = await store.set(value)
      if (write.ok) {
        verdict = 'pristine'
        void mirror()
      }
      return write
    },

    async update(fn) {
      const updated = await store.update(fn)
      if (updated.ok) {
        verdict = 'pristine'
        void mirror()
      }
      return updated
    },

    watch(cb) {
      return store.watch(cb)
    },

    healVerdict() {
      return verdict
    },

    async discardBackup() {
      try {
        await ports.area.remove(backupKey)
      } catch {
        // Best-effort by contract.
      }
      verdict = 'pristine'
    },
  }
}
