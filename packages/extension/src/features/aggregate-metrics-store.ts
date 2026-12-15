/**
 * aggregate-metrics-store — the M172 background-side metrics store
 * (over ports).
 *
 *   M172 (milestones/M172.md): "UI consent with granular toggles and
 *   preview of payloads." / acceptance "Default off; no network call
 *   before consent." / "Payload preview matches transmitted bytes
 *   (test)."
 *
 * The store lives in the BACKGROUND service worker (the one context
 * that outlives tabs): the transparency surface reads the consent, the
 * payload preview and the sync outcome over the extension-internal
 * wire (`metrics.*` routes — the background net module owns the ONE
 * egress path). The counters are local day buckets; the consent record
 * and the counters persist through the SEALED envelope discipline (the
 * M20/M94 pattern: ONE {enc:{iv,ct}, updatedAt} envelope, AES-GCM via
 * the offscreen vault — a vault failure SKIPS the write, it never
 * writes plaintext).
 *
 * Acceptance criteria pinned here:
 *   - "Default off; no network call before consent." → the store has
 *     NO network primitive (the PRIV-04 guard scans `src/features/`);
 *     the consent record parses fail-closed to OFF, so an absent record
 *     means the channel does not exist — the preview refuses and the
 *     sender (background net) has nothing legitimate to transmit.
 *   - "Payload preview matches transmitted bytes (test)." → the preview
 *     returns the ONE canonical core payload string; the net module
 *     POSTs exactly that string (pinned over the injected send port).
 *
 * PURE over the injected ports (area, seal, open, now) — the unit suite
 * runs it over a memory area and fake vault ports; production wires the
 * chrome.storage.local area + the vault client in `background.ts`.
 */
import {
  buildMetricsPayload,
  parseMetricsConsent,
  parseMetricsState,
  planMetricsRecord,
  planMetricsRetention,
  type MetricsConsent,
  type MetricsCounters,
  type MetricsPayloadBuild,
} from '@vexel/core'
import type { StorageAreaPort } from '../storage/store.ts'

/** The storage key — the privacy inventory (docs/privacy/inventory.yml) is its registry. */
export const AGGREGATE_METRICS_STORAGE_KEY = 'vexel:aggregate-metrics:v1'

/** The sealed envelope shape (the M20/M94 discipline). */
export interface MetricsEnvelope {
  enc: { iv: string; ct: string }
  updatedAt: number
}

export interface MetricsStorePorts {
  /** The storage area (chrome.storage.local); null → memory only. */
  area: StorageAreaPort | null
  /** The vault seal port (null verdict = vault unavailable → SKIP the write). */
  seal: (plaintext: string) => Promise<{ iv: string; ct: string } | null>
  /** The vault open port (any failure → empty store, fail closed). */
  open: (envelope: { iv: string; ct: string }) => Promise<string | null>
  now?: () => number
}

/** The last sync outcome the transparency page shows honestly. */
export interface MetricsSyncOutcome {
  at: number
  ok: boolean
  status?: number
  detail: string
}

export interface MetricsConsentPatch {
  enabled?: boolean
  families?: { usage?: boolean; reliability?: boolean }
  endpoint?: string
}

export interface MetricsStore {
  /** Load from the sealed envelope (fail closed → default-off empty). */
  load(): Promise<void>
  /** The current consent (default OFF). */
  consent(): MetricsConsent
  /**
   * Merge the consent patch, validate fail-closed (an https endpoint is
   * required for an enabled record) and persist.
   */
  setConsent(
    patch: MetricsConsentPatch
  ): Promise<{ ok: true } | { ok: false; reason: 'endpoint-must-be-https' }>
  /** Record one known event into its day bucket (recording is local). */
  record(eventId: string): Promise<{ ok: true } | { ok: false; reason: string }>
  /** THE preview — the canonical payload string (the transmitted bytes). */
  preview(): MetricsPayloadBuild
  /** The retention sweep over the local buckets. */
  sweep(): Promise<void>
  /** The last sync outcome (null = never synced). */
  lastSync(): MetricsSyncOutcome | null
  /** Wipe everything: consent, counters and the sync outcome. */
  purge(): Promise<void>
  /** Record one sync outcome (called by the net module after its send). */
  noteSync(outcome: Omit<MetricsSyncOutcome, 'at'>): Promise<void>
}

const MEMORY_FALLBACK: Record<string, unknown> = {}

/** The minimal area shim when chrome.storage is absent (tests/SW edges). */
function memoryArea(): StorageAreaPort {
  return {
    async get(key: string) {
      return MEMORY_FALLBACK[key]
    },
    async set(key: string, value: unknown) {
      MEMORY_FALLBACK[key] = value
    },
    async remove(key: string) {
      delete MEMORY_FALLBACK[key]
    },
  }
}

function parseEnvelope(raw: unknown): MetricsEnvelope | null {
  if (!raw || typeof raw !== 'object') return null
  const envelope = raw as { enc?: { iv?: unknown; ct?: unknown }; updatedAt?: unknown }
  if (
    !envelope.enc ||
    typeof envelope.enc.iv !== 'string' ||
    typeof envelope.enc.ct !== 'string' ||
    typeof envelope.updatedAt !== 'number'
  ) {
    return null
  }
  return { enc: { iv: envelope.enc.iv, ct: envelope.enc.ct }, updatedAt: envelope.updatedAt }
}

interface MetricsState {
  consent: MetricsConsent
  counters: MetricsCounters
  sync: MetricsSyncOutcome | null
}

/** The store factory (the M171 discipline over the M172 engine). */
export function createMetricsStore(ports: MetricsStorePorts): MetricsStore {
  const area = ports.area ?? memoryArea()
  const now = ports.now ?? (() => Date.now())
  let memory: MetricsState = { consent: parseMetricsConsent(undefined), counters: {}, sync: null }

  const persist = async (): Promise<void> => {
    if (ports.area === null) return // memory-only realm (tests)
    const payload = JSON.stringify({
      consent: memory.consent,
      counters: memory.counters,
      sync: memory.sync,
    })
    const enc = await ports.seal(payload)
    if (!enc) return // the vault is unavailable — SKIP the write (the M116
    // rule: the store degrades to memory, never to unencrypted values at rest)
    const envelope: MetricsEnvelope = { enc, updatedAt: now() }
    try {
      await area.set(AGGREGATE_METRICS_STORAGE_KEY, envelope)
    } catch {
      // A quota refusal keeps the memory state; the next write retries.
    }
  }

  return {
    async load(): Promise<void> {
      if (ports.area === null) return
      let raw: unknown
      try {
        raw = await area.get(AGGREGATE_METRICS_STORAGE_KEY)
      } catch {
        memory = { consent: parseMetricsConsent(undefined), counters: {}, sync: null }
        return
      }
      const envelope = parseEnvelope(raw)
      if (!envelope) {
        memory = { consent: parseMetricsConsent(undefined), counters: {}, sync: null }
        return
      }
      let plain: string | null = null
      try {
        plain = await ports.open(envelope.enc)
      } catch {
        plain = null
      }
      if (!plain) {
        memory = { consent: parseMetricsConsent(undefined), counters: {}, sync: null }
        return
      }
      const parsed = parseMetricsState(plain)
      memory = {
        consent: parsed.consent,
        counters: parsed.counters,
        sync: null, // a restart forgets the previous process's sync report
      }
    },
    consent() {
      return { ...memory.consent, families: { ...memory.consent.families } }
    },
    async setConsent(
      patch: MetricsConsentPatch
    ): Promise<{ ok: true } | { ok: false; reason: 'endpoint-must-be-https' }> {
      const merged: Record<string, unknown> = {
        enabled: patch.enabled ?? memory.consent.enabled,
        families: {
          usage: patch.families?.usage ?? memory.consent.families.usage,
          reliability: patch.families?.reliability ?? memory.consent.families.reliability,
        },
        endpoint: patch.endpoint ?? memory.consent.endpoint,
      }
      const parsed = parseMetricsConsent(merged)
      // The fail-closed parse turns a malformed record OFF; an ENABLE
      // intent that does not parse (bad endpoint shape) refuses instead
      // of silently saving an off record.
      if (merged['enabled'] === true && parsed.enabled !== true) {
        return { ok: false, reason: 'endpoint-must-be-https' }
      }
      memory.consent = parsed
      await persist()
      return { ok: true }
    },
    async record(eventId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
      const recorded = planMetricsRecord({ counters: memory.counters, eventId, now: now() })
      if (!recorded.ok) return recorded
      memory.counters = recorded.counters
      await persist()
      return { ok: true }
    },
    preview(): MetricsPayloadBuild {
      return buildMetricsPayload({ counters: memory.counters, consent: memory.consent, now: now() })
    },
    async sweep(): Promise<void> {
      const swept = planMetricsRetention({ counters: memory.counters, now: now() })
      if (swept.droppedDays === 0) return
      memory.counters = swept.counters
      await persist()
    },
    lastSync() {
      return memory.sync === null ? null : { ...memory.sync }
    },
    async purge(): Promise<void> {
      memory = { consent: parseMetricsConsent(undefined), counters: {}, sync: null }
      try {
        await area.remove(AGGREGATE_METRICS_STORAGE_KEY)
      } catch {
        // The key may not exist — clearing an empty store is a success.
      }
    },
    async noteSync(outcome: Omit<MetricsSyncOutcome, 'at'>): Promise<void> {
      memory.sync = { ...outcome, at: now() }
      await persist()
    },
  }
}
