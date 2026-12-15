/**
 * M172 (milestones/M172.md) — the aggregate-metrics transparency
 * surface (options page).
 *
 * Scope lines pinned here (quoted verbatim): "UI consent with granular
 * toggles and preview of payloads." / "Public docs of schema and
 * retention."
 *
 * The surface reads the `metrics.*` routes (the background owns the
 * store and the ONE egress path) and shows exactly what is collected:
 * the master toggle (default off — the channel does not exist until you
 * turn it on), the per-family granular toggles, the self-hostable
 * endpoint field, THE payload preview (the exact bytes a sync would
 * transmit — "Payload preview matches transmitted bytes."), the
 * retention line and the last sync outcome. `Send now` is the only
 * button that can move bytes; `Erase everything` wipes consent,
 * counters and the sync record. Nothing here fetches on page load: the
 * status read is extension-internal rpc (the egress discipline, M20).
 */
import { t } from '@lingui/core/macro'
import { rpc } from '@vexel/protocol'

type MetricsStatus = Extract<
  Awaited<ReturnType<typeof rpc<'metrics.status'>>>,
  { ok: true }
>['value']

/** Render the consent controls from the status snapshot. */
function renderControls(status: MetricsStatus): void {
  const master = document.querySelector<HTMLInputElement>('#metrics-enabled')
  const usage = document.querySelector<HTMLInputElement>('#metrics-family-usage')
  const reliability = document.querySelector<HTMLInputElement>('#metrics-family-reliability')
  const endpoint = document.querySelector<HTMLInputElement>('#metrics-endpoint')
  if (!master || !usage || !reliability || !endpoint) return
  master.checked = status.consent.enabled
  usage.checked = status.consent.families.usage
  usage.disabled = !status.consent.enabled
  reliability.checked = status.consent.families.reliability
  reliability.disabled = !status.consent.enabled
  endpoint.value = status.consent.endpoint
  endpoint.disabled = !status.consent.enabled
}

/** Render the status line (the day-bucket count + the last sync outcome). */
function renderStatus(
  status: MetricsStatus,
  preview: { payload: string; suppressed: number } | null
): void {
  const statusEl = document.querySelector('#metrics-status')
  if (!statusEl) return
  const parts: string[] = []
  parts.push(
    status.consent.enabled
      ? t`Channel on — ${String(status.dayCount)} buckets above the anonymity threshold`
      : t`Channel off — nothing is collected or sent`
  )
  if (preview !== null) {
    parts.push(t`${String(preview.suppressed)} small buckets stay local (below the threshold)`)
  }
  const lastSync = status.lastSync
  if (lastSync !== null && lastSync !== undefined) {
    const at = new Date(lastSync.at).toISOString()
    parts.push(
      lastSync.ok
        ? t`Last send ${at}: ${lastSync.detail}`
        : t`Last attempt ${at}: ${lastSync.detail}`
    )
  }
  statusEl.replaceChildren(document.createTextNode(parts.join(' · ')))
}

export function mountMetricsTransparency(): void {
  const previewEl = document.querySelector('#metrics-preview')
  const sendEl = document.querySelector('#metrics-send')
  const purgeEl = document.querySelector('#metrics-purge')
  const master = document.querySelector<HTMLInputElement>('#metrics-enabled')
  const usage = document.querySelector<HTMLInputElement>('#metrics-family-usage')
  const reliability = document.querySelector<HTMLInputElement>('#metrics-family-reliability')
  const endpoint = document.querySelector<HTMLInputElement>('#metrics-endpoint')
  if (!previewEl || !sendEl || !purgeEl || !master || !usage || !reliability || !endpoint) return

  const saveConsent = async (): Promise<void> => {
    await rpc('metrics.setConsent', {
      enabled: master.checked,
      families: { usage: usage.checked, reliability: reliability.checked },
      endpoint: endpoint.value.trim(),
    })
    await render()
  }

  const render = async (): Promise<void> => {
    let status: MetricsStatus | null = null
    try {
      const res = await rpc('metrics.status', {})
      if (res.ok) status = res.value
    } catch {
      status = null
    }
    if (status === null) {
      previewEl.replaceChildren(
        document.createTextNode(t`The metrics channel status is unavailable in this context.`)
      )
      return
    }
    renderControls(status)
    let preview: { payload: string; suppressed: number } | null = null
    const res = await rpc('metrics.preview', {})
    if (res.ok && res.value.ok === true && res.value.payload !== undefined) {
      preview = { payload: res.value.payload, suppressed: res.value.suppressed ?? 0 }
      previewEl.replaceChildren(document.createTextNode(preview.payload))
    } else {
      const reason = res.ok
        ? res.value.ok === true
          ? 'status-unavailable'
          : res.value.reason
        : 'status-unavailable'
      const line =
        reason === 'consent-required'
          ? t`Nothing to preview — the channel is off or every bucket is below the anonymity threshold.`
          : reason === 'endpoint-required' || reason === 'endpoint-must-be-https'
            ? t`Set an https collection endpoint to preview the payload.`
            : t`Nothing to preview yet — use a feature first.`
      previewEl.replaceChildren(document.createTextNode(line))
    }
    renderStatus(status, preview)
  }

  master.addEventListener('change', () => void saveConsent())
  usage.addEventListener('change', () => void saveConsent())
  reliability.addEventListener('change', () => void saveConsent())
  endpoint.addEventListener('change', () => void saveConsent())

  sendEl.replaceChildren(document.createTextNode(t`Send now`))
  sendEl.addEventListener('click', () => {
    void (async () => {
      const res = await rpc('metrics.syncNow', {})
      await render()
      if (!res.ok) previewEl.replaceChildren(document.createTextNode(t`The send was refused.`))
    })()
  })

  purgeEl.replaceChildren(document.createTextNode(t`Erase everything`))
  purgeEl.addEventListener('click', () => {
    void (async () => {
      await rpc('metrics.purge', {})
      await render()
    })()
  })

  void render()
}
