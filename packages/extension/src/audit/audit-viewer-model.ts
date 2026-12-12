/**
 * audit/audit-viewer-model — the M75 pure timeline-viewer model.
 *
 * M75 (milestones/M75.md): "Timeline viewer in options with filters and
 * per-thread grouping" with the acceptance criterion "Viewer filters 100k
 * entries smoothly." The filters/grouping/window plan are pure array math
 * (bench: packages/companion/bench/audit.bench.ts pins the 100k bar); the
 * surface renders only the planned window — the filter never touches the
 * DOM.
 */
import type { AuditEntry } from '@vexel/core'

/** The viewer filter (mirrors the audit.tail wire query). */
export interface AuditViewFilter {
  capability?: string
  actor?: string
  outcome?: string
  thread?: string
  /** Substring over target + action. */
  q?: string
}

function matches(entry: AuditEntry, filter: AuditViewFilter): boolean {
  if (filter.capability !== undefined && entry.capability !== filter.capability) return false
  if (filter.actor !== undefined && entry.actor !== filter.actor) return false
  if (filter.outcome !== undefined && entry.outcome !== filter.outcome) return false
  if (filter.thread !== undefined && entry.thread !== filter.thread) return false
  if (filter.q !== undefined && filter.q !== '') {
    const needle = filter.q.toLowerCase()
    if (!(entry.target + ' ' + entry.action).toLowerCase().includes(needle)) return false
  }
  return true
}

/** Filtered list in the port's order (the wire answers newest-first). */
export function applyAuditFilters(
  entries: readonly AuditEntry[],
  filter: AuditViewFilter
): AuditEntry[] {
  return entries.filter((e) => matches(e, filter))
}

/** One per-thread group: entries sharing a `thread` label, or the null
 * bucket for threadless entries (the M75 per-thread grouping). */
export interface AuditThreadGroup {
  thread: string | null
  entries: AuditEntry[]
}

export function groupAuditTimeline(entries: readonly AuditEntry[]): AuditThreadGroup[] {
  const order: Array<string | null> = []
  const byThread = new Map<string | null, AuditEntry[]>()
  for (const entry of entries) {
    const key = entry.thread ?? null
    if (!byThread.has(key)) {
      byThread.set(key, [])
      order.push(key)
    }
    byThread.get(key)!.push(entry)
  }
  return order.map((thread) => ({ thread, entries: byThread.get(thread)! }))
}

/** The render plan: only `windowSize` rows ever reach the DOM. */
export function planAuditWindow(
  entries: readonly AuditEntry[],
  opts: { windowSize?: number; offset?: number } = {}
): { slice: AuditEntry[]; total: number; showing: number; hasMore: boolean } {
  const windowSize = opts.windowSize ?? 200
  const offset = opts.offset ?? 0
  const slice = entries.slice(offset, offset + windowSize)
  return {
    slice,
    total: entries.length,
    showing: slice.length,
    hasMore: offset + slice.length < entries.length,
  }
}

/** The row's short outcome chip text (the viewer's severity coloring). */
export function auditOutcomeLabel(outcome: AuditEntry['outcome']): string {
  return outcome === 'ok' ? 'ok' : outcome === 'denied' ? 'denied' : 'error'
}
