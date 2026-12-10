/**
 * M160 (milestones/M160.md) — the site-access permission flow.
 *
 * ROADMAP.md §14 pins the milestone (see the copilot suite for the verbatim
 * ROADMAP row). Acceptance criterion pinned here (quoted verbatim from
 * milestones/M160.md):
 *   - "New origins require explicit permission." → the permission flow:
 *     `chrome.permissions.request` carries the per-origin prompt, a denial
 *     writes NOTHING (fail-closed), a grant persists the ledger and
 *     dynamically registers the content loader for exactly that origin,
 *     and revoke unwinds all three steps. Scope ("User-facing opt-in per
 *     site and permission prompts for new origins") rides the same flow —
 *     the named M160 sites and arbitrary new origins share it.
 * Test plan (milestones/M160.md): "Permission flow tests." → every
 * chrome surface is an injected port (the extension-page context is not
 * available in the unit environment), so the flow is pinned end to end
 * over recorded fakes.
 */
import { describe, expect, it } from 'vitest'

import { createSiteAccess, SITE_ACCESS_STORAGE_KEY } from '../../src/adapters/site-access.ts'
import {
  SITE_ACCESS_HOSTS_KEY,
  SITE_ACCESS_SCHEMA,
  type SiteAccessLedgerV1,
} from '../../src/adapters/origin-permissions.ts'

interface StorageFake {
  data: Map<string, unknown>
  gets: string[]
  sets: Array<[string, unknown]>
}

function storageFake(): StorageFake & {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
} {
  const fake: StorageFake = { data: new Map(), gets: [], sets: [] }
  return {
    data: fake.data,
    gets: fake.gets,
    sets: fake.sets,
    async get(key: string) {
      fake.gets.push(key)
      return fake.data.get(key)
    },
    async set(key: string, value: unknown) {
      fake.sets.push([key, value])
      fake.data.set(key, value)
    },
  }
}

function makePorts(opts?: { requestAnswer?: boolean; containsAnswer?: boolean }) {
  const storage = storageFake()
  const requested: string[][] = []
  const removed: string[][] = []
  const registered: Array<{ id: string; matches: string[] }> = []
  const unregistered: string[] = []
  return {
    storage,
    requested,
    removed,
    registered,
    unregistered,
    ports: {
      storage,
      now: () => 1_000,
      permissions: {
        async request(origins: string[]) {
          requested.push(origins)
          return opts?.requestAnswer ?? true
        },
        async remove(origins: string[]) {
          removed.push(origins)
          return true
        },
        async contains(_origins: string[]) {
          return opts?.containsAnswer ?? false
        },
      },
      contentScripts: {
        async register(entry: { id: string; matches: string[] }) {
          registered.push(entry)
        },
        async unregister(id: string) {
          unregistered.push(id)
        },
      },
    },
  }
}

describe('M160 — the site-access permission flow (granted path)', () => {
  it('requests the origin, persists the ledger and registers the loader for exactly that origin', async () => {
    const { ports, requested, registered, storage } = makePorts()
    const access = createSiteAccess(ports)
    const outcome = await access.requestAccess('https://forum.example.org/thread?id=7')
    expect(outcome.granted).toBe(true)
    expect(outcome.host).toBe('forum.example.org')
    expect(requested).toEqual([['*://forum.example.org/*']])
    expect(registered).toHaveLength(1)
    expect(registered[0]?.id).toBe('vexel-loader-forum.example.org')
    expect(registered[0]?.matches).toEqual(['*://forum.example.org/*'])
    // The persisted ledger carries the grant with the schema stamp.
    const written = storage.data.get(SITE_ACCESS_STORAGE_KEY) as SiteAccessLedgerV1
    expect(written.schema).toBe(SITE_ACCESS_SCHEMA)
    expect(written.grants).toEqual([{ host: 'forum.example.org', grantedAt: 1_000, via: 'prompt' }])
    expect(await access.isAccessGranted('https://forum.example.org/other')).toBe(true)
  })

  it('a denial writes nothing and answers not-granted (fail-closed)', async () => {
    const { ports, requested, registered, storage } = makePorts({ requestAnswer: false })
    const access = createSiteAccess(ports)
    const outcome = await access.requestAccess('https://forum.example.org/thread')
    expect(outcome.granted).toBe(false)
    expect(requested).toHaveLength(1)
    expect(registered).toHaveLength(0)
    expect(storage.data.has(SITE_ACCESS_STORAGE_KEY)).toBe(false)
    expect(await access.isAccessGranted('https://forum.example.org/thread')).toBe(false)
  })

  it('revoking unwinds the registration, the ledger and the browser permission', async () => {
    const { ports, registered, unregistered, removed, storage } = makePorts()
    const access = createSiteAccess(ports)
    await access.requestAccess('https://forum.example.org/thread')
    expect(registered).toHaveLength(1)
    await access.revokeAccess('https://forum.example.org/thread')
    expect(unregistered).toEqual(['vexel-loader-forum.example.org'])
    const written = storage.data.get(SITE_ACCESS_STORAGE_KEY) as SiteAccessLedgerV1
    expect(written.grants).toEqual([])
    expect(removed).toEqual([['*://forum.example.org/*']])
    expect(await access.isAccessGranted('https://forum.example.org/thread')).toBe(false)
  })

  it('lists the granted origins for the options-page surface', async () => {
    const { ports } = makePorts()
    const access = createSiteAccess(ports)
    await access.requestAccess('https://forum.example.org/t')
    await access.requestAccess('https://docs.example.net/guide')
    const grants = await access.listAccess()
    expect(grants.map((grant) => grant.host)).toEqual(['forum.example.org', 'docs.example.net'])
  })
})

describe('M160 — the storage-backed boot gate (the loader/bot seam)', () => {
  it('corroborates a lost ledger with the browser permission state', async () => {
    // The ledger was wiped (storage cleared) but the browser still holds
    // the granted origin: the gate answers granted so a boot re-registers
    // nothing but the adapter keeps working (the user's grant stands).
    const { ports } = makePorts({ containsAnswer: true })
    const access = createSiteAccess(ports)
    expect(await access.isAccessGranted('https://forum.example.org/t')).toBe(true)
  })

  it('the chrome-port factory reads the hosts index through chrome.storage.local', async () => {
    ;(globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: {
          get: async (key: string) =>
            key === SITE_ACCESS_HOSTS_KEY ? { [key]: ['forum.example.org'] } : { [key]: [] },
        },
      },
    }
    try {
      const { readGrantedHosts, isCurrentOriginGranted } =
        await import('../../src/adapters/site-access.ts')
      expect(await readGrantedHosts()).toEqual(['forum.example.org'])
      expect(await isCurrentOriginGranted('https://forum.example.org/thread')).toBe(true)
      expect(await isCurrentOriginGranted('https://unknown.example.net/')).toBe(false)
    } finally {
      delete (globalThis as Record<string, unknown>).chrome
    }
  })

  it('answers an empty ledger when chrome is unavailable (bare environment)', async () => {
    const { readGrantedHosts, isCurrentOriginGranted } =
      await import('../../src/adapters/site-access.ts')
    expect(await readGrantedHosts()).toEqual([])
    expect(await isCurrentOriginGranted('https://forum.example.org/')).toBe(false)
  })
})
