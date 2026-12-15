/**
 * metrics-net — the M172 background-side metrics wire + the ONE egress
 * path.
 *
 *   M172 (milestones/M172.md): "Collection endpoint design and hosting
 *   decision (self-hostable)." / acceptance "Default off; no network
 *   call before consent." / "Payload preview matches transmitted bytes
 *   (test)."
 *
 * The egress gate is STRUCTURAL: the sender is the only function in the
 * extension that can move aggregate bytes, it runs ONLY inside
 * `syncNow`, and `syncNow` refuses before anything moves unless the
 * consent record carries enabled=true AND a valid https endpoint. The
 * transmitted body is EXACTLY the string `store.preview()` returned
 * (the transparency page shows those bytes verbatim — "Payload preview
 * matches transmitted bytes.").
 *
 * The endpoint rides the user's consent record (self-hostable by
 * design: point the toggle at your own collector). There is NO default
 * endpoint — with the factory defaults nothing can leave the device
 * even if every toggle were on. The sync is USER-TRIGGERED (the
 * transparency page's send button): the automatic upload schedule is
 * deliberately deferred until the maintainer's ship-at-all decision
 * (ROADMAP §11 keeps M172's enable as a HUMAN call).
 */
import type { MetricsConsent, MetricsPayloadBuild } from '@vexel/core'
import type {
  MetricsConsentPatch,
  MetricsStore,
  MetricsSyncOutcome,
} from '../features/aggregate-metrics-store.ts'
import { createMetricsStore } from '../features/aggregate-metrics-store.ts'
import { promisifyChromeArea } from '../storage/store.ts'
import { vaultDecrypt, vaultEncrypt } from '../privacy/vault-client.ts'

export interface SentRequest {
  url: string
  body: string
}

export interface MetricsNetDeps {
  store: MetricsStore
  /**
   * The injected sender (the ONE transport). Production wires global
   * fetch; the unit suite records the requests and answers canned
   * statuses.
   */
  send: (url: string, body: string) => Promise<{ status: number }>
}

export interface MetricsNetHandlers {
  'metrics.status': () => Promise<{
    consent: MetricsConsent
    dayCount: number
    lastSync: MetricsSyncOutcome | null
  }>
  'metrics.setConsent': (
    patch: MetricsConsentPatch
  ) => Promise<{ ok: true } | { ok: false; reason: string }>
  'metrics.record': (input: {
    eventId: string
  }) => Promise<{ ok: true } | { ok: false; reason: string }>
  'metrics.preview': () => Promise<MetricsPayloadBuild>
  'metrics.syncNow': () => Promise<
    { ok: true; status: number; bytes: number } | { ok: false; status?: number; reason?: string }
  >
  'metrics.purge': () => Promise<{ ok: true }>
}

/**
 * The sender factory. `send` is injected — the unit suite pins the
 * preview===transmitted contract over the recording sender; production
 * passes global fetch. Nothing here touches a network primitive outside
 * the injected sender.
 */
export function createMetricsNet(deps: MetricsNetDeps): MetricsNetHandlers {
  return {
    'metrics.status': async () => {
      await deps.store.sweep()
      const consent = deps.store.consent()
      let dayCount = 0
      if (consent.enabled) {
        const preview = deps.store.preview()
        dayCount = preview.ok ? preview.rows.length : 0
      }
      return { consent, dayCount, lastSync: deps.store.lastSync() }
    },
    'metrics.setConsent': async (patch) => deps.store.setConsent(patch),
    'metrics.record': async ({ eventId }) => deps.store.record(eventId),
    'metrics.preview': async () => deps.store.preview(),
    'metrics.syncNow': async () => {
      const preview = deps.store.preview()
      if (!preview.ok) return { ok: false, reason: preview.reason }
      // THE egress: the consented endpoint, the previewed bytes.
      let status: number
      try {
        const response = await deps.send(deps.store.consent().endpoint, preview.payload)
        status = response.status
      } catch {
        await deps.store.noteSync({
          ok: false,
          detail: 'The collection endpoint is unreachable right now.',
        })
        return { ok: false }
      }
      const ok = status >= 200 && status < 300
      await deps.store.noteSync(
        ok
          ? { ok: true, status, detail: 'Sent ' + String(preview.payload.length) + ' bytes.' }
          : {
              ok: false,
              status,
              detail:
                'The endpoint answered ' + String(status) + ' — nothing is retried on its own.',
            }
      )
      return ok ? { ok: true, status, bytes: preview.payload.length } : { ok: false, status }
    },
    'metrics.purge': async () => {
      await deps.store.purge()
      return { ok: true }
    },
  }
}

let store: MetricsStore | null = null

/** The store singleton (the notify-history discipline; lazily created). */
export function getMetricsStore(): MetricsStore {
  if (store !== null) return store
  const area =
    typeof chrome !== 'undefined' && chrome.storage?.local
      ? promisifyChromeArea(chrome.storage.local, 'local')
      : null
  store = createMetricsStore({
    area,
    seal: vaultEncrypt,
    open: vaultDecrypt,
    now: () => Date.now(),
  })
  void store.load()
  return store
}

/** The production sender — global fetch, JSON body, nothing else. */
async function productionSend(url: string, body: string): Promise<{ status: number }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
  return { status: response.status }
}

/** The production handlers (the wire routes background.ts registers). */
export const metricsHandlers = createMetricsNet({
  store: getMetricsStore(),
  send: productionSend,
})
