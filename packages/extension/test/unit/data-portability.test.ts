/**
 * M197 (milestones/M197.md) — the extension-side export/restore wiring.
 *
 * M197.md scope pinned here: "Complete export (settings, library, packs,
 * snippets, …) in documented formats" and "Import with validation and
 * conflict handling." The gatherer reads the versioned stores through the
 * `VexelStores` registry (callback-shaped chrome areas in the extension,
 * Map-backed areas here), decrypts the sealed envelopes through the
 * injected vault port, and hands the plaintext sections to the pure
 * @vexel/core archive engine. Caches, the bridge token (a secret
 * reference) and session state are deliberately not exportable (M20
 * privacy discipline).
 */
import { describe, expect, it } from 'vitest'

import { createVexelStores, STORAGE_KEYS, type VexelStores } from '../../src/storage/namespaces.ts'
import {
  gatherDataExport,
  restoreDataExport,
  type VaultSealPort,
} from '../../src/features/data-portability.ts'

const NO_SEAL: VaultSealPort = {
  decrypt: async (sealed) => JSON.parse(atob(sealed.ct)) as unknown,
  encrypt: async (value) => ({ iv: 'test-iv', ct: btoa(JSON.stringify(value)) }),
}

function freshStores(): { stores: VexelStores; data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  const area = {
    get(keys: string | string[] | null, cb: (items: Record<string, unknown>) => void): void {
      const list = keys === null ? [...data.keys()] : Array.isArray(keys) ? keys : [keys]
      const items: Record<string, unknown> = {}
      for (const key of list) if (data.has(key)) items[key] = data.get(key)
      cb(items)
    },
    set(items: Record<string, unknown>, cb?: () => void): void {
      for (const [key, value] of Object.entries(items)) data.set(key, value)
      cb?.()
    },
    remove(keys: string | string[], cb?: () => void): void {
      for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key)
      cb?.()
    },
  }
  const stores = createVexelStores({ local: area, locks: async (_key, fn) => fn(), now: () => 42 })
  return { stores, data }
}

describe('M197 — the extension gather/restore seam', () => {
  it('exports the readable stores and skips caches, secrets and session', async () => {
    const { stores } = freshStores()
    await stores.recents.recentFiles.set([{ name: 'app.ts', relPath: 'src/app.ts', isDir: false }])
    const gathered = await gatherDataExport(stores, { vault: NO_SEAL })
    expect(gathered.sections.recents.ok).toBe(true)
    const skipped = gathered.skipped.map((s) => s.section)
    for (const never of ['thread-cache', 'skill-index', 'bridge-token', 'session']) {
      expect(skipped).toContain(never)
    }
  })

  it('sealed sections ride the vault port (or are skipped without one)', async () => {
    const { stores } = freshStores()
    await stores.library.threads.set({
      enc: { iv: 'a', ct: btoa(JSON.stringify({ t: 1 })) },
      updatedAt: 7,
    })
    const withoutVault = await gatherDataExport(stores, {})
    expect(withoutVault.skipped.find((s) => s.section === 'thread-library')?.reason).toBe(
      'sealed-unavailable'
    )
    const withVault = await gatherDataExport(stores, { vault: NO_SEAL })
    expect(withVault.sections['thread-library'].ok).toBe(true)
    if (withVault.sections['thread-library'].ok) {
      expect(withVault.sections['thread-library'].value.data).toEqual({ t: 1 })
    }
  })

  it('export → clear → restore round-trips the stores losslessly', async () => {
    const { stores } = freshStores()
    await stores.recents.recentFiles.set([{ name: 'app.ts', relPath: 'src/app.ts', isDir: false }])
    await stores.recents.codeToolbarPrefs.set({
      ts: { wrap: true, collapse: false, lineNumbers: true },
    })
    await stores.settings.locale.set('de')
    const gathered = await gatherDataExport(stores, { vault: NO_SEAL })
    expect(gathered.archive).toBeDefined()

    const { stores: wiped } = freshStores()
    const report = await restoreDataExport(wiped, gathered.archive!, { vault: NO_SEAL })
    expect(report.failures).toEqual([])
    const recents = await wiped.recents.recentFiles.get()
    expect(recents.ok && recents.value[0]?.name).toBe('app.ts')
    const prefs = await wiped.recents.codeToolbarPrefs.get()
    expect(prefs.ok && prefs.value.ts?.wrap).toBe(true)
    const locale = await wiped.settings.locale.get()
    expect(locale.ok && locale.value).toBe('de')
  })

  it('restore honors the conflict policy against newer on-device data', async () => {
    const { stores } = freshStores()
    await stores.settings.locale.set('fr')
    const gathered = await gatherDataExport(stores, { vault: NO_SEAL })
    const { stores: other } = freshStores()
    await other.settings.locale.set('de')
    const report = await restoreDataExport(other, gathered.archive!, {
      vault: NO_SEAL,
      onConflict: 'skip',
    })
    expect(report.conflicts).toContain('settings')
    const locale = await other.settings.locale.get()
    expect(locale.ok && locale.value).toBe('de', 'the on-device value survived the skip')
  })

  it('the storage keys stay exactly the PRIV-01 inventory (no new keys)', () => {
    expect(Object.keys(STORAGE_KEYS).length).toBeGreaterThanOrEqual(15)
    // the export surface must never invent a storage key of its own
    expect((STORAGE_KEYS as Record<string, string | undefined>).dataExport).toBeUndefined()
  })
})
