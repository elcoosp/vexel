/**
 * preview-cache — the SEC-14 (M0.2) answer-preview cache rules in one pure
 * module.
 *
 * PRIVACY.md claimed storage is used "solely" for preferences while
 * instant-preview persisted the last prompt+answer of up to 25 threads with
 * no TTL and no opt-out. The fix (SEC-14):
 *
 * - the cache is OPT-IN: nothing is written unless the user enabled it
 *   (`vexel:thread-cache-enabled` in chrome.storage.local, default off);
 * - entries are TTL-bounded to 7 days (`updatedAt`);
 * - the store is capped and newest-first;
 * - the popup offers "Clear cached threads".
 *
 * Pure logic only (no chrome.* here) so the popup and the content feature
 * share one seam and the privacy inventory test can pin the key names.
 */

export const THREAD_CACHE_STORAGE_KEY = 'vexel:thread-cache:v7'
export const THREAD_CACHE_ENABLED_KEY = 'vexel:thread-cache-enabled'
export const THREAD_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_CACHED_THREADS = 25

export interface CachedTurnSnapshot {
  prompt: string
  answerMarkdown: string
  /** Number of turns in the thread at capture time (from thread-tools). */
  turnCount: number
  updatedAt: number
}

export type ThreadCacheMap = Record<string, CachedTurnSnapshot>

/**
 * SEC-14: an entry is fresh only when its `updatedAt` timestamp is inside
 * the TTL window; entries without a usable timestamp are stale.
 * M4: the TTL is the `privacy.threadCacheTtlDays` setting (default 7 days,
 * the SEC-14 value).
 */
export function isCacheEntryFresh(
  entry: CachedTurnSnapshot,
  now: number,
  ttlMs: number = THREAD_CACHE_TTL_MS
): boolean {
  const updatedAt = Number(entry?.updatedAt ?? 0)
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return false
  return now - updatedAt < ttlMs
}

/**
 * Drop stale entries (TTL) and cap the store at MAX_CACHED_THREADS, newest
 * first. Returns a fresh record so callers can write it back in one
 * chrome.storage.local.set.
 */
export function pruneCacheEntries(
  map: ThreadCacheMap,
  now: number,
  ttlMs: number = THREAD_CACHE_TTL_MS
): ThreadCacheMap {
  const entries = Object.entries(map ?? {})
    .filter(([, value]) => value && isCacheEntryFresh(value, now, ttlMs))
    .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_CACHED_THREADS)
  return Object.fromEntries(entries)
}

/** SEC-14: the cache is opt-in; a missing or non-true flag means OFF. */
export function isCacheFlagEnabled(value: unknown): boolean {
  return value === true
}
