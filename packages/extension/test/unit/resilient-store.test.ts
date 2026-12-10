/**
 * M186 (milestones/M186.md) — self-repair of corrupted stores from backups.
 *
 * Plan scope line pinned here (quoted verbatim):
 *   "Self-repair of corrupted settings/stores from backups."
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Corrupted store recovers without data loss when backups exist."
 *   - "No uncaught errors in failure runs."
 *
 * `defineResilientStore` wraps the M3 versioned facade with a mirror backup:
 * every successful read/write snapshots the raw envelope under
 * `<key>:vexel-backup`, and a corrupted primary read (schema-mismatch or
 * storage-unavailable) restores the last-known-good envelope before the
 * caller ever sees a wrong-language "fresh fallback". Without a backup the
 * store answers the typed fallback and says so — the heal verdict is the
 * status seam the doctor and diagnostics read.
 */
import { describe, expect, it } from 'vitest'
import { defineStore, memoryAreaPort, memoryLockRunner } from '../../src/storage/store.ts'
import { defineResilientStore, RESILIENT_BACKUP_SUFFIX } from '../../src/storage/resilient-store.ts'

interface Profile {
  theme: 'light' | 'dark'
  recent: string[]
}

function isProfile(raw: unknown): raw is Profile {
  return (
    !!raw &&
    typeof raw === 'object' &&
    (raw as Record<string, unknown>).theme === 'dark' &&
    Array.isArray((raw as Record<string, unknown>).recent)
  )
}

function makeStore(area = memoryAreaPort()) {
  const inner = defineStore<Profile>(
    {
      key: 'vexel:profile',
      version: 1,
      validate: isProfile,
      migrations: {},
      fallback: { theme: 'dark', recent: [] },
    },
    { area, locks: memoryLockRunner() }
  )
  return { area, resilient: defineResilientStore(inner, { area }) }
}

describe('M186 — resilient store self-heal', () => {
  it('mirrors the last-known-good envelope into the backup key', async () => {
    const { area, resilient } = makeStore()
    const write = await resilient.set({ theme: 'dark', recent: ['a.ts'] })
    expect(write.ok).toBe(true)
    const backup = await area.get('vexel:profile' + RESILIENT_BACKUP_SUFFIX)
    expect(backup).toBeTruthy()
  })

  it('a corrupted primary recovers the backup without data loss (pinned acceptance)', async () => {
    const { area, resilient } = makeStore()
    await resilient.set({ theme: 'dark', recent: ['keep-me.ts'] })
    // Corrupt the primary: a valid envelope, garbage data.
    await area.set('vexel:profile', {
      __vexelStore: 1,
      version: 1,
      updatedAt: 1,
      data: { theme: 'neon', recent: 'not-an-array' },
    })
    const read = await resilient.get()
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.value.recent).toEqual(['keep-me.ts'])
    }
    expect(resilient.healVerdict()).toBe('recovered-from-backup')
    // The primary was repaired in place: the next plain read is clean too.
    const plain = await area.get('vexel:profile')
    expect(isProfile((plain as { data: unknown }).data)).toBe(true)
  })

  it('without a backup the typed fallback answers and the verdict says so', async () => {
    const { area, resilient } = makeStore()
    await resilient.set({ theme: 'dark', recent: ['gone.ts'] })
    // Drop the backup, corrupt the primary — nothing to restore from.
    await resilient.discardBackup()
    await area.set('vexel:profile', {
      __vexelStore: 1,
      version: 1,
      updatedAt: 1,
      data: 'corrupted',
    })
    const read = await resilient.get()
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.value).toEqual({ theme: 'dark', recent: [] })
    }
    expect(resilient.healVerdict()).toBe('fallback-active')
  })

  it('an unreadable area degrades to the fallback without throwing', async () => {
    const area = memoryAreaPort()
    area.get = () => Promise.reject(new Error('area dead'))
    area.set = () => Promise.reject(new Error('area dead'))
    const inner = defineStore<Profile>(
      {
        key: 'vexel:profile',
        version: 1,
        validate: isProfile,
        migrations: {},
        fallback: { theme: 'dark', recent: [] },
      },
      { area, locks: memoryLockRunner() }
    )
    const resilient = defineResilientStore(inner, { area })
    expect(() => resilient.set({ theme: 'dark', recent: [] })).not.toThrow()
    const read = await resilient.get()
    expect(read.ok).toBe(true)
    expect(resilient.healVerdict()).toBe('fallback-active')
  })

  it('a healthy read keeps the verdict pristine and refreshes the backup', async () => {
    const { area, resilient } = makeStore()
    await resilient.set({ theme: 'dark', recent: ['first.ts'] })
    expect(resilient.healVerdict()).toBe('pristine')
    await resilient.set({ theme: 'dark', recent: ['second.ts'] })
    const backup = await area.get('vexel:profile' + RESILIENT_BACKUP_SUFFIX)
    expect((backup as { data: Profile }).data.recent).toEqual(['second.ts'])
  })

  it('watch subscriptions keep working through the wrapper', async () => {
    const { resilient } = makeStore()
    const seen: Profile[] = []
    const stop = resilient.watch((value) => seen.push(value))
    await resilient.set({ theme: 'dark', recent: ['watched.ts'] })
    await new Promise((r) => setTimeout(r, 80))
    stop()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[seen.length - 1]?.recent).toEqual(['watched.ts'])
  })

  it('a backup from an OLDER schema version migrates forward on restore', async () => {
    const area = memoryAreaPort()
    const inner = defineStore<Profile>(
      {
        key: 'vexel:profile',
        version: 1,
        validate: isProfile,
        migrations: {
          0: (raw: unknown) => {
            const legacy = raw as { theme?: string; recent?: unknown }
            return {
              theme: 'dark' as const,
              recent: Array.isArray(legacy.recent) ? (legacy.recent as string[]) : [],
            }
          },
        },
        fallback: { theme: 'dark', recent: [] },
      },
      { area, locks: memoryLockRunner() }
    )
    const resilient = defineResilientStore(inner, { area })
    // A legacy version-0 backup (pre-envelope raw value).
    await area.set('vexel:profile' + RESILIENT_BACKUP_SUFFIX, {
      theme: 'dark',
      recent: ['legacy.ts'],
    })
    await area.set('vexel:profile', { __vexelStore: 1, version: 1, updatedAt: 1, data: 42 })
    const read = await resilient.get()
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.value.recent).toEqual(['legacy.ts'])
    expect(resilient.healVerdict()).toBe('recovered-from-backup')
  })
})
