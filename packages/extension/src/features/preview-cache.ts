/**
 * preview-cache — the SEC-14 (M0.2) answer-preview cache rules in one pure
 * module, upgraded by M20 to encrypted-at-rest entries.
 *
 * M20 (milestones/M20.md): "Thread cache: default off, TTL 7 d, AES-GCM
 * with a non-extractable key held in extension IndexedDB." The store now
 * holds ciphertext envelopes ({iv, ct}, base64); the plaintext snapshot
 * exists only in memory and on the rpc wire (background ⇄ content), never
 * at rest. The prune rules therefore work on envelope METADATA only —
 * decrypting a payload just to decide whether to drop it would defeat the
 * point.
 *
 * Pure logic only (no chrome.*, no crypto here) so the popup, the vault
 * client and the privacy inventory share one seam and the tests can pin the
 * key names.
 */

/** Plaintext domain shape — lives on the rpc wire and in memory only. */
export interface CachedTurnSnapshot {
  prompt: string
  answerMarkdown: string
  /** Number of turns in the thread at capture time (from thread-tools). */
  turnCount: number
}

/** M20: what is actually written to chrome.storage.local — ciphertext. */
export interface EncryptedCacheEntry {
  /** AES-GCM envelope, base64: fresh IV per write, ciphertext of the JSON snapshot. */
  enc: { iv: string; ct: string }
  /** Number of turns in the thread at capture time (pruning metadata). */
  turnCount: number
  /** Write timestamp (ms epoch) — the TTL and LRU keys. */
  updatedAt: number
}

export type EncryptedCacheMap = Record<string, EncryptedCacheEntry>

export const THREAD_CACHE_STORAGE_KEY = 'vexel:thread-cache:v7'
export const THREAD_CACHE_ENABLED_KEY = 'vexel:thread-cache-enabled'
export const THREAD_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_CACHED_THREADS = 25

/**
 * SEC-14: an entry is fresh only when its `updatedAt` timestamp is inside
 * the TTL window; entries without a usable timestamp are stale.
 * M4: the TTL is the `privacy.threadCacheTtlDays` setting (default 7 days,
 * the SEC-14 value).
 */
export function isEncryptedEntryFresh(
  entry: EncryptedCacheEntry | undefined,
  now: number,
  ttlMs: number = THREAD_CACHE_TTL_MS
): boolean {
  const updatedAt = Number(entry?.updatedAt ?? 0)
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return false
  const enc = (entry as EncryptedCacheEntry | undefined)?.enc
  if (!enc || typeof enc.iv !== 'string' || typeof enc.ct !== 'string') return false
  return now - updatedAt < ttlMs
}

/**
 * Drop stale entries (TTL) and cap the store at MAX_CACHED_THREADS, newest
 * first. Metadata-only: no payload is decrypted here. Returns a fresh
 * record so callers can write it back in one chrome.storage.local.set.
 */
export function pruneEncryptedCacheEntries(
  map: EncryptedCacheMap,
  now: number,
  ttlMs: number = THREAD_CACHE_TTL_MS
): EncryptedCacheMap {
  const entries = Object.entries(map ?? {})
    .filter(([, value]) => isEncryptedEntryFresh(value, now, ttlMs))
    .sort(([, a], [, b]) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, MAX_CACHED_THREADS)
  return Object.fromEntries(entries)
}

/** SEC-14: the cache is opt-in; a missing or non-true flag means OFF. */
export function isCacheFlagEnabled(value: unknown): boolean {
  return value === true
}
