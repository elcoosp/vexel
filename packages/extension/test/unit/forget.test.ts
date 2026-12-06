/**
 * M20 (milestones/M20.md) — Forget-everything:
 *
 *   "Popup/options: 'Clear all Vexel data' (storage, IDB, journals, caches,
 *    bridge key) with confirmation."
 *   Acceptance criterion: "Forget-everything leaves zero keys."
 *
 * The engine is pure over ports: the options page wires the real
 * chrome.storage areas, IndexedDB, CacheStorage and the optional bridge;
 * tests use fakes and assert the zero-keys invariant.
 */
import { describe, expect, it } from 'vitest'
import { forgetEverything, KNOWN_IDB_DATABASES, type ForgetPorts } from '../../src/privacy/forget'

function fakeLocalArea(store: Record<string, unknown>): ForgetPorts['localArea'] {
  return {
    async getAllKeys() {
      return Object.keys(store)
    },
    async removeKeys(keys: string[]) {
      for (const key of keys) delete store[key]
    },
  }
}

function makePorts(overrides: Partial<ForgetPorts> = {}): {
  ports: ForgetPorts
  store: Record<string, unknown>
} {
  const store: Record<string, unknown> = {
    'vexel:locale': 'en',
    'vexel:settings': { __vexelStore: 1 },
    bridgeAuth: { keyId: 'k', secret: 's', createdAt: 1 },
    bridgeToken: 'legacy',
  }
  const deleted: string[] = []
  const ports: ForgetPorts = {
    localArea: fakeLocalArea(store),
    sessionArea: { clear: async () => undefined },
    idbDelete: async (name: string) => {
      deleted.push(name)
      return true
    },
    idbDatabases: async () => [...KNOWN_IDB_DATABASES],
    cachesPort: {
      keys: async () => ['vexel-cache-a', 'vexel-cache-b'],
      delete: async (name: string) => {
        deleted.push('cache:' + name)
        return true
      },
    },
    bridgeForget: async () => ({ ok: true }),
  }
  return { ports: Object.assign(ports, overrides), store }
}

describe('M20 — Forget-everything leaves zero keys', () => {
  it('removes every chrome.storage.local key (acceptance: leaves zero keys)', async () => {
    const { ports, store } = makePorts()
    const report = await forgetEverything(ports)
    expect(Object.keys(store)).toEqual([])
    expect(report.localKeysRemoved).toBe(4)
  })

  it('clears the session area and deletes the known extension IDB databases', async () => {
    let cleared = false
    const { ports } = makePorts({
      sessionArea: { clear: async () => void (cleared = true) },
    })
    const report = await forgetEverything(ports)
    expect(cleared).toBe(true)
    expect(report.idbDeleted.sort()).toEqual([...KNOWN_IDB_DATABASES].sort())
    expect(report.sessionCleared).toBe(true)
  })

  it('clears CacheStorage entries and resets the bridge credential (bridge key)', async () => {
    const { ports, store } = makePorts()
    const report = await forgetEverything(ports)
    expect(report.cachesDeleted).toEqual(['vexel-cache-a', 'vexel-cache-b'])
    expect('bridgeAuth' in store).toBe(false)
    expect(report.bridgeForgetOk).toBe(true)
  })

  it('a bridge purge failure or missing bridge is tolerated (best-effort, never throws)', async () => {
    const { ports } = makePorts({ bridgeForget: async () => ({ ok: false }) })
    const failing = await forgetEverything(ports)
    expect(failing.bridgeForgetOk).toBe(false)
    expect(failing.ok).toBe(true)
    const absent = await forgetEverything({ ...makePorts().ports, bridgeForget: undefined })
    expect(absent.bridgeForgetOk).toBeNull()
  })

  it('caches without CacheStorage support are skipped, storage wipe still completes', async () => {
    const { ports, store } = makePorts({ cachesPort: undefined })
    const report = await forgetEverything(ports)
    expect(report.cachesDeleted).toEqual([])
    expect(Object.keys(store)).toEqual([])
  })
})
