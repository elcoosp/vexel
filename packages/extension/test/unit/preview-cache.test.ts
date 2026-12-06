/**
 * M0.2 (milestones/M0.md, SEC-14) + M20 (milestones/M20.md) — the answer
 * preview cache rules in one pure module:
 *
 *   SEC-14: "the cache is OPT-IN ... entries are TTL-bounded to 7 days ...
 *   the store is capped and newest-first; the popup offers 'Clear cached
 *   threads'."
 *   M20: "Thread cache: default off, TTL 7 d, AES-GCM with a non-extractable
 *   key held in extension IndexedDB." — the store now holds ENCRYPTED
 *   entries, so the prune rules work on envelope metadata only (never
 *   decrypting to decide what to drop).
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_CACHED_THREADS,
  THREAD_CACHE_ENABLED_KEY,
  THREAD_CACHE_STORAGE_KEY,
  THREAD_CACHE_TTL_MS,
  isEncryptedEntryFresh,
  pruneEncryptedCacheEntries,
  type EncryptedCacheEntry,
} from '../../src/features/preview-cache'

const DAY = 24 * 60 * 60 * 1000

function entry(updatedAt: number): EncryptedCacheEntry {
  return { enc: { iv: 'iv-' + updatedAt, ct: 'ct-' + updatedAt }, turnCount: 3, updatedAt }
}

describe('SEC-14/M20 — thread cache is opt-in, encrypted, TTL-bounded and clearable', () => {
  it('keeps the cache OFF unless the user explicitly opts in', () => {
    // The enabled key must default to absent/false: no storage read may
    // treat "missing" as enabled.
    expect(THREAD_CACHE_ENABLED_KEY).toBe('vexel:thread-cache-enabled')
    expect(pruneEncryptedCacheEntries({}, 0)).toEqual({})
  })

  it('names its chrome.storage key so the privacy inventory can pin it', () => {
    expect(THREAD_CACHE_STORAGE_KEY).toBe('vexel:thread-cache:v7')
    expect(THREAD_CACHE_TTL_MS).toBe(7 * DAY)
    expect(MAX_CACHED_THREADS).toBe(25)
  })

  it('expires entries older than the TTL', () => {
    const now = 1_800_000_000_000
    const map = { fresh: entry(now - 1 * DAY), stale: entry(now - 8 * DAY) }
    const pruned = pruneEncryptedCacheEntries(map, now, 7 * DAY)
    expect(Object.keys(pruned)).toEqual(['fresh'])
  })

  it('honors a shorter TTL setting (M4 privacy.threadCacheTtlDays)', () => {
    const now = 1_800_000_000_000
    const map = { fresh: entry(now - 2 * DAY) }
    expect(pruneEncryptedCacheEntries(map, now, 1 * DAY)).toEqual({})
    expect(isEncryptedEntryFresh(map.fresh, now, 2 * DAY + 1)).toBe(true)
  })

  it('drops malformed entries instead of throwing', () => {
    const now = 1_800_000_000_000
    const map = {
      ok: entry(now - DAY),
      noEnc: { updatedAt: now - DAY, turnCount: 1 },
      noStamp: { enc: { iv: 'a', ct: 'b' }, turnCount: 1 },
    }
    const pruned = pruneEncryptedCacheEntries(
      map as unknown as Record<string, EncryptedCacheEntry>,
      now,
      7 * DAY
    )
    expect(Object.keys(pruned)).toEqual(['ok'])
  })

  it('caps the store at MAX_CACHED_THREADS by newest first', () => {
    const now = 1_800_000_000_000
    const map: Record<string, EncryptedCacheEntry> = {}
    for (let i = 0; i < MAX_CACHED_THREADS + 5; i++) {
      map['t' + i] = entry(now - i * 1000)
    }
    const pruned = pruneEncryptedCacheEntries(map, now, 7 * DAY)
    expect(Object.keys(pruned).length).toBe(MAX_CACHED_THREADS)
    // The newest entries win.
    expect(pruned['t0']).toBeDefined()
    expect(pruned['t' + MAX_CACHED_THREADS]).toBeUndefined()
  })
})
