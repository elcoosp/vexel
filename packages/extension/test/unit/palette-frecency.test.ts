/**
 * M35 (milestones/M35.md) — frecency-ordered recents.
 *
 * "Frecency-ordered recents from chrome.storage." The stored entry gains
 * additive optional counters (`hits`, `lastUsed` — legacy entries default to
 * one hit / their implicit order), and the persistence layer re-orders by
 * the frecency score on every save. Pure function; the machine keeps its
 * recency-first behavior (golden parity), the storage seam applies frecency.
 */
import { describe, expect, it } from 'vitest'
import {
  bumpRecentEntry,
  orderRecentsByFrecency,
  type RecentFileEntry,
} from '../../src/features/palette-files'

const DAY = 24 * 60 * 60 * 1000

function entry(over: Partial<RecentFileEntry> & { relPath: string }): RecentFileEntry {
  return { name: over.relPath, isDir: false, ...over }
}

describe('M35 — orderRecentsByFrecency', () => {
  const now = 10 * DAY

  it('ranks frequent recent files above one-shot older files', () => {
    const ordered = orderRecentsByFrecency(
      [
        entry({ relPath: 'rare.ts', hits: 1, lastUsed: now - DAY }),
        entry({ relPath: 'hot.ts', hits: 9, lastUsed: now - 2 * DAY }),
      ],
      now
    )
    expect(ordered.map((e) => e.relPath)).toEqual(['hot.ts', 'rare.ts'])
  })

  it('a very stale hot file falls behind a fresh one (age decay)', () => {
    const ordered = orderRecentsByFrecency(
      [
        entry({ relPath: 'stale-hot.ts', hits: 10, lastUsed: now - 30 * DAY }),
        entry({ relPath: 'fresh.ts', hits: 2, lastUsed: now }),
      ],
      now
    )
    expect(ordered[0].relPath).toBe('fresh.ts')
  })

  it('legacy entries (no counters) count as one hit, ordered by position', () => {
    const ordered = orderRecentsByFrecency(
      [
        entry({ relPath: 'old-a.ts' }),
        entry({ relPath: 'old-b.ts', hits: 3 }),
        entry({ relPath: 'old-c.ts' }),
      ],
      now
    )
    // b (3 hits) first; the two one-hit entries keep their stored order.
    expect(ordered.map((e) => e.relPath)).toEqual(['old-b.ts', 'old-a.ts', 'old-c.ts'])
  })

  it('keeps a deterministic tie-break: higher hits, then more recent use, then stored order', () => {
    const ordered = orderRecentsByFrecency(
      [
        entry({ relPath: 'x.ts', hits: 2, lastUsed: now - DAY }),
        entry({ relPath: 'y.ts', hits: 2, lastUsed: now - 2 * DAY }),
        entry({ relPath: 'z.ts', hits: 2, lastUsed: now - DAY }),
      ],
      now
    )
    expect(ordered.map((e) => e.relPath)).toEqual(['x.ts', 'z.ts', 'y.ts'])
  })
})

describe('M35 — bumpRecentEntry (record + frecency bookkeeping)', () => {
  it('increments hits and stamps lastUsed for an existing relPath', () => {
    const list = [entry({ relPath: 'a.ts', hits: 2, lastUsed: 1000 })]
    const { entries, bumped } = bumpRecentEntry(list, 'a.ts', 5000)
    expect(bumped).toBe(true)
    expect(entries[0].hits).toBe(3)
    expect(entries[0].lastUsed).toBe(5000)
  })

  it('prepends unknown relPaths with one hit', () => {
    const list = [entry({ relPath: 'a.ts', hits: 4, lastUsed: 1000 })]
    const { entries, bumped } = bumpRecentEntry(list, 'new.ts', 5000)
    expect(bumped).toBe(false)
    expect(entries[0]).toMatchObject({ relPath: 'new.ts', hits: 1, lastUsed: 5000 })
    expect(entries[1].relPath).toBe('a.ts')
  })
})
