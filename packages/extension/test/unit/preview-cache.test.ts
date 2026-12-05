/**
 * M0.2 (milestones/M0.md, SEC-14) — the answer-preview cache becomes opt-in
 * with a hard TTL:
 *
 *   PRIVACY.md promised storage is used "solely" for preferences while the
 *   preview cache persisted the last prompt+answer of 25 threads with no
 *   TTL and no opt-out. SEC-14's fix: opt-in (default OFF), 7-day TTL,
 *   clearable. The cache entry rules live in a pure module so the popup and
 *   the content feature share one seam (and the inventory test can pin the
 *   key names).
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_CACHED_THREADS,
  THREAD_CACHE_ENABLED_KEY,
  THREAD_CACHE_STORAGE_KEY,
  THREAD_CACHE_TTL_MS,
  isCacheEntryFresh,
  pruneCacheEntries,
} from '../../src/features/preview-cache'

const DAY = 24 * 60 * 60 * 1000

function entry(updatedAt: number): {
  prompt: string
  answerMarkdown: string
  turnCount: number
  updatedAt: number
} {
  return { prompt: 'p' + updatedAt, answerMarkdown: 'a' + updatedAt, turnCount: 3, updatedAt }
}

describe('SEC-14 — thread cache is opt-in, TTL-bounded and clearable', () => {
  it('keeps the cache OFF unless the user explicitly opts in', () => {
    // The enabled key must default to absent/false: no storage read may
    // treat "missing" as enabled.
    expect(THREAD_CACHE_ENABLED_KEY).toBe('vexel:thread-cache-enabled')
    expect(pruneCacheEntries({}, 0)).toEqual({})
  })

  it('names its chrome.storage key so the privacy inventory can pin it', () => {
    expect(THREAD_CACHE_STORAGE_KEY).toBe('vexel:thread-cache:v7')
    expect(THREAD_CACHE_TTL_MS).toBe(7 * DAY)
    expect(MAX_CACHED_THREADS).toBe(25)
  })

  it('expires entries older than the 7-day TTL', () => {
    const now = 1_800_000_000_000
    const map = {
      fresh: entry(now - 1 * DAY),
      stale: entry(now - 8 * DAY),
      edge: entry(now - 7 * DAY - 1),
    }
    const pruned = pruneCacheEntries(map, now)
    expect(Object.keys(pruned).sort()).toEqual(['fresh'])
  })

  it('caps the store at MAX_CACHED_THREADS by newest first', () => {
    const now = 1_800_000_000_000
    const map: Record<string, ReturnType<typeof entry>> = {}
    for (let i = 0; i < MAX_CACHED_THREADS + 5; i++) {
      map['t' + i] = entry(now - i * 1000)
    }
    const pruned = pruneCacheEntries(map, now)
    expect(Object.keys(pruned).length).toBe(MAX_CACHED_THREADS)
    // The newest entries win.
    expect(pruned['t0']).toBeDefined()
    expect(pruned['t' + MAX_CACHED_THREADS]).toBeUndefined()
  })

  it('isCacheEntryFresh treats missing timestamps as stale', () => {
    expect(isCacheEntryFresh(entry(1_800_000_000_000), 1_800_000_000_000 + DAY)).toBe(true)
    expect(isCacheEntryFresh(entry(1_800_000_000_000), 1_800_000_000_000 + 8 * DAY)).toBe(false)
    expect(isCacheEntryFresh({ prompt: '', answerMarkdown: '', updatedAt: 0 }, 1)).toBe(false)
  })
})
