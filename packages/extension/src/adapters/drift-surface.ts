/**
 * M188 (milestones/M188.md) — the drift dashboard surface (options page).
 *
 * Scope line pinned here (quoted verbatim): "Drift dashboard from
 * canaries."
 *
 * The section reads the `driftPatch.status` route (the background is the
 * only fetcher/writer) and shows the dashboard state: the opt-in state,
 * the active revision, the last verdict (every rejection names its reason
 * — the canary/alert → publish → check loop ends here visibly) and the
 * bounded next-check delay. `Check now` runs one bounded channel check;
 * `Roll back` clears the applied patch — the bundled selectors resolve
 * again, immediately. Nothing here fetches on page load: the status read
 * is extension-internal rpc, and the feed fetch happens ONLY on the
 * explicit button (the egress discipline, M20).
 */
import { t } from '@lingui/core/macro'
import { rpc } from '@vexel/protocol'

/** Format one ms delay as a bounded human interval (minutes/hours). */
function delayLabel(ms: number): string {
  if (ms <= 0) return 'now'
  if (ms < 60 * 60 * 1000) return Math.ceil(ms / 60000) + ' min'
  return Math.ceil(ms / (60 * 60 * 1000)) + ' h'
}

export function mountDriftDashboard(): void {
  const statusEl = document.querySelector('#drift-status')
  const syncEl = document.querySelector('#drift-sync')
  const rollbackEl = document.querySelector('#drift-rollback')
  if (!statusEl || !syncEl || !rollbackEl) return

  const render = async (): Promise<void> => {
    let text: string
    try {
      const res = await rpc('driftPatch.status', {})
      if (!res.ok) throw new Error('rpc refused')
      const d = res.value.dashboard
      const verdict = d.verdict
      const state = d.enabled ? t`on` : t`off`
      const parts: string[] = [t`Channel ${state} (opt-in)`]
      parts.push(
        d.activeRevision != null
          ? t`active patch revision ${String(d.activeRevision)}`
          : t`bundled selectors (no patch applied)`
      )
      if (verdict) {
        parts.push(
          verdict.ok ? t`last check: ${verdict.reason}` : t`last verdict: ${verdict.reason}`
        )
      }
      parts.push(t`next check: ${delayLabel(d.nextCheckInMs)}`)
      text = parts.join(' · ')
    } catch {
      text = t`The drift channel status is unavailable in this context.`
    }
    statusEl.replaceChildren(document.createTextNode(text))
  }

  syncEl.replaceChildren(document.createTextNode(t`Check for updates`))
  syncEl.addEventListener('click', () => {
    void (async () => {
      try {
        const res = await rpc('driftPatch.sync', {})
        if (!res.ok) throw new Error('rpc refused')
        const line = res.value.ok
          ? t`Update applied: ${res.value.reason}`
          : t`Rejected: ${res.value.reason} — ${res.value.detail}`
        statusEl.replaceChildren(document.createTextNode(line))
      } catch {
        statusEl.replaceChildren(
          document.createTextNode(t`The channel check failed — bundled selectors stay active.`)
        )
      }
      await render()
    })()
  })

  rollbackEl.replaceChildren(document.createTextNode(t`Roll back`))
  rollbackEl.addEventListener('click', () => {
    void (async () => {
      try {
        const res = await rpc('driftPatch.rollback', {})
        if (!res.ok) throw new Error('rpc refused')
        statusEl.replaceChildren(
          document.createTextNode(
            res.value.ok
              ? t`Rolled back — ${res.value.detail}`
              : t`Rollback refused: ${res.value.detail}`
          )
        )
      } catch {
        statusEl.replaceChildren(
          document.createTextNode(t`The rollback failed — the applied patch stays recorded.`)
        )
      }
      await render()
    })()
  })

  void render()
}
