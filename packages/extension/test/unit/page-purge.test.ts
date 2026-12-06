/**
 * M21 (milestones/M21.md) — the first-run migration purge:
 *
 *   "Migration: purge old `vexel-fs-db` and `vexel-local-fs` databases from
 *   google.com origin on first run."
 *   Acceptance criterion: "Old page-origin data is purged."
 *
 * The migration runs in the content boot module (extension context, page
 * origin access) and is delete-only: it never opens a database, so the M21
 * "no IndexedDB usage in content scripts" guard stays honest — deleting a
 * leaked database is not using one.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  LEGACY_PAGE_DB_NAMES,
  PAGE_FS_PURGE_FLAG,
  purgePageFsDatabases,
} from '../../src/fs-host/page-purge'

interface FakeIdbFactory {
  deleted: string[]
  openCalls: number
  deleteDatabase(name: string): {
    onsuccess: (() => void) | null
    onerror: (() => void) | null
    onblocked: (() => void) | null
  }
}

function installFakeIdb(): FakeIdbFactory {
  const fake: FakeIdbFactory = {
    deleted: [],
    openCalls: 0,
    deleteDatabase(name: string) {
      fake.deleted.push(name)
      const req = {
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      }
      queueMicrotask(() => req.onsuccess?.())
      return req
    },
  }
  ;(globalThis as unknown as { indexedDB?: unknown }).indexedDB = fake
  return fake
}

describe('M21 — page-origin handle database purge (first run)', () => {
  beforeEach(() => {
    delete (globalThis as unknown as { indexedDB?: unknown }).indexedDB
  })

  it('purges both legacy page-origin databases and records the flag', async () => {
    const idb = installFakeIdb()
    const storage = new Map<string, unknown>()
    const done = await purgePageFsDatabases({
      getFlag: async () => storage.get(PAGE_FS_PURGE_FLAG) === true,
      setFlag: async () => {
        storage.set(PAGE_FS_PURGE_FLAG, true)
      },
    })
    expect(done).toBe(true)
    expect(idb.deleted.sort()).toEqual([...LEGACY_PAGE_DB_NAMES].sort())
    expect(idb.deleted).toContain('vexel-fs-db')
    expect(idb.deleted).toContain('vexel-local-fs')
    expect(storage.get(PAGE_FS_PURGE_FLAG)).toBe(true)
  })

  it('runs once — the flag short-circuits the second run', async () => {
    const idb = installFakeIdb()
    let flag = false
    const first = await purgePageFsDatabases({
      getFlag: async () => flag,
      setFlag: async () => {
        flag = true
      },
    })
    expect(first).toBe(true)
    const second = await purgePageFsDatabases({
      getFlag: async () => flag,
      setFlag: async () => {
        flag = true
      },
    })
    expect(second).toBe(false)
    expect(idb.deleted).toHaveLength(2)
  })

  it('a blocked or failing deletion still records the flag (never wedges boot)', async () => {
    const fake = installFakeIdb()
    let flag = false
    fake.deleteDatabase = () => {
      const req = {
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      }
      queueMicrotask(() => req.onerror?.())
      return req
    }
    const done = await purgePageFsDatabases({
      getFlag: async () => flag,
      setFlag: async () => {
        flag = true
      },
    })
    expect(done).toBe(true)
    expect(flag).toBe(true)
  })

  it('with no indexedDB at all (restricted context) the purge degrades quietly', async () => {
    let flag = false
    const done = await purgePageFsDatabases({
      getFlag: async () => flag,
      setFlag: async () => {
        flag = true
      },
    })
    expect(done).toBe(true)
    expect(flag).toBe(true)
  })
})
