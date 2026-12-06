/**
 * M24 (milestones/M24.md) — the palette's stale-while-revalidate cache in
 * the DOM environment.
 *
 * M24 test plan: "DOM: palette with stale then fresh data." The full
 * palette surface mounts only in a real browser (offsetParent-gated dock;
 * the M25 browser layer covers it) — here the linkedom project pins the
 * cache seam fetchSkills() consumes: hydrate-then-render (stale), save
 * after revalidation (fresh), reconcile drops removed skills, and the
 * cached payload carries metadata only, never skill content.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  cachedSkillIndex,
  initSkillIndexCache,
  resetSkillIndexCacheForTests,
  saveSkillIndexCache,
  type CachedSkillMeta,
} from '../../src/features/skill-cache'
import { getVexelStores } from '../../src/storage/namespaces'

type StorageCallback = (res: Record<string, unknown>) => void
const areaStore = new Map<string, unknown>()

function installChromeStorage(): void {
  ;(globalThis as unknown as { chrome?: unknown }).chrome = {
    runtime: { id: 'test-ext' },
    storage: {
      local: {
        get: (keys: string[] | string | null, cb: StorageCallback) => {
          const res: Record<string, unknown> = {}
          const wanted =
            keys === null || keys === undefined
              ? [...areaStore.keys()]
              : Array.isArray(keys)
                ? keys
                : [keys]
          for (const k of wanted) {
            if (areaStore.has(k)) res[k] = areaStore.get(k)
          }
          queueMicrotask(() => cb(res))
        },
        set: (items: Record<string, unknown>, cb?: () => void) => {
          for (const [k, v] of Object.entries(items)) areaStore.set(k, v)
          if (cb) queueMicrotask(cb)
        },
        remove: (keys: string[] | string, cb?: () => void) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) areaStore.delete(k)
          if (cb) queueMicrotask(cb)
        },
      },
    },
  }
}

function meta(id: string, name: string): CachedSkillMeta {
  return {
    id,
    name,
    description: 'the ' + id + ' skill',
    smartLength: 120,
    fullLength: 340,
    refCount: 1,
    refMeta: [{ relPath: 'references/rubric.md', length: 42 }],
    quarantined: false,
  }
}

beforeEach(() => {
  areaStore.clear()
  resetSkillIndexCacheForTests()
  installChromeStorage()
})

describe('M24 DOM — palette skill index cache (stale then fresh)', () => {
  it('hydrates the stale index from storage, then the fresh save replaces it', async () => {
    const stale = getVexelStores().cache.skillIndex
    await stale.set({
      fetchedAt: 1,
      skills: [meta('alpha', 'alpha v1'), meta('gone', 'removed on disk')] as unknown as Record<
        string,
        unknown
      >[],
    })

    // A fresh context hydrates the mirror asynchronously — the palette can
    // paint it without waiting for the wire ("opens instantly from cache").
    initSkillIndexCache()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const painted = cachedSkillIndex()
    expect(painted?.skills.map((s) => s.id).sort()).toEqual(['alpha', 'gone'])

    // The wire revalidation lands: edited name + a brand-new skill; the
    // removed one is reconciled away.
    saveSkillIndexCache([meta('alpha', 'alpha v2 (edited)'), meta('beta', 'beta fresh')])
    expect(
      cachedSkillIndex()
        ?.skills.map((s) => s.id)
        .sort()
    ).toEqual(['alpha', 'beta'])
    expect(cachedSkillIndex()?.skills.find((s) => s.id === 'alpha')?.name).toBe('alpha v2 (edited)')
    // The fresh index is durable for the next session.
    const persisted = await getVexelStores().cache.skillIndex.get()
    expect(persisted.ok).toBe(true)
  })

  it('the cached payload is metadata + lengths only — never skill content', async () => {
    initSkillIndexCache()
    await new Promise((resolve) => setTimeout(resolve, 0))
    saveSkillIndexCache([meta('alpha', 'alpha')])
    const res = await getVexelStores().cache.skillIndex.get()
    expect(res.ok).toBe(true)
    const raw = JSON.stringify(res.value)
    expect(raw).not.toContain('smartContent')
    expect(raw).not.toContain('fullContent')
    expect(raw).toContain('refMeta')
    expect(cachedSkillIndex()?.fetchedAt).toBeGreaterThan(0)
  })
})
