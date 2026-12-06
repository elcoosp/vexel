/**
 * M31 (milestones/M31.md) — the live-region service.
 *
 * "Live-region service (polite/assertive) used by toasts and async status."
 * One owner for aria-live announcements: two visually-hidden regions
 * (polite status lane, assertive alert lane) are created once per document
 * and `announce()` writes into exactly one lane, clearing before writing so
 * screen readers repeat even when the text is unchanged. The assertive lane
 * is materialized lazily — a page that only ever announces politely never
 * grows an alert region.
 */

export const POLITE_REGION_ID = 'vexel-live-polite'
export const ASSERTIVE_REGION_ID = 'vexel-live-assertive'

export type LivePriority = 'polite' | 'assertive'

export interface AnnounceOptions {
  priority?: LivePriority
}

/** `.vx-sr-only` — the shared visually-hidden utility (never display:none: SRs skip those). */
export const SR_ONLY_CSS =
  '.vx-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }'

interface LiveRegion {
  el: HTMLElement
}

const regions = new Map<LivePriority, LiveRegion>()

/** Test hook: forget the materialized regions (fresh document per test). */
export function resetLiveRegionsForTests(): void {
  regions.clear()
}

function ensureRegion(priority: LivePriority, doc: Document): LiveRegion {
  const existing = regions.get(priority)
  if (existing && existing.el.isConnected) return existing
  const el = doc.createElement('div')
  el.id = priority === 'polite' ? POLITE_REGION_ID : ASSERTIVE_REGION_ID
  el.setAttribute('data-vexel-ui', 'true')
  el.className = 'vx-sr-only'
  if (priority === 'polite') {
    el.setAttribute('role', 'status')
    el.setAttribute('aria-live', 'polite')
  } else {
    el.setAttribute('role', 'alert')
    el.setAttribute('aria-live', 'assertive')
  }
  el.setAttribute('aria-atomic', 'true')
  const style = doc.createElement('style')
  style.textContent = SR_ONLY_CSS
  doc.body.append(el, style)
  const region = { el }
  regions.set(priority, region)
  return region
}

/**
 * Announce `message` to assistive tech. Default lane: polite (status) —
 * assertions about failures that need immediate attention pass
 * `{ priority: 'assertive' }`. Both lanes are materialized on the first
 * announcement so assistive tech sees a stable region pair.
 */
export function announce(message: string, opts?: AnnounceOptions): void {
  const doc = typeof document !== 'undefined' ? document : undefined
  if (!doc || !doc.body) return
  const priority: LivePriority = opts?.priority ?? 'polite'
  const polite = ensureRegion('polite', doc)
  const assertive = ensureRegion('assertive', doc)
  const region = priority === 'polite' ? polite : assertive
  // Clear-then-write: screen readers re-announce even when the text is
  // identical to the previous announcement.
  region.el.textContent = ''
  region.el.textContent = message
}
