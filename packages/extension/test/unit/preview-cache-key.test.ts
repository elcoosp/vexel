/**
 * M0.3 (milestones/M0.md, BUG-21) — the thread-cache key must track
 * navigation, not the init-time URL.
 *
 * M0.md BUG-21 pins:
 *   "The cache key is computed **once** at init. If the thread URL changes
 *   without a page load, the new thread's last exchange is saved under the
 *   **old key** (cross-thread contamination). `chrome.storage.local.set`
 *   quota errors are never checked."
 *
 * The quota half landed with SEC-14 (M0.2); this file pins the key
 * derivation and its navigation-fresh recomputation contract.
 */
import { describe, expect, it } from 'vitest'
import { getConversationCacheKey } from '../../src/features/instant-preview'

describe('M0.3 BUG-21 — conversation cache key derivation and freshness', () => {
  it('prefers elids, then mstk, then the udm=50 query identity', () => {
    expect(getConversationCacheKey('https://www.google.com/search?udm=50&q=x&elids=abc')).toBe(
      'elids:abc'
    )
    expect(getConversationCacheKey('https://www.google.com/search?udm=50&q=x&mstk=xyz')).toBe(
      'mstk:xyz'
    )
    expect(getConversationCacheKey('https://www.google.com/search?udm=50&q=prompt')).toBe(
      'q:prompt'
    )
    expect(getConversationCacheKey('https://www.google.com/search?atvm=1&q=hello')).toBe('q:hello')
  })

  it('returns null outside search pages and for non-AI-Mode searches', () => {
    expect(getConversationCacheKey('https://www.google.com/imghp?q=x')).toBeNull()
    expect(getConversationCacheKey('https://www.google.com/search?q=plain')).toBeNull()
    expect(getConversationCacheKey('https://www.google.com/search?udm=50')).toBeNull()
  })

  it('a SPA navigation to another thread yields a different key', () => {
    const before = getConversationCacheKey('https://www.google.com/search?udm=50&q=first+thread')
    const after = getConversationCacheKey('https://www.google.com/search?udm=50&q=second+thread')
    expect(before).toBe('q:first thread')
    expect(after).toBe('q:second thread')
    expect(before).not.toBe(after)
  })
})
