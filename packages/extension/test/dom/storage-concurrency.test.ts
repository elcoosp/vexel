/**
 * M3 (milestones/M3.md, test plan) — "DOM: concurrent writers (two tabs) do
 * not lose updates (simulated with locks)."
 *
 * Two VersionedStore instances share one area (two tabs on one origin) and
 * hammer the same key with `update()`. The per-key lock serializes the
 * read-modify-write so no increment is lost. Without the lock this test
 * deterministically loses updates (last-write-wins).
 */
import { describe, expect, it } from 'vitest'
import {
  defineStore,
  memoryAreaPort,
  sharedKeyLockRunner,
  type StoreDef,
} from '../../src/storage/store'

const COUNTER: StoreDef<number> = {
  key: 'vexel:rmw-counter',
  version: 1,
  validate: (raw): raw is number => typeof raw === 'number',
  migrations: {},
  fallback: 0,
}

describe('M3 — atomic read-modify-write under concurrent writers', () => {
  it('two writers sharing one lock domain never lose an update', async () => {
    const port = memoryAreaPort()
    const locks = sharedKeyLockRunner()

    const tabA = defineStore(COUNTER, { area: port, locks })
    const tabB = defineStore(COUNTER, { area: port, locks })

    await Promise.all([
      ...Array.from({ length: 25 }, () => tabA.update((n) => n + 1)),
      ...Array.from({ length: 25 }, () => tabB.update((n) => n + 1)),
    ])

    const res = await tabA.get()
    if (!res.ok) throw new Error('expected read ok')
    expect(res.value).toBe(50)
  })

  it('update receives the current value and persists the returned one', async () => {
    const port = memoryAreaPort()
    const locks = sharedKeyLockRunner()
    const store = defineStore(COUNTER, { area: port, locks })
    const seen: number[] = []
    await store.update((n) => {
      seen.push(n)
      return n + 3
    })
    await store.update((n) => {
      seen.push(n)
      return n + 3
    })
    expect(seen).toEqual([0, 3])
    expect(await store.get()).toEqual({ ok: true, value: 6 })
  })
})
