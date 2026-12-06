/**
 * M33 (milestones/M33.md) — the background notification history ring.
 *
 * Scope line pinned here (quoted verbatim):
 *   "History drawer (last 50) accessible from the popup and a shortcut."
 *
 * The content surface mirrors every notification into the background
 * worker over `notify.push`; the popup reads the ring with `notify.history`.
 * The ring is session-scoped memory only — no storage keys (the M20 privacy
 * inventory stays untouched) — and every entry is clamped so a runaway
 * string can never bloat the worker.
 */
import type { NotifyKind } from '../features/notify'

export interface NotifyHistoryEntry {
  kind: NotifyKind
  title: string
  detail?: string
  at: number
}

const TITLE_MAX = 300
const DETAIL_MAX = 500

export interface NotifyHistory {
  push(entry: NotifyHistoryEntry): void
  list(): NotifyHistoryEntry[]
  clear(): void
}

/** A capped, newest-first ring with clamped string fields. */
export function createNotifyHistory(cap = 50): NotifyHistory {
  let ring: NotifyHistoryEntry[] = []
  return {
    push(entry: NotifyHistoryEntry): void {
      const clean: NotifyHistoryEntry = {
        kind: entry.kind,
        title: entry.title.slice(0, TITLE_MAX),
        at: entry.at,
      }
      if (entry.detail !== undefined) {
        clean.detail = entry.detail.slice(0, DETAIL_MAX)
      }
      ring.unshift(clean)
      if (ring.length > cap) ring.length = cap
    },
    list(): NotifyHistoryEntry[] {
      return [...ring]
    },
    clear(): void {
      ring = []
    },
  }
}
